import { describe, expect, it } from "vitest";
import { parseMolfileGraph, type ParsedMolfileGraph } from "../index";
import { readOutsideMolfileGraph } from "./api";
import { OutsideReaderError } from "./issues";
import { readOutsideMolText } from "./read";
import type { OutsideMolRecord, OutsideReadResult, ReaderIssue } from "./result";
import {
  emptyV2000PropertyValues,
  locateOutsideV2000Counts,
  readV2000Table,
  type V2000PropertyBlock,
  type V2000PropertyReader
} from "./v2000Table";

// Hand-written V2000 fixtures. Line numbers in texts are 1-based in the record.

type AtomOptions = {
  z?: number;
  mass?: number;
  charge?: number;
  parity?: number;
  hhh?: number;
  bbb?: number;
  valence?: number;
  HHH?: number;
  rrr?: number;
  iii?: number;
  map?: number;
  nnn?: number;
  eee?: number;
};

const f3 = (value: number | string) => String(value).padStart(3);

/** A fixed-column atom row. */
function atom(x: number, y: number, symbol: string, options: AtomOptions = {}): string {
  const o = { z: 0, mass: 0, charge: 0, parity: 0, hhh: 0, bbb: 0, valence: 0, HHH: 0, rrr: 0, iii: 0, map: 0, nnn: 0, eee: 0, ...options };
  return `${x.toFixed(4).padStart(10)}${y.toFixed(4).padStart(10)}${o.z.toFixed(4).padStart(10)} ${symbol.padEnd(3)}` +
    `${String(o.mass).padStart(2)}${f3(o.charge)}${f3(o.parity)}${f3(o.hhh)}${f3(o.bbb)}${f3(o.valence)}${f3(o.HHH)}` +
    `${f3(o.rrr)}${f3(o.iii)}${f3(o.map)}${f3(o.nnn)}${f3(o.eee)}`;
}

/** A fixed-column bond row. */
function bond(from: number, to: number, type = 1, stereo = 0, rest: [number, number, number] = [0, 0, 0]): string {
  return `${f3(from)}${f3(to)}${f3(type)}${f3(stereo)}${rest.map(f3).join("")}`;
}

type CountsOptions = { lll?: number; fff?: number; ccc?: number; sss?: number; xxx?: number; rrr?: number; ppp?: number; iii?: number; mmm?: string };

function counts(atoms: number, bonds: number, options: CountsOptions = {}): string {
  const o = { lll: 0, fff: 0, ccc: 0, sss: 0, xxx: 0, rrr: 0, ppp: 0, iii: 0, mmm: "999", ...options };
  return `${f3(atoms)}${f3(bonds)}${[o.lll, o.fff, o.ccc, o.sss, o.xxx, o.rrr, o.ppp, o.iii].map(f3).join("")}${o.mmm.padStart(3)} V2000`;
}

const HEADER = ["title", "  ChemDraft         2D", ""];
const mol = (rows: readonly string[]) => [...HEADER, ...rows].join("\n");
const METHANOL_ROWS = [counts(2, 1), atom(0, 0, "C"), atom(1.5, 0, "O"), bond(1, 2), "M  END"];

function refusal(result: OutsideReadResult): ReaderIssue {
  if (result.kind !== "refusal") throw new Error(`expected a refusal, got ${result.kind}`);
  expect(result.issue.message).toBe(result.issue.prefix + result.issue.detail);
  return result.issue;
}

function record(result: OutsideReadResult): OutsideMolRecord {
  if (result.kind !== "mol") throw new Error(`expected a MOL record, got ${result.kind}: ${result.kind === "refusal" ? result.issue.message : ""}`);
  return result.record;
}

const read = (text: string, depth = false) => readOutsideMolText(text, { hasDepth: () => depth });
const refusedWith = (text: string, depth = false) => refusal(read(text, depth));
const graphOf = (text: string): ParsedMolfileGraph => record(read(text)).graph;
const codes = (graph: ParsedMolfileGraph) => graph.warnings.map((warning) => warning.code);
const notFixed = (line: number) => `V2000 line ${line} is not in the fixed-column layout; ChemDraft 1.2.5 reads only that layout.`;

function expectNotFixed(issue: ReaderIssue, line: number): void {
  expect(issue.code).toBe("clipboard.v2000_not_fixed_columns");
  expect(issue.message).toBe(notFixed(line));
  expect(issue.line).toBe(line);
}

function ring(size: number): { atoms: string[]; bonds: string[] } {
  const atoms = Array.from({ length: size }, (_, index) =>
    atom(Math.cos((2 * Math.PI * index) / size) * size * 0.25, Math.sin((2 * Math.PI * index) / size) * size * 0.25, "C"));
  const bonds = Array.from({ length: size }, (_, index) => bond(index + 1, index === size - 1 ? 1 : index + 2));
  return { atoms, bonds };
}

