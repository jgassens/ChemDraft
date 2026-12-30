import { canonicalJson, isNativeRecord, ownNativeValue, type NativeArrayEdit } from "./nativeCompatibilityState";
import { storedSourceNames, storedStructureNames } from "./storedStructureChemistry";
import type { MoleculeObject } from "./schemas";

/**
 * Records of atoms and bonds that are gone.
 *
 * A molecule keeps records beside its atoms and bonds, filed under their ids: colours, font sizes, the ids an opened
 * file gave them, bond orders ChemDraft does not draw, stereo, queries, reaction roles, groups and their hidden
 * structures. A record left under the number of a part that is gone must never pass to a new part given that number.
 * That is settled where numbers are given out: no number is given out again while anything in the molecule still names
 * it (`reservedPartIds`: every key and string of the molecule, whatever format holds it, which every allocator of atom and
 * bond ids asks). So a record that names a dead part can wait as long as it likes; nothing can inherit it.
 *
 * So opening a file never removes anything (`documentRead.ts` does not call this module): a record that was already
 * stale in the file stays as it is, and no edit of something else touches it. This module only tidies after the user's
 * own edit, at the end of a batch of patches (`patches.ts`), and only what names a part that batch removed. It deletes a
 * record when both hold:
 * - it is of a kind ChemDraft itself writes, in the place ChemDraft writes it, and the whole value has the shape ChemDraft
 *   writes it in (`PART_RECORD_KINDS`, each with a predicate for exactly what the writer writes: a map of text for the
 *   ids an opened file gave, a map of numbers for a stroke width, and so on; and the structured records read below: group
 *   atoms and anchors, R-group anchors, the side and ends of a label, the source records of an opened file's groups and
 *   their bonds, id-qualified stereo entries). A value of any other shape (`{ version: 2, entries: { a: "7" } }` where
 *   a map of ids is written, a source record that merely has a list of atom ids) is a newer version's or a plugin's, and
 *   is kept as it is; and
 * - the batch removed the part it names, and it is not a record the batch wrote for a new part of that number (`batch`
 *   below).
 *
 * Everything else is kept as it is, and safely so, because the numbers it names stay reserved:
 * - any other key of `compatibility.unknown` or `style`, and anything inside it: a plugin's or a newer version's data,
 *   whatever its name ends with (`…ByAtomId` included). The core cannot tell such a map from one that only has ids as
 *   keys, and deleting live data is worse than keeping dead data that nothing can inherit;
 * - a known map with any entry of another shape than ChemDraft writes, kept whole (a newer version's);
 * - every field of a label end but a dead `atomId`, and every field of an anchor but a dead secondary id (an atom
 *   anchor's `bondId`, a bond anchor's `atomId`). An anchor whose own part (its atom, or its bond, by its kind) is there
 *   stays; one of another kind, or one naming another object, stays as it is;
 * - a source bond key ("bond atom atom", where any of the three may hold a space) unless no bond of the molecule has an
 *   id that begins it: where it could name a living bond, it stays;
 * - the stored 3D model and the flat drawing of a tilted picture (`model3d.ts`, `flatDrawing.ts`): whole-molecule
 *   snapshots read against a signature of the whole graph, or for the atoms that are there. Inside one batch, a flat
 *   position kept for an atom the batch removed does not pass to the atom the batch adds under its number;
 * - `structure`, and `chemistry` but its id-qualified stereo entries (`atom_001:R`): they describe the molecule as a
 *   whole, by position or as text;
 * - what a label means: typing over a group's label keeps the group's records here. Reading a label is the label
 *   grammar's job, never this module's (AGENTS.md section 8). The app removes what a closed group hid when something
 *   else is typed over it (`documentWorkflow.ts` `withRetypedClosedGroupRemoved`);
 * - references from other objects: they live on those objects. Electron marks, a page's bond crossings and bracket
 *   membership follow their own rules (`electronMarkReferences.ts`, `moleculeBondIdentityIsStable` in `patches.ts`,
 *   `repeatUnitMembership.ts`).
 *
 * A group that loses atoms loses its hidden structure with them (and the source node an opened file kept for one):
 * that structure describes the lost atoms too. It goes without a word only where it is certainly ChemDraft's own empty
 * output: no text at all, or a structure the caller's `isOwnEmptyStructure` says is exactly what ChemDraft's writer
 * produces for the group's label (cdx-compat `isOwnEmptyGroupStructure`; chem-core cannot import the writer, so the app
 * injects it). Where none is injected (chem-core alone, a plugin, the CLI) nothing is certainly empty. Otherwise the
 * structure still goes, and the edit reports it through `PartRecordCleaning.retired` (an entry with `chemistry`), naming
 * the group and what the structure held, or that it could not be read or checked (`retiredChemistryMessage`). The
 * warning is never stored in the molecule or saved with the file: the caller of the edit says it, where it has a place to.
 *
 * Outside a batch the same function trims a molecule built from the parts of another (a copied part, a condensed label,
 * an imported fragment whose skipped bond left a record): there every record of a part the molecule does not have goes,
 * and no warning is written. A caller that must not carry a partial group into a copy drops it first
 * (`documentWorkflow.ts`).
 *
 * It runs once at the end of a batch of patches, on the molecules the batch added or changed, so the order of a batch's
 * patches never decides what is kept. Where it rewrites an array of records that have no ids (the ends of a label, the
 * anchors of a group, the groups), it reports how (`PartRecordCleaning.edits`), so what a newer version's file keeps for
 * the elements that stay follows them.
 */

