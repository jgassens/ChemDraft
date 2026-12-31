/**
 * The points a drawing is probed at: targeted points named for what they aim at (atom centres, bond midpoints and
 * visible bond pieces, the middle stroke of a hashed bond, every label run, digit and sign, just inside and just outside each label box and each bond
 * catcher, half way between bonds of two molecules that lie close (a tie the app breaks by layer), ring interiors, the
 * grab area of a mark, the head and catcher of an arrow, text centres, blank paper), then a regular grid over the
 * drawing's bounds plus a margin. Coordinates are rounded to 0.01 px and the order is stable, so the recording is
 * deterministic. Worked out on an independent copy of the drawing (see independent.ts).
 */
import type { ChemDraftDocument, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import {
  atomLabelInkBoxes,
  planMoleculeAtomLabels,
  planNativeArtVisual,
  planPageSvgRender,
  type PageSvgElementFragment,
  type PageSvgFragment
} from "@chemdraft/layout-engine";
import { BOND_HIT_CATCHER_HALF_WIDTH_PX } from "../interaction/hitTest";
import { independentCopy } from "./independent";
import { labelRunPart, parseStraightPath, type Point } from "./planParts";

export interface NamedPoint extends Point {
  /** The first word is the point's purpose. */
  name: string;
  /** "targeted" for the aimed points, which every tool presses; "grid" for the regular grid, which is sampled. */
  tier: "grid" | "targeted";
}

export const GRID_MARGIN_PX = 12;

const r2 = (value: number) => Math.round(value * 100) / 100;

function bounds(document: ChemDraftDocument) {
  const objects = document.pages[0]!.objects;
  const xs = objects.flatMap(object => [object.x, object.x + object.width]);
  const ys = objects.flatMap(object => [object.y, object.y + object.height]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

export function bondHitSegments(document: ChemDraftDocument): Array<{ objectId: string; bondId: string; a: Point; b: Point }> {
  const segments: Array<{ objectId: string; bondId: string; a: Point; b: Point }> = [];
  const visit = (fragment: PageSvgFragment, objectId: string) => {
    if (fragment.kind !== "element") return;
    const element = fragment as PageSvgElementFragment;
    if (String(element.attrs.class ?? "").includes("native-bond-hit-target")) {
      segments.push({
        objectId, bondId: String(element.attrs["data-bond-id"]),
        a: { x: Number(element.attrs.x1), y: Number(element.attrs.y1) }, b: { x: Number(element.attrs.x2), y: Number(element.attrs.y2) }
      });
    }
    element.children.forEach(child => visit(child, objectId));
  };
  for (const fragment of planPageSvgRender(document.pages[0]!).fragments) {
    const objectId = fragment.attrs["data-object-id"];
    if (typeof objectId === "string") visit(fragment, objectId);
  }
  return segments;
}

/** The middle of the middle hash stroke of each hashed bond. The strokes leave gaps, so no point aimed along the bond's
 * catcher need land on one. A hashed bond is drawn as a group: the group names the bond, its children are the strokes. */
function hashStrokeMiddles(document: ChemDraftDocument): Array<{ objectId: string; bondId: string; at: Point }> {
  const middles: Array<{ objectId: string; bondId: string; at: Point }> = [];
  const visit = (fragment: PageSvgFragment, objectId: string) => {
    if (fragment.kind !== "element") return;
    const strokes = fragment.children.filter((child): child is PageSvgElementFragment =>
      child.kind === "element" && child.tag === "line" && child.attrs.class === "native-bond-hash");
    const stroke = strokes[Math.floor(strokes.length / 2)];
    if (stroke) {
      middles.push({ objectId, bondId: String(fragment.attrs["data-bond-id"]),
        at: { x: (Number(stroke.attrs.x1) + Number(stroke.attrs.x2)) / 2, y: (Number(stroke.attrs.y1) + Number(stroke.attrs.y2)) / 2 } });
    }
    fragment.children.forEach(child => visit(child, objectId));
  };
  for (const fragment of planPageSvgRender(document.pages[0]!).fragments) {
    const objectId = fragment.attrs["data-object-id"];
    if (typeof objectId === "string") visit(fragment, objectId);
  }
  return middles;
}

/** The interior of each ring of the drawing: its ring catcher's polygon. */
function ringOutlines(document: ChemDraftDocument): Array<{ objectId: string; corners: Point[] }> {
  const rings: Array<{ objectId: string; corners: Point[] }> = [];
  const visit = (fragment: PageSvgFragment, objectId: string) => {
    if (fragment.kind !== "element") return;
    if (String(fragment.attrs.class ?? "").includes("native-molecule-ring-hit-target")) {
      const outline = parseStraightPath(String(fragment.attrs.d))[0]!;
      const [first, last] = [outline[0]!, outline.at(-1)!];
      rings.push({ objectId, corners: first.x === last.x && first.y === last.y ? outline.slice(0, -1) : outline });
    }
    fragment.children.forEach(child => visit(child, objectId));
  };
  for (const fragment of planPageSvgRender(document.pages[0]!).fragments) {
    const objectId = fragment.attrs["data-object-id"];
    if (typeof objectId === "string") visit(fragment, objectId);
  }
  return rings;
}

/** Bonds of two molecules nearer than this to each other (page px) get a tie point between them. */
const TIE_NEAR_PX = 16;

/** The closest pair of points between two segments, found by sampling the first along its length. */
function closestPair(a: { a: Point; b: Point }, b: { a: Point; b: Point }): { distance: number; from: Point; to: Point } {
  let best: { distance: number; from: Point; to: Point } | undefined;
  for (let step = 0; step <= 40; step++) {
    const from = between(a.a, a.b, step / 40);
    const dx = b.b.x - b.a.x, dy = b.b.y - b.a.y, lengthSquared = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((from.x - b.a.x) * dx + (from.y - b.a.y) * dy) / lengthSquared));
    const to = { x: b.a.x + t * dx, y: b.a.y + t * dy };
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    if (!best || distance < best.distance - 1e-9) best = { distance, from, to };
  }
  return best!;
}

const between = (from: Point, to: Point, fraction: number): Point =>
  ({ x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction });

/** The targeted points of a drawing as it is drawn now. */
export function targetedPoints(drawn: ChemDraftDocument): NamedPoint[] {
  const copy = independentCopy(drawn), document = copy.document;
  const points: NamedPoint[] = [];
  const add = (name: string, x: number, y: number) => points.push({ name: copy.original(name), x: r2(x), y: r2(y), tier: "targeted" });
  const molecules = document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
  const segments = bondHitSegments(document);
  const hashes = hashStrokeMiddles(document);
  for (const molecule of molecules) {
    const atoms = new Map(molecule.atoms.map(atom => [atom.id, atom]));
    for (const atom of molecule.atoms) add(`atom-centre ${molecule.id}:${atom.id}`, atom.x, atom.y);
    for (const bond of molecule.bonds) {
      const from = atoms.get(bond.fromAtomId)!, to = atoms.get(bond.toAtomId)!;
      add(`bond-mid ${molecule.id}:${bond.id}`, (from.x + to.x) / 2, (from.y + to.y) / 2);
      for (const hash of hashes.filter(candidate => candidate.objectId === molecule.id && candidate.bondId === bond.id)) {
        add(`bond-hash ${molecule.id}:${bond.id}`, hash.at.x, hash.at.y);
      }
      const pieces = segments.filter(segment => segment.objectId === molecule.id && segment.bondId === bond.id);
      // The longest drawn piece of the bond: its middle, and points just inside and just outside its catcher.
      const piece = pieces.sort((left, right) => Math.hypot(right.b.x - right.a.x, right.b.y - right.a.y) - Math.hypot(left.b.x - left.a.x, left.b.y - left.a.y))[0];
      if (!piece) continue;
      const mid = { x: (piece.a.x + piece.b.x) / 2, y: (piece.a.y + piece.b.y) / 2 };
      add(`bond-visible ${molecule.id}:${bond.id}`, mid.x, mid.y);
      const length = Math.hypot(piece.b.x - piece.a.x, piece.b.y - piece.a.y) || 1;
      const normal = { x: -(piece.b.y - piece.a.y) / length, y: (piece.b.x - piece.a.x) / length };
      add(`bond-catcher-in ${molecule.id}:${bond.id}`, mid.x + normal.x * (BOND_HIT_CATCHER_HALF_WIDTH_PX - 1), mid.y + normal.y * (BOND_HIT_CATCHER_HALF_WIDTH_PX - 1));
      add(`bond-catcher-out ${molecule.id}:${bond.id}`, mid.x + normal.x * (BOND_HIT_CATCHER_HALF_WIDTH_PX + 1), mid.y + normal.y * (BOND_HIT_CATCHER_HALF_WIDTH_PX + 1));
    }
    for (const plan of planMoleculeAtomLabels(molecule)) {
      const boxes = atomLabelInkBoxes(plan);
      plan.layout.runs.forEach((run, index) => {
        const box = boxes[index] ?? boxes[0]!;
        const part = labelRunPart(molecule.id, plan.atom.id, index, run.text, run.script === "superscript" && /[+\-−]/.test(run.text));
        add(`${part.split(" ")[0]} ${molecule.id}:${plan.atom.id} ${index}`, plan.anchor.x + box.x + box.width / 2, plan.anchor.y + box.y + box.height / 2);
      });
      const xs = boxes.flatMap(box => [box.x, box.x + box.width]), ys = boxes.flatMap(box => [box.y, box.y + box.height]);
      const box = { x: plan.anchor.x + Math.min(...xs), y: plan.anchor.y + Math.min(...ys), right: plan.anchor.x + Math.max(...xs), bottom: plan.anchor.y + Math.max(...ys) };
      const cx = (box.x + box.right) / 2, cy = (box.y + box.bottom) / 2;
      const tag = `${molecule.id}:${plan.atom.id}`;
      add(`label-edge-in ${tag} left`, box.x + 1, cy); add(`label-edge-out ${tag} left`, box.x - 1, cy);
      add(`label-edge-in ${tag} right`, box.right - 1, cy); add(`label-edge-out ${tag} right`, box.right + 1, cy);
      add(`label-edge-in ${tag} top`, cx, box.y + 1); add(`label-edge-out ${tag} top`, cx, box.y - 1);
      add(`label-edge-in ${tag} bottom`, cx, box.bottom - 1); add(`label-edge-out ${tag} bottom`, cx, box.bottom + 1);
    }
  }
  // Where two molecules' bonds lie close, the point half way between them is as near one as the other: the app breaks
  // that tie by layer (nativeMoleculeCanvasHoverTarget), which no other point shows.
  for (const [first, left] of molecules.entries()) {
    for (const right of molecules.slice(first + 1)) {
      for (const bond of left.bonds) {
        for (const other of right.bonds) {
          const ends = (molecule: MoleculeObject, candidate: MoleculeBond) =>
            ({ a: molecule.atoms.find(atom => atom.id === candidate.fromAtomId)!, b: molecule.atoms.find(atom => atom.id === candidate.toAtomId)! });
          const pair = closestPair(ends(left, bond), ends(right, other));
          if (pair.distance > TIE_NEAR_PX || pair.distance < 0.01) continue;
          const middle = between(pair.from, pair.to, 0.5);
          add(`bond-tie ${left.id}:${bond.id} ${right.id}:${other.id}`, middle.x, middle.y);
        }
      }
    }
  }
  ringOutlines(document).forEach((ring, index) => {
    const tag = `${ring.objectId}#${index + 1}`;
    const centre = {
      x: ring.corners.reduce((sum, corner) => sum + corner.x, 0) / ring.corners.length,
      y: ring.corners.reduce((sum, corner) => sum + corner.y, 0) / ring.corners.length
    };
    const corner = between(centre, ring.corners[0]!, 0.55);
    const edge = between(centre, between(ring.corners[0]!, ring.corners[1]!, 0.5), 0.45);
    add(`ring-centre ${tag}`, centre.x, centre.y);
    add(`ring-near-atom ${tag}`, corner.x, corner.y);
    add(`ring-near-bond ${tag}`, edge.x, edge.y);
  });
  for (const object of document.pages[0]!.objects) {
    if (object.type === "molecule") continue;
    add(`object-centre ${object.id}`, object.x + object.width / 2, object.y + object.height / 2);
    // Off the mark's ink, inside the 36 px grab area the page draws round it.
    if (object.type === "electron-mark") add(`mark-grab ${object.id}`, object.x + object.width / 2 + 12, object.y + object.height / 2 + 12);
    if (object.type === "graphic") {
      const visual = planNativeArtVisual(object, { coordinateSpace: "local" });
      const [from, to] = parseStraightPath(visual.pathD!)[0]!.map(point => ({ x: point.x + object.x, y: point.y + object.y }));
      const length = Math.hypot(to!.x - from!.x, to!.y - from!.y) || 1;
      const middle = between(from!, to!, 0.5);
      add(`arrow-catcher ${object.id}`, middle.x - ((to!.y - from!.y) / length) * 5, middle.y + ((to!.x - from!.x) / length) * 5);
      for (const fragment of planPageSvgRender(document.pages[0]!).fragments) {
        if (fragment.attrs["data-object-id"] !== object.id || fragment.attrs["data-graphic-marker"] === undefined) continue;
        const corners = parseStraightPath(String(fragment.attrs.d))[0]!.slice(0, -1);
        add(`arrow-head ${object.id}`, corners.reduce((sum, p) => sum + p.x, 0) / corners.length, corners.reduce((sum, p) => sum + p.y, 0) / corners.length);
      }
    }
  }
  const box = bounds(document);
  add("blank far", box.minX - 40, box.maxY + 40);
  add("blank margin", box.maxX + GRID_MARGIN_PX - 2, box.minY - GRID_MARGIN_PX + 2);
  return points;
}

/** The parts that meet a visible one at a joint: a bond's two atoms, an atom junction's bonds; else none. */
export function incidentParts(document: ChemDraftDocument, visible: string): string {
  const match = /^(atom|bond) ([^:]+):(\S+)$/.exec(visible);
  if (!match) return "";
  const [, kind, objectId, id] = match;
  const molecule = document.pages[0]!.objects.find(object => object.id === objectId);
  if (molecule?.type !== "molecule") return "";
  if (kind === "atom") {
    return molecule.bonds.filter(bond => bond.fromAtomId === id || bond.toAtomId === id).map(bond => `bond ${objectId}:${bond.id}`).join(",");
  }
  const bond = molecule.bonds.find(candidate => candidate.id === id);
  return bond ? [bond.fromAtomId, bond.toAtomId].map(atomId => `atom ${objectId}:${atomId}`).join(",") : "";
}

export function gridPoints(document: ChemDraftDocument, spacing: number): NamedPoint[] {
  const box = bounds(document);
  const points: NamedPoint[] = [];
  const x0 = Math.floor(box.minX - GRID_MARGIN_PX), y0 = Math.floor(box.minY - GRID_MARGIN_PX);
  for (let y = y0; y <= box.maxY + GRID_MARGIN_PX; y += spacing) {
    for (let x = x0; x <= box.maxX + GRID_MARGIN_PX; x += spacing) points.push({ name: `grid ${r2(x)},${r2(y)}`, x: r2(x), y: r2(y), tier: "grid" });
  }
  return points;
}

/** Targeted points first, then the grid. A point is dropped only when an earlier one with the same purpose (the first
 * word of its name) is at the same coordinates. */
export function drawingPoints(document: ChemDraftDocument, spacing: number): NamedPoint[] {
  const seen = new Set<string>();
  return [...targetedPoints(document), ...gridPoints(document, spacing)].filter(point => {
    const key = `${point.name.split(" ")[0]}|${point.x},${point.y}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
