import {
  MODEL3D_KEY, drawnLabelBondSide, model3dDrawingCenter, model3dDrawingTurn, moleculeBeforeTilt, nativeDrawingStyleFromObjectStyle, readModel3d,
  type DocumentObject, type DocumentPage, type ElectronMarkObject, type Model3dQuaternion, type Model3dReadonly,
  type Model3dRecordV1, type MoleculeAtom, type MoleculeObject
} from "@chemdraft/chem-core";
import {
  atomDisplayLabelPlacement, electronMarkAssociationRadiusPx, nativeBondOrderResolution,
  recordedLabelBondSide, transformPointForObject, type LayoutBounds, type LayoutPoint,
  type PageSvgElementFragment, type PageSvgFragment, type PageSvgRenderWarning
} from "./index";
import { createModel3DProjection, layoutModel3D, type Model3DInput, type Model3DLayout, type Model3DView } from "./model3d";
import { element } from "./model3d/elements";
import { nativeAtomLabelReading, nativeAtomLabelStandIn, type AtomLabelAnchor } from "./labelGrammar";

// Joins the 3D model stored in a molecule (chem-core model3d.ts) to the code that draws one (./model3d).
// Positions, bonds and charges come from the record alone; nothing here computes chemistry.

export type StoredModel3dRecord = Model3dReadonly<Model3dRecordV1>;

/** What the page is drawn on: far atoms fade toward `color` (hex RGB). */
export interface Model3dPaper { color: string; dark: boolean }

export const whiteModel3dPaper: Readonly<Model3dPaper> = Object.freeze({ color: "#ffffff", dark: false });

// A record comes from a file, so it must not stall the page. Whether a model is drawn depends on the record alone
// (atoms, bonds, scale and place), never on the turn, the style or the paper, so none vanishes while turned or restyled.
/** The 3D engine refuses more than 999. */
const MAX_DRAWN_ATOMS = 1000;
/** Pairs of atoms closer than this, in Å: about one per atom at most in a molecule, nearly all of them bonds to H. */
const CROWDED_ANGSTROM = 1.2;
const CROWDED_PAIRS_PER_ATOM = 1;
/** More of them, for a molecule so small that a few H pressed together pass one per atom. */
const CROWDED_SPARE_PAIRS = 10;
/** A bond other than a single one is drawn as two or three rails or many dashes, so it counts twice below. */
const bondCost = (order: string) => order === "single" ? 1 : 2;
/** Bonds, so counted: 999 close-packed atoms have under 6,000 nearest-neighbor bonds. */
const MAX_BOND_COST = 7000;
/** Time also grows with length. Only what passes this (Å) is summed, or a cluster's many ordinary bonds would add up. */
const LONG_BOND_ANGSTROM = 3.5;
/** That sum, with each bond's cost squared, as long dashes are slowest: cesium, at 5.3 Å, has about 6,300 in 999 atoms. */
const MAX_EXCESS_ANGSTROM = 7000;
/** In page units: a model narrower than this, or farther from its drawing, cannot be seen. */
const SMALLEST_SEEN = 2;
const FARTHEST_SEEN = 100_000;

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
  if (read.status === "outdated") {
    return { warning: { code: "model3d-outdated", message: `The stored 3D model is out of date and is not drawn. ${read.reason}` } };
  }
  const reason = read.status === "current" ? whyNotDrawn(molecule, read.model)
    : read.status === "unreadable" ? read.reason : "It could not be read.";
  if (read.status === "current" && reason === undefined) return { record: read.model };
  return { warning: { code: "model3d-unreadable", message: `The stored 3D model is not drawn. ${reason}` } };
}

function whyNotDrawn(molecule: MoleculeObject, record: StoredModel3dRecord): string | undefined {
  if (record.atoms.length > MAX_DRAWN_ATOMS) return "It has more than 1,000 atoms.";
  const placement = drawingPlacement(molecule, record);
  if (!placement) return "Its positions or size are too large or too small to draw.";
  const middle = transformPointForObject(molecule, model3dDrawingCenter(molecule));
  if (Math.hypot(placement.center.x - middle.x, placement.center.y - middle.y) > FARTHEST_SEEN) {
    return "It lies too far from the drawing to be seen.";
  }
  if (crowded(record.coords3d)) return "Its atoms are packed more tightly than in any molecule.";
  if (record.bonds.reduce((sum, [, , order]) => sum + bondCost(order), 0) > MAX_BOND_COST) return "It has too many bonds to draw quickly.";
  if (excessAngstroms(record) > MAX_EXCESS_ANGSTROM) return "Its bonds reach too far past the length of chemical bonds, taken together.";
  if (across(record) * placement.unitsPerAngstrom < SMALLEST_SEEN) return "It is too small to be seen.";
  return undefined;
}

