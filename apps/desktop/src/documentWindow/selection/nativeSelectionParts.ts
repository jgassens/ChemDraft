import { applyPatch, type Anchor, type ChemDraftDocument, type DocumentObject, type MoleculeObject } from "@chemdraft/chem-core";
import { normalizeNativeMoleculeGeometry, selectionCoveredAtomIds } from "@chemdraft/document-workflow-core";
import {
  inverseTransformPointForObject, nativeMoleculeRings, reconcileRingDoubleBondSides, transformPointForObject
} from "@chemdraft/layout-engine";
import {
  type ChemDraftSelectionClipboardPayload, type DocumentSelectionDeleteTargets, type NativeMoleculeDeleteHit, type NativeMoleculeFragmentSelection, type NativeWarningSuppressionScope, type ToolbarColorSelection,
  createSelectionClipboardPayload, type DocumentFlipAxis, flipSelectedDocumentObjects, nativeMoleculePartBounds,
  nativeMoleculePartRotationPivot, phase4Timestamp, promoteDocumentObjectIdsToSelectableGroups,
  resolveGroupedDocumentObjectIds, rotateNativeMoleculeParts, rotateSelectedDocumentObjects90
} from "../../documentWorkflow";
import { storedSourceMayCarryStereo } from "../../cleanUpStereoGuard";
import { findDocumentObject } from "../documentLookup";
import type { ClientPoint } from "../types/canvasTypes";
import type {
  NativeMoleculeRingSelectionItem, NativeMoleculeRingSelectionPart, NativeMoleculeRingSetSelectionPart,
  NativeMoleculeSelectionDragIntent, NativeMoleculeSelectionPart, NativeMoleculeTransformableSelectionPart
} from "../types/selectionTypes";
import { pointInPolygon } from "./hitGeometry";

export function nativeMoleculeRingSelectionFromPoint(
  object: MoleculeObject,
  point: ClientPoint
): NativeMoleculeRingSelectionPart | undefined {
  const ring = nativeMoleculeRings(object)
    .filter((candidate) => pointInPolygon(point, candidate.points))
    .sort((a, b) => a.area - b.area || a.ringKey.localeCompare(b.ringKey))[0];
  return ring
    ? {
        objectId: object.id,
        kind: "ring",
        ringKey: ring.ringKey,
        atomIds: ring.atomIds,
        bondIds: ring.bondIds
      }
    : undefined;
}

/**
 * The shipped ring-press resolver. Reads the ring key straight off the pressed SVG node when the
 * browser gave us one, and falls back to a geometric pick within this molecule otherwise.
 *
 * Exported for tests: the `data-ring-hit-key` branch runs FIRST on every ring press, and had no
 * coverage at all — only the geometric fallback did.
 */
export function nativeMoleculeRingSelectionFromPointerTarget(
  object: MoleculeObject,
  target: EventTarget | null,
  point: ClientPoint
): NativeMoleculeRingSelectionPart | undefined {
  const targetRingKey = nativeMoleculeRingKeyFromPointerTarget(target);
  if (targetRingKey) {
    const ring = nativeMoleculeRings(object).find((candidate) => candidate.ringKey === targetRingKey);
    if (ring) {
      return {
        objectId: object.id,
        kind: "ring",
        ringKey: ring.ringKey,
        atomIds: ring.atomIds,
        bondIds: ring.bondIds
      };
    }
  }

  return nativeMoleculeRingSelectionFromPoint(object, point);
}

function nativeMoleculeRingKeyFromPointerTarget(target: EventTarget | null): string | undefined {
  if (!(target instanceof Element)) {
    return undefined;
  }

  return target.closest("[data-ring-hit-key]")?.getAttribute("data-ring-hit-key") ?? undefined;
}

export function nativeRingSelectionItems(part: NativeMoleculeSelectionPart | undefined): NativeMoleculeRingSelectionItem[] {
  if (part?.kind === "ring") {
    return [{
      ringKey: part.ringKey,
      atomIds: part.atomIds,
      bondIds: part.bondIds
    }];
  }

  return part?.kind === "rings" ? [...part.rings] : [];
}

function nativeRingSelectionFromItems(
  objectId: string,
  rings: readonly NativeMoleculeRingSelectionItem[]
): NativeMoleculeRingSelectionPart | NativeMoleculeRingSetSelectionPart | undefined {
  const unique = rings.filter((ring, index) =>
    rings.findIndex((candidate) => candidate.ringKey === ring.ringKey) === index
  );
  if (unique.length === 0) {
    return undefined;
  }

  if (unique.length === 1) {
    const ring = unique[0];
    return {
      objectId,
      kind: "ring",
      ringKey: ring.ringKey,
      atomIds: ring.atomIds,
      bondIds: ring.bondIds
    };
  }

  return { objectId, kind: "rings", rings: unique };
}

/** Whether two id lists hold the same ids in the same order. */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * Validate one molecule's selected part against the current document (atoms/bonds/rings may have
 * been deleted, or the Rings toolbar closed) and return the still-valid part, or undefined to drop it.
 * Shared by the post-mutation prune effect so every selected molecule stays consistent (Phase 7
 * keeps a part per molecule, so this runs once per entry instead of once for a single slot).
 */
