// @vitest-environment jsdom
// Parts of two molecules held at once: a drag moves them by one delta, also where the page edge stops one of them, and the
// recorder's selection signature sees the part of every molecule, not only the last.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MoleculeObject } from "@chemdraft/chem-core";
import { closeMolecules } from "./drawings";
import { selectionSignature } from "./selectionCoverage";
import { MountedWindow, installGlobals, setClockAdvance, uninstallGlobals } from "./harness";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

beforeAll(() => {
  installGlobals(vi);
  setClockAdvance(() => vi.setSystemTime(Date.now() + 1000));
});
afterAll(() => uninstallGlobals(vi));

const atomOf = (window: MountedWindow, moleculeId: string, atomId: string) =>
  (window.document().pages[0]!.objects.find((object): object is MoleculeObject => object.id === moleculeId)!)
    .atoms.find(atom => atom.id === atomId)!;

describe("dragging one atom of each of two molecules at the page edge", () => {
  it("moves both by the same amount, so their spacing does not change", async () => {
    const window = new MountedWindow();
    await window.mount(closeMolecules.build(), "tool.select");
    try {
      const first = atomOf(window, "m1", "a1"), second = atomOf(window, "m2", "a1");
      await window.click({ x: first.x, y: first.y }, undefined, { shiftKey: false });
      await window.click({ x: second.x, y: second.y }, undefined, { shiftKey: true });
      const spacing = second.x - first.x;
      const edge = window.document().pages[0]!.width;
      // The pointer stays inside the page; m1's atom may go 3 px short of the edge, m2's atom (6 px to the right of it) cannot.
      await window.drag({ x: first.x, y: first.y }, { x: edge - 3, y: first.y });
      const movedFirst = atomOf(window, "m1", "a1"), movedSecond = atomOf(window, "m2", "a1");
      expect(movedFirst.x).toBeGreaterThan(first.x);
      expect(movedSecond.x - movedFirst.x).toBeCloseTo(spacing, 6);
      expect(movedSecond.x).toBeLessThanOrEqual(edge);
    } finally {
      await window.unmount();
    }
  });
});

describe("the pointer-grid selection signature", () => {
  it("names the lit atoms of every molecule, not only the part the snapshot shows", async () => {
    const window = new MountedWindow();
    await window.mount(closeMolecules.build(), "tool.select");
    try {
      const at = (moleculeId: string, atomId: string) => { const { x, y } = atomOf(window, moleculeId, atomId); return { x, y }; };
      await window.click(at("m1", "a1"), undefined, { shiftKey: false });
      await window.click(at("m2", "a1"), undefined, { shiftKey: true });
      const signature = selectionSignature(window);
      expect(signature.filter(entry => entry.startsWith("lit m1:atom"))).toEqual(["lit m1:atom a1"]);
      expect(signature.filter(entry => entry.startsWith("lit m2:atom"))).toEqual(["lit m2:atom a1"]);
      // Another atom of the first molecule joins the selection.
      await window.click(at("m1", "a3"), undefined, { shiftKey: true });
      expect(selectionSignature(window).filter(entry => entry.startsWith("lit m1:atom"))).toEqual(["lit m1:atom a1", "lit m1:atom a3"]);
    } finally {
      await window.unmount();
    }
  });
});