/** How much longer than `LONG_BOND_ANGSTROM` the bonds are in all, with each added H's way to its parent. */
function excessAngstroms({ atoms, bonds, coords3d }: StoredModel3dRecord): number {
  const excess = (a: number, b: number) => Math.max(0, Math.hypot(coords3d[a * 3]! - coords3d[b * 3]!,
    coords3d[a * 3 + 1]! - coords3d[b * 3 + 1]!, coords3d[a * 3 + 2]! - coords3d[b * 3 + 2]!) - LONG_BOND_ANGSTROM);
  const pair = (a: number, b: number) => `${Math.min(a, b)} ${Math.max(a, b)}`;
  // An H's way to its parent that is also a listed bond is one stick, not two.
  const listed = new Set(bonds.map(([a, b]) => pair(a, b)));
  return bonds.reduce((sum, [a, b, order]) => sum + bondCost(order) ** 2 * excess(a, b), 0)
    + atoms.reduce((sum, { element, parent }, index) => sum +
      (parent !== undefined && isHydrogen(element) && !listed.has(pair(index, parent)) ? excess(index, parent) : 0), 0);
}

/** The widest side, in Å, of the box around the atoms' van der Waals spheres. */
function across({ atoms, coords3d }: StoredModel3dRecord): number {
  const radii = atoms.map(atom => element(atom.element, "space-filling", false).radius);
  return Math.max(...[0, 1, 2].map(axis => {
    let low = Infinity, high = -Infinity;
    radii.forEach((radius, index) => {
      low = Math.min(low, coords3d[index * 3 + axis]! - radius);
      high = Math.max(high, coords3d[index * 3 + axis]! + radius);
    });
    return high - low;
  }));
}

/** Whether more pairs of atoms are close than any molecule has, counted over a grid and only that far. */
function crowded(coords: readonly number[]): boolean {
  const most = CROWDED_PAIRS_PER_ATOM * coords.length / 3 + CROWDED_SPARE_PAIRS;
  const cells = new Map<string, number[]>();
  let pairs = 0;
  for (let at = 0; at < coords.length; at += 3) {
    const [x, y, z] = [coords[at]!, coords[at + 1]!, coords[at + 2]!];
    const [i, j, k] = [x, y, z].map(value => Math.floor(value / CROWDED_ANGSTROM)) as [number, number, number];
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
      for (const other of cells.get(`${i + di},${j + dj},${k + dk}`) ?? []) {
        const near = Math.hypot(x - coords[other]!, y - coords[other + 1]!, z - coords[other + 2]!) < CROWDED_ANGSTROM;
        if (near && ++pairs > most) return true;
      }
    }
    const key = `${i},${j},${k}`;
    const cell = cells.get(key);
    if (cell) cell.push(at);
    else cells.set(key, [at]);
  }
  return false;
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

const isHydrogen = (element: string) => element === "H" || element === "D" || element === "T";

interface StandInLabel { text: string; charge?: string; anchor?: AtomLabelAnchor; unknown: boolean }
const standInLabelMaps = new WeakMap<MoleculeObject, { record: StoredModel3dRecord; labels: ReadonlyMap<string, StandInLabel> }>();

