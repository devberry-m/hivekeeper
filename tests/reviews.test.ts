import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Reviews, renderAnswers } from "../src/reviews.ts";
import { serve } from "../src/server.ts";
import { CLAUDE, HUMAN, project } from "./helpers.ts";

function setUp(t: TestContext) {
  const store = project(t);
  fs.writeFileSync(path.join(store.root, "in.png"), "inside");
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "hive-art-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, "out.png"), "outside");
  return { store, outside, reviews: new Reviews(store) };
}

test("a deck fills in what is left out and copies files from outside the project", (t) => {
  const { store, outside, reviews } = setUp(t);
  const { deck } = reviews.create(
    { title: "Pick one", items: [{ title: "Same", image: "in.png" }, { title: "Same", image: path.join(outside, "out.png") }] },
    store.root, CLAUDE,
  );
  const [first, second] = deck.sections[0]!.items;
  assert.deepEqual([first!.id, second!.id], ["same", "same-2"]);
  assert.equal(first!.images[0]!.src, "in.png");
  assert.equal(second!.images[0]!.src, `hive/reviews/${deck.id}/media/out.png`);
  fs.rmSync(outside, { recursive: true });
  assert.equal(fs.readFileSync(reviews.file(deck.id, second!.images[0]!.src), "utf8"), "outside");
  assert.deepEqual(reviews.get("pick-one").deck, deck);
});

test("a deck with a mistake says what it is and leaves nothing behind", (t) => {
  const { store, reviews } = setUp(t);
  const attempt = (deck: unknown) => () => reviews.create(deck, store.root, CLAUDE);
  assert.throws(attempt({ title: "X", items: [] }), /at least one item/);
  assert.throws(attempt({ title: "X", items: [{ title: "A", image: "gone.png" }] }), /gone\.png: no such file/);
  assert.throws(attempt({ title: "X", items: [{ title: "A", image: "hive/config.yml" }] }), /expected a file ending/);
  assert.throws(attempt({ title: "X", items: [{ title: "A", compare: ["in.png"] }] }), /exactly two/);
  assert.throws(attempt({ title: "X", ticket: "9", items: [{ title: "A" }] }), /no ticket HK-009/);
  assert.deepEqual(reviews.list(), { reviews: [], problems: [] });
});

test("answers merge, clear, finish once on the ticket and stay editable", (t) => {
  const { store, reviews } = setUp(t);
  store.create({ title: "Work" }, HUMAN);
  const { deck } = reviews.create({ title: "Pick", ticket: "1", items: [{ title: "A" }, { title: "B" }] }, store.root, CLAUDE);
  reviews.answer(deck.id, { items: { a: { stars: 4 } } });
  reviews.answer(deck.id, { items: { a: { verdict: "pick" }, b: { comment: "line one\nline two" } } });
  assert.deepEqual(reviews.get(deck.id).answers.items.a, { stars: 4, verdict: "pick", comment: "" });
  assert.equal(reviews.list().reviews[0]!.answered, 2);
  reviews.answer(deck.id, { finished: true });
  reviews.answer(deck.id, { finished: true });
  const after = reviews.answer(deck.id, { items: { b: { comment: "" } } });
  assert.deepEqual(Object.keys(after.answers.items), ["a"]);
  assert.equal(store.get("1").log.filter((entry) => entry.text.includes("finished the review Pick: pick: A")).length, 1);
  assert.match(renderAnswers(after), /A \(a\): PICK, 4\/5 stars[\s\S]*B \(b\): no answer/);
  assert.throws(() => reviews.answer(deck.id, { items: { zzz: { stars: 1 } } }), /no item/);
  assert.throws(() => reviews.answer(deck.id, { items: { a: { stars: 6 } } }), /0 to 5/);
});

