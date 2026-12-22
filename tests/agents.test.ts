import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { cleanEnv, installedAgents, startAgent } from "../src/agents.ts";
import { HUMAN, project } from "./helpers.ts";

/** Stands in for a terminal and the agents, and writes down how they were called. */
function fakeTools(t: TestContext, root: string): string {
  const before = { ...process.env };
  t.after(() => { process.env = before; });
  const bin = path.join(root, "bin dir");
  fs.mkdirSync(bin);
  const script = (name: string, text: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  script("terminal", 'cd / && exec "$@"');
  script("broken", "exit 3");
  script("agy", `{ pwd; printf '%s\\n' "$@" "$HIVE_ACTOR" "$CODEX_THREAD_ID"; } > "${root}/called"`);
  process.env.PATH = bin;
  process.env.HIVE_TERMINAL = "terminal";
  process.env.HIVE_ACTOR = "claude-code/opus";
  process.env.CODEX_THREAD_ID = "someone-else";
  return path.join(root, "called");
}

test("an agent opens in the project's folder with the ticket, as itself, and nothing else changes", async (t) => {
  const store = project(t);
  const { ticket } = store.create({ title: 'Quote "$(touch oops)"' }, HUMAN);
  const called = fakeTools(t, store.root);
  assert.deepEqual(installedAgents(), [{ id: "antigravity", name: "Antigravity" }]);

  const change = await startAgent(store, ticket.id, "antigravity");
  const [folder, flag, prompt, actor, thread] = fs.readFileSync(called, "utf8").split("\n");
  assert.equal(folder, fs.realpathSync(store.root));
  assert.equal(flag, "--prompt-interactive");
  assert.match(prompt!, /^Work on ticket HK-001 /);
  assert.deepEqual([actor, thread], ["", ""]);
  assert.equal(change.ticket.state, "ready");
  assert.equal(change.ticket.claimed_by, "");
  assert.match(change.ticket.log.at(-1)!.text, /opened Antigravity/);
});

test("a missing agent or a terminal that fails is explained, and not logged as started", async (t) => {
  const store = project(t);
  store.create({ title: "One" }, HUMAN);
  fakeTools(t, store.root);
  await assert.rejects(startAgent(store, "1", "codex"), /isn't installed/);
  await assert.rejects(startAgent(store, "1", "rm"), /is not an agent/);
  process.env.HIVE_TERMINAL = "broken";
  await assert.rejects(startAgent(store, "1", "antigravity"), /stopped with code 3.*agy --prompt-interactive/);
  process.env.HIVE_TERMINAL = "";
  await assert.rejects(startAgent(store, "1", "antigravity"), /HIVE_TERMINAL/);
  assert.equal(store.get("1").log.length, 1);
});

test("a new process keeps sign-in settings but not the session it came from", () => {
  assert.deepEqual(Object.keys(cleanEnv({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "a", CLAUDE_CODE_USE_BEDROCK: "1", CODEX_HOME: "/x", CODEX_THREAD_ID: "b", PATH: "/bin" })),
    ["CLAUDE_CODE_USE_BEDROCK", "CODEX_HOME", "PATH"]);
});
