import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, MoleculeAtom, MoleculeObject } from "@chemdraft/chem-core";
import { inspectClipboardPayload, parseMolfileGraph } from "@chemdraft/clipboard-adapter";
import { atomDrawnHydrogenCount, nativeAtomLabelReading, nativeElementWithChargeLabel } from "@chemdraft/layout-engine";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { hillFormula } from "../../../packages/rdkit-adapter/src/composition";
import {
  applyClipboardPastePayload, copyAsMolfile, copyAsMolfileForExport, createNativeMolfileMolecule,
  createPhase4Document, getSelectedMolecule
} from "./documentWorkflow";
import { exportStructureListSdf } from "./structureListExport";
import { readMainWindowSources } from "./testSupport/mainWindowSources";

// The desktop loader would replace the real Node WASM loader used here.
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeAll(() => installNodeRdkitModuleLoader());

const flavors = ["v2000", "v3000"] as const;
type MolFlavor = typeof flavors[number];

interface SpelledLabelCase {
  name: string;
  label: string;
  element: string;
  hydrogens: number;
  charge: number;
  valence: number;
  attributes: string;
  smiles: string;
  formula: string;
  alone?: boolean;
  chargeLine?: string;
}

const methylammonium = {
  name: "NH3", label: "NH3", element: "N", hydrogens: 3, charge: 1, valence: 4,
  attributes: "CHG=1 VAL=4", smiles: "C[NH3+]", formula: "CH6N", chargeLine: "M  CHG  1   2   1"
};
const spelledLabels: SpelledLabelCase[] = [
  { name: "OH", label: "OH", element: "O", hydrogens: 1, charge: 0, valence: 2, attributes: "VAL=2", smiles: "CO", formula: "CH4O" },
  { name: "HO", label: "HO", element: "O", hydrogens: 1, charge: 0, valence: 2, attributes: "VAL=2", smiles: "CO", formula: "CH4O" },
  { name: "NH2", label: "NH2", element: "N", hydrogens: 2, charge: 0, valence: 3, attributes: "VAL=3", smiles: "CN", formula: "CH5N" },
  { name: "H2N", label: "H2N", element: "N", hydrogens: 2, charge: 0, valence: 3, attributes: "VAL=3", smiles: "CN", formula: "CH5N" },
  { name: "CH3", label: "CH3", element: "C", hydrogens: 3, charge: 0, valence: 4, attributes: "VAL=4", smiles: "CC", formula: "C2H6" },
  { name: "H3C", label: "H3C", element: "C", hydrogens: 3, charge: 0, valence: 4, attributes: "VAL=4", smiles: "CC", formula: "C2H6" },
  { name: "SH", label: "SH", element: "S", hydrogens: 1, charge: 0, valence: 2, attributes: "VAL=2", smiles: "CS", formula: "CH4S" },
  { name: "HS", label: "HS", element: "S", hydrogens: 1, charge: 0, valence: 2, attributes: "VAL=2", smiles: "CS", formula: "CH4S" },
  methylammonium,
  { ...methylammonium, name: "H3N", label: "H3N" },
  { name: "HO (alone)", label: "HO", element: "O", hydrogens: 1, charge: -1, valence: 1,
    attributes: "CHG=-1 VAL=1", smiles: "[OH-]", formula: "HO", alone: true, chargeLine: "M  CHG  1   1  -1" }
];

