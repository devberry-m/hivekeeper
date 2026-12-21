/** Reads and replaces `##` sections of a ticket body. No dependencies: the board uses it too. */

export const SECTION = {
  what: "What",
  criteria: "Acceptance criteria",
  handoff: "Handoff",
  outcome: "Outcome",
  log: "Log",
} as const;

/** Finds `## name`, ignoring anything inside a code fence. End is the next `#` or `##` heading. */
function findSection(lines: string[], name: string): { start: number; end: number } | null {
  let fence = "";
  let start = -1;
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = "";
      continue;
    }
    if (fence || !/^#{1,2}\s/.test(line)) continue;
    if (start >= 0) return { start, end: index };
    if (line.replace(/^##\s+/, "").trim().toLowerCase() === name.toLowerCase()) start = index;
  }
  return start >= 0 ? { start, end: lines.length } : null;
}

export function getSection(body: string, name: string): string {
  const lines = body.split("\n");
  const found = findSection(lines, name);
  return found ? lines.slice(found.start + 1, found.end).join("\n").trim() : "";
}

/** Replaces a section, or adds it. New sections go before the log so the log stays last. */
export function setSection(body: string, name: string, content: string): string {
  const lines = body.split("\n");
  const block = [`## ${name}`, "", ...content.trim().split("\n"), ""];
  const found = findSection(lines, name);
  if (found) {
    lines.splice(found.start, found.end - found.start, ...block);
  } else {
    const log = findSection(lines, SECTION.log);
    const at = log ? log.start : lines.length;
    if (at > 0 && lines[at - 1]?.trim()) block.unshift("");
    lines.splice(at, 0, ...block);
  }
  return lines.join("\n").trim();
}
