import { chemicalMolecule, isDativeBond } from "./bondGraph";
import { conformerGraphSignature } from "./conformerSignature";
import { moleculeBeforeTilt } from "./flatDrawing";
import { atomicNumberForElementSymbol } from "./elements";
import { readsAsTypedGroupLabel } from "./hydrogenHints";
import { applyPatch, type ApplyPatchOptions } from "./patches";
import type { ChemDraftDocument, MoleculeAtom, MoleculeBond, MoleculeObject } from "./schemas";

// ---------------------------------------------------------------------------
// The 3D Workshop's saved model: a 3D shape of a molecule that stays on the page.
//
// It lives in the molecule's open record `compatibility.unknown` under a namespaced, versioned key,
// never in a schema field, so every released ChemDraft opens the file without a notice, shows the
// 2D drawing and writes the record back unchanged. Nothing rewrites or clears it when the drawing
// changes: reading compares the signature it was made from with the drawing's signature now, so
// undoing an edit makes it current again. Reading never throws and never trusts the stored data.
// This module only stores the model; making the shape (and checking its stereochemistry against
// the drawing before it is stored) and drawing it belong to other code.
// ---------------------------------------------------------------------------

export const MODEL3D_KEY = "chemdraft.model3d.v1";

/** Upper limits checked before any loop over stored data, so a damaged or hostile file stays cheap. */
export const MODEL3D_MAX_ATOMS = 20_000;
export const MODEL3D_MAX_BONDS = 40_000;
const MAX_SIGNATURE_LENGTH = 8_000_000;
const MAX_TEXT_LENGTH = 200;

export const model3dBondOrders = ["single", "double", "triple", "aromatic", "hydrogen", "dative", "ionic"] as const;
export const model3dShows = ["2d", "3d", "both"] as const;
export const model3dStyles = ["ball-stick", "stick", "wireframe", "space-filling"] as const;
export const model3dLooks = ["flat", "glossy"] as const;
export const model3dHydrogenModes = ["all", "polar", "none"] as const;
export const model3dAtomLabelModes = ["none", "heteroatoms", "all"] as const;
export const model3dBackgrounds = ["none", "card"] as const;
const model3dChargeHalos = ["on", "off"] as const;

export type Model3dBondOrder = typeof model3dBondOrders[number];
export type Model3dShow = typeof model3dShows[number];

/** An atom of the drawing (`id`), or one the drawing has no atom of its own for (`parent`): an
 *  added hydrogen, or a heavy atom a group label such as OMe stands for. */
export type Model3dAtom =
  | { element: string; formalCharge?: number; id: string; parent?: never }
  | { element: string; formalCharge?: number; parent: number; id?: never };

export type Model3dBond = [from: number, to: number, order: Model3dBondOrder];

export interface Model3dSettings {
  style: typeof model3dStyles[number];
  look: typeof model3dLooks[number];
  hydrogens: typeof model3dHydrogenModes[number];
  atomLabels: typeof model3dAtomLabelModes[number];
  /** 0 to 1. */
  depthFade: number;
  /** 0 to 1. */
  perspective: number;
  background: typeof model3dBackgrounds[number];
  /** The halo behind a charged atom's ball. Missing means `on`: a model stored before this setting has its halo. */
  chargeHalo?: typeof model3dChargeHalos[number];
}

export interface Model3dQuaternion { w: number; x: number; y: number; z: number }

/**
 * Where and how the model sits on the page, as it was when stored. A drawing turned, flipped or
 * scaled since is found by `model3dDrawingTurn` from `drawnAt`, so no command has to rewrite this.
 */
export interface Model3dView {
  /** Model to view, applied to `coords3d`; any length but zero (readers normalize it). */
  rotation: Model3dQuaternion;
  /** Page units per ångström; positive. */
  unitsPerAngstrom: number;
  /** Page units from the middle of the drawing (`model3dDrawingCenter`) to the middle of the model. */
  offset: { x: number; y: number };
  /** Flat [x, y, ...]: where each record atom with an `id` stood in `moleculeBeforeTilt`, in record
   *  order, in page units (y down) from the middle of the drawing; 2 decimals. */
  drawnAt: number[];
}

export interface Model3dEngine { name: string; version?: string; forceField?: string }

export interface Model3dRecordV1 {
  kind: typeof MODEL3D_KEY;
  /** `model3dGraphSignature(molecule)` when the shape was made: what it was made from. */
  graphSignature: string;
  atoms: Model3dAtom[];
  bonds: Model3dBond[];
  /** Flat [x, y, z, ...] in ångströms, right-handed, y up, z toward the viewer (as Spin 3D); 4 decimals. */
  coords3d: number[];
  show: Model3dShow;
  settings: Model3dSettings;
  view: Model3dView;
  engine?: Model3dEngine;
  /** ISO 8601. */
  updatedAt: string;
  /** Keys a later version adds are kept as they are. */
  [extra: string]: unknown;
}

