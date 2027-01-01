import { chemicalBonds, type MoleculeObject } from "@chemdraft/chem-core";
import { moleculeSourceHasAtomMaps } from "@chemdraft/document-workflow-core";
import { nativeBondOrderResolution, nativeEnhancedStereoAtomIndicators } from "@chemdraft/layout-engine";
import { assertDrawnHydrogenCounts } from "../../atomPull/engineInput";
import { dihedral, orderOf, protectedAxis, ringThrough, withoutDativeToZinc, type EditGraph } from "./geometry";
import { engineMolecule, type EditShape } from "./editEngine";

function hasGroups(molecule: MoleculeObject): boolean {
  const cx = (value: unknown) => typeof value === "string" &&
    /(?:^|,)\s*(?:a|[&o]\d+):\d/.test(value.split("|", 3)[1] ?? "");
  return nativeEnhancedStereoAtomIndicators(molecule).length > 0 ||
    /\bMDLV30\/STE(?:ABS|REL\d*|RAC\d*)\b/i.test(molecule.structure) ||
    cx(molecule.structure) || cx(molecule.compatibility?.unknown?.smiles);
}

/** Synchronous so the snap can apply the same rules before a drag. */
export function openingEngine(molecule: MoleculeObject, shape: EditShape, changesStructure: boolean) {
  const ids = new Set(molecule.atoms.map(a => a.id));
  if (ids.size !== molecule.atoms.length) throw new Error("the molecule has duplicate atom ids");
  if (new Set(molecule.bonds.map(b => b.id)).size !== molecule.bonds.length) throw new Error("the molecule has duplicate bond ids");
  for (const { fromAtomId: a, toAtomId: b } of chemicalBonds(molecule.bonds)) {
    if (!ids.has(a) || !ids.has(b)) throw new Error("a bond has a missing atom");
  }
  if (changesStructure && moleculeSourceHasAtomMaps(molecule)) throw new Error("the edit would lose atom maps");
  if (changesStructure && hasGroups(molecule)) throw new Error("the edit would lose stereo groups");
  const orders = nativeBondOrderResolution(molecule.atoms, molecule.bonds);
  if (orders.unresolvedAromaticBondCount || orders.nonRingAromaticBondCount) throw new Error("the aromatic bonds have no Kekulé structure");
  if (shape.drawn.length !== 3 * ids.size || !shape.drawn.every(Number.isFinite)) throw new Error("the model has missing atom positions");
  if (shape.hydrogenParents.some(i => !Number.isInteger(i) || i < 0 || i >= ids.size)) {
    throw new Error("a hydrogen has no parent atom");
  }
  const engine = engineMolecule(molecule, shape.hydrogenParents);
  assertDrawnHydrogenCounts(molecule, { coords: shape.hydrogens, parents: [...shape.hydrogenParents] }, engine.standIns);
  // A model that exists can be edited: a trans double bond in a ring is no reason (an earlier edit may have made it, strained).
  return engine;
}

export const TRANS_RING = "a trans double bond in a small ring can't be edited in 3D";

/**
 * The double bonds (as "a-b", the lower atom number first) that `shape` holds trans in a ring of eight atoms or more (up to
 * twelve are looked for). Test both ring ligands even when a shorter path around a fused ring exists.
 */
export function transRings(whole: EditGraph, shape: Float64Array): ReadonlySet<string> {
  const graph = withoutDativeToZinc(whole);
  const found = new Set<string>();
  for (const { a, b, order } of graph.bonds) {
    if (order !== "double") continue;
    const ring = ringThrough(graph, a, b);
    if (ring.length >= 3 && ring.length <= 7) continue;
    for (const p of graph.neighbors[a]!) {
      if (p === b || graph.neighbors[p]!.length < 2) continue;
      const away = new Map([[p, 0]]);
      for (const [i, distance] of away) {
        if (distance === 9) break;
        for (const j of graph.neighbors[i]!) if (j !== a && j !== b && !away.has(j)) away.set(j, distance + 1);
      }
      for (const q of graph.neighbors[b]!) {
        if (away.has(q) && Math.abs(dihedral(shape, p, a, b, q)) > Math.PI / 2) found.add(`${Math.min(a, b)}-${Math.max(a, b)}`);
      }
    }
  }
  return found;
}

/**
 * Why `shape` is no sound shape: a trans double bond in a small ring. `already`: those the shape before it held
 * (`transRings`), which are no fault of the new shape.
 */
export function transRing(whole: EditGraph, shape: Float64Array, already?: ReadonlySet<string>): string | undefined {
  for (const key of transRings(whole, shape)) if (!already?.has(key)) return TRANS_RING;
  return undefined;
}

/** Why a change of an order or element makes or ends a bond whose two halves can't turn past each other: its side would come from nowhere, or be lost. */
export const axisProblem = (before: EditGraph, after: EditGraph) => newAxis(before, after) ??
  (before.bonds.some(({ a, b, order }) => order === "single" && protectedAxis(before, a, b) && !protectedAxis(after, a, b))
    ? "the edit would end a protected axis" : undefined);

export function newAxis(before: EditGraph, after: EditGraph): string | undefined {
  for (const { a, b, order } of after.bonds) {
    if (order === "single" && protectedAxis(after, a, b) &&
        (orderOf(before, a, b) !== "single" || !protectedAxis(before, a, b))) return "the edit would create a protected axis";
  }
  return undefined;
}
