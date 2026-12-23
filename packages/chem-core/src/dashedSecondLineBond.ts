/**
 * The display-only bond styles, in one place:
 * - "dashed-second-line": a double bond drawn with its second line dashed, as in a transition
 *   state. Chemically an ordinary double bond.
 * - "dashed-single": a single bond drawn dashed. Chemically an ordinary single bond, never a
 *   dative bond (a dative bond is single + "dashed", `isDativeBond`).
 * Molfile and SMILES cannot say either, so writers emit the plain bond and one warning built here,
 * and every caller that refuses on a writer warning lets exactly that warning through.
 */

interface BondShape {
  order?: string;
  stereo?: string;
  display?: { bondStyle?: string };
}

export const DashedSecondLineBondStyle = "dashed-second-line";
export const DashedSingleBondStyle = "dashed-single";
export type DisplayOnlyBondStyle = typeof DashedSecondLineBondStyle | typeof DashedSingleBondStyle;

/** Whether a bond of this order and stereo can carry the style; elsewhere the schema drops it. */
export function bondKeepsDashedSecondLine(bond: Pick<BondShape, "order" | "stereo">): boolean {
  return bond.order === "double" && bond.stereo === undefined;
}

export function bondKeepsDashedSingle(bond: Pick<BondShape, "order">): boolean {
  return bond.order === "single";
}

export function bondKeepsDisplayOnlyStyle(bond: Pick<BondShape, "order" | "stereo">, style: DisplayOnlyBondStyle): boolean {
  return style === DashedSecondLineBondStyle ? bondKeepsDashedSecondLine(bond) : bondKeepsDashedSingle(bond);
}

export function isDisplayOnlyBondStyle(style: string | undefined): style is DisplayOnlyBondStyle {
  return style === DashedSecondLineBondStyle || style === DashedSingleBondStyle;
}

/** The display-only style a bond really carries, or undefined. */
export function displayOnlyBondStyle(bond: BondShape): DisplayOnlyBondStyle | undefined {
  const style = bond.display?.bondStyle;
  return isDisplayOnlyBondStyle(style) && bondKeepsDisplayOnlyStyle(bond, style) ? style : undefined;
}

export function isDashedSecondLineBond(bond: BondShape): boolean {
  return displayOnlyBondStyle(bond) === DashedSecondLineBondStyle;
}

export function isDashedSingleBond(bond: BondShape): boolean {
  return displayOnlyBondStyle(bond) === DashedSingleBondStyle;
}

/** The one writer warning for a display-only style; `format` is "SMILES" for the SMILES writer. */
export function displayOnlyBondStyleWriterWarning(style: DisplayOnlyBondStyle, format?: "SMILES"): string {
  const [what, order, code] = style === DashedSecondLineBondStyle
    ? ["A double bond with one dashed line", "double", 2]
    : ["A dashed single bond", "single", 1];
  return format
    ? `${what} has no ${format} form; written to ${format} as ${order}, dashed style not preserved.`
    : `${what} has no molfile form; written as bond type ${code} (${order}), dashed style not preserved.`;
}

export function dashedSecondLineWriterWarning(format?: "SMILES"): string {
  return displayOnlyBondStyleWriterWarning(DashedSecondLineBondStyle, format);
}

export function dashedSingleWriterWarning(format?: "SMILES"): string {
  return displayOnlyBondStyleWriterWarning(DashedSingleBondStyle, format);
}

/** Adds a style's warning once per write, however many such bonds the molecule holds. */
export function reportDisplayOnlyBondStyle(warnings: string[] | undefined, style: DisplayOnlyBondStyle, format?: "SMILES"): void {
  const warning = displayOnlyBondStyleWriterWarning(style, format);
  if (warnings && !warnings.includes(warning)) warnings.push(warning);
}

export function reportDashedSecondLineBond(warnings: string[] | undefined, format?: "SMILES"): void {
  reportDisplayOnlyBondStyle(warnings, DashedSecondLineBondStyle, format);
}

/** One SMILES warning per display-only style the bonds hold, in a fixed order. */
export function displayOnlyBondStyleSmilesWarnings(bonds: readonly BondShape[]): string[] {
  const held = new Set(bonds.map(displayOnlyBondStyle));
  return ([DashedSecondLineBondStyle, DashedSingleBondStyle] as const)
    .filter(style => held.has(style))
    .map(style => displayOnlyBondStyleWriterWarning(style, "SMILES"));
}

function isStyleWriterWarning(warning: string, style: DisplayOnlyBondStyle, bonds: readonly BondShape[]): boolean {
  return (warning === displayOnlyBondStyleWriterWarning(style) || warning === displayOnlyBondStyleWriterWarning(style, "SMILES"))
    && bonds.some(bond => displayOnlyBondStyle(bond) === style);
}

/**
 * True only for a display-only style's own writer warning, and only when the molecule written
 * really holds a bond of that style. Callers that refuse on any writer warning let exactly this
 * one through.
 */
export function isDisplayOnlyBondStyleWriterWarning(warning: string, bonds: readonly BondShape[]): boolean {
  return isStyleWriterWarning(warning, DashedSecondLineBondStyle, bonds) || isStyleWriterWarning(warning, DashedSingleBondStyle, bonds);
}

export function isDashedSecondLineWriterWarning(warning: string, bonds: readonly BondShape[]): boolean {
  return isStyleWriterWarning(warning, DashedSecondLineBondStyle, bonds);
}

/** The writer warnings left once every display-only style's own warning is let through. */
export function warningsBesideDisplayOnlyBondStyles(warnings: readonly string[], bonds: readonly BondShape[]): string[] {
  return warnings.filter(warning => !isDisplayOnlyBondStyleWriterWarning(warning, bonds));
}

/** The name the J20 callers use; it lets every display-only style through. */
export const warningsBesideDashedSecondLine = warningsBesideDisplayOnlyBondStyles;

interface StyledBond extends BondShape {
  id: string;
  fromAtomId: string;
  toAtomId: string;
}

/**
 * A rewrite of a molecule's bonds (a plugin write) that resubmits a bond with a display-only style
 * without any bondStyle keeps the style: the same bond (by id and its two atoms, or else by the
 * same two atoms) still able to carry it. Another explicit bondStyle wins. Returns `after` itself
 * when nothing is kept.
 */
export function keepDisplayOnlyBondStyles<T extends StyledBond>(before: readonly StyledBond[], after: readonly T[]): readonly T[] {
  const styled = before.filter(bond => displayOnlyBondStyle(bond) !== undefined);
  if (!styled.length) return after;
  const joins = (bond: StyledBond, other: StyledBond) =>
    (bond.fromAtomId === other.fromAtomId && bond.toAtomId === other.toAtomId) ||
    (bond.fromAtomId === other.toAtomId && bond.toAtomId === other.fromAtomId);
  const kept = new Map<T, DisplayOnlyBondStyle>();
  for (const old of styled) {
    const style = displayOnlyBondStyle(old)!;
    const same = after.find(bond => bond.id === old.id && joins(bond, old)) ?? after.find(bond => joins(bond, old));
    if (same && same.display?.bondStyle === undefined && bondKeepsDisplayOnlyStyle(same, style)) kept.set(same, style);
  }
  if (!kept.size) return after;
  return after.map(bond => kept.has(bond)
    ? { ...bond, display: { ...bond.display, bondStyle: kept.get(bond)! } } : bond);
}

/** The name the J20 callers use; it keeps every display-only style. */
export const keepDashedSecondLineStyles = keepDisplayOnlyBondStyles;
