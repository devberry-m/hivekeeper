import type { Answer, Review, ReviewItem } from "./api.ts";
import { VERDICT_LABEL } from "./review.tsx";
import type { Contender } from "./versus.tsx";

/** What the user said about the same item in the round before. */
export interface Last {
  answer: Answer | undefined;
  pictures: Contender[];
}

const pictures = (item: ReviewItem) => (item.images.length ? item.images : item.compare.slice(1));

/** The items of the round before, by id: an item keeps its id as long as it keeps its title. */
export function lastTime(previous: Review | null): Map<string, Last> {
  const items = previous?.deck.sections.flatMap((section) => section.items) ?? [];
  return new Map(items.map((item) => [item.id, {
    answer: previous!.answers.items[item.id],
    pictures: pictures(item).map((picture) => ({ ...picture, deck: previous!.deck.id, name: `Last time: ${picture.label || item.title}` })),
  }]));
}

/** The old and the new pictures of an item, to compare. Empty unless there is something to see. */
export function sinceThen(item: ReviewItem, last: Last): Contender[] {
  const now = pictures(item);
  // The same file twice would show no difference, whatever changed in between.
  const old = last.pictures.filter((picture) => !now.some((other) => other.src === picture.src));
  return old.length && now.length ? [...old, ...now.map((picture) => ({ ...picture, name: `Now: ${picture.label || item.title}` }))] : [];
}

export function LastTime({ item, last, compare }: { item: ReviewItem; last: Last | undefined; compare: (pictures: Contender[], start: [number, number]) => void }) {
  if (!last) return null;
  const { answer } = last;
  const both = sinceThen(item, last);
  if (!answer && !both.length) return null;
  const notes = [answer?.comment.trim(), ...(answer?.pins ?? []).map((pin) => pin.text)].filter(Boolean);
  return (
    <div class={`last-time ${answer?.verdict ?? ""}`}>
      <p>Last time{answer?.verdict && <span class="verdict-name"> {VERDICT_LABEL[answer.verdict]}</span>}{!!answer?.stars && <span class="given"> {"★".repeat(answer.stars)}</span>}
        {both.length > 0 && <button class="link" onClick={() => compare(both, [0, both.findIndex((picture) => !picture.deck)])}>See what changed</button>}
      </p>
      {notes.map((note, index) => <blockquote key={index}>{note}</blockquote>)}
    </div>
  );
}