describe("locateOutsideV2000Counts", () => {
  it("finds a headered counts line by fitting its table", () => {
    expect(locateOutsideV2000Counts(mol(METHANOL_ROWS).split("\n"))).toMatchObject({ index: 3, atoms: 2, bonds: 1, header: true });
  });

  it("finds a standard tagged headerless counts line, and no short counts line after a leading blank", () => {
    const short = ["", "  2  1", atom(0, 0, "C"), atom(1, 0, "O"), bond(1, 2), "M  END"];
    expect(locateOutsideV2000Counts(short)).toBeUndefined();
    expectNotFixed(refusedWith(short.join("\n")), 4);
    const tagged = [counts(1, 0), atom(0, 0, "C"), "M  END"];
    expect(locateOutsideV2000Counts(tagged)).toMatchObject({ index: 0, atoms: 1, bonds: 0 });
  });

  it("gives undefined when no line is a candidate", () => {
    expect(locateOutsideV2000Counts(["just", "some", "prose", "M  END"])).toBeUndefined();
  });

  it("refuses a missing counts line with the release text", () => {
    const issue = refusedWith(["title", "", "", "M  END", ""].join("\n"));
    expect(issue.code).toBe("clipboard.v2000_counts_missing");
    expect(issue.message).toBe("V2000 molfile is missing its atom/bond counts line.");
    expect(issue.line).toBe(4);
  });

  it("refuses a tagged counts line with no readable counts", () => {
    const issue = refusedWith(mol(["  x  y  0  0  0  0  0  0  0  0999 V2000", atom(0, 0, "C"), "M  END"]));
    expect(issue.code).toBe("clipboard.v2000_counts_unreadable");
    expect(issue.message).toBe('V2000 counts line (line 4, "  x  y  0  0  0  0  0  0  0  0999 V2000") has no readable atom and bond counts: ' +
      "they must be two integers of at most three digits each.");
  });

  it("refuses zero atoms followed by atom records, keeping leading whitespace in the quote", () => {
    const zero = "  0  0  0  0  0  0  0  0  0  0999 V2000";
    const issue = refusedWith(mol([zero, atom(0, 0, "C"), "M  END"]));
    expect(issue.code).toBe("clipboard.v2000_counts_zero_with_atoms");
    expect(issue.message).toBe(`V2000 counts line (line 4, "${zero}") declares no atoms, but atom records follow it; refusing to read the structure as empty.`);
    expect(refusedWith([zero, atom(0, 0, "C"), "M  END"].join("\n")).code).toBe("clipboard.v2000_counts_zero_with_atoms");
    // A token-layout row is no atom record: it is refused as an unknown record, naming its line.
    const loose = refusedWith([zero, "0 0 0 C 0 0 0", "M  END"].join("\n"));
    expect(loose.code).toBe("clipboard.record_unknown");
    expect(loose.line).toBe(2);
  });

  it("refuses an undeclared atom and an undeclared bond after the declared rows", () => {
    const atomIssue = refusedWith(mol([counts(1, 0), atom(0, 0, "C"), atom(1.5, 0, "O"), "M  END"]));
    expect(atomIssue.code).toBe("clipboard.v2000_undeclared_atom");
    expect(atomIssue.message).toBe(`V2000 counts line (line 4, "${counts(1, 0)}") declares 1 atoms and 0 bonds, ` +
      "but an undeclared atom record follows them (line 6); refusing to drop it.");
    const bondIssue = refusedWith(mol([counts(2, 0), atom(0, 0, "C"), atom(1.5, 0, "O"), bond(1, 2), "M  END"]));
    expect(bondIssue.code).toBe("clipboard.v2000_undeclared_bond");
    expect(bondIssue.message).toBe(`V2000 counts line (line 4, "${counts(2, 0)}") declares 2 atoms and 0 bonds, ` +
      "but an undeclared bond record follows them (line 7); refusing to drop it.");
  });

  it("refuses a blank line in the declared atom span before any undeclared check", () => {
    const issue = refusedWith(mol([counts(2, 0), atom(0, 0, "C"), "", atom(1.5, 0, "O"), "M  END"]));
    expect(issue.code).toBe("clipboard.v2000_blank_declared_row");
    expect(issue.message).toBe("MOL paste refused: the counts line declares 2 atoms but only 1 atom rows were read.");
    const one = refusedWith(mol([counts(1, 0), "", atom(1.5, 0, "O"), "M  END"]));
    expect(one.message).toBe("MOL paste refused: the counts line declares 1 atom but only 0 atom rows were read.");
  });

  it("refuses a C row, a blank line and an O row under the headerless counts '  1  0', naming line 1", () => {
    expectNotFixed(refusedWith(["  1  0", atom(0, 0, "C"), "", atom(1.5, 0, "O"), "M  END"].join("\n")), 1);
  });

  it("refuses an undeclared O row after a blank line under the standard tagged headerless counts, naming line 4", () => {
    const issue = refusedWith([counts(1, 0), atom(0, 0, "C"), "", atom(1.5, 0, "O"), "M  END"].join("\n"));
    expect(issue.code).toBe("clipboard.v2000_undeclared_atom");
    expect(issue.message).toBe(`V2000 counts line (line 1, "${counts(1, 0)}") declares 1 atoms and 0 bonds, ` +
      "but an undeclared atom record follows them (line 4); refusing to drop it.");
    expect(issue.line).toBe(4);
  });

  describe("100 atoms and 100 bonds", () => {
    const macrocycle = ring(100);
    const elements = Array.from({ length: 100 }, () => "C");
    const withCounts = (line: string, bonds = macrocycle.bonds) => mol([line, ...macrocycle.atoms, ...bonds, "M  END"]);

    it.each(["100100  0  0  0  0  0  0  0  0999 V2000", "100100"])(
      "reads counts %j as 100/100",
      (line) => {
        const graph = graphOf(withCounts(line));
        expect(graph.atoms.map((entry) => entry.element)).toEqual(elements);
        expect(graph.bonds).toHaveLength(100);
        expect(graph.warnings).toEqual([]);
      }
    );

    it.each(["100 100  0  0  0  0", "100 100 V2000", "100 100"])("refuses token counts %j with 100 bonds, naming line 4", (line) => {
      expectNotFixed(refusedWith(withCounts(line)), 4);
    });

    it.each(["100 100  0  0  0  0", "100 100 V2000", "100 100"])("refuses token counts %j with 55 bonds, naming line 4", (line) => {
      expectNotFixed(refusedWith(withCounts(line, macrocycle.bonds.slice(0, 55))), 4);
    });

    it("refuses '100100' with 55 bonds as a count mismatch", () => {
      const issue = refusedWith(withCounts("100100", macrocycle.bonds.slice(0, 55)));
      expect(issue.code).toBe("clipboard.count_mismatch");
      expect(issue.message).toBe("The V2000 counts line declares 100 atoms and 100 bonds, but the paste produced 100 atoms and 55 bonds.");
    });

    it("refuses the bond '   100  1  0  0  0  0': its first fixed column is blank", () => {
      const issue = refusedWith(mol([counts(100, 1), ...macrocycle.atoms, "   100  1  0  0  0  0", "M  END"]));
      expect(issue.code).toBe("clipboard.bond_references_invalid");
      expect(issue.message).toBe("V2000 bond 1 has invalid atom references.");
      expect(issue.line).toBe(105);
    });
  });
});

describe("readV2000Table framing", () => {
  it("reads a headerless table with a tab at column 31", () => {
    const row = "    0.0000".repeat(3) + "\tO    " + "  3  0" + " ".repeat(18) + "  7  0  0";
    const result = read(["  1  0  0  0  0  0  0  0  0  0999 V2000", row, "M  END"].join("\n"));
    const mol1 = record(result);
    expect(mol1.graph.atoms).toEqual([{ id: "atom_001", element: "O", x: 0, y: 0, formalCharge: 1 }]);
    expect(mol1.atomMaps).toEqual([7]);
    expect(mol1.frame.maps).toBe(true);
  });

  it("refuses a token counts line '1 0 V2000' before a fixed row, naming line 1", () => {
    const row = atom(0, 0, "O");
    expectNotFixed(refusedWith(["1 0 V2000", row, "M  END"].join("\n")), 1);
    expectNotFixed(refusedWith(["1\t0 V2000", row, "M  END"].join("\n")), 1);
  });

  it("refuses a headerless table of loose atoms under a short tagged counts line, naming line 1", () => {
    expectNotFixed(refusedWith(["  3  0  0  0  0  0  0  0  0999 V2000", "0 0 0 C 0 0 0", "1 0 0 O 0 0 0", "2 0 0 N 0 0 0", "M  END"].join("\n")), 1);
  });

  it("gives the count mismatch, not a locator refusal, for a table cut short by M  END", () => {
    const text = mol([counts(3, 2), atom(0, 0, "C"), atom(1.5, 0, "O"), "M  END"]);
    const flat = refusedWith(text);
    expect(flat.code).toBe("clipboard.count_mismatch");
    expect(flat.message).toBe("The V2000 counts line declares 3 atoms and 2 bonds, but the paste produced 2 atoms and 0 bonds.");
    expect(refusedWith(text, true).message).toBe(
      "The V2000 counts line declares 3 atoms and 2 bonds, but the connection table contains 2 atoms and 0 bonds."
    );
    const single = refusedWith(mol([counts(1, 1), atom(0, 0, "C"), "M  END"]));
    expect(single.message).toBe("The V2000 counts line declares 1 atom and 1 bond, but the paste produced 1 atom and 0 bonds.");
  });

  it.each([
    ["a V2000 table", ["second", "  ChemDraft", "", ...METHANOL_ROWS]],
    ["a V3000 table", ["second", "  ChemDraft", "", "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB",
      "M  V30 COUNTS 1 0 0 0 0", "M  V30 BEGIN ATOM", "M  V30 1 Cl 0 0 0 0", "M  V30 END ATOM", "M  V30 END CTAB", "M  END"]]
  ])("refuses at a single-space M END followed by %s", (_name, second) => {
    const issue = refusedWith(mol([...METHANOL_ROWS.slice(0, -1), "M END", ...second]));
    expect(issue.code).toBe("clipboard.v2000_end_invalid");
    expect(issue.line).toBe(8);
    expect(issue.message).toBe('MOL paste refused: line 8 ("M END") is not the M  END terminator (written "M  END", with two spaces); ' +
      "the connection table is not read past it.");
  });

  it("refuses a second V2000 table before the first one's M  END", () => {
    const issue = refusedWith(mol([...METHANOL_ROWS.slice(0, -1), ...METHANOL_ROWS]));
    expect(issue.code).toBe("clipboard.second_ctab");
    expect(issue.message).toBe(`MOL paste refused: line 8 ("${counts(2, 1)}") starts a second connection table before the first one's M  END.`);
  });

  it("refuses a V3000 header and table merged before one M  END", () => {
    const issue = refusedWith(mol([...METHANOL_ROWS.slice(0, -1), "second", "  ChemDraft", "", "  0  0  0     0  0            999 V3000",
      "M  V30 BEGIN CTAB", "M  V30 COUNTS 1 0 0 0 0", "M  V30 BEGIN ATOM", "M  V30 1 Cl 0 0 0 0", "M  V30 END ATOM", "M  V30 END CTAB", "M  END"]));
    expect(issue.code).toBe("clipboard.multiple_ctabs");
    expect(issue.message).toBe("The MOL block contains multiple connection tables before its terminator.");
  });

  it("refuses a line that is no listed record before the terminator", () => {
    const issue = refusedWith(mol([...METHANOL_ROWS.slice(0, -1), "stray text", "M  END"]));
    expect(issue.code).toBe("clipboard.record_unknown");
    expect(issue.message).toBe('MOL paste refused: line 8 ("stray text") is not a listed V2000 record; the paste was refused rather than dropping it.');
  });

  it("refuses an indented M  V30 line, SD data and a zero-atom table", () => {
    const indented = refusedWith(mol([...METHANOL_ROWS.slice(0, -1), "  M  V30 COUNTS 1 0 0 0 0", "M  END"]));
    expect(indented.code).toBe("clipboard.v3000_indented_record");
    expect(indented.message).toBe('MOL paste refused: line 8 ("  M  V30 COUNTS 1 0 0 0 0") is an M  V30 record indented with whitespace ' +
      "inside the connection table; it is neither read nor skipped.");
    // Transitional: SD data after the terminator is the internal SD refusal until the SD reader lands.
    const sd = refusedWith(mol([...METHANOL_ROWS, "> <NAME>", "methanol"]));
    expect(sd.code).toBe("clipboard.outside_reader_incomplete");
    expect(sd.message).toBe("MOL paste refused: the strict MOL reader cannot read SD records yet.");
    expect(sd.frame?.header).toBe(true);
    const empty = refusedWith(mol([counts(0, 0), "M  END"]));
    expect(empty.code).toBe("clipboard.molfile_insert_empty");
    expect(empty.prefix).toBe("");
    expect(empty.message).toBe("Cannot paste MOL payload: no atoms were found.");
  });

  it("puts the frame on refusals after the locator's", () => {
    const issue = refusedWith(mol([counts(2, 1), atom(0, 0, "C", { z: 1.5 }), atom(1.5, 0, "Q"), bond(1, 2, 0), "M  END"]));
    expect(issue.code).toBe("clipboard.query_atom_label");
    expect(issue.frame).toMatchObject({ header: true, z: [1.5, 0], unknownOrder: true });
  });

  it("records the counts line, the terminator and the rows", () => {
    const result = record(read(mol(METHANOL_ROWS)));
    expect(result.ctab).toEqual({
      begin: 3,
      end: 7,
      records: [{ line: 5, text: METHANOL_ROWS[1] }, { line: 6, text: METHANOL_ROWS[2] }, { line: 7, text: METHANOL_ROWS[3] }]
    });
    expect(result.format).toBe("molfile-v2000");
    expect(result.depth).toBe(false);
    expect(result.depthGraph).toBeUndefined();
    expect(result.metadata).toEqual({ rGroups: [], aliases: [] });
  });
});

