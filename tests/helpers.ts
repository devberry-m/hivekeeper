import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { init } from "../src/init.ts";
import { Store } from "../src/store.ts";

export const CLAUDE = { name: "claude-code/opus", session: "aaaa1111" };
export const OTHER = { name: "claude-code/opus", session: "bbbb2222" };
export const HUMAN = { name: "human", session: "" };

export function project(t: TestContext): Store {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hive-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  init(root, { name: "Demo", prefix: "HK" });
  return new Store(root, () => new Date("2026-12-22T01:02:03Z"));
}
