// The 3D edits on the real engine module (a Node stand-in for its worker), with RDKit's hydrogens and the atom-pull
// measurement's stereo judge, as `atomPull/atomPull.real.test.ts` loads them. Models start as the Workshop holds
// them: Spin 3D's shape with RDKit's hydrogens, settled by UFF.
import { createCustomPageLayout, createEmptyDocument, withModel3d, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { changedElements, stereoJudge } from "../../atomPull/atomPullStereoJudge";
import { coordsByAtomId } from "../../atomPull/engineInput";
import { openAtomPull } from "../../atomPull/atomPullController";
import { fakeEngineTransport, manualFrames, moduleTransport, relabel, sameSide, strictStereoCheck } from "../../atomPull/atomPullTestKit";
import * as engine from "./editEngine";
import { nearestHydrogens, closeRing } from "./closeRing";
import { engineMolecule, split, whole, type EditShape, type EditTools } from "./editEngine";
import { realTools, ringConformation, stretched, workshopModel } from "./editTestKit";
import { amideSides, angleFloor, at, bondsAway, cross, dihedral, dist, dot, norm, sideOf, soundShape, sub, turned, unit, VDW, type Vec3 } from "./geometry";
import * as ledger from "./ledger";
import { sides, ledgerChange } from "./ledger";
import * as grow from "./growCarbon";
import { growCarbon } from "./growCarbon";
import { drawingStereo } from "./drawingStereo";
import { onlyExchanged } from "./exchange";
import { LiveEdit3d } from "./liveEdit";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { drawingScale } from "../liveFrame";
import { LIVE_OPEN_MS, LiveModel3d } from "../liveModel";
import { type FakeSession, fakeOpenPull, manualTime, recordingOwner, recordingSurface, settle } from "../liveModelTestKit";
import { model3dDrawingView } from "../view";
import { moveAtom, REST_LIMIT_ANGSTROM } from "./moveAtom";
import { READING_LIMIT_MS } from "./editShape";
import { setBondOrder } from "./setBondOrder";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

// Generous: a cold engine module and RDKit on a slow shared runner. The searches get a long limit of their own so
// that what is tested is the rule, not the machine's speed; the benchmark measures the default limit.
const LIMIT = { timeout: 180_000 };
const SLOW = 30_000;

let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
// Check the very same mapped atoms independently, including candidates that lost on energy.
const comparisons = vi.spyOn(engine, "stereoChange");
// A ring closure keeps a shape only where the ledger of the double bonds and centers is kept (`closeRing`'s `sidesKept`): its passes.
const ledgerChecks = vi.spyOn(ledger, "ledgerChange");
afterEach(() => {
  const passes = comparisons.mock.calls.filter((_, i) => comparisons.mock.results[i]?.value === undefined);
  comparisons.mockClear();
  for (const [before, opening, mapped] of passes) {
    const read = stereoJudge(rdkit, before.input.molfile, opening);
    const after = read(mapped);
    expect(after.has("RDKit")).toBe(false);
    expect(changedElements(read(opening), after)).toEqual([]);
  }
});
afterAll(() => {
  comparisons.mockRestore();
  ledgerChecks.mockRestore();
  resetRdkitForTesting();
  console.log("UFF minima", minima);
});

const minima: Record<string, number> = {};
function sound(molecule: MoleculeObject, shape: EditShape) {
  const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
  const full = whole(shape);
  const record = (key: string, value: number) => { minima[key] = Math.min(minima[key] ?? Infinity, value); };
  for (const [i, list] of graph.neighbors.entries()) {
    const away = bondsAway(graph, i);
    const ray = (j: number) => unit(sub(at(full, j), at(full, i)));
    for (const a of list) for (const b of list) if (a < b) {
      record(`angle ${angleFloor(graph, i, a, b)}`, Math.acos(dot(ray(a), ray(b))) * 180 / Math.PI);
    }
    for (let j = i + 1; j < away.length; j++) {
      if (away[j]! < 2) continue;
      const a = graph.elements[i]!, b = graph.elements[j]!;
      const kind = a === "H" || b === "H" ? "H" : "heavy";
      if (away[j] === 3) record(`1,4 fraction ${kind}`, dist(full, i, j) / (VDW[a]! + VDW[b]!));
      if (away[j]! <= 3) record(`near Å ${kind}`, dist(full, i, j));
      else record(`far fraction ${kind}`, dist(full, i, j) / (VDW[a]! + VDW[b]!));
    }
  }
  return soundShape(graph, full);
}

describe("growCarbon", () => {
  it.each([
    ["ethane", "CC", 0], ["the middle of propane", "CCC", 1], ["toluene's para position", "Cc1ccccc1", 4]
  ] as const)("grows a carbon on %s, keeping every old coordinate", LIMIT, async (_name, smiles, atom) => {
    const { molecule, shape } = await workshopModel(tools, rdkit, smiles);
    const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[atom]!.id, tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "grown") throw new Error(result.reason);
    const n = molecule.atoms.length;
    expect(result.molecule.atoms).toHaveLength(n + 1);
    expect(result.molecule.bonds).toHaveLength(molecule.bonds.length + 1);
    expect(result.molecule.bonds.at(-1)).toMatchObject({ order: "single" });
    expect([result.molecule.bonds.at(-1)!.fromAtomId, result.molecule.bonds.at(-1)!.toAtomId].sort())
      .toEqual([molecule.atoms[atom]!.id, result.newAtomId].sort());
    expect(Array.from(result.shape.drawn.slice(0, 3 * n))).toEqual(Array.from(shape.drawn));
    // Every hydrogen that stays keeps its place exactly, in its order; the new carbon has three.
    const kept = result.shape.hydrogenParents.filter(parent => parent !== n).length;
    expect(kept).toBe(shape.hydrogenParents.length - 1);
    const oldPoints = new Set(Array.from({ length: shape.hydrogenParents.length }, (_, h) => at(shape.hydrogens, h).join()));
    for (let h = 0; h < kept; h++) expect(oldPoints.has(at(result.shape.hydrogens, h).join())).toBe(true);
    expect(result.shape.hydrogenParents.filter(parent => parent === n)).toHaveLength(3);
    expect(dist(whole(result.shape), atom, n)).toBeCloseTo(1.5, 6);
    expect(sound(result.molecule, result.settled!)).toBeUndefined();
  });

  it("refuses neopentane's full center", LIMIT, async () => {
    const { molecule, shape } = await workshopModel(tools, rdkit, "CC(C)(C)C");
    const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[1]!.id, tools, timeLimitMs: SLOW });
    expect(result).toEqual({ status: "refused", reason: "C2 already has all its bonds" });
  });

  // Seed orders of the measuring run that refused for lack of room before (as its random clicks, 14 in a row).
  it.each([
    ["the owner's amine", 1, OWNERS], ["the owner's amine", 3, OWNERS], ["naphthalene", 1, "c1ccc2ccccc2c1"], ["hexane", 1, "CCCCCC"]
  ] as const)("never refuses a click on %s, seed %i, and keeps every side", LIMIT, async (_name, seed, smiles) => {
    let state = seed * 7919;
    const random = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
    let { molecule, shape } = await workshopModel(tools, rdkit, smiles);
    for (let k = 0; k < 14; k++) {
      const place = Math.floor(random() * shape.hydrogenParents.length);
      const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[shape.hydrogenParents[place]!]!.id, place, tools, settle: true });
      if (result.status !== "grown") throw new Error(`click ${k}: ${result.reason}`);
      expect(result.molecule.atoms).toHaveLength(molecule.atoms.length + 1);
      expect(result.molecule.bonds).toHaveLength(molecule.bonds.length + 1);
      expect(sidesKept(molecule, shape, place, result.settled!)).toEqual([]);
      ({ molecule } = result);
      shape = result.settled!;
    }
  });

  it("keeps a start the engine could not settle, and the page's own settle takes up a crowded one", LIMIT, async () => {
    const { molecule, shape } = await workshopModel(tools, rdkit, OWNERS);
    // A hydrogen whose carbon lands on another hydrogen (refused before for lack of room), with no engine to make room.
    const broken = { ...tools, transport: () => fakeEngineTransport({ startThrows: true }).transport };
    const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[shape.hydrogenParents[7]!]!.id, place: 7, tools: broken, settle: true });
    if (result.status !== "grown") throw new Error(result.reason);
    expect(result.note).toBe("engine");
    expect(sidesKept(molecule, shape, 7, result.settled!)).toEqual([]);
    // The plain start, crowded: what is kept where turning bonds can't clear it.
    const kept = result.shape;
    expect(sound(result.molecule, kept)).toMatch(/on top of each other/);
    expect(sidesKept(molecule, shape, 7, kept)).toEqual([]);
    const checkStereo = await strictStereoCheck(result.molecule);
    const frames = manualFrames();
    const opening = await openAtomPull({
      molecule: result.molecule, coords: kept.drawn, checkStereo, placeHydrogens: tools.placeHydrogens, transport: moduleTransport(),
      engineStatus: async () => undefined, scheduleFrame: frames.schedule,
      givenHydrogens: { coords: kept.hydrogens, parents: [...kept.hydrogenParents] }
    });
    if (opening.status !== "ready") throw new Error(opening.reason);
    const { session } = opening;
    session.optimize();
    for (let count = 0; count < 1000 && session.state.phase !== "ready"; count += 1) {
      frames.flush();
      await session.whenQuiet();
    }
    const settled = await session.whenIdle();
    session.close();
    expect(settled.phase).toBe("ready");
    expect(checkStereo(settled.drawn)).toBeUndefined();
    expect(sound(result.molecule, { drawn: settled.drawn, hydrogens: settled.hydrogens, hydrogenParents: kept.hydrogenParents })).toBeUndefined();
  });
});

