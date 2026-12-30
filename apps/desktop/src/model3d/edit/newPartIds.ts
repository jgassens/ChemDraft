/**
 * The one place where a new atom or bond of a 3D edit gets its id: the number of atoms (or bonds) plus one, at least
 * three digits, skipping every id that is in use or still named. An id is never given twice, so a record of a part that
 * is gone never comes to mean a new one; the record itself is left alone.
 *
 * The app's own `nextFreePartIds` and `reservedPartIdsInDocument` are to take the place of what `newPartIds` does here.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";

/** Every text a value holds, the names of its fields too. */
const texts = (value: unknown): string[] => typeof value === "string" ? [value]
  : value && typeof value === "object" ? Object.entries(value).flatMap(([key, each]) => [key, ...texts(each)]) : [];

const read = new WeakMap<MoleculeObject, string>();

/** `count` new ids for `molecule`. `reserved`: ids that something else in the document names. */
export function newPartIds(molecule: MoleculeObject, prefix: "atom" | "bond", count: number, reserved: ReadonlySet<string> = new Set()): string[] {
  if (!count) return [];
  const text = read.get(molecule) ?? texts(molecule).join("\n");
  read.set(molecule, text);
  // The ids in use are among the texts.
  const named = (id: string) => new RegExp(`(?<![A-Za-z0-9_])${id}(?![A-Za-z0-9_])`).test(text);
  const ids: string[] = [];
  for (let number = molecule[`${prefix}s`].length + 1; ids.length < count; number++) {
    const id = `${prefix}_${String(number).padStart(3, "0")}`;
    if (!reserved.has(id) && !named(id)) ids.push(id);
  }
  return ids;
}

/** `made`, which the app's own function made of `molecule` on a page of its own, with ids from here for its new atoms and bonds. */
export function withNewPartIds(molecule: MoleculeObject, made: MoleculeObject, reserved?: ReadonlySet<string>): MoleculeObject {
  const renamed = (prefix: "atom" | "bond") => {
    const old = new Set(molecule[`${prefix}s`].map(({ id }) => id));
    const fresh = made[`${prefix}s`].map(({ id }) => id).filter(id => !old.has(id));
    const ids = newPartIds(molecule, prefix, fresh.length, reserved);
    return new Map(fresh.map((id, i) => [id, ids[i]!]));
  };
  const [atoms, bonds] = [renamed("atom"), renamed("bond")];
  if ([...atoms, ...bonds].every(([was, now]) => was === now)) return made;
  const atom = (id: string) => atoms.get(id) ?? id;
  return {
    ...made, atoms: made.atoms.map(each => ({ ...each, id: atom(each.id) })),
    bonds: made.bonds.map(each => ({ ...each, id: bonds.get(each.id) ?? each.id, fromAtomId: atom(each.fromAtomId), toAtomId: atom(each.toAtomId) }))
  };
}
