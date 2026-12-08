import { describe, expect, it } from "vitest";
import { parseMolfileGraph } from "./index";

// 1.2.4 C-00 Part C row C5: a MOL bond that names an atom the file does not have was accepted,
// then dropped on insert, silently changing the structure (ethanol pasted as CC.O). The reader
// must refuse the whole molfile and say which bond, which atom, and how many atoms there are.

function v2000(bondLines: string[], atomCount = 3, eol = "\n"): string {
  const atoms = [
    "    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "    1.2990    0.7500    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "    2.5981    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0"
  ].slice(0, atomCount);
  const counts = `${String(atoms.length).padStart(3)}${String(bondLines.length).padStart(3)}  0  0  0  0  0  0  0  0999 V2000`;
  return ["ethanol", "  ChemDraft", "", counts, ...atoms, ...bondLines, "M  END", ""].join(eol);
}

function v3000(bondLines: string[]): string {
  return [
    "ethanol",
    "  ChemDraft",
    "",
    "  0  0  0     0  0            999 V3000",
    "M  V30 BEGIN CTAB",
    `M  V30 COUNTS 3 ${bondLines.length} 0 0 0`,
    "M  V30 BEGIN ATOM",
    "M  V30 1 C 0 0 0 0",
    "M  V30 2 C 1.299 0.75 0 0",
    "M  V30 3 O 2.5981 0 0 0",
    "M  V30 END ATOM",
    "M  V30 BEGIN BOND",
    ...bondLines.map((line) => `M  V30 ${line}`),
    "M  V30 END BOND",
    "M  V30 END CTAB",
    "M  END",
    ""
  ].join("\n");
}

describe("MOL bond naming a missing atom (C-00 C5)", () => {
  it("reads valid V2000 ethanol unchanged", () => {
    const graph = parseMolfileGraph(v2000(["  1  2  1  0", "  2  3  1  0"]));
    expect(graph.atoms.map((atom) => atom.element)).toEqual(["C", "C", "O"]);
    expect(graph.bonds.map((bond) => [bond.fromAtomId, bond.toAtomId, bond.order])).toEqual([
      ["atom_001", "atom_002", "single"], ["atom_002", "atom_003", "single"]
    ]);
  });

  it("reads valid V2000 ethanol with CRLF line ends identically to LF", () => {
    const lf = parseMolfileGraph(v2000(["  1  2  1  0", "  2  3  1  0"]));
    const crlf = parseMolfileGraph(v2000(["  1  2  1  0", "  2  3  1  0"], 3, "\r\n"));
    expect(crlf).toEqual(lf);
  });

  it("reads valid V3000 ethanol unchanged", () => {
    const graph = parseMolfileGraph(v3000(["1 1 1 2", "2 1 2 3"]));
    expect(graph.atoms.map((atom) => atom.element)).toEqual(["C", "C", "O"]);
    expect(graph.bonds.map((bond) => [bond.fromAtomId, bond.toAtomId, bond.order])).toEqual([
      ["atom_001", "atom_002", "single"], ["atom_002", "atom_003", "single"]
    ]);
  });

  it("refuses a V2000 bond naming an atom index past the atom count", () => {
    expect(() => parseMolfileGraph(v2000(["  1  2  1  0", "  2  9  1  0"])))
      .toThrow("V2000 bond 2 refers to atom 9, but the molfile has 3 atoms.");
  });

  it("refuses the same V2000 molfile with CRLF line ends", () => {
    expect(() => parseMolfileGraph(v2000(["  1  2  1  0", "  2  9  1  0"], 3, "\r\n")))
      .toThrow("V2000 bond 2 refers to atom 9, but the molfile has 3 atoms.");
  });

  it("refuses a V2000 bond whose first atom is out of range", () => {
    expect(() => parseMolfileGraph(v2000(["  4  2  1  0", "  2  3  1  0"])))
      .toThrow("V2000 bond 1 refers to atom 4, but the molfile has 3 atoms.");
  });

  it("refuses a V2000 bond naming atom 0", () => {
    expect(() => parseMolfileGraph(v2000(["  1  2  1  0", "  0  3  1  0"])))
      .toThrow("V2000 bond 2 refers to atom 0, but atom numbers start at 1.");
  });

  it("refuses a V2000 bond naming a negative atom index", () => {
    expect(() => parseMolfileGraph(v2000(["  1  2  1  0", "  2 -1  1  0"])))
      .toThrow("V2000 bond 2 refers to atom -1, but atom numbers start at 1.");
  });

  it("refuses a V2000 bond joining an atom to itself", () => {
    expect(() => parseMolfileGraph(v2000(["  1  2  1  0", "  2  2  1  0"])))
      .toThrow("V2000 bond 2 joins atom 2 to itself.");
  });

  it("refuses a V3000 bond naming an atom the molfile does not have", () => {
    expect(() => parseMolfileGraph(v3000(["1 1 1 2", "2 1 2 9"])))
      .toThrow("V3000 bond 2 refers to atom 9, but the molfile has no atom 9 (it has 3 atoms).");
  });

  it("refuses a V3000 bond naming atom 0", () => {
    expect(() => parseMolfileGraph(v3000(["1 1 1 2", "2 1 0 3"])))
      .toThrow("V3000 bond 2 refers to atom 0, but atom numbers start at 1.");
  });

  it("refuses a V3000 bond joining an atom to itself", () => {
    expect(() => parseMolfileGraph(v3000(["1 1 1 2", "2 1 3 3"])))
      .toThrow("V3000 bond 2 joins atom 3 to itself.");
  });
});

