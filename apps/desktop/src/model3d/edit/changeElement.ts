/**
 * STAND-IN: the agreed contract of the element keys and nothing more, so that the page's side compiles. The other part
 * replaces this file whole.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { DeclaredChange } from "./declaredChange";
import type { EditShape, EditTools, Refusal } from "./editEngine";
import type { EditTimes, GrowNote } from "./growCarbon";
import type { Referred } from "./mirror";

/** What an element key makes of an atom. Synchronous, without RDKit or the engine: asked when the key is pressed. */
export type ElementPlan =
  | { status: "changes" }                    // the atom becomes the element: call changeElement
  | { status: "adds" }                       // a new atom of the element on it: call growCarbon with `element`
  | { status: "same" }                       // it is that element already: nothing to do
  | { status: "refused"; reason: string };

/** `element`: a symbol as the app's key commands name it ("N", "Cl"). `onHydrogen`: the key was pressed on one of its added hydrogens: always a new atom in its place, never "same". */
export function elementPlan(molecule: MoleculeObject, shape: EditShape, atomId: string, element: string, onHydrogen: boolean): ElementPlan {
  void [molecule, shape, atomId, element, onHydrogen];
  throw new Error("not built");
}

export interface ChangeElementInput {
  molecule: MoleculeObject; shape: EditShape; atomId: string; element: string;
  tools: EditTools; signal?: AbortSignal; timeLimitMs?: number;
  /** As in growCarbon. */
  settle?: boolean; onStart?: (start: { molecule: MoleculeObject; shape: EditShape }) => void;
  referred?: Referred;
}

/** The fields mean what they mean in SetBondOrderResult. */
export type ChangeElementResult =
  | { status: "changed"; molecule: MoleculeObject; shape: EditShape; settled?: EditShape; resting: boolean; settleOn: boolean; note?: GrowNote; times: EditTimes;
      gone: readonly number[]; declared: DeclaredChange; mirrored?: { molecule: MoleculeObject; over: readonly string[] } }
  | Refusal;

export function changeElement(input: ChangeElementInput): Promise<ChangeElementResult> {
  void input;
  throw new Error("not built");
}
