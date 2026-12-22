/** Opens a coding agent on a ticket, in a terminal of its own. What happens next is between it and the user. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { HUMAN } from "./actor.ts";
import { HiveError, type Change, type Store } from "./store.ts";
import type { AgentTool } from "./types.ts";

interface Tool extends AgentTool {
  command: string;
  /** What goes before the prompt to get a session the user can carry on with. */
  args: string[];
}

export const TOOLS: Tool[] = [
  { id: "claude-code", name: "Claude Code", command: "claude", args: [] },
  { id: "codex", name: "Codex", command: "codex", args: [] },
  { id: "antigravity", name: "Antigravity", command: "agy", args: ["--prompt-interactive"] },
];

/** The first of these that is installed. Each takes the command to run as its remaining arguments. */
const TERMINALS = [["xdg-terminal-exec"], ["x-terminal-emulator", "-e"]];

/**
 * An agent may be what started this process. Without these variables, a new agent doesn't think it belongs
 * to that session or sign its work with that name.
 */
export function cleanEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const inherited = /^(CLAUDE_?CODE(?!_USE|_OAUTH)|CODEX_(THREAD|SESSION)_ID$|ANTIGRAVITY_CONVERSATION_ID$|HIVE_ACTOR$)/;
  return Object.fromEntries(Object.entries(env).filter(([key]) => !inherited.test(key)));
}

export function installedAgents(): AgentTool[] {
  return TOOLS.filter((tool) => which(tool.command)).map(({ id, name }) => ({ id, name }));
}

/** Resolves once the terminal is open. The ticket stays as it is until the agent claims it. */
export async function startAgent(store: Store, ref: string, toolId: unknown): Promise<Change> {
  const tool = TOOLS.find((item) => item.id === toolId);
  if (!tool) throw new HiveError(`"${toolId}" is not an agent. Use ${TOOLS.map((item) => item.id).join(", ")}`);
  const ticket = store.get(ref);
  const command = which(tool.command);
  if (!command) throw new HiveError(`${tool.name} isn't installed: there is no ${tool.command} command`);

  const prompt = `Work on ticket ${ticket.id} in this project. Run "hive guide" for the workflow, then "hive show ${ticket.id}" and claim it.`;
  const byHand = `Start it yourself, in the project's folder: ${tool.command} ${[...tool.args, `'${prompt}'`].join(" ")}`;
  const terminal = findTerminal();
  if (!terminal) throw new HiveError(`No terminal to open. Set HIVE_TERMINAL, or ${byHand[0]!.toLowerCase()}${byHand.slice(1)}`);
  // Some terminals hand the command to a process that is already running, which has its own folder and PATH.
  const inProject = ["/bin/sh", "-c", 'cd "$1" && PATH="$2" && export PATH && shift 2 && exec "$@"', "sh", store.root, process.env.PATH ?? ""];
  await open([...terminal, ...inProject, command, ...tool.args, prompt], store.root).catch((error: Error) => {
    throw new HiveError(`The terminal didn't open (${error.message}). ${byHand}`);
  });
  return store.note(ticket.id, `opened ${tool.name} from the board`, HUMAN);
}

function findTerminal(): string[] | undefined {
  const chosen = process.env.HIVE_TERMINAL?.trim();
  if (chosen) return chosen.split(/\s+/);
  return TERMINALS.find(([command]) => which(command!));
}

/** A terminal that fails does so at once, and one that works may stay for hours. */
function open([command, ...args]: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command!, args, { cwd, env: cleanEnv(), detached: true, stdio: "ignore" });
    const settled = setTimeout(resolve, 1000);
    child.once("error", (error) => { clearTimeout(settled); reject(error); });
    child.once("exit", (code) => {
      clearTimeout(settled);
      if (code) reject(new Error(`${path.basename(command!)} stopped with code ${code}`));
      else resolve();
    });
    child.unref();
  });
}

export function which(command: string): string | undefined {
  return (process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, command)).find((file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  });
}
