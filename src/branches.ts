/**
 * Tickets in the project's other git branches and worktrees. Only ever reads them. Without git, or when it
 * fails, there are simply no other branches.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { toTicket } from "./ticket.ts";
import type { Ticket } from "./types.ts";

const TICKETS = "hive/tickets";

export interface Elsewhere {
  /** Tickets that are missing here, or have moved on there. The newest copy of each. */
  tickets: Ticket[];
  /** The same number given to two different tickets. */
  clashes: { file: string; message: string }[];
}

function git(root: string, args: string[], input?: string): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", input, stdio: ["pipe", "pipe", "ignore"], maxBuffer: 64 << 20 });
}

function attempt<T>(work: () => T, otherwise: T): T {
  try {
    return work();
  } catch {
    return otherwise;
  }
}

/** Shared by every worktree of the repository, unlike the project's own folder. */
export function sharedGitDir(root: string): string | null {
  // Asking git takes a few milliseconds, so don't when there is plainly no repository.
  for (let dir = root; !fs.existsSync(path.join(dir, ".git")); dir = path.dirname(dir)) if (dir === path.dirname(dir)) return null;
  return attempt(() => path.resolve(root, git(root, ["rev-parse", "--git-common-dir"]).trim()), null);
}

interface Worktree {
  /** The project's folder in it. */
  root: string;
  /** Its branch, or its folder name when it isn't on one. */
  name: string;
}

function otherWorktrees(root: string): Worktree[] {
  const prefix = git(root, ["rev-parse", "--show-prefix"]).trim();
  const here = fs.realpathSync(root);
  return git(root, ["worktree", "list", "--porcelain"]).split("\n\n").flatMap((block) => {
    const folder = /^worktree (.+)$/m.exec(block)?.[1];
    if (!folder || /^bare$/m.test(block) || !fs.existsSync(folder)) return [];
    const found = path.join(folder, prefix);
    if (!fs.existsSync(path.join(found, TICKETS)) || fs.realpathSync(found) === here) return [];
    return [{ root: found, name: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? path.basename(folder) }];
  });
}

/** Every ticket file name git knows of on any branch, fetched ones included, so a new number is new everywhere. */
export function namesElsewhere(root: string): string[] {
  if (!sharedGitDir(root)) return [];
  const committed = attempt(() => git(root, ["log", "--all", "--diff-filter=AR", "--name-only", "--format=", "--", TICKETS]).split("\n"), []);
  const inWorktrees = attempt(() => otherWorktrees(root).flatMap((tree) => fs.readdirSync(path.join(tree.root, TICKETS))), []);
  return [...committed.map((name) => path.posix.basename(name)), ...inWorktrees];
}

/** A commit's files never change, so each needs reading once. */
const parsed = new Map<string, Ticket | null>();

export function elsewhere(root: string, here: Ticket[]): Elsewhere {
  const result: Elsewhere = { tickets: [], clashes: [] };
  if (!sharedGitDir(root)) return result;
  const found: Ticket[] = [];
  const add = (source: string, file: string, branch: string) => {
    const ticket = attempt(() => toTicket(source, file), null);
    if (ticket) found.push({ ...ticket, branch });
  };

  const trees = attempt(() => otherWorktrees(root), []);
  for (const tree of trees) {
    const dir = path.join(tree.root, TICKETS);
    for (const name of attempt(() => fs.readdirSync(dir), [])) {
      if (isTicketFile(name)) attempt(() => add(fs.readFileSync(path.join(dir, name), "utf8"), `${TICKETS}/${name}`, tree.name), undefined);
    }
  }
  // A merged branch has nothing to add, and a branch in a worktree was just read with its unsaved changes.
  const branches = attempt(() => git(root, ["for-each-ref", "--no-merged=HEAD", "--format=%(refname:short)", "refs/heads"]), "")
    .split("\n").filter((name) => name && !trees.some((tree) => tree.name === name));
  for (const branch of branches) found.push(...attempt(() => committedTickets(root, branch), []));

  const mine = new Map(here.map((ticket) => [ticket.id, ticket]));
  const newest = new Map<string, Ticket>();
  for (const ticket of found) {
    const own = mine.get(ticket.id);
    const other = own ?? newest.get(ticket.id);
    if (other && other.file !== ticket.file) {
      const message = `id ${ticket.id} on branch ${ticket.branch} is a different ticket from ${other.file}${other.branch ? ` on ${other.branch}` : ""}`;
      if (!result.clashes.some((clash) => clash.file === ticket.file)) result.clashes.push({ file: ticket.file, message });
    } else if (!other || changedAt(ticket) > changedAt(newest.get(ticket.id) ?? other)) {
      newest.set(ticket.id, ticket);
    }
  }
  result.tickets = [...newest.values()];
  return result;
}

function committedTickets(root: string, branch: string): Ticket[] {
  const files = git(root, ["ls-tree", "-z", `refs/heads/${branch}`, `${TICKETS}/`]).split("\0").flatMap((line) => {
    const match = /^\d+ blob (\w+)\t(.+)$/.exec(line);
    return match && isTicketFile(path.posix.basename(match[2]!)) ? [{ blob: match[1]!, file: `${TICKETS}/${path.posix.basename(match[2]!)}` }] : [];
  });
  return files.flatMap(({ blob, file }) => {
    const key = `${blob} ${file}`;
    if (!parsed.has(key)) parsed.set(key, attempt(() => toTicket(git(root, ["cat-file", "blob", blob]), file), null));
    const ticket = parsed.get(key);
    return ticket ? [{ ...ticket, branch }] : [];
  });
}

const isTicketFile = (name: string) => name.endsWith(".md") && name !== "index.md";
const changedAt = (ticket: Ticket) => ticket.log.at(-1)?.at ?? "";
