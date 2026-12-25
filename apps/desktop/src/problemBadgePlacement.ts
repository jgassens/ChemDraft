import type { MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import type { TiltedPictureMark } from "@chemdraft/document-workflow-core";
import {
  atomProblemBadgeCentre, atomProblemBadgeKeepOutPx, atomProblemBadgeRadiusPx, electronMarkInkRadius, inverseTransformPointForObject, moleculeLayoutLabelBoxes,
  nativeMoleculeBondDrawingStyle, nativeMultipleBondGapPx, type AtomProblemBadgeMark
} from "@chemdraft/layout-engine";

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
/** What a badge must not cover: a box (a label), or a disc (a sign, another badge). */
type Obstacle = Box | { cx: number; cy: number; r: number };

const distance = (point: Point, obstacle: Obstacle): number => "r" in obstacle
  ? Math.hypot(point.x - obstacle.cx, point.y - obstacle.cy) - obstacle.r
  : Math.hypot(Math.max(obstacle.x - point.x, 0, point.x - obstacle.x - obstacle.width), Math.max(obstacle.y - point.y, 0, point.y - obstacle.y - obstacle.height));

/** The spots for a badge beside a double bond, nearest first, in the molecule's frame. A bond seen end-on has no side, so any will do. */
export function doubleBondBadgeSpots(molecule: MoleculeObject, bond: MoleculeBond, from: Point, to: Point): Point[] {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const [ux, uy] = length > 1e-6 ? [(to.x - from.x) / length, (to.y - from.y) / length] : [1, 0];
  const style = nativeMoleculeBondDrawingStyle(molecule, bond.id);
  const clearance = Math.max(14, nativeMultipleBondGapPx(style) + 8 + Math.max(style.bondStrokeWidthPx, style.bondBoldWidthPx) / 2);
  return [0, 8, 16, 28].flatMap((extra) => [clearance + extra, -clearance - extra]).map((offset) => ({
    x: (from.x + to.x) / 2 - uy * offset, y: (from.y + to.y) / 2 + ux * offset
  }));
}

/** The first of `spots` that is clear, or the nearest clear point around the first one: a squeezed picture can have none. */
function clearSpot(spots: readonly Point[], obstacles: readonly Obstacle[], keepOut: number): Point {
  const clear = (point: Point): boolean => obstacles.every((obstacle) => distance(point, obstacle) >= keepOut);
  const found = spots.find(clear);
  if (found) return found;
  const [start] = spots as [Point];
  for (let reach = 4; reach <= 400; reach += 4) {
    for (let turn = 0; turn < 24; turn += 1) {
      const angle = -Math.PI / 4 + turn * Math.PI / 12, point = { x: start.x + reach * Math.cos(angle), y: start.y + reach * Math.sin(angle) };
      if (clear(point)) return point;
    }
  }
  return start;
}

/**
 * Where the (!) of each tilt mark is centred, in the molecule's unrotated frame: on its atom as the atom-problem badge is,
 * or beside its double bond. A tilt can put atoms, labels and signs on top of each other, so unlike in a flat drawing the
 * badges keep clear of every label of the molecule, of the signs, of the other badges (`taken`), and of each other.
 */
export function tiltBadgeCentres(molecule: MoleculeObject, marks: readonly TiltedPictureMark[], options: {
  electronMarks?: readonly AtomProblemBadgeMark[]; zoom?: number; taken?: readonly Point[];
} = {}): Map<TiltedPictureMark, Point> {
  const labelBoxes = moleculeLayoutLabelBoxes(molecule), keepOut = atomProblemBadgeKeepOutPx(options.zoom);
  const badge = ({ x, y }: Point): Obstacle => ({ cx: x, cy: y, r: atomProblemBadgeRadiusPx });
  const obstacles: Obstacle[] = [...labelBoxes, ...(options.taken ?? []).map(badge), ...(options.electronMarks ?? []).map((mark) => {
    const { x, y } = inverseTransformPointForObject(molecule, { x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 });
    const { rotation: _rotation, markKind, style, ...shape } = mark;
    // The disc around the frame holds it at any angle.
    return { cx: x, cy: y, r: Math.max(Math.hypot(mark.width, mark.height) / 2,
      markKind ? electronMarkInkRadius({ id: "", ...shape, markKind, ...(style ? { style } : {}) }) : 0) };
  })];
  const atoms = new Map(molecule.atoms.map((atom) => [atom.id, atom]));
  const centres = new Map<TiltedPictureMark, Point>();
  for (const mark of marks) {
    const bond = "bondId" in mark ? molecule.bonds.find(({ id }) => id === mark.bondId) : undefined;
    const from = bond && atoms.get(bond.fromAtomId), to = bond && atoms.get(bond.toAtomId);
    const atomSpot = "atomId" in mark ? atomProblemBadgeCentre(molecule, mark.atomId, { marks: options.electronMarks, labelBoxes, zoom: options.zoom }) : undefined;
    const spots = bond && from && to ? doubleBondBadgeSpots(molecule, bond, from, to) : atomSpot ? [atomSpot] : [];
    if (spots.length === 0) continue;
    const centre = clearSpot(spots, obstacles, keepOut);
    centres.set(mark, centre);
    obstacles.push(badge(centre));
  }
  return centres;
}
