// Beside a hydrogen bond a stored text is trusted only when it describes exactly the drawing's atoms and
// chemical bonds. The right text of each shared case is accepted; the same text with the hydrogen bond
// written as a real bond, or with one thing changed, is not.
import { beforeAll, describe, expect, it } from "vitest";
import { chemicalMolecule, moleculeToMolfileV2000, moleculeToMolfileV3000, type MoleculeObject } from "@chemdraft/chem-core";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import { hydrogenBondCases, withHydrogenBonds } from "@chemdraft/layout-engine/testing";
import { ensureRdkit } from "@chemdraft/rdkit-adapter";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { compareStoredSource, nativeSingleBondGraphSmiles, storedSourceDescribesDrawing } from "../src/index";

beforeAll(async () => { installNodeRdkitModuleLoader(); await ensureRdkit(); }, 60_000);

type Format = "smiles" | "molfile-v2000" | "molfile-v3000";
const formats: Format[] = ["smiles", "molfile-v2000", "molfile-v3000"];
const describes = (molecule: MoleculeObject, structureFormat: Format, structure: string) =>
  storedSourceDescribesDrawing({ ...molecule, structureFormat, structure });

/** SMILES has a word for a dative bond that the internal writer does not use. */
const dativeSmiles: Record<string, string> = {
  "zinc with dative and arrow-dative amines": "N->[Zn](->N)Cl.O",
  "pyridine on zinc": "C1=CC=CC=N1->[Zn].O"
};

function write(name: string, molecule: MoleculeObject, format: Format): string {
  if (format === "smiles") return dativeSmiles[name] ?? nativeSingleBondGraphSmiles(molecule.atoms, molecule.bonds);
  const options = { fromDocFrame: true, kekuleBondOrders: nativeBondOrderResolution(molecule.atoms, molecule.bonds).kekuleOrders };
  if (format === "molfile-v3000") return moleculeToMolfileV3000(molecule, options).contents;
  // V2000 has no dative type of its own: written as the V3000 one, which readers of both take.
  const lines = moleculeToMolfileV2000(molecule, options).contents.split("\n");
  const typed = moleculeToMolfileV3000(molecule, options).contents.split("\n").flatMap(line => /^M {2}V30 (\d+) 9 (\d+) (\d+)/.exec(line) ?? []);
  for (let index = 0; index < typed.length; index += 4) {
    const pad = (value: string) => value.padStart(3);
    lines[3 + molecule.atoms.length + Number(typed[index + 1])] = `${pad(typed[index + 2]!)}${pad(typed[index + 3]!)}  9  0  0  0  0`;
  }
  return lines.join("\n");
}

// What cannot be settled is "no" even for the right text: a label that stands for a group, and in a molfile a lone
// hydrogen atom, which the reader takes for H whether or not an engine would read H2.
const groupLabel = /OMe|Ph$|typed Ac$|typed Ts|thiocyanate/;
const undecided = (name: string, format: Format) => groupLabel.test(name) || (format !== "smiles" && name === "HOD and a lone H");

describe.each(hydrogenBondCases.map(entry => [entry.name, entry] as const))("%s", (name, testCase) => {
  const molecule = withHydrogenBonds(testCase);
  it.each(formats)("%s: the right text describes the drawing", format => {
    expect(describes(molecule, format, write(name, molecule, format))).toBe(!undecided(name, format));
  });

  it.each(formats)("%s: the hydrogen bond written as a real bond does not", format => {
    for (const display of [undefined, { bondStyle: "dashed" as const }]) {
      const joined = { ...molecule, bonds: molecule.bonds.map(bond => bond.order === "hydrogen" ? { ...bond, order: "single" as const, display } : bond) };
      const text = format === "smiles" ? nativeSingleBondGraphSmiles(joined.atoms, joined.bonds) : write("", joined, format);
      expect(describes(molecule, format, text)).toBe(false);
    }
  });

  it.each(formats)("%s: a changed element, charge, isotope or bond order does not", format => {
    const plain = chemicalMolecule(molecule);
    const atom = (change: object): MoleculeObject => ({ ...plain, atoms: plain.atoms.map((entry, index) => index === 0 ? { ...entry, ...change } : entry) });
    const last = plain.bonds.length - 1;
    const changed = [atom({ element: plain.atoms[0]!.element === "Si" ? "Ge" : "Si" }), atom({ formalCharge: plain.atoms[0]!.formalCharge + 1 }), atom({ isotope: 17 }),
      ...(last < 0 ? [] : [{ ...plain, bonds: plain.bonds.map((bond, index) => index === last
        ? { ...bond, order: bond.order === "triple" ? "double" as const : "triple" as const, display: undefined } : bond) }])];
    for (const other of changed) expect(describes(molecule, format, write("", other, format))).toBe(false);
  });
});

