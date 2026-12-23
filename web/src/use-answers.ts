import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { ApiError, sendAnswers, type Answer, type Answers, type AnswerPatch } from "./api.ts";

export type SaveState = "saved" | "saving" | "failed";
export const NO_ANSWER: Answer = { stars: 0, verdict: "", comment: "" };

const TYPING_PAUSE = 500;
const RETRY = 3000;

/**
 * Saves answers as they are given. What the user has entered but not yet saved always wins over what
 * comes back from disk, so a refresh in the middle of a sentence never loses it.
 */
export function useAnswers(id: string, saved: Answers, items: Set<string>) {
  const [server, setServer] = useState(saved);
  const [unsent, setUnsent] = useState<AnswerPatch>({});
  const [state, setState] = useState<SaveState>("saved");
  const [error, setError] = useState("");
  const latest = useRef<AnswerPatch>({});
  const timer = useRef<number | undefined>(undefined);
  const sending = useRef(false);
  const known = useRef(items);
  known.current = items;

  // A refresh that set off before a save can arrive after it, carrying the older answers.
  useEffect(() => setServer((known) => (saved.updated >= known.updated ? saved : known)), [saved]);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    // An item that was taken out of the review can't be saved, and must not hold up the rest.
    latest.current = still(latest.current, known.current);
    const patch = latest.current;
    if (sending.current || Object.keys(patch).length === 0) return;
    sending.current = true;
    let wait = 0;
    try {
      setServer(await sendAnswers(id, patch));
      latest.current = without(latest.current, patch);
      setUnsent(latest.current);
      setError("");
    } catch (problem) {
      wait = RETRY;
      setState("failed");
      setError(problem instanceof ApiError ? problem.message : "Couldn't save");
    } finally {
      sending.current = false;
    }
    if (Object.keys(latest.current).length) timer.current = window.setTimeout(() => void flush(), wait);
    else setState("saved");
  }, [id]);

  const change = useCallback((patch: AnswerPatch, typing = false) => {
    // Items merge one by one: another card may still be waiting to be saved.
    const items = { ...latest.current.items };
    for (const [item, fields] of Object.entries(patch.items ?? {})) items[item] = { ...items[item], ...fields };
    latest.current = { ...latest.current, ...patch, ...(Object.keys(items).length ? { items } : {}) };
    setUnsent(latest.current);
    setState("saving");
    clearTimeout(timer.current);
    if (typing) timer.current = window.setTimeout(() => void flush(), TYPING_PAUSE);
    else void flush();
  }, [flush]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (Object.keys(latest.current).length === 0) return;
      void flush();
      event.preventDefault();
    };
    addEventListener("beforeunload", warn);
    return () => {
      removeEventListener("beforeunload", warn);
      void flush();
    };
  }, [flush]);

  const answers: Answers = {
    ...server,
    notes: unsent.notes ?? server.notes,
    finished: unsent.finished === undefined ? server.finished : unsent.finished ? server.finished || new Date().toISOString() : "",
    items: { ...server.items },
  };
  for (const [item, fields] of Object.entries(unsent.items ?? {})) {
    answers.items[item] = { ...NO_ANSWER, ...answers.items[item], ...fields };
  }
  return { answers, change, flush, state, error };
}

function still({ items = {}, ...rest }: AnswerPatch, known: Set<string>): AnswerPatch {
  const kept = Object.entries(items).filter(([id]) => known.has(id));
  return kept.length ? { ...rest, items: Object.fromEntries(kept) } : rest;
}

/** What is left to send after `sent` was saved: only things changed again in the meantime. */
function without(current: AnswerPatch, sent: AnswerPatch): AnswerPatch {
  const left: AnswerPatch = {};
  if (current.notes !== undefined && current.notes !== sent.notes) left.notes = current.notes;
  if (current.finished !== undefined && current.finished !== sent.finished) left.finished = current.finished;
  for (const [id, fields] of Object.entries(current.items ?? {})) {
    const changed = Object.entries(fields).filter(([key, value]) => value !== sent.items?.[id]?.[key as keyof Answer]);
    if (changed.length) left.items = { ...left.items, [id]: Object.fromEntries(changed) };
  }
  return left;
}
