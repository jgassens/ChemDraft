import { isNativeRecord } from "./nativeCompatibilityState";
import type { MoleculeObject } from "./schemas";

/** What is kept under the id of one atom or one bond: what an opened file said about it, and its colour. */
const ATOM_MAPS = ["cdxmlAtomIdsByAtomId", "cdxmlAtomStereochemistryByAtomId", "atomLabelColors"];
const BOND_MAPS = ["cdxmlBondIdsByBondId", "cdxmlAbbreviationAttachmentsByBondId", "cdxmlUnknownBondOrdersByBondId", "bondColors"];

/** Stands in a group's list for the atoms it lost. No atom has this id, so the writer goes on warning that the group is lost. */
const GONE = "gone";

/**
 * File records of deleted atoms are dropped: a molecule never holds a record or colour of an atom or bond it does
 * not have. Ids are given out again, so a record left behind would pass to the next atom that gets the id. Called
 * wherever a molecule can come to hold one: at the end of a batch of patches, on the molecules it added or changed,
 * when a file is read, and where a molecule is built from some of another one's atoms.
 *
 * - A record of one atom or bond goes with it.
 * - A group that lost some of its atoms keeps its label and the atoms it has left, for the warning on export; its
 *   source node and its stored structure describe the lost atoms too, so they go. One that lost all of them goes.
 *
 * The other id-keyed styles are not handled here.
 */
export function withoutDeletedPartRecords(molecule: MoleculeObject): MoleculeObject {
  const [atoms, bonds] = [molecule.atoms, molecule.bonds].map(parts => new Set(parts.map(({ id }) => id))) as [Set<string>, Set<string>];
  return keepingRecords(molecule, id => atoms.has(id), id => bonds.has(id));
}

/**
 * For one patch of a batch: drops the records of only the atoms and bonds this patch removed, so that a later patch
 * which gives a number out again does not pass them on. A record whose atom is still to come stays for the batch's end.
 */
export function withoutRemovedPartRecords(before: MoleculeObject, after: MoleculeObject): MoleculeObject {
  const [atoms, bonds] = ([[before.atoms, after.atoms], [before.bonds, after.bonds]] as const).map(([old, now]) => {
    const removed = new Set(old === now ? [] : old.map(({ id }) => id));
    if (removed.size) for (const { id } of now) removed.delete(id);
    return removed;
  }) as [Set<string>, Set<string>];
  return atoms.size || bonds.size ? keepingRecords(after, id => id !== GONE && !atoms.has(id), id => !bonds.has(id)) : after;
}

function keepingRecords(molecule: MoleculeObject, hasAtom: (id: string) => boolean, hasBond: (id: string) => boolean): MoleculeObject {
  const isLive = ({ atomId }: { atomId?: string }) => atomId === undefined || hasAtom(atomId);

  const groups = molecule.superatoms.map(group => {
    const left = group.atomIds?.filter(hasAtom);
    if (!left || left.length === group.atomIds!.length) return group;
    const { expandedStructure: _structure, expandedStructureFormat: _format, ...rest } = group;
    return left.length ? { ...rest, atomIds: [...left, GONE], attachmentPoints: group.attachmentPoints.filter(isLive) } : undefined;
  });
  const rGroups = molecule.rGroups.flatMap(group => {
    const attachmentPoints = group.attachmentPoints.filter(isLive);
    return attachmentPoints.length || !group.attachmentPoints.length ? [{ ...group, attachmentPoints }] : [];
  });

  const unknown = { ...molecule.compatibility?.unknown }, style = { ...molecule.style };
  if (Array.isArray(unknown.cdxmlAbbreviations) && unknown.cdxmlAbbreviations.length) {
    // A source node names its group by the group's place in the list: how many groups are kept before each place.
    let kept = 0;
    const keptBefore = groups.map(group => group === undefined ? kept : kept++);
    const records = unknown.cdxmlAbbreviations.flatMap((record: unknown) => {
      if (!isNativeRecord(record) || !Array.isArray(record.atomIds)) return [record];
      if (!record.atomIds.every(hasAtom)) return [];
      return [typeof record.superatomIndex !== "number" ? record
        : { ...record, superatomIndex: keptBefore[record.superatomIndex] ?? kept }];
    });
    if (records.length) unknown.cdxmlAbbreviations = records; else delete unknown.cdxmlAbbreviations;
  }
  for (const holder of [unknown, style]) for (const [keys, has] of [[ATOM_MAPS, hasAtom], [BOND_MAPS, hasBond]] as const) for (const key of keys) {
    const map = holder[key];
    if (!isNativeRecord(map)) continue;
    const entries = Object.entries(map), left = entries.filter(([id]) => has(id));
    if (left.length) holder[key] = Object.fromEntries(left); else if (entries.length) delete holder[key];
  }
  return { ...molecule, style, superatoms: groups.filter(group => group !== undefined), rGroups,
    ...(molecule.compatibility ? { compatibility: { ...molecule.compatibility, unknown } } : {}) };
}