/** The drawing's label for each atom the engine could only simulate by another element. */
function standInLabels(shown: MoleculeObject, record: StoredModel3dRecord): ReadonlyMap<string, StandInLabel> {
  const cached = standInLabelMaps.get(shown);
  if (cached?.record === record) return cached.labels;
  const molecule = moleculeBeforeTilt(shown);
  const simulated = new Map(record.atoms.flatMap(atom => atom.id === undefined ? [] : [[atom.id, atom] as const]));
  const recordedHydrogens = new Map<string, number>();
  for (const atom of record.atoms) {
    if (atom.element !== "H" || atom.parent === undefined) continue;
    const id = record.atoms[atom.parent]?.id;
    if (id) recordedHydrogens.set(id, (recordedHydrogens.get(id) ?? 0) + 1);
  }
  const found = new Map<string, StandInLabel>();
  const atomById = new Map(molecule.atoms.map(atom => [atom.id, atom]));
  const bondsByAtom = new Map<string, { neighbor: MoleculeAtom }[]>();
  for (const bond of molecule.bonds) {
    if (bond.order === "hydrogen") continue;
    for (const [id, otherId] of [[bond.fromAtomId, bond.toAtomId], [bond.toAtomId, bond.fromAtomId]] as const) {
      const neighbor = atomById.get(otherId);
      if (!neighbor) continue;
      const list = bondsByAtom.get(id);
      if (list) list.push({ neighbor });
      else bondsByAtom.set(id, [{ neighbor }]);
    }
  }
  let resolution: ReturnType<typeof nativeBondOrderResolution> | undefined;
  let style: ReturnType<typeof nativeDrawingStyleFromObjectStyle> | undefined;
  for (const atom of molecule.atoms) {
    const neighbors = (bondsByAtom.get(atom.id) ?? []).map(({ neighbor }) => neighbor);
    const bondSide = recordedLabelBondSide(atom, neighbors.map(neighbor => neighbor.id)) ?? drawnLabelBondSide(atom, neighbors);
    const reading = nativeAtomLabelReading(atom.element, {
      bonded: neighbors.length > 0, bondSide, typed: atom.labelLiteral === true,
      schemeAbbreviation: atom.schemeAbbreviation, ...(atom.labelAsGroup === true ? { labelAsGroup: true } : {})
    });
    const modelAtom = simulated.get(atom.id);
    const standIn = nativeAtomLabelStandIn(reading, modelAtom?.element, recordedHydrogens.get(atom.id) ?? 0);
    if (!standIn) continue;
    resolution ??= nativeBondOrderResolution(molecule.atoms, molecule.bonds);
    style ??= nativeDrawingStyleFromObjectStyle(molecule.style);
    // A hidden mark's charge belongs on the model; in `both`, the visible drawing keeps that part.
    const displayed = modelAtom && record.show === "3d"
      ? { ...atom, formalCharge: modelAtom.formalCharge ?? 0, markCharge: 0 } : atom;
    const placement = atomDisplayLabelPlacement(displayed, molecule.bonds, style, molecule.atoms, resolution);
    const text = placement?.label ?? atom.element.trim();
    if (text) found.set(atom.id, { text, ...(placement?.charge ? { charge: placement.charge } : {}),
      ...(placement?.anchor ? { anchor: placement.anchor } : {}), unknown: standIn === "unknown" });
  }
  standInLabelMaps.set(shown, { record, labels: found });
  return found;
}

