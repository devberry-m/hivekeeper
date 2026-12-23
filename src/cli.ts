#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs, styleText } from "node:util";
import { parse } from "yaml";
import { detectActor } from "./actor.ts";
import { which } from "./agents.ts";
import { answer, hosts, leaveAlone, turn } from "./hello.ts";
import { guide } from "./guide.ts";
import { init, initNamed, initPublic } from "./init.ts";
import { checkPush, devOf, markRead, prepare, publishes } from "./publish.ts";
import { Reviews, renderAnswers } from "./reviews.ts";
import { listProjects, notice, remember } from "./projects.ts";
import { publicSide } from "./public.ts";
import { ensure, find, forget, isRecorded, pageOf, record } from "./running.ts";
import { serve } from "./server.ts";
import {
  HiveError, Store, byPriority, findRoot, openDependencies, type Change, type Fields,
} from "./store.ts";
import { STATES, percent, quietFor, type Priority, type ReleaseStage, type ReviewSummary, type State, type Ticket } from "./types.ts";
import { readUsage, refreshUsage } from "./usage.ts";

const HELP = `hive: shared tickets for people and coding agents

  hive                          What is in progress, in review and ready
  hive init                     Set up this folder  [--name, --prefix, --git agents|off]
  hive init <name>              Start a project in a new folder, with a private dev/ and later a public release/
  hive init --public            The same split for this folder  [--never: don't offer to set it up again]
  hive board                    Open the live board, for all your projects  [--port 4680, --no-open, --stop]
  hive projects                 Your projects, and what waits for you in each
  hive rename "Name"            Change this project's title. Its address on the board stays the same
  hive guide                    The workflow, written for agents

  hive new "Title"              [-d summary, --what text, --ac criterion, -p priority, -t tag,
                                 --dep id, --milestone name, --state state]
  hive list                     [--state, -t tag, --milestone, --all]
  hive show <id>
  hive edit <id>                [--title, -d, -p, -t, --dep, --milestone]  replaces what you pass

  hive next                     The most important ready ticket  [--claim]
  hive claim <id>               [--take]  take it over from another session
  hive release <id>
  hive check <id> <n>...        Tick acceptance criteria  [--undo]
  hive note <id> "text"
  hive handoff <id> "text"      Where things stand, for the next session
  hive move <id> <state>        ${STATES.join(", ")}  [-m note]
  hive done <id>                [-m outcome]

  hive review new <deck.yml>    Ask the user to choose or comment, and print a link  [--ticket id, --follows review]
  hive review new "Title"       The same from files alone  [--image file, --media file, --doc file, -d intro]
  hive review <name>            The answers so far  [--wait until the user finishes]
  hive review                   Reviews and how far along they are

  hive usage                    Claude, Codex and Antigravity plan limits  [--refresh]

  hive publish                  Fill the public side from the last commit. Never commits or pushes  [--adopt]
  hive publish status           What is public, what is only on the private side, and what comes next
  hive publish read             Say that the text it prepared has been read and suits the public  [commit]
  hive publish check            Look for private details in what a push there would send

  hive hello on                 Have agents start each new chat with a link to the board, or an offer to
                                set the folder up  [off]

  hive doctor                   Look for unreadable files, repeated ids and missing dependencies

  Everywhere: --as <tool>/<model>, --json.  Text can be "-" to read stdin.`;

const { values: opts, positionals } = readArgs();

function readArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        adopt: { type: "boolean" }, all: { type: "boolean" }, ac: { type: "string", multiple: true }, as: { type: "string" },
        claim: { type: "boolean" }, dep: { type: "string", multiple: true },
        description: { type: "string", short: "d" }, git: { type: "string" },
        doc: { type: "string", multiple: true }, image: { type: "string", multiple: true }, media: { type: "string", multiple: true },
        follows: { type: "string" }, help: { type: "boolean", short: "h" }, hook: { type: "string" }, json: { type: "boolean" },
        message: { type: "string", short: "m" }, milestone: { type: "string" }, name: { type: "string" },
        never: { type: "boolean" }, "no-open": { type: "boolean" }, port: { type: "string" }, prefix: { type: "string" },
        priority: { type: "string", short: "p" }, public: { type: "boolean" }, refresh: { type: "boolean" }, state: { type: "string" }, stop: { type: "boolean" },
        tag: { type: "string", short: "t", multiple: true }, take: { type: "boolean" },
        ticket: { type: "string" }, title: { type: "string" }, wait: { type: "boolean" }, undo: { type: "boolean" }, version: { type: "boolean", short: "v" },
        what: { type: "string" },
      },
    });
  } catch (error) {
    fail((error as Error).message);
  }
}