const OWNERS = "CCc1cccc(c1)C(=O)CN(C(C)(C)C)CC(C)C";

/** What RDKit reads as changed between `shape` and `kept`, in the old atoms: the new carbon in the clicked hydrogen's place. */
function sidesKept(molecule: MoleculeObject, shape: EditShape, place: number, kept: EditShape): string[] {
  const n = molecule.atoms.length;
  const others = shape.hydrogenParents.flatMap((_, h) => h === place ? [] : [h]);
  const mapped = Float64Array.from([...kept.drawn.slice(0, 3 * n),
    ...shape.hydrogenParents.flatMap((_, h) => h === place ? at(kept.drawn, n) : at(kept.hydrogens, others.indexOf(h)))]);
  const read = stereoJudge(rdkit, engineMolecule(molecule, shape.hydrogenParents).input.molfile, whole(shape));
  const after = read(mapped);
  return after.has("RDKit") ? ["RDKit"] : changedElements(read(whole(shape)), after);
}

describe("closeRing", () => {
  it.each([4, 5, 6, 7])("closes a chain of %i carbons end to end into a sound ring", LIMIT, async size => {
    const { molecule, shape } = await workshopModel(tools, rdkit, "C".repeat(size));
    const result = await closeRing({ molecule, shape, hydrogens: nearestHydrogens(shape, 0, size - 1)!, fromAtomId: molecule.atoms[0]!.id, toAtomId: molecule.atoms[size - 1]!.id, tools, timeLimitMs: SLOW });
    if (result.status !== "closed") throw new Error(result.reason);
    expect(result.ringSize).toBe(size);
    expect(result.molecule.bonds).toHaveLength(size);
    expect(result.shape.hydrogenParents).toHaveLength(2 * size);
    expect(sound(result.molecule, result.shape)).toBeUndefined();
    expect(dist(result.shape.drawn, 0, size - 1)).toBeGreaterThan(1.35);
    expect(dist(result.shape.drawn, 0, size - 1)).toBeLessThan(1.65);
    if (size === 6) expect(ringConformation(result.shape.drawn, [0, 1, 2, 3, 4, 5])).toBe("chair");
  });

  it("closes hexane from all-anti, ends far apart, as a sound ring or not at all", LIMIT, async () => {
    const model = await workshopModel(tools, rdkit, "CCCCCC");
    const shape = stretched(model.molecule, model.shape, [0, 1, 2, 3, 4, 5]);
    expect(dist(shape.drawn, 0, 5)).toBeGreaterThan(6);
    const result = await closeRing({ molecule: model.molecule, shape, hydrogens: nearestHydrogens(shape, 0, 5)!, fromAtomId: model.molecule.atoms[0]!.id, toAtomId: model.molecule.atoms[5]!.id, tools, timeLimitMs: SLOW });
    if (result.status === "closed") {
      expect(sound(result.molecule, result.shape)).toBeUndefined();
      expect(dist(result.shape.drawn, 0, 5)).toBeLessThan(1.65);
    } else {
      expect(result.reason).toMatch(/no sound ring/);
    }
  });

  it("refuses a bond that is there already", LIMIT, async () => {
    const { molecule, shape } = await workshopModel(tools, rdkit, "CCCC");
    const result = await closeRing({ molecule, shape, hydrogens: nearestHydrogens(shape, 1, 2)!, fromAtomId: molecule.atoms[1]!.id, toAtomId: molecule.atoms[2]!.id, tools });
    expect(result).toEqual({ status: "refused", reason: "the two atoms are bonded already" });
  });
});

const DIRECTIONS: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

