import { FLAT_DRAWING_KEY, GROUP_SOURCES_KEY, GROUP_SOURCE_BONDS_KEY, PART_RECORD_KINDS, stereoEntryAtomId } from "./deletedPartRecords";
import { isNativeRecord, ownNativeValue } from "./nativeCompatibilityState";
import type { MoleculeObject } from "./schemas";

/**
 * The atom ids and bond ids of a molecule that are taken. A new atom or bond is never given one of them, so no record
 * the molecule keeps can pass to a part it was not written for: not even one naming a part deleted long ago, nor one
 * the core does not know (a plugin's, a newer version's). See deletedPartRecords.ts for why the records stay.
 */
export interface ReservedPartIds {
  readonly atoms: Set<string>;
  readonly bonds: Set<string>;
}

/** `compatibility.unknown` key of the stored 3D model (model3d.ts `MODEL3D_KEY`), whose atoms name drawn atoms by id. */
export const MODEL3D_RECORD_KEY = "chemdraft.model3d.v1";

/**
 * Every atom id and bond id the molecule lives with or any record in it names:
 * - every atom and bond, and the atoms each bond joins;
 * - the side and the ends of each atom's label;
 * - each group's atoms and anchors, and each R-group's anchors (whatever object an anchor names);
 * - id-qualified stereo entries of `chemistry.stereochemistry` ("atom_001:R");
 * - in `style` and `compatibility.unknown`: every map and list ChemDraft writes under atom or bond ids
 *   (`PART_RECORD_KINDS`), the source records of an opened file's groups and their bonds, the flat drawing of a tilted
 *   picture and the stored 3D model; and, to be safe, the keys of any other plain object under a key ending in
 *   `ByAtomId` or `ByBondId`, at any depth.
 *
 * Reserving too much costs nothing (a number is skipped); reserving too little lets a record be inherited. Reads any
 * value defensively, so a molecule as a file holds it, before it is checked, can be passed too. Linear in the size of
 * the molecule and its records.
 */
export function reservedPartIds(molecule: MoleculeObject): ReservedPartIds {
  const atoms = new Set<string>(), bonds = new Set<string>();
  const add = (ids: Set<string>, id: unknown) => { if (typeof id === "string" && id !== "") ids.add(id); };
  const keysOf = (ids: Set<string>, map: unknown) => { if (isNativeRecord(map)) for (const id of Object.keys(map)) ids.add(id); };
  const anchors = (points: unknown) => {
    for (const anchor of list(points)) {
      add(atoms, ownNativeValue(anchor, "atomId"));
      add(bonds, ownNativeValue(anchor, "bondId"));
    }
  };
  const value: unknown = molecule;

  for (const atom of list(ownNativeValue(value, "atoms"))) {
    add(atoms, ownNativeValue(atom, "id"));
    add(atoms, ownNativeValue(ownNativeValue(atom, "labelBondSide"), "atomId"));
    for (const end of list(ownNativeValue(atom, "labelEnds"))) add(atoms, ownNativeValue(end, "atomId"));
  }
  for (const bond of list(ownNativeValue(value, "bonds"))) {
    add(bonds, ownNativeValue(bond, "id"));
    add(atoms, ownNativeValue(bond, "fromAtomId"));
    add(atoms, ownNativeValue(bond, "toAtomId"));
  }
  for (const group of list(ownNativeValue(value, "superatoms"))) {
    for (const id of list(ownNativeValue(group, "atomIds"))) add(atoms, id);
    anchors(ownNativeValue(group, "attachmentPoints"));
  }
  for (const group of list(ownNativeValue(value, "rGroups"))) anchors(ownNativeValue(group, "attachmentPoints"));
  for (const entry of list(ownNativeValue(ownNativeValue(value, "chemistry"), "stereochemistry"))) add(atoms, stereoEntryAtomId(entry));

  const unknown = ownNativeValue(ownNativeValue(value, "compatibility"), "unknown");
  for (const holder of [ownNativeValue(value, "style"), unknown]) {
    if (!isNativeRecord(holder)) continue;
    for (const [key, record] of Object.entries(holder)) {
      const kind = PART_RECORD_KINDS.get(key);
      if (!kind) continue;
      const ids = kind.part === "atom" ? atoms : bonds;
      if (kind.shape === "list") for (const id of list(record)) add(ids, id);
      else keysOf(ids, record);
    }
  }
  if (isNativeRecord(unknown)) {
    for (const record of list(unknown[GROUP_SOURCES_KEY])) for (const id of list(ownNativeValue(record, "atomIds"))) add(atoms, id);
    const sourceBonds = unknown[GROUP_SOURCE_BONDS_KEY];
    if (isNativeRecord(sourceBonds)) {
      // "bond atom atom", or "" and "gone" for a source id that names no bond.
      for (const key of Object.values(sourceBonds)) {
        if (typeof key !== "string" || key === "" || key === "gone") continue;
        const [bondId, ...ends] = key.split(" ");
        add(bonds, bondId);
        for (const id of ends) add(atoms, id);
      }
    }
    for (const record of Object.values(isNativeRecord(unknown.cdxmlAbbreviationAttachmentsByBondId) ? unknown.cdxmlAbbreviationAttachmentsByBondId : {})) {
      add(atoms, ownNativeValue(record, "fromAtomId"));
      add(atoms, ownNativeValue(record, "toAtomId"));
    }
    const flat = unknown[FLAT_DRAWING_KEY];
    keysOf(atoms, ownNativeValue(flat, "atoms"));
    for (const places of list(ownNativeValue(flat, "joined"))) keysOf(atoms, places);
    for (const atom of list(ownNativeValue(unknown[MODEL3D_RECORD_KEY], "atoms"))) add(atoms, ownNativeValue(atom, "id"));
  }
  // Any map under a key ending in ByAtomId or ByBondId, at any depth of either holder: a plugin's or a newer version's.
  const pending: unknown[] = [ownNativeValue(value, "style"), unknown];
  while (pending.length) {
    const next = pending.pop();
    if (Array.isArray(next)) {
      for (const item of next) if (item !== null && typeof item === "object") pending.push(item);
      continue;
    }
    if (!isNativeRecord(next)) continue;
    for (const [key, item] of Object.entries(next)) {
      if (item === null || typeof item !== "object") continue;
      if (key.endsWith("ByAtomId")) keysOf(atoms, item);
      else if (key.endsWith("ByBondId")) keysOf(bonds, item);
      pending.push(item);
    }
  }
  return { atoms, bonds };
}

const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];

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
