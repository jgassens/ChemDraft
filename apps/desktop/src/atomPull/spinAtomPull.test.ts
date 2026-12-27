// Atom pulling in Spin 3D without the window: a fake session whose reports the test sends, and a host
// that records what the window would do. Every order of press, start, move, release, second press, Esc,
// lost capture (a release by the window), flatten (busy and whenIdle) and close (end).
import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import type { Spin3dState } from "../documentWindow/canvas/Spin3dOverlayView";
import type { Spin3dStereoReference } from "../interaction/spin3dStereo";
import { quatFromAxisAngle, quatIdentity, type Quaternion } from "../interaction/rotation3d";
import { projectSpin } from "../interaction/spinOverlay";
import { spinOverlayAtomAt, spinOverlayPagePointOf, spinPullTarget } from "../interaction/spinOverlayPick";
import type { AtomPullOpening, AtomPullOptions, AtomPullSession, AtomPullState, AtomPullVec3 } from "./atomPullController";
import { haloFor } from "./SpinAtomPullView";
import {
  setSpinAtomPullOptionsForTesting, SpinAtomPull, spinPullPointer, spinPullPreflight,
  type SpinAtomPullHost, type SpinPullPointer
} from "./spinAtomPull";

/** Three carbons in a bent chain, in Angstrom. */
const COORDS = Float64Array.from([0, 0, 0, 1.5, 0, 0, 2.2, 1.3, 0]);

function moleculeOf(atoms = 3, element = "C"): MoleculeObject {
  return {
    id: "m1", type: "molecule", x: 0, y: 0, width: 10, height: 10,
    atoms: Array.from({ length: atoms }, (_, i) => ({ id: `a${i}`, element, x: i * 10, y: 0 })),
    bonds: Array.from({ length: atoms - 1 }, (_, i) => ({ id: `b${i}`, fromAtomId: `a${i}`, toAtomId: `a${i + 1}`, order: "single" }))
  } as unknown as MoleculeObject;
}

function viewOf(molecule = moleculeOf(), coords3d = COORDS, quat: Quaternion = quatIdentity()): Spin3dState {
  return {
    sourceMolecule: molecule, objectId: molecule.id, quat, coords3d,
    bondPairs: molecule.bonds.map((_, i) => [i, i + 1] as [number, number]),
    atomLabels: [], atomLabelStyles: [], atoms: molecule.atoms,
    placement: { centerX: 300, centerY: 300, scale: 30 },
    selectionBox: { x: 250, y: 250, width: 100, height: 100 }, dragging: false
  };
}