describe("moveAtom", () => {
  it("moves octane's end, third and middle carbon by the rule, and never changes the structure", LIMIT, async () => {
    const { molecule, shape } = await workshopModel(tools, rdkit, "CCCCCCCC");
    let moved = 0;
    for (const atom of [0, 2, 3]) {
      for (const direction of DIRECTIONS) {
        const release = sub(at(shape.drawn, atom), direction.map(v => -2 * v) as Vec3);
        const result = await moveAtom({ molecule, shape, atomId: molecule.atoms[atom]!.id, release, tools, timeLimitMs: SLOW });
        const label = `C${atom + 1} toward ${direction.join(",")}`;
        expect(result.startDistance, label).toBeCloseTo(2, 9);
        if (result.status === "back") continue;
        moved += 1;
        expect(result.shape.hydrogenParents, label).toEqual(shape.hydrogenParents);
        expect(sound(molecule, result.shape), label).toBeUndefined();
        const winner = result.candidates.find(c => c.name === result.winner)!;
        expect(winner.distance!, label).toBeLessThan(result.startDistance);
        expect(norm(sub(at(result.shape.drawn, atom), release)), label).toBeCloseTo(winner.distance!, 9);
        // The rule: a nearer shape that leaves the rest where it was beats every shape that doesn't.
        const nearerStill = result.candidates.filter(c => c.distance !== undefined && c.distance < result.startDistance - 0.05 && c.restMoved! < REST_LIMIT_ANGSTROM);
        if (nearerStill.length) {
          expect(winner.restMoved!, label).toBeLessThan(REST_LIMIT_ANGSTROM);
          expect(winner.distance, label).toBe(Math.min(...nearerStill.map(c => c.distance!)));
        }
      }
    }
    expect(moved).toBeGreaterThan(6);
  });

  it("keeps a trans amide trans (N-methylacetamide)", LIMIT, async () => {
    const { molecule, shape } = await workshopModel(tools, rdkit, "CC(=O)NC");
    const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
    const sides = amideSides(graph, whole(shape));
    // Trans: the two carbons across the C-N bond from each other, so the methyl on nitrogen is on the oxygen's side.
    expect(sides[0]).toBe(true);
    for (const atom of [0, 4]) {
      for (const direction of DIRECTIONS) {
        const release = sub(at(shape.drawn, atom), direction.map(v => -2.5 * v) as Vec3);
        const result = await moveAtom({ molecule, shape, atomId: molecule.atoms[atom]!.id, release, tools, timeLimitMs: SLOW });
        if (result.status === "moved") expect(amideSides(graph, whole(result.shape))).toEqual(sides);
      }
    }
  });
});

it("grows either end hydrogen of propene with matching E and Z drawings", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "CC=C");
  const signs = [];
  for (const [place, parent] of shape.hydrogenParents.entries()) {
    if (parent !== 2) continue;
    const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[2]!.id, place, tools, settle: true });
    if (result.status !== "grown") throw new Error(result.reason);
    const strict = await strictStereoCheck(result.molecule);
    expect(strict(result.shape.drawn)).toBeUndefined();
    expect(strict(result.settled!.drawn)).toBeUndefined();
    const flat = result.molecule.atoms.flatMap(a => [a.x, a.y, 0]);
    const side = (p: ArrayLike<number>) => sameSide(p, [0, 1, 2, 3]);
    expect(side(flat)).toEqual(side(result.settled!.drawn));
    signs.push(side(flat));
    expect(sound(result.molecule, result.settled!)).toBeUndefined();
  }
  expect(signs.sort()).toEqual([-1, 1]);
});

it("states a new E/Z double bond in the drawing, as the model has it, even where the first place on the page is in line (2)", async () => {
  const { molecule: drawnAnywhere, shape } = await workshopModel(tools, rdkit, "CC=C");
  // At the page's top edge: the drawing's own places above it are off the page, and the one left is in line.
  const points = [[67, 39], [78, 20], [100, 20]] as const;
  const molecule = { ...drawnAnywhere, x: 61, y: 14, atoms: drawnAnywhere.atoms.map((atom, i) => ({ ...atom, x: points[i]![0], y: points[i]![1] })) };
  const page = { width: 400, height: 400 };
  const double = molecule.bonds.find(bond => bond.order === "double")!.id;
  for (const [place, parent] of shape.hydrogenParents.entries()) {
    if (parent !== 2) continue;
    const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[2]!.id, place, tools, settle: true, page });
    if (result.status !== "grown") throw new Error(result.reason);
    const reading = drawingStereo(rdkit, result.molecule);
    expect(reading.doubles.has(double)).toBe(true);
    expect(reading.check(result.shape.drawn)).toBeUndefined();
    expect(reading.check(result.settled!.drawn)).toBeUndefined();
  }
  // No side to state at a =CH2 end: isobutylene's methyl grows where the drawing likes.
  const { molecule: other, shape: otherShape } = await workshopModel(tools, rdkit, "CC(C)=C");
  const grown = await growCarbon({ molecule: other, shape: otherShape, atomId: other.atoms[0]!.id, tools, settle: true, page });
  expect(grown.status).toBe("grown");
});

it("grows a queued click on the very hydrogen it was made on after the edit ahead turned the chain (1)", LIMIT, async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "OCc1cccc(c1)C(=O)CN(C(C)(C)C)CC(C)C");
  const n = molecule.atoms.length;
  // The first engine opening fails: the edit ahead settles from a start with single bonds turned clear.
  let starts = 0;
  const failingFirst: EditTools = { ...tools, transport: () => {
    const inner = tools.transport!();
    return { ...inner, start: async (...args: Parameters<typeof inner.start>) => {
      if (starts++ === 0) throw new Error("the worker could not be created");
      return inner.start(...args);
    } };
  } };
  const grows = vi.spyOn(grow, "growCarbon");
  try {
    const t = await opened(molecule, shape, failingFirst);
    const press = (record: number) => {
      const at = t.drawing.last()!.atoms.find(candidate => candidate.id === String(record))!;
      expect(t.live.press({ pointerId: 1, x: at.x, y: at.y, pointerType: "mouse" })).toBe("held");
      t.live.release(1);
    };
    const [ahead, chosen] = [6, 2];
    const parent = shape.hydrogenParents[chosen]!;
    press(n + ahead);
    press(n + chosen);
    for (let round = 0; round < 4000 && t.adds() < 2; round += 1) {
      await new Promise(resolve => setTimeout(resolve, 1));
      t.time.frame();
    }
    expect(t.adds(), t.statuses.at(-1)).toBe(2);
    const second = grows.mock.calls[1]![0];
    expect(second.atomId).toBe(molecule.atoms[parent]!.id);
    // The same hydrogen: the same hand at its atom, though the chain turned under it.
    const [a, b] = engineMolecule(molecule, shape.hydrogenParents).graph.neighbors[parent]!.filter(i => i < n);
    const hand = (full: Float64Array, h: number) => Math.sign(dot(sub(at(full, a!), at(full, parent)),
      cross(sub(at(full, b!), at(full, parent)), sub(at(full, h), at(full, parent)))));
    expect(hand(whole(second.shape), second.molecule.atoms.length + second.place!)).toBe(hand(whole(shape), n + chosen));
    const result = await grows.mock.results[1]!.value as Awaited<ReturnType<typeof growCarbon>>;
    if (result.status !== "grown") throw new Error(result.reason);
    expect(hand(whole(result.settled!), n + 1)).toBe(hand(whole(shape), n + chosen));
    t.live.dispose();
  } finally {
    grows.mockRestore();
  }
});

