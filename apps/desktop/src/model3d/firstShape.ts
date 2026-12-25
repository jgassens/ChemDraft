import type { BuildModel3dInput, Model3dReadonly, Model3dRecordV1, MoleculeObject } from "@chemdraft/chem-core";
import type { ConformerInput, Generate3DConformerResult } from "@chemdraft/chemistry-adapter";
import { readModel3d } from "@chemdraft/chem-core";
import { transformPointForObject } from "@chemdraft/layout-engine";
import { getConformerWorkerClient } from "../conformerClient";
import { SPIN3D_EMBED_CANDIDATES } from "../chemistry3d/settings";
import { assertPullableAtoms, atomPullStandIns } from "../atomPull/engineInput";
import { engine3dMoleculeSizeLimitReason, serializeEngine3dMolfile } from "../engine3dSidecar";
import { drawingFittedViewQuaternion, overlayScale } from "../interaction/spinOverlay";
import { placeSpinFragments, spinBondPairs } from "../interaction/spinFragmentPlacement";
import type { HydrogenPlacement } from "../chemistry3d/hydrogens";
import { model3dSessionSeed } from "./record";

export type Model3dEmbed = (input: ConformerInput & { originalAtomCount: number }, signal: AbortSignal) => Promise<Generate3DConformerResult>;

export interface FirstModel3dShapeOptions {
  molecule: MoleculeObject;
  /** Spin 3D's strict drawing check, also used by openAtomPull. */
  checkStereo: (drawn: Float64Array) => string | undefined;
  signal?: AbortSignal;
  /** Worker-backed RDKit embedding unless a test supplies another provider. */
  embed?: Model3dEmbed;
}

export interface FirstModel3dShape {
  source: "embedded" | "stored";
  /** Drawn atoms in molecule order. A fresh shape has its opening view rotation and fragment placement. */
  coords: Float64Array;
  view: BuildModel3dInput["view"];
  /** Present only for a current stored record. */
  record?: Model3dReadonly<Model3dRecordV1>;
  /** Stored ordinary hydrogen positions, ready for openAtomPull. */
  givenHydrogens?: HydrogenPlacement;
}

export type FirstModel3dShapeResult =
  | { status: "ready"; shape: FirstModel3dShape }
  | { status: "unavailable"; reason: string };

/** The Workshop's first shape: a current record, or RDKit's embed without its force-field refinement. */
export async function firstModel3dShape(options: FirstModel3dShapeOptions): Promise<FirstModel3dShapeResult> {
  const { molecule } = options;
  const signal = options.signal ?? new AbortController().signal;
  try {
    const tooLarge = engine3dMoleculeSizeLimitReason(molecule);
    if (tooLarge) return { status: "unavailable", reason: tooLarge };
    const molfile = serializeEngine3dMolfile(molecule, []);
    const standing = atomPullStandIns(molecule, molfile);
    assertPullableAtoms(molecule, standing.molfile);
    const stored = readModel3d(molecule);
    if (stored.status === "current") {
      const seed = model3dSessionSeed(molecule, stored.model);
      const refusal = options.checkStereo(seed.coords.slice());
      if (refusal) return { status: "unavailable", reason: `the stored shape doesn't match the drawing: ${refusal}` };
      return {
        status: "ready",
        shape: {
          source: "stored", coords: seed.coords, givenHydrogens: seed.givenHydrogens, record: stored.model,
          view: {
            rotation: { ...stored.model.view.rotation }, unitsPerAngstrom: stored.model.view.unitsPerAngstrom,
            offset: { ...stored.model.view.offset }
          }
        }
      };
    }
    if (stored.status === "unreadable") return { status: "unavailable", reason: stored.reason };
    if (signal.aborted) return { status: "unavailable", reason: "the view closed" };
    const embedded = await (options.embed ?? embedInConformerWorker)({ molfile, originalAtomCount: molecule.atoms.length }, signal);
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
    const points = molecule.atoms.map(atom => transformPointForObject(molecule, atom));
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
        view: { rotation, unitsPerAngstrom: overlayScale(points, coords, chemicalBondPairs), offset: { x: 0, y: 0 } }
      }
    };
  } catch (error) {
    return { status: "unavailable", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** The shared worker's embedded stage only; optimize:none means there is no refinement to wait for or cancel. */
async function embedInConformerWorker(input: ConformerInput & { originalAtomCount: number }, signal: AbortSignal): Promise<Generate3DConformerResult> {
  const client = getConformerWorkerClient();
  if (!client) throw new Error("this window has no worker for RDKit conformers");
  return new Promise((resolve, reject) => {
    let done = false;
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
    cancel = client.generate(input.molfile, input.originalAtomCount, {
      optimize: "none", seed: 42, embedCandidates: SPIN3D_EMBED_CANDIDATES
    }, "rdkit", {
      onEmbedded: result => finish(() => resolve(result)),
      onRefined: () => undefined,
      onError: message => finish(() => reject(new Error(message))),
      onEnded: () => finish(() => reject(new Error("RDKit's conformer request ended before it returned a shape")))
    });
    if (signal.aborted) aborted();
    else signal.addEventListener("abort", aborted, { once: true });
  });
}