/** What the drawing code is given for a record. In it, an id is the atom's index in the record. */
export function modelInput(molecule: MoleculeObject, record: StoredModel3dRecord, placement: NonNullable<ReturnType<typeof drawingPlacement>>,
  paper: Readonly<Model3dPaper>): Model3DInput {
  const { atoms, bonds, coords3d, settings } = record;
  const standIns = standInLabels(molecule, record);
  const drawnAtoms = new Map(molecule.atoms.map(atom => [atom.id, atom]));
  const bonded = new Set<number>(), joined = new Set<string>();
  for (const [a, b, order] of bonds) {
    // A hydrogen bond is not what holds an H: one listed with no other still grows from its parent.
    if (order !== "hydrogen") bonded.add(a).add(b);
    joined.add(`${a} ${b}`).add(`${b} ${a}`);
  }
  return {
    atoms: atoms.map((atom, index) => {
      const standIn = atom.id === undefined ? undefined : standIns.get(atom.id);
      const markCharge = record.show === "both" && atom.id ? drawnAtoms.get(atom.id)?.markCharge ?? 0 : 0;
      return {
        id: String(index),
        element: atom.element,
        // A record leaves out a charge of 0, so an own charge that cancels the mark's is stored as none.
        formalCharge: atom.formalCharge === undefined && !markCharge ? undefined : (atom.formalCharge ?? 0) - markCharge,
        // The halo shows the whole charge, also the part a mark beside the model already shows as a sign.
        ...(atom.formalCharge === undefined ? {} : { haloCharge: atom.formalCharge }),
        position: { x: coords3d[index * 3]!, y: coords3d[index * 3 + 1]!, z: coords3d[index * 3 + 2]! },
        ...(standIn ? { label: standIn.text, ...(standIn.charge ? { labelCharge: standIn.charge } : {}),
          ...(standIn.anchor ? { labelAnchor: standIn.anchor } : {}), ...(standIn.unknown ? { neutral: true } : {}) } : {}),
        // The drawing code joins an H to its parent, so it gets none that would add a bond to one bonded elsewhere.
        parentAtomId: atom.parent !== undefined && isHydrogen(atom.element) &&
          (!bonded.has(index) || joined.has(`${index} ${atom.parent}`)) ? String(atom.parent) : undefined
      };
    }),
    bonds: bonds.map(([a, b, order]) => ({ a: String(a), b: String(b), order })),
    // Hiding the hydrogens of H2 would leave nothing on the page.
    settings: atoms.every(atom => isHydrogen(atom.element)) ? { ...settings, hydrogens: "all" } : settings,
    view: { ...placement, dark: paper.dark, paper: paper.color },
    idPrefix: `model3d-${molecule.id}`
  };
}

/**
 * The shapes of the model `record` of `molecule` and their bounds, in page units. `record` must be
 * current for the molecule (`storedModel3d`). In `atoms`, an id is the atom's index in the record.
 * Every key and gradient id starts with the molecule's id and names the atom or bond it draws, so
 * two models share none and a shape keeps its own while the model turns.
 */
export function layoutStoredModel3d(molecule: MoleculeObject, record: StoredModel3dRecord,
  paper: Readonly<Model3dPaper> = whiteModel3dPaper): Model3DLayout | undefined {
  const known = layouts.get(molecule);
  if (known?.record === record && known.color === paper.color && known.dark === paper.dark) return known.layout;
  const placement = drawingPlacement(molecule, record);
  if (!placement) return undefined;
  const laidOut = layoutModel3D(modelInput(molecule, record, placement, paper));
  const layout = freezeForDevelopment({ ...laidOut, fragments: withStableIds(laidOut.fragments, `model3d-${molecule.id}`) });
  layouts.set(molecule, { record, color: paper.color, dark: paper.dark, layout });
  drawnBounds.set(molecule, { record, bounds: layout.bounds });
  return layout;
}

// Catch caller mutation in tests and browser development; command and server runs pay no freeze pass.
function freezeForDevelopment<T>(value: T): T {
  const development = typeof process !== "undefined"
    ? process.env.NODE_ENV === "test" || process.env.NODE_ENV === "development"
    : import.meta.env?.DEV === true;
  if (!development || typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) freezeForDevelopment(child);
  return value;
}

// The page draws a model, and code that measures the page asks for it again on the same white paper: the last
// layout of each molecule is kept, and shared, since no caller changes one.
const layouts = new WeakMap<MoleculeObject, { record: StoredModel3dRecord; color: string; dark: boolean; layout: Model3DLayout }>();
// The paper only colors a model, so its bounds are the same on any paper.
const drawnBounds = new WeakMap<MoleculeObject, { record: StoredModel3dRecord; bounds: LayoutBounds }>();

/** The bounds of the model `record` of `molecule` as drawn, laid out once for each molecule. */
function storedModel3dBounds(molecule: MoleculeObject, record: StoredModel3dRecord): LayoutBounds {
  const known = drawnBounds.get(molecule);
  return known?.record === record ? known.bounds : layoutStoredModel3d(molecule, record)!.bounds;
}

/** The record a page draws for `molecule` (current, shown as `3d` or `both`), else undefined: one key lookup without one. */
export function shownStoredModel3d(molecule: MoleculeObject): StoredModel3dRecord | undefined {
  const record = storedModel3d(molecule)?.record;
  return record && record.show !== "2d" ? record : undefined;
}

