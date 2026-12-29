// Counts only: what `report` prints. Nothing here holds an id, a label, an element or a coordinate.
import type { ChemDraftDocument } from "../../packages/chem-core/src/index";
import type {
  SignOpeningAtomAction,
  SignOpeningMaybeFreeTest,
  SignOpeningPageDecisions,
  SignOpeningPile,
  SignOpeningSignReason
} from "../../packages/document-workflow-core/src/signOpeningRule";

export const reasonsByPile: Readonly<Record<SignOpeningPile, readonly (SignOpeningSignReason | SignOpeningAtomAction)[]>> = {
  A: ["ADOPTED", "OWNED", "FREE-ON-PURPOSE"],
  B: ["RIVAL", "AMOUNT", "MAYBE-FREE"],
  C: ["NO-TAKER", "NO-CANDIDATE", "LONE-PAIR", "UNKNOWN-KIND", "NO-CHEMISTRY"],
  D: ["DRAW-CHARGE", "DRAW-RADICAL", "UNCOVERED-BESIDE-UNRESOLVED", "CONVERT-TO-OWN", "LABEL-SHOWS-CHARGE", "RADICALS-EXCEED-SHARE"]
};
const maybeFreeTests: readonly SignOpeningMaybeFreeTest[] = ["FAR", "NEARER-BRACKET", "NEARER-ARROW", "NEARER-PLUS", "NEARER-TEXT", "SCHEME-PLUS"];

export interface Tally {
  files: number;
  pages: number;
  /** Signs per pile and reason (piles A to C). */
  signs: Record<"A" | "B" | "C", Record<string, number>>;
  /** Atoms per pile D action: an atom with an action counts once for it. */
  atoms: Record<string, number>;
  details: {
    /** MAYBE-FREE signs per test that fired (a sign can fire several). */
    maybeFreeTests: Record<string, number>;
    /** MAYBE-FREE signs whose candidates came from the radius, and those named by their anchor. */
    maybeFreeLoose: number;
    maybeFreeAnchored: number;
    /** Undecided signs whose candidates came from the radius. */
    looseSigns: number;
    /** Signs whose anchor named something not on the page. */
    deadAnchors: number;
    /** Signs whose object anchor names a live object that is not a molecule. */
    nonMoleculeAnchors: number;
    /** DRAW-CHARGE atoms whose sign would be opposite to, or larger than, the stored share. */
    drawChargeAgainstStoredShare: number;
    /** Molecules or atoms skipped because their id occurs twice on a page. */
    ambiguousIds: number;
  };
}

const zeroes = (keys: readonly string[]) => Object.fromEntries(keys.map(key => [key, 0]));

export function emptyTally(): Tally {
  return {
    files: 0,
    pages: 0,
    signs: { A: zeroes(reasonsByPile.A), B: zeroes(reasonsByPile.B), C: zeroes(reasonsByPile.C) },
    atoms: zeroes(reasonsByPile.D),
    details: {
      maybeFreeTests: zeroes(maybeFreeTests), maybeFreeLoose: 0, maybeFreeAnchored: 0, looseSigns: 0, deadAnchors: 0,
      nonMoleculeAnchors: 0, drawChargeAgainstStoredShare: 0, ambiguousIds: 0
    }
  };
}

/** Add one file's pages to the tally. */
export function addFile(tally: Tally, pages: readonly SignOpeningPageDecisions[]): void {
  tally.files += 1;
  for (const page of pages) {
    tally.pages += 1;
    tally.details.ambiguousIds += page.ambiguousIds;
    for (const sign of page.signs) {
      if (sign.pile === "D") continue;
      const pile = tally.signs[sign.pile];
      pile[sign.reason] = (pile[sign.reason] ?? 0) + 1;
      if (sign.loose) tally.details.looseSigns += 1;
      if (sign.deadAnchor) tally.details.deadAnchors += 1;
      if (sign.anchorState === "non-molecule") tally.details.nonMoleculeAnchors += 1;
      if (sign.reason === "MAYBE-FREE") {
        if (sign.loose) tally.details.maybeFreeLoose += 1;
        else tally.details.maybeFreeAnchored += 1;
        for (const test of sign.maybeFreeTests ?? []) tally.details.maybeFreeTests[test] = (tally.details.maybeFreeTests[test] ?? 0) + 1;
      }
    }
    for (const atom of page.atoms) {
      for (const action of new Set(atom.actions.map(record => record.action))) tally.atoms[action] = (tally.atoms[action] ?? 0) + 1;
      if (atom.actions.some(record => record.againstStoredShare)) tally.details.drawChargeAgainstStoredShare += 1;
    }
  }
}

/** The subset the owner asked for: at least one charge sign, and no atom with a non-zero formal charge. */
export function inChargeSignOnlySubset(document: ChemDraftDocument): boolean {
  let chargeSign = false;
  for (const page of document.pages) {
    for (const object of page.objects) {
      if (object.type === "electron-mark" && object.markKind === "charge") chargeSign = true;
      if (object.type === "molecule" && object.atoms.some(atom => atom.formalCharge !== 0)) return false;
    }
  }
  return chargeSign;
}
