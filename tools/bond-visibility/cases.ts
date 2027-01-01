import {
  Acs1996StylePreset,
  ChemDraftSyntheticStylePreset,
  stylePresetToObjectStyle,
  type ChemDraftStylePreset,
  type DocumentObject,
  type ElectronMarkObject,
  type MoleculeAtom,
  type MoleculeBond,
  type MoleculeObject
} from "@chemdraft/chem-core";
import {
  electronMarkFrameOnPage,
  nativeChargeMarkSizePx,
  nativeChargePlacementPointForAtom,
  nativeRadicalPlacementPointForAtom
} from "@chemdraft/layout-engine";

export type StyleName = "acs" | "default";
export type BondKind = "single" | "double" | "triple" | "wedge" | "hash" | "dative";

/**
 * What a drawing must render for its name to be true, checked against the final page plan by the test
 * (`renderedFixture` in measure.ts). Label runs are written in run notation: normal text as is, a subscript
 * run as `_{2}`, a superscript run as `^{+}`.
 */
export interface FixtureExpectation {
  /** Every spelling atom "a" may render, one per reading direction ("NH_{2}" and "H_{2}N"). */
  readonly label: readonly string[];
  /** Every bond's drawn kind, by bond id. */
  readonly bonds: Readonly<Record<string, BondKind>>;
  /** The separate electron marks drawn on the page. */
  readonly marks: { readonly charge: number; readonly radical: number };
}

export interface DrawingCase {
  readonly id: string;
  readonly label: string;
  readonly molecule: MoleculeObject;
  readonly objects: readonly DocumentObject[];
  readonly expect: FixtureExpectation;
}

interface LabelSpec {
  readonly atom: Partial<MoleculeAtom> & Pick<MoleculeAtom, "element">;
  /** `FixtureExpectation.label`: every spelling the label may render. */
  readonly renders: readonly string[];
}

/*
 * Chosen rather than a full cross-product (386 drawings):
 * - NH2, NH3+, CONH2 and N(CH3)2: terminal single bonds at every 15 degrees, at ACS 14.4 pt
 *   and the default 16.5 pt. The other terminal labels (O-, OH, CO2-, NMe3+, 15NH2, 13CH3, Si(CH3)3, N, O, S)
 *   get the eight compass directions (every 45 degrees): NMe3+ at both lengths, the rest at the default.
 * - Double O and triple N: eight directions at both lengths. Wedges use NH2/N at four default-style
 *   directions; hash and dative each use only three directions, as requested.
 * - Two-bond and three-bond centres use three and two symmetric layouts respectively. An element atom (a hotkey or
 *   palette N or O) with two bonds derives its hydrogens, so a neutral N draws NH and a charged one NH2+; those two
 *   are the element-built two-bond centres. A label typed as "NH2" or "OH" (the text tool's `labelLiteral`) is drawn
 *   exactly as typed wherever it sits, between two bonds too, so those two are covered as typed labels as well
 *   ("NH2 typed", "OH typed"; the fixture assertion checks they render NH2 and OH). Plain N/O/S also appear in
 *   four-atom zigzag chains (120 degree angles) and six-membered rings at both lengths, every bond at the style's length.
 * - Separate charge signs and radical dots are placed by the app's own placement helpers, one mark per unit of
 *   charge and per radical electron, with the atom's charge state reconciled as the app does it (formalCharge
 *   includes the marks' share, `markCharge` and `markRadicals` record it), so no inline sign is drawn beside a
 *   floating one. The eight placed marks keep clear of their bond, so they measure the same with or without mark
 *   occlusion. Two more marks sit on their bond as a dragged mark can (`overBond`); checked by measuring every mark
 *   fixture again with `measureCases(..., { markOcclusion: false })`: only those two change (by more than 0.2 pt),
 *   and the test "dropping mark occlusion changes those bonds" asserts exactly that.
 * Element labels are built the way the app builds an element atom (a hotkey or palette N, O, S): no
 * `labelLiteral`, so the renderer derives and draws the hydrogens ("NH2" is element N with one bond). Group
 * labels (CONH2, N(CH3)2, CO2-, NMe3+, Si(CH3)3) and the bare N, O and S are built as the text tool stores
 * typed text, with `labelLiteral`, which draws exactly what was typed. The test asserts what each renders.
 * Every neighbour is code-built carbon; there are no files, copied templates or external depictions.
 */
