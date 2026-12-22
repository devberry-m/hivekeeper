import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { keyOf, listProjects, notice, remember } from "../src/projects.ts";
import { serve } from "../src/server.ts";
import { CLAUDE, project } from "./helpers.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const hive = async (cwd: string, ...args: string[]) => (await promisify(execFile)(process.execPath, [cli, ...args], { cwd })).stdout;

test("one board serves several projects without mixing them", async (t) => {
  const [first, second] = [project(t), project(t)];
  remember(second.root);
  const board = await serve(first, 0);
  t.after(() => board.close());
  const at = (path: string) => new URL(`/api/p/${keyOf(second.root)}${path}`, board.url);
  const events = (await fetch(at("/events"))).body!.pipeThrough(new TextDecoderStream()).getReader();
  await events.read();

  const headers = { "content-type": "application/json" };
  assert.equal((await fetch(at("/tickets"), { method: "POST", headers, body: '{"title":"In the second"}' })).status, 201);
  assert.match((await events.read()).value!, /event: change/);
  await events.cancel();
  assert.equal(first.read().tickets.length, 0);
  assert.equal(second.get("1").title, "In the second");
  assert.equal((await fetch(new URL("/api/p/nothing-000000/board", board.url))).status, 404);
  assert.equal((await fetch(new URL("/api/p/..%2F..%2Fetc/board", board.url))).status, 404);
});

test("the list counts what waits, skips deleted folders and survives a broken project", (t) => {
  const [good, broken, gone, copy] = [project(t), project(t), project(t), project(t)];
  good.create({ title: "Look at this", state: "review" }, CLAUDE);
  for (const store of [good, broken, gone]) notice(store.root);
  fs.writeFileSync(path.join(broken.root, "hive", "config.yml"), "prefix: 1-2");
  fs.rmSync(gone.root, { recursive: true });
  // What a git worktree has in place of a .git folder.
  fs.writeFileSync(path.join(copy.root, ".git"), "gitdir: elsewhere");
  notice(copy.root);

  const listed = new Map(listProjects().map((item) => [item.key, item]));
  assert.equal(listed.get(keyOf(good.root))!.waiting, 1);
  assert.match(listed.get(keyOf(broken.root))!.problem, /prefix/);
  assert.ok(!listed.has(keyOf(gone.root)));
  assert.ok(!listed.has(keyOf(copy.root)));
});

test("a second project joins the board that is already running", async (t) => {
  const [first, second] = [project(t), project(t)];
  const child = execFile(process.execPath, [cli, "board", "--no-open", "--port", "0"], { cwd: first.root });
  const ended = new Promise((resolve) => child.once("exit", resolve));
  t.after(() => child.kill());
  await new Promise((resolve) => child.stdout!.once("data", resolve));
  const said = await hive(second.root, "board", "--no-open");
  assert.match(said, new RegExp(`already running: http://127\\.0\\.0\\.1:\\d+/p/${keyOf(second.root)}/`));
  assert.equal((await fetch(said.split(": ")[1]!.trim().replace("/p/", "/api/p/") + "board")).status, 200);
  assert.match(await hive(second.root, "board", "--stop"), /Stopped/);
  await ended;
  assert.match(await hive(second.root, "board", "--stop"), /isn't running/);
});
