import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ToastWindow } from "./ToastWindow";
import "./styles.css";

// The same page is loaded in two windows: the app itself, and the small
// popup window (opened with "#toast" on the address).
const isToastWindow = window.location.hash === "#toast";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{isToastWindow ? <ToastWindow /> : <App />}</React.StrictMode>,
);
