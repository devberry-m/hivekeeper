/**
 * Review decks: an agent lays out options, the user answers in the browser, the agent reads the answers.
 * Each deck is a folder in hive/reviews/ holding deck.yml (the agent's) and answers.yml (the user's).
 */
import fs from "node:fs";
import path from "node:path";
import { parse, stringify } from "yaml";
import { HUMAN, type Actor } from "./actor.ts";
import { HiveError, slug, type Problem, type Store } from "./store.ts";
import {
  isAnswered, reviewProgress, VERDICTS, type Answer, type Answers, type Deck, type OpenedReview, type Picture, type Pin, type Review, type ReviewItem, type ReviewSummary,
} from "./types.ts";

export const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".gif": "image/gif", ".avif": "image/avif", ".svg": "image/svg+xml",
};
/** What browsers can play. */
export const MEDIA_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".m4a": "audio/mp4", ".flac": "audio/flac",
  ".mp4": "video/mp4", ".webm": "video/webm",
};
const DOC_TYPES = [".md", ".txt"];
export const PAGE_TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8" };

export interface AnswerPatch {
  items?: Record<string, Partial<Answer>>;
  notes?: string;
  finished?: boolean;
}

type Raw = Record<string, unknown>;

export class Reviews {
  private readonly store: Store;
  private readonly dir: string;

  constructor(store: Store) {
    this.store = store;
    this.dir = path.join(store.root, "hive", "reviews");
  }

  /** Everything about one review, for its page. */
  open(ref: string): OpenedReview {
    const review = this.get(ref);
    return { ...review, docs: this.docs(review), ...this.history(review.deck) };
  }

  /** The review this one carries on from, and how many there have been in a row. */
  private history(deck: Deck): { previous: Review | null; round: number } {
    const seen = new Set([deck.id]);
    let previous: Review | null = null;
    const ids = new Set(this.ids());
    // Only by its full id: part of one could fit another review once the right one is gone.
    for (let follows = deck.follows; follows && !seen.has(follows);) {
      seen.add(follows);
      if (!ids.has(follows)) break;
      // An earlier round that can't be read is no reason not to show this one.
      try {
        const review = this.get(follows);
        previous ??= review;
        follows = review.deck.follows;
      } catch {
        break;
      }
    }
    return { previous, round: seen.size };
  }

