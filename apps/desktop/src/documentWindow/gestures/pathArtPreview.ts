import type { GraphicFreehandPoint } from "@chemdraft/chem-core";
import { clamp, clientPointDistance, formatSvgNumber } from "../canvasPrimitives";
import type { ClientPoint, ObjectPointerEvent } from "../types/canvasTypes";
import type { FreehandArtDragState, PathArtDrawKind, PathArtDrawNode, PathArtPreviewState } from "../types/gestureStateTypes";

const PEN_CONTROL_DRAG_THRESHOLD_PX = 10;

export function freehandPointFromPointerEvent(point: ClientPoint, event: Pick<ObjectPointerEvent, "pressure">): GraphicFreehandPoint {
  const pressure = typeof event.pressure === "number" && Number.isFinite(event.pressure) && event.pressure > 0
    ? clamp(event.pressure, 0, 1)
    : 0.5;
  return {
    x: point.x,
    y: point.y,
    pressure
  };
}

export function appendFreehandDragPoint(drag: FreehandArtDragState, point: GraphicFreehandPoint): void {
  const previous = drag.points[drag.points.length - 1];
  if (
    previous &&
    Math.hypot(previous.x - point.x, previous.y - point.y) < 0.75 &&
    Math.abs((previous.pressure ?? 0.5) - (point.pressure ?? 0.5)) < 0.01
  ) {
    return;
  }
  drag.points.push(point);
}

export function resetFreehandArtPreviewPath(path: SVGPathElement | null): void {
  if (!path) {
    return;
  }

  path.removeAttribute("d");
  path.removeAttribute("stroke");
  path.removeAttribute("stroke-width");
  path.removeAttribute("data-active");
}

export function freehandArtPreviewPathD(points: readonly GraphicFreehandPoint[]): string {
  const [first, ...rest] = points;
  if (!first) {
    return "";
  }

  if (rest.length === 0) {
    return `M ${formatSvgNumber(first.x)} ${formatSvgNumber(first.y)} L ${formatSvgNumber(first.x + 0.01)} ${formatSvgNumber(first.y)}`;
  }

  return [
    `M ${formatSvgNumber(first.x)} ${formatSvgNumber(first.y)}`,
    ...rest.map((point) => `L ${formatSvgNumber(point.x)} ${formatSvgNumber(point.y)}`)
  ].join(" ");
}

export function pathArtPreviewPathD(preview: PathArtPreviewState): string {
  const nodes = preview.nodes.map((node) => ({ ...node }));
  const lastNode = nodes[nodes.length - 1];
  if (
    preview.latestPoint &&
    (!lastNode || clientPointDistance(lastNode.point, preview.latestPoint) >= 0.75)
  ) {
    nodes.push({ point: preview.latestPoint });
  }

  const [first, ...rest] = nodes;
  if (!first) {
    return "";
  }

  if (rest.length === 0) {
    return `M ${formatSvgNumber(first.point.x)} ${formatSvgNumber(first.point.y)} L ${formatSvgNumber(first.point.x + 0.01)} ${formatSvgNumber(first.point.y)}`;
  }

  const commands = [`M ${formatSvgPreviewPoint(first.point)}`];
  for (let index = 1; index < nodes.length; index += 1) {
    commands.push(pathArtPreviewSegmentCommand(preview.pathKind, nodes[index - 1]!, nodes[index]!));
  }
  if (preview.closed) {
    const last = nodes[nodes.length - 1]!;
    if (preview.pathKind === "bezier" && (last.outControl || first.inControl)) {
      commands.push(pathArtPreviewSegmentCommand(preview.pathKind, last, first));
    }
    commands.push("Z");
  }
  return commands.join(" ");
}

export function pathArtPreviewControlPlans(preview: PathArtPreviewState): Array<{
  anchor: ClientPoint;
  index: number;
  kind: "in" | "out";
  point: ClientPoint;
}> {
  if (preview.pathKind !== "bezier") {
    return [];
  }

  return preview.nodes.flatMap((node, index) => [
    node.inControl ? {
      anchor: node.point,
      index,
      kind: "in" as const,
      point: node.inControl
    } : undefined,
    node.outControl ? {
      anchor: node.point,
      index,
      kind: "out" as const,
      point: node.outControl
    } : undefined
  ].filter((control): control is {
    anchor: ClientPoint;
    index: number;
    kind: "in" | "out";
    point: ClientPoint;
  } => control !== undefined));
}

function pathArtPreviewSegmentCommand(
  pathKind: PathArtDrawKind,
  startNode: PathArtDrawNode,
  endNode: PathArtDrawNode
): string {
  if (pathKind === "bezier" && (startNode.outControl || endNode.inControl)) {
    return [
      "C",
      formatSvgPreviewPoint(startNode.outControl ?? startNode.point),
      formatSvgPreviewPoint(endNode.inControl ?? endNode.point),
      formatSvgPreviewPoint(endNode.point)
    ].join(" ");
  }

  return `L ${formatSvgPreviewPoint(endNode.point)}`;
}

function formatSvgPreviewPoint(point: ClientPoint): string {
  return `${formatSvgNumber(point.x)} ${formatSvgNumber(point.y)}`;
}

export function pathCloseTolerance(scale: number): number {
  return Math.max(6, 10 / Math.max(scale, 0.1));
}

export function penControlDragThreshold(scale: number): number {
  return Math.max(4, PEN_CONTROL_DRAG_THRESHOLD_PX / Math.max(scale, 0.1));
}
