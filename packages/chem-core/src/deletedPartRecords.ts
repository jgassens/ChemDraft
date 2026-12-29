import { canonicalJson, isNativeRecord, ownNativeValue } from "./nativeCompatibilityState";
import { storedStructureChemistry } from "./storedStructureChemistry";
import type { MoleculeObject } from "./schemas";

/**
 * Records of atoms and bonds that are gone.
 *
 * A molecule keeps records beside its atoms and bonds, filed under their ids: colours, font sizes, the ids an opened
 * file gave them, bond orders ChemDraft does not draw, stereo, queries, reaction roles, groups and their hidden
 * structures. A record left under the number of a part that is gone must never pass to a new part given that number.
 * That is settled where numbers are given out: no number is given out again while anything in the molecule still names
 * it (`reservedPartIds`, which every allocator of atom and bond ids asks). So a record that names a dead part can wait
 * as long as it likes; nothing can inherit it.
 *
 * This module only tidies, and it is timid about it. It deletes a record when both hold:
 * - it is of a kind ChemDraft itself writes, in the place and shape ChemDraft writes it (`PART_RECORD_KINDS`, and the
 *   structured records read below: group atoms and anchors, R-group anchors, the side and ends of a label, the source
 *   records of an opened file's groups and their bonds, id-qualified stereo entries); and
 * - the part it names certainly is not there: no atom or bond of the molecule has that id, or, at the end of a batch of
 *   patches, the batch removed the part and the record is still the one from before the batch (`batch` below).
 *
 * Everything else is kept as it is, and safely so, because the numbers it names stay reserved:
 * - any other key of `compatibility.unknown` or `style`, and anything inside it: a plugin's or a newer version's data,
 *   whatever its name ends with (`…ByAtomId` included). The core cannot tell such a map from one that only has ids as
 *   keys, and deleting live data is worse than keeping dead data that nothing can inherit;
 * - an entry of a known map whose value has another shape than ChemDraft writes (a newer version's);
 * - every field of a label end but a dead `atomId`, and every field of an anchor but a dead secondary id (an atom
 *   anchor's `bondId`, a bond anchor's `atomId`). An anchor whose own part (its atom, or its bond, by its kind) is there
 *   stays; one of another kind, or one naming another object, stays as it is;
 * - the stored 3D model and the flat drawing of a tilted picture (`model3d.ts`, `flatDrawing.ts`): whole-molecule
 *   snapshots read against a signature of the whole graph, or for the atoms that are there. Inside one batch, a flat
 *   position kept for an atom the batch removed does not pass to the atom the batch adds under its number;
 * - `structure`, and `chemistry` but its id-qualified stereo entries (`atom_001:R`): they describe the molecule as a
 *   whole, by position or as text;
 * - what a label means: typing over a group's label keeps the group's records. Reading a label is the label grammar's
 *   job, never this module's (AGENTS.md section 8);
 * - references from other objects: they live on those objects. Electron marks, a page's bond crossings and bracket
 *   membership follow their own rules (`electronMarkReferences.ts`, `moleculeBondIdentityIsStable` in `patches.ts`,
 *   `repeatUnitMembership.ts`).
 *
 * It runs once at the end of a batch of patches, on the molecules the batch added or changed (`patches.ts`), so the
 * order of a batch's patches never decides what is kept; when a native file is read, before the paths of its preserved
 * newer-version fields are taken (`documentRead.ts`); and when a CDXML or CDX file is read (cdx-compat).
 */

/** The chemistry a retired record held, for the warning an opened file gives; absent for one that held none. */
type Chemistry = string | undefined;

const STEREO = "stereochemistry", ENHANCED = "enhanced stereochemistry", QUERY = "a query", REACTION = "a reaction role";

/** One kind of record ChemDraft writes under, or as a list of, atom or bond ids. */
export interface PartRecordKind {
  /** Where ChemDraft keeps it: the molecule's `style`, or its `compatibility.unknown`. */
  readonly holder: "style" | "unknown";
  /** Whose ids its keys (a map) or its entries (a list) are. */
  readonly part: "atom" | "bond";
  readonly shape: "map" | "list";
  /** The chemistry an entry holds, named in the warning when one is retired from an opened file. */
  readonly chemistry?: string;
}

