import {
  UnknownBondOrderError, attachModel3d, buildModel3dRecord, model3dDrawingCenter, readModel3d, withModel3d,
  type ChemDraftDocument, type FlattenWarning, type Model3dReadonly, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { moleculeGeometryFromAtoms, stereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import { inverseTransformPointForObject, transformPointForObject } from "@chemdraft/layout-engine";
import type { perceiveDoubleBondStereoFromMolfile, perceiveStereoCentersFromMolfile, perceiveUnrepresentableStereo } from "@chemdraft/ocl-adapter";
import type { RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { PRESERVE_CHEMISTRY, chemistryRefusalStatus, policyChemistryRefusals } from "../commitChemistryGuard";
import {
  assertSpin3dDocumentIdentity, attachSpin3dModelFromConformer, carryElectronMarksWithMovedAtoms,
  clearElectronMarksOfNewBondsForCommit, committedElectronMarkAtoms, committedNormalForm, flattenSpunMolecule,
  normalizeCommittedDocument, type FlattenSpunOutcome, type StereoPerceiver
} from "../documentWorkflow";
import type { DoubleBondStereoReader } from "../interaction/doubleBondStereo";
import { quatNormalize, quatToViewMatrix, rotateVectorByQuat, type Quaternion } from "../interaction/rotation3d";
import { Spin3dStereoReference, dropKeptDashedSingleWarning, omittedDativeContactStorageWarning } from "../interaction/spin3dStereo";
import { spinBondPairs } from "../interaction/spinFragmentPlacement";
import { medianBondLength2d, medianBondLength3d, overlayScale, projectSpin, type ScreenPlacement } from "../interaction/spinOverlay";
import type { StereoEngine } from "../stereoReadout";
import { storedModel3dView } from "./view";

// ---------------------------------------------------------------------------------------------
// A new drawing of a molecule from the angle its stored 3D model stands at now: Spin 3D's flatten,
// fed from the record instead of a live session. The projection, wedge rules, stereo read-back and
// identity check are Spin 3D's own (`flattenSpunMolecule`, `assertSpin3dDocumentIdentity`); this file
// only chooses the coordinates, the view and the place, and keeps the model fitted to the new drawing.
// ---------------------------------------------------------------------------------------------

/** The undo entry's name. */
export const DRAW_MODEL3D_VIEW_LABEL = "Draw 3D View";

/** The OpenChemLib readers Spin 3D's flatten and the commit chemistry guard use; the caller loads the module (§13). */
export interface Spin3dFlattenOcl extends StereoEngine {
  perceiveStereoCentersFromMolfile: typeof perceiveStereoCentersFromMolfile;
  perceiveUnrepresentableStereo: typeof perceiveUnrepresentableStereo;
  perceiveDoubleBondStereoFromMolfile: typeof perceiveDoubleBondStereoFromMolfile;
}

export type UnrepresentableStereoKind = "allene" | "atropisomer";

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
 * Spin 3D's reading of the drawing before a flatten, as MainWindow's `flattenSpinView` does it inline: the
 * perception spelling the read-back uses, the true stereocenters, and axial stereo the flat drawing can't
 * show. Perception is best effort, as there: a failure leaves every drawn wedge counted as a center. Throws
 * `UnknownBondOrderError`, which must refuse.
 */
export function prepareSpin3dFlatten(molecule: MoleculeObject, ocl: Spin3dFlattenOcl | undefined): Spin3dFlattenPreparation {
  const notes: string[] = [];
  const prepared: Spin3dFlattenPreparation = {
    unrepresentableStereoKinds: [], notes, perceiveDoubleBondStereo: ocl?.perceiveDoubleBondStereoFromMolfile
  };
  try {
    const molfile = stereoPerceptionMolfile(molecule, notes);
    dropKeptDashedSingleWarning(molecule, notes);
    if (!ocl) return prepared;
    prepared.perceiveStereo = ocl.perceiveStereoCentersFromMolfile;
    const perAtom = ocl.perceiveStereoCentersFromMolfile(molfile);
    if (perAtom.length === molecule.atoms.length) {
      prepared.stereoCenterAtomIds = new Set(molecule.atoms.flatMap((atom, index) => perAtom[index]?.isStereoCenter ? [atom.id] : []));
    }
    const unrepresentable = ocl.perceiveUnrepresentableStereo(molfile);
    if (unrepresentable.alleneAtoms.length > 0) prepared.unrepresentableStereoKinds.push("allene");
    if (unrepresentable.atropisomerBonds.length > 0) prepared.unrepresentableStereoKinds.push("atropisomer");
  } catch (error) {
    if (error instanceof UnknownBondOrderError) throw error;
  }
  return prepared;
}

/** One entry per warning code with a count, so 23 alike centers read as one caveat; undefined with none. */
export function spin3dFlattenWarningSummary(warnings: readonly FlattenWarning[]): { count: number; codes: string } | undefined {
  // Every flatten is a perspective drawing; that note is baseline, not a warning.
  const meaningful = warnings.filter(warning => warning.code !== "perspective-cleanup");
  if (meaningful.length === 0) return undefined;
  const counts = new Map<string, number>();
  for (const warning of meaningful) counts.set(warning.code, (counts.get(warning.code) ?? 0) + 1);
  return {
    count: meaningful.length,
    codes: [...counts].map(([code, count]) => count > 1 ? `${code} ×${count}` : code).join(", ")
  };
}

/** The note for axial stereo the flat drawing can't show; undefined when there is none. */
export function unrepresentableStereoNote(kinds: readonly UnrepresentableStereoKind[]): string | undefined {
  return kinds.length > 0
    ? `note: ${kinds.join(" & ")} stereochemistry isn't captured by the flat drawing (kept in the 3D model; lost on export or a structural edit)`
    : undefined;
}

/** The note for a dashed bond the stored molfile leaves out; undefined when nothing is left out. */
export function omittedDashedBondNote(molecule: MoleculeObject, reference: Pick<Spin3dStereoReference, "omittedContact">): string | undefined {
  return reference.omittedContact ? omittedDativeContactStorageWarning(molecule, reference.omittedContact) : undefined;
}

/**
 * The status line after a flatten, Spin 3D's words by default. `notes` are joined with " — " as there.
 * `done` and `withWarnings` let another command name what it did.
 */
export function spin3dFlattenStatus(
  warnings: readonly FlattenWarning[], notes: readonly (string | undefined)[],
  words: { done: string; withWarnings: (count: number, codes: string) => string } = {
    done: "Flattened to a 2D perspective",
    withWarnings: (count, codes) => `Flattened perspective with ${count} warning(s): ${codes}`
  }
): string {
  const summary = spin3dFlattenWarningSummary(warnings);
  const base = summary ? words.withWarnings(summary.count, summary.codes) : words.done;
  return [base, ...notes.filter((note): note is string => note !== undefined && note !== "")].join(" — ");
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

/** A molecule's bond length relative to Spin 3D's fresh scale beyond which a stored scale is not trusted. */
const TRUSTED_SCALE_FACTOR = 4;

/**
 * A new drawing of molecule `objectId` from the angle its 3D model stands at now, with the model kept on it
 * (`show: "2d"`, same shape and settings, same view when switched back). Never throws for a structure it
 * cannot draw: it refuses with a plain reason and returns `document` itself.
 */
export function drawModel3dView(input: DrawModel3dViewInput): DrawModel3dViewResult {
  const { document, objectId } = input;
  const refuse = (reason: string): DrawModel3dViewResult => ({ status: "refused", document, reason });
  try {
    return drawView(input, refuse);
  } catch (error) {
    return refuse(`The 3D view could not be drawn: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function drawView(input: DrawModel3dViewInput, refuse: (reason: string) => DrawModel3dViewResult): DrawModel3dViewResult {
  const { document, objectId } = input;
  // A patch writes the first object with the id, so that is the molecule or there is none.
  const molecule = document.pages.flatMap(page => page.objects).find(object => object.id === objectId);
  if (molecule?.type !== "molecule") return refuse("There is no molecule to draw.");

  const read = input.record ? readModel3d(withModel3d(molecule, input.record)) : readModel3d(molecule);
  if (read.status === "none") return refuse("This molecule has no 3D model.");
  if (read.status === "unreadable") return refuse(read.reason);
  if (read.status === "outdated") return refuse(`The 3D model no longer matches the drawing: ${read.reason} Make a new model first.`);
  const record = read.model;

  // By id, never by position: the record's order is its own.
  const indexById = new Map(record.atoms.flatMap((atom, index) => atom.id === undefined ? [] : [[atom.id, index] as const]));
  const coords = new Float64Array(molecule.atoms.length * 3);
  for (const [drawn, atom] of molecule.atoms.entries()) {
    const stored = indexById.get(atom.id);
    if (stored === undefined) return refuse(`The 3D model has no atom for the drawn atom ${atom.id}.`);
    for (let axis = 0; axis < 3; axis += 1) coords[3 * drawn + axis] = record.coords3d[3 * stored + axis]!;
  }
  if (!coords.every(Number.isFinite) || record.coords3d.length !== record.atoms.length * 3) {
    return refuse("The 3D model has coordinates that are not finite.");
  }

  let prepared: Spin3dFlattenPreparation;
  try {
    prepared = prepareSpin3dFlatten(molecule, input.ocl);
  } catch (error) {
    return refuse(`The 3D view could not be drawn: ${error instanceof Error ? error.message : String(error)}`);
  }
  let stereoReference: Spin3dStereoReference;
  try {
    stereoReference = new Spin3dStereoReference(input.rdkit, molecule);
  } catch (error) {
    return refuse(`The 3D view could not be drawn: ${error instanceof Error ? error.message : String(error)}`);
  }

  // The model as the page shows it now, in the molecule's own frame (the drawing may have been turned, flipped,
  // scaled or moved since the record was stored).
  const view = storedModel3dView(molecule, record);
  const quat: Quaternion = quatNormalize({ ...view.rotation });
  const viewMatrix = quatToViewMatrix(quat);
  const { chemicalBondPairs } = spinBondPairs(molecule);
  const scale = drawingScale(molecule, coords, chemicalBondPairs, view.unitsPerAngstrom);
  const middle = model3dDrawingCenter(molecule);
  const modelMiddle = { x: middle.x + view.offset.x, y: middle.y + view.offset.y };
  // Alone, the model is replaced where it stands: the drawn atoms' middle as the page paints it. Beside the
  // drawing, the new drawing takes the old drawing's place.
  const target = transformPointForObject(molecule, record.show === "3d"
    ? drawnAtomsOnModel(record, coords, quat, view.unitsPerAngstrom, modelMiddle) : middle);

  const options = {
    stereoCenterAtomIds: prepared.stereoCenterAtomIds, perceiveStereo: prepared.perceiveStereo,
    perceiveDoubleBondStereo: prepared.perceiveDoubleBondStereo, stereoReference
  };
  const flatten = (placement: ScreenPlacement): FlattenSpunOutcome | string => {
    try {
      return flattenSpunMolecule(document, objectId, coords, viewMatrix, { ...options, placement });
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  const placement = placementFor(molecule, coords, quat, scale, target);
  let outcome = flatten(placement);
  if (typeof outcome === "string") return refuse(`The 3D view could not be drawn: ${outcome}`);
  if (outcome.status !== "committed") {
    return refuse(`The 3D view could not be drawn: ${outcome.refusalReasons[0] ?? "the stereochemistry would change"}`);
  }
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
  if (!drawn) return refuse("The 3D view could not be drawn: the molecule is missing after the flatten.");
  // The model where it stood on the page, measured from the new drawing's middle in its new frame.
  const modelOnPage = transformPointForObject(molecule, modelMiddle);
  const modelInFrame = inverseTransformPointForObject(drawn, modelOnPage);
  const newMiddle = model3dDrawingCenter(drawn);
  const extra = Object.fromEntries(Object.entries(record).filter(([key]) => !RECORD_KEYS.has(key)));
  const kept = buildModel3dRecord({
    molecule: drawn,
    atoms: record.atoms, bonds: record.bonds, coords3d: record.coords3d,
    view: {
      rotation: { ...view.rotation }, unitsPerAngstrom: view.unitsPerAngstrom,
      offset: { x: modelInFrame.x - newMiddle.x, y: modelInFrame.y - newMiddle.y }
    },
    show: "2d",
    settings: { ...record.settings },
    ...(record.engine ? { engine: { ...record.engine } } : {}),
    updatedAt: input.updatedAt,
    extra
  });
  const next = attachModel3d(spun, objectId, kept);

  // What the commit funnel will install and check (MainWindow's `prepareDocumentCommit` and `commitChemistryRefusal`):
  // marks carried, cleared of new bonds, normalized, then the guard's own OpenChemLib read-back of every molecule.
  const before = committedNormalForm(document);
  const after = normalizeCommittedDocument(clearElectronMarksOfNewBondsForCommit(document,
    carryElectronMarksWithMovedAtoms(document, next, PRESERVE_CHEMISTRY), PRESERVE_CHEMISTRY));
  const guarded = policyChemistryRefusals(PRESERVE_CHEMISTRY, {
    before: document, next, after, normalize: committedNormalForm, markAtoms: committedElectronMarkAtoms, stereoEngine: input.ocl
  }, `apply "${DRAW_MODEL3D_VIEW_LABEL}"`);
  if (guarded.length > 0) return refuse(`The 3D view could not be drawn: ${chemistryRefusalStatus(guarded)}`);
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
    return refuse(`The 3D view could not be drawn: ${error instanceof Error ? error.message : String(error)}`);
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
    statusLine: spin3dFlattenStatus(outcome.warnings, notes, {
      done: "Drew the 3D view as a new drawing",
      withWarnings: (count, codes) => `Drew the 3D view with ${count} warning(s): ${codes}`
    }),
    notes,
    warnings: outcome.warnings
  };
}

const RECORD_KEYS = new Set(["kind", "graphSignature", "atoms", "bonds", "coords3d", "show", "settings", "view", "engine", "updatedAt"]);

function firstMolecule(document: ChemDraftDocument, objectId: string): MoleculeObject | undefined {
  const object = document.pages.flatMap(page => page.objects).find(candidate => candidate.id === objectId);
  return object?.type === "molecule" ? object : undefined;
}

/**
 * Page units per ångström for the new drawing: the model's own, which began as Spin 3D's fresh scale (drawn
 * bond length over 3D bond length) and scales with the drawing, so the bonds keep their usual length and a
 * drawing made from a drawing does not shrink. A stored scale far from the drawing's is not trusted.
 */
function drawingScale(
  molecule: MoleculeObject, coords: Float64Array, bondPairs: readonly (readonly [number, number])[], units: number
): number {
  const drawn = medianBondLength2d(molecule.atoms, bondPairs);
  const model = medianBondLength3d(coords, bondPairs);
  if (!(drawn > 0 && model > 0)) return units;
  const ratio = units * model / drawn;
  return ratio > 1 / TRUSTED_SCALE_FACTOR && ratio < TRUSTED_SCALE_FACTOR ? units : overlayScale(molecule.atoms, coords, bondPairs);
}

/**
 * Where the page paints the middle of the drawn atoms of the model, in the molecule's own frame: the model is
 * turned about the middle of all its atoms (hydrogens and a label's hidden atoms included) and set at its middle.
 * Orthographic: perspective only enlarges the near side about the same point.
 */
function drawnAtomsOnModel(
  record: Model3dReadonly<Model3dRecordV1>, drawn: Float64Array, quat: Quaternion, units: number, at: { x: number; y: number }
): { x: number; y: number } {
  const pivot = [0, 0, 0], centroid = [0, 0, 0];
  const all = record.coords3d.length / 3, count = drawn.length / 3;
  for (let i = 0; i < all; i += 1) for (let axis = 0; axis < 3; axis += 1) pivot[axis]! += record.coords3d[3 * i + axis]! / all;
  for (let i = 0; i < count; i += 1) for (let axis = 0; axis < 3; axis += 1) centroid[axis]! += drawn[3 * i + axis]! / count;
  const [x, y] = rotateVectorByQuat(quat, [centroid[0]! - pivot[0]!, centroid[1]! - pivot[1]!, centroid[2]! - pivot[2]!]);
  // View y points up; the page's down.
  return { x: at.x + x * units, y: at.y - y * units };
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
