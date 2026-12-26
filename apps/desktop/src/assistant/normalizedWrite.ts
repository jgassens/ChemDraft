import { bracketPairs, resolveRepeatUnitAtomMembership, type ChemDraftDocument, type DocumentObject, type MoleculeObject } from "@chemdraft/chem-core";
import { carriesFlatDrawing, flatDrawingKey } from "@chemdraft/document-workflow-core";
import { transformPointForObject } from "@chemdraft/layout-engine";
import { duplicateIdRefusalMessage, objectInWriteScope, pinnedObjectMissingMessage, RequestWriteError, resolvePinnedObject, resolvePinnedPages,
  type PinnedObjectPages, type PluginWriteScopePages } from "@chemdraft/plugin-host";
import { normalizeCommittedDocument } from "../documentWorkflow";
import type { AssistantToolContext } from "./AssistantToolContext";
import { translateObject } from "./writeBuilder";
import { assertCanonical, inspectMolecule } from "../plugins/requestWrites/structureIdentity";
import { toolSessionRepeatUnitChanges } from "../plugins/requestWrites/repeatUnitIdentity";

/** Keyed by page AND id: a bare-id map would let a same-id object on a later page hide (or stand in
 * for) the one the write changed. Keys are `pageKey(pageId, objectId)`. */
const pageKey = (pageId: string, objectId: string) => `${pageId}\u0000${objectId}`;
const objectsById = (document: ChemDraftDocument) => new Map(document.pages.flatMap(page =>
  page.objects.map(object => [pageKey(page.id, object.id), { pageId: page.id, object }] as const)));
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type ObjectEntry = { pageId: string; object: DocumentObject };
// Patches and normalization share untouched objects. Do not serialize their atom/bond graphs
// just to discover that they are unchanged; retain value comparison for replaced objects.
const equalEntry = (a: ObjectEntry | undefined, b: ObjectEntry | undefined) =>
  (a?.pageId === b?.pageId && a?.object === b?.object) || equal(a, b);

/** Host boundary for every assistant tool write. Verify the exact desktop commit, not just
 * the patch: charge/radical reconciliation can also mutate unselected neighbouring objects.
 * The caller rechecks the authored result inside the synchronous gesture gate before host cleanup. */
function normalizeScopedWrite(before: ChemDraftDocument, patched: ChemDraftDocument, scope: ReadonlySet<string>,
  scopePages?: PluginWriteScopePages): ChemDraftDocument {
  // A Send-time pin resolves to the object holding its identity in `before`; never a same-id object.
  const pinned = resolvePinnedPages(before, scopePages);
  const normalized = normalizeCommittedDocument(patched);
  assertOffPageDuplicatesUnchanged(before, normalized, scopePages, pinned);
  assertRepeatUnitsKept(before, patched, normalized);
  const previous = objectsById(before), proposed = objectsById(patched), committed = objectsById(normalized);
  // This write's own insertions: granted ids that named nothing before it. Pins cover everything else.
  const taken = new Set(before.pages.flatMap(page => page.objects.map(object => object.id)));
  for (const key of new Set([...previous.keys(), ...proposed.keys(), ...committed.keys()])) {
    const old = previous.get(key), next = committed.get(key);
    const entry = (old ?? proposed.get(key) ?? next)!;
    const id = entry.object.id;
    if (objectInWriteScope(scope, pinned, entry.pageId, id) || (!taken.has(id) && scope.has(id))) continue;
    if (equalEntry(old, next)) continue;
    if (old?.object.type === "electron-mark" && next?.object.type === "electron-mark" && next.object.anchor.kind === "atom") {
      const mark = old.object;
      throw new Error(`refused: placing ${next.object.anchor.objectId} there would attach the unselected ${mark.markKind} mark ${id}` +
        `${mark.markKind === "lone-pair" ? "" : " and change its chemistry"}; choose another position.`);
    }
    throw new Error(`refused: desktop normalization would change or remove unselected ${old?.object.type ?? next?.object.type ?? "object"} ${id}; choose another position.`);
  }
  for (const [key, { object }] of proposed) {
    const id = object.id;
    if (object.type === "molecule" && committed.get(key)?.object.type !== "molecule") {
      throw new Error(`refused: desktop normalization would remove or absorb molecule ${id}; choose another position.`);
    }
  }
  return normalized;
}

/** Which atoms a repeat unit holds follows from where they stand between its brackets, so a write that only
 * changes existing objects (a move, a turn, a restyle) must leave every repeat unit as it was
 * (`toolSessionRepeatUnitChanges`: a stray pair the write does not reach is no obstacle). A page whose write
 * deletes or inserts objects keeps the 1.2.6 rule: a deleted member's brackets are tidied once the write commits
 * (`finishScopedRepeatUnitCleanup`), and an edit_structure replaces its molecule under a new id. */
