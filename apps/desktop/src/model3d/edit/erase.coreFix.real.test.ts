import type { MoleculeObject } from "@chemdraft/chem-core";
import { refreshNativeSingleBondGraph } from "@chemdraft/document-workflow-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drawSmiles, fakeEngineTransport, spin3dShape } from "../../atomPull/atomPullTestKit";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { declaredChange, withoutMark } from "./declaredChange";
import { drawingStereo } from "./drawingStereo";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { erase, type EraseResult, type EraseTarget } from "./erase";
import { add, at, cross, dot, sub, unit, type Vec3 } from "./geometry";
import { sides } from "./ledger";
import { graphPieces, pieceTouches, piecesOf } from "./pieces";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 120_000 };
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => resetRdkitForTesting());

type Model = { molecule: MoleculeObject; shape: EditShape };
type Erased = Extract<EraseResult, { status: "erased" }>;

async function removed(now: Model, target: EraseTarget, editTools = tools): Promise<Erased> {
  const result = await erase({ ...now, target, tools: editTools, settle: true, timeLimitMs: 15_000 });
  if (result.status !== "erased") throw new Error(result.reason);
  return result;
}

function onlyMark(molecule: MoleculeObject, id: string): MoleculeObject {
  return { ...molecule, bonds: molecule.bonds.map(bond =>
    bond.id !== id && ["wedge", "hashed"].includes(bond.display?.bondStyle ?? "") ? withoutMark(bond) : bond) };
}

function expectRestored(result: Erased, centers: readonly string[]) {
  const marked = result.molecule.bonds.filter(bond => ["wedge", "hashed"].includes(bond.display?.bondStyle ?? ""));
  expect(marked.map(bond => bond.id).sort()).toEqual([...(result.declared.erased?.marked ?? [])].sort());
  expect(marked).toHaveLength(centers.length);
  for (const center of centers) {
    const own = marked.filter(bond => bond.fromAtomId === center);
    expect(own).toHaveLength(1);
    if (own.length !== 1) continue;
    const reading = drawingStereo(rdkit, onlyMark(result.molecule, own[0]!.id));
    expect(reading.centers.has(center)).toBe(true);
    expect(reading.check(result.settled!.drawn)).toBeUndefined();
  }
}

function expectSeparated({ molecule, shape }: Model) {
  const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
  for (const piece of graphPieces(graph)) expect(pieceTouches(graph, whole(shape), piece)).toBe(false);
}

describe("stereo marks restored after an erase", () => {
  it("adds one mark, whose own reading gives the model's side", LIMIT, async () => {
    const now = await workshopModel(tools, rdkit, "[C@](C)(F)(Cl)Br");
    const center = now.molecule.atoms[0]!.id;
    const methyl = now.molecule.atoms.find(atom => atom.element === "C" && atom.id !== center)!;
    const result = await removed(now, { atomId: methyl.id });
    expectRestored(result, [center]);
  });

  it("gives both centers a new mark when their marked bridge goes", LIMIT, async () => {
    const opening = await workshopModel(tools, rdkit, "F[C@](Cl)(Br)O[C@](Cl)(Br)F");
    const oxygen = opening.molecule.atoms.find(atom => atom.element === "O")!;
    const plain = { ...opening.molecule, bonds: opening.molecule.bonds.map(bond =>
      ["wedge", "hashed"].includes(bond.display?.bondStyle ?? "") ? withoutMark(bond) : bond) };
    const bridge = plain.bonds.filter(bond => [bond.fromAtomId, bond.toAtomId].includes(oxygen.id)).map(bond =>
      bond.fromAtomId === oxygen.id ? { ...bond, fromAtomId: bond.toAtomId, toAtomId: bond.fromAtomId } : bond);
    const centers = bridge.map(bond => bond.fromAtomId);
    const normalized = { ...plain, bonds: plain.bonds.map(bond => bridge.find(each => each.id === bond.id) ?? bond) };
    let now: Model | undefined;
    for (const first of ["wedge", "hashed"] as const) for (const second of ["wedge", "hashed"] as const) {
      const molecule = { ...normalized, bonds: normalized.bonds.map(bond => {
        const style = bond.id === bridge[0]!.id ? first : bond.id === bridge[1]!.id ? second : undefined;
        return style ? { ...bond, display: { ...bond.display, bondStyle: style } } : bond;
      }) };
      const reading = drawingStereo(rdkit, molecule);
      if (centers.every(center => reading.centers.has(center)) && reading.check(opening.shape.drawn) === undefined) {
        now = { molecule, shape: opening.shape };
        break;
      }
    }
    if (!now) throw new Error("no bridge marks state the opening centers");
    const result = await removed(now, { atomId: oxygen.id });
    expectRestored(result, centers);
  });

  it("keeps a silicon center stated", LIMIT, async () => {
    const now = await workshopModel(tools, rdkit, "[Si@](F)(Cl)(Br)C");
    const silicon = now.molecule.atoms.find(atom => atom.element === "Si")!;
    const methyl = now.molecule.atoms.find(atom => atom.element === "C")!;
    const result = await removed(now, { atomId: methyl.id });
    expectRestored(result, [silicon.id]);
  });
});

