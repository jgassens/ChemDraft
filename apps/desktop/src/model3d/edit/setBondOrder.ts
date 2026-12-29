/**
 * A stand-in with the agreed signatures of the Bond tool on a bond of the model, written elsewhere at the same time:
 * the page's side type-checks against it, and it is replaced by the real one when the two are joined.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { DeclaredChange } from "./declaredChange";
import type { EditShape, EditTools, Refusal } from "./editEngine";
import type { EditTimes, GrowNote } from "./growCarbon";

export type BondOrderValue = "single" | "double" | "triple";
export type NextBondOrder =
  /** What a click makes of the bond. `skipped`: an order in between that does not fit, and why. `side`: what the model shows for a new double bond that can be cis or trans; left out where it can't be, or where that isn't certain. */
  | { status: "next"; from: BondOrderValue; order: BondOrderValue; skipped?: { order: BondOrderValue; reason: string }; side?: "cis" | "trans" | "either" }
  | { status: "refused"; reason: string };

/** Synchronous and without RDKit or the engine: the page asks it when a bond lights up. */
export function nextBondOrder(_molecule: MoleculeObject, _shape: EditShape, _bondId: string): NextBondOrder {
  throw new Error("not here yet");
}

export interface SetBondOrderInput {
  molecule: MoleculeObject; shape: EditShape; bondId: string;
  /** The next one that fits, by default. */
  order?: BondOrderValue;
  tools: EditTools; signal?: AbortSignal; timeLimitMs?: number;
  /** As in growCarbon. */
  settle?: boolean; onStart?: (start: { molecule: MoleculeObject; shape: EditShape }) => void;
  referred?: (atoms: ReadonlySet<string>, bonds: ReadonlySet<string>) => boolean;
}
export type SetBondOrderResult =
  | {
    status: "set"; molecule: MoleculeObject; order: BondOrderValue; side?: "cis" | "trans" | "either";
    /** The start shown first, and what is kept once settled, as in growCarbon. In both: the hydrogens that stay in their old order, then the new ones. */
    shape: EditShape; settled?: EditShape; resting: boolean; settleOn: boolean; note?: GrowNote; times: EditTimes;
    /** The added hydrogens of the input's shape that the edit took, by index. */
    gone: readonly number[];
    /** What changed, for the final check (`declaredChange`), against the input's drawing or, when mirrored, against `mirrored.molecule`. */
    declared: DeclaredChange;
    /** The drawing with the smaller side mirrored over these bonds first, when the model shows a double bond the other way round. */
    mirrored?: { molecule: MoleculeObject; over: readonly string[] };
  }
  | Refusal;

export function setBondOrder(_input: SetBondOrderInput): Promise<SetBondOrderResult> {
  return Promise.reject(new Error("not here yet"));
}

/** Why `mirrored.molecule` is not exactly `before` mirrored over those bonds, or undefined: made again and compared. */
export function mirrorProblem(_before: MoleculeObject, _mirrored: { molecule: MoleculeObject; over: readonly string[] }): string | undefined {
  throw new Error("not here yet");
}
