import { describe, expect, it } from "vitest";
import { applyPatch, createEmptyDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { atomProblem, nativeSingleBondGraphMetadata, nativeSingleBondGraphSmiles, refreshNativeSingleBondGraph } from "@chemdraft/document-workflow-core";
import { atomDisplayLabel, atomDrawnHydrogenCount, withOctetFillingOnly } from "@chemdraft/layout-engine";
import {
  applyChargeToolAtNativeAtom, commitNativeAtomLabelTarget, createNativeSavePayload, createSelectionClipboardPayload, normalizeCommittedDocument,
  openNativeDocument, pasteSelectionClipboardPayload
} from "./documentWorkflow";

// Owner decision for 1.2.6: P and S with an in-between bond sum draw and count the H that RDKit's
// allowed valences give them (layout-engine's `nativeOpenValenceCount`), except on a metal or a dative bond.

type AtomSpec = string | (Partial<MoleculeAtom> & { element: string });
type BondSpec = readonly [neighbour: AtomSpec, order?: MoleculeBond["order"], display?: MoleculeBond["display"]];
const O2: BondSpec = ["O", "double"], C: BondSpec = ["C"], F: BondSpec = ["F"];
const DATIVE = { bondStyle: "dashed", dativeArrow: true } as const;
const target = { objectId: "m", kind: "atom", atomId: "x", distanceToPointer: 0 } as const;

/** `centre` as atom "x" with one bond to each neighbour. */
function around(centre: AtomSpec, neighbours: readonly BondSpec[]): ChemDraftDocument {
  const atom = (spec: AtomSpec, id: string, angle?: number): MoleculeAtom => ({
    id, formalCharge: 0, x: 300 + (angle === undefined ? 0 : 40 * Math.cos(angle)), y: 300 + (angle === undefined ? 0 : 40 * Math.sin(angle)),
    ...(typeof spec === "string" ? { element: spec } : spec)
  });
  return documentOf([atom(centre, "x"), ...neighbours.map(([spec], index) => atom(spec, `n${index}`, (index * 2 * Math.PI) / neighbours.length))],
    neighbours.map(([, order = "single", display], index) =>
      ({ id: `b${index}`, fromAtomId: "x", toAtomId: `n${index}`, order, ...(display ? { display } : {}) })));
}

function documentOf(atoms: MoleculeAtom[], bonds: MoleculeBond[], change: (molecule: MoleculeObject) => MoleculeObject = (m) => m): ChemDraftDocument {
  const base: MoleculeObject = { id: "m", type: "molecule", x: 240, y: 240, width: 120, height: 120, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds, chemistry: nativeSingleBondGraphMetadata(atoms, bonds) };
  return applyPatch(createEmptyDocument({ title: "P and S", now: "2026-12-25T00:00:00.000Z" }),
    { op: "addObject", pageId: "page_001", object: change(refreshNativeSingleBondGraph(base, atoms, bonds)) });
}

const moleculeOf = (document: ChemDraftDocument): MoleculeObject => {
  const found = document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule");
  if (!found) throw new Error("No molecule.");
  return found;
};
/** The centre's drawn hydrogens and label, the formula, the badge's sentence and the charge it suggests. */
function reading(document: ChemDraftDocument, atomId = "x") {
  const molecule = moleculeOf(document), atom = molecule.atoms.find((candidate) => candidate.id === atomId)!;
  const state = atomProblem(molecule, atomId)?.state;
  return {
    hydrogens: atom.labelLiteral ? undefined : atomDrawnHydrogenCount(atom, molecule.bonds, molecule.atoms),
    label: atomDisplayLabel(atom, molecule.bonds, undefined, molecule.atoms),
    formula: nativeSingleBondGraphMetadata(molecule.atoms, molecule.bonds).formula,
    badge: state?.invalidReason, suggested: state?.expectedFormalCharge
  };
}

describe("P and S that only needed their H", () => {
  it.each([
    ["dimethylphosphine oxide", around("P", [C, C, O2]), "C2H7OP", 1],
    ["phosphorous acid's P", around("P", [["O"], ["O"], O2]), "H3O3P", 1],
    ["a P=N, the N a typed NPh", around("P", [C, C, [{ element: "NPh", labelLiteral: true }, "double"]]), "C8H12NP", 1],
    ["a P=S", around("P", [C, C, ["S", "double"]]), "C2H7PS", 1],
    ["a P=C", around("P", [C, C, ["C", "double"]]), "C3H9P", 1],
    ["a sulfinyl", around("S", [C, O2]), "CH4OS", 1],
    ["a sulfonyl on one carbon", around("S", [C, O2, O2]), "CH4O2S", 1]
  ])("%s draws and counts it, without a badge", (_name, document, formula, hydrogens) => {
    expect(reading(document)).toMatchObject({ hydrogens, formula, badge: undefined });
    expect(reading(document).label).toMatch(/H/);
    expect(moleculeOf(document).chemistry).toMatchObject({ formula, warnings: [] });
  });

  it("CDXML and CDX written without the native copy open with the same H and formula", () => {
    const document = around("P", [["O"], ["O"], O2]);
    for (const file of [exportDocumentToCdxml(document, { embedNativePayload: false }).contents,
      exportDocumentToCdx(document, { embedNativePayload: false }).bytes]) {
      const opened = openNativeDocument(file).document!;
      const phosphorus = moleculeOf(opened).atoms.find((atom) => atom.element === "P")!;
      expect(reading(opened, phosphorus.id)).toMatchObject({ hydrogens: 1, formula: "H3O3P", badge: undefined });
    }
  });
});

describe("a stated count wins", () => {
  it.each([[0, "C2H6OP", "P states 0 H, but its bonds and charge give 1."], [1, "C2H7OP", undefined]] as const)(
    "a CDXML stating %i H on dimethylphosphine oxide keeps it", (stated, formula, badge) => {
      const opened = openChemDraftPayload(`<CDXML><page id="1"><fragment id="2">
        <n id="10" p="0 0" Element="15" NumHydrogens="${stated}"/><n id="11" p="14 0"/><n id="12" p="-7 12"/><n id="13" p="-7 -12" Element="8"/>
        <b id="20" B="10" E="11"/><b id="21" B="10" E="12"/><b id="22" B="10" E="13" Order="2"/></fragment></page></CDXML>`);
      const phosphorus = moleculeOf(opened.document!).atoms[0]!;
      expect(reading(opened.document!, phosphorus.id)).toMatchObject({ hydrogens: stated, formula, badge });
      expect(opened.warnings.filter((warning) => warning.code.includes("hydrogen_count"))).toHaveLength(stated === 1 ? 0 : 1);
    });

  it("the native SMILES of a P–H and of a stated bare P read apart", () => {
    const smiles = (centre: AtomSpec) => { const { atoms, bonds } = moleculeOf(around(centre, [C, C, O2])); return nativeSingleBondGraphSmiles(atoms, bonds); };
    expect(smiles("P")).toBe("CP(=O)C");
    expect(smiles({ element: "P", hydrogenCount: 0 })).toBe("C[P](=O)C");
  });

  it("a P or S set by the Text tool has no H, and keeps its badge", () => {
    const typed = (document: ChemDraftDocument, label: string) => normalizeCommittedDocument(
      commitNativeAtomLabelTarget(document, target, label, { literal: true, replaceElement: true }).document);
    expect(reading(typed(around("P", [C, C, O2]), "P"))).toMatchObject({ label: "P", formula: "C2H6OP", suggested: 1 });
    expect(reading(typed(around("S", [C, O2]), "S"))).toMatchObject({ label: "S", formula: "CH3OS", badge: "S has unsupported valence 3." });
  });

  it("a radical mark takes the place of the H", () => {
    const radical = normalizeCommittedDocument(applyChargeToolAtNativeAtom(around("P", [C, C, O2]), { kind: "radical-dot" }, target));
    expect(moleculeOf(radical).atoms[0]).toMatchObject({ markRadicals: 1 });
    expect(reading(radical)).toMatchObject({ hydrogens: 0, formula: "C2H6OP", badge: undefined });
  });
});

describe("in-between P and S that more likely lack a charge keep the badge", () => {
  it.each([
    ["P with four single bonds", around("P", [C, C, C, C]), "C4H13P", "P has charge 0, expected 1 for valence 4.", 1],
    ["P with a triple bond and a single one", around("P", [["C", "triple"], C]), "C2H5P", "P has charge 0, expected 1 for valence 4.", 1],
    ["S with three single bonds", around("S", [C, C, C]), "C3H10S", "S has unsupported valence 3.", undefined],
    ["S with three single bonds and an oxo", around("S", [C, C, C, O2]), "C3H10OS", "S has unsupported valence 5.", undefined]
  ])("%s", (_name, document, formula, badge, suggested) => {
    expect(reading(document)).toMatchObject({ hydrogens: 1, formula, badge, suggested });
  });

  it.each([["P", [C, C, C, C], "C4H13P", "C4H12P"], ["P", [C, C, O2], "C2H7OP", "C2H6OP"], ["S", [C, C, C], "C3H10S", "C3H9S"]] as const)(
    "a + on %s with %j takes the H away, and removing it brings the H back", (element, neighbours, neutral, cation) => {
      const document = around(element, neighbours);
      expect(reading(document)).toMatchObject({ hydrogens: 1, formula: neutral });
      const charged = normalizeCommittedDocument(applyChargeToolAtNativeAtom(document, 1, target));
      expect(moleculeOf(charged).atoms[0]!.formalCharge).toBe(1);
      expect(reading(charged)).toMatchObject({ hydrogens: 0, formula: cation, badge: undefined });
      expect(moleculeOf(charged).chemistry?.formula).toBe(cation);
      const again = normalizeCommittedDocument(applyChargeToolAtNativeAtom(charged, -1, target));
      expect(moleculeOf(again).atoms[0]!.formalCharge).toBe(0);
      expect(reading(again)).toEqual(reading(document));
      expect(moleculeOf(again).chemistry?.formula).toBe(neutral);
    });

  it("a typed P+ is the phosphonium", () => {
    const typed = normalizeCommittedDocument(commitNativeAtomLabelTarget(around("P", [C, C, C, C]), target, "P+", { literal: true, replaceElement: true }).document);
    expect(moleculeOf(typed).atoms[0]!.formalCharge).toBe(1);
    expect(reading(typed)).toMatchObject({ formula: "C4H12P", badge: undefined });
  });

  it("four single bonds in a ring of aromatic bonds keep the suggested +, not a guessed ring H", () => {
    const atoms: MoleculeAtom[] = ["P", "C", "C", "C", "C", "C", "C"].map((element, index) => ({ id: index ? `n${index}` : "x", element,
      formalCharge: 0, x: 300 + 40 * Math.cos(index), y: 300 + 40 * Math.sin(index) }));
    const bonds: MoleculeBond[] = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 0], [0, 5], [0, 6]].map(([from, to], index) => ({
      id: `b${index}`, fromAtomId: atoms[from!]!.id, toAtomId: atoms[to!]!.id, order: index < 5 ? "aromatic" : "single" }));
    expect(reading(documentOf(atoms, bonds))).toMatchObject({ hydrogens: 1, formula: "C6H11P", suggested: 1 });
  });
});