describe("a second cut", () => {
  it("moves and settles only its own pieces, with the engine and without it", LIMIT, async () => {
    const opening = await workshopModel(tools, rdkit, "CCCCCCCC");
    const first = await removed(opening, { bondId: opening.molecule.bonds[1]!.id });
    const before = { molecule: first.molecule, shape: first.settled! };
    const bond = before.molecule.bonds.find(({ fromAtomId, toAtomId }) =>
      [fromAtomId, toAtomId].sort().join() === [before.molecule.atoms[4]!.id, before.molecule.atoms[5]!.id].sort().join())!;
    const untouched = piecesOf(before.molecule).find(piece => piece.has(before.molecule.atoms[0]!.id))!;
    const failing = { ...tools, transport: () => { throw new Error("engine unavailable"); } };
    for (const [real, editTools] of [[true, tools], [false, failing]] as const) {
      const result = await removed(before, { bondId: bond.id }, editTools);
      expect(result.resting).toBe(real);
      for (const shape of [result.shape, result.settled!]) {
        for (const [i, atom] of before.molecule.atoms.entries()) if (untouched.has(atom.id)) {
          const now = result.molecule.atoms.findIndex(candidate => candidate.id === atom.id);
          expect(shape.drawn.slice(3 * now, 3 * now + 3)).toEqual(before.shape.drawn.slice(3 * i, 3 * i + 3));
        }
        for (const [h, parent] of before.shape.hydrogenParents.entries()) {
          if (untouched.has(before.molecule.atoms[parent]!.id)) {
            expect(shape.hydrogens.slice(3 * h, 3 * h + 3)).toEqual(before.shape.hydrogens.slice(3 * h, 3 * h + 3));
          }
        }
        expectSeparated({ molecule: result.molecule, shape });
      }
    }
  });
});

/** The center of each engine piece of a shape, by the drawn atom that names it. */
function pieceCenters({ molecule, shape }: Model, ids: readonly string[]): Vec3[] {
  const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
  const full = whole(shape);
  const pieces = graphPieces(graph);
  return ids.map(id => {
    const piece = pieces.find(each => each.includes(molecule.atoms.findIndex(atom => atom.id === id)))!;
    return piece.reduce<Vec3>((sum, i) => add(sum, at(full, i), 1 / piece.length), [0, 0, 0]);
  });
}

