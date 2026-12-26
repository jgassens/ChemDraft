// @vitest-environment jsdom
// The demo page around the app: its entry, its bar, its closed test surfaces, and the forms it changes.
// The document window itself is in ../MainWindow.webDemo.dom.test.tsx.
import { readFileSync } from "node:fs";
import { act, useState, type CSSProperties, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import packageInfo from "../../package.json";
import { BrowserAboutWindow } from "../about/AboutWindow";
import { agentBridgeRequestedFromLocation, resolveAgentBridgePermission } from "../agentBridge";
import { installBrowserReloadGuard } from "../browserReloadGuard";
import { agentBridgeDocumentPayloadFromHash, shouldEnableAgentBridge } from "../documentWindow/agentBridgeHost";
import { shouldEnableArtStyleQaLayer, shouldEnableArtTransformQaLayer } from "../documentWindow/browserGates";
import { createDefaultExportDialogState } from "../documentWindow/export/exportDialogResult";
import { formatSaveStatus } from "../documentWindow/files/documentOpenStatus";
import { createPhase4Document } from "../documentWorkflow";
import { setNativePromptProvider, type NativePromptOptions } from "../nativePrompt";
import { perfProbeRequestedFromWindow, probeRequested } from "../perf/gate";
import { askToSendCrashReport } from "../problemReports";
import { MemoryStorage } from "../testSupport/memoryStorage";
import { useAutomaticTour } from "../tour/tourState";
import type { AppMenuSection } from "../appMenu";
import { DemoBar } from "./DemoBar";
import { webDemoMenuSections } from "./menuSections";
import { DemoPaletteTitle } from "./DemoPaletteTitle";
import { keepMainToolbarInWindow, mainToolbarZoom, measuredPanelWidths, openedPanelPositionsInWindow, toolbarPositionsInWindow, type ToolbarPositions } from "./mainToolbarFit";
import { detectUndoKeyHost, isSafariUserAgent, openWebDemoIssuePage, webDemoSaveStatus, webDemoUndoTitles, WEB_DEMO_EXPORT_PNG_HINT, WEB_DEMO_ISSUE_URL } from "./text";
import { useWebDemoHost, WEB_DEMO_COMMAND_EVENT, WEB_DEMO_FIRST_OBJECT_EVENT, WEB_DEMO_HISTORY_EVENT, type WebDemoHost } from "./useWebDemoHost";

const demo = vi.hoisted(() => ({ on: true }));
vi.mock("./flag", () => ({ get WEB_DEMO() { return demo.on; } }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const demoHtml = readFileSync("apps/desktop/demo.html", "utf8");
const demoCss = readFileSync("apps/desktop/src/webDemo/webDemo.css", "utf8");
const LOADING = "Loading ChemDraft…";
const LATE = "Still loading? Check your connection, then reload this page.";
/** demo.html as it is parsed with scripting off: nothing runs, and the noscript content is elements. */
const demoPage = new DOMParser().parseFromString(demoHtml, "text/html");
/** demo.html's loading screen, on the test's page. */
const loadingScreen = () => document.getElementById("demo-loading");

const mounted: { root: Root; host: HTMLElement }[] = [];
async function mount(node: ReactNode): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  await act(async () => root.render(node));
  return host;
}
beforeEach(() => {
  demo.on = true;
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("__WEB_DEMO_LABEL__", "preview");
});
afterEach(async () => {
  for (const { root, host } of mounted.splice(0)) { await act(async () => root.unmount()); host.remove(); }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
  document.body.replaceChildren();
});

describe("the demo entry", () => {
  const loadedApp = vi.fn();
  /** What the entry leaves on `window`: every test loads the entry anew, and none may hear another's events. */
  let listeners: [string, EventListenerOrEventListenerObject][];

  beforeEach(() => {
    loadedApp.mockReset();
    vi.resetModules();
    vi.doMock("../main", () => { loadedApp(window.location.search + window.location.hash); return {}; });
    document.body.innerHTML = ["demo-loading", "root"].map(id => demoPage.getElementById(id)!.outerHTML).join("");
    listeners = [];
    const add = window.addEventListener.bind(window);
    vi.spyOn(window, "addEventListener").mockImplementation((...args: Parameters<typeof add>) => {
      if (["resize", "error", "vite:preloadError"].includes(args[0])) listeners.push([args[0], args[1]]);
      add(...args);
    });
  });
  afterEach(() => {
    for (const [type, listener] of listeners) window.removeEventListener(type, listener);
    vi.doUnmock("../main");
    vi.doUnmock("../MainWindow");
    vi.doUnmock("../about/AboutWindow");
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    document.documentElement.removeAttribute("data-web-demo-drawn");
  });
  async function open(address: string, width: number) {
    window.history.replaceState(null, "", address);
    vi.stubGlobal("innerWidth", width);
    await act(async () => { await import("./main"); await vi.dynamicImportSettled(); });
  }
  async function resizeTo(width: number) {
    vi.stubGlobal("innerWidth", width);
    await act(async () => { window.dispatchEvent(new Event("resize")); await vi.dynamicImportSettled(); });
  }
  /** The page's text without what is hidden, which is the loading screen under the small-window page. */
  const text = () => {
    const shown = document.body.cloneNode(true) as HTMLElement;
    for (const hidden of shown.querySelectorAll("[hidden]")) hidden.remove();
    return shown.textContent ?? "";
  };

  it("shows the small-window page in a narrow window and does not load the app", async () => {
    await open("/demo/", 899);
    expect(loadedApp).not.toHaveBeenCalled();
    expect(text()).toContain("ChemDraft needs a wider window. Open this page on a computer, or on a tablet held sideways.");
    // What it is comes first: the icon, the name, and one sentence.
    const page = document.querySelector("#root > .web-demo-page")!;
    expect([...page.children].map(child => child.tagName)).toEqual(["IMG", "H1", "P", "P", "P"]);
    expect(page.querySelector("img")!.getAttribute("src")).toBe(`${import.meta.env.BASE_URL}chemdraft-icon.png`);
    expect(page.querySelector("h1")!.textContent).toBe("ChemDraft");
    expect(page.querySelector("p")!.textContent).toBe("ChemDraft is a free app for drawing chemical structures.");
    expect(text()).not.toContain(LOADING);
    // The loading screen would cover the page: it is hidden, and kept for a window that is widened.
    expect(loadingScreen()!.hidden).toBe(true);
    const link = document.querySelector<HTMLAnchorElement>("#root a")!;
    expect(link.getAttribute("href")).toBe("/");
    expect(link.textContent).toBe("Get the free app for Mac, Windows and Linux");
    expect(text()).not.toContain("Your drawings stay on your computer.");
  });

  it("starts the app when the window becomes wide enough, once, and never replaces it", async () => {
    await open("/demo/", 700);
    await resizeTo(820);
    expect(loadedApp).not.toHaveBeenCalled();
    await resizeTo(900);
    expect(loadedApp).toHaveBeenCalledTimes(1);
    expect(text()).not.toContain("needs a wider window");
    expect(text()).toContain("Your drawings stay on your computer.");
    document.getElementById("root")!.innerHTML = "<p>the drawing</p>";
    await resizeTo(500);
    await resizeTo(1200);
    expect(loadedApp).toHaveBeenCalledTimes(1);
    expect(text()).toContain("the drawing");
  });

  it.each([
    "/demo/?window=preferences", "/demo/?window=toolset&toolsetId=core.art", "/demo/?agentBridge=1#openDocumentText=x", "/demo/#keyboard"
  ])("drops the address of %s before the app loads", async address => {
    await open(address, 1280);
    expect(loadedApp.mock.calls).toEqual([[""]]);
    expect(window.location.pathname).toBe("/demo/");
    expect(window.location.search + window.location.hash).toBe("");
  });

  it("keeps ?window=about alone, in its own small window, without the demo bar", async () => {
    await open("/demo/?window=about&buildStamp=anything&agentBridge=1", 660);
    expect(loadedApp.mock.calls).toEqual([["?window=about"]]);
    expect(text()).not.toContain("Your drawings stay on your computer.");
  });

  it("says so when the app's code does not arrive", async () => {
    vi.doMock("../main", () => { throw new Error("offline"); });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await open("/demo/", 1280);
    await vi.waitFor(() => expect(document.getElementById("root")!.textContent).toContain("ChemDraft could not load."));
    expect(loadingScreen()).toBeNull();
  });

  it("shows the same loading screen when a narrow window is widened, in place of the small-window page", async () => {
    vi.doMock("../main", () => ({}));
    const screen = loadingScreen()!;
    const markup = screen.outerHTML;
    await open("/demo/", 700);
    expect(screen.hidden).toBe(true);
    await resizeTo(1280);
    // The very element, as demo.html has it. It was not displayed, so its style counts the 20 seconds from now.
    expect(loadingScreen()).toBe(screen);
    expect(screen.outerHTML).toBe(markup);
    expect(document.getElementById("root")!.childNodes).toHaveLength(0);
    expect(text().split(LOADING)).toHaveLength(2);
    expect(text().split(LATE)).toHaveLength(2);
  });

  it("leaves the loading screen up in a wide window while the app's code is on its way", async () => {
    vi.doMock("../main", () => ({}));
    await open("/demo/", 1280);
    expect(loadingScreen()!.hidden).toBe(false);
    expect(text()).toContain(LOADING);
  });

  it("says so in place of the loading screen when the app's code does not arrive after widening", async () => {
    vi.doMock("../main", () => { throw new Error("offline"); });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await open("/demo/", 700);
    await resizeTo(1280);
    await vi.waitFor(() => expect(text()).toContain("ChemDraft could not load."));
    expect(loadingScreen()).toBeNull();
    expect(text()).not.toContain("needs a wider window");
  });

  describe("with the app's own start (main.tsx and App.tsx)", () => {
    const failure = "ChemDraft could not load. Check your connection, then reload this page.";
    const rootText = () => document.getElementById("root")!.textContent;
    beforeEach(() => {
      vi.doUnmock("../main");
      // A failure to draw reaches `window` only outside React's test mode.
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    async function start(address = "/demo/", width = 1280) {
      window.history.replaceState(null, "", address);
      vi.stubGlobal("innerWidth", width);
      await import("./main");
    }

    it.each([["the drawing window", "../MainWindow", "/demo/", 1280], ["About", "../about/AboutWindow", "/demo/?window=about", 660]] as const)(
      "says so when %s does not arrive", async (_name, module, address, width) => {
        let failed = false;
        vi.doMock(module, () => { failed = true; throw new Error("offline"); });
        await start(address, width);
        await vi.waitFor(() => { expect(failed).toBe(true); expect(rootText()).toBe(failure); });
        expect(loadingScreen()).toBeNull();
        // It stays, and it is there once.
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(rootText()).toBe(failure);
      });

    /** A module of the app that arrives when the test says so. */
    function held(module: string) {
      let asked = false;
      let arrive = (_module: object) => {};
      vi.doMock(module, () => { asked = true; return new Promise<object>(resolve => { arrive = resolve; }); });
      return {
        /** Until React has asked for it and drawn what it draws meanwhile. */
        wanted: async () => {
          await vi.waitFor(() => expect(asked).toBe(true));
          await new Promise(resolve => setTimeout(resolve, 50));
        },
        arrive: (exports: object) => arrive(exports)
      };
    }
    const drawing = { MainWindow: () => <main className="app-shell">the drawing</main> };

    it("keeps the loading screen until the drawing window is drawn", async () => {
      const app = held("../MainWindow");
      await start();
      await app.wanted();
      expect(rootText()).toBe("");
      expect(loadingScreen()!.hidden).toBe(false);
      app.arrive(drawing);
      await vi.waitFor(() => expect(rootText()).toBe("the drawing"));
      expect(loadingScreen()).toBeNull();
    });

    it("does not take About's line while it downloads for About itself", async () => {
      const about = held("../about/AboutWindow");
      await start("/demo/?window=about", 660);
      await about.wanted();
      expect(document.querySelector('#root > [role="status"]')).not.toBeNull();
      expect(loadingScreen()!.hidden).toBe(false);
      about.arrive({ BrowserAboutWindow: () => <main>about</main> });
      await vi.waitFor(() => expect(rootText()).toBe("about"));
      expect(loadingScreen()).toBeNull();
    });

    it("takes the loading screen away from an error screen that the app draws", async () => {
      vi.doMock("../MainWindow", () => ({ MainWindow: () => <div role="alert">Something went wrong.</div> }));
      await start();
      await vi.waitFor(() => expect(rootText()).toBe("Something went wrong."));
      expect(loadingScreen()).toBeNull();
    });

    it("says so when the app throws while it draws", async () => {
      vi.doMock("../MainWindow", () => ({ MainWindow: () => { throw new Error("broken"); } }));
      // React reports it to `window`, as a browser would; the test runner must not count it as its own.
      const handled = (event: ErrorEvent) => event.preventDefault();
      window.addEventListener("error", handled);
      try {
        await start();
        await vi.waitFor(() => expect(rootText()).toBe(failure));
        expect(loadingScreen()).toBeNull();
      } finally { window.removeEventListener("error", handled); }
    });

    it("starts the app behind the same loading screen after widening, then takes it away", async () => {
      const app = held("../MainWindow");
      await start("/demo/", 700);
      const screen = loadingScreen()!;
      expect(screen.hidden).toBe(true);
      vi.stubGlobal("innerWidth", 1280);
      window.dispatchEvent(new Event("resize"));
      await app.wanted();
      expect(loadingScreen()).toBe(screen);
      expect(screen.hidden).toBe(false);
      app.arrive(drawing);
      await vi.waitFor(() => expect(rootText()).toBe("the drawing"));
      expect(loadingScreen()).toBeNull();
    });

    it("shows it from Vite's event alone, and takes it away if the app is drawn after all", async () => {
      const app = held("../MainWindow");
      await start();
      await app.wanted();
      window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
      expect(rootText()).toBe(failure);
      expect(loadingScreen()).toBeNull();
      app.arrive(drawing);
      await vi.waitFor(() => expect(rootText()).toBe("the drawing"));
    });

    it("marks the page once the app is drawn, and not before, so that an emptied #root can say it stopped", async () => {
      const marked = () => document.documentElement.hasAttribute("data-web-demo-drawn");
      const app = held("../MainWindow");
      await start();
      await app.wanted();
      expect(marked()).toBe(false);
      app.arrive(drawing);
      await vi.waitFor(() => expect(rootText()).toBe("the drawing"));
      expect(marked()).toBe(true);
      // React gives up and empties #root: the style that says "stopped" is the one that now matches.
      document.getElementById("root")!.replaceChildren();
      expect(document.querySelector("html[data-web-demo-drawn] #root:empty")).not.toBeNull();
    });

    it("does not mark the page when the app never arrived", async () => {
      vi.doMock("../MainWindow", () => { throw new Error("offline"); });
      await start();
      await vi.waitFor(() => expect(rootText()).toBe(failure));
      expect(document.documentElement.hasAttribute("data-web-demo-drawn")).toBe(false);
    });

    it("never covers a drawing: a later failure changes nothing, even when the app itself is gone", async () => {
      vi.doMock("../MainWindow", () => ({ MainWindow: () => <main className="app-shell">the drawing</main> }));
      await start();
      await vi.waitFor(() => expect(rootText()).toBe("the drawing"));
      const fail = () => {
        window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
        window.dispatchEvent(new ErrorEvent("error", { message: "the chemistry engine", error: undefined }));
      };
      fail();
      expect(rootText()).toBe("the drawing");
      document.getElementById("root")!.replaceChildren();
      fail();
      expect(rootText()).toBe("");
    });
  });
});

describe("the loading screen", () => {
  const style = demoPage.querySelector("head > style")!.textContent!;
  const screen = demoPage.getElementById("demo-loading")!;

  it("is beside #root, not in it, with the name, the loading words and the late line", () => {
    expect([...demoPage.body.children].map(child => child.id || child.tagName)).toEqual(["NOSCRIPT", "demo-loading", "root", "SCRIPT"]);
    expect(demoPage.getElementById("root")!.childNodes).toHaveLength(0);
    expect(screen.className).toBe("demo-loading");
    expect(screen.querySelector("h1")!.textContent).toBe("ChemDraft");
    expect([...screen.querySelectorAll("p")].map(line => [line.textContent, line.className])).toEqual([[LOADING, ""], [LATE, "web-demo-late"]]);
    expect(screen.querySelector('[role="status"]')!.textContent).toBe(LOADING);
    expect(style).toMatch(/\.demo-loading \{[^}]*position: fixed; inset: 0;/);
    // `display: flex` would otherwise beat the `hidden` attribute, which main.tsx sets under the small-window page.
    expect(style).toContain(".demo-loading[hidden] { display: none; }");
  });

  it("shows the late line after 20 seconds by style alone, so it works when no script arrives", () => {
    expect(style).toContain(".demo-loading .web-demo-late { animation: demo-late 1ms 20s both; }");
    expect(style).toContain("@keyframes demo-late { from { visibility: hidden; } to { visibility: visible; } }");
  });

  it("follows the system's dark appearance", () => {
    const dark = /@media \(prefers-color-scheme: dark\) \{(.*)\}$/m.exec(style)?.[1];
    for (const selector of [".demo-loading ", ".demo-loading-bar ", ".demo-loading-bar::after "]) {
      expect(dark, selector).toContain(`${selector}{ background: #`);
    }
    expect(dark).toMatch(/\.demo-loading \{ background: #[0-9a-f]{6}; color: #[0-9a-f]{6}; \}/);
  });

  it("holds the bar still for a visitor who asks for less motion, and moves nothing else", () => {
    expect(style).toContain("@media (prefers-reduced-motion: reduce) { .demo-loading-bar::after { animation: none; } }");
    // After the rule that moves it, which has the same specificity.
    expect(style.indexOf("prefers-reduced-motion")).toBeGreaterThan(style.indexOf("animation: demo-loading-move"));
    expect(style.match(/animation: (?!none)[a-z-]+/g)).toEqual(["animation: demo-loading-move", "animation: demo-late"]);
  });

  it("claims no percentage", () => {
    expect(screen.textContent).not.toMatch(/%|percent/i);
    expect(screen.querySelector('progress, meter, [role="progressbar"], [role="meter"], [aria-valuenow]')).toBeNull();
    // The bar goes back and forth for as long as it is there: it never fills.
    expect(style).toContain("animation: demo-loading-move 1.4s ease-in-out infinite alternate;");
  });

  it("hides the bar and the icon from screen readers", () => {
    expect(screen.querySelector(".demo-loading-bar")!.getAttribute("aria-hidden")).toBe("true");
    expect(screen.querySelector(".demo-loading-bar")!.textContent).toBe("");
    // An image with an empty alternative text is decoration.
    expect(screen.querySelector("img")!.getAttribute("alt")).toBe("");
  });

  it("has one copy of its words, in demo.html", () => {
    const entry = readFileSync("apps/desktop/src/webDemo/main.tsx", "utf8");
    for (const words of [LOADING, LATE]) {
      expect(demoHtml.split(words)).toHaveLength(2);
      expect(entry).not.toContain(words);
      expect(demoCss).not.toContain(words);
    }
  });
});

describe("an emptied #root", () => {
  it("says the app stopped once it was drawn, and nothing before that, when the loading screen covers it", () => {
    expect(demoCss).toMatch(/\nhtml\[data-web-demo-drawn\] #root:empty::before \{\n {2}content: "ChemDraft stopped working\. Reload this page\.";\n/);
    const rules = demoCss.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules.split("\n").filter(line => line.includes("#root"))).toEqual(["html[data-web-demo-drawn] #root:empty::before {"]);
  });
});

describe("demo.html", () => {
  const html = demoHtml;
  const page = demoPage;

  it("holds no inline script and loads only the demo entry", () => {
    const scripts = [...page.querySelectorAll("script")];
    expect(scripts.map(script => [script.getAttribute("src"), script.textContent])).toEqual([["/src/webDemo/main.tsx", ""]]);
    expect(html).not.toMatch(/\son[a-z]+=|javascript:/i);
    // The loading screen's style, which must not wait for a file, and the one that takes the screen away without script.
    expect([...page.querySelectorAll("style")].map(style => style.parentElement!.tagName)).toEqual(["HEAD", "NOSCRIPT"]);
    expect(html.match(/<style/gi)).toHaveLength(2);
    expect(page.querySelector("noscript > style")!.textContent).toBe(".demo-loading { display: none; }");
  });

  it("tells visitors and search engines what it is", () => {
    const meta = (key: string) => page.querySelector(`meta[name="${key}"], meta[property="${key}"]`)?.getAttribute("content");
    expect(page.documentElement.lang).toBe("en");
    expect(page.title).toBe("ChemDraft in your browser: draw chemical structures online");
    expect(meta("description")).toMatch(/^[^.]+\.$/);
    expect(page.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe("https://chemdraft.ai/demo/");
    expect(meta("og:title")).toBe(page.title);
    expect(meta("og:description")).toBe(meta("description"));
    expect(meta("og:url")).toBe("https://chemdraft.ai/demo/");
    expect(meta("og:image")).toBe("https://chemdraft.ai/assets/workspace-reaction-scheme.webp");
    expect(page.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe("/demo/chemdraft-icon.png");
    expect(page.querySelector("noscript")?.innerHTML).toContain('<a href="/">');
  });
});

describe("the demo bar's Undo and Redo", () => {
  const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15";
  const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
  const EDGE = `${CHROME} Edg/140.0.0.0`;
  /** The document window sends its state: a throwaway window that is mounted for it and then unmounted. */
  const history = async (canUndo: boolean, canRedo: boolean) => {
    const Sender = () => { useWebDemoHost(hostWith({ canUndo, canRedo })); return null; };
    const holder = document.createElement("div");
    const sender = createRoot(holder);
    await act(async () => sender.render(<Sender />));
    await act(async () => sender.unmount());
  };
  type Doc = { pages: { objects: unknown[] }[] };
  function hostWith(overrides: Partial<WebDemoHost<Doc>>): WebDemoHost<Doc> {
    const current: Doc = { pages: [{ objects: [] }] };
    return {
      activeDocumentTabId: "one", document: current, fileState: { dirty: false }, textOpen: false, canUndo: false, canRedo: false,
      documentTabsRef: { current: [{ id: "one" }] }, activeDocumentTabIdRef: { current: "one" }, fileStateRef: { current: { dirty: false } },
      parkedTab: () => undefined, savedDocumentsRef: { current: new Map() }, savedOnceTabsRef: { current: new Set() },
      interactionSessions: { quitUnsavedBaselineDocument: () => undefined }, documentForFlush: () => current,
      contentUnchanged: () => true, openPanelIds: [], setToolbarPositions: vi.fn(), ...overrides
    };
  }
  const buttons = (host: HTMLElement) => ({
    undo: host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!,
    redo: host.querySelector<HTMLButtonElement>('button[aria-label="Redo"]')!
  });
  const off = (button: HTMLButtonElement) => button.getAttribute("aria-disabled") === "true";

  it.each([
    ["a Mac in Safari", { mac: true, safari: true }, "Undo (Ctrl+Z)", "Redo (Shift+Ctrl+Z)"],
    ["a Mac in another browser", { mac: true, safari: false }, "Undo (\u2318Z)", "Redo (\u21e7\u2318Z)"],
    ["Windows or Linux", { mac: false, safari: false }, "Undo (Ctrl+Z)", "Redo (Ctrl+Y)"],
    ["Windows or Linux in Safari-like agents", { mac: false, safari: true }, "Undo (Ctrl+Z)", "Redo (Ctrl+Y)"]
  ])("words the tooltips for %s", (_name, host, undo, redo) => {
    expect(webDemoUndoTitles(host)).toEqual({ undo, redo });
  });

  it("does not take an iPad, which reports a Mac with a Safari agent, for Safari on a Mac", () => {
    expect(detectUndoKeyHost("macos", { userAgent: SAFARI, maxTouchPoints: 5 })).toEqual({ mac: true, safari: false });
    expect(detectUndoKeyHost("macos", { userAgent: SAFARI, maxTouchPoints: 0 })).toEqual({ mac: true, safari: true });
    expect(detectUndoKeyHost("windows", { userAgent: SAFARI, maxTouchPoints: 0 })).toMatchObject({ mac: false });
  });

  it("draws Redo as the mirror of Undo without a transform on the outer svg", async () => {
    const host = await mount(<DemoBar version="1.2.6" />);
    const { undo, redo } = buttons(host);
    const undoSvg = undo.querySelector<SVGSVGElement>("svg")!;
    const redoSvg = redo.querySelector<SVGSVGElement>("svg")!;
    // Safari ignores a transform on an outer svg, so only an inner group may carry the mirror.
    expect(undoSvg.hasAttribute("transform")).toBe(false);
    expect(redoSvg.hasAttribute("transform")).toBe(false);
    expect(undoSvg.innerHTML).not.toBe(redoSvg.innerHTML);
    expect(undoSvg.querySelector("g")?.getAttribute("transform")).toBeNull();
    expect(redoSvg.querySelector("g")?.getAttribute("transform")).toBe("translate(14 0) scale(-1 1)");
  });

  describe("their place", () => {
    const group = (host: HTMLElement) => host.querySelector<HTMLElement>(".web-demo-history-group")!;
    let right = 300;
    const addMenuBar = () => {
      const bar = document.createElement("header");
      bar.className = "menu-bar";
      bar.innerHTML = '<nav><div class="menu-section"><button class="menu-section-button">File</button></div>' +
        '<div class="menu-section"><button class="menu-section-button">Help</button></div></nav>';
      document.body.append(bar);
      const title = bar.querySelector<HTMLElement>(".menu-section:last-of-type .menu-section-button")!;
      title.getBoundingClientRect = () => ({ left: right - 40, right, top: 0, bottom: 27, width: 40, height: 27, x: right - 40, y: 0, toJSON: () => ({}) });
      return bar;
    };
    afterEach(() => { document.querySelector(".menu-bar")?.remove(); vi.unstubAllGlobals(); right = 300; });

    it("is hidden while there is no menu bar, then follows the last title", async () => {
      const host = await mount(<DemoBar version="1.2.6" />);
      expect(group(host).style.visibility).toBe("hidden");
      expect(group(host).style.left).toBe("");
      await act(async () => { addMenuBar(); await Promise.resolve(); });
      expect(group(host).style.visibility).toBe("");
      expect(group(host).style.left).toBe("308px");
    });

    it("is measured at once when the menu bar is already there, and again when the window or a title changes", async () => {
      const callbacks: (() => void)[] = [];
      vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { callbacks.push(callback); } observe() {} disconnect() {} });
      addMenuBar();
      const host = await mount(<DemoBar version="1.2.6" />);
      expect(group(host).style.left).toBe("308px");
      right = 420;
      await act(async () => { callbacks.forEach((callback) => callback()); });
      expect(group(host).style.left).toBe("428px");
      right = 500;
      await act(async () => { window.dispatchEvent(new Event("resize")); });
      expect(group(host).style.left).toBe("508px");
    });
  });

  it("uses that one function for the tooltips and the menu", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(SAFARI);
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 });
    try {
      await history(true, true);
      const host = await mount(<DemoBar version="1.2.6" />);
      expect(buttons(host).undo.title).toBe("Undo (\u2318Z)");
      expect(webDemoMenuSections(sections())).toEqual(sections());
    } finally { delete (navigator as { maxTouchPoints?: number }).maxTouchPoints; }
  });
  const sections = (): AppMenuSection[] => [{
    id: "edit", label: "Edit",
    items: [{ kind: "command", id: "edit.undo", commandId: "edit.undo", label: "Undo", shortcut: "\u2318Z", enabled: true }]
  }];
  it("tells Safari from the other browsers by the user agent", () => {
    expect(isSafariUserAgent(SAFARI)).toBe(true);
    expect(isSafariUserAgent(CHROME)).toBe(false);
    expect(isSafariUserAgent(EDGE)).toBe(false);
    expect(isSafariUserAgent(`${CHROME} Chromium/140`)).toBe(false);
    expect(isSafariUserAgent("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0")).toBe(false);
  });

  it.each([
    ["MacIntel", SAFARI, "Undo (Ctrl+Z)", "Redo (Shift+Ctrl+Z)"],
    ["MacIntel", CHROME, "Undo (\u2318Z)", "Redo (\u21e7\u2318Z)"],
    ["Win32", EDGE, "Undo (Ctrl+Z)", "Redo (Ctrl+Y)"]
  ])("shows the tooltips on the buttons (%s, %s)", async (platform, agent, undo, redo) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
    const host = await mount(<DemoBar version="1.2.6" />);
    expect([buttons(host).undo.title, buttons(host).redo.title]).toEqual([undo, redo]);
  });

  it("puts the buttons in their own group, apart from the version text and the download link, drawn without text, and unavailable until there is something to do", async () => {
    await history(false, false);
    const host = await mount(<DemoBar version="1.2.6" />);
    const row = host.querySelector(".web-demo-menu-row")!;
    expect([...host.querySelector(".web-demo-history-group")!.children]).toEqual([buttons(host).undo, buttons(host).redo]);
    expect([...row.children].map((child) => child.className)).toEqual(["web-demo-version", "web-demo-download"]);
    for (const button of Object.values(buttons(host))) {
      expect(button.querySelector("svg")).not.toBeNull();
      expect([off(button), button.disabled]).toEqual([true, false]);
    }
  });

  it("follows the state the app sends, and a bar that mounts late gets the first state", async () => {
    await history(true, false);
    const host = await mount(<DemoBar version="1.2.6" />);
    expect([off(buttons(host).undo), off(buttons(host).redo)]).toEqual([false, true]);
    await history(false, true);
    expect([off(buttons(host).undo), off(buttons(host).redo)]).toEqual([true, false]);
  });

  it("keeps both on while a text field or text box is open", async () => {
    await history(false, false);
    const host = await mount(<DemoBar version="1.2.6" />);
    const Open = () => { useWebDemoHost(hostWith({ textOpen: true })); return null; };
    await mount(<Open />);
    expect([off(buttons(host).undo), off(buttons(host).redo)]).toEqual([false, false]);
  });

  it("runs the app's Undo or Redo once per click and keeps the focus where it was", async () => {
    await history(true, true);
    const host = await mount(<DemoBar version="1.2.6" />);
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    const sent: unknown[] = [];
    const listen = (event: Event) => sent.push((event as CustomEvent<{ commandId: string }>).detail.commandId);
    window.addEventListener(WEB_DEMO_COMMAND_EVENT, listen);
    try {
      for (const button of [buttons(host).undo, buttons(host).redo]) {
        const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
        const pointer = new Event("pointerdown", { bubbles: true, cancelable: true });
        await act(async () => { button.dispatchEvent(pointer); button.dispatchEvent(down); button.click(); });
        expect([pointer.defaultPrevented, down.defaultPrevented]).toEqual([true, true]);
      }
      expect(sent).toEqual(["edit.undo", "edit.redo"]);
      expect(document.activeElement).toBe(field);
    } finally { window.removeEventListener(WEB_DEMO_COMMAND_EVENT, listen); field.remove(); }
  });

  it("is on while any text field has the focus, and follows the focus out of it", async () => {
    await history(false, false);
    const host = await mount(<DemoBar version="1.2.6" />);
    const field = document.createElement("input");
    const box = document.createElement("input");
    box.type = "checkbox";
    document.body.append(field, box);
    try {
      await act(async () => { field.focus(); });
      expect([off(buttons(host).undo), off(buttons(host).redo)]).toEqual([false, false]);
      // The element that gets the focus next decides, not the one that is leaving.
      await act(async () => { box.focus(); });
      expect([off(buttons(host).undo), off(buttons(host).redo)]).toEqual([true, true]);
      await act(async () => { field.focus(); });
      await act(async () => { field.blur(); });
      expect([off(buttons(host).undo), off(buttons(host).redo)]).toEqual([true, true]);
    } finally { field.remove(); box.remove(); }
  });

  it("keeps the focus on a button that becomes unavailable, and still runs nothing", async () => {
    await history(true, false);
    const host = await mount(<DemoBar version="1.2.6" />);
    const { undo } = buttons(host);
    await act(async () => { undo.focus(); });
    expect(document.activeElement).toBe(undo);
    await history(false, false);
    expect(off(undo)).toBe(true);
    expect(document.activeElement).toBe(undo);
    expect(demoCss).toMatch(/\.web-demo-history\[aria-disabled="true"\] \{[^}]*cursor: default/);
    expect(demoCss).toContain(':hover:not([aria-disabled="true"])');
  });

  it("does not click when unavailable", async () => {
    await history(false, false);
    const host = await mount(<DemoBar version="1.2.6" />);
    const sent = vi.fn();
    window.addEventListener(WEB_DEMO_COMMAND_EVENT, sent);
    try { await act(async () => { buttons(host).undo.click(); buttons(host).redo.click(); }); } finally { window.removeEventListener(WEB_DEMO_COMMAND_EVENT, sent); }
    expect(sent).not.toHaveBeenCalled();
  });

  it("has a visible focus ring and a place in the narrow row", () => {
    expect(demoCss).toMatch(/\.web-demo-history:focus-visible \{[^}]*outline: 2px solid/);
    expect(demoCss).toContain("@media (max-width: 1023px)");
    expect(WEB_DEMO_HISTORY_EVENT).toBe("chemdraft-web-demo-history");
  });
});

describe("the demo bar", () => {
  it("names the build, links to the app in a new tab, and drops the hint for good at the first object", async () => {
    const host = await mount(<DemoBar version="1.2.6" />);
    expect(host.textContent).toContain("Browser demo · ChemDraft 1.2.6 preview");
    expect(host.textContent).toContain("Your drawings stay on your computer.");
    const link = host.querySelector("a")!;
    expect([link.textContent, link.getAttribute("href"), link.target, link.rel]).toEqual(["Download the app", "/", "_blank", "noopener"]);
    const hint = "Paste a SMILES such as CCO, or pick a ring and click the page.";
    expect(host.textContent).toContain(hint);
    await act(async () => { window.dispatchEvent(new CustomEvent(WEB_DEMO_FIRST_OBJECT_EVENT)); });
    expect(host.textContent).not.toContain(hint);
    expect(host.textContent).toContain("Your drawings stay on your computer.");
  });

  it("scales the Main toolbar to the window and divides its position by the same number", () => {
    expect(mainToolbarZoom(1440)).toBe(1);
    expect(mainToolbarZoom(1344)).toBe(1);
    expect(mainToolbarZoom(1280)).toBeCloseTo(1256 / 1320);
    expect(mainToolbarZoom(1024)).toBeCloseTo(1000 / 1320);
    expect(mainToolbarZoom(0)).toBeGreaterThan(0);
    vi.stubGlobal("innerWidth", 1024);
    const stop = keepMainToolbarInWindow();
    const zoom = () => Number(document.documentElement.style.getPropertyValue("--web-demo-toolbar-zoom"));
    expect(zoom()).toBeCloseTo(1000 / 1320);
    vi.stubGlobal("innerWidth", 1600);
    window.dispatchEvent(new Event("resize"));
    expect(zoom()).toBe(1);
    stop();
    const rule = demoCss.slice(demoCss.indexOf('.app-shell .web-floating-palette[data-toolset-id="core.main"]'));
    expect(rule).toContain("zoom: var(--web-demo-toolbar-zoom, 1);");
    expect(rule).toContain("left: calc(var(--palette-x) / var(--web-demo-toolbar-zoom, 1));");
    expect(rule).toContain("top: calc(var(--palette-y) / var(--web-demo-toolbar-zoom, 1));");
  });

  it("pulls every toolbar back inside, and changes nothing when all are inside", () => {
    const positions = { "core.main": { x: 1000, y: 104 }, "core.art": { x: 300, y: 900 }, "core.text": { x: 40, y: 200 } };
    expect(toolbarPositionsInWindow(positions, 2400, 1100)).toBe(positions);
    const pulled = toolbarPositionsInWindow(positions, 900, 600);
    expect(pulled).toEqual({ "core.main": { x: 24, y: 104 }, "core.art": { x: 300, y: 480 }, "core.text": { x: 40, y: 200 } });
    expect(toolbarPositionsInWindow(pulled, 900, 600)).toBe(pulled);
    expect(positions["core.main"].x).toBe(1000);
  });

  it("pulls the Main toolbar back until all of it is inside, but no further left than 8, and leaves the others their limit", () => {
    // Its scaled width is the zoom times 1320: the window less 24 below 1344 pixels, and 1320 above.
    for (const [width, mostLeft] of [[900, 24], [1280, 24], [1343, 24], [1344, 24], [1500, 180], [2400, 1080]] as const) {
      const { "core.main": main, "core.art": art } = toolbarPositionsInWindow({ "core.main": { x: 5000, y: 104 }, "core.art": { x: 5000, y: 104 } }, width, 900);
      expect(main!.x, `Main in ${width}`).toBe(mostLeft);
      expect(main!.x + mainToolbarZoom(width) * 1320, `right edge in ${width}`).toBeLessThanOrEqual(width + 1e-6);
      expect(art!.x, `Art in ${width}`).toBe(width - 112);
    }
    // One that is inside stays where it is, and one that is out of the window goes no further left than 8.
    const inside = { "core.main": { x: 100, y: 104 } };
    expect(toolbarPositionsInWindow(inside, 1500, 900)).toBe(inside);
    expect(toolbarPositionsInWindow({ "core.main": { x: 400, y: 104 } }, 100, 900)["core.main"]!.x).toBe(8);
  });

  it("pulls a panel back until all of it is inside, by its measured width, but no further left than 8", () => {
    const inspector = "core.molecularInspector";
    const opened = { [inspector]: { x: 232, y: 200 } };
    // 830 wide in a window 1024 wide (the Inspector is about that wide): its right edge was at 1062.
    expect(toolbarPositionsInWindow(opened, 1024, 700, { [inspector]: 830 })[inspector]).toEqual({ x: 194, y: 200 });
    // Without a width it has the drag's limits only (112 px of it inside), which is why its close button was outside.
    expect(toolbarPositionsInWindow(opened, 1024, 700)).toBe(opened);
    // All of it inside already: the same object. A fraction of a pixel never leaves the right edge outside.
    expect(toolbarPositionsInWindow(opened, 1100, 700, { [inspector]: 830 })).toBe(opened);
    expect(toolbarPositionsInWindow(opened, 1024, 700, { [inspector]: 830.4 })[inspector]!.x).toBe(193);
    // Wider than the window: no further left than 8. Narrower than the drag's margin: the drag's limit holds.
    expect(toolbarPositionsInWindow(opened, 900, 700, { [inspector]: 2000 })[inspector]!.x).toBe(8);
    expect(toolbarPositionsInWindow({ "core.art": { x: 5000, y: 200 } }, 1024, 700, { "core.art": 60 })["core.art"]!.x).toBe(1024 - 112);
    // Main keeps its own rule, whatever width it is given.
    expect(toolbarPositionsInWindow({ "core.main": { x: 5000, y: 104 } }, 1500, 900, { "core.main": 50 })["core.main"]!.x).toBe(180);
  });

  it("moves only the panels it has a width for when a panel opens, and leaves the others where a drag left them", () => {
    const inspector = "core.molecularInspector";
    const positions = { "core.main": { x: 1000, y: 104 }, "core.art": { x: 1000, y: 150 }, [inspector]: { x: 232, y: 200 } };
    const pulled = openedPanelPositionsInWindow(positions, 1024, 700, { [inspector]: 830 });
    expect(pulled).toEqual({ ...positions, [inspector]: { x: 194, y: 200 } });
    expect(pulled["core.main"]).toBe(positions["core.main"]);
    expect(pulled["core.art"]).toBe(positions["core.art"]);
    expect(openedPanelPositionsInWindow(positions, 1500, 700, { [inspector]: 830 })).toBe(positions);
    expect(openedPanelPositionsInWindow(positions, 1024, 700, {})).toBe(positions);
  });

  it("reads the width of each panel on the page, without Main, without panels it was not asked for, and without one that has none yet", () => {
    const widths: Record<string, number> = { "core.main": 1320, "core.molecularInspector": 830, "core.art": 60, "core.text": 0 };
    const page = document.createElement("div");
    for (const [id, width] of Object.entries(widths)) {
      const panel = document.createElement("section");
      panel.dataset.floatingPalette = "web-preview";
      panel.dataset.toolsetId = id;
      panel.getBoundingClientRect = () => ({ width } as DOMRect);
      page.append(panel);
    }
    const other = document.createElement("section");
    other.dataset.toolsetId = "core.structure";
    other.getBoundingClientRect = () => ({ width: 99 } as DOMRect);
    page.append(other);
    expect(measuredPanelWidths(page)).toEqual({ "core.molecularInspector": 830, "core.art": 60 });
    expect(measuredPanelWidths(page, new Set(["core.molecularInspector", "core.main", "core.text"]))).toEqual({ "core.molecularInspector": 830 });
  });
});

describe("a panel that opens in the demo window, and a window that is resized", () => {
  const INSPECTOR = "core.molecularInspector";
  const start: ToolbarPositions = {
    "core.main": { x: 8, y: 104 }, [INSPECTOR]: { x: 232, y: 200 }, "core.art": { x: 300, y: 150 }, "core.text": { x: 100, y: 150 }
  };
  type Doc = { pages: { objects: unknown[] }[] };
  const drawing: Doc = { pages: [{ objects: [] }] };
  let move: (update: (current: ToolbarPositions) => ToolbarPositions) => void;

  /** What the app does: it draws each open panel at its place, and the host hook may move it. */
  function Panels({ open }: { open: readonly string[] }) {
    const [placed, setPlaced] = useState(start);
    move = setPlaced;
    useWebDemoHost<Doc>({
      activeDocumentTabId: "one", document: drawing, fileState: { dirty: false }, textOpen: false, canUndo: false, canRedo: false,
      documentTabsRef: { current: [{ id: "one" }] }, activeDocumentTabIdRef: { current: "one" }, fileStateRef: { current: { dirty: false } },
      parkedTab: () => undefined, savedDocumentsRef: { current: new Map() }, savedOnceTabsRef: { current: new Set() }, interactionSessions: { quitUnsavedBaselineDocument: () => undefined },
      documentForFlush: () => drawing, contentUnchanged: () => true, openPanelIds: open, setToolbarPositions: setPlaced
    });
    return <>{open.map(id => (
      <section key={id} data-floating-palette="web-preview" data-toolset-id={id} style={{ "--palette-x": `${placed[id]!.x}px` } as CSSProperties} />
    ))}</>;
  }
  const show = async (open: readonly string[]) => {
    const { root } = mounted.at(-1)!;
    await act(async () => root.render(<Panels open={open} />));
  };
  const placeOf = (host: HTMLElement, id: string) => host.querySelector<HTMLElement>(`[data-toolset-id="${id}"]`)!.style.getPropertyValue("--palette-x");
  const resizeTo = async (width: number) => {
    vi.stubGlobal("innerWidth", width);
    await act(async () => { window.dispatchEvent(new Event("resize")); });
  };

  beforeEach(() => {
    // jsdom lays nothing out: the Inspector is 830 wide, Main 1320, every other panel 60.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const width = this.dataset.toolsetId === INSPECTOR ? 830 : this.dataset.toolsetId === "core.main" ? 1320 : this.dataset.toolsetId ? 60 : 0;
      return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: width ? 40 : 0, width, height: width ? 40 : 0, toJSON: () => ({}) } as DOMRect;
    });
    vi.stubGlobal("innerWidth", 1024);
    vi.stubGlobal("innerHeight", 700);
  });

  it("comes in until all of it is inside when it opens, and not the panels that were open already, wherever a drag left them", async () => {
    const host = await mount(<Panels open={["core.main"]} />);
    expect(placeOf(host, "core.main")).toBe("8px");
    await show(["core.main", "core.art"]);
    expect(placeOf(host, "core.art")).toBe("300px");
    // The Inspector opens: 232 + 830 is outside a window 1024 wide.
    await show(["core.main", "core.art", INSPECTOR]);
    expect(placeOf(host, INSPECTOR)).toBe("194px");
    // A drag may leave it further right (it keeps 112 px inside). Another panel opening does not move it.
    await act(async () => { move(current => ({ ...current, [INSPECTOR]: { x: 600, y: 200 } })); });
    expect(placeOf(host, INSPECTOR)).toBe("600px");
    await show(["core.main", "core.art", INSPECTOR, "core.text"]);
    expect(placeOf(host, INSPECTOR)).toBe("600px");
    // A resize brings every panel in, by what the page shows of it now.
    await resizeTo(1000);
    expect(placeOf(host, INSPECTOR)).toBe("170px");
    expect(placeOf(host, "core.art")).toBe("300px");
  });

  it("comes in before the browser can paint: the first sight of the new panel already has its place", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mounted.push({ root, host });
    const seen: string[] = [];
    const watcher = new MutationObserver(() => {
      const panel = host.querySelector<HTMLElement>(`[data-toolset-id="${INSPECTOR}"]`);
      if (panel) seen.push(panel.style.getPropertyValue("--palette-x"));
    });
    watcher.observe(host, { childList: true, subtree: true, attributes: true });
    // Outside act, so that React works as it does in a page: a layout effect is part of the commit, a passive one comes later.
    const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    environment.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      root.render(<Panels open={["core.main", INSPECTOR]} />);
      await new Promise(resolve => setTimeout(resolve, 100));
    } finally {
      environment.IS_REACT_ACT_ENVIRONMENT = true;
      watcher.disconnect();
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toBe("194px");
  });
});

