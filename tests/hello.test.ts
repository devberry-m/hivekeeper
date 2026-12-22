import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { greeting, hosts, isScriptedCommand, leaveAlone, turn } from "../src/hello.ts";
import { initNamed } from "../src/init.ts";
import { HUMAN, project } from "./helpers.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const hive = (cwd: string, args: string[], input = "") => spawnSync(process.execPath, [cli, ...args], { cwd, input, encoding: "utf8" });

function folder(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hive-hello-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("each tool gets the board's link in its own format, and the link works", async (t) => {
  // Stopping the board needs the project's folder, so this comes before the cleanup that removes it.
  const { root } = project({ after: () => {} } as unknown as TestContext);
  t.after(() => {
    hive(root, ["board", "--stop"]);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const ask = (tool: string, event: object) => JSON.parse(hive(os.tmpdir(), ["hello", "--hook", tool], JSON.stringify(event)).stdout);
  const claude = ask("claude-code", { cwd: root, source: "startup" }).hookSpecificOutput;
  assert.equal(claude.hookEventName, "SessionStart");
  const url = /http:\S+/.exec(claude.additionalContext)![0];
  // The page itself needs a build, which a fresh clone doesn't have yet.
  assert.equal((await fetch(url.replace("/p/", "/api/p/") + "board")).status, 200);
  assert.match(claude.additionalContext, /"Demo"[^]*first reply[^]*Don't repeat/);
  assert.ok(ask("codex", { cwd: root }).hookSpecificOutput.additionalContext.includes(url));
  assert.ok(ask("antigravity", { workspacePaths: [root] }).injectSteps[0].systemMessage.systemMessage.includes(url));

  // From above dev/, the project is the same one, and the agent hears where to work.
  const above = folder(t);
  const { root: dev } = initNamed(path.join(above, "orchard"), {}, HUMAN);
  assert.match(ask("codex", { cwd: path.dirname(dev) }).hookSpecificOutput.additionalContext, /"orchard"[^]*\/p\/orchard-[^]*All work on it happens in .*orchard\/dev/);
});

test("a hook that can't answer says nothing and never fails", (t) => {
  const { root } = project(t);
  fs.writeFileSync(path.join(root, "hive", "config.yml"), "prefix: 1-2");
  for (const [tool, input] of [["codex", "not json"], ["codex", "{}"], ["other", "{}"], ["claude-code", JSON.stringify({ cwd: root })]] as const) {
    const { status, stdout } = hive(os.tmpdir(), ["hello", "--hook", tool], input);
    assert.deepEqual([status, stdout.trim()], [0, "{}"], input);
  }
});

test("a folder without Hivekeeper gets the two questions until the user says never", async (t) => {
  const dir = folder(t);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  fs.mkdirSync(path.join(dir, "src"));
  const offer = await greeting(path.join(dir, "src"));
  assert.ok(offer.includes(`The folder ${dir} isn't set up`));
  assert.match(offer, /1\. Set this folder up[^]*2\. If yes: will it have a public release[^]*hive init --public/);
  leaveAlone(path.join(dir, "src"));
  assert.equal(await greeting(dir), "");
  // Saying no to a folder is no answer for the projects inside it.
  fs.mkdirSync(path.join(dir, "inner"));
  execFileSync("git", ["init", "-q"], { cwd: path.join(dir, "inner") });
  assert.match(await greeting(path.join(dir, "inner")), /isn't set up/);
  for (const general of [os.homedir(), "/", os.tmpdir()]) assert.equal(await greeting(general), "");
});

test("scripted runs are told apart from chats", () => {
  for (const command of ["codex exec Say hi", "/usr/bin/codex -m x exec hi", "codex review", "agy -p hi", "agy --model x --print hi", "agy --prompt=hi"]) {
    assert.ok(isScriptedCommand(command), command);
  }
  for (const command of ["codex", "codex fix the executor", "codex app-server --listen unix://", "agy", "agy --prompt-interactive Work", "sh -c hive"]) {
    assert.ok(!isScriptedCommand(command), command);
  }
});

test("the hooks go in and come out without touching anything else", (t) => {
  const home = folder(t);
  const before = { ...process.env };
  t.after(() => { process.env = before; });
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  for (const name of ["claude", "agy"]) fs.writeFileSync(path.join(bin, name), "", { mode: 0o755 });
  Object.assign(process.env, { HOME: home, PATH: bin });
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;

  const settings = path.join(home, "dotfiles.json");
  const mine = `${JSON.stringify({ model: "opus", hooks: { SessionStart: [{ hooks: [{ type: "command", command: "mine" }] }], Stop: [] } }, null, 2)}\n`;
  fs.writeFileSync(settings, mine, { mode: 0o600 });
  fs.mkdirSync(path.join(home, ".claude"));
  fs.symlinkSync(settings, path.join(home, ".claude", "settings.json"));

  assert.equal(turn(true, ["/a b/node", "/bin/hive"]).changed.length, 2);
  assert.deepEqual(turn(true, ["/a b/node", "/bin/hive"]).changed, []);
  const added = JSON.parse(fs.readFileSync(settings, "utf8")).hooks.SessionStart;
  assert.deepEqual(added.map((group: { matcher?: string; hooks: { command: string }[] }) => [group.matcher, group.hooks[0]!.command]),
    [[undefined, "mine"], ["startup|clear", "'/a b/node' /bin/hive hello --hook claude-code"]]);
  assert.deepEqual(hosts().map(({ name, installed, on }) => [name, installed, on]), [["Claude Code", true, true], ["Codex", false, false], ["Antigravity", true, true]]);
  assert.equal(fs.existsSync(path.join(home, ".codex")), false);

  turn(false, []);
  assert.equal(fs.readFileSync(settings, "utf8"), mine);
  assert.ok(fs.lstatSync(path.join(home, ".claude", "settings.json")).isSymbolicLink());
  assert.equal(fs.statSync(settings).mode & 0o777, 0o600);

  fs.writeFileSync(settings, "{ broken");
  assert.throws(() => turn(true, ["hive"]), /left alone/);
  assert.equal(fs.readFileSync(settings, "utf8"), "{ broken");
});

test("chats that start together share one board, also after one that crashed", async (t) => {
  const { root } = project(t);
  const state = folder(t);
  fs.mkdirSync(path.join(state, "hivekeeper"));
  fs.writeFileSync(path.join(state, "hivekeeper", "board.json"), '{"url":"http://127.0.0.1:9/","pid":1}');
  const boards = Array.from({ length: 4 }, () =>
    spawn(process.execPath, [cli, "board", "--no-open"], { cwd: root, env: { ...process.env, XDG_STATE_HOME: state }, stdio: "ignore" }));
  t.after(() => boards.forEach((board) => board.kill()));
  const running = () => boards.filter((board) => board.exitCode === null);
  for (let tries = 0; running().length > 1 && tries < 80; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(running().length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, "hivekeeper", "board.json"), "utf8")).pid, running()[0]!.pid);
});
