import {
  applyPatch, createEmptyDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import { nativeSingleBondGraphMetadata, refreshNativeSingleBondGraph } from "@chemdraft/document-workflow-core";
import { depictInWorker } from "../../apps/desktop/src/depiction2d/depict";
import {
  applyNativeAtomElementTarget, applySingleBondToolAtNativeAtom, insertNativeSingleBondMolecule, insertSmilesMolecule,
  SMILES_PASTE_RADICAL_OPTIONS
} from "../../apps/desktop/src/documentWorkflow";
import { generateSmiles2DMolfile } from "../../packages/rdkit-adapter/src/conformer";
import type { DrawingRow, Notices } from "./types";

type Expectations = Partial<Pick<DrawingRow,
  "badges" | "unreadable" | "labels" | "statedHydrogens" | "stereo" | "smilesRoute" | "warnings" | "fileBonds" | "valenceFaultAtoms">>;

/** The warnings that come with a badge, with a dative bond, with a drawn radical dot, and with an aromatic ring. */
export const VALENCE_WARNED: Notices = { "Copy As SMILES": "export.invalid_structure", V2000: "valence", V3000: "valence" };
const MOLFILE_VALENCE = (message: string): Notices => ({ V2000: message, V3000: message });
export const DATIVE_AS_SINGLE: Notices = { "Copy As SMILES": "export.smiles_dative_bond", V2000: "dative bond as single" };
/** A dative bond from a neutral donor to a metal: Copy As SMILES writes the arrow and loses nothing. */
const DATIVE_ARROW: Notices = { V2000: "dative bond as single" };
const DOT_WARNING = "cdxml.electron_mark_appearance_payload_only, cdxml.unknown_objects_not_saved";
const DOT: Expectations = { warnings: { CDXML: DOT_WARNING, CDX: DOT_WARNING } };
const OXYGEN_DOT: Expectations = { warnings: {
  CDXML: `cdxml.electron_mark_appearance_payload_only, ${DOT_WARNING}`, CDX: `cdxml.electron_mark_appearance_payload_only, ${DOT_WARNING}`
} };
const AROMATIC_WARNING = Array.from({ length: 5 }, () => "cdxml.aromatic_bond_approximation").join(", ");
const AROMATIC: Notices = { CDXML: AROMATIC_WARNING, CDX: AROMATIC_WARNING };

const atom = (id: string, element: string, x: number, y = 100, extra: Partial<MoleculeAtom> = {}): MoleculeAtom =>
  ({ id, element, x, y, formalCharge: 0, ...extra });
const bond = (id: string, fromAtomId: string, toAtomId: string, order: MoleculeBond["order"] = "single",
  display?: MoleculeBond["display"]): MoleculeBond => ({ id, fromAtomId, toAtomId, order, ...(display ? { display } : {}) });
const dative = { bondStyle: "dashed", dativeArrow: true } as const;
const badge = (id: string, diagnostic: string) => [`${id}: ${diagnostic}`];
const blank = (title: string) => createEmptyDocument({ title, now: "2026-12-25T00:00:00.000Z" });

function rowOf(id: string, expected: string, document: ChemDraftDocument | undefined, expectations: Expectations = {}): DrawingRow {
  const molecule = document?.pages[0]?.objects.find((object): object is MoleculeObject => object.type === "molecule");
  if (!document || !molecule) throw new Error(`Row "${id}" has no molecule.`);
  return { id, expected, document, molecule, ...expectations };
}

/** A structure drawn in the app: atoms and bonds as the tools leave them. */
function drawn(id: string, expected: string, atoms: MoleculeAtom[], bonds: MoleculeBond[], expectations: Expectations = {}): DrawingRow {
  const base: MoleculeObject = {
    id, type: "molecule", x: 100, y: 100, width: 300, height: 100, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds,
    chemistry: nativeSingleBondGraphMetadata(atoms, bonds)
  };
  return rowOf(id, expected, applyPatch(blank(id),
    { op: "addObject", pageId: "page_001", object: refreshNativeSingleBondGraph(base, atoms, bonds) }), expectations);
}

/** A SMILES pasted as MainWindow pastes one: laid out in the worker, radicals restored and verified. */
async function pasted(id: string, smiles: string, expected: string, expectations: Expectations = {}): Promise<DrawingRow> {
  const { depiction } = await depictInWorker(smiles, generateSmiles2DMolfile, () => undefined, { radicals: "verified" });
  const fileBonds = PASTED_FILE_BONDS[id]?.split(" ");
  return rowOf(id, expected, insertSmilesMolecule(blank(id), { x: 300, y: 250 }, depiction, smiles, SMILES_PASTE_RADICAL_OPTIONS),
    { ...(fileBonds ? { fileBonds } : {}), ...expectations });
}

const PASTED_FILE_BONDS: Readonly<Record<string, string>> = {
  "acetone": "1-2:1 2-3:1 2-4:2",
  "acetic acid": "1-2:1 2-3:2 2-4:1",
  "carbonyl sulfide": "1-2:2 2-3:2",
  "nitromethane": "1-2:1 2-3:2 2-4:1",
  "acetate": "1-2:1 2-3:2 2-4:1",
  "benzene": "1-2:1 2-3:2 3-4:1 4-5:2 5-6:1 6-1:2",
  "pyridine": "1-2:1 2-3:2 3-4:1 4-5:2 5-6:1 6-1:2",
  "indole": "1-2:2 2-3:1 3-4:2 4-5:1 5-6:1 6-7:2 7-8:1 8-9:2 9-1:1 8-4:1",
  "pyridinium": "1-2:2 2-3:1 3-4:2 4-5:1 5-6:2 6-1:1",
  "phenyl anion": "1-2:2 2-3:1 3-4:2 4-5:1 5-6:2 6-1:1",
  "imidazolium": "1-2:2 2-3:1 3-4:2 4-5:1 5-1:1",
  "phosphaalkene C=PC": "1-2:2 2-3:1",
  "C=PC beside CP(C)C": "1-2:2 2-3:1 4-5:1 5-6:1 5-7:1",
  "trimethylphosphine oxide": "1-2:1 2-3:1 2-4:1 2-5:2",
  "dimethylphosphine oxide": "1-2:1 2-3:1 2-4:2",
  "diethyl phosphite": "1-2:1 2-3:1 3-4:1 4-5:2 4-6:1 6-7:1 7-8:1",
  "phosphate": "1-2:1 2-3:2 2-4:1 2-5:1",
  "phosphate ion": "1-2:1 2-3:2 2-4:1 2-5:1",
  "DMSO bond sum 4": "1-2:1 2-3:1 2-4:2",
  "sulfinyl with one carbon": "1-2:1 2-3:2",
  "S bond sum 5": "1-2:1 2-3:1 2-4:1 2-5:2",
  "S bond sum 6": "1-2:1 2-3:2 2-4:1 2-5:1 2-6:1",
  "sulfone": "1-2:1 2-3:2 2-4:2 2-5:1",
  "sulfonamide": "1-2:1 2-3:2 2-4:2 2-5:1",
  "trimethylarsine oxide": "1-2:1 2-3:2 2-4:1 2-5:1",
  "dimethyl selenoxide": "1-2:1 2-3:2 2-4:1",
  "acetylene triple bond": "1-2:3",
  "acetonitrile triple bond": "1-2:1 2-3:3",
  "two stereocenters": "2-1:1:WedgedHashBegin 2-3:1 2-4:1 4-5:1 4-6:1:WedgedHashBegin"
};

const PASTED: readonly (readonly [id: string, smiles: string, expected: string, expectations?: Expectations])[] = [
  ["methane", "C", "CH4: CH4"],
  ["ethane", "CC", "C2H6: CH3 CH3"],
  ["ethanol", "CCO", "C2H6O: CH3 CH2 OH"],
  ["dimethyl ether", "COC", "C2H6O: CH3 O CH3"],
  ["acetone", "CC(C)=O", "C3H6O: CH3 C CH3 O"],
  ["acetic acid", "CC(=O)O", "C2H4O2: CH3 C O OH"],
  ["methylamine", "CN", "CH5N: CH3 NH2"],
  ["ammonia", "N", "H3N: NH3"],
  ["water", "O", "H2O: OH2"],
  ["hydrogen sulfide", "S", "H2S: SH2"],
  ["chloromethane", "CCl", "CH3Cl: CH3 Cl"],
  ["bromoethane", "CCBr", "C2H5Br: CH3 CH2 Br"],
  ["iodoethane", "CCI", "C2H5I: CH3 CH2 I"],
  ["carbonyl sulfide", "O=C=S", "COS: O C S"],
  ["nitromethane", "C[N+](=O)[O-]", "CH3NO2: CH3 N+ O O-"],
  ["benzene", "c1ccccc1", "C6H6: CH CH CH CH CH CH"],
  ["pyridine", "c1ccccn1", "C5H5N: CH CH CH CH CH N"],
  ["ammonium [NH4+]", "[NH4+]", "H4N: NH4+"],
  ["hydroxide [OH-]", "[OH-]", "HO: OH-"],
  ["oxygen anion radical [O-]", "[O-]", "O: O-•", DOT],
  ["tetramethylammonium", "C[N+](C)(C)C", "C4H12N: CH3 N+ CH3 CH3 CH3"],
  ["acetate", "CC(=O)[O-]", "C2H3O2: CH3 C O O-"],
  ["sodium chloride", "[Na+].[Cl-]", "ClNa: Na+ Cl-"],
  ["methyl radical", "[CH3]", "CH3: CH3•", DOT],
  ["ethyl radical", "[CH2]C", "C2H5: CH2• CH3"],
  ["propyl radical", "[CH2]CC", "C3H7: CH2• CH2 CH3"],
  ["nitrogen radical", "[NH2]", "H2N: NH2•", DOT],
  ["oxygen radical", "[O]", "O: O••", OXYGEN_DOT],
  ["ethoxy radical", "CC[O]", "C2H5O: CH3 CH2 O•", DOT],
  ["deuterated methane", "[2H]C([2H])([2H])[2H]", "CD4: 2H CH4 2H 2H 2H"],
  ["carbon-13 methane", "[13CH4]", "[13C]H4: 13CH4"],
  ["carbon-13 ethane", "C[13CH3]", "C[13C]H6: CH3 13CH3"],
  ["heavy water", "[2H]O[2H]", "D2O: 2H OH2 2H"],
  ["indole", "c1ccc2[nH]ccc2c1", "C8H7N: CH CH CH C NH CH CH C CH"],
  ["pyridinium", "[nH+]1ccccc1", "C5H6N: NH+ CH CH CH CH CH"],
  ["phenyl anion", "[c-]1ccccc1", "C6H5: C- CH CH CH CH CH"],
  ["imidazolium", "c1c[nH+]c[nH]1", "C3H5N2: CH CH NH+ CH NH"],
  ["phosphine PH3", "P", "H3P: PH3"],
  ["P bond sum 1", "CP", "CH5P: CH3 PH2"],
  ["P bond sum 2", "CPC", "C2H7P: CH3 PH CH3"],
  ["trimethylphosphine", "CP(C)C", "C3H9P: CH3 P CH3 CH3"],
  ["P bond sum 4", "C[P+](C)(C)C", "C4H12P: CH3 P+ CH3 CH3 CH3"],
  ["phosphaalkene C=PC", "C=PC", "C2H5P: CH2 P CH3"],
  ["C=PC beside CP(C)C", "C=PC.CP(C)C", "C5H14P2: CH2 P CH3 CH3 P CH3 CH3"],
  ["trimethylphosphine oxide", "CP(C)(C)=O", "C3H9OP: CH3 P CH3 CH3 O"],
  ["dimethylphosphine oxide", "CP(C)=O", "C2H7OP: CH3 PH CH3 O"],
  ["diethyl phosphite", "CCOP(=O)OCC", "C4H11O3P: CH3 CH2 O PH O O CH2 CH3"],
  ["phosphate", "OP(=O)(O)O", "H3O4P: OH P O OH OH"],
  ["phosphate ion", "[O-]P(=O)(O)O", "H2O4P: O- P O OH OH"],
  ["methanethiol", "CS", "CH4S: CH3 SH"],
  ["dimethyl sulfide", "CSC", "C2H6S: CH3 S CH3"],
  ["DMSO bond sum 4", "CS(C)=O", "C2H6OS: CH3 S CH3 O"],
  ["sulfinyl with one carbon", "CS=O", "CH4OS: CH3 SH O"],
  // The expected answer is ChemDraft's convention.
  ["S bond sum 5", "CS(C)(C)=O", "C3H10OS: CH3 SH CH3 CH3 O", { badges: badge("a1", "S has unsupported valence 5."),
    warnings: { ...VALENCE_WARNED, ...MOLFILE_VALENCE("S2 has unsupported valence 5.") } }],
  ["S bond sum 6", "CS(=O)(C)(C)C", "C4H12OS: CH3 S O CH3 CH3 CH3"],
  ["sulfone", "CS(=O)(=O)C", "C2H6O2S: CH3 S O O CH3"],
  ["sulfonamide", "CS(=O)(=O)N", "CH5NO2S: CH3 S O O NH2"],
  ["sulfur hexafluoride", "FS(F)(F)(F)(F)F", "F6S: F S F F F F F"],
  ["trimethylarsine", "C[As](C)C", "C3H9As: CH3 As CH3 CH3"],
  ["arsine", "[AsH3]", "AsH3: AsH3"],
  ["trimethylarsine oxide", "C[As](=O)(C)C", "C3H9AsO: CH3 As O CH3 CH3"],
  ["dimethyl selenide", "C[Se]C", "C2H6Se: CH3 Se CH3"],
  ["methyl selenol", "C[SeH]", "CH4Se: CH3 SeH"],
  ["dimethyl selenoxide", "C[Se](=O)C", "C2H6OSe: CH3 Se O CH3"],
  ["boric acid", "OB(O)O", "BH3O3: OH B OH OH"],
  ["methylboronic acid", "CB(O)O", "CH5BO2: CH3 B OH OH"],
  ["boron trifluoride", "FB(F)F", "BF3: F B F F"],
  ["borohydride", "[BH4-]", "BH4: BH4-"],
  ["acetylene triple bond", "C#C", "C2H2: CH CH"],
  ["acetonitrile triple bond", "CC#N", "C2H3N: CH3 C N"],
  ["two hydrogen-bearing parts", "CO.CN", "C2H9NO: CH3 OH CH3 NH2"]
];

/** Text typed on the middle or last atom of a chain, with the atoms it says. The app declines the "*" ones. */
export const TYPED: readonly (readonly [label: string, onOneBond: string, inChain: string, badged: "" | "one" | "chain" | "both"])[] = [
  ["OH", "CH4O: CH3 OH", "C2H7O: CH3 OH CH3", "chain"],
  ["HO", "CH4O: CH3 OH", "C2H7O: CH3 OH CH3", "chain"],
  ["NH2", "CH5N: CH3 NH2", "C2H8N: CH3 NH2 CH3", "chain"],
  ["SH", "CH4S: CH3 SH", "C2H7S: CH3 SH CH3", "chain"],
  ["CH3", "C2H6: CH3 CH3", "C3H9: CH3 CH3 CH3", "chain"],
  ["NH", "CH4N: CH3 NH", "C2H7N: CH3 NH CH3", "one"],
  ["O-", "CH3O: CH3 O-", "C2H6O: CH3 O- CH3", "chain"],
  ["NH3+", "CH6N: CH3 NH3+", "C2H9N: CH3 NH3+ CH3", "chain"],
  ["OMe", "C2H6O: CH3 O CH3", "C2H6: CH3 * CH3", "chain"],
  ["Ph", "C7H8: CH3 C CH CH CH CH CH", "C2H6: CH3 * CH3", "chain"],
  ["Ar", "CH3: CH3 *", "C2H6: CH3 * CH3", ""],
  ["R", "CH3: CH3 *", "C2H6: CH3 * CH3", ""],
  ["CONH2", "C2H5NO: CH3 *", "C3H8NO: CH3 C CH3 O NH2", "chain"],
  ["COCH3", "C3H6O: CH3 *", "C4H9O: CH3 C CH3 O CH3", "chain"],
  ["N(CH3)2", "C3H9N: CH3 N CH3 CH3", "C4H12N: CH3 N• CH3 CH3 CH3", "chain"],
  ["B(OH)2", "CH5BO2: CH3 B OH OH", "C2H8BO2: CH3 B CH3 OH OH", "chain"],
  ["Foo", "CH3: CH3 *", "C2H6: CH3 * CH3", "both"]
];

/** The second atom of a chain drawn with the bond tool, with `label` typed over it by the app's own command. */
function typedChain(id: string, label: string, chain: boolean): { document: ChemDraftDocument; labelId: string } {
  const atomOf = (document: ChemDraftDocument) => {
    const { id: objectId, atoms } = document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
    return { objectId, kind: "atom" as const, atomId: atoms[1]!.id, distanceToPointer: 0 };
  };
  const one = insertNativeSingleBondMolecule(blank(id), { x: 300, y: 250 });
  const carbons = chain ? applySingleBondToolAtNativeAtom(one, atomOf(one)) : one;
  return { document: applyNativeAtomElementTarget(carbons, atomOf(carbons), label, { literal: true }), labelId: atomOf(carbons).atomId };
}

const TYPED_BADGE: Readonly<Record<string, string>> = {
  OH: "OH puts 3 bonds on O (2 from bonds to other atoms + 1 H); neutral O normally makes 2.",
  HO: "HO puts 3 bonds on O (2 from bonds to other atoms + 1 H); neutral O normally makes 2.",
  NH2: "NH2 puts 4 bonds on N (2 from bonds to other atoms + 2 H); neutral N normally makes 3.",
  SH: "SH puts 3 bonds on S (2 from bonds to other atoms + 1 H); neutral S normally makes 2.",
  CH3: "CH3 puts 5 bonds on C (2 from bonds to other atoms + 3 H); neutral C normally makes 4.",
  NH: "NH puts 2 bonds on N (1 from bonds to other atoms + 1 H); neutral N normally makes 3.",
  "O-": "O has charge -1, expected 0 for valence 2.",
  "NH3+": "NH3 puts 5 bonds on N (2 from bonds to other atoms + 3 H); N with charge +1 normally makes 4.",
  OMe: "OMe attaches by 1 bond; this atom has 2.",
  Ph: "Ph attaches by 1 bond; this atom has 2.",
  CONH2: "C has unsupported valence 5.",
  COCH3: "C has unsupported valence 5.",
  "N(CH3)2": "N has charge 0, expected 1 for valence 4.",
  "B(OH)2": "B has charge 0, expected -1 for valence 4."
};

function typed([label, onOneBond, inChain, badged]: typeof TYPED[number], chain: boolean): DrawingRow {
  const id = `typed ${label} ${chain ? "in a chain" : "on one bond"}`, expected = chain ? inChain : onOneBond;
  const { document, labelId } = typedChain(id, label, chain);
  const group = expected.includes("*");
  const expandedGroup = !group && ["CONH2", "COCH3", "N(CH3)2", "B(OH)2"].includes(label);
  const oneAtom = !group && !expandedGroup && !["OMe", "Ph"].includes(label);
  const expanded = !group && !oneAtom;
  const fiveBondCarbon = chain && ["CONH2", "COCH3"].includes(label);
  const expandedFault = fiveBondCarbon ? "C2 has unsupported valence 5."
    : chain && label === "N(CH3)2" ? "N2 has charge 0, expected 1 for valence 4."
      : chain && label === "B(OH)2" ? "B2 has charge 0, expected -1 for valence 4." : undefined;
  const badgedHere = badged === "both" || badged === (chain ? "chain" : "one");
  const valenceFault = badgedHere && !["OMe", "Ph", "Foo"].includes(label);
  const fileBonds = label === "OMe" && !chain ? ["1-2:1", "2-3:1"]
    : label === "Ph" && !chain ? ["1-2:1", "2-3:2", "3-4:1", "4-5:2", "5-6:1", "6-7:2", "7-2:1"]
      : expanded && !["OMe", "Ph"].includes(label) ? chain
        ? fiveBondCarbon ? ["1-2:1", "2-3:1", "2-4:2", "2-5:1"] : ["1-2:1", "2-3:1", "2-4:1", "2-5:1"]
        : ["1-2:1", "2-3:1", "2-4:1"] : chain ? ["1-2:1", "2-3:1"] : ["1-2:1"];
  return rowOf(id, expected, document, {
    fileBonds,
    ...(chain && ["OH", "HO", "NH2", "CH3", "O-", "NH3+"].includes(label) ? { smilesRoute: "native" as const } : {}),
    ...(oneAtom && label.includes("H") ? { statedHydrogens: [1] } : {}),
    ...(group ? { unreadable: [label] } : {}), ...(oneAtom ? {} : { labels: { [labelId]: label } }),
    ...(expanded ? { warnings: expandedFault ? { ...VALENCE_WARNED,
      ...MOLFILE_VALENCE(expandedFault),
      "Copy As SMILES": "export.invalid_structure, export.smiles_abbreviation_expanded" }
      : { "Copy As SMILES": "export.smiles_abbreviation_expanded" } } : {}),
    ...(valenceFault ? { valenceFaultAtoms: [2] } : {}),
    ...(badgedHere ? { badges: badge(labelId, TYPED_BADGE[label] ?? `${label} isn't an element or a known group.`) } : {})
  });
}

function importedAromatic(id: string, expected: string, elements: readonly string[], hydrogens: readonly number[]): DrawingRow {
  const size = elements.length;
  const nodes = elements.map((element, index) =>
    `<n id="${10 + index}"${element === "N" ? ' Element="7"' : ""} NumHydrogens="${hydrogens[index]}" p="${index * 20} 0"/>`);
  const bonds = elements.map((_element, index) =>
    `<b id="${20 + index}" B="${10 + index}" E="${10 + (index + 1) % size}" Order="1.5"/>`);
  return rowOf(id, expected, openChemDraftPayload(
    `<CDXML><page id="1"><fragment id="2">${nodes.join("")}${bonds.join("")}</fragment></page></CDXML>`).document,
  { statedHydrogens: elements.map((_element, index) => index), warnings: AROMATIC,
    fileBonds: ["1-2:1.5", "2-3:1.5", "3-4:1.5", "4-5:1.5", "5-1:1.5"] });
}

function importedClosedGroup(): DrawingRow {
  return rowOf("imported OMe group still closed", "C2H6O: CH3 O CH3", openChemDraftPayload(`<CDXML><page id="1"><fragment id="2">
    <n id="10" Element="6" p="100 100"/><n id="20" p="130 100" NodeType="Fragment"><t id="21"><s>OMe</s></t><fragment id="22">
    <n id="23" Element="8" p="130 100"/><n id="24" Element="6" p="148 100"/><b id="25" B="23" E="24" Order="1"/>
    <n id="26" NodeType="ExternalConnectionPoint"/><b id="27" B="26" E="23"/></fragment></n>
    <b id="28" B="10" E="20"/></fragment></page></CDXML>`).document, { fileBonds: ["1-2:1", "2-3:1"] });
}

/** `count` atoms of `partner` around one centre, by single bonds. */
function star(id: string, expected: string, centre: MoleculeAtom, partner: string, count: number, expectations?: Expectations): DrawingRow {
  const around = Array.from({ length: count }, (_unused, index) => atom(`x${index}`, partner, 40 + index * 40, 60));
  return drawn(id, expected, [centre, ...around], around.map(({ id: to }) => bond(`b${to}`, centre.id, to)), expectations);
}

/** A ring of one N and carbons, whose N gives its pair to a metal. */
function ringToMetal(id: string, expected: string, carbons: number, metal: string, doubleFrom: number, warnings: Notices,
  smilesRoute: DrawingRow["smilesRoute"] = "arrow"): DrawingRow {
  const ring = [atom("n", "N", 100), ...Array.from({ length: carbons }, (_unused, index) =>
    atom(`c${index}`, "C", 125 + index * 20, index % 2 ? 120 : 80))];
  const double = (index: number) => index % 2 === doubleFrom && index < ring.length - doubleFrom;
  const bonds = ring.map(({ id: from }, index) => bond(`r${index}`, from, ring[(index + 1) % ring.length]!.id, double(index) ? "double" : "single"));
  const fileBonds = [...ring.map((_atom, index) => `${index + 1}-${(index + 1) % ring.length + 1}:${double(index) ? 2 : 1}`),
    `1-${ring.length + 1}:dative`];
  return drawn(id, expected, [...ring, atom("metal", metal, 60)], [...bonds, bond("d", "n", "metal", "single", dative)],
    { warnings, smilesRoute, fileBonds });
}

/** Me2X=O and MeX=O: one bond short of the next valence, which X fills with a hydrogen. */
function oxides(): DrawingRow[] {
  const two = (element: string, extra: Partial<MoleculeAtom> = {}) =>
    [atom("c1", "C", 60), atom("x", element, 110, 100, extra), atom("c2", "C", 110, 150), atom("o", "O", 160)];
  const twoBonds = [bond("x-c1", "x", "c1"), bond("x-c2", "x", "c2"), bond("x-o", "x", "o", "double")];
  const one = (element: string, extra: Partial<MoleculeAtom> = {}) =>
    [atom("c", "C", 60), atom("x", element, 110, 100, extra), atom("o", "O", 160)];
  const oneBonds = [bond("x-c", "x", "c"), bond("x-o", "x", "o", "double")];
  const h = atom("h", "H", 80, 60), toH = bond("x-h", "x", "h");
  const stated = { statedHydrogens: [1] };
  return [
    drawn("dimethylphosphine oxide without its H", "C2H7OP: CH3 PH CH3 O", two("P"), twoBonds,
      { fileBonds: ["2-1:1", "2-3:1", "2-4:2"] }),
    drawn("dimethylphosphine oxide with its H", "C2H7OP: CH3 PH CH3 O H", [...two("P"), h], [...twoBonds, toH],
      { fileBonds: ["2-1:1", "2-3:1", "2-4:2", "2-5:1"] }),
    drawn("dimethylphosphine oxide with stated H", "C2H7OP: CH3 PH CH3 O", two("P", { hydrogenCount: 1 }), twoBonds,
      { ...stated, fileBonds: ["2-1:1", "2-3:1", "2-4:2"] }),
    drawn("sulfinyl with stated H", "CH4OS: CH3 SH O", one("S", { hydrogenCount: 1 }), oneBonds,
      { ...stated, fileBonds: ["2-1:1", "2-3:2"] }),
    drawn("sulfinyl with explicit H", "CH4OS: CH3 SH O H", [...one("S"), h], [...oneBonds, toH],
      { fileBonds: ["2-1:1", "2-3:2", "2-4:1"] }),
    drawn("dimethylarsine oxide", "C2H7AsO: CH3 AsH CH3 O", two("As"), twoBonds,
      { fileBonds: ["2-1:1", "2-3:1", "2-4:2"] }),
    drawn("seleninyl with one carbon", "CH4OSe: CH3 SeH O", one("Se"), oneBonds,
      { fileBonds: ["2-1:1", "2-3:2"] })
  ];
}

/** A P or S whose label was typed with the Text tool, on a bond sum between two allowed valences: no H, and badged. */
function typedBare(): DrawingRow[] {
  const centre = (element: string) => atom("x", element, 110, 100, { labelLiteral: true });
  const badged = (diagnostic: string) => ({ badges: badge("x", diagnostic), valenceFaultAtoms: [2],
    warnings: { ...VALENCE_WARNED, "Copy As SMILES": "export.smiles_radical_loss" } });
  return [
    drawn("typed bare P with an oxo and two carbons", "C2H6OP: CH3 P CH3 O",
      [atom("c1", "C", 60), centre("P"), atom("c2", "C", 110, 150), atom("o", "O", 160)],
      [bond("x-c1", "x", "c1"), bond("x-c2", "x", "c2"), bond("x-o", "x", "o", "double")],
      { ...badged("P has charge 0, expected 1 for valence 4."), fileBonds: ["2-1:1", "2-3:1", "2-4:2"] }),
    drawn("typed bare S with an oxo and one carbon", "CH3OS: CH3 S O", [atom("c", "C", 60), centre("S"), atom("o", "O", 160)],
      [bond("x-c", "x", "c"), bond("x-o", "x", "o", "double")],
      { ...badged("S has unsupported valence 3."), fileBonds: ["2-1:1", "2-3:2"] })
  ];
}

/** Triphenylphosphine with its P, atom "x", bonded to palladium by `toMetal`, every ring drawn out. */
function triphenylphosphinePalladium(): DrawingRow {
  const rings = [0, 1, 2].map((ring) => Array.from({ length: 6 }, (_unused, index) =>
    atom(`r${ring}c${index}`, "C", 120 + ring * 90 + 25 * Math.cos((index * Math.PI) / 3), 200 + 25 * Math.sin((index * Math.PI) / 3))));
  const bonds = rings.flatMap((ring, at) => [bond(`x-r${at}`, "x", ring[0]!.id),
    ...ring.map(({ id }, index) => bond(`${id}b`, id, ring[(index + 1) % 6]!.id, index % 2 ? "double" : "single"))]);
  return drawn("Ph3P bonded to palladium", `C18H15PPd: P ${"C CH CH CH CH CH ".repeat(3)}Pd`,
    [atom("x", "P", 210, 100), ...rings.flat(), atom("metal", "Pd", 210, 40)], [...bonds, bond("x-metal", "x", "metal")],
    { badges: badge("x", "P has charge 0, expected 1 for valence 4."), warnings: VALENCE_WARNED, valenceFaultAtoms: [1], fileBonds: [
      "1-2:1", "2-3:1", "3-4:2", "4-5:1", "5-6:2", "6-7:1", "7-2:2",
      "1-8:1", "8-9:1", "9-10:2", "10-11:1", "11-12:2", "12-13:1", "13-8:2",
      "1-14:1", "14-15:1", "15-16:2", "16-17:1", "17-18:2", "18-19:1", "19-14:2", "1-20:1"
    ] });
}

function butene(id: string, cis: boolean): DrawingRow {
  return drawn(id, "C4H8: CH3 CH CH CH3", [atom("c1", "C", 60, 60), atom("c2", "C", 100),
    atom("c3", "C", 160), atom("c4", "C", 200, cis ? 60 : 140)],
  [bond("b1", "c1", "c2"), bond("b2", "c2", "c3", "double"), bond("b3", "c3", "c4")],
  { stereo: cis ? "C/C=C\\C" : "C/C=C/C", fileBonds: ["1-2:1", "2-3:2", "3-4:1"] });
}

/** P and S on a metal: filled to the octet only, whether the bond is plain or the arrow. */
function onMetals(): DrawingRow[] {
  const methyls = (count: number) => Array.from({ length: count }, (_unused, index) => atom(`c${index}`, "C", 60 + index * 50, 150));
  const toMethyls = (count: number) => methyls(count).map(({ id }) => bond(`x-${id}`, "x", id));
  const metal = atom("metal", "Pd", 170, 100);
  const plain = bond("x-metal", "x", "metal"), arrow = bond("x-metal", "x", "metal", "single", dative);
  const badged = (diagnostic: string) => ({ badges: badge("x", diagnostic), warnings: VALENCE_WARNED, valenceFaultAtoms: [1] });
  return [
    triphenylphosphinePalladium(),
    drawn("Me2S bonded to palladium", "C2H6PdS: S CH3 CH3 Pd", [atom("x", "S", 110), ...methyls(2), metal],
      [...toMethyls(2), plain], badged("S has unsupported valence 3.")),
    drawn("thiolate C-S(-) bonded to palladium", "CH3PdS: S- CH3 Pd", [atom("x", "S", 110, 100, { formalCharge: -1 }), ...methyls(1), metal],
      [...toMethyls(1), plain], { badges: badge("x", "S has charge -1, expected 0 for valence 2."), valenceFaultAtoms: [1], warnings: { ...VALENCE_WARNED,
        ...MOLFILE_VALENCE("S1 has charge -1, expected 0 for valence 2.") } }),
    drawn("dative Me3P to palladium", "C3H9PPd: P CH3 CH3 CH3 Pd", [atom("x", "P", 110), ...methyls(3), metal],
      [...toMethyls(3), arrow], { warnings: DATIVE_ARROW, smilesRoute: "arrow",
        fileBonds: ["1-2:1", "1-3:1", "1-4:1", "1-5:dative"] }),
    drawn("dative Me2P(=O) to palladium", "C2H6OPPd: P CH3 CH3 O Pd", [atom("x", "P", 110), ...methyls(2), atom("o", "O", 110, 50), metal],
      [...toMethyls(2), bond("x-o", "x", "o", "double"), arrow],
      { badges: badge("x", "P has charge 0, expected 1 for valence 4."), warnings: {
        "Copy As SMILES": "export.invalid_structure, export.smiles_dative_bond",
        V2000: "P1 has charge 0, expected 1 for valence 4., dative bond as single", V3000: "P1 has charge 0, expected 1 for valence 4."
      }, fileBonds: ["1-2:1", "1-3:1", "1-4:2", "1-5:dative"] })
  ];
}

export async function buildRows(): Promise<DrawingRow[]> {
  const rows: DrawingRow[] = [];
  for (const row of PASTED) rows.push(await pasted(...row));
  rows.push(...TYPED.flatMap((entry) => [typed(entry, false), typed(entry, true)]),
    importedAromatic("imported aromatic pyrrole N-H", "C4H5N: NH CH CH CH CH", ["N", "C", "C", "C", "C"], [1, 1, 1, 1, 1]),
    importedAromatic("imported aromatic imidazole N-0-H", "C3H4N2: N CH NH CH CH", ["N", "C", "N", "C", "C"], [0, 1, 1, 1, 1]),
    drawn("pyrrole with unstated N-H", "C4H5N: NH CH CH CH CH",
      [atom("n", "N", 100), atom("c1", "C", 125, 80), atom("c2", "C", 150, 100),
        atom("c3", "C", 140, 130), atom("c4", "C", 110, 130)],
      [bond("r1", "n", "c1"), bond("r2", "c1", "c2", "double"), bond("r3", "c2", "c3"),
        bond("r4", "c3", "c4", "double"), bond("r5", "c4", "n")],
      { fileBonds: ["1-2:1", "2-3:2", "3-4:1", "4-5:2", "5-1:1"] }),
    importedClosedGroup(),
    // An O that states no hydrogen beside one bond has one electron left over.
    drawn("ordinary O with stated zero H", "C2H5O: CH3 CH2 O•",
      [atom("c1", "C", 60), atom("c2", "C", 100), atom("o", "O", 140, 100, { hydrogenCount: 0 })],
      [bond("cc", "c1", "c2"), bond("co", "c2", "o")],
      { badges: badge("o", "O states 0 H, but its bonds and charge give 1."), statedHydrogens: [2],
        warnings: { ...VALENCE_WARNED, ...MOLFILE_VALENCE("O3 states 0 H, but its bonds and charge give 1."),
          "Copy As SMILES": "export.smiles_radical_loss" } }),
    // F left and toward the reader, Br below, Cl right, H behind: from the front F, Cl, Br run clockwise.
    drawn("wedged stereocenter", "CHBrClF: CH F Cl Br",
      [atom("c", "C", 100), atom("f", "F", 60), atom("cl", "Cl", 140), atom("br", "Br", 100, 140)],
      [bond("cf", "c", "f", "single", { bondStyle: "wedge" }), bond("ccl", "c", "cl"), bond("cbr", "c", "br")],
      { stereo: "F[C@@H](Cl)Br", fileBonds: ["1-2:1:WedgeBegin", "1-3:1", "1-4:1"] }),
    // The same centre with F behind and H toward the reader is the opposite enantiomer.
    drawn("hashed stereocenter", "CHBrClF: CH F Cl Br",
      [atom("c", "C", 100), atom("f", "F", 60), atom("cl", "Cl", 140), atom("br", "Br", 100, 140)],
      [bond("cf", "c", "f", "single", { bondStyle: "hashed" }), bond("ccl", "c", "cl"), bond("cbr", "c", "br")],
      { stereo: "F[C@H](Cl)Br", fileBonds: ["1-2:1:WedgedHashBegin", "1-3:1", "1-4:1"] }),
    butene("E-2-butene", false), butene("Z-2-butene", true),
    await pasted("two stereocenters", "C[C@H](Br)[C@@H](Br)C", "C4H8Br2: CH3 CH Br CH Br CH3",
      // Swapping the second centre's Br and C branches reverses its SMILES direction mark, not its configuration.
      { stereo: "C[C@H](Br)[C@H](C)Br" }),
    drawn("zinc ion Zn2+", "Zn: Zn+2", [atom("x", "Zn", 100, 100, { formalCharge: 2 })], []),
    drawn("magnesium ion Mg2+", "Mg: Mg+2", [atom("x", "Mg", 100, 100, { formalCharge: 2 })], []),
    drawn("sulfate 2-", "O4S: S O O O- O-", [atom("s", "S", 100), atom("o1", "O", 60, 60), atom("o2", "O", 140, 60),
      atom("o3", "O", 60, 140, { formalCharge: -1 }), atom("o4", "O", 140, 140, { formalCharge: -1 })],
    [bond("s-o1", "s", "o1", "double"), bond("s-o2", "s", "o2", "double"), bond("s-o3", "s", "o3"), bond("s-o4", "s", "o4")],
    { fileBonds: ["1-2:2", "1-3:2", "1-4:1", "1-5:1"] }),
    // ChemDraft's drawing convention draws no radical dots on metal ions; this is not the physical d5 electron count.
    drawn("iron ion Fe3+", "Fe: Fe+3", [atom("x", "Fe", 100, 100, { formalCharge: 3 })], []),
    star("carbon with five bonds", "C6H15: C CH3 CH3 CH3 CH3 CH3", atom("x", "C", 110), "C", 5,
      { badges: badge("x", "C has unsupported valence 5."), smilesRoute: "native", valenceFaultAtoms: [1],
        warnings: { ...VALENCE_WARNED, ...MOLFILE_VALENCE("C1 has unsupported valence 5.") } }),
    star("neutral nitrogen with four bonds", "C4H12N: N• CH3 CH3 CH3 CH3", atom("x", "N", 110), "C", 4,
      { badges: badge("x", "N has charge 0, expected 1 for valence 4."), smilesRoute: "native", valenceFaultAtoms: [1], warnings: { ...VALENCE_WARNED,
        ...MOLFILE_VALENCE("N1 has charge 0, expected 1 for valence 4.") } }),
    star("tetramethylsilane", "C4H12Si: Si CH3 CH3 CH3 CH3", atom("x", "Si", 110), "C", 4),
    star("tetramethylgermane", "C4H12Ge: Ge CH3 CH3 CH3 CH3", atom("x", "Ge", 110), "C", 4),
    star("tetramethylstannane", "C4H12Sn: Sn CH3 CH3 CH3 CH3", atom("x", "Sn", 110), "C", 4),
    star("dimethyltelluride", "C2H6Te: Te CH3 CH3", atom("x", "Te", 110), "C", 2),
    star("trimethylaluminum", "C3H9Al: Al CH3 CH3 CH3", atom("x", "Al", 110), "C", 3),
    star("hexafluorophosphate", "F6P: P- F F F F F F", atom("centre", "P", 120, 100, { formalCharge: -1 }), "F", 6),
    star("chlorine trifluoride", "ClF3: Cl F F F", atom("centre", "Cl", 120), "F", 3, { smilesRoute: "stored" }),
    star("bromine pentafluoride", "BrF5: Br F F F F F", atom("centre", "Br", 120), "F", 5, { smilesRoute: "stored" }),
    star("iodine pentafluoride", "F5I: I F F F F F", atom("centre", "I", 120), "F", 5),
    star("iodine heptafluoride", "F7I: I F F F F F F F", atom("centre", "I", 120), "F", 7, { smilesRoute: "stored" }),
    drawn("dative H3N to BH3", "BH6N: NH3 BH3", [atom("n", "N", 100), atom("b", "B", 150)], [bond("d", "n", "b", "single", dative)],
      { smilesRoute: "arrow", fileBonds: ["1-2:dative"] }),
    drawn("dative Me3N to BF3", "C3H9BF3N: N B CH3 CH3 CH3 F F F", [
      atom("n", "N", 100), atom("b", "B", 200), atom("c1", "C", 70, 70), atom("c2", "C", 70, 130), atom("c3", "C", 100, 160),
      atom("f1", "F", 230, 70), atom("f2", "F", 230, 130), atom("f3", "F", 200, 160)
    ], [bond("d", "n", "b", "single", dative), ...["c1", "c2", "c3"].map((id) => bond(`n${id}`, "n", id)),
      ...["f1", "f2", "f3"].map((id) => bond(`b${id}`, "b", id))], { smilesRoute: "arrow",
        fileBonds: ["1-2:dative", "1-3:1", "1-4:1", "1-5:1", "2-6:1", "2-7:1", "2-8:1"] }),
    ringToMetal("dative pyridine to palladium", "C5H5NPd: N CH CH CH CH CH Pd", 5, "Pd", 0, DATIVE_ARROW),
    // A pyrrole N has no free pair: it reaches a metal only without its hydrogen. Copy As SMILES has it right
    // and warns of a lost H all the same: its check does not know this rule.
    // The expected answer is ChemDraft's convention.
    ringToMetal("dative pyrrole N to zinc", "C4H4NZn: N CH CH CH CH Zn", 4, "Zn", 1,
      { ...DATIVE_AS_SINGLE, "Copy As SMILES": "export.smiles_dative_bond, export.smiles_hydrogen_loss" }, "RDKit"),
    ...([["S", "dative thiolate to gold", "CH3AuS: CH3 S- Au+"], ["Se", "dative selenolate to gold", "CH3AuSe: CH3 Se- Au+"]] as const)
      .map(([element, id, expected]) => drawn(id, expected,
        [atom("c", "C", 70), atom("x", element, 120, 100, { formalCharge: -1 }), atom("au", "Au", 170, 100, { formalCharge: 1 })],
        [bond("c-x", "c", "x"), bond("d", "x", "au", "single", dative)], { warnings: DATIVE_AS_SINGLE, smilesRoute: "native",
          fileBonds: ["1-2:1", "2-3:dative"] })),
    ...oxides(),
    // Drawn without the +: the H is counted as the engines count it, and the badge stays.
    // The expected answer is ChemDraft's convention.
    star("P with 4 single bonds and no charge", "C4H13P: PH CH3 CH3 CH3 CH3", atom("x", "P", 110), "C", 4,
      { badges: badge("x", "P has charge 0, expected 1 for valence 4."),
        warnings: { ...VALENCE_WARNED, ...MOLFILE_VALENCE("P1 has charge 0, expected 1 for valence 4.") } }),
    // The expected answer is ChemDraft's convention.
    star("S with 3 single bonds and no charge", "C3H10S: SH CH3 CH3 CH3", atom("x", "S", 110), "C", 3,
      { badges: badge("x", "S has unsupported valence 3."),
        warnings: { ...VALENCE_WARNED, ...MOLFILE_VALENCE("S1 has unsupported valence 3.") } }),
    star("charged P on one carbon", "CH6P: PH3+ CH3", atom("x", "P", 110, 100, { formalCharge: 1 }), "C", 1),
    star("charged S on one carbon", "CH5S: SH2+ CH3", atom("x", "S", 110, 100, { formalCharge: 1 }), "C", 1),
    star("radical P on one carbon", "CH4P: PH• CH3", atom("x", "P", 110, 100, { markRadicals: 1 }), "C", 1),
    star("radical S on one carbon", "CH3S: S• CH3", atom("x", "S", 110, 100, { markRadicals: 1 }), "C", 1),
    ...typedBare(), ...onMetals());
  return rows;
}