/** The format a group's whole source record is offered under to `isOwnEmptyStructure` (cdx-compat's `CDXML_SOURCE_FORMAT` is the same text). */
export const CDXML_SOURCE_FORMAT = "cdxml-source";
/** What is said of a removed structure that is not the writer's own and nothing could be named in. */
const UNREAD = "it could not be read, so it may have held chemistry";
/** What is said of a removed structure when nothing was there to check it against. */
const UNCHECKED = "it could not be checked, so it may have held chemistry";

/**
 * Whether `structure`, stored for the group `group`, is certainly ChemDraft's own empty output: exactly what its writer
 * produces now for the group's label, line ends aside. `format` is the group's `expandedStructureFormat`, or
 * "cdxml-source" for the `source` node of an opened file's record. It must not throw; one that does says no.
 */
export type OwnEmptyStructure = (group: { label: string | undefined }, structure: unknown, format: string | undefined) => boolean;

/** What the whole value of a record of one kind must be, exactly as ChemDraft writes it, for the cleaning to read it. */
type Shape = (value: unknown) => boolean;

/** One kind of record ChemDraft writes under, or as a list of, atom or bond ids. */
export interface PartRecordKind {
  /** Where ChemDraft keeps it: the molecule's `style`, or its `compatibility.unknown`. */
  readonly holder: "style" | "unknown";
  /** Whose ids its keys (a map) or its entries (a list) are. */
  readonly part: "atom" | "bond";
  readonly shape: "map" | "list";
  /** Whether the whole value is as ChemDraft writes this kind. A value that is not is left as it is, whole. */
  readonly accepts: Shape;
}

const text: Shape = value => typeof value === "string";
const finite: Shape = value => typeof value === "number" && Number.isFinite(value);
const flag: Shape = value => typeof value === "boolean";
const oneOf = (...allowed: string[]): Shape => value => typeof value === "string" && allowed.includes(value);
const either = (...shapes: Shape[]): Shape => value => shapes.some(shape => shape(value));
/** A record with these fields, and these when they are there, and no others. */
const fields = (required: Record<string, Shape>, optional: Record<string, Shape> = {}): Shape => value => isNativeRecord(value)
  && Object.keys(value).every(key => Object.hasOwn(required, key) || Object.hasOwn(optional, key))
  && Object.entries(required).every(([key, shape]) => Object.hasOwn(value, key) && shape(value[key]))
  && Object.entries(optional).every(([key, shape]) => value[key] === undefined || shape(value[key]));
const mapOf = (entry: Shape): Shape => value => isNativeRecord(value) && Object.values(value).every(entry);
const listOf = (entry: Shape): Shape => value => Array.isArray(value) && value.every(entry);

const kinds = (holder: PartRecordKind["holder"], part: PartRecordKind["part"], shape: PartRecordKind["shape"], accepts: Shape,
  keys: readonly string[]) => keys.map((key): [string, PartRecordKind] => [key, { holder, part, shape, accepts }]);

/**
 * Every kind of record ChemDraft writes under, or as a list of, atom or bond ids, by its key, with the shape of its value
 * as the writer writes it. How a label and a bond are drawn (layout-engine `NativeAtomLabelStyleMapKeys` and the bond style
 * maps, read as text, numbers and flags) and which indicators they show live in `style`; what an opened file said about a
 * part (cdx-compat `importFragment`: its source ids, stereo, unknown bond orders, attachments of groups) and the stereo,
 * queries and reaction roles other readers name (layout-engine's indicators) in `compatibility.unknown`.
 */
