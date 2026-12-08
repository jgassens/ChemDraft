// Clean Up plans atom labels once per structure: the untangling search plans every label of its
// starting layout and re-plans only the ones a reflection turns; the do-no-harm check reuses that
// plan for the layout it judges, and plans the drawing's labels only when the layout has a label
// collision or a crossing to compare. (1.2.4 round 2 planned every label three times: for the
// search, for the drawing and for the layout.)
import { describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { insertSmilesMolecule, pastedStructureDepictionFromMolfile } from "@chemdraft/document-workflow-core";
import * as w from "./documentWorkflow";

const plans = vi.hoisted(() => ({ full: 0 }));
vi.mock("@chemdraft/layout-engine", async original => {
  const actual = await original<typeof import("@chemdraft/layout-engine")>();
  return {
    ...actual,
    moleculeLayoutLabelBoxes: ((molecule: MoleculeObject, options?: { atomIds?: ReadonlySet<string> }) => {
      if (!options?.atomIds || options.atomIds.size >= molecule.atoms.length) plans.full++;
      return actual.moleculeLayoutLabelBoxes(molecule, options as never);
    }) as typeof actual.moleculeLayoutLabelBoxes
  };
});

/** A chain of `elements` pasted from a hand-written molfile and drawn on a straight line. */
function straightChain(elements: readonly string[]): { d: ChemDraftDocument; id: string } {
  const pad = (value: string | number, width: number) => String(value).padStart(width);
  const molfile = ["chain", "  test", "", `${pad(elements.length, 3)}${pad(elements.length - 1, 3)}  0  0  0  0  0  0  0  0999 V2000`,
    ...elements.map((element, i) => `${pad((i * 1.299).toFixed(4), 10)}${pad((i % 2 ? 0.75 : 0).toFixed(4), 10)}${pad("0.0000", 10)} ${element.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`),
    ...elements.slice(1).map((_, i) => `${pad(i + 1, 3)}${pad(i + 2, 3)}  1  0`), "M  END"].join("\n");
  const pasted = w.normalizeCommittedDocument(insertSmilesMolecule(w.createPhase4Document("t"), { x: 300, y: 300 },
    pastedStructureDepictionFromMolfile(molfile), elements.join(""), w.SMILES_PASTE_OPTIONS));
  const molecule = pasted.pages[0]!.objects.find((o): o is MoleculeObject => o.type === "molecule")!;
  const d = { ...pasted, pages: pasted.pages.map(page => ({ ...page, objects: page.objects.map(o => o.id === molecule.id
    ? { ...molecule, atoms: molecule.atoms.map((a, i) => ({ ...a, x: 100 + 26 * i, y: 300 })) } : o) })) };
  return { d, id: molecule.id };
}

describe("Clean Up label planning", () => {
  it("plans a straight 120-carbon chain's labels once", () => {
    const { d, id } = straightChain(Array.from({ length: 120 }, () => "C"));
    plans.full = 0;
    expect(w.cleanUpNativeMolecules2d(d, [id])).not.toBe(d);
    expect(plans.full).toBe(1);
  });

  it("plans a straight alternating C/O chain's labels once when its layout has no collisions", () => {
    const { d, id } = straightChain(Array.from({ length: 41 }, (_, i) => (i % 2 ? "O" : "C")));
    plans.full = 0;
    expect(w.cleanUpNativeMolecules2d(d, [id])).not.toBe(d);
    expect(plans.full).toBe(1);
  });
});
