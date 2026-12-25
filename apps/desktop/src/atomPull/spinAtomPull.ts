/**
 * Atom pulling in Spin 3D: the glue between the overlay's pointer and an `AtomPullSession`.
 * Framework-free; MainWindow only forwards press, move, release, Esc and the overlay's end, and draws
 * what `subscribe` reports with `SpinAtomPullView`.
 *
 * - The engine starts at the first press on an atom, never when Spin 3D opens. A press during the start
 *   is kept with its newest pointer position; a release before the start is done ends it without a pull.
 * - What the session reports as `drawn` is what the overlay shows (`host.show`), and stays after release.
 * - Not available (a metal, no force field, too large, no stereo reference, the engine did not start):
 *   that press turns the molecule instead, the reason is said once, and later presses on this molecule
 *   turn without trying again.
 * - Only while no Interactive 3D session is open or opening for the molecule; with one, `press` answers
 *   undefined and everything goes as before.
 * - Nothing it starts outlives `end()`: the opening is aborted, the session closed, every waiter resolved.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { Spin3dState } from "../documentWindow/canvas/Spin3dOverlayView";
import type { Spin3dStereoReference } from "../interaction/spin3dStereo";
import { quatConjugate, quatToViewMatrix, projectPoint, rotateVectorByQuat, type Vec3 } from "../interaction/rotation3d";
import { conformerCentroid, medianBondLength3d, projectSpin } from "../interaction/spinOverlay";
import { getConformerWorkerClient } from "../conformerClient";
import { engine3dMoleculeSizeLimitReason, serializeEngine3dMolfile } from "../engine3dSidecar";
import {
  openAtomPull, type AtomPullOpening, type AtomPullOptions, type AtomPullSession, type AtomPullState, type AtomPullVec3
} from "./atomPullController";
import { assertPullableAtoms, atomPullStandIns } from "./engineInput";

export interface SpinPullPointer {
  pointerId: number;
  /** 0 for the primary button (a touch or pen contact included). */
  button: number;
  pageX: number;
  pageY: number;
  clientX: number;
  clientY: number;
}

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
  /** Stops a conformer refinement still running for the overlay, so that it cannot overwrite a pulled shape. */
  stopRefinement(): void;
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
  private unavailable = false;
  private opening?: AbortController;
  private session?: AtomPullSession;
  private unsubscribe?: () => void;
  /** The coordinates the session holds, as the overlay has them; any other `coords3d` is someone else's. */
  private shown?: Float64Array;
  private gesture?: Gesture;
  private lastPutBack?: string;
  /** Esc already put the current pull back: the next Esc closes the view. */
  private putBackAsked = false;
  private marks?: SpinAtomPullMarks;
  private readonly listeners = new Set<() => void>();
  private idleWaiters: (() => void)[] = [];
  /** Opened (or opening) for this overlay: a refinement may no longer replace its shape. */
  private claimed = false;

  /** `open` is the session's opener; a test passes its own. */
  /** `preflight` runs only beside the real session, whose checks it repeats; a fake opener answers for itself. */
  constructor(
    private readonly open = openAtomPull,
    private readonly preflight: (molecule: MoleculeObject) => string | undefined =
      open === openAtomPull ? spinPullPreflight : () => undefined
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
    if (pointer.button !== 0 || view.dragging) return undefined;
    const atom = spinOverlayAtomAt(view, pointer.pageX, pointer.pageY);
    if (atom === undefined) return undefined;
    if (this.unavailable) return "turn";
    if (!this.session && !this.opening) {
      const refusal = this.preflight(view.sourceMolecule);
      if (refusal) {
        this.refuse(refusal);
        return "turn";
      }
    }
    if (this.session && view.coords3d !== this.shown) {
      // Someone else changed the shape (a stale session): start over on what the overlay shows.
      this.closeSession();
    }
    const startModel = atomPoint(view.coords3d, atom);
    this.putBackAsked = false;
    this.gesture = {
      pointerId: pointer.pointerId, atom, pressPage: { x: pointer.pageX, y: pointer.pageY }, startModel,
      pressCentroid: conformerCentroid(view.coords3d), latest: pointer, cancelled: false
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

  /** Something is held, sent or settling: a flatten waits for `whenIdle`. */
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

  /** A refinement for this overlay must not replace the shape: a pull has started on it. */
  holdsShape(view: Spin3dState): boolean {
    return this.claimed && view.sourceMolecule === this.molecule;
  }

  /** The overlay ended or shows another molecule. */
  end(): void {
    this.opening?.abort();
    this.opening = undefined;
    this.closeSession();
    this.gesture = undefined;
    this.molecule = undefined;
    this.unavailable = false;
    this.claimed = false;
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
    this.claimed = true;
    host.stopRefinement();
    const coords = view.coords3d;
    void (async (): Promise<AtomPullOpening> => {
      let reference: Spin3dStereoReference | undefined;
      try {
        reference = await host.stereoReference(view);
      } catch (error) {
        return { status: "unavailable", code: "stereo", reason: `its stereochemistry couldn't be checked: ${messageOf(error)}` };
      }
      if (abort.signal.aborted) return { status: "unavailable", code: "closed", reason: "the view closed" };
      if (!reference) return { status: "unavailable", code: "stereo", reason: "its stereochemistry couldn't be checked" };
      return this.open({
        molecule: view.sourceMolecule, coords, signal: abort.signal,
        checkStereo: drawn => reference.checkGeometry(drawn, true),
        ...testOptions
      });
    })().then(opening => this.opened(abort, coords, opening), error => this.opened(abort, coords, {
      status: "unavailable", code: "start-failed", reason: messageOf(error)
    }));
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
    this.session = session;
    this.shown = coords;
    this.unsubscribe = session.subscribe(state => this.reported(session, state));
    const gesture = this.gesture;
    if (gesture && !gesture.cancelled) {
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
    if (this.unavailable) return;
    this.unavailable = true;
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
    if (!same) {
      this.marks = next;
      for (const listener of [...this.listeners]) listener();
    }
    if (!this.busy()) for (const resolve of this.idleWaiters.splice(0)) resolve();
  }
}

/** A pointer event and its page point; a replayed snapshot without a button counts as the primary one. */
export function spinPullPointer(
  event: { pointerId: number; clientX: number; clientY: number; button?: number }, page: { x: number; y: number }
): SpinPullPointer {
  return { pointerId: event.pointerId, button: event.button ?? 0, pageX: page.x, pageY: page.y, clientX: event.clientX, clientY: event.clientY };
}

/**
 * The atom under a page point: within half a median bond (6 px at least) of its projection, the one
 * nearest the viewer on a tie. Interactive 3D's tug uses the same rule (`spinOverlayTugHit`).
 */
export function spinOverlayAtomAt(
  state: Pick<Spin3dState, "bondPairs" | "quat" | "placement" | "coords3d">, pageX: number, pageY: number,
  coords: ArrayLike<number> = state.coords3d
): number | undefined {
  const projection = projectSpin(coords, state.bondPairs, state.quat, state.placement);
  const hitRadius = Math.max(6, 0.5 * state.placement.scale * medianBondLength3d(coords, state.bondPairs));
  let bestIndex = -1;
  let bestScore = Infinity;
  for (const atom of projection.atoms) {
    const dist = Math.hypot(atom.sx - pageX, atom.sy - pageY);
    // Break ties toward the nearer-the-viewer atom (larger depth) so overlapping atoms
    // grab the one on top.
    const score = dist - atom.depth * 1e-3;
    if (dist <= hitRadius && score < bestScore) {
      bestScore = score;
      bestIndex = atom.index;
    }
  }
  return bestIndex < 0 ? undefined : bestIndex;
}

/**
 * Where the pointer wants the held atom: its position at the press moved by the pointer's page motion,
 * un-projected through the view rotation (as the tug does), so it follows in the view plane at any
 * orientation. The overlay draws about the drawn atoms' centroid, which a pull moves; that drift, in the
 * view plane, is added so the atom stays under the pointer on screen.
 */
export function spinPullTarget(
  view: Pick<Spin3dState, "quat" | "placement" | "coords3d">,
  press: { pressPage: { x: number; y: number }; startModel: Vec3; pressCentroid: Vec3 },
  pointer: { pageX: number; pageY: number }
): AtomPullVec3 {
  const scale = view.placement.scale > 1e-6 ? view.placement.scale : 1;
  const drift = sub(conformerCentroid(view.coords3d), press.pressCentroid);
  const driftView = rotateVectorByQuat(view.quat, drift);
  const viewDelta: Vec3 = [
    (pointer.pageX - press.pressPage.x) / scale + driftView[0],
    -((pointer.pageY - press.pressPage.y) / scale) + driftView[1], // page y-down → view y-up
    0
  ];
  const modelDelta = rotateVectorByQuat(quatConjugate(view.quat), viewDelta);
  return [press.startModel[0] + modelDelta[0], press.startModel[1] + modelDelta[1], press.startModel[2] + modelDelta[2]];
}

/** A point in the overlay's frame, on the page, as `projectSpin` draws the atoms of `coords`. */
export function spinOverlayPagePointOf(
  view: Pick<Spin3dState, "quat" | "placement">, coords: ArrayLike<number>, point: AtomPullVec3
): { x: number; y: number } {
  const centroid = conformerCentroid(coords);
  const [px, py] = projectPoint(quatToViewMatrix(view.quat), sub(point, centroid));
  return { x: view.placement.centerX + px * view.placement.scale, y: view.placement.centerY - py * view.placement.scale };
}

function atomPoint(coords: ArrayLike<number>, atom: number): Vec3 {
  return [coords[3 * atom]!, coords[3 * atom + 1]!, coords[3 * atom + 2]!];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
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
