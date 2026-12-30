import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";

import { cleanupSelectionAtomIds, selectionCoveredAtomIds, selectionCoveredAtomIdsForCleanUp } from "./cleanupSelection";

/** pd–cl, p–pd and p–c. */
const molecule = {
  atoms: ["pd", "cl", "p", "c"].map(id => ({ id })),
  bonds: [["b1", "pd", "cl"], ["b2", "p", "pd"], ["b3", "p", "c"]]
    .map(([id, fromAtomId, toAtomId]) => ({ id, fromAtomId, toAtomId }))
} as unknown as MoleculeObject;

const covered = (atomIds: string[], bondIds: string[]) => [...selectionCoveredAtomIds(molecule, { atomIds, bondIds })];

describe("the atoms a selection covers", () => {
  it("takes both ends of a selected bond that has neither end selected", () => {
    expect(covered([], ["b2"])).toEqual(["pd", "p"]);
    expect(covered(["c"], ["b1"])).toEqual(["pd", "cl", "c"]);
  });

  it("adds nothing for a selected bond with one end selected", () => {
    expect(covered(["p"], ["b2"])).toEqual(["p"]);
    expect(covered(["p", "c"], ["b2", "b3"])).toEqual(["p", "c"]);
  });

  it("keeps a bond with both ends selected, and lists atoms in the molecule's order", () => {
    expect(covered(["p", "pd"], ["b2"])).toEqual(["pd", "p"]);
  });

  it("judges each bond by what was picked, not by what another bond added", () => {
    // Neither end of either bond was picked: both cover their ends, though they share the Pd.
    expect(covered([], ["b1", "b2"])).toEqual(["pd", "cl", "p"]);
  });

  it("is not the rule Clean Up lays out by: Clean Up still takes the far end of a crossing bond", () => {
    // The named exception. What a drag moves (`selectionCoveredAtomIds`) leaves the metal; Clean Up lays it out too.
    const crossing = { atomIds: ["p", "c"], bondIds: ["b2", "b3"] };
    expect([...selectionCoveredAtomIds(molecule, crossing)]).toEqual(["p", "c"]);
    expect([...selectionCoveredAtomIdsForCleanUp(molecule, crossing)]).toEqual(["pd", "p", "c"]);
    expect(cleanupSelectionAtomIds).toBe(selectionCoveredAtomIdsForCleanUp);
  });
});
