/**
 * What an agent is told when a new chat starts: where the project's board is, or to offer to set the folder up.
 * Claude Code, Codex and Antigravity each run a hook then, and pass its answer to the model.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TOOLS, which } from "./agents.ts";
import { sharedGitDir } from "./branches.ts";
import { keyOf, stateDir } from "./projects.ts";
import { devOf, quote } from "./publish.ts";
import { ensure, pageOf } from "./running.ts";
import { HiveError, Store, findRoot } from "./store.ts";

type Settings = Record<string, unknown>;
interface Handler { type: "command"; command: string; timeout: number }
interface Group { matcher?: string; hooks?: Handler[] }

interface Host {
  /** Where the tool keeps the user's own hooks. */
  file: () => string;
  add: (settings: Settings, handler: Handler) => void;
  remove: (settings: Settings) => void;
  /** How the tool wants text for the model. */
  reply: (text: string) => object;
  /** Something the user has to do before the hook runs. */
  after?: string;
}

const home = (variable: string, folder: string) => process.env[variable] || path.join(os.homedir(), folder);
const isOurs = (handler: Handler) => / hello --hook [\w-]+$/.test(handler.command ?? "");

/** Claude Code and Codex share a format. A resumed or compacted chat isn't a new one, so only these two match. */
const grouped: Pick<Host, "add" | "remove" | "reply"> = {
  add(settings, handler) {
    const hooks = (settings.hooks ??= {}) as Record<string, Group[]>;
    (hooks.SessionStart ??= []).push({ matcher: "startup|clear", hooks: [handler] });
  },
  remove(settings) {
    const hooks = settings.hooks as Record<string, Group[]> | undefined;
    if (!hooks?.SessionStart?.some((group) => group.hooks?.some(isOurs))) return;
    hooks.SessionStart = hooks.SessionStart
      .map((group) => (group.hooks?.some(isOurs) ? { ...group, hooks: group.hooks.filter((handler) => !isOurs(handler)) } : group))
      .filter((group) => !group.hooks || group.hooks.length);
    if (!hooks.SessionStart.length) delete hooks.SessionStart;
    if (!Object.keys(hooks).length) delete settings.hooks;
  },
  reply: (text) => ({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } }),
};

const HOSTS: Record<string, Host> = {
  "claude-code": { ...grouped, file: () => path.join(home("CLAUDE_CONFIG_DIR", ".claude"), "settings.json") },
  codex: {
    ...grouped,
    file: () => path.join(home("CODEX_HOME", ".codex"), "hooks.json"),
    after: "Codex skips a new hook until you approve it: open Codex, type /hooks and trust the one from Hivekeeper",
  },
  antigravity: {
    file: () => path.join(os.homedir(), ".gemini", "config", "hooks.json"),
    add: (settings, handler) => { settings.hivekeeper = { SessionStart: [handler] }; },
    remove: (settings) => { delete settings.hivekeeper; },
    reply: (text) => ({ injectSteps: [{ systemMessage: { systemMessage: text } }] }),
  },
};

export interface HostState {
  name: string;
  file: string;
  installed: boolean;
  on: boolean;
}

export function hosts(): HostState[] {
  return TOOLS.map(({ id, name, command }) => {
    const host = HOSTS[id]!;
    const settings = read(host.file());
    const before = JSON.stringify(settings);
    host.remove(settings);
    return { name, file: host.file(), installed: Boolean(which(command)), on: JSON.stringify(settings) !== before };
  });
}

/** Adds the hook to every installed tool, or takes it out of all of them. Returns what changed, and what is left to do. */
export function turn(on: boolean, hive: string[]): { changed: string[]; after: string[] } {
  const changed: string[] = [];
  const after: string[] = [];
  for (const { id, name, command } of TOOLS) {
    const host = HOSTS[id]!;
    if (on && !which(command)) continue;
    const settings = read(host.file());
    const before = JSON.stringify(settings);
    host.remove(settings);
    // Codex trusts a hook by its exact text, so this has to come out the same every time.
    if (on) host.add(settings, { type: "command", command: `${hive.map(quote).join(" ")} hello --hook ${id}`, timeout: 15 });
    if (JSON.stringify(settings) === before) continue;
    write(host.file(), settings);
    changed.push(`${name}: ${host.file()}`);
    if (on && host.after) after.push(host.after);
  }
  return { changed, after };
}

/** Says nothing, in a way all three tools accept. */
const NOTHING = "{}";

/** Answers a tool's hook. Whatever goes wrong here, the chat must start as if there were no hook. */
export async function answer(tool: string, input: string): Promise<string> {
  try {
    const host = HOSTS[tool];
    const event = JSON.parse(input) as { cwd?: string; workspacePaths?: string[]; conversationId?: string; rootConversationId?: string };
    const folder = event.cwd || event.workspacePaths?.[0];
    // An agent that another agent started has nobody to greet.
    const helper = Boolean(event.rootConversationId) && event.rootConversationId !== event.conversationId;
    if (!host || !folder || helper || isScripted()) return NOTHING;
    const text = await greeting(folder);
    return text ? JSON.stringify(host.reply(text)) : NOTHING;
  } catch {
    return NOTHING;
  }
}

