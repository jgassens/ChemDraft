// A stored molfile source never reaches an engine or a check holding a hydrogen
// bond record (V3000 bond type 10), and removing those records removes nothing else: a pasted source
// keeps every other byte, atom maps included.
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { inspectClipboardPayload } from "@chemdraft/clipboard-adapter";
import { isHydrogenBond, moleculeToMolfileV3000, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { storedSourceDescribesDrawing } from "@chemdraft/document-workflow-core";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import {
  analysisFacingStructure, applyClipboardPastePayload, createPhase4Document, refreshNativeSingleBondGraph, validationFacingStructure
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