test("the server only hands out pictures the deck names, from inside the project", async (t) => {
  const { store, outside, reviews } = setUp(t);
  fs.writeFileSync(path.join(store.root, "secret.png"), "not in the deck");
  const { deck } = reviews.create({ title: "Pick", items: [{ title: "A", image: "in.png" }] }, store.root, CLAUDE);
  const running = await serve(store, 0);
  t.after(() => running.close());
  const get = (src: string) => fetch(new URL(`/api/reviews/${deck.id}/file?src=${encodeURIComponent(src)}`, running.url));
  assert.equal(await (await get("in.png")).text(), "inside");
  assert.equal((await get("secret.png")).status, 404);
  assert.equal((await get("../../etc/passwd")).status, 404);
  fs.rmSync(path.join(store.root, "in.png"));
  fs.symlinkSync(path.join(outside, "out.png"), path.join(store.root, "in.png"));
  assert.equal((await get("in.png")).status, 404);
});

test("one command makes a review with a working link, and --wait returns when the user finishes", async (t) => {
  const { store } = setUp(t);
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const hive = async (...args: string[]) => (await promisify(execFile)(process.execPath, [cli, ...args], { cwd: store.root })).stdout;
  const { url } = JSON.parse(await hive("review", "new", "Pick", "--image", "in.png", "--json"));
  try {
    const address = url.replace("/p/", "/api/p/").replace("#review/", "reviews/");
    assert.equal((await fetch(address)).status, 200);
    const waiting = hive("review", "pick", "--wait");
    const send = (body: object) => fetch(address, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    await send({ items: { in: { verdict: "pick" } }, finished: true });
    assert.match(await waiting, /in \(in\): PICK/);
  } finally {
    // Before the project folder goes, or the board would be left running.
    await hive("board", "--stop");
  }
});

test("a single choice counts once, persists across reopening and preserves comments when switched", t => {
  const { store, reviews } = setUp(t);
  const { deck } = reviews.create({ title: "Layout", choice: "single", items: ["A", "B", "C"].map(title => ({ title })) }, store.root, CLAUDE);
  const progress = (count: number) => {
    const summary = reviews.list().reviews[0]!;
    assert.deepEqual([summary.answered, summary.total], [count, 1]);
    assert.match(renderAnswers(reviews.get(deck.id)), new RegExp(`Answered: ${count} of 1`));
  };
  progress(0);
  reviews.answer(deck.id, { items: { b: { verdict: "pick" } }, finished: true });
  progress(1);
  assert.deepEqual(Object.keys(reviews.get(deck.id).answers.items), ["b"]);
  reviews.answer(deck.id, { finished: false, items: { b: { comment: "Clear" } } });
  assert.equal(reviews.get(deck.id).answers.items.b?.verdict, "pick");
  reviews.answer(deck.id, { items: { c: { verdict: "pick" } } });
  progress(1);
  assert.deepEqual(reviews.get(deck.id).answers.items.b, { stars: 0, comment: "Clear", verdict: "" });
  assert.match(renderAnswers(reviews.get(deck.id)), /C \(c\): PICK/);
  assert.throws(() => reviews.answer(deck.id, { items: { a: { verdict: "pick" }, b: { verdict: "pick" } } }), /only one/);
  reviews.answer(deck.id, { items: { c: { verdict: "" } } });
  progress(0);
});

test("independent items still count separately alongside single-choice sections", t => {
  const { store, reviews } = setUp(t);
  const { deck } = reviews.create({ title: "Mixed", sections: [
    { choice: "single", items: [{ title: "A" }, { title: "B" }] },
    { items: [{ title: "C" }, { title: "D" }] },
  ] }, store.root, HUMAN);
  reviews.answer(deck.id, { items: { a: { comment: "Maybe" }, c: { stars: 3 }, d: { verdict: "pick" } } });
  assert.match(renderAnswers(reviews.get(deck.id)), /Answered: 2 of 3/);
  reviews.answer(deck.id, { items: { b: { verdict: "pick" } } });
  assert.match(renderAnswers(reviews.get(deck.id)), /Answered: 3 of 3/);
  assert.equal(reviews.list().reviews[0]!.answered, 3);
});

test("clips are copied with the deck and can be fetched in parts", async (t) => {
  const { store, outside, reviews } = setUp(t);
  fs.writeFileSync(path.join(outside, "ping.mp3"), "0123456789");
  const { deck } = reviews.create({ title: "Sound", items: [{ title: "Ping", media: [{ src: "ping.mp3", label: "Soft" }] }] }, outside, CLAUDE);
  const clip = deck.sections[0]!.items[0]!.media[0]!;
  assert.deepEqual(clip, { src: `hive/reviews/${deck.id}/media/ping.mp3`, label: "Soft" });
  assert.throws(() => reviews.create({ title: "X", items: [{ title: "A", media: ["out.png"] }] }, outside, CLAUDE), /ending in \.mp3/);

  const running = await serve(store, 0);
  t.after(() => running.close());
  const get = async (range?: string) => {
    const response = await fetch(new URL(`/api/reviews/${deck.id}/file?src=${encodeURIComponent(clip.src)}`, running.url), { headers: range ? { range } : {} });
    return [response.status, response.headers.get("content-range"), await response.text()];
  };
  assert.deepEqual(await get(), [200, null, "0123456789"]);
  assert.deepEqual(await get("bytes=2-4"), [206, "bytes 2-4/10", "234"]);
  assert.deepEqual(await get("bytes=7-"), [206, "bytes 7-9/10", "789"]);
  assert.deepEqual(await get("bytes=-2"), [206, "bytes 8-9/10", "89"]);
  assert.deepEqual(await get("bytes=5-99"), [206, "bytes 5-9/10", "56789"]);
  assert.deepEqual(await get("bytes=10-"), [416, "bytes */10", ""]);
});

test("the list says what a review is about, shows its first picture and names what was picked", (t) => {
  const { store, reviews } = setUp(t);
  const { deck } = reviews.create({ title: "Many", items: ["A", "B", "C", "D", "E", "F"].map((title) => ({ title, ...(title === "C" ? { image: "in.png" } : {}) })) }, store.root, CLAUDE);
  reviews.create({ title: "One", intro: "Read this.\nThen that.", items: [{ title: "Text" }] }, store.root, CLAUDE);
  reviews.answer(deck.id, { items: { b: { verdict: "pick" }, d: { verdict: "reject" } } });
  const listed = new Map(reviews.list().reviews.map((item) => [item.title, item]));
  assert.deepEqual([listed.get("Many")!.about, listed.get("Many")!.cover, listed.get("Many")!.picked], ["A, B, C, D, E and 1 more", "in.png", ["B"]]);
  assert.deepEqual([listed.get("One")!.about, listed.get("One")!.cover, listed.get("One")!.picked], ["Read this.", "", []]);
});

test("notes pinned on a picture count as an answer and tell the agent where they are", (t) => {
  const { store, reviews } = setUp(t);
  const { deck } = reviews.create({ title: "Pins", items: [{ title: "A", image: "in.png" }, { title: "B" }] }, store.root, CLAUDE);
  const pin = { src: "in.png", x: 62.5, y: 18, text: "Too close\nto the edge" };
  reviews.answer(deck.id, { items: { a: { pins: [pin] } } });
  reviews.answer(deck.id, { items: { a: { comment: "Nearly" } } });
  const review = reviews.get(deck.id);
  assert.deepEqual(review.answers.items.a!.pins, [pin]);
  assert.match(renderAnswers(review), /Answered: 1 of 2[\s\S]*> Nearly\n  - On in\.png, 62\.5% from the left and 18% from the top: Too close \/ to the edge/);

  // Saved while it is being typed: the space at the end is part of the next word.
  reviews.answer(deck.id, { items: { a: { pins: [{ ...pin, text: "make this " }] } } });
  assert.equal(reviews.get(deck.id).answers.items.a!.pins![0]!.text, "make this ");
  assert.throws(() => reviews.answer(deck.id, { items: { a: { pins: [{ ...pin, src: "" }] } } }), /needs the picture/);
  assert.throws(() => reviews.answer(deck.id, { items: { a: { pins: [{ ...pin, x: 140 }] } } }), /0 to 100/);
  reviews.answer(deck.id, { items: { a: { pins: [], comment: "" } } });
  assert.deepEqual(reviews.get(deck.id).answers.items, {});
});

test("a note stays when its picture is swapped, and doesn't stop later answers", (t) => {
  const { store, reviews } = setUp(t);
  const { deck } = reviews.create({ title: "Swap", items: [{ title: "A", image: "in.png" }] }, store.root, CLAUDE);
  reviews.answer(deck.id, { items: { a: { pins: [{ src: "in.png", x: 10, y: 20, text: "Redder" }] } } });
  const file = path.join(store.root, "hive/reviews", deck.id, "deck.yml");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("in.png", "new.png"));
  const review = reviews.answer(deck.id, { items: { a: { verdict: "pick" } }, finished: true });
  assert.match(renderAnswers(review), /PICK\n  - On in\.png \(no longer in the review\), 10% from the left and 20% from the top: Redder/);
});

