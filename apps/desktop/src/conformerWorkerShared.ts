/** Types and pure cache keys shared by the worker and its callers. No worker bootstrap effects. */
import { defaultRefineForceField, type ConformerEngineName, type ConformerRefineOptions,
  type Generate3DConformerOptions, type Generate3DConformerResult } from "@chemdraft/chemistry-adapter";
import type { RdkitGenerate3DConformerOptions } from "@chemdraft/rdkit-adapter";
import type { Spin3dEnginePreference } from "./spin3dSettings";
import type { Spin3dTraceEvent } from "./conformerDebug";
import { qualityRefineIterationsFor } from "./spin3dRefineCaps";
import type { HydrogenPlacement } from "./chemistry3d/hydrogens";

/** What a request may carry besides the engines' options. */
export type ConformerWorkOptions = RdkitGenerate3DConformerOptions & {
  /**
   * `false`: only RDKit may make the shape. A failed RDKit embed is answered as failed at once, as is a request
   * when RDKit is unavailable or OpenChemLib is forced, and a cached shape OpenChemLib made after RDKit failed
   * does not serve it. Left out, a failed RDKit embed falls back to OpenChemLib.
   */
  fallback?: boolean;
};

export interface ConformerWorkRequest {
  kind: "generate" | "prefetch" | "warmup" | "cancel" | "place-hydrogens";
  id: number;
  molfile?: string;
  originalAtomCount?: number;
  sessionId?: string;
  /** Conformer refinement options for this request (Spin 3D mode → engine options).
   *  Embedding ignores these (it is force-field-independent and cached by molfile);
   *  only the refinement stage reads `optimize` / `maxMinimiseIterations`. */
  options?: ConformerWorkOptions;
  /** Which embed engine to use (Spin 3D Engine setting). Default "auto". */
  enginePreference?: Spin3dEnginePreference;
  /** `place-hydrogens`: x, y, z of every atom of `molfile`, in Angstrom. They are read, never moved. */
  shape?: Float64Array;
}

export interface ConformerWorkResponse {
  id: number;
  /** `started`: a `generate` left the queue and its engine work (the embed, then the refinement of
   *  that same request) is now running. That work is synchronous and uninterruptible, so a client
   *  cancelling it must terminate the worker; before `started`, a `cancel` request drops the
   *  job from the queue (answered with `complete`). A `prefetch` never posts `started`. Every
   *  generate ends with one terminal stage: `refined`, `error`, `complete`, or `embedded`
   *  with a non-ok status. */
  stage: "started" | "embedded" | "refined" | "error" | "warmed" | "trace" | "complete" | "hydrogens";
  result?: Generate3DConformerResult;
  /** `hydrogens`: the answer to `place-hydrogens`; a failed one answers `error` with its message. */
  hydrogens?: HydrogenPlacement;
  message?: string;
  trace?: Spin3dTraceEvent;
}

/** Force field a given engine will ACTUALLY refine a request with. RDKit honours
 *  MMFF94/UFF (`defaultRefineForceField`); OCL ships only MMFF94 and silently refines with
 *  it regardless, so its effective field is always "mmff94" — keying or labelling an OCL
 *  refine as "uff" would only cause a redundant identical re-minimise on an MMFF94↔UFF toggle. */
export function effectiveRefineForceField(
  options: Generate3DConformerOptions | undefined,
  engine: ConformerEngineName
): NonNullable<ConformerRefineOptions["forceField"]> {
  if (engine === "openchemlib") return "mmff94";
  return defaultRefineForceField(options?.optimize);
}

/**
 * Stable key for a refined result within a single embedded conformer. Embedding is
 * force-field-independent, so the cache holds ONE embed per molfile and memoises the
 * refined coordinates per refinement mode here — switching Fast/Balanced/Quality (or
 * MMFF94↔UFF) reuses the embed and never reuses another mode's refined geometry.
 * `"none"` (Fast) is never stored: it has no refined stage. The key is the engine's
 * EFFECTIVE force field + iteration cap + interfragment flag, so MMFF94 and UFF refines of the same embed don't
 * collide on RDKit, while an OCL embed (MMFF94-only) shares one key across both selections.
 */
export function refinementKeyFor(
  options: RdkitGenerate3DConformerOptions | undefined,
  atomCount: number | undefined,
  engine: ConformerEngineName
): string {
  const optimize = options?.optimize ?? "auto";
  if (optimize === "none") return "none";
  const maxIts = options?.maxMinimiseIterations ?? qualityRefineIterationsFor(atomCount);
  return `${effectiveRefineForceField(options, engine)}:${maxIts}:interfragment=${options?.ignoreInterfragInteractions === false}`;
}
