import type { AgentTool, Answer, Answers, Found, OpenedReview, Priority, PublicSide, Project, ReviewSummary, State, Survey, Ticket, Usage } from "../../src/types.ts";

export type * from "../../src/types.ts";
export { quietFor } from "../../src/types.ts";

export interface Board {
  project: { name: string; prefix: string };
  tickets: Ticket[];
  /** Tickets that are missing here, or have moved on in another branch. */
  elsewhere: Ticket[];
  reviews: ReviewSummary[];
  problems: { file: string; message: string }[];
}

export interface Change {
  ticket: Ticket;
  warnings: string[];
}

export interface Draft {
  title: string;
  what: string;
  criteria: string[];
  state: State;
  priority: Priority;
  tags: string[];
}

export const STATES: { id: State; label: string; empty: string }[] = [
  { id: "backlog", label: "Backlog", empty: "Ideas and follow-ups land here" },
  { id: "ready", label: "Ready", empty: "Nothing for an agent to pick up" },
  { id: "doing", label: "In progress", empty: "Nobody is working right now" },
  { id: "review", label: "Your review", empty: "Nothing is waiting for you" },
  { id: "done", label: "Done", empty: "Nothing finished yet" },
  { id: "dropped", label: "Dropped", empty: "Nothing dropped" },
];

export const PRIORITIES: Priority[] = ["urgent", "high", "medium", "low"];

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError("The board's server isn't running. Start it again with: hive board", 0);
  }
  const value = await response.json();
  if (!response.ok) throw new ApiError(value.error ?? response.statusText, response.status);
  return value as T;
}

/** The project this page shows. Empty at the plain address, which shows the one the board was started in. */
export const PROJECT = /^\/p\/([^/]+)/.exec(location.pathname)?.[1] ?? "";
const API = PROJECT ? `/api/p/${PROJECT}` : "/api";
export const EVENTS = `${API}/events`;

export const getOverview = () => call<Survey[]>("GET", "/api/overview");
export const searchTickets = (query: string) => call<Found[]>("GET", `/api/search?q=${encodeURIComponent(query)}`);
export const getProjects = () => call<Project[]>("GET", "/api/projects");
/** Null for a project without a public side. */
export const getPublic = () => call<PublicSide | null>("GET", `${API}/public`);
export const getBoard = () => call<Board>("GET", `${API}/board`);
export const getAgents = () => call<AgentTool[]>("GET", "/api/agents");
export const startAgent = (id: string, tool: string) => call<Change>("POST", `${API}/tickets/${id}/start`, { tool });
export const getUsage = () => call<Usage>("GET", "/api/usage");
export const createTicket = (draft: Draft) => call<Change>("POST", `${API}/tickets`, draft);
export interface AnswerPatch {
  /** Only the fields that changed. The server merges them. */
  items?: Record<string, Partial<Answer>>;
  notes?: string;
  finished?: boolean;
}

export const getReview = (id: string) => call<OpenedReview>("GET", `${API}/reviews/${id}`);
export const sendAnswers = (id: string, patch: AnswerPatch) => call<Answers>("PATCH", `${API}/reviews/${id}`, patch);
export const fileUrl = (id: string, src: string) => `${API}/reviews/${id}/file?src=${encodeURIComponent(src)}`;
/** A picture from a review in any project. */
export const projectFile = (key: string, review: string, src: string) => `/api/p/${key}/reviews/${review}/file?src=${encodeURIComponent(src)}`;
export const patchTicket = (id: string, patch: object) => call<Change>("PATCH", `${API}/tickets/${id}`, patch);

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" });

export const plural = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;

export function until(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`;
}

export function ago(iso: string): string {
  const minutes = (Date.parse(iso) - Date.now()) / 60_000;
  if (Number.isNaN(minutes)) return "";
  if (minutes > -1) return "just now";
  if (minutes > -60) return relative.format(Math.round(minutes), "minute");
  if (minutes > -60 * 24) return relative.format(Math.round(minutes / 60), "hour");
  return relative.format(Math.round(minutes / 60 / 24), "day");
}

/** `claude-code/claude-opus-5-6` is long for a card. The model is the part that differs. */
export function shortActor(actor: string): string {
  return actor.split("/").at(-1)!.replace(/^claude-(?=.)(?!code$)/, "");
}

export function vendor(actor: string): string {
  if (actor.startsWith("claude")) return "claude";
  if (actor.startsWith("antigravity")) return "antigravity";
  if (actor.startsWith("codex")) return "codex";
  return actor === "human" ? "human" : "other";
}
