/**
 * The points a drawing is probed at: a regular grid over the drawing's bounds plus a margin, and targeted points
 * named for what they aim at (atom centres, bond midpoints and visible bond pieces, every label run, digit and sign,
 * just inside and just outside each label box and each bond catcher, blank paper). Coordinates are rounded to 0.01 px
 * and the order is stable, so the recording is deterministic.
 */
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import {
  atomLabelInkBoxes,
  planMoleculeAtomLabels,
  planPageSvgRender,
  type PageSvgElementFragment,
  type PageSvgFragment
} from "@chemdraft/layout-engine";
import { BOND_HIT_CATCHER_HALF_WIDTH_PX } from "../interaction/hitTest";
import { labelRunPart, type Point } from "./planParts";

export interface NamedPoint extends Point {
  name: string;
  /** "grid" for the regular grid, "targeted" for the aimed points, "core" for the aimed points every tool presses. */
  tier: "grid" | "targeted" | "core";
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

/** The targeted points of a drawing as it is drawn now. */
export function targetedPoints(document: ChemDraftDocument): NamedPoint[] {
  const points: NamedPoint[] = [];
  const add = (name: string, x: number, y: number, tier: NamedPoint["tier"] = "targeted") => points.push({ name, x: r2(x), y: r2(y), tier });
  const molecules = document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
  const segments = bondHitSegments(document);
  for (const molecule of molecules) {
    const atoms = new Map(molecule.atoms.map(atom => [atom.id, atom]));
    for (const atom of molecule.atoms) add(`atom-centre ${molecule.id}:${atom.id}`, atom.x, atom.y, "core");
    for (const bond of molecule.bonds) {
      const from = atoms.get(bond.fromAtomId)!, to = atoms.get(bond.toAtomId)!;
      add(`bond-mid ${molecule.id}:${bond.id}`, (from.x + to.x) / 2, (from.y + to.y) / 2, "core");
      const pieces = segments.filter(segment => segment.objectId === molecule.id && segment.bondId === bond.id);
      // The longest drawn piece of the bond: its middle, and points just inside and just outside its catcher.
      const piece = pieces.sort((left, right) => Math.hypot(right.b.x - right.a.x, right.b.y - right.a.y) - Math.hypot(left.b.x - left.a.x, left.b.y - left.a.y))[0];
      if (!piece) continue;
      const mid = { x: (piece.a.x + piece.b.x) / 2, y: (piece.a.y + piece.b.y) / 2 };
      add(`bond-visible ${molecule.id}:${bond.id}`, mid.x, mid.y, "core");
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
        add(`${part.split(" ")[0]} ${molecule.id}:${plan.atom.id} ${index}`, plan.anchor.x + box.x + box.width / 2, plan.anchor.y + box.y + box.height / 2, "core");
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
  for (const object of document.pages[0]!.objects) {
    if (object.type !== "molecule") add(`object-centre ${object.id}`, object.x + object.width / 2, object.y + object.height / 2, "core");
  }
  const box = bounds(document);
  add("blank far", box.minX - 40, box.maxY + 40, "core");
  add("blank margin", box.maxX + GRID_MARGIN_PX - 2, box.minY - GRID_MARGIN_PX + 2);
  return points;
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

/** Targeted points first, then the grid; a point at the same coordinates as an earlier one is dropped. */
export function drawingPoints(document: ChemDraftDocument, spacing: number): NamedPoint[] {
  const seen = new Set<string>();
  return [...targetedPoints(document), ...gridPoints(document, spacing)].filter(point => {
    const key = `${point.x},${point.y}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
