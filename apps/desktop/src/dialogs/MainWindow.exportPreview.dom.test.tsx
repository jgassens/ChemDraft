// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MainWindow, createDefaultExportDialogState } from "../MainWindow";
import { desktopExportFormatDescriptors } from "../desktopExportFormats";
import { updateExportDialogFormat } from "./ExportForm";
import { applyNativeChainTool, createPhase4Document, selectDocumentObjects } from "../documentWorkflow";
import { saveExportPreviewEnabled } from "../exportPreviewSettings";
import { MemoryStorage } from "../testSupport/memoryStorage";
import { DOM_COMMAND_EVENT, broadcastExportPreviewSettings } from "../window-manager";
import type { ChemDraftAgentBridge } from "../agentBridge";
import type { GraphicObject, MoleculeObject } from "@chemdraft/chem-core";
import { pngBytes } from "../imageDrop/testFixtures";
import type { ExportFrame } from "./exportOptions";
import { DialogCoordinator } from "./DialogCoordinator";
import type { DialogMessage } from "./dialogProtocol";
import type { DialogDelivery } from "./dialogTransport";
import * as atomLabelDraft from "../atomLabelDraft";
import * as workflow from "../documentWorkflow";
import { perfProbe, startPerfProbe } from "../perf/runtime";
import { lastExportDirectory } from "../exportDirectory";