export const PART_RECORD_KINDS: ReadonlyMap<string, PartRecordKind> = new Map([
  ...kinds("style", "atom", "map", mapOf(text), ["atomLabelColors", "atomLabelFontFamilies", "atomLabelFontStyles",
    "atomLabelBackgroundColors", "atomLabelAlignments", "atomLabelPlacements"]),
  ...kinds("style", "atom", "map", mapOf(finite), ["atomLabelFontSizes", "atomLabelFontWeights", "atomLabelPaddings", "atomLabelBondClearances"]),
  ...kinds("style", "atom", "map", mapOf(flag), ["atomLabelShowTerminalCarbonsByAtomId", "atomLabelHideImplicitHydrogensByAtomId",
    "atomIndicatorShowAtomNumbersByAtomId", "atomIndicatorShowQueryByAtomId", "atomIndicatorShowStereochemistryByAtomId",
    "atomIndicatorShowEnhancedStereochemistryByAtomId"]),
  ...kinds("style", "bond", "map", mapOf(text), ["bondColors", "bondLineCaps", "bondSpacingModes"]),
  ...kinds("style", "bond", "map", mapOf(finite), ["bondLengths", "bondStrokeWidths", "bondBoldWidths", "bondMultipleBondGaps",
    "bondDoubleBondInsets", "bondMarginWidths", "bondHashSpacings", "bondOverlapClearances", "bondSpacingPercents"]),
  ...kinds("style", "bond", "map", mapOf(flag), ["bondIndicatorShowQueryByBondId", "bondIndicatorShowReactionByBondId",
    "bondIndicatorShowStereochemistryByBondId"]),
  ...kinds("unknown", "atom", "map", mapOf(text), ["cdxmlAtomIdsByAtomId"]),
  // The importer writes { assignment, cdxmlAtomId, geometry? }; the other two names are read as text or as a record with an assignment.
  ...kinds("unknown", "atom", "map", mapOf(fields({ assignment: oneOf("R", "S"), cdxmlAtomId: text }, { geometry: text })),
    ["cdxmlAtomStereochemistryByAtomId"]),
  ...kinds("unknown", "atom", "map", mapOf(either(text, fields({ assignment: text }, { cdxmlAtomId: text, geometry: text }))),
    ["atomStereochemistryByAtomId", "stereochemistryByAtomId"]),
  ...kinds("unknown", "atom", "map", mapOf(text), ["enhancedStereoByAtomId", "atomEnhancedStereoByAtomId",
    "cdxmlEnhancedStereoByAtomId", "atomQueriesById", "queryAtomsById", "cdxmlAtomQueriesById"]),
  ...kinds("unknown", "bond", "map", mapOf(text), ["cdxmlBondIdsByBondId", "cdxmlUnknownBondOrdersByBondId",
    "bondQueriesById", "queryBondsById", "cdxmlBondQueriesById", "reactionBondsById", "rxnBondsById", "bondReactionRolesById"]),
  ...kinds("unknown", "bond", "map", mapOf(fields({ fromAtomId: text, toAtomId: text }, { BeginAttach: text, EndAttach: text })),
    ["cdxmlAbbreviationAttachmentsByBondId"]),
  ...kinds("unknown", "atom", "list", listOf(text), ["atomQueryIds", "queryAtomIds", "cdxmlAtomQueryIds",
    "cdxmlStatedHandMarkedAtomIds"]),
  ...kinds("unknown", "bond", "list", listOf(text), ["bondQueryIds", "queryBondIds", "cdxmlBondQueryIds",
    "reactionBondIds", "rxnBondIds", "cdxmlReactionBondIds"])
]);

/** The source records of an opened file's groups (`{ atomIds, source, ... }` each), and the bond each source id named. */
export const GROUP_SOURCES_KEY = "cdxmlAbbreviations", GROUP_SOURCE_BONDS_KEY = "cdxmlAbbreviationBonds";
/** The flat drawing of a tilted picture (`flatDrawing.ts` `flatDrawingKey`). */
export const FLAT_DRAWING_KEY = "flatDrawing";

/** The farthest coordinate a flat drawing holds (`flatDrawing.ts` `COORDINATE_LIMIT`). */
const FLAT_LIMIT = 100_000;
const flatPlace: Shape = value => Array.isArray(value) && value.length === 2
  && value.every(coordinate => finite(coordinate) && Math.abs(coordinate as number) <= FLAT_LIMIT);
