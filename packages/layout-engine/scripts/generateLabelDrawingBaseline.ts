// The corpus of stored label text × stored formal charge × layout behind `src/labelDrawingBaseline.test.ts`, and the writer
// of its fixture (`src/fixtures/labelDrawingBaseline.json`).
//
// The fixture is the drawing of commit b2998efcc, from before typed group labels were read as their groups. It is NOT
// regenerated from the code under test: that would accept every change it exists to catch. To rebuild it (a label added to
// the corpus), copy this file into a checkout of b2998efcc and run it there with `tsx`, then copy the JSON back. It uses
// only what that commit already exports.
import { realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ChemDraftSyntheticStylePreset, stylePresetToObjectStyle, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { nativeLabelUnits, planMoleculeAtomLabels } from "../src/index";

export const BASELINE_COMMIT = "b2998efcc";

/** Every stored label text of the corpus. */
export const BASELINE_LABELS: readonly string[] = [...new Set([
  // Rows that exercise how a label's charge is split, and their neighbours.
  "NH3+", "OH2+", "Zn2+", "NMe3+", "NMe3\u207A", "O-", "CO2-", "SO42-", "Ac+", "Ac3+", "13CH3", "15NH2",
  "HO2-", "HN2+", "R1+", "H3N2+", "O2-", "Ac2+", "Zn\u00B2\u207A", "[Fe(CN)6]3-", "Zn+2", "OMe\u207B",
  "TBS-1", "PEG-2", "R-1", "t-Bu", "\u03BC\u2086\u207B", "H3N01+", "H3C01+", "H2O01-", "H2N2+", "CONH2+", "CONMe2+",
  // Counts that could be read as a charge's number: pseudohalides, polyhalides, numbered R labels, and what they resemble.
  "N3-", "N3+", "N3", "I3-", "I3+", "I3", "Br3-", "Br3+", "Cl3-", "I5-", "R1", "R2", "R2+", "R2-", "R12+", "R2\u207A",
  "N3\u207B", "I3\u207B", "O3-", "B2-", "C2-", "S2-", "Cu2+", "Ca2+", "Fe3+", "M2+", "Ln3+",
  // Hydrides.
  "NH+", "NH-", "NH2+", "NH2-", "NH4+", "NH12+", "NH22+", "NH22-", "CH22-", "CH22+", "PH32+", "PH32-", "CH3+", "CH3-", "CH2-",
  "OH-", "OH+", "H3O+", "H3N+", "SH-", "NH3\u207A", "NH4\u207A", "OH\u207B", "OH\u2212", "NH22\u207A", "CH22\u207B",
  // Superscript and ASCII charges.
  "Zn2\u207A", "Zn\u00B2+", "Zn\u207A\u00B2", "Zn+", "Zn-", "Zn++", "Fe+3", "Fe\u207A\u00B3", "Cl-", "Na+", "O2\u207B",
  "SO4\u00B2\u207B", "SO4\u00B2-", "SO42\u207B", "SO4-", "SO3-", "PO43-", "NO3-", "NO2-", "ClO4-", "BF4-", "PF6-",
  "N(CH3)3+", "NMe2", "NMe2-", "NMe2+", "NMe3\u2212", "CN-", "SCN-",
  // Typed groups, with and without signs.
  "Ac", "Pr", "Ts", "Me", "OMe", "Ph", "Boc", "CO2H", "CO2Me", "CONH2", "CONMe2", "Ac-", "Pr+", "Ts-", "Ts+", "Me+",
  "Me-", "OMe-", "Ph+", "Ph-", "CO2Me-", "Boc+",
  // Mass numbers and stand-ins.
  "Zn", "D+", "T-", "13C+", "2H+", "13CH3-", "15NH2+", "Xx2+"
])];

export const BASELINE_CHARGES: readonly number[] = [-3, -2, -1, 0, 1, 2, 3];

/** One bond from the left, one from the right, two opposed, two at a chain's angle, and a group drawn by its two ends. */
export const BASELINE_LAYOUTS = ["one-left", "one-right", "opposed", "chain", "ends", "ends-turned"] as const;
export type BaselineLayout = typeof BASELINE_LAYOUTS[number];

export type BaselineEnds = NonNullable<MoleculeAtom["labelEnds"]>;

/** What one label draws in each layout it has, as `drawBaselineLabel` writes it. */
export interface BaselineEntry {
  label: string;
  charge: number;
  /** The `labelEnds` record the "ends" layouts were drawn with; absent where the text cannot be split into two ends. */
  ends?: BaselineEnds;
  drawn: Partial<Record<BaselineLayout, string>>;
}

const style = stylePresetToObjectStyle(ChemDraftSyntheticStylePreset);

/** The record a label's ends are saved in: what stands before its charge, halved between bonded atoms "c" and "d". */
export function baselineEnds(label: string): BaselineEnds | undefined {
  // The record's own split (a count before a plain sign belongs to the charge), written out so it cannot move.
  const two = /^(.*?)(\d[+-])$/.exec(label);
  const body = two?.[1] && !two[1].endsWith("H") ? two[1] : /^(.+)[+-]$/.exec(label)?.[1] ?? label;
  const units = nativeLabelUnits(body);
  if (!units || units.length < 2) return undefined;
  const middle = Math.floor(units.length / 2);
  return [{ text: units.slice(0, middle).join(""), atomId: "c" }, { text: units.slice(middle).join(""), atomId: "d" }];
}

function molecule(label: string, formalCharge: number, layout: BaselineLayout, ends: BaselineEnds | undefined): MoleculeObject {
  const x = 300, y = 300, length = 22;
  // Where the carbons "c" and "d" stand, as offsets from the label's atom.
  const places: Record<BaselineLayout, readonly (readonly [number, number])[]> = {
    "one-left": [[-length, 0]], "one-right": [[length, 0]], opposed: [[-length, 0], [length, 0]],
    chain: [[-19, 11], [19, 11]], ends: [[-19, 11], [19, 11]], "ends-turned": [[19, 11], [-19, 11]]
  };
  const carbons = places[layout].map(([dx, dy], index) =>
    ({ id: index ? "d" : "c", element: "C", x: x + dx, y: y + dy, formalCharge: 0 }));
  const atom: MoleculeAtom = { id: "g", element: label, x, y, formalCharge, labelLiteral: true,
    ...(layout.startsWith("ends") ? { labelEnds: ends } : {}) };
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 600, height: 600, rotation: 0, style, structureFormat: "smiles",
    structure: "", superatoms: [], rGroups: [], atoms: [atom, ...carbons],
    bonds: carbons.map((carbon) => ({ id: `g-${carbon.id}`, fromAtomId: "g", toAtomId: carbon.id, order: "single" as const }))
  };
}

