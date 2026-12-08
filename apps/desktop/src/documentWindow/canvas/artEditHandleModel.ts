import { unrotateGraphicVisualPagePoint } from "../../graphicHandleGeometry";
import { type NativeArtPoint, projectGraphicObjectPoint, unprojectGraphicObjectPoint } from "@chemdraft/art-engine";
import type { ChemDraftDocument, DocumentObject, GraphicObject, MoleculeObject } from "@chemdraft/chem-core";
import {
  type GraphicStylePaintTarget, type NativeGraphicGradientHandleId, type NativeGraphicLinearGradientHandleId,
  type NativeGraphicPathEditHandle, type NativeGraphicPathEditPoints, type NativeGraphicPathNodeEditPoints,
  nativeGraphicCornerRadiusEditPoint, nativeGraphicLinearGradientHandlePoints, nativeGraphicPathEditPoints,
  nativeGraphicPathNodeEditPoints, nativeGraphicRadialGradientHandlePoints
} from "../../documentWorkflow";
import { formatSvgNumber } from "../canvasPrimitives";
import { findDocumentObject } from "../documentLookup";
import type { ClientPoint } from "../types/canvasTypes";
import type { GraphicPathEditDragState } from "../types/gestureStateTypes";

export function graphicPathEditStatus(drag: GraphicPathEditDragState, changed: boolean): string {
  if (/^node:\d+:(in|out)$/.test(drag.handle)) {
    return changed ? "Adjusted Bezier control handle" : "Bezier control handle unchanged";
  }

  if (drag.handle.startsWith("node:")) {
    return changed ? "Moved selected path node" : "Selected path node unchanged";
  }

  const semanticArc = graphicPathEditDragIsSemanticArc(drag);
  if (!changed) {
    return semanticArc ? "Selected arc geometry unchanged" : "Selected line geometry unchanged";
  }
  if (semanticArc) {
    return drag.handle === "middle" ? "Adjusted selected arc radius" : "Adjusted selected arc sweep";
  }
  return drag.handle === "middle" ? "Bent selected line into a curve" : "Adjusted selected line endpoint";
}

function graphicPathEditDragIsSemanticArc(drag: GraphicPathEditDragState): boolean {
  const object = findDocumentObject(drag.workingDocument, drag.objectId) ??
    findDocumentObject(drag.startDocument, drag.objectId);
  const points = object?.type === "graphic" ? nativeGraphicPathEditPoints(object) : undefined;
  return object?.type === "graphic" && points !== undefined && isSemanticCircularGraphicArc(object, points);
}

export function nativeGraphicPathEditPointFromProjectedDrag(
  document: ChemDraftDocument,
  objectId: string,
  point: ClientPoint
): ClientPoint {
  const object = findDocumentObject(document, objectId);
  if (object?.type !== "graphic") {
    return point;
  }
  return unprojectGraphicObjectPoint(object, unrotateGraphicVisualPagePoint(object, point), { coordinateSpace: "page" });
}

export function nativeGraphicLocalPointFromProjectedDrag(
  document: ChemDraftDocument,
  objectId: string,
  point: ClientPoint
): ClientPoint {
  const object = findDocumentObject(document, objectId);
  if (object?.type === "molecule") {
    return {
      x: point.x - object.x,
      y: point.y - object.y
    };
  }
  if (object?.type !== "graphic") {
    return point;
  }

  const unprojected = unprojectGraphicObjectPoint(object, unrotateGraphicVisualPagePoint(object, point), { coordinateSpace: "page" });
  return {
    x: unprojected.x - object.x,
    y: unprojected.y - object.y
  };
}

export function nativeGraphicCornerRadiusPointFromProjectedDrag(
  document: ChemDraftDocument,
  objectId: string,
  point: ClientPoint
): ClientPoint {
  const object = findDocumentObject(document, objectId);
  if (object?.type !== "graphic") {
    return point;
  }
  return nativeGraphicLocalPointFromProjectedDrag(document, objectId, point);
}

export function graphicCornerRadiusReadoutValue(object: GraphicObject): number {
  const point = nativeGraphicCornerRadiusEditPoint(object);
  return point ? point.x : 0;
}