describe("depth", () => {
  const loose = (z: string) => mol([counts(1, 0), `    0.0000    0.0000${z} C   0  0  0  0  0  0  0  0  0  0  0  0`, "M  END"]);

  it.each([
    ["missing", mol([counts(1, 0), "0.5 0 C", "M  END"])],
    ["blank", loose("          ")],
    ["nonfinite", loose("  Infinity")]
  ])("refuses %s depth naming atom 1", (reason, text) => {
    const issue = refusedWith(text, true);
    expect(issue.code).toBe("clipboard.atom_depth_invalid");
    expect(issue.prefix).toBe("3D MOL paste refused: ");
    expect(issue.message).toBe(`3D MOL paste refused: atom 1 has ${reason} depth.`);
    expect(issue.desktop).toBe(`atom 1 has ${reason} depth.`);
  });

  it("refuses an unreadable z without depth", () => {
    const issue = refusedWith(mol([counts(1, 0), "1.5 0 bad O", "M  END"]));
    expect(issue.code).toBe("clipboard.atom_coordinate_invalid");
    expect(issue.message).toBe("V2000 atom 1 has invalid coordinates.");
  });

  it("asks the depth rule with the finite z values", () => {
    const seen: { z?: number }[][] = [];
    const result = readOutsideMolText(mol([counts(2, 1), atom(0, 0, "C", { z: 1 }), atom(1, 0, "O", { z: -1 }), bond(1, 2), "M  END"]), {
      hasDepth: (atoms) => {
        seen.push(atoms.map((entry) => ({ ...entry })));
        return true;
      }
    });
    expect(seen).toEqual([[{ z: 1 }, { z: -1 }]]);
    const depth = record(result);
    expect(depth.depth).toBe(true);
    expect(depth.depthGraph?.atoms.map((entry) => entry.z)).toEqual([1, -1]);
    expect(depth.graph.atoms.every((entry) => entry.z === undefined)).toBe(true);
  });
});

describe("atom fields", () => {
  const one = (row: string, extra: string[] = []) => mol([counts(1, 0), row, ...extra, "M  END"]);

  it.each([
    ["a blank symbol", atom(0, 0, "")],
    ["an unknown symbol", atom(0, 0, "Xx")]
  ])("refuses %s, never reading it as C", (_name, row) => {
    const issue = refusedWith(one(row));
    expect(issue.code).toBe("clipboard.atom_label_invalid");
    expect(issue.message).toBe("MOL paste refused: V2000 atom 1 has an unreadable atom label.");
    expect(issue.desktop).toBe("V2000 atom 1 has an unreadable atom label.");
  });

  it.each(["Q", "L"])("refuses the query label %s", (symbol) => {
    const issue = refusedWith(one(atom(0, 0, symbol)));
    expect(issue.code).toBe("clipboard.query_atom_label");
    expect(issue.message).toBe(`MOL paste refused: V2000 atom 1 uses query label "${symbol}", which ChemDraft cannot represent.`);
    expect(issue.desktop).toBe(`V2000 atom 1 uses query label "${symbol}", which ChemDraft cannot represent.`);
  });

  it.each(["D", "T", "*", "R#", "A"])("accepts the label %s", (symbol) => {
    expect(graphOf(one(atom(0, 0, symbol))).atoms[0]!.element).toBe(symbol);
  });

  const replace = (row: string, start: number, text: string) => row.slice(0, start) + text + row.slice(start + text.length);
  const base = atom(0, 1, "C");

  it.each([
    ["an invalid mass difference", replace(base, 34, " x"), "clipboard.v2000_mass_difference_invalid", "V2000 atom 1 has an invalid mass difference."],
    ["a charge code above 7", replace(base, 36, "  8"), "clipboard.v2000_atom_row_charge_code_invalid",
      'MOL paste refused: V2000 atom 1 (C) has atom-row charge code "8"; the code must be between 0 and 7.'],
    ["a negative charge code", replace(base, 36, " -1"), "clipboard.v2000_atom_row_charge_code_invalid",
      'MOL paste refused: V2000 atom 1 (C) has atom-row charge code "-1"; the code must be between 0 and 7.'],
    ["a charge that is no integer", replace(base, 36, " +x"), "clipboard.v2000_atom_charge_invalid",
      'MOL paste refused: V2000 atom 1 (C) has atom-row charge "+x"; the charge must be an integer.'],
    ["a parity outside 0-3", replace(base, 39, "  4"), "clipboard.field_invalid",
      'MOL paste refused: V2000 atom block: atom 1 field "parity" has invalid value "4"; it must be 0 to 3.'],
    ["an hhh that is no integer", replace(base, 42, "  x"), "clipboard.field_invalid",
      'MOL paste refused: V2000 atom block: atom 1 field "hhh" has invalid value "x"; it must be an integer.'],
    ["a negative map", replace(base, 60, " -1"), "clipboard.atom_map_invalid", "MOL paste refused: V2000 atom 1 has an invalid atom-map number."],
    ["a map that is no integer", replace(base, 60, "  m"), "clipboard.atom_map_invalid", "MOL paste refused: V2000 atom 1 has an invalid atom-map number."],
    ["text in column 31", replace(base, 30, "x"), "clipboard.field_invalid",
      'MOL paste refused: V2000 atom block: atom 1 field "column 31" has invalid value "x"; it must be blank.'],
    ["an extra column", `${base}  0`, "clipboard.record_unknown",
      `MOL paste refused: line 5 ("${base}  0") is not a listed V2000 record; the paste was refused rather than dropping it.`],
    ["a loose row with an extra token, by its x column", "0 0 0 C 0 0 0 0 0 0 0 0 0 0 0 0 0", "clipboard.atom_coordinate_invalid",
      "V2000 atom 1 has invalid coordinates."]
  ])("refuses %s", (_name, row, code, message) => {
    const issue = refusedWith(one(row));
    expect(issue.code).toBe(code);
    expect(issue.message).toBe(message);
  });

  it("gives the desktop text of an invalid charge code", () => {
    expect(refusedWith(one(replace(base, 36, "  9"))).desktop).toBe("V2000 atom 1 has an invalid charge code.");
  });

  it("warns by name for nonzero hhh, HHH, bbb, rrr, iii, nnn and eee", () => {
    const graph = graphOf(one(atom(0, 1, "C", { hhh: 2, bbb: 1, HHH: 3, rrr: 1, iii: 2, nnn: 1, eee: 1 })));
    expect(graph.warnings).toEqual([
      { code: "clipboard.obsolete_field_nonzero", message: "V2000 atom block: atom 1 field hhh=2 is obsolete; it is not kept in the editable molecule." },
      { code: "clipboard.obsolete_field_nonzero", message: "V2000 atom block: atom 1 field HHH=3 is obsolete; it is not kept in the editable molecule." },
      { code: "clipboard.bond_property_not_kept", message: "V2000 atom 1 field bbb=1 is not kept in the editable molecule." },
      ...[["rrr", 1], ["iii", 2], ["nnn", 1], ["eee", 1]].map(([name, value]) => ({
        code: "clipboard.reaction_field_not_kept",
        message: `V2000 atom 1 field ${name}=${value} is not kept in the editable molecule; reaction-specific atom/count semantics are not imported.`
      }))
    ]);
  });

  it("warns when parity is set with every coordinate zero, and only then", () => {
    const zero = graphOf(mol([counts(2, 1), atom(0, 0, "C", { parity: 1 }), atom(0, 0, "O"), bond(1, 2), "M  END"]));
    expect(zero.warnings).toEqual([{
      code: "clipboard.atom_parity_ignored",
      message: "V2000 atom 1 has stereo parity 1 with every coordinate zero; parity is ignored on reading, so that stereo assertion is lost."
    }]);
    const wedged = graphOf(mol([counts(2, 1, { ccc: 1 }), atom(0, 0, "C", { parity: 1 }), atom(1.5, 0, "O"), bond(1, 2, 1, 1), "M  END"]));
    expect(wedged.warnings).toEqual([]);
  });

  it("warns when parity is set on placed atoms with no wedge or hash starting at the atom", () => {
    const placed = graphOf(mol([counts(2, 1), atom(0, 0, "C", { parity: 1 }), atom(1.5, 0, "O"), bond(1, 2), "M  END"]));
    expect(placed.warnings).toEqual([{
      code: "clipboard.atom_parity_ignored",
      message: "V2000 atom 1 has stereo parity 1 and no wedge or hash bond starts at it; parity is ignored on reading, " +
        "so that stereo assertion is lost."
    }]);
    expect(placed.bonds[0]!.bondStyle).toBeUndefined();
    const hashedElsewhere = graphOf(mol([counts(2, 1, { ccc: 1 }), atom(0, 0, "C", { parity: 2 }), atom(1.5, 0, "O"), bond(2, 1, 1, 6), "M  END"]));
    expect(hashedElsewhere.warnings).toEqual([{
      code: "clipboard.atom_parity_ignored",
      message: "V2000 atom 1 has stereo parity 2 and no wedge or hash bond starts at it; parity is ignored on reading, " +
        "so that stereo assertion is lost."
    }]);
  });

  it("reads valence 1-14 and 15 as stated, and warns for others", () => {
    const graph = graphOf(mol([counts(3, 1), atom(0, 0, "C", { valence: 3 }), atom(1, 0, "O", { valence: 15 }), atom(2, 0, "N", { valence: 16 }),
      bond(1, 2), "M  END"]));
    expect(graph.atoms.map((entry) => entry.hydrogenCount)).toEqual([2, undefined, undefined]);
    expect(graph.warnings).toEqual([
      {
        code: "clipboard.valence_not_read",
        message: "Atom 3 (N) has a valence field of 16, which is not a valid CTfile valence; it was ignored, " +
          "so the atom's hydrogen count may differ from the source."
      },
      {
        code: "clipboard.valence_not_read",
        message: "Atom 2 (O) states valence 0, below the 1 its bonds already use; it was ignored, so the hydrogen count may differ from the source."
      }
    ]);
  });

  it("refuses an isotope mass that cannot be kept", () => {
    expect(refusedWith(one(atom(0, 0, "H", { mass: -5 }))).code).toBe("clipboard.isotope_invalid");
  });

  it("warns for a mass difference on an element with no default mass", () => {
    const graph = graphOf(one(atom(0, 0, "Tc", { mass: 1 })));
    expect(graph.warnings).toEqual([{
      code: "clipboard.isotope_default_mass_unknown",
      message: "Atom 1 (Tc) has mass difference 1; its MDL default mass is unknown."
    }]);
  });
});