// Round 2 (review of fdfc9c56e).

function hundredAtomV2000(bondLine: string): string {
  const atoms = Array.from({ length: 100 }, (_, index) =>
    `${(index * 1.5).toFixed(4).padStart(10)}    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0`);
  return ["chain", "  ChemDraft", "", "100  1  0  0  0  0  0  0  0  0999 V2000", ...atoms, bondLine, "M  END", ""].join("\n");
}

function v3000Atoms(atomLines: string[], bondLines: string[], eol = "\n"): string {
  return [
    "query", "  ChemDraft", "",
    "  0  0  0     0  0            999 V3000",
    "M  V30 BEGIN CTAB",
    `M  V30 COUNTS ${atomLines.length} ${bondLines.length} 0 0 0`,
    "M  V30 BEGIN ATOM",
    ...atomLines.map((line) => `M  V30 ${line}`),
    "M  V30 END ATOM",
    "M  V30 BEGIN BOND",
    ...bondLines.map((line) => `M  V30 ${line}`),
    "M  V30 END BOND",
    "M  V30 END CTAB",
    "M  END",
    ""
  ].join(eol);
}

describe("MOL bond naming a missing atom, round 2 (C-00 C5)", () => {
  it("reads a fixed-width V2000 bond to atom 100 by column", () => {
    const graph = parseMolfileGraph(hundredAtomV2000("  1100  1  0"));
    expect(graph.bonds.map((bond) => [bond.fromAtomId, bond.toAtomId, bond.order])).toEqual([
      ["atom_001", "atom_100", "single"]
    ]);
  });

  it("still reads an under-padded whitespace V2000 bond line", () => {
    const graph = parseMolfileGraph(v2000(["1 2 1 0", "  2  3  1  0"]));
    expect(graph.bonds.map((bond) => [bond.fromAtomId, bond.toAtomId])).toEqual([
      ["atom_001", "atom_002"], ["atom_002", "atom_003"]
    ]);
  });

  it("refuses a V3000 atom list whose quoted type holds a space, naming the atom and its type", () => {
    const molfile = v3000Atoms(["1 C 0 0 0 0", "2 \"NOT [C,N]\" 1.299 0.75 0 0"], ["1 1 1 2"]);
    expect(() => parseMolfileGraph(molfile))
      .toThrow('V3000 atom 2 is a query atom list ("NOT [C,N]"), which ChemDraft cannot represent.');
  });

  it("reads a quoted V3000 atom type as one token without changing ordinary atoms", () => {
    const graph = parseMolfileGraph(v3000Atoms(["1 C 0 0 0 0", "2 \"N\" 1.299 0.75 0 0 CHG=1"], ["1 1 1 2"]));
    expect(graph.atoms.map((atom) => [atom.id, atom.element, atom.x, atom.formalCharge])).toEqual([
      ["atom_001", "C", 0, 0], ["atom_002", "N", 1.299, 1]
    ]);
    expect(graph.bonds).toHaveLength(1);
  });

  it("says why an atom a bond names could not be read, instead of calling it missing", () => {
    const molfile = v3000Atoms(["1 C 0 0 0 0", "10 C bad 0 0 0"], ["1 1 1 10"]);
    expect(() => parseMolfileGraph(molfile))
      .toThrow('V3000 bond 1 refers to atom 10, but atom 10\'s line could not be read: its x coordinate "bad" is not a number.');
  });

  it("refuses a V3000 bond naming a negative atom index", () => {
    expect(() => parseMolfileGraph(v3000(["1 1 1 2", "2 1 2 -3"])))
      .toThrow("V3000 bond 2 refers to atom -3, but atom numbers start at 1.");
  });

  it("reads V3000 sparse (non-contiguous) atom numbers and refuses a bond to a gap", () => {
    const sparse = (bond: string) => v3000Atoms(["2 C 0 0 0 0", "5 C 1.299 0.75 0 0", "9 O 2.5981 0 0 0"], ["1 1 2 5", bond]);
    const graph = parseMolfileGraph(sparse("2 1 5 9"));
    expect(graph.atoms.map((atom) => atom.id)).toEqual(["atom_002", "atom_005", "atom_009"]);
    expect(graph.bonds.map((bond) => [bond.fromAtomId, bond.toAtomId])).toEqual([
      ["atom_002", "atom_005"], ["atom_005", "atom_009"]
    ]);
    expect(() => parseMolfileGraph(sparse("2 1 5 3")))
      .toThrow("V3000 bond 2 refers to atom 3, but the molfile has no atom 3 (it has 3 atoms).");
  });

  it("reads V3000 with CRLF line ends identically and refuses the same missing atom", () => {
    const atoms = ["1 C 0 0 0 0", "2 C 1.299 0.75 0 0", "3 O 2.5981 0 0 0"];
    const lf = parseMolfileGraph(v3000Atoms(atoms, ["1 1 1 2", "2 1 2 3"]));
    expect(parseMolfileGraph(v3000Atoms(atoms, ["1 1 1 2", "2 1 2 3"], "\r\n"))).toEqual(lf);
    expect(() => parseMolfileGraph(v3000Atoms(atoms, ["1 1 1 2", "2 1 2 9"], "\r\n")))
      .toThrow("V3000 bond 2 refers to atom 9, but the molfile has no atom 9 (it has 3 atoms).");
  });
});

