/**
 * Atom pulling in Spin 3D: the glue between the overlay's pointer and an `AtomPullSession`.
 * Framework-free; MainWindow only forwards press, move, release, Esc, a flatten and the overlay's end, and
 * draws what `subscribe` reports with `SpinAtomPullView`.
 *
 * - The engine starts at the first press on an atom, never when Spin 3D opens. It takes its shape only once
 *   the conformer refinement of the view has ended: a pull never stops the refinement.
 * - A press during the start or that wait is kept with its newest pointer position; a release before it is
 *   done pulls nothing, and the opening goes on so that the next press is immediate.
 * - What the session reports as `drawn` is what the overlay shows (`host.show`), and stays after release.
 * - Not available (a metal, no force field, too large, no stereo reference, the engine did not start):
 *   that press turns the molecule instead, the reason is said once, and later presses on this molecule
 *   turn without trying again.
 * - Only while no Interactive 3D session is open or opening for the molecule; with one, `press` answers
 *   undefined and everything goes as before.
 * - What lights up under the pointer (`look`) is the atom a press there takes.
 * - Nothing it starts outlives `end()`: the opening is aborted, the session closed, every waiter resolved.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { Spin3dState } from "../documentWindow/canvas/Spin3dOverlayView";
import type { Spin3dStereoReference } from "../interaction/spin3dStereo";
import type { Vec3 } from "../interaction/rotation3d";
import { conformerCentroid, projectSpin, spinOverlayRotateBox } from "../interaction/spinOverlay";
import { spinGrabMinRadius, spinOverlayAtomAt, spinOverlayInsideRotateArea, spinPullTarget } from "../interaction/spinOverlayPick";
import { getConformerWorkerClient } from "../conformerClient";
import { engine3dMoleculeSizeLimitReason, serializeEngine3dMolfile } from "../engine3dSidecar";
import {
  openAtomPull, type AtomPullOpening, type AtomPullOptions, type AtomPullSession, type AtomPullState, type AtomPullVec3
} from "./atomPullController";
import { assertPullableAtoms, atomPullStandIns } from "./engineInput";
import { conformerWorkerPassed, refinementEnded } from "./refinementWait";

export interface SpinPullPointer {
  pointerId: number;
  /** 0 for the primary button (a touch or pen contact included). */
  button: number;
  pageX: number;
  pageY: number;
  clientX: number;
  clientY: number;
  /** "mouse", "pen" or "touch". */
  pointerType: string;
  /** Screen pixels to the page unit, so a grab area can keep its size on screen at every zoom. */
  pxPerUnit: number;
}

/** What the overlay shows of a press before it happens. */
export interface SpinPullLook {
  /** The atom that lights up: the one a press here pulls, or the one the pointer holds. */
  lit?: number;
  cursor?: "grab" | "grabbing" | "turn" | "default";
}

/** A wait for the refinement longer than this is said on the status line. */
export const SPIN_PULL_WAIT_NOTICE_MS = 500;
export const SPIN_PULL_WAIT_STATUS = "The 3D shape is still being refined. You can pull the atom when that is done.";

/**
 * What a press is: "pull" (capture the pointer; the pull has it), "turn" (start a rotation here, inside
 * the rotate area or not), "ignored" (another pointer is pulling), or undefined (everything as before).
 */
export type SpinPullPress = "pull" | "turn" | "ignored" | undefined;

export interface SpinAtomPullHost {
  /** The overlay as it is now. */
  view(): Spin3dState | undefined;
  /** An Interactive 3D session is open or opening for this molecule. */
  interactive3d(objectId: string): boolean;
  /** Shows a shape (drawn atoms, the overlay's frame) on the overlay; the same array becomes its `coords3d`. */
  show(coords3d: Float64Array): void;
  /** One status line. */
  status(message: string): void;
  /** The press could not pull after all: this pointer turns the molecule from here, as a press inside the rotate area. */
  turn(pointer: SpinPullPointer): void;
  /** A conformer refinement of the overlay's shape is still out; `refinementEnded` says when to look again. */
  refining(): boolean;
  /** The overlay's own stereo reference: undefined means pulling is not available. */
  stereoReference(view: Spin3dState): Promise<Spin3dStereoReference | undefined>;
}

/** What the view draws while a pull is held. */
export interface SpinAtomPullMarks {
  /** The atom the pointer holds, where it is shown, in the overlay's frame. */
  heldPosition: AtomPullVec3;
  /** Where the pointer wants it. */
  target: AtomPullVec3;
  /** The atom can't follow (the engine's reason): draw the line and the mark. */
  held: boolean;
}