const make = (atoms: [id: string, element: string, x: number, y: number, extra?: object][], bonds: [from: string, to: string, order: string, style?: string][]): MoleculeObject => ({
  id: "m", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, superatoms: [], rGroups: [], structureFormat: "smiles", structure: "",
  atoms: atoms.map(([id, element, x, y, extra]) => ({ id, element, x, y, formalCharge: 0, ...extra })),
  bonds: bonds.map(([fromAtomId, toAtomId, order, bondStyle], index) => ({ id: `b${index}`, fromAtomId, toAtomId, order: order as "single",
    ...(bondStyle ? { display: { bondStyle: bondStyle as "wedge", ...(bondStyle === "dashed" ? { dativeArrow: true as const } : {}) } } : {}) }))
});

describe("a text that only looks right", () => {
  const ethanol = make([["c", "C", 0, 0], ["m", "C", 30, 10], ["o", "O", 60, 0], ["w", "O", 90, 10]],
    [["c", "m", "single"], ["m", "o", "single"], ["o", "w", "hydrogen"]]);
  it.each(["O1.O1CC", "CCO.O.O", "CC.OO", "CC[O].O", "CC[OH2].O", "CCO.*", "CC~O.O", "CCO.O |$;;;$|", "CCO.O\nname", "CCO.O)", "C(CO.O", "cCO.O", "C[C@AL1]O.O", "CC(O.O", "", "O=C.CO"])(
    "is not used: %j", text => { expect(describes(ethanol, "smiles", text)).toBe(false); });
  it.each(["O.OCC", "C(O)C.O", "[OH2].[CH3][CH2][OH]", "O.C[CH2:3]O", "C1.O.C1O"])("is used: %j", text => {
    expect(describes(ethanol, "smiles", text)).toBe(true);
  });

  it("aromatic letters agree with an aromatic drawing, not with a ring they do not name", () => {
    const benzene = withHydrogenBonds(hydrogenBondCases.find(entry => entry.name === "benzene drawn aromatic")!);
    expect(describes(benzene, "smiles", "O.c1ccccc1")).toBe(true);
    for (const text of ["O.c1cccc=c1", "O.[c]1ccccc1", "O.C1CCCCC1", "O.c1ccccn1"]) expect(describes(benzene, "smiles", text)).toBe(false);
  });

  it("a dative bond keeps its direction", () => {
    const ammine = make([["n", "N", 0, 0], ["b", "B", 30, 0], ["w", "O", 0, 40]], [["n", "b", "single", "dashed"], ["n", "w", "hydrogen"]]);
    expect(describes(ammine, "smiles", "N->B.O")).toBe(true);
    expect(describes(ammine, "smiles", "B<-N.O")).toBe(true);
    expect(describes(ammine, "smiles", "N<-B.O")).toBe(false);
    const right = write("", ammine, "molfile-v3000");
    expect(describes(ammine, "molfile-v3000", right)).toBe(true);
    expect(describes(ammine, "molfile-v3000", right.replace("1 9 1 2", "1 9 2 1"))).toBe(false);
  });

  it("gives up on a drawing with too many like atoms to place, quickly", () => {
    // Forty waters, one hydrogen bond, and a text whose only difference is stereo no placement can satisfy.
    const many = make([["p", "C", 0, 0], ["q", "C", 30, 0], ["f", "F", -15, 26], ["g", "F", 45, 26], ...Array.from({ length: 40 }, (_, index) =>
      [`w${index}`, "O", 100 + 20 * index, 0] as [string, string, number, number])],
    [["p", "q", "double"], ["p", "f", "single"], ["q", "g", "single"], ["w0", "w1", "hydrogen"]]);
    expect(describes(many, "smiles", `F/C=C\\F${".O".repeat(40)}`)).toBe(true);
    expect(describes(many, "smiles", `F/C=C/F${".O".repeat(40)}`)).toBe(false);
  });
});