test("a page runs shut in: scripts of its own, but no way to the board or out", async (t) => {
  const { store, outside, reviews } = setUp(t);
  fs.writeFileSync(path.join(outside, "mock.html"), "<script>1</script>");
  fs.writeFileSync(path.join(store.root, "other.html"), "not in the deck");
  const { deck } = reviews.create({ title: "Try", items: [{ title: "A", page: path.join(outside, "mock.html") }, { title: "B", image: "in.png" }] }, store.root, CLAUDE);
  const [page] = deck.sections[0]!.items[0]!.pages;
  assert.equal(page!.src, `hive/reviews/${deck.id}/media/mock.html`);
  const running = await serve(store, 0);
  t.after(() => running.close());
  const get = (src: string) => fetch(new URL(`/api/reviews/${deck.id}/file?src=${encodeURIComponent(src)}`, running.url));
  const answer = await get(page!.src);
  assert.equal(await answer.text(), "<script>1</script>");
  const policy = answer.headers.get("content-security-policy")!;
  assert.match(policy, /default-src 'none'.*sandbox allow-scripts$/);
  assert.doesNotMatch(policy, /allow-same-origin|connect-src|https?:/);
  assert.doesNotMatch((await get("in.png")).headers.get("content-security-policy")!, /script/);
  assert.equal((await get("other.html")).status, 404);
});