// Prunes a stored native part against the current document, dropping only parts whose
// atoms/bonds/rings no longer exist. It deliberately does NOT clear ring parts based on
// whether the Rings toolbar is open: that state is synced from asynchronous native
// window events and can momentarily read "closed" while the toolbar is genuinely open,
// which used to clobber a just-made ring selection on the next document change. Clearing a
// ring selection when the toolbar is *deliberately* closed is handled in `toggleToolset`.
export function pruneNativeMoleculePart(
  document: ChemDraftDocument,
  part: NativeMoleculeSelectionPart
): NativeMoleculeSelectionPart | undefined {
  const object = findDocumentObject(document, part.objectId);
  if (object?.type !== "molecule") {
    return undefined;
  }

  if (part.kind === "atom") {
    return object.atoms.some((atom) => atom.id === part.atomId) ? part : undefined;
  }

  if (part.kind === "bond") {
    return object.bonds.some((bond) => bond.id === part.bondId) ? part : undefined;
  }

  if (part.kind === "ring") {
    const ring = nativeMoleculeRings(object).find((candidate) => candidate.ringKey === part.ringKey);
    if (!ring) return undefined;
    // Same ring, same atoms and bonds: keep the identity (see the parts case below).
    if (sameIds(ring.atomIds, part.atomIds) && sameIds(ring.bondIds, part.bondIds)) return part;
    return { ...part, atomIds: ring.atomIds, bondIds: ring.bondIds };
  }

  if (part.kind === "rings") {
    const objectRings = nativeMoleculeRings(object);
    const rings = part.rings.flatMap((selectedRing) => {
      const ring = objectRings.find((candidate) => candidate.ringKey === selectedRing.ringKey);
      return ring ? [{ ringKey: ring.ringKey, atomIds: ring.atomIds, bondIds: ring.bondIds }] : [];
    });
    const next = nativeRingSelectionFromItems(part.objectId, rings);
    // The same rings with the same atoms and bonds: keep the identity (see the parts case below).
    if (next?.kind === "rings" && next.rings.length === part.rings.length && next.rings.every((ring, index) =>
      ring.ringKey === part.rings[index].ringKey && sameIds(ring.atomIds, part.rings[index].atomIds) &&
      sameIds(ring.bondIds, part.rings[index].bondIds))) return part;
    return next;
  }

  const atomIds = part.atomIds.filter((atomId) => object.atoms.some((atom) => atom.id === atomId));
  const bondIds = part.bondIds.filter((bondId) => object.bonds.some((bond) => bond.id === bondId));
  // Nothing pruned: keep the identity, so an edit that keeps every atom (an arrow-key nudge) does not
  // churn the part selection, which would end the nudge burst and split it into one Undo per press.
  if (atomIds.length === part.atomIds.length && bondIds.length === part.bondIds.length) return part;
  return atomIds.length > 0 || bondIds.length > 0 ? { ...part, atomIds, bondIds } : undefined;
}

export function nativeSelectionFromHit(
  objectId: string,
  hit: NativeMoleculeDeleteHit
): NativeMoleculeTransformableSelectionPart {
  return hit.kind === "atom"
    ? { objectId, kind: "atom", atomId: hit.atomId }
    : { objectId, kind: "bond", bondId: hit.bondId };
}

export function nativeContextMenuSelectionFromHit(
  objectId: string,
  hit: NativeMoleculeDeleteHit,
  currentPart: NativeMoleculeSelectionPart | undefined,
  molecule?: MoleculeObject
): NativeMoleculeSelectionPart {
  const compatibleCurrentPart = currentPart?.objectId === objectId ? currentPart : undefined;
  // Preserve the existing (possibly multi-part) selection when the hit is inside the visible
  // selected fragment — including an endpoint atom of a selected bond — not just when the raw
  // primitive id is explicitly listed. Falls back to strict containment without the molecule.
  const preserve = compatibleCurrentPart !== undefined && (
    molecule
      ? nativeSelectionContextContainsHit(molecule, compatibleCurrentPart, hit)
      : nativeSelectionContainsHit(compatibleCurrentPart, hit)
  );
  return preserve && compatibleCurrentPart
    ? compatibleCurrentPart
    : nativeSelectionFromHit(objectId, hit);
}

export function nativeContextMenuSelectionResolutionFromHit(
  document: ChemDraftDocument,
  objectId: string,
  hit: NativeMoleculeDeleteHit,
  currentPart: NativeMoleculeSelectionPart | undefined
): {
  selectedPart?: NativeMoleculeSelectionPart;
  targetKind: "object" | NativeMoleculeSelectionPart["kind"];
} {
  if (isWholeNativeMoleculeSelected(document, objectId, currentPart)) {
    return { targetKind: "object" };
  }

  const selectedPart = nativeContextMenuSelectionFromHit(
    objectId,
    hit,
    currentPart,
    nativeMoleculeById(document, objectId)
  );
  return {
    selectedPart,
    targetKind: selectedPart.kind
  };
}

export function nativeSelectionAtomIds(part: NativeMoleculeSelectionPart | undefined): string[] {
  if (part?.kind === "atom") {
    return [part.atomId];
  }

  return part?.kind === "parts" ? [...part.atomIds] : [];
}

/** Every atom a selection part covers, by the one rule for a selected bond (`selectionCoveredAtomIds`). */
export function nativeSelectionCoveredAtomIds(molecule: MoleculeObject, part: NativeMoleculeSelectionPart): string[] {
  switch (part.kind) {
    case "atom":
      return [part.atomId];
    case "bond":
      return [...selectionCoveredAtomIds(molecule, { atomIds: [], bondIds: [part.bondId] })];
    case "ring":
      return [...part.atomIds];
    case "rings":
      return [...new Set(part.rings.flatMap((ring) => [...ring.atomIds]))];
    case "parts":
      return [...selectionCoveredAtomIds(molecule, part)];
  }
}

/**
 * The part as the transforms and the frame take it: the covered atoms, and of the selected bonds those between
 * covered atoms. documentWorkflow's part transforms add both ends of every bond they are given, so a selected bond
 * that adds nothing is left out here, or it would bring its far atom along. The same part when nothing is left out.
 * A ring selection is not dragged or handled as a part (undefined), as `nativeTransformableSelectionPart` says.
 */
export function nativeTransformTarget(
  molecule: MoleculeObject | DocumentObject | undefined,
  part: NativeMoleculeSelectionPart | undefined
): NativeMoleculeTransformableSelectionPart | undefined {
  const target = nativeTransformableSelectionPart(part);
  if (target?.kind !== "parts" || molecule?.type !== "molecule" || molecule.id !== target.objectId) return target;
  const covered = selectionCoveredAtomIds(molecule, target);
  const bondIds = bondIdsAmong(molecule, target.bondIds, covered);
  return bondIds.length === target.bondIds.length && target.atomIds.length === covered.size
    ? target
    : { objectId: target.objectId, kind: "parts", atomIds: [...covered], bondIds };
}

