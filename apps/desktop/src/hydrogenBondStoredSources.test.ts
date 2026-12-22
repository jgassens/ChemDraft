// A stored molfile source never reaches an engine or a check holding a hydrogen
// bond record (V3000 bond type 10), and removing those records removes nothing else: a pasted source
// keeps every other byte, atom maps included.
import { readFileSync } from "node:fs";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { inspectClipboardPayload } from "@chemdraft/clipboard-adapter";
import {
  admitParsedDocument, applyPatch, applyPatches, applyPatchWithHistory, createDocumentHistory, deserializeDocument, isHydrogenBond, moleculeToMolfileV3000,
  undo,
  type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import {
  chemicalIdentityMolfile, compareStoredSource, moleculeSmiles, storedSourceDescribesDrawing, withSoundStoredChemistry
} from "@chemdraft/document-workflow-core";
import { tableWithType10, typeTenSpellings } from "@chemdraft/document-workflow-core/testing";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import { hydrogenBondCases, withHydrogenBonds } from "@chemdraft/layout-engine/testing";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { createDocumentSessionSource } from "./documentSession";
import {
  analysisFacingStructure, applyClipboardPastePayload, applyNativeBondDisplayStyleTarget, applyNativeMoleculeDeleteTarget, createNativeMolfileMolecule,
  createPhase4Document, createSelectionClipboardPayload, nativeBondEditStatus, nativeMoleculePartDeletePatch, normalizeCommittedDocument,
  openNativeDocument, parseSelectionClipboardPayload, pasteSelectionClipboardPayload, refreshNativeSingleBondGraph,
  serializeSelectionClipboardPayload, storedSourceNoticeStatus, validationFacingStructure
} from "./documentWorkflow";
import { applyEraserSweep } from "./documentWindow/selection/regionSelection";
import { pluginFacingStructure } from "./plugins/selectionSnapshot";
import { MemoryStorage } from "./testSupport/memoryStorage";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
// The repair as it is; a test may make one call throw.
vi.mock("@chemdraft/document-workflow-core", async original => {
  const actual = await original<typeof import("@chemdraft/document-workflow-core")>();
  return { ...actual, withSoundStoredChemistry: vi.fn(actual.withSoundStoredChemistry) };
});
beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
afterEach(() => vi.unstubAllGlobals());

const atom = (id: string, element: string, x: number): MoleculeAtom => ({ id, element, x, y: 200, formalCharge: 0 });
const bond = (id: string, from: string, to: string, order: MoleculeBond["order"] = "single"): MoleculeBond => ({ id, fromAtomId: from, toAtomId: to, order });

/** Methanol and a water, hydrogen-bonded, with atom map 7 on the water's oxygen. */
function mappedSource() {
  const atoms = [atom("c", "C", 100), atom("o", "O", 130), atom("w", "O", 175)];
  const bonds = [bond("co", "c", "o"), bond("h", "o", "w", "hydrogen")];
  const drawn = refreshNativeSingleBondGraph({
    id: "m", type: "molecule", x: 80, y: 150, width: 120, height: 100, rotation: 0, style: {},
    structure: "", structureFormat: "smiles", atoms, bonds, superatoms: [], rGroups: []
  }, atoms, bonds);
  const text = write(drawn, { hydrogenBonds: "export" })
    .replace(/^(M {2}V30 3 O .+ )0$/m, (_match, prefix: string) => `${prefix}7`);
  expect(text).toMatch(/^M {2}V30 3 O .+ 7$/m);
  expect(text).toMatch(/^M {2}V30 2 10 2 3$/m);
  return { drawn, text };
}

const typeTen = /^M {2}V30 \d+ 10 /m;
const write = (molecule: MoleculeObject, options: { hydrogenBonds?: "export" } = {}) => moleculeToMolfileV3000(molecule, {
  fromDocFrame: true, kekuleBondOrders: nativeBondOrderResolution(molecule.atoms, molecule.bonds).kekuleOrders, ...options
}).contents;

describe("pasting a molfile with a hydrogen bond", () => {
  it("removes only the type 10 record from the stored source: atom maps and every other line stay", () => {
    const { text } = mappedSource();
    const pasted = applyClipboardPastePayload(createPhase4Document("Paste"), inspectClipboardPayload({
      types: ["chemical/x-mdl-molfile"], textItems: [{ type: "chemical/x-mdl-molfile", text }]
    }), { x: 300, y: 300 });
    const molecule = pasted.document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
    expect(molecule.bonds.filter(isHydrogenBond)).toHaveLength(1);
    expect(molecule.structure).not.toMatch(typeTen);
    expect(molecule.structure).toMatch(/^M {2}V30 3 O .+ 7$/m);
    const lines = (value: string) => value.split(/\r?\n/);
    expect(lines(molecule.structure)).toEqual(lines(text)
      .filter(line => !/^M {2}V30 2 10 2 3$/.test(line))
      .map(line => line.replace(/^M {2}V30 COUNTS (\d+) \d+/, "M  V30 COUNTS $1 1")));
  });
});

describe("pasting a molfile whose bond numbers are written +1", () => {
  it("leaves the type 10 record out of the stored source like any other", () => {
    const { text } = mappedSource();
    const signed = text.replace("M  V30 2 10 2 3", "M  V30 +2 10 2 3").replace("M  V30 1 1 1 2", "M  V30 +1 1 1 2");
    expect(signed).toContain("M  V30 +2 10 2 3");
    const pasted = applyClipboardPastePayload(createPhase4Document("Paste"), inspectClipboardPayload({
      types: ["chemical/x-mdl-molfile"], textItems: [{ type: "chemical/x-mdl-molfile", text: signed }]
    }), { x: 300, y: 300 });
    const molecule = pasted.document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
    expect(molecule.bonds.filter(isHydrogenBond)).toHaveLength(1);
    expect(molecule.structure).not.toMatch(/^M {2}V30 \S+ 10 /m);
    expect(molecule.structure).toMatch(/^M {2}V30 COUNTS 3 1 /m);
    expect(storedSourceDescribesDrawing(molecule)).toBe(true);
  });
});

describe("pasting a table whose type 10 record is spelled in a way the stripper does not know", () => {
  const type = "chemical/x-mdl-molfile";
  const paste = (text: string) => applyClipboardPastePayload(createPhase4Document("Paste"),
    inspectClipboardPayload({ types: [type], textItems: [{ type, text }] }), { x: 300, y: 300 });
  const pastedMolecule = (document: ChemDraftDocument) => document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  const drawing = (name: string) => {
    const drawn = withHydrogenBonds(hydrogenBondCases.find(entry => entry.name === name)!, "between");
    return refreshNativeSingleBondGraph(drawn, drawn.atoms, drawn.bonds);
  };

  describe.each(typeTenSpellings)("%s", (_name, format, respell) => {
    it.each(["ethanol chain", "acetic acid dimer", "(R)-butan-2-ol with a wedge", "charged ammonium acetate"])("%s: none is stored", name => {
      const drawn = drawing(name);
      const result = paste(respell(tableWithType10(drawn, format)));
      const molecule = pastedMolecule(result.document);
      expect(molecule.bonds.filter(isHydrogenBond)).toHaveLength(drawn.bonds.filter(isHydrogenBond).length);
      expect(compareStoredSource(molecule)).toBe("describes");
      if (molecule.structureFormat !== "smiles") expect(molecule.structure).not.toMatch(/^M {2}V30\s+\S+\s+(?:-\s*\nM {2}V30\s+)?10\s/m);
      expect(molecule.chemistry?.formula).toBe(drawn.chemistry?.formula);
      expect(result.warnings.map(warning => warning.code)).not.toContain("clipboard.molfile_source_rewritten");
    });

    it("says in the warnings and the status that the atom maps went with the old text", () => {
      const table = tableWithType10(drawing("ethanol chain"), format).split("\n");
      const row = format === "molfile-v3000" ? table.findIndex(line => /^M {2}V30 1 C /.test(line)) : 4;
      table[row] = format === "molfile-v3000" ? table[row]!.replace(/ 0$/, " 7") : `${table[row]!.padEnd(60, "  0").slice(0, 60)}  7${table[row]!.slice(63)}`;
      const result = paste(respell(table.join("\n")));
      const message = "The stored copy of a molecule with a hydrogen bond did not match its drawing and was written again from it. Lost with the old copy: atom-map numbers.";
      expect(result.warnings).toContainEqual({ code: "clipboard.molfile_source_rewritten", message });
      expect(result.status).toContain(message);
    });
  });

  it("is taken out of every block of an RXN paste, and the status names the block that lost something", () => {
    const table = tableWithType10(drawing("ethanol chain"), "molfile-v3000").replace("M  V30 BEGIN BOND", "M  V30  BEGIN BOND");
    const mapped = table.replace(/^(M {2}V30 1 C .+ )0$/m, (_match, prefix: string) => `${prefix}7`);
    const result = applyClipboardPastePayload(createPhase4Document("Paste"), { kind: "rxnfile", text: ["$RXN", "", "  test", "", "  1  1", "$MOL", table.trimEnd(), "$MOL", mapped].join("\n"), warnings: [] }, { x: 200, y: 300 });
    const molecules = result.document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
    expect(molecules.map(molecule => [molecule.bonds.filter(isHydrogenBond).length, compareStoredSource(molecule)])).toEqual([[1, "describes"], [1, "describes"]]);
    expect(result.status).toContain("; product 1: The stored copy of a molecule with a hydrogen bond did not match its drawing");
    expect(result.status).not.toContain("reactant 1");
  });

  it("still lands when the repair fails: the text is left out, with a warning", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.mocked(withSoundStoredChemistry).mockImplementationOnce(() => { throw new Error("no text"); });
    const drawn = drawing("ethanol chain");
    const result = paste(tableWithType10(drawn, "molfile-v3000"));
    const molecule = pastedMolecule(result.document);
    expect([molecule.structureFormat, molecule.structure]).toEqual(["smiles", ""]);
    expect(molecule.atoms).toHaveLength(drawn.atoms.length);
    expect(molecule.chemistry?.formula).toBe(drawn.chemistry?.formula);
    expect(result.warnings.map(warning => warning.code)).toContain("clipboard.molfile_source_rewritten");
    expect(result.status).toContain("could not be checked against its drawing, so it was removed.");
  });

  it("leaves a table without one byte for byte as it was pasted", () => {
    const { molecule } = hydrogenBondCases.find(entry => entry.name === "ethanol chain")!;
    const text = tableWithType10(molecule, "molfile-v3000");
    expect(pastedMolecule(paste(text).document).structure).toBe(text);
  });

  it("still strips a record the drawing has no hydrogen bond for", () => {
    const drawn = drawing("ethanol chain"), text = tableWithType10(drawn, "molfile-v3000");
    const graph = { format: "molfile-v3000" as const, atoms: [{ id: "a", element: "C", x: 0, y: 0, formalCharge: 0 }], bonds: [], warnings: [] };
    expect(createNativeMolfileMolecule(createPhase4Document("Paste"), { x: 300, y: 300 }, text, "molfile-v3000", graph).structure).not.toMatch(typeTen);
  });
});

