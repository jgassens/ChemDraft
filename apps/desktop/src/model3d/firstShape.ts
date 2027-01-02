import type {
  Model3dEngine, Model3dReadonly, Model3dRecordV1, Model3dSettings, Model3dShow, MoleculeObject
} from "@chemdraft/chem-core";
import type { ConformerInput, Generate3DConformerResult } from "@chemdraft/chemistry-adapter";
import { chemicalBonds, moleculeBeforeTilt, readModel3d } from "@chemdraft/chem-core";
import type { ConformerWorkOptions } from "../conformerWorkerShared";
import { getConformerWorkerClient, type ConformerWorkerClient } from "../conformerClient";
import { SPIN3D_EMBED_CANDIDATES } from "../chemistry3d/settings";
import { assertPullableAtoms, atomPullStandIns } from "../atomPull/engineInput";
import { engine3dMoleculeSizeLimitReason, serializeEngine3dMolfile } from "../engine3dSidecar";
import { drawingFittedViewQuaternion, overlayScale } from "../interaction/spinOverlay";
import { placeSpinFragments, spinBondPairs } from "../interaction/spinFragmentPlacement";
import type { HydrogenPlacement } from "../chemistry3d/hydrogens";
import { model3dSessionSeed } from "./record";
import { model3dDrawingView, storedModel3dView, type Model3dDrawingView } from "./view";
import { hasZinc } from "./zinc";

/**
 * `seed`: where RDKit's candidates start; left out, `EMBED_SEED`. `fallback: false`: only RDKit may make the shape,
 * never the worker's OpenChemLib one, which leaves out the bonds to zinc.
 */
export type Model3dEmbed = (
  input: ConformerInput & { originalAtomCount: number; seed?: number; fallback?: false }, signal: AbortSignal
) => Promise<Generate3DConformerResult>;

const EMBED_SEED = 42;
/** How many starts a molecule with zinc gets, and how long after the first one another may begin. */
const ZINC_STARTS = 4;
const ZINC_START_LIMIT_MS = 20_000;

export interface FirstModel3dShapeOptions {
  molecule: MoleculeObject;
  /** Spin 3D's strict drawing check, also used by openAtomPull. */
  checkStereo: (drawn: Float64Array) => string | undefined;
  signal?: AbortSignal;
  /** Worker-backed RDKit embedding unless a test supplies another provider. */
  embed?: Model3dEmbed;
  /** Leave any stored model aside and embed a new shape: the way on when a stored one can't be opened. */
  fresh?: boolean;
  /** Milliseconds on a monotonic clock; `performance.now` unless a test supplies another. */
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
    const clock = options.clock ?? (() => performance.now());
    const began = clock();
    const zinc = hasZinc(molecule);
    const start = (seed?: number) => embeddedShape(options, molecule, zinc ? embedMolfile(molecule) : molfile, signal, storedNotUsed, seed, zinc);
    const first = await start();
    if (!zinc || first.status === "ready") return first;
    // RDKit fails on some starts of a zinc complex and not on others; seeds the earlier candidates did not use.
    for (let n = 1; n < ZINC_STARTS && !signal.aborted && clock() - began <= ZINC_START_LIMIT_MS; n += 1) {
      const next = await start(EMBED_SEED + n * SPIN3D_EMBED_CANDIDATES);
      if (next.status === "ready") return next;
    }
    return signal.aborted ? { status: "unavailable", reason: "the view closed" } : first;
  } catch (error) {
    return { status: "unavailable", reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The molfile RDKit embeds a zinc complex from. RDKit takes the geometry of zinc from its charge, and Zn(2+) with four
 * dative bonds comes out linear, which no start can satisfy; written as charge -2, as if every bond were ordinary,
 * it is tetrahedral and embeds at once. A chelated zinc keeps its drawn charge: at -2 RDKit starts its bonds about
 * 0.2 A short, and the engine that settles the shape then refuses its first steps on a tight chelate. The force field
 * ignores the charge, so only this molfile carries it: the drawing, the stored record and the engine's own molfile
 * keep the drawn charge, and with no zinc changed this is the drawn molfile.
 */
function embedMolfile(molecule: MoleculeObject): string {
  const bonds = chemicalBonds(molecule.bonds);
  const zincs = new Set(molecule.atoms.filter(atom => atom.element === "Zn").map(atom => atom.id));
  // Neighbors by atom, leaving out every bond to a zinc: a ligand's own bonds are the only paths that count.
  const next = new Map<string, string[]>();
  const partners = new Map<string, string[]>();
  for (const bond of bonds) {
    for (const [a, b] of [[bond.fromAtomId, bond.toAtomId], [bond.toAtomId, bond.fromAtomId]] as const) {
      const into = zincs.has(a) ? (zincs.has(b) ? undefined : partners) : zincs.has(b) ? undefined : next;
      if (into) into.set(a, [...(into.get(a) ?? []), b]);
    }
  }
  const chelated = (zinc: string): boolean => {
    const held = new Set(partners.get(zinc) ?? []);
    for (const start of held) {
      const seen = new Set([start]);
      for (const id of seen) {
        for (const other of next.get(id) ?? []) seen.add(other);
      }
      if ([...held].some(id => id !== start && seen.has(id))) return true;
    }
    return false;
  };
  const flat = [...zincs].filter(id => !chelated(id));
  if (flat.length === 0) return serializeEngine3dMolfile(molecule, []);
  return serializeEngine3dMolfile({
    ...molecule, atoms: molecule.atoms.map(atom => flat.includes(atom.id) ? { ...atom, formalCharge: -2 } : atom)
  }, []);
}

/** One embed, placed on the drawing and checked against it. */
async function embeddedShape(
  options: FirstModel3dShapeOptions, molecule: MoleculeObject, molfile: string, signal: AbortSignal, storedNotUsed?: string, seed?: number,
  rdkitOnly = false
): Promise<FirstModel3dShapeResult> {
  try {
    const embedded = await (options.embed ?? conformerWorkerEmbed())({
      molfile, originalAtomCount: molecule.atoms.length, ...(seed === undefined ? {} : { seed }), ...(rdkitOnly ? { fallback: false as const } : {})
    }, signal);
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
    // The worker keeps one shape per molfile text, so another start has its seed in the text's comment line.
    const molfile = input.seed === undefined ? input.molfile : input.molfile.replace(/^(.*\n.*\n).*/, `$1seed ${input.seed}`);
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
      const options: ConformerWorkOptions = {
        optimize: "none", seed: input.seed ?? EMBED_SEED, embedCandidates: SPIN3D_EMBED_CANDIDATES,
        ...(input.fallback === false ? { fallback: false } : {})
      };
      cancel = client.generate(molfile, input.originalAtomCount, options, "rdkit", {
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
