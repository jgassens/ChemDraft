// @vitest-environment jsdom
// The plugin that is built into the browser demo: registered once through the app's own path, quiet until a command
// runs, honest when it cannot load, and its licenses in About.
import type { PluginPanelReport, PluginSelectionSnapshot } from "@chemdraft/plugin-api";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPhase4Document } from "../documentWorkflow";
import { AboutWindow } from "../about/AboutWindow";
import { PluginPanelSurface } from "../plugins/PluginPanelSurface";
import { usePluginRuntime, type PluginRuntimeView } from "../plugins/usePluginRuntime";
import { MemoryStorage } from "../testSupport/memoryStorage";
import { DemoBar } from "./DemoBar";
import { WEB_DEMO_PLUGIN_ENTRY_TIMEOUT_MS, WEB_DEMO_PLUGIN_LOADING_EVENT } from "./demoPluginHost";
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

type Message = { kind: string; commandRequestId: number; commandId: string; requestId?: number; panelId?: string; value?: unknown };
type Listener = (event: { data: unknown }) => void;
/** Stands in for the browser's Worker. `answer` decides what a command does; the default is success. */
class FakeWorker {
  static made: FakeWorker[] = [];
  /** "never" is a worker whose script hangs: it neither starts nor fails. */
  static starts: boolean | "never" = true;
  static asked = 0;
  static answer: (message: Message, worker: FakeWorker) => void = (message, worker) => worker.settle(message, { ok: true });
  /** Every message it got, but the commands themselves. */
  static other: (message: Message, worker: FakeWorker) => void = () => undefined;
  terminated = false;
  private readonly listeners = new Map<string, Listener[]>();
  constructor(readonly url: URL, readonly options: unknown) {
    FakeWorker.made.push(this);
    if (FakeWorker.starts !== "never") queueMicrotask(() => FakeWorker.starts
      ? this.send("message", { kind: "ready", protocolVersion: 1, apiVersion: "^0.1.25" }) : this.send("error", undefined));
  }
  addEventListener(type: string, listener: Listener) { this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]); }
  removeEventListener() {}
  terminate() { this.terminated = true; }
  postMessage(message: Message) { (message.kind === "invokeCommand" ? FakeWorker.answer : FakeWorker.other)(message, this); }
  settle(message: Message, value: unknown) { this.send("message", { kind: "commandSettled", commandRequestId: message.commandRequestId, ok: true, value }); }
  /** Asks the app for something a command may use, and returns the number its answer will carry. */
  ask(message: Message, namespace: string, method: string, args: unknown[]) {
    const requestId = ++FakeWorker.asked;
    this.send("message", { kind: "capabilityRequest", commandRequestId: message.commandRequestId, requestId, namespace, method, args });
    return requestId;
  }
  show(message: Message, report: PluginPanelReport) { this.ask(message, "panels", "showReport", [PANEL, report]); }
  send(type: string, data: unknown) { for (const listener of this.listeners.get(type) ?? []) listener({ data }); }
}

let container: HTMLDivElement, root: Root, view: PluginRuntimeView;
let get: ReturnType<typeof vi.fn<(url: URL | string, init?: RequestInit) => Promise<Response>>>;
const status = vi.fn<(text: string) => void>();
const loading: boolean[] = [];
let selection: PluginSelectionSnapshot;
const follow = (event: Event) => { loading.push((event as CustomEvent<boolean>).detail); };