// Round 3: quoted V3000 fields that base reported (skipped with a warning) must not now paste
// silently. Base split "NOT [C,N] " and "" on whitespace, so the line failed to read.
describe("MOL quoted V3000 fields, round 3 (C-00 C5)", () => {
  it("refuses a quoted atom list with a trailing space instead of storing it as an element", () => {
    const molfile = v3000Atoms(["1 \"NOT [C,N] \" 0 0 0 0", "2 C 1.299 0.75 0 0", "3 O 2.5981 0 0 0"], ["1 1 1 2", "2 1 2 3"]);
    expect(() => parseMolfileGraph(molfile))
      .toThrow('V3000 atom 1 is a query atom list ("NOT [C,N]"), which ChemDraft cannot represent.');
  });

  it("does not read a quoted empty coordinate as 0, and refuses a bond to that atom saying why", () => {
    const atoms = ["1 C 0 0 0 0", "2 C 1.299 0.75 0 0", "3 O 2.5981 0 0 0", "10 C \"\" 0 0 0"];
    expect(() => parseMolfileGraph(v3000Atoms(atoms, ["1 1 1 2", "2 1 2 3", "3 1 3 10"])))
      .toThrow('V3000 bond 3 refers to atom 10, but atom 10\'s line could not be read: its x coordinate "" is not a number.');
    const graph = parseMolfileGraph(v3000Atoms(atoms, ["1 1 1 2", "2 1 2 3"]));
    expect(graph.atoms.map((atom) => atom.id)).toEqual(["atom_001", "atom_002", "atom_003"]);
    expect(graph.warnings.map((warning) => warning.code)).toContain("clipboard.v3000_atom_skipped");
  });
});

