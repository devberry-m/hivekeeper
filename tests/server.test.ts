import assert from "node:assert/strict";
import http from "node:http";
import { test, type TestContext } from "node:test";
import { serve } from "../src/server.ts";
import { CLAUDE, project } from "./helpers.ts";

async function board(t: TestContext) {
  const store = project(t);
  const running = await serve(store, 0);
  t.after(() => running.close());
  const send = (method: string, path: string, body?: unknown, type = "application/json") =>
    fetch(new URL(path, running.url), {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": type }, body: JSON.stringify(body) }),
    });
  return { store, url: running.url, send };
}

test("tickets can be created and changed from the board", async (t) => {
  const { store, send } = await board(t);
  assert.equal((await send("POST", "/api/tickets", { title: "From the board", criteria: ["a"] })).status, 201);
  const moved = await (await send("PATCH", "/api/tickets/HK-001", { state: "done" })).json() as { warnings: string[] };
  assert.deepEqual(moved.warnings, ["1 of 1 criteria unchecked"]);
  await send("PATCH", "/api/tickets/HK-001", { fields: { tags: ["ui"], id: "HK-999" } });
  assert.deepEqual(store.get("1").tags, ["ui"]);
  const { rev } = store.get("1");
  store.note("1", "newer", CLAUDE);
  assert.equal((await send("PATCH", "/api/tickets/HK-001", { body: { text: "x", rev } })).status, 409);
  assert.equal((await send("PATCH", "/api/tickets/HK-050", { state: "done" })).status, 404);
});

test("a change made by an agent reaches the open board", async (t) => {
  const { store, url } = await board(t);
  const response = await fetch(new URL("/api/events", url));
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  await reader.read();
  store.create({ title: "From the CLI" }, CLAUDE);
  assert.match((await reader.read()).value!, /event: change/);
  await reader.cancel();
});

test("requests from other sites and paths outside the web folder are turned away", async (t) => {
  const { url, send, store } = await board(t);
  const status = (path: string, host: string) =>
    new Promise((resolve) => http.get({ host: "127.0.0.1", port: new URL(url).port, path, headers: { host } }, (r) => resolve(r.resume().statusCode)));
  assert.equal(await status("/api/board", "evil.example"), 403);
  assert.equal(await status("/../../package.json", "localhost"), 404);
  assert.equal((await send("POST", "/api/tickets", { title: "Forged" }, "text/plain")).status, 415);
  assert.equal(store.read().tickets.length, 0);
});
