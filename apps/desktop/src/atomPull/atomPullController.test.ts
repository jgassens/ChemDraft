// The pulling session's rules, on the engine-api's fake engine (the atom goes where the pointer is and
// nothing else moves) with answers the test holds and changes, and RDKit's real hydrogens. The real
// engine's part is in atomPull.real.test.ts.
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { Engine3DRequest } from "@chemdraft/engine3d-api";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openAtomPull, type AtomPullOptions, type AtomPullSession, type AtomPullState } from "./atomPullController";
import {
  directHydrogenPlacer, drawSmiles, fakeEngineTransport, manualFrames, relabel, spin3dShape, strictStereoCheck
} from "./atomPullTestKit";

let alanine: MoleculeObject;
let alanineShape: Float64Array;
let check: (drawn: Float64Array) => string | undefined;
let placeHydrogens: Awaited<ReturnType<typeof directHydrogenPlacer>>;

beforeAll(async () => {
  installNodeRdkitModuleLoader();
  const rdkit = await ensureRdkit();
  // L-alanine: C0 methyl, C1 the stereocenter, N2, C3 carboxyl, O4, O5.
  alanine = drawSmiles(rdkit, "C[C@H](N)C(=O)O");
  alanineShape = await spin3dShape(alanine);
  check = await strictStereoCheck(alanine);
  placeHydrogens = await directHydrogenPlacer();
}, 30_000);
afterAll(() => resetRdkitForTesting());

type Fake = ReturnType<typeof fakeEngineTransport>;

async function open(fake: Fake, extra: Partial<AtomPullOptions> = {}) {
  const frames = manualFrames();
  const opening = await openAtomPull({
    molecule: alanine, coords: alanineShape, checkStereo: check, placeHydrogens, transport: fake.transport,
    engineStatus: async () => undefined, scheduleFrame: frames.schedule, ...extra
  });
  if (opening.status !== "ready") throw new Error(`not available: ${opening.reason}`);
  const states: AtomPullState[] = [];
  opening.session.subscribe(state => states.push(state));
  return { session: opening.session, frames, states };
}

const whole = (state: AtomPullState) => Float64Array.from([...state.drawn, ...state.hydrogens]);
const position = (session: AtomPullSession, atom: number) => {
  const shape = whole(session.state);
  return [shape[3 * atom]!, shape[3 * atom + 1]!, shape[3 * atom + 2]!] as const;
};
const plus = (p: readonly number[], d: readonly number[]) => [p[0]! + d[0]!, p[1]! + d[1]!, p[2]! + d[2]!] as const;
const ofType = (fake: Fake, type: Engine3DRequest["type"]) => fake.requests.filter(request => request.type === type);

describe("opening", () => {
  it("opens on the given shape, digit for digit, with every hydrogen the drawing has", async () => {
    const fake = fakeEngineTransport();
    const { session } = await open(fake);
    expect(session.state.phase).toBe("ready");
    expect(Array.from(session.state.drawn)).toEqual(Array.from(alanineShape));
    // CH3 3, CH 1, NH2 2, OH 1.
    expect(session.state.hydrogenParents.slice().sort()).toEqual([0, 0, 0, 1, 2, 2, 5]);
    expect(session.atomCount).toBe(13);
    const create = ofType(fake, "createSession")[0] as Extract<Engine3DRequest, { type: "createSession" }>;
    expect(create.input.keepSeed).toBe(true);
    expect(create.input.atomIdByMolfileIndex).toHaveLength(13);
    expect(create.input.molfile.split("\n")[3]!.slice(0, 6)).toBe(" 13 12");
    session.close();
  });
});

describe("nothing changes without a pull", () => {
  it("a grab let go before the pointer passed the start distance sends nothing and changes nothing", async () => {
    const fake = fakeEngineTransport();
    const { session } = await open(fake);
    const before = whole(session.state);
    for (const end of ["release", "cancel"] as const) {
      expect(session.grab(1)).toBe(true);
      session.aim(plus(position(session, 1), [0.03, 0.02, 0]));
      session[end]();
      const after = await session.whenIdle();
      expect(Array.from(whole(after))).toEqual(Array.from(before));
      expect(after.phase).toBe("ready");
    }
    expect(fake.types()).toEqual(["createSession"]);
    session.close();
  });

  it("cancel puts back the shape before the grab, digit for digit, and the engine goes on from it", async () => {
    const fake = fakeEngineTransport();
    const { session } = await open(fake);
    const before = whole(session.state);
    session.grab(0);
    session.aim(plus(position(session, 0), [0, 0, 1]));
    await session.whenQuiet();
    expect(session.state.drawn[2]).not.toBe(before[2]);
    session.cancel();
    const after = await session.whenIdle();
    expect(Array.from(whole(after))).toEqual(Array.from(before));
    // The engine settled elsewhere, so it is put on that shape again.
    const reseed = ofType(fake, "createSession")[1] as Extract<Engine3DRequest, { type: "createSession" }>;
    expect(Object.values(reseed.input.coords3dByAtomId!).flatMap(p => [p.x, p.y, p.z])).toEqual(Array.from(before));
    expect(after.putBack).toBeUndefined();
    session.close();
  });
});