describe("a plugin reading a molecule too large for the V2000 table", () => {
  // A thousand separate waters, the first two hydrogen-bonded: only the stored text can be handed over.
  const atoms = Array.from({ length: 1000 }, (_, index) => atom(`w${index}`, "O", 20 * index));
  const waters: MoleculeObject = { ...mappedSource().drawn, atoms, bonds: [bond("h", "w0", "w1", "hydrogen")],
    structureFormat: "smiles", structure: atoms.map(() => "O").join(".") };

  it("gets the stored text when it describes the drawing", () => {
    const warnings: string[] = [];
    expect(pluginFacingStructure(waters, warnings).structure).toBe(waters.structure);
    expect(warnings.join()).not.toContain("does not match its drawing");
  });

  it("gets the drawing's own SMILES when the stored text reads the hydrogen bond as a real one", () => {
    const warnings: string[] = [];
    const joined = { ...waters, structure: waters.structure.replace("O.O", "OO") };
    expect(pluginFacingStructure(joined, warnings)).toEqual({ structureFormat: "smiles", structure: waters.structure, connectionPoints: [] });
    expect(warnings.at(-1)).toBe("The stored structure of molecule m does not match its drawing and was not used.");
  });
});

describe("a stored source with a hydrogen bond record, from a file saved before records were left out", () => {
  const { text } = mappedSource();
  const stored = (): MoleculeObject => ({ ...mappedSource().drawn, atoms: [], bonds: [], structureFormat: "molfile-v3000", structure: text });

  it("is analyzed without the record", () => {
    const facing = analysisFacingStructure(stored());
    expect(facing.structure).not.toMatch(typeTen);
    expect(facing.structure).toMatch(/^M {2}V30 3 O /m);
  });

  it("is validated without the record", () => {
    const facing = validationFacingStructure(stored());
    expect(facing.value).not.toMatch(typeTen);
    expect(facing.format).toBe("molfile-v3000");
  });
});

