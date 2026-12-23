import { bondKeepsDisplayOnlyStyle, isDisplayOnlyBondStyle } from "./dashedSecondLineBond";
import type { ChemDraftDocument, DocumentObject, MoleculeBond, MoleculeObject } from "./schemas";

/**
 * The one translation between a hydrogen bond in memory and in a file.
 *
 * In memory a hydrogen bond is order "hydrogen". In a ChemDraft file it is a dative bond (single +
 * "dashed") carrying `display.interaction: "hydrogen"`, so a released reader, which does not know
 * the note, opens it as the dative bond it already reads there, with the same hydrogen counts.
 * Reading (`bondFromFileForm`, run by MoleculeBondSchema, so every reader gets it) turns that
 * back into order "hydrogen". Writing (`documentToFileForm`, run by the native serializer) is the
 * only place the note is written, so no saved document ever holds order "hydrogen".
 */

// Structural, so the schema that runs this can infer its own type.
type BondShape = {
  order: string;
  stereo?: string;
  display?: {
    bondStyle?: string;
    doubleBondSide?: string;
    doubleBondSideSource?: string;
    dativeArrow?: true;
    interaction?: "hydrogen";
  };
};

/**
 * Normalizes a freshly parsed bond in place. A file-form hydrogen bond becomes order "hydrogen"
 * with no style, stereo or double-bond side (other display fields such as depthWeight stay). A
 * note or arrow setting left on a bond that is no longer single + "dashed" (a released version
 * writes them back after a restyle) is dropped, never rejected, and a display-only style is dropped
 * from a bond that cannot carry it. Nothing here ever makes a bond dative.
 */
export function bondFromFileForm<T extends BondShape>(bond: T): T {
  const display = bond.display;
  if (bond.order === "single" && display?.bondStyle === "dashed" && display.interaction === "hydrogen") {
    (bond as BondShape).order = "hydrogen";
  }
  if (bond.order === "hydrogen") delete bond.stereo;
  if (!display) return bond;
  const dropped = bond.order === "hydrogen"
    ? ["bondStyle", "doubleBondSide", "doubleBondSideSource", "dativeArrow", "interaction"] as const
    : [
      "interaction",
      ...(bond.order === "single" && display.bondStyle === "dashed" ? [] : ["dativeArrow"] as const),
      ...(isDisplayOnlyBondStyle(display.bondStyle) && !bondKeepsDisplayOnlyStyle(bond, display.bondStyle) ? ["bondStyle"] as const : [])
    ] as const;
  let changed = false;
  for (const key of dropped) {
    if (display[key] === undefined) continue;
    delete display[key];
    changed = true;
  }
  // An empty display is removed only when this emptied it; a forward read may still restore into one.
  if (changed && Object.keys(display).length === 0) delete bond.display;
  return bond;
}

/** The bond as a file holds it: a hydrogen bond becomes single + "dashed" + the note; any other bond is returned as is. */
export function bondToFileForm<T extends MoleculeBond>(bond: T): T {
  if (bond.order !== "hydrogen") return bond;
  const { bondStyle: _style, doubleBondSide: _side, doubleBondSideSource: _source, dativeArrow: _arrow, interaction: _note, ...kept } = bond.display ?? {};
  const { stereo: _stereo, ...rest } = bond;
  return { ...rest, order: "single", display: { ...kept, bondStyle: "dashed", interaction: "hydrogen" } } as T;
}

function hasHydrogenBond(object: DocumentObject): object is MoleculeObject {
  return object.type === "molecule" && object.bonds.some(bond => bond.order === "hydrogen");
}

/**
 * One object as a file holds it (the desktop clipboard writes single objects): the same object
 * unless it is a molecule holding a hydrogen bond, else a copy. The input is never changed.
 */
export function objectToFileForm<T extends DocumentObject>(object: T): T {
  if (!hasHydrogenBond(object)) return object;
  return { ...object, bonds: object.bonds.map(bond => bondToFileForm(bond)) };
}

/**
 * The document as a file holds it: the same document when no molecule holds a hydrogen bond (one
 * scan of the bonds, no copy), else a copy along the changed paths only. The input is never changed.
 */
export function documentToFileForm(document: ChemDraftDocument): ChemDraftDocument {
  if (!document.pages.some(page => page.objects.some(hasHydrogenBond))) return document;
  return {
    ...document,
    pages: document.pages.map(page => page.objects.some(hasHydrogenBond)
      ? { ...page, objects: page.objects.map(object => objectToFileForm(object)) }
      : page)
  };
}
