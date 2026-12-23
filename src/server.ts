/** The board's local server: a small JSON API, a change stream and the built web files. */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HUMAN } from "./actor.ts";
import { installedAgents, startAgent } from "./agents.ts";
import { HiveError, type Change, type Fields, type NewTicket, type Store } from "./store.ts";
import { listProjects, openProject, searchProjects, surveyProjects } from "./projects.ts";
import { publicSide } from "./public.ts";
import { IMAGE_TYPES, MEDIA_TYPES, PAGE_TYPES, Reviews, type AnswerPatch } from "./reviews.ts";
import type { State } from "./types.ts";
import { readUsage, refreshUsage } from "./usage.ts";

const WEB = fileURLToPath(new URL("../dist/web/", import.meta.url));
const DEFAULT_PORT = 4680;
const MAX_BODY = 1024 * 1024;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
};

/** What the board can send to change a ticket. Each key is one kind of change. */
interface Patch {
  state?: State;
  fields?: Fields;
  check?: { index: number; done: boolean };
  body?: { text: string; rev: string };
  note?: string;
  release?: true;
}

export interface Running {
  url: string;
  close: () => Promise<void>;
}

/** Pages listening for changes, by project folder. A folder is watched only while a page is open on it. */
type Rooms = Map<string, { listeners: Set<http.ServerResponse>; stop: () => void }>;

/** `home` is the project shown at an address that doesn't name one. */
export async function serve(home: Store, port?: number): Promise<Running> {
  const rooms: Rooms = new Map();
  const server = http.createServer((request, response) => {
    handle(home, rooms, request, response).catch((error: unknown) => {
      const known = error instanceof HiveError;
      if (!known) console.error(error);
      send(response, known ? error.status : 500, { error: known ? error.message : "Something went wrong" });
    });
  });

  const actual = await listen(server, port);
  const heartbeat = setInterval(() => {
    for (const { listeners } of rooms.values()) for (const listener of listeners) listener.write(": still here\n\n");
  }, 25_000);

  return {
    url: `http://127.0.0.1:${actual}/`,
    close: () => {
      clearInterval(heartbeat);
      for (const { stop } of rooms.values()) stop();
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

function listenTo(store: Store, rooms: Rooms, response: http.ServerResponse): void {
  let room = rooms.get(store.root);
  if (!room) {
    const listeners = new Set<http.ServerResponse>();
    fs.mkdirSync(store.ticketsDir, { recursive: true });
    let pending: NodeJS.Timeout | undefined;
    // The lock comes and goes with every write, and the write itself is what matters.
    const watcher = fs.watch(path.dirname(store.ticketsDir), { recursive: true }, (_event, name) => {
      if (name && /(^|[\\/])\.lock|\.tmp$/.test(name)) return;
      clearTimeout(pending);
      pending = setTimeout(() => {
        for (const listener of listeners) listener.write("event: change\ndata: {}\n\n");
      }, 60);
    });
    // The folder may be deleted while it is watched.
    watcher.on("error", () => {});
    room = { listeners, stop: () => { clearTimeout(pending); watcher.close(); } };
    rooms.set(store.root, room);
  }
  const { listeners, stop } = room;
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
  response.write("retry: 1000\n\n");
  listeners.add(response);
  response.on("close", () => {
    listeners.delete(response);
    if (listeners.size) return;
    stop();
    rooms.delete(store.root);
  });
}

/** A port the user chose must work. The default moves up if something else has it. */
async function listen(server: http.Server, port?: number): Promise<number> {
  for (let candidate = port ?? DEFAULT_PORT; ; candidate++) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(candidate, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      return (server.address() as { port: number }).port;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
      if (port !== undefined || candidate >= DEFAULT_PORT + 20) {
        throw new HiveError(`port ${candidate} is in use. Choose another with --port`);
      }
    }
  }
}

async function handle(
  home: Store,
  rooms: Rooms,
  request: http.IncomingMessage,
  response: http.ServerResponse,
): Promise<void> {
  // A page on another site could point its own name at 127.0.0.1. Its Host header gives it away.
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.headers.host ?? "")) {
    throw new HiveError("Unexpected Host header", 403);
  }
  const { pathname: address, searchParams } = new URL(request.url ?? "/", "http://localhost");
  const method = request.method ?? "GET";
  if (!address.startsWith("/api/")) return sendFile(response, /^\/(all|p\/[\w-]+)\/?$/.test(address) ? "/" : address);
  if (method === "GET" && address === "/api/projects") return send(response, 200, listProjects());
  if (method === "GET" && address === "/api/overview") return send(response, 200, surveyProjects());
  if (method === "GET" && address === "/api/search") return send(response, 200, searchProjects(searchParams.get("q") ?? ""));
  if (method === "GET" && address === "/api/about") return send(response, 200, { pid: process.pid });

  if (method === "GET" && address === "/api/agents") return send(response, 200, installedAgents());

  const named = /^\/api\/p\/([\w-]+)(\/.+)$/.exec(address);
  const store = named ? openProject(named[1]!) : home;
  const pathname = named ? `/api${named[2]}` : address;

  if (method === "GET" && pathname === "/api/board") {
    const { git: _git, ...project } = store.config;
    const { tickets, problems } = store.read();
    const { reviews, problems: more } = new Reviews(store).list();
    const { tickets: elsewhere, clashes } = store.elsewhere(tickets);
    return send(response, 200, { project, tickets, elsewhere, reviews, problems: [...problems, ...clashes, ...more] });
  }
  if (method === "GET" && pathname === "/api/public") return send(response, 200, publicSide(store));
  if (method === "GET" && pathname === "/api/usage") {
    // Answers with what is known now. The page asks again while `refreshing` is true.
    void refreshUsage();
    return send(response, 200, readUsage());
  }
  const review = /^\/api\/reviews\/([\w.-]+)(\/file)?$/.exec(pathname);
  if (method === "GET" && review) {
    const reviews = new Reviews(store);
    if (review[2]) return sendReviewFile(request, response, reviews.file(review[1]!, searchParams.get("src") ?? ""));
    return send(response, 200, reviews.open(review[1]!));
  }
  if (method === "GET" && pathname === "/api/events") return listenTo(store, rooms, response);

  // Browsers won't send this content type to another origin without asking first, and we never agree.
  if (method !== "GET" && request.headers["content-type"] !== "application/json") {
    throw new HiveError("Send application/json", 415);
  }
  if (method === "POST" && pathname === "/api/tickets") {
    const input = (await readJson(request)) as unknown as NewTicket;
    if (typeof input.title !== "string") throw new HiveError("a ticket needs a title");
    return send(response, 201, store.create(input, HUMAN));
  }
  if (method === "PATCH" && review && !review[2]) {
    return send(response, 200, new Reviews(store).answer(review[1]!, (await readJson(request)) as AnswerPatch).answers);
  }
  const starting = /^\/api\/tickets\/([\w-]+)\/start$/.exec(pathname)?.[1];
  if (method === "POST" && starting) {
    return send(response, 200, await startAgent(store, starting, (await readJson(request)).tool));
  }
  const id = /^\/api\/tickets\/([\w-]+)$/.exec(pathname)?.[1];
  if (method === "PATCH" && id) {
    return send(response, 200, applyPatch(store, id, (await readJson(request)) as Patch));
  }
  throw new HiveError("Not found", 404);
}

