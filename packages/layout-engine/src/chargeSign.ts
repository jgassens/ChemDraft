// How a charge sign is set beside its letter: one rule for atom labels and the labels of a 3D model.
import { sansSerifLabelFontInk } from "./labelGlyphInk.generated";

/** A charge sign's size as a fraction of its label's font size. */
export const ATOM_LABEL_CHARGE_SIGN_SCALE = 0.75;

/**
 * Where a charge sign's ink is centred, in em of its label's font, below the top of the ink of the letter it is
 * set by: a "+" by a capital N's top, a "-" (or "\u2212") by an O's. At a 10 pt label, 0.93 pt and 1.76 pt. Each
 * sign is placed by its own ink (`atomLabelChargeSignRaiseEm`), read with its letter's from one font
 * (`sansSerifLabelFontInk`), so a "+", whose ink stands far above its baseline, and a "-", whose ink is a thin bar,
 * each land where they should rather than sharing one baseline.
 */
export const ATOM_LABEL_CHARGE_SIGN_INK_DROP_EM: Readonly<Record<"+" | "-", number>> = { "+": 0.093, "-": 0.176 };

/** The sign a charge run is placed by: "-" for a negative charge ("-", "2-", "\u2212"), else "+". */
export function atomLabelChargeSignOf(text: string): "+" | "-" {
  return !text.includes("+") && /[-\u2212]/.test(text) ? "-" : "+";
}

/**
 * How far a charge run's baseline sits above its label's baseline, in em of the label's font: so that, with the
 * sign at `ATOM_LABEL_CHARGE_SIGN_SCALE`, its sign's ink is centred `ATOM_LABEL_CHARGE_SIGN_INK_DROP_EM` below its
 * letter's ink top, at every font size. A count before the sign ("2+") rides on the sign's baseline.
 */
export function atomLabelChargeSignRaiseEm(text: string): number {
  const sign = atomLabelChargeSignOf(text);
  const [, signBottom, , signTop] = sansSerifLabelFontInk[sign]!;
  const letterTop = sansSerifLabelFontInk[sign === "+" ? "N" : "O"]![3];
  return letterTop - ATOM_LABEL_CHARGE_SIGN_INK_DROP_EM[sign] - ATOM_LABEL_CHARGE_SIGN_SCALE * (signBottom + signTop) / 2;
}