/** The live model open at rest on a page, with the Bond tool's editor on `editTools` and a window that keeps each commit. */
async function opened(start: MoleculeObject, shape: EditShape, editTools: EditTools) {
  const time = manualTime();
  const drawing = recordingSurface();
  const owner = recordingOwner();
  const sessions: FakeSession[] = [];
  const empty = createEmptyDocument({ title: "Edit", now: "2026-12-28T08:00:00.000Z", pageId: "p" });
  const xs = start.atoms.map(atom => atom.x), ys = start.atoms.map(atom => atom.y);
  const [dx, dy] = [300 - Math.min(...xs), 300 - Math.min(...ys)];
  let current: MoleculeObject = { ...start, x: start.x + dx, y: start.y + dy, atoms: start.atoms.map(atom => ({ ...atom, x: atom.x + dx, y: atom.y + dy })) };
  let document: ChemDraftDocument = {
    ...empty, pages: [{ ...empty.pages[0]!, width: 1200, height: 1200, layout: createCustomPageLayout(1200, 1200, "css-px"), objects: [current] }]
  };
  const live = new LiveModel3d({
    molecule: current, owner: owner.owner, surface: drawing.surface, clock: time.clock, scheduleFrame: time.schedule,
    firstShape: async () => ({ status: "ready", shape: {
      source: "embedded", coords: shape.drawn.slice(), givenHydrogens: { coords: shape.hydrogens.slice(), parents: [...shape.hydrogenParents] },
      view: model3dDrawingView({ rotation: quatFromAxisAngle([1, 0.2, 0], 0.3), unitsPerAngstrom: drawingScale(current, shape.drawn), offset: { x: 0, y: 0 } })
    } }),
    openPull: fakeOpenPull(sessions), stereoCheck: async () => () => undefined
  });
  live.setShow("3d");
  await settle();
  time.frame(0);
  time.frame(LIVE_OPEN_MS + 10);
  sessions.at(-1)?.converge();
  time.frame();
  const store = (molecule: MoleculeObject) => {
    current = molecule;
    document = { ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] };
    live.update(molecule);
  };
  // Every hydrogen drawn, so that a click can take one.
  const record = owner.records.at(-1)!.record;
  store(withModel3d(current, { ...record, settings: { ...record.settings, hydrogens: "all" } }));
  time.frame();
  let adds = 0;
  live.setEditor(host => new LiveEdit3d(host, {
    tools: editTools, document: () => document,
    commit: (update, _label, _structure, check) => {
      const next = update(document);
      check(next);
      document = next;
      adds += 1;
      store(next.pages[0]!.objects[0] as MoleculeObject);
      return true;
    }
  }));
  time.frame();
  return { live, time, drawing, statuses: owner.statuses, adds: () => adds };
}

it("takes a methyl beside a newly meaningful 2-propanol wedge only where the model shows what it says", async () => {
  const model = await workshopModel(tools, rdkit, "CC(O)C");
  for (const i of [0, 3]) {
    const results = [];
    for (const bondStyle of ["wedge", "hashed"] as const) {
      const molecule: MoleculeObject = { ...model.molecule, bonds: model.molecule.bonds.map((bond, j) =>
        j === 1 ? { ...bond, display: { bondStyle } } : bond) };
      const result = await growCarbon({ molecule, shape: model.shape, atomId: molecule.atoms[i]!.id, tools, settle: true });
      if (result.status === "grown") expect(result.molecule.bonds[1]!.display?.bondStyle).toBe(bondStyle);
      results.push(result.status === "grown" ? "grown" : result.reason);
    }
    expect(results.sort()).toEqual(["grown", expect.stringMatching(/^the model doesn't match the new drawing: the stereocenter/)]);
  }
});

it("takes a carbon that ends a center elsewhere and the one that makes it a center again, the wedge as it was", LIMIT, async () => {
  const made = await workshopModel(tools, rdkit, "C[C@H](F)CC");
  // RDKit's layout wedges the bond to C1; here the wedge goes to F, so that C1 carries none.
  const [c2, f] = [made.molecule.atoms[1]!.id, made.molecule.atoms[2]!.id];
  const model = (["wedge", "hashed"] as const).map((bondStyle): typeof made => ({ ...made, molecule: { ...made.molecule, bonds: made.molecule.bonds.map(bond =>
    [bond.fromAtomId, bond.toAtomId].includes(f) ? { ...bond, fromAtomId: c2, toAtomId: f, display: { bondStyle } }
      : { ...bond, display: undefined }) } })).find(each => !drawingStereo(rdkit, each.molecule).check(each.shape.drawn))!;
  const handed = (molecule: MoleculeObject, shape: EditShape) => sides(engineMolecule(molecule, shape.hydrogenParents).graph, whole(shape)).get("center C2");
  const center = model.molecule.atoms[1]!.id;
  let { molecule, shape } = model;
  let atomId = molecule.atoms[0]!.id;
  for (const meaningful of [false, true]) {
    const result = await growCarbon({ molecule, shape, atomId, tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "grown") throw new Error(result.reason);
    ({ molecule, newAtomId: atomId } = result);
    shape = result.settled!;
    expect(molecule.bonds.slice(0, model.molecule.bonds.length)).toEqual(model.molecule.bonds);
    expect(handed(molecule, shape)).toBe(handed(model.molecule, model.shape));
    expect(drawingStereo(rdkit, molecule).centers.has(center)).toBe(meaningful);
    expect(drawingStereo(rdkit, molecule).check(shape.drawn)).toBeUndefined();
  }
});

it("refuses a mirrored opening at a drawn wedge in all three edits", async () => {
  const model = await workshopModel(tools, rdkit, "CC[C@H](O)CCF");
  const { molecule } = model;
  const mirror = (v: number, i: number) => i % 3 ? v : -v;
  const shape = { ...model.shape, drawn: model.shape.drawn.map(mirror), hydrogens: model.shape.hydrogens.map(mirror) };
  const atomId = molecule.atoms[0]!.id;
  const input = { molecule, shape, tools, atomId };
  for (const result of [await growCarbon(input), await moveAtom({ ...input, release: [0, 0, 1] }),
    await closeRing({ ...input, hydrogens: nearestHydrogens(shape, 0, 5)!, fromAtomId: atomId, toAtomId: molecule.atoms[5]!.id })]) {
    expect(result).toMatchObject({ reason: expect.stringMatching(/doesn't match the drawing/) });
  }
});

it("grows N-ethylacetamide without turning its amide", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "CC(=O)NCC");
  const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[5]!.id, tools, settle: true });
  if (result.status !== "grown") throw new Error(result.reason);
  const amide = (m: MoleculeObject, s: EditShape) => amideSides(engineMolecule(m, s.hydrogenParents).graph, whole(s));
  expect(amide(result.molecule, result.settled!)).toEqual(amide(molecule, shape));
  expect(sound(result.molecule, result.settled!)).toBeUndefined();
});

it("the two chosen hydrogens on hexane decide cis or trans dimethylcyclobutane", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "CCCCCC");
  const atParent = (i: number) => shape.hydrogenParents.flatMap((p, h) => p === i ? [h] : []);
  const signs = [];
  for (const a of atParent(1)) for (const b of atParent(4)) {
    const result = await closeRing({ molecule, shape, tools, fromAtomId: molecule.atoms[1]!.id, toAtomId: molecule.atoms[4]!.id,
      hydrogens: [a, b], timeLimitMs: SLOW });
    if (result.status !== "closed") throw new Error(result.reason);
    expect(sound(result.molecule, result.shape)).toBeUndefined();
    signs.push(sameSide(result.shape.drawn, [0, 1, 4, 5]));
  }
  expect(Math.abs(signs[0]!)).toBe(1);
  expect(signs).toEqual([signs[0], -signs[0]!, -signs[0]!, signs[0]]);
});

it.each(["C1CS1", "C1CN1", "C1CC1"])("accepts the UFF angles in %s", async smiles => {
  const { molecule, shape } = await workshopModel(tools, rdkit, smiles);
  expect(sound(molecule, shape)).toBeUndefined();
});

it("closes cyclodecane to decalin only with a sound shape", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "C1CCCCCCCCC1");
  expect(sound(molecule, shape)).toBeUndefined();
  const result = await closeRing({ molecule, shape, tools, hydrogens: nearestHydrogens(shape, 0, 5)!, fromAtomId: molecule.atoms[0]!.id, toAtomId: molecule.atoms[5]!.id });
  if (result.status !== "closed") throw new Error(result.reason);
  expect(result.molecule.bonds).toHaveLength(11);
  expect(sound(result.molecule, result.shape)).toBeUndefined();
});

