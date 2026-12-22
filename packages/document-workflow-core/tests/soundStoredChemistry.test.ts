// `withSoundStoredChemistry`: the one repair behind open, restore, paste, plugin insert and the CLI, called on a
// molecule that still holds its hydrogen bond (after a MOL paste; before an edit takes the bond away).
import { describe, expect, it } from "vitest";
import { bondToFileForm, isHydrogenBond, moleculeToMolfileV2000, moleculeToMolfileV3000, type MoleculeObject } from "@chemdraft/chem-core";
import { parsedClipboardBondDisplay, parseMolfileGraph } from "@chemdraft/clipboard-adapter";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import { hydrogenBondCases, withHydrogenBonds } from "@chemdraft/layout-engine/testing";
import { compareStoredSource, moleculeSmiles, nativeSingleBondGraphSmiles, refreshNativeSingleBondGraph, withSoundStoredChemistry } from "../src/index";

const derived = (molecule: MoleculeObject) => refreshNativeSingleBondGraph(molecule, molecule.atoms, molecule.bonds);
const shared = (name: string) => derived(withHydrogenBonds(hydrogenBondCases.find(entry => entry.name === name)!, name === "HOD and a lone H" ? undefined : "between"));
const options = (molecule: MoleculeObject) => ({ fromDocFrame: true, kekuleBondOrders: nativeBondOrderResolution(molecule.atoms, molecule.bonds).kekuleOrders });
const joined = (molecule: MoleculeObject): MoleculeObject => ({ ...molecule, bonds: molecule.bonds.map(bond => bondToFileForm(bond)) });

/** The V2000 table of an outside writer that puts the type 10 record there. */
function v2000WithType10(molecule: MoleculeObject): string {
  const lines = moleculeToMolfileV2000(molecule, options(molecule)).contents.split("\n");
  const atoms = Number(lines[3]!.slice(0, 3)), bonds = Number(lines[3]!.slice(3, 6)), pad = (value: number) => String(value).padStart(3);
  const place = (id: string) => pad(molecule.atoms.findIndex(atom => atom.id === id) + 1);
  const hydrogen = molecule.bonds.filter(isHydrogenBond).map(bond => `${place(bond.fromAtomId)}${place(bond.toAtomId)} 10  0  0  0  0`);
  lines[3] = `${pad(atoms)}${pad(bonds + hydrogen.length)}${lines[3]!.slice(6)}`;
  lines.splice(4 + atoms + bonds, 0, ...hydrogen);
  return lines.join("\n");
}

/** A pasted table beside the drawing the reader makes of it. */
function pasted(table: string, structureFormat: "molfile-v2000" | "molfile-v3000"): MoleculeObject {
  const graph = parseMolfileGraph(table);
  const atoms = graph.atoms.map(atom => ({ ...atom, y: -atom.y })) as MoleculeObject["atoms"];
  const bonds = graph.bonds.map(({ bondStyle, dativeArrow, ...bond }) => ({ ...bond, display: parsedClipboardBondDisplay({ bondStyle, dativeArrow }) }));
  return { ...derived({ ...shared("ethanol chain"), atoms, bonds }), structureFormat, structure: table };
}

