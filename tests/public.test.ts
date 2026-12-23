import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { stringify } from "yaml";
import { init } from "../src/init.ts";
import { pageOf, publicSide } from "../src/public.ts";
import { markRead, prepare } from "../src/publish.ts";
import { Store } from "../src/store.ts";
import { project } from "./helpers.ts";

function setup(t: TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hive-public-test-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [dev, release] = [path.join(dir, "dev"), path.join(dir, "release")];
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=p", "-c", "user.email=p@users.noreply.github.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const save = (name: string, text: string, message: string, cwd = dev) => {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    fs.writeFileSync(path.join(cwd, name), text);
    git(cwd, "add", "-A");
    git(cwd, "commit", "-qm", message);
  };
  fs.mkdirSync(dev);
  git(dev, "init", "-q", "-b", "main");
  init(dev, { name: "Orchard", prefix: "ORC" });
  git(dir, "init", "-q", "--bare", "remote.git");
  return { dir, dev, release, git, save, look: () => publicSide(new Store(dev))! };
}

test("a project without a public side has nothing to compare", (t) => {
  assert.equal(publicSide(project(t)), null);
});

test("a release is followed from the first change to the push", (t) => {
  const { dir, dev, release, git, save, look } = setup(t);
  save("hive/publish/config.yml", stringify({ to: "../release", files: ["src/"] }), "Settings");
  save("src/a.ts", "a", "ORC-001 Plant the first tree");
  save("notes.md", "private", "ORC-002 Notes nobody else sees");
  const names = () => look().files.map(({ name, change }) => `${change} ${name}`);

  assert.equal(look().stage, "behind");
  assert.equal(look().public.last, null);
  assert.deepEqual(names(), ["add src/a.ts"]);
  // Work on files that stay private isn't waiting for a release.
  assert.deepEqual(look().commits.map(({ text, tickets }) => [text, tickets]), [["ORC-001 Plant the first tree", ["ORC-001"]]]);

  prepare(dev, { hive: ["hive"] });
  assert.equal(look().stage, "prepared");
  markRead(dev);
  assert.equal(look().stage, "read");
  git(release, "add", "-A");
  git(release, "commit", "-qm", "First release");
  git(release, "tag", "v1");
  assert.equal(look().stage, "committed");
  git(release, "remote", "add", "origin", path.join(dir, "remote.git"));
  git(release, "push", "-q", "--no-verify", "-u", "origin", "main");
  const done = look();
  assert.deepEqual([done.stage, done.public.version, done.public.since, done.files, done.commits, done.problem], ["current", "v1", 0, [], [], ""]);

  save("src/a.ts", "a2", "ORC-003 Prune it");
  save("src/b.ts", "b", "Another");
  assert.deepEqual([look().stage, names()], ["behind", ["change src/a.ts", "add src/b.ts"]]);
  assert.deepEqual(look().commits.map(({ text }) => text), ["Another", "ORC-003 Prune it"]);

  // Preparing again doesn't lose track of where the public version came from.
  prepare(dev, { hive: ["hive"] });
  assert.deepEqual([look().stage, look().commits.length], ["prepared", 2]);
  // A copy that is no longer the newest has to be prepared again.
  save("src/c.ts", "c", "One more");
  assert.deepEqual([look().stage, look().commits.length], ["behind", 3]);
  fs.writeFileSync(path.join(dev, "src/c.ts"), "unsaved");
  assert.equal(look().dev.unsaved, 1);
});

test("a public repository that is worked on directly is compared with what was pushed", (t) => {
  const { dir, dev, release, git, save, look } = setup(t);
  fs.appendFileSync(path.join(dev, "hive/config.yml"), "public: ../release\n");
  assert.match(look().problem, /isn't a git repository/);
  fs.mkdirSync(release);
  git(release, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(release, "game.c"), "1");
  assert.deepEqual([look().stage, look().generated, look().files], ["behind", false, [{ name: "game.c", change: "add" }]]);
  save("game.c", "1", "ORC-004 Start", release);
  assert.deepEqual([look().stage, look().commits.length, look().files.length], ["committed", 1, 1]);
  git(release, "remote", "add", "origin", path.join(dir, "remote.git"));
  git(release, "push", "-q", "-u", "origin", "main");
  assert.deepEqual([look().stage, look().commits, look().files], ["current", [], []]);
});

test("broken settings are reported, not thrown", (t) => {
  const { save, look } = setup(t);
  save("hive/publish/config.yml", "files: [nothing/]\n", "Settings");
  assert.match(look().problem, /nothing committed matches nothing\//);
});

test("a remote's address leads to its page, and only when it has one", () => {
  const host = "github.com";
  for (const remote of ["git@github.com:me/x.git", "https://github.com/me/x.git", `https://me:secret@${host}/me/x`, "ssh://git@github.com/me/x.git"]) {
    assert.equal(pageOf(remote), "https://github.com/me/x");
  }
  for (const remote of ["", "/srv/x.git", "myhost:me/x.git", "javascript:alert(1)"]) assert.equal(pageOf(remote), "");
});

test("looking never takes git's lock, so it can't get in the way of a commit", (t) => {
  const { dev, git, save, look } = setup(t);
  save("hive/publish/config.yml", stringify({ to: "../release", files: ["src/"] }), "Settings");
  save("src/a.ts", "a", "Start");
  const index = path.join(dev, ".git/index");
  // A file with a new time makes a plain `git status` lock the index and write it again.
  const touch = () => fs.utimesSync(path.join(dev, "src/a.ts"), new Date(), new Date(Date.now() - 60_000));
  const before = fs.readFileSync(index);
  touch();
  look();
  assert.ok(before.equals(fs.readFileSync(index)));
  git(dev, "status");
  assert.ok(!before.equals(fs.readFileSync(index)), "a plain status would have written it");
});