/** A session whose state the test sets; it records what it was asked. */
class FakeSession implements AtomPullSession {
  readonly drawnAtomCount: number;
  readonly atomCount: number;
  readonly standInAtoms = [];
  readonly standInHydrogens = [];
  readonly unheldStereo = [];
  state: AtomPullState;
  calls: string[] = [];
  aims: AtomPullVec3[] = [];
  closed = false;
  private listeners = new Set<(state: AtomPullState) => void>();
  constructor(drawn: Float64Array) {
    this.drawnAtomCount = drawn.length / 3;
    this.atomCount = this.drawnAtomCount;
    this.state = { phase: "ready", revision: 0, drawn: drawn.slice(), hydrogens: new Float64Array(), hydrogenParents: [] };
  }
  subscribe(listener: (state: AtomPullState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  report(change: Partial<AtomPullState>) {
    this.state = { ...this.state, ...change, revision: this.state.revision + 1 };
    for (const listener of [...this.listeners]) listener(this.state);
  }
  grab(atom: number) {
    this.calls.push(`grab ${atom}`);
    const at = [this.state.drawn[3 * atom]!, this.state.drawn[3 * atom + 1]!, this.state.drawn[3 * atom + 2]!] as const;
    this.report({ phase: "pulling", heldAtom: atom, heldPosition: at, target: undefined, gap: undefined, putBack: undefined });
    return true;
  }
  aim(point: AtomPullVec3) {
    this.calls.push("aim");
    this.aims.push(point);
    this.report({ target: point });
  }
  release() {
    this.calls.push("release");
    this.report({ phase: "settling", heldAtom: undefined, heldPosition: undefined, target: undefined, gap: undefined });
  }
  cancel() {
    this.calls.push("cancel");
    this.report({ phase: "settling", heldAtom: undefined, heldPosition: undefined, target: undefined, gap: undefined });
  }
  optimize() {
    this.calls.push("optimize");
  }
  close() {
    this.closed = true;
    this.calls.push("close");
  }
  whenIdle() { return Promise.resolve(this.state); }
  whenQuiet() { return Promise.resolve(this.state); }
}

function setUp(options: {
  view?: Spin3dState; reference?: Spin3dStereoReference | null; interactive3d?: boolean; preflight?: (molecule: MoleculeObject) => string | undefined;
  refining?: () => boolean;
} = {}) {
  let view: Spin3dState | undefined = options.view ?? viewOf();
  const opens: { options: AtomPullOptions; resolve: (opening: AtomPullOpening) => void }[] = [];
  const open = vi.fn((openOptions: AtomPullOptions) => new Promise<AtomPullOpening>(resolve => opens.push({ options: openOptions, resolve })));
  const statuses: string[] = [];
  const turns: SpinPullPointer[] = [];
  const shown: Float64Array[] = [];
  const checked: [ArrayLike<number>, boolean | undefined][] = [];
  const reference = options.reference === null ? undefined : options.reference ?? {
    checkGeometry: (coords: ArrayLike<number>, confirm?: boolean) => { checked.push([coords, confirm]); return undefined; }
  } as unknown as Spin3dStereoReference;
  const host: SpinAtomPullHost = {
    view: () => view,
    interactive3d: () => options.interactive3d ?? false,
    show: coords3d => { shown.push(coords3d); view = { ...view!, coords3d }; },
    status: message => statuses.push(message),
    turn: pointer => turns.push(pointer),
    refining: options.refining ?? (() => false),
    stereoReference: async () => reference
  };
  const pull = new SpinAtomPull(open, options.preflight);
  pull.connect(host);
  /** Hands the newest opening a ready fake session, and lets the controller take it. */
  const ready = async (which?: number) => {
    await flush();
    const index = which ?? opens.length - 1;
    const session = new FakeSession(opens[index]!.options.coords as Float64Array);
    opens[index]!.resolve({ status: "ready", session });
    await flush();
    return session;
  };
  const unavailable = async (reason: string, code: "metal" | "start-failed" = "metal") => {
    await flush();
    opens.at(-1)!.resolve({ status: "unavailable", code, reason });
    await flush();
  };
  return {
    pull, host, open, opens, statuses, turns, shown, checked, ready, unavailable,
    get view() { return view!; },
    setView(next: Spin3dState | undefined) { view = next; }
  };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** The page point where `view` draws atom `index`. */
function atomOnPage(view: Spin3dState, index: number) {
  const atom = projectSpin(view.coords3d, view.bondPairs, view.quat, view.placement).atoms[index]!;
  return { x: atom.sx, y: atom.sy };
}

function pointer(page: { x: number; y: number }, extra: Partial<SpinPullPointer> = {}): SpinPullPointer {
  return {
    pointerId: 1, button: 0, pageX: page.x, pageY: page.y, clientX: page.x, clientY: page.y,
    pointerType: "mouse", pxPerUnit: 1, ...extra
  };
}

describe("a press", () => {
  it("on an atom pulls and starts the engine; on empty space, with another button or with Interactive 3D it does nothing new", async () => {
    const t = setUp();
    expect(t.pull.press(pointer({ x: 10, y: 10 }))).toBeUndefined();
    // Another button on an atom turns (as inside the rotate area), so it never flattens.
    expect(t.pull.press(pointer(atomOnPage(t.view, 1), { button: 2 }))).toBe("turn");
    expect(t.open).not.toHaveBeenCalled();
    expect(t.pull.press(pointer(atomOnPage(t.view, 1)))).toBe("pull");
    await flush();
    expect(t.open).toHaveBeenCalledOnce();
    // The session opens on what the overlay shows, checked by the overlay's reference, strictly.
    const options = t.opens[0]!.options;
    expect(options.coords).toBe(COORDS);
    expect(options.molecule).toBe(t.view.sourceMolecule);
    expect(options.checkStereo(COORDS.slice())).toBeUndefined();
    expect(t.checked.at(-1)?.[1]).toBe(true);

    const interactive = setUp({ interactive3d: true });
    expect(interactive.pull.press(pointer(atomOnPage(interactive.view, 1)))).toBeUndefined();
    await flush();
    expect(interactive.open).not.toHaveBeenCalled();
  });

  it("on a turning overlay turns on an atom, never flattens, and leaves empty space to the window", () => {
    const t = setUp({ view: { ...viewOf(), dragging: true } });
    expect(t.pull.press(pointer(atomOnPage(t.view, 1)))).toBe("turn");
    expect(t.pull.press(pointer({ x: 10, y: 10 }))).toBeUndefined();
    expect(t.open).not.toHaveBeenCalled();
  });

  it("hits as Interactive 3D's tug does: within half a median bond, the atom nearest the viewer on a tie", () => {
    const view = viewOf();
    const at = atomOnPage(view, 2);
    expect(spinOverlayAtomAt(view, at.x, at.y)).toBe(2);
    // Half a median bond (1.5 A here, 30 px per A) is 22.5 px.
    expect(spinOverlayAtomAt(view, at.x + 22, at.y)).toBe(2);
    expect(spinOverlayAtomAt(view, at.x + 23, at.y)).toBeUndefined();
    // Two atoms on one spot: the one with the larger depth wins.
    const stacked = viewOf(moleculeOf(2), Float64Array.from([0, 0, 0, 0, 0, 1]));
    const spot = atomOnPage(stacked, 0);
    expect(spinOverlayAtomAt(stacked, spot.x, spot.y)).toBe(1);
  });
});

describe("the start", () => {
  it("keeps a press and only its newest position, and grabs once the engine is ready", async () => {
    const t = setUp();
    const at = atomOnPage(t.view, 2);
    t.pull.press(pointer(at));
    expect(t.pull.busy()).toBe(true);
    expect(t.pull.move(pointer({ x: at.x + 10, y: at.y }))).toBe(true);
    expect(t.pull.move(pointer({ x: at.x + 30, y: at.y - 15 }))).toBe(true);
    const session = await t.ready();
    expect(session.calls).toEqual(["grab 2", "aim"]);
    expect(session.aims[0]).toEqual(spinPullTarget(t.view, {
      pressPage: at, startModel: [2.2, 1.3, 0], pressCentroid: [3.7 / 3, 1.3 / 3, 0]
    }, { pageX: at.x + 30, pageY: at.y - 15 }));
    // 30 px right, 15 px up at 30 px per A, face on.
    expect(session.aims[0]![0]).toBeCloseTo(3.2);
    expect(session.aims[0]![1]).toBeCloseTo(1.8);
  });

  it("ends without a pull when the release comes first, and the next press uses the session", async () => {
    const t = setUp();
    t.pull.press(pointer(atomOnPage(t.view, 0)));
    expect(t.pull.release(1)).toBe(true);
    expect(t.pull.busy()).toBe(false);
    const session = await t.ready();
    expect(session.calls).toEqual([]);
    expect(t.shown).toEqual([]);
    expect(t.pull.press(pointer(atomOnPage(t.view, 1)))).toBe("pull");
    expect(session.calls).toEqual(["grab 1"]);
    expect(t.open).toHaveBeenCalledOnce();
  });

  it("puts nothing back and grabs nothing after Esc, and the release then does nothing", async () => {
    const t = setUp();
    t.pull.press(pointer(atomOnPage(t.view, 0)));
    expect(t.pull.cancel()).toBe(true);
    expect(t.pull.move(pointer({ x: 0, y: 0 }))).toBe(true);
    const session = await t.ready();
    expect(session.calls).toEqual([]);
    expect(t.pull.release(1)).toBe(true);
    expect(session.calls).toEqual([]);
    expect(t.pull.busy()).toBe(false);
  });

  it("is ended by close: the opening is aborted, and a session that comes late is closed", async () => {
    const t = setUp();
    t.pull.press(pointer(atomOnPage(t.view, 0)));
    await flush();
    const signal = t.opens[0]!.options.signal!;
    const idle = t.pull.whenIdle();
    t.pull.end();
    expect(signal.aborted).toBe(true);
    await expect(idle).resolves.toBeUndefined();
    const late = new FakeSession(COORDS);
    t.opens[0]!.resolve({ status: "ready", session: late });
    await flush();
    expect(late.closed).toBe(true);
    expect(t.pull.held()).toBe(false);
  });
});

describe("a pull", () => {
  async function pulling() {
    const t = setUp();
    const at = atomOnPage(t.view, 2);
    expect(t.pull.press(pointer(at))).toBe("pull");
    const session = await t.ready();
    return Object.assign(t, { session, at });
  }

  it("shows what the session reports, keeps it after release, and is idle once settled", async () => {
    const t = await pulling();
    const { pull, session, shown, at } = t;
    pull.move(pointer({ x: at.x + 30, y: at.y }));
    expect(session.calls).toEqual(["grab 2", "aim"]);
    const frame = Float64Array.from([0, 0, 0, 1.5, 0, 0, 3.1, 1.2, 0]);
    session.report({ drawn: frame });
    expect(shown.at(-1)).toBe(frame);
    expect(t.view.coords3d).toBe(frame);
    // A report that moved nothing shows nothing.
    session.report({});
    expect(shown).toHaveLength(1);
    expect(pull.release(1)).toBe(true);
    expect(session.calls.at(-1)).toBe("release");
    let idle = false;
    void pull.whenIdle().then(() => { idle = true; });
    await flush();
    expect(idle).toBe(false);
    const settled = Float64Array.from([0, 0, 0, 1.5, 0, 0, 3.0, 1.1, 0.1]);
    session.report({ phase: "ready", drawn: settled });
    await flush();
    expect(idle).toBe(true);
    expect(t.view.coords3d).toBe(settled);
    expect(pull.busy()).toBe(false);
  });

  it("makes up the centroid's drift, so the atom stays under the pointer", async () => {
    const t = await pulling();
    const { pull, session, at } = t;
    pull.move(pointer({ x: at.x + 30, y: at.y }));
    // The atom got where it was sent: the centroid moved 1/3 A, and the overlay draws it a third short.
    session.report({ drawn: Float64Array.from([0, 0, 0, 1.5, 0, 0, 3.2, 1.3, 0]) });
    const shortBy = spinOverlayPagePointOf(t.view, t.view.coords3d, [3.2, 1.3, 0]);
    expect(shortBy.x).toBeCloseTo(at.x + 20);
    // The next move asks for the drift on top, so the atom is drawn under the pointer again.
    pull.move(pointer({ x: at.x + 30, y: at.y }));
    const aimed = session.aims.at(-1)!;
    expect(aimed[0]).toBeCloseTo(3.2 + 1 / 3);
    expect(aimed[1]).toBeCloseTo(1.3);
  });

  it("ignores a second pointer, its moves and its release", async () => {
    const t = await pulling();
    const { pull, session, at } = t;
    expect(pull.press(pointer(atomOnPage(t.view, 0), { pointerId: 2 }))).toBe("ignored");
    expect(pull.press(pointer({ x: 5, y: 5 }, { pointerId: 2 }))).toBe("ignored");
    expect(pull.move(pointer({ x: at.x + 9, y: at.y }, { pointerId: 2 }))).toBe(false);
    expect(pull.release(2)).toBe(false);
    expect(session.calls).toEqual(["grab 2"]);
    expect(pull.held()).toBe(true);
  });

  it("counts a lost capture as the release (the window calls release for it)", async () => {
    const { pull, session } = await pulling();
    expect(pull.release(7)).toBe(false);
    expect(pull.release(1)).toBe(true);
    expect(session.calls).toEqual(["grab 2", "release"]);
    expect(pull.release(1)).toBe(false);
  });

  it("is put back by the first Esc, and the second Esc is the view's", async () => {
    const { pull, session, at } = await pulling();
    pull.move(pointer({ x: at.x + 30, y: at.y }));
    expect(pull.cancel()).toBe(true);
    expect(session.calls.at(-1)).toBe("cancel");
    // The pointer is still down: its moves go nowhere, its release lets nothing go.
    pull.move(pointer({ x: at.x + 60, y: at.y }));
    expect(session.calls.filter(call => call === "aim")).toHaveLength(1);
    expect(pull.cancel()).toBe(false);
    expect(pull.release(1)).toBe(true);
    expect(session.calls.at(-1)).toBe("cancel");
  });

  it("is put back by Esc while it settles; with nothing going on Esc is the view's", async () => {
    const { pull, session } = await pulling();
    pull.release(1);
    expect(pull.cancel()).toBe(true);
    expect(session.calls.slice(-2)).toEqual(["release", "cancel"]);
    expect(pull.cancel()).toBe(false);
    session.report({ phase: "ready" });
    expect(pull.cancel()).toBe(false);
  });

  it("keeps the next press made during the settle", async () => {
    const t = await pulling();
    const { pull, session } = t;
    pull.release(1);
    expect(pull.press(pointer(atomOnPage(t.view, 0)))).toBe("pull");
    expect(session.calls).toEqual(["grab 2", "release", "grab 0"]);
  });

  it("says once why a pull was put back", async () => {
    const { pull, session, statuses } = await pulling();
    pull.release(1);
    session.report({ phase: "ready", putBack: "the stereocenter at C2 would invert" });
    session.report({ phase: "ready" });
    expect(statuses).toEqual(["The pull was put back: the stereocenter at C2 would invert."]);
  });

  it.each([
    ["the stereocenter at C2 would invert.", "The pull was put back: the stereocenter at C2 would invert."],
    ["Rejected UFF step because it would invert or flatten a stereocenter.", "The pull was put back: it would turn over a stereocenter."],
    ["Rejected UFF step because a bond stretched too far", "The pull was put back: a bond would stretch too far."],
    ["UFF energy exceeded the display range during constrained local relaxation.", "The pull was put back: UFF found no usable shape there."]
  ])("says a put-back for %j in plain words with one full stop", async (putBack, said) => {
    const { pull, session, statuses } = await pulling();
    pull.release(1);
    session.report({ phase: "ready", putBack });
    expect(statuses).toEqual([said]);
  });

  it("draws a line and a mark only while the held atom can't follow", async () => {
    const { pull, session, at } = await pulling();
    const seen: unknown[] = [];
    pull.subscribe(() => seen.push(pull.snapshot()));
    pull.move(pointer({ x: at.x + 30, y: at.y }));
    expect(pull.snapshot()).toMatchObject({ held: false });
    session.report({ gap: { distance: 0.6, heldBy: "stereo" } });
    expect(pull.snapshot()).toMatchObject({ held: true, heldPosition: [2.2, 1.3, 0] });
    const same = pull.snapshot();
    session.report({});
    expect(pull.snapshot()).toBe(same);
    pull.release(1);
    expect(pull.snapshot()).toBeUndefined();
    expect(seen.length).toBeGreaterThan(1);
  });

  it("flattens only after the settle: busy, and whenIdle resolves after the settled shape is shown", async () => {
    const t = await pulling();
    const { pull, session, at } = t;
    pull.move(pointer({ x: at.x + 30, y: at.y }));
    expect(pull.busy()).toBe(true);
    pull.release(1);
    expect(pull.busy()).toBe(true);
    const settled = Float64Array.from([0, 0, 0, 1.5, 0, 0, 2.9, 1.3, 0]);
    const done = pull.whenIdle().then(() => t.view.coords3d);
    session.report({ phase: "ready", drawn: settled });
    await expect(done).resolves.toBe(settled);
  });

  it("lets presses start nothing while a flatten waits, and takes them again if the flatten is refused", async () => {
    const t = await pulling();
    const { pull, session, statuses, at } = t;
    pull.release(1);
    // A flatten that asks just before it commits, while the pull is still settling, says why it does nothing.
    expect(pull.refusesFlatten()).toBe(true);
    expect(statuses.at(-1)).toContain("Not flattened: an atom is still being pulled.");
    const flatten = vi.fn(async () => {}); // returns with the view still open: the window refused it
    const done = pull.flattenAfterSettle(() => 1, flatten);
    expect(pull.press(pointer(at))).toBe("ignored");
    expect(flatten).not.toHaveBeenCalled();
    session.report({ phase: "ready" });
    await done;
    expect(flatten).toHaveBeenCalledOnce();
    expect(pull.refusesFlatten()).toBe(false);
    expect(pull.press(pointer(atomOnPage(t.view, 1)))).toBe("pull");
  });

  it("is closed by end, and nothing it reports later reaches the window", async () => {
    const { pull, session, shown, statuses } = await pulling();
    pull.end();
    expect(session.closed).toBe(true);
    expect(pull.held()).toBe(false);
    session.report({ drawn: Float64Array.from([9, 9, 9, 1.5, 0, 0, 2.2, 1.3, 0]), putBack: "late" });
    expect(shown).toEqual([]);
    expect(statuses).toEqual([]);
  });

  it("starts over on what the overlay shows when someone else changed the shape", async () => {
    const t = await pulling();
    const { pull, session, open } = t;
    pull.release(1);
    session.report({ phase: "ready" });
    t.setView({ ...t.view, coords3d: Float64Array.from([0, 0, 0, 1.4, 0, 0, 2.1, 1.2, 0]) });
    expect(pull.press(pointer(atomOnPage(t.view, 1)))).toBe("pull");
    expect(session.closed).toBe(true);
    await flush();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("starts over for another molecule", async () => {
    const t = await pulling();
    const { pull, session, open } = t;
    pull.release(1);
    const other = viewOf({ ...moleculeOf(), id: "m2" } as MoleculeObject);
    t.setView(other);
    expect(pull.press(pointer(atomOnPage(other, 0)))).toBe("pull");
    expect(session.closed).toBe(true);
    await flush();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("stops being offered when the engine stops, and says so once", async () => {
    const t = await pulling();
    const { pull, session, statuses, open } = t;
    session.report({ phase: "closed", closedReason: "the 3D engine stopped: the worker crashed" });
    expect(pull.held()).toBe(false);
    expect(statuses).toEqual(["Pulling atoms isn't available for this molecule: the 3D engine stopped: the worker crashed. Dragging it turns it."]);
    expect(pull.press(pointer(atomOnPage(t.view, 0)))).toBe("turn");
    expect(open).toHaveBeenCalledOnce();
  });
});

describe("not available", () => {
  it("turns the press that found out, says why once, and later presses turn without trying again", async () => {
    const t = setUp();
    const at = atomOnPage(t.view, 1);
    t.pull.press(pointer(at));
    t.pull.move(pointer({ x: at.x + 12, y: at.y + 4 }));
    await t.unavailable("pulling a molecule with a metal (Mg) isn't supported");
    expect(t.turns).toEqual([pointer({ x: at.x + 12, y: at.y + 4 })]);
    expect(t.statuses).toEqual([
      "Pulling atoms isn't available for this molecule: pulling a molecule with a metal (Mg) isn't supported. Dragging it turns it."
    ]);
    expect(t.pull.held()).toBe(false);
    expect(t.pull.press(pointer(at))).toBe("turn");
    expect(t.pull.press(pointer({ x: 5, y: 5 }))).toBeUndefined();
    expect(t.open).toHaveBeenCalledOnce();
    expect(t.statuses).toHaveLength(1);
  });

  it.each([
    ["pulling a molecule with a metal (Mg) isn't supported.", "pulling a molecule with a metal (Mg) isn't supported"],
    ["UFF requires at least two atoms.", "UFF can't work with this shape"],
    ["Rejected UFF step because it would twist a double bond toward its other side", "it would turn a double bond to its other side (E/Z)"]
  ])("says a refusal for %j in plain words with one full stop", async (reason, words) => {
    const t = setUp();
    const at = atomOnPage(t.view, 1);
    t.pull.press(pointer(at));
    await t.unavailable(reason);
    expect(t.statuses).toEqual([`Pulling atoms isn't available for this molecule: ${words}. Dragging it turns it.`]);
  });

  it("found out at the press turns that press at once, with all of its drag, and starts nothing", async () => {
    const preflight = vi.fn(() => "pulling a molecule with a metal (Mg) isn't supported");
    const t = setUp({ preflight });
    const at = atomOnPage(t.view, 1);
    expect(t.pull.press(pointer({ x: 5, y: 5 }))).toBeUndefined();
    expect(preflight).not.toHaveBeenCalled();
    expect(t.pull.press(pointer(at))).toBe("turn");
    // The window turns a "turn" press itself, from the press point.
    expect(t.turns).toEqual([]);
    expect(t.pull.held()).toBe(false);
    expect(t.pull.busy()).toBe(false);
    expect(t.pull.press(pointer(at))).toBe("turn");
    await flush();
    expect(t.open).not.toHaveBeenCalled();
    expect(preflight).toHaveBeenCalledOnce();
    expect(t.statuses).toEqual([
      "Pulling atoms isn't available for this molecule: pulling a molecule with a metal (Mg) isn't supported. Dragging it turns it."
    ]);
  });

  it("is checked at the press the way the session checks: no worker for hydrogens, a metal, or nothing", () => {
    try {
      // Node has no Worker, so without a hydrogen placer pulling can't run here.
      expect(spinPullPreflight(moleculeOf())).toContain("no worker");
      setSpinAtomPullOptionsForTesting({ placeHydrogens: async () => { throw new Error("unused"); } });
      expect(spinPullPreflight(moleculeOf())).toBeUndefined();
      expect(spinPullPreflight(moleculeOf(3, "Fe"))).toMatch(/metal \(Fe\)/);
    } finally {
      setSpinAtomPullOptionsForTesting(undefined);
    }
  });

  it("turns nothing when the press was already let go", async () => {
    const t = setUp();
    t.pull.press(pointer(atomOnPage(t.view, 1)));
    t.pull.release(1);
    await t.unavailable("the 3D engine didn't start: no worker", "start-failed");
    expect(t.turns).toEqual([]);
    expect(t.statuses).toHaveLength(1);
  });

  it("without a stereo reference", async () => {
    const t = setUp({ reference: null });
    t.pull.press(pointer(atomOnPage(t.view, 1)));
    await flush();
    await flush();
    expect(t.open).not.toHaveBeenCalled();
    expect(t.turns).toHaveLength(1);
    expect(t.statuses[0]).toContain("its stereochemistry couldn't be checked");
  });

  it("as too large only when the session says so: the glue has no size limit of its own", async () => {
    const big = moleculeOf(600);
    const coords = Float64Array.from(big.atoms.flatMap((_, i) => [i * 1.5, (i % 2) * 0.8, 0]));
    const t = setUp({ view: viewOf(big, coords) });
    expect(t.pull.press(pointer(atomOnPage(t.view, 5)))).toBe("pull");
    await flush();
    expect(t.open).toHaveBeenCalledOnce();
  });

  it("is forgotten when the overlay ends", async () => {
    const t = setUp();
    t.pull.press(pointer(atomOnPage(t.view, 1)));
    await t.unavailable("pulling a molecule with a metal (Mg) isn't supported");
    t.pull.end();
    expect(t.pull.press(pointer(atomOnPage(t.view, 1)))).toBe("pull");
  });
});

describe("the geometry", () => {
  it("un-projects the pointer into the view plane at any orientation", () => {
    const quat = quatFromAxisAngle([1, 1, 0.3], 1.1);
    const view = viewOf(moleculeOf(), COORDS, quat);
    const at = atomOnPage(view, 2);
    const target = spinPullTarget(view, { pressPage: at, startModel: [2.2, 1.3, 0], pressCentroid: [3.7 / 3, 1.3 / 3, 0] },
      { pageX: at.x + 25, pageY: at.y - 40 });
    const onPage = spinOverlayPagePointOf(view, view.coords3d, target);
    expect(onPage.x).toBeCloseTo(at.x + 25);
    expect(onPage.y).toBeCloseTo(at.y - 40);
    // In the view plane: its depth is the atom's.
    const depth = (point: readonly number[]) => projectSpin(Float64Array.from([...COORDS, ...point]),
      [], quat, view.placement).atoms[3]!;
    expect(depth(target).depth).toBeCloseTo(depth([2.2, 1.3, 0]).depth);
  });

  it("reads a pointer event and the screen scale, and a replayed snapshot as the primary button of a mouse", () => {
    const currentTarget = { getBoundingClientRect: () => ({ width: 1200 }) };
    const at = { x: 3, y: 4 };
    expect(spinPullPointer({ pointerId: 4, clientX: 1, clientY: 2, button: 2, pointerType: "pen", currentTarget }, { width: 600 }, at))
      .toEqual({ pointerId: 4, button: 2, pageX: 3, pageY: 4, clientX: 1, clientY: 2, pointerType: "pen", pxPerUnit: 2 });
    expect(spinPullPointer({ pointerId: 4, clientX: 1, clientY: 2, currentTarget }, { width: 0 }, at))
      .toMatchObject({ button: 0, pointerType: "mouse", pxPerUnit: 1 });
  });

  it("puts the line on a halo of the opposite lightness", () => {
    expect(haloFor("#000000")).toBe("#ffffff");
    expect(haloFor("#222")).toBe("#ffffff");
    expect(haloFor("#f0f0f0")).toBe("#111111");
    expect(haloFor("rgb(250, 250, 250)")).toBe("#111111");
    expect(haloFor("currentColor")).toBe("#ffffff");
  });
});

describe("what lights up", () => {
  /** The overlay with its view box and the pointer at a page point, `zoom` screen pixels to the unit. */
  const PAGE = { width: 600, height: 600 };
  function hoverAt(t: ReturnType<typeof setUp>, page: { x: number; y: number }, extra: Partial<SpinPullPointer> = {}) {
    t.pull.point(pointer(page, extra), PAGE);
    return t.pull.look(t.view);
  }

  it("is the atom under the pointer, nothing between two atoms or beside the molecule, at two zooms", () => {
    const t = setUp();
    const [first, second] = [atomOnPage(t.view, 0), atomOnPage(t.view, 1)];
    for (const pxPerUnit of [1, 4]) {
      expect(hoverAt(t, second, { pxPerUnit })).toEqual({ lit: 1, cursor: "grab" });
      // Half way along a 45 px bond: within half a bond (22.5 px) of neither end by a hair.
      const between = { x: (first.x + second.x) / 2, y: first.y - 2 };
      expect(hoverAt(t, between, { pxPerUnit })).toEqual({ cursor: "turn" });
      // Inside the rotate area but clear of the atoms, then outside it.
      expect(hoverAt(t, { x: second.x, y: second.y + 40 }, { pxPerUnit })).toEqual({ cursor: "turn" });
      expect(hoverAt(t, { x: 20, y: 20 }, { pxPerUnit })).toEqual({ cursor: "default" });
    }
    t.pull.point();
    expect(t.pull.look(t.view)).toEqual({});
  });

  it("keeps a grab area of 14 screen pixels (22 for touch) when zoomed out, or half a bond if larger", () => {
    const t = setUp();
    const at = atomOnPage(t.view, 0);
    const left = (px: number) => ({ x: at.x - px, y: at.y });
    // At a quarter zoom 14 screen pixels are 56 page units, far more than half a bond.
    expect(hoverAt(t, left(55), { pxPerUnit: 0.25 }).lit).toBe(0);
    expect(hoverAt(t, left(57), { pxPerUnit: 0.25 }).lit).toBeUndefined();
    expect(hoverAt(t, left(87), { pxPerUnit: 0.25, pointerType: "touch" }).lit).toBe(0);
    expect(hoverAt(t, left(89), { pxPerUnit: 0.25, pointerType: "touch" }).lit).toBeUndefined();
    expect(hoverAt(t, left(55), { pxPerUnit: 0.25, pointerType: "pen" }).lit).toBe(0);
    // Zoomed in, half a bond (22.5 page units) is the larger.
    expect(hoverAt(t, left(22), { pxPerUnit: 4 }).lit).toBe(0);
    expect(hoverAt(t, left(23), { pxPerUnit: 4 }).lit).toBeUndefined();
  });

  it.each([[0.25, "mouse"], [1, "mouse"], [4, "mouse"], [1, "touch"]] as const)(
    "is exactly the atom a press pulls, on a grid of pointer positions at zoom %s with a %s", (pxPerUnit, pointerType) => {
      const view = viewOf(moleculeOf(), COORDS, quatFromAxisAngle([1, 1, 0.3], 0.9));
      let lit = 0;
      for (let x = 220; x <= 380; x += 7) {
        for (let y = 220; y <= 380; y += 7) {
          const t = setUp({ view });
          const extra = { pxPerUnit, pointerType };
          const look = hoverAt(t, { x, y }, extra);
          const press = t.pull.press(pointer({ x, y }, extra));
          // While it is held the light is on the atom taken.
          expect(t.pull.look(t.view).lit).toBe(look.lit);
          expect(press === "pull").toBe(look.lit !== undefined);
          if (look.lit !== undefined) lit += 1;
          t.pull.end();
        }
      }
      expect(lit).toBeGreaterThan(5);
    });

  it("gives the atom nearest the pointer where grab areas overlap", () => {
    const t = setUp();
    const [first, second] = [atomOnPage(t.view, 0), atomOnPage(t.view, 1)];
    const nearer = { x: first.x + 0.4 * (second.x - first.x), y: first.y };
    expect(hoverAt(t, nearer, { pxPerUnit: 0.25 }).lit).toBe(0);
    expect(hoverAt(t, { x: first.x + 0.6 * (second.x - first.x), y: first.y }, { pxPerUnit: 0.25 }).lit).toBe(1);
  });

  it("is nothing, with the cursor for turning, where pulling isn't available: known ahead or after a refusal", async () => {
    const metal = setUp({ preflight: () => "pulling a molecule with a metal (Mg) isn't supported" });
    expect(hoverAt(metal, atomOnPage(metal.view, 1))).toEqual({ cursor: "turn" });
    // Hovering says nothing; only a press does.
    expect(metal.statuses).toEqual([]);

    const t = setUp();
    const at = atomOnPage(t.view, 1);
    expect(hoverAt(t, at).lit).toBe(1);
    t.pull.press(pointer(at));
    await t.unavailable("the 3D engine didn't start", "start-failed");
    t.pull.release(1);
    expect(hoverAt(t, at)).toEqual({ cursor: "turn" });
  });

  it("is nothing while the overlay turns or Interactive 3D has the molecule; grabbing while held", () => {
    const turning = setUp({ view: { ...viewOf(), dragging: true } });
    expect(hoverAt(turning, atomOnPage(turning.view, 1))).toEqual({ cursor: "turn" });
    const interactive = setUp({ interactive3d: true });
    expect(hoverAt(interactive, atomOnPage(interactive.view, 1))).toEqual({ cursor: "grab" });
    const t = setUp();
    t.pull.press(pointer(atomOnPage(t.view, 1)));
    expect(hoverAt(t, { x: 20, y: 20 })).toEqual({ lit: 1, cursor: "grabbing" });
  });
});

describe("before the shape's refinement has ended, and without the 3D engine", () => {
  const PAGE = { width: 600, height: 600 };

  /** What lights and which cursor shows at a page point, and what a press there is. */
  function at(t: ReturnType<typeof setUp>, page: { x: number; y: number }) {
    t.pull.point(pointer(page), PAGE);
    return { look: t.pull.look(t.view), press: t.pull.press(pointer(page)) };
  }

  it("is as without pulling until the refinement ends: no light, the press is the window's, nothing starts", async () => {
    let refining = true;
    const t = setUp({ refining: () => refining });
    const atom = atomOnPage(t.view, 1);
    expect(at(t, atom)).toEqual({ look: { cursor: "turn" }, press: undefined });
    // Outside the rotate area a press flattens, and the cursor does not say otherwise.
    expect(at(t, { x: 20, y: 20 })).toEqual({ look: { cursor: "default" }, press: undefined });
    expect(t.pull.held()).toBe(false);
    expect(t.pull.busy()).toBe(false);
    await flush();
    expect(t.open).not.toHaveBeenCalled();
    expect(t.statuses).toEqual([]);
    refining = false;
    expect(at(t, atom)).toEqual({ look: { lit: 1, cursor: "grab" }, press: "pull" });
  });

  it("looks again under a resting pointer when the refinement ends", async () => {
    let refining = true;
    const t = setUp({ refining: () => refining });
    const atom = atomOnPage(t.view, 1);
    t.pull.point(pointer(atom), PAGE);
    expect(t.pull.look(t.view)).toEqual({ cursor: "turn" });
    const before = t.pull.version();
    refining = false;
    t.pull.connect(t.host);
    await flush();
    expect(t.pull.version()).toBeGreaterThan(before);
    expect(t.pull.look(t.view)).toEqual({ lit: 1, cursor: "grab" });
  });

  it("lights and pulls nothing in a build without the 3D engine, asked without starting it", async () => {
    try {
      setSpinAtomPullOptionsForTesting({ engineStatus: async () => ({ available: false, targetTriple: "aarch64-unknown-linux-gnu" }) as never });
      const t = setUp();
      await t.pull.checkBuild();
      expect(at(t, atomOnPage(t.view, 1))).toEqual({ look: { cursor: "turn" }, press: undefined });
      await flush();
      expect(t.open).not.toHaveBeenCalled();
      expect(t.statuses).toEqual([]);
    } finally {
      setSpinAtomPullOptionsForTesting(undefined);
    }
  });

  it.each([
    ["no desktop shell to ask", async () => undefined],
    ["a status that never came", async () => { throw new Error("no shell"); }]
  ])("offers pulling with %s", async (_name, engineStatus) => {
    try {
      setSpinAtomPullOptionsForTesting({ engineStatus });
      const t = setUp();
      await t.pull.checkBuild();
      expect(at(t, atomOnPage(t.view, 1)).press).toBe("pull");
    } finally {
      setSpinAtomPullOptionsForTesting(undefined);
    }
  });
});

describe("Esc while a flatten waits for the settle", () => {
  async function settling() {
    const t = setUp();
    t.pull.press(pointer(atomOnPage(t.view, 2)));
    const session = await t.ready();
    t.pull.release(1);
    const flatten = vi.fn(async () => {});
    const done = t.pull.flattenAfterSettle(() => 1, flatten);
    return Object.assign(t, { session, flatten, done });
  }

  it("puts the pull back and drops the flatten; presses work again", async () => {
    const t = await settling();
    expect(t.pull.cancel()).toBe(true);
    expect(t.session.calls.at(-1)).toBe("cancel");
    expect(t.pull.press(pointer(atomOnPage(t.view, 1)))).toBe("pull");
    t.pull.release(1);
    t.session.report({ phase: "ready" });
    await t.done;
    expect(t.flatten).not.toHaveBeenCalled();
  });

  it("drops a flatten asked after an Esc had already put the pull back, and keeps the view for that too", async () => {
    const t = setUp();
    t.pull.press(pointer(atomOnPage(t.view, 2)));
    const session = await t.ready();
    t.pull.release(1);
    expect(t.pull.cancel()).toBe(true);
    const flatten = vi.fn(async () => {});
    const done = t.pull.flattenAfterSettle(() => 1, flatten);
    expect(t.pull.cancel()).toBe(true);
    // The next one is the view's.
    expect(t.pull.cancel()).toBe(false);
    session.report({ phase: "ready" });
    await done;
    expect(flatten).not.toHaveBeenCalled();
  });

  it("leaves a flatten that is past its wait to the window", async () => {
    const t = setUp();
    t.pull.press(pointer(atomOnPage(t.view, 2)));
    const session = await t.ready();
    t.pull.release(1);
    let finish!: () => void;
    const flatten = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const done = t.pull.flattenAfterSettle(() => 1, flatten);
    session.report({ phase: "ready" });
    await flush();
    expect(flatten).toHaveBeenCalledOnce();
    // Nothing of the pull is left to put back: the window closes the view, which stops the flatten.
    expect(t.pull.cancel()).toBe(false);
    finish();
    await done;
  });
});