describe("a pasted table whose hydrogen bond record the stripper does not know", () => {
  const spellings: [name: string, format: "molfile-v2000" | "molfile-v3000", respell: (table: string) => string][] = [
    ["V3000, a tab after M  V30", "molfile-v3000", table => table.replace(/^M {2}V30 (?=\d+ 10 )/gm, "M  V30\t")],
    ["V3000, two spaces before BEGIN BOND", "molfile-v3000", table => table.replace("M  V30 BEGIN BOND", "M  V30  BEGIN BOND")],
    ["V3000, no END BOND", "molfile-v3000", table => table.replace("M  V30 END BOND\n", "")],
    ["V3000, a continuation line with trailing spaces", "molfile-v3000", table => table.replace(/^(M {2}V30 \d+) (10 .+)$/gm, "$1 -  \nM  V30 $2")],
    ["V2000, an extra blank first line", "molfile-v2000", table => `\n${table}`],
    ["V2000, a loosely spaced bond row", "molfile-v2000", table => table.replace(/^ *(\d+) +(\d+) 10  0  0  0  0$/gm, "$1 $2 10 0")],
    ["V2000, no V2000 tag", "molfile-v2000", table => table.replace(/ V2000$/m, "")]
  ];
  describe.each(spellings)("%s", (_name, format, respell) => {
    it.each(["ethanol chain", "acetic acid dimer", "(R)-butan-2-ol with a wedge", "charged ammonium acetate"])("%s: the text is written again without it", name => {
      const molecule = shared(name);
      const table = respell(format === "molfile-v2000" ? v2000WithType10(molecule)
        : moleculeToMolfileV3000(molecule, { ...options(molecule), hydrogenBonds: "export" }).contents);
      const stored = pasted(table, format);
      expect(stored.bonds.filter(isHydrogenBond)).toHaveLength(molecule.bonds.filter(isHydrogenBond).length);
      // The stripper leaves one, or breaks the table.
      expect(compareStoredSource(stored)).toBe("differs");

      const lost: string[] = [];
      const sound = withSoundStoredChemistry(stored, lost);
      expect(compareStoredSource(sound)).toBe("describes");
      expect(sound.structureFormat).toBe(name.includes("wedge") ? "molfile-v3000" : "smiles");
      if (sound.structureFormat !== "smiles") expect(parseMolfileGraph(sound.structure).bonds.some(isHydrogenBond)).toBe(false);
      expect(lost).toEqual([]);
      expect(withSoundStoredChemistry(sound)).toBe(sound);
    });
  });

  it("says that the atom maps went with it", () => {
    const molecule = shared("ethanol chain");
    const table = moleculeToMolfileV3000(molecule, { ...options(molecule), hydrogenBonds: "export" }).contents
      .replace(/^(M {2}V30 1 C .+ )0$/m, (_match, prefix: string) => `${prefix}7`).replace("M  V30 BEGIN BOND", "M  V30  BEGIN BOND");
    const lost: string[] = [];
    withSoundStoredChemistry(pasted(table, "molfile-v3000"), lost);
    expect(lost).toEqual(["The stored copy of a molecule with a hydrogen bond did not match its drawing and was written again from it. Lost with the old copy: atom-map numbers."]);
  });

  it("takes a type 10 record the stripper does know out of the stored text, and nothing else", () => {
    const molecule = shared("ethanol chain");
    const mapped = (table: string) => table.replace(/^(M {2}V30 1 C .+ )0$/m, (_match, prefix: string) => `${prefix}7`);
    const table = mapped(moleculeToMolfileV3000(molecule, { ...options(molecule), hydrogenBonds: "export" }).contents);
    const lost: string[] = [];
    expect(withSoundStoredChemistry({ ...molecule, structureFormat: "molfile-v3000", structure: table }, lost).structure)
      .toBe(mapped(moleculeToMolfileV3000(molecule, options(molecule)).contents));
    expect(lost).toEqual([]);
  });
});

describe("before an edit takes the hydrogen bond away", () => {
  // H2N-CH=CH-OH, its N...O hydrogen bond read as a real bond by an earlier release: a ring nobody drew.
  const atom = (id: string, element: string, x: number, y: number) => ({ id, element, x, y, formalCharge: 0 });
  const drawn = derived({ ...shared("ethanol chain"), atoms: [atom("n", "N", 0, 0), atom("c", "C", 10, 17), atom("d", "C", 30, 17), atom("o", "O", 40, 0)], bonds: [
    { id: "1", fromAtomId: "n", toAtomId: "c", order: "single" }, { id: "2", fromAtomId: "c", toAtomId: "d", order: "double" },
    { id: "3", fromAtomId: "d", toAtomId: "o", order: "single" }, { id: "h", fromAtomId: "n", toAtomId: "o", order: "hydrogen" }] });
  const stale = { ...derived(joined(drawn)), bonds: drawn.bonds };

  it("the text that joins its ends does not outlive it", async () => {
    expect(stale.structure).toBe("C1=CON1");
    // Erasing the bond is a display-only edit: text and record stay as they are.
    const erased = (molecule: MoleculeObject) => ({ ...molecule, bonds: molecule.bonds.filter(bond => !isHydrogenBond(bond)) });
    expect(await moleculeSmiles(erased(stale), 0, [], undefined)).toBe("C1=CON1");
    const sound = withSoundStoredChemistry(stale);
    expect(sound).toEqual({ ...stale, structure: drawn.structure, chemistry: drawn.chemistry });
    expect(await moleculeSmiles(erased(sound), 0, [], undefined)).toBe(nativeSingleBondGraphSmiles(drawn.atoms, drawn.bonds));
  });

  it("a sound molecule, and one without a hydrogen bond whatever it stores, is handed back", () => {
    expect(withSoundStoredChemistry(drawn)).toBe(drawn);
    const plain = { ...stale, bonds: stale.bonds.filter(bond => !isHydrogenBond(bond)) };
    expect(withSoundStoredChemistry(plain)).toBe(plain);
  });
});