const native = vi.hoisted(() => ({
  snapshot: undefined as DialogMessage | undefined, receive: undefined as ((message: DialogDelivery) => void) | undefined,
  save: vi.fn(), writeTextFile: vi.fn(),
  publish: vi.fn(), invoke: vi.fn(), preferences: vi.fn().mockResolvedValue(undefined), events: new Map<string, (event: { payload: unknown }) => void>()
}));
vi.mock("./dialogTransport", () => ({ nativeDialogTransport: {
  subscribe: async (receive: typeof native.receive) => { native.receive = receive; return () => {}; },
  open: async (snapshot: DialogMessage) => { native.snapshot = snapshot; return { hostId: "host", windowLabel: "dialog-main-export-1" }; },
  publish: native.publish, close: async () => {}
} }));
vi.mock("../nativeFileDialog", () => ({ save: native.save, prewarmNativeFileDialogs: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", async original => ({
  ...await original<typeof import("@tauri-apps/plugin-fs")>(), writeTextFile: native.writeTextFile
}));
vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
// jsdom has no canvas, so replace the webview decoders with a 1 × 1 PNG decoder.
vi.mock("../imageDrop/rasterDecode", async original => {
  const { pngBytes: png } = await import("../imageDrop/testFixtures");
  const browserRasterToPng = vi.fn(async () => ({ png: png(), width: 1, height: 1, sourceWidth: 1, sourceHeight: 1, downscaled: false }));
  const browserDecodeCheck = vi.fn(async () => ({ width: 1, height: 1 }));
  const browserRasterToJpeg = vi.fn(async () => { throw new Error("jsdom has no canvas to scale a JPEG on."); });
  return { ...await original<typeof import("../imageDrop/rasterDecode")>(), browserRasterToPng, browserDecodeCheck, browserRasterToJpeg,
    browserImageDecoders: { rasterToPng: browserRasterToPng, rasterToJpeg: browserRasterToJpeg, decodeCheck: browserDecodeCheck } };
});
vi.mock("../window-manager", async original => ({
  ...await original<typeof import("../window-manager")>(), isDesktopRuntime: () => true,
  loadDocumentSession: async () => undefined, saveDocumentSession: async () => {},
  loadToolsetLayoutState: async () => undefined, listToolsetWindowStates: async () => [],
  setToolbarsMenu: async () => {}, setQuitPromptEnabled: async () => {},
  listenForQuitFlushRequest: async () => () => {}, listenForQuitPromptRequest: async () => () => {}, listenForQuitSettings: async () => () => {}
}));
vi.mock("../window-manager/tauriEvents", async original => {
  const listen = async (name: string, handler: (event: { payload: unknown }) => void) => {
    native.events.set(name, handler); return () => { native.events.delete(name); };
  };
  return { ...await original<typeof import("../window-manager/tauriEvents")>(), listenTauriEvent: listen, listenCurrentWindowEvent: listen };
});
vi.mock("@tauri-apps/api/core", async original => ({ ...await original<typeof import("@tauri-apps/api/core")>(), isTauri: () => false, invoke: native.invoke }));
let root: Root, container: HTMLDivElement;
const bridge = () => (window as Window & { __CHEMDRAFT_AGENT__: ChemDraftAgentBridge }).__CHEMDRAFT_AGENT__;
async function command(commandId: string) {
  await act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
}
async function send(type: "action" | "ready", data: unknown) {
  await act(async () => native.receive!({ senderWindowId: "dialog-main-export-1", windowLabel: "dialog-main-export-1", message: { ...native.snapshot!, requestId: crypto.randomUUID(), type, data } }));
}
beforeEach(async () => {
  lastExportDirectory.current = undefined;
  native.save.mockReset(); native.writeTextFile.mockReset();
  vi.clearAllMocks(); native.publish.mockResolvedValue(undefined); native.invoke.mockResolvedValue(null); native.events.clear();
  vi.stubGlobal("localStorage", new MemoryStorage()); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("MessageChannel", class {
    port1 = { onmessage: () => {}, close() {} };
    port2 = { postMessage: () => { void Promise.resolve().then(() => this.port1.onmessage()); }, close() {} };
  });
  vi.spyOn(window, "focus").mockImplementation(() => {});
  window.history.replaceState(null, "", "/?agentBridge=1");
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  const chain = applyNativeChainTool(createPhase4Document("Preview draft"), { x: 80, y: 300 }, { x: 700, y: 300 });
  await act(async () => root.render(createElement(MainWindow, {
    initialDocument: selectDocumentObjects(chain, chain.pages[0].id, []), initialActiveToolCommandId: "tool.select",
    initialPaletteMode: "hidden", initialCrosshairsVisible: false, initialRulersVisible: false, nativePalette: true
  })));
});
afterEach(() => { lastExportDirectory.current = undefined; perfProbe?.stop(); act(() => root.unmount()); container.remove(); window.history.replaceState(null, "", "/"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([
  { commandId: "view.togglePreferences", ipc: "toggle_preferences_window", label: "preferences" },
  { commandId: "view.toggle3dDebugger", ipc: "toggle_spin3d_debugger_window", label: "spin3d-debugger" }
])("waits for $label destination paint on Rust's reveal (including covered/minimized), and finishes a hide", async ({ commandId, ipc, label }) => {
  const frames = new Map<number, FrameRequestCallback>(); let id = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { frames.set(++id, callback); return id; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(key => { frames.delete(key); });
  await startPerfProbe("preferences-test");
  for (const open of [true, false]) {
    const registrations = () => native.invoke.mock.calls.filter(([name, args]) => name === "perf_log_clock" && args?.nativeOpen?.shownAt !== undefined).length;
    const before = registrations();
    native.invoke.mockImplementation(async (name: string) => name === "perf_log_window_state" ? open ? "visible" : "hidden" : undefined);
    await command(commandId);
    if (!open) expect(registrations()).toBe(before);
    for (const frame of [...frames.values()]) frame(0);
    frames.clear();
    await Promise.resolve();
    if (open) {
      expect((localStorage.getItem("chemdraft.perfLog") ?? "").split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.kind !== "cold-launch")).toEqual([]);
      const request = native.invoke.mock.calls.find(([name, args]) => name === "perf_log_clock" && args?.nativeOpen)?.[1].nativeOpen;
      expect(request?.inputId).toBeDefined();
      const paintedAt = perfProbe!.timestamp()!;
      perfProbe!.remoteCompletion(request.inputId, "window-painted", paintedAt, paintedAt, label, paintedAt);
    }
    const rows = (localStorage.getItem("chemdraft.perfLog") ?? "").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
    expect(rows.at(-1)).toMatchObject({ commandId, doneSignal: open ? "window-painted" : "command-finished" });
    if (open) expect(rows.at(-1).windowShownMs).toEqual(expect.any(Number));
  }
  expect(native.invoke.mock.calls.filter(([name]) => name === ipc)).toEqual([[ipc], [ipc]]);
  expect(native.invoke.mock.calls.filter(([name]) => name === "perf_log_window_state")).toEqual([
    ["perf_log_window_state", { label }], ["perf_log_window_state", { label }]
  ]);
});

it("records Plugin Manager only on real opens through the command handler", async () => {
  const frames = new Map<number, FrameRequestCallback>(); let id = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { frames.set(++id, callback); return id; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(key => { frames.delete(key); });
  await startPerfProbe("plugin-manager-test");
  const paint = async () => { for (const frame of [...frames.values()]) frame(0); frames.clear(); await Promise.resolve(); };
  const surfaces = () => (localStorage.getItem("chemdraft.perfLog") ?? "").trim().split("\n").filter(Boolean)
    .map(line => JSON.parse(line)).filter(row => row.kind === "dialog-open");
  await command("plugins.manage"); await paint();
  await command("plugins.manage"); await paint();
  expect(surfaces()).toHaveLength(1);
  expect(surfaces()[0]).toMatchObject({ commandId: "plugins.manage", extra: { surface: "plugin-manager" } });
  const close = [...document.querySelectorAll<HTMLButtonElement>(".plugin-manager-button")].find(button => button.textContent?.trim() === "Close")!;
  await act(async () => close.click());
  await command("plugins.manage"); await paint();
  expect(surfaces()).toHaveLength(2);
});

it("does not compute content frames or publish preview traffic with the preference off, including drawing edits", async () => {
  const crop = vi.spyOn(workflow, "copyAsScopedDocument");
  await command("export.open"); await send("ready", {});
  expect(native.snapshot).toMatchObject({ dialogKind: "export" });
  expect(native.snapshot!.type === "snapshot" && native.snapshot!.dialogKind === "export" && native.snapshot!.data.frame).toBeUndefined();
  await command("page.orientation.landscape");
  expect(crop).not.toHaveBeenCalled();
  expect(native.publish).not.toHaveBeenCalled();
  await act(async () => { saveExportPreviewEnabled(true); await broadcastExportPreviewSettings(true); });
  expect(crop).toHaveBeenCalled();
  expect(native.publish).toHaveBeenCalledWith("host", expect.objectContaining({ data: expect.objectContaining({ status: "frame" }) }));
});

it.each([false, true])("uses the owner's preference (%s) for stale dialog presentation options", async enabled => {
  await act(async () => { saveExportPreviewEnabled(true); await broadcastExportPreviewSettings(true); });
  await command("export.open"); await send("ready", {});
  if (!enabled) await act(async () => { saveExportPreviewEnabled(false); await broadcastExportPreviewSettings(false); });
  const snapshot = native.snapshot!;
  if (snapshot.type !== "snapshot" || snapshot.dialogKind !== "export") throw new Error("Missing Export snapshot");
  const svg = vi.spyOn(workflow, "exportPhase4Svg");
  await send("action", { action: "export", options: { ...snapshot.data.options, format: "svg", filename: "drawing.svg",
    presentation: { width: 1200, dpi: 300, crop: "content", background: "transparent" } } });
  await vi.waitFor(() => expect(svg).toHaveBeenCalled());
  const exportedOptions = svg.mock.calls.at(-1)![1];
  if (enabled) expect(exportedOptions).toMatchObject({ outputWidth: 101.6, outputUnit: "mm", background: "transparent" });
  else {
    expect(exportedOptions).not.toHaveProperty("outputWidth");
    expect(exportedOptions).not.toHaveProperty("background");
  }
});

it("renders preview from the same pending atom-label flush as export without closing the edit", async () => {
  await act(async () => { saveExportPreviewEnabled(true); await broadcastExportPreviewSettings(true); });
  await command("export.open"); await send("ready", {}); await command("tool.atom");
  const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
  for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) element.getBoundingClientRect = () => rect;
  const molecule = bridge().snapshot().document.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  const atom = molecule.atoms[1];
  // The Atom Label tool opens the label editor on the clicked atom.
  await act(async () => {
    const event = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientX: atom.x, clientY: atom.y, buttons: 1 });
    Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    container.querySelector(`[data-object-id="${molecule.id}"]`)!.dispatchEvent(event);
  });
  for (const key of "NMe") {
    const target = document.activeElement ?? document.body;
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await act(async () => { target.dispatchEvent(event); });
    if (!event.defaultPrevented && target instanceof HTMLInputElement) {
      const value = target.value + key;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(target, value);
        target.dispatchEvent(new Event("input", { bubbles: true })); target.setSelectionRange(value.length, value.length);
      });
    }
  }
  expect(container.querySelector<HTMLInputElement>('[data-atom-label-editor="true"]')?.value).toBe("NMe");
  const finish = vi.spyOn(atomLabelDraft, "restoreAtomLabelDraft");
  const svg = vi.spyOn(workflow, "exportPhase4Svg");
  const snapshot = native.snapshot!;
  if (snapshot.type !== "snapshot" || snapshot.dialogKind !== "export") throw new Error("Missing Export snapshot");
  await send("action", { action: "preview", options: { ...snapshot.data.options, format: "svg", filename: "drawing.svg" } });
  await vi.waitFor(() => expect(native.publish).toHaveBeenCalledWith("host", expect.objectContaining({ data: expect.objectContaining({ status: "preview" }) })));
  expect(finish).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ draft: "NMe" }));
  const source = svg.mock.calls.at(-1)![0];
  expect(source.pages[0].objects.find(object => object.type === "molecule")).toEqual(bridge().snapshot().document.pages[0].objects.find(object => object.type === "molecule"));
  expect(container.querySelector<HTMLInputElement>('[data-atom-label-editor="true"]')?.value).toBe("NMe");
});