export const defaultModel3dSettings: Readonly<Model3dSettings> = Object.freeze({
  style: "ball-stick", look: "glossy", hydrogens: "polar", atomLabels: "heteroatoms",
  depthFade: 0.3, perspective: 0.2, background: "none"
});

/** `T` read-only all the way down. */
export type Model3dReadonly<T> = T extends object ? { readonly [K in keyof T]: Model3dReadonly<T[K]> } : T;

export type Model3dReadResult =
  | { status: "none" }
  | { status: "unreadable"; reason: string }
  | { status: "outdated"; model: Model3dReadonly<Model3dRecordV1>; reason: string }
  | { status: "current"; model: Model3dReadonly<Model3dRecordV1> };

// ── Signature ───────────────────────────────────────────────────────────────

/** JSON cannot hold a raw line break, so the last one of a signature starts the model's own part. */
const SIGNATURE_PART = "|model3d:\n";
/** Ends the signature of a record whose atom ids were renamed. A drawing's signature ends with `]`,
 *  so none matches, even one that later has the old ids again. */
const RENAMED_MARK = "|renamed";

/**
 * What a model was made from: `conformerGraphSignature` of `moleculeBeforeTilt` (atoms, labels, charges, bonds,
 * orders, wedges, "either" marks and double-bond sides; never hydrogen bonds), then, as JSON so no id or
 * label can pass for another structure: atoms with what a label stands for, radicals and stated
 * hydrogens; bonds with dative and wavy; groups; and whether each closed CDXML group is mirrored.
 * Isotopes, colors, fonts, meaningless bond styles and positions (beyond the stereo checks) are
 * left out.
 */
export function model3dGraphSignature(drawn: MoleculeObject): string {
  const molecule = moleculeBeforeTilt(drawn);
  const chemical = chemicalMolecule(molecule);
  const atoms = chemical.atoms.map(atom => [atom.id, atom.element, atom.formalCharge, atom.labelAsGroup === true,
    atom.schemeAbbreviation ?? null, atom.labelLiteral === true, atom.hydrogenCount ?? null, atom.markRadicals ?? 0,
    atom.labelBondSide ? [atom.labelBondSide.side, atom.labelBondSide.atomId] : null]);
  const bonds = chemical.bonds.map(bond => [bond.id, bond.fromAtomId, bond.toAtomId, bond.order, isDativeBond(bond),
    bond.display?.bondStyle === "wavy"]);
  // An attachment's object is the molecule itself (a copy has another id), and its point is a position.
  const groups = (chemical.superatoms ?? []).map(group => [group.label, group.atomIds ?? null,
    group.expandedStructureFormat ?? null, group.expandedStructure ?? null,
    (group.attachmentPoints ?? []).map(anchor => [anchor.kind, anchor.atomId ?? null, anchor.bondId ?? null])]);
  return `${conformerGraphSignature(molecule)}${SIGNATURE_PART}${JSON.stringify([atoms, bonds, groups, closedGroups(molecule)])}`;
}

/** A flip mirrors what a closed CDXML group hides; only its import record says so (`mirrored`). */
function closedGroups(molecule: MoleculeObject): unknown[] {
  const records = molecule.compatibility?.unknown?.cdxmlAbbreviations;
  if (!Array.isArray(records)) return [];
  type Stored = { expanded?: unknown; mirrored?: unknown; superatomIndex?: unknown; atomIds?: unknown; source?: { kids?: unknown } };
  return (records as (Stored | null)[]).flatMap(record => {
    const kids = record?.source?.kids;
    if (record?.expanded !== false || !Array.isArray(kids) || !kids.some(kid => (kid as { name?: unknown } | null)?.name === "fragment")) return [];
    return [[record.mirrored === true, record.superatomIndex ?? null, record.atomIds ?? null]];
  });
}

/** The middle the view is measured from: the mean atom position in `moleculeBeforeTilt`, which a tilt
 *  leaves alone and a move, turn, flip or scale carries with the drawing. */
export function model3dDrawingCenter(drawn: MoleculeObject): { x: number; y: number } {
  const molecule = moleculeBeforeTilt(drawn);
  if (molecule.atoms.length === 0) return { x: 0, y: 0 };
  let x = 0, y = 0;
  for (const atom of molecule.atoms) { x += atom.x; y += atom.y; }
  return { x: x / molecule.atoms.length, y: y / molecule.atoms.length };
}

