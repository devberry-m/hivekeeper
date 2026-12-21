/** Finds, starts and stops the board that belongs to a project. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { HiveError, type Store } from "./store.ts";

interface Board {
  url: string;
  pid: number;
}

const recordOf = (store: Store) => path.join(store.root, "hive", ".board");

export function record(store: Store, url: string): void {
  fs.writeFileSync(recordOf(store), JSON.stringify({ url, pid: process.pid } satisfies Board));
}

export function forget(store: Store): void {
  try {
    if ((JSON.parse(fs.readFileSync(recordOf(store), "utf8")) as Board).pid === process.pid) fs.rmSync(recordOf(store));
  } catch {
    // Already gone.
  }
}

/** Asks the address in the record who it is, because the port may have passed to something else. */
export async function find(store: Store): Promise<Board | null> {
  try {
    const board = JSON.parse(fs.readFileSync(recordOf(store), "utf8")) as Board;
    const response = await fetch(new URL("/api/about", board.url), { signal: AbortSignal.timeout(1000) });
    const about = (await response.json()) as { root: string; pid: number };
    return about.root === store.root ? { url: board.url, pid: about.pid } : null;
  } catch {
    return null;
  }
}

/** The running board, or a new one in the background. */
export async function ensure(store: Store): Promise<Board> {
  const running = await find(store);
  if (running) return running;
  spawn(process.execPath, [process.argv[1]!, "board", "--no-open"], { cwd: store.root, detached: true, stdio: "ignore" }).unref();
  for (let tries = 0; tries < 50; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = await find(store);
    if (started) return started;
  }
  throw new HiveError("the board didn't start. Run it yourself to see why: hive board");
}
