// A stored molfile source never reaches an engine, a check or the structure editor holding a hydrogen
// bond record (V3000 bond type 10), and removing those records removes nothing else: a pasted source
// keeps every other byte, atom maps included.
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { inspectClipboardPayload } from "@chemdraft/clipboard-adapter";
import { isHydrogenBond, moleculeToMolfileV3000, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import {
  analysisFacingStructure, applyClipboardPastePayload, createPhase4Document, refreshNativeSingleBondGraph, validationFacingStructure
} from "./documentWorkflow";
import { moleculeForEditor } from "./KetcherEditorHost";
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

describe("a stored source with a hydrogen bond record, from a file saved before records were left out", () => {
  const { text } = mappedSource();
  const stored = (): MoleculeObject => ({ ...mappedSource().drawn, atoms: [], bonds: [], structureFormat: "molfile-v3000", structure: text });

  it("is read without the record by the structure editor", () => {
    const given = moleculeForEditor(stored());
    expect(given.structure).not.toMatch(typeTen);
    expect(given.structure).toMatch(/^M {2}V30 3 O .+ 7$/m);
    const plain = { ...stored(), structure: given.structure };
    expect(moleculeForEditor(plain)).toBe(plain);
  });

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

describe("a stored source that joins what a hydrogen bond holds apart", () => {
  // As an earlier release wrote it: the hydrogen bond a real bond in the string or the connection table.
  const { drawn } = mappedSource();
  const joinedSmiles = (): MoleculeObject => ({ ...drawn, structureFormat: "smiles", structure: "COO" });
  const joinedCtab = (): MoleculeObject => ({ ...drawn, structureFormat: "molfile-v3000",
    structure: write({ ...drawn, bonds: drawn.bonds.map(entry => isHydrogenBond(entry) ? { ...entry, order: "single" as const } : entry) }) });

  it("is not given to the structure editor: the drawing's own SMILES is, with its pieces apart", () => {
    for (const stale of [joinedSmiles(), joinedCtab()]) {
      const given = moleculeForEditor(stale);
      expect(given.structureFormat).toBe("smiles");
      expect(given.structure.split(".")).toHaveLength(2);
      expect(given.atoms).toBe(stale.atoms);
    }
  });

  it("is given when it holds the drawing's pieces", () => {
    const right = { ...drawn, structureFormat: "smiles" as const, structure: "CO.O" };
    expect(moleculeForEditor(right)).toBe(right);
    const rightCtab = { ...drawn, structureFormat: "molfile-v3000" as const, structure: write(drawn) };
    expect(moleculeForEditor(rightCtab)).toBe(rightCtab);
  });
});