describe("a text that is wrong is told from one that cannot be judged", () => {
  const answer = (molecule: MoleculeObject, structure: string, structureFormat: Format = "smiles") => compareStoredSource({ ...molecule, structureFormat, structure });
  const ethanol = make([["c", "C", 0, 0], ["m", "C", 30, 10], ["o", "O", 60, 0], ["w", "O", 90, 10]],
    [["c", "m", "single"], ["m", "o", "single"], ["o", "w", "hydrogen"]]);

  it("other atoms, bonds, charges or hydrogens differ; what is not read, or writes hydrogens as atoms, is unknown", () => {
    for (const text of ["O1.O1CC", "CC.OO", "C=CO.O", "CC[OH2+].O", "CC[O].O", "C[13CH2]O.O"]) expect(answer(ethanol, text), text).toBe("differs");
    for (const text of ["CCO.O |&1:1|", "CC~O.O", "cCO.O", "[H]OCC.O", "not a SMILES"]) expect(answer(ethanol, text), text).toBe("unknown");
  });

  it("the other way to place a ring's double bonds, and a dative bond written plain, are unknown", () => {
    // Fluoro and chloro on neighboring carbons, the double bond between them.
    const angle = (index: number) => [30 * Math.cos(index * Math.PI / 3), 30 * Math.sin(index * Math.PI / 3)] as const;
    const ring = make([...[0, 1, 2, 3, 4, 5].map(index => [`r${index}`, "C", ...angle(index)] as [string, string, number, number]), ["f", "F", 60, 0], ["l", "Cl", 30, 52], ["w", "O", 90, 0]],
      [...[0, 1, 2, 3, 4, 5].map(index => [`r${index}`, `r${(index + 1) % 6}`, index % 2 ? "single" : "double"] as [string, string, string]), ["r0", "f", "single"], ["r1", "l", "single"], ["f", "w", "hydrogen"]]);
    expect(answer(ring, "FC1=C(Cl)C=CC=C1.O")).toBe("describes");
    expect(answer(ring, "FC1=CC=CC=C1Cl.O")).toBe("unknown");
    expect(answer(ring, "FC1=CC=CC(Cl)=C1.O")).toBe("differs");
    const ammine = make([["n", "N", 0, 0], ["b", "B", 30, 0], ["w", "O", 0, 40]], [["n", "b", "single", "dashed"], ["n", "w", "hydrogen"]]);
    expect([answer(ammine, "NB.O"), answer(ammine, "B->N.O")]).toEqual(["unknown", "differs"]);
  });

  it("the other hand differs, and a table that leaves a double bond open where only places say E or Z is unknown", () => {
    const hand = (style: string) => make([["c", "C", 0, 0], ["f", "F", 0, -30], ["l", "Cl", 26, 15], ["b", "Br", -26, 15], ["w", "O", 0, -60]],
      [["c", "f", "single", style], ["c", "l", "single"], ["c", "b", "single"], ["f", "w", "hydrogen"]]);
    expect(answer(hand("wedge"), write("", hand("wedge"), "molfile-v3000"), "molfile-v3000")).toBe("describes");
    expect(answer(hand("wedge"), write("", hand("hashed"), "molfile-v3000"), "molfile-v3000")).toBe("differs");
    const butene = withHydrogenBonds(hydrogenBondCases.find(entry => entry.name === "(E)-but-2-ene")!);
    const open = { ...butene, bonds: butene.bonds.map(bond => bond.order === "double" ? { ...bond, stereo: "either" as const } : bond) };
    expect(answer(butene, write("", open, "molfile-v3000"), "molfile-v3000")).toBe("unknown");
  });
});