describe("a pull", () => {
  it("reports the atom, the pointer and the gap, and keeps the settled shape that passes the check", async () => {
    const fake = fakeEngineTransport();
    const { session, states } = await open(fake);
    session.grab(0);
    const target = plus(position(session, 0), [0.4, 0.3, 0]);
    session.aim(target);
    expect(session.state).toMatchObject({ phase: "pulling", heldAtom: 0, target });
    await session.whenQuiet();
    expect(session.state.heldPosition).toEqual(target);
    expect(session.state.gap?.distance).toBe(0);
    session.release();
    expect(session.state.phase).toBe("settling");
    const after = await session.whenIdle();
    expect(after.phase).toBe("ready");
    expect(Array.from(after.drawn.slice(0, 3))).toEqual(target);
    expect(states.every(state => check(state.drawn) === undefined)).toBe(true);
    expect(fake.types()).toEqual(["createSession", "beginDrag", "updateDrag", "endDrag"]);
    session.close();
  });

  it("sends one request at a time and only the newest pointer position", async () => {
    const fake = fakeEngineTransport();
    const { session } = await open(fake);
    session.grab(0);
    const start = position(session, 0);
    session.aim(plus(start, [0.1, 0, 0]));
    await session.whenQuiet();
    fake.hold();
    session.aim(plus(start, [0.2, 0, 0]));
    for (let k = 3; k <= 7; k++) session.aim(plus(start, [k / 10, 0, 0]));
    expect(ofType(fake, "updateDrag")).toHaveLength(2);
    fake.releaseHeld();
    await session.whenQuiet();
    const sent = ofType(fake, "updateDrag") as Extract<Engine3DRequest, { type: "updateDrag" }>[];
    expect(sent.map(request => Math.round((request.target.x - start[0]) * 10))).toEqual([1, 2, 7]);
    session.close();
  });

  it("asks again with the same target, paced to the display, while the engine says the atom lags", async () => {
    let lagging = 3;
    const fake = fakeEngineTransport({
      change: (request, messages) => {
        const response = messages.find(message => message.type === "response");
        if (request.type === "updateDrag" && response && lagging-- > 0) response.result = { atomToTarget: 0.5, heldBy: "catching-up" };
        if (request.type === "updateDrag" && response && lagging === -2) response.result = { atomToTarget: 0.5, heldBy: "reach" };
      }
    });
    const { session, frames } = await open(fake);
    session.grab(0);
    session.aim(plus(position(session, 0), [0, 1, 0]));
    await session.whenQuiet();
    expect(session.state.gap?.heldBy).toBe("catching-up");
    expect(ofType(fake, "updateDrag")).toHaveLength(1);
    for (let k = 2; k <= 4; k++) {
      expect(frames.flush()).toBe(true);
      await session.whenQuiet();
      expect(ofType(fake, "updateDrag")).toHaveLength(k);
    }
    // At the pointer: nothing more is asked.
    expect(session.state.gap?.heldBy).toBeUndefined();
    expect(frames.flush()).toBe(false);
    const targets = (ofType(fake, "updateDrag") as Extract<Engine3DRequest, { type: "updateDrag" }>[]).map(r => r.target);
    expect(new Set(targets.map(target => JSON.stringify(target))).size).toBe(1);
    session.release();
    await session.whenIdle();
    expect(frames.flush()).toBe(false);
    session.close();
  });

  it("does not ask again when the bonds reach no farther", async () => {
    const fake = fakeEngineTransport({
      change: (request, messages) => {
        const response = messages.find(message => message.type === "response");
        if (request.type === "updateDrag" && response) response.result = { atomToTarget: 2, heldBy: "reach" };
      }
    });
    const { session, frames } = await open(fake);
    session.grab(0);
    session.aim(plus(position(session, 0), [0, 3, 0]));
    await session.whenQuiet();
    expect(session.state.gap?.heldBy).toBe("reach");
    expect(frames.flush()).toBe(false);
    session.close();
  });
});