it.each(["macos", "windows"] as const)("passes a single extension to the native save box for every format on %s", async platform => {
  const folder = platform === "macos" ? "/Users/me/Figures/" : "C:\\Figures\\";
  native.save.mockResolvedValue(null);
  await command("export.open"); await send("ready", {});
  const snapshot = native.snapshot!;
  if (snapshot.type !== "snapshot" || snapshot.dialogKind !== "export") throw new Error("Missing Export snapshot");
  for (const descriptor of desktopExportFormatDescriptors.filter(descriptor => descriptor.status === "implemented")) {
    const expected = `colours.${descriptor.extensions[0]}`;
    for (const savedPath of [undefined, `${folder}colours.CDXML`]) {
      const initial = createDefaultExportDialogState(createPhase4Document("colours.cdxml"), folder, savedPath);
      expect(initial.filename).toBe("colours.pdf");
      expect(updateExportDialogFormat(initial, descriptor.id).filename).toBe(expected);
    }
    // Exercise the real destination handler, including an old source suffix in a picker hint.
    for (const destinationPath of [undefined, `${folder}colours.cdxml`]) {
      lastExportDirectory.current = folder;
      await send("action", { action: "chooseDestination", options: { ...snapshot.data.options, format: descriptor.id, filename: "colours.cdxml", destinationPath } });
      expect(native.save).toHaveBeenLastCalledWith({
        title: `Export ${descriptor.menuLabel}`,
        defaultPath: `${destinationPath ? folder : `${folder.slice(0, -1)}/`}colours.${descriptor.extensions[0]}`,
        filters: [{ name: descriptor.menuLabel, extensions: [...descriptor.extensions] }]
      }, expect.any(String));
    }
  }
  // Export without a location also proposes a filename before opening the same native box.
  await send("action", { action: "export", options: { ...snapshot.data.options, format: "svg", filename: "colours.cdxml" } });
  expect(native.save).toHaveBeenLastCalledWith(expect.objectContaining({
    defaultPath: `${folder.slice(0, -1)}/colours.svg`
  }), expect.any(String));
});

