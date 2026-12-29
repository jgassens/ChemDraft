import type {
  Model3dEngine, Model3dReadonly, Model3dRecordV1, Model3dSettings, Model3dShow, MoleculeObject
} from "@chemdraft/chem-core";
import type { ConformerInput, Generate3DConformerResult } from "@chemdraft/chemistry-adapter";
import { moleculeBeforeTilt, readModel3d } from "@chemdraft/chem-core";
import { getConformerWorkerClient, type ConformerWorkerClient } from "../conformerClient";
import { SPIN3D_EMBED_CANDIDATES } from "../chemistry3d/settings";
import { assertPullableAtoms, atomPullStandIns } from "../atomPull/engineInput";
import { openAtomPull, type AtomPullOpening, type AtomPullOptions, type AtomPullSession } from "../atomPull/atomPullController";
import { engine3dMoleculeSizeLimitReason, serializeEngine3dMolfile } from "../engine3dSidecar";
import { drawingFittedViewQuaternion, overlayScale } from "../interaction/spinOverlay";
import { placeSpinFragments, spinBondPairs } from "../interaction/spinFragmentPlacement";
import type { HydrogenPlacement } from "../chemistry3d/hydrogens";
import { model3dSessionSeed } from "./record";
import { model3dDrawingView, storedModel3dView, type Model3dDrawingView } from "./view";
import { hasZinc, zincPartnerPairs } from "./zinc";

/** `seed`: the first embed seed; RDKit's default for the first start when left out. */
export type Model3dEmbed = (
  input: ConformerInput & { originalAtomCount: number; seed?: number }, signal: AbortSignal
) => Promise<Generate3DConformerResult>;

/** The seed of a first start; RDKit embeds `SPIN3D_EMBED_CANDIDATES` candidates from it and picks one. */
const EMBED_SEED = 42;
/** A zinc complex's starts: at most this many, and none begun after `ZINC_START_LIMIT_MS`. */
const ZINC_STARTS = 4;
const ZINC_START_LIMIT_MS = 40_000;
/** A settled start keeps a zinc's partners when each lies this far from it, in angstroms. */
const ZINC_PARTNER_RANGE = [1.7, 2.9] as const;

export interface FirstModel3dShapeOptions {
  molecule: MoleculeObject;
  /** Spin 3D's strict drawing check, also used by openAtomPull. */
  checkStereo: (drawn: Float64Array) => string | undefined;
  signal?: AbortSignal;
  /** Worker-backed RDKit embedding unless a test supplies another provider. */
  embed?: Model3dEmbed;
  /** Leave any stored model aside and embed a new shape: the way on when a stored one can't be opened. */
  fresh?: boolean;
  /** Where a zinc complex's starts are settled on trial; openAtomPull unless a test supplies another. */
  openPull?: (options: AtomPullOptions) => Promise<AtomPullOpening>;
  /** What each trial session is opened with besides its molecule, shape, check and pacing (a transport, hydrogens). */
  pullOptions?: Partial<AtomPullOptions>;
  /** Milliseconds on a monotonic clock, for the time a zinc complex's starts may take; `performance.now` by default. */
  clock?: () => number;
}

/** What a stored record holds besides its shape and view, to store it again as the user left it. */
export interface StoredModel3dChoices {
  show: Model3dShow;
  settings: Model3dSettings;
  /** Keys a later version added to the record. */
  extra: Record<string, unknown>;
}

export interface FirstModel3dShape {
  source: "embedded" | "stored";
  /** Drawn atoms in molecule order. A fresh shape has its opening view rotation and fragment placement. */
  coords: Float64Array;
  /** Where the model sits on the drawing as it is now, in the molecule's own frame (before its `rotation`). */
  view: Model3dDrawingView;
  /** Present only for a stored shape. */
  stored?: StoredModel3dChoices;
  /** Stored ordinary hydrogen positions, ready for openAtomPull. */
  givenHydrogens?: HydrogenPlacement;
  /** For a new shape of a molecule that has a stored model: why that one was not used. */
  storedNotUsed?: string;
  /** What made the shape: RDKit's embed for a new one, the stored record's engine for a stored one. */
  engine?: Model3dEngine;
}

export type FirstModel3dShapeResult =
  | { status: "ready"; shape: FirstModel3dShape }
  | {
    status: "unavailable";
    reason: string;
    /** The stored model is what could not be used: asking again with `fresh` makes a new shape. */
    storedUnusable?: true;
  };

