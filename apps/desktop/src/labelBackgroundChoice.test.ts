import { describe, expect, it } from "vitest";
import { Acs1996StylePreset, applyPatches, type MoleculeObject } from "@chemdraft/chem-core";
import { createPhase4Document, applyMoleculeBaseStylePatch } from "./documentWorkflow";
import { applyNativeStylePreset } from "@chemdraft/document-workflow-core";
import { nativeMoleculeAtomLabelBackgroundColor } from "@chemdraft/layout-engine";

const molecule: MoleculeObject = {
  id: "m", type: "molecule", x: 0, y: 0, width: 20, height: 20, rotation: 0,
  style: { atomLabelBackgroundColor: "#ffffff" }, structureFormat: "smiles", structure: "CO",
  atoms: [{ id: "a", element: "C", x: 0, y: 0, formalCharge: 0 }, { id: "b", element: "O", x: 20, y: 0, formalCharge: 0 }],
  bonds: [{ id: "bond", fromAtomId: "a", toAtomId: "b", order: "single" }], superatoms: [], rGroups: []
};

describe("molecule label background choices", () => {
  it("does not treat an imported white default as an explicit choice", () => {
    const base = createPhase4Document();
    const document = applyPatches(base, [{ op: "addObject", pageId: base.pages[0]!.id, object: molecule }]);
    const result = applyMoleculeBaseStylePatch(document, [molecule.id], { atomLabelBackgroundColor: "#ffffff" });
    expect((result.pages[0]!.objects[0] as MoleculeObject).style.atomLabelBackgroundExplicit).toBeUndefined();
  });
  it("clears the choice for transparent and for a preset", () => {
    const base = createPhase4Document();
    const document = applyPatches(base, [{ op: "addObject", pageId: base.pages[0]!.id, object: molecule }]);
    const solid = applyMoleculeBaseStylePatch(document, [molecule.id], { atomLabelBackgroundColor: "#ffffff", atomLabelBackgroundExplicit: true });
    expect(nativeMoleculeAtomLabelBackgroundColor(solid.pages[0]!.objects[0] as MoleculeObject)).toBe("#ffffff");
    const transparent = applyMoleculeBaseStylePatch(solid, [molecule.id], { atomLabelBackgroundColor: "transparent", atomLabelBackgroundExplicit: false });
    expect((transparent.pages[0]!.objects[0] as MoleculeObject).style.atomLabelBackgroundExplicit).toBeUndefined();
    const preset = applyPatches(transparent, [applyNativeStylePreset(transparent, Acs1996StylePreset.id, "document")]);
    expect(nativeMoleculeAtomLabelBackgroundColor(preset.pages[0]!.objects[0] as MoleculeObject)).toBe("transparent");
    const presetFromSolid = applyPatches(solid, [applyNativeStylePreset(solid, Acs1996StylePreset.id, "document")]);
    expect((presetFromSolid.pages[0]!.objects[0] as MoleculeObject).style.atomLabelBackgroundExplicit).toBeUndefined();
  });
});