it("matches the pull's reordered hydrogens when OMe comes first", async () => {
  const model = await workshopModel(tools, rdkit, "OCCC");
  const molecule = relabel(model.molecule, { 0: "OMe" });
  const result = await moveAtom({ molecule, shape: model.shape, tools, atomId: molecule.atoms[3]!.id,
    release: sub(at(model.shape.drawn, 3), [0, 1, 0]) });
  const pull = result.candidates.find(c => c.name === "pulled")!;
  expect(pull.refusal).toBeUndefined();
  expect(pull.shape!.hydrogenParents).toEqual(model.shape.hydrogenParents);
  expect(sound(molecule, pull.shape!)).toBeUndefined();
});

it("cancellation after a sound candidate wins over both searches", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "CCCCCC");
  const atomId = molecule.atoms[0]!.id;
  for (const move of [true, false]) {
    const abort = new AbortController();
    // The move asks the engine's stereo comparison, the ring closure the ledger: each is canceled at the first of them that passed.
    const passes = move ? comparisons : ledgerChecks;
    const first = passes.mock.calls.length;
    const canceling = { ...tools, transport: () => {
      if (passes.mock.results.slice(first).some(r => r.value === undefined)) abort.abort();
      return tools.transport!();
    } };
    const input = { molecule, shape, atomId, tools: canceling, signal: abort.signal };
    const result = move ? await moveAtom({ ...input, release: at(shape.drawn, 5) })
      : await closeRing({ ...input, hydrogens: nearestHydrogens(shape, 0, 5)!, fromAtomId: atomId, toAtomId: molecule.atoms[5]!.id });
    expect(abort.signal.aborted).toBe(true);
    expect(result).toMatchObject({ reason: "the edit was canceled" });
  }
});

it("ranks a no-progress ring above a cheaper iteration-limit frame", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "CCCCCC");
  const input = { molecule, shape, hydrogens: nearestHydrogens(shape, 0, 5)!, fromAtomId: molecule.atoms[0]!.id, toAtomId: molecule.atoms[5]!.id, tools };
  const ring = await closeRing(input);
  if (ring.status !== "closed") throw new Error(ring.reason);
  const frame = { shape: whole(ring.shape), openMs: 1, settleMs: 1, resting: true, steps: 1 };
  const settle = vi.spyOn(engine, "engineShape").mockResolvedValue({ ...frame, stopReason: "iteration-limit", energy: 1 });
  try {
    expect(await closeRing(input)).toMatchObject({ status: "closed", resting: false, energy: 1 });
    settle.mockResolvedValueOnce({ ...frame, stopReason: "converged", energy: 7 })
      .mockResolvedValueOnce({ ...frame, stopReason: "no-progress", energy: 5 });
    expect(await closeRing(input)).toMatchObject({ status: "closed", resting: true, energy: 5 });
  } finally {
    settle.mockRestore();
  }
});

it.each([
  ["squaraine", "CN(C)c1ccc(C2=C([O-])C(=C3C=CC(=[N+](C)C)C=C3)C2=O)cc1"],
  ["cyanine", "CN1C(=CC=CC2=[N+](C)c3ccccc3C2(C)C)C(C)(C)c2ccccc21"],
  ["ester", "CC(=O)OC"], ["sulfone", "CS(=O)(=O)CC"], ["sulfoxide", "CS(=O)CC"],
  ["ammonium", "C[N+](C)(C)C"], ["phosphine", "CP(C)C"], ["naphthalene", "c1ccc2ccccc2c1"],
  ["azulene", "C1=CC=C2C=CC=C2C=C1"], ["furan", "c1ccoc1"], ["caffeine", "Cn1cnc2c1c(=O)n(C)c(=O)n2C"],
  ["julolidine", "c1cc2c3c(c1)CCCN3CCC2"]
])("reads the settled shape of %s", LIMIT, async (name, smiles) => {
  const { molecule, shape } = await workshopModel(tools, rdkit, smiles);
  const reading = sides(engineMolecule(molecule, shape.hydrogenParents).graph, whole(shape));
  if (name === "julolidine") expect([...reading.keys()].some(k => k.startsWith("center N"))).toBe(false);
  expect(sound(molecule, shape)).toBeUndefined();
  expect(ledgerChange(reading, reading)).toBeUndefined();
  expect([...reading.values()]).not.toContain("unreadable");
});

it("ignores regenerated OMe hydrogens missing from a stored shape", async () => {
  const model = await workshopModel(tools, rdkit, "OCCC");
  const molecule = relabel(model.molecule, { 0: "OMe" });
  expect(model.shape.hydrogenParents[0]).toBe(0);
  const shape = { drawn: model.shape.drawn, hydrogens: model.shape.hydrogens.slice(3), hydrogenParents: model.shape.hydrogenParents.slice(1) };
  const result = await moveAtom({ molecule, shape, tools, atomId: molecule.atoms[3]!.id, release: sub(at(shape.drawn, 3), [0, 1, 0]) });
  const pull = result.candidates.find(c => c.name === "pulled")!;
  expect(pull.refusal).toBeUndefined();
  expect(pull.shape!.hydrogenParents).toEqual(shape.hydrogenParents);
  expect(sound(molecule, pull.shape!)).toBeUndefined();
});

