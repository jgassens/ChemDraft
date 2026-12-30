// @vitest-environment jsdom
/**
 * A press on a transform handle of one whole molecule leaves the part selections of the other molecules as they were: it
 * never widens them to whole molecules, so a Delete right after removes only what was selected.
 */
import { applyPatches, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { selectDocumentObjects } from "./documentWorkflow";
import { closeMolecules } from "./pointerGrid/drawings";
import { selectionSignature } from "./pointerGrid/selectionCoverage";
import { installGlobals, MountedWindow, setClockAdvance, uninstallGlobals } from "./pointerGrid/harness";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

beforeAll(() => { installGlobals(vi); setClockAdvance(() => vi.setSystemTime(Date.now() + 1000)); });
afterAll(() => uninstallGlobals(vi));

/** The two close chains (m1, m2) and a copy of m1 (m3) well to the right of them. */
function threeMolecules(): ChemDraftDocument {
  const document = closeMolecules.build();
  const page = document.pages[0]!;
  const first = page.objects.find((object): object is MoleculeObject => object.id === "m1")!;
  const copy: MoleculeObject = { ...first, id: "m3", x: first.x + 160, atoms: first.atoms.map(atom => ({ ...atom, x: atom.x + 160 })) };
  return selectDocumentObjects(applyPatches(document, [{ op: "addObject", pageId: page.id, object: copy }]), page.id, []);
}

const moleculeOf = (window: MountedWindow, id: string) =>
  window.document().pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule" && object.id === id);

describe("a press on a handle of one whole molecule while parts of two others are selected", () => {
  it.each([
    ["resize", ".object-resize-handle", false, false],
    ["rotate", ".object-rotate-handle", true, false],
    ["X/Y rotate", ".object-tilt3d-handle", true, false],
    ["resize, dragged", ".object-resize-handle", false, true],
    ["rotate, dragged", ".object-rotate-handle", true, true]
  ] as const)("%s: the others keep their parts, and Delete removes only what was selected", async (_name, selector, shift, dragged) => {
    const window = new MountedWindow();
    try {
      await window.mount(threeMolecules(), "tool.select");
      const atom = (id: string, atomId: string) => {
        const { x, y } = moleculeOf(window, id)!.atoms.find(candidate => candidate.id === atomId)!;
        return { x, y };
      };
      // Everything, then Shift-clicks that leave of m2 and of m3 their first atom only: m1 stays selected whole.
      await window.command("edit.selectAll");
      await window.click(atom("m2", "a1"), undefined, { shiftKey: true });
      await window.click(atom("m3", "a1"), undefined, { shiftKey: true });
      const lit = () => selectionSignature(window).filter(entry => entry.startsWith("lit m2:") || entry.startsWith("lit m3:"));
      expect(lit()).toEqual(["lit m2:atom a1", "lit m3:atom a1"]);
      const original = window.document();
      const start = (id: string) => original.pages[0]!.objects.find((object): object is MoleculeObject => object.id === id)!;
      const before = start("m1");
      const press = async () => {
        const handle = window.container.querySelector(`[data-object-controls="m1"] ${selector}`);
        expect(handle, `m1's ${selector}`).not.toBeNull();
        const at = atom("m1", "a1");
        await window.pointer("pointerdown", at, handle!, { shiftKey: shift });
        if (dragged) {
          for (const step of [1, 2, 3]) await window.pointer("pointermove", { x: at.x + 8 * step, y: at.y - 6 * step }, window.page(), { shiftKey: shift });
        }
        await window.pointer("pointerup", dragged ? { x: at.x + 24, y: at.y - 18 } : at, dragged ? window.page() : handle!, { shiftKey: shift });
      };
      if (shift) await window.withShiftHeld(press);
      else await press();
      expect(lit(), "the parts of the other molecules after the press").toEqual(["lit m2:atom a1", "lit m3:atom a1"]);
      if (dragged) {
        expect([...window.snapshot().selection.objectIds].sort()).toEqual(["m1", "m2", "m3"]);
        expect(moleculeOf(window, "m1")!.atoms, "the drag transformed m1").not.toEqual(before.atoms);
        for (const id of ["m2", "m3"]) expect(moleculeOf(window, id)!.atoms, `${id} is left where it was`).toEqual(start(id).atoms);
      }
      await window.key("Delete");
      expect(moleculeOf(window, "m1"), "m1 was selected whole").toBeUndefined();
      for (const id of ["m2", "m3"]) {
        expect(moleculeOf(window, id)?.atoms.map(each => each.id), `${id} loses only its selected atom`).toEqual(["a2", "a3", "a4"]);
      }
    } finally {
      await window.unmount();
    }
  }, 60_000);
});