try {
  await run();
} catch (error) {
  if (error instanceof HiveError) fail(error.message);
  throw error;
}

async function run(): Promise<void> {
  const [command = "status", ...args] = positionals;
  if (opts.help || command === "help") return print(HELP);
  if (opts.version) {
    return print(JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  }
  if (command === "init") return runInit(args);
  if (command === "hello") return runHello(args);
  if (command === "usage") return runUsage();
  if (command === "projects") return showProjects();

  const root = findRoot(process.cwd()) ?? devOf(process.cwd());
  if (!root) throw new HiveError("no Hivekeeper project here. Run: hive init");
  const store = new Store(root);
  notice(root);
  const actor = detectActor(opts.as);
  const id = () => need(args[0], "a ticket id");

  switch (command) {
    case "status":
      return showStatus(store);
    case "rename":
      if (args.length > 1) throw new HiveError("put a name with spaces in quotes");
      store.rename(need(args[0], "a name"));
      return print(`This project is now called ${store.config.name}`);
    case "guide":
      return print(guide(store.config, publishes(root)));
    case "publish":
      return args[0] === "status" ? showPublic(store) : runPublish(root, args);
    case "board":
      return runBoard(store);
    case "new":
      return report(
        store.create(
          {
            title: need(args.join(" "), "a title"),
            description: opts.description,
            what: text(opts.what),
            criteria: opts.ac,
            state: opts.state as State | undefined,
            priority: opts.priority as Priority | undefined,
            milestone: opts.milestone,
            tags: opts.tag,
            depends_on: opts.dep,
          },
          actor,
        ),
        "created",
      );
    case "list":
      return showList(store);
    case "show": {
      const ticket = store.get(id());
      return opts.json ? json(ticket) : print(fs.readFileSync(path.join(root, ticket.file), "utf8").trimEnd());
    }
    case "edit": {
      const fields: Fields = {
        title: opts.title, description: opts.description, priority: opts.priority as Priority | undefined,
        milestone: opts.milestone, tags: opts.tag?.filter(Boolean), depends_on: opts.dep?.filter(Boolean),
      };
      if (Object.values(fields).every((value) => value === undefined)) {
        throw new HiveError("nothing to change. Pass at least one of --title, -d, -p, -t, --dep, --milestone");
      }
      return report(store.edit(id(), fields, actor), "edited");
    }
    case "next": {
      if (opts.claim) {
        const change = store.claimNext(actor);
        return change ? report(change, "claimed") : nothingReady();
      }
      const ticket = store.next();
      if (!ticket) return nothingReady();
      return opts.json ? json(ticket) : print(line(ticket, []));
    }
    case "claim":
      return report(store.claim(id(), actor, opts.take), "claimed");
    case "release":
      return report(store.release(id(), actor), "released");
    case "check": {
      const numbers = args.slice(1).map(Number);
      if (!numbers.length || numbers.some((n) => !Number.isInteger(n) || n < 1)) {
        throw new HiveError("say which criteria, counting from 1: hive check <id> 1 2");
      }
      return report(store.check(id(), numbers.map((n) => n - 1), !opts.undo, actor), opts.undo ? "unticked" : "ticked");
    }
    case "note":
      return report(store.note(id(), need(text(args.slice(1).join(" ")), "some text"), actor), "noted");
    case "handoff":
      return report(store.handoff(id(), need(text(args.slice(1).join(" ")), "some text"), actor), "handoff saved");
    case "move":
      return report(store.move(id(), need(args[1], "a state") as State, actor, text(opts.message)), "moved");
    case "done": {
      const message = text(opts.message);
      if (message) store.outcome(id(), message, actor);
      return report(store.move(id(), "done", actor), "done");
    }
    case "review":
      return runReview(store, args);
    case "doctor": {
      const { tickets, problems } = store.read();
      problems.push(...store.elsewhere(tickets).clashes, ...new Reviews(store).list().problems);
      if (opts.json) json(problems);
      else if (!problems.length) print(`${tickets.length} tickets, no problems`);
      else for (const problem of problems) print(`${problem.file}: ${problem.message}`);
      if (problems.length) process.exitCode = 1;
      return;
    }
    default:
      throw new HiveError(`unknown command "${command}". See: hive help`);
  }
}

async function runInit(args: string[]): Promise<void> {
  if (opts.git !== undefined && opts.git !== "agents" && opts.git !== "off") {
    throw new HiveError("--git must be agents or off");
  }
  if (opts.prefix !== undefined && !/^[A-Za-z][A-Za-z0-9]*$/.test(opts.prefix)) {
    throw new HiveError("--prefix must be letters and digits, starting with a letter");
  }
  const cwd = process.cwd();
  // Above dev/, the project is already there.
  const here = !args.length && !opts.public && findRoot(cwd) === path.join(cwd, "dev") ? path.join(cwd, "dev") : cwd;
  if (opts.never) return print(`Agents won't offer to set up ${leaveAlone(here)} again. To set it up after all: hive init`);

  const options = { name: opts.name, prefix: opts.prefix, git: opts.git } as const;
  if (args.length > 1) throw new HiveError("give the new project one name, in quotes if it has spaces");
  const { root, written, ticket } = args[0]
    ? initNamed(path.resolve(args[0]), options, detectActor(opts.as))
    : opts.public
      ? initPublic(here, options, detectActor(opts.as))
      : { root: here, written: init(here, options), ticket: undefined };
  print(written.length ? `Wrote ${written.join(", ")}${root === cwd ? "" : ` in ${root}`}` : "Already up to date");
  if (ticket) print(`This folder already has files, so nothing was moved. ${ticket.id} covers splitting it into dev/ and release/`);
  else if (publishes(root)) print(`All work happens in ${root}. List what is public in hive/publish/config.yml there, then hive publish makes the public side`);
  print('Next: hive new "Your first ticket"');
  try {
    print(`Board: ${pageOf(await ensure(root), root)}`);
  } catch {
    print("Board: hive board");
  }
}

async function runHello(args: string[]): Promise<void> {
  if (opts.hook !== undefined) return print(await answer(opts.hook, fs.readFileSync(0, "utf8")));
  if (args[0] === "on" || args[0] === "off") {
    const { changed, after } = turn(args[0] === "on", self());
    print(changed.length ? `Changed ${changed.join("\n        ")}` : "Nothing to change");
    for (const step of after) print(styleText("yellow", step));
    return;
  }
  if (args.length) throw new HiveError("say hive hello on, or hive hello off");
  for (const { name, on, installed } of hosts()) print(`${name.padEnd(12)} ${on ? "on" : installed ? "off" : "not installed"}`);
}

function runPublish(root: string, args: string[]): void {
  if (args[0] === "check") {
    // Git gives its push hook the remote's name and address, and the branches and tags on stdin.
    const problems = args.length > 2 ? checkPush(root, args[1], fs.readFileSync(0, "utf8")) : checkPush(root);
    if (problems.length) throw new HiveError(`don't push this yet:\n  ${problems.join("\n  ")}`);
    return print("Nothing private found in what would be pushed");
  }
  if (args[0] === "read") {
    return print(`Noted: the text of these ${markRead(root, args[1])} files has been read and suits the public. A change to any of them needs a new look`);
  }
  if (args.length) throw new HiveError(`unknown command "publish ${args[0]}". See: hive help`);
  const done = prepare(root, { adopt: opts.adopt, hive: self() });
  if (opts.json) return json(done);
  const where = path.relative(process.cwd(), done.target) || ".";
  print(`${done.files} files are in ${where}${done.checked ? ", and pass their check there" : ""}. ${done.changes ? `${done.changes} changed since its last commit` : "Nothing new to commit"}`);
  if (done.unlisted.length) print(`In no list, so they stay private: ${done.unlisted.join(", ")}`);
  for (const note of done.notes) print(styleText("yellow", `note: ${note}`));
  if (done.changes && !done.read) {
    if (done.wording.length) {
      print(`${styleText("yellow", "These new lines sound like a discussion, or name a ticket:")}\n  ${done.wording.slice(0, 30).join("\n  ")}`);
      if (done.wording.length > 30) print(`  and ${done.wording.length - 30} more`);
    }
    print(`Next: read every change there, comments and docs above all, and look at new pictures. They may say what something does, how to use it and what
limits it, but not who asked for it, what was discussed or how it was decided. Reword that on the private side,
commit, and run hive publish again. When it all reads well: hive publish read`);
  }
  if (done.changes) print("Committing and pushing the changes publishes them, so that waits for the user");
}

function showPublic(store: Store): void {
  const side = publicSide(store);
  if (opts.json) return json(side);
  if (!side) throw new HiveError("this project has no public side yet. To give it one, run: hive init --public");
  const { dev, public: out } = side;
  const version = `${out.version || (out.last ? "no version yet" : "nothing published yet")}${out.since ? ` and ${count(out.since, "commit")} after it` : ""}`;
  print(`${styleText("bold", "DEV")}     ${[dev.branch || "not in git", dev.unsaved && `${count(dev.unsaved, "file")} not committed`, dev.folder].filter(Boolean).join(", ")}`);
  print(`${styleText("bold", "PUBLIC")}  ${[version, out.last && `last changed ${out.last.at.slice(0, 10)}`, out.address || out.folder].filter(Boolean).join(", ")}`);
  if (side.problem) return print(styleText("red", side.problem));
  if (side.commits.length) print(`\n${styleText("bold", side.generated ? "Only in DEV" : "Not pushed")}`);
  for (const { sha, text } of side.commits.slice(0, 20)) print(`  ${styleText("dim", sha)} ${text}`);
  if (side.commits.length > 20) print(`  and ${side.commits.length - 20} more`);
  print(`\n${side.files.length ? `${count(side.files.length, "public file")} would change. ` : ""}${nextStep(side.stage, side.generated)}`);
}

/** What comes next for a release. */
function nextStep(stage: ReleaseStage, generated: boolean): string {
  switch (stage) {
    case "behind": return generated ? "Next: hive publish" : "Next: commit it there";
    case "prepared": return "Prepared. Next: read every change in the public folder, then hive publish read";
    case "read": return "Prepared and read. Committing and pushing it there publishes, so that waits for the user";
    case "committed": return "Committed on the public side. Pushing publishes it, so that waits for the user";
    case "current": return "Everything is public";
  }
}

function count(n: number, what: string): string {
  return `${n} ${what}${n === 1 ? "" : "s"}`;
}

/** How to run this command again later, by paths that survive an update of Node. */
function self(): string[] {
  const command = which("hive");
  const same = command && fs.realpathSync(command) === fs.realpathSync(process.argv[1]!);
  return [which("node") ?? process.execPath, same ? command : path.resolve(process.argv[1]!)];
}

async function runUsage(): Promise<void> {
  await refreshUsage(opts.refresh);
  const usage = readUsage();
  if (opts.json) return json(usage);
  const width = Math.max(0, ...usage.plans.flatMap((plan) => plan.windows.map((window) => window.name.length)));
  if (!usage.plans.length && !usage.hints.length) print("No limits to show. Install claude, codex or agy");
  for (const plan of usage.plans) {
    print(`${styleText("bold", plan.name)}${styleText("dim", `  read ${duration(Date.now() - Date.parse(plan.read))} ago`)}`);
    for (const window of plan.windows) {
      const used = window.used === null ? "unknown" : percent(window.used);
      const tone = (window.used ?? 0) >= 90 ? "red" : (window.used ?? 0) >= 70 ? "yellow" : "green";
      const filled = Math.round((window.used ?? 0) / 5);
      const resets = window.resets ? `resets in ${duration(Date.parse(window.resets) - Date.now())}` : "not started";
      print(`  ${window.name.padEnd(width)} ${styleText(tone, "█".repeat(filled))}${styleText("dim", "░".repeat(20 - filled))} ${used.padStart(4)} used  ${styleText("dim", resets)}`);
    }
  }
  for (const hint of usage.hints) print(styleText("dim", hint));
}

function duration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`;
}

function showProjects(): void {
  const projects = listProjects();
  if (opts.json) return json(projects);
  if (!projects.length) return print("No projects yet. In a project's folder, run: hive init");
  const width = Math.max(...projects.map((project) => project.name.length));
  for (const { name, root, waiting, doing, ready, problem } of projects) {
    const counts = [waiting && `${waiting} for you`, doing && `${doing} in progress`, ready && `${ready} ready`].filter(Boolean).join(", ");
    print(`${styleText("bold", name.padEnd(width))}  ${styleText("dim", root)}  ${problem ? styleText("red", problem) : counts}`);
  }
}

async function runBoard(store: Store): Promise<void> {
  const port = opts.port === undefined ? undefined : Number(opts.port);
  if (port !== undefined && !(Number.isInteger(port) && port >= 0 && port < 65536)) {
    throw new HiveError(`"${opts.port}" is not a port`);
  }
  const running = await find();
  if (opts.stop) {
    if (running) process.kill(running.pid);
    return print(running ? "Stopped the board" : "The board isn't running");
  }
  remember(store.root);
  const join = (board: { url: string }) => {
    const page = pageOf(board, store.root);
    print(`The board is already running: ${page}`);
    if (!opts["no-open"]) openBrowser(page);
  };
  if (running) return join(running);
  const board = await serve(store, port);
  const first = await record(board.url);
  if (first) {
    await board.close();
    return join(first);
  }
  const url = pageOf(board, store.root);
  setTimeout(async () => { if (!(await isRecorded())) process.exit(0); }, 2000).unref();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(signal, () => {
      forget();
      process.exit(0);
    });
  }
  print(`${store.config.name} board: ${url}  (Ctrl+C stops it)`);
  if (!opts["no-open"]) openBrowser(url);
}

async function runReview(store: Store, args: string[]): Promise<void> {
  const reviews = new Reviews(store);
  if (!args.length) {
    const { reviews: all } = reviews.list();
    if (opts.json) return json(all);
    if (!all.length) return print("No reviews yet");
    for (const item of all) print(reviewLine(item));
    return;
  }

  if (args[0] === "new") {
    const what = need(args.slice(1).join(" "), "a deck file, or a title with --image, --media or --doc");
    const quick = opts.image || opts.media || opts.doc;
    let deck: unknown;
    if (quick) {
      const named = (file: string) => path.parse(file).name.replace(/[-_]+/g, " ");
      deck = {
        title: what,
        intro: text(opts.description),
        items: [
          ...(opts.image ?? []).map((image) => ({ title: named(image), image })),
          ...(opts.media ?? []).map((clip) => ({ title: named(clip), media: [clip] })),
          ...(opts.doc ?? []).map((doc) => ({ title: named(doc), doc })),
        ],
      };
    } else {
      if (what !== "-" && !fs.existsSync(what)) {
        throw new HiveError(`no file ${what}. For a review without a deck file, add --image, --media or --doc`);
      }
      try {
        deck = parse(what === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(what, "utf8"));
      } catch (error) {
        throw new HiveError(`the deck isn't valid YAML: ${(error as Error).message.split("\n")[0]}`);
      }
    }
    if (typeof deck === "object" && deck) deck = { ...deck, ...(opts.ticket && { ticket: opts.ticket }), ...(opts.follows && { follows: opts.follows }) };
    const base = quick || what === "-" ? process.cwd() : path.dirname(path.resolve(what));
    const created = reviews.create(deck, base, detectActor(opts.as));
    const url = `${pageOf(await ensure(store.root), store.root)}#review/${created.deck.id}`;
    if (opts.json) return json({ ...created, url });
    print(`Review ready: ${created.deck.title}\n${url}\nWait for the answers with: hive review ${created.deck.id} --wait`);
    return;
  }

  let review = reviews.get(args.join(" "));
  while (opts.wait && !review.answers.finished) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    review = reviews.get(review.deck.id);
  }
  if (opts.json) return json(review);
  print(renderAnswers(review));
}

