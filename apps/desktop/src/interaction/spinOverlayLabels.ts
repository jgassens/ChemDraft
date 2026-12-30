import type { MoleculeAtom, MoleculeObject, NativeDrawingStyle } from "@chemdraft/chem-core";
import {
  type AtomLabelAnchor, type AtomLabelBondDirection, type AtomLabelBondIndex, type AtomLabelLayout,
  atomLabelBondDirections, atomLabelBondIndex, atomLabelReadsBondDirections, atomOfDrawnLabel, nativeBondOrderResolution, planMoleculeAtomLabels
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

/**
 * The overlay's labels for one frame, in projection order. Each label's text, and the characters of it that sit
 * on the atom, come from the function the page takes them from (`atomDisplayLabelPlacement`), read at the
 * projected atoms: a bond that turns to an atom's right turns "OH" to "HO" and "OMe" to "MeO" here in the frame
 * it does on the page, and in the frame the overlay's bonds are cut for that label (`spinJoinedBondFragments`).
 * Which atoms draw a label, their hydrogen counts and Kekulé orders do not turn with the molecule.
 *
 * A charged element's sign keeps clear of the projected bonds (`atomLabelBondDirections`) and of the other
 * labels' ink (`atomLabelLayoutsClearOfNeighbourLabels`), as the page plan (`planMoleculeAtomLabels`) places it
 * in the drawing the overlay flattens to. Its bonds are read through one bond index built for the frame from the
 * projected atoms (`atomLabelBondIndex`), the way the page plan reads them through the molecule's, so each label
 * reads only the bonds near it. Every other label lays out the same without bonds, so reads none, and the
 * neighbour pass runs only when a label has a sign to place.
 */
export function spinOverlayLabelLayouts(
  state: SpinOverlayLabelSource,
  projection: Pick<SpinProjection, "atoms">,
  drawingStyle: NativeDrawingStyle
): SpinOverlayLabel[] {
  // The page planner owns the whole frame's label and bond-floor choices, including both atoms' resolved styles.
  const frame = spinFrameMolecule(state.sourceMolecule, projection);
  const { atoms, bonds } = frame;
  const resolution = nativeBondOrderResolution(atoms, bonds);
  const projectedAtomById = resolution.atomById;
  const atomLabelStyles = new Map(state.atoms.flatMap((source, index) => {
    const style = state.atomLabelStyles[index];
    return style ? [[source.id, style] as const] : [];
  }));
  const plans = planMoleculeAtomLabels(frame, resolution, undefined, drawingStyle, atomLabelStyles);
  const planByAtomId = new Map(plans.map((plan) => [plan.atom.id, plan]));
  // Where the bonds lie: built on the first charged label for the metadata returned beside its finished layout.
  let bondIndex: AtomLabelBondIndex | undefined;
  return projection.atoms.flatMap((atom): SpinOverlayLabel[] => {
    const drawnLabel = state.atomLabels[atom.index];
    const source = state.atoms[atom.index];
    const drawnAtom = source && projectedAtomById.get(source.id);
    const plan = source && planByAtomId.get(source.id);
    if (!drawnLabel || !drawnAtom || !plan) return [];
    let bondDirections: AtomLabelBondDirection[] | undefined;
    if (atomLabelReadsBondDirections(plan.label)) {
      bondIndex ??= atomLabelBondIndex(bonds, projectedAtomById, drawingStyle);
      bondDirections = atomLabelBondDirections(atomOfDrawnLabel(drawnAtom, plan.labelAnchor), bonds, projectedAtomById, plan.drawingStyle,
        { molecule: frame, bondIndex, room: plan.labelAnchor?.inChain?.room });
    }
    return [{
      atom, label: plan.label, labelStyle: plan.drawingStyle,
      ...(plan.charge ? { charge: plan.charge } : {}),
      ...(plan.labelAnchor ? { labelAnchor: plan.labelAnchor } : {}),
      ...(bondDirections ? { bondDirections } : {}), anchorOffset: plan.anchorOffset, layout: plan.layout
    }];
  });
}
