/** The Hivekeeper projects on this computer, so one board can show them all. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { publicSide } from "./public.ts";
import { Reviews } from "./reviews.ts";
import { HiveError, Store, isProject, nameOf } from "./store.ts";
import { changesIn, quietFor, type Entry, type Found, type Project, type Survey, type Ticket } from "./types.ts";

export const stateDir = () => path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "hivekeeper");
/** Enough for a few busy days. */
const LOG_LINES = 60;
const MOST_FOUND = 40;
/** One small file per project, named by its key and holding its path, so two commands never overwrite each other. */
const projectsDir = () => path.join(stateDir(), "projects");

/**
 * Readable in an address, and different for two folders with the same name. Links and saved choices depend on it, so it
 * comes from the folder alone and has rules of its own: a project's title can change without breaking them.
 */
export function keyOf(root: string): string {
  const folder = path.basename(root);
  const name = ((folder === "dev" && path.basename(path.dirname(root))) || folder).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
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

export const listProjects = (): Project[] => surveyProjects().map(({ project }) => project);

/** Skips projects whose folder is gone. They come back if the folder does. */
export function surveyProjects(): Survey[] {
  if (!fs.existsSync(projectsDir())) return [];
  return fs.readdirSync(projectsDir())
    .flatMap((key) => {
      const root = rootOf(key);
      return root ? [survey(key, root)] : [];
    })
    .sort(({ project: a }, { project: b }) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root));
}

/** A line of a ticket without the marks of a list, a checkbox or the log. */
const plain = (line: string) => line.trim().replace(/^[-*] (\[[ x]\] )?/, "").replace(/^\d{4}-\S+Z \S+: /, "").slice(0, 200);

/** Tickets with all these words, in any project. Titles come before text, and open tickets before finished ones. */
export function searchProjects(query: string): Found[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const all = (text: string) => words.every((word) => text.includes(word));
  if (!words.length || !fs.existsSync(projectsDir())) return [];
  const found = fs.readdirSync(projectsDir()).flatMap((key) => {
    const root = rootOf(key);
    if (!root) return [];
    try {
      const store = new Store(root);
      return store.read().tickets.flatMap((ticket) => {
        const head = `${ticket.id} ${ticket.title} ${ticket.tags.join(" ")}`.toLowerCase();
        const inTitle = all(head);
        if (!inTitle && !all(`${head} ${ticket.description} ${ticket.body}`.toLowerCase())) return [];
        const lines = [ticket.description, ...ticket.body.split("\n")];
        const line = inTitle ? "" : lines.find((text) => words.some((word) => !head.includes(word) && text.toLowerCase().includes(word))) ?? "";
        const closed = ticket.state === "done" || ticket.state === "dropped";
        return [{ rank: (inTitle ? 0 : 2) + (closed ? 1 : 0), updated: ticket.updated, project: { key, name: store.config.name }, id: ticket.id, title: ticket.title, state: ticket.state, text: plain(line) }];
      });
    } catch {
      return [];
    }
  });
  return found.sort((a, b) => a.rank - b.rank || b.updated.localeCompare(a.updated)).slice(0, MOST_FOUND).map(({ rank: _rank, updated: _updated, ...item }) => item);
}

function rootOf(key: string): string | null {
  try {
    const root = fs.readFileSync(path.join(projectsDir(), path.basename(key)), "utf8");
    return keyOf(root) === key && isProject(root) ? root : null;
  } catch {
    return null;
  }
}

function survey(key: string, root: string): Survey {
  const home = os.homedir() + path.sep;
  const base = { key, root: root.startsWith(home) ? `~/${root.slice(home.length)}` : root };
  try {
    const store = new Store(root);
    const { tickets } = store.read();
    const inState = (state: string) => tickets.filter((ticket) => ticket.state === state);
    const open = new Reviews(store).list().reviews.filter((review) => !review.finished).map((review): Entry => ({
      id: review.id, link: `review/${review.id}`, title: review.title, by: review.author, at: review.created, quiet: false,
      done: review.answered, total: review.total, cover: review.cover,
    }));
    const waiting = [...open, ...inState("review").map(entryOf)];
    const doing = inState("doing").map(entryOf);
    const side = publicSide(store);
    return {
      project: {
        ...base, name: store.config.name, waiting: waiting.length, doing: doing.length, ready: inState("ready").length,
        public: side && { stage: side.stage, version: side.public.version, changes: changesIn(side) }, problem: "",
      },
      waiting, doing,
      log: tickets.flatMap(({ id, title, log }) => log.map((entry) => ({ ...entry, id, title })))
        // Lines written in the same second stay in the order they were written.
        .reverse().sort((a, b) => b.at.localeCompare(a.at)).slice(0, LOG_LINES),
    };
  } catch (error) {
    // One broken project mustn't hide the others.
    return {
      project: { ...base, name: nameOf(root), waiting: 0, doing: 0, ready: 0, public: null, problem: (error as Error).message },
      waiting: [], doing: [], log: [],
    };
  }
}

function entryOf(ticket: Ticket): Entry {
  return {
    id: ticket.id, link: ticket.id, title: ticket.title, by: ticket.claimed_by || (ticket.log.at(-1)?.actor ?? ""), at: ticket.log.at(-1)?.at ?? ticket.updated,
    quiet: ticket.state === "doing" && quietFor(ticket) > 0, done: ticket.criteria.filter((item) => item.done).length, total: ticket.criteria.length, cover: "",
  };
}