/** The test seam: options every opening gets (a transport, hydrogens, the engine's status). */
let testOptions: Partial<AtomPullOptions> | undefined;
export function setSpinAtomPullOptionsForTesting(options?: Partial<AtomPullOptions>): void {
  testOptions = options;
}

interface Gesture {
  pointerId: number;
  atom: number;
  /** The press, in page units, and the atom's position then (the overlay's frame). */
  pressPage: { x: number; y: number };
  startModel: Vec3;
  /** The drawn atoms' centroid at the press: the overlay draws about the centroid, so its drift is made up. */
  pressCentroid: Vec3;
  latest: SpinPullPointer;
  /** Esc put it back; the pointer is still down, its moves and release do nothing. */
  cancelled: boolean;
}

export class SpinAtomPull {
  private host?: SpinAtomPullHost;
  private molecule?: MoleculeObject;
  /** Why pulling is not available on this overlay, once a press has been told. */
  private refused?: string;
  /** `preflight`'s answer for a molecule, so that hovering does not ask again at every move. */
  private checked?: { molecule: MoleculeObject; refusal: string | undefined };
  private opening?: AbortController;
  private session?: AtomPullSession;
  private unsubscribe?: () => void;
  /** The coordinates the session holds, as the overlay has them; any other `coords3d` is someone else's. */
  private shown?: Float64Array;
  /** Every shape a pull has put on the overlay. */
  private readonly pulled = new WeakSet<Float64Array>();
  private gesture?: Gesture;
  private lastPutBack?: string;
  /** Esc already put the current pull back: the next Esc closes the view. */
  private putBackAsked = false;
  private marks?: SpinAtomPullMarks;
  private readonly listeners = new Set<() => void>();
  private idleWaiters: (() => void)[] = [];
  /** A flatten that waits for the settle: presses start nothing until it is done with. */
  private flattening?: object;
  /** Wakes the wait for the refinement. */
  private wake?: () => void;
  private waitTold = false;
  /** Where the pointer rests over the overlay, and the page it is on. */
  private hover?: { pointer: SpinPullPointer; page: { width: number; height: number } };
  private revision = 0;

  /**
   * `open` is the session's opener; a test passes its own. `preflight` runs only beside the real session,
   * whose checks it repeats; a fake opener answers for itself. `passed` is how the end of a refinement that
   * reaches no handler is found (`conformerWorkerPassed`).
   */
  constructor(
    private readonly open = openAtomPull,
    private readonly preflight: (molecule: MoleculeObject) => string | undefined =
      open === openAtomPull ? spinPullPreflight : () => undefined,
    private readonly passed = conformerWorkerPassed
  ) {}

  /** Each render: the host's callbacks close over the window's latest functions. */
  connect(host: SpinAtomPullHost): void {
    this.host = host;
  }

  /** A press on the overlay, before the rotate area is tested. */
  press(pointer: SpinPullPointer): SpinPullPress {
    const host = this.host;
    const view = host?.view();
    if (!host || !view) return undefined;
    if (this.flattening) return "ignored";
    this.follow(view);
    if (this.gesture) {
      // A pointer can't press twice without a release: one that does lost its release somewhere.
      if (this.gesture.pointerId !== pointer.pointerId) return "ignored";
      this.release(pointer.pointerId);
    }
    if (host.interactive3d(view.objectId)) {
      // Interactive 3D took the molecule over: its tug pulls now, and this session steps aside.
      this.end();
      return undefined;
    }
    const atom = this.atomUnder(view, pointer);
    if (atom === undefined) return undefined;
    // Not a pull, but a press on an atom never flattens, even where its grab area leaves the rotate area.
    if (pointer.button !== 0 || view.dragging) return "turn";
    const refusal = this.refusal(view);
    if (refusal !== undefined) {
      this.refuse(refusal);
      return "turn";
    }
    if (this.session && view.coords3d !== this.shown) {
      // Someone else changed the shape (a stale session): start over on what the overlay shows.
      this.closeSession();
    }
    this.putBackAsked = false;
    this.gesture = {
      pointerId: pointer.pointerId, atom, pressPage: { x: pointer.pageX, y: pointer.pageY },
      startModel: atomPoint(view.coords3d, atom), pressCentroid: conformerCentroid(view.coords3d),
      latest: pointer, cancelled: false
    };
    if (this.session) {
      this.session.grab(atom);
    } else if (!this.opening) {
      this.start(view);
    }
    this.changed();
    return "pull";
  }