describe("stereochemistry", () => {
  it("puts back the shape before a settle that breaks it", async () => {
    const fake = fakeEngineTransport({
      change: (request, messages) => {
        const event = messages.find(message => message.type === "event" && message.coords3dByAtomId);
        if (request.type !== "endDrag" || !event) return;
        for (const point of Object.values(event.coords3dByAtomId as Record<string, { z: number }>)) point.z = -point.z;
      }
    });
    const { session, states } = await open(fake);
    const before = whole(session.state);
    session.grab(0);
    session.aim(plus(position(session, 0), [0, 0.5, 0]));
    session.release();
    const after = await session.whenIdle();
    expect(Array.from(whole(after))).toEqual(Array.from(before));
    expect(after.putBack).toMatch(/stereocenter at C2 would invert/);
    expect(states.every(state => check(state.drawn) === undefined)).toBe(true);
    const reseed = ofType(fake, "createSession").at(-1) as Extract<Engine3DRequest, { type: "createSession" }>;
    expect(Object.values(reseed.input.coords3dByAtomId!).flatMap(p => [p.x, p.y, p.z])).toEqual(Array.from(before));
    session.close();
  });

  // The stereocenter C1 pulled through the plane of its three heavy neighbors: the fake moves it alone.
  const throughThePlane = (session: AtomPullSession) => {
    const shape = whole(session.state);
    const at = (atom: number) => [0, 1, 2].map(axis => shape[3 * atom + axis]!);
    const center = at(1);
    const ligands = [0, 2, 3].map(at);
    const middle = [0, 1, 2].map(axis => ligands.reduce((sum, ligand) => sum + ligand[axis]!, 0) / 3);
    return [0.5, 1.5].map(t => [0, 1, 2].map(axis => center[axis]! + (middle[axis]! - center[axis]!) * t) as unknown as readonly [number, number, number]);
  };

  it("never shows a frame that breaks it, and starts the engine over so the atom can still come home", async () => {
    const fake = fakeEngineTransport();
    const { session, states } = await open(fake);
    const before = whole(session.state);
    session.grab(1);
    const [halfway, beyond] = throughThePlane(session);
    session.aim(halfway!);
    await session.whenQuiet();
    const shownHalfway = whole(session.state);
    expect(shownHalfway[3]).not.toBe(before[3]);
    const framesBefore = ofType(fake, "updateDrag").length;
    session.aim(beyond!);
    await session.whenQuiet();
    // Asked once more after the engine started over, and no more.
    expect(ofType(fake, "updateDrag")).toHaveLength(framesBefore + 2);
    // The engine's frame inverted C1: the last good one stays, and the gap says why.
    expect(Array.from(whole(session.state))).toEqual(Array.from(shownHalfway));
    expect(session.state.gap?.heldBy).toBe("stereo");
    // The engine is put back on the shape before the pull and takes hold of the atom again.
    expect(fake.types().slice(-3)).toEqual(["updateDrag", "createSession", "beginDrag"]);
    const reseed = ofType(fake, "createSession").at(-1) as Extract<Engine3DRequest, { type: "createSession" }>;
    expect(Object.values(reseed.input.coords3dByAtomId!).flatMap(p => [p.x, p.y, p.z])).toEqual(Array.from(before));
    // Let go there, the pull is put back.
    session.release();
    const after = await session.whenIdle();
    expect(Array.from(whole(after))).toEqual(Array.from(before));
    expect(after.putBack).toMatch(/stereocenter at C2 would invert/);
    expect(states.every(state => check(state.drawn) === undefined)).toBe(true);
    // Refused once, then brought back: an ordinary pull, kept.
    session.grab(1);
    session.aim(beyond!);
    await session.whenQuiet();
    session.aim(halfway!);
    await session.whenQuiet();
    expect(Array.from(session.state.drawn.slice(3, 6))).toEqual(Array.from(halfway!));
    session.release();
    expect((await session.whenIdle()).putBack).toBeUndefined();
    // It goes on from there.
    expect(session.grab(0)).toBe(true);
    session.aim(plus(position(session, 0), [0, 0.5, 0]));
    session.release();
    expect((await session.whenIdle()).putBack).toBeUndefined();
    session.close();
  });

  it("asks for a refused point once more from the fresh shape, so an atom brought home gets there", async () => {
    let breakNext = false;
    const fake = fakeEngineTransport({
      change: (request, messages) => {
        const event = messages.find(message => message.type === "event" && message.coords3dByAtomId);
        if (request.type !== "updateDrag" || !breakNext || !event) return;
        breakNext = false;
        for (const point of Object.values(event.coords3dByAtomId as Record<string, { z: number }>)) point.z = -point.z;
      }
    });
    const { session } = await open(fake);
    session.grab(1);
    const home = position(session, 1);
    session.aim(throughThePlane(session)[0]!);
    await session.whenQuiet();
    breakNext = true;
    session.aim(home);
    await session.whenQuiet();
    expect(position(session, 1)).toEqual(home);
    session.release();
    expect((await session.whenIdle()).putBack).toBeUndefined();
    session.close();
  });

  it.each([
    ["an engine error", { ok: false, error: "UFF failed" }],
    ["coordinates that are not finite", { coords: true }]
  ])("puts back the shape before the pull on %s", async (_name, fault) => {
    const fake = fakeEngineTransport({
      change: (request, messages) => {
        if (request.type !== "updateDrag" || (request.target.y - startY) < 0.6) return;
        const response = messages.find(message => message.type === "response")!;
        if ("ok" in fault) Object.assign(response, { ok: false, error: fault.error, result: undefined });
        const event = messages.find(message => message.type === "event" && message.coords3dByAtomId);
        if ("coords" in fault && event) {
          const coords = event.coords3dByAtomId as Record<string, { x: number }>;
          coords[Object.keys(coords)[0]!]!.x = Number.NaN;
        }
      }
    });
    let startY = 0;
    const { session, states } = await open(fake);
    const before = whole(session.state);
    session.grab(0);
    startY = position(session, 0)[1];
    session.aim(plus(position(session, 0), [0, 0.3, 0]));
    await session.whenQuiet();
    session.aim(plus(position(session, 0), [0, 0.6, 0]));
    const after = await session.whenIdle();
    expect(Array.from(whole(after))).toEqual(Array.from(before));
    expect(after.putBack).toMatch(/UFF failed|not finite/);
    expect(after.phase).toBe("ready");
    expect(states.every(state => whole(state).every(Number.isFinite))).toBe(true);
    // Aiming and letting go of the pull that failed does nothing more.
    session.aim(plus(Array.from(before.slice(0, 3)), [1, 1, 1]));
    session.release();
    expect(Array.from(whole(await session.whenIdle()))).toEqual(Array.from(before));
    session.close();
  });
});

