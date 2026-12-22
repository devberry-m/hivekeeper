/** The ticket file: OKF frontmatter plus a Markdown body with a few known sections. */
import { createHash } from "node:crypto";
import { parseDocument, type Document } from "yaml";
import { SECTION, getSection, setSection } from "./sections.ts";
import { PRIORITIES, STATES, type Criterion, type LogEntry, type Priority, type State, type Ticket } from "./types.ts";

/** A parsed file that can be changed and written back without losing unknown fields or comments. */
export interface TicketFile {
  meta: Document;
  body: string;
}

export function isState(value: unknown): value is State {
  return STATES.includes(value as State);
}

export function isPriority(value: unknown): value is Priority {
  return PRIORITIES.includes(value as Priority);
}

export function parseFile(source: string): TicketFile {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  if (!match) throw new Error("no YAML frontmatter");
  const meta = parseDocument(match[1]!);
  if (meta.errors.length > 0) {
    throw new Error(`invalid YAML: ${meta.errors[0]!.message.split("\n")[0]}`);
  }
  return { meta, body: text.slice(match[0].length).trim() };
}

export function renderFile({ meta, body }: TicketFile): string {
  return `---\n${meta.toString({ lineWidth: 0 }).trimEnd()}\n---\n${body.trim()}\n`;
}

export function toTicket(source: string, file: string): Ticket {
  const { meta, body } = parseFile(source);
  const raw: unknown = meta.toJS();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("frontmatter is not a set of fields");
  }
  const fields = raw as Record<string, unknown>;
  const text = (key: string) => (fields[key] == null ? "" : String(fields[key]));
  const list = (key: string) => {
    const value = fields[key];
    if (Array.isArray(value)) return value.filter((item) => item != null).map(String);
    return value == null || value === "" ? [] : [String(value)];
  };

  if (!text("id")) throw new Error("missing id");
  if (!isState(fields.state)) {
    throw new Error(`state is "${text("state")}", expected one of ${STATES.join(", ")}`);
  }

  return {
    id: text("id"),
    title: text("title") || text("id"),
    description: text("description"),
    state: fields.state,
    priority: isPriority(fields.priority) ? fields.priority : "medium",
    milestone: text("milestone"),
    tags: list("tags"),
    depends_on: list("depends_on"),
    claimed_by: text("claimed_by"),
    claimed_session: text("claimed_session"),
    claimed_at: text("claimed_at"),
    author: text("author"),
    created: text("created"),
    updated: text("updated"),
    updated_by: text("updated_by"),
    body,
    criteria: readCriteria(body),
    handoff: getSection(body, SECTION.handoff),
    log: readLog(body),
    rev: createHash("sha256").update(source).digest("hex").slice(0, 12),
    file,
    branch: "",
  };
}

const CHECKBOX = /^(\s*[-*]\s+\[)([ xX])(\]\s+)(.*)$/;

export function readCriteria(body: string): Criterion[] {
  return getSection(body, SECTION.criteria)
    .split("\n")
    .flatMap((line) => {
      const match = CHECKBOX.exec(line);
      return match ? [{ text: match[4]!.trim(), done: match[2] !== " " }] : [];
    });
}

/** `index` counts from 0. */
export function setCriterion(body: string, index: number, done: boolean): string {
  let seen = -1;
  const content = getSection(body, SECTION.criteria)
    .split("\n")
    .map((line) => {
      if (!CHECKBOX.test(line) || ++seen !== index) return line;
      return line.replace(CHECKBOX, (_, open, _mark, close, text) => `${open}${done ? "x" : " "}${close}${text}`);
    })
    .join("\n");
  if (seen < index || index < 0) {
    throw new Error(`there is no criterion ${index + 1} (this ticket has ${seen + 1})`);
  }
  return setSection(body, SECTION.criteria, content);
}

const LOG_LINE = /^- (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?Z) (\S+): (.*)$/;

export function readLog(body: string): LogEntry[] {
  return getSection(body, SECTION.log)
    .split("\n")
    .flatMap((line) => {
      const match = LOG_LINE.exec(line);
      return match ? [{ at: match[1]!, actor: match[2]!, text: match[3]! }] : [];
    });
}

export function appendLog(body: string, entry: LogEntry): string {
  const line = `- ${entry.at} ${entry.actor}: ${entry.text.replace(/\s+/g, " ").trim()}`;
  const existing = getSection(body, SECTION.log);
  return setSection(body, SECTION.log, existing ? `${existing}\n${line}` : line);
}
