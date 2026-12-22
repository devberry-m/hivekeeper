/** Finds, starts and stops the board. There is one per user, and it shows every project. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { keyOf, remember, stateDir } from "./projects.ts";
import { HiveError } from "./store.ts";

interface Board {
  url: string;
  pid: number;
}

const recordFile = () => path.join(stateDir(), "board.json");

export function record(url: string): void {
  fs.mkdirSync(stateDir(), { recursive: true });
  fs.writeFileSync(recordFile(), JSON.stringify({ url, pid: process.pid } satisfies Board));
}

export function forget(): void {
  try {
    if ((JSON.parse(fs.readFileSync(recordFile(), "utf8")) as Board).pid === process.pid) fs.rmSync(recordFile());
  } catch {
    // Already gone.
  }
}

/** Asks the address in the record who it is, because the port may have passed to something else. */
export async function find(): Promise<Board | null> {
  try {
    const board = JSON.parse(fs.readFileSync(recordFile(), "utf8")) as Board;
    const response = await fetch(new URL("/api/about", board.url), { signal: AbortSignal.timeout(1000) });
    const about = (await response.json()) as { pid: number };
    return about.pid === board.pid ? board : null;
  } catch {
    return null;
  }
}

/** Where a project is on the board. */
export function pageOf(board: { url: string }, root: string): string {
  return new URL(`/p/${keyOf(root)}/`, board.url).href;
}

/** The running board, or a new one in the background. */
export async function ensure(root: string): Promise<Board> {
  remember(root);
  const running = await find();
  if (running) return running;
  spawn(process.execPath, [process.argv[1]!, "board", "--no-open"], { cwd: root, detached: true, stdio: "ignore" }).unref();
  for (let tries = 0; tries < 50; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = await find();
    if (started) return started;
  }
  throw new HiveError("the board didn't start. Run it yourself to see why: hive board");
}
