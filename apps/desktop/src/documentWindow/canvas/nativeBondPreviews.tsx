import type { CSSProperties } from "react";
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { NativeBondToolDisplayStyle } from "../../documentWorkflow";
import type { ClientPoint } from "../types/canvasTypes";

export function NativeBondGrowthPreview({
  atom,
  candidateDirections,
  direction,
  object,
  arrowAtAtom
}: {
  atom: MoleculeObject["atoms"][number];
  candidateDirections: ClientPoint[];
  direction: ClientPoint;
  object: MoleculeObject;
  /** The click draws a dative arrow that points at this atom, so the heads do too. */
  arrowAtAtom?: boolean;
}) {
  const start = {
    x: atom.x - object.x,
    y: atom.y - object.y
  };
  const previewLength = 30;
  const headLength = 7;
  const headWidth = 4.5;
  const atomRingRadius = 8;
  const arrows = candidateDirections.length > 0 ? candidateDirections : [direction];

  return (
    <g className="native-bond-growth-preview" data-preview-atom-id={atom.id}>
      {arrows.map((candidateDirection, index) => {
        const selected = directionsNearlyEqual(candidateDirection, direction);
        const end = {
          x: start.x + candidateDirection.x * previewLength,
          y: start.y + candidateDirection.y * previewLength
        };
        // A head that points at the atom stops at the ring around it.
        const tip = arrowAtAtom ? {
          x: start.x + candidateDirection.x * atomRingRadius,
          y: start.y + candidateDirection.y * atomRingRadius
        } : end;
        const back = arrowAtAtom ? -headLength : headLength;
        const headBase = {
          x: tip.x - candidateDirection.x * back,
          y: tip.y - candidateDirection.y * back
        };
        const normal = {
          x: -candidateDirection.y,
          y: candidateDirection.x
        };
        const headPoints = [
          tip,
          {
            x: headBase.x + normal.x * headWidth,
            y: headBase.y + normal.y * headWidth
          },
          {
            x: headBase.x - normal.x * headWidth,
            y: headBase.y - normal.y * headWidth
          }
        ].map((point) => `${point.x},${point.y}`).join(" ");
        const suffix = selected ? "selected" : "alternate";

        return (
          <g
            className={`native-bond-preview-option native-bond-preview-option-${suffix}`}
            data-preview-option={suffix}
            key={`${candidateDirection.x.toFixed(3)}-${candidateDirection.y.toFixed(3)}-${index}`}
          >
            <line
              className={`native-bond-preview-arrow native-bond-preview-arrow-${suffix}`}
              x1={start.x}
              y1={start.y}
              x2={end.x}
              y2={end.y}
            />
            <polygon
              className={`native-bond-preview-arrow-head native-bond-preview-arrow-head-${suffix}`}
              points={headPoints}
            />
          </g>
        );
      })}
      <circle
        className="native-atom-hover"
        cx={start.x}
        cy={start.y}
        r={atomRingRadius}
      />
    </g>
  );
}

function directionsNearlyEqual(left: ClientPoint, right: ClientPoint): boolean {
  return Math.hypot(left.x - right.x, left.y - right.y) < 0.01;
}

/** The rubber band's look for the bond the drag will draw: dots, dashes, or a solid line with a head. */
const freeformLineStyles: Partial<Record<NativeBondToolDisplayStyle, CSSProperties>> = {
  hydrogen: { strokeDasharray: "0.1 4.2", strokeWidth: 2.4 },
  "dashed-single": { strokeDasharray: "6 4", strokeLinecap: "butt" },
  dative: { strokeDasharray: "none", strokeLinecap: "butt" }
};

export function NativeFreeformBondPreview({
  atom,
  newAtomPoint,
  object,
  targetAtom,
  editsExistingBond,
  bondStyle,
  arrowAtStart
}: {
  atom: MoleculeObject["atoms"][number];
  newAtomPoint: ClientPoint;
  object: MoleculeObject;
  targetAtom?: MoleculeObject["atoms"][number];
  /** The drag lands on a bond the atom already has, so there is no new endpoint to mark. */
  editsExistingBond?: boolean;
  /** The tool's bond, when it is drawn in a style of its own. */
  bondStyle?: NativeBondToolDisplayStyle;
  /** A dative arrow's head is at the atom the drag left, not at the pointer. */
  arrowAtStart?: boolean;
}) {
  const start = {
    x: atom.x - object.x,
    y: atom.y - object.y
  };
  const end = {
    x: newAtomPoint.x - object.x,
    y: newAtomPoint.y - object.y
  };
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  const tip = arrowAtStart ? start : end;
  const tail = arrowAtStart ? end : start;
  const headLength = Math.min(10, length * 0.6);
  const headWidth = 4.5;
  const towardTip = length > 0 ? { x: (tip.x - tail.x) / length, y: (tip.y - tail.y) / length } : { x: 0, y: 0 };
  const headBase = { x: tip.x - towardTip.x * headLength, y: tip.y - towardTip.y * headLength };
  const head = [
    tip,
    { x: headBase.x - towardTip.y * headWidth, y: headBase.y + towardTip.x * headWidth },
    { x: headBase.x + towardTip.y * headWidth, y: headBase.y - towardTip.x * headWidth }
  ].map((point) => `${point.x},${point.y}`).join(" ");

  return (
    <g className="native-freeform-bond-preview" data-freeform-preview-atom-id={atom.id} data-freeform-bond-style={bondStyle}>
      <line
        className="native-bond-freeform-line"
        style={bondStyle ? freeformLineStyles[bondStyle] : undefined}
        x1={start.x}
        y1={start.y}
        x2={end.x}
        y2={end.y}
      />
      {bondStyle === "dative" && length > 0 ? (
        <polygon className="native-bond-preview-arrow-head native-freeform-dative-head" points={head} />
      ) : null}
      <circle
        className="native-atom-hover"
        cx={start.x}
        cy={start.y}
        r="8"
      />
      {editsExistingBond ? null : <circle
        className="native-freeform-endpoint"
        cx={end.x}
        cy={end.y}
        r="3.5"
      />}
      {targetAtom ? (
        <circle
          className="native-freeform-target-atom"
          cx={targetAtom.x - object.x}
          cy={targetAtom.y - object.y}
          r="9.5"
        />
      ) : null}
    </g>
  );
}
