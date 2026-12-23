import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { pace, percent, type Usage } from "../src/types.ts";
import { parseAntigravity, parseClaude, parseCodex } from "../src/usage.ts";

const limit = (group: string, used: number, resets: string, model?: string) => ({
  kind: group, group, percent: used, resets_at: resets, scope: model ? { model: { display_name: model } } : null,
});
const claudeSays = (...limits: object[]) =>
  ['{"type":"system"}', JSON.stringify({ type: "assistant", usage_report: { rate_limits: { limits } } }), '{"type":"result"}'].join("\n");

test("Claude's report becomes windows, with a model's own limit named", () => {
  assert.deepEqual(parseClaude(claudeSays(
    limit("session", 31, "2026-12-22T01:10:00+00:00"), limit("weekly", 30, "2026-12-26T08:00:00+00:00"), limit("weekly", 41, "2026-12-26T08:00:00+00:00", "Fable"),
  )), [{ name: "Claude", windows: [
    { name: "5-hour", used: 31, resets: "2026-12-22T01:10:00Z" },
    { name: "Weekly", used: 30, resets: "2026-12-26T08:00:00Z" },
    { name: "Weekly Fable", used: 41, resets: "2026-12-26T08:00:00Z" },
  ] }]);
});

test("Antigravity's report becomes percent used", () => {
  assert.deepEqual(parseAntigravity(JSON.stringify({ command: { data: { groups: [
    { name: "Gemini Models", buckets: [{ window: "weekly", remaining_fraction: 0.25, reset_time: "2026-12-23T00:00:00Z" }, { window: "5h" }] },
  ] } } })), [{ name: "Antigravity: Gemini", windows: [
    { name: "5-hour", used: null, resets: "" }, { name: "Weekly", used: 75, resets: "2026-12-23T00:00:00Z" },
  ] }]);
});

test("an unexpected report is not a crash", () => {
  for (const text of ["", "Please sign in", "{}", '{"usage_report":null}', claudeSays()]) {
    assert.equal(parseClaude(text), null);
    assert.equal(parseCodex(text), null);
    assert.equal(parseAntigravity(text), null);
  }
});

test("tools are asked once, failures keep the last numbers, and past windows read as unused", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hive-usage-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const tool = (body: string) => fs.writeFileSync(path.join(dir, "claude"), `#!/bin/sh\necho x >> "${dir}/asked"\n${body}\n`, { mode: 0o755 });
  // Only this folder is on the PATH, so no real tool can be reached.
  const usage = async (...args: string[]): Promise<Usage> => {
    const env = { PATH: dir, XDG_CACHE_HOME: dir, HOME: dir };
    return JSON.parse((await promisify(execFile)(process.execPath, [cli, "usage", "--json", ...args], { env, cwd: dir })).stdout);
  };

  tool("exit 1");
  assert.match((await usage()).hints.join(), /^Claude: couldn't read/);
  tool(`while read -r l; do echo "$l"; done <<'X'\n${claudeSays(limit("session", 50, "2020-01-01T00:00:00Z"), limit("weekly", 60, "2999-01-01T00:00:00Z"))}\nX`);
  const windows = [{ name: "5-hour", used: 0, resets: "" }, { name: "Weekly", used: 60, resets: "2999-01-01T00:00:00Z" }];
  assert.deepEqual((await usage()).plans[0]!.windows, windows);
  await usage();
  assert.equal(fs.readFileSync(path.join(dir, "asked"), "utf8"), "x\nx\n");
  tool("exit 1");
  const after = await usage("--refresh");
  assert.deepEqual(after.plans[0]!.windows, windows);
  assert.deepEqual(after.hints, []);

  fs.writeFileSync(path.join(dir, "codex"), `#!/bin/sh
[ "$1" = app-server ] || exit 1
read -r init
echo '{"id":1,"result":{}}'
read -r ready
read -r request
case "$request" in
  *account/rateLimits/read*) echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":80,"windowDurationMins":300,"resetsAt":1}}}}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const codex = (await usage()).plans.find(plan => plan.name === "Codex");
  assert.deepEqual(codex?.windows, [{ name: "5-hour", used: 0, resets: "" }]);
  fs.unlinkSync(path.join(dir, "codex"));
  assert.deepEqual((await usage("--refresh")).plans.find(plan => plan.name === "Codex"), codex);
});

test("almost full never reads as full", () => {
  assert.deepEqual([0, 0.2, 41.6, 99.5, 100].map(percent), ["0%", "1%", "42%", "99%", "100%"]);
});

test("Codex lists separate limits without repeating the legacy bucket", () => {
  const primary = { usedPercent: 32, windowDurationMins: 300, resetsAt: 1800000000 };
  const rateLimits = { primary };
  const result = { rateLimits, rateLimitsByLimitId: {
    codex: rateLimits, other: { limitName: "Other", secondary: { usedPercent: 0, windowDurationMins: 10080 } },
  } };
  assert.deepEqual(parseCodex(JSON.stringify({ id: 2, result })), [
    { name: "Codex", windows: [{ name: "5-hour", used: 32, resets: "2027-01-15T08:00:00Z" }] },
    { name: "Codex: Other", windows: [{ name: "Weekly", used: 0, resets: "" }] },
  ]);
  assert.equal(parseCodex('{"id":2,"result":{"rateLimits":{"primary":null}}}'), null);
});

test("pace compares what is used with the time that has passed", () => {
  const now = Date.parse("2026-01-10T12:00:00Z");
  const inHours = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
  // Two and a half of five hours in, with a quarter used: half will be left.
  assert.deepEqual(pace({ name: "5-hour", used: 25, resets: inHours(2.5) }, now), { passed: 50, expected: 50, out: "" });
  // Half a week in, with three quarters used: the rest lasts a third as long again.
  assert.deepEqual(pace({ name: "Weekly Fable", used: 75, resets: inHours(84) }, now), { passed: 50, expected: 150, out: inHours(28) });
  assert.equal(pace({ name: "Weekly", used: 1, resets: inHours(167) }, now)!.expected, null);
  assert.equal(pace({ name: "Weekly", used: 100, resets: inHours(84) }, now)!.out, "");
  assert.equal(pace({ name: "Weekly", used: 0, resets: "" }, now), null);
  assert.equal(pace({ name: "Monthly", used: 5, resets: inHours(5) }, now), null);
});