const LABELS = {
  NH2: { atom: { element: "N" }, renders: ["NH_{2}", "H_{2}N"] },
  "NH3+": { atom: { element: "N", formalCharge: 1 }, renders: ["NH_{3}^{+}", "H_{3}N^{+}"] },
  "O-": { atom: { element: "O", formalCharge: -1 }, renders: ["O^{-}"] },
  OH: { atom: { element: "O" }, renders: ["OH", "HO"] },
  CONH2: { atom: { element: "CONH2", labelLiteral: true }, renders: ["CONH_{2}"] },
  "N(CH3)2": { atom: { element: "N(CH3)2", labelLiteral: true }, renders: ["N(CH_{3})_{2}"] },
  "CO2-": { atom: { element: "CO2", formalCharge: -1, labelLiteral: true }, renders: ["CO_{2}^{-}"] },
  "NMe3+": { atom: { element: "NMe3", formalCharge: 1, labelLiteral: true }, renders: ["NMe_{3}^{+}", "Me_{3}N^{+}"] },
  "15NH2": { atom: { element: "N", isotope: 15 }, renders: ["^{15}NH_{2}", "H_{2}^{15}N"] },
  "13CH3": { atom: { element: "C", isotope: 13 }, renders: ["^{13}CH_{3}", "H_{3}^{13}C"] },
  "Si(CH3)3": { atom: { element: "Si(CH3)3", labelLiteral: true }, renders: ["Si(CH_{3})_{3}"] },
  "NH2 typed": { atom: { element: "NH2", labelLiteral: true }, renders: ["NH_{2}"] },
  "OH typed": { atom: { element: "OH", labelLiteral: true }, renders: ["OH"] },
  NH: { atom: { element: "N" }, renders: ["NH", "HN"] },
  "NH2+": { atom: { element: "N", formalCharge: 1 }, renders: ["NH_{2}^{+}", "H_{2}N^{+}"] },
  N: { atom: { element: "N", labelLiteral: true }, renders: ["N"] },
  O: { atom: { element: "O", labelLiteral: true }, renders: ["O"] },
  S: { atom: { element: "S", labelLiteral: true }, renders: ["S"] },
  SH: { atom: { element: "S" }, renders: ["SH", "HS"] }
} as const satisfies Record<string, LabelSpec>;

type LabelName = keyof typeof LABELS;
const CENTER = { x: 260, y: 260 };
const PAGE_SIZE = { width: 792, height: 612 };
const NO_MARKS = { charge: 0, radical: 0 } as const;
const pad = (degrees: number) => String(degrees).padStart(3, "0");

function bondLength(style: StyleName): number {
  return (style === "acs" ? Acs1996StylePreset : ChemDraftSyntheticStylePreset).drawing.bondLengthPx;
}