describe("the piece a cut moves goes away from its old partner", () => {
  const reversed = (now: Model, id: string): Model => ({ ...now, molecule: { ...now.molecule, bonds: now.molecule.bonds.map(bond =>
    bond.id === id ? { ...bond, fromAtomId: bond.toAtomId, toAtomId: bond.fromAtomId } : bond) } });
  const failing = (): EditTools => ({ ...tools, transport: () => { throw new Error("engine unavailable"); } });
  const cases = [
    ["butane in the middle", "CCCC", (m: MoleculeObject) => m.bonds[1]!],
    ["a benzene ring from a long chain", "CCCCCCCCc1ccccc1", (m: MoleculeObject) => m.bonds.find(bond => bond.order !== "double" &&
      [bond.fromAtomId, bond.toAtomId].some(id => m.atoms.find(atom => atom.id === id)!.element === "C" && m.bonds.filter(each =>
        [each.fromAtomId, each.toAtomId].includes(id)).length === 3))!]
  ] as const;

  for (const [name, text, pick] of cases) for (const flip of [false, true]) for (const real of [true, false]) {
    it(`${name}, bond ${flip ? "drawn backward" : "drawn forward"}, ${real ? "real engine" : "failing engine"}`, LIMIT, async () => {
      const opening = await workshopModel(tools, rdkit, text);
      const bond = pick(opening.molecule);
      const now = flip ? reversed(opening, bond.id) : opening;
      const [a, b] = [bond.fromAtomId, bond.toAtomId].map(id => now.molecule.atoms.findIndex(atom => atom.id === id));
      const [from, to] = flip ? [b, a] : [a, b];
      const middle = add(at(now.shape.drawn, from), sub(at(now.shape.drawn, to), at(now.shape.drawn, from)), 0.5);
      const along = unit(sub(at(now.shape.drawn, to), at(now.shape.drawn, from)));
      const result = await removed(now, { bondId: bond.id }, real ? tools : failing());
      for (const shape of [result.shape, result.settled!]) {
        const [first, second] = pieceCenters({ molecule: result.molecule, shape }, [now.molecule.atoms[from]!.id, now.molecule.atoms[to]!.id]);
        expect(dot(sub(first!, middle), along)).toBeLessThan(0);
        expect(dot(sub(second!, middle), along)).toBeGreaterThan(0);
        expectSeparated({ molecule: result.molecule, shape });
      }
    });
  }
});

/** Each molecule of the SMILES embedded alone and set 8 Å from the one before: embedding them together lays them on one another. */
async function apart(text: string): Promise<Model> {
  const coords: number[] = [];
  for (const [k, part] of text.split(".").entries()) {
    const own = await spin3dShape(drawSmiles(rdkit, part));
    for (let i = 0; i < own.length; i += 3) coords.push(own[i]! + 8 * k, own[i + 1]!, own[i + 2]!);
  }
  return workshopModel(tools, rdkit, text, () => Float64Array.from(coords));
}

describe("an atom without bonds", () => {
  const loose = ["C", "N", "O", "[Cl-]"];
  const rest = "C[C@H](F)Cl.C/C=C/C";
  it.each(loose)("erases %s beside a stated center and a stated double bond, leaving them to the digit", LIMIT, async atom => {
    const now = await apart(`${rest}.${atom}`);
    // Last: the engine can't open a model that begins with a bare ion.
    const index = now.molecule.atoms.length - 1;
    const target = now.molecule.atoms[index]!;
    expect(now.molecule.bonds.some(bond => [bond.fromAtomId, bond.toAtomId].includes(target.id))).toBe(false);
    const result = await removed(now, { atomId: target.id });
    expect(result.molecule.atoms.some(each => each.id === target.id)).toBe(false);
    expect(declaredChange(now.molecule, result.molecule, result.declared)).toBeUndefined();
    expect(result.molecule.atoms).toHaveLength(now.molecule.atoms.length - 1);
    for (const shape of [result.shape, result.settled!]) {
      for (const [i, atom] of now.molecule.atoms.entries()) {
        if (atom.id === target.id) continue;
        const place = result.molecule.atoms.findIndex(each => each.id === atom.id);
        expect(shape.drawn.slice(3 * place, 3 * place + 3)).toEqual(now.shape.drawn.slice(3 * i, 3 * i + 3));
      }
      const kept = now.shape.hydrogenParents.flatMap((_, h) => result.gone.includes(h) ? [] : [h]);
      expect(kept).toHaveLength(shape.hydrogenParents.length);
      for (const [k, h] of kept.entries()) expect(shape.hydrogens.slice(3 * k, 3 * k + 3)).toEqual(now.shape.hydrogens.slice(3 * h, 3 * h + 3));
    }
    expect(result.gone).toHaveLength(now.shape.hydrogenParents.filter(parent => parent === index).length);
  });
});