function assertRepeatUnitsKept(before: ChemDraftDocument, patched: ChemDraftDocument, normalized: ChemDraftDocument): void {
  for (const page of normalized.pages) {
    const original = before.pages.find(candidate => candidate.id === page.id);
    if (!original || original.objects === page.objects) continue;
    const authored = patched.pages.find(candidate => candidate.id === page.id);
    const ids = (objects: readonly DocumentObject[]) => objects.map(object => object.id).sort().join("\u0000");
    if (!authored || ids(original.objects) !== ids(authored.objects)) continue;
    const [change] = toolSessionRepeatUnitChanges(original, page);
    if (change) throw new RequestWriteError("chemistry", change.message);
  }
}

/** Legacy scope is pinned: a selected id grants only the object holding its Send-time identity, on the
 * page that object is on in `before` (`pinned`). A same-id object anywhere else is out of scope, including
 * for normalization side effects (AGENTS.md section 7). */
function assertOffPageDuplicatesUnchanged(before: ChemDraftDocument, after: ChemDraftDocument,
  scopePages: PluginWriteScopePages | undefined, pinned: PinnedObjectPages | undefined): void {
  if (!scopePages?.size || !pinned) return;
  const offPage = (document: ChemDraftDocument): ObjectEntry[] => document.pages.flatMap(page => page.objects
    .filter(object => pinned.has(object.id) && pinned.get(object.id) !== page.id)
    .map(object => ({ pageId: page.id, object })));
  const previous = offPage(before), next = offPage(after);
  for (let index = 0; index < Math.max(previous.length, next.length); index++) {
    if (equalEntry(previous[index], next[index])) continue;
    const entry = (previous[index] ?? next[index])!;
    // The pinned object's own page, even when a same-id object there keeps page checks from naming it.
    const pinnedPage = resolvePinnedObject(before, entry.object.id, scopePages.get(entry.object.id)!)?.page.id;
    throw new Error(pinnedPage ? duplicateIdRefusalMessage(before, entry.object.id, pinnedPage, [entry.pageId])
      : pinnedObjectMissingMessage(before, scopePages.get(entry.object.id)!.pageId));
  }
}

export async function verifyNormalizedAssistantWrite(context: AssistantToolContext, before: ChemDraftDocument,
  patched: ChemDraftDocument, scope: ReadonlySet<string>, expectedSmiles: ReadonlyMap<string, string> = new Map(),
  scopePages?: PluginWriteScopePages
): Promise<ChemDraftDocument> {
  const normalized = normalizeScopedWrite(before, patched, scope, scopePages);
  const previous = objectsById(before), proposed = objectsById(patched), committed = objectsById(normalized);
  // Include normalization's side effects, even when the patch itself only touched text or marks.
  for (const [key, entry] of committed) {
    const molecule = entry.object;
    const id = molecule.id;
    if (molecule.type !== "molecule" || equalEntry(previous.get(key), entry)) continue;
    const source = expectedSmiles.has(id) ? proposed.get(key)?.object : previous.get(key)?.object ?? proposed.get(key)?.object;
    if (source?.type !== "molecule") throw new Error(`refused: cannot verify the chemistry of ${id}.`);
    const charges = (object: MoleculeObject) => object.atoms.map(atom => [atom.id, atom.formalCharge]);
    if (source.atoms.length !== molecule.atoms.length || !equal(charges(source), charges(molecule))) {
      throw new Error(`refused: placing ${id} there would change its atom count or charges during desktop normalization; choose another position.`);
    }
    // Standalone literal groups intentionally have no completed molecular SMILES (e.g. CH3).
    // Preserve their exact native meaning instead of inventing hydrogens/connectivity for RDKit.
    const literalGroup = source.atoms.length === 1 && source.atoms[0]!.labelLiteral && source.bonds.length === 0;
    if (literalGroup && !expectedSmiles.has(id)) {
      const meaning = (object: MoleculeObject) => ({
        atoms: object.atoms.map(({ x: _x, y: _y, ...atom }) => atom), bonds: object.bonds,
        superatoms: object.superatoms, rGroups: object.rGroups, structure: object.structure, chemistry: object.chemistry
      });
      if (!equal(meaning(source), meaning(molecule))) throw new Error(`refused: desktop normalization would change the literal group ${id}.`);
      continue;
    }
    // Restyling an invalid graph must not require parseable SMILES. Only exact native
    // equality can bypass the engine: atom coordinates, labels, charges, isotopes, radicals,
    // bonds and every other source field must match. Normalization may refresh metadata.
    const styleOnlyMeaning = ({ style: _style, chemistry: _chemistry, ...object }: MoleculeObject) =>
      JSON.stringify(object, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);
    if (!expectedSmiles.has(id) && previous.get(key)?.object.type === "molecule" &&
        styleOnlyMeaning(source) === styleOnlyMeaning(molecule)) continue;
    // The bracket-multiplier note keeps a bracketed molecule from being read on its own; moved with its brackets it needs no reading.
    if (!expectedSmiles.has(id) && movedWithItsBrackets(before, normalized, entry.pageId, id)) continue;
    const expected = expectedSmiles.get(id);
    if (expected !== undefined) {
      try { await assertCanonical(context, molecule, expected); }
      catch (error) {
        throw new Error(`refused: placing ${id} there would change its canonical isomeric SMILES ` +
          "or atom count " +
          `during desktop normalization: ${error instanceof Error ? error.message : String(error)}`);
      }
      continue;
    }
    const input = await inspectMolecule(context, source);
    const output = await inspectMolecule(context, molecule);
    if (!input.identitySmiles || !output.identitySmiles ||
      input.identitySmiles !== output.identitySmiles || input.heavyAtoms !== output.heavyAtoms) {
      throw new Error(`refused: placing ${id} there would change its canonical isomeric SMILES or atom count during desktop normalization; choose another position.`);
    }
  }
  return normalized;
}