// ── How the drawing has turned ──────────────────────────────────────────────

/** `drawnAt` is rounded to 0.01, so positions this close have not moved. */
const DRAWN_AT_NOISE = 0.011;

export interface Model3dDrawingTurn {
  /** Unit quaternion in the view frame (y up, z toward the viewer): the model is shown with
   *  `rotation` times `view.rotation`, so `view.rotation` acts first. */
  rotation: Model3dQuaternion;
  /** Positive factor on `view.unitsPerAngstrom` and `view.offset`. */
  scale: number;
}

/**
 * How the drawing has been turned, flipped and scaled since `model` was stored: the least-squares
 * fit of the stored positions to the atoms of the same ids now. A turn is about the viewing axis; a
 * flip, taken only when it clearly fits better, is a half turn about an axis in the page (the
 * drawing seen from behind). No turn and factor 1 when nothing moved or there is nothing to fit.
 */
export function model3dDrawingTurn(model: Model3dReadonly<Pick<Model3dRecordV1, "atoms" | "view">>,
  shown: MoleculeObject): Model3dDrawingTurn {
  const molecule = moleculeBeforeTilt(shown);
  const none = { rotation: { w: 1, x: 0, y: 0, z: 0 }, scale: 1 };
  const drawn = new Map(molecule.atoms.map(atom => [atom.id, atom]));
  // [x then, y then, x now, y now], y turned up as in the model frame.
  const pairs: [number, number, number, number][] = [];
  let slot = 0;
  for (const atom of model.atoms) {
    if (atom.id === undefined) continue;
    const now = drawn.get(atom.id);
    if (now) pairs.push([model.view.drawnAt[slot]!, -model.view.drawnAt[slot + 1]!, now.x, -now.y]);
    slot += 2;
  }
  const mean = [0, 0, 0, 0];
  for (const pair of pairs) pair.forEach((value, index) => { mean[index]! += value / pairs.length; });
  let moved = 0, before = 0, after = 0, cos = 0, sin = 0, mirrorCos = 0, mirrorSin = 0;
  for (const pair of pairs) {
    const [px, py, qx, qy] = pair.map((value, index) => value - mean[index]!) as typeof pair;
    moved = Math.max(moved, Math.abs(qx - px), Math.abs(qy - py));
    before += px * px + py * py;
    after += qx * qx + qy * qy;
    cos += px * qx + py * qy;
    sin += px * qy - py * qx;
    mirrorCos += px * qx - py * qy;
    mirrorSin += px * qy + py * qx;
  }
  if (!(moved > DRAWN_AT_NOISE && before > 1e-4 && after > 1e-4)) return none;
  const turned = Math.hypot(cos, sin), mirrored = Math.hypot(mirrorCos, mirrorSin);
  // Each fit's squared misfit is `after - norm² / before`; a drawing near a line fits both alike.
  const flip = (mirrored ** 2 - turned ** 2) / before > 1e-4 * after;
  const norm = flip ? mirrored : turned;
  const scale = norm / before;
  if (!(norm > 1e-6 * Math.sqrt(before * after) && Number.isFinite(scale))) return none;
  const half = (flip ? Math.atan2(mirrorSin, mirrorCos) : Math.atan2(sin, cos)) / 2;
  return {
    rotation: flip ? { w: 0, x: Math.cos(half), y: Math.sin(half), z: 0 } : { w: Math.cos(half), x: 0, y: 0, z: Math.sin(half) },
    scale
  };
}

// ── Validation ──────────────────────────────────────────────────────────────

type Check<T> = { ok: true; value: T } | { ok: false; reason: string };
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isText = (value: unknown, max = MAX_TEXT_LENGTH): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;
const oneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (values as readonly string[]).includes(value);
const unitInterval = (value: unknown): value is number => isFiniteNumber(value) && value >= 0 && value <= 1;

const clip = (text: string) => text.length > 80 ? `${text.slice(0, 80)}…` : text;

/** A stored value for a reason text: at most 80 characters of it, whatever it is. */
function quoted(value: unknown): string {
  try {
    return typeof value === "string" ? JSON.stringify(clip(value)) : clip(String(JSON.stringify(value)));
  } catch {
    return typeof value;
  }
}

/** A real calendar date and a time, as ISO 8601 writes them. */
function isIsoDateTime(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64) return false;
  const parts = /^(\d{4})-(\d\d)-(\d\d)T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d(:?\d\d)?)?$/.exec(value);
  if (!parts || !Number.isFinite(Date.parse(value))) return false;
  const day = Number(parts[3]);
  return new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, day)).getUTCDate() === day;
}

