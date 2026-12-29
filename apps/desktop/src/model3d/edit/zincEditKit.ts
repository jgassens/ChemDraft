/** Test support, Node only: made-up zinc complexes to edit, their settled models, and a reading of the zinc of its own. */
import type { MoleculeObject } from "@chemdraft/chem-core";
import { generate3DConformerProgressive } from "@chemdraft/rdkit-adapter";
import { atomPullStandIns } from "../../atomPull/engineInput";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { firstModel3dShape } from "../firstShape";
import { ZincDrawing } from "../zincTestKit";
import { budget, engineMolecule, engineShape, split, type EditShape, type EditTools } from "./editEngine";
import { at, cross, dist, dot, sub, unit } from "./geometry";

/** Zn(2+) with two waters and a phenolate whose imine nitrogen (N9) closes a six-ring with it and carries a propyl chain (C10 to C12). */
export function zincImine(): MoleculeObject {
  const d = new ZincDrawing();
  const phenyl = d.ring(200, 260, -90);
  const oxygen = d.atom({ element: "O", x: 148, y: 230, formalCharge: -1 });
  d.bond(phenyl[5]!, oxygen);
  const carbon = d.atom({ element: "C", x: 200, y: 200 });
  d.bond(phenyl[0]!, carbon);
  const nitrogen = d.atom({ element: "N", x: 174, y: 185 });
  d.bond(carbon, nitrogen, "double");
  const chain = [[174, 155], [200, 140], [200, 110]].map(([x, y]) => d.atom({ element: "C", x: x!, y: y! }));
  [nitrogen, ...chain].slice(0, -1).forEach((atom, i) => d.bond(atom, chain[i]!));
  const zinc = d.atom({ element: "Zn", x: 148, y: 200, formalCharge: 2 });
  d.dative(oxygen, zinc);
  d.dative(zinc, nitrogen);
  for (const [x, y] of [[118, 200], [130, 174]]) d.dative(d.atom({ element: "O", x: x!, y: y! }), zinc);
  return d.molecule("zinc-imine");
}

/** Zn(2+) with three waters and a methylamine nitrogen (N5: four different groups) whose arm has a wedge on its second carbon (C8). */
export function zincWithWedge(): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
  for (const [x, y] of [[70, 100], [100, 130], [100, 70]]) d.dative(d.atom({ element: "O", x: x!, y: y! }), zinc);
  const nitrogen = d.atom({ element: "N", x: 130, y: 100 });
  d.dative(nitrogen, zinc);
  d.bond(nitrogen, d.atom({ element: "C", x: 130, y: 70 }));
  const [arm, center, next, last] = [[156, 115], [182, 100], [208, 115], [234, 100]].map(([x, y]) => d.atom({ element: "C", x: x!, y: y! }));
  d.bond(nitrogen, arm!);
  d.bond(arm!, center!);
  d.bond(center!, next!);
  d.bond(next!, last!);
  d.bond(center!, d.atom({ element: "F", x: 182, y: 70 }), "single", { display: { bondStyle: "wedge" } });
  return d.molecule("zinc-wedge");
}

/** Zn(2+) held twice by H2N-CH2-CH2-NH2 (N2, C3, C4, N5) and by two waters: a chelate ring of five. */
export function zincDiamine(): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
  const ring = ([["N", 124, 82], ["C", 153, 91], ["C", 153, 121], ["N", 124, 130]] as const).map(([element, x, y]) => d.atom({ element, x, y }));
  ring.slice(1).forEach((atom, i) => d.bond(ring[i]!, atom));
  for (const donor of [ring[0]!, ring[3]!]) d.dative(donor, zinc);
  for (const [x, y] of [[74, 85], [74, 115]]) d.dative(d.atom({ element: "O", x: x!, y: y! }), zinc);
  return d.molecule("zinc-diamine");
}

/** The drawing as 3D Workshop opens it: RDKit's embed, its hydrogens, settled by the engine. */
export async function zincModel(tools: EditTools, molecule: MoleculeObject): Promise<{ molecule: MoleculeObject; shape: EditShape }> {
  const { signal } = new AbortController();
  const { check } = await tools.checkStereo(molecule, signal);
  const first = await firstModel3dShape({ molecule, checkStereo: check, embed: async ({ seed = 42, ...input }) =>
    (await generate3DConformerProgressive(input, { optimize: "none", seed, embedCandidates: 4 })).embedded });
  if (first.status !== "ready") throw new Error(first.reason);
  const placed = await tools.placeHydrogens!(atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, [])).molfile, first.shape.coords, signal);
  if (placed.status !== "placed") throw new Error("no hydrogens");
  const { coords, parents } = placed.placement;
  const time = budget(60_000);
  try {
    const settled = await engineShape(tools, engineMolecule(molecule, parents), Float64Array.from([...first.shape.coords, ...coords]), time, true);
    return { molecule, shape: split(settled.shape, molecule.atoms.length, parents) };
  } finally {
    time.end();
  }
}

export interface ZincReading { zinc: number; partners: number[]; near: number[]; hands: number[]; closest: number }

/**
 * Each zinc as this shape has it, read here and not by the code under test: the partners drawn, the atoms (hydrogens
 * after the drawn ones) within a bond's length of it, the handedness of its four partners and of each four-bonded nitrogen
 * on it (0 when flat), and its closest atom that is not bound.
 */
export function readZinc(molecule: MoleculeObject, shape: EditShape): ZincReading[] {
  const index = new Map(molecule.atoms.map((atom, i) => [atom.id, i]));
  const n = molecule.atoms.length;
  const full = [...shape.drawn, ...shape.hydrogens];
  const near = (i: number) => molecule.bonds.flatMap(({ fromAtomId, toAtomId }) => {
    const [a, b] = [index.get(fromAtomId)!, index.get(toAtomId)!];
    return a === i ? [b] : b === i ? [a] : [];
  }).sort((a, b) => a - b);
  const hand = (center: number, list: readonly number[]) => {
    const [u, v, w] = list.slice(0, 3).map(i => unit(sub(at(full, i), at(full, center))));
    const value = dot(cross(u!, v!), w!);
    return Math.abs(value) < 0.05 ? 0 : Math.sign(value);
  };
  return molecule.atoms.flatMap((atom, zinc) => {
    if (atom.element !== "Zn") return [];
    const partners = near(zinc);
    const others = Array.from({ length: full.length / 3 }, (_, i) => i).filter(i => i !== zinc);
    const donors = partners.filter(i => molecule.atoms[i]!.element === "N" && near(i).length + shape.hydrogenParents.filter(parent => parent === i).length === 4);
    return [{
      zinc, partners, near: others.filter(i => dist(full, zinc, i) < (i < n ? 2.42 : 1.9)),
      hands: [...(partners.length === 4 ? [hand(zinc, partners)] : []),
        // The zinc, and the drawn groups: a hydrogen's number changes with the edits.
        ...donors.filter(i => near(i).length >= 3).map(i => hand(i, near(i)))],
      closest: Math.min(...others.filter(i => !partners.includes(i)).map(i => dist(full, zinc, i)))
    }];
  });
}