/** Whether the page draws `molecule` as its stored model alone, its drawing hidden. */
export function storedModel3dHidesDrawing(molecule: MoleculeObject): boolean {
  return shownStoredModel3d(molecule)?.show === "3d";
}

/** The bounds of the model the page draws for `molecule`, in page units, or undefined when it draws none. */
export function storedModel3dDrawnBounds(molecule: MoleculeObject): LayoutBounds | undefined {
  const record = shownStoredModel3d(molecule);
  return record && storedModel3dBounds(molecule, record);
}

interface HitShape { record: StoredModel3dRecord; card: boolean; bounds: LayoutBounds;
  atoms: readonly { x: number; y: number; radius: number }[];
  sticks: readonly { a: LayoutPoint; b: LayoutPoint; half: number }[] }
const hitShapes = new WeakMap<MoleculeObject, HitShape>();
/** A stick's half width, in Å: the drawn sticks are thinner, so this errs toward a hit. */
const STICK_HIT_ANGSTROM = 0.25;

/** The drawn shape of a model as circles and sticks, from whichever layout of it is kept (the paper only colors it). */
function hitShape(molecule: MoleculeObject, record: StoredModel3dRecord): HitShape | undefined {
  const known = hitShapes.get(molecule);
  if (known?.record === record) return known;
  const kept = layouts.get(molecule);
  const layout = kept?.record === record ? kept.layout : layoutStoredModel3d(molecule, record);
  if (!layout) return undefined;
  const byIndex = new Map(layout.atoms.map(atom => [Number(atom.id), atom]));
  const stick = (a: number, b: number) => {
    const from = byIndex.get(a), to = byIndex.get(b);
    return from && to ? [{ a: from, b: to, half: STICK_HIT_ANGSTROM * Math.min(from.scale, to.scale) }] : [];
  };
  const shape: HitShape = {
    record, card: record.settings.background === "card", bounds: layout.bounds,
    atoms: layout.atoms.map(({ x, y, radius }) => ({ x, y, radius })),
    sticks: [...record.bonds.flatMap(([a, b]) => stick(a, b)),
      ...record.atoms.flatMap((atom, index) => atom.parent !== undefined && isHydrogen(atom.element) ? stick(index, atom.parent) : [])]
  };
  hitShapes.set(molecule, shape);
  return shape;
}

/**
 * Whether `point` (page units) is on what the page draws of the model `record` of `molecule`, within `slack` page
 * units: its balls, its sticks, and its card whole when it has one. Not its whole box, which holds paper.
 */
export function storedModel3dShapeHit(molecule: MoleculeObject, record: StoredModel3dRecord, point: LayoutPoint, slack: number): boolean {
  const known = drawnBounds.get(molecule);
  // Cheap first: the box, from the kept bounds when there are any.
  const bounds = known?.record === record ? known.bounds : storedModel3dBounds(molecule, record);
  if (point.x < bounds.x - slack || point.x > bounds.x + bounds.width + slack ||
      point.y < bounds.y - slack || point.y > bounds.y + bounds.height + slack) return false;
  const shape = hitShape(molecule, record);
  if (!shape) return false;
  if (shape.card) return true;
  for (const atom of shape.atoms) if (Math.hypot(point.x - atom.x, point.y - atom.y) <= atom.radius + slack) return true;
  for (const { a, b, half } of shape.sticks) if (pointToSegment(point, a, b) <= half + slack) return true;
  return false;
}

function pointToSegment(point: LayoutPoint, a: LayoutPoint, b: LayoutPoint): number {
  const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
  const t = length > 0 ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length)) : 0;
  return Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy);
}

/** The circles and sticks `storedModel3dShapeHit` tests, for a page that routes presses by its own hit areas. */
export function storedModel3dHitShapes(molecule: MoleculeObject, record: StoredModel3dRecord): {
  card?: LayoutBounds; atoms: readonly { x: number; y: number; radius: number }[];
  sticks: readonly { a: LayoutPoint; b: LayoutPoint; half: number }[];
} | undefined {
  const shape = hitShape(molecule, record);
  return shape && (shape.card ? { card: shape.bounds, atoms: [], sticks: [] } : { atoms: shape.atoms, sticks: shape.sticks });
}

