/** What is public, what is only on the private side, and what is left to do before a release. It only reads. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OVERLAY, attempt, entries, git, publishes, readLast, readSettings, select } from "./publish.ts";
import type { Store } from "./store.ts";
import type { CommitLine, PublicSide, ReleaseStage } from "./types.ts";

const FORMAT = "--format=%h%x09%cI%x09%s";
/** More than anyone reads. The first release of an old project has all of its history to list. */
const LIMIT = 300;

type Files = Map<string, { mode: string; sha: string }>;

/** Null when the project has no public side. A public side that can't be read says why in `problem`. */
export function publicSide(store: Store): PublicSide | null {
  const { root, config } = store;
  const generated = publishes(root);
  if (!generated && !config.public) return null;

  const ticket = new RegExp(`\\b${config.prefix}-\\d{3,}\\b`, "gi");
  const line = (text: string): CommitLine => {
    const [sha = "", at = "", ...rest] = text.split("\t");
    const subject = rest.join("\t");
    return { sha, at, text: subject, tickets: [...new Set((subject.match(ticket) ?? []).map((id) => id.toUpperCase()))] };
  };
  const log = (cwd: string, ...args: string[]) => (attempt(() => git(cwd, "log", FORMAT, ...args)) ?? "").split("\n").filter(Boolean).map(line);
  const unsaved = (cwd: string, ...only: string[]) => (attempt(() => git(cwd, "status", "--porcelain", "-uall", "--", ".", ...only)) ?? "").split("\n").filter(Boolean);

  const side: PublicSide = {
    stage: "behind", generated,
    dev: {
      folder: short(root), from: "",
      branch: attempt(() => git(root, "branch", "--show-current")) ?? "",
      // Tickets change all the time and never go public.
      unsaved: unsaved(root, ":!hive").length,
      last: log(root, "-1")[0] ?? null,
    },
    public: { folder: "", version: "", since: 0, last: null, address: "" },
    commits: [], files: [], problem: "",
  };

  try {
    const settings = generated ? readSettings(root) : null;
    const target = path.resolve(root, settings?.to ?? config.public!);
    side.public.folder = short(target);
    side.dev.from = settings?.branch ?? "";
    const exists = fs.existsSync(path.join(target, ".git"));
    const online = exists ? remoteBranch(target) : null;
    if (online) {
      side.public.last = log(target, "-1", online)[0] ?? null;
      side.public.version = attempt(() => git(target, "describe", "--tags", "--abbrev=0", online)) ?? "";
      if (side.public.version) side.public.since = Number(git(target, "rev-list", "--count", `${side.public.version}..${online}`));
    }
    if (exists) side.public.address = pageOf(attempt(() => git(target, "remote", "get-url", online?.split("/")[0] ?? "origin")) ?? "");
    const treeAt = (ref: string): Files => attempt(() => entries(git(target, "ls-tree", "-r", "-z", ref))) ?? new Map();
    const out: Files = online ? treeAt(online) : new Map();

    if (!settings) {
      if (!exists) throw new Error(`${side.public.folder} isn't a git repository`);
      const waiting = unsaved(target);
      side.commits = log(target, `-${LIMIT}`, "HEAD", ...(online ? ["--not", online] : []));
      const changes = compare(treeAt("HEAD"), out);
      const known = new Set(changes.map(({ name }) => name));
      side.files = [
        ...changes,
        ...waiting.map((entry) => ({ name: entry.slice(3), change: /^(\?\?|A)/.test(entry) ? "add" as const : entry.slice(0, 2).includes("D") ? "remove" as const : "change" as const }))
          .filter(({ name }) => !known.has(name)),
      ];
      side.stage = waiting.length ? "behind" : side.commits.length || !online ? "committed" : "current";
      return side;
    }

    const wanted = select(entries(git(root, "ls-tree", "-r", "-z", settings.branch)), settings).chosen;
    side.files = compare(wanted, out);
    side.stage = stageOf(root, wanted, side.files.length, treeAt);
    if (side.stage !== "current") {
      const paths = [...settings.files, OVERLAY];
      const tree = online ? git(target, "rev-parse", `${online}^{tree}`) : "";
      const { made, trees, from } = readLast(root);
      const origin = made[tree] ?? (tree && tree === trees.at(-1) ? from : "");
      // Without a record of where the release came from, its date is the closest guess.
      const range = origin && attempt(() => git(root, "cat-file", "-e", origin)) !== null ? [`${origin}..${settings.branch}`]
        : side.public.last ? [`--since=${side.public.last.at}`, settings.branch] : [settings.branch];
      side.commits = log(root, "--no-merges", `-${LIMIT}`, ...range, "--", ...paths);
    }
  } catch (error) {
    side.problem = (error as Error).message.split("\n")[0]!;
  }
  return side;
}

function stageOf(root: string, wanted: Files, changes: number, treeAt: (ref: string) => Files): ReleaseStage {
  if (!changes) return "current";
  const same = (files: Files) => files.size > 0 && !compare(wanted, files).length;
  if (same(treeAt("HEAD"))) return "committed";
  const { trees, read } = readLast(root);
  const prepared = trees.at(-1);
  // An older copy that was prepared and left there has to be made again.
  if (!prepared || !same(treeAt(prepared))) return "behind";
  return read.includes(prepared) ? "read" : "prepared";
}

/** The branch on the remote that this repository's branch follows. Null before the first push. */
function remoteBranch(target: string): string | null {
  const branch = attempt(() => git(target, "branch", "--show-current"));
  return attempt(() => git(target, "rev-parse", "--abbrev-ref", "@{upstream}")) ??
    attempt(() => (git(target, "rev-parse", "-q", "--verify", `refs/remotes/origin/${branch}`), `origin/${branch}`));
}

function compare(wanted: Files, there: Files): PublicSide["files"] {
  const files: PublicSide["files"] = [];
  for (const [name, { mode, sha }] of wanted) {
    const old = there.get(name);
    if (!old) files.push({ name, change: "add" });
    else if (old.sha !== sha || old.mode !== mode) files.push({ name, change: "change" });
  }
  for (const name of there.keys()) if (!wanted.has(name)) files.push({ name, change: "remove" });
  return files;
}

/** `git@host:me/x.git` and `https://host/me/x.git` both have their page at `https://host/me/x`. */
export function pageOf(remote: string): string {
  const [, host, name] = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)([\w.-]+\.[a-z]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/i.exec(remote) ?? [];
  return host && name ? `https://${host}/${name}` : "";
}

function short(folder: string): string {
  const home = os.homedir() + path.sep;
  return folder.startsWith(home) ? `~/${folder.slice(home.length)}` : folder;
}