// Round 4 keeps the round-2 tokenizer and atom-list scope rolled back to base 744d045f4.
// The two ENDPTS tests below now require refusal of the molfile.
const ethanolAtoms = ["1 C 0 0 0 0", "2 C 1.299 0.75 0 0", "3 O 2.5981 0 0 0"];
const haptoAtoms = ["1 Fe 0 0 0 0", "2 C 1 1 0 0", "3 C 1.299 0.75 0 0", "4 * 0.6 0.6 0 0"];

function bondEnds(graph: ReturnType<typeof parseMolfileGraph>): string[][] {
  return graph.bonds.map((bond) => [bond.id, bond.fromAtomId, bond.toAtomId, bond.order]);
}

describe("MOL quoted fields and base equivalence, round 4 (C-00 C5)", () => {
  it("skips a bond line whose closing quote runs into the next field, as base did, never reading it as 1-2", () => {
    const graph = parseMolfileGraph(v3000Atoms(ethanolAtoms, ["1 1 1 2", "2 1 \"1\"2 99"]));
    expect(bondEnds(graph)).toEqual([["bond_001", "atom_001", "atom_002", "single"]]);
    expect(graph.warnings).toContainEqual({
      code: "clipboard.v3000_bond_skipped",
      message: "Skipped unsupported V3000 bond line: 2 1 \"1\"2 99"
    });
  });

  it("skips an atom line whose quoted type is not closed by whitespace or the line end, and says so for a bond to it", () => {
    const atoms = [...ethanolAtoms, "10 \"C\"x 2 1 0 0"];
    const graph = parseMolfileGraph(v3000Atoms(atoms, ["1 1 1 2", "2 1 2 3"]));
    expect(graph.atoms.map((atom) => [atom.id, atom.element])).toEqual([
      ["atom_001", "C"], ["atom_002", "C"], ["atom_003", "O"]
    ]);
    expect(graph.warnings).toContainEqual({
      code: "clipboard.v3000_atom_skipped",
      message: "Skipped unsupported V3000 atom line: 10 \"C\"x 2 1 0 0"
    });
    expect(() => parseMolfileGraph(v3000Atoms(atoms, ["1 1 1 2", "2 1 3 10"])))
      .toThrow("V3000 bond 2 refers to atom 10, but atom 10's line could not be read: "
        + "its quoted atom type is not followed by a space or the end of the line.");
  });

  it("skips an atom whose quoted type is blank, as base did, instead of storing a blank element", () => {
    const atoms = [...ethanolAtoms, "10 \" \" 2 1 0 0"];
    const graph = parseMolfileGraph(v3000Atoms(atoms, ["1 1 1 2", "2 1 2 3"]));
    expect(graph.atoms.map((atom) => [atom.id, atom.element])).toEqual([
      ["atom_001", "C"], ["atom_002", "C"], ["atom_003", "O"]
    ]);
    expect(graph.warnings).toContainEqual({
      code: "clipboard.v3000_atom_skipped",
      message: "Skipped unsupported V3000 atom line: 10 \" \" 2 1 0 0"
    });
    expect(() => parseMolfileGraph(v3000Atoms(atoms, ["1 1 1 2", "2 1 3 10"])))
      .toThrow("V3000 bond 2 refers to atom 10, but atom 10's line could not be read: its atom type is blank.");
  });

  it("trims a padded quoted atom type before storing it", () => {
    const graph = parseMolfileGraph(v3000Atoms(["1 C 0 0 0 0", "2 \" N \" 1.299 0.75 0 0"], ["1 1 1 2"]));
    expect(graph.atoms.map((atom) => [atom.id, atom.element, atom.x, atom.y])).toEqual([
      ["atom_001", "C", 0, 0], ["atom_002", "N", 1.299, 0.75]
    ]);
  });

  it("refuses a lowercase Endpts= bond instead of reading it as an ordinary bond", () => {
    const molfile = v3000Atoms(haptoAtoms, ["1 1 2 3", "2 1 1 4 Endpts=(2 2 3) ATTACH=ALL"]);
    expect(() => parseMolfileGraph(molfile))
      .toThrow(new Error('V3000 bond 2 is a bond with several end points ("Endpts=(2 2 3)"), which ChemDraft cannot represent.'));
  });

  it("keeps the space of a continued ENDPTS bond line and refuses the bond", () => {
    const bondLines = ["1 1 2 3", "2 1 1 4-", " ENDPTS=(2 2 3) ATTACH=ALL"];
    const molfile = v3000Atoms(haptoAtoms, bondLines);
    expect(molfile).toContain("M  V30 2 1 1 4-\nM  V30  ENDPTS=(2 2 3) ATTACH=ALL\n");
    const refusal = new Error('V3000 bond 2 is a bond with several end points ("ENDPTS=(2 2 3)"), which ChemDraft cannot represent.');
    expect.soft(() => parseMolfileGraph(molfile)).toThrow(refusal);
    expect(() => parseMolfileGraph(v3000Atoms(haptoAtoms, bondLines, "\r\n"))).toThrow(refusal);
  });

  it("reads the 100-atom V2000 bond '   100  1  0  0  0  0' as base does: atom 100 to atom 1", () => {
    const graph = parseMolfileGraph(hundredAtomV2000("   100  1  0  0  0  0"));
    expect(graph.bonds.map((bond) => [bond.fromAtomId, bond.toAtomId])).toEqual([["atom_100", "atom_001"]]);
  });
});

