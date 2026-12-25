import {
  MODEL3D_KEY, model3dDrawingCenter, model3dDrawingTurn, readModel3d,
  type Model3dQuaternion, type Model3dReadonly, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { transformPointForObject, type PageSvgElementFragment, type PageSvgFragment } from "./index";
import { layoutModel3D, type Model3DLayout, type Model3DView } from "./model3d";

// Joins the 3D model stored in a molecule (chem-core model3d.ts) to the code that draws one (./model3d).
// Positions, bonds and charges come from the record alone; nothing here computes chemistry.

export type StoredModel3dRecord = Model3dReadonly<Model3dRecordV1>;

/** What the page is drawn on: far atoms fade toward `color` (hex RGB). */
export interface Model3dPaper { color: string; dark: boolean }

export const whiteModel3dPaper: Readonly<Model3dPaper> = Object.freeze({ color: "#ffffff", dark: false });

/** A stored model that may be drawn, or why it may not. */
export type StoredModel3d =
  | { record: StoredModel3dRecord; warning?: never }
  | { record?: never; warning: { code: "model3d-outdated" | "model3d-unreadable"; message: string } };

// Reading compares the record with the whole drawing, and a page is planned on every edit.
const reads = new WeakMap<MoleculeObject, StoredModel3d>();

/** The model stored in `molecule`, or undefined (at the cost of one key lookup) when it has none. */
export function storedModel3d(molecule: MoleculeObject): StoredModel3d | undefined {
  const unknown = molecule.compatibility?.unknown;
  if (!unknown || !Object.hasOwn(unknown, MODEL3D_KEY)) return undefined;
  let stored = reads.get(molecule);
  if (!stored) {
    stored = readStored(molecule);
    reads.set(molecule, stored);
  }
  return stored;
}

function readStored(molecule: MoleculeObject): StoredModel3d {
  const read = readModel3d(molecule);
  if (read.status === "current" && drawingPlacement(molecule, read.model)) return { record: read.model };
  if (read.status === "outdated") {
    return { warning: { code: "model3d-outdated", message: `The stored 3D model is out of date and is not drawn. ${read.reason}` } };
  }
  const reason = read.status === "unreadable" ? read.reason : "Its positions or size are too large or too small to draw.";
  return { warning: { code: "model3d-unreadable", message: `The stored 3D model is not drawn. ${reason}` } };
}

/** `left` times `right`: `right` acts first. */
function product(left: Model3dQuaternion, right: Model3dQuaternion): Model3dQuaternion {
  return {
    w: left.w * right.w - left.x * right.x - left.y * right.y - left.z * right.z,
    x: left.w * right.x + left.x * right.w + left.y * right.z - left.z * right.y,
    y: left.w * right.y - left.x * right.z + left.y * right.w + left.z * right.x,
    z: left.w * right.z + left.x * right.y - left.y * right.x + left.z * right.w
  };
}

/**
 * Where the model sits now: the stored view, turned, flipped and scaled as the drawing has been since.
 * Undefined for numbers `layoutModel3D` would replace or drop, which would draw another shape.
 */
function drawingPlacement(molecule: MoleculeObject, record: StoredModel3dRecord):
  Pick<Model3DView, "rotation" | "center" | "unitsPerAngstrom"> | undefined {
  const { rotation: r, scale } = model3dDrawingTurn(record, molecule);
  const { view } = record;
  const middle = model3dDrawingCenter(molecule);
  // The offset turns in the view frame, where y points up; its depth is dropped.
  const x = view.offset.x, y = -view.offset.y;
  const right = (1 - 2 * (r.y * r.y + r.z * r.z)) * x + 2 * (r.x * r.y - r.w * r.z) * y;
  const up = 2 * (r.x * r.y + r.w * r.z) * x + (1 - 2 * (r.x * r.x + r.z * r.z)) * y;
  // `rotation` turns the object's frame when the page is painted, clockwise. Turning the model with it,
  // not its finished shapes, keeps the letters upright and the light where it is.
  const center = transformPointForObject(molecule, { x: middle.x + scale * right, y: middle.y - scale * up });
  const half = -molecule.rotation * Math.PI / 360;
  const frame = { w: Math.cos(half), x: 0, y: 0, z: Math.sin(half) };
  const unitsPerAngstrom = view.unitsPerAngstrom * scale;
  const drawable = unitsPerAngstrom >= 1e-6 && unitsPerAngstrom <= 1e12
    && Math.max(Math.abs(center.x), Math.abs(center.y)) <= 1e12
    && record.coords3d.every(value => Math.abs(value) <= 1e6);
  return drawable ? { rotation: product(frame, product(r, view.rotation)), center, unitsPerAngstrom } : undefined;
}

/**
 * The shapes of the model `record` of `molecule` and their bounds, in page units. `record` must be
 * current for the molecule (`storedModel3d`). In `atoms`, an id is the atom's index in the record.
 * Every key and gradient id starts with the molecule's id and names the atom or bond it draws, so
 * two models share none and a shape keeps its own while the model turns.
 */
export function layoutStoredModel3d(molecule: MoleculeObject, record: StoredModel3dRecord,
  paper: Readonly<Model3dPaper> = whiteModel3dPaper): Model3DLayout | undefined {
  const placement = drawingPlacement(molecule, record);
  if (!placement) return undefined;
  const { atoms, bonds, coords3d, settings } = record;
  const isHydrogen = (element: string) => element === "H" || element === "D" || element === "T";
  const layout = layoutModel3D({
    atoms: atoms.map((atom, index) => ({
      id: String(index),
      element: atom.element,
      formalCharge: atom.formalCharge,
      position: { x: coords3d[index * 3]!, y: coords3d[index * 3 + 1]!, z: coords3d[index * 3 + 2]! },
      parentAtomId: atom.parent !== undefined && isHydrogen(atom.element) ? String(atom.parent) : undefined
    })),
    bonds: bonds.map(([a, b, order]) => ({ a: String(a), b: String(b), order })),
    // Hiding the hydrogens of H2 would leave nothing on the page.
    settings: atoms.every(atom => isHydrogen(atom.element)) ? { ...settings, hydrogens: "all" } : settings,
    view: { ...placement, dark: paper.dark, paper: paper.color },
    idPrefix: `model3d-${molecule.id}`
  });
  return { ...layout, fragments: withStableIds(layout.fragments, `model3d-${molecule.id}`) };
}

/**
 * Shape keys carry `prefix`, and each gradient is named after the one shape it paints. `layoutModel3D`
 * numbers gradients in drawing order, so a bond cut in one more piece would rename all later ones.
 */
function withStableIds(fragments: readonly PageSvgElementFragment[], prefix: string): PageSvgElementFragment[] {
  const names = new Map<string, string>();
  const gradientOf = (value: unknown) => typeof value === "string" && value.startsWith("url(#") ? value.slice(5, -1) : undefined;
  const collect = (fragment: PageSvgFragment) => {
    if (fragment.kind === "text") return;
    const id = gradientOf(fragment.attrs.fill) ?? gradientOf(fragment.attrs.stroke);
    // The numbered id already spells any molecule id in characters an SVG id may have.
    if (id !== undefined && !names.has(id)) names.set(id, `${id.replace(/-g\d+$/, "")}-${fragment.key}-paint`);
    fragment.children.forEach(collect);
  };
  fragments.forEach(collect);
  const renamed = (fragment: PageSvgFragment): PageSvgFragment => {
    if (fragment.kind === "text") return { ...fragment, key: `${prefix}-${fragment.key}` };
    const attrs = { ...fragment.attrs };
    const own = typeof attrs.id === "string" ? names.get(attrs.id) : undefined;
    if (own !== undefined) attrs.id = own;
    for (const paint of ["fill", "stroke"]) {
      const id = gradientOf(attrs[paint]);
      if (id !== undefined) attrs[paint] = `url(#${names.get(id)!})`;
    }
    const children = own === undefined ? fragment.children.map(renamed)
      : fragment.children.map((stop, index) => ({ ...stop, key: `${own}-stop${index}` }));
    return { ...fragment, key: own ?? `${prefix}-${fragment.key}`, attrs, children };
  };
  return fragments.map(fragment => renamed(fragment) as PageSvgElementFragment);
}