describe("stereo the drawing states must be the text's, as RDKit reads both", () => {
  const canonical = async (text: string) => (await computeStructureIdentifiers(text))?.smiles;
  const matches = async (molecule: MoleculeObject, text: string) => await canonical(write("", molecule, "molfile-v3000")) === await canonical(text);
  const around = (elements: string[], turn: number, style: "wedge" | "hashed"): MoleculeObject => make(
    [["c", "C", 0, 0], ...elements.map((element, index) => {
      const angle = turn + 2 * Math.PI * index / elements.length;
      return [element, element, 30 * Math.cos(angle), 30 * Math.sin(angle)] as [string, string, number, number];
    }), ["w", "O", 90, 90]],
    [...elements.map((element, index) => ["c", element, "single", index === 1 ? style : undefined] as [string, string, string, string?]), ["F", "w", "hydrogen"]]);

  it("at a center with a wedge or hash", async () => {
    let agreeing = 0;
    for (const style of ["wedge", "hashed"] as const) for (const turn of [0, 1, 2.5]) {
      for (const [elements, texts] of [
        [["F", "Cl", "Br"], ["F[C@H](Cl)Br.O", "F[C@@H](Cl)Br.O", "[C@H](Br)(F)Cl.O", "Br[C@@H]1F.Cl1.O"]],
        [["F", "Cl", "Br", "I"], ["F[C@](Cl)(Br)I.O", "I[C@@](Cl)(F)Br.O", "[C@](F)(Cl)(Br)I.O"]]
      ] as const) for (const text of texts) {
        const molecule = around([...elements], turn, style), expected = await matches(molecule, text);
        agreeing += Number(expected);
        expect(describes(molecule, "smiles", text), `${style} ${turn} ${text}`).toBe(expected);
      }
    }
    expect(agreeing).toBeGreaterThan(10);
  });

  it("across a double bond", async () => {
    for (const side of [26, -26]) {
      const molecule = make([["p", "C", 0, 0], ["q", "C", 30, 0], ["f", "F", -15, 26], ["g", "Cl", 45, side], ["w", "O", 90, 90]],
        [["p", "q", "double"], ["p", "f", "single"], ["q", "g", "single"], ["f", "w", "hydrogen"]]);
      for (const text of ["F/C=C/Cl.O", "F/C=C\\Cl.O", "C(\\F)=C/Cl.O", "Cl\\C=C/F.O"]) {
        expect(describes(molecule, "smiles", text), `${side} ${text}`).toBe(await matches(molecule, text));
      }
      expect(describes(molecule, "smiles", "FC=CCl.O")).toBe(true);
    }
  });

  it("in a molfile, by its marks and places", () => {
    const molecule = around(["F", "Cl", "Br"], 0, "wedge");
    for (const format of ["molfile-v2000", "molfile-v3000"] as const) {
      expect(describes(molecule, format, write("", molecule, format))).toBe(true);
      expect(describes(molecule, format, write("", around(["F", "Cl", "Br"], 0, "hashed"), format))).toBe(false);
    }
    // Two marks that cannot both be read, and a wavy bond, are the drawing's own in the same picture.
    const wavy = around(["F", "Cl", "Br"], 0, "wavy" as "wedge");
    expect(describes(wavy, "molfile-v3000", write("", wavy, "molfile-v3000"))).toBe(true);
    expect(describes(wavy, "molfile-v3000", write("", molecule, "molfile-v3000"))).toBe(false);
  });
});