describe("bond fields", () => {
  const two = (row: string) => mol([counts(2, 1), atom(0, 0, "C"), atom(1.5, 0, "O"), row, "M  END"]);

  it.each([
    ["  x  2  1  0", "clipboard.bond_references_invalid", "V2000 bond 1 has invalid atom references."],
    ["  0  2  1  0", "clipboard.bond_endpoint_low", "V2000 bond 1 refers to atom 0, but atom numbers start at 1."],
    ["  1  3  1  0", "clipboard.bond_endpoint_missing", "V2000 bond 1 refers to atom 3, but the molfile has 2 atoms."],
    ["  2  2  1  0", "clipboard.bond_self", "V2000 bond 1 joins atom 2 to itself."],
    ["  1  2 10  0", "clipboard.bond_order_invalid", 'MOL paste refused: V2000 bond 1 has an invalid bond order "10".'],
    ["  1  2  x  0", "clipboard.bond_order_invalid", 'MOL paste refused: V2000 bond 1 has an invalid bond order "x".'],
    ["  1  2  2  1", "clipboard.bond_stereo_invalid", "MOL paste refused: V2000 bond 1 has stereo 1 with order 2; that combination cannot be kept."],
    ["  1  2  1  3", "clipboard.bond_stereo_invalid", "MOL paste refused: V2000 bond 1 has stereo 3 with order 1; that combination cannot be kept."],
    ["  1  2  4  6", "clipboard.bond_stereo_invalid", "MOL paste refused: V2000 bond 1 has stereo 6 with order 4; that combination cannot be kept."],
    ["  1  2  1  0  0  3  0", "clipboard.field_invalid",
      'MOL paste refused: V2000 bond block: bond 1 field "topology" has invalid value "3"; it must be 0, 1 or 2.'],
    ["  1  2  1  0  y  0  0", "clipboard.field_invalid",
      'MOL paste refused: V2000 bond block: bond 1 field "xxx" has invalid value "y"; it must be an integer.'],
    ["  1  2  1  0  0  0  0  5", "clipboard.record_unknown",
      'MOL paste refused: line 7 ("  1  2  1  0  0  0  0  5") is not a listed V2000 record; the paste was refused rather than dropping it.']
  ])("refuses %j", (row, code, message) => {
    const issue = refusedWith(two(row));
    expect(issue.code).toBe(code);
    expect(issue.message).toBe(message);
    expect(issue.bond).toBe(1);
  });

  it("refuses a duplicate endpoint pair", () => {
    const issue = refusedWith(mol([counts(2, 2), atom(0, 0, "C"), atom(1.5, 0, "O"), bond(1, 2), bond(2, 1, 2), "M  END"]));
    expect(issue.code).toBe("clipboard.bond_duplicate");
    expect(issue.message).toBe("MOL paste refused: V2000 bond 2 duplicates the endpoint pair of bond 1.");
  });

  it("checks endpoints in the order references, low, missing, self", () => {
    expect(refusedWith(two("  0  x  1  0")).code).toBe("clipboard.bond_references_invalid");
    for (const row of ["  3  0  1  0", "  0  3  1  0"]) {
      const issue = refusedWith(two(row));
      expect(issue.code).toBe("clipboard.bond_endpoint_low");
      expect(issue.message).toBe("V2000 bond 1 refers to atom 0, but atom numbers start at 1.");
    }
    expect(refusedWith(two("  3  3  1  0")).code).toBe("clipboard.bond_endpoint_missing");
  });

  it("reads types 0 and 5-8 as unknown order with their warnings", () => {
    const zero = graphOf(two(bond(1, 2, 0)));
    expect(zero.bonds[0]!.order).toBe("unknown");
    expect(zero.warnings).toEqual([{ code: "clipboard.bond_order_unknown", message: "V2000 bond 1 has bond order 0; read as an unknown-order bond." }]);
    for (const type of [5, 6, 7, 8]) {
      const result = record(read(two(bond(1, 2, type))));
      expect(result.graph.bonds[0]!.order).toBe("unknown");
      expect(result.graph.warnings).toEqual([{
        code: "clipboard.query_bond_unknown",
        message: `V2000 bond 1 uses query bond type ${type}; read as an unknown-order bond.`
      }]);
      expect(result.frame.queries).toBe(true);
    }
  });

  it("reads type 9 as a dashed single bond, endpoints in order", () => {
    const graph = graphOf(two(bond(2, 1, 9)));
    expect(graph.bonds).toEqual([{ id: "bond_001", fromAtomId: "atom_002", toAtomId: "atom_001", order: "single", bondStyle: "dashed" }]);
    expect(graph.warnings).toEqual([{
      code: "clipboard.v2000_coordination_bond",
      message: "V2000 bond 1 uses coordination type 9; read as a dative (dashed) single bond."
    }]);
  });

  it("warns by name for xxx, topology and the reacting center", () => {
    const graph = graphOf(two(bond(1, 2, 1, 0, [1, 2, 4])));
    expect(graph.warnings).toEqual([
      { code: "clipboard.obsolete_field_nonzero", message: "V2000 bond block: bond 1 field xxx=1 is obsolete; it is not kept in the editable molecule." },
      { code: "clipboard.bond_property_not_kept", message: "V2000 bond 1 field topology=2 is not kept in the editable molecule." },
      { code: "clipboard.bond_property_not_kept", message: "V2000 bond 1 field reacting center=4 is not kept in the editable molecule." }
    ]);
  });

  it("keeps stereo 1, 6 and 4 on single bonds and 3 on double bonds", () => {
    const style = (row: string) => {
      const entry = graphOf(mol([counts(2, 1, { ccc: 1 }), atom(0, 0, "C"), atom(1.5, 0, "O"), row, "M  END"])).bonds[0]!;
      return [entry.bondStyle, entry.stereo];
    };
    expect(style(bond(1, 2, 1, 1))).toEqual(["wedge", undefined]);
    expect(style(bond(1, 2, 1, 6))).toEqual(["hashed", undefined]);
    expect(style(bond(1, 2, 1, 4))).toEqual(["wavy", undefined]);
    expect(style(bond(1, 2, 2, 3))).toEqual([undefined, "either"]);
  });
});