/** The whole flat drawing as `flatDrawing.ts` writes it (`FlatDrawing`). */
const isFlatDrawing: Shape = fields({ v: value => value === 1, atoms: mapOf(flatPlace), graph: text, seen: text },
  { joined: listOf(mapOf(flatPlace)) });

/** An id-qualified stereo entry of `chemistry.stereochemistry`, as an opened file writes it: "<atom id>:R" or ":S". */
export function stereoEntryAtomId(entry: unknown): string | undefined {
  if (typeof entry !== "string") return undefined;
  const split = entry.lastIndexOf(":");
  return split > 0 && (entry.slice(split + 1) === "R" || entry.slice(split + 1) === "S") ? entry.slice(0, split) : undefined;
}

/**
 * Stands in a group's list for the atoms it lost, so the writer goes on warning that the group is lost. In a molecule
 * that has an atom of this id, underscores are added until no atom has it (`goneMarker`): a living member is never taken
 * for the marker. Also what a source bond key of a bond that is gone is written as.
 */
const GONE = "gone";

function goneMarker(atoms: ReadonlySet<string>): string {
  let marker = GONE;
  while (atoms.has(marker)) marker += "_";
  return marker;
}

/** A record that was retired. */
export interface RetiredPartRecord {
  /** Where it was kept: a key of `compatibility.unknown` or `style`, or "superatoms", "rGroups", "labelBondSide",
   * "labelEnds", "chemistry.stereochemistry". */
  record: string;
  /** What it was kept under or named: an atom, a bond, or a group (by its label). */
  kind: "atom" | "bond" | "group";
  part: string;
  /** The molecule it was removed from; set by the patch engine (`ApplyPatchOptions.retired`). */
  moleculeId?: string;
  /**
   * Only for a hidden structure that was not recognized as empty: the chemistry found in it, or that it could not be
   * read. Absent for every record that goes without a word.
   */
  chemistry?: string;
}

export interface PartRecordCleaning {
  /**
   * Says whether a group's hidden structure is certainly ChemDraft's own empty output (`OwnEmptyStructure`), so that it
   * goes without a warning. Absent: nothing is certainly empty, and every structure with text goes with one.
   */
  isOwnEmptyStructure?: OwnEmptyStructure;
  /** Collects every record retired. */
  retired?: RetiredPartRecord[];
  /**
   * Collects how each array of id-less records the cleaning rewrote was rewritten (the ends of a label, the anchors of a
   * group or an R-group, the groups, the R-groups), keyed by the array as it was, so a caller can move what it keeps for
   * their elements (`remapNativeExtension`) instead of losing it. Only the end of a batch of patches collects these:
   * a call with `edits` and no `batch` is a batch that removed nothing, and retires nothing.
   */
  edits?: Map<readonly unknown[], NativeArrayEdit>;
  /**
   * At the end of a batch: the molecule before the batch (as the batch added it, for a molecule it added), and the atoms
   * and bonds a patch of the batch removed. Only records naming one of these go. A record from before the batch goes even
   * when a later patch gave the number out again; a record the batch wrote for that number stays, in whatever order its
   * patches came. A record that named the number before the batch, when the molecule had no such part, was already stale
   * and stays.
   */
  batch?: { before: MoleculeObject | undefined; removedAtoms: ReadonlySet<string>; removedBonds: ReadonlySet<string> };
}

/**
 * The molecule without the records of kinds ChemDraft writes that name an atom or bond it does not have (with `batch`:
 * that the batch removed). Returns the same molecule when there is nothing to retire. Linear in the size of the molecule
 * and its records.
 */
export function withoutDeletedPartRecords(molecule: MoleculeObject, cleaning: PartRecordCleaning = {}): MoleculeObject {
  // The end of a batch that removed nothing: whatever is stale was stale before it.
  if (cleaning.edits && !cleaning.batch) return molecule;
  return keepingRecords(molecule, cleaning);
}

type Holder = Record<string, unknown>;
type Group = MoleculeObject["superatoms"][number];
type RGroup = MoleculeObject["rGroups"][number];
type Anchor = Group["attachmentPoints"][number];

/** A source record of an opened file's group, as cdx-compat writes it and reads it back (`abbreviationRecords`). */
export interface GroupSourceRecord extends Record<string, unknown> { atomIds: string[]; expanded: boolean }

