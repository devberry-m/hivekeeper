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
  sections: { title: string; intro: string; choice?: "single"; items: ReviewItem[] }[];
}

export interface Answer {
  /** 0 is unrated. */
  stars: number;
  verdict: Verdict | "";
  comment: string;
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

export interface ReviewSummary {
  id: string;
  title: string;
  ticket: string;
  author: string;
  created: string;
  finished: string;
  total: number;
  answered: number;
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
  /** Why it can't be read, or empty. */
  problem: string;
}

export function isAnswered(answer: Answer | undefined): boolean {
  return !!answer && (answer.stars > 0 || answer.verdict !== "" || answer.comment.trim() !== "");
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