describe("a drawing saved before the rule", () => {
  const valenceWarning = (message: string) => ({ code: "chemistry.invalid_valence", message, objectId: "x" });
  // What release 1.2.5 stored for dimethylphosphine oxide: it filled P to the octet only.
  const released = { formula: "C2H6OP", averageMass: 77.043, exactMass: 77.01563,
    warnings: [valenceWarning("P atom x has charge 0, expected 1 for valence 4.")] };
  const savedWith = (document: ChemDraftDocument, record: Partial<NonNullable<MoleculeObject["chemistry"]>>,
    change: Partial<MoleculeObject> = {}) => {
    const { atoms, bonds } = moleculeOf(document);
    return documentOf(atoms, bonds, (molecule) => ({ ...molecule, ...change, chemistry: { ...molecule.chemistry!, ...record } }));
  };
  /** Saved, opened and committed as File > Open commits it. */
  const reopened = (document: ChemDraftDocument) => {
    const opened = openNativeDocument(createNativeSavePayload(document).contents);
    return { warnings: opened.warnings, document: normalizeCommittedDocument(opened.document!, { preserveElectronMarks: true }) };
  };

  it("opens with today's formula, masses and no valence warning, and saves them", () => {
    const now = around("P", [C, C, O2]);
    const opened = reopened(savedWith(now, released));
    expect(opened.warnings).toEqual([]);
    expect(moleculeOf(opened.document).chemistry).toEqual(moleculeOf(now).chemistry);
    expect(moleculeOf(opened.document).chemistry).toMatchObject({ formula: "C2H7OP", warnings: [] });
    expect(moleculeOf(opened.document).atoms).toEqual(moleculeOf(now).atoms);
    expect(moleculeOf(reopened(opened.document).document)).toEqual(moleculeOf(opened.document));
  });

  it("is refreshed by a paste too", () => {
    const source = applyPatch(savedWith(around("P", [C, C, O2]), released), { op: "setSelection", pageId: "page_001", objectIds: ["m"] });
    const payload = createSelectionClipboardPayload(source)!;
    const pasted = pasteSelectionClipboardPayload(createEmptyDocument(), payload, { x: payload.bounds.centerX, y: payload.bounds.centerY });
    expect(moleculeOf(pasted).chemistry).toMatchObject({ formula: "C2H7OP", averageMass: 78.051, warnings: [] });
  });

  it("keeps the record's stereochemistry", () => {
    const opened = reopened(savedWith(around("P", [C, C, O2]), { ...released, stereochemistry: ["x:R"] }));
    expect(moleculeOf(opened.document).chemistry).toMatchObject({ formula: "C2H7OP", stereochemistry: ["x:R"], warnings: [] });
  });

  it("takes today's SMILES where the stored one is the old count's", () => {
    const sulfonium = around({ element: "S", formalCharge: 1 }, [C, C, C, C]);
    const stored = savedWith(sulfonium, { formula: "C4H12S", averageMass: 92.2, exactMass: 92.06597,
      warnings: [valenceWarning("S atom x has charge 1, expected 0 for valence 4.")] }, { structure: "C[S+](C)(C)C" });
    expect(moleculeOf(sulfonium).structure).toBe("C[SH+](C)(C)C");
    const opened = reopened(stored);
    expect(opened.warnings).toEqual([]);
    expect(moleculeOf(opened.document)).toMatchObject({ structure: "C[SH+](C)(C)C", chemistry: moleculeOf(sulfonium).chemistry! });
  });

  const notice = (text: string) => [expect.objectContaining({
    code: "document.lone_hydrogen_cache_not_refreshed", sourceObjectId: "m", message: expect.stringContaining(text)
  })];
  const plugin = { code: "plugin.note", message: "Checked by a plugin.", objectId: "x" };
  it.each([
    ["another formula", { formula: "C9H9" }],
    ["other masses", { averageMass: 99, exactMass: 98 }],
    ["another atom count", { atomCount: 14 }],
    ["another charge", { totalCharge: 1 }],
    ["a radical count", { radicalCount: 1 }],
    ["a plugin's own warning", { warnings: [...released.warnings, plugin] }]
  ])("keeps a record with the old formula but %s, and says so", (_name, change) => {
    const saved = savedWith(around("P", [C, C, O2]), { ...released, ...change });
    const opened = reopened(saved);
    expect(opened.warnings).toEqual(notice("P–H or S–H"));
    expect(moleculeOf(opened.document).chemistry).toEqual(moleculeOf(saved).chemistry);
  });

  describe("with a lone H in the same molecule", () => {
    const { atoms, bonds } = moleculeOf(around("P", [C, C, O2]));
    const now = documentOf([...atoms, { id: "h", element: "H", formalCharge: 0, x: 380, y: 380 }], bonds);
    // Release 1.2.2 counted no radical for the lone H; 1.2.5 counted one.
    const saved = (record: Partial<NonNullable<MoleculeObject["chemistry"]>>) => {
      const octet = withOctetFillingOnly(() => moleculeOf(documentOf(moleculeOf(now).atoms, bonds)));
      return savedWith(now, { ...octet.chemistry, ...record }, { structure: octet.structure });
    };

    it.each([0, 1])("refreshes a record counting %i radicals in one step", (radicalCount) => {
      const opened = reopened(saved({ radicalCount }));
      expect(opened.warnings).toEqual([]);
      expect(moleculeOf(opened.document).chemistry).toEqual(moleculeOf(now).chemistry);
      expect(moleculeOf(now).chemistry).toMatchObject({ formula: "C2H8OP", radicalCount: 1, warnings: [] });
    });

    it("keeps any other record whole, and says so", () => {
      const stored = saved({ radicalCount: 0, averageMass: 99 });
      const opened = reopened(stored);
      expect(opened.warnings).toEqual(notice("lone H"));
      expect(moleculeOf(opened.document).chemistry).toEqual(moleculeOf(stored).chemistry);
    });
  });

  it("refreshes an ordinary old record of (EtO)2P=O", () => {
    const ethoxy: BondSpec = [{ element: "OEt", labelLiteral: true }];
    const now = around("P", [ethoxy, ethoxy, O2]);
    expect(moleculeOf(now).chemistry).toMatchObject({ formula: "C4H11O3P", warnings: [] });
    const { atoms, bonds } = moleculeOf(now);
    const saved = withOctetFillingOnly(() => documentOf(atoms, bonds));
    expect(moleculeOf(saved).chemistry?.formula).toBe("C4H10O3P");
    const opened = reopened(saved);
    expect(opened.warnings).toEqual([]);
    expect(moleculeOf(opened.document).chemistry).toEqual(moleculeOf(now).chemistry);
  });

  it("leaves a molecule with no such P or S as stored", () => {
    const saved = savedWith(around("P", [["O"], ["O"], ["O"], O2]), { formula: "C9H9" });
    const opened = reopened(saved);
    expect(opened.warnings).toEqual([]);
    expect(moleculeOf(opened.document).chemistry).toEqual(moleculeOf(saved).chemistry);
  });
});

