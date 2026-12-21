/**
 * Plan limits for Claude Code and Antigravity, kept per user rather than per project. No credentials:
 * Claude Code hands its numbers to the status line command, and Antigravity has a command that prints them.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HiveError } from "./store.ts";
import type { Plan, Usage, UsageWindow } from "./types.ts";

const STALE = 5 * 60_000;
const CLAUDE_WINDOWS = { five_hour: "5-hour", seven_day: "Weekly" } as const;

const cacheDir = () => path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "hivekeeper");
const claudeCache = () => path.join(cacheDir(), "claude.json");
const antigravityCache = () => path.join(cacheDir(), "antigravity.json");

/** Epoch seconds, as Claude Code sends them. */
interface Reading {
  used: number;
  resets: number;
  read: number;
}
type ClaudeReadings = Partial<Record<keyof typeof CLAUDE_WINDOWS, Reading>>;

/** Takes what Claude Code writes to a status line command. Returns the merged readings. */
export function recordClaude(input: unknown, now = Date.now()): ClaudeReadings {
  const saved = readJson<ClaudeReadings>(claudeCache()) ?? {};
  const limits = (input as { rate_limits?: Record<string, { used_percentage?: unknown; resets_at?: unknown } | null> } | null)?.rate_limits;
  let changed = false;
  for (const key of Object.keys(CLAUDE_WINDOWS) as (keyof typeof CLAUDE_WINDOWS)[]) {
    const used = limits?.[key]?.used_percentage;
    const resets = limits?.[key]?.resets_at;
    if (typeof used !== "number" || typeof resets !== "number") continue;
    const next = { used, resets, read: Math.floor(now / 1000) };
    if (!isNewer(next, saved[key])) continue;
    saved[key] = next;
    changed = true;
  }
  if (changed) writeJson(claudeCache(), saved);
  return saved;
}

/**
 * Every open session reports, and an idle one repeats numbers from hours ago. Use only goes up within
 * a window, so a lower figure for the same window, or any figure for an earlier one, is old news.
 */
function isNewer(next: Reading, saved: Reading | undefined): boolean {
  if (!saved || next.resets > saved.resets + 60) return true;
  return next.resets >= saved.resets - 60 && next.used >= saved.used;
}

function claudePlan(now: number): Plan | null {
  const saved = readJson<ClaudeReadings>(claudeCache());
  if (!saved) return null;
  const entries = Object.entries(saved) as [keyof typeof CLAUDE_WINDOWS, Reading][];
  if (!entries.length) return null;
  return {
    name: "Claude",
    windows: entries.map(([key, value]) => current({ name: CLAUDE_WINDOWS[key], used: value.used, resets: iso(value.resets * 1000) }, now)),
    read: iso(Math.max(...entries.map(([, value]) => value.read)) * 1000),
  };
}

/** A window past its reset has started again from nothing. */
function current(window: UsageWindow, now: number): UsageWindow {
  return window.resets && Date.parse(window.resets) <= now ? { ...window, used: 0, resets: "" } : window;
}

let inFlight: Promise<void> | null = null;
let antigravityMissing = false;

