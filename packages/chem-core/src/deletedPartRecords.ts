import { atomicNumberForElementSymbol } from "./elements";
import { canonicalJson, isNativeRecord, ownNativeValue } from "./nativeCompatibilityState";
import type { MoleculeObject } from "./schemas";

/**
 * Atom and bond numbers (ids) are given out again: the app numbers a new atom with a number no living atom has, so a
 * deleted atom's number comes round again. A record kept under the number of an atom that is gone would pass to the
 * next atom that gets the number: a new CONH would come back with the carbon-13 of a deleted one. This module retires such records. A molecule never holds a
 * record of an atom or bond it does not have, nor of a group that is no longer there. It is called wherever a molecule
 * can come to hold one: once at the end of a batch of patches, on the molecules the batch added or changed; when a native
 * file is read, before the paths of its preserved newer-version fields are taken; when a CDXML or CDX file is read; and
 * where a molecule is built from some of another one's atoms.
 *
 * What is retired, each record with the atom or bond it is kept under or names:
 * - every map in `compatibility.unknown` or `style` kept under atom or bond ids: the lists below, and any other key
 *   ending in `ByAtomId` or `ByBondId`;
 * - every list of atom or bond ids below (queries, reaction roles, stated-hand marks);
 * - the source bond record of an opened group (`cdxmlAbbreviationBonds`), which becomes "gone" with its bond, as the
 *   writer reads a bond end that is gone;
 * - an R-group's attachment point and a group's atom (see `keepingRecords` for what a group keeps);
 * - the side an atom's label was read from (`labelBondSide`) and the neighbour of an end of its label (`labelEnds`),
 *   where they name an atom that is gone;
 * - the source record of a closed group (one atom standing for a hidden structure) whose label was typed over with an
 *   element: the group that was there is gone, so typing its label again makes a new group, not the old one. The atom
 *   keeps its id, its bonds and every other record (its colour, its source id, its stereo). A label typed over with
 *   another group label (Ph over NMe3) keeps the record: the writer then leaves the hidden structure out with a warning,
 *   or keeps it for the same group spelled another way, which only the label grammar (layout-engine) can tell.
 *
 * Deliberately not handled here, and why:
 * - The stored 3D model and the flat drawing of a tilted picture (`model3d.ts`, `flatDrawing.ts`): whole-molecule
 *   snapshots checked against a signature of the whole graph when read, so never applied to a graph they were not made
 *   for.
 * - `structure` and `chemistry`: they describe the molecule as a whole, by position or as text, not by atom id, and
 *   are derived again from the atoms when the molecule is edited.
 * - References from other objects: they are kept on those objects, not in the molecule. Electron marks, a page's bond
 *   crossings and bracket membership follow their own rules (`electronMarkReferences.ts`, `moleculeBondIdentityIsStable`
 *   in `patches.ts`, `repeatUnitMembership.ts`); an arrow anchored to an atom is not checked here.
 * - Which object a group's or R-group's anchor names: an anchor is checked against this molecule's atoms and bonds,
 *   whatever object it names. Anchors of a pasted molecule that still name the original object are left as they are.
 * - Any other key of `compatibility.unknown` or `style`: a plugin's data or a newer version's, which the core cannot
 *   tell from a map that only happens to have numbers as keys. Fields a newer version declared ignorable are kept by
 *   `documentRead.ts` and named in the save's warnings where they cannot be restored.
 */

/** The chemistry a retired record held, for the warning an opened file gives; absent for one that held none. */
type Chemistry = string | undefined;

const STEREO = "stereochemistry", ENHANCED = "enhanced stereochemistry", QUERY = "a query", REACTION = "a reaction role";

/** Records kept under the id of one atom: what an opened file said about it, its stereo and queries, how its label is
 * drawn (layout-engine `NativeAtomLabelStyleMapKeys`) and which indicators it shows. */
