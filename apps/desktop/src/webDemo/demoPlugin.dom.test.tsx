// @vitest-environment jsdom
// The plugin that is built into the browser demo: registered once through the app's own path, quiet until a command
// runs, honest when it cannot load, and its licenses in About.
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPhase4Document } from "../documentWorkflow";
import { AboutWindow } from "../about/AboutWindow";
import { PluginPanelSurface } from "../plugins/PluginPanelSurface";
import { usePluginRuntime, type PluginRuntimeView } from "../plugins/usePluginRuntime";
import { MemoryStorage } from "../testSupport/memoryStorage";
import { DemoBar } from "./DemoBar";
import { WEB_DEMO_PLUGIN_LOADING_EVENT } from "./demoPluginHost";
import type { WebDemoPlugin } from "./demoPluginInfo";

const demo = vi.hoisted(() => ({ on: true }));
vi.mock("./flag", () => ({ get WEB_DEMO() { return demo.on; } }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "org.chemdraft.nmr.predictor";
const COMMANDS = {
  "plugin.nmrPredictor.predictSelectedStructure": "Predict ¹³C NMR Shifts",
  "plugin.nmrPredictor.predictWithProtonExperimental": "Predict ¹H NMR Shifts (experimental)",
  "plugin.nmrPredictor.predictPhosphorus": "Predict ³¹P NMR Shifts",
  "plugin.nmrPredictor.predictFluorine": "Predict ¹⁹F NMR Shifts"
};
const [CARBON, PROTON] = Object.keys(COMMANDS) as [string, string];
const PANEL = "panel.nmrPredictor.review";
const manifest = {
  id: ID, name: "NMR Shift Predictor", version: "0.5.0", apiVersion: "^0.1.25", entry: "entry.js",
  permissions: ["selection.read", "analysis.write", "ui.menu", "ui.panel", "model.load"],
  contributes: {
    commands: Object.entries(COMMANDS).map(([id, title]) => ({ id, title, requiredPermissions: ["selection.read", "analysis.write"] })),
    menus: Object.entries(COMMANDS).map(([commandId, title], index) => ({ id: `menu.nmrPredictor.item${index}`, title, commandId, location: "analyze", requiredPermissions: ["ui.menu"] })),
    panels: [{ id: PANEL, title: "NMR Prediction", commandId: CARBON, requiredPermissions: ["ui.panel"] }]
  },
  chemdraftPackage: { sdk: "@chemdraft/plugin-api", sdkVersion: "0.1.0", sourceCommit: "abc", sourceTree: "clean", licenseFile: "LICENSE", packagedAt: "2026-12-24T00:00:00.000Z" }
};
const plugin: WebDemoPlugin = {
  name: "NMR Shift Predictor", version: "0.5.0", folder: `plugins/${ID}/0.5.0/`, manifest,
  notices: [
    { file: "LICENSE", title: "The plugin's code: MIT License", covers: "Code only." },
    { file: "data/DATA_LICENSE.md", title: "NMRShiftDB2 data: ODbL-derived", covers: "The shift data." }
  ]
};

type Message = { kind: string; commandRequestId: number; commandId: string };
type Listener = (event: { data: unknown }) => void;
/** Stands in for the browser's Worker. `answer` decides what a command does; the default is success. */
class FakeWorker {
  static made: FakeWorker[] = [];
  static starts = true;
  static answer: (message: Message, worker: FakeWorker) => void = (message, worker) => worker.settle(message, { ok: true });
  terminated = false;
  private readonly listeners = new Map<string, Listener[]>();
  constructor(readonly url: URL, readonly options: unknown) {
    FakeWorker.made.push(this);
    queueMicrotask(() => FakeWorker.starts
      ? this.send("message", { kind: "ready", protocolVersion: 1, apiVersion: "^0.1.25" }) : this.send("error", undefined));
  }
  addEventListener(type: string, listener: Listener) { this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]); }
  removeEventListener() {}
  terminate() { this.terminated = true; }
  postMessage(message: Message) { if (message.kind === "invokeCommand") FakeWorker.answer(message, this); }
  settle(message: Message, value: unknown) { this.send("message", { kind: "commandSettled", commandRequestId: message.commandRequestId, ok: true, value }); }
  send(type: string, data: unknown) { for (const listener of this.listeners.get(type) ?? []) listener({ data }); }
}

let container: HTMLDivElement, root: Root, view: PluginRuntimeView;
let get: ReturnType<typeof vi.fn<(url: URL | string) => Promise<Response>>>;
const status = vi.fn<(text: string) => void>();
const loading: boolean[] = [];
const follow = (event: Event) => { loading.push((event as CustomEvent<boolean>).detail); };

function Window() {
  view = usePluginRuntime({
    getActiveDocument: () => createPhase4Document(), getSelection: () => ({ objectIds: [], molecules: [] }), onPluginUpdateStatus: status
  });
  return null;
}
const mount = (strict = false) => act(async () => root.render(strict ? <StrictMode><Window /></StrictMode> : <Window />));
const run = async (id: string) => {
  let result: unknown, error: unknown;
  await act(async () => { try { result = await view.invokePluginCommand(id); } catch (cause) { error = cause; } });
  return { result, error: error as Error | undefined };
};
const titles = () => view.pluginMenuItems.filter(item => item.location === "analyze").map(item => "label" in item.command ? item.command.label : "");

