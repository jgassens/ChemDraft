import {
  UnknownBondOrderError, attachModel3d, buildModel3dRecord, model3dDrawingCenter, readModel3d, withModel3d,
  type ChemDraftDocument, type FlattenWarning, type FlattenWarningCode, type Model3dReadonly, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { liveStereoPerceptionMolfile, moleculeBeforeTilt, moleculeGeometryFromAtoms, stereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import { inverseTransformPointForObject, layoutStoredModel3d, storedModel3dOnPage, transformPointForObject } from "@chemdraft/layout-engine";
import type {
  perceiveDoubleBondStereoFromMolfile, perceiveStereoCentersFromMolfile, perceiveUnrepresentableStereo, storedCoordinatesMatchStereo
} from "@chemdraft/ocl-adapter";
import type { RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { PRESERVE_CHEMISTRY, chemistryRefusalStatus, policyChemistryRefusals } from "../commitChemistryGuard";
import { engineFailureSentence } from "../engineFailureStatus";
import {
  assertSpin3dDocumentIdentity, attachSpin3dModelFromConformer, carryElectronMarksWithMovedAtoms,
  clearElectronMarksOfNewBondsForCommit, committedElectronMarkAtoms, committedNormalForm, flattenSpunMolecule,
  formatElementList, nativeMoleculeUnmodeledMetalElements, normalizeCommittedDocument, spin3dModelCoordsForMolecule,
  validSpin3dModelFor, type FlattenSpunOutcome, type StereoPerceiver
} from "../documentWorkflow";
import type { DoubleBondStereoReader } from "../interaction/doubleBondStereo";
import { quatNormalize, quatToViewMatrix, type Quaternion } from "../interaction/rotation3d";
import { Spin3dStereoReference, dropKeptDashedSingleWarning, omittedDativeContactStorageWarning } from "../interaction/spin3dStereo";
import { spinBondPairs } from "../interaction/spinFragmentPlacement";
import {
  medianBondLength2d, medianBondLength3d, orientedOverlayScale, overlayScale, projectSpin, type ScreenPlacement
} from "../interaction/spinOverlay";
import type { StereoEngine } from "../stereoReadout";
import { DRAW_MODEL3D_VIEW_LABEL } from "./drawViewLabel";
import { storedModel3dView } from "./view";

// ---------------------------------------------------------------------------------------------
// A new drawing of a molecule from the angle its stored 3D model stands at now: Spin 3D's flatten,
// fed from the record instead of a live session. The projection, wedge rules, stereo read-back and
// identity check are Spin 3D's own (`flattenSpunMolecule`, `assertSpin3dDocumentIdentity`); this file
// only chooses the coordinates, the view and the place, and keeps the model fitted to the new drawing.
// ---------------------------------------------------------------------------------------------

export { DRAW_MODEL3D_VIEW_LABEL };

/** The OpenChemLib readers Spin 3D's flatten and the commit chemistry guard use; the caller loads the module (§13). */
export interface Spin3dFlattenOcl extends StereoEngine {
  perceiveStereoCentersFromMolfile: typeof perceiveStereoCentersFromMolfile;
  perceiveUnrepresentableStereo: typeof perceiveUnrepresentableStereo;
  perceiveDoubleBondStereoFromMolfile: typeof perceiveDoubleBondStereoFromMolfile;
  /** Lets a Spin 3D model signed by an older release count, as Spin 3D's reopen does; without it one is not read. */
  storedCoordinatesMatchStereo?: typeof storedCoordinatesMatchStereo;
}

/** "unchecked": the axes could not be read (groups written out can pass what the reader takes), so none is ruled out. */
export type UnrepresentableStereoKind = "allene" | "atropisomer" | "unchecked";

/** What Spin 3D reads from the drawing before it flattens: the options `flattenSpunMolecule` takes, and notes. */
export interface Spin3dFlattenPreparation {
  /** Atoms OpenChemLib calls true stereocenters, so a wedge drawn only as a depth cue is not held as stereo. */
  stereoCenterAtomIds?: ReadonlySet<string>;
  perceiveStereo?: StereoPerceiver;
  perceiveDoubleBondStereo?: DoubleBondStereoReader;
  /** Axial stereo a flat drawing cannot carry (kept in the 3D model only). */
  unrepresentableStereoKinds: UnrepresentableStereoKind[];
  /** What the perception spelling noted, for the status line. */
  notes: string[];
}

/**
 * Spin 3D's reading of the drawing before a flatten, used by MainWindow's `flattenSpinView` and Draw 3D View: the
 * perception spelling the read-back uses, the true stereocenters, and axial stereo the flat drawing can't
 * show. The first two compare one drawing before and after, so they keep one position per drawn atom; the axes are named
 * to the user, so they are read as the drawing means them. Perception is best effort: a failure leaves every drawn wedge
 * counted as a center, and axes it could not read are "unchecked", never none. Throws `UnknownBondOrderError`, which must
 * refuse.
 */
export function prepareSpin3dFlatten(shown: MoleculeObject, ocl: Spin3dFlattenOcl | undefined): Spin3dFlattenPreparation {
  const molecule = moleculeBeforeTilt(shown);
  const notes: string[] = [];
  const prepared: Spin3dFlattenPreparation = {
    unrepresentableStereoKinds: [], notes, perceiveDoubleBondStereo: ocl?.perceiveDoubleBondStereoFromMolfile
  };
  let axesRead = false;
  try {
    const molfile = stereoPerceptionMolfile(molecule, notes);
    dropKeptDashedSingleWarning(molecule, notes);
    if (!ocl) return prepared;
    prepared.perceiveStereo = ocl.perceiveStereoCentersFromMolfile;
    const perAtom = ocl.perceiveStereoCentersFromMolfile(molfile);
    if (perAtom.length === molecule.atoms.length) {
      prepared.stereoCenterAtomIds = new Set(molecule.atoms.flatMap((atom, index) => perAtom[index]?.isStereoCenter ? [atom.id] : []));
    }
    // The user is told which axes the drawing has, so they are read from the chemical it means: each typed group as its
    // atoms, never ranked by the placeholder or the element its letters spell. An axis inside a group is the label's own.
    const live = liveStereoPerceptionMolfile(molecule);
    const unrepresentable = ocl.perceiveUnrepresentableStereo(live.molfile);
    if (unrepresentable.alleneAtoms.some(index => index < live.drawnAtomCount)) prepared.unrepresentableStereoKinds.push("allene");
    if (unrepresentable.atropisomerBonds.some(index => index < live.drawnBondCount)) prepared.unrepresentableStereoKinds.push("atropisomer");
    axesRead = true;
  } catch (error) {
    if (error instanceof UnknownBondOrderError) throw error;
  }
  if (ocl && !axesRead) prepared.unrepresentableStereoKinds = ["unchecked"];
  return prepared;
}

/** Plain words for a flatten warning that leaves something about the new drawing hard to read, by how many there are. */
const FLATTEN_WARNING_WORDS: Readonly<Record<Exclude<FlattenWarningCode, Unsaid | "stored-structure-lossy">, (count: number) => string>> = {
  "ez-edge-on": count => count > 1
    ? `${count} double bonds are seen almost edge-on, so their E/Z is hard to read`
    : "a double bond is seen almost edge-on, so its E/Z is hard to read",
  "ambiguous-crossing-depth": count => count > 1
    ? `at ${count} crossings it is unclear which bond is in front`
    : "it is unclear which of two crossing bonds is in front",
  "cyclic-depth": () => "the crossing bonds can't all be layered front to back from this angle; a slight turn may help"
};

/**
 * Codes that tell the user nothing about the new drawing: every flatten is a perspective drawing, and a degenerate
 * drawn parity means only that the OLD drawing was too flat at a center for an extra cross-check against the 3D shape
 * (the new drawing is still read back with every center by the identity checks).
 */
type Unsaid = "perspective-cleanup" | "degenerate-drawn-parity";
const UNSAID: ReadonlySet<FlattenWarningCode> = new Set<Unsaid>(["perspective-cleanup", "degenerate-drawn-parity"]);

/**
 * What a flatten's warnings mean for the user, in plain words: one entry per kind with its count, so 23 alike crossings
 * read as one caveat, and each thing the stored copy can't keep in the writer's own sentence. Undefined with none.
 */
export function spin3dFlattenWarningSummary(warnings: readonly FlattenWarning[]): { count: number; words: string[] } | undefined {
  const meaningful = warnings.filter(warning => !UNSAID.has(warning.code));
  if (meaningful.length === 0) return undefined;
  const counts = new Map<FlattenWarningCode, number>();
  const lossy = new Set<string>();
  for (const warning of meaningful) {
    if (warning.code === "stored-structure-lossy") lossy.add(warning.message);
    else counts.set(warning.code, (counts.get(warning.code) ?? 0) + 1);
  }
  const plain = [...counts].map(([code, count]) => FLATTEN_WARNING_WORDS[code as keyof typeof FLATTEN_WARNING_WORDS](count));
  return { count: meaningful.length, words: [...(plain.length ? [`note: ${plain.join("; ")}`] : []), ...lossy] };
}

/** The note for axial stereo the flat drawing can't show; undefined when there is none. */
export function unrepresentableStereoNote(kinds: readonly UnrepresentableStereoKind[]): string | undefined {
  if (kinds.includes("unchecked")) {
    return "note: allene and atropisomer axes could not be checked; any such stereochemistry isn't captured by the flat drawing";
  }
  return kinds.length > 0
    ? `note: ${kinds.join(" & ")} stereochemistry isn't captured by the flat drawing (kept in the 3D model; lost on export or a structural edit)`
    : undefined;
}

/** The note for a dashed bond the stored molfile leaves out; undefined when nothing is left out. */
export function omittedDashedBondNote(molecule: MoleculeObject, reference: Pick<Spin3dStereoReference, "omittedContact">): string | undefined {
  return reference.omittedContact ? omittedDativeContactStorageWarning(molecule, reference.omittedContact) : undefined;
}

/**
 * The status line after a flatten, Spin 3D's words by default: what was done, then what the warnings mean for the user
 * and `notes`, joined with " — " as there; a note a warning already says is not said twice. `done` lets another command
 * name what it did.
 */
export function spin3dFlattenStatus(
  warnings: readonly FlattenWarning[], notes: readonly (string | undefined)[], words: { done: string } = { done: "Flattened to a 2D perspective" }
): string {
  const said = spin3dFlattenWarningSummary(warnings)?.words ?? [];
  const more = notes.filter((note): note is string => note !== undefined && note !== "" && !said.includes(note));
  return [words.done, ...said, ...more].join(" — ");
}

// ── Drawing the stored view ───────────────────────────────────────────────────────────────────

export interface DrawModel3dViewInput {
  document: ChemDraftDocument;
  objectId: string;
  /** The model as it stands now (a live view's record); the stored one when left out. Must be current for the drawing. */
  record?: Model3dReadonly<Model3dRecordV1>;
  rdkit: RdkitMinimalModule;
  ocl: Spin3dFlattenOcl;
  /** The record's `updatedAt`; now when left out. */
  updatedAt?: string;
}

export type DrawModel3dViewResult =
  | {
    status: "drawn";
    /** The operation's result, as Spin 3D hands its flatten to the commit: commit it once, as one undo step. */
    document: ChemDraftDocument;
    /**
     * Throws, naming what changed, unless `present` (the document the commit installs, normalized) holds the same
     * compound and the model still fits: the check Spin 3D's commit runs on its `present`.
     */
    verify: (present: ChemDraftDocument) => void;
    label: typeof DRAW_MODEL3D_VIEW_LABEL;
    statusLine: string;
    /** The status line's notes after its summary: axial stereo the drawing can't show, a dashed bond the stored copy leaves out. */
    notes: string[];
    warnings: FlattenWarning[];
  }
  | { status: "refused"; document: ChemDraftDocument; reason: string };

const COULD_NOT_DRAW = "The 3D view could not be drawn";

/**
 * Why a molecule with a metal can't be drawn from its 3D view, or undefined: Spin 3D's flatten and its checks read no
 * coordination bonds, so a metal's model is shown and never drawn anew. The command and its button say it alike.
 */
export function model3dDrawViewMetalReason(molecule: MoleculeObject): string | undefined {
  const metals = nativeMoleculeUnmodeledMetalElements(molecule);
  return metals.length > 0 ? `${COULD_NOT_DRAW}: a new drawing of a molecule with ${formatElementList(metals)} isn't supported yet.` : undefined;
}

const NEW_MODEL = "A new 3D model can be made from the drawing.";

/**
 * A new drawing of molecule `objectId` from the angle its 3D model stands at now, with the model kept on it
 * (`show: "2d"`, same shape, size, place and settings, same view when switched back). Never throws for a structure
 * it cannot draw: it refuses with a plain reason and returns `document` itself.
 */
export function drawModel3dView(input: DrawModel3dViewInput): DrawModel3dViewResult {
  const { document, objectId } = input;
  const molecule = firstMolecule(document, objectId);
  const refuse = (reason: string): DrawModel3dViewResult =>
    ({ status: "refused", document, reason: molecule ? readableModel3dReason(reason, molecule) : reason });
  try {
    return drawView(input, refuse);
  } catch (error) {
    return refuse(cannotDraw(error));
  }
}

/** A refusal's words: a detail that is a sentence of its own already says what failed; any other gets the prefix once. */
function cannotDraw(detail: unknown): string {
  if (unexpectedError(detail)) {
    // A fault in the app or an engine, not a reason: its own text means nothing to the user, so it goes to the console.
    console.error(`${COULD_NOT_DRAW}:`, detail);
    return engineFailureSentence(detail) ?? `${COULD_NOT_DRAW}: something went wrong inside ChemDraft (the details are in the console).`;
  }
  const text = (detail instanceof Error ? detail.message : String(detail)).trim();
  return /^[A-Z]/.test(text) ? text : `${COULD_NOT_DRAW}: ${text}`;
}

/** A JavaScript fault (a TypeError, say) or an engine's own failure, as opposed to an error thrown on purpose with a reason. */
export function unexpectedError(error: unknown): boolean {
  // The record's builder says why it can't store a model with a RangeError (`buildModel3dRecord`): that is a reason.
  if (error instanceof RangeError && /\b3D model\b/.test(error.message)) return false;
  return error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError ||
    error instanceof SyntaxError || error instanceof EvalError || error instanceof URIError || engineFailureSentence(error) !== undefined;
}

/**
 * `reason` with the molecule's ids named as the user sees them: an atom by element and number ("C3"), as Spin 3D's stereo
 * messages do. Only where an id stands as an id, after "atom" or "bond", quoted or not: ids can be plain words or numbers
 * ("the", "3"), which are left alone anywhere else.
 */
export function readableModel3dReason(reason: string, molecule: MoleculeObject): string {
  const atomNames = new Map(molecule.atoms.map((atom, index) => [atom.id, `${atom.element}${index + 1}`]));
  const names = new Map<string, string>(atomNames);
  for (const bond of molecule.bonds) names.set(bond.id, `${atomNames.get(bond.fromAtomId) ?? "?"}–${atomNames.get(bond.toAtomId) ?? "?"}`);
  const text = reason.replace(new RegExp(`molecule "${escapeRegExp(molecule.id)}"`, "g"), "the molecule");
  if (names.size === 0) return text;
  // Longest first, so that "a12" is never read as "a1" followed by "2".
  const ids = [...names.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join("|");
  const id = `(?:"(?:${ids})"|(?:${ids})(?![\\w-]))`;
  // An id stands as one right after "atom(s)" or "bond(s)", and in the list that follows ("atoms a1, a2 and a3").
  const list = new RegExp(`\\b(?:[Aa]toms?|[Bb]onds?)\\s+${id}(?:(?:\\s*,\\s*(?:and\\s+|or\\s+)?|\\s+(?:and|or)\\s+)${id})*`, "g");
  const one = new RegExp(`"(${ids})"|(${ids})(?![\\w-])`, "g");
  return text.replace(list, found => {
    const word = /^\S+/.exec(found)![0];
    return word + found.slice(word.length).replace(one, (match, quoted?: string, bare?: string) => names.get(quoted ?? bare ?? "") ?? match);
  });
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function drawView(input: DrawModel3dViewInput, refuse: (reason: string) => DrawModel3dViewResult): DrawModel3dViewResult {
  const { document, objectId } = input;
  // A patch writes the first object with the id, so that is the molecule or there is none.
  const molecule = firstMolecule(document, objectId);
  if (!molecule) return refuse("There is no molecule to draw.");
  const meant = moleculeBeforeTilt(molecule);

  const shown = input.record ? withModel3d(molecule, input.record) : molecule;
  const read = readModel3d(shown);
  if (read.status === "none") return refuse("This molecule has no 3D model.");
  if (read.status === "unreadable") {
    return refuse(`${read.reason.replace(/^The 3D model is damaged: The 3D model /, "The 3D model is damaged: it ")} ${NEW_MODEL}`);
  }
  if (read.status === "outdated") return refuse(`The 3D model no longer matches the drawing: ${read.reason} ${NEW_MODEL}`);
  const metal = model3dDrawViewMetalReason(molecule);
  if (metal) return refuse(metal);
  const record = read.model;

  // By id, never by position: the record's order is its own.
  const indexById = new Map(record.atoms.flatMap((atom, index) => atom.id === undefined ? [] : [[atom.id, index] as const]));
  const coords = new Float64Array(molecule.atoms.length * 3);
  for (const [drawn, atom] of molecule.atoms.entries()) {
    const stored = indexById.get(atom.id);
    if (stored === undefined) return refuse(`The 3D model lacks an atom of the drawing. ${NEW_MODEL}`);
    for (let axis = 0; axis < 3; axis += 1) coords[3 * drawn + axis] = record.coords3d[3 * stored + axis]!;
  }
  if (!coords.every(Number.isFinite) || record.coords3d.length !== record.atoms.length * 3) {
    return refuse(`The 3D model has coordinates that are not finite. ${NEW_MODEL}`);
  }

  let prepared: Spin3dFlattenPreparation;
  let stereoReference: Spin3dStereoReference;
  try {
    prepared = prepareSpin3dFlatten(meant, input.ocl);
    stereoReference = new Spin3dStereoReference(input.rdkit, meant);
  } catch (error) {
    return refuse(cannotDraw(error));
  }
  const axes = specifiedStereoAxes(meant, prepared);
  if (axes.includes("unchecked")) {
    return refuse(`${COULD_NOT_DRAW}: a wedge may specify the stereochemistry of an allene or biaryl axis, which a new flat ` +
      "drawing can't keep, and ChemDraft could not check it (with its group labels written out as atoms, a drawing of " +
      "more than 999 atoms or bonds is too large to check).");
  }
  if (axes.length > 0) {
    return refuse(`${COULD_NOT_DRAW}: the drawing specifies the stereochemistry of ${axes.map(kind => AXIS_WORDS[kind as keyof typeof AXIS_WORDS]).join(" and ")
    }, which a new flat drawing can't keep.`);
  }
  // The model's own stereochemistry, which no angle changes: a model of another stereoisomer is no view of this drawing.
  const shapeIssue = stereoReference.checkGeometry(coords, true);
  if (shapeIssue) return refuse(`The 3D model doesn't match the drawing (${shapeIssue}). ${NEW_MODEL}`);

  // The model as the page shows it now, in the molecule's own frame (the drawing may have been turned, flipped,
  // scaled or moved since the record was stored).
  const view = storedModel3dView(molecule, record);
  const quat: Quaternion = quatNormalize({ ...view.rotation });
  const viewMatrix = quatToViewMatrix(quat);
  const { chemicalBondPairs } = spinBondPairs(meant);
  const scale = spinDrawingScale(meant, coords, chemicalBondPairs, input.ocl, view.unitsPerAngstrom);
  const middle = model3dDrawingCenter(molecule);
  const modelMiddle = { x: middle.x + view.offset.x, y: middle.y + view.offset.y };
  // Alone, the model is replaced where it stands: the drawn atoms' middle as the page paints it. Beside the
  // drawing, or not drawn at all, the new drawing takes the old drawing's place.
  const target = (record.show === "3d" ? paintedMiddle(document, objectId, shown, record) : undefined)
    ?? transformPointForObject(molecule, middle);

  const options = {
    stereoCenterAtomIds: prepared.stereoCenterAtomIds, perceiveStereo: prepared.perceiveStereo,
    perceiveDoubleBondStereo: prepared.perceiveDoubleBondStereo, stereoReference
  };
  const flatten = (placement: ScreenPlacement): FlattenSpunOutcome | string => {
    try {
      return flattenSpunMolecule(document, objectId, coords, viewMatrix, { ...options, placement });
    } catch (error) {
      // A fault is not a refusal of this view: it is reported as one, plainly, by the outer catch.
      if (unexpectedError(error)) throw error;
      return error instanceof Error ? error.message : String(error);
    }
  };
  const placement = placementFor(molecule, coords, quat, scale, target);
  let outcome = flatten(placement);
  if (typeof outcome === "string") return refuse(cannotDraw(outcome));
  if (outcome.status !== "committed") return refuse(cannotDraw(outcome.refusalReasons[0] ?? "the stereochemistry would change"));
  // A turned molecule turns about the middle of its frame, which the new atoms move: the prediction above is
  // exact for the projection, and a stereo correction or the page's edge can move it, so measure once more.
  if (molecule.rotation % 360 !== 0) {
    const miss = pageMiss(outcome.document, objectId, target);
    if (miss && Math.hypot(miss.x, miss.y) > 0.01) {
      const corrected = { ...placement, centerX: placement.centerX + miss.x, centerY: placement.centerY + miss.y };
      const again = flatten(corrected);
      const missAgain = typeof again === "string" || again.status !== "committed" ? undefined : pageMiss(again.document, objectId, target);
      if (typeof again !== "string" && missAgain && Math.hypot(missAgain.x, missAgain.y) < Math.hypot(miss.x, miss.y)) outcome = again;
    }
  }

  // Spin 3D's own record, as its flatten writes it, so its rotate handles go on from this shape.
  const spun = attachSpin3dModelFromConformer(normalizeCommittedDocument(outcome.document), objectId, {
    coords3d: outcome.depictionCoords3d ?? coords, orientation: quat, ...(record.engine ? { engine: { ...record.engine } } : {})
  });
  const drawn = firstMolecule(spun, objectId);
  if (!drawn) return refuse(cannotDraw("the molecule is missing after the flatten."));
  // The model keeps its size and its place on the page, measured from the new drawing's middle in its new frame.
  const modelOnPage = transformPointForObject(molecule, modelMiddle);
  const modelInFrame = inverseTransformPointForObject(drawn, modelOnPage);
  const newMiddle = model3dDrawingCenter(drawn);
  const kept = buildModel3dRecord({
    // The builder keeps the keys a later version added and drops its own, which it writes anew below.
    extra: { ...record },
    molecule: drawn,
    atoms: record.atoms, bonds: record.bonds, coords3d: record.coords3d,
    view: {
      rotation: { ...view.rotation }, unitsPerAngstrom: view.unitsPerAngstrom,
      offset: { x: modelInFrame.x - newMiddle.x, y: modelInFrame.y - newMiddle.y }
    },
    show: "2d",
    settings: { ...record.settings },
    ...(record.engine ? { engine: { ...record.engine } } : {}),
    updatedAt: input.updatedAt
  });
  const next = attachModel3d(spun, objectId, kept);

  // What the commit funnel will install and check (MainWindow's `prepareDocumentCommit` and `commitChemistryRefusal`):
  // marks carried, cleared of new bonds, normalized, then the guard's own OpenChemLib read-back of every molecule.
  const before = committedNormalForm(document);
  const after = normalizeCommittedDocument(clearElectronMarksOfNewBondsForCommit(document,
    carryElectronMarksWithMovedAtoms(document, next, PRESERVE_CHEMISTRY), PRESERVE_CHEMISTRY), { before: document });
  const guarded = policyChemistryRefusals(PRESERVE_CHEMISTRY, {
    before: document, next, after, normalize: committedNormalForm, markAtoms: committedElectronMarkAtoms, stereoEngine: input.ocl
  }, `apply "${DRAW_MODEL3D_VIEW_LABEL}"`);
  if (guarded.length > 0) return refuse(cannotDraw(chemistryRefusalStatus(guarded)));
  const verify = (present: ChemDraftDocument) => {
    // Normal forms on both sides, as the commit compares them: an app document is already its own.
    assertSpin3dDocumentIdentity(before, present, stereoReference);
    const committed = firstMolecule(present, objectId);
    const check = committed ? readModel3d(committed) : undefined;
    if (check?.status !== "current") {
      throw new Error(`the 3D model would no longer fit the new drawing${check && "reason" in check ? ` (${check.reason})` : ""}`);
    }
  };
  try {
    verify(after);
  } catch (error) {
    return refuse(cannotDraw(error));
  }

  // The perception spelling's notes are not kept: that molfile is never stored (documentWorkflow, flattenNativeMolecule3d),
  // and Spin 3D's commit status replaces them too.
  const notes = [
    unrepresentableStereoNote(prepared.unrepresentableStereoKinds),
    omittedDashedBondNote(molecule, stereoReference)
  ].filter((note): note is string => note !== undefined);
  return {
    status: "drawn",
    document: next,
    verify,
    label: DRAW_MODEL3D_VIEW_LABEL,
    statusLine: spin3dFlattenStatus(outcome.warnings, notes, { done: "Drew the 3D view as a new drawing" }),
    notes,
    warnings: outcome.warnings
  };
}

const AXIS_WORDS: Readonly<Record<Exclude<UnrepresentableStereoKind, "unchecked">, string>> = { allene: "an allene axis", atropisomer: "a biaryl axis" };

/**
 * The axes (allene, biaryl) whose stereochemistry the drawing specifies. OpenChemLib names every axis that could
 * carry stereo, specified or not; a drawing specifies one with a wedge or hash that marks no stereocenter. A new
 * drawing redraws every wedge from the view and has no way to keep an axis, so a specified one is refused, never
 * left to chance. An axis drawn without one keeps Spin 3D's note.
 */
function specifiedStereoAxes(molecule: MoleculeObject, prepared: Spin3dFlattenPreparation): UnrepresentableStereoKind[] {
  if (prepared.unrepresentableStereoKinds.length === 0) return [];
  const centers = prepared.stereoCenterAtomIds;
  const marksAxis = molecule.bonds.some(bond => (bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed")
    && !centers?.has(bond.fromAtomId));
  return marksAxis ? [...prepared.unrepresentableStereoKinds] : [];
}

function firstMolecule(document: ChemDraftDocument, objectId: string): MoleculeObject | undefined {
  const object = document.pages.flatMap(page => page.objects).find(candidate => candidate.id === objectId);
  return object?.type === "molecule" ? object : undefined;
}

/**
 * Page units per ångström of `coords` for the new drawing, by Spin 3D's rule (MainWindow's `spinPlacementFor`): bonds
 * as long as the drawing's are now, whatever size the model is shown at. A drawing that is the projection of a Spin 3D
 * model it holds is measured as projected at that model's angle (`orientedOverlayScale`), so a drawing made from a
 * drawing keeps its size; any other is measured as drawn (`overlayScale`). Spin 3D's scale is per ångström of its own
 * shape, carried to this one by their bond lengths. With no bond to measure, the model's size is all there is.
 */
function spinDrawingScale(
  molecule: MoleculeObject, coords: Float64Array, pairs: readonly (readonly [number, number])[], ocl: Spin3dFlattenOcl, modelUnits: number
): number {
  const points = molecule.atoms.map(({ x, y }) => ({ x, y }));
  const own = medianBondLength3d(coords, pairs);
  if (!(own > 0 && medianBondLength2d(points, pairs) > 0)) return modelUnits;
  const spin = validSpin3dModelFor(molecule, ocl.storedCoordinatesMatchStereo);
  const spinCoords = spin ? spin3dModelCoordsForMolecule(spin, molecule) : undefined;
  if (!spin || !spinCoords) return overlayScale(points, coords, pairs);
  const theirs = medianBondLength3d(spinCoords, pairs);
  const scale = orientedOverlayScale(points, spinCoords, pairs, quatToViewMatrix(spin.orientation));
  return theirs > 0 ? scale * theirs / own : overlayScale(points, coords, pairs);
}

/**
 * Where the page paints the middle of the drawn atoms of the model, or undefined when the page draws the drawing
 * instead. The positions are layout-engine's (`layoutStoredModel3d`), perspective included, laid out as wireframe
 * with every hydrogen so that none is hidden: neither setting moves an atom.
 */
function paintedMiddle(
  document: ChemDraftDocument, objectId: string, shown: MoleculeObject, record: Model3dReadonly<Model3dRecordV1>
): { x: number; y: number } | undefined {
  const page = document.pages.find(candidate => candidate.objects.some(object => object.id === objectId));
  if (!page || !storedModel3dOnPage({ ...page, objects: [shown] })?.models.get(shown)?.hidesDrawing) return undefined;
  // A copy as the key: layout-engine keeps one layout per molecule, and the page's own should stay.
  const layout = layoutStoredModel3d({ ...shown }, { ...record, settings: { ...record.settings, style: "wireframe", hydrogens: "all" } });
  const painted = new Map(layout?.atoms.map(atom => [atom.id, atom]));
  let x = 0, y = 0, count = 0;
  record.atoms.forEach((atom, index) => {
    const at = atom.id === undefined ? undefined : painted.get(String(index));
    if (!at) return;
    x += at.x;
    y += at.y;
    count += 1;
  });
  return count === shown.atoms.length ? { x: x / count, y: y / count } : undefined;
}

/**
 * Spin 3D's placement that puts the new drawing's middle at `target` on the page. Unturned, the frame is the
 * page. A turned molecule turns about the middle of its new frame, which sits `d` from the atoms' middle;
 * Spin 3D's own projection (`projectSpin`) gives `d` before the flatten.
 */
function placementFor(
  molecule: MoleculeObject, coords: Float64Array, quat: Quaternion, scale: number, target: { x: number; y: number }
): ScreenPlacement {
  if (molecule.rotation % 360 === 0) return { centerX: target.x, centerY: target.y, scale };
  const projected = projectSpin(coords, [], quat, { centerX: 0, centerY: 0, scale }).atoms;
  const frame = moleculeGeometryFromAtoms(molecule.atoms.map((atom, index) => ({ ...atom, x: projected[index]!.sx, y: projected[index]!.sy })));
  const d = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
  // `d` turned about the origin, as the page turns the frame.
  const turned = transformPointForObject({ x: -1, y: -1, width: 2, height: 2, rotation: molecule.rotation }, d);
  return { centerX: target.x - d.x + turned.x, centerY: target.y - d.y + turned.y, scale };
}

/** How far the drawn atoms' middle of molecule `objectId` lands from `target` on the page. */
function pageMiss(document: ChemDraftDocument, objectId: string, target: { x: number; y: number }): { x: number; y: number } | undefined {
  const molecule = firstMolecule(document, objectId);
  if (!molecule) return undefined;
  const landed = transformPointForObject(molecule, model3dDrawingCenter(molecule));
  return { x: target.x - landed.x, y: target.y - landed.y };
}
