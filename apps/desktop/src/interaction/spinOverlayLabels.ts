import type { MoleculeAtom, MoleculeObject, NativeDrawingStyle } from "@chemdraft/chem-core";
import {
  type AtomLabelAnchor, type AtomLabelBondDirection, type AtomLabelLayout,
  atomLabelReadsBondDirections, prepareMoleculeAtomLabelPlanner, type PreparedMoleculeAtomLabelPlanner
} from "@chemdraft/layout-engine";
import { spinFrameMolecule, type SpinAtom, type SpinProjection } from "./spinOverlay";

/** What the Spin 3D overlay's labels read of its session (`Spin3dState`). */
export interface SpinOverlayLabelSource {
  sourceMolecule: MoleculeObject;
  /** Per atom: the label the 2D drawing shows as the spin starts (undefined = unlabeled carbon). */
  atomLabels: readonly (string | undefined)[];
  /** Per atom: resolved label drawing style. */
  atomLabelStyles: readonly (NativeDrawingStyle | undefined)[];
  /** The source 2D atoms, in projection order. */
  atoms: readonly MoleculeAtom[];
}

/** One label as the overlay paints it for a frame. */
export interface SpinOverlayLabel {
  atom: SpinAtom;
  label: string;
  /** The atom's own drawn charge, carried into the neighbor-label pass. */
  charge?: string;
  labelStyle: NativeDrawingStyle;
  labelAnchor?: AtomLabelAnchor;
  /** The bonds its charge sign keeps clear of; only a charged label reads them (`atomLabelReadsBondDirections`). */
  bondDirections?: readonly AtomLabelBondDirection[];
  anchorOffset: { x: number; y: number };
  /** Its layout, a charge sign kept clear of its bonds and of the other labels' ink. */
  layout: AtomLabelLayout;
}

interface PreparedSpinOverlayLabels {
  atomIndex: ReadonlyMap<string, number>;
  atomLabels: SpinOverlayLabelSource["atomLabels"];
  atomLabelStyles: SpinOverlayLabelSource["atomLabelStyles"];
  atoms: SpinOverlayLabelSource["atoms"];
  drawingStyle: NativeDrawingStyle;
  labelCount: number;
  planner: PreparedMoleculeAtomLabelPlanner;
}

const preparedSpinOverlayLabels = new WeakMap<MoleculeObject, PreparedSpinOverlayLabels>();

/**
 * The overlay's labels for one frame, in projection order. One prepared page planner is cached on the stable source
 * molecule, so the view's fresh state wrapper each render does not rebuild it; changed atoms, labels, resolved styles or
 * drawing style still replace it. The planner reads each frame's projected coordinates and bond sides afresh, returning
 * the same text, anchor, layout and charge-sign placement as the page drawing the overlay flattens to.
 */
export function spinOverlayLabelLayouts(
  state: SpinOverlayLabelSource,
  projection: Pick<SpinProjection, "atoms">,
  drawingStyle: NativeDrawingStyle
): SpinOverlayLabel[] {
  let prepared = preparedSpinOverlayLabels.get(state.sourceMolecule);
  if (!prepared || prepared.drawingStyle !== drawingStyle || prepared.atomLabels !== state.atomLabels
    || prepared.atomLabelStyles !== state.atomLabelStyles || prepared.atoms !== state.atoms) {
    const atomLabelStyles = new Map(state.atoms.flatMap((source, index) => {
      const style = state.atomLabelStyles[index];
      return style ? [[source.id, style] as const] : [];
    }));
    const labelledAtomIds = new Set(state.atoms.flatMap((source, index) => state.atomLabels[index] ? [source.id] : []));
    prepared = {
      atomIndex: new Map(state.atoms.map((atom, index) => [atom.id, index] as const)),
      atomLabels: state.atomLabels, atomLabelStyles: state.atomLabelStyles, atoms: state.atoms, drawingStyle,
      labelCount: labelledAtomIds.size,
      planner: prepareMoleculeAtomLabelPlanner(state.sourceMolecule, drawingStyle, atomLabelStyles, labelledAtomIds)
    };
    preparedSpinOverlayLabels.set(state.sourceMolecule, prepared);
  }
  // The page planner owns the whole frame's label and bond-floor choices, including both atoms' resolved styles.
  const frame = spinFrameMolecule(state.sourceMolecule, projection);
  const { plans, signBonds } = prepared.planner.plan(frame);
  const planByAtomIndex: (typeof plans)[number][] = new Array(state.atoms.length);
  for (const plan of plans) planByAtomIndex[prepared.atomIndex.get(plan.atom.id)!] = plan;
  const labels: SpinOverlayLabel[] = new Array(prepared.labelCount);
  let labelCount = 0;
  for (const atom of projection.atoms) {
    const drawnLabel = state.atomLabels[atom.index];
    const plan = planByAtomIndex[atom.index];
    if (!drawnLabel || !plan) continue;
    const bondDirections: readonly AtomLabelBondDirection[] | undefined = atomLabelReadsBondDirections(plan.label)
      ? signBonds[atom.index]
      : undefined;
    labels[labelCount++] = {
      atom, label: plan.label, labelStyle: plan.drawingStyle,
      ...(plan.charge ? { charge: plan.charge } : {}),
      ...(plan.labelAnchor ? { labelAnchor: plan.labelAnchor } : {}),
      ...(bondDirections ? { bondDirections } : {}), anchorOffset: plan.anchorOffset, layout: plan.layout
    };
  }
  return labels;
}