/** A value as ChemDraft writes it in a map of this kind: a scalar in `style`, a scalar or a record in the bag. */
const writtenValue = (holder: PartRecordKind["holder"], value: unknown) =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean" || (holder === "unknown" && isNativeRecord(value));

const kinds = (holder: PartRecordKind["holder"], part: PartRecordKind["part"], shape: PartRecordKind["shape"],
  entries: readonly (readonly [string, Chemistry?])[]) =>
  entries.map(([key, chemistry]): [string, PartRecordKind] => [key, { holder, part, shape, ...(chemistry ? { chemistry } : {}) }]);

/**
 * Every kind of record ChemDraft writes under, or as a list of, atom or bond ids, by its key. How a label and a bond are
 * drawn (layout-engine `NativeAtomLabelStyleMapKeys` and the bond style maps) and which indicators they show live in
 * `style`; what an opened file said about a part, its stereo, queries and reaction roles in `compatibility.unknown`.
 */
export const PART_RECORD_KINDS: ReadonlyMap<string, PartRecordKind> = new Map([
  ...kinds("style", "atom", "map", ["atomLabelColors", "atomLabelFontFamilies", "atomLabelFontSizes", "atomLabelFontWeights",
    "atomLabelFontStyles", "atomLabelBackgroundColors", "atomLabelPaddings", "atomLabelBondClearances", "atomLabelAlignments",
    "atomLabelPlacements", "atomLabelShowTerminalCarbonsByAtomId", "atomLabelHideImplicitHydrogensByAtomId",
    "atomIndicatorShowAtomNumbersByAtomId", "atomIndicatorShowQueryByAtomId", "atomIndicatorShowStereochemistryByAtomId",
    "atomIndicatorShowEnhancedStereochemistryByAtomId"].map(key => [key] as const)),
  ...kinds("style", "bond", "map", ["bondColors", "bondLengths", "bondStrokeWidths", "bondBoldWidths", "bondMultipleBondGaps",
    "bondDoubleBondInsets", "bondMarginWidths", "bondHashSpacings", "bondOverlapClearances", "bondLineCaps", "bondSpacingModes",
    "bondSpacingPercents", "bondIndicatorShowQueryByBondId", "bondIndicatorShowReactionByBondId",
    "bondIndicatorShowStereochemistryByBondId"].map(key => [key] as const)),
  ...kinds("unknown", "atom", "map", [["cdxmlAtomIdsByAtomId"], ["cdxmlAtomStereochemistryByAtomId", STEREO],
    ["atomStereochemistryByAtomId", STEREO], ["stereochemistryByAtomId", STEREO], ["enhancedStereoByAtomId", ENHANCED],
    ["atomEnhancedStereoByAtomId", ENHANCED], ["cdxmlEnhancedStereoByAtomId", ENHANCED], ["atomQueriesById", QUERY],
    ["queryAtomsById", QUERY], ["cdxmlAtomQueriesById", QUERY]]),
  ...kinds("unknown", "bond", "map", [["cdxmlBondIdsByBondId"], ["cdxmlAbbreviationAttachmentsByBondId"],
    ["cdxmlUnknownBondOrdersByBondId", "the bond order"], ["bondQueriesById", QUERY], ["queryBondsById", QUERY],
    ["cdxmlBondQueriesById", QUERY], ["reactionBondsById", REACTION], ["rxnBondsById", REACTION], ["bondReactionRolesById", REACTION]]),
  ...kinds("unknown", "atom", "list", [["atomQueryIds", QUERY], ["queryAtomIds", QUERY], ["cdxmlAtomQueryIds", QUERY],
    ["cdxmlStatedHandMarkedAtomIds"]]),
  ...kinds("unknown", "bond", "list", [["bondQueryIds", QUERY], ["queryBondIds", QUERY], ["cdxmlBondQueryIds", QUERY],
    ["reactionBondIds", REACTION], ["rxnBondIds", REACTION], ["cdxmlReactionBondIds", REACTION]])
]);