const RECORD_KEYS = new Set(["kind", "graphSignature", "atoms", "bonds", "coords3d", "show", "settings", "view", "engine", "updatedAt"]);

/** The Workshop's first shape: a current record, or RDKit's embed without its force-field refinement. */
export async function firstModel3dShape(options: FirstModel3dShapeOptions): Promise<FirstModel3dShapeResult> {
  const { molecule: shown } = options;
  // As Spin 3D's opening fit: one untilted drawing for embedding, fragment placement, scale and stereo.
  const molecule = moleculeBeforeTilt(shown);
  const signal = options.signal ?? new AbortController().signal;
  let storedNotUsed: string | undefined;
  try {
    const tooLarge = engine3dMoleculeSizeLimitReason(molecule);
    if (tooLarge) return { status: "unavailable", reason: tooLarge };
    const molfile = serializeEngine3dMolfile(molecule, []);
    const standing = atomPullStandIns(molecule, molfile);
    assertPullableAtoms(molecule, standing.molfile);
    const stored = readModel3d(shown);
    if (options.fresh) {
      storedNotUsed = stored.status === "none" ? undefined : stored.status === "current" ? "a new shape was asked for" : stored.reason;
    } else if (stored.status === "current") {
      return openStored(shown, stored.model, options.checkStereo);
    } else if (stored.status === "unreadable") {
      return { status: "unavailable", reason: stored.reason, storedUnusable: true };
    } else if (stored.status === "outdated") {
      storedNotUsed = stored.reason;
    }
    if (signal.aborted) return { status: "unavailable", reason: "the view closed" };
    const embed = options.embed ?? conformerWorkerEmbed();
    const start = (seed?: number) => embeddedStart(molecule, molfile, embed, options.checkStereo, signal, seed);
    const first = await start();
    const result = hasZinc(molecule) && !signal.aborted ? await settledZincShape(molecule, first, start, options, signal) : first;
    return result.status === "ready" && storedNotUsed ? { status: "ready", shape: { ...result.shape, storedNotUsed } } : result;
  } catch (error) {
    return { status: "unavailable", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** One embed from `seed` (RDKit's default without one), placed on the drawing and checked against it. */
async function embeddedStart(
  molecule: MoleculeObject, molfile: string, embed: Model3dEmbed, checkStereo: FirstModel3dShapeOptions["checkStereo"],
  signal: AbortSignal, seed?: number
): Promise<FirstModel3dShapeResult> {
  const embedded = await embed({ molfile, originalAtomCount: molecule.atoms.length, ...(seed === undefined ? {} : { seed }) }, signal);
  if (signal.aborted) return { status: "unavailable", reason: "the view closed" };
  if (embedded.embed.status !== "ok") {
    return {
      status: "unavailable",
      reason: embedded.embed.failureReason ?? (embedded.warnings.map(warning => warning.message).join("; ") || "RDKit could not embed a 3D shape")
    };
  }
  const raw = Float64Array.from(embedded.mapping.coords3dByOriginalAtom);
  if (raw.length !== molecule.atoms.length * 3 || !raw.every(Number.isFinite)) {
    return { status: "unavailable", reason: "RDKit did not return three finite coordinates per drawn atom" };
  }
  // The molecule's own frame, as a stored view and the page have it: the page adds the object's `rotation`.
  const points = molecule.atoms.map(({ x, y }) => ({ x, y }));
  const rotation = drawingFittedViewQuaternion(raw, points);
  const { chemicalBondPairs } = spinBondPairs(molecule);
  // Engines can embed disconnected parts at one origin; put each intact part back by its drawn centroid.
  const coords = placeSpinFragments(points, raw, chemicalBondPairs, rotation);
  const refusal = checkStereo(coords.slice());
  if (refusal) return { status: "unavailable", reason: `the shape doesn't match the drawing: ${refusal}` };
  return {
    status: "ready",
    shape: {
      source: "embedded", coords,
      view: model3dDrawingView({ rotation, unitsPerAngstrom: overlayScale(points, coords, chemicalBondPairs), offset: { x: 0, y: 0 } }),
      // The embed only: no force field refined it.
      engine: embedded.engine?.version ? { name: embedded.engine.name, version: embedded.engine.version } : { name: embedded.engine?.name ?? "rdkit" }
    }
  };
}

/**
 * A zinc complex's first shape: some embeds fail, and some starts settle badly (UFF stops on a step that would turn a
 * double bond over, or a partner drifts off its zinc). Each start that embeds is settled in a trial session and taken
 * when UFF ends it as converged or without progress with every zinc's partners still near it; otherwise the next
 * start, from seeds the first start's candidates don't use. None of them accepted, the best settled one is taken (one
 * that kept the partners first). Without an engine the first start that embedded is taken as it is.
 */
async function settledZincShape(
  molecule: MoleculeObject, first: FirstModel3dShapeResult, start: (seed: number) => Promise<FirstModel3dShapeResult>,
  options: FirstModel3dShapeOptions, signal: AbortSignal
): Promise<FirstModel3dShapeResult> {
  const clock = options.clock ?? (() => performance.now());
  const began = clock();
  const pairs = zincPartnerPairs(molecule);
  let best: { shape: FirstModel3dShape; keepsPartners: boolean } | undefined;
  let failure: FirstModel3dShapeResult | undefined;
  let engineAnswered = false;
  for (let n = 0; n < ZINC_STARTS; n += 1) {
    if (n > 0 && clock() - began >= ZINC_START_LIMIT_MS) break;
    const next = n === 0 ? first : await start(EMBED_SEED + n * SPIN3D_EMBED_CANDIDATES).catch((error: unknown): FirstModel3dShapeResult =>
      ({ status: "unavailable", reason: error instanceof Error ? error.message : String(error) }));
    if (signal.aborted) return { status: "unavailable", reason: "the view closed" };
    if (next.status !== "ready") {
      failure ??= next;
      continue;
    }
    const trial = await settleOnTrial(molecule, next.shape, options, signal);
    if (signal.aborted) return { status: "unavailable", reason: "the view closed" };
    if (!trial) {
      if (!engineAnswered) return next;
      continue;
    }
    engineAnswered = true;
    const keepsPartners = pairs.every(([zinc, partner]) => {
      const distance = Math.hypot(...[0, 1, 2].map(axis => trial.drawn[3 * zinc + axis]! - trial.drawn[3 * partner + axis]!));
      return distance >= ZINC_PARTNER_RANGE[0] && distance <= ZINC_PARTNER_RANGE[1];
    });
    const shape = settledShape(molecule, next.shape, trial);
    if (keepsPartners && (trial.stopReason === "converged" || trial.stopReason === "no-progress")) return { status: "ready", shape };
    if (!best || (keepsPartners && !best.keepsPartners)) best = { shape, keepsPartners };
  }
  return best ? { status: "ready", shape: best.shape } : failure ?? { status: "unavailable", reason: "RDKit could not embed a 3D shape" };
}

type TrialEnd = Pick<AtomPullSession["state"], "drawn" | "hydrogens" | "hydrogenParents"> & {
  stopReason?: AtomPullSession["state"]["optimizationStopReason"];
  standInHydrogens: readonly number[];
};

/** UFF's settle of `shape` in a session of its own, closed again before this returns; undefined when none opens. */
async function settleOnTrial(
  molecule: MoleculeObject, shape: FirstModel3dShape, options: FirstModel3dShapeOptions, signal: AbortSignal
): Promise<TrialEnd | undefined> {
  const pull = options.pullOptions ?? {};
  const opening = await (options.openPull ?? openAtomPull)({
    ...pull, molecule, coords: shape.coords, checkStereo: options.checkStereo, signal,
    // No display frames: every chunk follows the one before in a task of its own.
    scheduleFrame: callback => { const timer = setTimeout(callback, 0); return () => clearTimeout(timer); },
    timeouts: { ...pull.timeouts, optimizeAnimationMs: 0 }
  });
  if (opening.status !== "ready") return undefined;
  const { session } = opening;
  const close = () => session.close();
  signal.addEventListener("abort", close, { once: true });
  try {
    if (signal.aborted) return undefined;
    session.optimize();
    const state = await session.whenIdle();
    return {
      drawn: state.drawn.slice(), hydrogens: state.hydrogens.slice(), hydrogenParents: [...state.hydrogenParents],
      stopReason: state.optimizationStopReason, standInHydrogens: session.standInHydrogens
    };
  } finally {
    signal.removeEventListener("abort", close);
    session.close();
  }
}

/** A settled trial as a first shape: its drawn atoms, the view fitted to them, its hydrogens but those on stand-ins. */
function settledShape(molecule: MoleculeObject, start: FirstModel3dShape, trial: TrialEnd): FirstModel3dShape {
  const points = molecule.atoms.map(({ x, y }) => ({ x, y }));
  const coords = trial.drawn;
  const rotation = drawingFittedViewQuaternion(coords, points);
  const { chemicalBondPairs } = spinBondPairs(molecule);
  const hidden = new Set(trial.standInHydrogens);
  const given = { coords: [] as number[], parents: [] as number[] };
  trial.hydrogenParents.forEach((parent, h) => {
    if (hidden.has(molecule.atoms.length + h)) return;
    given.parents.push(parent);
    given.coords.push(trial.hydrogens[3 * h]!, trial.hydrogens[3 * h + 1]!, trial.hydrogens[3 * h + 2]!);
  });
  return {
    ...start, coords,
    view: model3dDrawingView({ rotation, unitsPerAngstrom: overlayScale(points, coords, chemicalBondPairs), offset: { x: 0, y: 0 } }),
    givenHydrogens: { coords: Float64Array.from(given.coords), parents: given.parents }
  };
}

function openStored(
  molecule: MoleculeObject, record: Model3dReadonly<Model3dRecordV1>, checkStereo: FirstModel3dShapeOptions["checkStereo"]
): FirstModel3dShapeResult {
  try {
    const seed = model3dSessionSeed(molecule, record);
    const refusal = checkStereo(seed.coords.slice());
    if (refusal) {
      return { status: "unavailable", reason: `the stored shape doesn't match the drawing: ${refusal}`, storedUnusable: true };
    }
    const extra = Object.fromEntries(Object.entries(record).filter(([key]) => !RECORD_KEYS.has(key)));
    return {
      status: "ready",
      shape: {
        source: "stored", coords: seed.coords, givenHydrogens: seed.givenHydrogens,
        // Never the stored view itself: the drawing may have been turned, flipped, scaled or moved since.
        view: storedModel3dView(molecule, record),
        stored: { show: record.show, settings: { ...record.settings }, extra: structuredClone(extra) as Record<string, unknown> },
        ...(record.engine ? { engine: { ...record.engine } } : {})
      }
    };
  } catch (error) {
    return { status: "unavailable", reason: error instanceof Error ? error.message : String(error), storedUnusable: true };
  }
}

/**
 * The shared worker's embedded stage only; optimize:none means there is no refinement to wait for or cancel.
 * Retried once when another request restarted the worker and failed this one over, as Spin 3D does.
 */
export function conformerWorkerEmbed(
  getClient: () => ConformerWorkerClient | null | undefined = getConformerWorkerClient
): Model3dEmbed {
  return (input, signal) => new Promise((resolve, reject) => {
    let done = false;
    let retried = false;
    let cancel: () => void = () => undefined;
    const finish = (complete: () => void) => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", aborted);
      complete();
    };
    const aborted = () => {
      cancel();
      finish(() => reject(new Error("the view closed")));
    };
    const attempt = () => {
      const client = getClient();
      if (!client) return finish(() => reject(new Error("this window has no worker for RDKit conformers")));
      // A failed-over request still ends (`onEnded`) after the retry has gone out.
      let spent = false;
      const spend = () => !spent && (spent = true);
      cancel = client.generate(input.molfile, input.originalAtomCount, {
        optimize: "none", seed: input.seed ?? EMBED_SEED, embedCandidates: SPIN3D_EMBED_CANDIDATES
      }, "rdkit", {
        onEmbedded: result => { if (spend()) finish(() => resolve(result)); },
        onRefined: () => undefined,
        onError: (message, info) => {
          if (!spend()) return;
          if (info?.workerCrashed && !retried && !done) {
            retried = true;
            attempt();
            return;
          }
          finish(() => reject(new Error(message)));
        },
        onEnded: () => {
          if (spend()) finish(() => reject(new Error("RDKit's conformer request ended before it returned a shape")));
        }
      });
    };
    attempt();
    if (signal.aborted) aborted();
    else if (!done) signal.addEventListener("abort", aborted, { once: true });
  });
}