describe("the panel title bar and its close button", () => {
  it("is only the name without a way to close, and a real button with one", async () => {
    const alone = await mount(<DemoPaletteTitle label="Main" />);
    expect([...alone.children].map(child => child.className)).toEqual(["palette-title-label"]);
    expect(alone.textContent).toBe("Main");

    const onClose = vi.fn();
    const host = await mount(<DemoPaletteTitle label="Molecular Inspector" onClose={onClose} />);
    const button = host.querySelector("button")!;
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect([button.type, button.getAttribute("aria-label"), button.textContent, button.tabIndex]).toEqual(["button", "Close Molecular Inspector", "", 0]);
    expect(host.lastElementChild).toBe(button);
    button.focus();
    expect(document.activeElement).toBe(button);
    await act(async () => button.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps a press on the button from reaching the title bar, which starts the drag", async () => {
    const dragStarted = vi.fn();
    const host = await mount(<div onPointerDown={dragStarted}><DemoPaletteTitle label="Style" onClose={() => undefined} /></div>);
    await act(async () => { host.querySelector("button")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true })); });
    expect(dragStarted).not.toHaveBeenCalled();
    await act(async () => { host.querySelector(".palette-title-label")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true })); });
    expect(dragStarted).toHaveBeenCalledTimes(1);
  });

  it("gives a title that a narrow toolbar cuts in full on hover, as the normal build does", async () => {
    const host = await mount(<DemoPaletteTitle label="Molecular Inspector" />);
    expect(host.querySelector<HTMLElement>(".palette-title-label")!.title).toBe("Molecular Inspector");
  });

  it("ends the tall panels above the status line", () => {
    const panels = '.app-shell .web-floating-palette:not([data-toolset-id="core.main"])';
    const tall = ":has(.tool-palette:is(:not(.horizontal), .molecular-inspector-palette, .molecule-inspector-palette))";
    expect(demoCss).toContain(`${panels}${tall} { max-height: calc(100vh - var(--palette-y) - 28px); }`);
    expect(demoCss.match(/var\(--palette-y\) - 28px/g)).toHaveLength(1);
    expect(demoCss).toContain(`${panels} .tool-palette.floating:not(.horizontal) { max-height: calc(100vh - var(--palette-y) - 58px); }`);
  });

  it("keeps Art, Text and Rings whole above the status line without matching the other panels", () => {
    const selector = '.app-shell .web-floating-palette:not([data-toolset-id="core.main"]):has(> .tool-palette:is(.art-style-palette, .text-style-palette, .ring-inspector-palette))';
    expect(demoCss).toContain(`${selector} { max-height: none; translate: 0 max(44px - var(--palette-y), min(0px, 100vh - var(--palette-y) - 100% - 28px)); }`);

    const shell = document.createElement("div");
    shell.className = "app-shell";
    const frame = document.createElement("div");
    frame.className = "web-floating-palette";
    const palette = document.createElement("div");
    shell.append(frame);
    frame.append(palette);

    for (const className of ["art-style-palette", "text-style-palette", "ring-inspector-palette"]) {
      palette.className = `tool-palette ${className}`;
      expect(frame.matches(selector), className).toBe(true);
    }
    for (const className of ["molecular-inspector-palette", "molecule-inspector-palette"]) {
      palette.className = `tool-palette ${className}`;
      expect(frame.matches(selector), className).toBe(false);
    }
    palette.className = "tool-palette art-style-palette";
    frame.dataset.toolsetId = "core.main";
    expect(frame.matches(selector)).toBe(false);
    shell.remove();
  });

  it("has a hover style and a keyboard focus style", () => {
    for (const state of ["hover", "focus-visible"]) {
      expect(demoCss, state).toMatch(new RegExp(`\\.web-demo-palette-close:${state} \\{[^}]*(?:background|outline): `));
    }
  });

  it("has the frame rules: the other panels' height, and the Inspector's rows", () => {
    for (const rule of [
      '.app-shell .web-floating-palette:not([data-toolset-id="core.main"]) { grid-template-rows: auto minmax(0, 1fr); }',
      ".app-shell .web-floating-palette .molecular-inspector-pane { max-height: 100%; }",
      ".app-shell .web-floating-palette .molecule-inspector-palette, .app-shell .web-floating-palette .molecule-inspector-controls, .app-shell .web-floating-palette .molecule-inspector-tab-panel { grid-template-rows: minmax(0, 1fr); }",
      ".app-shell .web-floating-palette .molecule-inspector-controls, .app-shell .web-floating-palette .molecule-inspector-panel-body { height: 100%; max-height: 100%; }"
    ]) expect(demoCss).toContain(rule);
  });
});