export function graphicArcSweepRadiansLabel(object: GraphicObject): string {
  const rawSweep = typeof object.data.arcSweepRadians === "number" && Number.isFinite(object.data.arcSweepRadians)
    ? object.data.arcSweepRadians
    : Math.PI;
  const sweep = Math.max(Math.PI / 180, Math.min(Math.PI * 2 - Math.PI / 1800, Math.abs(rawSweep)));
  return `${sweep.toFixed(3)} rad`;
}

export function isSemanticCircularGraphicArc(
  object: GraphicObject,
  points: NativeGraphicPathEditPoints
): boolean {
  return points.pathKind === "arc" && object.data.pathControlPoint === undefined;
}

/** Line-family art graphics (straight/wavy lines, arrows, lines bent into a quadratic curve, and
 *  arrow-family arcs — curved pushing/fishhook arrows carrying a marker) — the objects arrow mode
 *  hover-edits in place. Plain arcs, closed shapes, and node paths are excluded. */
export function isNativeArtLineFamilyGraphic(object: DocumentObject): boolean {
  if (object.type !== "graphic") {
    return false;
  }
  const kind = object.data.artPathKind;
  if (kind === "line" || kind === "wavy" || kind === "quadratic") {
    return true;
  }
  return kind === "arc" && (object.data.markerStart !== undefined || object.data.markerEnd !== undefined);
}

export function graphicObjectHasDirectEditChrome(object: GraphicObject, target: GraphicStylePaintTarget): boolean {
  return nativeGraphicPathEditPoints(object) !== undefined ||
    nativeGraphicPathNodeEditPoints(object) !== undefined ||
    nativeGraphicCornerRadiusEditPoint(object) !== undefined ||
    nativeGraphicLinearGradientHandlePoints(object, target) !== undefined ||
    nativeGraphicRadialGradientHandlePoints(object, target) !== undefined;
}

export function isLinearGradientHandleId(handle: NativeGraphicGradientHandleId): handle is NativeGraphicLinearGradientHandleId {
  return handle === "start" || handle === "end";
}

export function graphicGradientHandleStatusName(
  target: GraphicStylePaintTarget,
  handle: NativeGraphicGradientHandleId
): string {
  if (isLinearGradientHandleId(handle)) {
    return `${target} linear gradient ${handle}`;
  }
  return `${target} radial gradient ${handle}`;
}

export type GraphicGradientHandleObject = GraphicObject | MoleculeObject;

export function projectGraphicGradientHandlePoint(
  object: GraphicGradientHandleObject,
  point: NativeArtPoint,
  options: { coordinateSpace?: "local" | "page" } = {}
): NativeArtPoint {
  if (object.type === "graphic") {
    return projectGraphicObjectPoint(object, point, options);
  }

  return options.coordinateSpace === "page"
    ? { x: point.x - object.x, y: point.y - object.y }
    : point;
}

/**
 * Whether this object shows draggable arrowhead-size handles.
 *
 * Suppressed only on equilibrium arrows: their shaft-length handles seat themselves at the base of
 * each arrowhead, which is where the arrowhead-size handle also sits — measured 2px apart, so the
 * size handle covered the shaft handle outright and took every press. Every other arrow keeps the
 * handle, since dragging it is the only way to size an arrowhead at all.
 */
export function graphicShowsArrowheadSizeHandles(object: GraphicObject): boolean {
  return object.data.dualShaft !== true;
}

export function graphicSystemReadoutTransform(
  counterRotationDegrees: number,
  kind: "corner-radius" | "path-radian" | "eyedropper-target"
): string {
  const base = kind === "corner-radius"
    ? "translate(-50%, calc(-100% - 10px))"
    : kind === "path-radian"
      ? "translate(-50%, calc(-100% - 12px))"
      : "translate(-50%, calc(-100% - 8px))";
  return Math.abs(counterRotationDegrees) > 0.001
    ? `${base} rotate(${formatSvgNumber(-counterRotationDegrees)}deg)`
    : base;
}

type GraphicPathSegmentHitPlan = {
  d: string;
  handle: Extract<NativeGraphicPathEditHandle, `segment:${number}`>;
  index: number;
};