describe("races", () => {
  it("a release while a frame is out settles that pull once the frame is answered", async () => {
    const fake = fakeEngineTransport();
    const { session } = await open(fake);
    session.grab(0);
    const target = plus(position(session, 0), [0.5, 0, 0]);
    fake.hold("updateDrag");
    session.aim(target);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(fake.types().at(-1)).toBe("updateDrag");
    session.release();
    expect(session.state.phase).toBe("settling");
    fake.releaseHeld();
    const after = await session.whenIdle();
    expect(after.phase).toBe("ready");
    expect(Array.from(after.drawn.slice(0, 3))).toEqual(target);
    expect(fake.types().slice(-2)).toEqual(["updateDrag", "endDrag"]);
    session.close();
  });

  it("a second grab before the last pull settled begins from what that pull leaves", async () => {
    const fake = fakeEngineTransport();
    const { session } = await open(fake);
    session.grab(0);
    const first = plus(position(session, 0), [0.5, 0, 0]);
    session.aim(first);
    await session.whenQuiet();
    fake.hold();
    session.release();
    expect(session.grab(2)).toBe(true);
    const second = plus(position(session, 2), [0, 0.5, 0]);
    session.aim(second);
    expect(session.state).toMatchObject({ phase: "settling", heldAtom: 2, target: second });
    fake.releaseHeld();
    await session.whenQuiet();
    expect(session.state).toMatchObject({ phase: "pulling", heldAtom: 2 });
    expect(Array.from(session.state.drawn.slice(0, 3))).toEqual(first);
    expect(Array.from(session.state.drawn.slice(6, 9))).toEqual(second);
    expect(fake.types().slice(1)).toEqual(["beginDrag", "updateDrag", "endDrag", "beginDrag", "updateDrag"]);
    session.release();
    await session.whenIdle();
    session.close();
  });

  it("a grab while pulling lets the first pull go, then begins", async () => {
    const fake = fakeEngineTransport();
    const { session } = await open(fake);
    session.grab(0);
    session.aim(plus(position(session, 0), [0.5, 0, 0]));
    session.grab(3);
    session.aim(plus(position(session, 3), [0, 0, 0.5]));
    await session.whenQuiet();
    expect(session.state).toMatchObject({ phase: "pulling", heldAtom: 3 });
    expect(ofType(fake, "endDrag")).toHaveLength(1);
    session.cancel();
    await session.whenIdle();
    session.close();
  });

  it("closing at any moment ends in closed, and nothing late is applied", async () => {
    for (const moment of ["frame", "settle", "reseed"] as const) {
      const fake = fakeEngineTransport();
      const { session, states } = await open(fake);
      session.grab(0);
      session.aim(plus(position(session, 0), [0.5, 0, 0]));
      if (moment !== "frame") await session.whenQuiet();
      // Held from the request the moment is about; the recovery's own before it can start.
      fake.hold(moment === "frame" ? "updateDrag" : moment === "settle" ? "endDrag" : "createSession");
      if (moment === "frame") session.aim(plus(position(session, 0), [1, 0, 0]));
      if (moment === "settle") session.release();
      if (moment === "reseed") session.cancel();
      await new Promise(resolve => setTimeout(resolve, 5));
      expect(fake.types().at(-1)).toBe({ frame: "updateDrag", settle: "endDrag", reseed: "createSession" }[moment]);
      session.close();
      const closed = session.state;
      expect(closed.phase).toBe("closed");
      const reported = states.length;
      fake.releaseHeld();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(states).toHaveLength(reported);
      expect(session.state).toBe(closed);
      expect(session.grab(1)).toBe(false);
      expect(fake.stopped).toBe(true);
      await expect(session.whenIdle()).resolves.toBe(closed);
    }
  });

  it("the caller's signal closes it", async () => {
    const fake = fakeEngineTransport();
    const view = new AbortController();
    const { session } = await open(fake, { signal: view.signal });
    view.abort();
    expect(session.state.phase).toBe("closed");
  });
});