describe("the reload keys", () => {
  it.each(["windows", "linux"] as const)("belong to the browser in the demo and are guarded in the ordinary build, on %s", platform => {
    const prevented = () => [{ key: "F5" }, { key: "r", ctrlKey: true }].map(init => {
      const stop = installBrowserReloadGuard(platform);
      const event = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      stop();
      return event.defaultPrevented;
    });
    expect(prevented()).toEqual([false, false]);
    demo.on = false;
    expect(prevented()).toEqual([true, true]);
  });
});

describe("test surfaces no address or stored setting can open", () => {
  const addresses = [
    "/?agentBridge=1", "/?chemdraftAgentBridge=1", "/?agent=1", "/?chemdraft-agent=1", "/?artQa=1", "/?chemdraftArtQa=1",
    "/?artStyleQa=1", "/?chemdraftArtStyleQa=1", "/?agentBridge=1#openDocumentText=hello&displayName=x",
    `/?chemdraftAgentBridge=1#openDocumentBase64=${btoa("hello")}`
  ];
  const storeEveryFlag = () => {
    for (const key of ["chemdraft.agentBridge", "chemdraft.artTransformQa", "chemdraft.artStyleQa"]) localStorage.setItem(key, "enabled");
  };
  const open = async () => ({
    bridge: shouldEnableAgentBridge(), permission: (await resolveAgentBridgePermission()).enabled,
    requested: agentBridgeRequestedFromLocation(window.location.search, localStorage.getItem("chemdraft.agentBridge"))?.enabled ?? false,
    payload: agentBridgeDocumentPayloadFromHash() !== undefined,
    transformQa: shouldEnableArtTransformQaLayer(), styleQa: shouldEnableArtStyleQaLayer(),
    perf: perfProbeRequestedFromWindow() || probeRequested(false, false, window.location.search, "enabled") || probeRequested(true, true, "")
  });
  const closed = { bridge: false, permission: false, requested: false, payload: false, transformQa: false, styleQa: false, perf: false };

  it.each(addresses)("%s, with every stored flag set", async address => {
    window.history.replaceState(null, "", address);
    storeEveryFlag();
    expect(await open()).toEqual(closed);
  });

  it("stays closed when the page looks like the desktop app", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    vi.stubGlobal("__CHEMDRAFT_PERF_ALLOWED__", true);
    expect(await open()).toEqual(closed);
  });

  it("opens as before in the ordinary build", async () => {
    demo.on = false;
    window.history.replaceState(null, "", "/?agentBridge=1&artStyleQa=1#openDocumentText=hello");
    expect(await open()).toEqual({ bridge: true, permission: true, requested: true, payload: true, transformQa: true, styleQa: true, perf: true });
    window.history.replaceState(null, "", "/");
    expect(await open()).toMatchObject({ bridge: false, permission: false, payload: false, transformQa: false, styleQa: false });
  });
});

