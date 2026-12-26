import type {
  Model3dEngine, Model3dReadonly, Model3dRecordV1, Model3dSettings, Model3dShow, MoleculeObject
} from "@chemdraft/chem-core";
import type { ConformerInput, Generate3DConformerResult } from "@chemdraft/chemistry-adapter";
import { moleculeBeforeTilt, readModel3d } from "@chemdraft/chem-core";
import { getConformerWorkerClient, type ConformerWorkerClient } from "../conformerClient";
import { SPIN3D_EMBED_CANDIDATES } from "../chemistry3d/settings";
import { assertPullableAtoms, atomPullStandIns } from "../atomPull/engineInput";
import { engine3dMoleculeSizeLimitReason, serializeEngine3dMolfile } from "../engine3dSidecar";
import { drawingFittedViewQuaternion, overlayScale } from "../interaction/spinOverlay";
import { placeSpinFragments, spinBondPairs } from "../interaction/spinFragmentPlacement";
import type { HydrogenPlacement } from "../chemistry3d/hydrogens";
import { model3dSessionSeed } from "./record";
import { model3dDrawingView, storedModel3dView, type Model3dDrawingView } from "./view";

export type Model3dEmbed = (input: ConformerInput & { originalAtomCount: number }, signal: AbortSignal) => Promise<Generate3DConformerResult>;

export interface FirstModel3dShapeOptions {
  molecule: MoleculeObject;
  /** Spin 3D's strict drawing check, also used by openAtomPull. */
  checkStereo: (drawn: Float64Array) => string | undefined;
  signal?: AbortSignal;
  /** Worker-backed RDKit embedding unless a test supplies another provider. */
  embed?: Model3dEmbed;
  /** Leave any stored model aside and embed a new shape: the way on when a stored one can't be opened. */
  fresh?: boolean;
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
    const embedded = await (options.embed ?? conformerWorkerEmbed())({ molfile, originalAtomCount: molecule.atoms.length }, signal);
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
    const refusal = options.checkStereo(coords.slice());
    if (refusal) return { status: "unavailable", reason: `the shape doesn't match the drawing: ${refusal}` };
    return {
      status: "ready",
      shape: {
        source: "embedded", coords,
        view: model3dDrawingView({ rotation, unitsPerAngstrom: overlayScale(points, coords, chemicalBondPairs), offset: { x: 0, y: 0 } }),
        ...(storedNotUsed ? { storedNotUsed } : {}),
        // The embed only: no force field refined it.
        engine: embedded.engine?.version ? { name: embedded.engine.name, version: embedded.engine.version } : { name: embedded.engine?.name ?? "rdkit" }
      }
    };
  } catch (error) {
    return { status: "unavailable", reason: error instanceof Error ? error.message : String(error) };
  }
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
        optimize: "none", seed: 42, embedCandidates: SPIN3D_EMBED_CANDIDATES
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
