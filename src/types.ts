/** What a ticket is. No dependencies: the board uses these too. */

export const STATES = ["backlog", "ready", "doing", "review", "done", "dropped"] as const;
export type State = (typeof STATES)[number];

export const PRIORITIES = ["urgent", "high", "medium", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];

export interface Criterion {
  text: string;
  done: boolean;
}

export interface LogEntry {
  at: string;
  actor: string;
  text: string;
}

export interface Ticket {
  id: string;
  title: string;
  description: string;
  state: State;
  priority: Priority;
  milestone: string;
  tags: string[];
  depends_on: string[];
  claimed_by: string;
  claimed_session: string;
  claimed_at: string;
  author: string;
  created: string;
  updated: string;
  updated_by: string;
  body: string;
  criteria: Criterion[];
  handoff: string;
  log: LogEntry[];
  /** Changes whenever the file does. Editors send it back to detect a conflict. */
  rev: string;
  file: string;
  /** The other git branch it was read from, or empty for the one that is checked out here. */
  branch: string;
}

export const VERDICTS = ["pick", "shortlist", "tweak", "reject"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** `src` is a path from the project root. Also used for sound and video. */
export interface Picture {
  src: string;
  label: string;
}

export interface ReviewItem {
  id: string;
  title: string;
  text: string;
  images: Picture[];
  /** Sound and video clips. */
  media: Picture[];
  /** Empty, or exactly two pictures of the same thing. */
  compare: Picture[];
  /** Web pages to try out, each a single HTML file. */
  pages: Picture[];
  /** A Markdown file, as a path from the project root. */
  doc: string;
}

export interface Deck {
  id: string;
  title: string;
  intro: string;
  ticket: string;
  author: string;
  created: string;
  /** The review this one carries on from, or empty. */
  follows: string;
  sections: { title: string; intro: string; choice?: "single"; items: ReviewItem[] }[];
}

/** A note on one spot of a picture. */
export interface Pin {
  src: string;
  /** Percent of the picture's width and height, from its top left corner. */
  x: number;
  y: number;
  text: string;
}

export interface Answer {
  /** 0 is unrated. */
  stars: number;
  verdict: Verdict | "";
  comment: string;
  pins?: Pin[];
}

export interface Answers {
  updated: string;
  /** When the user said they were done, or empty. */
  finished: string;
  notes: string;
  items: Record<string, Answer>;
}

export interface Review {
  deck: Deck;
  answers: Answers;
}

/** A review with what the page needs to show it. */
export interface OpenedReview extends Review {
  /** The text of each document in it. */
  docs: Record<string, string>;
  /** The round before this one. */
  previous: Review | null;
  /** 1 for a review that follows nothing. */
  round: number;
}

export interface ReviewSummary {
  id: string;
  round: number;
  title: string;
  ticket: string;
  author: string;
  created: string;
  finished: string;
  total: number;
  answered: number;
  /** Its first picture, or empty. */
  cover: string;
  /** What is in it, in a few words. */
  about: string;
  /** Titles of the items with a pick. */
  picked: string[];
}

export interface UsageWindow {
  name: string;
  /** Percent, 0 to 100. Null when the service didn't say. */
  used: number | null;
  /** ISO time, or empty when the window hasn't started. */
  resets: string;
}

export interface Plan {
  name: string;
  windows: UsageWindow[];
  /** When these numbers were true. */
  read: string;
}

export interface Usage {
  plans: Plan[];
  /** What to do about a plan that can't be shown. */
  hints: string[];
  /** Newer numbers are on their way. */
  refreshing: boolean;
}

const HOUR = 3_600_000;
/** Before this share of a window has passed, what was used says little about the rest. */
const TOO_EARLY = 5;

export interface Pace {
  /** Percent of the window's time that has passed. */
  passed: number;
  /** Percent used by the reset if it goes on like this. Null when it is too early to tell. */
  expected: number | null;
  /** When it runs out at this pace, as an ISO time, or empty if it lasts until the reset. */
  out: string;
}

/** How fast a window is being used up. Null for one that hasn't started, or whose length isn't known. */
export function pace({ name, used, resets }: UsageWindow, now = Date.now()): Pace | null {
  const length = /^5-hour/i.test(name) ? 5 * HOUR : /week/i.test(name) ? 7 * 24 * HOUR : 0;
  const end = Date.parse(resets);
  if (!length || Number.isNaN(end) || used === null) return null;
  const since = Math.min(length, Math.max(0, length - (end - now)));
  const passed = (since / length) * 100;
  if (passed < TOO_EARLY) return { passed, expected: null, out: "" };
  const expected = (used / passed) * 100;
  return { passed, expected, out: expected > 100 && used < 100 ? new Date(now + since * (100 / used - 1)).toISOString() : "" };
}

/** Rounds, but only says 0% or 100% when that is exactly so. */
export function percent(used: number): string {
  const rounded = Math.round(used);
  if (rounded === 100 && used < 100) return "99%";
  if (rounded === 0 && used > 0) return "1%";
  return `${rounded}%`;
}

const QUIET_AFTER = 2 * 3600_000;

/**
 * How long a claimed ticket has gone without a sign of work, in milliseconds, or 0 if that isn't long.
 * A hint, not a verdict: the agent may be busy with something it hasn't noted down.
 */
export function quietFor(ticket: Ticket, now = Date.now()): number {
  if (!ticket.claimed_by || ticket.claimed_by === "human") return 0;
  const last = Date.parse(ticket.log.at(-1)?.at ?? ticket.claimed_at);
  return now - last > QUIET_AFTER ? now - last : 0;
}

/** An agent the board can open on a ticket. */
export interface AgentTool {
  id: string;
  name: string;
}

/**
 * How far the newest private work has come. `behind` is still to be prepared, `committed` only has to be pushed.
 * A public repository that is worked on directly skips `prepared` and `read`.
 */
export type ReleaseStage = "behind" | "prepared" | "read" | "committed" | "current";

export interface CommitLine {
  sha: string;
  at: string;
  text: string;
  /** Ids named in its message. */
  tickets: string[];
}

/** A project's private and public sides, compared. */
export interface PublicSide {
  stage: ReleaseStage;
  /** Whether `hive publish` makes it. If not, it is a repository of its own that is worked on directly. */
  generated: boolean;
  dev: {
    folder: string;
    /** Empty when the folder isn't in git. */
    branch: string;
    /** The branch releases are made from. */
    from: string;
    /** Changed files that aren't committed. */
    unsaved: number;
    last: CommitLine | null;
  };
  public: {
    folder: string;
    /** Its newest tag. Empty before the first one. */
    version: string;
    /** Commits that are public since that tag. */
    since: number;
    /** What is online, as far as this computer knows. Null when nothing is. */
    last: CommitLine | null;
    /** Its web page, when the remote's address says. */
    address: string;
  };
  /** Private commits that aren't public, the newest first. */
  commits: CommitLine[];
  /** What going public would change. */
  files: { name: string; change: "add" | "change" | "remove" }[];
  /** Why it can't be compared, or empty. */
  problem: string;
}

/** Commits say more than files. Without any on record, such as after an edit to the list of files, those are counted. */
export const changesIn = (side: PublicSide) => side.commits.length || side.files.length;

/** One line in the list of projects. */
export interface Project {
  key: string;
  name: string;
  /** Its folder, with ~ for the home folder. */
  root: string;
  /** Tickets and reviews waiting for the user. */
  waiting: number;
  doing: number;
  ready: number;
  /** Null without a public side. */
  public: { stage: ReleaseStage; version: string; changes: number } | null;
  /** Why it can't be read, or empty. */
  problem: string;
}

/** A ticket or a review, as the page of all projects shows it. */
export interface Entry {
  id: string;
  /** What to put after # in the project's address to open it. */
  link: string;
  title: string;
  by: string;
  /** The last sign of work on it. */
  at: string;
  /** An agent claimed it and hasn't written anything for long. */
  quiet: boolean;
  done: number;
  total: number;
  /** A review's first picture, or empty. */
  cover: string;
}

export interface LogLine extends LogEntry {
  id: string;
  title: string;
}

/** One project on the page of all projects. */
export interface Survey {
  project: Project;
  waiting: Entry[];
  doing: Entry[];
  /** Its latest log lines, newest first. */
  log: LogLine[];
}

/** A ticket found by searching all projects. */
export interface Found {
  project: { key: string; name: string };
  id: string;
  title: string;
  state: State;
  /** The line that matched, if the title didn't. */
  text: string;
}

export function isAnswered(answer: Answer | undefined): boolean {
  return !!answer && (answer.stars > 0 || answer.verdict !== "" || answer.comment.trim() !== "" || !!answer.pins?.length);
}

/** A single-choice section contributes one question, regardless of option comments. */
export function reviewProgress(sections: Deck["sections"], answers: Answers) {
  let answered = 0;
  let total = 0;
  const unanswered = new Set<string>();
  for (const section of sections) {
    if (section.choice === "single") {
      total++;
      if (section.items.some(item => answers.items[item.id]?.verdict === "pick")) answered++;
      else for (const item of section.items) unanswered.add(item.id);
    } else {
      total += section.items.length;
      for (const item of section.items) {
        if (isAnswered(answers.items[item.id])) answered++;
        else unanswered.add(item.id);
      }
    }
  }
  return { answered, total, unanswered };
}