function checkSettings(raw: unknown): Check<Model3dSettings> {
  if (!isRecord(raw)) return fail("settings are missing");
  // An unknown style or look is refused, never guessed at.
  if (!oneOf(model3dStyles, raw.style)) return fail(`unknown style ${quoted(raw.style)}`);
  if (!oneOf(model3dLooks, raw.look)) return fail(`unknown look ${quoted(raw.look)}`);
  if (!oneOf(model3dHydrogenModes, raw.hydrogens)) return fail(`unknown hydrogens setting ${quoted(raw.hydrogens)}`);
  if (!oneOf(model3dAtomLabelModes, raw.atomLabels)) return fail(`unknown atom label setting ${quoted(raw.atomLabels)}`);
  if (!unitInterval(raw.depthFade)) return fail("depthFade is not a number from 0 to 1");
  if (!unitInterval(raw.perspective)) return fail("perspective is not a number from 0 to 1");
  if (!oneOf(model3dBackgrounds, raw.background)) return fail(`unknown background ${quoted(raw.background)}`);
  // Missing is fine (an older file); a value present must be one of the two.
  if (raw.chargeHalo !== undefined && !oneOf(model3dChargeHalos, raw.chargeHalo)) {
    return fail(`unknown charge halo setting ${quoted(raw.chargeHalo)}`);
  }
  return { ok: true, value: raw as unknown as Model3dSettings };
}

function checkView(raw: unknown): Check<Model3dView> {
  if (!isRecord(raw)) return fail("view is missing");
  const rotation = raw.rotation;
  if (!isRecord(rotation) || ![rotation.w, rotation.x, rotation.y, rotation.z].every(isFiniteNumber)) {
    return fail("view rotation is not four finite numbers");
  }
  const length = Math.hypot(rotation.w as number, rotation.x as number, rotation.y as number, rotation.z as number);
  if (!(length > 1e-9) || !Number.isFinite(length)) return fail("view rotation is zero");
  if (!isFiniteNumber(raw.unitsPerAngstrom) || raw.unitsPerAngstrom <= 0) return fail("unitsPerAngstrom is not a positive number");
  const offset = raw.offset;
  if (!isRecord(offset) || !isFiniteNumber(offset.x) || !isFiniteNumber(offset.y)) return fail("view offset is not two finite numbers");
  if (!Array.isArray(raw.drawnAt)) return fail("view drawnAt is missing");
  return { ok: true, value: raw as unknown as Model3dView };
}

function checkEngine(raw: unknown): Check<Model3dEngine | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!isRecord(raw) || !isText(raw.name)) return fail("engine has no name");
  if (raw.version !== undefined && !isText(raw.version)) return fail("engine version is not text");
  if (raw.forceField !== undefined && !isText(raw.forceField)) return fail("engine force field is not text");
  return { ok: true, value: raw as unknown as Model3dEngine };
}

const isModelElement = (value: unknown): value is string =>
  typeof value === "string" && (value === "D" || value === "T" || atomicNumberForElementSymbol(value) !== undefined);

