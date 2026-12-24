/**
 * The entry of the browser demo page (demo.html). It cleans the address, waits for a window wide
 * enough to draw in, adds the demo bar, and then starts the app through its ordinary `main.tsx`.
 */
import { createRoot } from "react-dom/client";
import packageInfo from "../../package.json";
import { DemoBar } from "./DemoBar";
import { keepMainToolbarInWindow } from "./mainToolbarFit";
import "./webDemo.css";

/** Narrower than this, in CSS pixels, the toolbars and the page do not fit side by side. */
const MIN_APP_WIDTH_PX = 900;

const about = new URLSearchParams(window.location.search).get("window") === "about";

function cleanAddress() {
  // The app opens other windows, and test surfaces, from its address. The demo has one: About.
  const kept = about ? `?window=about${window.location.hash}` : "";
  if (window.location.search + window.location.hash !== kept) {
    window.history.replaceState(null, "", window.location.pathname + kept);
  }
}

function element(tag: string, className: string, ...content: (Node | string)[]): HTMLElement {
  const made = document.createElement(tag);
  if (className) made.className = className;
  made.append(...content);
  return made;
}

const paragraph = (...content: (Node | string)[]) => element("p", "", ...content);

/** Puts a page of ours in #root. It replaces only a page of ours: anything else there belongs to React. */
function showPage(className: string, ...content: Node[]) {
  const root = document.getElementById("root");
  root?.querySelector(".web-demo-page")?.remove();
  root?.append(element("div", `web-demo-page ${className}`.trim(), ...content));
}

/** demo.html's loading screen. It covers the whole window, so every way the loading ends hides or removes it. */
const loadingScreen = () => document.getElementById("demo-loading");

function showSmallWindowPage() {
  // Hidden, not removed: a widened window shows it again.
  loadingScreen()?.toggleAttribute("hidden", true);
  const icon = document.createElement("img");
  icon.src = `${import.meta.env.BASE_URL}chemdraft-icon.png`;
  // The heading beside it says the name.
  icon.alt = "";
  const link = document.createElement("a");
  link.href = "/";
  link.textContent = "Get the free app for Mac, Windows and Linux";
  showPage(
    "web-demo-small",
    icon,
    element("h1", "", "ChemDraft"),
    paragraph("ChemDraft is a free app for drawing chemical structures."),
    paragraph("ChemDraft needs a wider window. Open this page on a computer, or on a tablet held sideways."),
    paragraph(link)
  );
}

/** Whether the app or About is drawn: something in #root that is neither ours nor the line shown while About downloads. */
function appIsDrawn(): boolean {
  return [...document.getElementById("root")?.children ?? []].some(child => !child.matches('.web-demo-page, [role="status"]'));
}

/**
 * Until the app is drawn, any failure ends in a page that says so. After that this does nothing for good: a
 * later failure, such as the chemistry engine's, must never cover a drawing.
 */
function watchTheStart(): (error: unknown) => void {
  const root = document.getElementById("root");
  let drawn = false;
  const showFailure = () => {
    if (drawn || appIsDrawn()) return;
    loadingScreen()?.remove();
    showPage("", paragraph("ChemDraft could not load. Check your connection, then reload this page."));
  };
  // Vite sends the first when a lazily loaded file does not arrive. React sends the second when it gives up
  // drawing, after it has emptied #root, so the page is put there again if React removed it.
  const failures = ["vite:preloadError", "error"];
  for (const type of failures) window.addEventListener(type, showFailure);
  if (root) new MutationObserver((_changes, observer) => {
    if (!appIsDrawn()) return;
    drawn = true;
    loadingScreen()?.remove();
    observer.disconnect();
    // If React later gives up on the drawing it empties #root, and webDemo.css then says that the app stopped.
    document.documentElement.setAttribute("data-web-demo-drawn", "");
    for (const type of failures) window.removeEventListener(type, showFailure);
    // An error that did not stop the app: its page goes.
    root.querySelector(".web-demo-page")?.remove();
  }).observe(root, { childList: true });
  return error => {
    console.error("ChemDraft did not load.", error);
    showFailure();
  };
}

function startApp() {
  if (!about) {
    // A window that was too narrow at first: its page goes, and the loading screen comes back.
    document.getElementById("root")?.querySelector(".web-demo-page")?.remove();
    loadingScreen()?.toggleAttribute("hidden", false);
    keepMainToolbarInWindow();
    const bar = document.createElement("div");
    document.body.append(bar);
    createRoot(bar).render(<DemoBar version={packageInfo.version} />);
  }
  const failed = watchTheStart();
  import("../main").catch(failed);
}

/** Starts the app once, as soon as the window is wide enough. A started app is never replaced. */
function startWhenWideEnough() {
  // About is a small window of its own.
  if (about || window.innerWidth >= MIN_APP_WIDTH_PX) {
    window.removeEventListener("resize", startWhenWideEnough);
    startApp();
  }
}

cleanAddress();
if (!about && window.innerWidth < MIN_APP_WIDTH_PX) {
  showSmallWindowPage();
  window.addEventListener("resize", startWhenWideEnough);
} else {
  startWhenWideEnough();
}