function bondIdsAmong(molecule: MoleculeObject, bondIds: readonly string[], atomIds: ReadonlySet<string>): string[] {
  const selected = new Set(bondIds);
  return molecule.bonds
    .filter((bond) => selected.has(bond.id) && atomIds.has(bond.fromAtomId) && atomIds.has(bond.toAtomId))
    .map((bond) => bond.id);
}

/**
 * The selected parts as one fragment per molecule, for what moves or copies them (nudge, Rotate 90, Copy and Cut,
 * structure search): the covered atoms and the bonds between them (see `nativeTransformTarget`). Ring parts are here
 * too, as their atoms and bonds.
 */
export function coveredFragmentSelections(
  document: ChemDraftDocument,
  parts: readonly NativeMoleculeSelectionPart[]
): NativeMoleculeFragmentSelection[] {
  return nativeMoleculeFragmentSelections(parts).map((fragment) => {
    const molecule = nativeMoleculeById(document, fragment.objectId);
    if (!molecule) return fragment;
    const covered = selectionCoveredAtomIds(molecule, fragment);
    return { objectId: fragment.objectId, atomIds: [...covered], bondIds: bondIdsAmong(molecule, fragment.bondIds, covered) };
  });
}

/**
 * The selected objects a part selection holds only by implication: the molecules the parts are on, and the groups they
 * sit in (a click on a part, or a row of the open-warnings list, also selects the molecule's enclosing group; the part is
 * what the user chose). They are never removed, copied or turned whole for the parts' sake: only an object the user
 * selected on its own is. A group that holds none of `hostIds` is not implied.
 */
export function implicitlySelectedObjectIds(document: ChemDraftDocument, hostIds: ReadonlySet<string>): Set<string> {
  const implicit = new Set(hostIds);
  if (hostIds.size === 0) return implicit;
  const page = document.pages.find((candidate) => candidate.id === document.selection.pageId) ?? document.pages[0];
  const objects = page?.objects ?? [];
  for (const objectId of document.selection.objectIds) {
    if (implicit.has(objectId) || objects.find((object) => object.id === objectId)?.type !== "group") continue;
    if (resolveGroupedDocumentObjectIds(objects, [objectId]).some((childId) => hostIds.has(childId))) implicit.add(objectId);
  }
  return implicit;
}

/**
 * A part selection never widens to its whole molecule: the drawing as Copy and Cut read it, with the molecules that
 * have parts selected left out of the selected objects (a click also selects the part's molecule), and the
 * fragments to take from them.
 */
export function partScopedSelection(
  document: ChemDraftDocument,
  parts: readonly NativeMoleculeSelectionPart[]
): { document: ChemDraftDocument; fragments: NativeMoleculeFragmentSelection[] } {
  const fragments = coveredFragmentSelections(document, parts);
  const hosts = new Set(fragments.map((fragment) => fragment.objectId));
  const implicit = implicitlySelectedObjectIds(document, hosts);
  const objectIds = document.selection.objectIds.filter((objectId) => !implicit.has(objectId));
  return {
    document: objectIds.length === document.selection.objectIds.length
      ? document
      : { ...document, selection: { ...document.selection, objectIds } },
    fragments
  };
}

/**
 * The covered atoms of every other molecule a selection holds parts of, as the targets a drag of `pressedObjectId` moves
 * along with its own (the highlight lights them, so the drag moves them). A molecule selected whole is not among them: the
 * press that begins such a drag is on a part, and moves parts.
 */
export function companionPartDragTargets(
  document: ChemDraftDocument,
  parts: readonly NativeMoleculeSelectionPart[],
  pressedObjectId: string
): NativeMoleculeTransformableSelectionPart[] {
  const targets: NativeMoleculeTransformableSelectionPart[] = [];
  for (const part of parts) {
    if (part.objectId === pressedObjectId) continue;
    const molecule = nativeMoleculeById(document, part.objectId);
    const target = molecule ? nativeTransformTarget(molecule, part) : undefined;
    if (target) targets.push(target);
  }
  return targets;
}

/** The targets that move with a part drag, by drag (`NativePartDragState` is shared with other gestures and holds no field for them). */
export const partDragCompanions = new WeakMap<object, readonly NativeMoleculeTransformableSelectionPart[]>();

/**
 * The one whole-coverage split of a part selection: `partScopedSelection`, with the molecules whose every atom the parts
 * cover (`whole`) told apart from those covered only in part (`partial`). Copy, Flip and Copy As read it; Delete and Cut
 * do not (they remove what `selectionDeleteTargets` names).
 */
function wholeCoverageSplit(document: ChemDraftDocument, parts: readonly NativeMoleculeSelectionPart[]) {
  const scoped = partScopedSelection(document, parts);
  const whole = new Set(scoped.fragments
    .filter((fragment) => fragment.atomIds.length > 0 &&
      nativeMoleculeById(document, fragment.objectId)?.atoms.length === fragment.atomIds.length)
    .map((fragment) => fragment.objectId));
  return { scoped, whole, partial: scoped.fragments.filter((fragment) => !whole.has(fragment.objectId)) };
}

/**
 * What Copy and Cut copy from a selection with molecule parts. `partScopedSelection`, except that a molecule whose every
 * atom the parts cover is copied whole, as a selected object: its payload is the whole-object one, carrying everything
 * stored with the molecule (stereo records, isotope labels, file records). A molecule covered only in part is copied as the
 * fragment it is, which cannot carry what is stored for the whole; `selectionClipboardContents` warns of it. This is what is
 * copied only: what Cut removes is what Delete removes (`selectionDeleteTargets`).
 */
export function clipboardScopedSelection(
  document: ChemDraftDocument,
  parts: readonly NativeMoleculeSelectionPart[]
): { document: ChemDraftDocument; fragments: NativeMoleculeFragmentSelection[] } {
  const { scoped, whole, partial } = wholeCoverageSplit(document, parts);
  if (whole.size === 0) return scoped;
  return {
    document: { ...scoped.document, selection: { ...scoped.document.selection,
      objectIds: [...scoped.document.selection.objectIds, ...whole] } },
    fragments: partial
  };
}