describe("a stated center that no bond left can state", () => {
  /** The bonds of `center` that carry no mark, drawn from their other end: nothing left can start a mark at the center. */
  function theirWay(now: Model, center: string): Model {
    return { ...now, molecule: { ...now.molecule, bonds: now.molecule.bonds.map(bond => bond.toAtomId === center || bond.fromAtomId !== center ||
      ["wedge", "hashed"].includes(bond.display?.bondStyle ?? "") ? bond : { ...bond, fromAtomId: bond.toAtomId, toAtomId: bond.fromAtomId }) } };
  }
  it("goes through and names the center, which still is one", LIMIT, async () => {
    const opening = await workshopModel(tools, rdkit, "[C@](C)(F)(Cl)Br");
    const center = opening.molecule.atoms[0]!.id;
    const marked = opening.molecule.bonds.find(bond => ["wedge", "hashed"].includes(bond.display?.bondStyle ?? ""))!;
    const now = theirWay(opening, center);
    expect(now.molecule.bonds.filter(bond => bond.fromAtomId === center)).toEqual([marked]);
    const result = await removed(now, { bondId: marked.id, litAtomId: marked.toAtomId });
    expect(result.declared.erased?.unstated).toEqual([center]);
    expect(declaredChange(now.molecule, result.molecule, result.declared)).toBeUndefined();
    expect(result.molecule.bonds.some(bond => bond.fromAtomId === center && ["wedge", "hashed"].includes(bond.display?.bondStyle ?? ""))).toBe(false);
    expect(drawingStereo(rdkit, result.molecule).check(result.settled!.drawn)).toBeUndefined();
  });

  it("goes through without a word where the center surely ended: it has two hydrogens now", LIMIT, async () => {
    const opening = await workshopModel(tools, rdkit, "[C@H](F)(Cl)Br");
    const center = opening.molecule.atoms[0]!.id;
    const marked = opening.molecule.bonds.find(bond => ["wedge", "hashed"].includes(bond.display?.bondStyle ?? ""))!;
    const now = theirWay(opening, center);
    const result = await removed(now, { bondId: marked.id, litAtomId: marked.toAtomId });
    expect(result.declared.erased?.unstated).toBeUndefined();
    expect(declaredChange(now.molecule, result.molecule, result.declared)).toBeUndefined();
  });

  it("goes through and names the center when no mark tried reads as stating it", LIMIT, async () => {
    // An engine whose reading finds no stated center in anything smaller than the opening: what RDKit does for S=O or a crowded layout.
    const blind = (opening: number): EditTools => ({ ...tools, checkStereo: async (molecule, signal) => {
      const reading = await tools.checkStereo(molecule, signal);
      return molecule.atoms.length < opening ? { ...reading, centers: new Set<string>() } : reading;
    } });
    const opening = await workshopModel(tools, rdkit, "[C@](C)(F)(Cl)Br");
    const center = opening.molecule.atoms[0]!.id;
    const end = (now: Model) => now.molecule.bonds.find(bond => ["wedge", "hashed"].includes(bond.display?.bondStyle ?? ""))!.toAtomId;
    const result = await removed(opening, { atomId: end(opening) }, blind(opening.molecule.atoms.length));
    expect(result.declared.erased?.unstated).toEqual([center]);
    expect(result.declared.erased?.marked).toBeUndefined();
    expect(declaredChange(opening.molecule, result.molecule, result.declared)).toBeUndefined();
    const two = await workshopModel(tools, rdkit, "[C@H](F)(Cl)Br");
    const ended = await removed(two, { atomId: end(two) }, blind(two.molecule.atoms.length));
    expect(ended.declared.erased?.unstated).toBeUndefined();
  });
});

