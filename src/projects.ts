/** The Hivekeeper projects on this computer, so one board can show them all. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Reviews } from "./reviews.ts";
import { HiveError, Store } from "./store.ts";
import type { Project } from "./types.ts";

export const stateDir = () => path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "hivekeeper");
/** One small file per project, named by its key and holding its path, so two commands never overwrite each other. */
const projectsDir = () => path.join(stateDir(), "projects");

/** Readable in an address, and different for two folders with the same name. */
export function keyOf(root: string): string {
  const name = path.basename(root).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
  return `${name}-${createHash("sha256").update(root).digest("hex").slice(0, 6)}`;
}

export function remember(root: string): void {
  const file = path.join(projectsDir(), keyOf(root));
  if (fs.existsSync(file)) return;
  fs.mkdirSync(projectsDir(), { recursive: true });
  fs.writeFileSync(file, root);
}

/** For commands that only pass through. A git worktree is a second copy of a project, not another one. */
export function notice(root: string): void {
  try {
    if (!fs.statSync(path.join(root, ".git"), { throwIfNoEntry: false })?.isFile()) remember(root);
  } catch {
    // The list is a convenience. A read-only home folder mustn't stop a ticket command.
  }
}

export function openProject(key: string): Store {
  const root = rootOf(key);
  if (!root) throw new HiveError("That project isn't on this computer any more", 404);
  return new Store(root);
}

/** Skips projects whose folder is gone. They come back if the folder does. */
export function listProjects(): Project[] {
  if (!fs.existsSync(projectsDir())) return [];
  return fs.readdirSync(projectsDir())
    .flatMap((key) => {
      const root = rootOf(key);
      return root ? [summary(key, root)] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root));
}

function rootOf(key: string): string | null {
  try {
    const root = fs.readFileSync(path.join(projectsDir(), path.basename(key)), "utf8");
    return keyOf(root) === key && fs.existsSync(path.join(root, "hive", "config.yml")) ? root : null;
  } catch {
    return null;
  }
}

function summary(key: string, root: string): Project {
  const home = os.homedir() + path.sep;
  const base = { key, root: root.startsWith(home) ? `~/${root.slice(home.length)}` : root };
  try {
    const store = new Store(root);
    const { tickets } = store.read();
    const count = (state: string) => tickets.filter((ticket) => ticket.state === state).length;
    const open = new Reviews(store).list().reviews.filter((review) => !review.finished).length;
    return { ...base, name: store.config.name, waiting: count("review") + open, doing: count("doing"), ready: count("ready"), problem: "" };
  } catch (error) {
    // One broken project mustn't hide the others.
    return { ...base, name: path.basename(root), waiting: 0, doing: 0, ready: 0, problem: (error as Error).message };
  }
}
