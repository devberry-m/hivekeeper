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

/**
 * Makes this process the user's board, or returns the one that got there first. Several can start at the same
 * moment, one for each new chat.
 */
export async function record(url: string): Promise<Board | null> {
  fs.mkdirSync(stateDir(), { recursive: true });
  const temporary = `${recordFile()}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ url, pid: process.pid } satisfies Board));
  try {
    for (;;) {
      try {
        // Unlike a rename, this fails when there is a record already.
        fs.linkSync(temporary, recordFile());
        return null;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const other = await find();
      if (other) return other;
      fs.rmSync(recordFile(), { force: true }); // Left behind by a board that didn't get to clean up.
    }
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** Two boards can still clear the same old record at once. The one that isn't on record then has to go. */
export const isRecorded = async () => ((await find())?.pid ?? process.pid) === process.pid;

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
