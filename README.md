# Hivekeeper

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/banner-dark.svg">
  <img alt="Hivekeeper. Manage the hive, not the bees." src="docs/banner-light.svg">
</picture>

Hivekeeper gives you and your coding agents one shared place for tickets, handoffs and decisions. Agents
use a small command line tool, you use a live board, and everything is plain Markdown and YAML in your project.

It works with Claude Code, Codex and Antigravity, and with anything else that can read `AGENTS.md` and run a command.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/board-dark.png">
  <img alt="The board of a project: tickets from backlog to done, two reviews waiting, and how much of each plan is used" src="docs/board-light.png">
</picture>

## Why

Agents are good at doing a piece of work and bad at remembering it. A session ends or hits a usage limit, and
the next one starts from nothing. Two sessions pick up the same job. You are asked to choose between three
designs described in a terminal. With a ticket, the work goes on:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/relay-dark.svg">
  <img alt="One ticket on its way: Claude Code claims it and hits a limit, Codex carries on from the handoff, and you pick" src="docs/relay-light.svg">
</picture>

- **Tickets** hold what needs doing, how to tell it's done, and a log of who did what.
- **Claims** stop two sessions starting the same ticket.
- **Handoffs** say where things stand, so any later session can carry on. Tickets that go quiet are pointed out.
- **Reviews** put options, pictures, working mock-ups, sound, video and documents on a page where you rate, pick and comment.
- **Usage** shows how much of your Claude, Codex and Antigravity limits is left, and whether it will last until they reset.

A ready ticket has a button to open Claude Code, Codex or Antigravity on it. Hivekeeper doesn't supervise, retry
or schedule agents after that. The tools you already use do that well.

## Get started

You need Node 22.18 or later.

```sh
git clone https://github.com/devberry-m/hivekeeper.git
cd hivekeeper
npm install && npm run build && npm link
```

Then, in your own project:

```sh
hive init
hive new "<what needs doing>" --ac "<how you'll know it's done>"
hive board
```

`hive init` adds a few lines to `AGENTS.md`, and makes `CLAUDE.md` import it. Now ask your agent to pick up the
next ticket. `hive help` lists every command, and `hive guide` prints the workflow agents follow.

`hive hello on` lets Claude Code, Codex and Antigravity know about Hivekeeper whenever a new chat starts. In a project
that uses it, the agent's first reply has a link to the board. Anywhere else, the agent first asks whether to set the
folder up. It adds one hook to each tool's own settings, and `hive hello off` takes it out. Codex asks you to approve
the hook once, under `/hooks`.

### All your projects

One board shows them all. A project joins the first time you use `hive` in it, and is named after its folder until
you run `hive rename "<name>"`. Click the Hivekeeper name for a page with what waits for you, who is working and what
happened since you last looked.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/all-dark.png">
  <img alt="The page of all projects: what is waiting for you, what is in progress, and the latest log lines from every project" src="docs/all-light.png">
</picture>

- **Ctrl+K** jumps to any ticket, review or project, and finds words in the tickets of all of them.
- **The browser tab** counts what waits for you. *Notify me* also says so on the desktop, for every project.

### Starting an agent

Open a ready ticket on the board and choose an agent. It opens in a terminal, in the project's folder, and is told
which ticket to work on. On Linux this uses your default terminal. To use another one, or on a system where none is
found, set `HIVE_TERMINAL` before `hive board` to a command that takes a program to run, such as `kitty` or
`alacritty -e`.

## Reviews

An agent describes a review in a short file, or passes pictures and clips straight to `hive review new`, and gives you
the link. Answers save as you go, and the agent can wait for you to finish.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/review-dark.png">
  <img alt="A review with three layouts for a home screen. One is picked, and shows what was said about it in the round before" src="docs/review-light.png">
</picture>

- **One at a time** shows each item as large as the screen allows, with a key for every answer.
- **Notes on the picture** mark the exact spot you mean. The agent gets the place along with the text.
- **Compare pictures** puts any two next to each other, under a slider, blinking, or as only their difference.
- **This or that** shows options in pairs until one is left.
- **Mock-ups** are pages you can try at phone, tablet and desktop size. They run shut in, without access to the board
  or the internet.
- **Rounds** follow each other. The next one shows what you said last time, and the old picture next to the new one.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/notes-dark.png">
  <img alt="One option filling the screen, with two numbered notes pinned on the picture" src="docs/notes-light.png">
