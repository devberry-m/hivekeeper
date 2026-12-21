import { useEffect, useRef, useState } from "preact/hooks";
import { PRIORITIES, createTicket, type Priority, type State } from "./api.ts";

export function NewTicket({ close, created }: { close: () => void; created: (id: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => dialog.current?.showModal(), []);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget as HTMLFormElement);
    const get = (name: string) => String(form.get(name) ?? "").trim();
    setBusy(true);
    try {
      const { ticket } = await createTicket({
        title: get("title"),
        what: get("what"),
        criteria: get("criteria").split("\n").map((line) => line.replace(/^\s*[-*]\s*(\[[ xX]\]\s*)?/, "").trim()).filter(Boolean),
        state: get("state") as State,
        priority: get("priority") as Priority,
        tags: get("tags").split(",").map((tag) => tag.trim()).filter(Boolean),
      });
      created(ticket.id);
    } catch (problem) {
      setError((problem as Error).message);
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} onClose={close} aria-label="New ticket">
      <form onSubmit={submit}>
        <h2>New ticket</h2>
        <label>Title<input name="title" required autofocus /></label>
        <label>What needs doing<textarea name="what" rows={5} /></label>
        <label>Acceptance criteria, one per line<textarea name="criteria" rows={3} /></label>
        <div class="fields">
          <label>Goes in<select name="state"><option value="ready">Ready for an agent</option><option value="backlog">Backlog</option></select></label>
          <label>Priority<select name="priority" defaultValue="medium">{PRIORITIES.map((item) => <option key={item} selected={item === "medium"}>{item}</option>)}</select></label>
          <label>Tags<input name="tags" placeholder="ui, server" /></label>
        </div>
        {error && <p class="form-error" role="alert">{error}</p>}
        <div class="row"><button class="primary" disabled={busy}>Create ticket</button><button type="button" onClick={() => dialog.current?.close()}>Cancel</button></div>
      </form>
    </dialog>
  );
}
