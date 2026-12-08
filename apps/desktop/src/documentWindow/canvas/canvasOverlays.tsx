import type { buildCrosshairTicks } from "@chemdraft/viewport-engine";
import { defaultMechanismArrowControls } from "@chemdraft/layout-engine";
import { type NativeTemplatePlacementPlan, nativeMoleculeInvalidAtomStates } from "../../documentWorkflow";
import type { ClientPoint } from "../types/canvasTypes";

export function MechanismArrowPreviewOverlay({
  preview,
  pageWidth,
  pageHeight
}: {
  preview: { arrowKind: "full-headed" | "half-headed"; sourcePoint: ClientPoint; latestPoint: ClientPoint };
  pageWidth: number;
  pageHeight: number;
}) {
  const controls = defaultMechanismArrowControls(preview.sourcePoint, preview.latestPoint);
  const pathD = controls.length === 1
    ? `M ${preview.sourcePoint.x} ${preview.sourcePoint.y} Q ${controls[0].x} ${controls[0].y} ${preview.latestPoint.x} ${preview.latestPoint.y}`
    : `M ${preview.sourcePoint.x} ${preview.sourcePoint.y} C ${controls[0].x} ${controls[0].y} ${controls[1].x} ${controls[1].y} ${preview.latestPoint.x} ${preview.latestPoint.y}`;

  return (
    <div className="mechanism-arrow-preview-overlay" aria-hidden="true">
      <svg
        className="mechanism-arrow-preview-layer"
        viewBox={`0 0 ${pageWidth} ${pageHeight}`}
        style={{
          width: `calc(${pageWidth}px * var(--page-scale))`,
          height: `calc(${pageHeight}px * var(--page-scale))`
        }}
      >
        <path className="mechanism-arrow-preview-path" d={pathD} data-arrow-kind={preview.arrowKind} />
      </svg>
    </div>
  );
}

export function CrosshairOverlay({
  horizontalTicks,
  verticalTicks
}: {
  horizontalTicks: ReturnType<typeof buildCrosshairTicks>;
  verticalTicks: ReturnType<typeof buildCrosshairTicks>;
}) {
  return (
    <div className="crosshair-overlay" aria-hidden="true">
      <div className="crosshair-axis crosshair-axis-vertical" />
      <div className="crosshair-axis crosshair-axis-horizontal" />
      {verticalTicks.map((tick) => (
        <span
          className={["crosshair-tick", "crosshair-tick-on-vertical", `crosshair-tick-${tick.kind}`].join(" ")}
          key={`vertical-${tick.index}`}
          style={{ top: `calc(${tick.position}px * var(--page-scale))` }}
        />
      ))}
      {horizontalTicks.map((tick) => (
        <span
          className={["crosshair-tick", "crosshair-tick-on-horizontal", `crosshair-tick-${tick.kind}`].join(" ")}
          key={`horizontal-${tick.index}`}
          style={{ left: `calc(${tick.position}px * var(--page-scale))` }}
        />
      ))}
    </div>
  );
}

/**
 * On-canvas "Generating 3D…" cue shown over a molecule while its FIRST conformer embed
 * runs (the one-time ~1–2s cost a prefetch cache-hit otherwise hides). Positioned in the
 * same page-coordinate frame the SpinOverlay uses (a % of the positioned canvas area), so
 * it lands on the molecule at any zoom. Purely additive chrome — never touches the document
 * or the conformer geometry. Its CSS fade-in is delayed so a fast cache-hit (~90ms, which
 * unmounts this almost immediately) never flashes it.
 */
export function Spin3dGeneratingCue({ box, atomCount, pageWidth, pageHeight }: {
  box: { x: number; y: number; width: number; height: number };
  atomCount: number;
  pageWidth: number;
  pageHeight: number;
}) {
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  const leftPct = pageWidth > 0 ? (centerX / pageWidth) * 100 : 50;
  const topPct = pageHeight > 0 ? (centerY / pageHeight) * 100 : 50;
  return (
    <div
      aria-hidden="true"
      data-spin3d-generating="true"
      className="spin3d-generating-cue"
      style={{ left: `${leftPct}%`, top: `${topPct}%` }}
    >
      <span className="spin3d-generating-cue__spinner" />
      <span>Generating 3D… ({atomCount} atoms)</span>
    </div>
  );
}

export function NativeTemplateGhostOverlay({
  plan,
  pageWidth,
  pageHeight
}: {
  plan: NativeTemplatePlacementPlan;
  pageWidth: number;
  pageHeight: number;
}) {
  const atomById = new Map(plan.molecule.atoms.map((atom) => [atom.id, atom] as const));
  const addedBondIds = new Set(plan.addedBondIds);
  const ghostBonds = plan.molecule.bonds.filter((bond) => addedBondIds.has(bond.id));
  const invalidAtomIds = new Set(nativeMoleculeInvalidAtomStates(plan.molecule).map((state) => state.atomId));
  const touchedAtomIds = new Set<string>(plan.addedAtomIds);
  ghostBonds.forEach((bond) => {
    touchedAtomIds.add(bond.fromAtomId);
    touchedAtomIds.add(bond.toAtomId);
  });
  const producesInvalidAtom = [...touchedAtomIds].some((atomId) => invalidAtomIds.has(atomId));
  return (
    <svg
      className="native-template-ghost-surface"
      data-ghost-invalid={producesInvalidAtom ? "true" : undefined}
      aria-hidden="true"
      viewBox={`0 0 ${pageWidth} ${pageHeight}`}
    >
      {ghostBonds.map((bond) => {
        const from = atomById.get(bond.fromAtomId);
        const to = atomById.get(bond.toAtomId);
        return from && to ? (
          <line
            key={bond.id}
            className="native-template-ghost-bond"
            x1={from.x}
            y1={from.y}
            x2={to.x}
            y2={to.y}
          />
        ) : null;
      })}
      {plan.addedAtomIds.map((atomId) => {
        const atom = atomById.get(atomId);
        return atom ? (
          <circle key={atomId} className="native-template-ghost-atom" cx={atom.x} cy={atom.y} r={2.5} />
        ) : null;
      })}
    </svg>
  );
}
