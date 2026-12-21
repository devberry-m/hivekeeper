import { useLayoutEffect, useState } from "preact/hooks";

/** Each one is a block of variables in style.css. */
const THEMES = { auto: "Match system", honey: "Honey", paper: "Paper", blu: "Blu", moss: "Moss" };
const KEY = "hivekeeper-theme";

export function ThemePicker() {
  const [theme, setTheme] = useState(() => localStorage.getItem(KEY) ?? "auto");
  useLayoutEffect(() => {
    localStorage.setItem(KEY, theme);
    const dark = matchMedia("(prefers-color-scheme: dark)");
    const show = () => {
      document.documentElement.dataset.theme = theme !== "auto" && theme in THEMES ? theme : dark.matches ? "honey" : "paper";
    };
    show();
    dark.addEventListener("change", show);
    return () => dark.removeEventListener("change", show);
  }, [theme]);
  return (
    <select aria-label="Theme" value={theme} onChange={(event) => setTheme(event.currentTarget.value)}>
      {Object.entries(THEMES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select>
  );
}
