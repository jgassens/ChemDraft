// @vitest-environment jsdom
// 3D Workshop in the main window on drawings with a metal: a zinc complex opens and keeps its drawing, its panel says
// when the shape around zinc is an estimate, and a drawing the zinc rules refuse opens nothing and says why.
import { invoke } from "@tauri-apps/api/core";
import { createEmptyDocument, readModel3d, withoutModel3d, type MoleculeObject } from "@chemdraft/chem-core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "../../MainWindow";
import { LIVE_OPEN_MS, type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import { ZincDrawing, twoZincCore, zincWith, zincWithFourWaters } from "../../model3d/zincTestKit";
import { DOM_COMMAND_EVENT } from "../../window-manager";

const host = vi.hoisted(() => ({ sessions: [] as FakeSession[], times: [] as ReturnType<typeof manualTime>[] }));

vi.mock("../../plugins/pluginPanelInputFocus", () => ({
  installPluginPanelInputFocus: () => () => undefined, listenPanelDeactivation: () => () => undefined
}));
vi.mock("../../plugins/pluginPanelPointerFeed", () => ({ installPluginPanelPointerFeed: () => () => undefined }));
vi.mock("../../model3d", async original => {
  const actual = await original<typeof import("../../model3d")>();
  return {
    ...actual,
    LiveModel3d: class extends actual.LiveModel3d {
      constructor(options: LiveModel3dOptions) {
        const time = manualTime();
        host.times.push(time);
        super({
          ...options, clock: time.clock, scheduleFrame: time.schedule, firstShape: fakeFirstShape(),
          openPull: fakeOpenPull(host.sessions), stereoCheck: async () => () => undefined
        });
      }
    }
  };
});
vi.mock("../../window-manager", async original => ({
  ...await original<typeof import("../../window-manager")>(),
  isDesktopRuntime: () => false,
  loadDocumentSession: async () => undefined,
  saveDocumentSession: async () => undefined,
  loadToolsetLayoutState: async () => undefined,
  listToolsetWindowStates: async () => [],
  setToolbarsMenu: async () => {}
}));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn()
}));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