describe("V3000 bonds with several end points and wrapped fields", () => {
  it("refuses an inline ENDPTS bond", () => {
    const molfile = v3000Atoms(haptoAtoms, ["1 1 2 3", "2 1 1 4 ENDPTS=(2 2 3) ATTACH=ALL"]);
    expect(() => parseMolfileGraph(molfile))
      .toThrow(new Error('V3000 bond 2 is a bond with several end points ("ENDPTS=(2 2 3)"), which ChemDraft cannot represent.'));
  });

  it("names a missing atom in an ENDPTS list", () => {
    const molfile = v3000Atoms(haptoAtoms, ["1 1 2 3", "2 1 1 4 ENDPTS=(2 2 99) ATTACH=ALL"]);
    expect(() => parseMolfileGraph(molfile))
      .toThrow(new Error('V3000 bond 2 ("ENDPTS=(2 2 99)") refers to atom 99, but the molfile has no atom 99 (it has 4 atoms).'));
  });

  it.each([
    ["ENDPTS=(3 2 3) ATTACH=ALL", "ENDPTS=(3 2 3)"],
    ["ENDPTS=(2 2 3", "ENDPTS=(2"]
  ])("refuses a malformed ENDPTS list in %s", (properties, quotedText) => {
    const molfile = v3000Atoms(haptoAtoms, ["1 1 2 3", `2 1 1 4 ${properties}`]);
    expect(() => parseMolfileGraph(molfile))
      .toThrow(new Error(`V3000 bond 2 has an invalid ENDPTS list ("${quotedText}").`));
  });

  it("reads a charge property wrapped inside a field", () => {
    const graph = parseMolfileGraph(v3000Atoms(["1 C 0 0 0 0", "2 O 1.299 0.75 0 0 CH-", "G=-1"], ["1 1 1 2"]));
    expect(graph.atoms[1]).toMatchObject({ id: "atom_002", element: "O", formalCharge: -1 });
    expect(graph.bonds).toHaveLength(1);
  });

  it("refuses an ATTACH bond without ENDPTS", () => {
    const molfile = v3000Atoms(haptoAtoms, ["1 1 2 3", "2 1 1 4 ATTACH=ALL"]);
    expect(() => parseMolfileGraph(molfile))
      .toThrow(new Error('V3000 bond 2 is a bond with several end points ("ATTACH=ALL"), which ChemDraft cannot represent.'));
  });

  it("keeps a field separator before a continued atom charge property", () => {
    const graph = parseMolfileGraph(v3000Atoms(["1 C 0 0 0 0", "2 O 1.299 0.75 0 0-", " CHG=-1"], ["1 1 1 2"]));
    expect(graph.atoms[1]).toMatchObject({ id: "atom_002", element: "O", formalCharge: -1 });
  });

  it("skips a continued bond line with no field separator and warns", () => {
    const graph = parseMolfileGraph(v3000Atoms(haptoAtoms, ["1 1 2 3", "2 1 1 4-", "ENDPTS=(2 2 3) ATTACH=ALL"]));
    expect(bondEnds(graph)).toEqual([["bond_001", "atom_002", "atom_003", "single"]]);
    expect(graph.warnings).toContainEqual({
      code: "clipboard.v3000_bond_skipped",
      message: "Skipped unsupported V3000 bond line: 2 1 1 4ENDPTS=(2 2 3) ATTACH=ALL"
    });
  });
});