/** The engine's frames and its answer mirrored (z turned over): every center it gives is turned over. */
const mirroring = (): EditTools => ({ ...tools, transport: () => fakeEngineTransport({ change: (request, messages) => {
  if (request.type !== "optimizeStep" && request.type !== "commit") return;
  for (const message of messages as { coords3dByAtomId?: Record<string, { z: number }>; result?: { coords3dByAtomId?: Record<string, { z: number }> } }[]) {
    for (const owner of [message, message.result]) {
      if (owner?.coords3dByAtomId) owner.coords3dByAtomId = Object.fromEntries(Object.entries(owner.coords3dByAtomId).map(([id, point]) => [id, { ...point, z: -point.z }]));
    }
  }
} }).transport });

/** The handedness of the atom `id`'s first three neighbors in a shape, hydrogens included. */
function hand({ molecule, shape }: Model, id: string): number {
  const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
  const full = whole(shape);
  const i = molecule.atoms.findIndex(atom => atom.id === id);
  const [a, b, c] = graph.neighbors[i]!.map(j => sub(at(full, j), at(full, i)));
  return Math.sign(dot(cross(a!, b!), c!));
}

const plainMarks = (molecule: MoleculeObject): MoleculeObject => ({ ...molecule, bonds: molecule.bonds.map(bond => withoutMark(bond)) });

describe("a settled shape that turns a center over is not kept", () => {
  it("a center with four different groups that loses its only wedge: named, and kept as it was", LIMIT, async () => {
    const opening = await workshopModel(tools, rdkit, "[C@](C)(F)(Cl)Br");
    const center = opening.molecule.atoms[0]!.id;
    const marked = opening.molecule.bonds.find(bond => ["wedge", "hashed"].includes(bond.display?.bondStyle ?? ""))!;
    // Every other bond drawn from its far end: nothing left can start a mark at the center.
    const now = { ...opening, molecule: { ...opening.molecule, bonds: opening.molecule.bonds.map(bond => bond.id === marked.id || bond.fromAtomId !== center
      ? bond : { ...bond, fromAtomId: bond.toAtomId, toAtomId: bond.fromAtomId }) } };
    const result = await removed(now, { bondId: marked.id, litAtomId: marked.toAtomId }, mirroring());
    expect(result.declared.erased?.unstated).toEqual([center]);
    expect(result.note).toBe("engine");
    const start = { molecule: result.molecule, shape: result.shape };
    expect(hand({ molecule: result.molecule, shape: result.settled! }, center)).toBe(hand(start, center));
  });

  it("a center C10 without a mark when C1 is erased", LIMIT, async () => {
    const opening = await workshopModel(tools, rdkit, "CCCCCCCCC[C@H](F)Cl");
    const now = { ...opening, molecule: plainMarks(opening.molecule) };
    const center = now.molecule.atoms[9]!.id;
    expect(drawingStereo(rdkit, now.molecule).check(now.shape.drawn)).toBeUndefined();
    const result = await removed(now, { atomId: now.molecule.atoms[0]!.id }, mirroring());
    expect(result.note).toBe("engine");
    expect(hand({ molecule: result.molecule, shape: result.settled! }, center)).toBe(hand({ molecule: result.molecule, shape: result.shape }, center));
    expect(hand({ molecule: result.molecule, shape: result.shape }, center)).toBe(hand(now, center));
    // On the real engine it settles, the center as it was.
    const settled = await removed(now, { atomId: now.molecule.atoms[0]!.id });
    expect(settled.resting).toBe(true);
    expect(hand({ molecule: settled.molecule, shape: settled.settled! }, center)).toBe(hand(now, center));
  });
});