/**
 * The 3D models to draw on a page (current, and shown), or undefined when there is none. An outdated or
 * unreadable one is left out with a warning, so its drawing stays: an old shape must not pass for the
 * structure. A molecule with labels planned beforehand is a drawing asked for as such (Spin 3D).
 */
export function pageStoredModels(
  objects: readonly DocumentObject[],
  drawingsOnly: { has(id: string): boolean } | undefined,
  warnings?: PageSvgRenderWarning[]
): Map<DocumentObject, StoredModel3dRecord> | undefined {
  let models: Map<DocumentObject, StoredModel3dRecord> | undefined;
  for (const object of objects) {
    if (object.type !== "molecule" || drawingsOnly?.has(object.id)) continue;
    const stored = storedModel3d(object);
    if (!stored) continue;
    if (stored.warning) warnings?.push({ ...stored.warning, objectId: object.id });
    else if (stored.record.show !== "2d") (models ??= new Map()).set(object, stored.record);
  }
  return models;
}

type Owner = { molecule: MoleculeObject; atom: MoleculeAtom | undefined };

/**
 * The atom a mark belongs to, by the commit's rule (document-workflow-core `nativeElectronMarkAssignments`,
 * which depends on this package): the atom it is linked to while in reach (at any distance when explicit or
 * turned), else the nearest atom in reach. An explicit mark at a point floats. Each molecule's reach and bounds
 * are found once for all the marks asked about.
 */
function markOwners(molecules: readonly MoleculeObject[]): (mark: ElectronMarkObject) => Owner | undefined {
  const byId = new Map(molecules.map(molecule => [molecule.id, molecule]));
  const areas = molecules.map(molecule => {
    const reach = electronMarkAssociationRadiusPx(molecule);
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const { x, y } of molecule.atoms) {
      left = Math.min(left, x - reach);
      top = Math.min(top, y - reach);
      right = Math.max(right, x + reach);
      bottom = Math.max(bottom, y + reach);
    }
    return { molecule, reach, left, top, right, bottom };
  });
  return mark => {
    const { anchor, atomAssociation } = mark;
    if (anchor.kind === "point" && atomAssociation === "explicit") return undefined;
    const x = mark.x + mark.width / 2, y = mark.y + mark.height / 2;
    const away = (atom: LayoutPoint) => Math.hypot(x - atom.x, y - atom.y);
    if (anchor.kind === "atom" && anchor.objectId && anchor.atomId) {
      const molecule = byId.get(anchor.objectId);
      const atom = molecule?.atoms.find(candidate => candidate.id === anchor.atomId);
      if (molecule && atom && (atomAssociation === "explicit" || molecule.rotation
        || away(atom) <= electronMarkAssociationRadiusPx(molecule))) return { molecule, atom };
    }
    let owner: Owner | undefined, nearest = Infinity;
    for (const { molecule, reach, left, top, right, bottom } of areas) {
      if (x < left || x > right || y < top || y > bottom) continue;
      for (const atom of molecule.atoms) {
        const distance = away(atom);
        if (distance <= reach && distance < nearest) [owner, nearest] = [{ molecule, atom }, distance];
      }
    }
    return owner;
  };
}

/** Marks the commit counts to an atom: a sign with a charge of up to 9, a radical dot or a lone pair. */
const belongsToAtoms = (mark: ElectronMarkObject) => mark.markKind === "lone-pair" || mark.markKind === "radical-dot" ||
  (mark.markKind === "charge" && Number.isInteger(mark.charge) && mark.charge !== 0 && Math.abs(mark.charge!) <= 9);

/** Where each atom of a drawing falls on its model, by atom id, whether the model shows it or not. */
function atomsOnModel(molecule: MoleculeObject, record: StoredModel3dRecord): Map<string, LayoutPoint> {
  const input = modelInput(molecule, record, drawingPlacement(molecule, record)!, whiteModel3dPaper);
  const camera = createModel3DProjection(input);
  return new Map(record.atoms.flatMap((atom, index) => {
    if (atom.id === undefined) return [];
    const { x, y } = camera.project(input.atoms[index]!.position);
    return [[atom.id, { x, y }] as const];
  }));
}