beforeEach(() => {
  demo.on = true;
  FakeWorker.made = [];
  FakeWorker.starts = true;
  FakeWorker.answer = (message, worker) => worker.settle(message, { ok: true });
  status.mockClear();
  loading.length = 0;
  get = vi.fn(async () => new Response("1"));
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("fetch", get);
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("__WEB_DEMO_PLUGIN__", plugin);
  vi.stubGlobal("__WEB_DEMO_LABEL__", "preview");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  window.addEventListener(WEB_DEMO_PLUGIN_LOADING_EVENT, follow);
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove();
  window.removeEventListener(WEB_DEMO_PLUGIN_LOADING_EVENT, follow);
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("registering", () => {
  it("puts the four commands under Analyze, and asks for no file and makes no worker of the plugin", async () => {
    await mount();
    expect(titles()).toEqual(expect.arrayContaining(Object.values(COMMANDS)));
    expect(view.runtime.host.getPlugin(ID)?.manifest.version).toBe("0.5.0");
    expect(get).not.toHaveBeenCalled();
    expect(FakeWorker.made).toEqual([]);
    expect(status).not.toHaveBeenCalled();
  });

  it("registers once under StrictMode, runs one worker, and ends it when the window goes", async () => {
    await mount(true);
    expect(view.plugins.filter(entry => entry.id === ID)).toHaveLength(1);
    expect(titles().filter(title => title === COMMANDS[CARBON as keyof typeof COMMANDS])).toHaveLength(1);
    expect(view.diagnostics).toEqual([]);
    await run(CARBON);
    await run(CARBON);
    expect(FakeWorker.made).toHaveLength(1);
    expect(FakeWorker.made[0]!.url.pathname).toBe(`/plugins/${ID}/0.5.0/entry.js`);
    expect(FakeWorker.made[0]!.options).toEqual({ type: "module" });
    await act(async () => root.render(null));
    expect(FakeWorker.made[0]!.terminated).toBe(true);
    expect(view.runtime.host.getPlugin(ID)).toBeUndefined();
  });

  it("leaves the app working and says so in the status line when the manifest is refused", async () => {
    vi.stubGlobal("__WEB_DEMO_PLUGIN__", { ...plugin, manifest: { ...manifest, permissions: ["no.such"] } });
    await mount();
    expect(status.mock.calls).toEqual([["The NMR predictor could not start, so NMR prediction is not in the Analyze menu. Everything else works."]]);
    expect(view.runtime.host.getPlugin(ID)).toBeUndefined();
    expect(view.plugins.length).toBeGreaterThan(0);
    expect(view.diagnostics.map(entry => entry.code)).toEqual(["web-demo-plugin-failed"]);
  });

  it("does nothing in the normal build, or in a demo built without the plugin", async () => {
    demo.on = false;
    await mount();
    expect(view.runtime.host.getPlugin(ID)).toBeUndefined();
    await act(async () => root.render(null));
    demo.on = true;
    vi.stubGlobal("__WEB_DEMO_PLUGIN__", null);
    await mount();
    expect(view.runtime.host.getPlugin(ID)).toBeUndefined();
    expect(status).not.toHaveBeenCalled();
  });
});

describe("the first command", () => {
  it("says it is loading from its start to its end, once for each command that then works", async () => {
    await mount();
    await run(CARBON);
    expect(loading).toEqual([true, false]);
    expect(get.mock.calls.map(([url]) => String(url))).toEqual([`http://localhost:3000/plugins/${ID}/0.5.0/entry.js`]);
    await run(CARBON);
    expect(loading).toEqual([true, false]);
    // Another command may bring its own model file.
    await run(PROTON);
    expect(loading).toEqual([true, false, true, false]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("stops saying so and says why, when the first file does not arrive, and tries again the next time", async () => {
    get.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(new Response("", { status: 404 }));
    await mount();
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await run(CARBON)).error?.message).toBe("The NMR predictor could not load. Check your connection, then try again.");
      expect(loading.at(-1)).toBe(false);
      expect(FakeWorker.made).toEqual([]);
    }
    expect((await run(CARBON)).result).toEqual({ ok: true });
  });

  it("does the same when the worker cannot start, in words and without the browser's event", async () => {
    FakeWorker.starts = false;
    await mount();
    expect((await run(CARBON)).error?.message).toBe("The NMR predictor could not load. Check your connection, then try again.");
    expect(loading).toEqual([true, false]);
    FakeWorker.starts = true;
    expect((await run(CARBON)).result).toEqual({ ok: true });
  });

  it("adds a hint when the plugin's own second worker does not arrive, and leaves other answers alone", async () => {
    const answers = [
      { ok: false, error: { code: "NMR_PROVIDER_FAILURE", message: "The NMR worker crashed." } },
      { ok: false, error: { code: "NMR_NO_SELECTED_STRUCTURE", message: "Select one molecule before predicting an NMR spectrum." } }
    ];
    FakeWorker.answer = (message, worker) => worker.settle(message, answers.shift());
    await mount();
    expect((await run(CARBON)).result).toMatchObject({ ok: false, error: { message: "The NMR worker crashed. If the NMR predictor was still loading, check your connection, then try again." } });
    expect((await run(CARBON)).result).toEqual({ ok: false, error: { code: "NMR_NO_SELECTED_STRUCTURE", message: "Select one molecule before predicting an NMR spectrum." } });
    expect(loading).toEqual([true, false, true, false]);
  });

  it("shows the words in the demo bar only while it loads", async () => {
    await act(async () => root.render(<DemoBar version="1.2.6" />));
    const line = container.querySelector('[role="status"]')!;
    expect(line.textContent).toBe("");
    const tell = (detail: boolean) => act(async () => { window.dispatchEvent(new CustomEvent(WEB_DEMO_PLUGIN_LOADING_EVENT, { detail })); });
    await tell(true);
    expect(line.textContent).toContain("Loading the NMR predictor…");
    await tell(false);
    expect(line.textContent).toBe("");
  });
});

describe("the result panel", () => {
  /** jsdom has no layout: a 430 by 300 panel at the right of the window, moved by its own transform. */
  const layOut = () => vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const [x, y] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(this.closest<HTMLElement>(".plugin-panel")?.style.transform ?? "")?.slice(1).map(Number) ?? [0, 0];
    return new DOMRect(500 + x!, 96 + y!, 430, this.classList.contains("plugin-panel-header") ? 40 : 300);
  });
  const show = (onClose = () => undefined) => act(async () => root.render(<PluginPanelSurface diagnosticsOpen={false} plugins={[]} diagnostics={[]}
    openPanel={{ pluginId: ID, panelId: PANEL, title: "NMR Prediction", commandId: CARBON, openedAt: "now", report: { title: "NMR Prediction", sections: [{ kind: "text", body: "128.4 ppm" }] } }}
    onClose={onClose} onCloseDiagnostics={() => undefined} onRunAgain={() => undefined} />));
  const dragToTheTop = async () => {
    const header = container.querySelector(".plugin-panel-header")!;
    await act(async () => { header.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 600, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new MouseEvent("pointermove", { clientX: 550, clientY: -500 })); });
    await act(async () => { window.dispatchEvent(new MouseEvent("pointerup")); });
    return container.querySelector<HTMLElement>(".plugin-panel")!.style.transform;
  };
  beforeEach(() => { vi.stubGlobal("DOMRect", class { constructor(readonly left: number, readonly top: number, readonly width: number, readonly height: number) {} }); });

  it("opens in the window, closes with its button, and cannot be dragged under the demo bar", async () => {
    const onClose = vi.fn();
    layOut();
    await show(onClose);
    expect(container.textContent).toContain("128.4 ppm");
    // Its top edge ends at 58 pixels: the menu bar and the tab row stay free.
    expect(await dragToTheTop()).toBe("translate(-50px, -38px)");
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Close panel"]')!.click(); });
    expect(onClose).toHaveBeenCalledOnce();
  });
  it("keeps its old limit, the window's top edge, in the normal build", async () => {
    demo.on = false;
    layOut();
    await show();
    expect(await dragToTheTop()).toBe("translate(-50px, -96px)");
  });
});