describe("the export window", () => {
  async function form() {
    vi.resetModules();
    const { ExportForm } = await import("../dialogs/ExportForm");
    return mount(<ExportForm state={createDefaultExportDialogState(createPhase4Document())} onChange={vi.fn()} onCancel={vi.fn()}
      onChooseDestination={vi.fn()} onSubmit={vi.fn()} />);
  }
  const formats = (host: HTMLElement) => [...host.querySelectorAll<HTMLOptionElement>("#chemdraft-export-format option")];

  it("offers only what a browser can write, points to Copy As for a PNG, and has no Where row", async () => {
    const host = await form();
    const values = formats(host).map(option => option.value);
    expect(values).toEqual(expect.arrayContaining(["svg", "pdf", "cdxml"]));
    for (const raster of ["png", "jpeg", "bmp", "gif", "tiff"]) expect(values).not.toContain(raster);
    expect(formats(host).some(option => option.disabled)).toBe(false);
    expect(host.textContent).not.toContain("desktop only");
    expect(host.textContent!.split(WEB_DEMO_EXPORT_PNG_HINT)).toHaveLength(2);
    expect(host.textContent).not.toContain("Where");
    expect(host.querySelector("#chemdraft-export-destination")).toBeNull();
    expect([...host.querySelectorAll("button")].map(button => button.textContent)).not.toContain("Choose...");
  });

  it("is unchanged in the ordinary build", async () => {
    demo.on = false;
    const host = await form();
    expect(formats(host).find(option => option.value === "png")).toMatchObject({ disabled: true });
    expect(host.textContent).toContain("(desktop only)");
    expect(host.textContent).toContain("Where");
    expect(host.querySelector("#chemdraft-export-destination")).not.toBeNull();
    expect(host.textContent).not.toContain(WEB_DEMO_EXPORT_PNG_HINT);
  });
});