describe("counts-line fields", () => {
  const withCounts = (line: string) => mol([line, atom(0, 0, "C"), atom(1.5, 0, "O"), bond(1, 2), "M  END"]);

  it.each([
    [counts(2, 1, { lll: 1 }), "clipboard.count_entries", "V2000 header: counts line field lll declares 1 entries but contains 0; the counts must agree."],
    [counts(2, 1, { sss: 2 }), "clipboard.count_entries", "V2000 header: counts line field sss declares 2 entries but contains 0; the counts must agree."],
    [counts(2, 1, { ccc: 2 }), "clipboard.field_invalid",
      'MOL paste refused: V2000 header: counts line field "ccc" has invalid value "2"; it must be 0 or 1.'],
    [counts(2, 1, { mmm: "998" }), "clipboard.field_invalid",
      'MOL paste refused: V2000 header: counts line field "mmm" has invalid value "998"; it must be 999.'],
    ["  2  1  0  x  0  0  0  0  0  0999 V2000", "clipboard.field_invalid",
      'MOL paste refused: V2000 header: counts line field "fff" has invalid value "x"; it must be an integer.'],
    ["  2  1  0  0  0  0  0  0  0  0999 V2001", "clipboard.not_molfile", "Clipboard text is not a supported V2000 or V3000 molfile."]
  ])("refuses %j", (line, code, message) => {
    const issue = refusedWith(withCounts(line));
    expect(issue.code).toBe(code);
    expect(issue.message).toBe(message);
  });

  it("warns for fff and the reaction fields", () => {
    const graph = graphOf(withCounts(counts(2, 1, { fff: 1, xxx: 1, rrr: 2, ppp: 3, iii: 4 })));
    expect(graph.warnings).toEqual([
      { code: "clipboard.obsolete_field_nonzero", message: "V2000 header: counts line field fff=1 is obsolete; it is not kept in the editable molecule." },
      ...[["xxx", 1], ["rrr", 2], ["ppp", 3], ["iii", 4]].map(([name, value]) => ({
        code: "clipboard.reaction_field_not_kept",
        message: `V2000 counts line field ${name}=${value} is not kept in the editable molecule; reaction-specific atom/count semantics are not imported.`
      }))
    ]);
  });

  it.each(["  2  1", "  2  1  0 V2000", "  2  1  0  0  0  0  0  0  0  0  0 V2000", "  2  1  0  0  0  0  0  0  0  0999 V2000"])(
    "reads the counts line %j without warnings",
    (line) => {
      expect(graphOf(withCounts(line)).warnings).toEqual([]);
    }
  );

  it("refuses the token counts line '2 1 0 0 0 0 V2000', naming line 4", () => {
    expectNotFixed(refusedWith(withCounts("2 1 0 0 0 0 V2000")), 4);
  });
});

describe("the chiral flag (owner answer, 2026-12-09: warn)", () => {
  const CHIRAL_TEXT = "Chiral flag 0 marks this molfile's stereo as relative (racemic); its wedges and hashes are shown as drawn.";
  const table = (ccc: number, bonds: string[]) =>
    mol([counts(4, bonds.length, { ccc }), atom(0, 0, "C"), atom(1.5, 0, "O"), atom(0, 1.5, "N"), atom(-1.5, 0, "F"), ...bonds, "M  END"]);
  const chiralWarnings = (graph: ParsedMolfileGraph) => graph.warnings.filter((warning) => warning.code === "clipboard.chiral_flag_relative");

  it("warns once for ccc 0 with one wedge, keeping the structure ccc 1 gives", () => {
    const relative = graphOf(table(0, [bond(1, 2, 1, 1)]));
    const absolute = graphOf(table(1, [bond(1, 2, 1, 1)]));
    expect(chiralWarnings(relative)).toEqual([{ code: "clipboard.chiral_flag_relative", message: CHIRAL_TEXT }]);
    expect(relative.warnings).toHaveLength(1);
    expect(relative.atoms).toEqual(absolute.atoms);
    expect(relative.bonds).toEqual(absolute.bonds);
    expect(relative.bonds[0]!.bondStyle).toBe("wedge");
    expect(absolute.warnings).toEqual([]);
  });

  it("warns for ccc 0 with a hash, and once for a wedge and a hash", () => {
    expect(graphOf(table(0, [bond(1, 2, 1, 6)])).warnings).toEqual([{ code: "clipboard.chiral_flag_relative", message: CHIRAL_TEXT }]);
    expect(graphOf(table(0, [bond(1, 2, 1, 1), bond(1, 3, 1, 6)])).warnings).toEqual([{ code: "clipboard.chiral_flag_relative", message: CHIRAL_TEXT }]);
  });

  it("is quiet for ccc 0 with no wedge or hash, and with only a wavy bond", () => {
    expect(graphOf(table(0, [bond(1, 2)])).warnings).toEqual([]);
    expect(graphOf(table(0, [bond(1, 2, 1, 4)])).warnings).toEqual([]);
  });
});