describe("a label on a P is filled past the octet only when its atom is known to be no metal", () => {
  const labelled = (element: string) => around("P", [C, [{ element, labelLiteral: true }], O2]);
  it.each(["Linker", "Polymer", "Base", "Resin", "PdCl2", "Cl2Pd", "CH3Hg", "HgCH3", "C6H5Hg", "C5H5Fe", "C4H9Li", "CO2Na", "M", "[M]", "R", "SnMe3", "MgBr"])("%s: no H, as before", (name) => {
    expect(reading(labelled(name))).toMatchObject({ hydrogens: 0, badge: "P has charge 0, expected 1 for valence 4." });
  });
  it.each(["OMe", "Ph", "NMe2", "CH3", "OCH3", "CH3O", "OC2H5", "OC6H5", "NHCH3", "SCH3", "SO2CH3", "NCO", "PCl2", "BF2", "SiCl3"])("%s: the H", (name) => {
    expect(reading(labelled(name))).toMatchObject({ hydrogens: 1, badge: undefined });
  });
});

describe("P and S on a metal, or giving a dative bond, are filled to the octet only", () => {
  const Pd: BondSpec = ["Pd"], Fe: BondSpec = ["Fe"];
  const Ph: BondSpec = [{ element: "Ph", labelLiteral: true }];
  const label = (element: string): BondSpec => [{ element, labelLiteral: true }];
  const arrowTo = (element: string): BondSpec => [element, "single", DATIVE];
  it.each([
    ["Ph3P–Pd", around("P", [Ph, Ph, Ph, Pd]), "C18H15PPd"],
    ["Me2S–Pd", around("S", [C, C, Pd]), "C2H6PdS"],
    ["S-bound DMSO on Ru", around("S", [C, C, O2, ["Ru"]]), "C2H6ORuS"],
    ["a thiolate bridging two Fe", around("S", [C, Fe, Fe]), "CH3Fe2S"],
    ["a sulfur on three Fe", around("S", [Fe, Fe, Fe]), "Fe3S"],
    ["C–S(-)–Pd", around({ element: "S", formalCharge: -1 }, [C, Pd]), "CH3PdS"],
    ["P(2-) on a metal", around({ element: "P", formalCharge: -2 }, [C, Pd]), "CH3PPd"],
    ["Me2P(=O) giving a pair to Pd", around("P", [C, C, O2, arrowTo("Pd")]), "C2H6OPPd"],
    ["Me2P(=O) giving a pair to B", around("P", [C, C, O2, arrowTo("B")]), "C2H9BOP"],
    ["a phosphine on a metal written as PdCl2", around("P", [C, C, C, label("PdCl2")]), "C3H9Cl2PPd"],
    ["a thiolate on an SnMe3 group", around({ element: "S", formalCharge: -1 }, [C, label("SnMe3")]), "C4H12SSn"]
  ])("%s", (_name, document, formula) => {
    expect(reading(document)).toMatchObject({ hydrogens: 0, formula });
    expect(reading(document).label).not.toMatch(/H/);
    expect(moleculeOf(document).chemistry?.formula).toBe(formula);
  });

  it("keeps the badges it had", () => {
    expect(reading(around("S", [C, C, Pd]))).toMatchObject({ badge: "S has unsupported valence 3." });
    expect(reading(around("P", [C, C, O2, arrowTo("Pd")]))).toMatchObject({ badge: "P has charge 0, expected 1 for valence 4.", suggested: 1 });
  });

  it("still fills a P that only accepts a dative bond", () => {
    const accepting = around("P", [C, C, O2, ["N", "single", { bondStyle: "dashed" }]]);
    const { atoms, bonds } = moleculeOf(accepting);
    const turned = documentOf(atoms, bonds.map((bond) => bond.display ? { ...bond, fromAtomId: bond.toAtomId, toAtomId: bond.fromAtomId } : bond));
    expect(reading(turned)).toMatchObject({ hydrogens: 1 });
  });
});