/**
 * What selection Delete and Cut remove (`deleteDocumentSelection`): the objects selected whole, less every molecule a
 * selected part is on and every group such a molecule is in (a click on a part also selects them, and a part selection never
 * widens to either: `implicitlySelectedObjectIds`), and the
 * selected parts as Delete takes them (`nativeDeleteTargetsFromParts`: a ring as its own atoms and bonds).
 */
export function selectionDeleteTargets(
  document: ChemDraftDocument,
  parts: readonly NativeMoleculeSelectionPart[]
): DocumentSelectionDeleteTargets {
  const implicit = implicitlySelectedObjectIds(document, new Set(parts.map((part) => part.objectId)));
  return {
    wholeObjectIds: document.selection.objectIds.filter((objectId) => !implicit.has(objectId)),
    partTargets: nativeDeleteTargetsFromParts(parts)
  };
}

/** The records of `chemistry.stereochemistry` ("c:R", a bond's E or Z, a count of unspecified centres), each once. */
function chemistryStereoRecords(molecule: MoleculeObject | undefined): string[] {
  return [...new Set(molecule?.chemistry?.stereochemistry ?? [])];
}

/**
 * The clipboard payload of a selection as Copy and Cut take it (`clipboardScopedSelection`). Where a copied fragment cannot
 * carry the stereochemistry stored with its molecule (`partStereoWarning`: a record is of the whole), the payload says so,
 * and only that: it is a limit of the clipboard, true whether or not a Cut then deletes anything. What a Cut removes is not
 * decided here: it is what Delete removes (`selectionDeleteTargets`).
 */
export function selectionClipboardContents(
  document: ChemDraftDocument,
  parts: readonly NativeMoleculeSelectionPart[],
  mode: "copy" | "cut" = "copy"
): ChemDraftSelectionClipboardPayload | undefined {
  const scoped = clipboardScopedSelection(document, parts);
  const payload = createSelectionClipboardPayload(scoped.document, scoped.fragments);
  if (!payload) return payload;
  const warnings = scoped.fragments.flatMap((fragment) => {
    const warning = partStereoWarning(document, payload, fragment.objectId, mode);
    return warning === undefined ? [] : [warning];
  });
  return warnings.length > 0 ? { ...payload, warnings: [...(payload.warnings ?? []), ...warnings] } : payload;
}

/**
 * The `chemistry.stereochemistry` records of molecule `objectId` in `document` that its copy in `payload` does not hold.
 * Compared on the molecule's chemistry only: the file records kept beside it (`compatibility.unknown`) are not read.
 */
function notCarriedStereoRecords(document: ChemDraftDocument, payload: ChemDraftSelectionClipboardPayload, objectId: string): string[] {
  const copy = payload.objects.find((object) => object.id === objectId && object.type === "molecule");
  const copied = copy?.type === "molecule" ? copy : undefined;
  const carried = new Set(chemistryStereoRecords(copied));
  return chemistryStereoRecords(nativeMoleculeById(document, objectId)).filter((record) => !carried.has(record));
}

/**
 * The one warning for a fragment taken from a molecule (Copy, Cut and Copy As say it alike): said when the molecule's
 * `chemistry.stereochemistry` holds a record the fragment does not carry, or when the source stored with the molecule
 * (`storedSourceMayCarryStereo`) says anything of stereo and the fragment is a real part of it. It does not name or predict
 * which centres a part loses: it states the limit once. Undefined when nothing stored is left behind.
 */
function partStereoWarning(
  document: ChemDraftDocument,
  payload: ChemDraftSelectionClipboardPayload,
  objectId: string,
  mode: "copy" | "cut"
): string | undefined {
  const molecule = nativeMoleculeById(document, objectId);
  const copy = payload.objects.find((object) => object.id === objectId && object.type === "molecule");
  if (!molecule || copy?.type !== "molecule") return undefined;
  const realPart = copy.atoms.length < molecule.atoms.length;
  if (notCarriedStereoRecords(document, payload, objectId).length === 0 && !(realPart && storedSourceMayCarryStereo(molecule))) {
    return undefined;
  }
  return mode === "cut"
    ? "Cut part of a molecule: its stored stereochemistry is not carried by the cut part, which keeps only what is drawn"
    : "Copied part of a molecule: its stored stereochemistry stays with the whole molecule; the part keeps only what is drawn";
}

/**
 * Rotate 90 for a selection with molecule parts: the covered atoms of each molecule turn by the part transform the
 * drag handle uses (about the junction atom where there is one), and whole selected objects turn together. With no
 * part selected it is the whole-object Rotate 90.
 */
export function rotateSelection90(
  document: ChemDraftDocument,
  parts: readonly NativeMoleculeSelectionPart[]
): ChemDraftDocument {
  const scoped = partScopedSelection(document, parts);
  if (scoped.fragments.length === 0) return rotateSelectedDocumentObjects90(document);
  // The objects selected on their own turn, named outright: the selection (which also holds each part's molecule and
  // group) is neither read nor rewritten, so a part never turns its group.
  let next = scoped.document.selection.objectIds.length > 0
    ? rotateSelectedDocumentObjects90(document, scoped.document.selection.objectIds)
    : document;
  for (const fragment of scoped.fragments) {
    next = rotateNativeMoleculeParts(next, { ...fragment, kind: "parts" }, 90);
  }
  return next;
}

/**
 * The first requested part that names nothing in `document`: its molecule is missing, or an atom or bond it names is gone.
 * Checked on the parts as requested, before the lone-atom exception and before any fragment is dropped for being empty, so
 * a stale part is never promoted to its molecule, never filtered away, and never widens what Flip or Copy As act on.
 */