/**
 * What goes with the drawings that show only their model, or undefined when there is none: the marks in
 * `objects` that are not drawn, and `page` (the one anchors resolve against) with each hidden atom where
 * the model draws it, and each hidden mark an arrow holds moved as its atom is, so that a mechanism arrow
 * ends on the model.
 */
export function hiddenByStoredModels(
  objects: readonly DocumentObject[],
  page: DocumentPage,
  models: ReadonlyMap<DocumentObject, StoredModel3dRecord> | undefined
): { markIds: ReadonlySet<string>; anchorPage: DocumentPage } | undefined {
  const hidden = new Map([...models ?? []].filter(([, record]) => record.show === "3d"));
  if (!hidden.size) return undefined;
  const byId = new Map([...hidden.keys()].map(object => [object.id, object as MoleculeObject]));
  // Read once, and only for a mark that needs it.
  let ownerOf: ReturnType<typeof markOwners> | undefined;
  /** The hidden atom a mark goes with, or undefined when the mark is drawn. */
  const goesWith = (mark: ElectronMarkObject): Owner | undefined => {
    const { anchor } = mark;
    if (belongsToAtoms(mark)) {
      ownerOf ??= markOwners(page.objects.filter((object): object is MoleculeObject => object.type === "molecule"));
      const owner = ownerOf(mark);
      if (owner) return byId.has(owner.molecule.id) ? owner : undefined;
    }
    // No atom claims it: it goes where its link does.
    const molecule = anchor.kind === "point" ? undefined : byId.get(anchor.objectId ?? "");
    const atomId = anchor.kind === "atom" ? anchor.atomId : undefined;
    return molecule && { molecule, atom: molecule.atoms.find(atom => atom.id === atomId) };
  };
  const markIds = new Set(objects.flatMap(object => object.type === "electron-mark" && goesWith(object) ? [object.id] : []));

  const ends = objects.flatMap(object => object.type === "mechanism-arrow" ? [object.source, object.target] : []);
  const heldIds = new Set(ends.flatMap(end => end.kind === "object" ? [end.objectId] : []));
  const held = new Map(page.objects.flatMap(object => {
    const owner = object.type === "electron-mark" && heldIds.has(object.id) ? goesWith(object) : undefined;
    return owner?.atom ? [[object, owner as Required<Owner>] as const] : [];
  }));
  if (!held.size && !ends.some(end => end.kind === "atom" && byId.has(end.objectId ?? ""))) return { markIds, anchorPage: page };

  const points = new Map([...hidden].map(([object, record]) => [object, atomsOnModel(object as MoleculeObject, record)]));
  return { markIds, anchorPage: { ...page, objects: page.objects.map(object => {
    const owner = held.get(object);
    if (owner) {
      const from = transformPointForObject(owner.molecule, owner.atom!), to = points.get(owner.molecule)!.get(owner.atom!.id)!;
      return { ...object, x: object.x + to.x - from.x, y: object.y + to.y - from.y };
    }
    const at = points.get(object);
    if (!at || object.type !== "molecule") return object;
    return { ...object, atoms: object.atoms.map(atom => ({ ...atom, ...at.get(atom.id) })) };
  }) } };
}

/**
 * What `planPageSvgRender` draws of stored models, for code that measures a page, or undefined when it draws none
 * (at the cost of one key lookup for each molecule). A model is laid out only when its `bounds` are read, so code
 * that needs only the anchors or the hidden marks never lays one out.
 */
export function storedModel3dOnPage(page: DocumentPage): {
  /** By molecule: the bounds of its model, and whether the model stands in for the drawing. */
  models: ReadonlyMap<DocumentObject, { readonly bounds: LayoutBounds; hidesDrawing: boolean }>;
  hiddenMarkIds: ReadonlySet<string>;
  anchorPage: DocumentPage;
} | undefined {
  const models = pageStoredModels(page.objects, undefined);
  if (!models) return undefined;
  const hidden = hiddenByStoredModels(page.objects, page, models);
  return {
    models: new Map([...models].map(([object, record]) => [object, {
      get bounds() { return storedModel3dBounds(object as MoleculeObject, record); },
      hidesDrawing: record.show === "3d"
    }])),
    hiddenMarkIds: hidden?.markIds ?? new Set<string>(),
    anchorPage: hidden?.anchorPage ?? page
  };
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