function checkAtomsAndBonds(rawAtoms: unknown, rawBonds: unknown): Check<{ atoms: Model3dAtom[]; bonds: Model3dBond[] }> {
  if (!Array.isArray(rawAtoms) || rawAtoms.length === 0) return fail("the model has no atoms");
  if (rawAtoms.length > MODEL3D_MAX_ATOMS) return fail(`the model has more than ${MODEL3D_MAX_ATOMS} atoms`);
  if (!Array.isArray(rawBonds)) return fail("bonds are missing");
  if (rawBonds.length > MODEL3D_MAX_BONDS) return fail(`the model has more than ${MODEL3D_MAX_BONDS} bonds`);
  const count = rawAtoms.length;
  const drawn = new Set<string>();
  const parents: number[] = new Array(count).fill(-1);
  for (let index = 0; index < count; index += 1) {
    const atom: unknown = rawAtoms[index];
    if (!isRecord(atom)) return fail(`atom ${index} is not an object`);
    if (!isModelElement(atom.element)) return fail(`atom ${index} has no element symbol`);
    if (atom.formalCharge !== undefined && !(Number.isInteger(atom.formalCharge) && Math.abs(atom.formalCharge as number) <= 16)) {
      return fail(`atom ${index} has a formal charge that is not a small whole number`);
    }
    const hasId = atom.id !== undefined, hasParent = atom.parent !== undefined;
    if (hasId === hasParent) return fail(`atom ${index} needs exactly one of id and parent`);
    if (hasId) {
      if (!isText(atom.id, 1000)) return fail(`atom ${index} has an empty id`);
      if (drawn.has(atom.id)) return fail(`drawn atom ${clip(atom.id)} appears twice`);
      drawn.add(atom.id);
    } else {
      const parent = atom.parent;
      if (!Number.isInteger(parent) || (parent as number) < 0 || (parent as number) >= count || parent === index) {
        return fail(`atom ${index} has a parent outside the model`);
      }
      parents[index] = parent as number;
    }
  }
  // Every parent chain must end at a drawn atom: a cycle reaches no drawn atom within `count` steps.
  const settled = new Uint8Array(count);
  for (let index = 0; index < count; index += 1) {
    if (settled[index]) continue;
    const path: number[] = [];
    let at = index;
    while (parents[at] !== -1 && !settled[at]) {
      path.push(at);
      if (path.length > count) return fail(`the parents of atom ${index} form a cycle`);
      at = parents[at];
    }
    for (const step of path) settled[step] = 1;
    settled[at] = 1;
  }
  const pairs = new Set<number>();
  for (let index = 0; index < rawBonds.length; index += 1) {
    const bond: unknown = rawBonds[index];
    if (!Array.isArray(bond) || bond.length !== 3) return fail(`bond ${index} is not [index, index, order]`);
    const [from, to, order] = bond as unknown[];
    if (!Number.isInteger(from) || !Number.isInteger(to) || (from as number) < 0 || (to as number) < 0 ||
      (from as number) >= count || (to as number) >= count) return fail(`bond ${index} names an atom outside the model`);
    if (from === to) return fail(`bond ${index} joins an atom to itself`);
    if (!oneOf(model3dBondOrders, order)) return fail(`bond ${index} has unknown order ${quoted(order)}`);
    const low = Math.min(from as number, to as number), high = Math.max(from as number, to as number);
    const key = low * count + high;
    if (pairs.has(key)) return fail(`bond ${index} repeats a bond`);
    pairs.add(key);
  }
  return { ok: true, value: { atoms: rawAtoms as Model3dAtom[], bonds: rawBonds as Model3dBond[] } };
}