describe("About, reports and the tour", () => {
  it("shows the demo's own version text in About, whatever the address says, and keeps the credits", async () => {
    vi.stubGlobal("__ABOUT_PROVENANCE__", { components: [], licenseTexts: {} });
    window.history.replaceState(null, "", "/demo/?window=about&buildStamp=10.01.10.10-someone");
    const host = await mount(<BrowserAboutWindow />);
    const stamp = `ChemDraft ${packageInfo.version} preview · browser demo`;
    expect(host.querySelector(".about-version")?.textContent).toBe(stamp);
    expect(host.textContent).not.toContain("someone");
    for (const kept of ["Contributors", "Open-source components and provenance", "Read the license"]) expect(host.textContent).toContain(kept);
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await act(async () => { [...host.querySelectorAll("button")].find(button => button.textContent === "Copy Version")!.click(); });
    expect(writeText).toHaveBeenCalledWith(stamp);
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it("ends About's line, and what Copy Version copies, with the build code", async () => {
    vi.stubGlobal("__ABOUT_PROVENANCE__", { components: [], licenseTexts: {} });
    vi.stubGlobal("__WEB_DEMO_BUILD__", "1fcdf383");
    const host = await mount(<BrowserAboutWindow />);
    const line = `ChemDraft ${packageInfo.version} preview · browser demo · build 1fcdf383`;
    expect(host.querySelector(".about-version")?.textContent).toBe(line);
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await act(async () => { [...host.querySelectorAll("button")].find(button => button.textContent === "Copy Version")!.click(); });
    expect(writeText).toHaveBeenCalledWith(line);
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it("says after Save that a download started, keeps the compatibility warnings, and says where to look", () => {
    const where = "Look in your browser's downloads.";
    expect(webDemoSaveStatus("Untitled.chemdraft", formatSaveStatus("Untitled.chemdraft", []))).toBe(`Downloading Untitled.chemdraft. ${where}`);
    const warnings = [{ code: "a", message: "A" }, { code: "b", message: "B" }];
    expect(formatSaveStatus("Untitled.chemdraft", warnings)).toBe("Saved Untitled.chemdraft with 2 compatibility warning(s)");
    expect(webDemoSaveStatus("Untitled.chemdraft", formatSaveStatus("Untitled.chemdraft", warnings)))
      .toBe(`Downloading Untitled.chemdraft with 2 compatibility warning(s). ${where}`);
    // A message that is not in that form is kept whole.
    expect(webDemoSaveStatus("Untitled.chemdraft", "Something else")).toBe(`Something else. ${where}`);
  });

  it("opens the blank issue page in a new tab, with nothing added to its address", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    expect(openWebDemoIssuePage()).toContain(WEB_DEMO_ISSUE_URL);
    expect(open.mock.calls).toEqual([["https://github.com/jgassens/ChemDraft/issues/new", "_blank", "noopener,noreferrer"]]);
  });

  it("offers the issue page, not an email, after an error", async () => {
    let asked: NativePromptOptions | undefined;
    let answer = "report";
    const restore = setNativePromptProvider(async prompt => { asked = prompt; return answer; });
    try {
      expect(await askToSendCrashReport(false, "it broke", false)).toBe(true);
      expect(`${asked!.title} ${asked!.message} ${asked!.choices.map(choice => choice.label).join(" ")}`).not.toMatch(/e-?mail/i);
      expect(asked!.message).toContain("GitHub");
      answer = "cancel";
      expect(await askToSendCrashReport(false, "it broke", false)).toBe(false);
      demo.on = false;
      await askToSendCrashReport(false, "it broke", false);
      expect(asked!.title).toBe("Send a crash report?");
    } finally { restore(); }
  });

  it("never opens the tour by itself, even when asked to", async () => {
    vi.useFakeTimers();
    const open = vi.fn(async () => undefined);
    const Tour = () => { useAutomaticTour({ mode: "force", retry: 0, idle: () => true, open, onError: vi.fn() }); return null; };
    await mount(<Tour />);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(open).not.toHaveBeenCalled();
    demo.on = false;
    await mount(<Tour />);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe("the unsaved-work warning", () => {
  type Doc = { text: string; pages: { objects: unknown[] }[] };
  const doc = (text: string, objects: unknown[] = []): Doc => ({ text, pages: [{ objects }] });
  function host(overrides: Partial<WebDemoHost<Doc>> = {}): WebDemoHost<Doc> {
    const current = overrides.document ?? doc("a");
    return {
      activeDocumentTabId: "one", document: current, fileState: { dirty: false }, textOpen: false, canUndo: false, canRedo: false,
      documentTabsRef: { current: [{ id: "one" }, { id: "two" }] },
      activeDocumentTabIdRef: { current: "one" }, fileStateRef: { current: { dirty: false } },
      parkedTab: () => ({ document: doc(""), dirty: false }), savedDocumentsRef: { current: new Map() }, savedOnceTabsRef: { current: new Set() },
      interactionSessions: { quitUnsavedBaselineDocument: () => undefined }, documentForFlush: () => current,
      contentUnchanged: (before, after) => before.text === after.text, openPanelIds: [], setToolbarPositions: vi.fn(), ...overrides
    };
  }
  const Window = ({ value }: { value: WebDemoHost<Doc> }) => { useWebDemoHost(value); return null; };
  const closing = () => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
  const show = async (value: WebDemoHost<Doc>) => { const { root } = mounted.at(-1)!; await act(async () => root.render(<Window value={value} />)); };

  it("asks only when some tab has unsaved work, reading it as the page closes", async () => {
    const parked = new Map([["two", false]]);
    let live = doc("a");
    const value = host({ documentForFlush: () => live, parkedTab: tabId => ({ document: doc(""), dirty: parked.get(tabId)! }) });
    await mount(<Window value={value} />);
    expect(closing()).toBe(false);
    // No render happens in between: the listener reads the refs, not what it saw when it was added.
    live = doc("ab");
    expect(closing()).toBe(true);
    live = doc("a");
    expect(closing()).toBe(false);
    parked.set("two", true);
    expect(closing()).toBe(true);
  });

  it("also asks for a tab saved with a download that holds an object, open or parked, and for no other", async () => {
    const savedOnce = new Set<string>();
    let live = doc("a", [{}]);
    let parkedDrawing = doc("", [{}]);
    const saved = { current: new Map([["one", live], ["two", parkedDrawing]]) };
    const value = host({
      savedOnceTabsRef: { current: savedOnce }, savedDocumentsRef: saved,
      documentForFlush: () => live, parkedTab: () => ({ document: parkedDrawing, dirty: false })
    });
    await mount(<Window value={value} />);
    // Nothing was saved with a download: a drawing as it was opened keeps today's rule.
    expect(closing()).toBe(false);
    savedOnce.add("one");
    expect(closing()).toBe(true);
    // Every object removed: nothing left to lose, though the page was saved once. (It differs from its saved drawing, so this
    // is the unsaved rule's question, and the drawing is put back to the saved one to ask only the new rule.)
    live = doc("a");
    saved.current.set("one", live);
    expect(closing()).toBe(false);
    savedOnce.delete("one");
    savedOnce.add("two");
    expect(closing()).toBe(true);
    parkedDrawing = doc("");
    saved.current.set("two", parkedDrawing);
    expect(closing()).toBe(false);
    // A tab that is gone from the window is not asked about.
    parkedDrawing = doc("", [{}]);
    saved.current.set("two", parkedDrawing);
    expect(closing()).toBe(true);
    savedOnce.delete("two");
    expect(closing()).toBe(false);
  });

  it("compares with the saved drawing, and then does not ask the unsaved flag", async () => {
    const saved = { current: new Map([["one", doc("a")]]) };
    const dirty = { fileState: { dirty: true }, fileStateRef: { current: { dirty: true } } };
    for (const [value, expected] of [
      [host({ savedDocumentsRef: saved, documentForFlush: () => doc("a") }), false],
      [host({ savedDocumentsRef: saved, documentForFlush: () => doc("ab") }), true],
      // Undone back to the saved drawing: the flag still says unsaved until React renders.
      [host({ savedDocumentsRef: saved, documentForFlush: () => doc("a"), ...dirty }), false],
      [host({ savedDocumentsRef: saved, documentForFlush: dropped => { dropped(); return doc("a"); } }), true],
      [host({ documentForFlush: dropped => { dropped(); return doc("a"); } }), true],
      [host({ documentForFlush: () => { throw new Error("half a formula"); } }), true],
      [host({ parkedTab: () => { throw new Error("no such tab"); } }), true],
      // Never saved: the flag counts, even for a drawing that looks the same.
      [host(dirty), true],
      // A held preview is not work yet: both sides are the drawing from before it.
      [host({ interactionSessions: { quitUnsavedBaselineDocument: () => doc("before") }, documentForFlush: () => doc("before") }), false]
    ] as const) {
      await mount(<Window value={value} />);
      expect(closing()).toBe(expected);
      const last = mounted.pop()!;
      await act(async () => last.root.unmount());
      last.host.remove();
      expect(closing()).toBe(false);
    }
  });

  it("judges a tab in the background as it judges the open one: by its drawing, and its flag only with nothing to compare with", async () => {
    const saved = { current: new Map([["two", doc("a")]]) };
    const closed = [
      // Saved drawing back, flag still set: nothing to lose. A flag clean in a copy that a render has not caught up with, over a changed drawing: lost.
      [host({ savedDocumentsRef: saved, parkedTab: () => ({ document: doc("a"), dirty: true }) }), false],
      [host({ savedDocumentsRef: saved, parkedTab: () => ({ document: doc("ab"), dirty: false }) }), true],
      // Never saved and never shown clean: the flag, or any object on its page.
      [host({ parkedTab: () => ({ document: doc(""), dirty: true }) }), true],
      [host({ parkedTab: () => ({ document: doc("", [{}]), dirty: false }) }), true],
      [host({ parkedTab: () => ({ document: doc(""), dirty: false }) }), false],
      // No such tab stored: nothing to lose, as in the app's own quit check.
      [host({ parkedTab: () => undefined }), false]
    ] as const;
    for (const [value, expected] of closed) {
      await mount(<Window value={value} />);
      expect(closing()).toBe(expected);
      const last = mounted.pop()!;
      await act(async () => last.root.unmount());
      last.host.remove();
    }
  });

  it("compares a tab in the background with how it was last shown without changes", async () => {
    const tabs = { current: [{ id: "one" }, { id: "two" }] }, active = { current: "two" };
    let stored = doc("b");
    const shared = {
      documentTabsRef: tabs, activeDocumentTabIdRef: active, documentForFlush: () => doc("b"),
      parkedTab: () => ({ document: stored, dirty: true })
    };
    await mount(<Window value={host({ ...shared, activeDocumentTabId: "two", document: doc("b") })} />);
    // Left for the other tab, with its flag set and its drawing as it was shown clean: nothing to lose.
    active.current = "one";
    await show(host({ ...shared, activeDocumentTabId: "one", document: doc("a"), documentForFlush: () => doc("a") }));
    expect(closing()).toBe(false);
    stored = doc("bc");
    expect(closing()).toBe(true);
  });

  it("does not ask for a drawing that is back to its blank or saved state, whatever the flag says", async () => {
    const live = doc("a");
    const state = { fileState: { dirty: true }, fileStateRef: { current: { dirty: true } } };
    await mount(<Window value={host({ document: live, documentForFlush: () => live })} />);
    expect(closing()).toBe(false);
    // Drawn, and drawn away again: the flag stays set, the page is as it was shown clean.
    await show(host({ document: live, documentForFlush: () => doc("a"), ...state }));
    expect(closing()).toBe(false);
    await show(host({ document: live, documentForFlush: () => doc("ab"), ...state }));
    expect(closing()).toBe(true);
  });

  it("compares a never-saved drawing with how it was last shown without changes", async () => {
    let live = doc("a");
    const documentForFlush = () => live;
    await mount(<Window value={host({ documentForFlush })} />);
    expect(closing()).toBe(false);
    // An edit that React has not rendered, so no flag is set.
    live = doc("ab");
    expect(closing()).toBe(true);
    // Shown with its flag: "a" stays the clean one, whatever the flag says at the moment of closing.
    await show(host({ document: live, documentForFlush, fileState: { dirty: true } }));
    expect(closing()).toBe(true);
    // Shown clean: this is the drawing to compare with from now on.
    await show(host({ document: live, documentForFlush }));
    expect(closing()).toBe(false);
  });

  it("counts a preview from its release, and open text at once", async () => {
    const before = doc("a"), preview = doc("a+bond", [{}]);
    let live = before;
    const documentForFlush = () => live;
    await mount(<Window value={host({ document: before, documentForFlush })} />);
    // A held press draws into the document. Only its release makes it work, with the same content.
    await show(host({ document: preview, documentForFlush, interactionSessions: { quitUnsavedBaselineDocument: () => before } }));
    expect(closing()).toBe(false);
    live = preview;
    expect(closing()).toBe(true);
    // Letters in an open label are in the document too, and no flag counts them.
    live = before;
    await show(host({ document: before, documentForFlush, textOpen: true }));
    expect(closing()).toBe(false);
    live = doc("aOH");
    await show(host({ document: live, documentForFlush, textOpen: true }));
    expect(closing()).toBe(true);
  });

  it("forgets a tab that is gone, and asks in a tab it has not seen unless the page is empty", async () => {
    const drawing = doc("a", [{}]);
    const tabs = { current: [{ id: "one" }, { id: "two" }] }, active = { current: "one" };
    let live = drawing, stored = doc("");
    const shared = {
      documentTabsRef: tabs, activeDocumentTabIdRef: active, documentForFlush: () => live,
      parkedTab: () => ({ document: stored, dirty: false })
    };
    await mount(<Window value={host({ ...shared, document: drawing })} />);
    expect(closing()).toBe(false);
    tabs.current = [{ id: "two" }];
    active.current = "two";
    await show(host({ ...shared, activeDocumentTabId: "two", document: drawing }));
    expect(closing()).toBe(false);
    stored = drawing;
    active.current = "one";
    expect(closing()).toBe(true);
    live = doc("");
    expect(closing()).toBe(false);
  });

  it("asks the window to pull its toolbars inside at every resize, and not before", async () => {
    const setToolbarPositions = vi.fn<WebDemoHost<Doc>["setToolbarPositions"]>();
    await mount(<Window value={host({ setToolbarPositions })} />);
    expect(setToolbarPositions).not.toHaveBeenCalled();
    vi.stubGlobal("innerWidth", 900);
    vi.stubGlobal("innerHeight", 600);
    window.dispatchEvent(new Event("resize"));
    expect(setToolbarPositions).toHaveBeenCalledTimes(1);
    expect(setToolbarPositions.mock.calls[0]![0]({ "core.main": { x: 1000, y: 104 } })).toEqual({ "core.main": { x: 24, y: 104 } });
  });

  it("announces the first object once", async () => {
    const first = vi.fn();
    window.addEventListener(WEB_DEMO_FIRST_OBJECT_EVENT, first);
    try {
      await mount(<Window value={host()} />);
      const { root } = mounted.at(-1)!;
      expect(first).not.toHaveBeenCalled();
      for (const objects of [[{}], [], [{}, {}]]) await act(async () => root.render(<Window value={host({ document: doc("a", objects) })} />));
      expect(first).toHaveBeenCalledTimes(1);
    } finally { window.removeEventListener(WEB_DEMO_FIRST_OBJECT_EVENT, first); }
  });
});
