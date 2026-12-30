// @vitest-environment jsdom
import { createEmptyDocument, readModel3d, withModel3d, type ChemDraftDocument, type DocumentObject, type Model3dShow, type MoleculeObject } from "@chemdraft/chem-core";
import { nativeMoleculeRings } from "@chemdraft/layout-engine";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storedModelFor, storedModelMolecule } from "../../../packages/chem-core/src/__fixtures__/model3d/storedModelDocument";
import { objectShiftRotationHandles } from "./documentWindow/canvas/rotationHandles";
import { createPhase4Document, insertNativeArtGraphicObject, insertNativeTemplateMolecule } from "./documentWorkflow";
import { MainWindow } from "./MainWindow";
import { LIVE_OPEN_MS, type LiveModel3dOptions } from "./model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, manualTime, settle } from "./model3d/liveModelTestKit";
import { modifierHint, type ModifierHintContext } from "./modifierHints";
import { DOM_COMMAND_EVENT } from "./window-manager";

const workshopHost = vi.hoisted(() => ({
  sessions: [] as FakeSession[],
  times: [] as ReturnType<typeof manualTime>[]
}));

vi.mock("./model3d", async original => {
  const actual = await original<typeof import("./model3d")>();
  return {
    ...actual,
    LiveModel3d: class extends actual.LiveModel3d {
      constructor(options: LiveModel3dOptions) {
        const time = manualTime();
        workshopHost.times.push(time);
        super({
          ...options, clock: time.clock, scheduleFrame: time.schedule,
          firstShape: fakeFirstShape(), openPull: fakeOpenPull(workshopHost.sessions), stereoCheck: async () => () => undefined
        });
      }
    }
  };
});
vi.mock("./window-manager", async original => ({
  ...await original<typeof import("./window-manager")>(),
  isDesktopRuntime: () => false,
  loadDocumentSession: async () => undefined,
  saveDocumentSession: async () => {},
  loadToolsetLayoutState: async () => undefined,
  listToolsetWindowStates: async () => [],
  setToolbarsMenu: async () => {},
  listenForQuitPromptRequest: async () => () => undefined,
  listenForQuitSettings: async () => () => undefined,
  loadAskToSaveBeforeQuit: () => true,
  setQuitPromptEnabled: async () => undefined
}));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  invoke: vi.fn(async (name: string) => name === "engine3d_status" ? { available: true, source: "bundled", logEnabled: false } : undefined)
}));
vi.mock("./clipboard", async original => ({
  ...await original<typeof import("./clipboard")>(),
  writeClipboardItems: async () => ({ ok: true, written: ["text/plain"], failed: [], warnings: [] }),
  writeClipboardText: async () => true,
  writeClipboardTextItems: async () => true
}));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

const idle: ModifierHintContext = { activeTool: "tool.select", interaction: "idle", hasSelection: false };

