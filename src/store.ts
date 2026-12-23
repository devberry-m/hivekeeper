/** Reads and changes the tickets of one project. Every write happens under a lock and is atomic. */
import fs from "node:fs";
import path from "node:path";
import { Document, parse, parseDocument } from "yaml";
import { HUMAN, type Actor } from "./actor.ts";
import { elsewhere, namesElsewhere, sharedGitDir, type Elsewhere } from "./branches.ts";
import { SECTION, setSection } from "./sections.ts";
import {
  appendLog, isPriority, isState, parseFile, renderFile, setCriterion, toTicket, type TicketFile,
} from "./ticket.ts";
import { PRIORITIES, STATES, type Priority, type State, type Ticket } from "./types.ts";

export interface Config {
  name: string;
  prefix: string;
  /** `agents`: agents branch, commit, merge and push. `off`: they leave git alone. */
  git: "agents" | "off";
  /** A public repository that is worked on directly, as a path from the project. `hive publish` has settings of its own. */
  public?: string;
}

export interface Problem {
  file: string;
  message: string;
}

export interface Snapshot {
  tickets: Ticket[];
  problems: Problem[];
}

export interface NewTicket {
  title: string;
  description?: string;
  what?: string;
  criteria?: string[];
  state?: State;
  priority?: Priority;
  milestone?: string;
  tags?: string[];
  depends_on?: string[];
}

export type Fields = Partial<
  Pick<Ticket, "title" | "description" | "priority" | "milestone" | "tags" | "depends_on">
>;

/** Warnings never stop a change. They say what a reader might want to know about it. */
export interface Change {
  ticket: Ticket;
  warnings: string[];
}

/** A mistake in the request, as opposed to a bug. Shown without a stack trace. */
export class HiveError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const ACTIVE: State[] = ["doing", "review"];
const CLOSED: State[] = ["done", "dropped"];

export const isProject = (folder: string) => fs.existsSync(path.join(folder, "hive", "config.yml"));

export function findRoot(from: string): string | null {
  const start = path.resolve(from);
  for (let dir = start, child = ""; ; child = path.basename(dir), dir = path.dirname(dir)) {
    if (isProject(dir)) return dir;
    // A project with a public side keeps its tickets in dev/, and is also found from the folder above it and from release/.
    if ((dir === start || child === "release") && isProject(path.join(dir, "dev"))) return path.join(dir, "dev");
    if (dir === path.dirname(dir)) return null;
  }
}

/** What to call a project that wasn't given a name. A private side, such as x/dev or x/x-DEV, is named after the folder it is in. */
export function nameOf(root: string): string {
  const folder = path.basename(root);
  const parent = path.basename(path.dirname(root));
  const rest = folder.toLowerCase().startsWith(parent.toLowerCase()) ? folder.slice(parent.length) : folder;
  return parent && /^[-_. ]?dev$/i.test(rest) ? parent : folder;
}

export class Store {
  readonly root: string;
  readonly ticketsDir: string;
  readonly config: Config;
  private readonly now: () => Date;