it("keeps pyrrole's N-H and an untouched ammonium charge through growth", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "CCCc1cc[nH]c1C[N+](C)(C)C");
  const result = await growCarbon({ molecule, shape, tools, atomId: molecule.atoms[0]!.id, settle: true });
  if (result.status !== "grown") throw new Error(result.reason);
  for (const i of [6, 9]) {
    expect(result.molecule.atoms[i]).toEqual(molecule.atoms[i]);
    expect(result.molecule.atoms[i]).toMatchObject({ element: "N", formalCharge: i === 6 ? 0 : 1 });
    expect(result.settled!.hydrogenParents.filter(parent => parent === i)).toHaveLength(i === 6 ? 1 : 0);
  }
});

describe("a growth beside a double bond (B)", () => {
  /** The Workshop's model of `smiles` made from its own drawing, lifted flat and settled: every double bond on the drawing's side. */
  const fromDrawing = (smiles: string) => workshopModel(tools, rdkit, smiles, molecule => {
    const [a, b] = [molecule.bonds[0]!.fromAtomId, molecule.bonds[0]!.toAtomId].map(id => molecule.atoms.find(atom => atom.id === id)!);
    const scale = 1.5 / Math.hypot(a!.x - b!.x, a!.y - b!.y);
    return Float64Array.from(molecule.atoms.flatMap((atom, i) => [atom.x * scale, -atom.y * scale, (i % 2) * 0.02]));
  });
  /** Every hydrogen of atom `index` grows, and the double bond reads `stated` in the drawing, as the model has it. */
  const growsEach = async (model: { molecule: MoleculeObject; shape: EditShape }, index: number, stated: boolean) => {
    const { molecule, shape } = model;
    const double = molecule.bonds.find(bond => bond.order === "double")!.id;
    const places = shape.hydrogenParents.flatMap((parent, h) => parent === index ? [h] : []);
    expect(places.length).toBeGreaterThan(0);
    for (const place of places) {
      const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[index]!.id, place, tools, settle: true, timeLimitMs: SLOW });
      if (result.status !== "grown") throw new Error(`hydrogen ${place}: ${result.reason}`);
      // A model on the drawing's side needs no exchange.
      expect(result.from).toBeUndefined();
      const reading = drawingStereo(rdkit, result.molecule);
      expect(reading.doubles.has(double)).toBe(stated);
      expect(reading.check(result.shape.drawn)).toBeUndefined();
      expect(reading.check(result.settled!.drawn)).toBeUndefined();
    }
  };

  it("draws the side of a double bond the new carbon makes E/Z one or two bonds away, the model's", LIMIT, async () => {
    await growsEach(await fromDrawing("CC=C(C)C"), 3, true);
    await growsEach(await fromDrawing("CCC(CC)=CC"), 0, true);
  });

  it("leaves a double bond that could be E/Z already as it was drawn: in line, without a side", LIMIT, async () => {
    // Pent-2-ene drawn with its last carbon in line with the double bond: it states no side, and adding at C3 keeps it so.
    const model = await fromDrawing("CCC=CC");
    const bonds = model.molecule.bonds.map(({ stereo: _stereo, ...bond }) => bond);
    const atoms = model.molecule.atoms.map(atom => ({ ...atom }));
    const [c3, c4] = [atoms[2]!, atoms[3]!];
    atoms[4] = { ...atoms[4]!, x: 2 * c4.x - c3.x, y: 2 * c4.y - c3.y };
    const molecule = { ...model.molecule, atoms, bonds };
    const double = bonds.find(bond => bond.order === "double")!.id;
    const before = drawingStereo(rdkit, molecule);
    expect(before.doubles.has(double)).toBe(false);
    expect(before.possibleDoubles!().has(double)).toBe(true);
    await growsEach({ molecule, shape: model.shape }, 2, false);
  });

  it("has nothing to state for a double bond whose two groups the growth made equal", LIMIT, async () => {
    // trans-2-Butene at C2: two methyls on one end, no E or Z left.
    await growsEach(await workshopModel(tools, rdkit, "C/C=C/C"), 1, false);
  });

  it("refuses, as chemistry, a new side the drawing can only show opposite to the model's where a mark tells the two apart", async () => {
    // This model of 2-methylbut-2-ene has its two equal methyls the other way round from its drawing.
    const { molecule, shape } = await workshopModel(tools, rdkit, "CC(C)=CC");
    const referred = (atoms: ReadonlySet<string>) => atoms.has(molecule.atoms[2]!.id);
    const result = await growCarbon({ molecule, shape, tools, atomId: molecule.atoms[0]!.id, referred });
    expect(result).toMatchObject({ status: "refused", reason: expect.stringMatching(/^the model doesn't match the new drawing: .*double bond/) });
  });
});

describe("two equal groups at a double bond the other way round from the drawing", () => {
  /** The model of `smiles` made from its drawing with the two groups exchanged (`swap`), lifted flat and settled. */
  const reversed = (smiles: string, swap: readonly number[]) => workshopModel(tools, rdkit, smiles, molecule => {
    const [a, b] = [molecule.bonds[0]!.fromAtomId, molecule.bonds[0]!.toAtomId].map(id => molecule.atoms.find(atom => atom.id === id)!);
    const scale = 1.5 / Math.hypot(a!.x - b!.x, a!.y - b!.y);
    return Float64Array.from(swap.flatMap((j, i) => [molecule.atoms[j]!.x * scale, -molecule.atoms[j]!.y * scale, (i % 2) * 0.02]));
  });

  it.each([
    ["CC(C)=CC", [2, 1, 0, 3, 4], [0, 2]],
    ["CCC(CC)=CC", [4, 3, 2, 1, 0, 5, 6], [0, 1, 3, 4]],
    ["C1CCCCC1=CC", [4, 3, 2, 1, 0, 5, 6, 7], [0, 1, 2, 3, 4]],
    ["CC(C)=CCCC(C)=CCO", [2, 1, 0, 3, 4, 5, 6, 7, 8, 9, 10], [0, 2]],
    ["CC(=O)C=C(C)C", [0, 1, 2, 3, 4, 6, 5], [5, 6]],
    // Phorone: such an end on each side; a click exchanges at its own end only.
    ["CC(C)=CC(=O)C=C(C)C", [2, 1, 0, 3, 4, 5, 6, 7, 9, 8], [0, 2, 8, 9]]
  ] as const)("grows every hydrogen of both groups of %s, drawn on the model's side", LIMIT, async (smiles, swap, groups) => {
    const { molecule, shape } = await reversed(smiles, swap);
    const n = molecule.atoms.length;
    const original = drawingStereo(rdkit, molecule);
    // Every double bond, the one at the exchanged groups too: on the side it had in the model, which never turns.
    const fixed = (i: number) => swap[i] === i;
    const index = (id: string) => molecule.atoms.findIndex(atom => atom.id === id);
    const near = (i: number) => molecule.bonds.flatMap(bond =>
      index(bond.fromAtomId) === i ? [index(bond.toAtomId)] : index(bond.toAtomId) === i ? [index(bond.fromAtomId)] : []);
    const others = molecule.bonds.filter(bond => bond.order === "double").flatMap(bond => {
      const [a, b] = [index(bond.fromAtomId), index(bond.toAtomId)];
      const [p, q] = [near(a).find(i => i !== b), near(b).find(i => i !== a)];
      return p !== undefined && q !== undefined ? [[p, a, b, q]] : [];
    });
    for (const [place, parent] of shape.hydrogenParents.entries()) {
      if (!(groups as readonly number[]).includes(parent)) continue;
      const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[parent]!.id, place, tools, settle: true, timeLimitMs: SLOW });
      if (result.status !== "grown") throw new Error(`${smiles} hydrogen ${place}: ${result.reason}`);
      // Exchanged in the drawing wherever the growth makes the bond E/Z; the ring's far atom keeps both groups alike.
      expect(result.from !== undefined, `hydrogen ${place}`).toBe(!fixed(parent));
      if (result.from) {
        // Each atom in its own place or its counterpart's (only the clicked end trades), the clicked one in its counterpart's.
        const took = (i: number, j: number) => result.from!.atoms[i]!.x === molecule.atoms[j]!.x && result.from!.atoms[i]!.y === molecule.atoms[j]!.y;
        expect(result.from.atoms.every((_, i) => took(i, i) || took(i, swap[i]!))).toBe(true);
        expect(took(parent, swap[parent]!)).toBe(true);
        expect(onlyExchanged(molecule, result.from)).toBeUndefined();
      }
      // The atom clicked grows, the model in its own numbering: the new carbon stands where the clicked hydrogen stood.
      expect(result.molecule.bonds.at(-1)!.fromAtomId === molecule.atoms[parent]!.id || result.molecule.bonds.at(-1)!.toAtomId === molecule.atoms[parent]!.id).toBe(true);
      const from = at(shape.drawn, parent);
      const toward = unit(sub(at(shape.hydrogens, place), from));
      expect(Array.from(result.shape.drawn.slice(0, 3 * n))).toEqual(Array.from(shape.drawn));
      at(result.shape.drawn, n).forEach((value, k) => expect(value).toBeCloseTo(from[k]! + 1.5 * toward[k]!, 9));
      // What RDKit reads from the new drawing is what the new model shows, and every side stated before still is.
      const reading = drawingStereo(rdkit, result.molecule);
      expect(reading.check(result.shape.drawn)).toBeUndefined();
      expect(reading.check(result.settled!.drawn)).toBeUndefined();
      if (result.from) expect(reading.doubles.size).toBe(original.doubles.size + 1);
      for (const id of original.doubles) expect(reading.doubles.has(id)).toBe(true);
      for (const four of others) expect(sameSide(result.settled!.drawn, four)).toBe(sameSide(shape.drawn, four));
    }
  });
});

