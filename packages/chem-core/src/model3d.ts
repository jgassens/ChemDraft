import { chemicalMolecule, isDativeBond } from "./bondGraph";
import { conformerGraphSignature } from "./conformerSignature";
import { atomicNumberForElementSymbol } from "./elements";
import { applyPatch, type ApplyPatchOptions } from "./patches";
import type { ChemDraftDocument, MoleculeObject } from "./schemas";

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
}

export interface Model3dQuaternion { w: number; x: number; y: number; z: number }

/**
 * Where and how the model sits on the page. Both `rotation` and `offset` are in the drawing's own
 * frame: on the page they are turned further by the molecule's `transform.rotationDegrees` (the
 * turn the drawing has been given, which a turn command adds to as it rewrites the atom
 * positions), about the middle of the drawing, so turning the drawing turns the model with it and
 * the record is never rewritten.
 */
export interface Model3dView {
  /** Model to view, applied to `coords3d`; any length but zero (readers normalize it). */
  rotation: Model3dQuaternion;
  /** Page units per ångström; positive. */
  unitsPerAngstrom: number;
  /** Page units from the middle of the drawing (`model3dDrawingCenter`) to the middle of the model. */
  offset: { x: number; y: number };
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

export type Model3dReadResult =
  | { status: "none" }
  | { status: "unreadable"; reason: string }
  | { status: "outdated"; model: Model3dRecordV1; reason: string }
  | { status: "current"; model: Model3dRecordV1 };

// ── Signature ───────────────────────────────────────────────────────────────

/**
 * What a model was made from: `conformerGraphSignature` (atoms, labels, charges, bonds, orders,
 * wedges, "either" marks and double-bond sides; never hydrogen bonds), plus what a label stands
 * for, radicals, stated hydrogens, dative and wavy bonds and group expansions. Isotopes, colors,
 * fonts, meaningless bond styles and positions (beyond the stereo checks above) are left out.
 */
export function model3dGraphSignature(molecule: MoleculeObject): string {
  const chemical = chemicalMolecule(molecule);
  const atoms = chemical.atoms.flatMap(atom => {
    const marks = [
      atom.labelAsGroup ? "group" : "",
      atom.schemeAbbreviation ? `scheme=${atom.schemeAbbreviation}` : "",
      atom.labelLiteral ? "literal" : "",
      atom.hydrogenCount !== undefined ? `h=${atom.hydrogenCount}` : "",
      atom.markRadicals ? `radicals=${atom.markRadicals}` : "",
      atom.labelBondSide ? `side=${atom.labelBondSide.side}>${atom.labelBondSide.atomId}` : ""
    ].filter(Boolean);
    return marks.length ? [`${atom.id}:${marks.join(":")}`] : [];
  });
  const bonds = chemical.bonds.flatMap(bond =>
    isDativeBond(bond) ? [`${bond.id}:dative`] : bond.display?.bondStyle === "wavy" ? [`${bond.id}:wavy`] : []);
  const groups = (chemical.superatoms ?? []).map(group => JSON.stringify([group.label, group.atomIds ?? null,
    group.expandedStructureFormat ?? null, group.expandedStructure ?? null]));
  const extra = [atoms.join(","), bonds.join(","), groups.join(",")];
  return `${conformerGraphSignature(molecule)}|model3d:${extra.join("|")}`;
}

/** The middle of the drawing the view offset is measured from: the center of the box around the
 *  atoms' page positions (atoms only, no labels). */
export function model3dDrawingCenter(molecule: Pick<MoleculeObject, "atoms">): { x: number; y: number } {
  if (molecule.atoms.length === 0) return { x: 0, y: 0 };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const atom of molecule.atoms) {
    minX = Math.min(minX, atom.x); maxX = Math.max(maxX, atom.x);
    minY = Math.min(minY, atom.y); maxY = Math.max(maxY, atom.y);
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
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

function checkSettings(raw: unknown): Check<Model3dSettings> {
  if (!isRecord(raw)) return fail("settings are missing");
  // An unknown style or look is refused, never guessed at.
  if (!oneOf(model3dStyles, raw.style)) return fail(`unknown style ${JSON.stringify(raw.style)}`);
  if (!oneOf(model3dLooks, raw.look)) return fail(`unknown look ${JSON.stringify(raw.look)}`);
  if (!oneOf(model3dHydrogenModes, raw.hydrogens)) return fail(`unknown hydrogens setting ${JSON.stringify(raw.hydrogens)}`);
  if (!oneOf(model3dAtomLabelModes, raw.atomLabels)) return fail(`unknown atom label setting ${JSON.stringify(raw.atomLabels)}`);
  if (!unitInterval(raw.depthFade)) return fail("depthFade is not a number from 0 to 1");
  if (!unitInterval(raw.perspective)) return fail("perspective is not a number from 0 to 1");
  if (!oneOf(model3dBackgrounds, raw.background)) return fail(`unknown background ${JSON.stringify(raw.background)}`);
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
      if (drawn.has(atom.id)) return fail(`drawn atom ${atom.id} appears twice`);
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
    if (!oneOf(model3dBondOrders, order)) return fail(`bond ${index} has unknown order ${JSON.stringify(order)}`);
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
    if (raw.kind !== MODEL3D_KEY) return fail(`the record's kind is ${JSON.stringify(raw.kind)}, not ${MODEL3D_KEY}`);
    if (typeof raw.graphSignature !== "string" || raw.graphSignature.length > MAX_SIGNATURE_LENGTH) {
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
    if (!oneOf(model3dShows, raw.show)) return fail(`unknown show setting ${JSON.stringify(raw.show)}`);
    for (const check of [checkSettings(raw.settings), checkView(raw.view), checkEngine(raw.engine)]) {
      if (!check.ok) return check;
    }
    if (typeof raw.updatedAt !== "string" || raw.updatedAt.length > 64 || !Number.isFinite(Date.parse(raw.updatedAt))) {
      return fail("updatedAt is not a date");
    }
    return { ok: true, value: raw as Model3dRecordV1 };
  } catch (error) {
    // A getter or proxy cannot reach here from parsed JSON; anything else is still just unreadable.
    return fail(error instanceof Error ? error.message : "the record could not be read");
  }
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** The stored model of `molecule` and whether it still belongs to the drawing. Never throws. */
export function readModel3d(molecule: MoleculeObject): Model3dReadResult {
  const unknown = molecule.compatibility?.unknown;
  if (!unknown || !Object.prototype.hasOwnProperty.call(unknown, MODEL3D_KEY)) return { status: "none" };
  const parsed = parseModel3dRecord(unknown[MODEL3D_KEY]);
  if (!parsed.ok) return { status: "unreadable", reason: `The 3D model could not be read: ${parsed.reason}.` };
  const model = parsed.value;
  try {
    const reason = model3dOutdatedReason(model, molecule);
    return reason ? { status: "outdated", model, reason } : { status: "current", model };
  } catch {
    return { status: "outdated", model, reason: "The drawing could not be compared with the 3D model." };
  }
}

function model3dOutdatedReason(model: Model3dRecordV1, molecule: MoleculeObject): string | undefined {
  if (molecule.bonds.some(bond => bond.order === "unknown")) {
    return "The drawing has a bond of unknown order, so no 3D model can be current for it.";
  }
  const now = model3dGraphSignature(molecule);
  if (now !== model.graphSignature) {
    const [stored, current] = [model.graphSignature, now].map(signature => signature.split("|"));
    if (stored[0] !== current[0]) return "Atoms, labels or charges changed since the 3D model was made.";
    if (stored[1] !== current[1]) return "Bonds, bond orders or drawn stereochemistry changed since the 3D model was made.";
    const storedTail = model.graphSignature.slice(model.graphSignature.indexOf("|model3d:"));
    const currentTail = now.slice(now.indexOf("|model3d:"));
    if (storedTail === currentTail) return "Drawn stereochemistry changed since the 3D model was made.";
    return "What a label stands for, a radical, a stated hydrogen count or a dative or wavy bond changed since the 3D model was made.";
  }
  const atomIds = new Set(molecule.atoms.map(atom => atom.id));
  if (model.atoms.some(atom => atom.id !== undefined && !atomIds.has(atom.id))) {
    return "The 3D model names an atom the drawing does not have.";
  }
  return undefined;
}

// ── Building and attaching ──────────────────────────────────────────────────

const round4 = (value: number) => {
  const rounded = Math.round(value * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
};

export interface BuildModel3dInput {
  molecule: MoleculeObject;
  atoms: readonly Model3dAtom[];
  bonds: readonly (readonly [number, number, Model3dBondOrder])[];
  coords3d: ArrayLike<number>;
  view: Model3dView;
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
 * problem when the input could not be read back, so a bad record is never stored. Checking the
 * shape's stereochemistry against the drawing is the caller's job, before this.
 */
export function buildModel3dRecord(input: BuildModel3dInput): Model3dRecordV1 {
  if (input.molecule.bonds.some(bond => bond.order === "unknown")) {
    throw new RangeError("A 3D model cannot be stored for a drawing with a bond of unknown order.");
  }
  const reserved = new Set(["kind", "graphSignature", "atoms", "bonds", "coords3d", "show", "settings", "view", "engine", "updatedAt"]);
  const extra = Object.fromEntries(Object.entries(input.extra ?? {}).filter(([key]) => !reserved.has(key)));
  const record: Model3dRecordV1 = {
    ...extra,
    kind: MODEL3D_KEY,
    graphSignature: model3dGraphSignature(input.molecule),
    atoms: input.atoms.map(atom => ({
      element: atom.element,
      ...(atom.formalCharge ? { formalCharge: atom.formalCharge } : {}),
      ...(atom.id !== undefined ? { id: atom.id } : { parent: atom.parent })
    }) as Model3dAtom),
    bonds: input.bonds.map(([from, to, order]) => [from, to, order]),
    coords3d: Array.from(input.coords3d, round4),
    show: input.show ?? "both",
    settings: { ...defaultModel3dSettings, ...input.settings },
    view: {
      rotation: { w: input.view.rotation.w, x: input.view.rotation.x, y: input.view.rotation.y, z: input.view.rotation.z },
      unitsPerAngstrom: input.view.unitsPerAngstrom,
      offset: { x: input.view.offset.x, y: input.view.offset.y }
    },
    ...(input.engine ? { engine: { ...input.engine } } : {}),
    updatedAt: input.updatedAt ?? new Date().toISOString()
  };
  const parsed = parseModel3dRecord(record);
  if (!parsed.ok) throw new RangeError(`The 3D model cannot be stored: ${parsed.reason}.`);
  const reason = model3dOutdatedReason(record, input.molecule);
  if (reason) throw new RangeError(`The 3D model cannot be stored: ${reason}`);
  return record;
}

/** `molecule` holding `model`, every other compatibility entry kept. */
export function withModel3d<T extends MoleculeObject>(molecule: T, model: Model3dRecordV1): T {
  const existing = molecule.compatibility;
  return {
    ...molecule,
    compatibility: { ...(existing ?? {}), warnings: existing?.warnings ?? [], unknown: { ...(existing?.unknown ?? {}), [MODEL3D_KEY]: model } }
  };
}

/** `molecule` without a stored model; the same object when it has none. */
export function withoutModel3d<T extends MoleculeObject>(molecule: T): T {
  const unknown = molecule.compatibility?.unknown;
  if (!unknown || !Object.prototype.hasOwnProperty.call(unknown, MODEL3D_KEY)) return molecule;
  const { [MODEL3D_KEY]: _removed, ...rest } = unknown;
  return { ...molecule, compatibility: { ...molecule.compatibility!, unknown: rest } };
}

function moleculeById(document: ChemDraftDocument, objectId: string): MoleculeObject | undefined {
  for (const page of document.pages) {
    for (const object of page.objects) if (object.id === objectId && object.type === "molecule") return object;
  }
  return undefined;
}

/** Stores `model` on molecule `objectId` through one patch; the document unchanged when it is missing. */
export function attachModel3d(document: ChemDraftDocument, objectId: string, model: Model3dRecordV1,
  options?: ApplyPatchOptions): ChemDraftDocument {
  const molecule = moleculeById(document, objectId);
  if (!molecule) return document;
  const { compatibility } = withModel3d(molecule, model);
  return applyPatch(document, { op: "updateObject", objectId, changes: { compatibility } }, options);
}

/** Removes the stored model of molecule `objectId` through one patch; the document unchanged when there is none. */
export function removeModel3d(document: ChemDraftDocument, objectId: string, options?: ApplyPatchOptions): ChemDraftDocument {
  const molecule = moleculeById(document, objectId);
  if (!molecule) return document;
  const without = withoutModel3d(molecule);
  if (without === molecule) return document;
  return applyPatch(document, { op: "updateObject", objectId, changes: { compatibility: without.compatibility } }, options);
}
