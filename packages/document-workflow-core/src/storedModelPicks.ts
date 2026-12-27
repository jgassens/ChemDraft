// A molecule the page shows as its stored 3D model alone is an ordinary object of the page, picked and measured by
// the model it shows, never by its hidden drawing (docs/architecture/model3d-storage.md). These answer what the page
// draws: the same reads as `planPageSvgRender`, laid out once per record. A page without models pays one key lookup per
// molecule, once per object list.

import { MODEL3D_KEY, createEmptyDocument, type DocumentObject, type MoleculeObject } from "@chemdraft/chem-core";
import {
  shownStoredModel3d, storedModel3dDrawnBounds, storedModel3dHidesDrawing, storedModel3dOnPage, storedModel3dShapeHit,
  type LayoutBounds
} from "@chemdraft/layout-engine";
import type { PagePoint } from "./shared";

/** Screen pixels a press may miss a stored model's drawn shape by, as it may miss a bond (`BOND_HIT_SCREEN_PX`). */
export const STORED_MODEL_HIT_SCREEN_PX = 8;

/** Whether a molecule holds a stored 3D model record, current or not: one key lookup. */
export function holdsStoredModel3d(object: DocumentObject): object is MoleculeObject {
  if (object.type !== "molecule") return false;
  const unknown = object.compatibility?.unknown;
  return unknown !== undefined && Object.hasOwn(unknown, MODEL3D_KEY);
}

// A live view can hide a drawing before the molecule holds a record that says so (a model still opening). Picks go by
// what is shown, so the view names the molecule as it shows it. Pictures and measures (below) go by the document.
const standIns = new WeakMap<DocumentObject, MoleculeObject>();
let standInRevision = 0;

/** Picks see `molecule` (this very object) as `shown`, until called again with `shown` undefined. */
export function setShownStoredModel3d(molecule: MoleculeObject, shown: MoleculeObject | undefined): void {
  if (standIns.get(molecule) === shown) return;
  if (shown) standIns.set(molecule, shown);
  else standIns.delete(molecule);
  standInRevision += 1;
}

const asShown = (object: DocumentObject): DocumentObject => standIns.get(object) ?? object;

/**
 * Whether the page shows `object` as its 3D model alone: its drawing is not drawn, so nothing may edit it.
 * A plain boolean, not a type guard: its false branch still holds molecules.
 */
export function moleculeDrawingHidden(object: DocumentObject): boolean {
  const shown = asShown(object);
  return holdsStoredModel3d(shown) && storedModel3dHidesDrawing(shown);
}

/** The model's drawn bounds of a molecule shown as its model alone; undefined for any other object. */
export function hiddenDrawingModelBounds(object: DocumentObject): LayoutBounds | undefined {
  return holdsStoredModel3d(object) && storedModel3dHidesDrawing(object) ? storedModel3dDrawnBounds(object) : undefined;
}

interface ObjectsModels {
  /** Molecules with a shown model, back to front. */
  shown: readonly { molecule: MoleculeObject; layerIndex: number; hidesDrawing: boolean }[];
  hiddenDrawingIds: ReadonlySet<string>;
  hiddenMarkIds?: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();
const anchorPage = createEmptyDocument({ title: "Stored models", now: "2026-01-01T00:00:00.000Z" }).pages[0]!;
// Page object arrays are immutable snapshots: a pointer move asks again about the same array.
const objectsModels = new WeakMap<readonly DocumentObject[], { revision: number; models: ObjectsModels | null }>();

function modelsOf(objects: readonly DocumentObject[]): ObjectsModels | undefined {
  const known = objectsModels.get(objects);
  if (known?.revision === standInRevision) return known.models ?? undefined;
  let found: ObjectsModels | null = null;
  objects.forEach((pageObject, layerIndex) => {
    const object = asShown(pageObject);
    if (!holdsStoredModel3d(object)) return;
    const record = shownStoredModel3d(object);
    if (!record) return;
    found ??= { shown: [], hiddenDrawingIds: new Set() };
    const hidesDrawing = record.show === "3d";
    (found.shown as { molecule: MoleculeObject; layerIndex: number; hidesDrawing: boolean }[])
      .push({ molecule: object, layerIndex, hidesDrawing });
    if (hidesDrawing) (found.hiddenDrawingIds as Set<string>).add(object.id);
  });
  objectsModels.set(objects, { revision: standInRevision, models: found });
  return found ?? undefined;
}

/** Whether any molecule in `objects` shows a stored model: without one, nothing on the page covers a drawing. */
export function pageShowsStoredModels(objects: readonly DocumentObject[]): boolean {
  return modelsOf(objects) !== undefined;
}

/** The ids of the molecules in `objects` shown as their model alone. */
export function hiddenDrawingMoleculeIds(objects: readonly DocumentObject[]): ReadonlySet<string> {
  return modelsOf(objects)?.hiddenDrawingIds ?? NONE;
}

/** The electron marks in `objects` the page leaves out with a drawing shown as its model alone (`hiddenByStoredModels`). */
export function storedModelHiddenMarkIds(objects: readonly DocumentObject[]): ReadonlySet<string> {
  const models = modelsOf(objects);
  if (!models?.hiddenDrawingIds.size) return NONE;
  models.hiddenMarkIds ??= storedModel3dOnPage({ ...anchorPage, objects: objects.map(asShown) })?.hiddenMarkIds ?? NONE;
  return models.hiddenMarkIds;
}

/**
 * The front-most molecule whose drawn model is within `slack` page units of `point` (its balls, sticks and card, not
 * its whole box), with its layer, or undefined. `onlyHidden` keeps to models that stand in for their drawing.
 */
export function storedModelAtPoint(
  objects: readonly DocumentObject[],
  point: PagePoint,
  slack: number,
  onlyHidden = false
): { objectId: string; layerIndex: number; hidesDrawing: boolean } | undefined {
  const models = modelsOf(objects);
  if (!models) return undefined;
  for (let index = models.shown.length - 1; index >= 0; index -= 1) {
    const { molecule, layerIndex, hidesDrawing } = models.shown[index]!;
    if (onlyHidden && !hidesDrawing) continue;
    const record = shownStoredModel3d(molecule);
    if (record && storedModel3dShapeHit(molecule, record, point, slack)) return { objectId: molecule.id, layerIndex, hidesDrawing };
  }
  return undefined;
}
