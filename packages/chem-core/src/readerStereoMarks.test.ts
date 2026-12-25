import { describe, expect, it } from "vitest";
import { moleculeToMolfileV2000, moleculeToMolfileV3000 } from "./molfile";
import { readerMolfile, readerOmittedMarkBondIds } from "./readerStereoMarks";
import {
  contradictingMarkDrawings, cyclooctanol, fourAround, markMolecule, ringAlcohol, swappedMarks, type MarkDrawing
} from "./readerStereoMarks.fixture";
import type { MoleculeObject } from "./schemas";

const v2000 = (molecule: MoleculeObject) => moleculeToMolfileV2000(molecule, { fromDocFrame: true, kekuleBondOrders: new Map() }).contents;
const v3000 = (molecule: MoleculeObject) => moleculeToMolfileV3000(molecule, { fromDocFrame: true, kekuleBondOrders: new Map() }).contents;

/** The same molecule with the marks of these bonds taken off, for the text a reader should get. */
const without = (molecule: MoleculeObject, ids: ReadonlySet<string>): MoleculeObject =>
  ({ ...molecule, bonds: molecule.bonds.map(bond => ids.has(bond.id) ? { ...bond, display: undefined } : bond) });

const omitted = (drawing: MarkDrawing, options?: Parameters<typeof markMolecule>[1]) =>
  [...readerOmittedMarkBondIds(markMolecule(drawing, options))].sort();

/** The bonds left out of each drawing: at a bridgehead and between two bonds the H's, otherwise the other bond's. */
const expected: Record<string, string[]> = {
  "norbornanone bridgeheads": ["b10", "b9"],
  "cyclohexanol, H opposite the OH": ["b6"],
  "open chain, H opposite the OH": ["b3"],
  "open chain, marked bond between the others": ["b4"],
  "phosphorus center": ["b1"]
};

describe("the mark a stereo reader is not given", () => {
  it.each(contradictingMarkDrawings.flatMap(drawing => [drawing, swappedMarks(drawing)]))("$name", drawing => {
    const ids = expected[drawing.name.replace(/, (?:[DT] for H|marks swapped)/g, "")]!;
    for (const turn of [0, 37, 90, 180]) for (const mirror of [false, true]) for (const shuffle of [0, 5, 11]) for (const scale of [1, 20]) {
      const molecule = markMolecule(drawing, { turn, mirror, shuffle, scale });
      expect([...readerOmittedMarkBondIds(molecule)].sort()).toEqual(ids);
      // The text is the text of the drawing without that mark, and nothing else in it changes.
      expect(readerMolfile(v2000(molecule))).toBe(v2000(without(molecule, new Set(ids))));
      expect(readerMolfile(v3000(molecule))).toBe(v3000(without(molecule, new Set(ids))));
    }
  });

  it("is given once: a text read again does not change again", () => {
    const text = readerMolfile(v2000(markMolecule(contradictingMarkDrawings[0]!)));
    expect(readerMolfile(text)).toBe(text);
  });

  it("keeps line endings, and joins a V3000 bond record continued on the next line", () => {
    const molecule = markMolecule(contradictingMarkDrawings[1]!);
    const plain = without(molecule, new Set(["b6"]));
    expect(readerMolfile(v2000(molecule).replace(/\n/g, "\r\n"))).toBe(v2000(plain).replace(/\n/g, "\r\n"));
    const continued = v3000(molecule).replace(/^(M  V30 \d+ 1 \d+ \d+) CFG=1$/m, "$1 -\nM  V30 CFG=1");
    expect(continued).not.toBe(v3000(molecule));
    expect(readerMolfile(continued)).toBe(v3000(plain));
  });
});

