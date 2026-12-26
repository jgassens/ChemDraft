export type ReactionBalanceArrowKind = "forward" | "equilibrium" | "retrosynthetic" | "resonance";

export interface ReactionBalanceStructure {
  formula?: string;
  formalCharge?: number;
}

export interface ReactionBalanceInput {
  arrowKind: ReactionBalanceArrowKind;
  reactants: readonly ReactionBalanceStructure[];
  products: readonly ReactionBalanceStructure[];
  hasArrowText: boolean;
}

const ELEMENTS = new Set([
  "H", "He", "Li", "Be", "B", "C", "N", "O", "F", "Ne",
  "Na", "Mg", "Al", "Si", "P", "S", "Cl", "Ar", "K", "Ca",
  "Sc", "Ti", "V", "Cr", "Mn", "Fe", "Co", "Ni", "Cu", "Zn",
  "Ga", "Ge", "As", "Se", "Br", "Kr", "Rb", "Sr", "Y", "Zr",
  "Nb", "Mo", "Tc", "Ru", "Rh", "Pd", "Ag", "Cd", "In", "Sn",
  "Sb", "Te", "I", "Xe", "Cs", "Ba", "La", "Ce", "Pr", "Nd",
  "Pm", "Sm", "Eu", "Gd", "Tb", "Dy", "Ho", "Er", "Tm", "Yb",
  "Lu", "Hf", "Ta", "W", "Re", "Os", "Ir", "Pt", "Au", "Hg",
  "Tl", "Pb", "Bi", "Po", "At", "Rn", "Fr", "Ra", "Ac", "Th",
  "Pa", "U", "Np", "Pu", "Am", "Cm", "Bk", "Cf", "Es", "Fm",
  "Md", "No", "Lr", "Rf", "Db", "Sg", "Bh", "Hs", "Mt", "Ds",
  "Rg", "Cn", "Nh", "Fl", "Mc", "Lv", "Ts", "Og"
]);

interface Side {
  elements: Map<string, number>;
  formalCharge: number;
}

interface Excess {
  element: string;
  count: number;
}

function addTo(elements: Map<string, number>, element: string, count: number): boolean {
  const total = (elements.get(element) ?? 0) + count;
  if (!Number.isSafeInteger(total)) return false;
  elements.set(element, total);
  return true;
}

/** Add one engine formula (Hill order, isotopes as `[13C]`, D and T) to a side's element counts. */
function addFormula(elements: Map<string, number>, formula: string): boolean {
  let index = 0;
  while (index < formula.length) {
    let element: string;
    if (formula[index] === "[") {
      const close = formula.indexOf("]", index + 1);
      const isotope = close < 0 ? null : formula.slice(index + 1, close).match(/^[1-9][0-9]*([A-Z][a-z]?)$/);
      if (!isotope) return false;
      element = isotope[1]!;
      index = close + 1;
    } else {
      const ordinary = formula.slice(index).match(/^[A-Z][a-z]?/);
      if (!ordinary) return false;
      element = ordinary[0];
      index += element.length;
    }
    if (element === "D" || element === "T") element = "H";
    if (!ELEMENTS.has(element)) return false;
    const digits = formula.slice(index).match(/^[0-9]+/)?.[0] ?? "";
    const count = digits ? Number(digits) : 1;
    if (!Number.isSafeInteger(count) || count < 1 || !addTo(elements, element, count)) return false;
    index += digits.length;
  }
  return true;
}

function side(structures: readonly ReactionBalanceStructure[]): Side | undefined {
  const elements = new Map<string, number>();
  let formalCharge = 0;
  for (const { formula, formalCharge: charge } of structures) {
    if (!formula || !Number.isSafeInteger(charge) || !addFormula(elements, formula)) return undefined;
    formalCharge += charge!;
    if (!Number.isSafeInteger(formalCharge)) return undefined;
  }
  return { elements, formalCharge };
}

