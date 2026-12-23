import { useState } from "preact/hooks";
import { changesIn } from "../../src/types.ts";
import { STATES, ago, plural, type CommitLine, type PublicSide, type Ticket } from "./api.ts";

/** What each step of a release is called, and the command that does it. Pushing is always the user's call. */
const STEPS = [
  { stage: "behind", label: "Prepare", command: "hive publish", text: "Copies what is listed as public from the last commit" },
  { stage: "prepared", label: "Read", command: "hive publish read", text: "Someone reads every change, to keep private things private" },
  { stage: "read", label: "Commit", command: "", text: "In the public folder, with a message for the public" },
  { stage: "committed", label: "Push", command: "", text: "This is the moment it becomes public" },
] as const;

const version = ({ public: side }: PublicSide) =>
  side.version ? side.version + (side.since ? ` +${side.since}` : "") : side.last ? "no version" : "not yet";

/** In a word or two, for the sidebar. */
function short(side: PublicSide): string {
  if (side.problem) return "can't compare";
  switch (side.stage) {
    case "current": return "up to date";
    case "behind": return changesIn(side) ? `${changesIn(side)} behind` : "behind";
    case "prepared": return "to read";
    case "read": return "to commit";
    case "committed": return "to push";
  }
}

/** Both sides at a glance, under the project's name. Opens the page that compares them. */
export function Sides({ side, open, current }: { side: PublicSide; open: () => void; current: boolean }) {
  const tone = side.problem ? "bad" : side.stage === "current" ? "good" : "waiting";
  return (
    <button class="sides" aria-current={current ? "page" : undefined} onClick={open} title="Compare DEV and PUBLIC">
      <span class="side-row">
        <span class="side-tag dev">DEV</span>
        <span class="side-name">{side.dev.branch || "folder"}</span>
        <span class="side-state">{side.dev.unsaved ? `${side.dev.unsaved} unsaved` : ""}</span>
      </span>
      <span class="side-row">
        <span class="side-tag public">PUBLIC</span>
        <span class="side-name">{version(side)}</span>
        <span class={`side-state ${tone}`}>{short(side)}</span>
      </span>
    </button>
  );
}

/** The ids of finished tickets whose changes aren't public yet. */
export const onlyInDev = (side: PublicSide | null) => new Set(side?.commits.flatMap((commit) => commit.tickets));

export function PublicPage({ side, tickets, open }: { side: PublicSide; tickets: Ticket[]; open: (id: string) => void }) {
  const { dev, public: out } = side;
  return (
    <div class="public-page">
      <header>
        <h2>{headline(side)}</h2>
        {side.problem && <p class="offline">{side.problem}</p>}
      </header>

      <div class="two-sides">
        <section class="side-card" aria-label="DEV">
          <h3><span class="side-tag dev">DEV</span> <span class="muted">private</span></h3>
          <p class="side-title">{dev.branch || "Not in git"}</p>
          <p class="muted">{dev.unsaved ? `${plural(dev.unsaved, "file")} not committed` : dev.branch ? "Everything is committed" : "A folder without history"}</p>
          {dev.last && <Last commit={dev.last} />}
          <p class="path"><code>{dev.folder}</code></p>
        </section>
        <div class={`flow ${side.stage}`} aria-hidden="true">
          <span>{side.stage === "current" ? "same" : side.files.length ? plural(side.files.length, "file") : ""}</span>
        </div>
        <section class="side-card" aria-label="PUBLIC">
          <h3><span class="side-tag public">PUBLIC</span> <span class="muted">{out.address ? <a href={out.address} target="_blank" rel="noreferrer">{out.address.replace("https://", "")}</a> : out.last ? "" : "nothing online"}</span></h3>
          <p class="side-title">{out.version || (out.last ? "No version yet" : "Never published")}</p>
          <p class="muted">{out.last ? `${out.since ? `and ${plural(out.since, "commit")} after it. ` : ""}Online since ${ago(out.last.at)}` : "The first push makes it public"}</p>
          {out.last && <Last commit={out.last} />}
          <p class="path"><code>{out.folder}</code></p>
        </section>
      </div>

      {side.stage !== "current" && !side.problem && <Steps side={side} />}

      {(side.commits.length > 0 || side.files.length > 0) && (
        <div class="unreleased">
          {side.commits.length > 0 && <Commits side={side} tickets={tickets} open={open} />}
          {side.files.length > 0 && <Files side={side} />}
        </div>
      )}
    </div>
  );
}