describe("3D Workshop on a drawing with a metal", () => {
  let container: HTMLDivElement;
  let root: Root;
  const captureMethods = {
    set: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture,
    has: Element.prototype.hasPointerCapture
  };

  beforeEach(() => {
    host.sessions.length = host.times.length = 0;
    (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    Element.prototype.hasPointerCapture = () => false;
    vi.mocked(invoke).mockReset().mockImplementation(async name =>
      name === "engine3d_status" ? { available: true, source: "bundled", logEnabled: false } : undefined);
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await act(async () => root.unmount());
    container.remove();
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
    Element.prototype.setPointerCapture = captureMethods.set;
    Element.prototype.releasePointerCapture = captureMethods.release;
    Element.prototype.hasPointerCapture = captureMethods.has;
    vi.unstubAllGlobals();
    delete (globalThis as ActGlobal).IS_REACT_ACT_ENVIRONMENT;
  });

  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const note = () => container.querySelector("[data-workshop3d-panel='browser'] [data-workshop3d-note]")?.textContent;
  const command = (commandId: string) => act(async () =>
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));

  /** The main window on `molecule`, selected; returns the molecule as its document holds it now. */
  async function mount(molecule: MoleculeObject): Promise<() => MoleculeObject> {
    const empty = createEmptyDocument({ title: "Zinc test", now: "2026-12-25T08:00:00.000Z", pageId: "p" });
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: { ...empty, pages: [{ ...empty.pages[0]!, objects: [molecule] }], selection: { pageId: "p", objectIds: [molecule.id] } },
      initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true, shortcutPlatform: "linux"
    })));
    await act(async () => { await settle(); });
    return () => window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!.objects.find(({ id }) => id === molecule.id) as MoleculeObject;
  }

  /** Opens the selected molecule's model and lets it settle. */
  async function open() {
    await command("structure.openInteractive3d");
    await act(async () => { await settle(); });
    await act(async () => {
      host.times.forEach(time => time.frame(0));
      host.times.forEach(time => time.frame(LIVE_OPEN_MS + 1));
    });
    await act(async () => {
      host.sessions.forEach(session => session.converge());
      host.times.forEach(time => time.frame());
      await settle();
    });
  }

  it("opens a complex of two zincs without a note, keeps its drawing, and undoes the model", async () => {
    const object = await mount(twoZincCore());
    const drawn = object();
    await open();
    await vi.waitFor(() => expect(readModel3d(object()).status).toBe("current"));
    expect(note()).toBeUndefined();
    const { atoms, bonds } = withoutModel3d(object());
    expect({ atoms, bonds }).toEqual({ atoms: drawn.atoms, bonds: drawn.bonds });
    await command("edit.undo");
    expect(readModel3d(object()).status).toBe("none");
    expect(object()).toEqual(drawn);
  });

  it("says the shape is an estimate while a model with two bridging atoms is shown", async () => {
    const d = new ZincDrawing();
    const [a, b] = [150, 210].map(x => d.atom({ element: "Zn", x, y: 200, formalCharge: 2 }));
    for (const y of [170, 230]) {
      const oxygen = d.atom({ element: "O", x: 180, y, formalCharge: -1 });
      d.dative(oxygen, a!);
      d.dative(oxygen, b!);
      d.bond(oxygen, d.atom({ element: "C", x: 180, y: y < 200 ? 140 : 260 }));
    }
    for (const [zinc, x] of [[a!, 125], [b!, 235]] as const) {
      for (const y of [185, 215]) d.dative(d.atom({ element: "O", x, y }), zinc);
    }
    const object = await mount(d.molecule());
    await open();
    await vi.waitFor(() => expect(readModel3d(object()).status).toBe("current"));
    expect(note()).toBe("The shape around zinc is an estimate: two atoms bridge Zn1 and Zn2.");
    await command("structure.model3d.show2d");
    expect(note()).toBeUndefined();
  });

  it("greys Draw 3D View for a zinc model, in the panel and the context menu, and refuses the command, with one sentence", async () => {
    const object = await mount(twoZincCore());
    await open();
    await vi.waitFor(() => expect(readModel3d(object()).status).toBe("current"));
    const reason = "The 3D view could not be drawn: a new drawing of a molecule with Zn isn't supported yet.";
    const drawButtons = () => [...container.querySelectorAll<HTMLButtonElement>("button")].filter(button => button.textContent === "Draw 3D View");
    expect(drawButtons().map(button => [button.disabled, button.title])).toEqual([[true, reason]]);
    await act(async () => container.querySelector("[data-object-id='two-zinc']")!.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: 120, clientY: 100, button: 2
    })));
    // The panel's button and the context menu's item.
    expect(drawButtons().map(button => [button.disabled, button.title])).toEqual([[true, reason], [true, reason]]);
    const drawn = object();
    await command("structure.model3d.drawView");
    expect(status()).toBe(`Command failed: ${reason}`);
    expect(object()).toBe(drawn);
  });

  const copper = () => {
    const zinc = zincWithFourWaters();
    return { ...zinc, atoms: zinc.atoms.map(atom => atom.element === "Zn" ? { ...atom, element: "Cu" } : atom) };
  };
  const wedgeAtDonor = () => {
    const d = new ZincDrawing();
    const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
    for (const [x, y] of [[70, 100], [100, 130], [100, 70]]) d.dative(d.atom({ element: "O", x: x!, y: y! }), zinc);
    const donor = d.atom({ element: "N", x: 130, y: 100 });
    d.dative(donor, zinc);
    d.bond(donor, d.atom({ element: "C", x: 160, y: 100 }), "single", { display: { bondStyle: "wedge" } });
    return d.molecule();
  };
  it.each([
    ["copper", copper, "3D Workshop can't model Cu: UFF has no usable parameters for coordination geometry"],
    ["a zinc with seven partners", () => zincWith("O", 7),
      "3D Workshop can't model this zinc complex: Zn1 has 7 partners; zinc is modeled with 4 to 6"],
    ["a carbon on a dative bond", () => zincWith("C", 4), "3D Workshop can't model this zinc complex: zinc bound to C isn't supported yet"],
    ["a wedge at a donor", wedgeAtDonor, "3D Workshop can't model this zinc complex: the wedge bond at N5 touches Zn1 or an " +
      "atom bound to it, which the 3D check can't read yet; draw it as a plain bond"]
  ])("refuses %s with its reason", async (_name, draw, reason) => {
    const object = await mount(draw());
    const drawn = object();
    await command("structure.openInteractive3d");
    await act(async () => { await settle(); });
    expect(status()).toBe(reason);
    expect(host.sessions).toHaveLength(0);
    expect(object()).toBe(drawn);
  });
});