  constructor(root: string, now: () => Date = () => new Date()) {
    this.root = root;
    this.now = now;
    this.ticketsDir = path.join(root, "hive", "tickets");
    const raw = (parse(fs.readFileSync(path.join(root, "hive", "config.yml"), "utf8")) ?? {}) as Partial<Config>;
    const prefix = String(raw.prefix ?? "HIVE");
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(prefix)) {
      throw new HiveError(`hive/config.yml: prefix "${prefix}" must be letters and digits, starting with a letter`);
    }
    this.config = {
      name: String(raw.name ?? nameOf(root)),
      prefix: prefix.toUpperCase(),
      git: raw.git === "agents" ? "agents" : "off",
      ...(raw.public ? { public: String(raw.public) } : {}),
    };
  }

  /** Changes the title. Everything else in the config stays as it is, comments too. */
  rename(name: string): void {
    const title = name.replace(/\s+/g, " ").trim();
    if (!title) throw new HiveError("a project needs a name");
    this.locked(() => {
      const file = path.join(this.root, "hive", "config.yml");
      const config = parseDocument(fs.readFileSync(file, "utf8"));
      config.set("name", title);
      const temporary = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, config.toString({ lineWidth: 0 }));
      fs.renameSync(temporary, file);
    });
    this.config.name = title;
  }

  /** Files that can't be read are reported, so one bad edit never hides the rest of the board. */
  read(): Snapshot {
    const tickets: Ticket[] = [];
    const problems: Problem[] = [];
    if (!fs.existsSync(this.ticketsDir)) return { tickets, problems };
    const owner = new Map<string, string>();
    for (const name of fs.readdirSync(this.ticketsDir).sort()) {
      if (!name.endsWith(".md") || name === "index.md") continue;
      const file = path.posix.join("hive", "tickets", name);
      try {
        const ticket = toTicket(fs.readFileSync(path.join(this.ticketsDir, name), "utf8"), file);
        const first = owner.get(ticket.id);
        if (first) {
          problems.push({ file, message: `id ${ticket.id} is already used by ${first}` });
          continue;
        }
        owner.set(ticket.id, file);
        tickets.push(ticket);
      } catch (error) {
        problems.push({ file, message: (error as Error).message });
      }
    }
    for (const ticket of tickets) {
      for (const id of ticket.depends_on) {
        if (!owner.has(id)) problems.push({ file: ticket.file, message: `depends on ${id}, which doesn't exist` });
      }
    }
    return { tickets, problems };
  }

  /** What other branches know that this one doesn't. Asks git, so it isn't part of every read. */
  elsewhere(tickets = this.read().tickets): Elsewhere {
    return elsewhere(this.root, tickets);
  }

  /** The most important ready ticket that nobody has moved on with in another branch. */
  next(): Ticket | undefined {
    const { tickets } = this.read();
    const ready = tickets.filter((ticket) => ticket.state === "ready");
    if (!ready.length) return undefined;
    const taken = new Set(this.elsewhere(tickets).tickets.filter((ticket) => ticket.state !== "ready" || ticket.claimed_by).map((ticket) => ticket.id));
    return nextReady(tickets, taken);
  }

  /** Accepts `HK-007`, `hk-7` or `7`. */
  get(ref: string, tickets = this.read().tickets): Ticket {
    const id = this.normaliseId(ref);
    const ticket = tickets.find((item) => item.id === id);
    if (!ticket) {
      const other = this.elsewhere(tickets).tickets.find((item) => item.id === id);
      throw new HiveError(other ? `${id} is only on the branch ${other.branch}` : `no ticket ${id}`, 404);
    }
    return ticket;
  }

  normaliseId(ref: string): string {
    const match = /^(?:([a-z][a-z0-9]*)-)?0*(\d+)$/i.exec(ref.trim());
    if (!match) throw new HiveError(`"${ref}" is not a ticket id`);
    return `${(match[1] ?? this.config.prefix).toUpperCase()}-${match[2]!.padStart(3, "0")}`;
  }

  create(input: NewTicket, actor: Actor): Change {
    const title = input.title.replace(/\s+/g, " ").trim();
    if (!title) throw new HiveError("a ticket needs a title");
    if (input.state !== undefined) checkState(input.state);
    if (input.priority !== undefined) checkPriority(input.priority);
    return this.lockedEverywhere(() => {
      const { tickets } = this.read();
      const id = this.nextId();
      const depends = (input.depends_on ?? []).map((ref) => this.normaliseId(ref));
      const stamp = this.stamp();
      const meta = new Document({
        type: "ticket",
        id,
        title,
        description: input.description?.trim() || title,
        state: input.state ?? "ready",
        priority: input.priority ?? "medium",
        ...(input.milestone ? { milestone: input.milestone } : {}),
        tags: input.tags ?? [],
        depends_on: depends,
        author: actor.name,
        created: this.today(),
      });
      let body = `## ${SECTION.what}\n\n${input.what?.trim() || input.description?.trim() || title}`;
      if (input.criteria?.length) {
        body = setSection(body, SECTION.criteria, input.criteria.map((text) => `- [ ] ${text}`).join("\n"));
      }
      body = appendLog(body, { at: stamp, actor: actor.name, text: "created" });
      fs.mkdirSync(this.ticketsDir, { recursive: true });
      const file = path.posix.join("hive", "tickets", `${id.toLowerCase()}-${slug(title)}.md`);
      const ticket = this.write(file, { meta, body });
      const known = new Set(tickets.map((item) => item.id));
      const warnings = depends.filter((dep) => !known.has(dep)).map((dep) => `${dep} doesn't exist yet`);
      return { ticket, warnings };
    });
  }

  /** Any state can follow any other, for anyone. */
  move(ref: string, state: State, actor: Actor, note = ""): Change {
    checkState(state);
    return this.change(ref, actor, (file, ticket, tickets) => {
      const warnings = state === "done" ? closingWarnings(ticket, tickets) : [];
      if (state === "doing") warnings.push(...waitingOn(ticket, tickets));
      if (ACTIVE.includes(state)) {
        if (!ticket.claimed_by && actor.name !== HUMAN.name && state === "doing") this.setClaim(file, actor);
      } else {
        clearClaim(file);
      }
      file.meta.set("state", state);
      const step = ticket.state === state ? `still ${state}` : `${ticket.state} → ${state}`;
      const loose = warnings.length ? ` (${warnings.join("; ")})` : "";
      this.log(file, actor, `${step}${loose}${note ? `: ${note}` : ""}`);
      return warnings;
    });
  }

  /**
   * Claiming is the one thing that can fail, because two agents starting the same work is the
   * problem claims exist to prevent. `take` always succeeds.
   */
  claim(ref: string, actor: Actor, take = false): Change {
    return this.change(ref, actor, (file, ticket, tickets) => {
      const mine = ticket.claimed_by === actor.name && ticket.claimed_session === actor.session;
      if (ticket.claimed_by && !mine && !take) {
        throw new HiveError(
          `${ticket.id} is claimed by ${ticket.claimed_by} since ${ticket.claimed_at}. ` +
            `If that session has stopped, take it over with: hive claim ${ticket.id} --take`,
          409,
        );
      }
      const warnings = waitingOn(ticket, tickets);
      const other = this.elsewhere(tickets).tickets.find((item) => item.id === ticket.id);
      if (other?.claimed_by) warnings.push(`claimed by ${other.claimed_by} on the branch ${other.branch}`);
      else if (other && other.state !== ticket.state) warnings.push(`already ${other.state} on the branch ${other.branch}`);
      if (mine && ticket.state === "doing") return warnings;
      this.setClaim(file, actor);
      file.meta.set("state", "doing");
      this.log(file, actor, ticket.claimed_by && !mine ? `took over from ${ticket.claimed_by}` : "claimed");
      return warnings;
    });
  }

  release(ref: string, actor: Actor): Change {
    return this.change(ref, actor, (file, ticket) => {
      clearClaim(file);
      if (ticket.state === "doing") file.meta.set("state", "ready");
      this.log(file, actor, "released");
      return [];
    });
  }

  /** Picks and claims in one step, so two agents asking at once get different tickets. */
  claimNext(actor: Actor): Change | null {
    return this.lockedEverywhere(() => {
      const next = this.next();
      return next ? this.claim(next.id, actor) : null;
    });
  }

  handoff(ref: string, text: string, actor: Actor): Change {
    if (!text.trim()) throw new HiveError("a handoff needs some text");
    return this.change(ref, actor, (file) => {
      file.body = setSection(file.body, SECTION.handoff, demoteHeadings(text));
      this.log(file, actor, "updated the handoff");
      return [];
    });
  }

  outcome(ref: string, text: string, actor: Actor): Change {
    return this.change(ref, actor, (file) => {
      file.body = setSection(file.body, SECTION.outcome, demoteHeadings(text));
      return [];
    });
  }

  note(ref: string, text: string, actor: Actor): Change {
    if (!text.trim()) throw new HiveError("a note needs some text");
    return this.change(ref, actor, (file) => {
      this.log(file, actor, text);
      return [];
    });
  }

  /** `indexes` count from 0. */
  check(ref: string, indexes: number[], done: boolean, actor: Actor): Change {
    return this.change(ref, actor, (file) => {
      for (const index of indexes) {
        try {
          file.body = setCriterion(file.body, index, done);
        } catch (error) {
          throw new HiveError((error as Error).message);
        }
      }
      return [];
    });
  }

  edit(ref: string, fields: Fields, actor: Actor): Change {
    if (fields.priority !== undefined) checkPriority(fields.priority);
    if (fields.title !== undefined && !fields.title.trim()) throw new HiveError("a ticket needs a title");
    return this.change(ref, actor, (file, ticket, tickets) => {
      const warnings: string[] = [];
      const changed: string[] = [];
      for (const [key, value] of Object.entries(fields)) {
        if (value === undefined) continue;
        const next = key === "depends_on" ? (value as string[]).map((id) => this.normaliseId(id)) : value;
        if (JSON.stringify(next) === JSON.stringify(ticket[key as keyof Fields])) continue;
        file.meta.set(key, Array.isArray(next) ? file.meta.createNode(next) : next);
        changed.push(key.replace("_", " "));
        if (key === "depends_on") {
          const known = new Set(tickets.map((item) => item.id));
          for (const id of next as string[]) if (!known.has(id)) warnings.push(`${id} doesn't exist`);
        }
      }
      if (changed.length) this.log(file, actor, `edited ${changed.join(", ")}`);
      return warnings;
    });
  }

  /** Replaces the whole body. `rev` must match, so a person never overwrites an agent's newer text. */
  writeBody(ref: string, body: string, rev: string, actor: Actor): Change {
    return this.change(ref, actor, (file, ticket) => {
      if (ticket.rev !== rev) {
        throw new HiveError(`${ticket.id} changed while you were editing it`, 409);
      }
      file.body = body.replace(/\r\n/g, "\n");
      this.log(file, actor, "edited the text");
      return [];
    });
  }

  private change(
    ref: string,
    actor: Actor,
    apply: (file: TicketFile, ticket: Ticket, tickets: Ticket[]) => string[],
  ): Change {
    return this.locked(() => {
      const { tickets } = this.read();
      const ticket = this.get(ref, tickets);
      const source = fs.readFileSync(path.join(this.root, ticket.file), "utf8");
      const file = parseFile(source);
      const before = renderFile(file);
      const warnings = apply(file, ticket, tickets);
      if (renderFile(file) === before) return { ticket, warnings };
      file.meta.set("updated", this.today());
      file.meta.set("updated_by", actor.name);
      return { ticket: this.write(ticket.file, file), warnings };
    });
  }

  private write(file: string, content: TicketFile): Ticket {
    const target = path.join(this.root, file);
    const text = renderFile(content);
    const ticket = toTicket(text, file);
    const temporary = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, text);
    fs.renameSync(temporary, target);
    return ticket;
  }

  private log(file: TicketFile, actor: Actor, text: string): void {
    file.body = appendLog(file.body, { at: this.stamp(), actor: actor.name, text });
  }

  private setClaim(file: TicketFile, actor: Actor): void {
    file.meta.set("claimed_by", actor.name);
    if (actor.session) file.meta.set("claimed_session", actor.session);
    else file.meta.delete("claimed_session");
    file.meta.set("claimed_at", this.stamp());
  }

  stamp(): string {
    return this.now().toISOString().replace(/\.\d+Z$/, "Z");
  }

  /** The local date: a ticket made this morning shouldn't be dated yesterday. */
  today(): string {
    const now = this.now();
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
  }

  /** Reads file names, not contents, so an unreadable ticket still keeps its number. Other branches count too. */
  private nextId(): string {
    const pattern = new RegExp(`^${this.config.prefix}-(\\d+)`, "i");
    const names = fs.existsSync(this.ticketsDir) ? fs.readdirSync(this.ticketsDir) : [];
    const highest = [...names, ...namesElsewhere(this.root)].reduce((most, name) => Math.max(most, Number(pattern.exec(name)?.[1] ?? 0)), 0);
    return this.normaliseId(String(highest + 1));
  }

  /** Also holds off the project's other worktrees, which have a lock of their own. */
  private lockedEverywhere<T>(work: () => T): T {
    const shared = sharedGitDir(this.root);
    if (!shared) return this.locked(work);
    const lock = path.join(shared, "hivekeeper.lock");
    acquire(lock);
    try {
      return this.locked(work);
    } finally {
      fs.rmSync(lock, { force: true });
    }
  }

  private depth = 0;

  /** One lock per project, shared by every CLI call and the board. Re-entrant within a process. */
  locked<T>(work: () => T): T {
    const lock = path.join(this.root, "hive", ".lock");
    if (this.depth === 0) acquire(lock);
    this.depth++;
    try {
      return work();
    } finally {
      if (--this.depth === 0) fs.rmSync(lock, { force: true });
    }
  }
}

