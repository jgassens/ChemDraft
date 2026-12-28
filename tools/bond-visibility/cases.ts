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
import { nativeChargePlacementPointForAtom, nativeRadicalPlacementPointForAtom } from "@chemdraft/layout-engine";

export type StyleName = "acs" | "default";
export type BondKind = "single" | "double" | "triple" | "wedge" | "hash" | "dative";

export interface DrawingCase {
  readonly id: string;
  readonly label: string;
  readonly molecule: MoleculeObject;
  readonly objects: readonly DocumentObject[];
}

interface LabelSpec {
  readonly atom: Partial<MoleculeAtom> & Pick<MoleculeAtom, "element">;
}

/*
 * Chosen rather than a full cross-product (342 drawings):
 * - NH2, NH3+, CONH2 and N(CH3)2: terminal single bonds at every 15 degrees, at ACS 14.4 pt
 *   and the default 16.5 pt. Eight-direction terminal samples cover the other requested labels.
 * - Double O and triple N: eight directions at both lengths. Wedges use NH2/N at four default-style
 *   directions; hash and dative each use only three directions, as requested.
 * - Two-bond and three-bond centres use three and two symmetric layouts respectively. Plain N/O/S
 *   also appear in four-atom chains and six-membered rings at both lengths.
 * - Separate plain charge signs and radical dots use the app's own placement helpers, not label runs.
 * Every neighbour is code-built carbon; there are no files, copied templates or external depictions.
 */
const LABELS = {
  NH2: { element: "N", hydrogenCount: 2, labelLiteral: true },
  "NH3+": { element: "N", hydrogenCount: 3, formalCharge: 1, labelLiteral: true },
  "O-": { element: "O", hydrogenCount: 0, formalCharge: -1, labelLiteral: true },
  OH: { element: "O", hydrogenCount: 1, labelLiteral: true },
  CONH2: { element: "CONH2", labelLiteral: true },
  "N(CH3)2": { element: "N(CH3)2", labelLiteral: true },
  "CO2-": { element: "CO2", formalCharge: -1, labelLiteral: true },
  "NMe3+": { element: "NMe3", formalCharge: 1, labelLiteral: true },
  "15NH2": { element: "N", isotope: 15, hydrogenCount: 2, labelLiteral: true },
  "13CH3": { element: "C", isotope: 13, hydrogenCount: 3, labelLiteral: true, labelVisible: true },
  "Si(CH3)3": { element: "Si(CH3)3", labelLiteral: true },
  N: { element: "N", hydrogenCount: 0, labelLiteral: true },
  O: { element: "O", hydrogenCount: 0, labelLiteral: true },
  S: { element: "S", hydrogenCount: 0, labelLiteral: true }
} as const satisfies Record<string, LabelSpec>;

type LabelName = keyof typeof LABELS;
const CENTER = { x: 260, y: 260 };
const PAGE_SIZE = { width: 792, height: 612 };

function atom(id: string, element: string, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom {
  return { id, element, x, y, formalCharge: 0, ...extra };
}

function point(degrees: number, length: number, origin = CENTER): { x: number; y: number } {
  const radians = degrees * Math.PI / 180;
  return { x: origin.x + length * Math.cos(radians), y: origin.y + length * Math.sin(radians) };
}

function bond(id: string, fromAtomId: string, toAtomId: string, kind: BondKind): MoleculeBond {
  const order = kind === "double" || kind === "triple" || kind === "dative" ? kind : "single";
  const display = kind === "wedge" ? { bondStyle: "wedge" as const }
    : kind === "hash" ? { bondStyle: "hashed" as const }
      : kind === "dative" ? { bondStyle: "dashed" as const, dativeArrow: true as const } : undefined;
  return { id, fromAtomId, toAtomId, order, ...(display ? { display } : {}) };
}

function molecule(id: string, style: StyleName, atoms: MoleculeAtom[], bonds: MoleculeBond[]): MoleculeObject {
  const preset: ChemDraftStylePreset = style === "acs" ? Acs1996StylePreset : ChemDraftSyntheticStylePreset;
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 520, height: 520, rotation: 0,
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    style: stylePresetToObjectStyle(preset), atoms, bonds
  };
}

function star(
  id: string,
  label: LabelName,
  style: StyleName,
  directions: readonly number[],
  kind: BondKind = "single",
  extra: Partial<MoleculeAtom> = {}
): DrawingCase {
  const length = style === "acs" ? Acs1996StylePreset.drawing.bondLengthPx : ChemDraftSyntheticStylePreset.drawing.bondLengthPx;
  const target = atom("a", LABELS[label].element, CENTER.x, CENTER.y, { ...LABELS[label], ...extra });
  const neighbours = directions.map((degrees, index) => {
    const at = point(degrees, length);
    return atom(`c${index}`, "C", at.x, at.y);
  });
  const bonds = directions.map((_degrees, index) => bond(`b${index}`, "a", `c${index}`, kind));
  const object = molecule(id, style, [target, ...neighbours], bonds);
  return { id, label, molecule: object, objects: [object] };
}

function chain(label: LabelName, style: StyleName): DrawingCase {
  const length = style === "acs" ? Acs1996StylePreset.drawing.bondLengthPx : ChemDraftSyntheticStylePreset.drawing.bondLengthPx;
  const atoms = Array.from({ length: 4 }, (_unused, index) => {
    const at = { x: CENTER.x + (index - 1.5) * length, y: CENTER.y + (index % 2 ? length / 2 : 0) };
    return index === 1
      ? atom("a", LABELS[label].element, at.x, at.y, LABELS[label])
      : atom(`c${index}`, "C", at.x, at.y);
  });
  const bonds = Array.from({ length: 3 }, (_unused, index) => bond(`b${index}`, index === 0 ? "c0" : index === 1 ? "a" : "c2",
    index === 0 ? "a" : index === 1 ? "c2" : "c3", "single"));
  const id = `${label}/chain/${style}`;
  const object = molecule(id, style, atoms, bonds);
  return { id, label, molecule: object, objects: [object] };
}