function documentWithLabel(label: string, formalCharge = 0, alone = false, markRadicals?: number): ChemDraftDocument {
  const document = createPhase4Document("Spelled MOL");
  const b: MoleculeAtom = {
    id: "b", element: label, labelLiteral: true, x: alone ? 0 : 22, y: 0, formalCharge,
    ...(markRadicals === undefined ? {} : { markRadicals })
  };
  const molecule: MoleculeObject = {
    id: "m", type: "molecule", x: 0, y: 0, width: alone ? 0 : 22, height: 0, rotation: 0, style: {},
    structure: "", structureFormat: "unknown", superatoms: [], rGroups: [],
    atoms: alone ? [b] : [{ id: "a", element: "C", x: 0, y: 0, formalCharge: 0 }, b],
    bonds: alone ? [] : [{ id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" }]
  };
  document.pages[0]!.objects = [molecule];
  document.selection.objectIds = [molecule.id];
  return document;
}

function expectSpelledAtomLine(contents: string, flavor: MolFlavor, row: SpelledLabelCase) {
  const lines = contents.split("\n");
  if (flavor === "v2000") {
    expect(lines).toContain(
      `    ${row.alone ? "0.0000" : "1.5000"}    0.0000    0.0000 ${row.element}   0  0  0  0  0  ${row.valence}  0  0  0  0  0  0`
    );
    expect(lines.filter(line => line.startsWith("M  CHG"))).toEqual(row.chargeLine ? [row.chargeLine] : []);
  } else {
    expect(lines).toContain(
      `M  V30 ${row.alone ? "1" : "2"} ${row.element} ${row.alone ? "0" : "1.5"} 0 0 0 ${row.attributes}`
    );
  }
}

async function expectLabelIdentity(contents: string, row: SpelledLabelCase) {
  const identifiers = (await computeStructureIdentifiers(contents, { includeAtomStates: true }))!;
  expect(identifiers?.smiles).toBe(row.smiles);
  const states = identifiers.smilesAtomStates!;
  const order = identifiers.smilesAtomOrder!;
  const atomCount = row.alone ? 1 : 2;
  expect(states).toHaveLength(atomCount);
  expect(order).toHaveLength(atomCount);
  expect(states[order.indexOf(atomCount - 1)]).toEqual({
    element: row.element, hydrogenCount: row.hydrogens, formalCharge: row.charge, isotope: 0, nRad: 0
  });
  if (!row.alone) {
    expect(states[order.indexOf(0)]).toEqual({ element: "C", hydrogenCount: 3, formalCharge: 0, isotope: 0, nRad: 0 });
  }
  const elementCounts = new Map<string, number>();
  let hydrogens = 0;
  for (const state of states) {
    elementCounts.set(state.element, (elementCounts.get(state.element) ?? 0) + 1);
    hydrogens += state.hydrogenCount;
  }
  elementCounts.set("H", hydrogens);
  expect(hillFormula(Array.from(elementCounts, ([symbol, count]) => ({ symbol, count })))).toBe(row.formula);
  const graph = parseMolfileGraph(contents);
  expect(graph.atoms).toHaveLength(atomCount);
  expect(graph.bonds.map(bond => bond.order)).toEqual(row.alone ? [] : ["single"]);
}

async function copyVerified(document: ChemDraftDocument, flavor: MolFlavor, warnings: string[]) {
  const contents = await copyAsMolfileForExport(document, flavor, warnings, computeStructureIdentifiers);
  expect(contents).toBeDefined();
  return contents!;
}

function pasteMolText(text: string) {
  const payload = inspectClipboardPayload({ types: ["text/plain"], textItems: [{ type: "text/plain", text }] });
  expect(payload.kind).toBe("molfile");
  const pasted = applyClipboardPastePayload(createPhase4Document("Paste target"), payload, { x: 260, y: 260 });
  const molecule = getSelectedMolecule(pasted.document);
  expect(molecule, pasted.status).toBeDefined();
  return { document: pasted.document, molecule: molecule! };
}

const dummyAtomV2000 = "    1.5000    0.0000    0.0000 *   0  0  0  0  0  0  0  0  0  0  0  0";
const dummyAtomV3000 = "M  V30 2 * 1.5 0 0 0";
const dummyWarning = "; written as a dummy atom (*) — the label's group is not represented in the molfile.";

describe.each(flavors)("Copy As MOL %s with typed labels", flavor => {
  it.each(spelledLabels)("copies and pastes $name with its stated chemistry", async row => {
    const document = documentWithLabel(row.label, row.charge, row.alone);
    const before = structuredClone(document);
    const warnings: string[] = [];
    const contents = await copyVerified(document, flavor, warnings);
    expectSpelledAtomLine(contents, flavor, row);
    expect(warnings).toEqual([]);
    expect(document).toEqual(before);
    await expectLabelIdentity(contents, row);

    for (const text of [contents, contents.replaceAll("\n", "\r\n")]) {
      const pasted = pasteMolText(text);
      const { atoms, bonds } = pasted.molecule;
      expect(atoms).toHaveLength(row.alone ? 1 : 2);
      expect(bonds.map(bond => bond.order)).toEqual(row.alone ? [] : ["single"]);
      const labelAtom = atoms.at(-1)!;
      expect(labelAtom).toMatchObject({ element: row.element, formalCharge: row.charge });
      expect(labelAtom).not.toHaveProperty("labelLiteral");
      expect(labelAtom).not.toHaveProperty("hydrogenCount");
      expect(atomDrawnHydrogenCount(labelAtom, bonds, atoms)).toBe(row.hydrogens);
      const recopyWarnings: string[] = [];
      const recopy = await copyVerified(pasted.document, flavor, recopyWarnings);
      expect(recopyWarnings).toEqual([]);
      await expectLabelIdentity(recopy, row);
    }
  });

  it("preserves stereochemistry when the nitrogen is typed as NH2", async () => {
    const smiles = "C[C@H](N)C(=O)O";
    const canonical = (await computeStructureIdentifiers(smiles))?.smiles;
    expect(canonical).toMatch(/@/);
    const document = createPhase4Document("Spelled MOL");
    const molecule = createNativeMolfileMolecule(document, { x: 100, y: 100 }, depictSmiles2D(smiles).molfile, "molfile-v2000");
    expect(molecule.bonds.some(bond => bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed")).toBe(true);
    const nitrogens = molecule.atoms.filter(atom => atom.element === "N");
    expect(nitrogens).toHaveLength(1);
    Object.assign(nitrogens[0]!, { element: "NH2", labelLiteral: true });
    document.pages[0]!.objects = [molecule];
    document.selection.objectIds = [molecule.id];

    const before = structuredClone(document);
    const warnings: string[] = [];
    const contents = await copyVerified(document, flavor, warnings);
    expect((await computeStructureIdentifiers(contents))?.smiles).toBe(canonical);
    expect(warnings).toEqual([]);
    expect(document).toEqual(before);
    for (const text of [contents, contents.replaceAll("\n", "\r\n")]) {
      const pasted = pasteMolText(text);
      expect(pasted.molecule.atoms.filter(atom => atom.element === "N")).toHaveLength(1);
      const recopyWarnings: string[] = [];
      const recopy = await copyVerified(pasted.document, flavor, recopyWarnings);
      expect((await computeStructureIdentifiers(recopy))?.smiles).toBe(canonical);
      expect(recopyWarnings).toEqual([]);
    }
  });

  it.each([
    ["OMe", 3, 2, "M  V30 1 SUP 0 ATOMS=(2 2 3) XBONDS=(1 1) LABEL=OMe"],
    ["CO2H", 4, 3, "M  V30 1 SUP 0 ATOMS=(3 2 3 4) XBONDS=(1 1) LABEL=CO2H"]
  ] as const)("keeps expanded %s in a superatom group", (label, atomCount, bondCount, v3000Group) => {
    const warnings: string[] = [];
    const contents = copyAsMolfile(documentWithLabel(label), flavor, warnings)!;
    const graph = parseMolfileGraph(contents);
    expect(graph.atoms).toHaveLength(atomCount);
    expect(graph.bonds).toHaveLength(bondCount);
    expect(contents.split("\n")).toContain(flavor === "v2000" ? `M  SMT   1 ${label}` : v3000Group);
    expect(warnings).toEqual([]);
  });

  it.each(["C2H5", "Phe", "R"])("warns when %s is serialized as a dummy", label => {
    const warnings: string[] = [];
    const contents = copyAsMolfile(documentWithLabel(label), flavor, warnings)!;
    expect(contents.split("\n")).toContain(flavor === "v2000" ? dummyAtomV2000 : dummyAtomV3000);
    expect(warnings).toContain(`Atom label "${label}" is not an element symbol${dummyWarning}`);
  });

  it.each(["NH3+", "13CH3"])("warns for raw %s text that the chemistry grammar does not spell", label => {
    expect(nativeAtomLabelReading(label).kind).toBe("unrecognized");
    expect(nativeElementWithChargeLabel(label)).toBeUndefined();
    const warnings: string[] = [];
    const contents = copyAsMolfile(documentWithLabel(label), flavor, warnings)!;
    const graph = parseMolfileGraph(contents);
    expect(graph.atoms[1]).toMatchObject({ element: "*", formalCharge: 0 });
    expect(warnings).toContain(`Atom label "${label}" is not an element symbol${dummyWarning}`);
  });

  it("retains the stated zero H on sulfur with three carbon bonds through paste and re-copy", async () => {
    const document = documentWithLabel("SH0");
    const molecule = getSelectedMolecule(document)!;
    for (const [index, y] of [-22, 22].entries()) {
      const id = `c${index}`;
      molecule.atoms.push({ id, element: "C", x: 33, y, formalCharge: 0 });
      molecule.bonds.push({ id: `b${id}`, fromAtomId: "b", toAtomId: id, order: "single" });
    }
    const statedSulfur = (contents: string) => parseMolfileGraph(contents).atoms.find(atom => atom.element === "S");
    const contents = await copyVerified(document, flavor, []);
    expect(statedSulfur(contents)?.hydrogenCount).toBe(0);
    const pasted = pasteMolText(contents);
    const warnings: string[] = [];
    const recopied = await copyVerified(pasted.document, flavor, warnings);
    expect(statedSulfur(recopied)?.hydrogenCount).toBe(0);
    expect(pasted.molecule.atoms.find(atom => atom.element === "S")?.hydrogenCount).toBe(0);
    expect(warnings).toContainEqual(expect.stringContaining("unsupported valence 3"));
  });

  it("copies and pastes typed CH3 carrying a carbon-13 isotope field", async () => {
    const document = documentWithLabel("CH3");
    getSelectedMolecule(document)!.atoms[1]!.isotope = 13;
    const warnings: string[] = [];
    const contents = await copyVerified(document, flavor, warnings);
    expect(parseMolfileGraph(contents).atoms[1]).toMatchObject({ element: "C", isotope: 13, hydrogenCount: 3 });
    const pasted = pasteMolText(contents);
    expect(pasted.molecule.atoms[1]).toMatchObject({ element: "C", isotope: 13 });
    const recopied = await copyVerified(pasted.document, flavor, warnings);
    const expected = (await computeStructureIdentifiers("C[13CH3]"))?.smiles;
    expect(expected).toContain("13C");
    for (const molfile of [contents, recopied]) {
      expect((await computeStructureIdentifiers(molfile))?.smiles).toBe(expected);
    }
    expect(warnings).toEqual([]);
  });

  it("copies and pastes typed deuterium as isotope 2", async () => {
    const warnings: string[] = [];
    const contents = await copyVerified(documentWithLabel("D"), flavor, warnings);
    expect(parseMolfileGraph(contents).atoms[1]?.element).toBe("D");
    const pasted = pasteMolText(contents);
    expect(pasted.molecule.atoms[1]?.element).toBe("D");
    const recopied = await copyVerified(pasted.document, flavor, warnings);
    const expected = (await computeStructureIdentifiers("C[2H]"))?.smiles;
    expect(expected).toContain("[2H]");
    for (const molfile of [contents, recopied]) {
      expect((await computeStructureIdentifiers(molfile))?.smiles).toBe(expected);
    }
    expect(warnings).toEqual([]);
  });

  it.each([["CH3", 5], ["NH2", 4]])("warns when two carbon bonds overfill typed %s", (label, total) => {
    const document = documentWithLabel(label);
    const molecule = getSelectedMolecule(document)!;
    molecule.atoms.push({ id: "c", element: "C", x: 44, y: 0, formalCharge: 0 });
    molecule.bonds.push({ id: "bc", fromAtomId: "b", toAtomId: "c", order: "single" });
    const warnings: string[] = [];
    const contents = copyAsMolfile(document, flavor, warnings)!;
    expect(parseMolfileGraph(contents).bonds).toHaveLength(2);
    expect(warnings).toContainEqual(expect.stringContaining(`${label}2 puts ${total} bonds on ${label[0]}`));
  });

  it("keeps R3 as a dummy with atom map 3", () => {
    const warnings: string[] = [];
    const lines = copyAsMolfile(documentWithLabel("R3"), flavor, warnings)!.split("\n");
    if (flavor === "v2000") {
      expect(lines[5]!.slice(60, 63)).toBe("  3");
      expect(lines[5]).toBe(`${dummyAtomV2000.slice(0, 60)}  3${dummyAtomV2000.slice(63)}`);
    } else {
      expect(lines).toContain("M  V30 2 * 1.5 0 0 3");
    }
    expect(warnings).toEqual([]);
  });

  it("keeps the radical record and explains why radical NH is a dummy", () => {
    const warnings: string[] = [];
    const lines = copyAsMolfile(documentWithLabel("NH", 0, false, 1), flavor, warnings)!.split("\n");
    if (flavor === "v2000") {
      expect(lines).toContain(dummyAtomV2000);
      expect(lines).toContain("M  RAD  1   2   2");
    } else {
      expect(lines).toContain(`${dummyAtomV3000} RAD=2`);
    }
    expect(warnings).toContain(
      `Atom label "NH" stands for a group here (it carries radical electrons, so its stated hydrogen count cannot be preserved)${dummyWarning}`
    );
  });
});

it.each([
  ["clipboard.copyAs.inchi", "InChI", "inchi"],
  ["clipboard.copyAs.inchiKey", "InChI Key", "inchiKey"]
] as const)("%s writes the identifier for typed NH2", async (commandId, label, identifier) => {
  const source = readMainWindowSources();
  const start = source.indexOf('case "clipboard.copyAs.inchiKey": {');
  const end = source.indexOf("\n      case ", start + 1);
  const branch = source.slice(start, end)
    .replace('case "clipboard.copyAs.inchiKey": ', "")
    .replace("const warnings: string[] =", "const warnings =")
    .replace('import("./rdkitWasmLoader")', "loadWasm()")
    .replace('import("@chemdraft/rdkit-adapter/identifiers")', "loadIdentifiers()");
  const runCommand = new Function("commandId", "current", "serializeCopyAsMolfile", "setStatus", "writeText",
    "loadWasm", "loadIdentifiers", "scope", `return (async () => ${branch})();`);
  const setStatus = vi.fn();
  const writeText = vi.fn();
  const expected = (await computeStructureIdentifiers("CN"))?.[identifier];
  expect(expected).toBeTruthy();
  await runCommand(commandId, documentWithLabel("NH2"), copyAsMolfile, setStatus, writeText,
    async () => ({ registerRdkitWasmLoader: vi.fn() }), async () => ({ computeStructureIdentifiers }),
    { warnings: [] });
  expect(setStatus.mock.calls).toEqual([[`Computing ${label}…`]]);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(expected, label, []);
});

it("exports typed methylammonium to SDF with the same V2000 atom and SMILES", async () => {
  const result = await exportStructureListSdf(documentWithLabel(methylammonium.label, methylammonium.charge));
  expectSpelledAtomLine(result.contents, "v2000", methylammonium);
  expect(result.contents).toContain("> <SMILES>\nC[NH3+]\n");
  expect(result.warnings).toEqual([]);
});
