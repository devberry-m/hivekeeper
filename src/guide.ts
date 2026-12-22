/** What agents are told. The block in AGENTS.md stays short; `hive guide` prints the rest on demand. */
import type { Config } from "./store.ts";

const START = "<!-- hivekeeper:start -->";
const END = "<!-- hivekeeper:end -->";

const BLOCK = `${START}
## Tickets (Hivekeeper)

Work in this project is tracked as tickets in \`hive/tickets/\`, through the \`hive\` command.

- Starting a session: run \`hive\` to see what is in progress and what is ready.
- Before your first change to a ticket: run \`hive guide\` for the short workflow.
- Sign your commands: \`--as claude-code/<model>\`, \`--as codex/<model>\` or \`--as antigravity/<model>\`.
${END}`;

/** Adds the block, or refreshes it in place, leaving the rest of the file alone. */
export function withBlock(existing: string): string {
  const start = existing.indexOf(START);
  const end = existing.indexOf(END);
  if (start >= 0 && end > start) return existing.slice(0, start) + BLOCK + existing.slice(end + END.length);
  return existing.trim() ? `${existing.trimEnd()}\n\n${BLOCK}\n` : `${BLOCK}\n`;
}

const GIT = {
  agents: `Git is yours to run in this project; the user doesn't want to manage it.
- Work on a branch named after the ticket, such as \`hk-007-short-name\`.
- Commit as you go and put the ticket id in the message. Include the ticket file in the commit.
- When the ticket is done and its checks pass, merge the branch and push if there is a remote.
- Never force-push a shared branch or discard work you didn't make.`,
  off: `Git is switched off for agents in this project. Don't commit, merge or push unless the user asks.`,
};

export function guide(config: Config): string {
  return `# Working with Hivekeeper tickets

Project: ${config.name}. Add \`--as <tool>/<model>\` to commands that change something, or set HIVE_ACTOR.

## Pick up work
- \`hive\` shows what is in progress, waiting for review and ready.
- \`hive next --claim\` claims the most important ready ticket. \`hive claim <id>\` claims a certain one.
- \`hive show <id>\` prints a ticket. Read its Handoff first: an earlier session may have started it.
- Finish what was started before picking up something new. \`hive\` points out claimed tickets with no
  recent activity, often a session that hit a usage limit. Take one over with \`hive claim <id> --take\`,
  read its Handoff and Log, and check the working tree for changes that session left behind.

## While you work
- \`hive check <id> 1 2\` ticks acceptance criteria as you meet them.
- \`hive note <id> "..."\` records a decision or finding worth keeping.
- \`hive handoff <id> "..."\` says where things stand: what is done, what is next, what to watch for.
  Update it at each milestone, not only at the end. A usage limit can stop you without warning, and
  the next session has only this to go on.
- Found something outside this ticket? \`hive new "..." --state backlog\` and carry on.

## Ask the user to choose or look at something
Put options, pictures, before and after comparisons and documents on a review page instead of in chat.
- Pictures only: \`hive review new "Which icon?" --image a.png --image b.png --ticket <id>\`
- Anything richer: \`hive review new deck.yml\`, or \`-\` for stdin. Paths start from the deck's own folder:

      title: Menu style
      ticket: ${config.prefix}-007
      intro: What to decide, in a sentence or two. Markdown works in intro and text.
      sections:
        - title: Layout
          items:
            - title: Sidebar
              text: What it is and its trade-offs.
              images: [shots/side.png, { src: shots/side-open.png, label: Open }]
            - title: Spacing
              compare: [{ src: old.png, label: Before }, { src: new.png, label: After }]
            - title: Alert sound
              media: [{ src: soft.mp3, label: Soft }, { src: sharp.mp3, label: Sharp }]
            - title: Full write-up
              doc: docs/menu.md

\`media\` plays mp3, wav, ogg, opus, m4a, flac, mp4 and webm files.

For mutually exclusive options, add \`choice: single\` beside \`items\` in that section. One pick answers
the whole section. Omit it for independent feedback. A flat deck can also use it at the top level.

It prints a link: give that to the user. \`hive review <name> --wait\` returns once they finish, and prints
their answers; run it in the background. Without \`--wait\` it prints what they have answered so far.
Look at each picture yourself before you ask someone else to.

## Plan limits
\`hive usage\` shows how much of each plan is used and when it resets. Look before starting something long,
and if little is left, write the handoff first.

## Finish
- \`hive done <id> -m "what changed and how it was checked"\` closes it.
- \`hive move <id> review -m "..."\` when the user should look first.
- Any state can move to any other. Hivekeeper prints warnings but never refuses a move, so if the
  user asks you to close, reopen or drop a ticket, do it.

## Create tickets
- \`hive new "Title" -d "One sentence" --ac "Something checkable" --ac "..." --dep <id>\`
- Longer text can come from stdin: \`hive new "Title" --what - <<'EOF'\`. \`handoff\` takes \`-\` too.

## Git
${GIT[config.git]}
`;
}
