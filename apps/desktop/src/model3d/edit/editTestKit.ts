/**
 * Test support for 3D editing, Node only: molecules written by hand, hydrogens and an engine to fake them, and the
 * real engine and RDKit for the real tests (whose files must mock "../../rdkitWasmLoader").
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { drawSmiles, fakeEngineTransport, moduleTransport, spin3dShape } from "../../atomPull/atomPullTestKit";
import type { AtomPullHydrogenPlacer } from "../../atomPull/atomPullController";
import { atomPullStandIns } from "../../atomPull/engineInput";
import { placeHydrogensOnShape } from "../../chemistry3d/hydrogens";
import { createPhase4Document, getSelectedMolecule, insertNativeMolfileMolecule, refreshNativeSingleBondGraph } from "../../documentWorkflow";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { drawingStereo } from "./drawingStereo";
import { budget, engineMolecule, engineShape, split, whole, type EditShape, type EditTools } from "./editEngine";
import { add, at, cross, dihedral, norm, sub, turned, unit, type Vec3 } from "./geometry";

/** A drawing from atoms (element, x, y on the page) and bonds (1-based ends, molfile order, molfile stereo). */
export function drawn(atoms: [string, number, number][], bonds: [number, number, number?, number?][], extra = ""): MoleculeObject {
  const n3 = (v: number) => String(v).padStart(3);
  const lines = [
    "", "  hand", "", `${n3(atoms.length)}${n3(bonds.length)}  0  0  0  0  0  0  0  0999 V2000`,
    ...atoms.map(([element, x, y]) => `${(x / 20).toFixed(4).padStart(10)}${(-y / 20).toFixed(4).padStart(10)}${"0.0000".padStart(10)} ${element.padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`),
    ...bonds.map(([a, b, order = 1, stereo = 0]) => `${n3(a)}${n3(b)}${n3(order)}${n3(stereo)}`),
    ...(extra ? [extra] : []), "M  END"
  ];
  const document = insertNativeMolfileMolecule(createPhase4Document(), { x: 400, y: 400 }, lines.join("\n"), "molfile-v2000");
  return getSelectedMolecule(document)!;
}

/** The molecule with its derived chemical fields made fresh from its atoms and bonds, as every flat graph edit makes them. */
export const derivedFresh = (molecule: MoleculeObject): MoleculeObject => refreshNativeSingleBondGraph(molecule, molecule.atoms, molecule.bonds);

/**
 * The derived chemical fields (stored text, its format, the chemistry record: formula, charge, mass) of `molecule` that differ
 * from a fresh derivation of its atoms and bonds; none when the stored result is what its graph says. `fields`: a drawing
 * that was imported keeps its source text as it came, so only its chemistry record is asked.
 */
export function staleFields(molecule: MoleculeObject, fields: readonly ("structureFormat" | "structure" | "chemistry")[] = ["structureFormat", "structure", "chemistry"]): string[] {
  const fresh = derivedFresh(molecule);
  return fields.filter(key => JSON.stringify(molecule[key]) !== JSON.stringify(fresh[key]));
}

/** Hydrogens for every atom that needs some, in a cone opposite its neighbors: enough for a fake engine. */
export const coneHydrogens: AtomPullHydrogenPlacer = async (molfile, shape) => {
  const lines = molfile.split("\n");
  const count = Number(lines[3]!.slice(0, 3));
  const bonds = lines.slice(4 + count, 4 + count + Number(lines[3]!.slice(3, 6))).map(l => [Number(l.slice(0, 3)) - 1, Number(l.slice(3, 6)) - 1, Number(l.slice(6, 9))]);
  const coords: number[] = [];
  const parents: number[] = [];
  for (let i = 0; i < count; i++) {
    const symbol = lines[4 + i]!.slice(31, 34).trim();
    const near = bonds.filter(([a, b]) => a === i || b === i).map(([a, b]) => (a === i ? b : a)!);
    const used = bonds.filter(([a, b]) => a === i || b === i).reduce((sum, [, , order]) => sum + order!, 0);
    const need = Math.max(0, ({ C: 4, N: 3, O: 2 } as Record<string, number>)[symbol]! - used) || 0;
    const back = near.length ? unit(near.reduce<Vec3>((s, j) => add(s, unit(sub(at(shape, j), at(shape, i)))), [0, 0, 0])) : [1, 0, 0] as Vec3;
    const axis: Vec3 = norm(back) < 1e-6 ? [1, 0, 0] : [-back[0], -back[1], -back[2]];
    const side = unit(cross(axis, Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    for (let k = 0; k < need; k++) {
      const turn = turned(Float64Array.from([0, 0, 0, ...axis, ...add(axis, side)]), { axis: [0, 1], moving: [2] }, (2 * Math.PI * k) / need);
      const spread = need === 1 ? axis : unit(add(axis, sub(at(turn, 2), axis), need === 3 ? Math.sqrt(8) : Math.SQRT2));
      coords.push(...add(at(shape, i), spread, 1.09));
      parents.push(i);
    }
  }
  return { status: "placed", placement: { coords: Float64Array.from(coords), parents } };
};

/** Tools on the engine-api's fake engine, one fake per session, so a test can see that each was closed. */
export function fakeTools(): { tools: EditTools; fakes: ReturnType<typeof fakeEngineTransport>[] } {
  const fakes: ReturnType<typeof fakeEngineTransport>[] = [];
  return {
    fakes,
    tools: {
      checkStereo: async () => ({ check: () => undefined, centers: new Set(), doubles: new Set() }), placeHydrogens: coneHydrogens,
      transport: () => { const fake = fakeEngineTransport(); fakes.push(fake); return fake.transport; },
      pull: { engineStatus: async () => undefined }
    }
  };
}

/** A shape for `molecule` with cone hydrogens around given drawn coordinates. */
export async function coneShape(molecule: MoleculeObject, coords: number[]): Promise<EditShape> {
  const molfile = atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, [])).molfile;
  const placed = await coneHydrogens(molfile, Float64Array.from(coords), new AbortController().signal);
  if (placed.status !== "placed") throw new Error("no hydrogens");
  return { drawn: Float64Array.from(coords), hydrogens: placed.placement.coords, hydrogenParents: placed.placement.parents };
}