function Window() {
  view = usePluginRuntime({
    getActiveDocument: () => createPhase4Document(), getSelection: () => selection, onPluginUpdateStatus: status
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
  FakeWorker.other = () => undefined;
  selection = { objectIds: [], molecules: [] };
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

  it("does not wait longer than its limit for the first file, its body included, and tries again the next time", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const signals: (AbortSignal | null | undefined)[] = [];
      const stalls = [
        () => new Promise<Response>(() => undefined),
        async () => new Response(new ReadableStream({ start: controller => controller.enqueue(new Uint8Array(1)) }))
      ];
      get.mockImplementation((_url, init) => { signals.push(init?.signal); return (stalls.shift() ?? (async () => new Response("1")))(); });
      await mount();
      for (let attempt = 0; attempt < 2; attempt++) {
        let message: string | undefined;
        await act(async () => {
          void view.invokePluginCommand(CARBON).catch((error: Error) => { message = error.message; });
          await vi.advanceTimersByTimeAsync(WEB_DEMO_PLUGIN_ENTRY_TIMEOUT_MS - 1);
        });
        expect(message).toBeUndefined();
        expect(loading.at(-1)).toBe(true);
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(message).toBe("The NMR predictor could not load. Check your connection, then try again.");
        expect(loading.at(-1)).toBe(false);
        expect(signals[attempt]!.aborted).toBe(true);
      }
      expect(WEB_DEMO_PLUGIN_ENTRY_TIMEOUT_MS).toBe(60_000);
      expect((await run(CARBON)).result).toEqual({ ok: true });
      expect(signals[2]!.aborted).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says it is loading again after a worker that had worked is lost", async () => {
    await mount();
    await run(CARBON);
    FakeWorker.answer = (_message, worker) => worker.send("error", undefined);
    expect((await run(CARBON)).error?.message).toBe("The NMR predictor stopped working. Try again.");
    expect(loading).toEqual([true, false]);
    FakeWorker.answer = (message, worker) => worker.settle(message, { ok: true });
    expect((await run(CARBON)).result).toEqual({ ok: true });
    expect(loading).toEqual([true, false, true, false]);
    expect(get).toHaveBeenCalledTimes(2);
    expect(FakeWorker.made.map(worker => worker.terminated)).toEqual([true, false]);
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

describe("a model file that does not arrive", () => {
  /** What version 0.5.0 answers then: a result that worked, with values from its lookup and the reason in a warning. */
  const fallback = {
    ok: true,
    data: {
      backend: { id: "chemdraft.gnn-hose", method: "hose-fragment" },
      resonances: [{ id: "13C-0", nucleus: "13C", deltaPpm: 128.4, method: "HOSE lookup" }],
      warnings: [{
        code: "NMR_GNN_MODEL_UNAVAILABLE", severity: "warning", details: { nucleus: "13C", reason: "missing" },
        message: "The ¹³C GNN model is unavailable (missing); ¹³C shifts are HOSE lookup values. The ¹³C model file could not be read: Failed to fetch"
      }]
    }
  };
  const predicted = { ok: true, data: { ...fallback.data, warnings: [{ code: "NMR_GNN_DECLINED", severity: "warning", message: "Withheld for one atom." }] } };

  it("gives the fallback result, and the next command asks a new worker for the model", async () => {
    // As the plugin does, each worker keeps the outcome of its first try.
    const online = [false, true];
    FakeWorker.answer = (message, worker) => worker.settle(message, online[FakeWorker.made.indexOf(worker)] ? predicted : fallback);
    await mount();
    expect((await run(CARBON)).result).toEqual(fallback);
    expect(FakeWorker.made.map(worker => worker.terminated)).toEqual([true]);
    expect((await run(CARBON)).result).toEqual(predicted);
    expect(FakeWorker.made.map(worker => worker.terminated)).toEqual([true, false]);
    // It loads again, and says so. After that it has worked: the same worker answers, and nothing is said.
    expect(loading).toEqual([true, false, true, false]);
    expect((await run(CARBON)).result).toEqual(predicted);
    expect(FakeWorker.made).toHaveLength(2);
    expect(loading).toHaveLength(4);
  });

  it("keeps the fallback in the panel; closing the panel then reaches the new worker, which ends with the window", async () => {
    const closed: number[] = [];
    FakeWorker.other = (message, worker) => { if (message.kind === "panelClosed") closed.push(FakeWorker.made.indexOf(worker)); };
    FakeWorker.answer = (message, worker) => {
      worker.show(message, { title: "NMR Prediction", sections: [{ kind: "text", body: "128.4 ppm" }] });
      worker.settle(message, FakeWorker.made.length === 1 ? fallback : predicted);
    };
    await mount();
    await run(CARBON);
    // The fallback stays on the page after its worker has ended.
    expect(view.openPanel?.report.sections).toEqual([{ kind: "text", body: "128.4 ppm" }]);
    await run(CARBON);
    await act(async () => view.closePanel());
    expect(closed).toEqual([1]);
    await act(async () => root.render(null));
    expect(FakeWorker.made.map(worker => worker.terminated)).toEqual([true, true]);
  });
});

describe("commands that overlap", () => {
  const molecule = (objectId: string): PluginSelectionSnapshot => ({
    objectIds: [objectId], molecules: [{ objectId, structureFormat: "molfile-v2000", structure: objectId, sourceFingerprint: objectId }] as unknown as PluginSelectionSnapshot["molecules"]
  });
  const report = (body: string): PluginPanelReport => ({ title: "NMR Prediction", sections: [{ kind: "text", body }] });
  const CANCELED = { ok: false, error: { code: "NMR_PREDICTION_CANCELLED", message: "Prediction was cancelled." } };
  const NOTHING_SELECTED = { ok: false, error: { code: "NMR_NO_SELECTED_STRUCTURE", message: "Select one molecule before predicting an NMR spectrum." } };
  const shown = () => view.openPanel?.report.sections.map(section => section.kind === "text" ? section.body : "");

  /**
   * Behaves as the plugin does: a new command cancels the running one, reads the selection, refuses an empty one without
   * a word in the panel, and otherwise shows "Predicting" and then the result, which `finish` lets through.
   */
  let started: string[], finish: () => void;
  beforeEach(() => {
    started = [];
    const reads = new Map<number, (value: PluginSelectionSnapshot) => void>();
    let running: { message: Message; worker: FakeWorker; name: string } | undefined;
    const stop = () => { if (running) running.worker.settle(running.message, CANCELED); running = undefined; };
    finish = () => {
      const { message, worker, name } = running!;
      running = undefined;
      worker.show(message, report(`Shifts of ${name}`));
      worker.settle(message, { ok: true, data: { warnings: [] } });
    };
    FakeWorker.answer = (message, worker) => {
      stop();
      const requestId = worker.ask(message, "selection", "getSelection", []);
      reads.set(requestId, ({ molecules }) => {
        const name = `${message.commandId === CARBON ? "carbon" : "proton"} in ${molecules[0]?.objectId}`;
        started.push(molecules.length ? name : "refused");
        if (!molecules.length) return worker.settle(message, NOTHING_SELECTED);
        running = { message, worker, name };
        worker.show(message, report("Predicting"));
      });
    };
    FakeWorker.other = message => {
      if (message.kind === "panelClosed") stop();
      if (message.kind === "capabilityResult") reads.get(message.requestId!)?.(message.value as PluginSelectionSnapshot);
    };
  });
  /** Asks without waiting for the answer. */
  const ask = async (id: string) => {
    const asked: { result?: unknown } = {};
    await act(async () => {
      void view.invokePluginCommand(id).then(result => { asked.result = result; }, error => { asked.result = error; });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    return asked;
  };
  const settle = (what: () => void) => act(async () => { what(); await new Promise(resolve => setTimeout(resolve, 0)); });

  it("finishes the first when the second is refused, and leaves the first one's result in the panel", async () => {
    await mount();
    selection = molecule("a");
    const carbon = await ask(CARBON);
    expect(shown()).toEqual(["Predicting"]);
    selection = { objectIds: [], molecules: [] };
    const proton = await ask(PROTON);
    expect(carbon.result).toBeUndefined();
    expect(started).toEqual(["carbon in a"]);
    await settle(finish);
    expect(carbon.result).toEqual({ ok: true, data: { warnings: [] } });
    expect(proton.result).toEqual(NOTHING_SELECTED);
    expect(shown()).toEqual(["Shifts of carbon in a"]);
    expect(loading.at(-1)).toBe(false);
  });

  it("runs each on what was selected when it was asked for", async () => {
    await mount();
    selection = molecule("a");
    await ask(CARBON);
    selection = molecule("b");
    const proton = await ask(PROTON);
    selection = molecule("c");
    await settle(finish);
    expect(started).toEqual(["carbon in a", "proton in b"]);
    expect(shown()).toEqual(["Predicting"]);
    await settle(finish);
    expect(proton.result).toMatchObject({ ok: true });
    expect(shown()).toEqual(["Shifts of proton in b"]);
  });

  it("cancels the running one and the waiting one when the panel closes, and takes the next one in a new worker", async () => {
    await mount();
    selection = molecule("a");
    const carbon = await ask(CARBON);
    const proton = await ask(PROTON);
    await settle(() => view.closePanel());
    expect([carbon.result, proton.result]).toEqual([CANCELED, CANCELED]);
    expect(started).toEqual(["carbon in a"]);
    expect(FakeWorker.made.map(worker => worker.terminated)).toEqual([true]);
    expect(shown()).toBeUndefined();
    expect(loading).toEqual([true, false]);
    const again = await ask(PROTON);
    expect(loading).toEqual([true, false, true]);
    await settle(finish);
    expect(FakeWorker.made.map(worker => worker.terminated)).toEqual([true, false]);
    expect(again.result).toMatchObject({ ok: true });
    expect(shown()).toEqual(["Shifts of proton in a"]);
  });

  it("goes on with the waiting one after the first one's worker is lost", async () => {
    await mount();
    selection = molecule("a");
    const carbon = await ask(CARBON);
    const proton = await ask(PROTON);
    await settle(() => FakeWorker.made[0]!.send("error", undefined));
    expect(carbon.result).toBeInstanceOf(Error);
    expect(started).toEqual(["carbon in a", "proton in a"]);
    await settle(finish);
    expect(proton.result).toMatchObject({ ok: true });
  });

  it("leaves none waiting when the window goes", async () => {
    await mount();
    selection = molecule("a");
    const carbon = await ask(CARBON);
    const proton = await ask(PROTON);
    await settle(() => root.render(null));
    expect([carbon.result, proton.result]).toEqual([CANCELED, CANCELED]);
    expect(FakeWorker.made.map(worker => worker.terminated)).toEqual([true]);
    expect(loading.at(-1)).toBe(false);
  });
});

describe("closing the panel", () => {
  const CANCELED = { ok: false, error: { code: "NMR_PREDICTION_CANCELLED", message: "Prediction was cancelled." } };
  const MODEL_MISSING = { ok: true, data: { warnings: [{ code: "NMR_GNN_MODEL_UNAVAILABLE" }] } };
  const report = (body: string): PluginPanelReport => ({ title: "NMR Prediction", sections: [{ kind: "text", body }] });
  const shown = () => view.openPanel?.report.sections.map(section => section.kind === "text" ? section.body : "");
  const later = () => new Promise(resolve => setTimeout(resolve, 0));
  const settle = (what: () => void) => act(async () => { what(); await later(); });
  /** Asks without waiting for the answer. */
  const ask = async (id: string) => {
    const asked: { result?: unknown } = {};
    await settle(() => { void view.invokePluginCommand(id).then(result => { asked.result = result; }, error => { asked.result = error; }); });
    return asked;
  };

  /** Each worker's model downloads that hang. As the plugin does, a worker never asks again for a file it waits for. */
  let hangs: string[][], commands: Message[], closed: number[];
  beforeEach(() => {
    hangs = [[CARBON, PROTON]]; commands = []; closed = [];
    FakeWorker.answer = (message, worker) => {
      commands.push(message);
      worker.show(message, report("Predicting"));
      if (hangs[FakeWorker.made.indexOf(worker)]?.includes(message.commandId)) return;
      worker.show(message, report("128.4 ppm"));
      worker.settle(message, { ok: true });
    };
    // The plugin answers a close when it can, but its download still hangs.
    FakeWorker.other = (message, worker) => {
      if (message.kind !== "panelClosed") return;
      closed.push(FakeWorker.made.indexOf(worker));
      worker.settle(commands.at(-1)!, CANCELED);
    };
  });
  const expectNoErrorShown = () => {
    expect(status).not.toHaveBeenCalled();
    expect(view.diagnostics).toEqual([]);
    expect(console.error).not.toHaveBeenCalled();
  };

  it("ends a prediction whose model download hangs, and the next one works in a new worker", async () => {
    await mount();
    const stalled = await ask(CARBON);
    expect(shown()).toEqual(["Predicting"]);
    expect(loading).toEqual([true]);
    await settle(() => view.closePanel());
    expect(stalled.result).toEqual(CANCELED);
    expect(loading).toEqual([true, false]);
    expect(FakeWorker.made.map(worker => worker.terminated)).toEqual([true]);
    expect((await run(CARBON)).result).toEqual({ ok: true });
    expect(shown()).toEqual(["128.4 ppm"]);
    expect(loading).toEqual([true, false, true, false]);
    expect(FakeWorker.made.map(worker => worker.terminated)).toEqual([true, false]);
    expectNoErrorShown();
  });

  it("does the same for a second command's model, after the first command has worked", async () => {
    hangs = [[PROTON]];
    await mount();
    await run(CARBON);
    const stalled = await ask(PROTON);
    await settle(() => view.closePanel());
    expect(stalled.result).toEqual(CANCELED);
    expect((await run(PROTON)).result).toEqual({ ok: true });
    // The first command's model has to load again too.
    expect((await run(CARBON)).result).toEqual({ ok: true });
    expect(loading).toEqual([true, false, true, false, true, false, true, false]);
    expect(FakeWorker.made).toHaveLength(2);
    expectNoErrorShown();
  });

  it("lets no late report, analysis or result of the ended worker reach the app", async () => {
    await mount();
    const stalled = await ask(CARBON);
    const write = (analysisType: string) => {
      const [worker] = FakeWorker.made, [message] = commands;
      worker!.ask(message!, "analysis", "write", [{
        analysisType, schemaVersion: "1", source: { documentId: "d", pageId: "p", objectId: "a", sourceFingerprint: "a" }, status: "complete", payload: {}, provenance: { engineId: "e", method: "m" }
      }]);
    };
    const written = () => view.runtime.host.listAnalysis().map(record => record.analysisType);
    await settle(() => write("in time"));
    expect(written()).toEqual(["in time"]);
    await settle(() => view.closePanel());
    const late = () => {
      const [worker] = FakeWorker.made, [message] = commands;
      worker!.show(message!, report("Too late"));
      write("too late");
      worker!.settle(message!, { ok: true });
    };
    await settle(late);
    expect(shown()).toBeUndefined();
    expect(written()).toEqual(["in time"]);
    expect(stalled.result).toEqual(CANCELED);
    // Nor does it get in between the reports of the next one.
    hangs[1] = [CARBON];
    await ask(CARBON);
    await settle(late);
    expect(shown()).toEqual(["Predicting"]);
    expect(written()).toEqual(["in time"]);
    expectNoErrorShown();
  });

  it("leaves the worker alone when nothing runs, and tells the plugin", async () => {
    hangs = [];
    await mount();
    await run(CARBON);
    await settle(() => view.closePanel());
    expect(closed).toEqual([0]);
    expect((await run(CARBON)).result).toEqual({ ok: true });
    expect(FakeWorker.made.map(worker => worker.terminated)).toEqual([false]);
    expect(loading).toEqual([true, false]);
  });

  it("takes two closes in a row as one", async () => {
    await mount();
    const stalled = await ask(CARBON);
    await settle(() => {
      view.closePanel();
      view.closePanel();
      view.runtime.host.notifyPanelClosed(ID, PANEL);
    });
    await settle(() => view.runtime.host.notifyPanelClosed(ID, PANEL));
    expect(stalled.result).toEqual(CANCELED);
    expect((await run(CARBON)).result).toEqual({ ok: true });
    expect(FakeWorker.made.map(worker => worker.terminated)).toEqual([true, false]);
    expect(loading).toEqual([true, false, true, false]);
    expectNoErrorShown();
  });

  it("ends the wait for the first file, and for a worker that does not start", async () => {
    // A result without its model ends the worker and leaves the panel open, so the next command loads all over again.
    const leaveOnlyThePanel = async () => {
      FakeWorker.answer = (message, worker) => { worker.show(message, report("128.4 ppm")); worker.settle(message, MODEL_MISSING); };
      expect((await run(CARBON)).result).toEqual(MODEL_MISSING);
      expect(shown()).toEqual(["128.4 ppm"]);
    };
    await mount();
    await leaveOnlyThePanel();
    get.mockImplementationOnce(() => new Promise(() => undefined));
    const noFile = await ask(CARBON);
    expect([noFile.result, loading.at(-1)]).toEqual([undefined, true]);
    await settle(() => view.closePanel());
    expect([noFile.result, loading.at(-1)]).toEqual([CANCELED, false]);
    expect(get.mock.lastCall![1]!.signal!.aborted).toBe(true);
    expect(FakeWorker.made).toHaveLength(1);

    await leaveOnlyThePanel();
    FakeWorker.starts = "never";
    const noStart = await ask(CARBON);
    expect([noStart.result, loading.at(-1)]).toEqual([undefined, true]);
    await settle(() => view.closePanel());
    expect([noStart.result, loading.at(-1)]).toEqual([CANCELED, false]);
    FakeWorker.starts = true;
    await leaveOnlyThePanel();
    expect(FakeWorker.made.map(worker => worker.terminated)).toEqual([true, true, true, true]);
    expectNoErrorShown();
  });

  it("is not needed when the window goes: a hanging download or first file ends with it", async () => {
    await mount();
    const download = await ask(CARBON);
    await settle(() => root.render(null));
    expect(download.result).toEqual(CANCELED);
    expect(FakeWorker.made.map(worker => worker.terminated)).toEqual([true]);
    get.mockImplementationOnce(() => new Promise(() => undefined));
    await mount();
    const file = await ask(CARBON);
    await settle(() => root.render(null));
    expect(file.result).toEqual(CANCELED);
    expect(FakeWorker.made).toHaveLength(1);
    expect(loading.at(-1)).toBe(false);
    expectNoErrorShown();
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
  it("lets only the newest request set the text when a file is hidden and read again", async () => {
    const late: Array<(response: Response | Error) => void> = [];
    get.mockImplementation(() => new Promise<Response>((resolve, reject) => {
      late.push(answer => (answer instanceof Error ? reject(answer) : resolve(answer)));
    }));
    await open();
    const label = "The plugin's code: MIT License";
    await act(async () => button(`Read the file: ${label}`).click());
    await act(async () => button(`Hide the file: ${label}`).click());
    await act(async () => button(`Read the file: ${label}`).click());
    expect(late).toHaveLength(2);
    await act(async () => late[1]!(new Response("MIT text")));
    expect(container.querySelector("pre")!.textContent).toBe("MIT text");
    await act(async () => late[0]!(new TypeError("offline")));
    expect(container.querySelector("pre")!.textContent).toBe("MIT text");
  });
  it("shows nothing of it in the normal build", async () => {
    demo.on = false;
    await open();
    expect(container.textContent).not.toContain("NMR Shift Predictor");
    expect(container.querySelector("h2#about-section-2")!.textContent).toBe("Open-source components and provenance");
  });
});
