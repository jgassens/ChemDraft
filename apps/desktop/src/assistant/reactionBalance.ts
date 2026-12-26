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

interface Composition {
  elements: ReadonlyMap<string, number>;
  formalCharge: number;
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

function composition(structure: ReactionBalanceStructure): Composition | undefined {
  const { formula, formalCharge } = structure;
  if (!formula || !Number.isSafeInteger(formalCharge)) return undefined;
  const elements = new Map<string, number>();
  let index = 0;
  while (index < formula.length) {
    let element: string;
    if (formula[index] === "[") {
      const close = formula.indexOf("]", index + 1);
      if (close < 0) return undefined;
      const isotope = formula.slice(index + 1, close).match(/^([1-9][0-9]*)([A-Z][a-z]?)$/);
      if (!isotope) return undefined;
      element = isotope[2]!;
      index = close + 1;
    } else {
      const ordinary = formula.slice(index).match(/^([A-Z][a-z]?)/);
      if (!ordinary) return undefined;
      element = ordinary[1]!;
      index += element.length;
    }
    if (element === "D" || element === "T") element = "H";
    if (!ELEMENTS.has(element)) return undefined;
    const digits = formula.slice(index).match(/^[0-9]+/)?.[0];
    const count = digits === undefined ? 1 : Number(digits);
    if (!Number.isSafeInteger(count) || count < 1) return undefined;
    index += digits?.length ?? 0;
    const total = (elements.get(element) ?? 0) + count;
    if (!Number.isSafeInteger(total)) return undefined;
    elements.set(element, total);
  }
  return { elements, formalCharge: formalCharge! };
}

function side(structures: readonly ReactionBalanceStructure[], parsed: Map<string, Composition | undefined>) {
  const key = (structure: ReactionBalanceStructure) => JSON.stringify([structure.formula, structure.formalCharge]);
  const elements = new Map<string, number>();
  let formalCharge = 0;
  for (const structure of structures) {
    const cacheKey = key(structure);
    if (!parsed.has(cacheKey)) parsed.set(cacheKey, composition(structure));
    const counted = parsed.get(cacheKey);
    if (!counted) return undefined;
    for (const [element, count] of counted.elements) {
      const total = (elements.get(element) ?? 0) + count;
      if (!Number.isSafeInteger(total)) return undefined;
      elements.set(element, total);
    }
    formalCharge += counted.formalCharge;
    if (!Number.isSafeInteger(formalCharge)) return undefined;
  }
  return { elements, formalCharge } satisfies Composition;
}

function elementOrder(a: string, b: string): number {
  if (a === "C") return b === "C" ? 0 : -1;
  if (b === "C") return 1;
  if (a === "H") return b === "H" ? 0 : 1;
  if (b === "H") return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function differences(reactants: Composition, products: Composition, includeHydrogen: boolean) {
  const elements = new Set([...reactants.elements.keys(), ...products.elements.keys()]);
  const productsHave = [...elements].filter(element => includeHydrogen || element !== "H")
    .map(element => ({ element, count: (products.elements.get(element) ?? 0) - (reactants.elements.get(element) ?? 0) }))
    .filter(({ count }) => count > 0).sort((a, b) => elementOrder(a.element, b.element));
  const reactantsHave = [...elements].filter(element => includeHydrogen || element !== "H")
    .map(element => ({ element, count: (reactants.elements.get(element) ?? 0) - (products.elements.get(element) ?? 0) }))
    .filter(({ count }) => count > 0).sort((a, b) => elementOrder(a.element, b.element));
  return { productsHave, reactantsHave };
}

function join(parts: readonly string[]): string {
  return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function atomPhrase(parts: readonly { element: string; count: number }[]): string {
  const named = parts.slice(0, 6).map(({ element, count }) => `${count} more ${element}`);
  return parts.length > 6 ? `${named.join(", ")} and others` : join(named);
}

function charge(value: number): string {
  return value === 0 ? "0" : `${value > 0 ? "+" : "−"}${Math.abs(value)}`;
}

function chargePhrase(reactants: Composition, products: Composition): string {
  return `a charge of ${charge(products.formalCharge)} instead of ${charge(reactants.formalCharge)}`;
}

function sameHeavyAtoms(reactants: Composition, products: Composition): boolean {
  const { productsHave, reactantsHave } = differences(reactants, products, false);
  return productsHave.length === 0 && reactantsHave.length === 0;
}

function forwardWarning(reactants: Composition, products: Composition, hasArrowText: boolean): string | undefined {
  const { productsHave } = differences(reactants, products, false);
  if (productsHave.length) {
    return `The products have ${atomPhrase(productsHave)} than the drawn reactants. Unless a reagent on the arrow or a second equivalent supplies them, a reactant is missing or a structure is wrong.`;
  }
  if (!sameHeavyAtoms(reactants, products) || hasArrowText) return undefined;
  const hydrogen = (products.elements.get("H") ?? 0) - (reactants.elements.get("H") ?? 0);
  if (hydrogen === 0 && reactants.formalCharge === products.formalCharge) return undefined;
  const parts = [
    ...(hydrogen === 0 ? [] : [`${Math.abs(hydrogen)} ${hydrogen > 0 ? "more" : "fewer"} H`]),
    ...(reactants.formalCharge === products.formalCharge ? [] : [chargePhrase(reactants, products)])
  ];
  return `Both sides have the same heavy atoms, but the products have ${join(parts)}. Nothing on the arrow explains this.`;
}

function exactWarning(reactants: Composition, products: Composition, arrowKind: "equilibrium" | "resonance"): string | undefined {
  if (sameHeavyAtoms(reactants, products) &&
      (reactants.elements.get("H") ?? 0) === (products.elements.get("H") ?? 0) &&
      reactants.formalCharge === products.formalCharge) return undefined;
  const { productsHave, reactantsHave } = differences(reactants, products, true);
  const atomParts = [
    ...(productsHave.length ? [`the products have ${atomPhrase(productsHave)} than the reactants`] : []),
    ...(reactantsHave.length ? [`the reactants have ${atomPhrase(reactantsHave)} than the products`] : [])
  ];
  const differencesText = join(atomParts);
  const sentences = [
    ...(differencesText ? [`${differencesText[0]!.toUpperCase()}${differencesText.slice(1)}.`] : []),
    ...(reactants.formalCharge === products.formalCharge ? [] : [`The products have ${chargePhrase(reactants, products)}.`])
  ];
  sentences.push(arrowKind === "equilibrium"
    ? "An equilibrium must have the same atoms and total charge on both sides."
    : "Resonance forms must have the same atoms and the same total charge.");
  return sentences.join(" ");
}

/** Compare only definite, engine-reported compositions; incomplete facts produce no statement. */
export function reactionBalanceWarning(input: ReactionBalanceInput): string | undefined {
  try {
    const parsed = new Map<string, Composition | undefined>();
    const reactants = side(input.reactants, parsed);
    const products = side(input.products, parsed);
    if (!reactants || !products) return undefined;
    return input.arrowKind === "equilibrium" || input.arrowKind === "resonance"
      ? exactWarning(reactants, products, input.arrowKind)
      : forwardWarning(reactants, products, input.hasArrowText);
  } catch {
    return undefined;
  }
}