/** The source records of an opened file's groups (`{ atomIds, source, ... }` each), and the bond each source id named. */
export const GROUP_SOURCES_KEY = "cdxmlAbbreviations", GROUP_SOURCE_BONDS_KEY = "cdxmlAbbreviationBonds";
/** The flat drawing of a tilted picture (`flatDrawing.ts` `flatDrawingKey`). */
export const FLAT_DRAWING_KEY = "flatDrawing";

/** An id-qualified stereo entry of `chemistry.stereochemistry`, as an opened file writes it: "<atom id>:R" or ":S". */
export function stereoEntryAtomId(entry: unknown): string | undefined {
  if (typeof entry !== "string") return undefined;
  const split = entry.lastIndexOf(":");
  return split > 0 && (entry.slice(split + 1) === "R" || entry.slice(split + 1) === "S") ? entry.slice(0, split) : undefined;
}

/** Stands in a group's list for the atoms it lost. No atom has this id, so the writer goes on warning that the group is lost. */
const GONE = "gone";

/** A record that was retired, for the warnings an opened file gives. */
export interface RetiredPartRecord {
  /** Where it was kept: a key of `compatibility.unknown` or `style`, or "superatoms", "rGroups", "labelBondSide",
   * "labelEnds", "chemistry.stereochemistry". */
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
   * At the end of a batch: the molecule before the batch (as the batch added it, for a molecule it added), and the atoms
   * and bonds a patch of the batch removed. A record from before the batch that names one of them goes even when a
   * later patch gave the number out again; a record the batch wrote stays, in whatever order its patches came.
   */
  batch?: { before: MoleculeObject | undefined; removedAtoms: ReadonlySet<string>; removedBonds: ReadonlySet<string> };
}

