import type { PointerEvent } from "react";
import type { DocumentObject } from "@chemdraft/chem-core";
import { type SelectionBounds, documentObjectVisualBounds } from "../../documentWorkflow";
import { formatSvgNumber } from "../canvasPrimitives";
import { normalizedRect } from "../selection/hitGeometry";
import { type EraserSweep, lassoPointsForPreview } from "../selection/regionSelection";
import type { ClientPoint } from "../types/canvasTypes";
import type { ObjectResizeCorner } from "../types/gestureStateTypes";
import { ObjectResizeHandles, ProjectedPlaneTiltIcon, RotateSelectionIcon } from "./transformControls";

export function SelectionMarqueeOverlay({
  startPoint,
  latestPoint
}: {
  startPoint: ClientPoint;
  latestPoint: ClientPoint;
}) {
  const rect = normalizedRect(startPoint, latestPoint);
  return (
    <div
      className="selection-marquee"
      aria-hidden="true"
      style={{
        left: `calc(${rect.x}px * var(--page-scale))`,
        top: `calc(${rect.y}px * var(--page-scale))`,
        width: `calc(${rect.width}px * var(--page-scale))`,
        height: `calc(${rect.height}px * var(--page-scale))`
      }}
    />
  );
}

/**
 * The Eraser marquee's live preview: exactly what release will erase, drawn from the same
 * `EraserSweep` the pointer-up hands to `applyEraserSweep`. Whole objects get an outline; a
 * molecule shows only its touched atoms and bonds (and the bonds of any atom it erases).
 */
export function EraserSweepPreviewOverlay({
  sweep,
  objects,
  pageWidth,
  pageHeight
}: {
  sweep: EraserSweep;
  objects: readonly DocumentObject[];
  pageWidth: number;
  pageHeight: number;
}) {
  const byId = new Map(objects.map((object) => [object.id, object]));
  return (
    <svg
      className="selection-lasso-surface eraser-sweep-preview"
      aria-hidden="true"
      viewBox={`0 0 ${pageWidth} ${pageHeight}`}
      style={{
        width: `calc(${pageWidth}px * var(--page-scale))`,
        height: `calc(${pageHeight}px * var(--page-scale))`
      }}
    >
      {sweep.objectIds.map((objectId) => {
        const object = byId.get(objectId);
        if (!object) {
          return null;
        }
        const bounds = documentObjectVisualBounds(object, objects);
        return (
          <rect
            className="eraser-sweep-object"
            data-eraser-preview-object={objectId}
            key={`object-${objectId}`}
            x={bounds.x}
            y={bounds.y}
            width={bounds.width}
            height={bounds.height}
          />
        );
      })}
      {sweep.moleculeParts.map((part) => {
        const molecule = byId.get(part.objectId);
        if (molecule?.type !== "molecule") {
          return null;
        }
        const atomsById = new Map(molecule.atoms.map((atom) => [atom.id, atom]));
        const erasedAtomIds = new Set(part.atomIds);
        const bondIds = new Set(part.bondIds);
        const bonds = molecule.bonds.filter((bond) =>
          bondIds.has(bond.id) || erasedAtomIds.has(bond.fromAtomId) || erasedAtomIds.has(bond.toAtomId)
        );
        return (
          <g data-eraser-preview-molecule={part.objectId} key={`molecule-${part.objectId}`}>
            {bonds.map((bond) => {
              const from = atomsById.get(bond.fromAtomId);
              const to = atomsById.get(bond.toAtomId);
              return from && to ? (
                <line
                  className="native-bond-delete-hover"
                  data-eraser-preview-bond={bond.id}
                  key={bond.id}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                />
              ) : null;
            })}
            {part.atomIds.map((atomId) => {
              const atom = atomsById.get(atomId);
              return atom ? (
                <circle
                  className="native-atom-delete-hover"
                  data-eraser-preview-atom={atomId}
                  key={atomId}
                  cx={atom.x}
                  cy={atom.y}
                  r={8}
                />
              ) : null;
            })}
          </g>
        );
      })}
    </svg>
  );
}

