// @vitest-environment jsdom
// A molecule shown as its 3D model alone refuses the group tilt: the tilt would change its hidden drawing unseen.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyDocument, withModel3d, type ChemDraftDocument, type Model3dShow, type MoleculeObject } from "@chemdraft/chem-core";
import { storedModelFor, storedModelMolecule } from "../../../../../packages/chem-core/src/__fixtures__/model3d/storedModelDocument";
import { MainWindow } from "../../MainWindow";
import { MemoryStorage } from "../../testSupport/memoryStorage";
import { nativeMoleculeObjectIdsForGroupProjectedPlaneTilt } from "./transformInputMath";

vi.mock("../../dialogs/dialogTransport", () => ({ nativeDialogTransport: {
  subscribe: async () => () => undefined, open: vi.fn(), publish: vi.fn(), close: vi.fn()
} }));
vi.mock("../../window-manager", async (original) => ({ ...await original<typeof import("../../window-manager")>(),
  isDesktopRuntime: () => false, listToolsetWindowStates: async () => [] }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

function shifted(id: string, dx: number): MoleculeObject {
  return { ...storedModelMolecule, id, x: storedModelMolecule.x + dx,
    atoms: storedModelMolecule.atoms.map(atom => ({ ...atom, x: atom.x + dx })), bonds: storedModelMolecule.bonds.map(bond => ({ ...bond })) };
}
/** Two molecules side by side; the first holds a model shown as `show`, or none. */
function pair(show?: Model3dShow): MoleculeObject[] {
  const first = shifted("first", 0);
  return [show ? withModel3d(first, { ...storedModelFor(first), show }) : first, shifted("second", 200)];
}

describe("nativeMoleculeObjectIdsForGroupProjectedPlaneTilt", () => {
  it("offers no molecule when one of them is shown as its model alone", () => {
    expect(nativeMoleculeObjectIdsForGroupProjectedPlaneTilt(pair(), ["first", "second"])).toEqual(["first", "second"]);
    expect(nativeMoleculeObjectIdsForGroupProjectedPlaneTilt(pair("2d"), ["first", "second"])).toEqual(["first", "second"]);
    expect(nativeMoleculeObjectIdsForGroupProjectedPlaneTilt(pair("both"), ["first", "second"])).toEqual(["first", "second"]);
    expect(nativeMoleculeObjectIdsForGroupProjectedPlaneTilt(pair("3d"), ["first", "second"])).toEqual([]);
  });
});

describe("the group tilt handle in MainWindow", () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function tiltHandleWith(show?: Model3dShow): Promise<boolean> {
    const empty = createEmptyDocument({ title: "Group tilt", now: "2026-12-26T08:00:00.000Z", pageId: "p" });
    const initialDocument: ChemDraftDocument = { ...empty, pages: [{ ...empty.pages[0]!, objects: pair(show) }],
      selection: { pageId: "p", objectIds: ["first", "second"] } };
    await act(async () => root.render(createElement(MainWindow, { initialDocument, initialActiveToolCommandId: "tool.select",
      initialPaletteMode: "hidden", initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true })));
    // The tilt handle waits for Shift; the group frame itself is the sign that the selection was drawn.
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true, bubbles: true })); });
    expect(container.querySelector("[data-group-selection]")).not.toBeNull();
    const shown = container.querySelector("[data-group-tilt3d-handle]") !== null;
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true })); });
    return shown;
  }

  it("has no tilt handle while one molecule is shown as its model alone", async () => {
    expect(await tiltHandleWith("3d")).toBe(false);
  });
  it("has the tilt handle when both are drawn", async () => {
    expect(await tiltHandleWith("2d")).toBe(true);
  });
  it("has the tilt handle when one shows Both", async () => {
    expect(await tiltHandleWith("both")).toBe(true);
  });
});
