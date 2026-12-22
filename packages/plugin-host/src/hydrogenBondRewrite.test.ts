// A plugin that rewrites a molecule's bonds from what it knows (a molfile, which has no hydrogen bond
// and no dashed single bond) keeps the molecule's hydrogen bonds and dashed-single styles, alone or in
// a batch, as J20 keeps a one-line-dashed double bond. The molecules are the shared RULE H/RULE D table.
import { applyPatch, createEmptyDocument, isHydrogenBond, type DocumentPatch, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { hydrogenBondCases, withDashedSingleBonds, withHydrogenBonds } from "@chemdraft/layout-engine/testing";
import { PluginApiVersion, ProposedDocumentPatchSchema } from "@chemdraft/plugin-api";
import { describe, expect, it } from "vitest";
import { PluginHost } from "./index";
import { keepDashedSecondLineStylesInPatch, keepHydrogenBonds, rebasePluginPatch } from "./rebasePluginPatch";

/** The molecule as a molfile-reading plugin sends it back: no hydrogen bonds, no line styles. */
function pluginRewrite(molecule: MoleculeObject): MoleculeBond[] {
  return molecule.bonds.filter(bond => !isHydrogenBond(bond)).map(({ display: _display, ...bond }) => bond);
}

function documentWith(molecule: MoleculeObject) {
  const empty = createEmptyDocument();
  return applyPatch(empty, { op: "addObject", pageId: empty.pages[0]!.id, object: molecule });
}

const update = (objectId: string, bonds: MoleculeBond[]): DocumentPatch => ({ op: "updateObject", objectId, changes: { bonds } });
const resultMolecule = (document: ReturnType<typeof documentWith>) => document.pages[0]!.objects[0] as MoleculeObject;
const pairs = (bonds: readonly MoleculeBond[]) => bonds.filter(isHydrogenBond)
  .map(bond => [bond.fromAtomId, bond.toAtomId].sort().join("-")).sort();

describe("a plugin rewrite keeps hydrogen bonds and dashed single bonds", () => {
  describe.each(hydrogenBondCases.map(testCase => [testCase.name, testCase] as const))("%s", (_name, testCase) => {
    const drawn = { ...withDashedSingleBonds({ ...testCase, molecule: withHydrogenBonds(testCase) }), id: "molecule" };
    const document = documentWith(drawn);
    const styled = drawn.bonds.filter(bond => bond.display?.bondStyle === "dashed-single").map(bond => bond.id).sort();

    it("through rebasing, alone and in a batch", () => {
      for (const patch of [update(drawn.id, pluginRewrite(drawn)), { op: "batch" as const, patches: [update(drawn.id, pluginRewrite(drawn))] }]) {
        const rebased = rebasePluginPatch(document, ProposedDocumentPatchSchema.parse({ reason: "Rewrite", patch }));
        const after = resultMolecule(applyPatch(document, rebased.patch)).bonds;
        expect(pairs(after)).toEqual(pairs(drawn.bonds));
        expect(after.filter(bond => bond.display?.bondStyle === "dashed-single").map(bond => bond.id).sort()).toEqual(styled);
        // The covalent graph is the plugin's own, untouched.
        expect(after.filter(bond => !isHydrogenBond(bond)).map(bond => [bond.id, bond.order])).toEqual(
          pluginRewrite(drawn).map(bond => [bond.id, bond.order]));
      }
    });

    it("through default proposal acceptance", () => {
      const host = new PluginHost({ getActiveDocument: () => document });
      const pluginId = "org.chemdraft.test.hydrogen-bond-rewrite";
      host.registerPlugin({ id: pluginId, name: "Test", version: "1.0.0", apiVersion: PluginApiVersion,
        entry: "index.js", permissions: ["document.proposePatch"] });
      const queued = host.proposePatch(pluginId, { reason: "Rewrite bonds", patch: update(drawn.id, pluginRewrite(drawn)) });
      const after = resultMolecule(host.acceptProposedPatch(queued.id, document)).bonds;
      expect(pairs(after)).toEqual(pairs(drawn.bonds));
    });
  });

  const water: MoleculeObject = {
    id: "molecule", type: "molecule", x: 0, y: 0, width: 40, height: 0, rotation: 0, style: {},
    structureFormat: "smiles", structure: "O.O", superatoms: [], rGroups: [],
    atoms: [{ id: "o1", element: "O", x: 0, y: 0, formalCharge: 0 }, { id: "o2", element: "O", x: 30, y: 0, formalCharge: 0 }],
    bonds: [{ id: "b1", fromAtomId: "o1", toAtomId: "o2", order: "hydrogen" }]
  };

  it("lets a plugin turn a hydrogen bond into a real bond by sending that bond with an ordinary order", () => {
    const document = documentWith(water);
    const rebased = rebasePluginPatch(document, ProposedDocumentPatchSchema.parse({
      reason: "Bond", patch: update(water.id, [{ id: "b1", fromAtomId: "o1", toAtomId: "o2", order: "single" }]) }));
    expect(resultMolecule(applyPatch(document, rebased.patch)).bonds).toEqual([{ id: "b1", fromAtomId: "o1", toAtomId: "o2", order: "single" }]);
  });

  it("drops a hydrogen bond whose atom the rewrite removed, and gives a kept one a fresh id when the plugin reused its id", () => {
    expect(keepHydrogenBonds(water.bonds, [], [{ id: "o1" }])).toEqual([]);
    const reused: MoleculeBond[] = [{ id: "b1", fromAtomId: "o1", toAtomId: "o3", order: "single" }];
    const kept = keepHydrogenBonds(water.bonds, reused, [{ id: "o1" }, { id: "o2" }, { id: "o3" }]);
    expect(kept).toEqual([...reused, { id: "b1_h1", fromAtomId: "o1", toAtomId: "o2", order: "hydrogen" }]);
  });

  it("does not bring back a hydrogen bond removed by an earlier operation in the same batch", () => {
    const document = documentWith(water);
    const rebased = rebasePluginPatch(document, ProposedDocumentPatchSchema.parse({ reason: "Batch", patch: { op: "batch", patches: [
      { op: "updateObject", objectId: water.id, changes: { atoms: [water.atoms[0]!], bonds: [] } },
      update(water.id, [])
    ] } }));
    expect(resultMolecule(applyPatch(document, rebased.patch)).bonds).toEqual([]);
  });

  it("returns the same proposal when the molecule holds nothing to keep", () => {
    const plain = { ...water, bonds: [] };
    const proposal = ProposedDocumentPatchSchema.parse({ reason: "Rewrite", patch: update(plain.id, []) });
    expect(keepDashedSecondLineStylesInPatch(documentWith(plain), proposal)).toBe(proposal);
  });
});