describe("a file release 1.2.5 left with its hydrogen bonds read as real ones", () => {
  // How it was made: packages/document-workflow-core/tests/hydrogenBondsSavedBy125.test.ts.
  const contents = readFileSync(new URL("../../../packages/document-workflow-core/tests/fixtures/hydrogenBonds-saved-by-1.2.5.json", import.meta.url), "utf8");
  const molecules = (document: ChemDraftDocument) => document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
  const install = (text: string) => normalizeCommittedDocument(admitParsedDocument(openNativeDocument(text).document!), { preserveElectronMarks: true });
  const entries: [name: string, enter: () => ChemDraftDocument][] = [
    ["opened", () => install(contents)],
    // An autosave of the file as read, before anything repaired it.
    ["restored from a session", () => install(createDocumentSessionSource(openNativeDocument(contents).document!).contents)],
    ["pasted from the native clipboard", () => {
      const source = openNativeDocument(contents).document!;
      const selected = applyPatch(source, { op: "setSelection", pageId: source.pages[0]!.id, objectIds: molecules(source).map(object => object.id) });
      const bytes = serializeSelectionClipboardPayload(createSelectionClipboardPayload(selected, [])!);
      return pasteSelectionClipboardPayload(createPhase4Document("Paste"), parseSelectionClipboardPayload(bytes)!, { x: 300, y: 300 });
    }]
  ];

  it.each(entries)("%s: text, formula, offline SMILES and plugin text are those of the molecule without the bond", async (_name, enter) => {
    installNodeRdkitModuleLoader();
    const canonical = async (text: string) => (await computeStructureIdentifiers(text))?.smiles;
    const all = molecules(enter());
    expect(all).toHaveLength(40);
    // The file holds each molecule with its hydrogen bond, then the same one without it.
    for (let index = 0; index < all.length; index += 2) {
      const [repaired, control] = [all[index]!, all[index + 1]!];
      expect([repaired.bonds.filter(isHydrogenBond).length, control.bonds.filter(isHydrogenBond).length]).toEqual([1, 0]);
      const hasGroupLabel = repaired.atoms.some(entry => entry.element === "OMe");
      expect(compareStoredSource(repaired)).toBe(hasGroupLabel ? "unknown" : "describes");
      const plugin = (await canonical(pluginFacingStructure(repaired).structure))!;
      expect(plugin).toBe(await canonical(pluginFacingStructure(control).structure));
      // The native writer's SMILES states no stereo; a table states the drawing's.
      expect(await canonical(repaired.structure)).toBe(repaired.structureFormat === "smiles" ? await canonical(plugin.replace(/@+|[\\/]/g, "")) : plugin);
      expect(repaired.chemistry?.formula).toBe(control.chemistry?.formula);
      expect(await canonical(await moleculeSmiles(repaired, 0, [], undefined))).toBe(await canonical(await moleculeSmiles(control, 0, [], undefined)));
    }
  });
});

