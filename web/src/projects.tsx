import { useEffect, useRef, useState } from "preact/hooks";
import { PROJECT, getProjects, type Project } from "./api.ts";

const EVERY = 30_000;

/** How far its public side is. Nothing for a project without one. */
export function PublicTag({ project: { public: side } }: { project: Project }) {
  return side && (
    <span class={`side-tag ${side.stage === "current" ? "public" : "dev"}`}>
      {side.stage === "current" ? side.version || "PUBLIC" : side.changes ? `${side.changes} not public` : "not public"}
    </span>
  );
}

/** The project's name. With several projects it opens the list, and says when another one needs the user. */
export function ProjectPicker({ name }: { name: string }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const button = useRef<HTMLButtonElement>(null);
  const load = () => {
    // Without the list this is just a title. The board already says when its server is gone.
    if (!document.hidden) getProjects().then(setProjects, () => {});
  };
  useEffect(() => {
    load();
    const timer = setInterval(load, EVERY);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, []);

  const others = projects.filter((project) => project.key !== PROJECT);
  if (!PROJECT || !others.length) return <h1 class="project">{name}</h1>;
  const waiting = others.reduce((sum, project) => sum + project.waiting, 0);
  return (
    <>
      <h1 class="project">
        <button ref={button} class="picker" popovertarget="projects" title="Switch project">
          <span class="project-name">{name}</span>
          {waiting > 0 && <span class="badge" title="Waiting for you in other projects">{waiting}<span class="sr"> waiting for you in other projects</span></span>}
        </button>
      </h1>
      <nav
        id="projects" popover="auto" aria-label="Projects"
        onBeforeToggle={(event) => {
          const { left, bottom } = button.current!.getBoundingClientRect();
          // Under the button, and never past the right edge of a small screen.
          Object.assign(event.currentTarget.style, { left: `min(${left}px, 100vw - 18px - var(--width))`, top: `${bottom + 6}px` });
        }}
        onToggle={(event) => { if ((event as ToggleEvent).newState === "open") load(); }}
      >
        {projects.map((project) => (
          <a key={project.key} href={`/p/${project.key}/`} aria-current={project.key === PROJECT ? "page" : undefined}>
            <strong>{project.name}<PublicTag project={project} /></strong>
            <span class={project.waiting ? "needs" : ""}>{project.waiting ? `${project.waiting} for you` : ""}</span>
            <span class="where">{project.root}</span>
            <span>{project.problem ? "Can't be read" : project.doing ? `${project.doing} in progress` : project.ready ? `${project.ready} ready` : ""}</span>
          </a>
        ))}
      </nav>
    </>
  );
}
