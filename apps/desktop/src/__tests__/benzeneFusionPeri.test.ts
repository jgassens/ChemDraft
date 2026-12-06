// A benzene fused across a peri position of naphthalene, 1-methylnaphthalene, anthracene,
// phenanthrene or pyrene makes an odd fused system with one unavoidable sp3 carbon. It used to land
// on an atom the user drew (9bH-phenalene, with a hydrogen on naphthalene's central carbon),
// silently. The sp3 carbon now goes to one of the new atoms (1H-phenalene, the step on the way to
// pyrene or coronene), and every drawn atom keeps its double bond. A fusion that would still take
// a drawn atom's double bond is refused. Closures whose only sp3 carbon was already drawn
// (1H-phenalene to pyrene), coronene-style closures and ordinary fusions are unchanged.
import { beforeAll, describe, expect, it } from "vitest";
import type { ChemDraftDocument, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import { moleculeSmiles } from "@chemdraft/document-workflow-core";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import {
  applyNativeTemplatePlacementPlan,
  applyNativeTemplateToolAtTarget,
  createPhase4Document,
  insertSmilesMolecule,
  nativeMoleculeInvalidAtomStates,
  nativeRingHotkeyFuseAtBondTarget,
  nativeTemplatePlacementResult,
  type NativeMoleculeDeleteTarget
} from "../documentWorkflow";

beforeAll(() => installNodeRdkitModuleLoader());

const canonical = (graph: MoleculeObject) => moleculeSmiles(graph, 0, [], computeStructureIdentifiers);

function moleculeById(document: ChemDraftDocument, id: string): MoleculeObject {
  const molecule = document.pages[0]?.objects.find((object): object is MoleculeObject =>
    object.id === id && object.type === "molecule"
  );
  if (!molecule) throw new Error(`molecule ${id} missing`);
  return molecule;
}

function fromSmiles(smiles: string): { document: ChemDraftDocument; molecule: MoleculeObject } {
  const document = insertSmilesMolecule(
    createPhase4Document(`Benzene fusion ${smiles}`),
    { x: 400, y: 400 },
    depictSmiles2D(smiles),
    smiles
  );
  const molecule = document.pages[0]?.objects.find((object): object is MoleculeObject => object.type === "molecule");
  if (!molecule) throw new Error(`no molecule for ${smiles}`);
  return { document, molecule };
}

async function canonicalOfSmiles(smiles: string): Promise<{ smiles: string; formula: string | undefined }> {
  const { molecule } = fromSmiles(smiles);
  return { smiles: await canonical(molecule), formula: molecule.chemistry?.formula };
}

function degree(molecule: MoleculeObject, atomId: string): number {
  return molecule.bonds.filter((bond) => bond.fromAtomId === atomId || bond.toAtomId === atomId).length;
}

function neighbours(molecule: MoleculeObject, atomId: string): string[] {
  return molecule.bonds.flatMap((bond) =>
    bond.fromAtomId === atomId ? [bond.toAtomId] : bond.toAtomId === atomId ? [bond.fromAtomId] : []
  );
}

function bondTarget(molecule: MoleculeObject, bond: MoleculeBond): NativeMoleculeDeleteTarget {
  return {
    objectId: molecule.id,
    kind: "bond",
    bondId: bond.id,
    fromAtomId: bond.fromAtomId,
    toAtomId: bond.toAtomId,
    distanceToPointer: 0
  } as NativeMoleculeDeleteTarget;
}

/** A page point on the side of the bond facing away from the molecule, as a user would click. */
function outsidePoint(molecule: MoleculeObject, bond: MoleculeBond) {
  const from = molecule.atoms.find((atom) => atom.id === bond.fromAtomId)!;
  const to = molecule.atoms.find((atom) => atom.id === bond.toAtomId)!;
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const centre = molecule.atoms.reduce(
    (sum, atom) => ({ x: sum.x + atom.x / molecule.atoms.length, y: sum.y + atom.y / molecule.atoms.length }),
    { x: 0, y: 0 }
  );
  let away = { x: mid.x - centre.x, y: mid.y - centre.y };
  if (Math.hypot(away.x, away.y) < 1e-3) away = { x: -(to.y - from.y), y: to.x - from.x };
  const length = Math.hypot(away.x, away.y);
  return { x: mid.x + (away.x / length) * 6, y: mid.y + (away.y / length) * 6 };
}

type Route = "tool" | "hotkey";
type Fusion = {
  fused?: MoleculeObject;
  refused: boolean;
  refusal?: ReturnType<typeof nativeRingHotkeyFuseAtBondTarget>["refusal"];
  document: ChemDraftDocument;
};

function fuse(route: Route, document: ChemDraftDocument, molecule: MoleculeObject, bond: MoleculeBond): Fusion {
  const target = bondTarget(molecule, bond);
  if (route === "hotkey") {
    const result = nativeRingHotkeyFuseAtBondTarget(document, target, "benzene");
    return result.refusal
      ? { refused: true, refusal: result.refusal, document: result.document }
      : { refused: false, document: result.document, fused: moleculeById(result.document, molecule.id) };
  }
  const point = outsidePoint(molecule, bond);
  const { plan, refusal } = nativeTemplatePlacementResult(document, { point, target }, "benzene");
  const next = plan ? applyNativeTemplatePlacementPlan(document, plan) : document;
  if (plan?.kind !== "fuse-bond" && plan?.kind !== "fused-closure") {
    return { refused: true, refusal, document: next };
  }
  return { refused: false, document: next, fused: moleculeById(next, molecule.id) };
}


const routes: Route[] = ["tool", "hotkey"];

const hasDouble = (graph: MoleculeObject, atomId: string) => graph.bonds.some((bond) =>
  bond.order === "double" && (bond.fromAtomId === atomId || bond.toAtomId === atomId)
);

/** The benzene fusion onto every bond of the molecule. */
function fusionsAtEveryBond(route: Route, document: ChemDraftDocument, molecule: MoleculeObject) {
  return molecule.bonds.map((bond) => ({ bond, result: fuse(route, document, molecule, bond) }));
}

describe.each(routes)("benzene fusion across a peri position (%s route)", (route) => {
  // Each bond listed is a peri closure: three new carbons (two where the ring runs through the
  // methyl carbon). Products are the 1H-phenalene of each parent, CH2 on a new carbon.
  const periRows = [
    {
      name: "naphthalene", smiles: "c1ccc2ccccc2c1", bondIds: ["b2", "b3", "b7", "b9"],
      products: ["C1=Cc2cccc3cccc(c23)C1"], formula: "C13H10"
    },
    {
      name: "1-methylnaphthalene", smiles: "Cc1cccc2ccccc12", bondIds: ["b4", "b5"],
      products: ["Cc1ccc2c3c(cccc13)CC=C2", "Cc1ccc2c3c(cccc13)C=CC2"], formula: "C14H12"
    },
    {
      name: "1-methylnaphthalene through its methyl", smiles: "Cc1cccc2ccccc12", bondIds: ["b9", "b10"],
      products: ["C1=Cc2cccc3cccc(c23)C1"], formula: "C13H10", added: 2
    },
    {
      name: "anthracene", smiles: "c1ccc2cc3ccccc3cc2c1", bondIds: ["b2", "b3", "b4", "b5", "b9", "b11", "b12", "b14"],
      products: ["C1=Cc2cccc3cc4ccccc4c(c23)C1", "C1=Cc2c3ccccc3cc3cccc(c23)C1"], formula: "C17H12"
    },
    {
      name: "phenanthrene", smiles: "c1ccc2c(c1)ccc1ccccc12", bondIds: ["b4", "b6", "b8", "b9"],
      products: ["C1=Cc2cccc3c2c(cc2ccccc23)C1", "C1=Cc2cc3ccccc3c3cccc(c23)C1"], formula: "C17H12"
    },
    {
      name: "pyrene", smiles: "c1cc2ccc3cccc4ccc(c1)c2c34", bondIds: ["b1", "b2", "b4", "b5", "b8", "b9", "b11", "b12"],
      products: ["C1=Cc2ccc3ccc4cccc5cc(c2c3c45)C1", "C1=Cc2cc3cccc4ccc5ccc(c2c5c43)C1"], formula: "C19H12"
    }
  ];

  it.each(periRows)("keeps every drawn atom sp2 in a peri fusion onto $name", async ({ smiles, bondIds, products, formula, added = 3 }) => {
    const { document, molecule } = fromSmiles(smiles);
    const expected = await Promise.all(products.map(async (product) => (await canonicalOfSmiles(product)).smiles));
    const drawnSp2 = molecule.atoms.filter((atom) => hasDouble(molecule, atom.id));
    const targets = molecule.bonds.filter((bond) => bondIds.includes(bond.id));
    expect(targets).toHaveLength(bondIds.length);
    for (const target of targets) {
      const result = fuse(route, document, molecule, target);
      expect(result.refused, `bond ${target.id}`).toBe(false);
      const fused = result.fused!;
      expect(expected, `bond ${target.id}`).toContain(await canonical(fused));
      expect(fused.chemistry?.formula).toBe(formula);
      expect(fused.chemistry?.totalCharge ?? 0).toBe(0);
      expect(fused.atoms.length - molecule.atoms.length).toBe(added);
      expect(nativeMoleculeInvalidAtomStates(fused)).toEqual([]);
      // Every atom drawn with a double bond keeps one: no drawn aromatic carbon becomes sp3.
      drawnSp2.forEach((atom) => expect(hasDouble(fused, atom.id), `bond ${target.id} atom ${atom.id}`).toBe(true));
      // The one ring carbon without a double bond is new, or was already sp3 as drawn.
      const sp3RingCarbons = fused.atoms.filter((atom) => degree(fused, atom.id) >= 2 && !hasDouble(fused, atom.id));
      expect(sp3RingCarbons, `bond ${target.id}`).toHaveLength(1);
      expect(drawnSp2.map((atom) => atom.id)).not.toContain(sp3RingCarbons[0]!.id);
      // The document itself was not touched by planning the fusion.
      expect(moleculeById(document, molecule.id)).toBe(molecule);
    }
  });

  it("builds coronene around benzene through 1H-phenalene, never 9bH-phenalene", async () => {
    // The second ring on the bond next to naphthalene's fusion bond is the peri closure on the way
    // to coronene. Its sp3 carbon is a new one; the central ring's carbons keep their double bonds.
    let { document, molecule } = fromSmiles("c1ccccc1");
    const centralAtomIds = molecule.atoms.map((atom) => atom.id);
    const centralBonds = [...molecule.bonds];
    const first = fuse(route, document, molecule, centralBonds[0]!);
    document = first.document;
    molecule = first.fused!;
    const next = centralBonds.find((bond) => bond !== centralBonds[0] &&
      [bond.fromAtomId, bond.toAtomId].some((id) => id === centralBonds[0]!.fromAtomId || id === centralBonds[0]!.toAtomId))!;
    const second = fuse(route, document, molecule, next);
    expect(second.refused).toBe(false);
    expect(second.fused!.atoms.length - molecule.atoms.length).toBe(3);
    expect(await canonical(second.fused!)).toBe((await canonicalOfSmiles("C1=Cc2cccc3cccc(c23)C1")).smiles);
    centralAtomIds.forEach((atomId) => expect(hasDouble(second.fused!, atomId), `atom ${atomId}`).toBe(true));
    expect(nativeMoleculeInvalidAtomStates(second.fused!)).toEqual([]);
  });

  it("keeps the phenalene-to-pyrene, bay-to-pyrene and coronene closures and ordinary fusions", async () => {
    const pyrene = await canonicalOfSmiles("c1cc2ccc3cccc4ccc(c1)c2c34");
    const coronene = await canonicalOfSmiles("c1cc2ccc3ccc4ccc5ccc6ccc1c1c2c3c4c5c61");
    const phenanthrene = await canonicalOfSmiles("c1ccc2c(c1)ccc1ccccc12");
    const rows = [
      // 1H-phenalene: the drawn CH2 is the only sp3 carbon and the closure completes pyrene.
      { smiles: "C1C=Cc2cccc3cccc1c23", closures: ["b2", "b3", "b6", "b7", "b10", "b11"], product: pyrene, formula: "C16H10" },
      // Phenanthrene's bay closes to pyrene with two new carbons.
      { smiles: "c1ccc2c(c1)ccc1ccccc12", closures: ["b2", "b13", "b15"], product: pyrene, formula: "C16H10" },
      // Benzo[ghi]perylene's bay closes to coronene.
      { smiles: "c1cc2ccc3ccc4ccc5cccc6c(c1)c2c3c4c56", closures: ["b14", "b15", "b16"], product: coronene, formula: "C24H12" },
      // A closure through 1-methylnaphthalene's methyl gives phenanthrene.
      { smiles: "Cc1cccc2ccccc12", closures: ["b0", "b1"], product: phenanthrene, formula: "C14H10" }
    ];
    for (const row of rows) {
      const { document, molecule } = fromSmiles(row.smiles);
      for (const bondId of row.closures) {
        const target = molecule.bonds.find((bond) => bond.id === bondId)!;
        const result = fuse(route, document, molecule, target);
        expect(result.refused, `${row.smiles} bond ${bondId}`).toBe(false);
        expect(await canonical(result.fused!), `${row.smiles} bond ${bondId}`).toBe(row.product.smiles);
        expect(result.fused!.chemistry?.formula).toBe(row.formula);
        expect(result.fused!.chemistry?.totalCharge ?? 0).toBe(0);
        expect(result.fused!.atoms.reduce((sum, atom) => sum + (atom.formalCharge ?? 0), 0)).toBe(0);
        expect(nativeMoleculeInvalidAtomStates(result.fused!)).toEqual([]);
        // Every atom drawn with a double bond keeps one.
        molecule.atoms.filter((atom) => hasDouble(molecule, atom.id))
          .forEach((atom) => expect(hasDouble(result.fused!, atom.id), `atom ${atom.id}`).toBe(true));
      }
    }

    // Ordinary ortho fusions: naphthalene grows to anthracene or phenanthrene, benzene to naphthalene.
    const anthracene = await canonicalOfSmiles("c1ccc2cc3ccccc3cc2c1");
    const naphthalene = await canonicalOfSmiles("c1ccc2ccccc2c1");
    const ortho = [
      { smiles: "c1ccccc1", products: [naphthalene.smiles], formula: "C10H8", atoms: 10, bonds: 11 },
      { smiles: "c1ccc2ccccc2c1", products: [anthracene.smiles, phenanthrene.smiles], formula: "C14H10", atoms: 14, bonds: 16 }
    ];
    for (const row of ortho) {
      const { document, molecule } = fromSmiles(row.smiles);
      let fusions = 0;
      for (const { bond, result } of fusionsAtEveryBond(route, document, molecule)) {
        if (result.refused || result.fused!.atoms.length - molecule.atoms.length !== 4) continue;
        fusions += 1;
        expect(row.products, `${row.smiles} bond ${bond.id}`).toContain(await canonical(result.fused!));
        expect(result.fused!.chemistry?.formula).toBe(row.formula);
        expect(result.fused!.atoms).toHaveLength(row.atoms);
        expect(result.fused!.bonds).toHaveLength(row.bonds);
      }
      expect(fusions).toBeGreaterThanOrEqual(6);
    }
  });
});