it("refuses putting a third ortho substituent on a biaryl", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "Cc1cccc(C)c1-c1ccccc1");
  const result = await growCarbon({ molecule, shape, tools, atomId: molecule.atoms[9]!.id });
  expect(result).toMatchObject({ status: "refused", reason: expect.stringMatching(/axis/) });
});

it("keeps the amide's side, not an otherwise sound fake settle that turns it during growth", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "O=CNCC");
  const input = { molecule, shape, atomId: molecule.atoms[4]!.id, tools };
  const start = await growCarbon(input);
  if (start.status !== "grown") throw new Error(start.reason);
  const { graph, atomIds } = engineMolecule(start.molecule, start.shape.hydrogenParents);
  const full = whole(start.shape);
  const flipped = turned(full, { axis: [2, 1], moving: sideOf(graph, 1, 2) }, Math.PI);
  expect(soundShape(graph, flipped)).toBeUndefined();
  expect(amideSides(graph, flipped)).toEqual(amideSides(graph, full).map(side => !side));
  const transport = () => fakeEngineTransport({ change(request, messages) {
    if (request.type === "optimizeStep") messages[1]!.coords3dByAtomId = coordsByAtomId(atomIds, flipped);
  } }).transport;
  const result = await growCarbon({ ...input, tools: { ...tools, transport }, settle: true });
  if (result.status !== "grown") throw new Error(result.reason);
  expect(result.note).toBe("engine");
  expect(amideSides(graph, whole(result.settled!))).toEqual(amideSides(graph, full));
});

it("grows an end carbon when a crowded amide starts twisted", LIMIT, async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "CC(C)(C)N(C)C(=O)C(C)(C)C");
  const { graph } = engineMolecule(molecule, shape.hydrogenParents);
  const full = whole(shape);
  const turn = { axis: [6, 4] as [number, number], moving: sideOf(graph, 6, 4) };
  const twisted = Array.from({ length: 360 }, (_, i) => turned(full, turn, i * Math.PI / 180)).find(coords =>
    [...sides(graph, coords)].some(([key, side]) => key.startsWith("amide ") && side === "unreadable"));
  expect(twisted).toBeDefined();
  const opening = split(twisted!, molecule.atoms.length, shape.hydrogenParents);
  const result = await growCarbon({ molecule, shape: opening, atomId: molecule.atoms[0]!.id, tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "grown") throw new Error(result.reason);
  expect(result.molecule.atoms).toHaveLength(molecule.atoms.length + 1);
});