describe("text a reader gets as drawn", () => {
  const cross = [90, 210, 330, 270] as const;
  const edit = (drawing: MarkDrawing, bonds: MarkDrawing["bonds"]): MarkDrawing => ({ ...drawing, bonds });
  const base = fourAround([...cross]);
  const cases: [string, MarkDrawing][] = [
    ["only the H marked", edit(base, [[0, 1], [0, 2], [0, 3], [0, 4, "hashed"]])],
    ["only another bond marked", edit(base, [[0, 1, "wedge"], [0, 2], [0, 3], [0, 4]])],
    ["two other bonds marked", edit(base, [[0, 1, "wedge"], [0, 2, "wedge"], [0, 3], [0, 4, "hashed"]])],
    ["two other bonds marked unlike", edit(base, [[0, 1, "wedge"], [0, 2, "hashed"], [0, 3], [0, 4, "hashed"]])],
    ["two marks, none on the H", edit(base, [[0, 1, "wedge"], [0, 2, "hashed"], [0, 3], [0, 4]])],
    ["two wedges", fourAround([...cross], "wedge", "wedge")],
    ["two hashes", fourAround([...cross], "hashed", "hashed")],
    ["two drawn H", { ...base, atoms: base.atoms.map((atom, i) => i === 2 ? ["H", atom[1], atom[2]] : atom) }],
    ["a wavy bond beside the H's mark", fourAround([...cross], "wavy", "hashed")],
    ["a wavy bond to the H", fourAround([...cross], "wedge", "wavy")],
    ["a wavy bond as a third mark", edit(base, [[0, 1, "wedge"], [0, 2, "wavy"], [0, 3], [0, 4, "hashed"]])],
    ["the H's mark starting at the H", edit(base, [[0, 1, "wedge"], [0, 2], [0, 3], [4, 0, "hashed"]])],
    ["the other mark starting at the other atom", edit(base, [[1, 0, "wedge"], [0, 2], [0, 3], [0, 4, "hashed"]])],
    ["the marked bonds side by side", fourAround([90, 210, 330, 30])],
    ["three bonds", { ...base, atoms: base.atoms.filter((_, i) => i !== 3), bonds: [[0, 1, "wedge"], [0, 2], [0, 3, "hashed"]] }],
    ["five bonds", { ...base, atoms: [...base.atoms, ["I", 1.5, 0]], bonds: [...base.bonds, [0, 5]] }]
  ];
  it.each(cases)("%s", (_name, drawing) => {
    for (const turn of [0, 37, 90, 180]) {
      const molecule = markMolecule(drawing, { turn });
      expect(readerOmittedMarkBondIds(molecule).size).toBe(0);
      for (const text of [v2000(molecule), v3000(molecule)]) expect(readerMolfile(text)).toBe(text);
    }
  });

  it("does not touch a mark that starts at a neighbor, and still decides at the center", () => {
    expect(omitted(edit(base, [[0, 1, "wedge"], [2, 0, "hashed"], [0, 3], [0, 4, "hashed"]]))).toEqual(["b0"]);
  });

  it("leaves SMILES, unreadable tables and a table with depth alone", () => {
    const text = v2000(markMolecule(base));
    expect(readerMolfile(text)).not.toBe(text);
    const deep = text.replace("    0.0000 F ", "    1.0000 F ");
    expect(deep).not.toBe(text);
    for (const other of ["", "C[C@H](O)F", "V2000", deep, text.replace("  5  4", "  x  4"), text.replace("  5  4", " 50 40"), v3000(markMolecule(base)).replace("END BOND", "")]) {
      expect(readerMolfile(other)).toBe(other);
    }
  });
});

describe("a ring carbon of a regular eight-membered ring", () => {
  // The gap around the inward bond is 225 degrees: with the OH inward the H's mark is left out.
  it.each([["the OH outward, the H inward", 1.5, -1.2, "b8"], ["the OH inward, the H outward", -1.2, 1.5, "b9"]] as const)(
    "%s, in 48 positions, native and molfile text alike", (_name, oxygen, hydrogen, left) => {
      const drawing = cyclooctanol(oxygen, hydrogen);
      for (let step = 0; step < 48; step += 1) {
        const molecule = markMolecule(drawing, { turn: step * 7.5 });
        expect([...readerOmittedMarkBondIds(molecule)]).toEqual([left]);
        const plain = without(molecule, new Set([left]));
        expect(readerMolfile(v2000(molecule))).toBe(v2000(plain));
        expect(readerMolfile(v3000(molecule))).toBe(v3000(plain));
      }
    });
});