describe("erasing or restyling beside a hydrogen bond release 1.2.5 read as a real one", () => {
  // The file as read, before the repair on opening: what a session can still hold.
  const saved = deserializeDocument(readFileSync(new URL("../../../packages/document-workflow-core/tests/fixtures/hydrogenBonds-saved-by-1.2.5.json", import.meta.url), "utf8"));
  const pageId = saved.pages[0]!.id;
  const moleculeIn = (document: ChemDraftDocument, id: string) => document.pages[0]!.objects.find((object): object is MoleculeObject => object.id === id)!;
  const hydrogenBondOf = (molecule: MoleculeObject) => molecule.bonds.find(isHydrogenBond)!;
  const target = (molecule: MoleculeObject, { id, fromAtomId, toAtomId }: MoleculeBond) =>
    ({ objectId: molecule.id, kind: "bond" as const, bondId: id, fromAtomId, toAtomId, distanceToPointer: 0 });
  const parts = (molecule: MoleculeObject) => ({ objectId: molecule.id, kind: "parts" as const, atomIds: [], bondIds: [hydrogenBondOf(molecule).id] });
  const erasures: [name: string, erase: (document: ChemDraftDocument, molecule: MoleculeObject) => ChemDraftDocument][] = [
    ["the Delete key", (document, molecule) => applyNativeMoleculeDeleteTarget(document, target(molecule, hydrogenBondOf(molecule)))],
    ["an eraser sweep", (document, molecule) => applyEraserSweep(document, { objectIds: [], moleculeParts: [parts(molecule)] })]
  ];
  const names = ["water-methanol", "aminoethenol", "butanol-wedge", "methoxyethane", "methoxyethanol"];
  const states = names.flatMap(name => ["edit", "validate", "both", "spin"].map(state => `${name}.${state}`));
  const canonical = async (text: string) => (await computeStructureIdentifiers(text))?.smiles;
  beforeEach(() => installNodeRdkitModuleLoader());

  /** Every answer is that of the same molecule never given the bond. */
  async function expectAnswersOf(control: MoleculeObject, molecule: MoleculeObject) {
    const drawing = (await canonical(chemicalIdentityMolfile(molecule)))!;
    expect(drawing).toBe(await canonical(chemicalIdentityMolfile(control)));
    expect(await canonical(molecule.structure)).toBe(molecule.structureFormat === "smiles" ? await canonical(drawing.replace(/@+|[\\/]/g, "")) : drawing);
    expect(await canonical(await moleculeSmiles(molecule, 0, [], undefined))).toBe(await canonical(await moleculeSmiles(control, 0, [], undefined)));
    expect(await canonical(pluginFacingStructure(molecule).structure)).toBe(await canonical(pluginFacingStructure(control).structure));
    expect([molecule.chemistry?.formula, molecule.chemistry?.exactMass]).toEqual([control.chemistry?.formula, control.chemistry?.exactMass]);
  }

  describe.each(erasures)("%s", (_name, erase) => {
    it.each(states)("%s: the text and record left are the drawing's", async id => {
      const before = moleculeIn(saved, `${id}.hb`);
      const after = moleculeIn(erase(saved, before), before.id);
      expect(after.bonds).toEqual(before.bonds.filter(bond => !isHydrogenBond(bond)));
      await expectAnswersOf(moleculeIn(saved, `${id}.plain`), after);
    });
  });

  it.each(states)("%s: a bond made dashed beside it, then the hydrogen bond erased", async id => {
    const before = moleculeIn(saved, `${id}.hb`);
    const single = before.bonds.find(bond => bond.order === "single" && !bond.display?.bondStyle)!;
    const styled = applyNativeBondDisplayStyleTarget(saved, target(before, single), "dashed-single");
    const dashed = moleculeIn(styled, before.id);
    expect(dashed.bonds.map(bond => bond.display?.bondStyle)).toContain("dashed-single");
    expect(compareStoredSource(dashed)).toBe(before.atoms.some(entry => entry.element === "OMe") ? "unknown" : "describes");
    await expectAnswersOf(moleculeIn(saved, `${id}.plain`), dashed);
    await expectAnswersOf(moleculeIn(saved, `${id}.plain`), moleculeIn(erasures[0]![1](styled, dashed), before.id));
  });

  it("C1=CON1 does not outlive the erased bond, and one Undo restores the earlier state exactly", () => {
    const before = moleculeIn(saved, "aminoethenol.edit.hb");
    expect(before.structure).toBe("C1=CON1");
    const history = applyPatchWithHistory(createDocumentHistory(saved), nativeMoleculePartDeletePatch(saved, parts(before))!);
    expect(moleculeIn(history.present, before.id).structure).toBe("NC=CO");
    expect(history.past).toHaveLength(1);
    expect(undo(history).present).toEqual(saved);
  });

  it("a sound molecule keeps its text, record and copy as they are", () => {
    const { drawn, text } = mappedSource();
    const structure = write(drawn).split("\n").map(line => /^M {2}V30 3 O /.test(line) ? line.replace(/ 0$/, " 7") : line).join("\n");
    expect(text).toContain(" 7\n");
    const sound: MoleculeObject = { ...drawn, structureFormat: "molfile-v3000", structure };
    const document = applyPatches(createPhase4Document("Erase"), [{ op: "addObject", pageId, object: sound }]);
    const placed = moleculeIn(document, "m"), after = moleculeIn(erasures[0]![1](document, placed), "m");
    expect([after.structure, after.chemistry, after.compatibility]).toEqual([structure, placed.chemistry, placed.compatibility]);
  });

  it("the status says what a wrong text took with it, after an erase and after a line style", () => {
    const document = applyPatch(saved, { op: "updateObject", objectId: "water-methanol.edit.hb", changes: { structure: "C[O:7]O" } });
    const before = moleculeIn(document, "water-methanol.edit.hb"), single = before.bonds.find(bond => bond.order === "single")!;
    const lost = "The stored copy of a molecule with a hydrogen bond did not match its drawing and was written again from it. Lost with the old copy: atom-map numbers.";
    expect(storedSourceNoticeStatus(document, erasures[0]![1](document, before), "Erased bond")).toBe(`Erased bond. ${lost}`);
    const styled = applyNativeBondDisplayStyleTarget(document, target(before, single), "dashed-single");
    expect(nativeBondEditStatus(document, styled, "Applied style")).toBe(`Applied style. ${lost}`);
    expect(nativeBondEditStatus(styled, erasures[0]![1](styled, moleculeIn(styled, before.id)), "Erased bond")).toBe("Erased bond");
  });

  it("is done also when the repair fails: text and copy are left out, and the user is told", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const document = applyPatch(saved, { op: "updateObject", objectId: "aminoethenol.both.hb", changes: { compatibility: { warnings: [], unknown: { smiles: "C1=CON1", kept: 1 } } } });
    const before = moleculeIn(document, "aminoethenol.both.hb");
    vi.mocked(withSoundStoredChemistry).mockImplementationOnce(() => { throw new Error("no text"); });
    const erased = erasures[0]![1](document, before), after = moleculeIn(erased, before.id);
    expect(after.bonds.some(isHydrogenBond)).toBe(false);
    expect([after.structureFormat, after.structure, after.compatibility?.unknown]).toEqual(["smiles", "", { kept: 1 }]);
    expect(after.chemistry?.formula).toBe("C2H5NO");
    expect(storedSourceNoticeStatus(document, erased, "Erased bond")).toBe("Erased bond. The stored copy of a molecule with a hydrogen bond could not be checked against its drawing, so it was removed.");
    expect(storedSourceNoticeStatus(erased, erased, "Erased bond")).toBe("Erased bond");
  });
});
