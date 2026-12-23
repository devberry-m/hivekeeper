import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { guide } from "../src/guide.ts";
import { init, initNamed, initPublic } from "../src/init.ts";
import { keyOf } from "../src/projects.ts";
import { Store } from "../src/store.ts";
import { HUMAN, project } from "./helpers.ts";

function folder(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hive-init-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("init can run again without changing anything", (t) => {
  assert.deepEqual(init(project(t).root, {}), []);
});

test("init keeps what is already in AGENTS.md and CLAUDE.md", (t) => {
  const { root } = project(t);
  fs.writeFileSync(path.join(root, "AGENTS.md"), "# Rules\n\nBe kind.\n");
  fs.writeFileSync(path.join(root, "CLAUDE.md"), "Mine.\n");
  init(root, {});
  assert.match(fs.readFileSync(path.join(root, "AGENTS.md"), "utf8"), /^# Rules\n\nBe kind\.\n\n<!-- hivekeeper:start/);
  assert.equal(fs.readFileSync(path.join(root, "CLAUDE.md"), "utf8"), "@AGENTS.md\n\nMine.\n");
});

test("init leaves a CLAUDE.md symlink to AGENTS.md alone", (t) => {
  const { root } = project(t);
  fs.rmSync(path.join(root, "CLAUDE.md"));
  fs.symlinkSync("AGENTS.md", path.join(root, "CLAUDE.md"));
  assert.deepEqual(init(root, {}), []);
});

test("the guide follows the git setting", () => {
  assert.match(guide({ name: "Demo", prefix: "HK", git: "agents" }), /merge the branch and push/);
  assert.match(guide({ name: "Demo", prefix: "HK", git: "off" }), /Don't commit, merge or push/);
  assert.doesNotMatch(guide({ name: "Demo", prefix: "HK", git: "off" }), /public side/);
  assert.match(guide({ name: "Demo", prefix: "HK", git: "off" }, true), /Never edit the public side/);
});

test("a new project gets a private dev/ in git, named after the project", (t) => {
  const dir = path.join(folder(t), "orchard");
  const { root } = initNamed(dir, {}, HUMAN);
  assert.equal(root, path.join(dir, "dev"));
  assert.deepEqual(new Store(root).config, { name: "orchard", prefix: "ORCH", git: "off" });
  assert.ok(fs.existsSync(path.join(root, ".git")));
  assert.ok(fs.existsSync(path.join(root, "hive/publish/config.yml")));
  assert.deepEqual(fs.readdirSync(dir).sort(), ["AGENTS.md", "CLAUDE.md", "dev"]);
  assert.deepEqual(initNamed(dir, {}, HUMAN).written, []);
  // Plain init in the private side uses the project's name as well, however that folder is spelled.
  for (const [folder, name] of [["meadow/dev", "meadow"], ["barn/DEV", "barn"], ["pond/pond-DEV", "pond"], ["fields/web-dev", "web-dev"]] as const) {
    const root = path.join(dir, "..", folder);
    fs.mkdirSync(root, { recursive: true });
    init(root, {});
    assert.equal(new Store(root).config.name, name);
  }
});

test("a new title changes nothing else, and the project keeps its address", (t) => {
  const { root } = project(t);
  const file = path.join(root, "hive/config.yml");
  const [before, key] = [fs.readFileSync(file, "utf8"), keyOf(root)];
  new Store(root).rename("  Orchard:  the #1 app ");
  assert.equal(new Store(root).config.name, "Orchard: the #1 app");
  assert.equal(fs.readFileSync(file, "utf8").replace(/^name: .*$/m, "name: Demo"), before);
  assert.equal(keyOf(root), key);
  assert.throws(() => new Store(root).rename(" "), /needs a name/);
});

test("an empty clone keeps its remote when it gets its two sides", (t) => {
  const dir = folder(t);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["remote", "add", "origin", "https://example.com/x.git"], { cwd: dir });
  const { root } = initPublic(dir, {}, HUMAN);
  assert.match(execFileSync("git", ["remote", "-v"], { cwd: root, encoding: "utf8" }), /example\.com/);
  assert.equal(fs.existsSync(path.join(dir, ".git")), false);
});

test("files that are already there aren't moved: a ticket covers it, and moving them by hand finishes the job", (t) => {
  const dir = folder(t);
  fs.writeFileSync(path.join(dir, "app.ts"), "x");
  assert.throws(() => initNamed(dir, {}, HUMAN), /already has files/);
  const { root, ticket } = initPublic(dir, { name: "Orchard" }, HUMAN);
  assert.equal(root, dir);
  assert.match(ticket!.title, /dev\/ and release\//);
  assert.equal(initPublic(dir, {}, HUMAN).ticket!.id, ticket!.id);
  assert.equal(new Store(dir).read().tickets.length, 1);

  const inside = fs.readdirSync(dir);
  fs.mkdirSync(path.join(dir, "dev"));
  for (const name of inside) fs.renameSync(path.join(dir, name), path.join(dir, "dev", name));
  const split = initPublic(dir, {}, HUMAN);
  assert.equal(split.root, path.join(dir, "dev"));
  assert.equal(split.ticket, undefined);
  assert.equal(new Store(split.root).get(ticket!.id).title, ticket!.title);
  assert.ok(split.written.includes("hive/publish/config.yml"));
});