function applyPatch(store: Store, id: string, patch: Patch): Change {
  if (patch.body) return store.writeBody(id, String(patch.body.text), String(patch.body.rev), HUMAN);
  if (patch.state) return store.move(id, patch.state, HUMAN);
  if (patch.check) return store.check(id, [Number(patch.check.index)], Boolean(patch.check.done), HUMAN);
  if (patch.note) return store.note(id, String(patch.note), HUMAN);
  if (patch.release) return store.release(id, HUMAN);
  if (patch.fields) {
    const { title, description, priority, milestone, tags, depends_on } = patch.fields;
    return store.edit(id, { title, description, priority, milestone, tags, depends_on }, HUMAN);
  }
  throw new HiveError("Nothing to change");
}

async function readJson(request: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HiveError("That is too long", 413);
    chunks.push(chunk);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Reported below, with the other wrong shapes.
  }
  throw new HiveError("Expected a JSON object");
}

function send(response: http.ServerResponse, status: number, value: unknown): void {
  if (response.headersSent) return void response.end();
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

/** An SVG opened on its own is a page. This stops it running scripts here. */
const PICTURE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
/**
 * A page from a review may run its own scripts, also when opened on its own. The sandbox gives it an origin
 * of its own, so it can't read or change the board, and it can't load anything. On the board, where it is in
 * a frame, it can't leave for another address either.
 */
const PAGE_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; "
  + "media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts";

/** Browsers ask for parts of a clip, and can't skip around in one that only comes whole. */
function sendReviewFile(request: http.IncomingMessage, response: http.ServerResponse, file: string): void {
  const { size } = fs.statSync(file);
  const asked = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
  let start = 0;
  let end = size - 1;
  if (asked && (asked[1] || asked[2])) {
    // "-500" is the last 500 bytes, and "500-" is everything from there on.
    start = asked[1] ? Number(asked[1]) : Math.max(0, size - Number(asked[2]));
    if (asked[1] && asked[2]) end = Math.min(end, Number(asked[2]));
    if (start > end) {
      response.writeHead(416, { "content-range": `bytes */${size}` });
      return void response.end();
    }
    response.statusCode = 206;
    response.setHeader("content-range", `bytes ${start}-${end}/${size}`);
  }
  const extension = path.extname(file).toLowerCase();
  response.writeHead(response.statusCode, {
    "content-type": { ...IMAGE_TYPES, ...MEDIA_TYPES, ...PAGE_TYPES }[extension]!,
    "content-length": Math.max(0, end - start + 1),
    "accept-ranges": "bytes",
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
    "content-security-policy": extension in PAGE_TYPES ? PAGE_POLICY : PICTURE_POLICY,
  });
  if (!size) return void response.end();
  // Players drop a request part way when the user skips. That is no reason to keep the file open.
  const stream = fs.createReadStream(file, { start, end });
  stream.on("error", () => response.destroy());
  response.on("close", () => stream.destroy());
  stream.pipe(response);
}

function sendFile(response: http.ServerResponse, pathname: string): void {
  const file = path.join(WEB, path.normalize(pathname === "/" ? "/index.html" : pathname));
  const type = TYPES[path.extname(file)];
  if (!file.startsWith(WEB) || !type || !fs.existsSync(file)) {
    if (pathname === "/") throw new HiveError("The board isn't built yet. Run: npm run build", 503);
    throw new HiveError("Not found", 404);
  }
  response.writeHead(200, {
    "content-type": type,
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
    "content-security-policy":
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  fs.createReadStream(file).pipe(response);
}
