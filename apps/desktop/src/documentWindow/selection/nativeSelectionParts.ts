import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { nativeMoleculeRings } from "@chemdraft/layout-engine";
import {
  type NativeMoleculeDeleteHit, type NativeMoleculeFragmentSelection, type NativeWarningSuppressionScope, type ToolbarColorSelection,
  promoteDocumentObjectIdsToSelectableGroups, resolveGroupedDocumentObjectIds
} from "../../documentWorkflow";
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

/** Every atom a selection part covers, including the endpoints of selected bonds. */
export function nativeSelectionCoveredAtomIds(molecule: MoleculeObject, part: NativeMoleculeSelectionPart): string[] {
  const bondEndpointIds = (bondIds: readonly string[]): string[] =>
    bondIds.flatMap((bondId) => {
      const bond = molecule.bonds.find((candidate) => candidate.id === bondId);
      return bond ? [bond.fromAtomId, bond.toAtomId] : [];
    });
  switch (part.kind) {
    case "atom":
      return [part.atomId];
    case "bond":
      return bondEndpointIds([part.bondId]);
    case "ring":
      return [...part.atomIds];
    case "rings":
      return [...new Set(part.rings.flatMap((ring) => [...ring.atomIds]))];
    case "parts":
      return [...new Set([...part.atomIds, ...bondEndpointIds(part.bondIds)])];
  }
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
 * Whether a hit belongs to the *visible* selected fragment, not just the raw primitive list.
 * The selection blob draws each selected bond's endpoint atoms as selected (see the
 * `selectedAtomIds.add(bond.fromAtomId/.toAtomId)` expansion in the molecule renderer), so a
 * right-click or drag that lands on such an endpoint atom should be treated as inside the
 * selection — even though the atom id is not explicitly stored in `part.atomIds`. The strict
 * `nativeSelectionContainsHit` stays for primitive-identity callers (e.g. delete).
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

  if (hit.kind === "atom") {
    return molecule.bonds.some(
      (bond) =>
        nativeSelectionIncludesBond(part, bond.id) &&
        (bond.fromAtomId === hit.atomId || bond.toAtomId === hit.atomId)
    );
  }

  return false;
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
