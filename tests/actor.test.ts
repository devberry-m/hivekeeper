import assert from "node:assert/strict";
import { test } from "node:test";
import { detectActor } from "../src/actor.ts";

test("each tool is recognised from its own session, and a name can be added", () => {
  const codex = { CODEX_THREAD_ID: "0199aaaa-1111" };
  assert.deepEqual(detectActor(undefined, codex), { name: "codex", session: "0199aaaa" });
  assert.deepEqual(detectActor("codex/gpt-6", codex), { name: "codex/gpt-6", session: "0199aaaa" });
  assert.notEqual(detectActor(undefined, { CODEX_THREAD_ID: "0288bbbb-2222" }).session, detectActor(undefined, codex).session);
  assert.equal(detectActor(undefined, { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "cccc3333" }).name, "claude-code");
  assert.equal(detectActor(undefined, { ANTIGRAVITY_CONVERSATION_ID: "dddd4444" }).name, "antigravity");
  assert.deepEqual(detectActor(undefined, {}), { name: "human", session: "" });
});