/** The real engine module, RDKit's hydrogens in this thread, and the strict drawing check. */
export async function realTools(): Promise<{ tools: EditTools; rdkit: RdkitMinimalModule }> {
  const rdkit = await ensureRdkit();
  const placeHydrogens: AtomPullHydrogenPlacer = async (molfile, shape) => ({ status: "placed", placement: placeHydrogensOnShape(rdkit, molfile, shape) });
  return {
    rdkit,
    tools: {
      checkStereo: async molecule => drawingStereo(rdkit, molecule), placeHydrogens,
      transport: moduleTransport, pull: { engineStatus: async () => undefined }
    }
  };
}

/** A molecule from SMILES as the Workshop holds it: Spin 3D's shape (of `seed`: other seeds give other conformers), RDKit's hydrogens, settled by UFF. */
export async function workshopModel(
  tools: EditTools, rdkit: RdkitMinimalModule, smiles: string, given?: (molecule: MoleculeObject) => Float64Array, seed?: number
): Promise<{ molecule: MoleculeObject; shape: EditShape }> {
  const molecule = drawSmiles(rdkit, smiles);
  const coords = given?.(molecule) ?? await spin3dShape(molecule, seed);
  const molfile = atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, [])).molfile;
  const placed = await tools.placeHydrogens!(molfile, coords, new AbortController().signal);
  if (placed.status !== "placed") throw new Error("no hydrogens");
  const time = budget(60_000);
  try {
    const engine = engineMolecule(molecule, placed.placement.parents);
    const settled = await engineShape(tools, engine, Float64Array.from([...coords, ...placed.placement.coords]), time, true);
    return { molecule, shape: split(settled.shape, molecule.atoms.length, placed.placement.parents) };
  } finally {
    time.end();
  }
}

/**
 * A branched alkane RDKit's embedding can't do at this size, and its shape made by hand: an all-anti zigzag backbone
 * of `backbone` carbons with a methyl on every `every`th, standing out of the plane where one of its hydrogens would.
 */
export function branchedAlkane(backbone: number, every: number): { smiles: string; coords: () => Float64Array } {
  const smiles = Array.from({ length: backbone }, (_, i) => i % every === 1 ? "C(C)" : "C").join("");
  const chain = (i: number): Vec3 => [1.26 * i, i % 2 ? 0.89 : 0, 0];
  const coords: number[] = [];
  for (let i = 0; i < backbone; i++) {
    coords.push(...chain(i));
    if (i % every !== 1) continue;
    const out = unit(add(unit(sub(chain(i), chain(i - 1))), unit(sub(chain(i), chain(i + 1)))));
    coords.push(...add(chain(i), unit(add(out, [0, 0, 1], 1.41)), 1.53));
  }
  return { smiles, coords: () => Float64Array.from(coords) };
}

/** The chain `atoms` set all-anti, turning each bond's far side: the stretched shape a ring has to close from. */
export function stretched(molecule: MoleculeObject, shape: EditShape, chain: readonly number[]): EditShape {
  const engine = engineMolecule(molecule, shape.hydrogenParents);
  let full: Float64Array = whole(shape);
  for (let k = 1; k + 2 < chain.length; k++) {
    const [a, b, c, d] = chain.slice(k - 1, k + 3) as [number, number, number, number];
    const moving = sideBeyond(engine.graph.neighbors, c, b);
    full = turned(full, { axis: [b, c], moving }, Math.PI - dihedral(full, a, b, c, d));
  }
  return split(full, molecule.atoms.length, shape.hydrogenParents);
}

function sideBeyond(neighbors: readonly number[][], from: number, but: number): number[] {
  const out = [from];
  const seen = new Set([from, but]);
  for (let k = 0; k < out.length; k++) for (const next of neighbors[out[k]!]!) if (!seen.has(next)) { seen.add(next); out.push(next); }
  return out;
}

/** "chair" when a six-membered ring's torsions alternate in sign, each 40 to 75 degrees; else "other". */
export function ringConformation(shape: Float64Array, ring: readonly number[]): "chair" | "other" {
  const torsions = ring.map((_, k) => dihedral(shape, ...[0, 1, 2, 3].map(j => ring[(k + j) % ring.length]!) as [number, number, number, number]) * 180 / Math.PI);
  const chair = torsions.every((t, k) => Math.abs(t) > 40 && Math.abs(t) < 75 && Math.sign(t) !== Math.sign(torsions[(k + 1) % torsions.length]!));
  return chair ? "chair" : "other";
}
