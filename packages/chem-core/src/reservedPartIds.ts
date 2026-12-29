import { nativeExtensionObjectScope } from "./nativeCompatibilityState";
import type { ChemDraftDocument, MoleculeObject } from "./schemas";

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
/** The second split: every maximal run of letters, digits and "_", so ids joined by any other character are found. */
const WORD_RUNS = /[\p{L}\p{N}_]+/gu;
/** The third split: the same runs with "-" and "." kept inside a run ("atom-3", "a.b"). */
const WORD_RUNS_INNER = /[\p{L}\p{N}_]+(?:[-.][\p{L}\p{N}_]+)*/gu;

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
  collectNames(taken, [molecule]);
  return { atoms: taken, bonds: new Set(taken) };
}

/** Adds a string, its words split at the separators, and every run of word characters (also with "-" and "." inside). */
function nameText(taken: Set<string>, text: string): void {
  taken.add(text);
  if (SEPARATOR_TEST.test(text)) for (const word of text.split(SEPARATORS)) if (word !== "") taken.add(word);
  for (const run of text.match(WORD_RUNS) ?? []) taken.add(run);
  for (const run of text.match(WORD_RUNS_INNER) ?? []) taken.add(run);
}

/** The walk of {@link reservedPartIds} over any roots, into `taken`. */
function collectNames(taken: Set<string>, roots: readonly unknown[]): void {
  const visited = new Set<object>();
  const name = (text: string) => {
    if (text === "") return;
    nameText(taken, text);
  };
  const pending: unknown[] = [...roots];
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
}

/**
 * {@link reservedPartIds} for a molecule that lives in `document`: everything the molecule reserves, plus every key,
 * string and word in the newer-version fields the document keeps for it (`document.compatibility.nativeExtensions`),
 * which are held outside the molecule and put back on it at save. A field of the molecule's own page and object is read;
 * so is one whose path does not name a page and object by id (a position in an array), and, when the molecule is not
 * found in the document, every field of the document: reserving too much only skips a number. A field of another object
 * is not read. The sets pass to {@link nextFreePartIds} as its `reserved`.
 *
 * `where` names the molecule by page id and object id when the caller has them; otherwise the molecule is looked up in
 * the document by identity, then by id. Linear in the molecule plus the extensions.
 */
export function reservedPartIdsInDocument(document: Pick<ChemDraftDocument, "pages" | "compatibility">, molecule: MoleculeObject,
  where?: { readonly pageId?: string; readonly objectId?: string }): ReservedPartIds {
  const taken = new Set<string>();
  collectNames(taken, [molecule]);
  const extensions = document.compatibility?.nativeExtensions ?? [];
  if (extensions.length) {
    const objectId = where?.objectId ?? molecule.id;
    // The pages the molecule is on: the one named, or those holding this very object, or else those holding its id.
    const pageIds = new Set<string>();
    for (const page of document.pages ?? []) {
      const objects = page.objects ?? [];
      if (where?.pageId !== undefined ? page.id === where.pageId && objects.some((object) => object.id === objectId)
        : objects.some((object) => object === (molecule as unknown))) pageIds.add(page.id);
    }
    if (!pageIds.size && where?.pageId === undefined) {
      for (const page of document.pages ?? []) if ((page.objects ?? []).some((object) => object.id === objectId)) pageIds.add(page.id);
    }
    const found = pageIds.size > 0;
    const roots: unknown[] = [];
    for (const extension of extensions) {
      const scope = nativeExtensionObjectScope(extension);
      if (found && scope && (!pageIds.has(scope.pageId) || scope.objectId !== objectId)) continue;
      // The whole entry: its path names things too (a field's name, an id in the path), and so does what it holds.
      roots.push(extension.path, extension.originalValue, extension.fallbackValue);
    }
    collectNames(taken, roots);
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