</picture>

## Projects with a public side

Tickets, notes and half-finished ideas don't belong in a public repository. `hive init <name>` starts a project with
two sides, and `hive init --public` does the same for an empty folder you are in:

```
<name>/
  dev/       private repository: code, tickets, notes. All work happens here
  release/   public repository: made from dev/, one commit per release
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/sides-dark.svg">
  <img alt="Code, tests and the README go from dev to release through hive publish. Tickets, reviews and notes stay in dev" src="docs/sides-light.svg">
</picture>

List what is public in `dev/hive/publish/config.yml`. `hive publish` then fills `release/` from the last commit in `dev/`,
and leaves committing and pushing to you. The board shows both sides: which version is public, which finished tickets
and files are only in `dev/`, and which step comes next. `hive publish status` says the same in the terminal.

- **Files are private until you list them.** Anything in no list is named each time, and `hive/` can't be listed.
- **It stops at private details:** email addresses, home folder paths, private network addresses, keys, and words you
  choose. It knows the shape of these, not their meaning, so read the changes before you commit them.
- **Discussions stay private.** Comments and docs should explain what something does and how to use it, not who asked
  for it or how it was decided. `hive publish` points out wording that suggests otherwise, and a push is blocked until
  someone has read the changes and run `hive publish read`.
- **It never undoes someone's work.** Edits and commits made directly in `release/` stop it until they are in `dev/` too.
- **Pushes are checked.** A hook in `release/` blocks ticket numbers, real email addresses and private details in
  commits and tags, and files that `hive publish` didn't prepare.

If a folder already has files in it, `hive init --public` leaves them where they are and makes a ticket for the move.

## Together with Interlocutor

Hivekeeper is designed to work in tandem with [Interlocutor](https://github.com/devberry-m/interlocutor), which gives
all your agents one shared knowledge base. This is optional, and each works fully without the other.

- **Hivekeeper holds the work:** what needs doing, who is on it and where it stands, kept in each project.
- **Interlocutor holds what was learned:** how your machines are set up, fixes worth remembering and how options
  compared, kept in one place for every project.

Neither needs any setup for the other. With both, an agent can pick up a ticket here and look up what is already known
there. Interlocutor tells agents not to record what a ticket already says, so the two don't repeat each other. Both keep
plain Markdown in the same open format, and in a new project their questions come together.

## How it works

```
hive/
  config.yml                 project name, ticket prefix, and whether agents run git
  tickets/orc-001-….md       one ticket each: frontmatter, criteria, handoff, log
  reviews/2026-…/deck.yml    what the agent asked
                 answers.yml what you said
  publish/config.yml         what the public side gets, if there is one
```

- **Rules warn and never block.** Any ticket can move to any state. Unfinished criteria or open dependencies are
  noted in its log. The one refusal is claiming a ticket that another session holds, and `--take` overrides it.
- **Files are the only state.** Tickets follow the [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format),
  so you can read, search, edit and version them without Hivekeeper. It keeps fields it doesn't know.
- **Agents can work at the same time.** Writes are atomic and take a short lock, and `hive next --claim` picks and
  claims in one step.
- **It stays on your machine.** The board listens on 127.0.0.1 only and turns away requests from other sites.
  There is no account and no telemetry.
- **Git is up to you.** `git: agents` in the config tells agents to branch, commit and merge by themselves.
  `git: off`, the default, tells them to leave it alone.

**Branches.** The board also shows tickets that other local branches and worktrees have moved on with or added, and
`hive next` skips the ones being worked on there. A new ticket gets a number no branch has used. Two clones that
haven't fetched from each other can still pick the same one, which `hive doctor` finds.

### Usage limits

The board and `hive usage` ask Claude Code, Codex and Antigravity through their own CLIs, about every five
minutes while the board is in view. That uses nothing from your plan, needs no setup, and never reads your
credentials. A mark on each bar shows how much of the time has passed, and a click says how much will be left at this
pace, or when it runs out. Codex requires a signed-in CLI with app-server support. A model with its own weekly limit is listed separately.

## Development

`npm run check` runs the type checks, tests and build. The command line tool and server are TypeScript with one
dependency, and the board is Preact.

## Licence

[MIT](LICENSE)