  /** Newest first. */
  list(): { reviews: ReviewSummary[]; problems: Problem[] } {
    const reviews: ReviewSummary[] = [];
    const problems: Problem[] = [];
    for (const id of this.ids()) {
      try {
        const { deck, answers } = this.get(id);
        const { answered, total } = reviewProgress(deck.sections, answers);
        const items = deck.sections.flatMap((section) => section.items);
        const names = items.length > 1 ? items.map((item) => item.title) : [deck.intro.split("\n")[0]!];
        reviews.push({
          id, round: this.history(deck).round, title: deck.title, ticket: deck.ticket, author: deck.author, created: deck.created,
          finished: answers.finished, total, answered,
          cover: items.flatMap((item) => [...item.images, ...item.compare.slice(1)])[0]?.src ?? "",
          about: names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : ""),
          picked: items.filter((item) => answers.items[item.id]?.verdict === "pick").map((item) => item.title),
        });
      } catch (error) {
        problems.push({ file: `hive/reviews/${id}`, message: (error as Error).message });
      }
    }
    return { reviews, problems };
  }

  /** Accepts a full id, any part of one that fits a single deck, or `latest`. */
  get(ref: string): Review {
    const id = this.resolve(ref);
    const deck = parse(fs.readFileSync(path.join(this.dir, id, "deck.yml"), "utf8")) as Raw;
    return { deck: { ...this.normalise(deck), id }, answers: this.readAnswers(id) };
  }

  /**
   * `base` is where relative paths in the input start from. Files outside the project are copied into
   * the deck, so it still works after an agent's scratch folder is cleared.
   */
  create(input: unknown, base: string, actor: Actor): Review {
    const deck = this.normalise(asObject(input, "a deck"));
    if (deck.follows) {
      const before = this.get(deck.follows).deck;
      deck.follows = before.id;
      if (this.store.read().tickets.some((ticket) => ticket.id === before.ticket)) deck.ticket ||= before.ticket;
    }
    if (deck.ticket) deck.ticket = this.store.get(deck.ticket).id;
    deck.author = actor.name;
    deck.created = this.store.stamp();

    return this.store.locked(() => {
      const stem = `${this.store.today()}-${slug(deck.title)}`;
      let id = stem;
      for (let n = 2; fs.existsSync(path.join(this.dir, id)); n++) id = `${stem}-${n}`;
      deck.id = id;
      const folder = path.join(this.dir, id);
      const copies: { from: string; to: string }[] = [];
      const place = (src: string, allowed: string[]) => this.place(src, base, folder, allowed, copies);
      for (const item of deck.sections.flatMap((section) => section.items)) {
        for (const picture of [...item.images, ...item.compare]) picture.src = place(picture.src, Object.keys(IMAGE_TYPES));
        for (const clip of item.media) clip.src = place(clip.src, Object.keys(MEDIA_TYPES));
        for (const page of item.pages) page.src = place(page.src, Object.keys(PAGE_TYPES));
        if (item.doc) item.doc = place(item.doc, DOC_TYPES);
      }

      // Everything is checked before anything is written, so a bad path leaves nothing behind.
      fs.mkdirSync(folder, { recursive: true });
      for (const { from, to } of copies) {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
      }
      writeAtomic(path.join(folder, "deck.yml"), stringify(tidy(deck), { lineWidth: 0 }));
      if (deck.ticket) this.store.note(deck.ticket, `asked for a review: ${deck.title} (${id})`, actor);
      return { deck, answers: this.readAnswers(id) };
    });
  }

  /** Merges, so two open tabs or a slow save never wipe answers to other items. */
  answer(ref: string, patch: AnswerPatch): Review {
    return this.store.locked(() => {
      const { deck, answers } = this.get(ref);
      const known = new Map(deck.sections.flatMap((section) => section.items.map((item) => [item.id, item])));
      for (const [id, change] of Object.entries(patch.items ?? {})) {
        const item = known.get(id);
        if (!item) throw new HiveError(`this review has no item "${id}"`, 404);
        const next = checkAnswer({ ...(answers.items[id] ?? EMPTY), ...change });
        if (isAnswered(next)) answers.items[id] = next;
        else delete answers.items[id];
      }
      // Also enforce exclusivity for direct API writes and edits from another tab.
      for (const section of deck.sections) {
        if (section.choice !== "single") continue;
        const picks = section.items.filter(item => patch.items?.[item.id]?.verdict === "pick");
        if (picks.length > 1) throw new HiveError("pick only one option");
        for (const { id } of section.items) {
          const answer = answers.items[id];
          if (picks.length && id !== picks[0]!.id && answer?.verdict === "pick") {
            answer.verdict = "";
            if (!isAnswered(answer)) delete answers.items[id];
          }
        }
      }
      if (patch.notes !== undefined) answers.notes = String(patch.notes);
      const finishing = patch.finished === true && !answers.finished;
      if (patch.finished !== undefined) answers.finished = patch.finished ? answers.finished || this.store.stamp() : "";
      answers.updated = this.store.stamp();
      writeAtomic(path.join(this.dir, deck.id, "answers.yml"), stringify(answers, { lineWidth: 0 }));
      if (finishing && deck.ticket && this.store.read().tickets.some((ticket) => ticket.id === deck.ticket)) {
        this.store.note(deck.ticket, `finished the review ${deck.title}: ${outcome({ deck, answers })}`, HUMAN);
      }
      return { deck, answers };
    });
  }

  /** The text of each document in a deck. A missing file is shown as such, not as a broken page. */
  private docs({ deck }: Review): Record<string, string> {
    const docs: Record<string, string> = {};
    for (const { doc } of deck.sections.flatMap((section) => section.items)) {
      if (!doc) continue;
      try {
        docs[doc] = fs.readFileSync(this.locate(doc, DOC_TYPES), "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
      } catch {
        docs[doc] = `*${doc} can't be read.*`;
      }
    }
    return docs;
  }

  /** Only pictures, clips and pages the deck names can be fetched, whatever path is asked for. */
  file(ref: string, src: string): string {
    const named = this.get(ref).deck.sections.some((section) =>
      section.items.some((item) => [...item.images, ...item.compare, ...item.media, ...item.pages].some((picture) => picture.src === src)));
    if (!named) throw new HiveError("Not found", 404);
    return this.locate(src, Object.keys({ ...IMAGE_TYPES, ...MEDIA_TYPES, ...PAGE_TYPES }));
  }

  private ids(): string[] {
    if (!fs.existsSync(this.dir)) return [];
    return fs.readdirSync(this.dir).filter((id) => fs.existsSync(path.join(this.dir, id, "deck.yml"))).sort().reverse();
  }

  private resolve(ref: string): string {
    const ids = this.ids();
    if (ref === "latest" && ids[0]) {
      return this.list().reviews.sort((a, b) => b.created.localeCompare(a.created))[0]?.id ?? ids[0];
    }
    if (ids.includes(ref)) return ref;
    const matches = ref ? ids.filter((id) => id.includes(ref.toLowerCase())) : [];
    if (matches.length === 1) return matches[0]!;
    throw new HiveError(matches.length ? `"${ref}" fits several reviews: ${matches.join(", ")}` : `no review "${ref}"`, 404);
  }

  private readAnswers(id: string): Answers {
    const file = path.join(this.dir, id, "answers.yml");
    const saved = fs.existsSync(file) ? (parse(fs.readFileSync(file, "utf8")) as Partial<Answers> | null) : null;
    return { updated: "", finished: "", notes: "", ...saved, items: { ...saved?.items } };
  }

  /** A real file inside the project, with links followed so one can't point outside it. */
  private locate(src: string, allowed: string[]): string {
    const root = fs.realpathSync(this.store.root);
    const file = path.resolve(root, src);
    if (!allowed.includes(path.extname(file).toLowerCase()) || !fs.existsSync(file)) throw new HiveError("Not found", 404);
    const real = fs.realpathSync(file);
    if (!real.startsWith(root + path.sep)) throw new HiveError("Not found", 404);
    return real;
  }

  private place(src: string, base: string, folder: string, allowed: string[], copies: { from: string; to: string }[]): string {
    const file = path.resolve(base, src);
    if (!allowed.includes(path.extname(file).toLowerCase())) {
      throw new HiveError(`${src}: expected a file ending in ${allowed.join(", ")}`);
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HiveError(`${src}: no such file`);
    const root = fs.realpathSync(this.store.root);
    const real = fs.realpathSync(file);
    if (real.startsWith(root + path.sep)) return path.relative(root, real).split(path.sep).join("/");

    const existing = copies.find((copy) => copy.from === real);
    const { name, ext } = path.parse(real);
    let to = existing?.to ?? path.join(folder, "media", name + ext);
    for (let n = 2; !existing && copies.some((copy) => copy.to === to); n++) to = path.join(folder, "media", `${name}-${n}${ext}`);
    if (!existing) copies.push({ from: real, to });
    return path.relative(this.store.root, to).split(path.sep).join("/");
  }

  /** Fills in what an author may leave out, and says what is wrong in terms of their file. */
  private normalise(raw: Raw): Deck {
    const title = str(raw.title);
    if (!title) throw new HiveError("a deck needs a title");
    const used = new Set<string>();
    const sections = raw.sections === undefined ? [{ items: raw.items, choice: raw.choice }] : asList(raw.sections, "sections");
    const deck: Deck = {
      id: "", title, intro: str(raw.intro), ticket: str(raw.ticket), author: str(raw.author), created: str(raw.created), follows: str(raw.follows),
      sections: sections.map((value) => {
        const section = asObject(value, "a section");
        if (section.choice !== undefined && section.choice !== "single") throw new HiveError("expected choice: single");
        if (section.choice && !asList(section.items, "options").length) throw new HiveError("a choice needs options");
        return {
          ...(section.choice ? { choice: "single" as const } : {}),
          title: str(section.title),
          intro: str(section.intro),
          items: asList(section.items, `items in ${str(section.title) || "the deck"}`).map((item) => toItem(item, used)),
        };
      }),
    };
    if (!deck.sections.some((section) => section.items.length)) throw new HiveError("a deck needs at least one item");
    return deck;
  }
}

const EMPTY: Answer = { stars: 0, verdict: "", comment: "" };

/** What an agent reads. */
export function renderAnswers({ deck, answers }: Review): string {
  const { answered, total } = reviewProgress(deck.sections, answers);
  const lines = [
    `# ${deck.title}`, "",
    `Review: ${deck.id}${deck.ticket ? ` for ${deck.ticket}` : ""}`,
    answers.finished ? `Finished by the user at ${answers.finished}` : "Not finished: the user may still change these answers",
    `Answered: ${answered} of ${total}`,
  ];
  if (answers.notes.trim()) lines.push("", "## Overall notes", "", answers.notes.trim());
  for (const section of deck.sections) {
    lines.push("", `## ${section.title || "Items"}`);
    for (const item of section.items) {
      const answer = answers.items[item.id];
      const parts = answer ? [answer.verdict.toUpperCase(), answer.stars ? `${answer.stars}/5 stars` : ""].filter(Boolean) : [];
      lines.push("", `- ${item.title} (${item.id}): ${parts.join(", ") || (isAnswered(answer) ? "commented" : section.choice ? "not selected" : "no answer")}`);
      if (answer?.comment.trim()) lines.push(...answer.comment.trim().split("\n").map((line) => `  > ${line}`));
      for (const pin of answer?.pins ?? []) {
        const gone = [...item.images, ...item.compare].some((picture) => picture.src === pin.src) ? "" : " (no longer in the review)";
        lines.push(`  - On ${pin.src}${gone}, ${pin.x}% from the left and ${pin.y}% from the top: ${pin.text.trim().replace(/\s*\n\s*/g, " / ") || "marked, without a note"}`);
      }
    }
  }
  return lines.join("\n");
}

function outcome({ deck, answers }: Review): string {
  const items = deck.sections.flatMap((section) => section.items);
  const parts = VERDICTS.flatMap((verdict) => {
    const titles = items.filter((item) => answers.items[item.id]?.verdict === verdict).map((item) => item.title);
    return titles.length ? [`${verdict}: ${titles.slice(0, 6).join(", ")}${titles.length > 6 ? ` and ${titles.length - 6} more` : ""}`] : [];
  });
  return `${parts.join("; ") || "no verdicts"}. Read it with: hive review ${deck.id}`;
}

function toItem(value: unknown, used: Set<string>): ReviewItem {
  const raw = asObject(value, "an item");
  const title = str(raw.title);
  if (!title) throw new HiveError("every item needs a title");
  const pictures = (field: unknown, name: string): Picture[] =>
    (field === undefined || field === null ? [] : asList(field, `${name} of "${title}"`)).map((entry) => {
      if (typeof entry === "string") return { src: entry, label: "" };
      const picture = asObject(entry, `an entry in ${name} of "${title}"`);
      if (!str(picture.src)) throw new HiveError(`an entry in ${name} of "${title}" has no src`);
      return { src: str(picture.src), label: str(picture.label) };
    });
  const images = [...(raw.image ? pictures([raw.image], "image") : []), ...pictures(raw.images, "images")];
  const media = pictures(raw.media, "media");
  const pages = [...(raw.page ? pictures([raw.page], "page") : []), ...pictures(raw.pages, "pages")];
  const compare = pictures(raw.compare, "compare");
  if (compare.length !== 0 && compare.length !== 2) throw new HiveError(`compare of "${title}" needs exactly two pictures`);

  const stem = slug(str(raw.id) || title);
  let id = stem;
  for (let n = 2; used.has(id); n++) id = `${stem}-${n}`;
  used.add(id);
  return { id, title, text: str(raw.text), images, media, compare, pages, doc: str(raw.doc) };
}

function checkAnswer(answer: Answer): Answer {
  const { stars, verdict, comment, pins = [] } = answer;
  if (!Number.isInteger(stars) || stars < 0 || stars > 5) throw new HiveError("stars must be 0 to 5");
  if (verdict !== "" && !VERDICTS.includes(verdict)) throw new HiveError(`"${verdict}" is not a verdict`);
  const share = (value: unknown) => typeof value === "number" && value >= 0 && value <= 100;
  const kept = asList(pins, "pins").map((value) => {
    const pin = asObject(value, "a pin") as unknown as Pin;
    // Not whether the item has that picture: an agent may have swapped it, and what was said about it still counts.
    if (typeof pin.src !== "string" || !pin.src) throw new HiveError("a pin needs the picture it is on");
    if (!share(pin.x) || !share(pin.y)) throw new HiveError("a pin sits at 0 to 100 percent");
    return { src: pin.src, x: pin.x, y: pin.y, text: String(pin.text ?? "") };
  });
  return { stars, verdict, comment: String(comment), ...(kept.length ? { pins: kept } : {}) };
}

/** Leaves empty fields out of deck.yml. */
function tidy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(tidy);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== "" && !(Array.isArray(v) && !v.length)).map(([key, v]) => [key, tidy(v)]),
  );
}

function writeAtomic(file: string, text: string): void {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, text);
  fs.renameSync(temporary, file);
}

function str(value: unknown): string {
  return value === undefined || value === null ? "" : String(value).trim();
}

function asObject(value: unknown, what: string): Raw {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new HiveError(`expected ${what} to have named fields`);
  return value as Raw;
}

function asList(value: unknown, what: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new HiveError(`expected ${what} to be a list`);
  return value;
}