/**
 * The molecule without the records of kinds ChemDraft writes that name an atom or bond it does not have. Returns the
 * same molecule when there is nothing to retire. Linear in the size of the molecule and its records.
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

/** `read`, asked at most once. */
const once = (read: () => boolean): (() => boolean) => {
  let answer: boolean | undefined;
  return () => answer ??= read();
};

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
  /**
   * An anchor as it stays: itself; without a dead secondary id; or undefined when its own part (its atom, or its bond, by
   * its kind) is gone. One of another kind, or naming another object, stays as it is: its ids are reserved.
   */
  const keptAnchor = (anchor: Anchor, old: () => boolean): Anchor | undefined => {
    if (anchor.objectId !== undefined && anchor.objectId !== molecule.id) return anchor;
    const target = anchor.kind === "atom" ? anchor.atomId : anchor.kind === "bond" ? anchor.bondId : undefined;
    if (target === undefined) return anchor;
    if (!(anchor.kind === "atom" ? holdsAtom : holdsBond)(target, old)) return undefined;
    const secondary = anchor.kind === "atom" ? "bondId" : "atomId";
    const id = anchor[secondary];
    if (id === undefined || (secondary === "atomId" ? holdsAtom : holdsBond)(id, old)) return anchor;
    const { [secondary]: _dead, ...rest } = anchor;
    return rest;
  };
  /** The anchors of a group or R-group as they stay, or the same list when all stay. */
  const keptAnchors = (anchors: Anchor[], old: () => boolean, record: string, label: string, chemistry?: string): Anchor[] => {
    let changed = false;
    const kept = anchors.flatMap(anchor => {
      const next = keptAnchor(anchor, old);
      if (next === anchor) return [anchor];
      changed = true;
      const dead = next === undefined;
      const id = dead ? (anchor.kind === "atom" ? anchor.atomId : anchor.bondId) : (anchor.kind === "atom" ? anchor.bondId : anchor.atomId);
      const kind = (anchor.kind === "atom") === dead ? "atom" : "bond";
      retire(record, kind, id ?? label, dead ? chemistry : undefined);
      return next ? [next] : [];
    });
    return changed ? kept : anchors;
  };

  // Atoms: the side a label was read from, and the neighbour of an end of a label, name another atom. A side naming an
  // atom that is gone no longer applies to any reading, so it goes (`nativeLabelBondSide`); an end keeps its text and
  // every other field, without the atom. Neither holds chemistry.
  let atomsChanged = false;
  const nextAtoms = (molecule.atoms ?? []).map(atom => {
    let next = atom;
    const side = atom.labelBondSide;
    if (side && !holdsAtom(side.atomId, once(() => before.atomField(atom.id, "labelBondSide", side)))) {
      const { labelBondSide: _gone, ...rest } = next;
      next = rest;
      retire("labelBondSide", "atom", side.atomId);
    }
    const ends = atom.labelEnds;
    if (ends) {
      const old = once(() => before.atomField(atom.id, "labelEnds", ends));
      const kept = ends.map(end => {
        if (end.atomId === undefined || holdsAtom(end.atomId, old)) return end;
        retire("labelEnds", "atom", end.atomId);
        const { atomId: _dead, ...rest } = end;
        return rest;
      });
      if (kept.some((end, index) => end !== ends[index])) next = { ...next, labelEnds: kept as typeof ends };
    }
    if (next !== atom) atomsChanged = true;
    return next;
  });

  // A group that lost some of its atoms keeps its label and the atoms it has left, for the warning on export; its stored
  // structure describes the lost atoms too, so it goes. One that lost all of them goes. Its anchors follow the anchor rule.
  let groupsChanged = false;
  const groups = (molecule.superatoms ?? []).map(group => {
    const atomIds = group.atomIds, points = group.attachmentPoints ?? [];
    const old = once(() => before.group(group));
    const attachmentPoints = keptAnchors(points, old, "superatoms", group.label);
    const left = Array.isArray(atomIds) ? atomIds.filter(id => id !== GONE && holdsAtom(id, old)) : undefined;
    const lost = left !== undefined && left.length !== atomIds!.filter(id => id !== GONE).length;
    if (!lost && attachmentPoints === points) return group;
    groupsChanged = true;
    if (!lost) return { ...group, attachmentPoints };
    retire("superatoms", "group", group.label, storedStructureChemistry(group.expandedStructure, group.expandedStructureFormat));
    const { expandedStructure: _structure, expandedStructureFormat: _format, ...rest } = group;
    return left.length ? { ...rest, atomIds: [...left, GONE], attachmentPoints } : undefined;
  });

  // An R-group without any anchor whose part is there goes.
  let rGroupsChanged = false;
  const rGroups = (molecule.rGroups ?? []).flatMap((group): RGroup[] => {
    const points = group.attachmentPoints ?? [];
    const attachmentPoints = keptAnchors(points, once(() => before.rGroup(group)), "rGroups", group.label, `R-group ${group.label}`);
    if (attachmentPoints === points) return [group];
    rGroupsChanged = true;
    return attachmentPoints.length ? [{ ...group, attachmentPoints }] : [];
  });

  // Stereo entries an opened file wrote with an atom's id ("atom_001:R"); any other entry describes the whole molecule.
  let stereoChanged = false;
  const stereo = molecule.chemistry?.stereochemistry;
  const nextStereo = Array.isArray(stereo) ? stereo.filter(entry => {
    const id = stereoEntryAtomId(entry);
    if (id === undefined || holdsAtom(id, once(() => before.stereoEntry(entry)))) return true;
    stereoChanged = true;
    retire("chemistry.stereochemistry", "atom", id, STEREO);
    return false;
  }) : stereo;

  const unknown: Holder = { ...molecule.compatibility?.unknown }, style: Holder = { ...molecule.style };
  const changedHolders = new Set<Holder>();
  const records = unknown[GROUP_SOURCES_KEY];
  if (Array.isArray(records) && records.length) {
    // A source node names its group by the group's place in the list: how many groups are kept before each place.
    let kept = 0;
    const keptBefore = groups.map(group => group === undefined ? kept : kept++);
    const removedGroups = groups.some(group => group === undefined);
    let changed = removedGroups;
    const next = records.flatMap((record: unknown) => {
      if (!isNativeRecord(record) || !Array.isArray(record.atomIds) || !record.atomIds.every(id => typeof id === "string")) return [record];
      const old = once(() => before.record(record));
      if (!(record.atomIds as string[]).every(id => holdsAtom(id, old))) {
        changed = true;
        retire(GROUP_SOURCES_KEY, "group", sourceLabel(record) ?? String(record.atomIds[0]), storedStructureChemistry(record.source ?? record.sourceNode));
        return [];
      }
      if (typeof record.superatomIndex !== "number" || !removedGroups) return [record];
      return [{ ...record, superatomIndex: keptBefore[record.superatomIndex] ?? kept }];
    });
    if (changed) {
      if (next.length) unknown[GROUP_SOURCES_KEY] = next; else delete unknown[GROUP_SOURCES_KEY];
      changedHolders.add(unknown);
    }
  }

  // The bond each source id of an opened group named, as "id atom atom". One whose bond is gone is "gone", as the writer
  // reads a bond end that is gone.
  const sourceBonds = unknown[GROUP_SOURCE_BONDS_KEY];
  if (isNativeRecord(sourceBonds)) {
    let changed = false;
    const next = Object.fromEntries(Object.entries(sourceBonds).map(([id, key]) => {
      if (typeof key !== "string" || key === "" || key === GONE) return [id, key];
      const bondId = key.split(" ")[0]!;
      if (holdsBond(bondId, once(() => before.mapEntry("unknown", GROUP_SOURCE_BONDS_KEY, id, key)))) return [id, key];
      changed = true;
      retire(GROUP_SOURCE_BONDS_KEY, "bond", bondId);
      return [id, GONE];
    }));
    if (changed) { unknown[GROUP_SOURCE_BONDS_KEY] = next; changedHolders.add(unknown); }
  }

  for (const [holder, name] of [[unknown, "unknown"], [style, "style"]] as const) {
    for (const key of Object.keys(holder)) {
      const kind = PART_RECORD_KINDS.get(key), value = holder[key];
      if (!kind || kind.holder !== name) continue;
      const holds = kind.part === "atom" ? holdsAtom : holdsBond;
      if (kind.shape === "list") {
        if (!Array.isArray(value)) continue;
        const left = value.filter(id => typeof id !== "string" || holds(id, once(() => before.listEntry(name, key, id)))
          || (retire(key, kind.part, id, kind.chemistry), false));
        if (left.length === value.length) continue;
        if (left.length) holder[key] = left; else delete holder[key];
        changedHolders.add(holder);
        continue;
      }
      if (!isNativeRecord(value)) continue;
      const entries = Object.entries(value);
      const left = entries.filter(([id, entry]) => !writtenValue(name, entry) || holds(id, once(() => before.mapEntry(name, key, id, entry)))
        || (retire(key, kind.part, id, kind.chemistry), false));
      if (left.length === entries.length) continue;
      if (left.length) holder[key] = Object.fromEntries(left); else delete holder[key];
      changedHolders.add(holder);
    }
  }

  // Within a batch: the flat position of an atom the batch removed does not pass to the atom it adds under that number,
  // which is then placed as any atom an edit adds (`carriedPositions`).
  const flat = before.flatPositionsAgain(unknown[FLAT_DRAWING_KEY]);
  if (flat) {
    unknown[FLAT_DRAWING_KEY] = flat;
    changedHolders.add(unknown);
    retired += 1;
  }

  if (!retired) return molecule;
  return {
    ...molecule,
    ...(atomsChanged ? { atoms: nextAtoms } : {}),
    ...(groupsChanged ? { superatoms: groups.filter((group): group is Group => group !== undefined) } : {}),
    ...(rGroupsChanged ? { rGroups } : {}),
    ...(stereoChanged ? { chemistry: { ...molecule.chemistry!, stereochemistry: nextStereo as string[] } } : {}),
    ...(changedHolders.has(style) ? { style: style as MoleculeObject["style"] } : {}),
    ...(changedHolders.has(unknown) ? { compatibility: { ...molecule.compatibility!, unknown } } : {})
  };
}