describe("the property hook", () => {
  const lines = mol([counts(3, 1), atom(0, 0, "H", { valence: 15 }), atom(1.5, 0, "N", { charge: 3 }), atom(3, 0, "C"), "  2  3  9  0",
    "M  CHG  1   1   1", "M  END"]).split("\n");

  it("reaches the hook with the first property line and the terminator", () => {
    const blocks: V2000PropertyBlock[] = [];
    const hook: V2000PropertyReader = (_lines, block) => {
      blocks.push(block);
      return { values: emptyV2000PropertyValues(), warnings: [], frame: {} };
    };
    record(readV2000Table(lines, { hasDepth: () => false, readProperties: hook }));
    expect(blocks).toEqual([{ start: 8, end: 9, atoms: 3, bonds: 1 }]);
  });

  it("refuses with the hook's issue, framed", () => {
    const issue = refusal(readV2000Table(lines, {
      hasDepth: () => false,
      readProperties: () => ({ issue: { code: "test.hook", prefix: "", detail: "hook", message: "hook", desktop: "hook" } })
    }));
    expect(issue.code).toBe("test.hook");
    expect(issue.frame?.header).toBe(true);
  });

  it("applies hook charges and supersession before stated hydrogens", () => {
    const values = { ...emptyV2000PropertyValues(), charges: new Map([[1, 1]]), chargeLines: true, aliases: [{ atom: 2, text: "Nx" }] };
    const result = record(readV2000Table(lines, {
      hasDepth: () => false,
      readProperties: () => ({ values, warnings: [{ code: "test.property", message: "p" }], frame: { maps: true } })
    }));
    const [hydrogen, nitrogen] = result.graph.atoms;
    expect(hydrogen!.hydrogenCount).toBe(0);
    expect(hydrogen).toMatchObject({ element: "H", formalCharge: 1, hydrogenCount: 0 });
    expect(nitrogen!.formalCharge).toBe(0);
    expect(result.graph.warnings.map((warning) => warning.code)).toEqual([
      "clipboard.v2000_coordination_bond",
      "test.property",
      "clipboard.charge_code_superseded"
    ]);
    expect(result.graph.warnings[2]!.message).toBe("Atom 2 (N) has atom-block charge code 3 (+1), but an M  CHG line supersedes " +
      "the atom block's charge codes (as RDKit reads it), so it was read as charge 0.");
    expect(result.metadata.aliases).toEqual([{ atom: 2, text: "Nx" }]);
    expect(result.frame.maps).toBe(true);
  });

  it("applies hook radicals, isotopes and R-groups, and the radical supersession text, before stated hydrogens", () => {
    const text = mol([counts(3, 2), atom(0, 0, "C", { mass: 2, valence: 4 }), atom(1.5, 0, "C", { charge: 4 }), atom(3, 0, "C", { valence: 4 }),
      bond(1, 2), bond(2, 3), "M  ISO  1   1  13", "M  END"]).split("\n");
    const values = {
      ...emptyV2000PropertyValues(),
      isotopes: new Map([[1, 13]]),
      radicals: new Map([[3, 2]]),
      radicalLines: true,
      rGroups: [{ atom: 1, values: [1, 2] }]
    };
    const result = record(readV2000Table(text, { hasDepth: () => false, readProperties: () => ({ values, warnings: [], frame: {} }) }));
    const [first, second, third] = result.graph.atoms;
    expect(first).toMatchObject({ element: "C", isotope: 13, hydrogenCount: 3 });
    expect(second!.markRadicals).toBeUndefined();
    expect(third).toMatchObject({ element: "C", markRadicals: 1, hydrogenCount: 3 });
    expect(result.graph.warnings).toEqual([{
      code: "clipboard.radical_code_superseded",
      message: "Atom 2 (C) has atom-block charge code 4 (radical), but an M  RAD line supersedes the atom block's charge and radical codes " +
        "(as RDKit reads it), so it was read as an ordinary atom."
    }]);
    expect(result.metadata.rGroups).toEqual([{ atom: 1, values: [1, 2] }]);
  });
});

describe("parity with the release reader for valid tables without property lines", () => {
  const rich = mol([
    counts(11, 10, { ccc: 1 }),
    atom(0, 0, "C", { valence: 4 }),
    atom(1.5, 0, "C", { charge: 3 }),
    atom(3, 0, "N", { charge: 2 }),
    atom(4.5, 0, "O", { charge: 5 }),
    atom(6, 0, "C", { charge: 4 }),
    atom(7.5, 0, "Cl", { mass: 2 }),
    atom(9, 0, "Fe", { charge: 1 }),
    atom(0, 1.5, "C", { valence: 3, charge: 6 }),
    atom(1.5, 1.5, "S", { valence: 15, charge: 7 }),
    atom(3, 1.5, "H", { mass: 1 }),
    atom(4.5, 1.5, "Tc", { mass: -1 }),
    bond(1, 2, 1, 1),
    bond(2, 3, 2, 3),
    bond(3, 4, 3),
    bond(4, 5, 4),
    bond(5, 6, 1, 6),
    bond(6, 7, 9),
    bond(1, 8, 1, 4),
    bond(2, 9),
    bond(9, 10, 1),
    bond(10, 11, 2),
    "M  END"
  ]);

  const fixtures: [string, string][] = [
    ["methanol", mol(METHANOL_ROWS)],
    ["types 1-4 and 9, stereo 0/1/3/4/6, charge codes, mass differences and valences", rich],
    ["a headerless table", [counts(2, 1), atom(0, 0, "C"), atom(1, 0, "O"), bond(1, 2), "M  END"].join("\n")],
    ["a 100-atom ring", mol(["100100  0  0  0  0  0  0  0  0999 V2000", ...ring(100).atoms, ...ring(100).bonds, "M  END"])]
  ];

  it.each(fixtures)("reads %s as parseMolfileGraph does", (_name, text) => {
    expect(readOutsideMolfileGraph(text)).toEqual(parseMolfileGraph(text));
  });

  it("refuses the loose atoms the release reader reads under a short tagged counts line, naming line 1", () => {
    const text = ["  3  0  0  0  0  0  0  0  0999 V2000", "0 0 0 C 0 3 0", "1 0 0 O 0 0 0", "2 0 0 N 0 0 0 0 0 3", "M  END"].join("\n");
    expect(parseMolfileGraph(text).atoms).toHaveLength(3);
    expectNotFixed(refusedWith(text), 1);
  });

  it("refuses the short headerless counts line the release reader reads, naming line 1", () => {
    const text = ["  2  1", atom(0, 0, "C"), atom(1, 0, "O"), bond(1, 2), "M  END"].join("\n");
    expect(parseMolfileGraph(text).atoms).toHaveLength(2);
    expectNotFixed(refusedWith(text), 1);
  });

  it("reads depth as parseMolfileGraph does", () => {
    const text = mol([counts(2, 1), atom(0, 0, "C", { z: 1.25 }), atom(1, 0, "O", { z: -0.5 }), bond(1, 2), "M  END"]);
    expect(readOutsideMolfileGraph(text, { includeZ: true })).toEqual(parseMolfileGraph(text, { includeZ: true }));
  });

  it("throws refusals as OutsideReaderError", () => {
    expect(() => readOutsideMolfileGraph(mol([counts(1, 0), atom(0, 0, "Q"), "M  END"]))).toThrow(OutsideReaderError);
  });
});

