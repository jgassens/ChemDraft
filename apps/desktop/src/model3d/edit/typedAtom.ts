/**
 * A name typed in the label box over an atom of the model, read by the app's own label readers: one element, with its
 * charge where one was typed ("Zn2+", "O-") and its hydrogens where they were spelled out ("NH3+", "OH-"). A group is
 * not typed on a model yet, and of the metals only those the model can hold are taken (`MODELED_METALS`); every other
 * one is refused by its name.
 */
import { isMetalSymbol } from "@chemdraft/chem-core";
import { ELEMENT_NAMES_BY_SYMBOL } from "@chemdraft/isospec-adapter";
import { nativeAtomLabelReading, nativeTypedChargedLabel, normalizeNativeAtomElementLabel } from "@chemdraft/layout-engine";
import { MODELED_METALS } from "../zinc";
import { bondLength } from "./geometry";

/** What a typed name means on a model: one element, its charge where one was typed, its hydrogens where they were spelled out ("NH3+", "OH-"). By the app's own readers. */
export type TypedAtom = { status: "atom"; element: string; charge?: number; hydrogens?: number } | { status: "blank" } | { status: "refused"; reason: string };

export const HYDROGENS_FOLLOW = "hydrogens follow their atom on a model";
export const NO_GROUPS = "groups can't be typed on a 3D model yet";

export function typedAtom(text: string): TypedAtom {
  const trimmed = text.trim();
  if (!trimmed) return { status: "blank" };
  // A charge written after the label is the atom's own ("Zn2+", "NH3+"), as the flat drawing's label box reads it.
  const charged = nativeTypedChargedLabel(trimmed);
  const reading = charged?.reading ?? nativeAtomLabelReading(normalizeNativeAtomElementLabel(trimmed), { typed: true });
  if (reading.kind === "heavy-hydrogen") return refusedAs(HYDROGENS_FOLLOW);
  if (reading.kind === "unrecognized") return refusedAs(`"${trimmed}" is not an element`);
  if (reading.kind !== "element" && reading.kind !== "spelled") return refusedAs(NO_GROUPS);
  if (reading.element === "H") return refusedAs(HYDROGENS_FOLLOW);
  const refusal = modelElementRefusal(reading.element);
  if (refusal) return refusedAs(refusal);
  return {
    status: "atom", element: reading.element, ...(charged ? { charge: charged.charge } : {}),
    ...(reading.kind === "spelled" ? { hydrogens: reading.hydrogens } : {})
  };
}

/**
 * Why the 3D model can't hold an atom of `element`, or undefined: a metal it does not model yet, named ("The 3D model can
 * hold zinc, but not iron yet."), or an element without bond lengths here.
 */
export function modelElementRefusal(element: string): string | undefined {
  if (MODELED_METALS.includes(element)) return undefined;
  if (isMetalSymbol(element)) return `The 3D model can hold ${names(MODELED_METALS)}, but not ${elementName(element)} yet.`;
  return bondLength(element, "C", "single") === undefined ? `the 3D model can't hold ${element}` : undefined;
}

/** An element's name as the app's element table has it, else its symbol. */
const elementName = (symbol: string) => ELEMENT_NAMES_BY_SYMBOL[symbol] ?? symbol;

/** "zinc", "zinc and copper", "zinc, copper and iron". */
function names(symbols: readonly string[]): string {
  const all = symbols.map(elementName);
  return all.length <= 1 ? all[0] ?? "" : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}

const refusedAs = (reason: string): TypedAtom => ({ status: "refused", reason });
