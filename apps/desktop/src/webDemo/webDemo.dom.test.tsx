// @vitest-environment jsdom
// The demo page around the app: its entry, its bar, its closed test surfaces, and the forms it changes.
// The document window itself is in ../MainWindow.webDemo.dom.test.tsx.
import { readFileSync } from "node:fs";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import packageInfo from "../../package.json";
import { BrowserAboutWindow } from "../about/AboutWindow";
import { agentBridgeRequestedFromLocation, resolveAgentBridgePermission } from "../agentBridge";
import { agentBridgeDocumentPayloadFromHash, shouldEnableAgentBridge } from "../documentWindow/agentBridgeHost";
import { shouldEnableArtStyleQaLayer, shouldEnableArtTransformQaLayer } from "../documentWindow/browserGates";
import { createDefaultExportDialogState } from "../documentWindow/export/exportDialogResult";
import { createPhase4Document } from "../documentWorkflow";
import { setNativePromptProvider, type NativePromptOptions } from "../nativePrompt";
import { perfProbeRequestedFromWindow, probeRequested } from "../perf/gate";
import { askToSendCrashReport } from "../problemReports";
import { MemoryStorage } from "../testSupport/memoryStorage";
import { useAutomaticTour } from "../tour/tourState";
import { DemoBar } from "./DemoBar";
import { keepMainToolbarInWindow, mainToolbarZoom } from "./mainToolbarFit";
import { openWebDemoIssuePage, WEB_DEMO_EXPORT_PNG_HINT, WEB_DEMO_ISSUE_URL } from "./text";
import { useWebDemoHost, WEB_DEMO_FIRST_OBJECT_EVENT, type WebDemoHost } from "./useWebDemoHost";

const demo = vi.hoisted(() => ({ on: true }));
vi.mock("./flag", () => ({ get WEB_DEMO() { return demo.on; } }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
  let resizeListeners: EventListenerOrEventListenerObject[];

  beforeEach(() => {
    loadedApp.mockReset();
    vi.resetModules();
    vi.doMock("../main", () => { loadedApp(window.location.search + window.location.hash); return {}; });
    document.body.innerHTML = '<div id="root"><p>Loading ChemDraft…</p></div>';
    resizeListeners = [];
    const add = window.addEventListener.bind(window);
    vi.spyOn(window, "addEventListener").mockImplementation((...args: Parameters<typeof add>) => {
      if (args[0] === "resize") resizeListeners.push(args[1]);
      add(...args);
    });
  });
  afterEach(() => {
    for (const listener of resizeListeners) window.removeEventListener("resize", listener);
    vi.doUnmock("../main");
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
  const text = () => document.body.textContent ?? "";

  it("shows the small-window page in a narrow window and does not load the app", async () => {
    await open("/demo/", 899);
    expect(loadedApp).not.toHaveBeenCalled();
    expect(text()).toContain("ChemDraft needs a wider window. Open this page on a computer, or on a tablet held sideways.");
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
  });
});

describe("demo.html", () => {
  const html = readFileSync("apps/desktop/demo.html", "utf8");
  const page = new DOMParser().parseFromString(html, "text/html");

  it("holds no inline script and loads only the demo entry", () => {
    const scripts = [...page.querySelectorAll("script")];
    expect(scripts.map(script => [script.getAttribute("src"), script.textContent])).toEqual([["/src/webDemo/main.tsx", ""]]);
    expect(html).not.toMatch(/\son[a-z]+=|javascript:|<style/i);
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
    expect(page.getElementById("root")?.textContent).toBe("Loading ChemDraft…");
    expect(page.querySelector("noscript")?.innerHTML).toContain('<a href="/">');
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
    const css = readFileSync("apps/desktop/src/webDemo/webDemo.css", "utf8");
    const rule = css.slice(css.indexOf('.app-shell .web-floating-palette[data-toolset-id="core.main"]'));
    expect(rule).toContain("zoom: var(--web-demo-toolbar-zoom, 1);");
    expect(rule).toContain("left: calc(var(--palette-x) / var(--web-demo-toolbar-zoom, 1));");
    expect(rule).toContain("top: calc(var(--palette-y) / var(--web-demo-toolbar-zoom, 1));");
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
    const current = doc("a");
    return {
      document: current, documentRef: { current }, documentTabsRef: { current: [{ id: "one" }, { id: "two" }] },
      activeDocumentTabIdRef: { current: "one" }, fileStateRef: { current: { dirty: false } },
      parkedTabDirty: () => false, savedDocumentsRef: { current: new Map() },
      interactionSessions: { quitUnsavedBaselineDocument: () => undefined }, documentForFlush: () => current,
      contentUnchanged: (before, after) => before.text === after.text, ...overrides
    };
  }
  const Window = ({ value }: { value: WebDemoHost<Doc> }) => { useWebDemoHost(value); return null; };
  const closing = () => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };

  it("asks only when some tab has unsaved work, reading it as the page closes", async () => {
    const parked = new Map([["two", false]]);
    const value = host({ parkedTabDirty: tabId => parked.get(tabId) });
    const state = value.fileStateRef as { current: { dirty: boolean } };
    await mount(<Window value={value} />);
    expect(closing()).toBe(false);
    // No render happens in between: the listener reads the refs, not what it saw when it was added.
    state.current = { dirty: true };
    expect(closing()).toBe(true);
    state.current = { dirty: false };
    expect(closing()).toBe(false);
    parked.set("two", true);
    expect(closing()).toBe(true);
  });

  it("counts text that is typed but not committed, and text it cannot read", async () => {
    const saved = new Map([["one", doc("a")]]);
    for (const [value, expected] of [
      [host({ savedDocumentsRef: { current: saved }, documentForFlush: () => doc("a") }), false],
      [host({ savedDocumentsRef: { current: saved }, documentForFlush: () => doc("ab") }), true],
      [host({ documentForFlush: dropped => { dropped(); return doc("a"); } }), true],
      [host({ documentForFlush: () => { throw new Error("half a formula"); } }), true],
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