test("a review that follows another brings its answers along and counts the rounds", (t) => {
  const { store, reviews } = setUp(t);
  const ticket = store.create({ title: "Menu" }, CLAUDE).ticket;
  const make = (title: string, more: object = {}) => reviews.create({ title, items: [{ title: "Sidebar" }], ...more }, store.root, CLAUDE).deck;
  const first = make("Menus", { ticket: ticket.id });
  reviews.answer(first.id, { items: { sidebar: { verdict: "tweak", comment: "Wider" } } });
  const second = make("Wider menus", { follows: "menus" });
  assert.deepEqual([second.follows, second.ticket], [first.id, ticket.id]);
  const third = make("Third try", { follows: second.id });

  const opened = reviews.open(second.id);
  assert.deepEqual([opened.round, opened.previous?.answers.items.sidebar?.comment], [2, "Wider"]);
  assert.deepEqual(new Map(reviews.list().reviews.map((item) => [item.id, item.round])), new Map([[third.id, 3], [second.id, 2], [first.id, 1]]));
  assert.throws(() => make("Lost", { follows: "nothing-like-it" }), /no review/);

  fs.rmSync(path.join(store.root, "hive/reviews", second.id), { recursive: true });
  assert.deepEqual([reviews.open(third.id).round, reviews.open(third.id).previous], [2, null]);
});

test("a round whose first one was deleted doesn't mistake another review for it", (t) => {
  const { store, reviews } = setUp(t);
  const ticket = store.create({ title: "Logo" }, CLAUDE).ticket;
  const make = (more: object = {}) => reviews.create({ title: "Logo", items: [{ title: "A" }], ...more }, store.root, CLAUDE).deck;
  const first = make({ ticket: ticket.id });
  const second = make({ follows: first.id });
  assert.ok(second.id.startsWith(first.id));
  fs.rmSync(path.join(store.root, "hive/reviews", first.id), { recursive: true });
  assert.equal(reviews.open(second.id).previous, null);

  fs.rmSync(path.join(store.root, "hive/tickets", fs.readdirSync(path.join(store.root, "hive/tickets")).find((name) => name.includes("logo"))!));
  assert.equal(make({ follows: second.id }).ticket, "");
});
