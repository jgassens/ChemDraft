import { describe, expect, it } from "vitest";
import { detectOutsideMolfileFormat, readOutsideMolfileGraph, readOutsideMolText } from "./api";
import { OutsideReaderError } from "./issues";

const X = [
  "chlorine",
  "  ChemDraft         2D",
  "",
  "  0  0  0     0  0            999 V3000",
  "M  V30 BEGIN CTAB",
  "M  V30 COUNTS 1 0 0 0 0",
  "M  V30 BEGIN ATOM",
  "M  V30 1 Cl 0 0 0 0",
  "M  V30 END ATOM",
  "M  V30 END CTAB",
  "M  END"
];

const METHANOL = [
  "methanol",
  "  ChemDraft         2D",
  "",
  "  2  1  0  0  0  0  0  0  0  0999 V2000",
  "    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
  "    1.5000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0",
  "  1  2  1  0  0  0  0",
  "M  END"
];

const RXN = ["$RXN", "", "  ChemDraft", "", "  1  1", "$MOL", ...METHANOL, "$MOL", ...METHANOL].join("\n");
const PROSE = "just some prose\nabout molfiles\n";

function thrown(run: () => unknown): OutsideReaderError {
  try {
    run();
  } catch (error) {
    if (error instanceof OutsideReaderError) return error;
    throw error;
  }
  throw new Error("expected an OutsideReaderError");
}

describe("readOutsideMolfileGraph", () => {
  it("throws a framing refusal as an OutsideReaderError carrying the issue", () => {
    const text = [...X.slice(0, 5), "M  V30 COUNTS 2 -", "plain text", ...X.slice(6)].join("\n");
    const error = thrown(() => readOutsideMolfileGraph(text));
    expect(error.issue.code).toBe("clipboard.v3000_continuation");
    expect(error.message).toBe(error.issue.message);
    expect(error.message).toBe(
      'MOL paste refused: line 6 ends with "-", continuing a V3000 record, but the next line, line 7 ("plain text"), is not an M  V30 line.'
    );
  });

  it.each([
    ["prose", PROSE],
    ["RXN text", RXN],
    ["RXN text after blank lines and spaces", `\n\n   ${RXN}`],
    ["RXN text with CRLF", RXN.replace(/\n/g, "\r\n")]
  ])("refuses %s as not a molfile", (_name, text) => {
    for (const includeZ of [false, true]) {
      const error = thrown(() => readOutsideMolfileGraph(text, { includeZ }));
      expect(error.issue.code).toBe("clipboard.not_molfile");
      expect(error.message).toBe("Clipboard text is not a supported V2000 or V3000 molfile.");
    }
  });

  it("re-exports the read entry", () => {
    expect(readOutsideMolText(PROSE)).toMatchObject({ kind: "refusal", issue: { code: "clipboard.not_molfile" } });
  });
});

describe("detectOutsideMolfileFormat", () => {
  it("detects V3000 for the chlorine and the headerless V3000", () => {
    expect(detectOutsideMolfileFormat(X.join("\n"))).toBe("molfile-v3000");
    expect(detectOutsideMolfileFormat(["0 0", ...X.slice(4)].join("\n"))).toBe("molfile-v3000");
  });

  it("detects V2000 for a tagged methanol, also when its alias text reads M  V30 BEGIN CTAB", () => {
    expect(detectOutsideMolfileFormat(METHANOL.join("\n"))).toBe("molfile-v2000");
    const aliased = [...METHANOL.slice(0, 7), "A    1", "M  V30 BEGIN CTAB", "M  END"].join("\n");
    expect(detectOutsideMolfileFormat(aliased)).toBe("molfile-v2000");
  });

  it("gives undefined for prose and RXN text", () => {
    expect(detectOutsideMolfileFormat(PROSE)).toBeUndefined();
    expect(detectOutsideMolfileFormat(RXN)).toBeUndefined();
  });
});
