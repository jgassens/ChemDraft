// @vitest-environment jsdom
/**
 * What one pointer resolution costs on a big drawing, and that it scans the page once. A drawing of 2,002 small
 * molecules is the size at which a second whole-page scan per event (the lookup for a hydrogen bond under an atom's
 * circle) doubled the time of an ordinary atom hit.
 *
 * `POINTER_RESOLVER_PERF=1` prints the timings; the assertions are on the number of scans, which do not vary with the host.
 */
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";

import { createPhase4Document } from "../documentWorkflow";
import * as hitTest from "./hitTest";
import { resolvePointer, type PointerToolFamily } from "./pointerResolver";

vi.mock("./hitTest", async original => {
  const actual = await original<typeof import("./hitTest")>();
  return { ...actual, nativeMoleculeCanvasHoverTarget: vi.fn(actual.nativeMoleculeCanvasHoverTarget) };
});

const COUNT = 2002;
const COLUMNS = 50;

function bigDrawing(withHydrogenBond = false): { document: ChemDraftDocument; molecules: MoleculeObject[] } {
  const molecules = Array.from({ length: COUNT }, (_, index): MoleculeObject => {
    const x = 40 + (index % COLUMNS) * 70, y = 40 + Math.floor(index / COLUMNS) * 60;
    const atoms = [
      { id: "a1", element: "C", x, y, formalCharge: 0 }, { id: "a2", element: "C", x: x + 30, y, formalCharge: 0 },
      { id: "a3", element: "O", x: x + 30, y: y + 26, formalCharge: 0 }
    ];
    const bonds = [
      { id: "b1", fromAtomId: "a1", toAtomId: "a2", order: "single" },
      { id: "b2", fromAtomId: "a2", toAtomId: "a3", order: withHydrogenBond && index === 0 ? "hydrogen" : "single" }
    ];
    return { id: `m${index}`, type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {},
      structureFormat: "smiles", structure: "CCO", superatoms: [], rGroups: [], atoms, bonds } as unknown as MoleculeObject;
  });
  const empty = createPhase4Document("perf");
  return { document: { ...empty, pages: [{ ...empty.pages[0]!, objects: molecules }, ...empty.pages.slice(1)] }, molecules };
}

const scans = () => vi.mocked(hitTest.nativeMoleculeCanvasHoverTarget);

describe("resolving the pointer on a drawing of 2,002 molecules", () => {
  const families: PointerToolFamily[] = ["select", "lasso", "directEdit", "eraser"];

  it.each(families)("%s: an atom hit, a bond hit and blank paper each scan the page once", tool => {
    const { document } = bigDrawing();
    for (const [name, point] of [["atom", { x: 40 + 30 * 70 % 3500, y: 40 }], ["bond", { x: 55, y: 40 }], ["blank", { x: 5, y: 5 }]] as const) {
      scans().mockClear();
      resolvePointer({ document, point, scale: 1, tool });
      expect(scans().mock.calls.length, `${name} under ${tool}`).toBe(1);
    }
  });

  it("an atom of a drawing with a hydrogen bond asks again only for the molecule that has one", () => {
    const { document } = bigDrawing(true);
    scans().mockClear();
    resolvePointer({ document, point: { x: 40 + 30, y: 40 + 26 }, scale: 1, tool: "select" });
    // m0 draws the hydrogen bond: its atom circle is asked about the line under it.
    expect(scans().mock.calls.length).toBe(2);
    scans().mockClear();
    resolvePointer({ document, point: { x: 40 + 70 + 30, y: 40 + 26 }, scale: 1, tool: "select" });
    expect(scans().mock.calls.length).toBe(1);
  });

  it("is timed", () => {
    const { document } = bigDrawing();
    const point = { x: 40 + 30 + 70 * 7, y: 40 + 60 * 20 };
    const time = (run: () => unknown) => {
      for (let warm = 0; warm < 20; warm += 1) run();
      const start = performance.now();
      for (let round = 0; round < 200; round += 1) run();
      return (performance.now() - start) / 200;
    };
    const resolution = time(() => resolvePointer({ document, point, scale: 1, tool: "select" }));
    const geometric = time(() => hitTest.nativeMoleculeCanvasHoverTarget(document, point, undefined, hitTest.hitToleranceForScale(1)));
    if (process.env.POINTER_RESOLVER_PERF) {
      console.log(`pointer-resolver perf, ${COUNT} molecules: resolvePointer ${resolution.toFixed(2)} ms, geometric lookup alone ${geometric.toFixed(2)} ms`);
    }
    expect(resolution).toBeGreaterThan(0);
  });
});