/** The label a source node was opened with (else the text of its first label run), for naming the group in a warning. */
function sourceLabel(record: Record<string, unknown>): string | undefined {
  const opened = ownNativeValue(record.nativeState, "element");
  if (typeof opened === "string") return opened;
  // The codec's tree: the node, its text element and the text's first run.
  const run = [record.source ?? record.sourceNode].flatMap(node => kidsOf(node)).filter(kid => ownNativeValue(kid, "name") === "t")
    .flatMap(kidsOf).find(kid => ownNativeValue(kid, "name") === "s");
  const text = ownNativeValue(run, "text");
  return typeof text === "string" && text !== "" ? text : undefined;
}

const kidsOf = (node: unknown): unknown[] => {
  const kids = ownNativeValue(node, "kids");
  return Array.isArray(kids) ? kids : [];
};

/** Ids given out again within a batch, and whether a record equals the one the molecule had before the batch. */
function inherited(batch: PartRecordCleaning["batch"], atoms: ReadonlySet<string>, bonds: ReadonlySet<string>) {
  const again = (removed: ReadonlySet<string> | undefined, live: ReadonlySet<string>) => {
    const ids = new Set<string>();
    if (batch?.before) for (const id of removed ?? []) if (live.has(id)) ids.add(id);
    return ids;
  };
  const atomsAgain = again(batch?.removedAtoms, atoms), bondsAgain = again(batch?.removedBonds, bonds);
  const before = atomsAgain.size || bondsAgain.size ? batch!.before! : undefined;
  // Each list of the molecule before is read into a set once, whatever number of records asks about it.
  const lists = new Map<string, Set<string>>();
  const canonical = (key: string, values: readonly unknown[] | undefined) => {
    let set = lists.get(key);
    if (!set) lists.set(key, set = new Set((values ?? []).map(value => canonicalJson(value))));
    return set;
  };
  const holder = (name: "unknown" | "style"): Holder => (name === "unknown" ? before?.compatibility?.unknown : before?.style) ?? {};
  let beforeAtoms: Map<string, MoleculeObject["atoms"][number]> | undefined;
  return {
    atomAgain: (id: string) => atomsAgain.has(id),
    bondAgain: (id: string) => bondsAgain.has(id),
    group: (group: Group) => !!before && canonical("superatoms", before.superatoms).has(canonicalJson(group)),
    rGroup: (group: RGroup) => !!before && canonical("rGroups", before.rGroups).has(canonicalJson(group)),
    record: (record: unknown) => {
      const records = before?.compatibility?.unknown[GROUP_SOURCES_KEY];
      return Array.isArray(records) && canonical(GROUP_SOURCES_KEY, records).has(canonicalJson(record));
    },
    stereoEntry: (entry: string) => !!before && canonical("stereochemistry", before.chemistry?.stereochemistry).has(canonicalJson(entry)),
    mapEntry: (name: "unknown" | "style", key: string, id: string, value: unknown) => {
      const map = holder(name)[key];
      return isNativeRecord(map) && Object.hasOwn(map, id) && canonicalJson(map[id]) === canonicalJson(value);
    },
    listEntry: (name: "unknown" | "style", key: string, id: string) => {
      const list = holder(name)[key];
      return Array.isArray(list) && canonical(`${name}:${key}`, list).has(canonicalJson(id));
    },
    atomField: (atomId: string, field: "labelBondSide" | "labelEnds", value: unknown) => {
      beforeAtoms ??= new Map((before?.atoms ?? []).map(atom => [atom.id, atom]));
      return canonicalJson(beforeAtoms.get(atomId)?.[field]) === canonicalJson(value);
    },
    /**
     * The flat drawing without the positions, kept from before the batch, of the atoms the batch removed and gave out
     * again; undefined when there are none. Only a record of the shape `flatDrawing.ts` writes is read.
     */
    flatPositionsAgain: (record: unknown): Record<string, unknown> | undefined => {
      if (!atomsAgain.size || !isNativeRecord(record) || record.v !== 1 || !isNativeRecord(record.atoms)) return undefined;
      const old = before?.compatibility?.unknown[FLAT_DRAWING_KEY];
      if (!isNativeRecord(old) || old.v !== 1) return undefined;
      const oldPlaces = [old.atoms, ...(Array.isArray(old.joined) ? old.joined : [])].filter(isNativeRecord);
      const fromBefore = (id: string, place: unknown) => oldPlaces.some(places => Object.hasOwn(places, id) && canonicalJson(places[id]) === canonicalJson(place));
      let changed = false;
      const keep = (places: unknown) => {
        if (!isNativeRecord(places)) return places;
        let dropped = false;
        const left = Object.entries(places).filter(([id, place]) => !(atomsAgain.has(id) && fromBefore(id, place)) || !(dropped = true));
        if (!dropped) return places;
        changed = true;
        return Object.fromEntries(left);
      };
      const next = { ...record, atoms: keep(record.atoms), ...(Array.isArray(record.joined) ? { joined: record.joined.map(keep) } : {}) };
      return changed ? next : undefined;
    }
  };
}

