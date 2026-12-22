import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { stringify } from "yaml";
import type { Actor } from "./actor.ts";
import { withBlock } from "./guide.ts";
import { STARTER } from "./publish.ts";
import { HiveError, Store, isProject, nameOf, type Config } from "./store.ts";
import type { Ticket } from "./types.ts";

const INDEX = `---
okf_version: "0.3"
---
# Hivekeeper

Project tickets in Open Knowledge Format, one file each, in \`tickets/\`. Use the \`hive\` command to list and
change them, or \`hive board\` to see them in a browser.
`;

/** Safe to run again: it refreshes the agent instructions and keeps an existing config. */
export function init(root: string, options: Partial<Config>): string[] {
  const written: string[] = [];
  const configFile = path.join(root, "hive", "config.yml");
  fs.mkdirSync(path.join(root, "hive", "tickets"), { recursive: true });

  if (!fs.existsSync(configFile)) {
    const name = options.name || nameOf(root);
    const prefix = (options.prefix || defaultPrefix(name)).toUpperCase();
    fs.writeFileSync(
      configFile,
      stringify({ name, prefix }) +
        "# agents: agents branch, commit, merge and push. off: they leave git alone.\n" +
        stringify({ git: options.git ?? "off" }),
    );
    written.push("hive/config.yml");
  }
  update(root, "hive/.gitignore", () => ".lock\n.lock.steal\n*.tmp\n", written);

  // An OKF bundle needs an index at its root. It doesn't list tickets, so branches never conflict over it.
  update(root, "hive/index.md", (text) => text || INDEX, written);

  // Codex and Antigravity read AGENTS.md. Claude Code reads CLAUDE.md, which can import it.
  update(root, "AGENTS.md", withBlock, written);
  update(root, "CLAUDE.md", (text) => {
    if (/^@(\.\/)?AGENTS\.md\s*$/m.test(text)) return text;
    return text.trim() ? `@AGENTS.md\n\n${text}` : "@AGENTS.md\n";
  }, written);
  return written;
}

/** Written above dev/ and release/, for a chat that is started there. */
const SIGNPOST = (name: string) => `# ${name}

- \`dev/\`: private. Work here, and start sessions here: the code, tickets and notes are all in it.
- \`release/\`: public, made from \`dev/\` by \`hive publish\`. Don't edit it: a change made there never reaches \`dev/\`.
`;

export interface PublicSetup {
  /** The project's folder: dev/, or the folder itself while it hasn't been split. */
  root: string;
  written: string[];
  /** Covers the split, when the folder already had files in it. */
  ticket?: Ticket;
}

/**
 * Sets up a project that will have a public release: a private dev/, and a release/ that the first `hive publish`
 * makes. Files that are already there stay where they are, because moving them breaks whatever points at them.
 */
export function initPublic(folder: string, options: Partial<Config>, actor: Actor): PublicSetup {
  const dev = path.join(folder, "dev");
  const inDev = path.basename(folder) === "dev" && isProject(folder);
  if (!inDev && !isProject(dev)) {
    if (!isBlank(folder)) {
      const written = init(folder, options);
      const store = new Store(folder);
      const known = store.read().tickets.find((ticket) => ticket.title === SPLIT.title);
      return { root: folder, written, ticket: known ?? store.create(SPLIT, actor).ticket };
    }
    fs.mkdirSync(dev, { recursive: true });
    // An empty clone has a remote worth keeping.
    if (fs.existsSync(path.join(folder, ".git"))) fs.renameSync(path.join(folder, ".git"), path.join(dev, ".git"));
    else execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dev });
  }

  const root = inDev ? folder : dev;
  const written = init(root, options);
  update(root, "hive/publish/config.yml", (text) => text || STARTER, written);
  if (!inDev) {
    const above: string[] = [];
    update(folder, "AGENTS.md", (text) => text || SIGNPOST(new Store(root).config.name), above);
    update(folder, "CLAUDE.md", (text) => text || "@AGENTS.md\n", above);
    written.push(...above.map((name) => `../${name}`));
  }
  return { root, written };
}

/** `hive init <name>`: a new project in a folder of its own. */
export function initNamed(folder: string, options: Partial<Config>, actor: Actor): PublicSetup {
  if (fs.existsSync(folder) && !isProject(path.join(folder, "dev")) && !isBlank(folder)) {
    throw new HiveError(`${path.basename(folder)} already has files in it. To set it up, go into it and run: hive init, or hive init --public`);
  }
  fs.mkdirSync(folder, { recursive: true });
  return initPublic(folder, options, actor);
}

/** Holds nothing but what agents and git leave in a new folder. */
function isBlank(folder: string): boolean {
  const names = fs.readdirSync(folder);
  if (names.some((name) => ![".git", ".claude", ".codex", ".agents"].includes(name))) return false;
  if (!names.includes(".git")) return true;
  return fs.statSync(path.join(folder, ".git")).isDirectory() &&
    spawnSync("git", ["rev-parse", "-q", "--verify", "HEAD"], { cwd: folder }).status !== 0;
}

const SPLIT = {
  title: "Split this project into dev/ and release/",
  description: "Move everything into a private dev/ folder, so a public release/ can be made from it.",
  tags: ["release"],
  what: `The user wants a public release of this project. Its folder will hold two git repositories:

    <project>/
    ├── dev/        private: code, tickets, notes. All work happens here
    └── release/    public: made from dev/ by \`hive publish\`. Never edited by hand

Moving files breaks whatever points at them from outside, so this waits until someone has looked.

1. List what points into this folder: commands in ~/.local/bin, services, shared skills, notes, other projects, git worktrees.
2. Agree on a moment with the user, and stop anything that runs from here. A chat started in this folder can go on.
3. Move everything, .git and other hidden files included, into a new \`dev/\` inside this folder.
4. In this folder, run \`hive init --public\`. It keeps the tickets and adds \`dev/hive/publish/config.yml\`.
5. Fix what step 1 found, and run the project's checks in \`dev/\`.

If the repository's remote is already public, don't push \`dev/\` to it: that would publish the tickets. It becomes the
remote of \`release/\`, and \`dev/\` needs a private one.`,
  criteria: [
    "What points into the folder from outside was listed and still works",
    "Everything is in dev/, and the project's checks pass there",
    "dev/ has a private remote, or the user has decided it needs none",
    "hive/publish/config.yml lists what is public, and the user has seen the first hive publish before anything is committed or pushed",
  ],
};

function update(root: string, name: string, change: (text: string) => string, written: string[]): void {
  const file = path.join(root, name);
  // CLAUDE.md is often a symlink to AGENTS.md. An import of itself would be wrong there.
  if (name === "CLAUDE.md" && fs.existsSync(file)) {
    if (fs.realpathSync(file) === fs.realpathSync(path.join(root, "AGENTS.md"))) return;
  }
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const after = change(before);
  if (after === before) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, after);
  written.push(name);
}

function defaultPrefix(name: string): string {
  const letters = name.replace(/[^A-Za-z0-9]/g, "").replace(/^\d+/, "");
  return letters.slice(0, 4) || "HIVE";
}
