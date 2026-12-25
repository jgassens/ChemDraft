// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import type { Model3DSettings } from "./types";

// RGB, ball radius and van der Waals radius in angstroms.
export const elements: Record<string, [number, number, number]> = {
  H: [0xeef0f2, 0.23, 1.10],
  C: [0x8d949b, 0.33, 1.70],
  N: [0x3f6fd6, 0.32, 1.55],
  O: [0xe0483d, 0.31, 1.52],
  S: [0xe3b52e, 0.40, 1.80],
  F: [0x5fbf4f, 0.30, 1.47],
  Cl: [0x3fae4a, 0.40, 1.75],
  Br: [0x9b4a2c, 0.44, 1.85],
  P: [0xef8a2f, 0.40, 1.80],
  B: [0x999999, 0.30, 1.92],
  Si: [0xc9a87a, 0.44, 2.10],
  As: [0x999999, 0.42, 1.85],
  Se: [0x999999, 0.42, 1.90],
  I: [0x82389e, 0.48, 1.98],
  Li: [0xb874e8, 0.48, 2.12],
  Na: [0x8f63d6, 0.56, 2.50],
  K: [0x7c4bc7, 0.62, 2.73],
  Rb: [0x6a3bb5, 0.64, 3.21],
  Cs: [0x5a2ea6, 0.65, 3.48],
  Mg: [0x68b84a, 0.52, 2.51],
  Ca: [0x4cb55c, 0.58, 2.62],
  Ba: [0x2ea043, 0.64, 3.03],
  Al: [0xa8b2be, 0.50, 2.25],
  Ti: [0x8b98a8, 0.54, 2.46],
  Cr: [0x728ab2, 0.52, 2.45],
  Mn: [0x8c6ba8, 0.52, 2.45],
  Fe: [0xc86436, 0.52, 2.44],
  Co: [0xd07288, 0.50, 2.40],
  Ni: [0x52a868, 0.50, 2.40],
  Cu: [0xc47642, 0.52, 2.38],
  Zn: [0x6f7da2, 0.50, 2.39],
  Ru: [0x4c7c94, 0.55, 2.46],
  Rh: [0x4c7c94, 0.55, 2.44],
  Ir: [0x4c7c94, 0.55, 2.41],
  Pd: [0x326c88, 0.56, 2.15],
  Ag: [0xb8c2cc, 0.58, 2.53],
  Sn: [0x66808a, 0.56, 2.42],
  Pt: [0x9ca4b4, 0.56, 2.29],
  Au: [0xd9a736, 0.58, 2.32],
  Pb: [0x525866, 0.60, 2.60]
};

export const stickRadius = 0.16;

// D and T are isotopes of hydrogen: they look and behave like H, and only their labels differ.
export function isHydrogen(symbol: string): boolean {
  return symbol === "H" || symbol === "D" || symbol === "T";
}

export function element(symbol: string, style: Model3DSettings["style"], dark: boolean) {
  const hydrogen = isHydrogen(symbol);
  const [color, ball, vdw] = hydrogen ? elements.H
    : Object.hasOwn(elements, symbol) ? elements[symbol] : [0x999999, 0.45, 1.95];
  const radius = style === "stick" ? stickRadius : style === "wireframe" ? 0.02 : style === "space-filling" ? vdw : ball;
  return { color: dark && hydrogen ? 0xd9dee3 : color, radius };
}
