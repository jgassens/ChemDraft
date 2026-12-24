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

function paragraph(text: string): HTMLParagraphElement {
  const element = document.createElement("p");
  element.textContent = text;
  return element;
}

function showPage(...content: Node[]) {
  const page = document.createElement("div");
  page.className = "web-demo-page";
  page.append(...content);
  document.getElementById("root")?.replaceChildren(page);
}

function showSmallWindowPage() {
  const link = document.createElement("a");
  link.href = "/";
  link.textContent = "Get the free app for Mac, Windows and Linux";
  const download = document.createElement("p");
  download.append(link);
  showPage(
    paragraph("ChemDraft needs a wider window. Open this page on a computer, or on a tablet held sideways."),
    download
  );
}

function startApp() {
  if (!about) {
    showPage(paragraph("Loading ChemDraft…"));
    keepMainToolbarInWindow();
    const bar = document.createElement("div");
    document.body.append(bar);
    createRoot(bar).render(<DemoBar version={packageInfo.version} />);
  }
  import("../main").catch((error: unknown) => {
    console.error("ChemDraft did not load.", error);
    showPage(paragraph("ChemDraft could not load. Check your connection, then reload this page."));
  });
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
