/**
 * Fills a project's public repository from the last commit of its private one. It never commits or pushes.
 *
 * Settings live in the private repository, in hive/publish/:
 *   config.yml         where to publish, and what. Everything else stays private
 *   files/             the public repository's own files, copied over the top
 *   private-words.txt  one per line. None may appear in anything published
 *   last.yml           what was prepared, to tell this tool's output from someone's edits
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse, stringify } from "yaml";
import { HiveError, Store, isProject } from "./store.ts";

export const SETTINGS = "hive/publish";
export const OVERLAY = `${SETTINGS}/files/`;

/** What is wrong, how it looks, and what only looks like it. */
const LEAKS: [string, RegExp, RegExp?][] = [
  [
    "an email address",
    /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi,
    /@(?:users\.noreply\.github\.com|(?:[\w-]+\.)*example\.(?:com|org))$|^git@github\.com$|^noreply@/i,
  ],
  ["a home folder path", /(?:\/home\/|\/Users\/|[A-Z]:\\Users\\)[\w.-]+/g],
  ["a tailnet name", /[\w-]+\.ts\.net\b/gi],
  ["a private network address", /\b(?:10\.\d{1,3}|192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g],
  ["a key or token", /\b(?:sk-[\w-]{20,}|gh[pousr]_\w{20,}|AKIA[A-Z0-9]{16})\b|-----BEGIN [A-Z ]*PRIVATE KEY/g],
  ["a Claude session link", /claude\.ai\/code\/session_/g],
];

/** Wording that tells how something came about. A pattern can't judge meaning, so this only points a reader at it. */
const TALK = new RegExp([
  "as (?:requested|discussed|agreed)",
  "(?:you|the user|we|I)(?:'ve| have| had)? (?:asked|wanted|decided|agreed|discussed|requested|preferred|considered|rejected)",
  "(?:your|the user's) (?:request|feedback|preference|suggestion)",
  "(?:Claude|Codex|Gemini|the agent|the AI|the assistant) (?:suggested|proposed|recommended|decided|thought)",
  "(?:our|an earlier|the earlier|the previous) (?:session|chat|conversation|discussion)",
].map((phrase) => `\\b${phrase}\\b`).join("|"), "i");

export const STARTER = `# What hive publish puts in the public repository. Everything not listed stays private, and hive/ always does.
to: ../release
# Files, and folders with a slash at the end. Such as: [README.md, LICENSE, src/]
files: []
# Run in the public copy after filling it. Such as: npm ci && npm test
check: ""
# More settings, when you need them:
#   branch: main        the only branch to publish from
#   private: [notes/]   left out on purpose, so hive publish stops mentioning it
#   harmless: []        text that looks like a private detail and isn't
# hive/publish/files/ holds files only the public side has, such as a public README.
# hive/publish/private-words.txt lists words that must never be published, one per line.
`;

const signpost = (dev: string) => `# Generated folder

This is the public side of a project, made from \`${dev}\` by \`hive publish\`. Don't edit anything here: a change made
here never reaches the private side, and the next release would undo it. Work in \`${dev}\`, which has the tickets too.

Committing and pushing here publishes. Do that only when the user asks, with a message written for the public.
This file isn't part of the public repository.
`;

interface Settings {
  to: string;
  files: string[];
  branch: string;
  check: string;
  private: string[];
  harmless: string[];
}

/** Trees are git's names for a folder's content: equal trees mean equal files, in any repository. */
interface Last {
  /** The private commit it came from. */
  from: string;
  /** What the public repository had committed at that time. */
  base: string | null;
  /** Everything prepared so far, the newest last. */
  trees: string[];
  /** Those whose text someone has read, and found fit for the public. */
  read: string[];
  /** The private commit each tree came from. */
  made: Record<string, string>;
}

interface Entry {
  mode: string;
  content: Buffer;
  sha: string;
}

export interface Prepared {
  target: string;
  files: number;
  /** Files the next commit would change. */
  changes: number;
  checked: boolean;
  /** Committed files that are in no list. */
  unlisted: string[];
  /** New lines that sound like a discussion or name a ticket. */
  wording: string[];
  /** Whether this exact content has been read already. */
  read: boolean;
  notes: string[];
}

export const publishes = (root: string) => fs.existsSync(path.join(root, SETTINGS, "config.yml"));

/** The private side of a public repository that `hive publish` has filled, wherever that is. */
export function devOf(folder: string): string | null {
  try {
    const top = git(folder, "rev-parse", "--show-toplevel");
    const dev = path.resolve(top, git(top, "config", "--local", "--get", "hivekeeper.dev"));
    return isProject(dev) ? dev : null;
  } catch {
    return null;
  }
}

/** `hive` is the command the public repository's push hook runs. */
export function prepare(root: string, { adopt = false, hive }: { adopt?: boolean; hive: string[] }): Prepared {
  const settings = readSettings(root);
  const target = path.resolve(root, settings.to);
  if (target === root || root.startsWith(target + path.sep)) throw new HiveError(`${SETTINGS}/config.yml: "to" must be a folder of its own`);

  // Tickets are never published, so an unsaved ticket is no reason to stop.
  if (git(root, "status", "--porcelain", "--", ".", ":!hive/tickets", ":!hive/reviews", `:!${SETTINGS}/last.yml`)) {
    throw new HiveError("commit your changes first. Only committed files are published");
  }
  const branch = git(root, "branch", "--show-current");
  if (branch !== settings.branch) {
    throw new HiveError(`publish from ${settings.branch}, not ${branch || "a detached commit"}. Merge first, or its fixes never reach ${settings.branch}`);
  }

  const { files, unlisted } = choose(root, settings);
  const leaks = leakFinder(root, settings);
  const problems = [...files].flatMap(([name, file]) => {
    if (file.mode === "120000") return [`${name}: a link, which could point at anything`];
    if (file.mode === "160000") return [`${name}: a submodule, which can't be copied`];
    return [...leaks(`file name ${name}`, name), ...leaks(name, file.content.toString("latin1"))];
  });
  if (problems.length) throw new HiveError(`nothing was published. Look at:\n  ${problems.join("\n  ")}`);

  if (!fs.existsSync(path.join(target, ".git"))) {
    if (fs.existsSync(target) && fs.readdirSync(target).length) throw new HiveError(`${settings.to} has files in it but isn't a git repository`);
    fs.mkdirSync(target, { recursive: true });
    git(target, "init", "-q", "-b", "main");
  }

  const last = readLast(root);
  const wanted = treeOfFiles(root, files);
  const committed = attempt(() => git(target, "rev-parse", "-q", "--verify", "HEAD^{tree}"));
  const present = treeOfFolder(target);
  if (present !== wanted) {
    // Only ever overwrite what this tool wrote: a release, or its own output that nobody has committed yet.
    if (committed && !last.trees.includes(committed) && committed !== last.base && !adopt) {
      throw new HiveError(
        `${settings.to} has commits that weren't made from here:${list(git(target, "log", "-3", "--format=%h %an: %s").split("\n"))}\n` +
        `Publishing now would change these files there:${list(difference(target, committed, files))}\n` +
        "Bring those commits into the private side first (git format-patch, then git am). If what is left to change is right, run: hive publish --adopt",
      );
    }
    const empty = git(target, "hash-object", "-t", "tree", "/dev/null");
    if (present !== (committed ?? empty) && !last.trees.includes(present)) {
      throw new HiveError(`${settings.to} has edits that aren't committed:${list(difference(target, present, files))}\nMake them in the private side instead, and discard them there`);
    }
    fill(target, present, files);
  }

  // Recorded before the checks below, so output that fails them can still be replaced next time.
  const trees = [...last.trees.filter((tree) => tree !== wanted), wanted];
  const from = git(root, "rev-parse", "HEAD");
  writeLast(root, { from, base: committed, trees, read: last.read, made: { ...last.made, [wanted]: from } });

  const notes = [...furnish(root, target, files, hive)];
  if (treeOfFolder(target) !== wanted) throw new HiveError(`some files are missing from ${settings.to}. Its .gitignore probably hides them`);
  if (settings.check) runCheck(settings, target, wanted, files);
  if (!git(root, "remote")) notes.push("The private side has no remote, so this computer holds the only full copy of the project");
  return {
    target,
    files: files.size,
    changes: git(target, "status", "--porcelain", "-uall").split("\n").filter(Boolean).length,
    checked: Boolean(settings.check),
    unlisted,
    wording: wordingIn(target, committed, files, ticketPattern(root), settings.harmless),
    read: last.read.includes(wanted),
    notes,
  };
}

/** Notes that the text of the prepared files, or of a commit made from them, has been read. Returns how many files that is. */
export function markRead(root: string, commit?: string): number {
  const target = path.resolve(root, readSettings(root).to);
  const last = readLast(root);
  const tree = attempt(() => (commit ? git(target, "rev-parse", "-q", "--verify", `${commit}^{tree}`) : treeOfFolder(target)));
  if (!tree || !last.trees.includes(tree)) {
    throw new HiveError(`${commit ?? "the public folder"} doesn't hold what hive publish prepared. Run hive publish, and read the result`);
  }
  writeLast(root, { ...last, read: [...last.read.filter((other) => other !== tree), tree] });
  return entries(git(target, "ls-tree", "-r", "-z", tree)).size;
}

const ticketPattern = (root: string) => new RegExp(`\\b${new Store(root).config.prefix}-\\d{3,}\\b`, "i");

function wordingIn(target: string, committed: string | null, files: Map<string, Entry>, ticket: RegExp, harmless: string[]): string[] {
  const before = committed ? entries(git(target, "ls-tree", "-r", "-z", committed)) : new Map<string, { sha: string }>();
  return [...files].flatMap(([name, { sha, content }]) => {
    const old = before.get(name)?.sha;
    if (old === sha || content.includes(0)) return []; // Unchanged, or not text.
    const known = new Set(old ? raw(target, "cat-file", "blob", old).toString("utf8").split("\n") : []);
    return content.toString("utf8").split("\n").flatMap((line, index) => {
      if (known.has(line)) return [];
      const found = (TALK.exec(line) ?? ticket.exec(line))?.[0];
      return found && !harmless.includes(found) ? [`${name}:${index + 1}: ${found}`] : [];
    });
  });
}

/**
 * Looks at the commits a push would make public. `pushed` is what git tells a pre-push hook: one line for each
 * branch or tag. Without it, the public repository's current branch is checked.
 */
export function checkPush(root: string, remote?: string, pushed?: string): string[] {
  const settings = readSettings(root);
  const target = path.resolve(root, settings.to);
  const leaks = leakFinder(root, settings);
  const { trees, read } = readLast(root);
  const ticket = ticketPattern(root);
  const problems = new Set<string>();
  const text = (where: string, message: string) => {
    if (ticket.test(message)) problems.add(`${where}: has a ticket number`);
    const talk = TALK.exec(message)?.[0];
    if (talk && !settings.harmless.includes(talk)) problems.add(`${where}: sounds like a discussion ("${talk}"). Say what changed instead`);
    for (const problem of leaks(where, message)) problems.add(problem);
  };
  const email = (where: string, address: string) => {
    if (!/noreply/i.test(address)) problems.add(`${where}: made with a real email address`);
  };

  const refs = pushed === undefined
    ? [{ name: "", sha: git(target, "rev-parse", "HEAD") }]
    : pushed.split("\n").filter(Boolean).map((line) => {
      const [, sha = "", name = ""] = line.split(" ");
      return { name, sha };
    });
  for (const { name, sha } of refs) {
    if (/^0+$/.test(sha)) continue; // Deleting a branch publishes nothing.
    text(name, name);
    if (git(target, "cat-file", "-t", sha) === "tag") {
      const [head = "", ...message] = git(target, "cat-file", "tag", sha).split("\n\n");
      email(name, /^tagger .*<(.*)>/m.exec(head)?.[1] ?? "noreply");
      text(`${name} message`, message.join("\n\n"));
    }
    for (const commit of git(target, "rev-list", sha, "--not", `--remotes${remote ? `=${remote}` : ""}`).split("\n").filter(Boolean)) {
      const [tree = "", author = "", committer = "", ...message] = git(target, "show", "-s", "--format=%T%n%ae%n%ce%n%B", commit).split("\n");
      const short = commit.slice(0, 7);
      for (const address of new Set([author, committer])) email(short, address);
      text(`${short} message`, message.join("\n"));
      if (!trees.includes(tree)) problems.add(`${short}: its files aren't the ones hive publish prepared`);
      else if (!read.includes(tree)) problems.add(`${short}: its text hasn't been read for the public yet. Read it, then run: hive publish read ${short}`);
    }
  }
  return [...problems];
}

export function readSettings(root: string): Settings {
  const file = path.join(root, SETTINGS, "config.yml");
  if (!fs.existsSync(file)) throw new HiveError("this project has no public side yet. To give it one, run: hive init --public");
  let raw: Partial<Settings>;
  try {
    raw = (parse(fs.readFileSync(file, "utf8")) ?? {}) as Partial<Settings>;
  } catch (error) {
    throw new HiveError(`${SETTINGS}/config.yml isn't valid YAML: ${(error as Error).message.split("\n")[0]}`);
  }
  const names = (key: "files" | "private" | "harmless") => {
    const value = raw[key] ?? [];
    if (!Array.isArray(value)) throw new HiveError(`${SETTINGS}/config.yml: ${key} must be a list`);
    return value.map(String);
  };
  return {
    to: String(raw.to ?? "../release"), branch: String(raw.branch ?? "main"), check: String(raw.check ?? "").trim(),
    files: names("files"), private: names("private"), harmless: names("harmless"),
  };
}

export function readLast(root: string): Last {
  const raw = attempt(() => parse(fs.readFileSync(path.join(root, SETTINGS, "last.yml"), "utf8")) as Partial<Last>);
  return { from: raw?.from ?? "", base: raw?.base ?? null, trees: raw?.trees ?? [], read: raw?.read ?? [], made: raw?.made ?? {} };
}

function writeLast(root: string, last: Last): void {
  fs.writeFileSync(path.join(root, SETTINGS, "last.yml"), stringify(last));
}

/** What the lists select from the last commit. */
function choose(root: string, settings: Settings): { files: Map<string, Entry>; unlisted: string[] } {
  const { chosen, unlisted } = select(entries(git(root, "ls-tree", "-r", "-z", "HEAD")), settings);
  const files = new Map<string, Entry>();
  for (const [name, { mode, sha }] of chosen) {
    files.set(name, { mode, sha, content: mode === "160000" ? Buffer.alloc(0) : raw(root, "cat-file", "blob", sha) });
  }
  return { files, unlisted };
}

type Listing = Map<string, { mode: string; sha: string }>;

/** Picks from a private commit's files, and gives them their public names. */
export function select(all: Listing, settings: Settings): { chosen: Listing; unlisted: string[] } {
  const under = (entry: string, name: string) => (entry.endsWith("/") ? name.startsWith(entry) : name === entry);
  const chosen = new Map<string, { mode: string; sha: string }>();
  for (const listed of settings.files) {
    const entry = listed.replace(/^\.\//, "");
    if (/^hive(\/|$)/.test(entry)) throw new HiveError(`${SETTINGS}/config.yml: ${listed} can't be published. hive/ is always private`);
    const found = [...all].filter(([name]) => !name.startsWith("hive/") && under(entry, name));
    if (!found.length) throw new HiveError(`${SETTINGS}/config.yml: nothing committed matches ${listed}${entry.endsWith("/") ? "" : ". A folder needs a slash at the end"}`);
    for (const [name, file] of found) chosen.set(name, file);
  }
  const unlisted = [...all.keys()].filter((name) => !chosen.has(name) && !["hive/", ...settings.private].some((entry) => under(entry, name)));
  for (const [name, file] of all) if (name.startsWith(OVERLAY)) chosen.set(name.slice(OVERLAY.length), file);
  if (!chosen.size) throw new HiveError(`${SETTINGS}/config.yml lists no files yet. Add what should be public to "files"`);
  return { chosen, unlisted };
}

function leakFinder(root: string, settings: Settings): (where: string, text: string) => string[] {
  const words = (attempt(() => fs.readFileSync(path.join(root, SETTINGS, "private-words.txt"), "utf8")) ?? "")
    .split("\n").map((word) => word.trim().toLowerCase()).filter((word) => word && !word.startsWith("#"));
  return (where, text) => findLeaks(where, text, words, settings.harmless);
}

export function findLeaks(where: string, text: string, words: string[] = [], harmless: string[] = []): string[] {
  return text.split("\n").flatMap((line, index) => {
    const at = `${where}:${index + 1}`;
    const found = LEAKS.flatMap(([what, pattern, fine]) =>
      [...line.matchAll(pattern)].filter(([match]) => !fine?.test(match) && !harmless.includes(match)).map(([match]) => `${at}: ${what} (${match})`));
    const lower = line.toLowerCase();
    return [...found, ...words.filter((word) => lower.includes(word)).map(() => `${at}: a word from private-words.txt`)];
  });
}

/** Makes the folder hold these files and nothing else that git would commit. */
function fill(target: string, present: string, files: Map<string, Entry>): void {
  for (const name of entries(git(target, "ls-tree", "-r", "-z", present)).keys()) {
    if (files.has(name)) continue;
    fs.rmSync(path.join(target, name), { force: true });
    // A folder left empty could be in the way of a file with its name.
    for (let dir = path.dirname(name); dir !== "."; dir = path.dirname(dir)) {
      if (attempt(() => { fs.rmdirSync(path.join(target, dir)); return true; }) === null) break;
    }
  }
  for (const [name, { mode, content }] of files) {
    const to = path.join(target, name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.rmSync(to, { force: true }); // Writing to a link would change what it points at.
    fs.writeFileSync(to, content);
    fs.chmodSync(to, mode === "100755" ? 0o755 : 0o644);
  }
}

/** What the public repository needs besides its files. None of it is committed there. */
function* furnish(root: string, target: string, files: Map<string, Entry>, hive: string[]): Generator<string> {
  const dev = path.relative(target, root);
  git(target, "config", "hivekeeper.dev", dev);

  // Codex and Antigravity don't read instructions from above a repository's root, so they go inside, hidden from git.
  const own: Record<string, string> = { "AGENTS.md": signpost(dev), "CLAUDE.md": "@AGENTS.md\n" };
  const exclude = path.resolve(target, git(target, "rev-parse", "--git-path", "info/exclude"));
  const before = attempt(() => fs.readFileSync(exclude, "utf8")) ?? "";
  const lines = before.split("\n").filter((line) => !Object.keys(own).some((name) => line === `/${name}`));
  while (lines.at(-1) === "") lines.pop();
  for (const [name, text] of Object.entries(own)) {
    if (files.has(name)) continue;
    lines.push(`/${name}`);
    fs.writeFileSync(path.join(target, name), text);
  }
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  fs.writeFileSync(exclude, `${lines.join("\n")}\n`);

  const hooks = path.resolve(target, git(target, "rev-parse", "--git-path", "hooks"));
  const hook = path.join(hooks, "pre-push");
  const existing = attempt(() => fs.readFileSync(hook, "utf8"));
  const mark = "# Installed by hive publish";
  if (!hooks.startsWith(fs.realpathSync(target) + path.sep) && !hooks.startsWith(target + path.sep)) {
    yield "Git uses a shared hooks folder here, so pushes aren't checked. Before pushing, run: hive publish check";
  } else if (existing !== null && !existing.includes(mark)) {
    yield "The public repository has a pre-push hook of its own, so pushes aren't checked. Add this to it: hive publish check \"$@\"";
  } else {
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(hook, `#!/bin/sh\n${mark}\nexec ${hive.map(quote).join(" ")} publish check "$@"\n`);
    fs.chmodSync(hook, 0o755);
  }
}

function runCheck(settings: Settings, target: string, wanted: string, files: Map<string, Entry>): void {
  const { status, stdout, stderr } = spawnSync("sh", ["-c", settings.check], { cwd: target, encoding: "utf8", env: cleanGit(), maxBuffer: 1 << 28 });
  if (status !== 0) {
    throw new HiveError(`the files are in ${settings.to}, but they fail their own check there:${list(`${stdout}${stderr}`.trim().split("\n").slice(-12))}\nTo see all of it, run in that folder: ${settings.check}`);
  }
  const after = treeOfFolder(target);
  if (after !== wanted) {
    throw new HiveError(`the check changed or left files in ${settings.to}:${list(difference(target, after, files))}\nDelete them, and list them in the .gitignore that is published`);
  }
}

/** How a tree in the public repository differs from what would be published. */
function difference(target: string, tree: string, files: Map<string, Entry>): string[] {
  const there = entries(git(target, "ls-tree", "-r", "-z", tree));
  const changed = [...files].flatMap(([name, file]) => {
    const old = there.get(name);
    return !old ? [`add     ${name}`] : old.sha !== file.sha || old.mode !== file.mode ? [`change  ${name}`] : [];
  });
  return [...changed, ...[...there.keys()].filter((name) => !files.has(name)).map((name) => `remove  ${name}`)];
}

export function entries(listing: string): Listing {
  return new Map(listing.split("\0").filter(Boolean).map((line) => {
    const [info = "", name = ""] = line.split("\t");
    const [mode = "", , sha = ""] = info.split(" ");
    return [name, { mode, sha }];
  }));
}

function treeOfFiles(root: string, files: Map<string, Entry>): string {
  return withIndex((index) => {
    const input = [...files].map(([name, { mode, sha }]) => `${mode} ${sha}\t${name}\0`).join("");
    execFileSync("git", ["update-index", "-z", "--index-info"], { cwd: root, env: index, input });
    return execFileSync("git", ["write-tree"], { cwd: root, env: index, encoding: "utf8" }).trim();
  });
}

function treeOfFolder(folder: string): string {
  return withIndex((index) => {
    execFileSync("git", ["-c", "core.safecrlf=false", "add", "-A"], { cwd: folder, env: index, stdio: "pipe" });
    return execFileSync("git", ["write-tree"], { cwd: folder, env: index, encoding: "utf8" }).trim();
  });
}

/** An index of its own, so what the user has staged stays as it is. */
function withIndex<T>(work: (env: NodeJS.ProcessEnv) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hive-publish-"));
  try {
    return work({ ...cleanGit(), GIT_INDEX_FILE: path.join(dir, "index") });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Inside a git hook these variables name one repository, and this works on two. */
function cleanGit(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR|OBJECT_DIRECTORY)$/.test(key)));
}

function raw(cwd: string, ...args: string[]): Buffer {
  // Without the setting, even `git status` takes the index lock for a moment, and someone else's `git add` fails.
  return execFileSync("git", args, { cwd, env: { ...cleanGit(), GIT_OPTIONAL_LOCKS: "0" }, maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });
}

export function git(cwd: string, ...args: string[]): string {
  return raw(cwd, ...args).toString("utf8").trimEnd();
}

export function attempt<T>(work: () => T): T | null {
  try {
    return work();
  } catch {
    return null;
  }
}

function list(lines: string[]): string {
  const shown = lines.slice(0, 20).map((line) => `\n  ${line}`).join("");
  return lines.length > 20 ? `${shown}\n  and ${lines.length - 20} more` : shown;
}

export function quote(text: string): string {
  return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}