function acquire(lock: string): void {
  const deadline = Date.now() + 5000;
  while (!createExclusive(lock)) {
    if (holderIsGone(lock)) {
      // Only one waiter may clear a dead lock, or a second could delete the first one's new lock.
      const steal = `${lock}.steal`;
      if (createExclusive(steal)) {
        try {
          if (holderIsGone(lock)) fs.rmSync(lock, { force: true });
        } finally {
          fs.rmSync(steal, { force: true });
        }
        continue;
      }
    }
    if (Date.now() > deadline) throw new HiveError(`another process is holding ${lock}`, 503);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
  }
}

function createExclusive(file: string): boolean {
  try {
    fs.writeFileSync(file, String(process.pid), { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

function holderIsGone(lock: string): boolean {
  try {
    const pid = Number(fs.readFileSync(lock, "utf8"));
    // Empty means the holder has created the file but not written to it yet.
    if (!pid) return Date.now() - fs.statSync(lock).mtimeMs > 2000;
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** Dependencies that aren't closed yet. */
export function openDependencies(ticket: Ticket, tickets: Ticket[]): string[] {
  const closed = new Set(tickets.filter((item) => CLOSED.includes(item.state)).map((item) => item.id));
  return ticket.depends_on.filter((id) => !closed.has(id));
}

export function byPriority(a: Ticket, b: Ticket): number {
  return (
    PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) ||
    a.id.localeCompare(b.id, "en", { numeric: true })
  );
}

export function nextReady(tickets: Ticket[], taken = new Set<string>()): Ticket | undefined {
  return tickets
    .filter((item) => item.state === "ready" && !item.claimed_by && !taken.has(item.id) && !openDependencies(item, tickets).length)
    .sort(byPriority)[0];
}

function waitingOn(ticket: Ticket, tickets: Ticket[]): string[] {
  const open = openDependencies(ticket, tickets);
  return open.length ? [`depends on ${open.join(", ")}, not closed yet`] : [];
}

function closingWarnings(ticket: Ticket, tickets: Ticket[]): string[] {
  const unchecked = ticket.criteria.filter((item) => !item.done).length;
  const criteria = unchecked ? [`${unchecked} of ${ticket.criteria.length} criteria unchecked`] : [];
  return [...criteria, ...waitingOn(ticket, tickets)];
}

function clearClaim(file: TicketFile): void {
  for (const key of ["claimed_by", "claimed_session", "claimed_at"]) file.meta.delete(key);
}

/** Text placed inside a `##` section must not start a section of its own. */
function demoteHeadings(text: string): string {
  return text.trim().replace(/^#{1,2}(?=\s)/gm, "###");
}

function checkState(value: unknown): void {
  if (!isState(value)) throw new HiveError(`"${value}" is not a state. Use ${STATES.join(", ")}`);
}

function checkPriority(value: unknown): void {
  if (!isPriority(value)) throw new HiveError(`"${value}" is not a priority. Use ${PRIORITIES.join(", ")}`);
}

export function slug(title: string): string {
  const words = title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return words.slice(0, 50).replace(/-+$/, "") || "ticket";
}
