# Hivekeeper

*Manage the hive, not the bees.*

Hivekeeper gives you and your coding agents one shared place for tickets, handoffs and decisions. Agents
use a small command line tool, you use a live board, and everything is plain Markdown and YAML in your project.

It works with Claude Code and Antigravity, and with anything else that can read `AGENTS.md` and run a command.

![The board, with a ticket open showing its handoff note and acceptance criteria](docs/board.png)

## Why

Agents are good at doing a piece of work and bad at remembering it. A session ends or hits a usage limit, and
the next one starts from nothing. Two sessions pick up the same job. You are asked to choose between three
designs described in a terminal.

- **Tickets** hold what needs doing, how to tell it's done, and a log of who did what.
- **Claims** stop two sessions starting the same ticket.
- **Handoffs** say where things stand, so any later session can carry on. Tickets that go quiet are pointed out.
- **Reviews** put options, pictures, comparisons and documents on a page where you rate, pick and comment.
- **Usage** shows how much of your Claude and Antigravity limits is left, and when they reset.

Hivekeeper doesn't start, supervise or schedule agents. The tools you already use do that well.

## Get started

You need Node 22.18 or later.

```sh
git clone https://github.com/m-devberry/hivekeeper.git
cd hivekeeper
npm install && npm run build && npm link
```

Then, in your own project:

```sh
hive init
hive new "Import records from CSV" --ac "Rejects a file with missing columns"
hive board
```

`hive init` adds a few lines to `AGENTS.md`, and makes `CLAUDE.md` import it. Now ask your agent to pick up the
next ticket. `hive help` lists every command, and `hive guide` prints the workflow agents follow.

One board shows all your projects. A project joins the list the first time you use `hive` in it, and the board
tells you when another one is waiting for you.

## Reviews

An agent describes a review in a short file, or passes pictures straight to `hive review new`, and gives you
the link. Answers save as you go, and the agent can wait for you to finish.

![A review page with three calendar layouts; one is picked and one rejected](docs/review.png)

## How it works

```
hive/
  config.yml                 project name, ticket prefix, and whether agents run git
  tickets/orc-001-….md       one ticket each: frontmatter, criteria, handoff, log
  reviews/2026-…/deck.yml    what the agent asked
                 answers.yml what you said
```

- **Rules warn and never block.** Any ticket can move to any state. Unfinished criteria or open dependencies are
  noted in its log. The one refusal is claiming a ticket that another session holds, and `--take` overrides it.
- **Files are the only state.** Tickets follow the [Open Knowledge Format](https://github.com/GoogleCloudPlatform/open-knowledge-format),
  so you can read, search, edit and version them without Hivekeeper. It keeps fields it doesn't know.
- **Agents can work at the same time.** Writes are atomic and take a short lock, and `hive next --claim` picks and
  claims in one step.
- **It stays on your machine.** The board listens on 127.0.0.1 only and turns away requests from other sites.
  There is no account and no telemetry.
- **Git is up to you.** `git: agents` in the config tells agents to branch, commit and merge by themselves.
  `git: off`, the default, tells them to leave it alone.

Two branches or clones can still create the same ticket number. `hive doctor` finds these after a merge.

### Usage limits

The board and `hive usage` ask Claude Code and Antigravity through their own usage commands, about every five
minutes while the board is in view. That uses nothing from your plan, needs no setup, and never reads your
credentials. A model with its own weekly limit is listed separately.

## Development

`npm run check` runs the type checks, tests and build. The command line tool and server are TypeScript with one
dependency, and the board is Preact.

## Licence

[MIT](LICENSE)