export function graphicPathSegmentHitPlans(
  object: GraphicObject,
  editPoints: NativeGraphicPathNodeEditPoints
): GraphicPathSegmentHitPlan[] {
  const nodes = editPoints.nodes;
  const segmentCount = editPoints.pathClosed ? nodes.length : nodes.length - 1;
  if (segmentCount <= 0) {
    return [];
  }

  const plans: GraphicPathSegmentHitPlan[] = [];
  for (let index = 0; index < segmentCount; index += 1) {
    const start = nodes[index];
    const end = nodes[(index + 1) % nodes.length];
    if (!start || !end) {
      continue;
    }
    plans.push({
      d: graphicPathSegmentHitPathD(object, start, end, editPoints.pathKind),
      handle: `segment:${index}`,
      index
    });
  }

  return plans;
}

function graphicPathSegmentHitPathD(
  object: GraphicObject,
  start: NativeGraphicPathNodeEditPoints["nodes"][number],
  end: NativeGraphicPathNodeEditPoints["nodes"][number],
  pathKind: NativeGraphicPathNodeEditPoints["pathKind"]
): string {
  const startPoint = projectGraphicObjectPoint(object, start.point);
  const endPoint = projectGraphicObjectPoint(object, end.point);
  const move = `M ${formatSvgNumber(startPoint.x - object.x)} ${formatSvgNumber(startPoint.y - object.y)}`;
  const endCommand = `${formatSvgNumber(endPoint.x - object.x)} ${formatSvgNumber(endPoint.y - object.y)}`;
  if (pathKind === "bezier" && (start.outControl || end.inControl)) {
    const outControl = projectGraphicObjectPoint(object, start.outControl ?? start.point);
    const inControl = projectGraphicObjectPoint(object, end.inControl ?? end.point);
    return [
      move,
      "C",
      `${formatSvgNumber(outControl.x - object.x)} ${formatSvgNumber(outControl.y - object.y)}`,
      `${formatSvgNumber(inControl.x - object.x)} ${formatSvgNumber(inControl.y - object.y)}`,
      endCommand
    ].join(" ");
  }

  return `${move} L ${endCommand}`;
}

export function bezierControlHandlePlans(
  editPoints: NativeGraphicPathNodeEditPoints,
  selectedNodeIndex: number
): Array<{
  anchor: NativeArtPoint;
  handle: Extract<NativeGraphicPathEditHandle, `node:${number}:in` | `node:${number}:out`>;
  index: number;
  kind: "in" | "out";
  point: NativeArtPoint;
}> {
  const nodes = editPoints.nodes;
  const node = nodes[selectedNodeIndex];
  if (!node) {
    return [];
  }

  const previous = selectedNodeIndex > 0
    ? nodes[selectedNodeIndex - 1]
    : editPoints.pathClosed ? nodes[nodes.length - 1] : undefined;
  const next = selectedNodeIndex < nodes.length - 1
    ? nodes[selectedNodeIndex + 1]
    : editPoints.pathClosed ? nodes[0] : undefined;
  const controls: Array<{
    anchor: NativeArtPoint;
    handle: Extract<NativeGraphicPathEditHandle, `node:${number}:in` | `node:${number}:out`>;
    index: number;
    kind: "in" | "out";
    point: NativeArtPoint;
  }> = [];

  if (previous) {
    controls.push({
      anchor: node.point,
      handle: `node:${selectedNodeIndex}:in`,
      index: selectedNodeIndex,
      kind: "in",
      point: node.inControl ?? defaultBezierControlPoint(node.point, previous.point)
    });
  }
  if (next) {
    controls.push({
      anchor: node.point,
      handle: `node:${selectedNodeIndex}:out`,
      index: selectedNodeIndex,
      kind: "out",
      point: node.outControl ?? defaultBezierControlPoint(node.point, next.point)
    });
  }

  return controls;
}

export function graphicPathNodeIndexFromEditHandle(handle: NativeGraphicPathEditHandle): number | undefined {
  const match = /^node:(\d+)(?::(?:in|out))?$/.exec(handle);
  if (!match) {
    return undefined;
  }

  return Number.parseInt(match[1], 10);
}

function defaultBezierControlPoint(anchor: NativeArtPoint, target: NativeArtPoint): NativeArtPoint {
  const dx = target.x - anchor.x;
  const dy = target.y - anchor.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 0.001) {
    return anchor;
  }

  const length = Math.min(26, Math.max(10, distance / 4));
  return {
    x: anchor.x + dx / distance * length,
    y: anchor.y + dy / distance * length
  };
}
