import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { initNamed } from "../src/init.ts";
import { checkPush, devOf, findLeaks, markRead, prepare } from "../src/publish.ts";
import { findRoot } from "../src/store.ts";
import { HUMAN } from "./helpers.ts";

const hive = [process.execPath, fileURLToPath(new URL("../src/cli.ts", import.meta.url))];
const PUBLIC = ["-c", "user.name=p", "-c", "user.email=p@users.noreply.github.com"];

/** A project with a private side that has something to publish. */
function setup(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hive-publish-test-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { root: dev } = initNamed(path.join(dir, "orchard"), { prefix: "ORC" }, HUMAN);
  const release = path.join(dir, "orchard", "release");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", [...PUBLIC, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const put = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dev, name)), { recursive: true });
    fs.writeFileSync(path.join(dev, name), text);
  };
  const settings = (more: object = {}) => put("hive/publish/config.yml", stringify({ to: "../release", files: ["src/"], ...more }));
  const save = (cwd = dev, message = "Save") => { git(cwd, "add", "-A"); git(cwd, "commit", "-qm", message); };
  const publish = (adopt = false) => prepare(dev, { adopt, hive });
  const shown = () => git(release, "ls-files", "--cached", "--others", "--exclude-standard").split("\n");
  put("src/a.ts", "a");
  put("src/b.ts", "b");
  put("README.md", "private notes");
  put("hive/publish/files/README.md", "public readme");
  settings();
  save();
  return { dir, dev, release, git, put, settings, save, publish, shown };
}