export function SelectionLassoOverlay({
  points,
  latestPoint,
  pageWidth,
  pageHeight
}: {
  points: readonly ClientPoint[];
  latestPoint: ClientPoint;
  pageWidth: number;
  pageHeight: number;
}) {
  const pathPoints = lassoPointsForPreview(points, latestPoint);
  const pathD = lassoPathD(pathPoints);
  return (
    <svg
      className="selection-lasso-surface"
      aria-hidden="true"
      viewBox={`0 0 ${pageWidth} ${pageHeight}`}
      style={{
        width: `calc(${pageWidth}px * var(--page-scale))`,
        height: `calc(${pageHeight}px * var(--page-scale))`
      }}
    >
      {pathD ? <path className="selection-lasso-fill" d={pathD} /> : null}
      {pathD ? <path className="selection-lasso-path" d={pathD} /> : null}
    </svg>
  );
}

// One bounding box + rotate/resize handles around a multi-object selection, so the
// whole group can be rotated or scaled as one. Reuses the per-molecule handle classes.
export function GroupSelectionOverlay({
  bounds,
  canProjectedPlaneTilt,
  rotationHandlesVisible,
  handlesHidden,
  onProjectedPlaneTiltStart,
  onRotateStart,
  onResizeStart
}: {
  bounds: SelectionBounds;
  canProjectedPlaneTilt: boolean;
  rotationHandlesVisible: boolean;
  handlesHidden: boolean;
  onProjectedPlaneTiltStart(event: PointerEvent<HTMLButtonElement>): void;
  onRotateStart(event: PointerEvent<HTMLButtonElement>): void;
  onResizeStart(corner: ObjectResizeCorner): (event: PointerEvent<HTMLButtonElement>) => void;
}) {
  return (
    <div
      className="object-transform-frame group-selection-frame"
      data-group-selection="true"
      data-has-tilt3d={canProjectedPlaneTilt ? "true" : undefined}
      style={{
        left: `calc(${bounds.x}px * var(--page-scale))`,
        top: `calc(${bounds.y}px * var(--page-scale))`,
        width: `calc(${bounds.width}px * var(--page-scale))`,
        height: `calc(${bounds.height}px * var(--page-scale))`
      }}
    >
      {!handlesHidden && <><ObjectResizeHandles
        targetLabel="selected group"
        onResizeDoubleClick={() => (event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onResizeStart={onResizeStart}
      />
      {/*
        The 2D rotate handle is a privileged control of the group frame: like the always-on
        resize handles above, it stays visible whenever a group is selected and does not wait
        for the shift-key reveal (rotationHandlesVisible) that gates the per-object handles.
        The heavier 3D-tilt handle below stays shift-gated.
      */}
      <button
        type="button"
        className="object-rotate-handle"
        aria-label="Rotate selected group"
        data-selection-rotate-handle="true"
        data-group-rotate-handle="true"
        title="Rotate selected group"
        onPointerDown={onRotateStart}
      >
        <RotateSelectionIcon />
      </button>
      {canProjectedPlaneTilt && rotationHandlesVisible ? (
        <button
          type="button"
          className="object-tilt3d-handle"
          aria-label="3D rotate selected molecules"
          data-selection-tilt3d-handle="true"
          data-group-tilt3d-handle="true"
          title="3D rotate selected molecules"
          onPointerDown={onProjectedPlaneTiltStart}
        >
          <ProjectedPlaneTiltIcon />
        </button>
      ) : null}</>}
    </div>
  );
}

function lassoPathD(points: readonly ClientPoint[]): string {
  if (points.length < 2) {
    return "";
  }

  const commands = points.map((point, index) =>
    `${index === 0 ? "M" : "L"} ${formatSvgNumber(point.x)} ${formatSvgNumber(point.y)}`
  );
  return points.length >= 3 ? `${commands.join(" ")} Z` : commands.join(" ");
}
