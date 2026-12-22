import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { Store } from "../src/store.ts";
import { CLAUDE, HUMAN, OTHER, project } from "./helpers.ts";

function repository(t: TestContext) {
  const store = project(t);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: store.root, stdio: "pipe" });
  const save = () => { git("add", "-A"); git("commit", "-qm", "save"); };
  git("init", "-q", "-b", "main");
  return { store, git, save };
}

test("numbers used on another branch, or in a deleted ticket, aren't used again", (t) => {
  const { store, git, save } = repository(t);
  store.create({ title: "One" }, HUMAN);
  save();
  git("switch", "-qc", "side");
  const { ticket } = store.create({ title: "Two" }, HUMAN);
  save();
  fs.rmSync(path.join(store.root, ticket.file));
  save();
  git("switch", "-q", "main");
  assert.equal(store.create({ title: "Three" }, HUMAN).ticket.id, "HK-003");
});

test("tickets that are new or further along on another branch are shown until it is merged", (t) => {
  const { store, git, save } = repository(t);
  const later = new Store(store.root, () => new Date("2026-12-22T03:00:00Z"));
  store.create({ title: "One" }, HUMAN);
  save();
  assert.deepEqual(store.elsewhere(), { tickets: [], clashes: [] });
  git("switch", "-qc", "side");
  later.claim("1", CLAUDE);
  later.create({ title: "Two" }, HUMAN);
  save();
  git("switch", "-q", "main");

  assert.deepEqual(store.elsewhere().tickets.map((item) => [item.id, item.state, item.branch]).sort(), [["HK-001", "doing", "side"], ["HK-002", "ready", "side"]]);
  assert.equal(store.get("1").state, "ready");
  assert.equal(store.next(), undefined);
  assert.throws(() => store.get("2"), /only on the branch side/);
  assert.match(store.claim("1", OTHER).warnings.join(), /claimed by claude-code\/opus on the branch side/);
  git("checkout", "-q", ".");
  git("merge", "-q", "side");
  assert.deepEqual(store.elsewhere(), { tickets: [], clashes: [] });
});

test("a worktree's uncommitted work counts, in both directions", (t) => {
  const { store, git, save } = repository(t);
  store.create({ title: "One" }, HUMAN);
  store.create({ title: "Two" }, HUMAN);
  save();
  const folder = path.join(store.root, "..", `${path.basename(store.root)}-tree`);
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  git("worktree", "add", "-q", "-b", "tree", folder);
  const tree = new Store(folder, () => new Date("2026-12-22T03:00:00Z"));
  assert.equal(tree.claimNext(CLAUDE)!.ticket.id, "HK-001");
  assert.equal(store.claimNext(OTHER)!.ticket.id, "HK-002");
  assert.equal(tree.create({ title: "Three" }, HUMAN).ticket.id, "HK-003");
  assert.equal(store.create({ title: "Four" }, HUMAN).ticket.id, "HK-004");
});

test("one number for two tickets is reported before the merge", (t) => {
  const { store, git, save } = repository(t);
  save();
  git("switch", "-qc", "side");
  const { ticket } = store.create({ title: "Mine" }, HUMAN);
  save();
  git("switch", "-q", "main");
  const file = path.join(store.root, "hive/tickets/hk-001-yours.md");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "---\nid: HK-001\nstate: ready\n---\n");
  const { tickets, clashes } = store.elsewhere();
  assert.deepEqual(tickets, []);
  assert.equal(clashes[0]!.file, ticket.file);
  assert.match(clashes[0]!.message, /HK-001 on branch side is a different ticket/);
});