  /** A move of the pulling pointer; false for any other. */
  move(pointer: SpinPullPointer): boolean {
    const gesture = this.gesture;
    if (!gesture || gesture.pointerId !== pointer.pointerId) return false;
    gesture.latest = pointer;
    if (!gesture.cancelled && this.session) this.aim();
    return true;
  }

  /** The pulling pointer's release, cancel or lost capture: the molecule settles. False for any other pointer. */
  release(pointerId: number): boolean {
    const gesture = this.gesture;
    if (!gesture || gesture.pointerId !== pointerId) return false;
    this.gesture = undefined;
    // Before the start is done there is nothing to let go: the pull simply never begins.
    if (!gesture.cancelled) this.session?.release();
    this.changed();
    return true;
  }

  /** Esc: puts a pull back (held, starting or settling) and keeps the view. False when there is none. */
  cancel(): boolean {
    if (this.putBackAsked) return false;
    const gesture = this.gesture;
    const phase = this.session?.state.phase;
    if (!gesture && phase !== "pulling" && phase !== "settling") return false;
    this.putBackAsked = true;
    if (gesture) gesture.cancelled = true;
    this.session?.cancel();
    this.changed();
    return true;
  }

  /** A pointer holds a pull (the start included). */
  held(): boolean {
    return this.gesture !== undefined;
  }

  /** Something is held, sent or settling: a flatten waits (`flattenAfterSettle`). */
  busy(): boolean {
    if (this.gesture) return true;
    const phase = this.session?.state.phase;
    return phase === "pulling" || phase === "settling";
  }

  /** Resolves once nothing is held or settling, and its last shape is on the overlay; or at `end()`. */
  whenIdle(): Promise<void> {
    if (!this.busy()) return Promise.resolve();
    return new Promise(resolve => this.idleWaiters.push(resolve));
  }

  /**
   * Flattens once the pull has settled, only for the session and molecule it was asked for. Presses start
   * nothing meanwhile (the view is about to close); they work again if the flatten is refused.
   */
  async flattenAfterSettle(session: () => unknown, flatten: () => Promise<void>): Promise<void> {
    const view = this.host?.view();
    if (!view || this.flattening) return;
    const asked = session();
    const objectId = view.objectId;
    const waiting = {};
    this.flattening = waiting;
    this.changed();
    try {
      await this.whenIdle();
      // `end()` drops the flatten with everything else.
      if (this.flattening !== waiting || session() !== asked || this.host?.view()?.objectId !== objectId) return;
      await flatten();
    } finally {
      if (this.flattening === waiting) {
        this.flattening = undefined;
        this.changed();
      }
    }
  }

  /** For a flatten about to commit: true, and said, while the pull is still busy. */
  refusesFlatten(): boolean {
    if (!this.busy()) return false;
    this.host?.status("Not flattened: an atom is still being pulled. Click outside the molecule again once it has settled.");
    return true;
  }

  /** The window heard from a refinement: look again whether one is still out. */
  refinementEnded(): void {
    this.wake?.();
  }

  /** A pull has shown this shape: a refinement must not replace it. */
  showed(coords3d: Float64Array): boolean {
    return this.pulled.has(coords3d);
  }