function reviewLine(item: ReviewSummary): string {
  const state = item.finished ? "finished" : `${item.answered}/${item.total} answered`;
  const round = item.round > 1 ? `round ${item.round}` : "";
  return `${styleText("yellow", item.id)} ${item.title}${styleText("dim", `  [${[round, state, item.ticket].filter(Boolean).join(" · ")}]`)}`;
}

function openBrowser(url: string): void {
  const [bin, ...args] =
    process.platform === "darwin" ? ["open"] : process.platform === "win32" ? ["cmd", "/c", "start", ""] : ["xdg-open"];
  // No browser is fine: the address is printed above.
  spawn(bin!, [...args, url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

function showStatus(store: Store): void {
  const { tickets, problems } = store.read();
  const open = new Reviews(store).list().reviews.filter((item) => !item.finished);
  const inState = (state: State) => tickets.filter((item) => item.state === state).sort(byPriority);
  const { tickets: others, clashes } = store.elsewhere(tickets);
  problems.push(...clashes);
  if (opts.json) {
    return json({ elsewhere: others, project: store.config, reviews: open, doing: inState("doing"), review: inState("review"), ready: inState("ready"), problems });
  }
  print(styleText("bold", store.config.name));
  const groups: [string, State][] = [["In progress", "doing"], ["Waiting for review", "review"], ["Ready", "ready"]];
  for (const [label, state] of groups) {
    const items = inState(state);
    if (!items.length) continue;
    print(`\n${styleText("bold", label)}`);
    for (const item of items.slice(0, 10)) {
      print(`  ${line(item, tickets)}`);
      const quiet = quietFor(item);
      if (quiet) print(`      No activity for ${duration(quiet)}. If that session has stopped, continue it: hive claim ${item.id} --take`);
      if (state === "doing" && item.handoff) print(styleText("dim", item.handoff.replace(/^/gm, "      | ")));
    }
    if (items.length > 10) print(styleText("dim", `  and ${items.length - 10} more: hive list --state ${state}`));
  }
  if (others.length) print(`\n${styleText("bold", "On other branches")}`);
  for (const item of others) print(`  ${line(item, [])}${styleText("dim", `  ${item.state} on ${item.branch}`)}`);
  if (open.length) print(`\n${styleText("bold", "Reviews waiting for the user")}`);
  for (const item of open) print(`  ${reviewLine(item)}`);
  print(styleText("dim", `\n${inState("backlog").length} in backlog, ${inState("done").length} done`));
  if (problems.length) print(styleText("yellow", `${problems.length} problems with ticket files: hive doctor`));
}

function showList(store: Store): void {
  const { tickets } = store.read();
  if (opts.state && !STATES.includes(opts.state as State)) {
    throw new HiveError(`"${opts.state}" is not a state. Use ${STATES.join(", ")}`);
  }
  const shown = tickets
    .filter((item) => (opts.state ? item.state === opts.state : opts.all || !["done", "dropped"].includes(item.state)))
    .filter((item) => !opts.tag || opts.tag.every((tag) => item.tags.includes(tag)))
    .filter((item) => !opts.milestone || item.milestone === opts.milestone)
    .sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || byPriority(a, b));
  if (opts.json) return json(shown);
  if (!shown.length) return print("No tickets match");
  for (const item of shown) print(`${item.state.padEnd(8)} ${line(item, tickets)}`);
}

function line(ticket: Ticket, tickets: Ticket[]): string {
  const extra = [
    ticket.priority === "medium" ? "" : ticket.priority,
    ticket.criteria.length ? `${ticket.criteria.filter((item) => item.done).length}/${ticket.criteria.length}` : "",
    ticket.claimed_by ? `${ticket.claimed_by}, claimed ${duration(Date.now() - Date.parse(ticket.claimed_at))} ago` : "",
    tickets.length && openDependencies(ticket, tickets).length ? `waits on ${openDependencies(ticket, tickets).join(", ")}` : "",
  ].filter(Boolean);
  return `${styleText("yellow", ticket.id)} ${ticket.title}${extra.length ? styleText("dim", `  [${extra.join(" · ")}]`) : ""}`;
}

function report({ ticket, warnings }: Change, verb: string): void {
  if (opts.json) return json({ ticket, warnings });
  print(`${ticket.id} ${verb}: ${ticket.title} [${ticket.state}]`);
  for (const warning of warnings) print(styleText("yellow", `  note: ${warning}`));
}

function nothingReady(): void {
  if (opts.json) return json(null);
  print("Nothing is ready to pick up");
}

function text(value: string | undefined): string | undefined {
  return value === "-" ? fs.readFileSync(0, "utf8") : value;
}

function need(value: string | undefined, what: string): string {
  if (!value?.trim()) throw new HiveError(`this command needs ${what}. See: hive help`);
  return value;
}

function json(value: unknown): void {
  print(JSON.stringify(value, null, 2));
}

function print(value: string): void {
  process.stdout.write(`${value}\n`);
}

function fail(message: string): never {
  process.stderr.write(`hive: ${message}\n`);
  process.exit(1);
}
