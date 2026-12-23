import { useEffect, useState } from "preact/hooks";
import { ago, getOverview, projectFile, type Entry, type LogLine, type Survey } from "./api.ts";
import { Agent, Brand } from "./app.tsx";
import { Notices, useTab } from "./notices.tsx";
import { Palette, PaletteButton, usePalette } from "./palette.tsx";
import { PublicTag } from "./projects.tsx";
import { ThemePicker } from "./theme.tsx";
import { UsageBar } from "./usage-bar.tsx";

const EVERY = 10_000;
const FEED = 60;
const SEEN = "hivekeeper-seen";

const pageOf = (key: string, id = "") => `/p/${key}/${id && `#${id}`}`;

/** All projects on one page: what waits for the user, who is working, and what happened since they last looked. */
export function Overview() {
  const [surveys, setSurveys] = useState<Survey[] | null>(null);
  const [error, setError] = useState("");
  const [jumping, setJumping] = usePalette();
  // Read once: the line stays where it was until the next visit.
  const [seen] = useState(() => localStorage.getItem(SEEN) ?? "");
  useEffect(() => {
    const load = () => {
      if (!document.hidden) getOverview().then((value) => { setSurveys(value); setError(""); }, (problem: Error) => setError(problem.message));
    };
    const leave = () => { if (document.hidden) localStorage.setItem(SEEN, new Date().toISOString()); else load(); };
    const close = () => localStorage.setItem(SEEN, new Date().toISOString());
    load();
    const timer = setInterval(load, EVERY);
    document.addEventListener("visibilitychange", leave);
    addEventListener("pagehide", close);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", leave);
      removeEventListener("pagehide", close);
    };
  }, []);

  const all = surveys ?? [];
  const from = <T,>(pick: (survey: Survey) => T[]) => all.flatMap((survey) => pick(survey).map((entry) => ({ ...entry, project: survey.project })));
  const waiting = from((survey) => survey.waiting).sort((a, b) => b.at.localeCompare(a.at));
  const doing = from((survey) => survey.doing).sort((a, b) => b.at.localeCompare(a.at));
  const feed = from((survey) => survey.log).sort((a, b) => b.at.localeCompare(a.at)).slice(0, FEED);
  useTab("All projects", waiting.length);
  const fresh = seen ? feed.filter((line) => line.at > seen).length : 0;

  return (
    <>
      <header class="sidebar">
        <Brand here />
        <PaletteButton show={() => setJumping(true)} />
        <nav class="tabs" aria-label="Projects">
          {all.map(({ project }) => (
            <a key={project.key} href={pageOf(project.key)} title={project.root}>
              <span class="project-name">{project.name}</span>{project.waiting > 0 && <span class="badge">{project.waiting}</span>}
            </a>
          ))}
        </nav>
        <span class="spacer" />
        {error && <span class="offline" role="status">Disconnected, retrying</span>}
        <Notices />
        <ThemePicker />
      </header>
      <div class="page">
        <div class="workspace">
          <main class="overview">
            <div class="overview-now">
              <section>
                <h2>Waiting for you <span class="count">{waiting.length}</span></h2>
                {surveys && !waiting.length && <p class="empty">Nothing is waiting for you in any project.</p>}
                <div class="overview-cards">
                  {waiting.map((entry) => (
                    <a key={entry.project.key + entry.link} class="card review-card" href={pageOf(entry.project.key, entry.link)}>
                      <div class="card-top"><strong>{entry.project.name}</strong><span class="progress">{entry.total > 0 && `${entry.done}/${entry.total}`}</span></div>
                      {entry.cover && <img class="cover" src={projectFile(entry.project.key, entry.id, entry.cover)} alt="" loading="lazy" />}
                      <span class="card-title">{entry.title}</span>
                      <By entry={entry} />
                    </a>
                  ))}
                </div>
              </section>
              <section>
                <h2>In progress <span class="count">{doing.length}</span></h2>
                {surveys && !doing.length && <p class="empty">Nobody is working right now.</p>}
                <div class="overview-cards">
                  {doing.map((entry) => (
                    <a key={entry.project.key + entry.link} class="card" href={pageOf(entry.project.key, entry.link)}>
                      <div class="card-top"><strong>{entry.project.name}</strong><span class="id">{entry.id}</span><span class="progress">{entry.total > 0 && `${entry.done}/${entry.total}`}</span></div>
                      <span class="card-title">{entry.title}</span>
                      {entry.done > 0 && <div class="bar"><span style={{ width: `${(entry.done / entry.total) * 100}%` }} /></div>}
                      <By entry={entry} />
                    </a>
                  ))}
                </div>
              </section>
              <section>
                <h2>Projects <span class="count">{all.length}</span></h2>
                <ul class="project-rows">
                  {all.map(({ project, log }) => (
                    <li key={project.key}>
                      <a href={pageOf(project.key)}>{project.name}</a>
                      <span><PublicTag project={project} /></span>
                      <span>{project.problem ? <span class="offline">Can't be read</span> : [project.doing && `${project.doing} in progress`, project.ready && `${project.ready} ready`].filter(Boolean).join(", ")}</span>
                      <time>{log[0] && ago(log[0].at)}</time>
                      <span class="where">{project.root}</span>
                    </li>
                  ))}
                </ul>
              </section>
            </div>
            <section class="feed">
              <h2>{fresh ? `${fresh === FEED ? `${FEED} or more` : fresh} new since you last looked` : "What happened"}</h2>
              <ol>
                {feed.map((line, index) => (
                  <Line key={`${line.project.key}-${line.id}-${line.at}-${index}`} line={line} last={fresh > 0 && index === fresh - 1 && index < feed.length - 1} seen={seen} />
                ))}
              </ol>
            </section>
          </main>
        </div>
        <UsageBar />
      </div>
      {jumping && <Palette actions={[]} close={() => setJumping(false)} />}
    </>
  );
}

function By({ entry }: { entry: Entry }) {
  return (
    <p class="claim">{entry.by && <Agent name={entry.by} />} {entry.quiet ? <span class="quiet-claim">quiet, last active {ago(entry.at)}</span> : <time>{ago(entry.at)}</time>}</p>
  );
}

function Line({ line, last, seen }: { line: LogLine & { project: Survey["project"] }; last: boolean; seen: string }) {
  return (
    <>
      <li>
        <p class="claim"><Agent name={line.actor} /> <time title={new Date(line.at).toLocaleString()}>{ago(line.at)}</time> <strong>{line.project.name}</strong></p>
        <a href={pageOf(line.project.key, line.id)}>{line.id} {line.title}</a>
        <p class="said">{line.text}</p>
      </li>
      {last && <li class="seen">You looked {ago(seen)}</li>}
    </>
  );
}