describe("review round 1 regressions", () => {
  it("never skips a headerless first table for a tagged table at line 4", () => {
    // Line 1 starts a headerless table that is not in the standard layout: refused, never a title.
    expectNotFixed(refusedWith(["  1  0", atom(0, 0, "C"), "M END", counts(1, 0), atom(0, 0, "O"), "M  END"].join("\n")), 1);
  });

  it("reads a fixed bond slot by its columns even when an endpoint is 0", () => {
    const issue = refusedWith(mol([counts(100, 1), ...ring(100).atoms, "  0100  1  1", "M  END"]));
    expect(issue.code).toBe("clipboard.bond_endpoint_low");
    expect(issue.message).toBe("V2000 bond 1 refers to atom 0, but atom numbers start at 1.");
  });

  describe("counts-line fields by the reading's columns", () => {
    const methanol = (line: string) => mol([line, atom(0, 0, "C"), atom(1.5, 0, "O"), bond(1, 2), "M  END"]);

    it("reads a short '999' in columns 7-9 as lll", () => {
      const issue = refusedWith(mol(["  2  0999 V2000", atom(0, 0, "C"), atom(1.5, 0, "O"), "M  END"]));
      expect(issue.code).toBe("clipboard.count_entries");
      expect(issue.message).toBe("V2000 header: counts line field lll declares 999 entries but contains 0; the counts must agree.");
    });

    it("reads a short '999' in columns 13-15 as ccc", () => {
      const issue = refusedWith(methanol("  2  1  0  0999 V2000"));
      expect(issue.code).toBe("clipboard.field_invalid");
      expect(issue.message).toBe('MOL paste refused: V2000 header: counts line field "ccc" has invalid value "999"; it must be 0 or 1.');
    });

    it("reads a short '999' in columns 10-12 as fff", () => {
      expect(graphOf(methanol("  2  1  0999 V2000")).warnings).toEqual([{
        code: "clipboard.obsolete_field_nonzero",
        message: "V2000 header: counts line field fff=999 is obsolete; it is not kept in the editable molecule."
      }]);
    });

    it("never shifts a later column into an earlier field", () => {
      // lll is blank, so a token reading would take the left-aligned 1 as lll and refuse.
      const line = "  2  1" + "   " + "1  " + "  0".repeat(6) + "999 V2000";
      expect(graphOf(methanol(line)).warnings).toEqual([{
        code: "clipboard.obsolete_field_nonzero",
        message: "V2000 header: counts line field fff=1 is obsolete; it is not kept in the editable molecule."
      }]);
    });
  });

  describe("tables cut short in the declared bond span", () => {
    it("keeps a tagged headerless 2/2 counts line whose one bond stands at line 4", () => {
      const text = [counts(2, 2), atom(0, 0, "C"), atom(1.5, 0, "O"), bond(1, 2), "M  END"].join("\n");
      const flat = refusedWith(text);
      expect(flat.code).toBe("clipboard.count_mismatch");
      expect(flat.line).toBe(1);
      expect(flat.message).toBe("The V2000 counts line declares 2 atoms and 2 bonds, but the paste produced 2 atoms and 1 bond.");
      expect(refusedWith(text, true).message).toBe(
        "The V2000 counts line declares 2 atoms and 2 bonds, but the connection table contains 2 atoms and 1 bond."
      );
    });

    it("gives a blank line inside the declared bond span the count mismatch", () => {
      const text = mol([counts(3, 2), atom(0, 0, "C"), atom(1.5, 0, "O"), atom(3, 0, "N"), bond(1, 2), "", bond(2, 3), "M  END"]);
      const flat = refusedWith(text);
      expect(flat.code).toBe("clipboard.count_mismatch");
      expect(flat.message).toBe("The V2000 counts line declares 3 atoms and 2 bonds, but the paste produced 3 atoms and 1 bond.");
      expect(refusedWith(text, true).message).toBe(
        "The V2000 counts line declares 3 atoms and 2 bonds, but the connection table contains 3 atoms and 1 bond."
      );
    });
  });

  it("refuses a tab-separated row with an overflowing x coordinate, naming line 5", () => {
    expectNotFixed(refusedWith(mol([counts(1, 0), "1" + "0".repeat(400) + "\t0\tC", "M  END"])), 5);
  });

  it("refuses a loose row with an overflowing y coordinate by its x column", () => {
    const issue = refusedWith(mol([counts(1, 0), "0 1" + "0".repeat(400) + " C", "M  END"]));
    expect(issue.code).toBe("clipboard.atom_coordinate_invalid");
    expect(issue.message).toBe("V2000 atom 1 has invalid coordinates.");
  });

  it("refuses a loose row with a long atom-map number by its x column", () => {
    const issue = refusedWith(mol([counts(1, 0), "0 0 0 C" + " 0".repeat(9) + " 9007199254740993", "M  END"]));
    expect(issue.code).toBe("clipboard.atom_coordinate_invalid");
    expect(issue.message).toBe("V2000 atom 1 has invalid coordinates.");
  });

  it("refuses an undeclared fixed bond row that ends in V2000", () => {
    const issue = refusedWith(mol([counts(2, 0), atom(0, 0, "C"), atom(1.5, 0, "O"), "  1  2  1 V2000", "M  END"]));
    expect(issue.code).toBe("clipboard.v2000_undeclared_bond");
    expect(issue.message).toBe(`V2000 counts line (line 4, "${counts(2, 0)}") declares 2 atoms and 0 bonds, ` +
      "but an undeclared bond record follows them (line 7); refusing to drop it.");
  });

  it("refuses a token-layout row that ends in V2000 after the declared rows as an unknown record", () => {
    const issue = refusedWith(mol([counts(2, 0), atom(0, 0, "C"), atom(1.5, 0, "O"), "1 2 1 V2000", "M  END"]));
    expect(issue.code).toBe("clipboard.record_unknown");
    expect(issue.message).toBe('MOL paste refused: line 7 ("1 2 1 V2000") is not a listed V2000 record; the paste was refused rather than dropping it.');
  });
});

describe("review round 2 regressions", () => {
  const two = (row: string) => mol([counts(2, 1), atom(0, 0, "C"), atom(1.5, 0, "O"), row, "M  END"]);

  describe("a bond slot's layout comes from its shape", () => {
    it("refuses a fixed slot whose first column is blank, never reading it by tokens", () => {
      const issue = refusedWith(two("     1  2  1"));
      expect(issue.code).toBe("clipboard.bond_references_invalid");
      expect(issue.message).toBe("V2000 bond 1 has invalid atom references.");
      expect(issue.bond).toBe(1);
    });

    it("refuses '    99  1' by its blank first column", () => {
      const issue = refusedWith(mol([counts(100, 1), ...ring(100).atoms, "    99  1  0  0  0  0", "M  END"]));
      expect(issue.code).toBe("clipboard.bond_references_invalid");
      expect(issue.message).toBe("V2000 bond 1 has invalid atom references.");
    });

    it("refuses a loose slot '1 2 1 0 0 0' by its columns", () => {
      const issue = refusedWith(two("1 2 1 0 0 0"));
      expect(issue.code).toBe("clipboard.bond_references_invalid");
      expect(issue.line).toBe(7);
    });

    it("refuses a tab-separated slot, naming line 7", () => {
      expectNotFixed(refusedWith(two("  1\t  2  1")), 7);
    });

    it("refuses a slot with a blank type column, never reading order 0", () => {
      const issue = refusedWith(two("  1  2"));
      expect(issue.code).toBe("clipboard.bond_order_invalid");
      expect(issue.message).toBe('MOL paste refused: V2000 bond 1 has an invalid bond order "".');
    });
  });

  describe("an atom row's layout comes from its shape", () => {
    it("refuses a fixed row with a blank x column, never shifting y and z into x and y", () => {
      const row = " ".repeat(10) + atom(0, 1.5, "C").slice(10);
      const issue = refusedWith(mol([counts(1, 0), row, "M  END"]));
      expect(issue.code).toBe("clipboard.atom_coordinate_invalid");
      expect(issue.message).toBe("V2000 atom 1 has invalid coordinates.");
    });

    it("refuses a left-aligned fixed row with a blank y column", () => {
      const row = "1.5".padEnd(20) + "0.0".padEnd(10) + " C   0  0  0  0  0  0  0  0  0  0  0  0";
      const issue = refusedWith(mol([counts(1, 0), row, "M  END"]));
      expect(issue.code).toBe("clipboard.atom_coordinate_invalid");
      expect(issue.message).toBe("V2000 atom 1 has invalid coordinates.");
    });

    it("refuses a long loose row by its x column", () => {
      const issue = refusedWith(mol([counts(1, 0), "1.5000 2.5000 0.0000 N" + " 0".repeat(12), "M  END"]));
      expect(issue.code).toBe("clipboard.atom_coordinate_invalid");
      expect(issue.line).toBe(5);
    });
  });

  describe("the first table is established before the terminator bound", () => {
    it("reads a headered table whose comment line is 'M END'", () => {
      const graph = graphOf(["methanol", "  Other", "M END", ...METHANOL_ROWS].join("\n"));
      expect(graph.atoms.map((entry) => entry.element)).toEqual(["C", "O"]);
      expect(graph.bonds).toHaveLength(1);
      expect(graph.warnings).toEqual([]);
    });

    it("refuses an untagged headerless '  2  2' counts line whose one bond stands at line 4, naming line 1", () => {
      const text = ["  2  2", atom(0, 0, "C"), atom(1.5, 0, "O"), bond(1, 2), "M  END"].join("\n");
      expectNotFixed(refusedWith(text), 1);
      expectNotFixed(refusedWith(text, true), 1);
    });
  });

  describe("the legacy '999' counts layout", () => {
    const iiiWarning = {
      code: "clipboard.reaction_field_not_kept",
      message: "V2000 counts line field iii=999 is not kept in the editable molecule; reaction-specific atom/count semantics are not imported."
    };

    it.each(["  2  1  0  0  0  0  0  0  0999", "  2  1  0  0  0  0  0  0  0999 V2000"])(
      "reads a headered %j with iii=999",
      (line) => {
        expect(graphOf(mol([line, atom(0, 0, "C"), atom(1.5, 0, "O"), bond(1, 2), "M  END"])).warnings).toEqual([iiiWarning]);
      }
    );

    it.each(["  2  1  0  0  0  0  0  0  0999", "  2  1  0  0  0  0  0  1  0999 V2000"])(
      "refuses the headerless short line %j, naming line 1",
      (line) => {
        expectNotFixed(refusedWith([line, atom(0, 0, "C"), atom(1.5, 0, "O"), bond(1, 2), "M  END"].join("\n")), 1);
      }
    );
  });

  it("refuses the formerly kept headerless tagged '999' line, naming line 1", () => {
    const text = ["  2  1  0  0  0  0  0  0  0999 V2000", atom(0, 0, "C"), atom(1.5, 0, "O"), bond(1, 2), "M  END"].join("\n");
    expectNotFixed(refusedWith(text), 1);
  });

  it("gives the count mismatch for an atom-shaped row after a blank in the declared bond span", () => {
    const text = mol([counts(3, 3), atom(0, 0, "C"), atom(1.5, 0, "O"), atom(3, 0, "N"), bond(1, 2), "", "1 3 1 bad", "M  END"]);
    const flat = refusedWith(text);
    expect(flat.code).toBe("clipboard.count_mismatch");
    expect(flat.message).toBe("The V2000 counts line declares 3 atoms and 3 bonds, but the paste produced 3 atoms and 1 bond.");
    const depth = refusedWith(text, true);
    expect(depth.code).toBe("clipboard.count_mismatch");
    expect(depth.message).toBe("The V2000 counts line declares 3 atoms and 3 bonds, but the connection table contains 3 atoms and 1 bond.");
  });

  it("refuses the token counts line '100 100 V2000' before a tagged last slot, naming line 4", () => {
    const macrocycle = ring(100);
    expectNotFixed(refusedWith(mol(["100 100 V2000", ...macrocycle.atoms, ...macrocycle.bonds.slice(0, 99), "1 3 1 V2000", "M  END"])), 4);
  });

  it("reads a tagged last slot by its columns under fixed counts", () => {
    const macrocycle = ring(100);
    const issue = refusedWith(mol(["100100 V2000", ...macrocycle.atoms, ...macrocycle.bonds.slice(0, 99), "1 3 1 V2000", "M  END"]));
    expect(issue.code).toBe("clipboard.bond_references_invalid");
    expect(issue.bond).toBe(100);
    expect(issue.line).toBe(204);
  });

  it("derives a stated-zero hydrogen's count after the hook's radical", () => {
    const text = mol([counts(1, 0), atom(0, 0, "H", { valence: 15 }), "M  RAD  1   1   2", "M  END"]).split("\n");
    const values = { ...emptyV2000PropertyValues(), radicals: new Map([[1, 2]]), radicalLines: true };
    const result = record(readV2000Table(text, { hasDepth: () => false, readProperties: () => ({ values, warnings: [], frame: {} }) }));
    expect(result.graph.atoms[0]).toMatchObject({ element: "H", formalCharge: 0, markRadicals: 1, hydrogenCount: 0 });
  });
});

