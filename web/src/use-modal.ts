import { useEffect, useRef } from "preact/hooks";

/** Opens a dialog that covers the page and has keys of its own. */
export function useModal() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current!.showModal();
    dialog.current!.focus();
  }, []);
  // A button that disables itself, or goes away, would take the focus and with it the keys.
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body || active.matches(":disabled")) dialog.current?.focus();
  });
  return dialog;
}