describe("About", () => {
  const open = async () => {
    vi.stubGlobal("__ABOUT_PROVENANCE__", { components: [], licenseTexts: {} });
    await act(async () => root.render(<AboutWindow web version="1.2.6" buildStamp="x" onCopy={async () => undefined} />));
  };
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

  it("names the plugin's code license and its data licenses apart, and reads a file only when asked", async () => {
    get.mockImplementation(async () => new Response("Open Database License text"));
    await open();
    expect(container.textContent).toContain("NMR Shift Predictor 0.5.0, built into this demo");
    expect(container.textContent).toContain("The plugin's code and its prediction data have separate licenses.");
    for (const notice of plugin.notices) expect(container.textContent).toContain(notice.title);
    expect(get).not.toHaveBeenCalled();
    await act(async () => button("Read the file: NMRShiftDB2 data: ODbL-derived").click());
    expect(get.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([`/plugins/${ID}/0.5.0/data/DATA_LICENSE.md`]);
    expect(container.querySelector("pre")!.textContent).toBe("Open Database License text");
    await act(async () => button("Hide the file: NMRShiftDB2 data: ODbL-derived").click());
    expect(container.querySelector("pre")).toBeNull();
  });
  it("gives the file's address when it cannot be read", async () => {
    get.mockRejectedValue(new TypeError("offline"));
    await open();
    await act(async () => button("Read the file: The plugin's code: MIT License").click());
    expect(container.querySelector("pre")!.textContent).toMatch(/could not be loaded\. Its address is http.*\/0\.5\.0\/LICENSE$/);
  });
  it("shows nothing of it in the normal build", async () => {
    demo.on = false;
    await open();
    expect(container.textContent).not.toContain("NMR Shift Predictor");
    expect(container.querySelector("h2#about-section-2")!.textContent).toBe("Open-source components and provenance");
  });
});