describe("not available is an answer", () => {
  const unavailable = async (options: Partial<AtomPullOptions>) => {
    const opening = await openAtomPull({
      molecule: alanine, coords: alanineShape, checkStereo: check, placeHydrogens, transport: fakeEngineTransport().transport,
      engineStatus: async () => undefined, ...options
    });
    expect(opening.status).toBe("unavailable");
    return opening as Extract<typeof opening, { status: "unavailable" }>;
  };

  it("for a view that closed before or while it opened", async () => {
    const closed = new AbortController();
    closed.abort();
    expect((await unavailable({ signal: closed.signal })).code).toBe("closed");
    const closing = new AbortController();
    const slow = unavailable({
      signal: closing.signal,
      placeHydrogens: (molfile, shape, signal) => new Promise(resolve =>
        signal.addEventListener("abort", () => resolve({ status: "cancelled" })))
    });
    closing.abort();
    expect((await slow).code).toBe("closed");
  });

  it("where the platform has no engine", async () => {
    const opening = await unavailable({
      engineStatus: async () => ({ available: false, protocolVersion: 3, source: "missing", bundledBinaryName: "", targetTriple: "aarch64-unknown-linux-gnu" })
    });
    expect(opening).toMatchObject({ code: "no-engine", reason: "Pulling atoms isn't available in this Linux build yet" });
  });

  it("for a start that fails or takes too long", async () => {
    expect((await unavailable({ transport: fakeEngineTransport({ startThrows: true }).transport })).code).toBe("start-failed");
    const silent = fakeEngineTransport({ startNeverAnswers: true });
    expect((await unavailable({ transport: silent.transport, timeouts: { startMs: 50 } })).code).toBe("start-timeout");
    expect(silent.stopped).toBe(true);
  });

  it("for hydrogens that are not the drawing's, or that could not be placed", async () => {
    const wrong = await unavailable({
      placeHydrogens: async (molfile, shape, signal) => {
        const placed = await placeHydrogens(molfile, shape, signal);
        if (placed.status !== "placed") return placed;
        const { coords, parents } = placed.placement;
        return { status: "placed", placement: { coords: coords.slice(3), parents: parents.slice(1) } };
      }
    });
    expect(wrong).toMatchObject({ code: "hydrogens", reason: "C1 would have 2 hydrogens in 3D where the drawing has 3" });
    // Counted from the placement itself: no list, a list without places, or a hydrogen on no atom.
    for (const [placement, reason] of [
      [{ coords: new Float64Array(0), parents: [] }, "C1 would have 0 hydrogens in 3D where the drawing has 3"],
      [{ coords: new Float64Array(0), parents: [0, 0, 0] }, "hydrogens could not be placed: not every one has a place"],
      [{ coords: new Float64Array(3), parents: [99] }, "hydrogens could not be placed: one is on no drawn atom"]
    ] as const) {
      expect((await unavailable({ placeHydrogens: async () => ({ status: "placed", placement: { ...placement, parents: [...placement.parents] } }) })).reason)
        .toBe(reason);
    }
    expect((await unavailable({ placeHydrogens: async () => ({ status: "failed", message: "RDKit could not read the structure" }) })).reason)
      .toBe("hydrogens could not be placed: RDKit could not read the structure");
  });

  it("for a shape that does not match the drawing", async () => {
    const mirrored = alanineShape.map((value, i) => i % 3 === 2 ? -value : value);
    expect((await unavailable({ coords: mirrored })).code).toBe("stereo");
  });

  it("for a metal or an element UFF can't pull, or more bonds than a stand-in holds", async () => {
    const rdkit = await ensureRdkit();
    const flat = (molecule: MoleculeObject) => Float64Array.from(molecule.atoms.flatMap((atom, i) => [atom.x / 20, -atom.y / 20, (i % 3) * 0.1]));
    const neopentane = relabel(drawSmiles(rdkit, "CC(C)(C)C"), { 1: "X" });
    const crowded: MoleculeObject = {
      ...neopentane,
      atoms: [...neopentane.atoms, { ...neopentane.atoms[0]!, id: "fifth", x: neopentane.atoms[0]!.x + 7 }],
      bonds: [...neopentane.bonds, { ...neopentane.bonds[0]!, id: "fifth-bond", fromAtomId: neopentane.atoms[1]!.id, toAtomId: "fifth" }]
    };
    expect(await unavailable({ molecule: crowded, coords: flat(crowded), checkStereo: () => undefined }))
      .toMatchObject({ code: "placeholder", reason: "the label \"X\" has more bonds than pulling can stand an atom in for" });
    const tin = drawSmiles(rdkit, "C[Sn](C)(C)C");
    expect((await unavailable({ molecule: tin, coords: flat(tin), checkStereo: () => undefined })).code).toBe("metal");
    const xenon = drawSmiles(rdkit, "F[Xe]F");
    expect((await unavailable({ molecule: xenon, coords: flat(xenon), checkStereo: () => undefined })).code).toBe("unsupported-element");
  });

  it("for more than 999 atoms or bonds with its hydrogens", async () => {
    const rdkit = await ensureRdkit();
    const chain = drawSmiles(rdkit, "C".repeat(340));
    const zigzag = Float64Array.from(chain.atoms.flatMap((_, i) => [i * 1.26, (i % 2) * 0.89, 0.1 * (i % 3)]));
    expect(await unavailable({ molecule: chain, coords: zigzag, checkStereo: () => undefined }))
      .toMatchObject({ code: "too-large", reason: "with its hydrogens it has 1022 atoms and 1021 bonds, more than the 3D engine's 999" });
  });
});