function elementOrder(a: string, b: string): number {
  if (a === "C") return b === "C" ? 0 : -1;
  if (b === "C") return 1;
  if (a === "H") return b === "H" ? 0 : 1;
  if (b === "H") return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function join(parts: readonly string[]): string {
  return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function atomPhrase(parts: readonly Excess[]): string {
  const named = parts.slice(0, 6).map(({ element, count }) => `${count} more ${element}`);
  return parts.length > 6 ? `${named.join(", ")} and others` : join(named);
}

function charge(value: number): string {
  return value === 0 ? "0" : `${value > 0 ? "+" : "−"}${Math.abs(value)}`;
}

function chargePhrase(to: number, from: number): string {
  return `a total charge of ${charge(to)} instead of ${charge(from)}`;
}

/** The drawn sides of a comparison and the per-element difference `right − left` in chemical order. */
interface Comparison {
  left: Side;
  right: Side;
  delta: Map<string, number>;
}

/** Elements the `right` side (sign 1) or the `left` side (sign −1) has more of. */
function excess({ delta }: Comparison, sign: 1 | -1, includeHydrogen: boolean): Excess[] {
  return [...delta].map(([element, count]) => ({ element, count: sign * count }))
    .filter(({ element, count }) => count > 0 && (includeHydrogen || element !== "H"))
    .sort((a, b) => elementOrder(a.element, b.element));
}

/** Forward and retrosynthetic: `left` holds the reactants or precursors, `right` the products or target. */
function oneWayWarning(comparison: Comparison, arrowKind: "forward" | "retrosynthetic", hasArrowText: boolean): string | undefined {
  const { left, right, delta } = comparison;
  const unexplained = excess(comparison, 1, false);
  if (unexplained.length) {
    if (arrowKind === "retrosynthetic") {
      return `The target has ${atomPhrase(unexplained)} than the precursors. A precursor may be missing, a second equivalent may be needed, or a structure is wrong.`;
    }
    return `The products have ${atomPhrase(unexplained)} than the drawn reactants. ${hasArrowText
      ? "Check that what is written on the arrow supplies them; otherwise a reactant is missing or a structure is wrong."
      : "A reactant may be missing, a second equivalent may be needed, or a structure is wrong."}`;
  }
  if (excess(comparison, -1, false).length || hasArrowText) return undefined;
  const hydrogen = delta.get("H") ?? 0;
  if (hydrogen === 0 && left.formalCharge === right.formalCharge) return undefined;
  if (arrowKind === "retrosynthetic") {
    const parts = [
      ...(hydrogen === 0 ? [] : [`${Math.abs(hydrogen)} ${hydrogen < 0 ? "more" : "fewer"} H`]),
      ...(left.formalCharge === right.formalCharge ? [] : [chargePhrase(left.formalCharge, right.formalCharge)])
    ];
    return `The precursors have the same heavy atoms as the target but ${join(parts)}. A reagent or a redox step must account for this difference.`;
  }
  const parts = [
    ...(hydrogen === 0 ? [] : [`${Math.abs(hydrogen)} ${hydrogen > 0 ? "more" : "fewer"} H`]),
    ...(left.formalCharge === right.formalCharge ? [] : [chargePhrase(right.formalCharge, left.formalCharge)])
  ];
  return `Both sides have the same heavy atoms, but the products have ${join(parts)}. Nothing on the arrow explains this.`;
}

function exactWarning(comparison: Comparison, arrowKind: "equilibrium" | "resonance"): string | undefined {
  const { left, right } = comparison;
  const rightHas = excess(comparison, 1, true), leftHas = excess(comparison, -1, true);
  if (!rightHas.length && !leftHas.length && left.formalCharge === right.formalCharge) return undefined;
  const [leftName, rightName] = arrowKind === "equilibrium" ? ["reactants", "products"] : ["forms on the left", "forms on the right"];
  const atomParts = [
    ...(rightHas.length ? [`the ${rightName} have ${atomPhrase(rightHas)} than the ${leftName}`] : []),
    ...(leftHas.length ? [`the ${leftName} have ${atomPhrase(leftHas)} than the ${rightName}`] : [])
  ];
  const differencesText = join(atomParts);
  const sentences = [
    ...(differencesText ? [`${differencesText[0]!.toUpperCase()}${differencesText.slice(1)}.`] : []),
    ...(left.formalCharge === right.formalCharge ? [] : [`The ${rightName} have ${chargePhrase(right.formalCharge, left.formalCharge)}.`])
  ];
  sentences.push(arrowKind === "equilibrium"
    ? "An equilibrium must have the same atoms and total charge on both sides."
    : "Resonance forms must have the same atoms and the same total charge.");
  return sentences.join(" ");
}

/** Compare only definite, engine-reported compositions; incomplete facts produce no statement. */
export function reactionBalanceWarning(input: ReactionBalanceInput): string | undefined {
  try {
    const left = side(input.reactants), right = side(input.products);
    if (!left || !right) return undefined;
    const delta = new Map<string, number>();
    for (const element of new Set([...left.elements.keys(), ...right.elements.keys()])) {
      const difference = (right.elements.get(element) ?? 0) - (left.elements.get(element) ?? 0);
      if (!Number.isSafeInteger(difference)) return undefined;
      delta.set(element, difference);
    }
    const comparison = { left, right, delta };
    return input.arrowKind === "equilibrium" || input.arrowKind === "resonance"
      ? exactWarning(comparison, input.arrowKind)
      : oneWayWarning(comparison, input.arrowKind, input.hasArrowText);
  } catch {
    return undefined;
  }
}