describe("a ring carbon of a regular ring of 5 to 12 atoms", () => {
  // Inward, the gap is 180 degrees plus 360 / size, 210 at least: the H's mark is left out. Outward it is
  // under 180: the OH's mark is left out.
  it.each([5, 6, 7, 8, 9, 10, 11, 12])("%s atoms", size => {
    for (const inward of [true, false]) for (const tilt of [-10, 0, 10]) for (const turn of [0, 37, 180]) for (const mirror of [false, true]) {
      expect(omitted(ringAlcohol(size, inward, tilt), { turn, mirror })).toEqual([`b${inward ? size + 2 : size}`]);
    }
  });
});

describe("at the limits", () => {
  const turns = [0, 37, 90, 123.4, 180];
  const same = (angles: Parameters<typeof fourAround>[0], ids: string[]) => {
    for (const turn of turns) for (const shuffle of [0, 3]) for (const mirror of [false, true]) {
      expect(omitted(fourAround(angles), { turn, shuffle, mirror })).toEqual(ids);
    }
  };
  it("near a straight cross the other bond's mark is left out, and the H's once the gap passes 186", () => {
    // F (marked) down, H up and then 15 and 20 degrees off; a bend above 0 takes a plain bond toward the F.
    for (const hydrogen of [90, 75, 105, 70, 110]) {
      for (const bend of [0, 0.04, 0.2, 1, 2.9]) for (const sign of [1, -1]) {
        same([270, 180 + sign * bend, -sign * bend, hydrogen], ["b0"]);
      }
      for (const bend of [5, 12, 22]) {
        same([270, 180 - bend, bend, hydrogen], ["b0"]);
        same([270, 180 + bend, -bend, hydrogen], ["b3"]);
      }
      // One plain bond bent: the gap is 180 degrees and the bend.
      for (const [bend, ids] of [[5.9, ["b0"]], [6.1, ["b3"]], [-6.1, ["b0"]]] as const) {
        same([270, 180 + bend, 0, hydrogen], [...ids]);
        same([270, 180, -bend, hydrogen], [...ids]);
      }
    }
  });
  it("a gap over 186 degrees around the marked bond leaves out the H's mark, one under it the other bond's", () => {
    // Plain bonds this far from the marked one, on both sides: the gap is 360 degrees less twice as much.
    same([270, 270 - 86.9, 270 + 86.9, 90], ["b3"]);
    same([270, 270 - 87.1, 270 + 87.1, 90], ["b0"]);
    same([270, 226, 314, 90], ["b3"]);
    same([270, 134, 46, 90], ["b0"]);
  });
  it("with the H beside the marked bond, a gap under 186 degrees is read as drawn", () => {
    same([270, 180, 0, 300], []);
    same([270, 270 - 87.1, 270 + 87.1, 300], []);
    same([270, 270 - 86.9, 270 + 86.9, 300], ["b3"]);
  });
  it("the H on top of a plain bond: the H's mark is read, which alone tells the two apart", () => {
    same([240, 120, 0, 120], ["b0"]);
    same([270, 200, 340, 340], ["b0"]);
  });
  it("a plain bond on top of the marked one: the marked bond's mark is read, for the same reason", () => same([0, 0, 120, 240], ["b3"]));
  it("the H on top of the marked bond is read as drawn", () => same([240, 120, 0, 240], []));
  it("a neighbor drawn on the center has no direction: read as drawn", () => {
    const drawing = fourAround([90, 210, 330, 270]);
    for (const place of [1, 2, 4]) {
      const molecule = markMolecule({ ...drawing, atoms: drawing.atoms.map((atom, i) => i === place ? [atom[0], 0, 0] : atom) });
      const text = v2000(molecule);
      expect(readerMolfile(text)).toBe(text);
    }
  });
});