/**
 * The label's drawn text runs ("_" after a subscript, "^" after a superscript), then "|" and the number of charge signs
 * drawn: every "+" and raised "-", and every superscript sign or minus sign character left among the letters ("⁺").
 */
export function drawBaselineLabel(label: string, formalCharge: number, layout: BaselineLayout, ends?: BaselineEnds): string {
  const plan = planMoleculeAtomLabels(molecule(label, formalCharge, layout, ends)).find((candidate) => candidate.atom.id === "g");
  if (!plan) return "not drawn";
  const runs = plan.layout.runs;
  const marks = { normal: "", subscript: "_", superscript: "^" };
  // A hyphen on the line is part of a name ("t-Bu").
  const signs = runs.reduce((count, run) =>
    count + (run.text.match(run.script === "superscript" ? /[+\-\u207A\u207B\u2212]/g : /[+\u207A\u207B\u2212]/g)?.length ?? 0), 0);
  return `${runs.map((run) => `${run.text}${marks[run.script]}`).join(" ")} |${signs}`;
}

/** The layouts a label has: the "ends" ones only where it has a record. */
export function baselineLayoutsFor(ends: BaselineEnds | undefined): BaselineLayout[] {
  return BASELINE_LAYOUTS.filter((layout) => ends !== undefined || !layout.startsWith("ends"));
}

function baselineEntries(): BaselineEntry[] {
  return BASELINE_LABELS.flatMap((label) => {
    const ends = baselineEnds(label);
    return BASELINE_CHARGES.map((charge) => ({ label, charge, ...(ends ? { ends } : {}), drawn: Object.fromEntries(
      baselineLayoutsFor(ends).map((layout) => [layout, drawBaselineLabel(label, charge, layout, ends)])) }));
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const lines = baselineEntries().map((entry) => JSON.stringify(entry));
  writeFileSync(new URL("../src/fixtures/labelDrawingBaseline.json", import.meta.url),
    `{"commit":${JSON.stringify(BASELINE_COMMIT)},"entries":[\n${lines.join(",\n")}\n]}\n`);
}