  /** The overlay ended or shows another molecule, or Interactive 3D takes over. */
  end(): void {
    this.opening?.abort();
    this.opening = undefined;
    this.wake?.();
    this.closeSession();
    this.gesture = undefined;
    this.molecule = undefined;
    this.refused = undefined;
    this.checked = undefined;
    this.flattening = undefined;
    this.waitTold = false;
    this.changed();
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** What the view draws now (a stable object between changes), or undefined. */
  snapshot(): SpinAtomPullMarks | undefined {
    return this.marks;
  }

  /** Goes up whenever `snapshot` or `look` may answer differently. */
  version(): number {
    return this.revision;
  }

  /** Where the pointer is over the overlay, or undefined when it left. Only the small view of the marks hears. */
  point(pointer?: SpinPullPointer, page?: { width: number; height: number }): void {
    this.hover = pointer && page ? { pointer, page } : undefined;
    this.notify();
  }

  /** What lights up and which cursor shows, for the overlay as `view` draws it. */
  look(view: Spin3dState): SpinPullLook {
    if (this.host?.interactive3d(view.objectId)) return { cursor: "grab" };
    const gesture = this.gesture;
    if (gesture && !gesture.cancelled) return { lit: gesture.atom, cursor: "grabbing" };
    if (view.dragging) return { cursor: "turn" };
    if (this.flattening) return { cursor: "default" };
    if (!this.hover) return {};
    const { pointer, page } = this.hover;
    const atom = this.atomUnder(view, pointer);
    const available = !gesture && this.refusal(view) === undefined;
    if (atom !== undefined && available) return { lit: atom, cursor: "grab" };
    // A press on an atom that can't be pulled turns, wherever it is; elsewhere the rotate area decides.
    if (atom !== undefined) return { cursor: "turn" };
    const projection = projectSpin(view.previewCoords3d ?? view.coords3d, view.bondPairs, view.quat, view.placement);
    const box = spinOverlayRotateBox(view.selectionBox, projection.atoms.map(a => ({ x: a.sx, y: a.sy })));
    const rect = { width: page.width * pointer.pxPerUnit, height: page.height * pointer.pxPerUnit };
    return { cursor: spinOverlayInsideRotateArea(rect, page, box, pointer.pageX, pointer.pageY) ? "turn" : "default" };
  }

  /** The one rule for both the light and the press. */
  private atomUnder(view: Spin3dState, pointer: SpinPullPointer): number | undefined {
    return spinOverlayAtomAt(view, pointer.pageX, pointer.pageY, view.coords3d,
      spinGrabMinRadius(pointer.pointerType, pointer.pxPerUnit));
  }

  /** Why a pull can't start on this view, as far as is known now. */
  private refusal(view: Spin3dState): string | undefined {
    const molecule = view.sourceMolecule;
    if (molecule === this.molecule && this.refused !== undefined) return this.refused;
    if (molecule === this.molecule && (this.session || this.opening)) return undefined;
    if (this.checked?.molecule !== molecule) this.checked = { molecule, refusal: this.preflight(molecule) };
    return this.checked.refusal;
  }

  private follow(view: Spin3dState): void {
    if (view.sourceMolecule !== this.molecule) {
      this.end();
      this.molecule = view.sourceMolecule;
    }
  }

  private start(view: Spin3dState): void {
    const host = this.host!;
    const abort = new AbortController();
    this.opening = abort;
    // The reference needs no shape, so it starts at once; its failure is read below.
    const reference = host.stereoReference(view);
    reference.catch(() => undefined);
    let coords = view.coords3d;
    const closed: AtomPullOpening = { status: "unavailable", code: "closed", reason: "the view closed" };
    void (async (): Promise<AtomPullOpening> => {
      await this.waitForRefinement(abort.signal);
      const now = host.view();
      if (abort.signal.aborted || !now) return closed;
      // The shape the view shows once the refinement is over.
      coords = now.coords3d;
      let checked: Spin3dStereoReference | undefined;
      try {
        checked = await reference;
      } catch (error) {
        return { status: "unavailable", code: "stereo", reason: `its stereochemistry couldn't be checked: ${messageOf(error)}` };
      }
      if (abort.signal.aborted) return closed;
      if (!checked) return { status: "unavailable", code: "stereo", reason: "its stereochemistry couldn't be checked" };
      return this.open({
        molecule: view.sourceMolecule, coords, signal: abort.signal,
        checkStereo: drawn => checked.checkGeometry(drawn, true),
        ...testOptions
      });
    })().then(opening => this.opened(abort, coords, opening), error => this.opened(abort, coords, {
      status: "unavailable", code: "start-failed", reason: messageOf(error)
    }));
  }

  private async waitForRefinement(signal: AbortSignal): Promise<void> {
    const host = this.host!;
    if (!host.refining()) return;
    const notice = setTimeout(() => {
      if (signal.aborted || this.waitTold) return;
      this.waitTold = true;
      this.host?.status(SPIN_PULL_WAIT_STATUS);
    }, SPIN_PULL_WAIT_NOTICE_MS);
    try {
      await refinementEnded({
        refining: () => this.host?.refining() ?? false,
        told: () => new Promise(resolve => { this.wake = resolve; }),
        passed: this.passed,
        signal
      });
    } finally {
      clearTimeout(notice);
    }
  }

  private opened(abort: AbortController, coords: Float64Array, opening: AtomPullOpening): void {
    if (this.opening !== abort) {
      if (opening.status === "ready") opening.session.close();
      return;
    }
    this.opening = undefined;
    if (opening.status === "unavailable") {
      if (opening.code === "closed") return;
      this.refuse(opening.reason);
      const gesture = this.gesture;
      this.gesture = undefined;
      // That press turns the molecule instead, from where the pointer is now.
      if (gesture && !gesture.cancelled) this.host?.turn(gesture.latest);
      this.changed();
      return;
    }
    const session = opening.session;
    const view = this.host?.view();
    if (view && view.coords3d !== coords) {
      // The shape changed while the engine started: a held press starts over on the new one.
      session.close();
      if (this.gesture) this.start(view);
      return;
    }
    this.session = session;
    this.shown = coords;
    this.unsubscribe = session.subscribe(state => this.reported(session, state));
    const gesture = this.gesture;
    if (gesture && !gesture.cancelled) {
      // The pull starts from the shape the engine has, which a refinement may have changed since the press.
      gesture.startModel = atomPoint(coords, gesture.atom);
      gesture.pressCentroid = conformerCentroid(coords);
      session.grab(gesture.atom);
      if (gesture.latest.pageX !== gesture.pressPage.x || gesture.latest.pageY !== gesture.pressPage.y) this.aim();
    }
    this.changed();
  }

  private reported(session: AtomPullSession, state: AtomPullState): void {
    if (session !== this.session) return;
    if (state.phase === "closed") {
      // The engine stopped and could not go on: the shape it last showed stays.
      this.closeSession();
      this.refuse(state.closedReason ?? "the 3D engine stopped");
      this.gesture = undefined;
      this.changed();
      return;
    }
    const view = this.host?.view();
    if (view && this.host!.interactive3d(view.objectId)) return this.end();
    if (view && view.sourceMolecule === this.molecule && !sameValues(view.coords3d, state.drawn)) {
      this.shown = state.drawn;
      this.pulled.add(state.drawn);
      this.host!.show(state.drawn);
    }
    if (state.putBack && state.putBack !== this.lastPutBack) this.host?.status(`The pull was put back: ${state.putBack}.`);
    this.lastPutBack = state.putBack;
    this.changed();
  }

  /** Sends where the pointer wants the atom, in the overlay's frame. */
  private aim(): void {
    const gesture = this.gesture;
    const view = this.host?.view();
    if (!gesture || !view || !this.session) return;
    this.session.aim(spinPullTarget(view, gesture, gesture.latest));
  }

  private refuse(reason: string): void {
    if (this.refused !== undefined) return;
    this.refused = reason;
    this.host?.status(`Pulling atoms isn't available for this molecule: ${reason}. Dragging it turns it.`);
  }

  private closeSession(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.session?.close();
    this.session = undefined;
    this.shown = undefined;
    this.lastPutBack = undefined;
  }

  private changed(): void {
    const state = this.session?.state;
    const gesture = this.gesture;
    const next = gesture && !gesture.cancelled && state?.heldAtom === gesture.atom && state.heldPosition && state.target
      ? { heldPosition: state.heldPosition, target: state.target, held: state.gap?.heldBy !== undefined }
      : undefined;
    const same = next === this.marks || (next && this.marks && next.held === this.marks.held &&
      next.heldPosition.every((v, i) => v === this.marks!.heldPosition[i]) && next.target.every((v, i) => v === this.marks!.target[i]));
    if (!same) this.marks = next;
    this.notify();
    if (!this.busy()) for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  private notify(): void {
    this.revision += 1;
    for (const listener of [...this.listeners]) listener();
  }
}

/**
 * A pointer event, its page point and the screen scale of the overlay. A replayed snapshot without a button or
 * pointer type counts as the primary button of a mouse.
 */
export function spinPullPointer(
  event: {
    pointerId: number; clientX: number; clientY: number; button?: number; pointerType?: string;
    currentTarget: { getBoundingClientRect(): { width: number } };
  },
  page: { width: number }, point: { x: number; y: number }
): SpinPullPointer {
  const width = event.currentTarget.getBoundingClientRect().width;
  return {
    pointerId: event.pointerId, button: event.button ?? 0, pageX: point.x, pageY: point.y,
    clientX: event.clientX, clientY: event.clientY, pointerType: event.pointerType || "mouse",
    pxPerUnit: width > 0 && page.width > 0 ? width / page.width : 1
  };
}

function atomPoint(coords: ArrayLike<number>, atom: number): Vec3 {
  return [coords[3 * atom]!, coords[3 * atom + 1]!, coords[3 * atom + 2]!];
}

function sameValues(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * What the session would refuse before it starts anything, known at the press, so the press that finds
 * out turns the molecule with all of its drag. The session's own checks in its order; it runs them again.
 * No size limit of its own: up to the engine's 999 atoms a frame stays well under 150 ms at the median
 * (docs/benchmarks/atom-pull.md, "Size").
 */
export function spinPullPreflight(molecule: MoleculeObject): string | undefined {
  if (!testOptions?.placeHydrogens && !getConformerWorkerClient()) return "this window has no worker to place hydrogens";
  try {
    const tooLarge = engine3dMoleculeSizeLimitReason(molecule);
    if (tooLarge) return tooLarge;
    assertPullableAtoms(molecule, atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, [])).molfile);
  } catch (error) {
    return messageOf(error);
  }
  return undefined;
}