const isSourceNode: Shape = value => isNativeRecord(value) && value.name === "n" && isNativeRecord(value.attrs) && Array.isArray(value.kids);
const isOrderedNode: Shape = value => isNativeRecord(value) && value.name === "n" && isNativeRecord(value.attributes) && Array.isArray(value.children);

/**
 * Whether a record of `cdxmlAbbreviations` is one cdx-compat writes: the atoms of the group as a list of text, whether it
 * was opened, its source node in the codec's tree and optionally in the parser's (which the writer prefers), and its
 * place in the molecule's list of groups when it has one. A record that merely has a list of atom ids is not.
 */
export function isGroupSourceRecord(record: unknown): record is GroupSourceRecord {
  return isNativeRecord(record) && listOf(text)(record.atomIds) && typeof record.expanded === "boolean" && isSourceNode(record.source)
    && (record.sourceNode === undefined || isOrderedNode(record.sourceNode))
    && (record.superatomIndex === undefined || (typeof record.superatomIndex === "number" && Number.isInteger(record.superatomIndex)));
}

/** `read`, asked at most once. */
const once = (read: () => boolean): (() => boolean) => {
  let answer: boolean | undefined;
  return () => answer ??= read();
};

/** Where each element of a list stands after the ones not kept are taken out of it: its new index, or undefined. */
const positions = (kept: readonly boolean[]): (number | undefined)[] => {
  let next = 0;
  return kept.map(keep => keep ? next++ : undefined);
};

