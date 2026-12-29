import type { MoleculeObject } from "./schemas";

/**
 * The atom ids and bond ids of a molecule that are taken. A new atom or bond is never given one of them, so no record
 * the molecule keeps can pass to a part it was not written for: not even one naming a part deleted long ago, nor one
 * the core does not know (a plugin's, a newer version's). See deletedPartRecords.ts for why the records stay.
 *
 * Atoms and bonds hold the same set (see {@link reservedPartIds}); two sets only so that a caller adds to one kind
 * without touching the other.
 */
export interface ReservedPartIds {
  readonly atoms: Set<string>;
  readonly bonds: Set<string>;
}

/** What splits a string into the words that may be ids: white space, "|", ":", ",", "(" and ")". */
const SEPARATORS = /[\s|:,()]+/;
/** Whether a string has anything to split at. */
const SEPARATOR_TEST = /[\s|:,()]/;

/**
 * Every id the molecule could be said to name, for atoms and for bonds alike: every object key and every string anywhere
 * in the molecule, and each word of each (split on white space, "|", ":", "," and parentheses), so that "bond_001|bond_002"
 * (a ring fill's key), "atom_002:(R)" (a stereo entry) and "a,b" (a list) each name their ids. Nothing else is read: no
 * format, no field name, no position. A record of the core's own, a plugin's or a newer version's, and one in a place no
 * version has used yet, name their parts the same way, and are all covered. The living atoms and bonds are among the
 * strings, so they are taken too.
 *
 * Reserving too much costs a skipped number; reserving too little lets a record pass to a part it was not written for.
 * So this does not try to tell an id from other text. Any value is read defensively (a molecule as a file holds it, before
 * it is checked, can be passed too). Linear in the size of the molecule: each object once (a value held twice, or a loop,
 * is not walked twice), each string once, without recursion.
 */
export function reservedPartIds(molecule: MoleculeObject): ReservedPartIds {
  const taken = new Set<string>();
  const visited = new Set<object>();
  const name = (text: string) => {
    if (text === "") return;
    taken.add(text);
    if (SEPARATOR_TEST.test(text)) for (const word of text.split(SEPARATORS)) if (word !== "") taken.add(word);
  };
  const pending: unknown[] = [molecule];
  while (pending.length) {
    const next = pending.pop();
    if (typeof next === "string") {
      name(next);
      continue;
    }
    if (next === null || typeof next !== "object" || visited.has(next)) continue;
    visited.add(next);
    if (Array.isArray(next)) {
      for (const item of next) if (typeof item === "string" || (item !== null && typeof item === "object")) pending.push(item);
      continue;
    }
    for (const [key, item] of Object.entries(next)) {
      name(key);
      if (typeof item === "string" || (item !== null && typeof item === "object")) pending.push(item);
    }
  }
  return { atoms: taken, bonds: new Set(taken) };
}

/**
 * The next `count` ids `<prefix>_NNN` that no part has and no record names, numbered as the app numbers new atoms and
 * bonds: from the number of `ids` plus one, with at least three digits, skipping every id in `ids` and in `reserved`
 * (`reservedPartIds(molecule).atoms` or `.bonds`). Linear in the ids, the reserved ids and `count`.
 */
export function nextFreePartIds(prefix: string, ids: readonly string[], count: number, reserved: ReadonlySet<string> = new Set()): string[] {
  const taken = new Set(ids);
  const issued: string[] = [];
  for (let index = ids.length + 1; issued.length < count; index += 1) {
    const id = `${prefix}_${String(index).padStart(3, "0")}`;
    if (taken.has(id) || reserved.has(id)) continue;
    taken.add(id);
    issued.push(id);
  }
  return issued;
}

/** {@link nextFreePartIds} for one id. */
export function nextFreePartId(prefix: string, ids: readonly string[], reserved?: ReadonlySet<string>): string {
  return nextFreePartIds(prefix, ids, 1, reserved)[0]!;
}
