// The label hit and press boxes are kept per molecule object for the pointer lookups. They may only ever hold that
// object's own labels: labels handed to the page plan from elsewhere (`atomLabelPlans`) are another drawing's.

import { createEmptyDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import {
  nativeAtomLabelHydrogensHitBoxes,
  nativeAtomLabelPressBoxes,
  planMoleculeAtomLabels,
  planPageSvgRender
} from "./index";

const molecule = (element: string): MoleculeObject => ({
  id: "m1", type: "molecule", x: 90, y: 90, width: 40, height: 20, rotation: 0, style: {},
  structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
  atoms: [
    { id: "a1", element: "C", x: 100, y: 100, formalCharge: 0 },
    { id: "a2", element, x: 121, y: 100, formalCharge: 0 }
  ],
  bonds: [{ id: "b1", fromAtomId: "a1", toAtomId: "a2", order: "single" }]
});

describe("kept label boxes", () => {
  it("do not take labels planned for another drawing", () => {
    const drawn = molecule("OCH3");
    const other = molecule("F");
    const page = { ...createEmptyDocument().pages[0]!, objects: [drawn] };

    planPageSvgRender(page, { atomLabelPlans: new Map([[drawn.id, planMoleculeAtomLabels(other)]]) });

    expect(nativeAtomLabelPressBoxes(drawn)).toEqual(nativeAtomLabelPressBoxes(molecule("OCH3")));
    expect(nativeAtomLabelHydrogensHitBoxes(drawn)).toEqual(nativeAtomLabelHydrogensHitBoxes(molecule("OCH3")));
  });

  it("are the object's own after its own render, and a changed object gets its own", () => {
    const drawn = molecule("OCH3");
    planPageSvgRender({ ...createEmptyDocument().pages[0]!, objects: [drawn] });
    expect(nativeAtomLabelPressBoxes(drawn)).toEqual(nativeAtomLabelPressBoxes(molecule("OCH3")));
    expect(nativeAtomLabelPressBoxes(molecule("F"))).not.toEqual(nativeAtomLabelPressBoxes(drawn));
  });
});
