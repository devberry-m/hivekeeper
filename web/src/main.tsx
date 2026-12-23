import { render } from "preact";
import { App } from "./app.tsx";
import { Overview } from "./overview.tsx";
import "./style.css";

render(/^\/all\/?$/.test(location.pathname) ? <Overview /> : <App />, document.getElementById("app")!);