export async function greeting(folder: string): Promise<string> {
  const root = findRoot(folder) ?? devOf(folder);
  return root ? welcome(root, folder) : offer(folder);
}

async function welcome(root: string, folder: string): Promise<string> {
  const { name } = new Store(root).config;
  const url = pageOf(await ensure(root), root);
  const here = fs.realpathSync(folder);
  const inside = here === fs.realpathSync(root) || here.startsWith(fs.realpathSync(root) + path.sep);
  return [
    `This folder belongs to the Hivekeeper project "${name}". Its board: ${url}`,
    "Give the user that link in your first reply of this chat, on a line of its own, whatever they ask for. Don't repeat it in later replies unless they ask.",
    ...(inside ? [] : [`All work on it happens in ${root}, so run commands there, hive included. A release/ or public folder beside it is generated by hive publish: don't edit it.`]),
  ].join("\n");
}

function offer(folder: string): string {
  const place = placeOf(folder);
  if (isLeftAlone(place)) return "";
  return `The folder ${place} isn't set up with Hivekeeper, which gives people and coding agents shared tickets and a live board. New chats offer that because \`hive hello\` is on.

In your first reply, before you work on what they asked for, ask these two questions together. Use your tool for asking questions if you have one. Set nothing up without an answer, but don't ask what their message already answers.

1. Set this folder up with Hivekeeper? Yes, not now, or never for this folder.
2. If yes: will it have a public release, or is it purely private? A public release means two sides: a private dev/, where all work happens, and a public release/ made from it.

Then run one of these in ${place}:
- Purely private: hive init
- Public release: hive init --public
- Never: hive init --never
- Not now: nothing.

After setting it up, tell the user in a sentence what was made and give them the board link that hive init prints, once. Then carry on with what they asked for. Don't bring this up again in this chat.`;
}

/** The repository a folder is in, so that one answer covers its subfolders and worktrees. */
function placeOf(folder: string): string {
  const shared = sharedGitDir(folder);
  return shared && path.basename(shared) === ".git" ? path.dirname(shared) : path.resolve(folder);
}

const leftAlone = (place: string) => path.join(stateDir(), "never", keyOf(place));

export function leaveAlone(folder: string): string {
  const place = placeOf(folder);
  fs.mkdirSync(path.dirname(leftAlone(place)), { recursive: true });
  fs.writeFileSync(leftAlone(place), place);
  return place;
}

/** Folders the user said no to for good, and the ones that hold everything else and are no project themselves. */
function isLeftAlone(place: string): boolean {
  return [os.homedir(), os.tmpdir(), path.parse(place).root].includes(place) || fs.existsSync(leftAlone(place));
}

/** Nobody is there to answer a question in a scripted run, and its output may be read by a program. */
function isScripted(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.CLAUDECODE && (env.CLAUDE_CODE_SESSION_ATTENDED === "0" || env.CLAUDE_CODE_ENTRYPOINT?.startsWith("sdk-"))) return true;
  // Codex and Antigravity don't say, but their command line does. A shell may sit between it and this process.
  for (let pid = process.ppid, steps = 0; pid > 1 && steps < 3; steps++) {
    const [, parent, command = ""] = /^\s*(\d+)\s+(.*)$/s.exec(spawnSync("ps", ["-o", "ppid=,args=", "-p", String(pid)], { encoding: "utf8" }).stdout ?? "") ?? [];
    if (isScriptedCommand(command)) return true;
    pid = Number(parent) || 0;
  }
  return false;
}

export function isScriptedCommand(command: string): boolean {
  return /^(\S*\/)?codex (.* )?(exec|e|review)( |$)/s.test(command) || /^(\S*\/)?agy (.* )?(-p|--print|--prompt)([ =]|$)/s.test(command);
}

function read(file: string): Settings {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, "utf8");
  try {
    const settings = JSON.parse(text.trim() || "{}");
    if (settings && typeof settings === "object" && !Array.isArray(settings)) return settings;
  } catch {
    // Explained below.
  }
  throw new HiveError(`${file} isn't a JSON object, so it was left alone. Fix it and try again`);
}

function write(file: string, settings: Settings): void {
  // People keep these files in a dotfiles repository, behind a link.
  const real = fs.existsSync(file) ? fs.realpathSync(file) : file;
  fs.mkdirSync(path.dirname(real), { recursive: true });
  const temporary = `${real}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`, { mode: fs.existsSync(real) ? fs.statSync(real).mode : 0o600 });
  fs.renameSync(temporary, real);
}
