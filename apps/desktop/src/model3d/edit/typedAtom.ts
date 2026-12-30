// STAND-IN, to be thrown away when the parts are joined: the other part writes the real `typedAtom.ts`. It only lets the
// page type-check and be tried by hand; the page's tests put their own table in its place.

/** What a typed name means on a model: one element, its charge where one was typed, its hydrogens where they were spelled out ("NH3+", "OH-"). By the app's own readers. */
export type TypedAtom = { status: "atom"; element: string; charge?: number; hydrogens?: number } | { status: "blank" } | { status: "refused"; reason: string };

const OTHER_METALS: Record<string, string> = { Fe: "iron", Cu: "copper", Pd: "palladium", Mg: "magnesium" };

export function typedAtom(text: string): TypedAtom {
  const name = text.trim();
  if (!name) return { status: "blank" };
  const found = /^([A-Z][a-z]?)(?:H(\d*))?(?:(\d*)([+-])|([+-])(\d*))?$/.exec(name);
  if (!found) return { status: "refused", reason: `"${name}" is not an atom the 3D model can hold yet.` };
  const [, element, hydrogens, digits, sign, signFirst, digitsAfter] = found;
  if (OTHER_METALS[element!]) return { status: "refused", reason: `The 3D model can hold zinc, but not ${OTHER_METALS[element!]} yet.` };
  const mark = sign ?? signFirst;
  const size = digits ?? digitsAfter;
  const charge = mark === undefined ? undefined : (mark === "+" ? 1 : -1) * (size ? Number(size) : 1);
  return { status: "atom", element: element!, ...(charge === undefined ? {} : { charge }), ...(hydrogens === undefined ? {} : { hydrogens: hydrogens ? Number(hydrogens) : 1 }) };
}
