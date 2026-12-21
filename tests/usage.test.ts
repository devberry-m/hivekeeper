import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { percent, type Usage } from "../src/types.ts";
import { parseAntigravity, parseClaude } from "../src/usage.ts";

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
});

test("almost full never reads as full", () => {
  assert.deepEqual([0, 0.2, 41.6, 99.5, 100].map(percent), ["0%", "1%", "42%", "99%", "100%"]);
});