const ATOM_MAPS = new Map<string, Chemistry>([
  ["cdxmlAtomIdsByAtomId", undefined], ["cdxmlAtomStereochemistryByAtomId", STEREO],
  ["atomStereochemistryByAtomId", STEREO], ["stereochemistryByAtomId", STEREO],
  ["enhancedStereoByAtomId", ENHANCED], ["atomEnhancedStereoByAtomId", ENHANCED], ["cdxmlEnhancedStereoByAtomId", ENHANCED],
  ["atomQueriesById", QUERY], ["queryAtomsById", QUERY], ["cdxmlAtomQueriesById", QUERY],
  ...["atomLabelColors", "atomLabelFontFamilies", "atomLabelFontSizes", "atomLabelFontWeights", "atomLabelFontStyles",
    "atomLabelBackgroundColors", "atomLabelPaddings", "atomLabelBondClearances", "atomLabelAlignments", "atomLabelPlacements",
    "atomLabelShowTerminalCarbonsByAtomId", "atomLabelHideImplicitHydrogensByAtomId", "atomIndicatorShowAtomNumbersByAtomId",
    "atomIndicatorShowQueryByAtomId", "atomIndicatorShowStereochemistryByAtomId", "atomIndicatorShowEnhancedStereochemistryByAtomId"
  ].map(key => [key, undefined] as const)
]);

/** Records kept under the id of one bond: what an opened file said about it (its source id, how it met a group, an order
 * ChemDraft does not draw), its query and reaction role, how it is drawn and which indicators it shows. */
const BOND_MAPS = new Map<string, Chemistry>([
  ["cdxmlBondIdsByBondId", undefined], ["cdxmlAbbreviationAttachmentsByBondId", undefined], ["cdxmlUnknownBondOrdersByBondId", "the bond order"],
  ["bondQueriesById", QUERY], ["queryBondsById", QUERY], ["cdxmlBondQueriesById", QUERY],
  ["reactionBondsById", REACTION], ["rxnBondsById", REACTION], ["bondReactionRolesById", REACTION],
  ...["bondColors", "bondLengths", "bondStrokeWidths", "bondBoldWidths", "bondMultipleBondGaps", "bondDoubleBondInsets",
    "bondMarginWidths", "bondHashSpacings", "bondOverlapClearances", "bondLineCaps", "bondSpacingModes", "bondSpacingPercents",
    "bondIndicatorShowQueryByBondId", "bondIndicatorShowReactionByBondId", "bondIndicatorShowStereochemistryByBondId"
  ].map(key => [key, undefined] as const)
]);

/** Lists of atom ids and of bond ids. */
const ATOM_LISTS = new Map<string, Chemistry>([
  ["atomQueryIds", QUERY], ["queryAtomIds", QUERY], ["cdxmlAtomQueryIds", QUERY], ["cdxmlStatedHandMarkedAtomIds", undefined]
]);
const BOND_LISTS = new Map<string, Chemistry>([
  ["bondQueryIds", QUERY], ["queryBondIds", QUERY], ["cdxmlBondQueryIds", QUERY],
  ["reactionBondIds", REACTION], ["rxnBondIds", REACTION], ["cdxmlReactionBondIds", REACTION]
]);

const keptUnder = (key: string): [kind: "atom" | "bond", chemistry: Chemistry] | undefined =>
  ATOM_MAPS.has(key) ? ["atom", ATOM_MAPS.get(key)] : BOND_MAPS.has(key) ? ["bond", BOND_MAPS.get(key)]
    : key.endsWith("ByAtomId") ? ["atom", undefined] : key.endsWith("ByBondId") ? ["bond", undefined] : undefined;

/** Stands in a group's list for the atoms it lost. No atom has this id, so the writer goes on warning that the group is lost. */
const GONE = "gone";

/** A record that was retired, for the warnings an opened file gives. */
export interface RetiredPartRecord {
  /** Where it was kept: a key of `compatibility.unknown` or `style`, or "superatoms", "rGroups", "labelBondSide", "labelEnds". */
  record: string;
  /** What it was kept under or named: an atom, a bond, or a group (by its label). */
  kind: "atom" | "bond" | "group";
  part: string;
  /** The chemistry it held (an isotope, a charge, a radical, stereo, an R-group, a query, a reaction role, a bond order). */
  chemistry?: string;
}