export function unresolvedSelectionPart(
  document: ChemDraftDocument,
  parts: readonly NativeMoleculeSelectionPart[]
): NativeMoleculeSelectionPart | undefined {
  return parts.find((part) => {
    const molecule = nativeMoleculeById(document, part.objectId);
    if (!molecule) return true;
    const atomIds = new Set(molecule.atoms.map((atom) => atom.id));
    const bondIds = new Set(molecule.bonds.map((bond) => bond.id));
    switch (part.kind) {
      case "atom":
        return !atomIds.has(part.atomId);
      case "bond":
        return !bondIds.has(part.bondId);
      case "ring":
        return part.atomIds.length === 0 || !part.atomIds.every((id) => atomIds.has(id));
      case "rings":
        return part.rings.length === 0 || !part.rings.every((ring) => ring.atomIds.length > 0 && ring.atomIds.every((id) => atomIds.has(id)));
      case "parts":
        return (part.atomIds.length === 0 && part.bondIds.length === 0) ||
          !part.atomIds.every((id) => atomIds.has(id)) || !part.bondIds.every((id) => bondIds.has(id));
    }
  });
}

/** Why Flip or Copy As refuses a selection whose part names nothing (`unresolvedSelectionPart`), or undefined when every part resolves. */
export function unresolvedSelectionPartRefusal(
  document: ChemDraftDocument,
  parts: readonly NativeMoleculeSelectionPart[],
  action: "Flip" | "Copy As"
): string | undefined {
  return unresolvedSelectionPart(document, parts) === undefined
    ? undefined
    : `${action} refused: a selected part of a molecule is no longer in the drawing`;
}

/**
 * The fragments that are only part of their molecule, and the objects that go whole: the selected ones, and a molecule
 * whose every atom the parts cover.
 *
 * Second named exception to the one coverage rule (the first is Clean Up, `selectionCoveredAtomIdsForCleanUp`): when the
 * selection is exactly one atom and nothing else, Flip and Copy As act on the whole molecule, as they did before they were
 * part-scoped. One atom has nothing to turn about itself, and "No selected object" would be untrue. "Nothing else" is read
 * on the part-scoped selection (`wholeCoverageSplit`), so the molecule's own enclosing group, which a click on the atom also
 * selects, is not something else: the molecule is acted on, and its group's other members are not.
 */
function partsAndWholes(document: ChemDraftDocument, parts: readonly NativeMoleculeSelectionPart[]) {
  const { scoped, whole, partial } = wholeCoverageSplit(document, parts);
  const selectedOnTheirOwn = scoped.document.selection.objectIds;
  const only = parts.length === 1 ? parts[0]! : undefined;
  if (only?.kind === "atom" && selectedOnTheirOwn.length === 0) {
    return { partial: [] as NativeMoleculeFragmentSelection[], wholeObjectIds: [only.objectId] };
  }
  return {
    partial: partial.filter((fragment) => fragment.atomIds.length > 0),
    wholeObjectIds: [...selectedOnTheirOwn, ...whole]
  };
}

/**
 * Flip Horizontal or Vertical for a selection with molecule parts, scoped as Rotate 90 is: the covered atoms of each
 * molecule mirror about the junction atom where there is one (else the middle of their bounds), and whole selected
 * objects flip together. A molecule the parts cover entirely flips as a whole object, which also mirrors what is stored
 * with it. With no part selected it is the whole-object flip. A part mirrored within its molecule is not a mirror image
 * of the molecule, so the commit guard reads its stereochemistry back and refuses one that changes it.
 */
export function flipSelection(
  document: ChemDraftDocument,
  parts: readonly NativeMoleculeSelectionPart[],
  axis: DocumentFlipAxis
): ChemDraftDocument {
  if (parts.length === 0) return flipSelectedDocumentObjects(document, axis);
  // A part that names nothing flips nothing, and never the molecule or the page in its place.
  if (unresolvedSelectionPart(document, parts) !== undefined) return document;
  const { partial, wholeObjectIds } = partsAndWholes(document, parts);
  // The whole objects are named outright, resolved down to their members and never up to a group: the selection is neither
  // read nor rewritten.
  let next = wholeObjectIds.length > 0 ? flipSelectedDocumentObjects(document, axis, wholeObjectIds) : document;
  for (const fragment of partial) next = mirrorNativeMoleculeAtoms(next, fragment, axis);
  return next;
}

/**
 * The molecules `flipSelection` mirrors as wholes, for the commit policy (`flipChemistry`): every molecule but those of which
 * only a part is mirrored. A part mirrored within its molecule is never a mirror image of it, even where, with the atom it
 * turns about on the axis, every atom lands where the whole molecule's mirror image puts it, and stored stereo records
 * are mirrored only with a whole molecule. Undefined when no part is mirrored alone (every molecule counts).
 */
export function moleculeIdsFlippedWhole(
  document: ChemDraftDocument,
  parts: readonly NativeMoleculeSelectionPart[]
): ReadonlySet<string> | undefined {
  if (parts.length === 0) return undefined;
  const { partial } = partsAndWholes(document, parts);
  if (partial.length === 0) return undefined;
  const alone = new Set(partial.map((fragment) => fragment.objectId));
  return new Set(document.pages.flatMap((page) => page.objects)
    .filter((object) => object.type === "molecule" && !alone.has(object.id)).map((object) => object.id));
}

