// @vitest-environment jsdom
// The session restore reads a tab as File > Open reads a file: the + of an old drawing that lies on the H its N now writes slides
// off it (document-workflow-core's test/oldNhSigns.ts), and the tab comes back as it was recorded: clean, with nothing to undo,
// and with its file not written.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChemDraftDocument, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { electronMarkMeetsLabelInk } from "@chemdraft/layout-engine";
import { oldNhDrawing } from "../../../packages/document-workflow-core/test/oldNhSigns";
import { MainWindow } from "./MainWindow";
import { buildDocumentSessionEnvelope, createDocumentSessionSource } from "./documentSession";
import { createPhase4Document } from "./documentWorkflow";
import { MemoryStorage } from "./testSupport/memoryStorage";

const native = vi.hoisted(() => ({ session: undefined as unknown, writes: [] as string[] }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
vi.mock("@tauri-apps/plugin-fs", async original => ({ ...await original<object>(), writeTextFile: async (path: string) => { native.writes.push(path); }, writeFile: async (path: string) => { native.writes.push(path); } }));
vi.mock("./window-manager", async original => {
  const actual = await original<typeof import("./window-manager")>();
  return { ...actual, isDesktopRuntime: () => true, loadDocumentSession: async () => native.session, saveDocumentSession: async () => {},
    loadToolsetLayoutState: async () => undefined, listToolsetWindowStates: async () => [], setToolbarsMenu: async () => {} };
});

let container: HTMLDivElement, root: Root;
beforeEach(() => {
  native.writes = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.spyOn(window, "focus").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  window.history.replaceState(null, "", "/?agentBridge=1");
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/"); delete window.__CHEMDRAFT_AGENT__;
  await new Promise<void>(resolve => setImmediate(resolve));
});

it.each(["macos", "windows", "linux"] as const)("restores an old drawing with its + off the H, clean, with nothing to undo (%s)", async platform => {
  const old = oldNhDrawing("pyrrole", 60), signOf = (document: ChemDraftDocument) => document.pages[0].objects[1] as ElectronMarkObject;
  const meets = (document: ChemDraftDocument) => electronMarkMeetsLabelInk(document.pages[0].objects[0] as MoleculeObject, signOf(document));
  expect(meets(old)).toBe(true);
  native.session = buildDocumentSessionEnvelope(createDocumentSessionSource(old), { path: "/drawings/old.chemdraft", dirty: false }, "old.chemdraft", false);
  await act(async () => root.render(<MainWindow initialDocument={createPhase4Document("Start")} initialActiveToolCommandId="tool.select"
    initialPaletteMode="hidden" initialCrosshairsVisible={false} initialRulersVisible={false} nativePalette shortcutPlatform={platform} />));
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot();
  for (let attempt = 0; attempt < 100 && snapshot().document.pages[0]!.objects.length === 0; attempt += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  const restored = snapshot().document;
  expect(restored.pages[0].objects[0]).toMatchObject({ atoms: (old.pages[0].objects[0] as MoleculeObject).atoms });
  expect(meets(restored)).toBe(false);
  expect(snapshot().file.dirty).toBe(false);
  expect(container.querySelector("main")?.getAttribute("data-can-undo")).toBe("false");
  expect(native.writes, "the drawing's own file is not written").not.toContain("/drawings/old.chemdraft");
});