describe("group labels stand in as one atom", () => {
  it.each([
    ["OMe", "c1ccccc1O", 6, "O", 1],
    ["Ph", "CCO", 0, "C", 3],
    ["CO2H", "CCO", 0, "C", 3],
    ["Boc", "CCN", 2, "C", 3],
    ["NHBoc", "CCN", 2, "N", 2],
    ["R1", "CCO", 0, "C", 3],
    ["X", "CCO", 0, "C", 3],
    ["*", "CCO", 0, "C", 3],
    ["Xyz", "CCO", 0, "C", 3]
  ] as const)("%s", async (label, smiles, at, element, hydrogens) => {
    const rdkit = await ensureRdkit();
    const molecule = relabel(drawSmiles(rdkit, smiles), { [at]: label });
    const coords = Float64Array.from(molecule.atoms.flatMap((atom, i) => [atom.x / 20, -atom.y / 20, (i % 3) * 0.1]));
    const fake = fakeEngineTransport();
    const { session } = await open(fake, { molecule, coords, checkStereo: () => undefined });
    const create = ofType(fake, "createSession")[0] as Extract<Engine3DRequest, { type: "createSession" }>;
    const symbols = create.input.molfile.split("\n").slice(4, 4 + molecule.atoms.length).map(line => line.slice(31, 34).trim());
    expect(symbols[at]).toBe(element);
    expect(symbols).not.toContain("*");
    // It carries its label's mass number, so the engine can tell it from a drawn atom.
    expect(create.input.molfile).toContain(`M  ISO  1${String(at + 1).padStart(4)}   1`);
    // The stand-in sits where the drawn atom is, and says which hydrogens are its own.
    expect(Array.from(session.state.drawn)).toEqual(Array.from(coords));
    expect(session.standInAtoms).toEqual([at]);
    expect(session.standInHydrogens.map(atom => session.state.hydrogenParents[atom - session.drawnAtomCount])).toEqual(
      Array.from({ length: hydrogens }, () => at));
    session.close();
  });
});

describe("each gesture owns its ending", () => {
  /** A first pull of atom 0 whose release waits for the engine's settle. */
  async function settling(fake: Fake) {
    const opened = await open(fake);
    const { session } = opened;
    session.grab(0);
    const first = plus(position(session, 0), [0.5, 0, 0]);
    session.aim(first);
    await session.whenQuiet();
    fake.hold("endDrag");
    session.release();
    return { ...opened, first };
  }

  it("cancelling a grab that waits for the release before it leaves that release as it is", async () => {
    const fake = fakeEngineTransport();
    const { session, first } = await settling(fake);
    session.grab(2);
    session.aim(plus(position(session, 2), [0, 0.5, 0]));
    session.cancel();
    session.cancel();
    fake.releaseHeld();
    const after = await session.whenIdle();
    expect(Array.from(after.drawn.slice(0, 3))).toEqual(first);
    expect(after.putBack).toBeUndefined();
    expect(fake.types()).toEqual(["createSession", "beginDrag", "updateDrag", "endDrag"]);
    session.close();
  });

  it("a waiting grab that was pulled and let go is pulled in its turn", async () => {
    const fake = fakeEngineTransport();
    const { session, first } = await settling(fake);
    session.grab(2);
    const second = plus(position(session, 2), [0, 0.5, 0]);
    session.aim(second);
    session.release();
    fake.releaseHeld();
    const after = await session.whenIdle();
    expect(Array.from(after.drawn.slice(0, 3))).toEqual(first);
    expect(Array.from(after.drawn.slice(6, 9))).toEqual(second);
    session.close();
  });
});

