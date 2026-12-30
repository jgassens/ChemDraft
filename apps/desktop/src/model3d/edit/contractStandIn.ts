// STAND-IN, to be thrown away when the parts are joined. The agreed names the other part adds to `changeElement.ts`,
// `growCarbon.ts`, `setBondOrder.ts` and `closeRing.ts`, with their widened types, so that the page type-checks and runs
// before they exist. Each calls the module's function when it has it. On joining, make this file plain re-exports of
// those names (`export { elementPlan, changeElement, type AtomChange } from "./changeElement"` and so on), or point
// the page's imports at the modules and delete it.
import type { MoleculeObject } from "@chemdraft/chem-core";
import * as changeModule from "./changeElement";
import * as closeModule from "./closeRing";
import type { Refusal } from "./editEngine";
import type { EditShape } from "./editEngine";
import * as growModule from "./growCarbon";
import * as orderModule from "./setBondOrder";
import type { BondOrderValue } from "./setBondOrder";

/** `typed`: from the label box, not a key. Without `charge` a typed name leaves no charge of its own; a key keeps the atom's. */
export interface AtomChange { element: string; typed?: true; charge?: number; hydrogens?: number }

export type ChangeElementInput = Omit<changeModule.ChangeElementInput, "element"> & { element: string | AtomChange };
export const elementPlan = (molecule: MoleculeObject, shape: EditShape, atomId: string, change: string | AtomChange,
  onHydrogen: boolean): changeModule.ElementPlan => changeModule.elementPlan(molecule, shape, atomId, change as string, onHydrogen);
export const changeElement = (input: ChangeElementInput): ReturnType<typeof changeModule.changeElement> =>
  changeModule.changeElement(input as changeModule.ChangeElementInput);

export type GrowCarbonInput = growModule.GrowCarbonInput & { charge?: number; dative?: true };
export const growCarbon = (input: GrowCarbonInput): ReturnType<typeof growModule.growCarbon> => growModule.growCarbon(input);

const NOT_BUILT = "dative bonds are not built into the 3D editor yet";
export const dativeGrowthRefusal = (molecule: MoleculeObject, shape: EditShape, atomId: string): string | undefined => {
  const real = (growModule as { dativeGrowthRefusal?: typeof dativeGrowthRefusal }).dativeGrowthRefusal;
  return real ? real(molecule, shape, atomId) : NOT_BUILT;
};

export type DativePlan = { status: "dative"; donorAtomId: string; metalAtomId: string } | { status: "same" } | Refusal;
export const dativePlan = (molecule: MoleculeObject, shape: EditShape, bondId: string): DativePlan => {
  const real = (orderModule as { dativePlan?: typeof dativePlan }).dativePlan;
  return real ? real(molecule, shape, bondId) : { status: "refused", reason: NOT_BUILT };
};
export type SetBondOrderInput = Omit<orderModule.SetBondOrderInput, "order"> & { order?: BondOrderValue | "dative" };
export const setBondOrder = (input: SetBondOrderInput): ReturnType<typeof orderModule.setBondOrder> =>
  orderModule.setBondOrder(input as orderModule.SetBondOrderInput);

export type CloseRingInput = Omit<closeModule.CloseRingInput, "hydrogens"> & { hydrogens: closeModule.CloseRingInput["hydrogens"] | readonly []; dative?: true };
export const closeRing = (input: CloseRingInput): ReturnType<typeof closeModule.closeRing> => closeModule.closeRing(input as closeModule.CloseRingInput);
export const ringPartnerRefusal = (molecule: MoleculeObject, shape: EditShape, fromAtomId: string, toAtomId: string, dative?: true): string | undefined =>
  (closeModule.ringPartnerRefusal as (...args: unknown[]) => string | undefined)(molecule, shape, fromAtomId, toAtomId, dative);
