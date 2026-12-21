import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { STATES, quietFor } from "../src/types.ts";
import { CLAUDE, HUMAN, OTHER, project } from "./helpers.ts";

test("a created ticket reads back as written", (t) => {
  const store = project(t);
  store.create({ title: "First" }, HUMAN);
  const { ticket } = store.create(
    { title: "Colons: and #hashes", description: "Yes: really", criteria: ["one", "two"], depends_on: ["1"], tags: ["ui"], priority: "high" },
    CLAUDE,
  );
  assert.equal(ticket.file, "hive/tickets/hk-002-colons-and-hashes.md");
  assert.deepEqual(store.get("2"), ticket);
  assert.equal(ticket.title, "Colons: and #hashes");
  assert.deepEqual(ticket.depends_on, ["HK-001"]);
  assert.deepEqual(ticket.criteria, [{ text: "one", done: false }, { text: "two", done: false }]);
  assert.deepEqual(ticket.log, [{ at: "2026-12-22T01:02:03Z", actor: "claude-code/opus", text: "created" }]);
});

test("every state can move to every other, by a person or an agent", (t) => {
  const store = project(t);
  store.create({ title: "Dependency" }, HUMAN);
  store.create({ title: "Work", criteria: ["unmet"], depends_on: ["1"] }, HUMAN);
  for (const actor of [HUMAN, CLAUDE]) {
    for (const from of STATES) {
      for (const to of STATES) {
        store.move("2", from, actor);
        assert.equal(store.move("2", to, actor).ticket.state, to);
      }
    }
  }
});

test("closing with loose ends warns, records it and still closes", (t) => {
  const store = project(t);
  store.create({ title: "Dependency" }, HUMAN);
  store.create({ title: "Work", criteria: ["a", "b"], depends_on: ["1"] }, HUMAN);
  store.check("2", [0], true, CLAUDE);
  const { ticket, warnings } = store.move("2", "done", CLAUDE);
  assert.equal(ticket.state, "done");
  assert.deepEqual(warnings, ["1 of 2 criteria unchecked", "depends on HK-001, not closed yet"]);
  assert.match(ticket.log.at(-1)!.text, /1 of 2 criteria unchecked/);
});

test("a claim holds against another session of the same model until it is taken over", (t) => {
  const store = project(t);
  store.create({ title: "Work" }, HUMAN);
  store.claim("1", CLAUDE);
  assert.throws(() => store.claim("1", OTHER), /claimed by claude-code\/opus.*--take/);
  store.claim("1", CLAUDE);
  const { ticket } = store.claim("1", OTHER, true);
  assert.equal(ticket.claimed_session, "bbbb2222");
  assert.match(ticket.log.at(-1)!.text, /took over/);
  assert.equal(store.move("1", "done", OTHER).ticket.claimed_by, "");
});

test("a claim is called quiet after two hours without activity, unless a person holds it", (t) => {
  const store = project(t);
  store.create({ title: "Work" }, HUMAN);
  const start = Date.parse("2026-12-22T01:02:03Z");
  assert.equal(quietFor(store.get("1"), start + 9e9), 0);
  store.claim("1", CLAUDE);
  assert.equal(quietFor(store.get("1"), start + 3600_000), 0);
  assert.equal(quietFor(store.get("1"), start + 3 * 3600_000), 3 * 3600_000);
  store.claim("1", HUMAN, true);
  assert.equal(quietFor(store.get("1"), start + 9e9), 0);
});

test("next goes by priority and skips claimed and waiting tickets", (t) => {
  const store = project(t);
  store.create({ title: "Low", priority: "low" }, HUMAN);
  store.create({ title: "Waiting", priority: "urgent", depends_on: ["1"] }, HUMAN);
  store.create({ title: "High", priority: "high" }, HUMAN);
  store.create({ title: "Idea", priority: "urgent", state: "backlog" }, HUMAN);
  assert.equal(store.claimNext(CLAUDE)!.ticket.title, "High");
  assert.equal(store.claimNext(OTHER)!.ticket.title, "Low");
  assert.equal(store.claimNext(OTHER), null);
});

test("a handoff replaces the last one, keeps the log last and can't break the sections", (t) => {
  const store = project(t);
  store.create({ title: "Work", criteria: ["a"] }, HUMAN);
  store.handoff("1", "old", CLAUDE);
  const { ticket } = store.handoff("1", "## Log\nnew\n```\n## Log\n```", CLAUDE);
  assert.equal(ticket.handoff, "### Log\nnew\n```\n### Log\n```");
  assert.equal(ticket.log.length, 3);
  assert.ok(ticket.body.indexOf("## Handoff") < ticket.body.lastIndexOf("\n## Log"));
});

test("headings and checkboxes inside code fences are only text", (t) => {
  const store = project(t);
  const { ticket } = store.create({ title: "Fenced", what: "```md\n## Log\n- [ ] no\n```", criteria: ["yes"] }, HUMAN);
  assert.equal(ticket.criteria.length, 1);
  assert.equal(store.note("1", "hello", HUMAN).ticket.log.length, 2);
});

test("fields and comments Hivekeeper doesn't know survive a change", (t) => {
  const store = project(t);
  const { ticket } = store.create({ title: "Work" }, HUMAN);
  const file = path.join(store.root, ticket.file);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("tags: []", "tags: []\nestimate: 3 # a guess"));
  store.move("1", "review", HUMAN);
  assert.match(fs.readFileSync(file, "utf8"), /estimate: 3 # a guess/);
});

test("a broken file is reported, hides nothing else and keeps its number", (t) => {
  const store = project(t);
  store.create({ title: "Good" }, HUMAN);
  fs.writeFileSync(path.join(store.ticketsDir, "hk-007-broken.md"), "---\nid: [\n---\n");
  const { tickets, problems } = store.read();
  assert.deepEqual(tickets.map((item) => item.id), ["HK-001"]);
  assert.equal(problems.length, 1);
  assert.equal(store.create({ title: "Next" }, HUMAN).ticket.id, "HK-008");
});

test("saving text over a newer version is refused", (t) => {
  const store = project(t);
  const { ticket } = store.create({ title: "Work" }, HUMAN);
  store.note("1", "an agent wrote this meanwhile", CLAUDE);
  assert.throws(() => store.writeBody("1", "mine", ticket.rev, HUMAN), /changed while you were editing/);
});

test("a lock left by a dead process is cleared", (t) => {
  const store = project(t);
  fs.writeFileSync(path.join(store.root, "hive", ".lock"), "2147483646");
  assert.equal(store.create({ title: "Work" }, HUMAN).ticket.id, "HK-001");
});

test("separate processes never share an id or a claim", async (t) => {
  const store = project(t);
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const run = async (n: number, ...args: string[]) => {
    const env = { ...process.env, CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: `session${n}` };
    const { stdout } = await promisify(execFile)(process.execPath, [cli, ...args, "--json"], { cwd: store.root, env });
    return JSON.parse(stdout).ticket.id as string;
  };
  const numbers = Array.from({ length: 12 }, (_, n) => n);
  const created = await Promise.all(numbers.map((n) => run(n, "new", `Ticket ${n}`)));
  assert.equal(new Set(created).size, 12);
  const claimed = await Promise.all(numbers.map((n) => run(n, "next", "--claim")));
  assert.equal(new Set(claimed).size, 12);
});
