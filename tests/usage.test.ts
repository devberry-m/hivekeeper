import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { connectClaude, disconnectClaude, parseAntigravity, readUsage, recordClaude } from "../src/usage.ts";
import { percent } from "../src/types.ts";

const NOW = Date.parse("2026-12-22T00:00:00Z");
const at = (hours: number) => NOW / 1000 + hours * 3600;
const report = (used: number, resets: number) => ({ rate_limits: { five_hour: { used_percentage: used, resets_at: resets } } });

/** Points every path this feature uses at a temporary folder, never at the real settings. */
function sandbox(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hive-usage-"));
  const before = { XDG_CACHE_HOME: process.env.XDG_CACHE_HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  Object.assign(process.env, { XDG_CACHE_HOME: dir, CLAUDE_CONFIG_DIR: dir });
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("old numbers from an idle session are ignored, and a new window is not", (t) => {
  sandbox(t);
  const used = () => readUsage(NOW).plans[0]!.windows[0]!.used;
  recordClaude(report(40, at(3)), NOW);
  recordClaude(report(25, at(3)), NOW);
  assert.equal(used(), 40);
  recordClaude(report(90, at(-2)), NOW);
  assert.equal(used(), 40);
  recordClaude(report(41, at(3)), NOW);
  assert.equal(used(), 41);
  recordClaude(report(2, at(8)), NOW);
  assert.equal(used(), 2);
  recordClaude({}, NOW);
  assert.equal(used(), 2);
});

test("a window past its reset reads as unused", (t) => {
  sandbox(t);
  recordClaude(report(80, at(1)), NOW);
  assert.deepEqual(readUsage(NOW + 2 * 3600_000).plans[0]!.windows, [{ name: "5-hour", used: 0, resets: "" }]);
});

test("Antigravity's report becomes percent used, and an unexpected one is not a crash", () => {
  const plans = parseAntigravity(JSON.stringify({ command: { data: { groups: [
    { name: "Gemini Models", buckets: [{ window: "weekly", remaining_fraction: 0.25, reset_time: "2026-12-23T00:00:00Z" }, { window: "5h" }] },
  ] } } }));
  assert.deepEqual(plans, [{ name: "Gemini (Antigravity)", windows: [
    { name: "5-hour", used: null, resets: "" }, { name: "Weekly", used: 75, resets: "2026-12-23T00:00:00Z" },
  ] }]);
  assert.equal(parseAntigravity("Please sign in"), null);
});

test("connecting keeps the user's status line working, and disconnecting restores it exactly", (t) => {
  const dir = sandbox(t);
  const file = path.join(dir, "real.json");
  const original = { theme: "dark", statusLine: { type: "command", command: "cat >/dev/null; printf '%s' \"it's mine\"", padding: 1 } };
  fs.writeFileSync(file, JSON.stringify(original));
  fs.symlinkSync(file, path.join(dir, "settings.json"));
  connectClaude();
  assert.equal(connectClaude(), "Already connected");

  const { command } = JSON.parse(fs.readFileSync(file, "utf8")).statusLine;
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const run = spawnSync(command.replace(/^hive/, `'${process.execPath}' '${cli}'`), {
    shell: true, input: JSON.stringify(report(33, Math.floor(Date.now() / 1000) + 3600)), encoding: "utf8",
  });
  assert.equal(run.stdout, "it's mine");
  assert.equal(readUsage().plans[0]!.windows[0]!.used, 33);

  disconnectClaude();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), original);
  assert.ok(fs.lstatSync(path.join(dir, "settings.json")).isSymbolicLink());
});

test("settings that aren't valid JSON are left alone", (t) => {
  const file = path.join(sandbox(t), "settings.json");
  fs.writeFileSync(file, "{ // mine\n}");
  assert.throws(() => connectClaude(), /left alone/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ // mine\n}");
});

test("almost full never reads as full", () => {
  assert.deepEqual([0, 0.2, 41.6, 99.5, 100].map(percent), ["0%", "1%", "42%", "99%", "100%"]);
});
