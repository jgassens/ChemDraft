import type { MoleculeAtom, MoleculeBond, MoleculeObject, NativeDrawingStyle } from "@chemdraft/chem-core";
import {
  type AtomLabelAnchor, type AtomLabelBondDirection, type AtomLabelBondIndex, type AtomLabelLayout,
  atomDisplayLabelPlacement, atomLabelAnchorOffset, atomLabelBondDirections, atomLabelBondIndex, atomLabelLayout, atomLabelLayoutsClearOfNeighbourLabels,
  atomLabelReadsBondDirections, atomOfDrawnLabel, nativeBondOrderResolution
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
  // The frame's atoms and bonds, a double bond's second line on the side it is drawn on: what the overlay's bonds are
  // drawn from and cut for. Bond orders and the lookups are resolved once for the frame.
  const { atoms, bonds } = spinFrameMolecule(state.sourceMolecule, projection);
  const resolution = nativeBondOrderResolution(atoms, bonds);
  const projectedAtomById = resolution.atomById;
  // Each atom's own bonds.
  const bondsByAtom = new Map<string, MoleculeBond[]>();
  for (const bond of bonds) {
    for (const id of [bond.fromAtomId, bond.toAtomId]) {
      const own = bondsByAtom.get(id);
      if (own) own.push(bond);
      else bondsByAtom.set(id, [bond]);
    }
  }
  // Where the bonds lie: built on the first charged label.
  let bondIndex: AtomLabelBondIndex | undefined;
  let signs = false;
  const labels = projection.atoms.flatMap((atom): SpinOverlayLabel[] => {
    const drawnLabel = state.atomLabels[atom.index];
    if (!drawnLabel) return [];
    const labelStyle = state.atomLabelStyles[atom.index] ?? drawingStyle;
    const source = state.atoms[atom.index];
    const drawnAtom = source && projectedAtomById.get(source.id);
    const placement = drawnAtom
      ? atomDisplayLabelPlacement(drawnAtom, bondsByAtom.get(drawnAtom.id) ?? [], labelStyle, atoms, resolution)
      : undefined;
    const label = placement?.label ?? drawnLabel;
    // Read as the page reads them: from the atom, which a label drawn off it (`labelOffset`) is not on, each
    // bond at its own style, and every bond passing near the label as well as the atom's own.
    let bondDirections: AtomLabelBondDirection[] | undefined;
    if (drawnAtom && atomLabelReadsBondDirections(label)) {
      bondIndex ??= atomLabelBondIndex(bonds, projectedAtomById, drawingStyle);
      bondDirections = atomLabelBondDirections(atomOfDrawnLabel(drawnAtom, placement?.anchor), bonds, projectedAtomById, labelStyle,
        { molecule: state.sourceMolecule, bondIndex, room: placement?.anchor?.inChain?.room });
      signs = true;
    }
    const layout = atomLabelLayout(label, labelStyle, placement?.anchor, bondDirections, undefined, placement?.charge);
    const anchorOffset = drawnAtom ? atomLabelAnchorOffset(drawnAtom, label, labelStyle, layout) : { x: 0, y: 0 };
    return [{
      atom, label, labelStyle, ...(placement?.charge ? { charge: placement.charge } : {}),
      ...(placement?.anchor ? { labelAnchor: placement.anchor } : {}),
      ...(bondDirections ? { bondDirections } : {}), anchorOffset, layout
    }];
  });
  if (!signs) return labels;
  const clearLayouts = atomLabelLayoutsClearOfNeighbourLabels(labels.map((entry) => ({
    anchor: { x: entry.atom.sx + entry.anchorOffset.x, y: entry.atom.sy + entry.anchorOffset.y },
    label: entry.label,
    charge: entry.charge,
    drawingStyle: entry.labelStyle,
    labelAnchor: entry.labelAnchor,
    bondDirections: entry.bondDirections,
    layout: entry.layout
  })));
  return labels.map((entry, index) => clearLayouts[index] === entry.layout ? entry : { ...entry, layout: clearLayouts[index]! });
}