function headline(side: PublicSide): string {
  if (side.problem) return "DEV and PUBLIC can't be compared right now";
  if (side.stage === "current") return "Everything in DEV that can be public is public";
  const what = side.commits.length ? plural(side.commits.length, "change") : plural(side.files.length, "file");
  if (!side.public.last) return `Nothing is public yet. ${what} would be in the first release`;
  return `${what} ${/^1 /.test(what) ? "is" : "are"} only in DEV`;
}

function Last({ commit }: { commit: CommitLine }) {
  return <p class="last">{commit.text}<br /><time>{ago(commit.at)}</time> <code>{commit.sha}</code></p>;
}

function Steps({ side }: { side: PublicSide }) {
  const steps = side.generated ? STEPS : STEPS.slice(2);
  // Edits in a repository that is worked on directly only have to be committed there.
  const at = Math.max(0, steps.findIndex((step) => step.stage === side.stage));
  return (
    <ol class="steps" aria-label="Steps of a release">
      {steps.map((step, index) => (
        <li key={step.stage} class={index < at ? "past" : index === at ? "now" : ""} aria-current={index === at ? "step" : undefined}>
          <strong>{step.label}</strong>
          <p>{step.text}</p>
          {index === at && (step.command ? <Copy text={step.command} /> : <p class="yours">Waits for your go-ahead</p>)}
        </li>
      ))}
    </ol>
  );
}

function Copy({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button class="copy" title="Copy" onClick={() => void navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
      <code>{text}</code> <span>{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

/** Grouped by ticket, since that says why a change was made. */
function Commits({ side, tickets, open }: { side: PublicSide; tickets: Ticket[]; open: (id: string) => void }) {
  const groups = Map.groupBy(side.commits, (commit) => commit.tickets[0] ?? "");
  const known = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  return (
    <section>
      <h3>{side.generated ? "Only in DEV" : "Not pushed yet"} <span class="count">{side.commits.length}</span></h3>
      <ul class="unreleased-list">
        {[...groups].sort(([a], [b]) => Number(!a) - Number(!b)).map(([id, commits]) => {
          const ticket = known.get(id);
          return (
            <li key={id}>
              {id && <p class="unreleased-ticket">
                <button class="link" disabled={!ticket} onClick={() => open(id)}>{id} {ticket?.title}</button>
                {ticket && ticket.state !== "done" && <span class="muted">{STATES.find((state) => state.id === ticket.state)?.label.toLowerCase()}</span>}
              </p>}
              {commits.map((commit) => (
                <p key={commit.sha} class="commit"><code>{commit.sha}</code> <span>{id ? commit.text.replace(new RegExp(`^${id}:?\\s*`), "") : commit.text}</span> <time>{ago(commit.at)}</time></p>
              ))}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const MARK = { add: "+", change: "~", remove: "−" };
const WORD = { add: "new", change: "changed", remove: "removed" };

function Files({ side }: { side: PublicSide }) {
  const [all, setAll] = useState(false);
  const shown = all ? side.files : side.files.slice(0, 14);
  return (
    <section>
      <h3>Files that change for the public <span class="count">{side.files.length}</span></h3>
      <ul class="files">
        {shown.map(({ name, change }) => <li key={name} class={change}><span aria-hidden="true">{MARK[change]}</span><code>{name}</code><span class="sr">{WORD[change]}</span></li>)}
      </ul>
      {shown.length < side.files.length && <button class="quiet" onClick={() => setAll(true)}>Show {side.files.length - shown.length} more</button>}
    </section>
  );
}
