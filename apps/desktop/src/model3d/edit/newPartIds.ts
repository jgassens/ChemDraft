/**
 * The one place where a new atom or bond of a 3D edit gets its id, by the app's own allocator. An id still named
 * anywhere is never given again, so a record of a part that is gone never comes to mean a new one; the record stays.
 */
import { nextFreePartIds, reservedPartIds, type MoleculeObject, type ReservedPartIds } from "@chemdraft/chem-core";

/** `count` new ids for `molecule`. `reserved`: what something else in the document names (chem-core's, an atom's set for atoms, a bond's for bonds). */
export function newPartIds(molecule: MoleculeObject, prefix: "atom" | "bond", count: number, reserved?: ReservedPartIds): string[] {
  const named = reservedPartIds(molecule)[`${prefix}s`];
  return nextFreePartIds(prefix, molecule[`${prefix}s`].map(({ id }) => id), count, new Set([...named, ...(reserved?.[`${prefix}s`] ?? [])]));
}

/** `made`, which the app's own function made of `molecule` on a page of its own, with ids from here for its new atoms and bonds. */
export function withNewPartIds(molecule: MoleculeObject, made: MoleculeObject, reserved?: ReservedPartIds): MoleculeObject {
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
