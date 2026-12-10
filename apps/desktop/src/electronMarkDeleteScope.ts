import type { ChemDraftDocument, ElectronMarkObject } from "@chemdraft/chem-core";
import { committedElectronMarkAssignments } from "@chemdraft/document-workflow-core";
import { type CommitChemistryPolicy, structureEditChemistry } from "./commitChemistryGuard";

/**
 * The commit scope of a delete, erase or sweep (AGENTS.md section 7). A delete edits the molecules
 * it removes or cuts apart, and lowers the charge of the surviving owner of every charge or radical
 * mark it removes; nothing else may change. Everything here is read from the drawing before and
 * after the delete, never from the selection, so a grouped mark and a mark removed with its arrow are
 * covered. Pure: no state is held between calls.
 */

/** A removed electron mark and the page it was on. */
export interface RemovedElectronMark {
  readonly pageId: string;
  readonly mark: ElectronMarkObject;
}

/** The page and molecule of a removed mark's surviving owner. */
export interface ElectronMarkOwnerKey {
  readonly pageId: string;
  readonly moleculeId: string;
}

/** Every electron mark of `before` that is gone from its page in `next`, in page and drawing order. */
export function removedElectronMarks(before: ChemDraftDocument, next: ChemDraftDocument): RemovedElectronMark[] {
  if (before === next) return [];
  const nextPages = new Map(next.pages.map(page => [page.id, page]));
  const removed: RemovedElectronMark[] = [];
  for (const page of before.pages) {
    const nextPage = nextPages.get(page.id);
    if (nextPage?.objects === page.objects) continue;
    const remaining = new Set(nextPage?.objects.flatMap(object => object.type === "electron-mark" ? [object.id] : []) ?? []);
    for (const object of page.objects) {
      if (object.type === "electron-mark" && !remaining.has(object.id)) removed.push({ pageId: page.id, mark: object });
    }
  }
  return removed;
}

/**
 * The surviving owners of the marks the delete removed: for each mark of `removedElectronMarks` whose
 * owner on its page in `before`, by the commit's owner rule (`committedElectronMarkAssignments`), is
 * an atom still present in the same molecule on the same page of `next`, that owner's page and
 * molecule, each pair once, in order. A mark whose owner the delete removed needs no scope of its own:
 * its molecule was structurally edited.
 */
export function electronMarkOwnerKeys(before: ChemDraftDocument, next: ChemDraftDocument): ElectronMarkOwnerKey[] {
  const removed = removedElectronMarks(before, next);
  if (!removed.length) return [];
  const keys: ElectronMarkOwnerKey[] = [];
  const seen = new Set<string>();
  const ownersByPage = new Map<string, ReturnType<typeof committedElectronMarkAssignments>["anchorByMarkId"]>();
  for (const { pageId, mark } of removed) {
    let owners = ownersByPage.get(pageId);
    if (!owners) {
      owners = committedElectronMarkAssignments(before.pages.find(page => page.id === pageId)!).anchorByMarkId;
      ownersByPage.set(pageId, owners);
    }
    const owner = owners.get(mark.id);
    if (!owner) continue;
    const survivor = next.pages.find(page => page.id === pageId)?.objects
      .find(object => object.type === "molecule" && object.id === owner.objectId);
    if (survivor?.type !== "molecule" || !survivor.atoms.some(atom => atom.id === owner.atomId)) continue;
    const key = JSON.stringify([pageId, owner.objectId]);
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push({ pageId, moleculeId: owner.objectId });
  }
  return keys;
}

/**
 * The commit policy of a delete (`"delete"`), an eraser click or sweep (`"erase"`) or a Cut
 * (`"cut"`): `structureEditChemistry`, so every molecule the delete removed or structurally edited
 * may change, plus the surviving owners of the marks it removed (`electronMarkOwnerKeys`), so a
 * mark-only delete is always accepted. Every other molecule is checked. The owners are named by id,
 * which the guard resolves on the first page holding that id: a delete of a mark whose owner shares
 * its id with a molecule on an earlier page is refused (object ids reused across pages are a known
 * limit, 1.3).
 */
export function deleteCommitChemistry(
  operation: "delete" | "erase" | "cut",
  before: ChemDraftDocument,
  next: ChemDraftDocument
): CommitChemistryPolicy {
  const moleculeIds = [...new Set(electronMarkOwnerKeys(before, next).map(key => key.moleculeId))];
  return structureEditChemistry(operation, moleculeIds);
}

const GUARD_REFUSAL = /^Cannot (.+?) without changing the chemistry of molecule "(.*?)": ([\s\S]*)$/;

/**
 * The status line for a refused delete: the guard's `Cannot <op> without changing the chemistry of
 * molecule "<m>": <detail>` read as `Cannot <op> without changing chemistry: ` and the detail naming
 * its atom, bond or molecule (`atom "<a>" of molecule "<m>" …`, `bond "<b>" of molecule "<m>" …`,
 * `molecule "<m>" …` for `it …`, and `molecule "<m>": <detail>` for any other detail). Any other
 * message, the two stereo-engine messages included, is returned unchanged; a trailing ` (and N more)`
 * is kept.
 */
export function chemistryEditRefusalText(message: string): string {
  const match = GUARD_REFUSAL.exec(message);
  if (!match) return message;
  const [, operation, moleculeId, detail] = match as unknown as [string, string, string, string];
  const molecule = `molecule "${moleculeId}"`;
  const part = /^its (atom|bond) ("(?:.*?)") ([\s\S]*)$/.exec(detail);
  const it = /^it ([\s\S]*)$/.exec(detail);
  const named = part ? `${part[1]} ${part[2]} of ${molecule} ${part[3]}`
    : it ? `${molecule} ${it[1]}`
      : `${molecule}: ${detail}`;
  return `Cannot ${operation} without changing chemistry: ${named}`;
}