function ring(label: LabelName, style: StyleName): DrawingCase {
  const length = style === "acs" ? Acs1996StylePreset.drawing.bondLengthPx : ChemDraftSyntheticStylePreset.drawing.bondLengthPx;
  const atoms = Array.from({ length: 6 }, (_unused, index) => {
    const at = point(index * 60, length);
    return index === 0
      ? atom("a", LABELS[label].element, at.x, at.y, LABELS[label])
      : atom(`c${index}`, "C", at.x, at.y);
  });
  const ids = atoms.map((item) => item.id);
  const bonds = atoms.map((_item, index) => bond(`b${index}`, ids[index]!, ids[(index + 1) % 6]!, index % 2 ? "double" : "single"));
  const id = `${label}/ring/${style}`;
  const object = molecule(id, style, atoms, bonds);
  return { id, label, molecule: object, objects: [object] };
}

function separateMark(
  label: "N" | "O" | "NH2" | "OH",
  style: StyleName,
  degrees: number,
  mark: { charge: 1 | -1 } | { radicals: 1 | 2 }
): DrawingCase {
  const kind = "charge" in mark ? `charge${mark.charge > 0 ? "+" : "-"}` : `radical${mark.radicals}`;
  const id = `${label}/end/${style}/separate-${kind}/${String(degrees).padStart(3, "0")}`;
  const base = star(id, label, style, [degrees], "single", "charge" in mark
    ? { markCharge: mark.charge }
    : { markRadicals: mark.radicals });
  const centre = "charge" in mark
    ? nativeChargePlacementPointForAtom(base.molecule, "a", base.objects, PAGE_SIZE.width, PAGE_SIZE.height, undefined, {
      charge: mark.charge, chargeStyle: "plain"
    })
    : nativeRadicalPlacementPointForAtom(base.molecule, "a", base.objects, PAGE_SIZE.width, PAGE_SIZE.height);
  if (!centre) throw new Error(`No separate-mark placement for ${id}`);
  const object: ElectronMarkObject = {
    id: "mark", type: "electron-mark", markKind: "charge" in mark ? "charge" : "radical-dot",
    x: centre.x - 9, y: centre.y - 9, width: 18, height: 18, rotation: 0, style: {},
    ...("charge" in mark ? { charge: mark.charge, chargeStyle: "plain" as const } : {}),
    anchor: { kind: "atom", objectId: base.molecule.id, atomId: "a" }, atomAssociation: "explicit"
  };
  return { ...base, objects: [...base.objects, object] };
}

export function buildCases(): DrawingCase[] {
  const cases: DrawingCase[] = [];
  const every15 = Array.from({ length: 24 }, (_unused, index) => index * 15);
  const eight = [0, 45, 90, 135, 180, 225, 270, 315];
  for (const label of ["NH2", "NH3+", "CONH2", "N(CH3)2"] as const) {
    for (const style of ["acs", "default"] as const) for (const degrees of every15) {
      cases.push(star(`${label}/end/${style}/single/${String(degrees).padStart(3, "0")}`, label, style, [degrees]));
    }
  }
  for (const label of ["O-", "OH", "CO2-", "15NH2", "13CH3", "Si(CH3)3", "N", "O", "S"] as const) {
    for (const degrees of [0, 90, 180, 270]) {
      cases.push(star(`${label}/end/default/single/${String(degrees).padStart(3, "0")}`, label, "default", [degrees]));
    }
  }
  for (const style of ["acs", "default"] as const) for (const degrees of eight) {
    cases.push(star(`NMe3+/end/${style}/single/${String(degrees).padStart(3, "0")}`, "NMe3+", style, [degrees]));
  }
  for (const [label, kind] of [["O", "double"], ["N", "triple"]] as const) {
    for (const style of ["acs", "default"] as const) for (const degrees of eight) {
      cases.push(star(`${label}/end/${style}/${kind}/${String(degrees).padStart(3, "0")}`, label, style, [degrees], kind));
    }
  }
  for (const label of ["NH2", "N"] as const) for (const degrees of [0, 45, 90, 180]) {
    cases.push(star(`${label}/end/default/wedge/${String(degrees).padStart(3, "0")}`, label, "default", [degrees], "wedge"));
  }
  for (const degrees of [0, 90, 180]) {
    cases.push(star(`NH2/end/acs/hash/${String(degrees).padStart(3, "0")}`, "NH2", "acs", [degrees], "hash"));
  }
  for (const label of ["NMe3+", "N"] as const) for (const degrees of [0, 90, 180]) {
    cases.push(star(`${label}/end/default/dative/${String(degrees).padStart(3, "0")}`, label, "default", [degrees], "dative"));
  }
  for (const label of ["NH2", "OH", "CONH2", "N(CH3)2", "N", "O", "S"] as const) {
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
  cases.push(
    separateMark("N", "default", 0, { charge: 1 }),
    separateMark("O", "default", 45, { charge: -1 }),
    separateMark("NH2", "acs", 180, { charge: 1 }),
    separateMark("OH", "default", 225, { charge: -1 }),
    separateMark("O", "default", 0, { radicals: 1 }),
    separateMark("NH2", "default", 90, { radicals: 1 }),
    separateMark("O", "acs", 180, { radicals: 2 }),
    separateMark("N", "default", 270, { radicals: 1 })
  );
  return cases;
}