/** Asks Antigravity, which takes a few seconds. Does nothing if the last answer is recent. */
export function refreshAntigravity(force = false): Promise<void> {
  if (inFlight) return inFlight;
  const saved = readJson<{ read: string }>(antigravityCache());
  if (!force && saved && Date.now() - Date.parse(saved.read) < STALE) return Promise.resolve();
  inFlight = new Promise<void>((resolve) => {
    // Without --log-file it leaves a new log behind each time.
    execFile("agy", ["--log-file", os.devNull, "usage", "--json"], { timeout: 30_000 }, (error, stdout) => {
      antigravityMissing = (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
      const plans = error ? null : parseAntigravity(stdout);
      // On failure the old numbers stay, with their age showing.
      if (plans) writeJson(antigravityCache(), { read: iso(Date.now()), plans });
      resolve();
    });
  }).finally(() => { inFlight = null; });
  return inFlight;
}

export function parseAntigravity(stdout: string): { name: string; windows: UsageWindow[] }[] | null {
  interface Bucket { name?: string; window?: string; remaining_fraction?: number; reset_time?: string }
  try {
    const groups = JSON.parse(stdout).command.data.groups as { name: string; buckets: Bucket[] }[];
    const names: Record<string, string> = { "5h": "5-hour", weekly: "Weekly" };
    return groups.map((group) => ({
      name: group.name.replace(/ models$/i, "") + " (Antigravity)",
      windows: group.buckets
        .map((bucket) => ({
          name: names[bucket.window ?? ""] ?? bucket.name ?? "Limit",
          used: typeof bucket.remaining_fraction === "number" ? (1 - bucket.remaining_fraction) * 100 : null,
          resets: bucket.reset_time ?? "",
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }));
  } catch {
    return null;
  }
}

export function readUsage(now = Date.now()): Usage {
  const claude = claudePlan(now);
  const saved = readJson<{ read: string; plans: { name: string; windows: UsageWindow[] }[] }>(antigravityCache());
  const antigravity = (saved?.plans ?? []).map((plan) => ({
    ...plan, windows: plan.windows.map((window) => current(window, now)), read: saved!.read,
  }));
  const hints: string[] = [];
  if (!claude && fs.existsSync(claudeDir())) {
    hints.push(
      isConnected()
        ? "Claude: numbers appear after the next reply in Claude Code (Pro, Max and Ultra plans)"
        : "Claude: not connected yet. Run: hive usage connect",
    );
  }
  if (!saved && !antigravityMissing && !inFlight) hints.push("Antigravity: couldn't read its usage. Try: agy usage");
  return { plans: [...(claude ? [claude] : []), ...antigravity], hints, refreshing: inFlight !== null };
}

const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
const settingsFile = () => path.join(claudeDir(), "settings.json");
const COMMAND = "hive statusline";

interface Settings {
  statusLine?: { type?: string; command?: string };
}

/** Puts Hivekeeper in front of the user's status line. Theirs still runs and is what they see. */
export function connectClaude(): string {
  const settings = readSettings();
  const existing = settings.statusLine?.command;
  if (existing?.startsWith(COMMAND)) return "Already connected";
  const command = existing ? `${COMMAND} --then ${quote(existing)}` : COMMAND;
  settings.statusLine = { ...settings.statusLine, type: "command", command };
  writeSettings(settings);
  return existing ? `Connected. Your own status line still shows: ${existing}` : "Connected";
}

/** Puts the user's status line back as it was. */
export function disconnectClaude(): string {
  const settings = readSettings();
  const command = settings.statusLine?.command;
  if (!command?.startsWith(COMMAND)) return "Not connected";
  const existing = command.slice(COMMAND.length).match(/^ --then (.+)$/s)?.[1];
  if (existing) settings.statusLine = { ...settings.statusLine, command: unquote(existing) };
  else delete settings.statusLine;
  writeSettings(settings);
  return "Disconnected";
}

function isConnected(): boolean {
  try {
    return readSettings().statusLine?.command?.startsWith(COMMAND) ?? false;
  } catch {
    return false;
  }
}

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
const unquote = (text: string) => text.slice(1, -1).replaceAll(`'\\''`, "'");

function readSettings(): Settings {
  if (!fs.existsSync(settingsFile())) return {};
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), "utf8")) as Settings;
  } catch {
    throw new HiveError(`${settingsFile()} isn't valid JSON, so it was left alone`);
  }
}

function writeSettings(settings: Settings): void {
  // Settings are often a link into a dotfiles folder. Write to the real file and keep the link.
  const file = fs.existsSync(settingsFile()) ? fs.realpathSync(settingsFile()) : settingsFile();
  writeJson(file, settings);
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  const mode = fs.existsSync(file) ? fs.statSync(file).mode : 0o600;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode });
  fs.renameSync(temporary, file);
}

function iso(time: number): string {
  return new Date(time).toISOString().replace(/\.\d+Z$/, "Z");
}