/** Structural check of a stored record, without a drawing. Never throws. */
export function parseModel3dRecord(raw: unknown): Check<Model3dRecordV1> {
  try {
    if (!isRecord(raw)) return fail("the record is not an object");
    if (raw.kind !== MODEL3D_KEY) return fail(`the record's kind is ${quoted(raw.kind)}, not ${MODEL3D_KEY}`);
    if (typeof raw.graphSignature !== "string" || !raw.graphSignature || raw.graphSignature.length > MAX_SIGNATURE_LENGTH) {
      return fail("the record has no signature");
    }
    const graph = checkAtomsAndBonds(raw.atoms, raw.bonds);
    if (!graph.ok) return graph;
    const coords = raw.coords3d;
    if (!Array.isArray(coords) || coords.length !== graph.value.atoms.length * 3) {
      return fail("coords3d does not hold three numbers per atom");
    }
    for (let index = 0; index < coords.length; index += 1) {
      if (!isFiniteNumber(coords[index])) return fail(`coords3d[${index}] is not a finite number`);
    }
    if (!oneOf(model3dShows, raw.show)) return fail(`unknown show setting ${quoted(raw.show)}`);
    for (const check of [checkSettings(raw.settings), checkView(raw.view), checkEngine(raw.engine)]) {
      if (!check.ok) return check;
    }
    const { drawnAt } = raw.view as Model3dView;
    let drawnCount = 0;
    for (const atom of graph.value.atoms) if (atom.id !== undefined) drawnCount += 1;
    if (drawnAt.length !== drawnCount * 2) return fail("view drawnAt does not hold two numbers per drawn atom");
    for (let index = 0; index < drawnAt.length; index += 1) {
      if (!isFiniteNumber(drawnAt[index])) return fail(`view drawnAt[${index}] is not a finite number`);
    }
    if (!isIsoDateTime(raw.updatedAt)) return fail("updatedAt is not an ISO 8601 date and time");
    return { ok: true, value: raw as Model3dRecordV1 };
  } catch (error) {
    // A getter or proxy cannot reach here from parsed JSON; anything else is still just unreadable.
    return fail(error instanceof Error ? clip(String(error.message)) : "the record could not be read");
  }
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** The stored model of `molecule` and whether it still belongs to the drawing. Never throws.
 *  `model` is the document's own record, not a copy, hence read-only: changing it would change undo steps. */
export function readModel3d(molecule: MoleculeObject): Model3dReadResult {
  let model: Model3dRecordV1 | undefined;
  try {
    const unknown = molecule.compatibility?.unknown;
    if (!unknown || !Object.prototype.hasOwnProperty.call(unknown, MODEL3D_KEY)) return { status: "none" };
    const parsed = parseModel3dRecord(unknown[MODEL3D_KEY]);
    if (!parsed.ok) return { status: "unreadable", reason: `The 3D model could not be read: ${parsed.reason}.` };
    model = parsed.value;
    const meant = moleculeBeforeTilt(molecule);
    const outdated = model3dOutdatedReason(model, meant);
    if (outdated) return { status: "outdated", model, reason: outdated };
    // Signed for this drawing and yet not of it: the record is damaged.
    const damage = model3dMismatch(model, meant);
    return damage ? { status: "unreadable", reason: `The 3D model is damaged: ${damage}` } : { status: "current", model };
  } catch {
    return model
      ? { status: "outdated", model, reason: "The drawing could not be compared with the 3D model." }
      : { status: "unreadable", reason: "The 3D model could not be read." };
  }
}

function model3dOutdatedReason(model: Model3dRecordV1, molecule: MoleculeObject): string | undefined {
  if (molecule.bonds.some(bond => bond.order === "unknown")) {
    return "The drawing has a bond of unknown order, so no 3D model can be current for it.";
  }
  if (model.graphSignature.endsWith(RENAMED_MARK)) return "The molecule was joined with another since the 3D model was made.";
  const now = model3dGraphSignature(molecule);
  if (now === model.graphSignature) return undefined;
  const [stored, current] = [model.graphSignature, now].map(signature => {
    const at = signature.lastIndexOf(SIGNATURE_PART);
    return { parts: signature.slice(0, at).split("|"), own: signature.slice(at) };
  }) as [{ parts: string[]; own: string }, { parts: string[]; own: string }];
  if (stored.parts[0] !== current.parts[0]) return "Atoms, labels or charges changed since the 3D model was made.";
  if (stored.parts[1] !== current.parts[1]) return "Bonds, bond orders or drawn stereochemistry changed since the 3D model was made.";
  if (stored.own === current.own) return "Drawn stereochemistry changed since the 3D model was made.";
  return "A label or group (or a flip of a closed one), a radical, a stated hydrogen count or a dative or wavy bond changed since the 3D model was made.";
}

const asHydrogen = (element: string) => element === "D" || element === "T" ? "H" : element;

/**
 * Why `model` is not a model of the atoms and bonds of `molecule`, or undefined: every drawn atom
 * once, with the element and charge of a plain element (a label stands for what the producer says),
 * every drawn bond with its order, and no other bond between drawn atoms. Linear in atoms and bonds.
 */
function model3dMismatch(model: Model3dRecordV1, molecule: MoleculeObject): string | undefined {
  const drawing = chemicalMolecule(molecule);
  const indexById = new Map<string, number>();
  model.atoms.forEach((atom, index) => { if (atom.id !== undefined) indexById.set(atom.id, index); });
  // One bond of each atom is all `readsAsTypedGroupLabel` needs, and keeps this linear.
  const bondAt = new Map<string, MoleculeBond>();
  for (const bond of drawing.bonds) { bondAt.set(bond.fromAtomId, bond); bondAt.set(bond.toAtomId, bond); }
  const isPlainElement = (atom: MoleculeAtom) =>
    isModelElement(atom.element) && !readsAsTypedGroupLabel(atom, bondAt.has(atom.id) ? [bondAt.get(atom.id)!] : []);
  const drawnIds = new Set(drawing.atoms.map(atom => atom.id));
  for (const id of indexById.keys()) if (!drawnIds.has(id)) return "The 3D model names an atom the drawing does not have.";
  for (const atom of drawing.atoms) {
    const index = indexById.get(atom.id);
    if (index === undefined) return `The 3D model has no atom for the drawn atom ${clip(atom.id)}.`;
    const stored = model.atoms[index]!;
    if (isPlainElement(atom) && (asHydrogen(stored.element) !== asHydrogen(atom.element) ||
      (stored.formalCharge ?? 0) !== atom.formalCharge)) {
      return `The 3D model has another element or charge for the drawn atom ${clip(atom.id)}.`;
    }
  }
  const count = model.atoms.length;
  const pairKey = (a: number, b: number) => Math.min(a, b) * count + Math.max(a, b);
  const orders = new Map(model.bonds.map(([from, to, order]) => [pairKey(from, to), order]));
  const joined = new Set<number>();
  for (const bond of drawing.bonds) {
    const from = indexById.get(bond.fromAtomId), to = indexById.get(bond.toAtomId);
    const key = from === undefined || to === undefined ? -1 : pairKey(from, to);
    const stored = orders.get(key);
    // An engine may write an aromatic ring as alternating bonds, and a dative bond as a single one.
    const agrees = isDativeBond(bond) ? stored === "dative" || stored === "single"
      : bond.order === "aromatic" ? stored === "aromatic" || stored === "single" || stored === "double"
        : stored === bond.order;
    if (!agrees) return `The 3D model lacks the drawn bond ${clip(bond.id)} or has it with another order.`;
    joined.add(key);
  }
  for (const [from, to, order] of model.bonds) {
    if (order !== "hydrogen" && model.atoms[from]!.id !== undefined && model.atoms[to]!.id !== undefined &&
      !joined.has(pairKey(from, to))) return "The 3D model joins two atoms that the drawing does not join.";
  }
  return undefined;
}

// ── Building and attaching ──────────────────────────────────────────────────

const roundTo = (value: number, scale: number) => {
  const rounded = Math.round(value * scale) / scale;
  return Object.is(rounded, -0) ? 0 : rounded;
};

/** A copy sharing no memory with `value`; a RangeError for anything but plain objects, arrays,
 *  strings, finite numbers, booleans and null, which JSON would refuse or silently change. */
function jsonCopy<T>(value: T): T {
  try {
    // A function, not an arrow: `this[key]` is the value before any `toJSON`.
    return JSON.parse(JSON.stringify(value, function (this: Record<string, unknown>, key, item: unknown) {
      const held = this[key];
      // A key left undefined is dropped and loses nothing; an array entry would come back as null.
      const kept = held === null || typeof held === "string" || typeof held === "boolean" || Number.isFinite(held) ||
        Array.isArray(held) || isPlainObject(held) || (held === undefined && !Array.isArray(this));
      if (!kept || item !== held) throw new RangeError();
      return item;
    })) as T;
  } catch {
    throw new RangeError("The 3D model cannot be stored: it holds something other than plain objects, " +
      "arrays, text, finite numbers, true, false and null.");
  }
}

/** By depth of the prototype chain, so a plain object from another realm counts. */
function isPlainObject(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

export interface BuildModel3dInput {
  molecule: MoleculeObject;
  atoms: readonly Model3dAtom[];
  bonds: readonly (readonly [number, number, Model3dBondOrder])[];
  coords3d: ArrayLike<number>;
  /** As the model is to sit on the drawing as it is now; `drawnAt` is taken from the molecule. */
  view: Omit<Model3dView, "drawnAt">;
  show?: Model3dShow;
  settings?: Partial<Model3dSettings>;
  engine?: Model3dEngine;
  /** Defaults to now. */
  updatedAt?: string;
  /** Keys a later version added (kept when a record read from a file is rebuilt). */
  extra?: Record<string, unknown>;
}

/**
 * A record for `molecule` signed with its drawing as it is now. Throws a RangeError naming the
 * problem when the input could not be read back or does not describe the drawing, so a bad record is
 * never stored. Checking the shape's stereochemistry against the drawing is the caller's job, before
 * this.
 */
export function buildModel3dRecord(input: BuildModel3dInput): Model3dRecordV1 {
  const molecule = moleculeBeforeTilt(input.molecule);
  if (molecule.bonds.some(bond => bond.order === "unknown")) {
    throw new RangeError("A 3D model cannot be stored for a drawing with a bond of unknown order.");
  }
  const reserved = new Set(["kind", "graphSignature", "atoms", "bonds", "coords3d", "show", "settings", "view", "engine", "updatedAt"]);
  const extra = Object.fromEntries(Object.entries(input.extra ?? {}).filter(([key]) => !reserved.has(key)));
  const center = model3dDrawingCenter(molecule);
  const drawn = new Map(molecule.atoms.map(atom => [atom.id, atom]));
  const record: Model3dRecordV1 = {
    ...extra,
    kind: MODEL3D_KEY,
    graphSignature: model3dGraphSignature(molecule),
    atoms: input.atoms.map(atom => ({
      element: atom.element,
      ...(atom.formalCharge ? { formalCharge: atom.formalCharge } : {}),
      ...(atom.id !== undefined ? { id: atom.id } : { parent: atom.parent })
    }) as Model3dAtom),
    bonds: input.bonds.map(([from, to, order]) => [from, to, order]),
    coords3d: Array.from(input.coords3d, value => typeof value === "number" ? roundTo(value, 10_000) : value),
    show: input.show ?? "both",
    settings: { ...defaultModel3dSettings, ...input.settings },
    view: {
      rotation: { w: input.view.rotation.w, x: input.view.rotation.x, y: input.view.rotation.y, z: input.view.rotation.z },
      unitsPerAngstrom: input.view.unitsPerAngstrom,
      offset: { x: input.view.offset.x, y: input.view.offset.y },
      // An id the drawing does not have gets a placeholder; the description check below names it.
      drawnAt: input.atoms.flatMap(atom => {
        if (atom.id === undefined) return [];
        const at = drawn.get(atom.id);
        return at ? [roundTo(at.x - center.x, 100), roundTo(at.y - center.y, 100)] : [0, 0];
      })
    },
    ...(input.engine ? { engine: { ...input.engine } } : {}),
    updatedAt: input.updatedAt ?? new Date().toISOString()
  };
  const parsed = parseModel3dRecord(record);
  if (!parsed.ok) throw new RangeError(`The 3D model cannot be stored: ${parsed.reason}.`);
  const mismatch = model3dMismatch(record, molecule);
  if (mismatch) throw new RangeError(`The 3D model cannot be stored: ${mismatch}`);
  return jsonCopy(record);
}

/** `molecule` holding a copy of `model`, every other compatibility entry kept. */
export function withModel3d<T extends MoleculeObject>(molecule: T, model: Model3dReadonly<Model3dRecordV1>): T {
  const existing = molecule.compatibility;
  return {
    ...molecule,
    compatibility: { ...(existing ?? {}), warnings: existing?.warnings ?? [], unknown: { ...(existing?.unknown ?? {}), [MODEL3D_KEY]: jsonCopy(model) } }
  };
}

/**
 * A stored record with the drawn atoms it names renamed, for a join that gives atoms new ids (its
 * bonds name atoms by index). `newId` gives undefined for an atom the drawing has already lost. The
 * signature still spells the old ids, so it is marked: the record stays outdated until it is stored
 * again. A damaged record is returned as it is.
 */
export function renameModel3dAtoms(raw: unknown, newId: (atomId: string) => string | undefined): unknown {
  const parsed = parseModel3dRecord(raw);
  if (!parsed.ok) return raw;
  const { graphSignature, atoms } = parsed.value;
  return {
    ...parsed.value,
    graphSignature: graphSignature.endsWith(RENAMED_MARK) ? graphSignature : graphSignature + RENAMED_MARK,
    // A lost atom gets a short id no drawing has: a longer one could pass the parser's limit.
    atoms: atoms.map((atom, index) => atom.id === undefined ? atom : { ...atom, id: newId(atom.id) ?? `\u0000lost${index}` })
  };
}

/** `molecule` without a stored model; the same object when it has none. */
export function withoutModel3d<T extends MoleculeObject>(molecule: T): T {
  const unknown = molecule.compatibility?.unknown;
  if (!unknown || !Object.prototype.hasOwnProperty.call(unknown, MODEL3D_KEY)) return molecule;
  const { [MODEL3D_KEY]: _removed, ...rest } = unknown;
  return { ...molecule, compatibility: { ...molecule.compatibility!, unknown: rest } };
}

/** The molecule an `updateObject` of `objectId` would change: a patch takes the first object of any
 *  type with the id, so another object in front of a molecule means there is none to write. */
function patchedMolecule(document: ChemDraftDocument, objectId: string): MoleculeObject | undefined {
  for (const page of document.pages) {
    for (const object of page.objects) if (object.id === objectId) return object.type === "molecule" ? object : undefined;
  }
  return undefined;
}

/** Stores a copy of `model` on molecule `objectId` through one patch; the document unchanged when it is missing. */
export function attachModel3d(document: ChemDraftDocument, objectId: string, model: Model3dReadonly<Model3dRecordV1>,
  options?: ApplyPatchOptions): ChemDraftDocument {
  const molecule = patchedMolecule(document, objectId);
  if (!molecule) return document;
  const { compatibility } = withModel3d(molecule, model);
  return applyPatch(document, { op: "updateObject", objectId, changes: { compatibility } }, options);
}

/** Removes the stored model of molecule `objectId` through one patch; the document unchanged when there is none. */
export function removeModel3d(document: ChemDraftDocument, objectId: string, options?: ApplyPatchOptions): ChemDraftDocument {
  const molecule = patchedMolecule(document, objectId);
  if (!molecule) return document;
  const without = withoutModel3d(molecule);
  if (without === molecule) return document;
  return applyPatch(document, { op: "updateObject", objectId, changes: { compatibility: without.compatibility } }, options);
}