/** Whether molecule `id` and every bracket pair that marks it went exactly the same way, nothing else of them
 * changing: the same drawing of the same repeat unit, somewhere else on its page. Membership is the write check's
 * (`assertRepeatUnitsKept`); this only says that there is nothing new to read. */
function movedWithItsBrackets(before: ChemDraftDocument, after: ChemDraftDocument, pageId: string, id: string): boolean {
  const page = before.pages.find(candidate => candidate.id === pageId);
  const committed = new Map(after.pages.find(candidate => candidate.id === pageId)?.objects.map(object => [object.id, object]));
  const source = page?.objects.find(object => object.id === id), molecule = committed.get(id);
  if (source?.type !== "molecule" || molecule?.type !== "molecule" || !source.atoms.length || !molecule.atoms.length ||
      !source.chemistry?.warnings.some(warning => warning.code === "chemistry.bracket_multiplier")) return false;
  const dx = molecule.atoms[0]!.x - source.atoms[0]!.x, dy = molecule.atoms[0]!.y - source.atoms[0]!.y;
  const went = (object: DocumentObject) => {
    const next = committed.get(object.id);
    if (!next) return false;
    // A tilted molecule's flat drawing goes along, as the canvas takes it.
    const asDrawn = object.type === "molecule" && next.type === "molecule" && carriesFlatDrawing(object, next)
      ? { ...next, compatibility: { ...next.compatibility!,
        unknown: { ...next.compatibility!.unknown, [flatDrawingKey]: object.compatibility!.unknown[flatDrawingKey] } } }
      : next;
    return sameWithin(translateObject(object, dx, dy), asDrawn);
  };
  const marking = [...bracketPairs(page!.objects).values()].map(pair => ({ pair,
    marked: resolveRepeatUnitAtomMembership(pair, page!.objects, { atomPosition: transformPointForObject }).referencedObjectIds }))
    .filter(({ marked }) => marked.has(id));
  // Its brackets, and whatever else they mark, went along too.
  return marking.length > 0 && went(source) && marking.every(({ pair, marked }) => pair.every(went) &&
    page!.objects.every(object => object.type !== "molecule" || !marked.has(object.id) || went(object)));
}

/** Equal, but for the rounding a translation leaves in coordinates. */
function sameWithin(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-6;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return a === b;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every(key => sameWithin(left[key], right[key]));
}

/** A gesture may change unrelated objects while inspection awaits RDKit. Recompute the entire
 * commit against the live document, recheck scope, and require every changed molecule to match
 * the one already inspected. This stays synchronous with the history write. */
export function recheckNormalizedAssistantWrite(before: ChemDraftDocument, patched: ChemDraftDocument,
  scope: ReadonlySet<string>, verified: ChemDraftDocument, verifiedBefore: ChemDraftDocument,
  scopePages?: PluginWriteScopePages): ChemDraftDocument {
  const normalized = normalizeScopedWrite(before, patched, scope, scopePages);
  const previous = objectsById(before), inspected = objectsById(verified), baseline = objectsById(verifiedBefore);
  for (const [key, entry] of objectsById(normalized)) {
    if (entry.object.type === "molecule" && !equalEntry(previous.get(key), entry) &&
      (!equalEntry(inspected.get(key), entry) || !equalEntry(previous.get(key), baseline.get(key)))) {
      throw new RequestWriteError("stale", `refused: the document changed while verifying molecule ${entry.object.id}; read it again and choose another position.`);
    }
  }
  return normalized;
}