test("only listed files are published, with the public side's own, and nothing is committed", (t) => {
  const { release, git, publish, shown, dev } = setup(t);
  const done = publish();
  assert.deepEqual(shown().sort(), ["README.md", "src/a.ts", "src/b.ts"]);
  assert.equal(fs.readFileSync(path.join(release, "README.md"), "utf8"), "public readme");
  assert.deepEqual(done.unlisted, ["AGENTS.md", "CLAUDE.md", "README.md"]);
  assert.equal(done.changes, 3);
  assert.match(done.notes.join(), /no remote/);
  assert.throws(() => git(release, "rev-parse", "HEAD"));
  // The signpost is there for agents, and git doesn't see it.
  assert.match(fs.readFileSync(path.join(release, "AGENTS.md"), "utf8"), /Don't edit anything here/);
  assert.equal(findRoot(path.join(release, "src")), dev);
  assert.equal(devOf(release), dev);
});

test("it stops for anything that shouldn't be published, and leaves the public side alone", (t) => {
  const { dev, release, git, put, settings, save, publish } = setup(t);
  const stops = (reason: RegExp, change: () => void) => {
    change();
    save();
    assert.throws(() => publish(), reason);
    assert.equal(fs.existsSync(release), false);
    git(dev, "reset", "-q", "--hard", "HEAD~1");
  };
  stops(/src\/b\.ts:2: a home folder path/, () => put("src/b.ts", "ok\nsee /ho" + "me/someone/x"));
  stops(/src\/b\.ts:1: a word from/, () => { put("src/b.ts", "the Falcon project"); put("hive/publish/private-words.txt", "# secret\nfalcon\n"); });
  stops(/src\/link: a link/, () => fs.symlinkSync("../README.md", path.join(dev, "src/link")));
  stops(/src\/sub: a submodule/, () => { git(dev, "init", "-q", "src/sub"); git(path.join(dev, "src/sub"), "commit", "-q", "--allow-empty", "-m", "x"); });
  fs.rmSync(path.join(dev, "src/sub"), { recursive: true, force: true });
  stops(/hive\/ is always private/, () => settings({ files: ["src/", "hive/tickets/"] }));
  stops(/nothing committed matches docs/, () => settings({ files: ["docs"] }));

  put("src/a.ts", "not committed");
  assert.throws(() => publish(), /commit your changes first/);
  git(dev, "checkout", "-q", ".");
  put("hive/tickets/orc-001-x.md", "an unsaved ticket is fine");
  git(dev, "switch", "-qc", "side");
  assert.throws(() => publish(), /publish from main, not side/);
  assert.equal(fs.existsSync(release), false);
});

test("a prepared release can be prepared again, thrown away, or committed and followed by another", (t) => {
  const { dev, release, git, put, save, publish, shown } = setup(t);
  publish();
  put("src/c/deep.ts", "c");
  save();
  publish();
  assert.ok(shown().includes("src/c/deep.ts"));
  save(release, "First release");
  assert.equal(publish().changes, 0);

  // What was a folder becomes a file, and one file goes.
  fs.rmSync(path.join(dev, "src/c"), { recursive: true });
  fs.rmSync(path.join(dev, "src/b.ts"));
  put("src/c", "now a file");
  fs.chmodSync(path.join(dev, "src/a.ts"), 0o755);
  save();
  publish();
  assert.deepEqual(shown().filter((name) => fs.existsSync(path.join(release, name))).sort(), ["README.md", "src/a.ts", "src/c"]);
  assert.ok(fs.statSync(path.join(release, "src/a.ts")).mode & 0o100);
  git(release, "reset", "-q", "--hard");
  git(release, "clean", "-qfd");
  assert.equal(publish().changes, 4);
});

test("edits and commits made on the public side are never undone without a word", (t) => {
  const { dev, release, git, put, save, publish } = setup(t);
  publish();
  save(release, "First release");
  put("src/a.ts", "newer");
  save();
  fs.writeFileSync(path.join(release, "src/b.ts"), "fixed by hand");
  assert.throws(() => publish(), /edits that aren't committed:[^]*change  src\/b\.ts/);
  save(release, "A fix from elsewhere");
  assert.throws(() => publish(), /A fix from elsewhere[^]*change  src\/a\.ts[^]*change  src\/b\.ts/);
  assert.equal(fs.readFileSync(path.join(release, "src/b.ts"), "utf8"), "fixed by hand");

  execFileSync("sh", ["-c", `git -C '${release}' format-patch -1 --stdout | git ${PUBLIC.join(" ")} am -q`], { cwd: dev });
  assert.equal(publish(true).changes, 1);
  assert.equal(fs.readFileSync(path.join(release, "src/b.ts"), "utf8"), "fixed by hand");
  assert.equal(git(release, "status", "--porcelain"), "M src/a.ts");
});

test("the project's own check runs on the public copy", (t) => {
  const { release, settings, save, publish } = setup(t);
  settings({ check: "test -f README.md && test ! -e hive" });
  save();
  assert.equal(publish().checked, true);
  settings({ check: "echo went wrong; exit 1" });
  save();
  assert.throws(() => publish(), /fail their own check[^]*went wrong/);
  settings({ check: "touch left-behind" });
  save();
  assert.throws(() => publish(), /remove  left-behind/);
  fs.rmSync(path.join(release, "left-behind"));
});

test("git blocks a push that would make something private public", (t) => {
  const { dir, dev, release, git, put, save, publish } = setup(t);
  const remote = path.join(dir, "remote.git");
  git(dir, "init", "-q", "--bare", remote);
  publish();
  git(release, "remote", "add", "origin", remote);
  const push = (...refs: string[]) => {
    const { status, stderr } = spawnSync("git", ["push", "-q", "origin", ...refs], { cwd: release, encoding: "utf8" });
    return status === 0 ? "pushed" : stderr;
  };
  save(release, "First release");
  assert.match(push("main"), /hasn't been read for the public yet[^]*hive publish read \w{7}/);
  markRead(dev, "HEAD");
  assert.equal(push("main"), "pushed");
  const start = git(release, "rev-parse", "HEAD");
  const attempt = (work: () => void) => {
    work();
    const said = push("HEAD:main");
    git(release, "reset", "-q", "--hard", start);
    return said;
  };
  const empty = (message: string, ...options: string[]) => git(release, ...options, "commit", "-q", "--allow-empty", "-m", message);
  assert.match(attempt(() => empty("ORC-012 Tidy up")), /has a ticket number/);
  assert.match(attempt(() => empty("See claude.ai/co" + "de/session_1")), /a Claude session link/);
  assert.match(attempt(() => empty("Shorter names, as " + "discussed")), /sounds like a discussion/);
  assert.match(attempt(() => empty("Tidy up", "-c", "user.email=me@mail" + ".test")), /made with a real email address/);
  assert.match(attempt(() => { fs.writeFileSync(path.join(release, "extra.txt"), "x"); save(release, "Add a file"); }), /files aren't the ones/);

  // Tags have messages too, and an old release can still be tagged.
  git(release, "tag", "-a", "v1", "-m", "For ORC-012");
  assert.match(push("v1"), /refs\/tags\/v1 message: has a ticket number/);
  git(release, "tag", "-fa", "v1", "-m", "Version 1");
  assert.equal(push("v1"), "pushed");
  git(release, "branch", "orc-012-tidy");
  assert.match(push("orc-012-tidy"), /refs\/heads\/orc-012-tidy: has a ticket number/);

  // Two releases can wait for the same push.
  for (const text of ["two", "three"]) {
    put("src/a.ts", text);
    save();
    publish();
    markRead(dev);
    save(release, `Release ${text}`);
  }
  assert.deepEqual(checkPush(dev), []);
  assert.equal(push("main"), "pushed");
  assert.equal(push("--delete", "v1"), "pushed");
});

test("leaks are told apart from things that only look like them", () => {
  const leaks = (text: string) => findLeaks("f", text).length;
  for (const text of ["me@" + "mail.com", "box.tail1234.ts" + ".net", "192.168" + ".0.12", "100.96" + ".1.2", "ghp_" + "a".repeat(36)]) {
    assert.equal(leaks(text), 1, text);
  }
  for (const text of ["noreply@anthropic.com", "x@users.noreply.github.com", "a@example.org", "git@github.com:x/y.git", "http://127.0.0.1:4680", "preact@11.3.0", "@types/node", "version 10.9.9"]) {
    assert.equal(leaks(text), 0, text);
  }
  assert.equal(findLeaks("f", "ask me@" + "mail.com", [], ["me@" + "mail.com"]).length, 0);
});

test("new wording about a discussion is pointed out, and reading covers exactly what was read", (t) => {
  const { dev, release, put, save, publish } = setup(t);
  put("src/a.ts", "// The user " + "wanted this shorter\n// Keeps the last ten entries\n// See ORC-004\n");
  save();
  const first = publish();
  assert.deepEqual(first.wording, ["src/a.ts:1: The user " + "wanted", "src/a.ts:3: ORC-004"]);
  assert.equal(first.read, false);
  assert.equal(markRead(dev), 3);
  assert.equal(publish().read, true);
  save(release, "First release");

  // Only what is new gets pointed out again, and it needs a new look.
  put("src/a.ts", fs.readFileSync(path.join(dev, "src/a.ts"), "utf8") + "// As " + "agreed, no limit\n");
  save();
  const second = publish();
  assert.deepEqual(second.wording, ["src/a.ts:4: As " + "agreed"]);
  assert.equal(second.read, false);
  fs.writeFileSync(path.join(release, "src/a.ts"), "edited");
  assert.throws(() => markRead(dev), /doesn't hold what hive publish prepared/);
});