function atom(id: string, element: string, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom {
  return { id, element, x, y, formalCharge: 0, ...extra };
}

function labelAtom(label: LabelName, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom {
  return atom("a", LABELS[label].atom.element, x, y, { ...LABELS[label].atom, ...extra });
}

function point(degrees: number, length: number, origin = CENTER): { x: number; y: number } {
  const radians = degrees * Math.PI / 180;
  return { x: origin.x + length * Math.cos(radians), y: origin.y + length * Math.sin(radians) };
}

/** A dative bond is a single bond drawn dashed with `dativeArrow`, an arrow from donor (`from`) to acceptor. */
function bond(id: string, fromAtomId: string, toAtomId: string, kind: BondKind): MoleculeBond {
  const order = kind === "double" || kind === "triple" ? kind : "single";
  const display = kind === "wedge" ? { bondStyle: "wedge" as const }
    : kind === "hash" ? { bondStyle: "hashed" as const }
      : kind === "dative" ? { bondStyle: "dashed" as const, dativeArrow: true as const } : undefined;
  return { id, fromAtomId, toAtomId, order, ...(display ? { display } : {}) };
}

function molecule(style: StyleName, atoms: MoleculeAtom[], bonds: MoleculeBond[]): MoleculeObject {
  const preset: ChemDraftStylePreset = style === "acs" ? Acs1996StylePreset : ChemDraftSyntheticStylePreset;
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 520, height: 520, rotation: 0,
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    style: stylePresetToObjectStyle(preset), atoms, bonds
  };
}

function bondKinds(bonds: readonly MoleculeBond[], kindOf: (bond: MoleculeBond, index: number) => BondKind): Record<string, BondKind> {
  return Object.fromEntries(bonds.map((item, index) => [item.id, kindOf(item, index)]));
}

function star(
  id: string,
  label: LabelName,
  style: StyleName,
  directions: readonly number[],
  kind: BondKind = "single"
): DrawingCase {
  const length = bondLength(style);
  const target = labelAtom(label, CENTER.x, CENTER.y);
  const neighbours = directions.map((degrees, index) => {
    const at = point(degrees, length);
    return atom(`c${index}`, "C", at.x, at.y);
  });
  const bonds = directions.map((_degrees, index) => bond(`b${index}`, "a", `c${index}`, kind));
  const object = molecule(style, [target, ...neighbours], bonds);
  return {
    id, label, molecule: object, objects: [object],
    expect: { label: LABELS[label].renders, bonds: bondKinds(bonds, () => kind), marks: NO_MARKS }
  };
}

/** Four atoms in a zigzag with 120 degree angles: each step is one bond length, at +-30 degrees. */
function chain(label: LabelName, style: StyleName): DrawingCase {
  const length = bondLength(style);
  const step = { x: length * Math.cos(Math.PI / 6), y: length * Math.sin(Math.PI / 6) };
  const atoms = Array.from({ length: 4 }, (_unused, index) => {
    const at = { x: CENTER.x + (index - 1.5) * step.x, y: CENTER.y + (index % 2 ? step.y : 0) };
    return index === 1 ? labelAtom(label, at.x, at.y) : atom(`c${index}`, "C", at.x, at.y);
  });
  const ids = atoms.map((item) => item.id);
  const bonds = [0, 1, 2].map((index) => bond(`b${index}`, ids[index]!, ids[index + 1]!, "single"));
  const id = `${label}/chain/${style}`;
  const object = molecule(style, atoms, bonds);
  return {
    id, label, molecule: object, objects: [object],
    expect: { label: LABELS[label].renders, bonds: bondKinds(bonds, () => "single"), marks: NO_MARKS }
  };
}

function ring(label: LabelName, style: StyleName): DrawingCase {
  const length = bondLength(style);
  const atoms = Array.from({ length: 6 }, (_unused, index) => {
    const at = point(index * 60, length);
    return index === 0 ? labelAtom(label, at.x, at.y) : atom(`c${index}`, "C", at.x, at.y);
  });
  const ids = atoms.map((item) => item.id);
  const kindAt = (index: number): BondKind => index % 2 ? "double" : "single";
  const bonds = atoms.map((_item, index) => bond(`b${index}`, ids[index]!, ids[(index + 1) % 6]!, kindAt(index)));
  const id = `${label}/ring/${style}`;
  const object = molecule(style, atoms, bonds);
  return {
    id, label, molecule: object, objects: [object],
    expect: { label: LABELS[label].renders, bonds: bondKinds(bonds, (_bond, index) => kindAt(index)), marks: NO_MARKS }
  };
}

type MarkSpec = { charge: 1 | -1 } | { radicals: 1 | 2 };

/** The atom fields the app's mark reconciliation writes for one more mark (`formalCharge` includes the marks' share). */
function withMark(target: MoleculeAtom, mark: MarkSpec): MoleculeAtom {
  return "charge" in mark
    ? { ...target, formalCharge: target.formalCharge + mark.charge, markCharge: (target.markCharge ?? 0) + mark.charge }
    : { ...target, markRadicals: (target.markRadicals ?? 0) + 1 };
}

function markObject(id: string, mark: MarkSpec, centre: { x: number; y: number }): ElectronMarkObject {
  const frame = electronMarkFrameOnPage(centre, PAGE_SIZE.width, PAGE_SIZE.height);
  return {
    id, type: "electron-mark", markKind: "charge" in mark ? "charge" : "radical-dot",
    x: frame.x, y: frame.y, width: nativeChargeMarkSizePx, height: nativeChargeMarkSizePx, rotation: 0,
    style: { source: "chemdraft-native-charge" },
    ...("charge" in mark ? { charge: mark.charge, chargeStyle: "plain" as const } : {}),
    anchor: { kind: "atom", objectId: "m", atomId: "a" }
  };
}

/**
 * A terminal label with separate marks, added one at a time as the charge and radical tools add them: each placed
 * by the app's helper for the molecule as it stands before that mark, then the atom's fields reconciled. `base`
 * is the neutral atom the marks are added to; `name` and `renders` are what it draws once they are (the charge moves
 * its hydrogens, the mark draws the sign): "NH3[+]" is ammonium with a separate plus, "N[..]" a nitrene's two dots.
 * `overBond` instead places each mark on the bond, `overBond` of the bond length out from the atom, where a mark the
 * user dragged there sits.
 */
function separateMark(
  base: LabelName,
  name: string,
  renders: readonly string[],
  style: StyleName,
  degrees: number,
  mark: MarkSpec,
  overBond?: number
): DrawingCase {
  const where = overBond === undefined ? "separate" : "separate-over-bond";
  const id = `${name}/end/${style}/${where}/${pad(degrees)}`;
  const neutral = star(id, base, style, [degrees]);
  let current = neutral.molecule;
  const marks: ElectronMarkObject[] = [];
  const count = "charge" in mark ? 1 : mark.radicals;
  for (let index = 0; index < count; index++) {
    const objects = [current, ...marks];
    const centre = overBond !== undefined
      ? point(degrees, bondLength(style) * overBond)
      : "charge" in mark
        ? nativeChargePlacementPointForAtom(current, "a", objects, PAGE_SIZE.width, PAGE_SIZE.height, undefined, {
          charge: mark.charge, chargeStyle: "plain"
        })
        : nativeRadicalPlacementPointForAtom(current, "a", objects, PAGE_SIZE.width, PAGE_SIZE.height);
    if (!centre) throw new Error(`No separate-mark placement for ${id} mark ${index}`);
    marks.push(markObject(`mark${index}`, mark, centre));
    current = { ...current, atoms: current.atoms.map((item) => item.id === "a" ? withMark(item, mark) : item) };
  }
  return {
    id, label: name, molecule: current, objects: [current, ...marks],
    expect: {
      ...neutral.expect, label: renders,
      marks: "charge" in mark ? { charge: 1, radical: 0 } : { charge: 0, radical: mark.radicals }
    }
  };
}

export function buildCases(): DrawingCase[] {
  const cases: DrawingCase[] = [];
  const every15 = Array.from({ length: 24 }, (_unused, index) => index * 15);
  const eight = [0, 45, 90, 135, 180, 225, 270, 315];
  for (const label of ["NH2", "NH3+", "CONH2", "N(CH3)2"] as const) {
    for (const style of ["acs", "default"] as const) for (const degrees of every15) {
      cases.push(star(`${label}/end/${style}/single/${pad(degrees)}`, label, style, [degrees]));
    }
  }
  for (const label of ["O-", "OH", "CO2-", "15NH2", "13CH3", "Si(CH3)3", "N", "O", "S"] as const) {
    for (const degrees of eight) {
      cases.push(star(`${label}/end/default/single/${pad(degrees)}`, label, "default", [degrees]));
    }
  }
  for (const style of ["acs", "default"] as const) for (const degrees of eight) {
    cases.push(star(`NMe3+/end/${style}/single/${pad(degrees)}`, "NMe3+", style, [degrees]));
  }
  for (const [label, kind] of [["O", "double"], ["N", "triple"]] as const) {
    for (const style of ["acs", "default"] as const) for (const degrees of eight) {
      cases.push(star(`${label}/end/${style}/${kind}/${pad(degrees)}`, label, style, [degrees], kind));
    }
  }
  for (const label of ["NH2", "N"] as const) for (const degrees of [0, 45, 90, 180]) {
    cases.push(star(`${label}/end/default/wedge/${pad(degrees)}`, label, "default", [degrees], "wedge"));
  }
  for (const degrees of [0, 90, 180]) {
    cases.push(star(`NH2/end/acs/hash/${pad(degrees)}`, "NH2", "acs", [degrees], "hash"));
  }
  for (const label of ["NMe3+", "N"] as const) for (const degrees of [0, 90, 180]) {
    cases.push(star(`${label}/end/default/dative/${pad(degrees)}`, label, "default", [degrees], "dative"));
  }
  for (const label of ["NH", "NH2+", "NH2 typed", "OH typed", "CONH2", "N(CH3)2", "N", "O", "S"] as const) {
    for (const directions of [[0, 120], [45, 165], [90, 270]] as const) {
      cases.push(star(`${label}/between/default/single/${directions.join("-")}`, label, "default", directions));
    }
  }
  for (const label of ["NMe3+", "N", "O", "S"] as const) {
    for (const directions of [[0, 120, 240], [45, 165, 285]] as const) {
      cases.push(star(`${label}/three/default/single/${directions.join("-")}`, label, "default", directions));
    }
  }
  for (const label of ["N", "O", "S"] as const) for (const style of ["acs", "default"] as const) {
    cases.push(chain(label, style), ring(label, style));
  }
  // Each neutral atom below, given its marks, is a real species: ammonium, alkoxide, amide anion, alkoxyl,
  // aminyl, nitrene (two radical electrons, two dots) and thiyl.
  cases.push(
    separateMark("NH2", "NH3[+]", ["NH_{3}", "H_{3}N"], "default", 0, { charge: 1 }),
    separateMark("OH", "O[-]", ["O"], "default", 45, { charge: -1 }),
    separateMark("NH2", "NH3[+]", ["NH_{3}", "H_{3}N"], "acs", 180, { charge: 1 }),
    separateMark("NH2", "NH[-]", ["NH", "HN"], "default", 225, { charge: -1 }),
    separateMark("OH", "O[.]", ["O"], "default", 0, { radicals: 1 }),
    separateMark("NH2", "NH[.]", ["NH", "HN"], "default", 90, { radicals: 1 }),
    separateMark("NH2", "N[..]", ["N"], "acs", 180, { radicals: 2 }),
    separateMark("SH", "S[.]", ["S"], "default", 270, { radicals: 1 }),
    separateMark("OH", "O[-]", ["O"], "default", 90, { charge: -1 }, 0.55),
    separateMark("NH2", "NH[.]", ["NH", "HN"], "default", 45, { radicals: 1 }, 0.5)
  );
  return cases;
}