export interface PartRecordCleaning {
  /** Collects every record retired. */
  retired?: RetiredPartRecord[];
  /**
   * At the end of a batch: the molecule before the batch (absent when the batch added it), and the atoms and bonds a
   * patch of the batch removed. A record from before the batch that names one of them goes even when a later patch
   * gave the number out again; a record the batch wrote stays, in whatever order its patches came.
   */
  batch?: { before: MoleculeObject | undefined; removedAtoms: ReadonlySet<string>; removedBonds: ReadonlySet<string> };
}

/**
 * The molecule without a record of an atom or bond it does not have, or of a closed group that is no longer there.
 * Returns the same molecule when there is nothing to retire. Linear in the size of the molecule and its records.
 */
export function withoutDeletedPartRecords(molecule: MoleculeObject, cleaning: PartRecordCleaning = {}): MoleculeObject {
  return keepingRecords(molecule, cleaning);
}

/**
 * For a molecule as a file holds it, before it is read into the model: the same cleaning, on a value that has the
 * molecule's shape where the cleaning reads it. Anything else comes back as it is, for the reader to refuse.
 */
export function withoutDeletedPartRecordsInFile(value: unknown, retired: RetiredPartRecord[]): unknown {
  return hasCleanableShape(value) ? keepingRecords(value as unknown as MoleculeObject, { retired }) : value;
}

type Holder = Record<string, unknown>;
type Group = MoleculeObject["superatoms"][number];
type RGroup = MoleculeObject["rGroups"][number];
type Anchor = Group["attachmentPoints"][number];

