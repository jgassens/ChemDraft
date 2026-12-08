import { type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent, useMemo } from "react";
import { type NativeArtPoint, graphicDualShaftScaleHandlePoint, projectGraphicObjectPoint } from "@chemdraft/art-engine";
import type { GraphicObject } from "@chemdraft/chem-core";
import { planNativeArtVisual } from "@chemdraft/layout-engine";
import {
  type GraphicStylePaintTarget, type NativeGraphicGradientHandleId, type NativeGraphicLinearGradientHandleId,
  type NativeGraphicMarkerHandleId, type NativeGraphicPathEditHandle, type NativeGraphicPathNodeEditPoints,
  type NativeGraphicRadialGradientHandleId, nativeGraphicCornerRadiusEditPoint, nativeGraphicCornerRadiusHandlePoint,
  nativeGraphicLinearGradientHandlePoints, nativeGraphicPathEditPoints, nativeGraphicRadialGradientHandlePoints
} from "../../documentWorkflow";
import { formatSvgNumber, pageScaledCssPx } from "../canvasPrimitives";
import type { GraphicCornerRadiusReadoutState } from "../types/gestureStateTypes";
import {
  type GraphicGradientHandleObject, bezierControlHandlePlans, graphicArcSweepRadiansLabel, graphicCornerRadiusReadoutValue,
  graphicPathSegmentHitPlans, graphicShowsArrowheadSizeHandles, graphicSystemReadoutTransform, isSemanticCircularGraphicArc,
  projectGraphicGradientHandlePoint
} from "./artEditHandleModel";

export function GraphicEyedropperTargetOverlay({
  target,
  frameStyle,
  counterRotationDegrees
}: {
  target: GraphicStylePaintTarget;
  frameStyle?: CSSProperties;
  counterRotationDegrees: number;
}) {
  const label = target === "fill" ? "Fill target" : "Stroke target";
  return (
    <div
      aria-hidden="true"
      className="graphic-eyedropper-target"
      data-graphic-eyedropper-target={target}
      style={frameStyle ?? { inset: 0 }}
    >
      <span className="graphic-eyedropper-target-badge" style={{
        transform: graphicSystemReadoutTransform(counterRotationDegrees, "eyedropper-target")
      }}>
        {label}
      </span>
    </div>
  );
}

export function GraphicCornerRadiusHandle({
  object,
  pageScale,
  pageWidth,
  pageHeight,
  readout,
  counterRotationDegrees,
  onPointerDown,
  onDoubleClick
}: {
  object: GraphicObject;
  pageScale: number;
  pageWidth: number;
  pageHeight: number;
  readout?: GraphicCornerRadiusReadoutState;
  counterRotationDegrees: number;
  onPointerDown(event: PointerEvent<HTMLButtonElement>): void;
  onDoubleClick(event: ReactMouseEvent<HTMLButtonElement>): void;
}) {
  // The placement search projects many candidate spots; repeat it only when
  // the shape, zoom or page changes, not on every render of the selection.
  const point = useMemo(
    () => nativeGraphicCornerRadiusHandlePoint(object, pageScale, { width: pageWidth, height: pageHeight }),
    [object, pageScale, pageWidth, pageHeight]
  );
  if (!point) {
    return null;
  }

  const radius = readout?.radius ?? graphicCornerRadiusReadoutValue(object);
  const projectedPoint = projectGraphicObjectPoint(object, point, { coordinateSpace: "local" });
  const projectedReadoutPoint = projectGraphicObjectPoint(object, nativeGraphicCornerRadiusEditPoint(object)!, { coordinateSpace: "local" });
  const label = `Radius: ${Math.round(radius)} px`;

  return (
    <>
      <button
        type="button"
        className="graphic-corner-radius-handle"
        aria-label="Adjust corner radius"
        data-graphic-corner-radius-handle="true"
        data-graphic-corner-radius-value={String(Math.round(radius))}
        style={{
          left: pageScaledCssPx(projectedPoint.x),
          top: pageScaledCssPx(projectedPoint.y)
        }}
        title="Adjust corner radius"
        onPointerDown={onPointerDown}
        onDoubleClick={onDoubleClick}
      />
      <div
        className="graphic-corner-radius-readout"
        data-graphic-corner-radius-readout="true"
        style={{
          left: pageScaledCssPx(projectedReadoutPoint.x),
          top: pageScaledCssPx(projectedReadoutPoint.y),
          transform: graphicSystemReadoutTransform(counterRotationDegrees, "corner-radius")
        }}
      >
        {label}
      </div>
    </>
  );
}