/** Whether a value has a molecule's shape wherever the cleaning reads it (a file's molecule before it is checked). */
function hasCleanableShape(value: unknown): boolean {
  if (!isNativeRecord(value) || value.type !== "molecule") return false;
  const records = (list: unknown, each: (item: Record<string, unknown>) => boolean = () => true) =>
    list === undefined || (Array.isArray(list) && list.every(item => isNativeRecord(item) && each(item)));
  const strings = (list: unknown) => list === undefined || (Array.isArray(list) && list.every(item => typeof item === "string"));
  const ids = (record: Record<string, unknown>, ...keys: string[]) => keys.every(key => record[key] === undefined || typeof record[key] === "string");
  const anchors = (list: unknown) => records(list, anchor => ids(anchor, "atomId", "bondId", "objectId"));
  const { compatibility } = value;
  return records(value.atoms, atom => typeof atom.id === "string" && typeof atom.element === "string"
      && (atom.labelBondSide === undefined || (isNativeRecord(atom.labelBondSide) && typeof atom.labelBondSide.atomId === "string"))
      && records(atom.labelEnds, end => ids(end, "atomId")))
    && records(value.bonds, bond => ["id", "fromAtomId", "toAtomId"].every(key => typeof bond[key] === "string"))
    && records(value.superatoms, group => typeof group.label === "string" && strings(group.atomIds) && anchors(group.attachmentPoints))
    && records(value.rGroups, group => typeof group.label === "string" && anchors(group.attachmentPoints))
    && (value.style === undefined || isNativeRecord(value.style))
    && (compatibility === undefined || (isNativeRecord(compatibility)
      && (compatibility.unknown === undefined || isNativeRecord(compatibility.unknown))));
}

/** How many named things a warning lists before it says how many more there are. */
const NAMED = 12;

/** One sentence naming what a molecule's retired records held, or undefined when none held chemistry. */
export function retiredChemistryMessage(moleculeId: string, retired: readonly RetiredPartRecord[]): string | undefined {
  const chemistry = retired.filter(record => record.chemistry);
  if (!chemistry.length) return undefined;
  const named = chemistry.slice(0, NAMED).map(({ kind, part, chemistry: what, record }) => kind === "group"
    ? `the structure stored for group "${part}" (${what})`
    : `${what} of ${kind} ${part} (${record})`);
  const more = chemistry.length > named.length ? `, and ${chemistry.length - named.length} more` : "";
  return `Molecule ${moleculeId}: records of atoms, bonds or groups it no longer has were not kept: ${named.join("; ")}${more}. ` +
    "They belonged to parts deleted in an earlier edit, and no part of the drawing was changed.";
}
