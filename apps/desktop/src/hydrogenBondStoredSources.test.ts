// A stored molfile source never reaches an engine or a check holding a hydrogen
// bond record (V3000 bond type 10), and removing those records removes nothing else: a pasted source
// keeps every other byte, atom maps included.
import { readFileSync } from "node:fs";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { inspectClipboardPayload } from "@chemdraft/clipboard-adapter";
import {
  admitParsedDocument, applyPatch, isHydrogenBond, moleculeToMolfileV3000,
  type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { compareStoredSource, moleculeSmiles, storedSourceDescribesDrawing } from "@chemdraft/document-workflow-core";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { createDocumentSessionSource } from "./documentSession";
import {
  analysisFacingStructure, applyClipboardPastePayload, createPhase4Document, createSelectionClipboardPayload, normalizeCommittedDocument,
  openNativeDocument, parseSelectionClipboardPayload, pasteSelectionClipboardPayload, refreshNativeSingleBondGraph,
  serializeSelectionClipboardPayload, validationFacingStructure
} from "./documentWorkflow";
import { pluginFacingStructure } from "./plugins/selectionSnapshot";
import { MemoryStorage } from "./testSupport/memoryStorage";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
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