describe("review round 3 regressions (fixed columns only, owner ruling for 1.2.5)", () => {
  it("refuses '  1  21 2' in a 21-atom table as an invalid bond order, never a 1-21 double bond", () => {
    const issue = refusedWith(mol([counts(21, 1), ...ring(21).atoms, "  1  21 2", "M  END"]));
    expect(issue.code).toBe("clipboard.bond_order_invalid");
    expect(issue.message).toBe('MOL paste refused: V2000 bond 1 has an invalid bond order "1 2".');
    expect(issue.line).toBe(26);
    expect(issue.bond).toBe(1);
  });

  it("refuses a fixed atom row with '0 C' in the z column and a blank symbol column, never reading carbon", () => {
    const row = "    0.0000    1.5000" + "0 C".padStart(10) + "    " + "  0".repeat(12).slice(1);
    expect(row.length).toBe(69);
    const issue = refusedWith(mol([counts(1, 0), row, "M  END"]));
    expect(issue.code).toBe("clipboard.atom_coordinate_invalid");
    expect(issue.message).toBe("V2000 atom 1 has invalid coordinates.");
    expect(issue.line).toBe(5);
  });

  it.each(["1 2", "  1  2"])("keeps the valid counts line on line 4 after a %j title and an 'M END' comment line", (title) => {
    const lines = [title, "  Other", "M END", ...METHANOL_ROWS];
    expect(locateOutsideV2000Counts(lines)).toMatchObject({ index: 3, atoms: 2, bonds: 1, header: true });
    const graph = graphOf(lines.join("\n"));
    expect(graph.atoms.map((entry) => entry.element)).toEqual(["C", "O"]);
    expect(graph.bonds).toHaveLength(1);
  });

  it("refuses '   101  1  1' in a 101-atom table: its first fixed column is blank", () => {
    const issue = refusedWith(mol([counts(101, 1), ...ring(101).atoms, "   101  1  1", "M  END"]));
    expect(issue.code).toBe("clipboard.bond_references_invalid");
    expect(issue.message).toBe("V2000 bond 1 has invalid atom references.");
    expect(issue.line).toBe(106);
  });
});

describe("review round 4 regressions (counts line at a fixed place, owner ruling for 1.2.5)", () => {
  it("refuses the token counts line '100 100 V2000' with 100 atoms and 10 bonds, naming line 4", () => {
    const macrocycle = ring(100);
    expectNotFixed(refusedWith(mol(["100 100 V2000", ...macrocycle.atoms, ...macrocycle.bonds.slice(0, 10), "M  END"])), 4);
  });

  it("refuses a malformed first table naming line 2, never importing the valid table after it", () => {
    const issue = refusedWith([counts(1, 0), "0 0 0 C 0 0 0", "M  END", ...METHANOL_ROWS].join("\n"));
    expect(issue.code).toBe("clipboard.atom_coordinate_invalid");
    expect(issue.message).toBe("V2000 atom 1 has invalid coordinates.");
    expect(issue.line).toBe(2);
  });

  it("refuses an untagged token counts line '1 0' on line 4 as not fixed-column, naming line 4", () => {
    expectNotFixed(refusedWith(mol(["1 0", atom(0, 0, "C"), "M  END"])), 4);
  });

  it("refuses a tagged last slot '  1  3  1 V2000' under fixed counts by its stereo column", () => {
    const macrocycle = ring(100);
    const issue = refusedWith(mol(["100100 V2000", ...macrocycle.atoms, ...macrocycle.bonds.slice(0, 99), "  1  3  1 V2000", "M  END"]));
    expect(issue.code).toBe("clipboard.field_invalid");
    expect(issue.message).toBe('MOL paste refused: V2000 bond block: bond 100 field "stereo" has invalid value "V2"; it must be an integer.');
    expect(issue.bond).toBe(100);
    expect(issue.line).toBe(204);
  });

  it("takes line 1 only when it is a standard tagged counts line, else line 4, never another line", () => {
    expect(locateOutsideV2000Counts([counts(1, 0), atom(0, 0, "C"), "M  END"])).toMatchObject({ index: 0, header: false });
    expect(locateOutsideV2000Counts(mol(METHANOL_ROWS).split("\n"))).toMatchObject({ index: 3, header: true });
    // A leading blank line moves the counts line off line 4, whose blank comment line is no counts
    // line: refused as missing, never searched for.
    const blank = refusedWith(["", ...mol(METHANOL_ROWS).split("\n")].join("\n"));
    expect(blank.code).toBe("clipboard.v2000_counts_missing");
    expect(blank.message).toBe("V2000 molfile is missing its atom/bond counts line.");
    expect(blank.line).toBe(4);
    // A headerless table must start with the standard tagged counts line.
    expectNotFixed(refusedWith(["  1  0  0  0  0  0  0  0  0  0999  V2000", atom(0, 0, "C"), "M  END"].join("\n")), 1);
  });
});

describe("review round 5 regressions (counts line at a fixed place, owner ruling for 1.2.5)", () => {
  it("reads the methanol table under the title '123 V2000': a non-standard line 1 is a title", () => {
    const lines = ["123 V2000", "  ChemDraft         2D", "", ...METHANOL_ROWS];
    expect(locateOutsideV2000Counts(lines)).toMatchObject({ index: 3, atoms: 2, bonds: 1, header: true });
    const graph = graphOf(lines.join("\n"));
    expect(graph.atoms.map((entry) => entry.element)).toEqual(["C", "O"]);
    expect(graph.bonds).toHaveLength(1);
  });

  it("refuses the malformed atom on line 2 before a second table that starts without the first one's M  END", () => {
    const issue = refusedWith([counts(1, 0), "0 0 0 C 0 0 0", ...METHANOL_ROWS].join("\n"));
    expect(issue.code).toBe("clipboard.atom_coordinate_invalid");
    expect(issue.message).toBe("V2000 atom 1 has invalid coordinates.");
    expect(issue.line).toBe(2);
  });

  it("refuses an M  END on line 4 as a missing counts line, naming line 4", () => {
    const issue = refusedWith(["title", "  ChemDraft", "", "M  END"].join("\n"));
    expect(issue.code).toBe("clipboard.v2000_counts_missing");
    expect(issue.message).toBe("V2000 molfile is missing its atom/bond counts line.");
    expect(issue.line).toBe(4);
  });
});
