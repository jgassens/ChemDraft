// A plugin that rewrites a molecule's bonds from what it knows (a molfile, which has no hydrogen bond
// and no dashed single bond) keeps the molecule's hydrogen bonds and dashed-single styles, alone or in
// a batch, as J20 keeps a one-line-dashed double bond. The molecules are the shared RULE H/RULE D table.
import { applyPatch, createEmptyDocument, isHydrogenBond, moleculeToMolfileV3000, type DocumentPatch, type MoleculeBond,
  type MoleculeObject } from "@chemdraft/chem-core";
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

describe("a plugin rewrite keeps a dative arrow it sends back as a dative bond", () => {
  // Zn to N, drawn from the zinc as the arrow points; the old metal correction would turn a plain dashed one round.
  const complex = (display: MoleculeBond["display"]): MoleculeObject => ({
    id: "molecule", type: "molecule", x: 0, y: 0, width: 80, height: 0, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    atoms: [{ id: "zn", element: "Zn", x: 0, y: 0, formalCharge: 0 }, { id: "n", element: "N", x: 30, y: 0, formalCharge: 0 },
      { id: "c", element: "C", x: 55, y: 0, formalCharge: 0 }],
    bonds: [{ id: "d", fromAtomId: "zn", toAtomId: "n", order: "single", display }, { id: "nc", fromAtomId: "n", toAtomId: "c", order: "single" }]
  });
  const arrow = complex({ bondStyle: "dashed", dativeArrow: true });
  const dashedOnly = (from: string, to: string, id = "d"): MoleculeBond =>
    ({ id, fromAtomId: from, toAtomId: to, order: "single", display: { bondStyle: "dashed" } });
  const rewritten = (molecule: MoleculeObject, bonds: MoleculeBond[], batch = false) => {
    const document = documentWith(molecule);
    const patch = batch ? { op: "batch" as const, patches: [update(molecule.id, bonds)] } : update(molecule.id, bonds);
    return resultMolecule(applyPatch(document, rebasePluginPatch(document, ProposedDocumentPatchSchema.parse({ reason: "Rewrite", patch })).patch));
  };
  const v3000 = (molecule: MoleculeObject) => moleculeToMolfileV3000(molecule, { kekuleBondOrders: new Map() }).contents;
  const nc: MoleculeBond = { id: "nc", fromAtomId: "n", toAtomId: "c", order: "single" };

  it("keeps the arrow and its direction, alone and in a batch, by id or by its two atoms", () => {
    expect(v3000(arrow)).toMatch(/^M {2}V30 1 9 1 2$/m);
    for (const batch of [false, true]) {
      const same = rewritten(arrow, [dashedOnly("zn", "n"), nc], batch);
      expect(same.bonds[0]!.display).toEqual({ bondStyle: "dashed", dativeArrow: true });
      expect(v3000(same)).toBe(v3000(arrow));
      const renamed = rewritten(arrow, [nc, dashedOnly("zn", "n", "renamed")], batch);
      expect(renamed.bonds[1]).toMatchObject({ id: "renamed", display: { bondStyle: "dashed", dativeArrow: true } });
      expect(v3000(renamed)).toMatch(/^M {2}V30 2 9 1 2$/m);
    }
  });

  it("lets the plugin's own order of the two atoms set the direction", () => {
    const after = rewritten(arrow, [dashedOnly("n", "zn"), nc]);
    expect(after.bonds[0]).toMatchObject({ fromAtomId: "n", toAtomId: "zn", display: { bondStyle: "dashed", dativeArrow: true } });
    expect(v3000(after)).toMatch(/^M {2}V30 1 9 2 1$/m);
  });

  it("leaves an old dashed dative bond dashed, and a bond the plugin made plain plain", () => {
    const old = complex({ bondStyle: "dashed" });
    expect(rewritten(old, [dashedOnly("zn", "n"), nc]).bonds[0]!.display).toEqual({ bondStyle: "dashed" });
    expect(rewritten(arrow, [{ id: "d", fromAtomId: "zn", toAtomId: "n", order: "single" }, nc]).bonds[0]!.display).toBeUndefined();
    expect(rewritten(arrow, [{ id: "d", fromAtomId: "zn", toAtomId: "n", order: "single", display: { bondStyle: "wedge" } }, nc])
      .bonds[0]!.display).toEqual({ bondStyle: "wedge" });
  });
});
