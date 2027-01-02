// @vitest-environment jsdom
// One build stamp, read from the mounted window's status row, reaches every place that reports
// which build is running: the agent snapshot, About, runtime-build.json, the perf probe and the
// problem report. The test holds no stamp value and reads no file, so a stamp bump or a move of
// the declaration never needs an edit here.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow, startMainWindowPerfProbe } from "./MainWindow";
import { createPhase4Document, insertNativeTextObject } from "./documentWorkflow";
import { DOM_COMMAND_EVENT } from "./window-manager";
import { setNativePromptProvider } from "./nativePrompt";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { perfHook } from "./perf/runtime";
import { parseDialogMessage } from "./dialogs/dialogProtocol";
import { REPORT_BUG_COMMAND_ID } from "./problemReports";

const native = vi.hoisted(() => ({
  desktop: false,
  writeFile: vi.fn<(path: string, contents: string, options?: unknown) => Promise<void>>(),
  startProbe: vi.fn<(sourceStamp?: string) => Promise<void>>(),
  snapshot: undefined as import("./dialogs/dialogProtocol").DialogMessage | undefined,
  receive: undefined as ((delivery: import("./dialogs/dialogTransport").DialogDelivery) => void) | undefined,
  publish: vi.fn(),
  reportEnvironment: vi.fn<typeof import("./problemReports").currentReportEnvironment>(),
  openReport: vi.fn<typeof import("./problemReports").openProblemReport>()
}));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
vi.mock("./window-manager", async original => ({
  ...await original<typeof import("./window-manager")>(),
  isDesktopRuntime: () => native.desktop,
  loadDocumentSession: async () => undefined,
  saveDocumentSession: async () => {},
  loadToolsetLayoutState: async () => undefined,
  listToolsetWindowStates: async () => [],
  setToolbarsMenu: async () => {},
  listenForQuitPromptRequest: async () => () => {},
  listenForQuitSettings: async () => () => {},
  setQuitPromptEnabled: async () => {}
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", async original => ({
  ...await original<typeof import("@tauri-apps/plugin-fs")>(), writeTextFile: native.writeFile
}));
vi.mock("./perf/runtime", async original => ({
  ...await original<typeof import("./perf/runtime")>(), startPerfProbe: native.startProbe
}));
vi.mock("./dialogs/dialogTransport", () => ({ nativeDialogTransport: {
  subscribe: async (receive: typeof native.receive) => { native.receive = receive; return () => {}; },
  open: async (snapshot: NonNullable<typeof native.snapshot>) => { native.snapshot = snapshot; return { hostId: "host", windowLabel: "dialog-main-about-0" }; },
  publish: native.publish, close: async () => {}
} }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.0.0-test", getIdentifier: async () => "org.chemdraft.desktop" }));
vi.mock("./problemReports", async original => ({
  ...await original<typeof import("./problemReports")>(),
  currentReportEnvironment: native.reportEnvironment, openProblemReport: native.openReport
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe.each([
  ["web", false],
  ["desktop", true]
] as const)("the build stamp in the %s runtime", (_runtime, desktop) => {
  const itWeb = desktop ? it.skip : it;
  const itDesktop = desktop ? it : it.skip;
  let container: HTMLDivElement, root: Root;
  let restorePrompt: () => void;
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot();
  async function command(commandId: string) {
    await act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
  }
  const buildStatusWrites = (fromCall = 0) => native.writeFile.mock.calls.slice(fromCall)
    .filter(([path]) => path === "runtime-build.json")
    .map(([, contents]) => JSON.parse(contents) as Record<string, unknown>);
  /** The stamp as the status row shows it; every other use site is compared with this value. */
  function shownStamp(): string {
    const elements = container.querySelectorAll<HTMLElement>("[data-build-stamp]");
    expect(elements).toHaveLength(1);
    const text = elements[0]!.textContent ?? "";
    const match = /^Build (.+) · test$/.exec(text);
    expect(match).not.toBeNull();
    expect(elements[0]!.title).toBe(text);
    return match![1]!;
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    native.desktop = desktop;
    native.snapshot = undefined; native.receive = undefined;
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    restorePrompt = setNativePromptProvider(async () => "cancel");
    native.writeFile.mockResolvedValue();
    native.startProbe.mockResolvedValue();
    native.publish.mockResolvedValue(undefined);
    native.reportEnvironment.mockImplementation(async (_isDesktop, buildStamp, platform) => ({ appVersion: "0.0.0-test", buildStamp, platform }));
    native.openReport.mockResolvedValue();
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    const source = insertNativeTextObject(createPhase4Document(), { x: 220, y: 200 }, "Original");
    await act(async () => root.render(<MainWindow initialDocument={source} initialActiveToolCommandId="tool.select"
      initialPaletteMode="hidden" initialCrosshairsVisible={false} initialRulersVisible={false} nativePalette={native.desktop}
      shortcutPlatform="macos" />));
  });
  afterEach(async () => {
    restorePrompt(); await act(async () => root.unmount()); container.remove();
    vi.restoreAllMocks(); vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/"); delete window.__CHEMDRAFT_AGENT__;
  });

  it("shows exactly one stamp, with a title equal to its text, within About's limits", () => {
    const stamp = shownStamp();
    expect(stamp.length).toBeGreaterThanOrEqual(1);
    expect(stamp.length).toBeLessThanOrEqual(128);
    expect(stamp).not.toMatch(/[\r\n\0]/);
  });

  it("reports the same stamp in the agent snapshot", () => {
    const stamp = shownStamp();
    expect(snapshot().build).toBe(`${stamp} · test`);
  });

  itWeb("opens the About window with the same stamp", async () => {
    const stamp = shownStamp();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await command("help.about");
    expect(open).toHaveBeenCalledTimes(1);
    const url = new URL(String(open.mock.calls[0]![0]));
    expect(url.searchParams.get("window")).toBe("about");
    expect(url.searchParams.get("buildStamp")).toBe(stamp);
  });

  itWeb("writes no runtime-build.json", async () => {
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    // Wait for the loads a write would need instead of trusting a fixed delay: every pending
    // dynamic import, and the mocked filesystem plugin itself (vi.dynamicImportSettled does not
    // see a mock factory), then the work queued behind them.
    await act(async () => {
      await vi.dynamicImportSettled();
      await import("@tauri-apps/plugin-fs");
      await new Promise(resolve => setTimeout(resolve, 0));
      await vi.dynamicImportSettled();
    });
    expect(native.writeFile.mock.calls.map(([path]) => path)).not.toContain("runtime-build.json");
  });

  itDesktop("writes runtime-build.json with the same stamp on load and on focus", async () => {
    const stamp = shownStamp();
    await vi.waitFor(() => expect(buildStatusWrites().some(status => status.reason === "load")).toBe(true));
    expect(buildStatusWrites().find(status => status.reason === "load")).toMatchObject({
      buildStamp: stamp, bundleStamp: "test", runtime: "desktop", windowLabel: "main", reason: "load"
    });
    // Only writes made after this point count, so a focus record written during start-up cannot
    // stand in for the one the focus event below must produce.
    await act(async () => { await vi.dynamicImportSettled(); });
    const afterLoad = native.writeFile.mock.calls.length;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await vi.waitFor(() => expect(buildStatusWrites(afterLoad).some(status => status.reason === "focus")).toBe(true));
    expect(buildStatusWrites(afterLoad).find(status => status.reason === "focus")).toMatchObject({ buildStamp: stamp, reason: "focus" });
  });

  itWeb("starts the perf probe with the same stamp", () => {
    const stamp = shownStamp();
    // perfHook skips its callback once an earlier hook has failed in this module instance.
    expect(perfHook(() => "on")).toBe("on");
    startMainWindowPerfProbe();
    expect(native.startProbe).toHaveBeenCalledTimes(1);
    expect(native.startProbe).toHaveBeenCalledWith(stamp);
  });

  itDesktop("opens the native About dialog with the same stamp", async () => {
    const stamp = shownStamp();
    await command("help.about");
    await vi.waitFor(() => expect(native.snapshot).toMatchObject({ dialogKind: "about" }));
    expect(native.snapshot).toMatchObject({ dialogKind: "about", type: "snapshot", data: { buildStamp: stamp } });
    expect(parseDialogMessage(native.snapshot)).toBeDefined();
  });

  itWeb("drafts a bug report with the same stamp", async () => {
    const stamp = shownStamp();
    await command(REPORT_BUG_COMMAND_ID);
    await vi.waitFor(() => expect(native.reportEnvironment).toHaveBeenCalled());
    expect(native.reportEnvironment.mock.calls[0]![1]).toBe(`${stamp} · test`);
    await vi.waitFor(() => expect(native.openReport).toHaveBeenCalledTimes(1));
  });
});