describe("unchanged: P and S at an allowed valence", () => {
  const ring = (element: string, size: number): ChemDraftDocument => documentOf(
    Array.from({ length: size }, (_unused, index): MoleculeAtom => ({ id: index ? `n${index}` : "x", element: index ? "C" : element, formalCharge: 0,
      x: 300 + 40 * Math.cos((2 * Math.PI * index) / size), y: 300 + 40 * Math.sin((2 * Math.PI * index) / size) })),
    Array.from({ length: size }, (_unused, index): MoleculeBond => ({ id: `b${index}`, fromAtomId: index ? `n${index}` : "x",
      toAtomId: index === size - 1 ? "x" : `n${index + 1}`, order: "aromatic" })));
  const six = Array<BondSpec>(6).fill(F);
  it.each([
    ["phosphate", around("P", [["O"], ["O"], ["O"], O2]), "H3O4P", 0], ["phosphonate", around("P", [C, ["O"], ["O"], O2]), "CH5O3P", 0],
    ["sulfoxide", around("S", [C, C, O2]), "C2H6OS", 0], ["sulfone", around("S", [C, C, O2, O2]), "C2H6O2S", 0],
    ["sulfonamide", around("S", [C, ["N"], O2, O2]), "CH5NO2S", 0], ["thiol", around("S", [C]), "CH4S", 1],
    ["PF5", around("P", six.slice(1)), "F5P", 0], ["SF6", around("S", six), "F6S", 0],
    ["PPh3", around("P", Array<BondSpec>(3).fill([{ element: "Ph", labelLiteral: true }])), "C18H15P", 0],
    ["thiophene", ring("S", 5), "C4H4S", 0], ["phosphorin", ring("P", 6), "C5H5P", 0],
    ["trimethylphosphine giving its pair to BH3", around("P", [C, C, C, ["B", "single", DATIVE]]), "C3H12BP", 0],
    ["dimethyl sulfide giving its pair to BH3", around("S", [C, C, ["B", "single", DATIVE]]), "C2H9BS", 0],
    ["a thiol on gold by a dative bond", around("S", [C, ["Au", "single", DATIVE]]), "CH3AuS", 0]
  ])("%s", (_name, document, formula, hydrogens) => {
    expect(reading(document)).toMatchObject({ formula, hydrogens, badge: undefined });
  });
});