it.each(["failed", "cancelled", "saved"] as const)("updates the shared export folder only after a document write succeeds (%s)", async outcome => {
  lastExportDirectory.current = "/previous/exports";
  native.save.mockResolvedValue("/chosen/drawing.svg");
  if (outcome === "failed") native.writeTextFile.mockRejectedValue(new Error("disk full"));
  else native.writeTextFile.mockImplementation(async () => {
    expect(lastExportDirectory.current).toBe("/previous/exports");
  });
  await command("export.open"); await send("ready", {});
  const snapshot = native.snapshot!;
  if (snapshot.type !== "snapshot" || snapshot.dialogKind !== "export") throw new Error("Missing Export snapshot");
  const options = { ...snapshot.data.options, format: "svg", filename: "drawing.svg" };
  await send("action", { action: "chooseDestination", options });
  await vi.waitFor(() => expect(native.publish).toHaveBeenCalledWith("host", expect.objectContaining({ data: expect.objectContaining({ status: "picked" }) })));
  expect(lastExportDirectory.current).toBe("/previous/exports");
  native.publish.mockClear();
  if (outcome === "cancelled") {
    await send("action", { action: "cancel" });
    expect(native.writeTextFile.mock.calls.some(([path]) => path === "/chosen/drawing.svg")).toBe(false);
    expect(lastExportDirectory.current).toBe("/previous/exports");
    return;
  }
  await send("action", { action: "export", options: { ...options, destinationPath: "/chosen/drawing.svg" } });
  await vi.waitFor(() => expect(native.publish).toHaveBeenCalledWith("host", expect.objectContaining({ data: expect.objectContaining({ status: outcome === "failed" ? "error" : "exported" }) })));
  expect(native.writeTextFile).toHaveBeenCalledWith("/chosen/drawing.svg", expect.any(String));
  expect(lastExportDirectory.current).toBe(outcome === "saved" ? "/chosen" : "/previous/exports");
});
// A committed picture drop republishes the Export frame, even when the drawing's bounds are unchanged.
it("publishes a new preview frame for a committed picture drop, drops a stale preview, and exports the picture", async () => {
  await act(async () => { saveExportPreviewEnabled(true); await broadcastExportPreviewSettings(true); });
  const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
  for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) element.getBoundingClientRect = () => rect;
  const canvas = container.querySelector<HTMLElement>(".canvas-region")!;
  vi.spyOn(canvas, "clientWidth", "get").mockReturnValue(rect.width);
  vi.spyOn(canvas, "clientHeight", "get").mockReturnValue(rect.height);
  await command("export.open"); await send("ready", {});
  const snapshot = native.snapshot!;
  if (snapshot.type !== "snapshot" || snapshot.dialogKind !== "export") throw new Error("Missing Export snapshot");
  const published = (status: string) => native.publish.mock.calls.map(([, message]) => message as DialogMessage)
    .filter(message => message.type === "result" && (message.data as { status?: string }).status === status);
  const frames = () => published("frame").map(message => (message.data as { frame: ExportFrame }).frame);
  const openingFrame = snapshot.data.frame!;
  expect(openingFrame).toBeDefined();
  native.publish.mockClear();

  // A preview is requested and is still rendering when the drop commits.
  const render = workflow.exportPhase4Svg;
  const svg = vi.spyOn(workflow, "exportPhase4Svg");
  const isDeliveryFor = (value: unknown, id: string): value is DialogDelivery =>
    typeof value === "object" && value !== null && "message" in value
    && typeof value.message === "object" && value.message !== null && "requestId" in value.message
    && value.message.requestId === id;
  const receive = vi.spyOn(DialogCoordinator.prototype, "receive");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const rendering = new Promise<void>(resolve => { entered = resolve; });
  svg.mockImplementationOnce(async (...args) => { entered(); await gate; return render(...args); });
  const options = { ...snapshot.data.options, format: "svg" as const, filename: "drawing.svg" };
  const requestId = "held-preview";
  try {
  await act(async () => {
    void native.receive!({ senderWindowId: "dialog-main-export-1", windowLabel: "dialog-main-export-1",
      message: { ...snapshot, requestId, type: "action", data: { action: "preview", options } } });
  });
  await rendering;
  const callIndex = receive.mock.calls.findIndex(([delivery]) => isDeliveryFor(delivery, requestId));
  expect(callIndex).toBeGreaterThanOrEqual(0);
  const heldReceive = receive.mock.results[callIndex]!.value;

  // A 1 × 1 picture dropped inside the chain's bounds: the content frame keeps its size.
  const chain = structuredClone(bridge().snapshot().document.pages[0].objects);
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", { value: { files: [{ name: "inside.png", size: pngBytes().length,
    arrayBuffer: async () => pngBytes().slice().buffer as ArrayBuffer }], types: ["Files"] } });
  const client = bridge().resolvePoint({ page: { x: 390, y: 295 } }).client;
  Object.defineProperties(drop, { clientX: { value: client.x }, clientY: { value: client.y } });
  await act(async () => { canvas.dispatchEvent(drop); });
  const picture = () => bridge().snapshot().document.pages[0].objects
    .find((object): object is GraphicObject => object.type === "graphic" && object.graphicKind === "image");
  await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); expect(picture()).toBeDefined(); },
    { timeout: 10_000, interval: 0 });
  const after = bridge().snapshot().document.pages[0].objects;
  expect(after).toHaveLength(chain.length + 1);
  expect(after.filter(object => object.id !== picture()!.id)).toEqual(chain);
  expect([picture()!.x, picture()!.y]).toEqual([389.5, 294.5]);
  await vi.waitFor(() => expect(frames()).toHaveLength(1));
  const [dropFrame] = frames();
  expect(dropFrame!.revision).toBeGreaterThan(openingFrame.revision!);
  expect(dropFrame!.content).toEqual(openingFrame.content);
  expect(dropFrame!.page).toEqual(openingFrame.page);

  // The preview that started before the drop finishes, but its result is never published.
  release();
  await act(async () => { await heldReceive; });
  expect(published("preview").filter(message => message.requestId === requestId)).toHaveLength(0);
  expect(published("error").filter(message => message.requestId === requestId)).toHaveLength(0);
  expect(frames()).toHaveLength(1);

  // The preview the dialog asks for on the new frame renders the drawing with the picture.
  await send("action", { action: "preview", options });
  await vi.waitFor(() => expect(published("preview")).toHaveLength(1));
  expect(svg.mock.calls.at(-1)![0].pages[0].objects.some(object => object.id === picture()!.id)).toBe(true);

  // And the exported file holds it.
  native.save.mockResolvedValue("/chosen/drawing.svg");
  await send("action", { action: "export", options: { ...options, destinationPath: "/chosen/drawing.svg" } });
  await vi.waitFor(() => expect(published("exported")).toHaveLength(1));
  const written = native.writeTextFile.mock.calls.find(([path]) => path === "/chosen/drawing.svg")?.[1] as string;
  expect(written).toContain("<image");
  expect(written).toContain(btoa(String.fromCharCode(...pngBytes())));
  } finally { release(); }
});