function keepingRecords(molecule: MoleculeObject, cleaning: PartRecordCleaning): MoleculeObject {
  const atoms = new Set((molecule.atoms ?? []).map(({ id }) => id)), bonds = new Set((molecule.bonds ?? []).map(({ id }) => id));
  // Counted always; described only for a caller that collects them (an opened file's warnings).
  let retired = 0;
  const retire = (record: string, kind: RetiredPartRecord["kind"], part: string, chemistry?: string) => {
    retired += 1;
    cleaning.retired?.push({ record, kind, part, ...(chemistry ? { chemistry } : {}) });
  };
  const before = inherited(cleaning.batch, atoms, bonds);
  /** Whether a record of atom `id` holds: the atom is there, and it is not a new atom given a removed one's number while
   * the record is the old one's (`old` tells, and is asked only then). */
  const holdsAtom = (id: string, old: () => boolean) => atoms.has(id) && !(before.atomAgain(id) && old());
  const holdsBond = (id: string, old: () => boolean) => bonds.has(id) && !(before.bondAgain(id) && old());
  const holdsAnchor = (anchor: Anchor, old: () => boolean) =>
    (anchor.atomId === undefined || holdsAtom(anchor.atomId, old)) && (anchor.bondId === undefined || holdsBond(anchor.bondId, old));

  // Atoms: the side a label was read from, and the neighbour of an end of a label, name another atom. A record naming an
  // atom that is gone no longer applies to any reading, so it goes without a warning (`nativeLabelBondSide`).
  let atomsChanged = false;
  const nextAtoms = (molecule.atoms ?? []).map(atom => {
    let next = atom;
    const side = atom.labelBondSide;
    if (side && !holdsAtom(side.atomId, () => before.atomField(atom.id, "labelBondSide", side))) {
      const { labelBondSide: _gone, ...rest } = next;
      next = rest;
      retire("labelBondSide", "atom", side.atomId);
    }
    const ends = atom.labelEnds;
    if (ends?.some(end => end.atomId !== undefined && !holdsAtom(end.atomId, () => before.atomField(atom.id, "labelEnds", ends)))) {
      next = { ...next, labelEnds: ends.map(end => end.atomId === undefined || holdsAtom(end.atomId, () => before.atomField(atom.id, "labelEnds", ends))
        ? end : (retire("labelEnds", "atom", end.atomId), { text: end.text })) as typeof ends };
    }
    if (next !== atom) atomsChanged = true;
    return next;
  });

  // A group that lost some of its atoms keeps its label and the atoms it has left, for the warning on export; its source
  // node and its stored structure describe the lost atoms too, so they go. One that lost all of them goes.
  let groupsChanged = false;
  const groups = (molecule.superatoms ?? []).map(group => {
    const atomIds = group.atomIds;
    if (!Array.isArray(atomIds)) return group;
    const old = () => before.group(group);
    const left = atomIds.filter(id => id !== GONE && holdsAtom(id, old));
    if (left.length === atomIds.filter(id => id !== GONE).length) return group;
    groupsChanged = true;
    retire("superatoms", "group", group.label, held(group.expandedStructure));
    const { expandedStructure: _structure, expandedStructureFormat: _format, ...rest } = group;
    return left.length ? { ...rest, atomIds: [...left, GONE], attachmentPoints: (group.attachmentPoints ?? []).filter(anchor => holdsAnchor(anchor, old)) } : undefined;
  });

  let rGroupsChanged = false;
  const rGroups = (molecule.rGroups ?? []).flatMap((group): RGroup[] => {
    const points = group.attachmentPoints ?? [], old = () => before.rGroup(group);
    const attachmentPoints = points.filter(anchor => holdsAnchor(anchor, old)
      || (retire("rGroups", anchor.atomId === undefined && anchor.bondId !== undefined ? "bond" : "atom", anchor.atomId ?? anchor.bondId ?? group.label, `R-group ${group.label}`), false));
    if (attachmentPoints.length === points.length) return [group];
    rGroupsChanged = true;
    return attachmentPoints.length ? [{ ...group, attachmentPoints }] : [];
  });

  const unknown: Holder = { ...molecule.compatibility?.unknown }, style: Holder = { ...molecule.style };
  const changedHolders = new Set<Holder>();
  const atomsById = new Map(nextAtoms.map(atom => [atom.id, atom]));
  const records = unknown.cdxmlAbbreviations;
  if (Array.isArray(records) && records.length) {
    // A source node names its group by the group's place in the list: how many groups are kept before each place.
    let kept = 0;
    const keptBefore = groups.map(group => group === undefined ? kept : kept++);
    const relabeled = new Set<string>();
    let changed = groupsChanged;
    const next = records.flatMap((record: unknown) => {
      if (!isNativeRecord(record) || !Array.isArray(record.atomIds)) return [record];
      const atomIds = record.atomIds as unknown[], old = () => before.record(record);
      const label = sourceLabel(record) ?? String(atomIds[0]);
      if (!atomIds.every(id => typeof id === "string" && holdsAtom(id, old))) {
        changed = true;
        retire("cdxmlAbbreviations", "group", label, held(record.source ?? record.sourceNode));
        return [];
      }
      const typedOver = closedGroupTypedOver(record, atomsById);
      if (typedOver) {
        changed = true;
        relabeled.add(typedOver);
        retire("cdxmlAbbreviations", "group", label, held(record.source ?? record.sourceNode));
        return [];
      }
      if (typeof record.superatomIndex !== "number" || !groupsChanged) return [record];
      return [{ ...record, superatomIndex: keptBefore[record.superatomIndex] ?? kept }];
    });
    if (changed) {
      if (next.length) unknown.cdxmlAbbreviations = next; else delete unknown.cdxmlAbbreviations;
      changedHolders.add(unknown);
    }
    if (relabeled.size) withoutGroupAttachments(unknown, relabeled, changedHolders);
  }

  // The bond each source id of an opened group named, as "id atom atom". One whose bond is gone is "gone".
  const sourceBonds = unknown.cdxmlAbbreviationBonds;
  if (isNativeRecord(sourceBonds)) {
    const live = new Set((molecule.bonds ?? []).map(bond => [bond.id, ...[bond.fromAtomId, bond.toAtomId].sort()].join(" ")));
    let changed = false;
    const next = Object.fromEntries(Object.entries(sourceBonds).map(([id, key]) => {
      if (typeof key !== "string" || key === "" || key === GONE) return [id, key];
      const bondId = key.split(" ")[0]!;
      if (live.has(key) && !(before.bondAgain(bondId) && before.mapEntry("unknown", "cdxmlAbbreviationBonds", id, key))) return [id, key];
      changed = true;
      retire("cdxmlAbbreviationBonds", "bond", bondId);
      return [id, GONE];
    }));
    if (changed) { unknown.cdxmlAbbreviationBonds = next; changedHolders.add(unknown); }
  }

  for (const [holder, name] of [[unknown, "unknown"], [style, "style"]] as const) {
    for (const key of Object.keys(holder)) {
      const value = holder[key];
      const list = ATOM_LISTS.has(key) ? ["atom", ATOM_LISTS.get(key)] as const : BOND_LISTS.has(key) ? ["bond", BOND_LISTS.get(key)] as const : undefined;
      if (list && Array.isArray(value)) {
        const [kind, chemistry] = list, holds = kind === "atom" ? holdsAtom : holdsBond;
        const left = value.filter(id => typeof id !== "string" || holds(id, () => before.listEntry(name, key, id)) || (retire(key, kind, id, chemistry), false));
        if (left.length === value.length) continue;
        if (left.length) holder[key] = left; else delete holder[key];
        changedHolders.add(holder);
        continue;
      }
      const map = keptUnder(key);
      if (!map || !isNativeRecord(value)) continue;
      const [kind, chemistry] = map, holds = kind === "atom" ? holdsAtom : holdsBond;
      const entries = Object.entries(value);
      const left = entries.filter(([id, entry]) => holds(id, () => before.mapEntry(name, key, id, entry)) || (retire(key, kind, id, chemistry), false));
      if (left.length === entries.length) continue;
      if (left.length) holder[key] = Object.fromEntries(left); else delete holder[key];
      changedHolders.add(holder);
    }
  }

  if (!retired) return molecule;
  return {
    ...molecule,
    ...(atomsChanged ? { atoms: nextAtoms } : {}),
    ...(groupsChanged ? { superatoms: groups.filter((group): group is Group => group !== undefined) } : {}),
    ...(rGroupsChanged ? { rGroups } : {}),
    ...(changedHolders.has(style) ? { style: style as MoleculeObject["style"] } : {}),
    ...(changedHolders.has(unknown) ? { compatibility: { ...molecule.compatibility!, unknown } } : {})
  };
}

