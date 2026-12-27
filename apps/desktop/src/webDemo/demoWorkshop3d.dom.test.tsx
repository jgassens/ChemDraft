// @vitest-environment jsdom
// The demo's document window: the 3D command opens the Workshop on the page, and the app gives the live model no
// engine rule of its own (demoWorkshop3d.test.ts shows that rule saying yes).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { structureInteractive3dCommandId } from "../commands";
import { createPhase4Document, insertNativeSingleBondMolecule } from "../documentWorkflow";
import { MainWindow } from "../MainWindow";
import type { LiveModel3dOptions } from "../model3d";
import { fakeFirstShape, fakeOpenPull, settle, type FakeSession } from "../model3d/liveModelTestKit";
import { MemoryStorage } from "../testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "../window-manager";

const host = vi.hoisted(() => ({ options: [] as LiveModel3dOptions[], sessions: [] as FakeSession[] }));
vi.mock("./flag", () => ({ WEB_DEMO: true }));
vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));
vi.mock("../model3d", async original => {
  const actual = await original<typeof import("../model3d")>();
  return {
    ...actual,
    LiveModel3d: class extends actual.LiveModel3d {
      constructor(options: LiveModel3dOptions) {
        host.options.push(options);
        // jsdom has no workers: the shape and the engine session are stand-ins.
        super({ ...options, firstShape: fakeFirstShape(), openPull: fakeOpenPull(host.sessions), stereoCheck: async () => () => undefined });
      }
    }
  };
});
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("__WEB_DEMO_LABEL__", "preview");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("opens the 3D Workshop on the page from the 3D command", async () => {
  const source = insertNativeSingleBondMolecule(createPhase4Document(), { x: 300, y: 300 });
  await act(async () => root.render(<MainWindow initialDocument={source} initialActiveToolCommandId="tool.select"
    initialPaletteMode="hidden" initialCrosshairsVisible={false} initialRulersVisible={false} nativePalette={false}
    shortcutPlatform="windows" />));
  await act(async () => {
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId: structureInteractive3dCommandId } }));
    await settle();
  });
  await vi.waitFor(() => expect(container.querySelector("[data-workshop3d-live]")).not.toBeNull());
  expect(host.options).toHaveLength(1);
  expect(host.options[0]!.openPull).toBeUndefined();
  expect(host.options[0]!.pullOptions?.engineStatus).toBeUndefined();
  await vi.waitFor(() => expect(host.sessions).toHaveLength(1));
});
