import { ago, type Ticket } from "./api.ts";
import { Agent } from "./app.tsx";

const LIMIT = 200;

/** Every log line across the project, newest first: who worked on what, and when. */
export function Activity({ tickets, open }: { tickets: Ticket[]; open: (id: string) => void }) {
  const entries = tickets
    .flatMap((ticket) => ticket.log.map((entry, index) => ({ ...entry, ticket, index })))
    .sort((a, b) => b.at.localeCompare(a.at) || b.index - a.index)
    .slice(0, LIMIT);
  const days = Map.groupBy(entries, (entry) =>
    new Date(entry.at).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }));
  if (!entries.length) return <p class="empty">No activity to show</p>;
  return (
    <div class="activity">
      {[...days].map(([day, items]) => (
        <section key={day}>
          <h2>{day}</h2>
          <ol>{items.map((entry) => (
            <li key={`${entry.ticket.id}-${entry.index}`}>
              <time title={new Date(entry.at).toLocaleString()}>{ago(entry.at)}</time>
              <Agent name={entry.actor} />
              <div><button class="link" onClick={() => open(entry.ticket.id)}>{entry.ticket.id} {entry.ticket.title}</button><p>{entry.text}</p></div>
            </li>
          ))}</ol>
        </section>
      ))}
    </div>
  );
}
