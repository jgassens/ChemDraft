import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import type { ExportWarning } from "@chemdraft/export-engine";
import { nativeAtomOpenValenceCount, nativeElementFromAtomLabel } from "@chemdraft/layout-engine";
import { nativeAtomValidationState, nativeBondOrderResolution } from "./atoms";
import { nativeElectronMarkAssignments, nativeElectronMarkAtomKey, ownedChargeSplitByAtomKey } from "./electronMarks";

/** Evidence from diagnostics actually emitted by an export route, never a validity override. */
export interface ExportProblemEvidence {
  inferredRadicals?: Map<string, number>;
  chargeSeparatedNitro?: Set<string>;
  unrecognizedLabels?: Set<string>;
}

/** Validate the authored graph independently of cached metadata and badge acknowledgement.
 * Pass the original molecule, without expanded labels or merged graphs, to retain drawn atom indices.
 */
export function nativeMoleculeExportWarnings(molecule: MoleculeObject, evidence?: ExportProblemEvidence): ExportWarning[] {
  const resolution = nativeBondOrderResolution(molecule.atoms, molecule.bonds);
  return molecule.atoms.flatMap((atom, index): ExportWarning[] => {
    const state = nativeAtomValidationState(atom, molecule.bonds, atom.formalCharge, molecule.atoms, resolution);
    if (state.valid) return [];
    // A placeholder diagnostic explains an unrecognized label, but not an independent
    // aromatic or valence problem on that atom.
    if (state.unrecognizedLabel && evidence?.unrecognizedLabels?.has(atom.element)) return [];
    const inferred = evidence?.inferredRadicals?.get(atom.id);
    const element = nativeElementFromAtomLabel(atom.element);
    // Only a complete valence deficit is accounted for by the radical diagnostic. Revalidate
    // the hypothetical count so aromatic uncertainty, label problems and excess valence survive.
    if (inferred !== undefined && element && inferred > (atom.markRadicals ?? 0) &&
        nativeAtomOpenValenceCount(atom, resolution, element, resolution.bondOrderUsage.get(atom.id) ?? 0, atom.formalCharge) === inferred &&
        nativeAtomValidationState({ ...atom, markRadicals: inferred }, molecule.bonds,
          atom.formalCharge, molecule.atoms, resolution).valid) return [];
    if (evidence?.chargeSeparatedNitro?.has(atom.id) && element === "N" &&
        atom.formalCharge === 0 && (atom.markRadicals ?? 0) === 0 && state.valenceUsed === 5 &&
        !state.unresolvedAromatic && !state.tautomerGuessed) return [];
    const name = `${atom.element.trim() || "Atom"}${index + 1}`;
    const reason = state.invalidReason ?? "has invalid valence.";
    // Most short diagnostics begin with the element/label. Add its one-based drawn index
    // while retaining the validator's wording for every kind of problem.
    const prefix = [atom.element, state.element].find(label => label && reason.startsWith(label));
    const message = prefix ? name + reason.slice(prefix.length) : `${name}: ${reason}`;
    return [{ code: "export.invalid_structure", message, severity: "warning", objectId: molecule.id }];
  });
}

export function nativeDocumentExportWarnings(document: ChemDraftDocument): ExportWarning[] {
  const warnings = document.pages.flatMap(page => page.objects.flatMap(object =>
    object.type === "molecule" ? nativeMoleculeExportWarnings(object) : []));
  return [...warnings, ...nativeDocumentSignExportWarnings(document)];
}

/** The code of the one warning a document with a sign that belongs to no atom, or an accepted uncovered share, carries. */
export const UNRESOLVED_ELECTRON_MARK_EXPORT_CODE = "export.unresolved_electron_mark";

/**
 * The sign part of `nativeDocumentExportWarnings`: one warning per document when any sign is recorded unresolved or any
 * atom has a true `markShareUncovered` flag, for every export route (SMILES, molfile, CLI and MCP document exports),
 * not only the app's export dialog. The exported chemistry is always the saved charges.
 */
export function nativeDocumentSignExportWarnings(document: ChemDraftDocument): ExportWarning[] {
  const hasUnassignedSign = document.pages.some(page => page.objects.some(object =>
    object.type === "electron-mark" && object.atomAssociation === "unresolved" ||
    object.type === "molecule" && object.atoms.some(atom =>
      atom.markShareUncovered?.charge === true || atom.markShareUncovered?.radicals === true))) ||
    document.pages.some(pageHasSignsBeyondSavedShares);
  return hasUnassignedSign ? [{
    code: UNRESOLVED_ELECTRON_MARK_EXPORT_CODE,
    message: "Some charge or radical signs do not match an atom's saved charge; the exported chemistry uses the saved charges.",
    severity: "warning"
  }] : [];
}

/**
 * Whether an atom's explicit signs show more than the atom saves (opening keeps the saved charge and records only the
 * excess): more charge than `markCharge`, a charge opposite to it, any charge on an atom that saves none, or more unpaired
 * electrons than `markRadicals`. The export writes the saved charges, so the drawing and the export then disagree.
 */
function pageHasSignsBeyondSavedShares(page: ChemDraftDocument["pages"][number]): boolean {
  if (!page.objects.some(object => object.type === "electron-mark")) return false;
  const { anchorByMarkId, assignedRadicalsByAtomKey } = nativeElectronMarkAssignments(page);
  const split = ownedChargeSplitByAtomKey(page, anchorByMarkId);
  return page.objects.some(object => object.type === "molecule" && object.atoms.some(atom => {
    const key = nativeElectronMarkAtomKey(object.id, atom.id);
    const signs = split.get(key);
    const saved = atom.markCharge ?? 0;
    if (signs && (saved > 0 ? signs.negative > 0 || signs.positive > saved
      : saved < 0 ? signs.positive > 0 || signs.negative > -saved : signs.positive > 0 || signs.negative > 0)) return true;
    return (assignedRadicalsByAtomKey.get(key) ?? 0) > (atom.markRadicals ?? 0);
  }));
}