describe.each(["macos", "windows"] as const)("modifier hints on %s", (platform) => {
  const shift = platform === "macos" ? "⇧" : "Shift";
  const alt = platform === "macos" ? "⌥" : "Alt";
  const primary = platform === "macos" ? "⌘" : "Ctrl";
  const hint = (context: Partial<ModifierHintContext>, held = {}) => modifierHint({ ...idle, ...context }, held, platform);

  it("shows selection handles and their held state, without inventing group rotate reveal", () => {
    expect(hint({ hasSelection: true })).toBe(`${shift}: show rotate handles`);
    expect(hint({ hasSelection: true }, { shiftKey: true })).toBe(`Rotate handles shown — release ${shift} to hide handles`);
    expect(hint({ hasSelection: true, selectionHandles: "none" })).toBe("");
    expect(hint({ hasSelection: true, selectionHandles: "tilt" })).toBe(`${shift}: show 3D tilt handles`);
    expect(hint({ hasSelection: true, selectionHandles: "tilt" }, { shiftKey: true })).toBe(`3D tilt handles shown — release ${shift} to hide handles`);
    expect(hint({ hasSelection: true, activeTool: "tool.lasso" })).toContain("show rotate handles");
  });

  it.each([
    ["2D", undefined, "rotate-and-tilt"],
    ["2D with a stored model", "2d", "rotate-and-tilt"],
    ["3D only", "3d", "rotate"],
    ["Both", "both", "rotate-and-tilt"]
  ] as const)("matches the revealed handles for a molecule shown as %s, with and without Shift", (_label, show, expectedHandles) => {
    const molecule = show === undefined ? storedModelMolecule : withModel3d(storedModelMolecule, { ...storedModelFor(), show });
    const selectionHandles = objectShiftRotationHandles(molecule);
    expect(selectionHandles).toBe(expectedHandles);
    const available = selectionHandles === "rotate-and-tilt" ? "show rotate/3D tilt handles" : "show rotate handles";
    const active = selectionHandles === "rotate-and-tilt" ? "Rotate/3D tilt handles shown" : "Rotate handles shown";
    expect(hint({ hasSelection: true, selectionHandles })).toBe(`${shift}: ${available}`);
    expect(hint({ hasSelection: true, selectionHandles }, { shiftKey: true })).toBe(`${active} — release ${shift} to hide handles`);
  });

  it("uses the same handle decision for art, pictures, text and tables", () => {
    const rectangle = { id: "art", type: "graphic", graphicKind: "rect", x: 0, y: 0, width: 20, height: 10,
      rotation: 0, style: {}, data: {} } as const;
    expect(objectShiftRotationHandles(rectangle)).toBe("rotate-and-tilt");
    expect(objectShiftRotationHandles({ ...rectangle, graphicKind: "image" })).toBe("rotate-and-tilt");
    expect(objectShiftRotationHandles({ ...rectangle, graphicKind: "path", data: { artPathKind: "freehand" } })).toBe("rotate");
    expect(objectShiftRotationHandles({ type: "text" } as DocumentObject)).toBe("rotate");
    expect(objectShiftRotationHandles({ type: "table" } as DocumentObject)).toBe("none");
  });

  it("describes exact 15° rotation when Shift is pressed and released", () => {
    expect(hint({ interaction: "rotate-drag" })).toBe(`${shift}: snap to 15° steps`);
    expect(hint({ interaction: "rotate-drag" }, { shiftKey: true })).toBe(`Snapping to 15° — release ${shift} for free rotation`);
  });

  it("describes default placement snapping and Alt/Option free placement", () => {
    expect(hint({ interaction: "placement-drag" })).toBe(`Snaps to 15° · ${alt}: free angle`);
    expect(hint({ interaction: "placement-drag" }, { altKey: true })).toBe(`Free angle — release ${alt} to snap to 15°`);
    expect(hint({ interaction: "placement-drag" }, { shiftKey: true, altKey: true })).toContain("Free angle");
  });

  it("offers no angle snap hint for flexible-chain placement", () => {
    expect(hint({ activeTool: "tool.chainFlexible", interaction: "placement-drag" })).toBe("");
    expect(hint({ activeTool: "tool.chainFlexible", interaction: "placement-drag" }, { altKey: true })).toBe("");
  });

  it("describes independent stretching and proportional resizing", () => {
    expect(hint({ interaction: "resize-drag" })).toBe(`${shift}: stretch width and height independently`);
    expect(hint({ interaction: "resize-drag" }, { shiftKey: true })).toContain(`release ${shift} for proportional resizing`);
  });

  it.each(["marquee", "lasso"] as const)("describes %s selection and Alt precedence", (interaction) => {
    expect(hint({ interaction })).toBe(`${shift}: add to selection · ${alt}: subtract from selection`);
    expect(hint({ interaction }, { shiftKey: true })).toContain("Adding to selection");
    expect(hint({ interaction }, { altKey: true })).toContain("Subtracting from selection");
    expect(hint({ interaction }, { shiftKey: true, altKey: true })).not.toContain("Adding to selection");
    expect(hint({ interaction }, { shiftKey: true, altKey: true })).toContain("to add to selection");
    expect(hint({ interaction, activeTool: "tool.eraser" }, { shiftKey: true, altKey: true })).toBe("");
  });

  it("keeps a latched subtracting lasso accurate after Alt release", () => {
    expect(hint({ interaction: "lasso", lassoSubtracting: true })).toBe(`Subtracting from selection (${alt} used during lasso)`);
  });

  it("describes click toggling, region addition and molecule subtraction", () => {
    expect(hint({ hoverTarget: "molecule" })).toContain(`${shift}: click to toggle selection · ${alt}: subtract from selection`);
    expect(hint({ hoverTarget: "object" })).not.toContain("subtract");
    expect(hint({ hoverTarget: "empty" })).toContain(`${shift}: add to selection`);
  });

  it("reveals the arrow size box across tools", () => {
    expect(hint({ activeTool: "tool.art.arrow", hoverTarget: "arrow" })).toContain(`${shift}: show arrow rotate/resize handles`);
    expect(hint({ hoverTarget: "arrow" }, { shiftKey: true })).toContain("Arrow rotate/resize handles shown");
  });

  it("describes opposite Shift sizing policies for resonance and equilibrium arrowheads", () => {
    const context = { interaction: "arrowhead-drag", twoArrowheads: true } as const;
    expect(hint(context)).toBe(`${shift}: resize one arrowhead`);
    expect(hint(context, { shiftKey: true })).toContain(`release ${shift} to resize both arrowheads`);
    expect(hint({ ...context, dualShaftArrow: true })).toBe(`${shift}: resize both arrowheads`);
    expect(hint({ ...context, dualShaftArrow: true }, { shiftKey: true })).toContain(`release ${shift} to resize one arrowhead`);
    expect(hint({ interaction: "arrowhead-drag" })).toBe("");
  });

  it("describes tape-measure angles before and during a drag", () => {
    expect(hint({ activeTool: "tool.art.measure" })).toBe(`${shift}: constrain to 45° angles`);
    expect(hint({ interaction: "measure-drag" }, { shiftKey: true })).toContain(`release ${shift} for any angle`);
  });

  it("describes full eyedropper appearance sampling", () => {
    expect(hint({ activeTool: "tool.art.eyedropper" })).toBe(`${alt}: copy full art appearance`);
    expect(hint({ activeTool: "tool.art.eyedropper" }, { altKey: true })).toContain(`release ${alt} to copy fill or stroke only`);
  });

  it("uses the platform primary modifier for wheel zoom", () => {
    expect(hint({ activeTool: "tool.bond", hoverTarget: "empty" })).toBe(`${primary} + wheel: zoom`);
    expect(hint({ activeTool: "tool.bond", hoverTarget: "empty" }, platform === "macos" ? { metaKey: true } : { ctrlKey: true }))
      .toBe(`${primary} held + wheel: zoom`);
  });

  it.each(["move-drag", "bond-drag", "other-drag"] as const)("does not invent modifiers during %s", (interaction) => {
    expect(hint({ interaction, hasSelection: true, hoverTarget: "molecule" }, { shiftKey: true, altKey: true })).toBe("");
  });

  it("is empty when nothing applies or an inline editor owns focus", () => {
    expect(hint({})).toBe("");
    expect(hint({ activeTool: "tool.bond" })).toBe("");
    expect(hint({ interaction: "rotate-drag", inlineEditing: true }, { shiftKey: true })).toBe("");
    expect(hint({ hasSelection: true, selectionHandles: "rotate-and-tilt", inlineEditing: true })).toBe("");
    expect(hint({ hasSelection: true, selectionHandles: "rotate-and-tilt", inlineEditing: true }, { shiftKey: true })).toBe("");
  });

  it("never puts Mac glyphs in Windows hints", () => {
    const text = hint({ hasSelection: true, hoverTarget: "molecule" });
    if (platform === "windows") expect(text).not.toMatch(/[⇧⌥⌘]/);
    else expect(text).toContain("⌘");
  });
});