/** The mirror counterpart of `rotateNativeMoleculeParts`. */
function mirrorNativeMoleculeAtoms(
  document: ChemDraftDocument,
  fragment: NativeMoleculeFragmentSelection,
  axis: DocumentFlipAxis
): ChemDraftDocument {
  const molecule = nativeMoleculeById(document, fragment.objectId);
  const target = { ...fragment, kind: "parts" as const };
  const bounds = molecule && nativeMoleculePartBounds(molecule, target);
  if (!molecule || !bounds) return document;
  // Flip Horizontal is left-right on the page, so mirror in page coordinates: a stored `rotation` turns the molecule's own
  // frame away from the page's axes. The pivot and every atom go to the page, reflect there, and come back.
  const mirrored = new Set(fragment.atomIds);
  const junction = nativeMoleculePartRotationPivot(molecule, target);
  // With no single junction atom the pivot is the centre of the selected atoms' box on the page, which a mirror in the
  // page's axes maps onto itself: the box in the molecule's own frame, turned to the page, would not be that box.
  const pagePlaces = molecule.atoms.filter((atom) => mirrored.has(atom.id)).map((atom) => transformPointForObject(molecule, atom));
  const center = junction ? transformPointForObject(molecule, junction) : pagePlaces.length > 0 ? {
    x: (Math.min(...pagePlaces.map((at) => at.x)) + Math.max(...pagePlaces.map((at) => at.x))) / 2,
    y: (Math.min(...pagePlaces.map((at) => at.y)) + Math.max(...pagePlaces.map((at) => at.y))) / 2
  } : transformPointForObject(molecule, { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
  const mirrorAtom = <Atom extends { x: number; y: number }>(atom: Atom): Atom => {
    const page = transformPointForObject(molecule, atom);
    const reflected = axis === "horizontal" ? { x: 2 * center.x - page.x, y: page.y } : { x: page.x, y: 2 * center.y - page.y };
    return { ...atom, ...inverseTransformPointForObject(molecule, reflected) };
  };
  // A stored `rotation` turns the drawing about the frame centre: keep it, or every unselected atom moves on screen.
  const moved = normalizeNativeMoleculeGeometry({
    ...molecule,
    atoms: molecule.atoms.map((atom) => mirrored.has(atom.id) ? mirrorAtom(atom) : atom)
  }, molecule.rotation !== 0);
  if (moved.atoms.every((atom, index) => atom.x === molecule.atoms[index]!.x && atom.y === molecule.atoms[index]!.y)) {
    return document;
  }
  return applyPatch(
    document,
    { op: "updateObject", objectId: molecule.id, changes: { ...moved, bonds: reconcileRingDoubleBondSides(molecule, moved) } },
    { now: phase4Timestamp }
  );
}

/** What Copy As reads a selection as: the drawing to export, the one stereo warning for each fragment, or a refusal. */
export interface CopyAsSelectionScope {
  /** The drawing as Copy As reads the selection. Undefined when `refusal` is set. */
  readonly document?: ChemDraftDocument;
  /** Said with the copy: a fragment cannot carry what is stored with its molecule (`partStereoWarning`). */
  readonly warnings: readonly string[];
  /** Why nothing is copied: a selected part cannot be built as a structure of its own. */
  readonly refusal?: string;
}

/**
 * The drawing as Copy As reads a selection with molecule parts, scoped as Copy is: each molecule with parts selected is
 * cut down to what the parts cover, with the marks on those atoms, and arrows that point at what was left out go too.
 * Selected objects stay selected. With no part selected, or parts that cover their molecules entirely, the molecules
 * are untouched. A fragment that cannot be built is refused: it is never replaced by its whole molecule, and a selection
 * that names nothing never becomes the whole page. A fragment that cannot carry the stereochemistry stored with its molecule
 * says so, once (`partStereoWarning`, as Copy says it).
 */
export function copyAsSelectionDocument(
  document: ChemDraftDocument,
  parts: readonly NativeMoleculeSelectionPart[]
): CopyAsSelectionScope {
  if (parts.length === 0) return { document, warnings: [] };
  const unresolved = unresolvedSelectionPartRefusal(document, parts, "Copy As");
  if (unresolved !== undefined) return { warnings: [], refusal: unresolved };
  const { partial, wholeObjectIds } = partsAndWholes(document, parts);
  const pageId = document.pages[0]!.id;
  const page = document.pages[0]!;
  const hosts = new Set(partial.map((fragment) => fragment.objectId));
  const payload = hosts.size > 0
    ? createSelectionClipboardPayload({ ...document, selection: { ...document.selection, objectIds: [] } }, partial)
    : undefined;
  const copied = new Map((payload?.objects ?? []).map((object) => [object.id, object]));
  const unbuilt = [...hosts].filter((objectId) => copied.get(objectId)?.type !== "molecule");
  if (unbuilt.length > 0) {
    return { warnings: [], refusal: "Copy As refused: the selected part of a molecule cannot be copied as a structure of its own" };
  }
  const warnings = payload === undefined ? [] : [...hosts].flatMap((objectId) => {
    const warning = partStereoWarning(document, payload, objectId, "copy");
    return warning === undefined ? [] : [warning];
  });
  const kept = new Map([...hosts].flatMap((objectId) => {
    const molecule = copied.get(objectId);
    return molecule?.type === "molecule"
      ? [[objectId, new Set([...molecule.atoms, ...molecule.bonds].map((item) => item.id))] as const]
      : [];
  }));
  const leftOut = (anchor: Anchor) => {
    const ids = anchor.objectId === undefined ? undefined : kept.get(anchor.objectId);
    const id = anchor.kind === "atom" ? anchor.atomId : anchor.kind === "bond" ? anchor.bondId : undefined;
    return ids !== undefined && id !== undefined && !ids.has(id);
  };
  const objects = page.objects.flatMap((object): DocumentObject[] => {
    if (hosts.has(object.id)) return [copied.get(object.id)!];
    if (object.type === "electron-mark" && leftOut(object.anchor)) return [];
    if (object.type === "mechanism-arrow" && [object.source, object.target].some(leftOut)) return [];
    if (object.type === "reaction-arrow" && [object.start, object.end].some(leftOut)) return [];
    return [copied.get(object.id) ?? object];
  });
  const present = new Set(objects.map((object) => object.id));
  const objectIds = [...new Set([...wholeObjectIds, ...hosts])].filter((objectId) => present.has(objectId));
  // Parts were selected, so an empty selection is not "copy everything": nothing here can be copied.
  if (objectIds.length === 0) return { warnings: [], refusal: "Copy As refused: the selected part cannot be copied as a structure of its own" };
  return {
    document: {
      ...document,
      pages: [{ ...page, objects }, ...document.pages.slice(1)],
      selection: { ...document.selection, pageId, objectIds }
    },
    warnings
  };
}

/**
 * Build the warning-action scope from the selection encoding. A selected native part must
 * remain narrower than its host molecule even though the policy also stores that molecule's
 * object id; otherwise a cross-molecule part selection silently becomes a whole-object action.
 */
export function nativeWarningSuppressionScopeForSelection(
  document: ChemDraftDocument,
  parts: readonly NativeMoleculeSelectionPart[],
  clickedObjectId: string,
  targetKind: "object" | NativeMoleculeSelectionPart["kind"],
  preserveMultiSelection: boolean
): NativeWarningSuppressionScope[] {
  const objectIds = preserveMultiSelection ? document.selection.objectIds : [clickedObjectId];
  const partsByObjectId = new Map<string, NativeMoleculeSelectionPart[]>();
  for (const part of parts) {
    const current = partsByObjectId.get(part.objectId) ?? [];
    current.push(part);
    partsByObjectId.set(part.objectId, current);
  }

  const scope: NativeWarningSuppressionScope[] = [];
  for (const objectId of objectIds) {
    const molecule = findDocumentObject(document, objectId);
    if (molecule?.type !== "molecule") {
      continue;
    }

    const selectedParts = partsByObjectId.get(objectId) ?? [];
    if (!preserveMultiSelection && targetKind === "object") {
      scope.push({ objectId });
      continue;
    }
    if (selectedParts.length === 0) {
      if (preserveMultiSelection) {
        scope.push({ objectId });
      }
      continue;
    }

    const atomIds = [...new Set(selectedParts.flatMap((part) => nativeSelectionCoveredAtomIds(molecule, part)))];
    if (atomIds.length > 0) {
      scope.push({ objectId, atomIds });
    }
  }
  return scope;
}

/**
 * Collapse the selected molecule parts into one fragment per molecule — the shape the clipboard
 * and the fragment delete both take. A ring contributes its atoms and bonds; a lone selected atom
 * or bond is a one-element fragment. Selecting parts of two molecules yields two fragments.
 */
export function nativeMoleculeFragmentSelections(
  parts: readonly NativeMoleculeSelectionPart[]
): NativeMoleculeFragmentSelection[] {
  const byObjectId = new Map<string, { objectId: string; atomIds: string[]; bondIds: string[] }>();
  const fragmentFor = (objectId: string) => {
    const existing = byObjectId.get(objectId);
    if (existing) {
      return existing;
    }
    const created = { objectId, atomIds: [], bondIds: [] };
    byObjectId.set(objectId, created);
    return created;
  };

  for (const part of parts) {
    const fragment = fragmentFor(part.objectId);
    switch (part.kind) {
      case "atom":
        fragment.atomIds.push(part.atomId);
        break;
      case "bond":
        fragment.bondIds.push(part.bondId);
        break;
      case "ring":
        fragment.atomIds.push(...part.atomIds);
        fragment.bondIds.push(...part.bondIds);
        break;
      case "rings":
        for (const ring of part.rings) {
          fragment.atomIds.push(...ring.atomIds);
          fragment.bondIds.push(...ring.bondIds);
        }
        break;
      case "parts":
        fragment.atomIds.push(...part.atomIds);
        fragment.bondIds.push(...part.bondIds);
        break;
    }
  }

  return [...byObjectId.values()].map((fragment) => ({
    objectId: fragment.objectId,
    atomIds: [...new Set(fragment.atomIds)],
    bondIds: [...new Set(fragment.bondIds)]
  }));
}

export function nativeSelectionBondIds(part: NativeMoleculeSelectionPart | undefined): string[] {
  if (part?.kind === "bond") {
    return [part.bondId];
  }

  return part?.kind === "parts" ? [...part.bondIds] : [];
}

export function nativeSelectionColorTarget(
  part: NativeMoleculeSelectionPart | undefined
): ToolbarColorSelection["moleculePart"] {
  return part?.kind === "ring" || part?.kind === "rings" ? undefined : part;
}

export function nativeTransformableSelectionPart(
  part: NativeMoleculeSelectionPart | undefined
): NativeMoleculeTransformableSelectionPart | undefined {
  return part?.kind === "ring" || part?.kind === "rings" ? undefined : part;
}

/**
 * What Delete removes of each selected part: the part itself, and for a selected ring (or rings) its own atoms and bonds
 * as a fragment. A ring is not a drag or handle target (`nativeTransformableSelectionPart`), but it is not nothing either:
 * left out of the delete targets it left its molecule selected whole, and Delete took the whole substituted molecule.
 */
export function nativeDeleteTargetsFromParts(
  parts: readonly NativeMoleculeSelectionPart[]
): NativeMoleculeTransformableSelectionPart[] {
  return parts.flatMap((part): NativeMoleculeTransformableSelectionPart[] => {
    if (part.kind !== "ring" && part.kind !== "rings") return [part];
    const rings = nativeRingSelectionItems(part);
    return [{ objectId: part.objectId, kind: "parts",
      atomIds: [...new Set(rings.flatMap((ring) => [...ring.atomIds]))],
      bondIds: [...new Set(rings.flatMap((ring) => [...ring.bondIds]))] }];
  });
}

function toggledSelectionIds(ids: readonly string[], id: string): string[] {
  return ids.includes(id)
    ? ids.filter((candidate) => candidate !== id)
    : [...ids, id];
}

function nativeSelectionFromIds(
  objectId: string,
  atomIds: readonly string[],
  bondIds: readonly string[]
): NativeMoleculeSelectionPart | undefined {
  if (atomIds.length === 0 && bondIds.length === 0) {
    return undefined;
  }

  if (atomIds.length === 1 && bondIds.length === 0) {
    return { objectId, kind: "atom", atomId: atomIds[0] };
  }

  if (atomIds.length === 0 && bondIds.length === 1) {
    return { objectId, kind: "bond", bondId: bondIds[0] };
  }

  return { objectId, kind: "parts", atomIds: [...atomIds], bondIds: [...bondIds] };
}

export function nativeSelectionWithHitToggled(
  currentPart: NativeMoleculeSelectionPart | undefined,
  objectId: string,
  hit: NativeMoleculeDeleteHit
): NativeMoleculeSelectionPart | undefined {
  const compatibleCurrentPart = currentPart?.objectId === objectId ? currentPart : undefined;
  const atomIds = nativeSelectionAtomIds(compatibleCurrentPart);
  const bondIds = nativeSelectionBondIds(compatibleCurrentPart);

  return hit.kind === "atom"
    ? nativeSelectionFromIds(objectId, toggledSelectionIds(atomIds, hit.atomId), bondIds)
    : nativeSelectionFromIds(objectId, atomIds, toggledSelectionIds(bondIds, hit.bondId));
}

export function nativeMoleculeSelectionDragIntent(
  document: ChemDraftDocument,
  objectId: string,
  selectedPart: NativeMoleculeSelectionPart | undefined,
  hit: NativeMoleculeDeleteHit | undefined
): NativeMoleculeSelectionDragIntent {
  if (!hit) {
    return { kind: "none" };
  }

  const selectableObjectId = promoteDocumentObjectIdsToSelectableGroups(
    document.pages[0]?.objects ?? [],
    [objectId]
  )[0] ?? objectId;
  if (selectableObjectId !== objectId) {
    return { kind: "whole-object" };
  }

  if (isWholeNativeMoleculeSelected(document, objectId, selectedPart)) {
    return { kind: "whole-object" };
  }

  const currentPart = selectedPart?.objectId === objectId ? selectedPart : undefined;
  const molecule = nativeMoleculeById(document, objectId);
  // Dragging from an endpoint atom of a selected bond should move the whole selected fragment,
  // matching the visible selection — so use the same context-aware containment as right-click.
  const withinSelection = currentPart !== undefined && (
    molecule
      ? nativeSelectionContextContainsHit(molecule, currentPart, hit)
      : nativeSelectionContainsHit(currentPart, hit)
  );
  if (withinSelection && currentPart && currentPart.kind !== "ring" && currentPart.kind !== "rings") {
    return { kind: "native-part", target: currentPart };
  }

  if (hit.kind === "atom") {
    return { kind: "native-part", target: nativeSelectionFromHit(objectId, hit) };
  }

  return { kind: "none" };
}

export function nativeSelectionIncludesAtom(part: NativeMoleculeSelectionPart | undefined, atomId: string): boolean {
  if (part?.kind === "atom") {
    return part.atomId === atomId;
  }

  return part?.kind === "parts" && part.atomIds.includes(atomId);
}

export function nativeSelectionIncludesBond(part: NativeMoleculeSelectionPart | undefined, bondId: string): boolean {
  if (part?.kind === "bond") {
    return part.bondId === bondId;
  }

  return part?.kind === "parts" && part.bondIds.includes(bondId);
}

export function nativeSelectionRenderKey(part: NativeMoleculeSelectionPart | undefined): string {
  if (!part) {
    return "none";
  }

  if (part.kind === "atom") {
    return `atom:${part.atomId}`;
  }

  if (part.kind === "bond") {
    return `bond:${part.bondId}`;
  }

  if (part.kind === "ring") {
    return `ring:${part.ringKey}`;
  }

  if (part.kind === "rings") {
    return `rings:${part.rings.map((ring) => ring.ringKey).join(",")}`;
  }

  return `parts:a=${part.atomIds.join(",")};b=${part.bondIds.join(",")}`;
}

export function nativeMoleculeSelectionHasVisibleTargets(
  object: MoleculeObject,
  selected: boolean,
  selectedPart: NativeMoleculeSelectionPart | undefined
): boolean {
  if (selected && selectedPart?.objectId !== object.id) {
    return object.atoms.length > 0 || object.bonds.length > 0;
  }

  if (!selectedPart || selectedPart.objectId !== object.id) {
    return false;
  }

  return (
    object.atoms.some((atom) => nativeSelectionIncludesAtom(selectedPart, atom.id)) ||
    object.bonds.some((bond) => nativeSelectionIncludesBond(selectedPart, bond.id))
  );
}

function nativeSelectionContainsHit(
  part: NativeMoleculeSelectionPart,
  hit: NativeMoleculeDeleteHit
): boolean {
  if (hit.kind === "atom") {
    return nativeSelectionIncludesAtom(part, hit.atomId);
  }

  return nativeSelectionIncludesBond(part, hit.bondId);
}

/**
 * Whether a hit belongs to the selected fragment, not just the raw primitive list: an atom the selection covers
 * (`nativeSelectionCoveredAtomIds`, so both ends of a bond selected with neither end) is inside it, and a right-click
 * or drag there keeps the selection. The strict `nativeSelectionContainsHit` stays for primitive-identity callers
 * (e.g. delete).
 */
export function nativeSelectionContextContainsHit(
  molecule: MoleculeObject,
  part: NativeMoleculeSelectionPart,
  hit: NativeMoleculeDeleteHit
): boolean {
  if (part.kind === "ring" || part.kind === "rings") {
    return nativeRingSelectionItems(part).some(ring =>
      hit.kind === "atom" ? ring.atomIds.includes(hit.atomId) : ring.bondIds.includes(hit.bondId));
  }
  if (nativeSelectionContainsHit(part, hit)) {
    return true;
  }

  return hit.kind === "atom" && nativeSelectionCoveredAtomIds(molecule, part).includes(hit.atomId);
}

/** The molecule object for `objectId`, or undefined when it is not an editable molecule. */
function nativeMoleculeById(document: ChemDraftDocument, objectId: string): MoleculeObject | undefined {
  const object = findDocumentObject(document, objectId);
  return object?.type === "molecule" ? object : undefined;
}

export function isWholeNativeMoleculeSelected(
  document: ChemDraftDocument,
  objectId: string,
  selectedPart: NativeMoleculeSelectionPart | undefined
): boolean {
  const selectedObjectIds = resolveGroupedDocumentObjectIds(
    document.pages[0]?.objects ?? [],
    document.selection.objectIds
  );
  return selectedObjectIds.includes(objectId) && selectedPart?.objectId !== objectId;
}
