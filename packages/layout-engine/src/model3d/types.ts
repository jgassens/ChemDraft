import type { LayoutBounds, LayoutPoint, PageSvgElementFragment } from "../index";
import type { AtomLabelAnchor } from "../labelGrammar";

export interface Model3DPoint extends LayoutPoint {
  z: number;
}

export interface Model3DAtom {
  id: string;
  element: string;
  position: Model3DPoint;
  formalCharge?: number;
  /** The whole charge the atom's halo shows, when the label's `formalCharge` is not it (a mark drawn beside the model is not repeated as a sign). */
  haloCharge?: number;
  /** The drawing's label when this atom only stands in for it; shown under every atom-label setting. */
  label?: string;
  /** The label's own charge and reading anchor, as the page planned them. */
  labelCharge?: string;
  labelAnchor?: AtomLabelAnchor;
  /** A stand-in for an unknown group: drawn hollow and dashed, never in its simulated element's color. */
  neutral?: boolean;
  /** Added H grows from this atom. An absent ID or missing parent means a drawn H at full strength. */
  parentAtomId?: string;
}

export interface Model3DBond {
  a: string;
  b: string;
  order: "single" | "double" | "triple" | "aromatic" | "hydrogen" | "dative" | "ionic";
}

export interface Model3DSettings {
  style: "ball-stick" | "stick" | "wireframe" | "space-filling";
  look: "flat" | "glossy";
  hydrogens: "all" | "polar" | "none";
  atomLabels: "none" | "heteroatoms" | "all";
  depthFade: number;
  perspective: number;
  background: "none" | "card";
  /** The halo behind a charged atom's ball; `on` when missing. */
  chargeHalo: "on" | "off";
}

export interface Model3DView {
  pivot?: Model3DPoint;
  reach?: number;
  rotation: { w: number; x: number; y: number; z: number };
  center: LayoutPoint;
  unitsPerAngstrom: number;
  dark: boolean;
  /** Hex RGB. */
  paper: string;
}

export interface Model3DInput {
  atoms: readonly Model3DAtom[];
  bonds: readonly Model3DBond[];
  settings?: Partial<Model3DSettings>;
  view: Model3DView;
  idPrefix: string;
  morph?: number;
}

export interface ProjectedModel3DPoint extends LayoutPoint {
  depth: number;
  scale: number;
}

export interface ProjectedModel3DAtom extends ProjectedModel3DPoint {
  id: string;
  /** Semimajor axis of the projected silhouette. */
  radius: number;
  /** Present for space-filling ellipses. Angle in page radians. */
  minorRadius?: number;
  angle?: number;
}

export interface Model3DLayout {
  fragments: PageSvgElementFragment[];
  bounds: LayoutBounds;
  atoms: ProjectedModel3DAtom[];
}