function keepingRecords(molecule: MoleculeObject, cleaning: PartRecordCleaning): MoleculeObject {
  const atoms = new Set((molecule.atoms ?? []).map(({ id }) => id)), bonds = new Set((molecule.bonds ?? []).map(({ id }) => id));
  const batch = cleaning.batch;
  // Counted always; described only for a caller that collects them, and for the warning of an edit.
  let retired = 0;
  const retire = (record: string, kind: RetiredPartRecord["kind"], part: string) => {
    retired += 1;
    cleaning.retired?.push({ record, kind, part });
  };
  /**
   * A group's hidden structure that goes: silently only when there is no text, or the caller's `isOwnEmptyStructure` says it
   * is exactly what the writer produces for the group's label. `names` says what a structure that is not is known to state.
   */
  const retireStructure = (record: string, kind: RetiredPartRecord["kind"], part: string, label: string | undefined, structure: unknown,
    format: string | undefined, names: () => string | undefined, within?: string) => {
    retired += 1;
    const entry: RetiredPartRecord = { record, kind, part };
    if (structure !== undefined && structure !== "" && !isOwnEmpty(label, structure, format, within)) {
      entry.chemistry = names() ?? (cleaning.isOwnEmptyStructure ? UNREAD : UNCHECKED);
    }
    cleaning.retired?.push(entry);
  };
  const isOwnEmpty = (label: string | undefined, structure: unknown, format: string | undefined, within?: string): boolean => {
    try {
      return cleaning.isOwnEmptyStructure?.({ label, ...(within === undefined ? {} : { within }) }, structure, format) === true;
    } catch {
      return false;
    }
  };
  const before = inherited(batch, atoms, bonds);
  /**
   * Whether a record of part `id` stays. Outside a batch: the part is there. In a batch, everything stays but a record
   * of a part the batch removed, unless it is the batch's own record of a new part given that number, or it was stale
   * before the batch (`old` tells whether the molecule before had the same record, and is asked only when it matters).
   */
  const holds = (id: string, old: () => boolean, live: ReadonlySet<string>, removed: ReadonlySet<string> | undefined,
    had: (id: string) => boolean, again: (id: string) => boolean): boolean => {
    if (!removed) return live.has(id);
    if (!removed.has(id) || (!had(id) && old())) return true;
    return live.has(id) && !(again(id) && old());
  };
  const holdsAtom = (id: string, old: () => boolean) => holds(id, old, atoms, batch?.removedAtoms, before.hadAtom, before.atomAgain);
  const holdsBond = (id: string, old: () => boolean) => holds(id, old, bonds, batch?.removedBonds, before.hadBond, before.bondAgain);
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
  const keptAnchors = (anchors: Anchor[], old: () => boolean, record: string, label: string): Anchor[] => {
    let changed = false;
    const stays: boolean[] = [];
    const kept = anchors.flatMap(anchor => {
      const next = keptAnchor(anchor, old);
      stays.push(next !== undefined);
      if (next === anchor) return [anchor];
      changed = true;
      const dead = next === undefined;
      const id = dead ? (anchor.kind === "atom" ? anchor.atomId : anchor.bondId) : (anchor.kind === "atom" ? anchor.bondId : anchor.atomId);
      const kind = (anchor.kind === "atom") === dead ? "atom" : "bond";
      retire(record, kind, id ?? label);
      return next ? [next] : [];
    });
    if (!changed) return anchors;
    // Each anchor comes out once, as itself or without its dead id, or not at all: a position for each.
    cleaning.edits?.set(anchors, { after: kept, to: positions(stays) });
    return kept;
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
      if (kept.some((end, index) => end !== ends[index])) {
        next = { ...next, labelEnds: kept as typeof ends };
        // Every end stays, in its place: a field a newer version kept for one of them is still its own.
        cleaning.edits?.set(ends, { after: next.labelEnds!, to: ends.map((_, index) => index) });
      }
    }
    if (next !== atom) atomsChanged = true;
    return next;
  });

  const records = molecule.compatibility?.unknown[GROUP_SOURCES_KEY];

  // A group that lost some of its atoms keeps its label and the atoms it has left, for the warning on export, and its
  // hidden structure, which describes the lost atoms too, goes; one that lost all of them goes. Its anchors follow the
  // anchor rule.
  let groupsChanged = false;
  const marker = goneMarker(atoms);
  const groups = (molecule.superatoms ?? []).map(group => {
    const atomIds = group.atomIds, points = group.attachmentPoints ?? [];
    const old = once(() => before.group(group));
    const attachmentPoints = keptAnchors(points, old, "superatoms", group.label);
    // An entry that is no living atom is an atom lost now, unless it marks one lost before.
    const lost = atomIds?.some(id => !holdsAtom(id, old) && (atoms.has(id) || (id !== GONE && id !== marker)));
    if (!atomIds || !lost) {
      if (attachmentPoints === points) return group;
      groupsChanged = true;
      return { ...group, attachmentPoints };
    }
    groupsChanged = true;
    retireStructure("superatoms", "group", group.label, group.label, group.expandedStructure, group.expandedStructureFormat,
      () => storedStructureNames(group.expandedStructure));
    const { expandedStructure: _structure, expandedStructureFormat: _format, ...rest } = group;
    const left = atomIds.filter(id => atoms.has(id) && holdsAtom(id, old));
    return left.length ? { ...rest, atomIds: [...left, marker], attachmentPoints } : undefined;
  });
  const keptGroups = groupsChanged ? groups.filter((group): group is Group => group !== undefined) : undefined;
  if (keptGroups) cleaning.edits?.set(molecule.superatoms, { after: keptGroups, to: positions(groups.map(group => group !== undefined)) });

  // An R-group that loses its last anchor goes.
  let rGroupsChanged = false;
  const rGroupsBefore = molecule.rGroups ?? [], rGroupsKept: boolean[] = [];
  const rGroups = rGroupsBefore.flatMap((group): RGroup[] => {
    const points = group.attachmentPoints ?? [];
    const attachmentPoints = keptAnchors(points, once(() => before.rGroup(group)), "rGroups", group.label);
    if (attachmentPoints === points) { rGroupsKept.push(true); return [group]; }
    rGroupsChanged = true;
    rGroupsKept.push(attachmentPoints.length > 0);
    return attachmentPoints.length ? [{ ...group, attachmentPoints }] : [];
  });
  if (rGroupsChanged) cleaning.edits?.set(rGroupsBefore, { after: rGroups, to: positions(rGroupsKept) });

  // Stereo entries an opened file wrote with an atom's id ("atom_001:R"); any other entry describes the whole molecule.
  let stereoChanged = false;
  const stereo = molecule.chemistry?.stereochemistry;
  const nextStereo = Array.isArray(stereo) ? stereo.filter(entry => {
    const id = stereoEntryAtomId(entry);
    if (id === undefined || holdsAtom(id, once(() => before.stereoEntry(entry)))) return true;
    stereoChanged = true;
    retire("chemistry.stereochemistry", "atom", id);
    return false;
  }) : stereo;

  const unknown: Holder = { ...molecule.compatibility?.unknown }, style: Holder = { ...molecule.style };
  const changedHolders = new Set<Holder>();
  if (Array.isArray(records) && records.length) {
    // A source node names its group by the group's place in the list: how many groups are kept before each place.
    let kept = 0;
    const keptBefore = groups.map(group => group === undefined ? kept : kept++);
    const removedGroups = groups.some(group => group === undefined);
    let changed = removedGroups;
    const next = records.flatMap((record: unknown) => {
      // A record of another shape than cdx-compat writes is read by nothing here, and is kept as it is.
      if (!isGroupSourceRecord(record)) return [record];
      const old = once(() => before.record(record));
      if (!record.atomIds.every(id => holdsAtom(id, old))) {
        const label = sourceLabel(record);
        changed = true;
        // The whole record is offered: a field, a run of text or a node beyond what the writer produces makes it not the writer's.
        const first = record.atomIds[0];
        const within = first === undefined || record.expanded ? undefined
          : (molecule.superatoms ?? []).find(group => group.atomIds?.includes(first))?.label;
        retireStructure(GROUP_SOURCES_KEY, label ? "group" : "atom", label ?? String(record.atomIds[0]), label,
          record, CDXML_SOURCE_FORMAT, () => storedSourceNames(record), within);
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

  // The bond each source id of an opened group named, as "id atom atom" (`cdxmlBondKey`). One whose bond is gone is
  // "gone", as the writer reads a bond end that is gone. Ids may hold spaces ("link 1"), so a key cannot be taken apart:
  // it goes only when no bond the molecule has can be the one it names, that is when no living bond's id begins it.
  const sourceBonds = unknown[GROUP_SOURCE_BONDS_KEY];
  if (isNativeRecord(sourceBonds) && mapOf(text)(sourceBonds)) {
    const living = livingBondIds(molecule.bonds ?? []);
    const removedBonds = batch && livingBondIds([...batch.removedBonds].map(id => ({ id })));
    let changed = false;
    const next = Object.fromEntries(Object.entries(sourceBonds).map(([id, key]) => {
      if (key === "" || key === GONE) return [id, key];
      const named = living.beginning(key as string);
      // Within a batch, only the key of a bond the batch removed goes; and a bond removed and given out again whose
      // record is the old one's is not the bond it names.
      if (named.length && !(named.every(bondId => before.bondAgain(bondId)) && before.mapEntry("unknown", GROUP_SOURCE_BONDS_KEY, id, key))) return [id, key];
      if (!named.length && removedBonds && !removedBonds.beginning(key as string).length) return [id, key];
      changed = true;
      retire(GROUP_SOURCE_BONDS_KEY, "bond", (key as string).split(" ")[0]!);
      return [id, GONE];
    }));
    if (changed) { unknown[GROUP_SOURCE_BONDS_KEY] = next; changedHolders.add(unknown); }
  }

  for (const [holder, name] of [[unknown, "unknown"], [style, "style"]] as const) {
    for (const key of Object.keys(holder)) {
      const kind = PART_RECORD_KINDS.get(key), value = holder[key];
      // Only the whole value as ChemDraft writes it is read; any other is left as it is.
      if (!kind || kind.holder !== name || !kind.accepts(value)) continue;
      const stays = kind.part === "atom" ? holdsAtom : holdsBond;
      if (kind.shape === "list") {
        const list = value as string[];
        const left = list.filter(id => stays(id, once(() => before.listEntry(name, key, id)))
          || (retire(key, kind.part, id), false));
        if (left.length === list.length) continue;
        if (left.length) holder[key] = left; else delete holder[key];
        changedHolders.add(holder);
        continue;
      }
      const entries = Object.entries(value as Record<string, unknown>);
      const left = entries.filter(([id, entry]) => stays(id, once(() => before.mapEntry(name, key, id, entry)))
        || (retire(key, kind.part, id), false));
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
  // Only an edit warns: a molecule built from the parts of another (a copy) lost nothing the user had.
  return {
    ...molecule,
    ...(atomsChanged ? { atoms: nextAtoms } : {}),
    ...(keptGroups ? { superatoms: keptGroups } : {}),
    ...(rGroupsChanged ? { rGroups } : {}),
    ...(stereoChanged ? { chemistry: { ...molecule.chemistry!, stereochemistry: nextStereo as string[] } } : {}),
    ...(changedHolders.has(style) ? { style: style as MoleculeObject["style"] } : {}),
    ...(changedHolders.has(unknown) ? { compatibility: { ...molecule.compatibility, unknown, warnings: molecule.compatibility?.warnings ?? [] } } : {})
  };
}

/**
 * The ids of a molecule's bonds, to tell which of them a source bond key can name. A key is "<bond id> <atom id> <atom
 * id>" (cdx-compat `cdxmlBondKey`) and any of the three may hold a space, so a key cannot be taken apart. The living bonds
 * a key can name are those whose id begins it as a whole word: this includes the bond whose whole key it is, and any
 * living bond with other ends. Asked without reading the key apart: only the lengths of the living ids are tried as places
 * to cut, each once.
 */
function livingBondIds(bonds: readonly { id: string }[]) {
  const ids = new Set(bonds.map(({ id }) => id)), lengths = [...new Set([...ids].map(id => id.length))];
  return {
    /** The ids of the living bonds that begin `key` as a whole word. */
    beginning: (key: string): string[] => {
      const named: string[] = [];
      for (const length of lengths) {
        if (length > key.length || (length < key.length && key[length] !== " ")) continue;
        const id = key.slice(0, length);
        if (ids.has(id)) named.push(id);
      }
      return named;
    }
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
  const before = batch?.before;
  let atomIds: Set<string> | undefined, bondIds: Set<string> | undefined;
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
    /** Whether the molecule before the batch had this atom, or bond; read once, and only for a part the batch removed. */
    hadAtom: (id: string) => (atomIds ??= new Set(before?.atoms.map(atom => atom.id))).has(id),
    hadBond: (id: string) => (bondIds ??= new Set(before?.bonds.map(bond => bond.id))).has(id),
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
     * again; undefined when there are none. Only records wholly of the shape `flatDrawing.ts` writes are read. The positions
     * before the batch are indexed once (atom, then place), however many maps of joined drawings there are.
     */
    flatPositionsAgain: (record: unknown): Record<string, unknown> | undefined => {
      if (!atomsAgain.size || !isNativeRecord(record) || !isFlatDrawing(record)) return undefined;
      const old = before?.compatibility?.unknown[FLAT_DRAWING_KEY];
      if (!isNativeRecord(old) || !isFlatDrawing(old)) return undefined;
      const oldPlaces = new Map<string, Set<string>>();
      for (const places of [old.atoms, ...((old.joined ?? []) as unknown[])]) {
        for (const [id, place] of Object.entries(places as Record<string, unknown>)) {
          if (!atomsAgain.has(id)) continue;
          let seen = oldPlaces.get(id);
          if (!seen) oldPlaces.set(id, seen = new Set());
          seen.add(canonicalJson(place));
        }
      }
      let changed = false;
      const keep = (places: unknown) => {
        let dropped = false;
        const left = Object.entries(places as Record<string, unknown>).filter(([id, place]) => !(atomsAgain.has(id) && oldPlaces.get(id)?.has(canonicalJson(place))) || !(dropped = true));
        if (!dropped) return places;
        changed = true;
        return Object.fromEntries(left);
      };
      const next = { ...record, atoms: keep(record.atoms), ...(Array.isArray(record.joined) ? { joined: record.joined.map(keep) } : {}) };
      return changed ? next : undefined;
    }
  };
}

/** How many named things a warning lists before it says how many more there are. */
const NAMED = 12;

/** The first `NAMED` of a list, and how many more there are. */
const listed = (named: readonly string[]) =>
  `${named.slice(0, NAMED).join("; ")}${named.length > NAMED ? `, and ${named.length - NAMED} more` : ""}`;

/**
 * What a molecule's warning says of the hidden structures an edit removed that were not recognized as empty (the entries
 * of `retired` with `chemistry`); undefined when there is none. A group and the source node kept for it are named once,
 * with what is known of either. No atom id is written: a text that names one would reserve its number.
 */
export function retiredChemistryMessage(moleculeId: string, retired: readonly RetiredPartRecord[]): string | undefined {
  const stored = new Map<string, { found: Set<string>; unread: string }>();
  for (const { kind, part, chemistry } of retired) {
    if (!chemistry) continue;
    const name = kind === "group" ? `group "${part}"` : "a group with no label";
    const entry = stored.get(name) ?? { found: new Set<string>(), unread: UNCHECKED };
    if (chemistry === UNREAD) entry.unread = UNREAD;
    else if (chemistry !== UNCHECKED) for (const one of chemistry.split(", ")) entry.found.add(one);
    stored.set(name, entry);
  }
  const named = [...stored].map(([name, { found, unread }]) => `${name} (${found.size ? `it held ${[...found].join(", ")}` : unread})`);
  return named.length ? `Molecule ${moleculeId}: the structure stored for a group was removed, because an edit deleted or ` +
    `replaced atoms of it: ${listed(named)}.` : undefined;
}