describe("every wait is bounded", () => {
  const never = <T,>() => new Promise<T>(() => undefined);
  const short = { startMs: 60, hydrogensMs: 60, frameMs: 60, settleMs: 60 };
  const opening = (extra: Partial<AtomPullOptions>) => openAtomPull({
    molecule: alanine, coords: alanineShape, checkStereo: check, placeHydrogens, transport: fakeEngineTransport().transport,
    engineStatus: async () => undefined, timeouts: short, ...extra
  });

  it.each([
    ["the status read", { engineStatus: () => never<undefined>() }, "start-timeout"],
    ["the hydrogens", { placeHydrogens: () => never<never>() }, "hydrogens"],
    ["the engine's start", { transport: { ...fakeEngineTransport().transport, start: () => never<never>() } }, "start-timeout"]
  ] as const)("opening ends at the deadline and at the abort when %s never answers", async (_name, extra, code) => {
    expect(await opening(extra)).toMatchObject({ status: "unavailable", code });
    const view = new AbortController();
    const removed = vi.spyOn(view.signal, "removeEventListener");
    const waiting = opening({ ...extra, signal: view.signal, timeouts: {} });
    await new Promise(resolve => setTimeout(resolve, 5));
    view.abort();
    expect(await waiting).toMatchObject({ status: "unavailable", code: "closed" });
    expect(removed).toHaveBeenCalled();
  });

  it("closes a session that a late start opens", async () => {
    const fake = fakeEngineTransport();
    let answer!: () => void;
    const late = new Promise<void>(resolve => { answer = resolve; });
    const start: typeof fake.transport.start = async (lines, options) => {
      await late;
      return fake.transport.start(lines, options);
    };
    expect(await opening({ transport: { ...fake.transport, start } })).toMatchObject({ code: "start-timeout" });
    answer();
    await vi.waitFor(() => expect(fake.stopped).toBe(true));
  });

  // Each fault is switched on once the session is open and the atom held.
  const faults = {
    "a send never answers": () => ({ send: () => never<never>() }),
    "a send fails": () => ({ send: async () => { throw new Error("the pipe broke"); } }),
    "a poll never answers": (inner: Fake["transport"]) => ({ send: silent(inner), poll: () => never<never>() }),
    "a poll fails": (inner: Fake["transport"]) => ({ send: silent(inner), poll: async () => { throw new Error("the pipe broke"); } })
  };
  function silent(inner: Fake["transport"]): Fake["transport"]["send"] {
    return async (handle, lines) => ({ ...await inner.send(handle, lines), stdoutLines: [] });
  }

  it.each(Object.entries(faults).flatMap(([name, fault]) =>
    (["frame", "settle"] as const).map(moment => [moment, name, fault] as const)))(
    "a %s where %s puts back the shape before the pull, on a new session", async (moment, _name, fault) => {
      const fake = fakeEngineTransport();
      let broken: Partial<Fake["transport"]> = {};
      let starts = 0;
      const transport: Fake["transport"] = {
        ...fake.transport,
        start: (lines, options) => {
          broken = {};
          // The fake stays stopped once stopped: each new session is a new one.
          if (starts++) replacement = fakeEngineTransport();
          return replacement.transport.start(lines, options);
        },
        send: (handle, lines) => (broken.send ?? replacement.transport.send)(handle, lines),
        poll: handle => (broken.poll ?? replacement.transport.poll)(handle),
        stop: handle => replacement.transport.stop(handle)
      };
      let replacement = fake;
      const { session, states } = await open(fake, { transport, timeouts: short });
      const before = whole(session.state);
      session.grab(0);
      session.aim(plus(position(session, 0), [0.5, 0, 0]));
      await session.whenQuiet();
      broken = fault(replacement.transport);
      if (moment === "frame") session.aim(plus(position(session, 0), [0.5, 0, 0]));
      else session.release();
      const after = await session.whenIdle();
      expect(after.phase).toBe("ready");
      expect(Array.from(whole(after))).toEqual(Array.from(before));
      expect(after.putBack).toBeDefined();
      expect(starts).toBe(2);
      expect(states.every(state => whole(state).every(Number.isFinite))).toBe(true);
      session.close();
    });

  it("closes on the shape before the pull when no new session comes, and close leaves no timer", async () => {
    for (const how of ["deadline", "close"] as const) {
      const fake = fakeEngineTransport();
      let starts = 0;
      let signal: AbortSignal | undefined;
      const transport: Fake["transport"] = {
        ...fake.transport,
        start: (lines, options) => {
          signal = options.signal;
          return starts++ ? never() : fake.transport.start(lines, options);
        },
        send: (handle, lines) => lines.join().includes("endDrag") ? Promise.reject(new Error("the pipe broke")) : fake.transport.send(handle, lines)
      };
      const view = new AbortController();
      const removed = vi.spyOn(view.signal, "removeEventListener");
      const { session } = await open(fake, { transport, signal: view.signal, timeouts: how === "deadline" ? short : {} });
      const before = whole(session.state);
      session.grab(0);
      session.aim(plus(position(session, 0), [0.5, 0, 0]));
      await session.whenQuiet();
      vi.useFakeTimers();
      try {
        session.release();
        await vi.advanceTimersByTimeAsync(1);
        expect(starts).toBe(2);
        if (how === "close") session.close();
        else await vi.advanceTimersByTimeAsync(short.startMs);
        expect(session.state.phase).toBe("closed");
        expect(Array.from(whole(session.state))).toEqual(Array.from(before));
        // The replacement that was starting is told to stop, and nothing is left running.
        expect(signal?.aborted).toBe(true);
        expect(removed).toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(10);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    }
  });
});

describe("the engine's own word", () => {
  it.each([
    ["a frame it says failed", "updateDrag", { status: "failed" }],
    ["a settle it says failed", "endDrag", { status: "failed" }],
    ["a settle it put back itself", "endDrag", { status: "guarded", warning: "UFF settle was refused" }]
  ] as const)("puts back and reports %s", async (_name, type, report) => {
    const fake = fakeEngineTransport({
      change: (request, messages) => {
        const event = messages.find(message => message.eventType === "energyChanged");
        if (request.type === type && event) event.forceField = { name: "UFF", ...report };
      }
    });
    const { session } = await open(fake);
    const before = whole(session.state);
    session.grab(0);
    session.aim(plus(position(session, 0), [0.5, 0, 0]));
    await session.whenQuiet();
    session.release();
    const after = await session.whenIdle();
    expect(Array.from(whole(after))).toEqual(Array.from(before));
    expect(after.putBack).toBeDefined();
    if ("warning" in report) expect(after.putBack).toBe(report.warning);
    session.close();
  });
});

describe("an energy that is not a finite number", () => {
  // As the engine prints it (`emitEnergyChanged`, `forceFieldJson`): the event has `energy: null`, its
  // report no `energy` at all.
  const noEnergy = (from: (request: Engine3DRequest) => boolean, warning?: string) => fakeEngineTransport({
    change: (request, messages) => {
      const event = messages.find(message => message.eventType === "energyChanged");
      if (!event || !from(request)) return;
      event.energy = null;
      event.forceField = { name: "UFF", status: "running", avogadroBacked: true, ...(warning ? { warning } : {}) };
    }
  });

  it("is refused at opening", async () => {
    const opening = await openAtomPull({
      molecule: alanine, coords: alanineShape, checkStereo: check, placeHydrogens, engineStatus: async () => undefined,
      transport: noEnergy(() => true).transport
    });
    expect(opening).toMatchObject({ status: "unavailable", code: "start-failed", reason: expect.stringMatching(/not finite/) });
  });

  it("shows no frame that has none, and the pull goes on with the next that has", async () => {
    let bad = 0;
    const fake = noEnergy(request => request.type === "updateDrag" && bad-- > 0);
    const { session, states } = await open(fake);
    const start = position(session, 0);
    session.grab(0);
    bad = 1;
    const target = plus(start, [0.5, 0, 0]);
    session.aim(target);
    await session.whenQuiet();
    // Not shown; asked once more on a fresh seed, and that one is.
    expect(fake.types().slice(1)).toEqual(["beginDrag", "updateDrag", "createSession", "beginDrag", "updateDrag"]);
    expect(states.filter(state => state.gap?.heldBy === "geometry").map(state => state.drawn[0])).toEqual(
      expect.arrayContaining([start[0]]));
    expect(position(session, 0)).toEqual(target);
    session.release();
    expect((await session.whenIdle()).putBack).toBeUndefined();
    session.close();
  });

  it.each(["updateDrag", "endDrag"] as const)("is refused in the answer to %s", async type => {
    const { session } = await open(noEnergy(request => request.type === type));
    const before = whole(session.state);
    session.grab(0);
    session.aim(plus(position(session, 0), [0.5, 0, 0]));
    await session.whenQuiet();
    session.release();
    const after = await session.whenIdle();
    expect(Array.from(whole(after))).toEqual(Array.from(before));
    expect(after.putBack).toMatch(/not finite/);
    session.close();
  });

  it("is refused at a reseed", async () => {
    let opened = false;
    const { session } = await open(noEnergy(request => request.type === "createSession" && opened));
    opened = true;
    session.grab(0);
    session.aim(plus(position(session, 0), [0.5, 0, 0]));
    await session.whenQuiet();
    session.cancel();
    const after = await session.whenIdle();
    expect(after).toMatchObject({ phase: "closed", closedReason: expect.stringMatching(/not finite/) });
  });

  it("is taken where the report says it is past the display range", async () => {
    const { session } = await open(noEnergy(() => true,
      "UFF energy exceeded the display range during constrained local relaxation."));
    session.grab(0);
    const target = plus(position(session, 0), [0.4, 0, 0]);
    session.aim(target);
    session.release();
    const after = await session.whenIdle();
    expect(after.putBack).toBeUndefined();
    expect(Array.from(after.drawn.slice(0, 3))).toEqual(target);
    session.close();
  });
});

// A refused step's reason takes the display-range warning's place, and no atom moved in that frame.
it("goes on after a guarded frame whose energy is past the display range", async () => {
  const fake = fakeEngineTransport({
    change: (request, messages) => {
      const event = messages.find(message => message.eventType === "energyChanged");
      if (!event || request.type !== "updateDrag") return;
      event.energy = null;
      event.forceField = { name: "UFF", status: "guarded", avogadroBacked: true,
        warning: "Rejected UFF step because bonded atoms collapsed together." };
    }
  });
  const { session } = await open(fake);
  session.grab(0);
  session.aim(plus(position(session, 0), [0.4, 0, 0]));
  session.release();
  expect((await session.whenIdle()).putBack).toBeUndefined();
  session.close();
});

describe("a trace that throws", () => {
  it("changes nothing: the pull, a failure and the next pull all finish", async () => {
    let broken = false;
    const fake = fakeEngineTransport({
      change: (request, messages) => {
        const response = messages.find(message => message.type === "response")!;
        if (request.type === "updateDrag" && broken) Object.assign(response, { ok: false, error: "UFF failed", result: undefined });
      }
    });
    const { session } = await open(fake, { trace: () => { throw new Error("the measurement broke"); } });
    session.grab(0);
    const target = plus(position(session, 0), [0.5, 0, 0]);
    session.aim(target);
    session.release();
    const kept = await session.whenIdle();
    expect(kept.putBack).toBeUndefined();
    expect(Array.from(kept.drawn.slice(0, 3))).toEqual(target);
    broken = true;
    session.grab(0);
    session.aim(plus(position(session, 0), [0.5, 0, 0]));
    const after = await session.whenIdle();
    expect(after).toMatchObject({ phase: "ready", putBack: "UFF failed" });
    session.close();
  });
});