it("gives the first of at most 16 starts a quarter of the remaining time on a long chain", async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "C".repeat(60), m =>
    Float64Array.from(m.atoms.flatMap((_, i) => [1.26 * i, i % 2 ? 0.89 : 0, 0])));
  const spy = vi.spyOn(engine, "budget");
  // A drop that lands unsettled (a busy computer does that) goes on with other hydrogen pairs (`withOtherHydrogens`), each run
  // with starts of its own, and each run begins by reading the drawing as given. Mark where each run begins among the budgets.
  const runs: number[] = [];
  const marking: EditTools = { ...tools, checkStereo: (drawing, signal) => {
    if (drawing === molecule) runs.push(spy.mock.calls.length);
    return tools.checkStereo(drawing, signal);
  } };
  try {
    const start = performance.now();
    const result = await closeRing({ molecule, shape, tools: marking, hydrogens: nearestHydrogens(shape, 0, 59)!,
      fromAtomId: molecule.atoms[0]!.id, toAtomId: molecule.atoms[59]!.id });
    const elapsed = performance.now() - start;
    expect(["closed", "refused"]).toContain(result.status);
    // The edit's own clock first; the readings of the drawing have one of their own, which no start takes.
    // The starts of the first run alone: the other runs after it are other drops of the same bond, not more starts of this one.
    expect(runs.length).toBeGreaterThanOrEqual(1);
    const limits = spy.mock.calls.slice(Math.max(runs[0]!, 2), runs[1]).map(([limit]) => limit!).filter(limit => limit !== READING_LIMIT_MS);
    expect(limits[0]).toBeGreaterThan(200);
    expect(limits[0]).toBeLessThanOrEqual(engine.DEFAULT_TIME_LIMIT_MS / 4);
    expect(Math.min(...limits)).toBeGreaterThanOrEqual(40);
    expect(limits.length).toBeLessThanOrEqual(16);
    // An edit may use its whole limit, and what follows the last engine step costs a few ms more; a slow machine
    // (GitHub's Windows runner: 1503.8 ms against 1500) needs room, so this only catches an edit that runs away.
    expect(elapsed).toBeLessThan(engine.DEFAULT_TIME_LIMIT_MS + 1000);
  } finally {
    spy.mockRestore();
  }
});

it("closes a ring that gives an old wedge a meaning, the mark turned over where it says other than the model", async () => {
  const model = await workshopModel(tools, rdkit, "CC(C)(O)COCC");
  const { shape } = model;
  const styles = [];
  for (const bondStyle of ["wedge", "hashed"] as const) {
    const molecule: MoleculeObject = { ...model.molecule, bonds: model.molecule.bonds.map((bond, j) =>
      j === 2 ? { ...bond, display: { bondStyle } } : bond) };
    const result = await closeRing({ molecule, shape, tools, hydrogens: nearestHydrogens(shape, 0, 7)!,
      fromAtomId: molecule.atoms[0]!.id, toAtomId: molecule.atoms[7]!.id });
    if (result.status !== "closed") throw new Error(result.reason);
    const now = result.molecule.bonds[2]!.display?.bondStyle;
    styles.push(now);
    // Turned, it is named; as drawn, nothing is said of it.
    expect(result.note?.marks ?? []).toEqual(now === bondStyle ? [] : [molecule.bonds[2]!.id]);
    expect(result.declared.dropped?.marksTurned ?? []).toEqual(now === bondStyle ? [] : [molecule.bonds[2]!.id]);
    expect(drawingStereo(rdkit, result.molecule).check(result.shape.drawn)).toBeUndefined();
  }
  // The same mark both times: the one the model shows.
  expect(new Set(styles).size).toBe(1);
});

it.each([
  ["1-methylnaphthalene", "CC1=CC=CC2=CC=CC=C12", false],
  ["1-methylnaphthalene with aromatic bonds", "Cc1cccc2ccccc12", true],
  ["1-methylpyrene", "Cc1cc2cccc3ccc4cccc1c2c34", false],
  ["1-methylazulene", "CC1=CC=C2C=CC=CC=C12", false]
] as const)("grows the methyl of %s", LIMIT, async (_name, smiles, aromatic) => {
  const { molecule: drawn, shape } = await workshopModel(tools, rdkit, smiles);
  const methyl = drawn.atoms[0]!.id;
  const molecule: MoleculeObject = aromatic ? { ...drawn, bonds: drawn.bonds.map(bond =>
    [bond.fromAtomId, bond.toAtomId].includes(methyl) ? bond : { ...bond, order: "aromatic" }) } : drawn;
  if (drawn.atoms.length === 11 && !aromatic) {
    expect(molecule.bonds.filter(b => b.order === "double")).toHaveLength(5);
  }
  const result = await growCarbon({ molecule, shape, atomId: methyl, tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "grown") throw new Error(result.reason);
  expect(result.settled).toBeDefined();
});

it.each(["C1/C=C/CCCCC1", "C1/C=C/CC2CCCCC2CC1"])("no longer refuses trans-cyclooctene %s for its trans ring, but for a drawing that shows it cis", LIMIT, async smiles => {
  // The flat drawing can lose the trans geometry. Seed opposite sides before UFF settles the ring.
  const { molecule, shape } = await workshopModel(tools, rdkit, smiles, m => Float64Array.from([
    -1.4, 1.2, 0, -0.67, 0, 0, 0.67, 0, 0, 1.4, -1.2, 0, 1.8, -1, 1.45,
    ...(m.atoms.length === 12 ? [2.5, -2.3, 1.8, 2, -2.9, 3.1, 0.5, -3, 3.2, 0, -1.6, 3.5] : []),
    0.7, -0.6, 2.45, -0.7, 0.1, 2.45, -1.8, 1, 1.45
  ]));
  expect(Math.abs(dihedral(shape.drawn, 0, 1, 2, 3))).toBeGreaterThan(Math.PI / 2);
  const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[0]!.id, tools, timeLimitMs: SLOW });
  // Not "a trans double bond in a small ring can't be edited": a model that exists can be edited. What is left is the drawing's side, Z.
  expect(result).toMatchObject({ status: "refused", reason: expect.stringContaining("the model doesn't match the drawing") });
  if (result.status === "refused") expect(result.reason).not.toMatch(/small ring/);
});

it("grows the N-methyl group of 2-azetidinone", LIMIT, async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "CN1CCC1=O");
  const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[0]!.id, tools, timeLimitMs: SLOW });
  if (result.status !== "grown") throw new Error(result.reason);
  expect(result.status).toBe("grown");
});

it("leaves an allene in another piece exactly as it is, a little off 90 degrees, when ethane beside it becomes ethene", { timeout: 60_000 }, async () => {
  const { molecule, shape } = await workshopModel(tools, rdkit, "C=C=C.CC");
  // The allene's far CH2 turned 12 degrees about its axis: off the 90 degrees a squared run would give it.
  const full = whole(shape);
  const n = molecule.atoms.length;
  const far = shape.hydrogenParents.flatMap((parent, h) => parent === 2 ? [n + h] : []);
  const off = split(turned(full, { axis: [1, 2], moving: far }, 12 * Math.PI / 180), n, shape.hydrogenParents);
  const allene = (s: EditShape) => {
    const atoms = whole(s);
    const hydrogens = s.hydrogenParents.flatMap((parent, h) => parent <= 2 ? [h] : []);
    return [...atoms.slice(0, 9), ...hydrogens.flatMap(h => [...at(atoms, n + h)])];
  };
  const ethane = molecule.bonds.find(bond => bond.fromAtomId === molecule.atoms[3]!.id || bond.toAtomId === molecule.atoms[3]!.id)!;
  const result = await setBondOrder({ molecule, shape: off, bondId: ethane.id, order: "double", tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "set") throw new Error(result.reason);
  for (const s of [result.shape, result.settled!]) expect(allene(s)).toEqual(allene(off));
});