describe("a squeezed alkene whose reference neighbor goes", () => {
  it("opens the double bond the drawing would now state the other way, and marks the center that lost its wedge", LIMIT, async () => {
    const opening = await workshopModel(tools, rdkit, "F[C@](Cl)(Br)C/C(C)=C/C");
    const m = opening.molecule;
    const [Z, X, A, R2] = [m.atoms[1]!, m.atoms[4]!, m.atoms[5]!, m.atoms[6]!];
    // The only mark on the bond to the atom that goes; the methyl on the double bond turned onto that atom's side.
    const bonds = m.bonds.map(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === [Z.id, X.id].sort().join()
      ? { ...withoutMark(bond), fromAtomId: Z.id, toAtomId: X.id, display: { ...bond.display, bondStyle: "wedge" as const } } : withoutMark(bond));
    const turn = 110 * Math.PI / 180, [dx, dy] = [R2.x - A.x, R2.y - A.y];
    const atoms = m.atoms.map(atom => atom.id === R2.id ? { ...atom, x: A.x + Math.cos(turn) * dx - Math.sin(turn) * dy, y: A.y + Math.sin(turn) * dx + Math.cos(turn) * dy } : atom);
    const molecule = refreshNativeSingleBondGraph(m, atoms, bonds);
    const double = molecule.bonds.find(bond => bond.order === "double")!;
    const reading = drawingStereo(rdkit, molecule);
    expect(reading.doubles.has(double.id)).toBe(true);
    expect(reading.centers.has(Z.id)).toBe(true);
    expect(reading.check(opening.shape.drawn)).toBeUndefined();
    const result = await removed({ molecule, shape: opening.shape }, { atomId: X.id });
    expect(result.declared.erased?.opened).toEqual([double.id]);
    const now = result.molecule.bonds.find(bond => bond.id === double.id)!;
    expect(now).toEqual({ ...molecule.bonds.find(bond => bond.id === double.id)!, stereo: "either" });
    expect(result.declared.erased?.marked).toHaveLength(1);
    expect(result.molecule.bonds.find(bond => bond.id === result.declared.erased!.marked![0])!.fromAtomId).toBe(Z.id);
    expect(drawingStereo(rdkit, result.molecule).check(result.settled!.drawn)).toBeUndefined();
    // The model keeps the side it had.
    const graph = engineMolecule(result.molecule, result.shape.hydrogenParents).graph;
    const row = [...sides(graph, whole(result.shape))].find(([key]) => key.startsWith("double bond"))!;
    expect(sides(graph, whole(result.settled!)).get(row[0])).toBe(row[1]);
  });
});

describe("an amide's nitrogen stays flat", () => {
  /** How far the nitrogen stands out of the plane of its three neighbors, in Angstrom. */
  const lift = ({ molecule, shape }: Model) => {
    const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
    const full = whole(shape);
    const n = molecule.atoms.findIndex(atom => atom.element === "N");
    const [a, b, c] = graph.neighbors[n]!.map(i => at(full, i));
    const normal = unit(cross(sub(b!, a!), sub(c!, a!)));
    return Math.abs(dot(sub(at(full, n), a!), normal));
  };
  it.each([["N-vinylacetamide losing its =CH2", "CC(=O)NC=C"], ["N-ethylacetamide losing its CH3", "CC(=O)NCC"]])("%s", LIMIT, async (_name, text) => {
    const now = await workshopModel(tools, rdkit, text);
    expect(lift(now)).toBeLessThan(0.1);
    const result = await removed(now, { atomId: now.molecule.atoms[5]!.id });
    expect(lift({ molecule: result.molecule, shape: result.shape })).toBeLessThan(0.1);
    expect(lift({ molecule: result.molecule, shape: result.settled! })).toBeLessThan(0.1);
  });
});