// Round 5: a quoted atom type that opens a query list but never closes it is unreadable. Base split
// it on whitespace and skipped the line; it must never be stored as a literal element.
describe("MOL unclosed quoted query list, round 5 (C-00 C5)", () => {
  const atoms = [...ethanolAtoms, "10 \"NOT [C,N\" 2 1 0 0"];

  it("refuses a bond to an atom whose quoted query list has no closing bracket, saying why", () => {
    expect(() => parseMolfileGraph(v3000Atoms(atoms, ["1 1 1 2", "2 1 2 3", "3 1 3 10"])))
      .toThrow("V3000 bond 3 refers to atom 10, but atom 10's line could not be read: "
        + "its quoted atom type \"NOT [C,N\" opens a query atom list that is never closed.");
  });

  it("skips an unbonded atom whose quoted query list has no closing bracket, with a warning", () => {
    const graph = parseMolfileGraph(v3000Atoms(atoms, ["1 1 1 2", "2 1 2 3"]));
    expect(graph.atoms.map((atom) => [atom.id, atom.element])).toEqual([
      ["atom_001", "C"], ["atom_002", "C"], ["atom_003", "O"]
    ]);
    expect(graph.warnings).toContainEqual({
      code: "clipboard.v3000_atom_skipped",
      message: "Skipped unsupported V3000 atom line: 10 \"NOT [C,N\" 2 1 0 0"
    });
  });

  it("does the same for an unclosed list without NOT", () => {
    const plain = [...ethanolAtoms, "10 \"[C,N\" 2 1 0 0"];
    expect(parseMolfileGraph(v3000Atoms(plain, ["1 1 1 2", "2 1 2 3"])).atoms).toHaveLength(3);
    expect(() => parseMolfileGraph(v3000Atoms(plain, ["1 1 1 2", "2 1 3 10"])))
      .toThrow("V3000 bond 2 refers to atom 10, but atom 10's line could not be read: "
        + "its quoted atom type \"[C,N\" opens a query atom list that is never closed.");
  });
});
