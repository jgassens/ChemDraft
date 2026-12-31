import type { MoleculeAtom, MoleculeObject, NativeDrawingStyle } from "@chemdraft/chem-core";
import { type AtomLabelAnchor, type AtomLabelLayout, type AtomLabelPlan, planMoleculeAtomLabels } from "@chemdraft/layout-engine";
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
  /** The atom's own drawn charge. */
  charge?: string;
  labelStyle: NativeDrawingStyle;
  labelAnchor?: AtomLabelAnchor;
  anchorOffset: { x: number; y: number };
  /** Its layout, a charge sign kept clear of its bonds and of the other labels' ink. */
  layout: AtomLabelLayout;
}

/**
 * The page's label plan for one frame of the spin: the frame's molecule (`spinFrameMolecule`, its real bonds, before the
 * overlay paints them plain and depth-cued) planned once by the page planner, at the molecule's drawing style and the
 * session's resolved per-atom styles. The overlay draws its labels from these plans (`spinOverlayLabelLayouts`) and cuts
 * its bonds for them (`spinJoinedBondFragments`), so the two agree with each other and with the page the spin flattens to.
 */
export function spinFrameLabelPlans(
  state: SpinOverlayLabelSource,
  projection: Pick<SpinProjection, "atoms">,
  drawingStyle: NativeDrawingStyle
): AtomLabelPlan[] {
  const atomLabelStyles = new Map<string, NativeDrawingStyle>();
  state.atoms.forEach((source, index) => {
    const style = state.atomLabelStyles[index];
    if (style) atomLabelStyles.set(source.id, style);
  });
  return planMoleculeAtomLabels(spinFrameMolecule(state.sourceMolecule, projection), undefined, undefined, drawingStyle, atomLabelStyles);
}

/**
 * The overlay's labels for one frame, in projection order: the text, anchor, layout and charge-sign placement of the
 * page drawing the overlay flattens to. `plans` is the frame's plan (`spinFrameLabelPlans`), planned here where the
 * caller has none; a caller that also cuts the frame's bonds passes the one plan to both.
 */
export function spinOverlayLabelLayouts(
  state: SpinOverlayLabelSource,
  projection: Pick<SpinProjection, "atoms">,
  drawingStyle: NativeDrawingStyle,
  plans: readonly AtomLabelPlan[] = spinFrameLabelPlans(state, projection, drawingStyle)
): SpinOverlayLabel[] {
  const atomIndex = new Map(state.atoms.map((atom, index) => [atom.id, index] as const));
  const planByAtomIndex: (AtomLabelPlan | undefined)[] = new Array(state.atoms.length);
  for (const plan of plans) {
    const index = atomIndex.get(plan.atom.id);
    if (index !== undefined) planByAtomIndex[index] = plan;
  }
  const labels: SpinOverlayLabel[] = [];
  for (const atom of projection.atoms) {
    const plan = planByAtomIndex[atom.index];
    if (!state.atomLabels[atom.index] || !plan) continue;
    labels.push({
      atom, label: plan.label, labelStyle: plan.drawingStyle,
      ...(plan.charge ? { charge: plan.charge } : {}),
      ...(plan.labelAnchor ? { labelAnchor: plan.labelAnchor } : {}),
      anchorOffset: plan.anchorOffset, layout: plan.layout
    });
  }
  return labels;
}
