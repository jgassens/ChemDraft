import type { ChemDraftDocument } from "@chemdraft/chem-core";
import {
  type RulerUnitState, type ViewportState, centimeterRulerUnit, createRulerRenderState, inchRulerUnit
} from "@chemdraft/viewport-engine";
import ScenaRuler from "@scena/react-ruler";
import type { ClientPoint, RulerFrame } from "../types/canvasTypes";
import type { TapeMeasureOverlayState } from "../types/gestureStateTypes";

export const RULER_THICKNESS = 32;

export function rulerUnitForDocument(document: ChemDraftDocument | undefined): RulerUnitState {
  return rulerUnitForPageLayout(document?.pages[0]?.layout);
}

export function rulerUnitForPageLayout(layout: ChemDraftDocument["pages"][number]["layout"] | undefined): RulerUnitState {
  return layout?.sourceUnit === "mm" ? centimeterRulerUnit : inchRulerUnit;
}

export function DocumentRulers({
  viewport,
  frame,
  pageWidth,
  pageHeight
}: {
  viewport: ViewportState;
  frame: RulerFrame;
  pageWidth: number;
  pageHeight: number;
}) {
  const horizontalRuler = createRulerRenderState(viewport, pageWidth, frame.horizontalScrollPx);
  const verticalRuler = createRulerRenderState(viewport, pageHeight, frame.verticalScrollPx);

  return (
    <div className="document-rulers-overlay" aria-hidden="true">
      <div className="ruler-corner" aria-hidden="true" />
      <div className="ruler ruler-top" style={{ width: frame.width, height: RULER_THICKNESS }}>
        <ScenaRuler
          type="horizontal"
          width={frame.width}
          height={RULER_THICKNESS}
          scrollPos={horizontalRuler.scrollPos}
          zoom={horizontalRuler.zoom}
          unit={horizontalRuler.unit}
          segment={horizontalRuler.segment}
          range={horizontalRuler.range}
          negativeRuler={false}
          backgroundColor="#f9faf9"
          lineColor="#8f9aa1"
          textColor="#2a3035"
          font="11px system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
          mainLineSize={22}
          longLineSize={15}
          shortLineSize={8}
          textOffset={[4, -5]}
          textFormat={(value) => formatRulerText(value)}
          useResizeObserver={false}
        />
      </div>
      <div className="ruler ruler-left" style={{ width: RULER_THICKNESS, height: frame.height }}>
        <ScenaRuler
          type="vertical"
          width={RULER_THICKNESS}
          height={frame.height}
          scrollPos={verticalRuler.scrollPos}
          zoom={verticalRuler.zoom}
          unit={verticalRuler.unit}
          segment={verticalRuler.segment}
          range={verticalRuler.range}
          negativeRuler={false}
          backgroundColor="#f9faf9"
          lineColor="#8f9aa1"
          textColor="#2a3035"
          font="11px system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
          mainLineSize={22}
          longLineSize={15}
          shortLineSize={8}
          textOffset={[4, -5]}
          textFormat={(value) => formatRulerText(value)}
          useResizeObserver={false}
        />
      </div>
      <span className="ruler-unit-label" aria-hidden="true">
        {viewport.rulerUnit.label}
      </span>
    </div>
  );
}

export function rulerFramesEqual(left: RulerFrame, right: RulerFrame): boolean {
  return (
    Math.abs(left.horizontalScrollPx - right.horizontalScrollPx) < 0.5 &&
    Math.abs(left.verticalScrollPx - right.verticalScrollPx) < 0.5 &&
    left.width === right.width &&
    left.height === right.height
  );
}

function formatRulerText(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function constrainTapeMeasurePoint(startPoint: ClientPoint, point: ClientPoint, constrained: boolean): ClientPoint {
  if (!constrained) {
    return point;
  }

  const dx = point.x - startPoint.x;
  const dy = point.y - startPoint.y;
  const length = Math.hypot(dx, dy);
  if (length < 0.001) {
    return point;
  }

  const snappedAngle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return {
    x: startPoint.x + Math.cos(snappedAngle) * length,
    y: startPoint.y + Math.sin(snappedAngle) * length
  };
}

export function formatTapeMeasureDistance(
  startPoint: ClientPoint,
  latestPoint: ClientPoint,
  rulerUnit: RulerUnitState
): string {
  const distancePx = Math.hypot(latestPoint.x - startPoint.x, latestPoint.y - startPoint.y);
  if (rulerUnit.kind === "pixel") {
    return `${Math.round(distancePx)} px`;
  }

  const value = distancePx / rulerUnit.pixelsPerUnit;
  const formatted = value >= 10 ? value.toFixed(1) : value.toFixed(2);
  return `${formatted} ${rulerUnit.label}`;
}

export function TapeMeasureOverlay({
  measurement,
  pageWidth,
  pageHeight,
  rulerUnit
}: {
  measurement: TapeMeasureOverlayState;
  pageWidth: number;
  pageHeight: number;
  rulerUnit: RulerUnitState;
}) {
  const label = formatTapeMeasureDistance(measurement.startPoint, measurement.latestPoint, rulerUnit);
  const midpoint = {
    x: (measurement.startPoint.x + measurement.latestPoint.x) / 2,
    y: (measurement.startPoint.y + measurement.latestPoint.y) / 2
  };

  return (
    <div
      className="tape-measure-overlay"
      aria-hidden="true"
      data-tape-measure-dragging={measurement.dragging ? "true" : undefined}
      data-tape-measure-constrained={measurement.constrained ? "true" : undefined}
    >
      <svg
        className="tape-measure-line-layer"
        viewBox={`0 0 ${pageWidth} ${pageHeight}`}
        style={{
          width: `calc(${pageWidth}px * var(--page-scale))`,
          height: `calc(${pageHeight}px * var(--page-scale))`
        }}
      >
        <line
          className="tape-measure-line"
          x1={measurement.startPoint.x}
          y1={measurement.startPoint.y}
          x2={measurement.latestPoint.x}
          y2={measurement.latestPoint.y}
        />
        <circle className="tape-measure-endpoint" cx={measurement.startPoint.x} cy={measurement.startPoint.y} r={3.5} />
        <circle className="tape-measure-endpoint" cx={measurement.latestPoint.x} cy={measurement.latestPoint.y} r={3.5} />
      </svg>
      <div
        className="tape-measure-label"
        style={{
          left: `calc(${midpoint.x}px * var(--page-scale))`,
          top: `calc(${midpoint.y}px * var(--page-scale))`
        }}
      >
        {label}
      </div>
    </div>
  );
}
