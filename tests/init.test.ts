import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { guide } from "../src/guide.ts";
import { init } from "../src/init.ts";
import { project } from "./helpers.ts";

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
});
