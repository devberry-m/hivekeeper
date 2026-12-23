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

const PUBLIC = `

## Private and public sides
This repository is private. The public one is made from its last commit by \`hive publish\`, and only gets what
\`hive/publish/config.yml\` lists.
- Never edit the public side, usually \`../release\`. Change it here, commit, then run \`hive publish\` again.
- Comments, docs and messages in listed files become public word for word. Write them for a stranger: what it does,
  how to use it, and which limits of the code or its surroundings explain it. Leave out who asked for it, what was
  discussed, tried or turned down, and how it was decided. All of that belongs in the ticket.
  Not "the user wanted fewer prompts, so we cache this" but "Cached, because each lookup asks for permission".
- If the public needs a different text, such as its own README, put that version in \`hive/publish/files/\`.
- After \`hive publish\`, read every change there with that in mind, pictures too, and reword here what doesn't fit. Then run
  \`hive publish read\`. Pushes are blocked without it.
- Committing and pushing there publishes, so wait until the user asks. The message says what changed, by the same
  rule, without ticket numbers or session links.
- A change that arrived there another way, such as a pull request, comes back with \`git format-patch\` and \`git am\`.`;

export function guide(config: Config, hasPublicSide = false): string {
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
            - title: Drag to reorder
              page: mock/reorder.html
            - title: Full write-up
              doc: docs/menu.md

\`media\` plays mp3, wav, ogg, opus, m4a, flac, mp4 and webm files. \`page\` is a working mock-up to try at phone,
tablet and desktop size: one HTML file with its styles and scripts inside. It can't load anything else, so
write pictures and fonts into it as \`data:\` addresses. \`pages\` takes several.

For mutually exclusive options, add \`choice: single\` beside \`items\` in that section. One pick answers
the whole section. Omit it for independent feedback. A flat deck can also use it at the top level.

It prints a link: give that to the user. \`hive review <name> --wait\` returns once they finish, and prints
their answers; run it in the background. Notes on a picture come with their place, in percent from its top left. Without \`--wait\` it prints what they have answered so far.
After changing something they asked for, make the next round with \`follows: <review>\` in the deck, or \`--follows\`.
Items that keep their title show what the user said last time, and the old picture next to the new one if the
new one has a new file name.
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
${GIT[config.git]}${hasPublicSide ? PUBLIC : ""}
`;
}