describe("a text that cannot be compared with the drawing", () => {
  const anisole = shared("anisole drawn with OMe");
  const repaired = (molecule: MoleculeObject, structure: string) => {
    const lost: string[] = [];
    const { structure: text, chemistry } = withSoundStoredChemistry({ ...molecule, structure, chemistry: derived(joined(molecule)).chemistry }, lost);
    expect(chemistry).toEqual(molecule.chemistry);
    return { text, lost };
  };

  it("is kept, with its atom maps and stereo groups, beside a record that is derived again", () => {
    for (const text of ["C[O:3]c1ccccc1.O", "COc1ccccc1.O |$anisole;;;;;;;;$|"]) expect(repaired(anisole, text)).toEqual({ text, lost: [] });
    const group = "CC[C@H](C)O.[H].O |&1:2|";
    expect(repaired(shared("(R)-butan-2-ol with a wedge"), group)).toEqual({ text: group, lost: [] });
  });

  it("is replaced when it is the text an earlier release writes for this drawing", () => {
    const released = derived(joined(anisole)).structure;
    expect(released).not.toContain(".");
    expect(compareStoredSource({ ...anisole, structure: released })).toBe("unknown");
    expect(repaired(anisole, released)).toEqual({ text: anisole.structure, lost: [] });
  });

  it("a joined table that cannot be written again is removed, never kept, and the user is told", () => {
    const base = shared("ethanol chain");
    const unknown = { ...base, bonds: base.bonds.map(bond => bond.id === "b1" ? { ...bond, order: "unknown" as const } : bond) };
    const lost: string[] = [];
    expect(withSoundStoredChemistry({ ...unknown, structureFormat: "molfile-v2000", structure: moleculeToMolfileV2000(joined(base), options(base)).contents }, lost).structure).toBe("");
    expect(lost).toEqual(["The stored copy of a molecule with a hydrogen bond did not match its drawing and could not be written again from it, so it was removed."]);
  });

  it("a table for a drawing with a group label and a wedge is written once and then kept", () => {
    const base = shared("(R)-butan-2-ol with a wedge");
    const labelled = derived({ ...base, atoms: base.atoms.map(entry => entry.id === "c4" ? { ...entry, element: "OMe" } : entry) });
    const sound = withSoundStoredChemistry({ ...labelled, structure: derived(joined(labelled)).structure });
    expect(sound.structureFormat).toBe("molfile-v3000");
    expect(sound.structure).toMatch(/CFG=1/);
    expect(withSoundStoredChemistry(sound)).toBe(sound);
  });
});

describe("over the shared cases", () => {
  it.each(hydrogenBondCases.map(entry => [entry.name, entry] as const))("%s: whatever part joins the ends of a hydrogen bond is written again", (_name, testCase) => {
    const drawn = derived(withHydrogenBonds(testCase)), old = joined(drawn), wrong = derived(old);
    // An edit's SMILES, and the table Spin 3D writes: V2000, a dative bond as a plain single one, a group label as "*".
    const table = moleculeToMolfileV2000(old, options(drawn)).contents;
    for (const [structureFormat, structure] of [["smiles", wrong.structure], ["molfile-v2000", table]] as const) {
      for (const chemistry of [drawn.chemistry, wrong.chemistry]) {
        const sound = withSoundStoredChemistry({ ...drawn, structureFormat, structure, chemistry,
          compatibility: { warnings: [], unknown: { smiles: wrong.structure } } });
        expect(sound.chemistry).toEqual(drawn.chemistry);
        expect(sound.compatibility!.unknown.smiles).toBe(drawn.structure);
        if (sound.structureFormat === "smiles") expect(sound.structure).toBe(drawn.structure);
        else expect(compareStoredSource(sound)).toBe(/OMe|Ph$/.test(testCase.name) ? "unknown" : "describes");
        expect(withSoundStoredChemistry(sound)).toBe(sound);
      }
    }
  });
});