describe("rendered selection handle hints", () => {
  let container: HTMLDivElement;
  let root: Root;
  let originalPlatform: string;

  beforeEach(() => {
    originalPlatform = navigator.platform;
    Object.defineProperty(navigator, "platform", { configurable: true, value: "Win32" });
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    workshopHost.sessions.length = workshopHost.times.length = 0;
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    Element.prototype.hasPointerCapture = () => false;
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    workshopHost.sessions.length = workshopHost.times.length = 0;
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, "platform", { configurable: true, value: originalPlatform });
    delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  });

  const hint = () => container.querySelector("[data-modifier-hint]")?.textContent ?? "";
  const handles = () => [...container.querySelectorAll("[data-selection-rotate-handle], [data-selection-tilt3d-handle]")];
  const hiddenByWorkshop = (element: Element): boolean => {
    const rules = (document.querySelector("style[data-workshop3d-hidden]")?.textContent ?? "").split("\n")
      .map(rule => rule.slice(0, rule.indexOf("{"))).filter(Boolean);
    for (let node: Element | null = element; node; node = node.parentElement) {
      if (rules.some(selector => node!.matches(selector))) return true;
    }
    return false;
  };
  const visibleHandles = () => handles().filter(handle => !hiddenByWorkshop(handle));
  const selectedPart = () => window.__CHEMDRAFT_AGENT__!.snapshot().selectedNativeMoleculePart as { kind?: string } | undefined;

  async function mount(initial: ChemDraftDocument, nativePalette = true) {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: initial, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette, shortcutPlatform: "windows"
    })));
    const { width, height } = initial.pages[0]!;
    container.querySelector<HTMLElement>(".page")!.getBoundingClientRect = () => ({
      x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height, toJSON: () => ({})
    });
    await act(async () => { await Promise.resolve(); });
  }

  async function shift(down: boolean) {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", {
        key: "Shift", shiftKey: down, bubbles: true, cancelable: true
      }));
    });
  }

  async function command(commandId: string) {
    await act(async () => window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  }

  async function finishOpening() {
    await act(async () => {
      await settle();
      workshopHost.times.forEach(time => time.frame(0));
      workshopHost.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
      workshopHost.sessions.forEach(session => session.converge());
      workshopHost.times.forEach(time => time.frame());
      await settle();
    });
  }

  function modelDocument(show: Model3dShow): ChemDraftDocument {
    const molecule = withModel3d(storedModelMolecule, { ...storedModelFor(), show });
    const empty = createEmptyDocument({ title: `Model ${show}`, now: "2026-12-28T08:00:00.000Z", pageId: "p" });
    return { ...empty, pages: [{ ...empty.pages[0]!, objects: [molecule] }], selection: { pageId: "p", objectIds: [molecule.id] } };
  }

  async function expectModelShow(show: Model3dShow) {
    await vi.waitFor(() => {
      const object = window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!.objects[0] as MoleculeObject;
      const read = readModel3d(object);
      expect(read.status === "current" && read.model.show).toBe(show);
    });
  }

  it("follows the Workshop hiding rule from a stored 3D-only model through live 3D and Both", async () => {
    await mount(modelDocument("3d"));

    // The stored model is still preparing its live view, so its drawing frame remains visible.
    expect(visibleHandles()).toHaveLength(0);
    expect(hint()).toBe("Shift: show rotate handles");
    await shift(true);
    expect(handles()).toHaveLength(1);
    expect(visibleHandles()).toHaveLength(1);
    expect(hint()).toBe("Rotate handles shown — release Shift to hide handles");
    await shift(false);

    await finishOpening();
    await expectModelShow("3d");
    expect(hint()).toBe("");
    await shift(true);
    // The handle remains in the DOM; the Workshop's own rule hides its whole frame.
    expect(handles()).toHaveLength(1);
    expect(visibleHandles()).toHaveLength(0);
    expect(hint()).toBe("");
    await shift(false);
    expect(hint()).toBe("");

    await command("structure.model3d.showBoth");
    await finishOpening();
    await expectModelShow("both");
    expect(hint()).toBe("Shift: show rotate/3D tilt handles");
    await shift(true);
    expect(handles()).toHaveLength(2);
    expect(visibleHandles()).toHaveLength(2);
    expect(hint()).toBe("Rotate/3D tilt handles shown — release Shift to hide handles");
    await shift(false);

    await command("structure.model3d.show3d");
    await finishOpening();
    await expectModelShow("3d");
    expect(hint()).toBe("");
    await shift(true);
    expect(handles()).toHaveLength(1);
    expect(visibleHandles()).toHaveLength(0);
    expect(hint()).toBe("");
    await shift(false);

    await command("tool.lasso");
    await vi.waitFor(() => expect(container.querySelector("[data-workshop3d-live]")).toBeNull());
    expect(hint()).toBe("Shift: show rotate handles");
    await shift(true);
    expect(handles()).toHaveLength(1);
    expect(visibleHandles()).toHaveLength(1);
    expect(hint()).toBe("Rotate handles shown — release Shift to hide handles");
  });

  it("says nothing about transform handles while a molecule's gradient controls occupy the frame", async () => {
    const placed = insertNativeTemplateMolecule(createPhase4Document("Gradient hint"), { x: 300, y: 300 }, "benzene");
    const molecule = placed.pages[0]!.objects[0] as MoleculeObject;
    const gradient = {
      ...molecule,
      style: {
        ...molecule.style,
        fillPaint: {
          kind: "linear-gradient" as const, units: "object" as const, x1: 0, y1: 0, x2: 1, y2: 1,
          stops: [{ offset: 0, color: "#ffb347" }, { offset: 1, color: "#ef6c00" }]
        }
      }
    };
    await mount({ ...placed, pages: [{ ...placed.pages[0]!, objects: [gradient] }] });
    expect(container.querySelector("[data-graphic-gradient-handle]")).not.toBeNull();
    expect(hint()).toBe("");
    await shift(true);
    expect(handles()).toHaveLength(0);
    expect(hint()).toBe("");
  });

  it("does not fall back from a selected ring to its host molecule", async () => {
    const placed = insertNativeTemplateMolecule(createPhase4Document("Ring hint"), { x: 300, y: 300 }, "benzene");
    const molecule = placed.pages[0]!.objects[0] as MoleculeObject;
    const ring = nativeMoleculeRings(molecule)[0]!;
    await mount({ ...placed, selection: { ...placed.selection, objectIds: [] } }, false);
    await command("view.toggleRingInspector");
    const target = container.querySelector(`[data-ring-hit-key="${ring.ringKey}"]`)!;
    await act(async () => {
      for (const type of ["pointerdown", "pointerup"]) {
        const event = new MouseEvent(type, {
          bubbles: true, cancelable: true, button: 0, buttons: type === "pointerdown" ? 1 : 0,
          clientX: ring.center.x, clientY: ring.center.y
        });
        Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
        target.dispatchEvent(event);
      }
    });
    expect(selectedPart()?.kind).toBe("ring");
    expect(hint()).not.toMatch(/rotate|3D tilt/);
    await shift(true);
    expect(handles()).toHaveLength(0);
    expect(hint()).not.toMatch(/rotate|3D tilt/);
  });

  it("does not describe Shift revealing orbital handles that are already visible", async () => {
    const placed = insertNativeArtGraphicObject(createPhase4Document("Orbital hint"), { x: 320, y: 300 }, "tool.sOrbital");
    await mount(placed);
    expect(handles()).toHaveLength(2);
    expect(visibleHandles()).toHaveLength(2);
    expect(hint()).toBe("");
    await shift(true);
    expect(handles()).toHaveLength(2);
    expect(visibleHandles()).toHaveLength(2);
    expect(hint()).toBe("");
    await shift(false);
    expect(handles()).toHaveLength(2);
    expect(hint()).toBe("");
  });
});