describe("no clock and no engine refuse", () => {
  it("isobutane's middle carbon with an engine that fails: three methanes, apart", LIMIT, async () => {
    const now = await workshopModel(tools, rdkit, "CC(C)C");
    const failing = { ...tools, transport: () => { throw new Error("engine unavailable"); } };
    const result = await removed(now, { atomId: now.molecule.atoms[1]!.id }, failing);
    expect(result.molecule.atoms).toHaveLength(3);
    expect(result.note).toBe("engine");
    expect(result.molecule.atoms.map((_, i) => result.shape.hydrogenParents.filter(parent => parent === i).length)).toEqual([4, 4, 4]);
    for (const shape of [result.shape, result.settled!]) expectSeparated({ molecule: result.molecule, shape });
  });

  it("an erase whose time limit is 1 ms", LIMIT, async () => {
    const now = await workshopModel(tools, rdkit, "C1=CC=CC=C1");
    const result = await erase({ ...now, target: { atomId: now.molecule.atoms[0]!.id }, tools, settle: true, timeLimitMs: 1 });
    if (result.status !== "erased") throw new Error(result.reason);
    expect(result.molecule.atoms.map((_, i) => result.shape.hydrogenParents.filter(parent => parent === i).length)).toEqual(drawnHydrogenCounts(result.molecule));
    expect(drawingStereo(rdkit, result.molecule).check(result.settled!.drawn)).toBeUndefined();
  });
});

describe("the gem-dimethyl alkene that loses a methyl", () => {
  it("opens the side its flat drawing would state other than the model shows", LIMIT, async () => {
    const now = await workshopModel(tools, rdkit, "CC(C)=CC");
    const double = now.molecule.bonds.find(bond => bond.order === "double")!;
    const branch = now.molecule.bonds.find(({ fromAtomId, toAtomId }) => [fromAtomId, toAtomId].sort().join() === [now.molecule.atoms[1]!.id, now.molecule.atoms[2]!.id].sort().join())!;
    const result = await removed(now, { bondId: branch.id, litAtomId: now.molecule.atoms[2]!.id });
    expect(result.declared.erased?.opened).toEqual([double.id]);
    expect(result.molecule.bonds.find(each => each.id === double.id)!.stereo).toBe("either");
    const reading = drawingStereo(rdkit, result.molecule);
    expect(reading.doubles.has(double.id)).toBe(false);
    expect(reading.check(result.settled!.drawn)).toBeUndefined();
    // Not asked of declaredChange yet: its check of an opened side reads the old atom numbers in the new molecule.
    expect(result.molecule.bonds.filter(bond => bond.id !== double.id)).toEqual(now.molecule.bonds.filter(bond => bond.id !== double.id && bond.id !== branch.id));
  });
});

describe("a side left unknown on purpose", () => {
  it("stays unknown when the wavy bond at its end goes, though the drawing could state it now", LIMIT, async () => {
    const opening = await workshopModel(tools, rdkit, "CCC(C)=CC");
    const m = opening.molecule;
    const [end, methyl] = [m.atoms[2]!, m.atoms[3]!];
    // Only the wavy bond says the side is unknown: the double bond itself states nothing either way.
    const molecule = refreshNativeSingleBondGraph(m, m.atoms, m.bonds.map(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === [end.id, methyl.id].sort().join()
      ? { ...bond, fromAtomId: end.id, toAtomId: methyl.id, display: { ...bond.display, bondStyle: "wavy" as const } } : bond.order === "double" ? { ...bond, stereo: undefined } : bond));
    const double = molecule.bonds.find(bond => bond.order === "double")!;
    expect(double.stereo).toBeUndefined();
    const reading = drawingStereo(rdkit, molecule);
    expect(reading.doubles.has(double.id)).toBe(false);
    expect(reading.check(opening.shape.drawn)).toBeUndefined();
    const result = await removed({ molecule, shape: opening.shape }, { atomId: methyl.id });
    expect(result.molecule.bonds.find(bond => bond.id === double.id)).toEqual({ ...double, stereo: "either" });
    expect(drawingStereo(rdkit, result.molecule).doubles.has(double.id)).toBe(false);
  });
});