export function GraphicLinearGradientHandles({
  object,
  target,
  onPointerDown
}: {
  object: GraphicGradientHandleObject;
  target: GraphicStylePaintTarget;
  onPointerDown(target: GraphicStylePaintTarget, handle: NativeGraphicGradientHandleId): (event: PointerEvent<HTMLButtonElement>) => void;
}) {
  const points = nativeGraphicLinearGradientHandlePoints(object, target);
  if (!points) {
    return null;
  }

  const start = projectGraphicGradientHandlePoint(object, points.start, { coordinateSpace: "local" });
  const end = projectGraphicGradientHandlePoint(object, points.end, { coordinateSpace: "local" });
  const width = Math.max(object.width, 1);
  const height = Math.max(object.height, 1);
  const handles: Array<{ id: NativeGraphicLinearGradientHandleId; point: NativeArtPoint; label: string }> = [
    { id: "start", point: start, label: `Move ${target} linear gradient start` },
    { id: "end", point: end, label: `Move ${target} linear gradient end` }
  ];

  return (
    <>
      <svg
        className="graphic-gradient-control-layer"
        viewBox={`0 0 ${formatSvgNumber(width)} ${formatSvgNumber(height)}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
        data-graphic-gradient-control-layer={target}
      >
        <line
          className="graphic-gradient-control-line"
          data-graphic-gradient-control-line={target}
          x1={formatSvgNumber(start.x)}
          y1={formatSvgNumber(start.y)}
          x2={formatSvgNumber(end.x)}
          y2={formatSvgNumber(end.y)}
        />
      </svg>
      {handles.map(({ id, point, label }) => (
        <button
          type="button"
          className={[
            "graphic-gradient-handle",
            `graphic-gradient-handle-${id}`
          ].join(" ")}
          aria-label={label}
          data-graphic-gradient-handle={id}
          data-graphic-gradient-target={target}
          key={id}
          style={{
            left: pageScaledCssPx(point.x),
            top: pageScaledCssPx(point.y)
          }}
          title={label}
          onPointerDown={onPointerDown(target, id)}
        />
      ))}
    </>
  );
}

export function GraphicRadialGradientHandles({
  object,
  target,
  onPointerDown
}: {
  object: GraphicGradientHandleObject;
  target: GraphicStylePaintTarget;
  onPointerDown(target: GraphicStylePaintTarget, handle: NativeGraphicGradientHandleId): (event: PointerEvent<HTMLButtonElement>) => void;
}) {
  const points = nativeGraphicRadialGradientHandlePoints(object, target);
  if (!points) {
    return null;
  }

  const center = projectGraphicGradientHandlePoint(object, points.center, { coordinateSpace: "local" });
  const radius = projectGraphicGradientHandlePoint(object, points.radius, { coordinateSpace: "local" });
  const focus = points.focus
    ? projectGraphicGradientHandlePoint(object, points.focus, { coordinateSpace: "local" })
    : undefined;
  const width = Math.max(object.width, 1);
  const height = Math.max(object.height, 1);
  const projectedRadius = Math.max(0, Math.hypot(radius.x - center.x, radius.y - center.y));
  const handles: Array<{ id: NativeGraphicRadialGradientHandleId; point: NativeArtPoint; label: string }> = [
    { id: "center", point: center, label: `Move ${target} radial gradient center` },
    { id: "radius", point: radius, label: `Resize ${target} radial gradient radius` },
    ...(focus ? [{ id: "focus" as const, point: focus, label: `Move ${target} radial gradient focus` }] : [])
  ];

  return (
    <>
      <svg
        className="graphic-gradient-control-layer"
        viewBox={`0 0 ${formatSvgNumber(width)} ${formatSvgNumber(height)}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
        data-graphic-gradient-control-layer={target}
      >
        <circle
          className="graphic-gradient-radius-ring"
          data-graphic-gradient-radius-ring={target}
          cx={formatSvgNumber(center.x)}
          cy={formatSvgNumber(center.y)}
          r={formatSvgNumber(projectedRadius)}
        />
        <line
          className="graphic-gradient-control-line graphic-gradient-radius-line"
          data-graphic-gradient-radius-line={target}
          x1={formatSvgNumber(center.x)}
          y1={formatSvgNumber(center.y)}
          x2={formatSvgNumber(radius.x)}
          y2={formatSvgNumber(radius.y)}
        />
        {focus ? (
          <line
            className="graphic-gradient-control-line graphic-gradient-focus-line"
            data-graphic-gradient-focus-line={target}
            x1={formatSvgNumber(center.x)}
            y1={formatSvgNumber(center.y)}
            x2={formatSvgNumber(focus.x)}
            y2={formatSvgNumber(focus.y)}
          />
        ) : null}
      </svg>
      {handles.map(({ id, point, label }) => (
        <button
          type="button"
          className={[
            "graphic-gradient-handle",
            `graphic-gradient-handle-${id}`
          ].join(" ")}
          aria-label={label}
          data-graphic-gradient-handle={id}
          data-graphic-gradient-target={target}
          key={id}
          style={{
            left: pageScaledCssPx(point.x),
            top: pageScaledCssPx(point.y)
          }}
          title={label}
          onPointerDown={onPointerDown(target, id)}
        />
      ))}
    </>
  );
}

export function GraphicPathEditHandles({
  object,
  nodeEditPoints,
  selectedNodeIndex,
  segmentHitTargetsActive,
  counterRotationDegrees,
  dotStyle = false,
  onMarkerPointerDown,
  onPointerDown
}: {
  object: GraphicObject;
  nodeEditPoints?: NativeGraphicPathNodeEditPoints;
  selectedNodeIndex?: number;
  segmentHitTargetsActive: boolean;
  counterRotationDegrees: number;
  // Arrow-mode hover editing paints every handle (ends, arc, arrowheads) as a small translucent dot
  // instead of the full opaque Select-tool chrome, so hovering an arrow reveals subtle grab points
  // rather than burying it under handles.
  dotStyle?: boolean;
  onMarkerPointerDown(markerId: NativeGraphicMarkerHandleId): (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerDown(handle: NativeGraphicPathEditHandle): (event: PointerEvent<Element>) => void;
}) {
  const points = nativeGraphicPathEditPoints(object);
  if (!points && !nodeEditPoints) {
    return null;
  }

  const plan = planNativeArtVisual(object, { coordinateSpace: "local" });
  const markerHandles = graphicShowsArrowheadSizeHandles(object)
    ? plan.markerHandles.map((handle) => ({
        ...handle,
        point: projectGraphicObjectPoint(object, handle.point, { coordinateSpace: "local" })
      }))
    : [];
  if (nodeEditPoints) {
    const bezierControlHandles = nodeEditPoints.pathKind === "bezier" && selectedNodeIndex !== undefined
      ? bezierControlHandlePlans(nodeEditPoints, selectedNodeIndex)
      : [];
    const segmentHitPlans = segmentHitTargetsActive
      ? graphicPathSegmentHitPlans(object, nodeEditPoints)
      : [];
    const controlLayerWidth = Math.max(object.width, 1);
    const controlLayerHeight = Math.max(object.height, 1);
    return (
      <>
        {segmentHitPlans.length > 0 ? (
          <svg
            className="graphic-path-segment-hit-layer"
            viewBox={`0 0 ${formatSvgNumber(controlLayerWidth)} ${formatSvgNumber(controlLayerHeight)}`}
            preserveAspectRatio="none"
            aria-hidden="true"
            focusable="false"
          >
            {segmentHitPlans.map((segment) => (
              <path
                className="graphic-path-segment-hit-target"
                data-graphic-path-handle={segment.handle}
                data-graphic-path-segment-index={segment.index}
                d={segment.d}
                key={segment.handle}
                onPointerDown={onPointerDown(segment.handle)}
              />
            ))}
          </svg>
        ) : null}
        {bezierControlHandles.length > 0 ? (
          <svg
            className="graphic-bezier-control-layer"
            viewBox={`0 0 ${formatSvgNumber(controlLayerWidth)} ${formatSvgNumber(controlLayerHeight)}`}
            preserveAspectRatio="none"
            aria-hidden="true"
            focusable="false"
          >
            {bezierControlHandles.map((control) => {
              const anchor = projectGraphicObjectPoint(object, control.anchor);
              const point = projectGraphicObjectPoint(object, control.point);
              return (
                <line
                  className="graphic-bezier-control-line"
                  data-graphic-path-control-line={control.handle}
                  key={`${control.handle}:line`}
                  x1={formatSvgNumber(anchor.x - object.x)}
                  y1={formatSvgNumber(anchor.y - object.y)}
                  x2={formatSvgNumber(point.x - object.x)}
                  y2={formatSvgNumber(point.y - object.y)}
                />
              );
            })}
          </svg>
        ) : null}
        {bezierControlHandles.map((control) => {
          const point = projectGraphicObjectPoint(object, control.point);
          const label = `${control.kind === "in" ? "Adjust incoming" : "Adjust outgoing"} Bezier handle ${control.index + 1}`;
          return (
            <button
              type="button"
              className="graphic-path-edit-handle graphic-bezier-control-handle"
              aria-label={label}
              data-graphic-path-control={control.kind}
              data-graphic-path-control-index={control.index}
              data-graphic-path-handle={control.handle}
              key={control.handle}
              style={{
                left: pageScaledCssPx(point.x - object.x),
                top: pageScaledCssPx(point.y - object.y)
              }}
              title={label}
              onPointerDown={onPointerDown(control.handle)}
            />
          );
        })}
        {nodeEditPoints.nodes.map((node) => {
          const point = projectGraphicObjectPoint(object, node.point);
          const handle = `node:${node.index}` as const;
          const selected = node.index === selectedNodeIndex;
          const label = `Move path node ${node.index + 1}`;
          return (
            <button
              type="button"
              className={[
                "graphic-path-edit-handle",
                "graphic-path-edit-handle-node",
                selected ? "graphic-path-edit-handle-node-selected" : undefined
              ].filter(Boolean).join(" ")}
              aria-label={label}
              data-graphic-path-handle={handle}
              data-graphic-path-node-index={node.index}
              data-graphic-path-node-selected={selected ? "true" : undefined}
              key={handle}
              style={{
                left: pageScaledCssPx(point.x - object.x),
                top: pageScaledCssPx(point.y - object.y)
              }}
              title={label}
              onPointerDown={onPointerDown(handle)}
            />
          );
        })}
        {markerHandles.map((handle) => (
          <button
            type="button"
            className={[
              "graphic-path-edit-handle",
              "graphic-marker-edit-handle",
              `graphic-marker-edit-handle-${handle.id === "markerStart" ? "start" : "end"}`
            ].join(" ")}
            aria-label={handle.id === "markerStart" ? "Adjust start arrowhead size" : "Adjust end arrowhead size"}
            data-graphic-marker-handle={handle.id}
            data-graphic-marker-size={String(Math.round(handle.marker.sizePx))}
            key={handle.id}
            style={{
              left: pageScaledCssPx(handle.point.x),
              top: pageScaledCssPx(handle.point.y)
            }}
            title={handle.id === "markerStart" ? "Adjust start arrowhead size" : "Adjust end arrowhead size"}
            onPointerDown={onMarkerPointerDown(handle.id)}
          />
        ))}
      </>
    );
  }

  if (!points) {
    return null;
  }

  const circularArc = isSemanticCircularGraphicArc(object, points);
  const dualShaftScaleHandlePoint = graphicDualShaftScaleHandlePoint(object);
  const projectedPoints = {
    start: projectGraphicObjectPoint(object, points.start),
    middle: projectGraphicObjectPoint(object, points.middle),
    end: projectGraphicObjectPoint(object, points.end)
  };
  const arcRadianReadout = circularArc ? graphicArcSweepRadiansLabel(object) : undefined;
  const allHandles: Array<{ handle: NativeGraphicPathEditHandle; point: NativeArtPoint; label: string }> = circularArc
    ? [
        { handle: "start", point: projectedPoints.start, label: "Adjust arc start" },
        { handle: "middle", point: projectedPoints.middle, label: "Adjust arc radius" },
        { handle: "end", point: projectedPoints.end, label: "Adjust arc sweep" }
      ]
    : points.shafts
      // Equilibrium: the axis stays straight, so instead of the curve-bend slot it gets one handle
      // per half-shaft (each setting that direction's length) plus the off-axis resize knob that
      // grows the whole arrow — shaft gap and both harpoon heads together.
      ? [
          { handle: "start", point: projectedPoints.start, label: "Adjust equilibrium start" },
          { handle: "end", point: projectedPoints.end, label: "Adjust equilibrium end" },
          {
            handle: "shaft:forward" as const,
            point: projectGraphicObjectPoint(object, points.shafts.forward),
            label: "Adjust forward arrow length"
          },
          {
            handle: "shaft:reverse" as const,
            point: projectGraphicObjectPoint(object, points.shafts.reverse),
            label: "Adjust reverse arrow length"
          },
          ...(dualShaftScaleHandlePoint
            ? [{
                handle: "middle" as const,
                point: projectGraphicObjectPoint(object, dualShaftScaleHandlePoint),
                label: "Resize arrow"
              }]
            : [])
        ]
      : object.data.dualShaft === true
        // Retrosynthetic: two shafts, one arrow. Its axis stays straight, so the middle knob resizes
        // the arrow — shaft gap and head together — instead of bending it. The knob sits off the
        // axis, where its distance reads as the arrow's heft.
        ? [
            { handle: "start", point: projectedPoints.start, label: "Adjust arrow start" },
            { handle: "end", point: projectedPoints.end, label: "Adjust arrow end" },
            ...(dualShaftScaleHandlePoint
              ? [{
                  handle: "middle" as const,
                  point: projectGraphicObjectPoint(object, dualShaftScaleHandlePoint),
                  label: "Resize arrow"
                }]
              : [])
          ]
        : [
            { handle: "start", point: projectedPoints.start, label: "Adjust line start" },
            { handle: "middle", point: projectedPoints.middle, label: "Bend line into curve" },
            { handle: "end", point: projectedPoints.end, label: "Adjust line end" }
          ];
  const handles = allHandles;

  return (
    <>
      {handles.map(({ handle, point, label }) => (
        <button
          type="button"
          className={[
            "graphic-path-edit-handle",
            `graphic-path-edit-handle-${handle}`,
            circularArc && handle === "middle" ? "graphic-path-edit-handle-arc-middle" : undefined,
            // Arrow-mode hover: small translucent dot instead of the full opaque handle.
            dotStyle ? "graphic-path-edit-handle-dot" : undefined
          ].filter(Boolean).join(" ")}
          aria-label={label}
          data-graphic-path-handle={handle}
          key={handle}
          style={{
            left: pageScaledCssPx(point.x - object.x),
            top: pageScaledCssPx(point.y - object.y)
          }}
          title={label}
          onPointerDown={onPointerDown(handle)}
        />
      ))}
      {markerHandles.map((handle) => (
        <button
          type="button"
          className={[
            "graphic-path-edit-handle",
            "graphic-marker-edit-handle",
            `graphic-marker-edit-handle-${handle.id === "markerStart" ? "start" : "end"}`,
            // Arrow-mode hover: small translucent dot instead of the full opaque arrowhead handle.
            dotStyle ? "graphic-path-edit-handle-dot" : undefined
          ].filter(Boolean).join(" ")}
          aria-label={handle.id === "markerStart" ? "Adjust start arrowhead size" : "Adjust end arrowhead size"}
          data-graphic-marker-handle={handle.id}
          data-graphic-marker-size={String(Math.round(handle.marker.sizePx))}
          key={handle.id}
          style={{
            left: pageScaledCssPx(handle.point.x),
            top: pageScaledCssPx(handle.point.y)
          }}
          title={handle.id === "markerStart" ? "Adjust start arrowhead size" : "Adjust end arrowhead size"}
          onPointerDown={onMarkerPointerDown(handle.id)}
        />
      ))}
      {arcRadianReadout ? (
        <div
          className="graphic-path-radian-readout"
          data-graphic-path-readout="true"
          style={{
            left: pageScaledCssPx(projectedPoints.middle.x - object.x),
            top: pageScaledCssPx(projectedPoints.middle.y - object.y),
            transform: graphicSystemReadoutTransform(counterRotationDegrees, "path-radian")
          }}
        >
          {arcRadianReadout}
        </div>
      ) : null}
    </>
  );
}
