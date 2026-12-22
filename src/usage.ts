/**
 * Plan limits for Claude Code, Codex and Antigravity, kept per user rather than per project. Each tool is asked
 * through its own CLI, which spends nothing from the plan. No credentials are read.
 */
import { execFile } from "node:child_process";
import { createInterface } from "node:readline";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanEnv } from "./agents.ts";
import type { Plan, Usage, UsageWindow } from "./types.ts";

const STALE = 5 * 60_000;

type Reading = Omit<Plan, "read">[];

interface Source {
  id: string;
  name: string;
  command: string;
  args: string[];
  parse: (stdout: string) => Reading | null;
  rpc?: boolean;
}

const SOURCES: Source[] = [
  {
    id: "codex",
    name: "Codex",
    command: "codex",
    args: ["app-server"],
    rpc: true,
    parse: parseCodex,
  },
  {
    id: "claude",
    name: "Claude",
    command: "claude",
    // Leaves out the user's hooks, connectors and history: this only asks a question.
    args: ["-p", "/usage", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config", "--setting-sources", ""],
    parse: parseClaude,
  },
  {
    id: "antigravity",
    name: "Antigravity",
    command: "agy",
    // Without --log-file it leaves a new log behind each time.
    args: ["--log-file", os.devNull, "usage", "--json"],
    parse: parseAntigravity,
  },
];

const inFlight = new Map<string, Promise<void>>();
/** Results of the last attempt in this process, so a tool that fails isn't asked again every minute. */
const attempts = new Map<string, { at: number; outcome: "ok" | "missing" | "failed" }>();

/** Asks each tool, which takes a few seconds. Skips one that was asked recently. */
export async function refreshUsage(force = false): Promise<void> {
  await Promise.all(SOURCES.map((source) => {
    const last = Math.max(Date.parse(load(source)?.read ?? "") || 0, attempts.get(source.id)?.at ?? 0);
    if (!force && Date.now() - last < STALE) return undefined;
    if (!inFlight.has(source.id)) inFlight.set(source.id, ask(source).finally(() => inFlight.delete(source.id)));
    return inFlight.get(source.id);
  }));
}

function ask(source: Source): Promise<void> {
  fs.mkdirSync(cacheDir(), { recursive: true });
  return new Promise((resolve) => {
    const child = execFile(source.command, source.args, { cwd: cacheDir(), env: cleanEnv(), timeout: 30_000, maxBuffer: 8 << 20 }, (error, stdout) => {
      const plans = error ? null : source.parse(stdout);
      const missing = (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
      attempts.set(source.id, { at: Date.now(), outcome: plans ? "ok" : missing ? "missing" : "failed" });
      // On failure the old numbers stay, with their age showing.
      if (plans) save(source, plans);
      resolve();
    });
    if (!source.rpc) {
      child.stdin?.end();
      return;
    }

    // Codex speaks newline-delimited JSON-RPC. Keep stdin open until the reply arrives.
    const input = child.stdin!;
    input.on("error", () => child.kill());
    const lines = createInterface({ input: child.stdout! });
    lines.on("line", (line) => {
      let reply;
      try {
        reply = JSON.parse(line);
      } catch {
        return;
      }
      if (reply?.id === 1 && reply.result) {
        input.write('{"method":"initialized"}\n');
        input.write('{"id":2,"method":"account/rateLimits/read"}\n');
      } else if (reply?.id === 1 || reply?.id === 2) {
        input.end();
      }
    });
    input.write('{"id":1,"method":"initialize","params":{"clientInfo":{"name":"hivekeeper","version":"1"}}}\n');
  });
}

export function parseCodex(stdout: string): Reading | null {
  interface Window { usedPercent: number; windowDurationMins?: number; resetsAt?: number }
  interface Bucket { limitId?: string; limitName?: string; primary?: Window; secondary?: Window }
  for (const line of stdout.split("\n")) {
    try {
      const reply = JSON.parse(line);
      if (reply?.id !== 2 || !reply.result) continue;
      const { rateLimits, rateLimitsByLimitId } = reply.result;
      // The legacy single bucket usually duplicates the main entry in the map.
      const buckets: Record<string, Bucket> = { ...rateLimitsByLimitId };
      if (rateLimits) buckets[rateLimits.limitId || "codex"] ??= rateLimits;
      const plans: Reading = [];
      for (const [id, bucket] of Object.entries(buckets)) {
        const windows: UsageWindow[] = [];
        for (const limit of [bucket?.primary, bucket?.secondary]) {
          if (!limit || !Number.isFinite(limit.usedPercent)) continue;
          const mins = limit.windowDurationMins;
          const name = mins === 300 ? "5-hour" : mins === 10080 ? "Weekly" :
            mins ? `${mins} min` : limit === bucket.primary ? "Primary" : "Secondary";
          windows.push({
            name, used: limit.usedPercent,
            resets: typeof limit.resetsAt === "number" ? iso(limit.resetsAt * 1000) : "",
          });
        }
        if (windows.length) plans.push({ name: id === "codex" ? "Codex" : `Codex: ${bucket.limitName || id}`, windows });
      }
      return plans.length ? plans : null;
    } catch {
      // Ignore unrelated output.
    }
  }
  return null;
}

export function parseClaude(stdout: string): Reading | null {
  interface Limit { kind: string; group: string; percent: number | null; resets_at: string | null; scope: { model?: { display_name?: string } | null } | null }
  try {
    const line = stdout.split("\n").find((text) => text.includes('"usage_report"'));
    const limits = JSON.parse(line!).usage_report.rate_limits.limits as Limit[];
    if (!limits.length) return null;
    return [{
      name: "Claude",
      windows: limits.map((limit) => {
        const model = limit.scope?.model?.display_name;
        const name = limit.group === "session" ? "5-hour" : limit.group === "weekly" ? "Weekly" : limit.kind;
        return {
          name: model ? `${name} ${model}` : name,
          used: typeof limit.percent === "number" ? limit.percent : null,
          resets: limit.resets_at ? iso(Date.parse(limit.resets_at)) : "",
        };
      }),
    }];
  } catch {
    return null;
  }
}

export function parseAntigravity(stdout: string): Reading | null {
  interface Bucket { name?: string; window?: string; remaining_fraction?: number; reset_time?: string }
  try {
    const groups = JSON.parse(stdout).command.data.groups as { name: string; buckets: Bucket[] }[];
    const names: Record<string, string> = { "5h": "5-hour", weekly: "Weekly" };
    return groups.map((group) => ({
      name: `Antigravity: ${group.name.replace(/ models$/i, "")}`,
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
  const plans: Plan[] = [];
  const hints: string[] = [];
  for (const source of SOURCES) {
    const saved = load(source);
    for (const plan of saved?.plans ?? []) {
      plans.push({ ...plan, windows: plan.windows.map((window) => current(window, now)), read: saved!.read });
    }
    if (!saved && attempts.get(source.id)?.outcome === "failed") {
      hints.push(`${source.name}: couldn't read its limits. Check that ${source.command} is signed in to a plan`);
    }
  }
  return { plans, hints, refreshing: inFlight.size > 0 };
}

/** A window past its reset has started again from nothing. */
function current(window: UsageWindow, now: number): UsageWindow {
  return window.resets && Date.parse(window.resets) <= now ? { ...window, used: 0, resets: "" } : window;
}

const cacheDir = () => path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "hivekeeper");
const cacheFile = (source: Source) => path.join(cacheDir(), `${source.id}.json`);

function load(source: Source): { read: string; plans: Reading } | null {
  try {
    const saved = JSON.parse(fs.readFileSync(cacheFile(source), "utf8"));
    return Array.isArray(saved.plans) ? saved : null;
  } catch {
    return null;
  }
}

function save(source: Source, plans: Reading): void {
  const temporary = `${cacheFile(source)}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ read: iso(Date.now()), plans }, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, cacheFile(source));
}

function iso(time: number): string {
  return new Date(time).toISOString().replace(/\.\d+Z$/, "Z");
}
