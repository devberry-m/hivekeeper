import fs from "node:fs";
import path from "node:path";
import { stringify } from "yaml";
import { withBlock } from "./guide.ts";
import type { Config } from "./store.ts";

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
    const name = options.name || path.basename(root);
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

function update(root: string, name: string, change: (text: string) => string, written: string[]): void {
  const file = path.join(root, name);
  // CLAUDE.md is often a symlink to AGENTS.md. An import of itself would be wrong there.
  if (name === "CLAUDE.md" && fs.existsSync(file)) {
    if (fs.realpathSync(file) === fs.realpathSync(path.join(root, "AGENTS.md"))) return;
  }
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const after = change(before);
  if (after === before) return;
  fs.writeFileSync(file, after);
  written.push(name);
}

function defaultPrefix(name: string): string {
  const letters = name.replace(/[^A-Za-z0-9]/g, "").replace(/^\d+/, "");
  return letters.slice(0, 4) || "HIVE";
}