/**
 * The atom a closed group's source record stands for, when its label was typed over with an element since the file was
 * opened: a group node holding a hidden structure (a nested fragment), whose atom's label is now an element symbol other
 * than the label the record says it was opened with. Older records without that label are left to the writer, which
 * compares with the source node.
 */
function closedGroupTypedOver(record: Record<string, unknown>, atomsById: ReadonlyMap<string, MoleculeObject["atoms"][number]>): string | undefined {
  if (record.expanded !== false || (record.atomIds as unknown[]).length !== 1) return undefined;
  const opened = ownNativeValue(record.nativeState, "element");
  const kids = ownNativeValue(record.source, "kids");
  if (typeof opened !== "string" || !Array.isArray(kids) || !kids.some(kid => ownNativeValue(kid, "name") === "fragment")) return undefined;
  const atom = atomsById.get(String((record.atomIds as unknown[])[0]));
  const label = atom?.element.trim();
  return atom && label !== opened.trim() && isElementLabel(label!) ? atom.id : undefined;
}

/** An element symbol, hydrogen's D and T included. */
const isElementLabel = (label: string) => label === "D" || label === "T" || atomicNumberForElementSymbol(label) !== undefined;

/** A bond's record of which connection point of a group it met (BeginAttach, EndAttach) goes with the group it met. */
function withoutGroupAttachments(unknown: Holder, atomIds: ReadonlySet<string>, changed: Set<Holder>): void {
  const records = unknown.cdxmlAbbreviationAttachmentsByBondId;
  if (!isNativeRecord(records)) return;
  let edited = false;
  const next = Object.fromEntries(Object.entries(records).flatMap(([bondId, record]) => {
    if (!isNativeRecord(record)) return [[bondId, record]];
    const ends = { BeginAttach: record.fromAtomId, EndAttach: record.toAtomId } as const;
    const kept = { ...record };
    for (const [key, atomId] of Object.entries(ends)) if (key in kept && typeof atomId === "string" && atomIds.has(atomId)) delete kept[key];
    if (Object.keys(kept).length === Object.keys(record).length) return [[bondId, record]];
    edited = true;
    return "BeginAttach" in kept || "EndAttach" in kept ? [[bondId, kept]] : [];
  }));
  if (!edited) return;
  if (Object.keys(next).length) unknown.cdxmlAbbreviationAttachmentsByBondId = next; else delete unknown.cdxmlAbbreviationAttachmentsByBondId;
  changed.add(unknown);
}

/** The label a source node was opened with (else the text of its first label run), for naming the group in a warning. */
function sourceLabel(record: Record<string, unknown>): string | undefined {
  const opened = ownNativeValue(record.nativeState, "element");
  return typeof opened === "string" ? opened
    : JSON.stringify(record.source ?? record.sourceNode ?? null).match(/"name":"s","attrs":\{[^}]*\},"kids":\[\],"text":"([^"]+)"/)?.[1];
}

/**
 * What chemistry a stored structure held, read from the marks a CDXML source node, a molfile or a SMILES writes it with:
 * an isotope, a charge, a radical, stereo, an R-group, a query or a reaction. Undefined when it held none of these: the
 * atoms it described are then only what the drawing's own atoms say.
 */
function held(structure: unknown): string | undefined {
  if (structure === undefined || structure === null) return undefined;
  const text = typeof structure === "string" ? structure : JSON.stringify(structure);
  const found = ([
    ["an isotope", /"Isotope":"|\bMASS=|^M {2}ISO|\[\d+[A-Z]/m],
    ["a charge", /"Charge":"|\bCHG=|^M {2}CHG|\[[A-Za-z][a-z]?[^\]]*[+-]\d*\]/m],
    ["a radical", /"Radical":"|\bRAD=|^M {2}RAD/m],
    ["stereochemistry", /"(AS|BS|EnhancedStereoType)":"|\bCFG=|MDLV30\/STE|\[[^\]]*@/m],
    ["an R-group", /"GenericNickname":"R|^M {2}RGP|\bRGROUPS=/m],
    ["a query", /"(Restrict[A-Za-z]*|AtomQueryProperties|BondTopology|AltGroupID)":"|^M {2}ALS|\bQUERY/m],
    ["a reaction", /"(BondReactionParticipation|AtomReactionStereo|ReactionStereo|RxnParticipation)":"/m]
  ] as const).filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  return found.length ? found.join(", ") : undefined;
}

/** Ids given out again within a batch, and whether a record equals the one the molecule had before the batch. */
function inherited(batch: PartRecordCleaning["batch"], atoms: ReadonlySet<string>, bonds: ReadonlySet<string>) {
  const again = (removed: ReadonlySet<string> | undefined, live: ReadonlySet<string>) => {
    const ids = new Set<string>();
    if (batch?.before) for (const id of removed ?? []) if (live.has(id)) ids.add(id);
    return ids;
  };
  const atomsAgain = again(batch?.removedAtoms, atoms), bondsAgain = again(batch?.removedBonds, bonds);
  const before = atomsAgain.size || bondsAgain.size ? batch!.before! : undefined;
  const lists = new Map<string, Set<string>>();
  const canonical = (key: string, values: readonly unknown[] | undefined) => {
    let set = lists.get(key);
    if (!set) lists.set(key, set = new Set((values ?? []).map(value => canonicalJson(value))));
    return set;
  };
  const holder = (name: "unknown" | "style"): Holder => (name === "unknown" ? before?.compatibility?.unknown : before?.style) ?? {};
  const beforeAtoms = before ? new Map(before.atoms.map(atom => [atom.id, atom])) : undefined;
  return {
    atomAgain: (id: string) => atomsAgain.has(id),
    bondAgain: (id: string) => bondsAgain.has(id),
    group: (group: Group) => !!before && canonical("superatoms", before.superatoms).has(canonicalJson(group)),
    rGroup: (group: RGroup) => !!before && canonical("rGroups", before.rGroups).has(canonicalJson(group)),
    record: (record: unknown) => {
      const records = before?.compatibility?.unknown.cdxmlAbbreviations;
      return Array.isArray(records) && canonical("cdxmlAbbreviations", records).has(canonicalJson(record));
    },
    mapEntry: (name: "unknown" | "style", key: string, id: string, value: unknown) => {
      const map = holder(name)[key];
      return isNativeRecord(map) && Object.hasOwn(map, id) && canonicalJson(map[id]) === canonicalJson(value);
    },
    listEntry: (name: "unknown" | "style", key: string, id: string) => {
      const list = holder(name)[key];
      return Array.isArray(list) && canonical(`${name}:${key}`, list).has(canonicalJson(id));
    },
    atomField: (atomId: string, field: "labelBondSide" | "labelEnds", value: unknown) =>
      canonicalJson(beforeAtoms?.get(atomId)?.[field]) === canonicalJson(value)
  };
}

/** Whether a value has a molecule's shape wherever the cleaning reads it (a file's molecule before it is checked). */
function hasCleanableShape(value: unknown): boolean {
  if (!isNativeRecord(value) || value.type !== "molecule") return false;
  const records = (list: unknown, each: (item: Record<string, unknown>) => boolean = () => true) =>
    list === undefined || (Array.isArray(list) && list.every(item => isNativeRecord(item) && each(item)));
  const strings = (list: unknown) => list === undefined || (Array.isArray(list) && list.every(item => typeof item === "string"));
  const anchors = (list: unknown) => records(list, anchor => ["atomId", "bondId"].every(key => anchor[key] === undefined || typeof anchor[key] === "string"));
  const compatibility = value.compatibility;
  return records(value.atoms, atom => typeof atom.id === "string" && typeof atom.element === "string"
      && (atom.labelBondSide === undefined || (isNativeRecord(atom.labelBondSide) && typeof atom.labelBondSide.atomId === "string"))
      && records(atom.labelEnds, end => end.atomId === undefined || typeof end.atomId === "string"))
    && records(value.bonds, bond => ["id", "fromAtomId", "toAtomId"].every(key => typeof bond[key] === "string"))
    && records(value.superatoms, group => typeof group.label === "string" && strings(group.atomIds) && anchors(group.attachmentPoints))
    && records(value.rGroups, group => typeof group.label === "string" && anchors(group.attachmentPoints))
    && (value.style === undefined || isNativeRecord(value.style))
    && (compatibility === undefined || (isNativeRecord(compatibility)
      && (compatibility.unknown === undefined || isNativeRecord(compatibility.unknown))));
}

/** One sentence naming what a molecule's retired records held, or undefined when none held chemistry. */
export function retiredChemistryMessage(moleculeId: string, retired: readonly RetiredPartRecord[]): string | undefined {
  const chemistry = retired.filter(record => record.chemistry);
  if (!chemistry.length) return undefined;
  const named = chemistry.slice(0, 12).map(({ kind, part, chemistry: what, record }) => kind === "group"
    ? `the structure stored for group "${part}" (${what})`
    : `${what} of ${kind} ${part} (${record})`);
  const more = chemistry.length > named.length ? `, and ${chemistry.length - named.length} more` : "";
  return `Molecule ${moleculeId}: records of atoms, bonds or groups it no longer has were not kept: ${named.join("; ")}${more}. ` +
    "They belonged to parts deleted or retyped in an earlier edit, and no part of the drawing was changed.";
}
