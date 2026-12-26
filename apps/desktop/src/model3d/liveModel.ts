/**
 * One live 3D model on the page: its shape, turn, size and place, its settings and what it shows (2D, 3D or Both),
 * the animations between the drawing and the model, turning, pulling atoms with Avogadro's UFF, and its box.
 * Framework-free: the main window passes pointer input in page units and stores what `owner.record` hands out.
 *
 * - The page and this share one input to `layoutModel3D` (`layoutStoredModel3d`), so a model at rest looks here
 *   exactly as the page draws the record handed out for it, and the window can swap one for the other.
 * - One record per finished action (open, turn, pull, resize, move, setting, show), none during one, none for a
 *   click that changed nothing. A record from outside (undo, redo) replaces what is shown and is never answered.
 * - No frame is asked for while nothing moves. Nothing it starts outlives `dispose()`.
 */
import {
  defaultModel3dSettings, model3dDrawingCenter, model3dGraphSignature, readModel3d,
  type Model3dReadonly, type Model3dRecordV1, type Model3dSettings, type Model3dShow, type MoleculeObject
} from "@chemdraft/chem-core";
import { transformPointForObject, type Model3dPaper } from "@chemdraft/layout-engine";
import type { Model3DLayout } from "@chemdraft/layout-engine/model3d";
import {
  openAtomPull, type AtomPullOpening, type AtomPullOptions, type AtomPullSession, type AtomPullState, type AtomPullVec3
} from "../atomPull/atomPullController";
import { assertPullableAtoms, atomPullStandIns } from "../atomPull/engineInput";
import { spinPullPreflight } from "../atomPull/spinAtomPull";
import {
  engine3dMoleculeSizeLimitReason, engine3dSidecarDisabledReason, readEngine3dSidecarStatus, serializeEngine3dMolfile
} from "../engine3dSidecar";
import { quatConjugate, quatNormalize, rotateVectorByQuat, trackballRotation } from "../interaction/rotation3d";
import { spinBondPairs } from "../interaction/spinFragmentPlacement";
import {
  firstModel3dShape, type FirstModel3dShapeOptions, type FirstModel3dShapeResult, type Model3dEmbed
} from "./firstShape";
import {
  LIVE_CORNERS, LIVE_LARGEST, LIVE_SMALLEST, centerKeeping, cornerPoint, cornerSide, handleSize, liveBoxPartAt, liveModelBox,
  oppositeCorner, reachableBox, resizedFrom, type LiveCorner, type LiveRect, type LiveResizeStart
} from "./liveBox";
import {
  blendPoses, drawingScale, flatPose, layoutLiveRecord, liveFrameRecord, liveTopology, placeOf, recordCoords,
  type LivePlace, type LivePose, type LiveShape, type LiveTopology
} from "./liveFrame";
import { pageVectorInMoleculeFrame, shownTurn, smootherstep, turnOnScreen, type LivePoint } from "./liveGeometry";
import type { LiveModel3dPicture, LiveModel3dSurface } from "./livePaint";
import { PressedHydrogens, liveAtomAt } from "./livePick";
import { buildModel3dRecordFromSession, model3dSessionSeed } from "./record";
import { model3dDrawingView, storedModel3dView } from "./view";

/** At least this long, so that a small molecule does not snap into 3D. */
export const LIVE_OPEN_MS = 750;
export const LIVE_CLOSE_MS = 600;
/** A settled pull eases in from where the pointer left it. */
const SETTLE_EASE_MS = 200;
/** Screen pixels a pointer may wander before a press becomes a drag. */
const DRAG_SLOP_PX = 3;
/** Screen pixels of the box a move always leaves on the reachable page, so the model can be taken back. */
const KEEP_PX = 32;
/** Screen pixels: shorter gaps between a held atom and the pointer are not drawn. */
const LEAST_GAP_PX = 2;

const RECORD_KEYS = new Set(["kind", "graphSignature", "atoms", "bonds", "coords3d", "show", "settings", "view", "engine", "updatedAt"]);

/** A pointer on the page. */
export interface LiveModel3dPointer {
  pointerId: number;
  /** Page units. */
  x: number;
  y: number;
  /** "mouse", "pen" or "touch". */
  pointerType: string;
  /** 0 for the primary button, a touch or a pen contact. */
  button?: number;
  /** Option (Alt): turn from anywhere in the box. */
  altKey?: boolean;
}

export type LiveModel3dPart = LiveCorner | "outline" | "atom" | "space";
export type LiveModel3dCursor = "grab" | "grabbing" | "turn" | "move" | "nwse-resize" | "nesw-resize";
export type LiveModel3dPhase = "2d" | "preparing" | "opening" | "settling" | "rest" | "closing";

export interface LiveModel3dState {
  phase: LiveModel3dPhase;
  /** What the model shows now, or is opening to. "2d" while it draws nothing. */
  show: Model3dShow;
  /** The page must not draw the molecule's drawing: the model stands in for it. */
  hidesDrawing: boolean;
  /** A pointer holds this model. */
  held: boolean;
  /** Why atoms can't be pulled here, once known. */
  pullRefused?: string;
}

export interface LiveModel3dOwner {
  /** One per finished action: store it in the molecule (chem-core `attachModel3d`) as one Undo step named `label`. */
  record(record: Model3dRecordV1, label: string): void;
  /** One status line. */
  status(message: string): void;
  /** `state()` may answer differently: what it shows, whether it hides the drawing, whether it is held. */
  changed?(): void;
  /** A press and release that moved nothing: a click on the model. */
  clicked?(): void;
}

/** Shared by the live models of one page, so that only one is held at a time. */
export interface LiveModel3dHold { holder?: object }

export type LiveModel3dFirstShape = (options: FirstModel3dShapeOptions) => Promise<FirstModel3dShapeResult>;
export type LiveModel3dOpenPull = (options: AtomPullOptions) => Promise<AtomPullOpening>;
export type LiveModel3dStereoCheck = (molecule: MoleculeObject) => Promise<(drawn: Float64Array) => string | undefined>;

export interface LiveModel3dOptions {
  /** The molecule as it is on the page now. */
  molecule: MoleculeObject;
  owner: LiveModel3dOwner;
  surface: LiveModel3dSurface;
  paper?: Readonly<Model3dPaper>;
  /** Screen pixels per page unit now, for sizes kept on the screen. */
  pxPerUnit?: () => number;
  /** The part of the page the user can reach, in page units; handles stay inside it. */
  reachable?: () => LiveRect | undefined;
  /** Milliseconds; `performance.now` unless a test passes its own. */
  clock?: () => number;
  /** Runs a callback at the next display frame and returns its cancel; requestAnimationFrame unless a test passes its own. */
  scheduleFrame?: (callback: () => void) => () => void;
  /** The system asks for reduced motion: animations happen at once. */
  reducedMotion?: () => boolean;
  hold?: LiveModel3dHold;
  /** Test seams; the app leaves them out. */
  firstShape?: LiveModel3dFirstShape;
  embed?: Model3dEmbed;
  openPull?: LiveModel3dOpenPull;
  pullOptions?: Partial<AtomPullOptions>;
  stereoCheck?: LiveModel3dStereoCheck;
  /** Why pulling can't work for a molecule, known before anything starts. */
  preflight?: (molecule: MoleculeObject) => string | undefined;
}

/** What is shown, or was stored: plain values only; a view object is made afresh for each record. */
interface ModelState {
  shape: LiveShape;
  topology: LiveTopology;
  place: LivePlace;
  settings: Model3dSettings;
  show: Model3dShow;
  extra: Record<string, unknown>;
}

type Gesture =
  | GestureBase & { kind: "turn"; start: LivePlace; last: LivePoint; center: LivePoint; radius: number }
  | GestureBase & { kind: "move"; start: LivePlace; box: LiveRect }
  | GestureBase & { kind: "resize"; start: LivePlace; resize: LiveResizeStart; least: number; most: number }
  | GestureBase & {
    kind: "pull"; atom: number; startModel: AtomPullVec3; startCenter: AtomPullVec3; scale: number; grabbed: boolean;
  };

interface GestureBase {
  pointerId: number;
  pointerType: string;
  press: LivePoint;
  latest: LivePoint;
  moved: boolean;
  /** Esc put it back; the pointer is still down and does nothing more. */
  cancelled: boolean;
}

interface Morph {
  direction: "open" | "close";
  /** Set at the first frame drawn, so that the first picture on the screen is where the animation starts. */
  start?: number;
  duration: number;
  from: LivePose;
  /** The shape it goes to: during an opening, Avogadro's newest chunk. */
  to: () => LivePose;
}

/** What the record builder needs of a session, for a shape without one. */
const NO_STAND_INS = { standInAtoms: [] as number[] };

export class LiveModel3d {
  private molecule: MoleculeObject;
  private readonly owner: LiveModel3dOwner;
  private readonly surface: LiveModel3dSurface;
  private paper?: Readonly<Model3dPaper>;
  private readonly clock: () => number;
  private readonly scheduleFrame: (callback: () => void) => () => void;
  private readonly hold: LiveModel3dHold;
  private readonly firstShape: LiveModel3dFirstShape;
  private readonly openPull: LiveModel3dOpenPull;
  private readonly stereoCheck: LiveModel3dStereoCheck;
  private readonly preflight: (molecule: MoleculeObject) => string | undefined;

  private phase: LiveModel3dPhase = "2d";
  /** What `show` the current opening or closing goes to. */
  private target: Model3dShow = "2d";
  private model?: ModelState;
  /** What the last record holds, and that record (this model's own, or one from outside). */
  private committed?: { model: ModelState; record: Model3dReadonly<Model3dRecordV1> };
  /** Records handed out and not yet seen back in the molecule. */
  private pending: Model3dReadonly<Model3dRecordV1>[] = [];
  /** The model shown is the committed record itself: draw that record. */
  private restIsCommitted = false;
  /** The opening is a renewal of an outdated record: its label says so. */
  private renewing = false;
  private opening?: AbortController;
  private openingSignature?: string;
  private session?: AtomPullSession;
  private unsubscribe?: () => void;
  private sessionOpening?: AbortController;
  /** The session runs the opening's optimization. */
  private optimizing = false;
  /** Under reduced motion, the opening waits for the optimization to end before it shows anything. */
  private waitingToShow = false;
  private morph?: Morph;
  private ease?: { from: Float64Array; start: number };
  private gesture?: Gesture;
  /** A pull was let go and its settle has not come back yet. */
  private pullSettling = false;
  private lastPutBack?: string;
  private pullRefused?: string;
  private engineMissing = false;
  private hover?: LiveModel3dPointer;
  private selected = false;
  private frameCancel?: () => void;
  private lastLayout?: Model3DLayout;
  private lastPose?: LivePose;
  private readonly pressedHydrogens = new PressedHydrogens();
  private disposed = false;
  private readonly lifetime = new AbortController();
  private reported = "";
  /** A record shown as stored that this session can't take up. */
  private displayOnly?: Model3dReadonly<Model3dRecordV1>;
  private preflightChecked?: { molecule: MoleculeObject; refusal: string | undefined };

  constructor(private readonly options: LiveModel3dOptions) {
    this.molecule = options.molecule;
    this.owner = options.owner;
    this.surface = options.surface;
    this.paper = options.paper;
    this.clock = options.clock ?? (() => performance.now());
    this.scheduleFrame = options.scheduleFrame ?? defaultScheduleFrame;
    this.hold = options.hold ?? {};
    this.firstShape = options.firstShape ?? firstModel3dShape;
    this.openPull = options.openPull ?? openAtomPull;
    this.stereoCheck = options.stereoCheck ?? defaultStereoCheck;
    const real = !options.openPull;
    this.preflight = options.preflight ?? (!real ? () => undefined
      : options.pullOptions?.placeHydrogens ? withOwnHydrogens : spinPullPreflight);
    if (real && !options.pullOptions?.engineStatus) void this.checkBuild();
    const read = readModel3d(this.molecule);
    if (read.status === "current") this.adopt(read.model);
    this.requestDraw();
    this.report();
  }

  // ── What the window reads ────────────────────────────────────────────────

  state(): LiveModel3dState {
    const show: Model3dShow = this.phase === "2d" || this.phase === "preparing" ? "2d"
      : this.phase === "opening" || this.phase === "settling" ? this.target
        : this.model?.show ?? this.displayOnly?.show ?? "2d";
    return {
      phase: this.phase, show, hidesDrawing: this.drawsModel() && show === "3d", held: this.gesture !== undefined,
      ...(this.pullRefused ? { pullRefused: this.pullRefused } : {})
    };
  }

  /** The box in page units while the model is drawn. */
  box(): LiveRect | undefined {
    if (!this.lastLayout || !this.drawsModel()) return undefined;
    return reachableBox(liveModelBox(this.lastLayout.bounds, this.px()), this.options.reachable?.());
  }

  /** The model's size as a part of the drawing's (1 is 100 %), while it has one. */
  size(): number | undefined {
    const model = this.model;
    if (!model) return undefined;
    const full = drawingScale(this.molecule, model.shape.drawn);
    return full > 0 ? model.place.unitsPerAngstrom / full : undefined;
  }

  // ── The document ─────────────────────────────────────────────────────────

  /** The molecule as it is now (after an edit, undo or redo). Never produces a record. */
  update(molecule: MoleculeObject): void {
    if (this.disposed || molecule === this.molecule) return;
    this.molecule = molecule;
    const read = readModel3d(molecule);
    if (read.status === "current") {
      const mine = this.pending.findIndex(record => sameRecord(record, read.model));
      if (mine >= 0) this.pending.splice(0, mine + 1);
      if (mine >= 0 || (this.committed && sameRecord(this.committed.record, read.model))) {
        this.follow(read.model);
      } else {
        this.adopt(read.model);
      }
    } else if (this.committed || !this.openingSignature || model3dGraphSignature(molecule) !== this.openingSignature) {
      // The record went (undo of the opening) or no longer describes the drawing: the model goes with it, at once.
      this.toDrawing();
    }
    this.requestDraw();
    this.report();
  }

  /** The molecule is selected on the page: the box shows its handles. */
  setSelected(selected: boolean): void {
    if (this.disposed || selected === this.selected) return;
    this.selected = selected;
    this.requestDraw();
  }

  setPaper(paper: Readonly<Model3dPaper> | undefined): void {
    if (this.disposed) return;
    this.paper = paper;
    this.requestDraw();
  }

  /** The zoom or the window changed: sizes kept on the screen are measured again. */
  viewportChanged(): void {
    this.requestDraw();
  }

  /** 2D, 3D or Both. From 2D the model opens out of the drawing; to 2D it folds back into it. */
  setShow(show: Model3dShow): void {
    if (this.disposed) return;
    switch (this.phase) {
      case "2d":
        if (show !== "2d") this.open(show, false);
        break;
      case "preparing":
        if (show === "2d") this.abandonOpening();
        else this.target = show;
        break;
      case "opening":
      case "settling":
        if (show === "2d") this.close(true);
        else this.target = show;
        break;
      case "closing":
        if (show !== "2d") this.reopen(show);
        break;
      case "rest":
        if (show === "2d") this.close(false);
        else if (this.model && show !== this.model.show) {
          this.cancelGesture();
          this.model.show = show;
          this.finish(showLabel(show));
        }
        break;
    }
    this.requestDraw();
    this.report();
  }

  /**
   * A fresh shape for a record that is outdated or can't be used, keeping its settings, show and extra keys. A
   * record that showed only the drawing gets its new shape without being shown.
   */
  renew(): void {
    if (this.disposed || this.phase !== "2d") return;
    const read = readModel3d(this.molecule);
    const show = read.status === "outdated" || read.status === "current" ? read.model.show : "both";
    this.renewing = true;
    this.open(show, true);
    this.report();
  }

  setSetting<K extends keyof Model3dSettings>(key: K, value: Model3dSettings[K]): void {
    if (this.disposed || !this.model || this.model.settings[key] === value) return;
    this.model.settings = { ...this.model.settings, [key]: value };
    // A setting during a pull or turn is its own step, stored with the shape the last step left.
    if (this.committed && this.phase !== "preparing" && this.phase !== "opening" && this.phase !== "settling") {
      const before = this.committed.model;
      this.emit({ ...before, settings: { ...before.settings, [key]: value } }, settingLabel(key), false);
    }
    this.restIsCommitted &&= this.gesture === undefined && this.ease === undefined;
    this.requestDraw();
  }

  // ── The pointer ──────────────────────────────────────────────────────────

  /** What of the model is under the pointer, or undefined where it is not. */
  hitTest(pointer: LiveModel3dPointer): LiveModel3dPart | undefined {
    if (this.disposed || !this.lastLayout || !this.lastPose || !this.model) return undefined;
    if (this.phase !== "rest" && this.phase !== "settling" && this.phase !== "opening") return undefined;
    const px = this.px();
    const box = this.box();
    if (!box) return undefined;
    const atRest = this.phase !== "opening";
    const part = liveBoxPartAt(box, pointer, px, atRest && this.selected);
    if (!part) return undefined;
    if (pointer.altKey) return "space";
    if (part !== "inside") return part;
    return this.atomAt(pointer) !== undefined ? "atom" : "space";
  }

  /** The pointer over the page, or undefined when it left: the atom a press would take lights up. */
  hoverAt(pointer: LiveModel3dPointer | undefined): void {
    if (this.disposed) return;
    const before = this.hover;
    this.hover = pointer && pointer.pointerType !== "touch" ? pointer : undefined;
    if (before || this.hover) this.requestDraw();
  }

  /** The cursor for the pointer here, or undefined off the model. */
  cursorAt(pointer?: LiveModel3dPointer): LiveModel3dCursor | undefined {
    const gesture = this.gesture;
    if (gesture) {
      if (gesture.kind === "pull") return "grabbing";
      if (gesture.kind === "turn") return "turn";
      if (gesture.kind === "move") return "move";
      return resizeCursor(gesture.resize.corner);
    }
    const part = pointer && this.hitTest(pointer);
    if (!part) return undefined;
    if (part === "atom") return "grab";
    if (part === "space") return "turn";
    if (part === "outline") return "move";
    return resizeCursor(part);
  }

  /**
   * A press. "held": capture the pointer, the model has it. "ignored": another pointer holds this model or another
   * model of the page. Undefined: not on the model; the page has it.
   */
  press(pointer: LiveModel3dPointer): "held" | "ignored" | undefined {
    if (this.disposed) return undefined;
    if (this.hold.holder && this.hold.holder !== this) return this.hitTest(pointer) ? "ignored" : undefined;
    if (this.gesture) {
      // A pointer can't press twice without a release: one that does lost its release somewhere.
      if (this.gesture.pointerId !== pointer.pointerId) return "ignored";
      this.release(pointer.pointerId);
    }
    if ((pointer.button ?? 0) !== 0) return undefined;
    const part = this.hitTest(pointer);
    if (!part) return undefined;
    // A press during the opening ends it, with the shape Avogadro has reached, and takes hold.
    if (this.phase === "opening" || this.phase === "settling") this.endOpening();
    if (this.phase !== "rest" || !this.model) return undefined;
    const atom = part === "atom" ? this.atomAt(pointer) : undefined;
    const base = {
      pointerId: pointer.pointerId, pointerType: pointer.pointerType, press: { x: pointer.x, y: pointer.y },
      latest: { x: pointer.x, y: pointer.y }, moved: false, cancelled: false
    };
    const start = placeOf(this.model.place);
    if (atom !== undefined) {
      this.startPull(base, atom);
    } else if (part === "space" || part === "atom") {
      this.gesture = { ...base, kind: "turn", start, last: base.press, center: this.center(), radius: this.turnRadius() };
    } else if (part === "outline") {
      this.gesture = { ...base, kind: "move", start, box: liveModelBox(this.lastLayout!.bounds, this.px()) };
    } else {
      const full = drawingScale(this.molecule, this.model.shape.drawn);
      this.gesture = {
        ...base, kind: "resize", start, least: full * LIVE_SMALLEST, most: full * LIVE_LARGEST,
        resize: { corner: part, units: start.unitsPerAngstrom, center: this.center(), bounds: { ...this.lastLayout!.bounds } }
      };
    }
    this.hold.holder = this;
    this.requestDraw();
    this.report();
    return "held";
  }

  /** A move of the holding pointer; false for any other. */
  move(pointer: LiveModel3dPointer): boolean {
    const gesture = this.gesture;
    if (this.disposed || !gesture || gesture.pointerId !== pointer.pointerId) return false;
    gesture.latest = { x: pointer.x, y: pointer.y };
    if (gesture.cancelled) return true;
    const by = { x: pointer.x - gesture.press.x, y: pointer.y - gesture.press.y };
    if (!gesture.moved && Math.hypot(by.x, by.y) < DRAG_SLOP_PX * this.px()) return true;
    gesture.moved = true;
    const model = this.model!;
    switch (gesture.kind) {
      case "turn": {
        const turn = trackballRotation(gesture.last, gesture.latest, { center: gesture.center, radius: gesture.radius });
        model.place = { ...model.place, rotation: turnOnScreen(this.molecule, model.place.rotation, turn) };
        gesture.last = gesture.latest;
        break;
      }
      case "move": {
        const reachable = this.options.reachable?.();
        const shift = pageVectorInMoleculeFrame(this.molecule, reachable ? keptReachable(gesture.box, by, reachable, KEEP_PX * this.px()) : by);
        model.place = { ...model.place, offset: { x: gesture.start.offset.x + shift.x, y: gesture.start.offset.y + shift.y } };
        break;
      }
      case "resize": {
        const { units, center } = resizedFrom(gesture.resize, by, this.px(), gesture.least, gesture.most);
        const shift = pageVectorInMoleculeFrame(this.molecule, { x: center.x - gesture.resize.center.x, y: center.y - gesture.resize.center.y });
        model.place = {
          ...model.place, unitsPerAngstrom: units,
          offset: { x: gesture.start.offset.x + shift.x, y: gesture.start.offset.y + shift.y }
        };
        this.sayStatus(`3D model: ${Math.round((this.size() ?? 1) * 100)} % of the drawing's size`);
        break;
      }
      case "pull":
        this.aim();
        break;
    }
    this.restIsCommitted = false;
    this.requestDraw();
    return true;
  }

  /** The holding pointer's release, cancel or lost capture: what it did is kept. False for any other pointer. */
  release(pointerId: number): boolean {
    const gesture = this.gesture;
    if (this.disposed || !gesture || gesture.pointerId !== pointerId) return false;
    this.gesture = undefined;
    if (this.hold.holder === this) this.hold.holder = undefined;
    if (gesture.kind === "pull") {
      if (!gesture.cancelled && gesture.grabbed && this.session) {
        this.pullSettling = true;
        this.session.release();
      }
    } else if (!gesture.cancelled && gesture.moved) {
      this.finish({ turn: "Turn 3D model", move: "Move 3D model", resize: "Resize 3D model" }[gesture.kind]);
    }
    if (!gesture.moved && !gesture.cancelled) this.owner.clicked?.();
    this.requestDraw();
    this.report();
    return true;
  }

  /** Esc: puts back what the press is doing (a pull, its settle, a turn, a move, a resize). False when there is none. */
  escape(): boolean {
    if (this.disposed) return false;
    const gesture = this.gesture;
    if (gesture && !gesture.cancelled) {
      gesture.cancelled = true;
      if (gesture.kind === "pull") this.session?.cancel();
      else if (this.model) this.model.place = gesture.start;
      if (gesture.kind === "resize") this.sayStatus("");
      this.restIsCommitted = this.matchesCommitted();
      this.requestDraw();
      return true;
    }
    if (this.pullSettling && this.session) {
      this.session.cancel();
      return true;
    }
    return false;
  }

  /** A double click: on a handle, back to exactly the drawing's size, with the opposite corner where it was. */
  doubleClick(pointer: LiveModel3dPointer): boolean {
    if (this.disposed || this.gesture || this.phase !== "rest" || !this.model || !this.lastLayout) return false;
    const part = this.hitTest(pointer);
    if (!part || !LIVE_CORNERS.includes(part as LiveCorner)) return false;
    const model = this.model;
    const full = drawingScale(this.molecule, model.shape.drawn);
    if (!(full > 0) || full === model.place.unitsPerAngstrom) return true;
    const start = { units: model.place.unitsPerAngstrom, center: this.center(), bounds: { ...this.lastLayout.bounds } };
    const center = centerKeeping(start, full, oppositeCorner(part as LiveCorner), this.px());
    const shift = pageVectorInMoleculeFrame(this.molecule, { x: center.x - start.center.x, y: center.y - start.center.y });
    model.place = { ...model.place, unitsPerAngstrom: full, offset: { x: model.place.offset.x + shift.x, y: model.place.offset.y + shift.y } };
    this.sayStatus("3D model: 100 % of the drawing's size");
    this.finish("Resize 3D model");
    this.requestDraw();
    return true;
  }

  /** Ends everything: no frame, session, wait or listener of this model is left. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lifetime.abort();
    this.opening?.abort();
    this.sessionOpening?.abort();
    this.closeSession();
    this.frameCancel?.();
    this.frameCancel = undefined;
    if (this.hold.holder === this) this.hold.holder = undefined;
    this.gesture = undefined;
    this.morph = undefined;
    this.ease = undefined;
    this.surface.clear();
  }

  // ── Opening and closing ──────────────────────────────────────────────────

  private open(show: Model3dShow, fresh: boolean): void {
    const read = readModel3d(this.molecule);
    this.target = show;
    if (!fresh && this.model && this.committed && read.status === "current" && sameRecord(read.model, this.committed.record)) {
      // The model is known: it opens out of the drawing to the shape, turn, size and place it had.
      this.startMorph("open", this.model);
      return;
    }
    void this.prepare(show, fresh, read);
  }

  private async prepare(show: Model3dShow, fresh: boolean, read: ReturnType<typeof readModel3d>): Promise<void> {
    const abort = new AbortController();
    this.opening = abort;
    this.phase = "preparing";
    this.target = show;
    const molecule = this.molecule;
    this.openingSignature = model3dGraphSignature(molecule);
    // A fresh shape for an outdated or unusable record keeps that record's choices.
    const old = read.status === "current" || read.status === "outdated" ? read.model : undefined;
    const kept = old ? { settings: { ...old.settings }, extra: extraOf(old) } : undefined;
    this.report();
    const signal = abort.signal;
    const live = <T>(work: Promise<T>) => untilAborted(work, signal);
    try {
      const checkStereo = await live(this.stereoCheck(molecule));
      const ask = (again: boolean) => this.firstShape({ molecule, checkStereo, signal, fresh: again, ...(this.options.embed ? { embed: this.options.embed } : {}) });
      let first = await live(ask(fresh));
      if (first.status === "unavailable" && first.storedUnusable) first = await live(ask(true));
      if (first.status !== "ready") {
        this.sayStatus(`No 3D model: ${first.reason}.`);
        this.phase = "2d";
        this.opening = undefined;
        this.report();
        return;
      }
      const shape = first.shape;
      if (shape.storedNotUsed && shape.source === "embedded" && read.status !== "none") {
        this.sayStatus(`A new 3D shape was made: ${shape.storedNotUsed}.`);
      }
      const opening = await live(ownedOpening(this.openPull({
        ...this.options.pullOptions, molecule, coords: shape.coords, checkStereo, signal,
        scheduleFrame: this.scheduleFrame, ...(shape.givenHydrogens ? { givenHydrogens: shape.givenHydrogens } : {})
      }), signal));
      const place = placeOf(shape.view);
      const settings = shape.stored?.settings ?? kept?.settings ?? { ...defaultModel3dSettings };
      const extra = shape.stored?.extra ?? kept?.extra ?? {};
      let liveShape: LiveShape;
      if (opening.status === "ready") {
        this.attachSession(opening.session);
        liveShape = shapeOfSession(opening.session, opening.session.state);
      } else {
        this.refusePull(opening.reason);
        liveShape = {
          drawn: shape.coords, hydrogens: shape.givenHydrogens?.coords ?? new Float64Array(),
          hydrogenParents: shape.givenHydrogens?.parents ?? [], hiddenHydrogens: []
        };
      }
      this.model = { shape: liveShape, topology: liveTopology(molecule, liveShape, place), place, settings, show, extra };
      this.restIsCommitted = false;
      this.opening = undefined;
      // A new shape is finished by Avogadro, chunk by chunk, while it opens; a stored one is already finished.
      if (this.session && shape.source === "embedded") {
        this.session.optimize();
        this.optimizing = this.session.state.phase === "optimizing";
      }
      if (this.optimizing && (this.options.reducedMotion?.() || this.target === "2d")) {
        this.waitingToShow = true;
      } else if (this.target === "2d") {
        this.finishOpening();
      } else {
        this.startMorph("open", this.model);
      }
    } catch (error) {
      if (signal.aborted || this.disposed) return;
      this.sayStatus(`No 3D model: ${messageOf(error)}.`);
      this.phase = "2d";
      this.opening = undefined;
    }
    this.requestDraw();
    this.report();
  }

  private startMorph(direction: Morph["direction"], model: ModelState): void {
    const instant = this.options.reducedMotion?.() ?? false;
    const full = drawingScale(this.molecule, model.shape.drawn);
    const flat = flatPose(this.molecule, model.topology, model.place.rotation, full > 0 ? full : model.place.unitsPerAngstrom);
    const current = this.lastPose && this.drawsModel() ? this.lastPose : undefined;
    this.ease = undefined;
    if (direction === "open") {
      this.morph = { direction, duration: instant ? 0 : LIVE_OPEN_MS, from: current ?? flat, to: () => this.poseOf(this.model!) };
      this.phase = "opening";
    } else {
      this.morph = { direction, duration: instant ? 0 : LIVE_CLOSE_MS, from: current ?? this.poseOf(model), to: () => flat };
      this.phase = "closing";
    }
    this.restIsCommitted = false;
    this.requestDraw();
  }

  /** The animation is over: what comes next. */
  private morphDone(): void {
    const morph = this.morph;
    this.morph = undefined;
    if (morph?.direction === "close") {
      this.toFlat();
      return;
    }
    if (this.optimizing) this.phase = "settling";
    else this.finishOpening();
  }

  /** The opening's step: the model as Avogadro left it, shown as asked. */
  private finishOpening(): void {
    const model = this.model;
    this.phase = this.target === "2d" ? "2d" : "rest";
    this.waitingToShow = false;
    this.optimizing = false;
    this.openingSignature = undefined;
    if (!model) return;
    model.show = this.target;
    const label = this.renewing ? "Update 3D model" : showLabel(this.target);
    this.renewing = false;
    if (this.committed && sameModel(this.committed.model, model)) {
      this.restIsCommitted = true;
    } else {
      this.emit(model, label, true);
    }
    if (this.phase === "2d") this.surface.clear();
    this.report();
  }

  /** A press ends an opening at once, with the shape reached so far: Avogadro stops where it is. */
  private endOpening(): void {
    this.morph = undefined;
    if (this.optimizing) {
      this.optimizing = false;
      this.session?.cancel();
    }
    this.finishOpening();
  }

  private close(abandoning: boolean): void {
    if (!this.model) return;
    this.cancelGesture();
    if (abandoning && this.optimizing) {
      this.optimizing = false;
      this.session?.cancel();
    }
    this.waitingToShow = false;
    this.target = "2d";
    this.startMorph("close", this.model);
  }

  /** Asked for 3D again while folding into the drawing: it opens back out from where it is. */
  private reopen(show: Model3dShow): void {
    if (!this.model) return;
    this.target = show;
    this.startMorph("open", this.model);
  }

  /** The fold into the drawing is over: the drawing alone shows. */
  private toFlat(): void {
    const model = this.model;
    this.phase = "2d";
    this.surface.clear();
    this.lastLayout = undefined;
    this.lastPose = undefined;
    this.closeSession();
    if (!model) return;
    if (!this.committed) {
      // An opening given up before its first step: nothing was made, nothing is stored.
      this.model = undefined;
      this.openingSignature = undefined;
      return;
    }
    if (this.committed.model.show === "2d") {
      // Folded back from an opening of a stored model: it was never shown, so nothing changed.
      this.model = cloneModel(this.committed.model);
      this.restIsCommitted = true;
      return;
    }
    model.show = "2d";
    this.emit(model, showLabel("2d"), true);
  }

  private abandonOpening(): void {
    this.opening?.abort();
    this.opening = undefined;
    this.closeSession();
    this.waitingToShow = false;
    this.optimizing = false;
    this.phase = "2d";
    this.target = "2d";
    this.openingSignature = undefined;
    if (!this.committed) this.model = undefined;
  }

  /** The record went from the drawing, or no longer describes it: the model goes, with no animation and no record. */
  private toDrawing(): void {
    this.opening?.abort();
    this.opening = undefined;
    this.cancelGesture();
    this.closeSession();
    this.morph = undefined;
    this.ease = undefined;
    this.model = undefined;
    this.committed = undefined;
    this.pending = [];
    this.optimizing = this.waitingToShow = this.pullSettling = false;
    this.openingSignature = undefined;
    this.phase = "2d";
    this.lastLayout = undefined;
    this.lastPose = undefined;
    this.surface.clear();
  }

  // ── Records ──────────────────────────────────────────────────────────────

  /** Hands out the record of `model`, unless it is what is stored already. */
  private finish(label: string): void {
    const model = this.model;
    if (!model) return;
    if (this.committed && sameModel(this.committed.model, model)) {
      this.restIsCommitted = this.gesture === undefined && this.ease === undefined;
      return;
    }
    this.emit(model, label, true);
  }

  private emit(model: ModelState, label: string, shown: boolean): void {
    const record = buildModel3dRecordFromSession({
      molecule: this.molecule,
      session: { ...NO_STAND_INS, standInHydrogens: model.shape.hiddenHydrogens },
      state: model.shape,
      view: model3dDrawingView(placeOf(model.place)),
      show: model.show, settings: model.settings, extra: model.extra
    });
    this.committed = { model: cloneModel(model), record };
    this.pending.push(record);
    if (shown) this.restIsCommitted = this.gesture === undefined && this.ease === undefined;
    this.owner.record(record, label);
  }

  /** The record handed out is in the molecule now: only where the drawing sits may have changed. */
  private follow(record: Model3dReadonly<Model3dRecordV1>): void {
    if (!this.committed) return;
    const place = placeOf(storedModel3dView(this.molecule, record));
    const moved = !samePlace(place, this.committed.model.place);
    this.committed = { model: { ...cloneModel(this.committed.model), place }, record };
    if (!moved || !this.model) return;
    // The drawing was moved, turned or scaled under the model: what was shown goes with it.
    this.cancelGesture();
    if (this.phase === "rest" || this.phase === "2d") {
      this.model = cloneModel(this.committed.model);
      this.restIsCommitted = this.ease === undefined;
    } else {
      this.model.place = place;
    }
  }

  /** A record from outside replaces what is shown. Nothing else moves, and it is never answered. */
  private adopt(record: Model3dReadonly<Model3dRecordV1>): void {
    this.opening?.abort();
    this.opening = undefined;
    this.cancelGesture();
    this.morph = undefined;
    this.ease = undefined;
    this.optimizing = this.waitingToShow = this.pullSettling = false;
    this.openingSignature = undefined;
    this.renewing = false;
    let model: ModelState | undefined;
    try {
      const seed = model3dSessionSeed(this.molecule, record);
      const shape: LiveShape = {
        drawn: seed.coords, hydrogens: seed.givenHydrogens.coords, hydrogenParents: seed.givenHydrogens.parents, hiddenHydrogens: []
      };
      const place = placeOf(storedModel3dView(this.molecule, record));
      model = {
        shape, topology: liveTopology(this.molecule, shape, place), place, settings: { ...record.settings }, show: record.show,
        extra: extraOf(record)
      };
    } catch (error) {
      // Drawn as stored, but this session can't take it up (a record another program made, say).
      this.sayStatus(`This 3D model can be shown but not changed here: ${messageOf(error)}.`);
    }
    if (this.session && (!model || !sameShape(this.session.state, model.shape))) this.closeSession();
    this.model = model;
    this.committed = model ? { model: cloneModel(model), record } : undefined;
    this.pending = [];
    this.restIsCommitted = true;
    this.phase = record.show === "2d" ? "2d" : "rest";
    this.target = record.show;
    if (this.phase === "2d") {
      this.surface.clear();
      this.lastLayout = undefined;
      this.lastPose = undefined;
    }
    this.displayOnly = model ? undefined : record;
  }

  // ── Pulling ──────────────────────────────────────────────────────────────

  private startPull(base: GestureBase, atom: number): void {
    const model = this.model!;
    const coords = this.lastPose!.coords;
    const drawnAtom = this.lastLayout!.atoms.find(candidate => Number(candidate.id) === atom);
    this.gesture = {
      ...base, kind: "pull", atom, grabbed: false,
      startModel: [coords[3 * atom]!, coords[3 * atom + 1]!, coords[3 * atom + 2]!],
      startCenter: centroid(recordCoords(model.shape, model.topology)),
      scale: drawnAtom?.scale ?? model.place.unitsPerAngstrom
    };
    this.lastPutBack = undefined;
    if (this.session) this.grab();
    else if (!this.sessionOpening) this.openSession();
  }

  private grab(): void {
    const gesture = this.gesture;
    const session = this.session;
    if (gesture?.kind !== "pull" || gesture.cancelled || !session || !this.model) return;
    const engineAtom = this.model.topology.engineAtom[gesture.atom];
    if (engineAtom === undefined || !session.grab(engineAtom)) return;
    gesture.grabbed = true;
    if (gesture.moved) this.aim();
  }

  /** Where the pointer wants the held atom: where it was taken, moved in the screen plane by the pointer. */
  private aim(): void {
    const gesture = this.gesture;
    const model = this.model;
    if (gesture?.kind !== "pull" || !gesture.grabbed || gesture.cancelled || !this.session || !model) return;
    const turn = quatNormalize(shownTurn(this.molecule, model.place.rotation));
    const delta = rotateVectorByQuat(quatConjugate(turn), [
      (gesture.latest.x - gesture.press.x) / gesture.scale, -(gesture.latest.y - gesture.press.y) / gesture.scale, 0
    ]);
    // The page draws about the atoms' mean, which a pull moves: that drift is made up so the atom stays under the pointer.
    const now = centroid(recordCoords(model.shape, model.topology));
    const at = (axis: 0 | 1 | 2) => gesture.startModel[axis] + delta[axis] + now[axis] - gesture.startCenter[axis];
    this.session.aim([at(0), at(1), at(2)]);
  }

  private openSession(): void {
    const model = this.model;
    if (!model || this.pullRefused || this.engineMissing) return;
    const abort = new AbortController();
    this.sessionOpening = abort;
    const molecule = this.molecule;
    const shape = model.shape;
    const hidden = new Set(shape.hiddenHydrogens);
    const given = { coords: [] as number[], parents: [] as number[] };
    shape.hydrogenParents.forEach((parent, h) => {
      if (hidden.has(shape.drawn.length / 3 + h)) return;
      given.parents.push(parent);
      given.coords.push(shape.hydrogens[3 * h]!, shape.hydrogens[3 * h + 1]!, shape.hydrogens[3 * h + 2]!);
    });
    void (async (): Promise<AtomPullOpening> => {
      const checkStereo = await untilAborted(this.stereoCheck(molecule), abort.signal);
      return untilAborted(ownedOpening(this.openPull({
        ...this.options.pullOptions, molecule, coords: shape.drawn, checkStereo, signal: abort.signal, scheduleFrame: this.scheduleFrame,
        givenHydrogens: { coords: Float64Array.from(given.coords), parents: given.parents }
      }), abort.signal), abort.signal);
    })().then(opening => this.sessionOpened(abort, shape, opening), error => this.sessionOpened(abort, shape, {
      status: "unavailable", code: "start-failed", reason: messageOf(error)
    }));
  }

  private sessionOpened(abort: AbortController, shape: LiveShape, opening: AtomPullOpening): void {
    const current = this.sessionOpening === abort && !this.disposed && this.model?.shape === shape;
    if (this.sessionOpening === abort) this.sessionOpening = undefined;
    if (!current) {
      if (opening.status === "ready") opening.session.close();
      return;
    }
    if (opening.status === "unavailable") {
      if (abort.signal.aborted) return;
      this.refusePull(opening.reason);
      const gesture = this.gesture;
      // That press turns the model instead, from where the pointer is now.
      if (gesture?.kind === "pull" && !gesture.cancelled && this.model) {
        this.gesture = { ...gesture, kind: "turn", start: placeOf(this.model.place), last: gesture.latest, center: this.center(), radius: this.turnRadius() };
      }
      this.requestDraw();
      this.report();
      return;
    }
    this.attachSession(opening.session);
    const model = this.model!;
    // The same atoms in the session's order: stand-in hydrogens come after the given ones.
    model.shape = shapeOfSession(opening.session, opening.session.state);
    model.topology = liveTopology(this.molecule, model.shape, model.place);
    this.grab();
    this.requestDraw();
  }

  private attachSession(session: AtomPullSession): void {
    this.closeSession();
    this.session = session;
    this.unsubscribe = session.subscribe(state => this.sessionState(session, state));
  }

  private closeSession(): void {
    this.sessionOpening?.abort();
    this.sessionOpening = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.session?.close();
    this.session = undefined;
    this.pullSettling = false;
  }

  private sessionState(session: AtomPullSession, state: AtomPullState): void {
    if (session !== this.session || this.disposed) return;
    const model = this.model;
    if (state.phase === "closed") {
      // The engine stopped and could not go on: the shape it last showed stays, and the model only turns now.
      this.unsubscribe?.();
      this.unsubscribe = undefined;
      this.session = undefined;
      this.refusePull(state.closedReason ?? "the 3D engine stopped");
      if (this.gesture?.kind === "pull") this.gesture.cancelled = true;
      this.pullSettling = false;
      this.optimizingEnded();
      this.requestDraw();
      this.report();
      return;
    }
    if (model && !sameShape(state, model.shape)) {
      const settle = this.pullSettling && !this.gesture && state.phase === "ready" && !(this.options.reducedMotion?.() ?? false);
      if (settle && this.lastPose) this.ease = { from: this.lastPose.coords, start: this.clock() };
      model.shape = shapeOfSession(session, state);
      this.restIsCommitted = false;
    }
    if (state.putBack && state.putBack !== this.lastPutBack) this.sayStatus(`The pull was put back: ${state.putBack}.`);
    this.lastPutBack = state.putBack;
    if (this.optimizing && state.phase !== "optimizing") this.optimizingEnded();
    if (this.pullSettling && !this.gesture && state.phase === "ready") {
      this.pullSettling = false;
      this.finish("Pull atom in 3D");
    }
    this.requestDraw();
  }

  /** The opening's optimization ended (settled, stopped, or the engine went). */
  private optimizingEnded(): void {
    if (!this.optimizing) return;
    this.optimizing = false;
    if (this.waitingToShow) {
      this.waitingToShow = false;
      if (this.target === "2d") this.finishOpening();
      else if (this.options.reducedMotion?.()) this.finishOpening();
      else this.startMorph("open", this.model!);
    } else if (this.phase === "settling") {
      this.finishOpening();
    }
  }

  private refusePull(reason: string): void {
    if (this.pullRefused !== undefined) return;
    this.pullRefused = reason;
    this.sayStatus(`Pulling atoms isn't available for this model: ${reason}. Dragging it turns it.`);
  }

  private async checkBuild(): Promise<void> {
    const status = await untilAborted(readEngine3dSidecarStatus(), this.lifetime.signal).catch(() => undefined);
    if (this.disposed) return;
    this.engineMissing = engine3dSidecarDisabledReason(status) !== undefined;
    this.requestDraw();
  }

  private cancelGesture(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    this.gesture = undefined;
    if (this.hold.holder === this) this.hold.holder = undefined;
    if (gesture.kind === "pull") {
      if (gesture.grabbed && !gesture.cancelled) this.session?.cancel();
    } else if (this.model) {
      this.model.place = gesture.start;
    }
  }

  // ── Drawing ──────────────────────────────────────────────────────────────

  private requestDraw(): void {
    if (this.frameCancel || this.disposed) return;
    this.frameCancel = this.scheduleFrame(() => {
      this.frameCancel = undefined;
      if (this.disposed) return;
      if (this.draw()) this.requestDraw();
    });
  }

  private drawsModel(): boolean {
    return this.phase === "opening" || this.phase === "settling" || this.phase === "rest" || this.phase === "closing";
  }

  /** Draws one frame; true while something still moves on its own. */
  private draw(): boolean {
    const now = this.clock();
    let pose: LivePose | undefined;
    if (this.morph && this.model) {
      const { duration, from, to } = this.morph;
      const start = this.morph.start ??= now;
      const k = duration > 0 ? smootherstep((now - start) / duration) : 1;
      if (k < 1) pose = blendPoses(this.model.topology, from, to(), k);
      else this.morphDone();
    }
    if (!this.drawsModel()) {
      this.surface.clear();
      this.lastLayout = undefined;
      this.lastPose = undefined;
      this.report();
      return false;
    }
    let moving = pose !== undefined;
    let record: Model3dReadonly<Model3dRecordV1> | undefined;
    const model = this.model;
    if (!pose && model) {
      pose = this.poseOf(model);
      if (this.ease) {
        const k = smootherstep((now - this.ease.start) / SETTLE_EASE_MS);
        if (k < 1 && this.ease.from.length === pose.coords.length) {
          const left = 1 - k, from = this.ease.from;
          pose = { ...pose, coords: pose.coords.map((value, index) => value + left * (from[index]! - value)) };
          moving = true;
        } else {
          this.ease = undefined;
          this.restIsCommitted = this.matchesCommitted() && !this.gesture;
        }
      }
      // At rest the record itself is drawn, exactly as the page draws it.
      if (this.phase === "rest" && this.restIsCommitted && !this.ease && this.committed) record = this.committed.record;
    }
    if (!model) record = this.displayOnly;
    else if (!record && pose) record = liveFrameRecord(this.molecule, model.topology, pose, model.settings, "3d");
    const layout = record ? layoutLiveRecord(this.molecule, record, this.paper ?? WHITE) : undefined;
    this.lastLayout = layout;
    this.lastPose = pose;
    if (layout) this.surface.draw(this.picture(layout));
    else this.surface.clear();
    this.report();
    return moving;
  }

  private picture(layout: Model3DLayout): LiveModel3dPicture {
    const px = this.px();
    const gesture = this.gesture;
    const picture: LiveModel3dPicture = { model: layout.fragments, atoms: layout.atoms };
    const atRest = this.phase === "rest" || this.phase === "settling";
    if (atRest && !this.morph && (this.selected || gesture || (this.hover && this.hitTest(this.hover)))) {
      const rect = reachableBox(liveModelBox(layout.bounds, px), this.options.reachable?.());
      const size = handleSize(rect, px);
      picture.box = {
        rect, busy: gesture !== undefined,
        ...(this.selected ? {
          handles: LIVE_CORNERS.map(corner => {
            const at = cornerPoint(rect, corner), side = cornerSide(corner);
            return { corner, rect: { x: side.x < 0 ? at.x : at.x - size, y: side.y < 0 ? at.y : at.y - size, width: size, height: size } };
          })
        } : {})
      };
    }
    const lit = gesture?.kind === "pull" && !gesture.cancelled ? gesture.atom
      : !gesture && this.hover && atRest ? this.atomAt(this.hover) : undefined;
    const drawnAtom = lit === undefined ? undefined : layout.atoms.find(atom => Number(atom.id) === lit);
    if (drawnAtom) {
      picture.lit = { x: drawnAtom.x, y: drawnAtom.y, radius: drawnAtom.radius + 3 * px, held: gesture?.kind === "pull" };
      const state = this.session?.state;
      if (gesture?.kind === "pull" && state?.gap?.heldBy !== undefined &&
          Math.hypot(gesture.latest.x - drawnAtom.x, gesture.latest.y - drawnAtom.y) >= LEAST_GAP_PX * px) {
        picture.gap = { from: { x: drawnAtom.x, y: drawnAtom.y }, to: gesture.latest };
      }
    }
    return picture;
  }

  /** What `model` looks like now: its shape as the engine has it, hydrogens a pull pressed together held apart. */
  private poseOf(model: ModelState): LivePose {
    const coords = this.pressedHydrogens.show(model.topology, recordCoords(model.shape, model.topology),
      this.gesture?.kind === "pull" || this.pullSettling);
    return { ...placeOf(model.place), coords };
  }

  private atomAt(pointer: LiveModel3dPointer): number | undefined {
    const layout = this.lastLayout;
    const model = this.model;
    if (!layout || !model || this.engineMissing || this.pullRefused || this.preflightRefusal() !== undefined) return undefined;
    if (this.phase === "opening") return undefined;
    return liveAtomAt(layout.atoms, pointer, 1 / this.px(), model.place.unitsPerAngstrom, spinBondPairs(this.molecule).chemicalBondPairs);
  }

  private preflightRefusal(): string | undefined {
    if (this.session || this.sessionOpening) return undefined;
    if (this.preflightChecked?.molecule !== this.molecule) {
      this.preflightChecked = { molecule: this.molecule, refusal: this.preflight(this.molecule) };
    }
    return this.preflightChecked.refusal;
  }

  /** Where the model's middle is on the page. */
  private center(): LivePoint {
    const middle = model3dDrawingCenter(this.molecule);
    const offset = this.model?.place.offset ?? { x: 0, y: 0 };
    return transformPointForObject(this.molecule, { x: middle.x + offset.x, y: middle.y + offset.y });
  }

  private turnRadius(): number {
    const bounds = this.lastLayout?.bounds;
    return bounds ? Math.max(bounds.width, bounds.height, 1) / 2 : 1;
  }

  /** Page units per screen pixel. */
  private px(): number {
    const pxPerUnit = this.options.pxPerUnit?.() ?? 1;
    return pxPerUnit > 0 && Number.isFinite(pxPerUnit) ? 1 / pxPerUnit : 1;
  }

  private matchesCommitted(): boolean {
    return this.committed !== undefined && this.model !== undefined && sameModel(this.committed.model, this.model);
  }

  private sayStatus(message: string): void {
    if (!this.disposed) this.owner.status(message);
  }

  /** Tells the owner when what `state()` answers has changed. */
  private report(): void {
    if (this.disposed) return;
    const state = this.state();
    const key = JSON.stringify(state);
    if (key === this.reported) return;
    this.reported = key;
    this.owner.changed?.();
  }
}

/** `by`, shortened so that `box` moved by it still has `keep` of each side on `reachable`. */
function keptReachable(box: LiveRect, by: LivePoint, reachable: LiveRect, keep: number): LivePoint {
  const limit = (start: number, size: number, low: number, span: number, shift: number) => {
    const least = Math.min(keep, size, span);
    return Math.min(low + span - least - start, Math.max(low + least - start - size, shift));
  };
  return {
    x: limit(box.x, box.width, reachable.x, reachable.width, by.x),
    y: limit(box.y, box.height, reachable.y, reachable.height, by.y)
  };
}

/** Spin 3D's preflight for a caller that places hydrogens itself, so that no hydrogen worker is needed. */
function withOwnHydrogens(molecule: MoleculeObject): string | undefined {
  try {
    return engine3dMoleculeSizeLimitReason(molecule) ??
      void assertPullableAtoms(molecule, atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, [])).molfile);
  } catch (error) {
    return messageOf(error);
  }
}

const WHITE: Readonly<Model3dPaper> = Object.freeze({ color: "#ffffff", dark: false });

function showLabel(show: Model3dShow): string {
  return show === "3d" ? "Show in 3D" : show === "both" ? "Show 2D and 3D" : "Show in 2D";
}

function settingLabel(key: keyof Model3dSettings): string {
  const names: Record<keyof Model3dSettings, string> = {
    style: "style", look: "look", hydrogens: "hydrogens", atomLabels: "atom labels", depthFade: "depth fade",
    perspective: "perspective", background: "background"
  };
  return `Change 3D ${names[key]}`;
}

function resizeCursor(corner: LiveCorner): LiveModel3dCursor {
  return corner === "nw" || corner === "se" ? "nwse-resize" : "nesw-resize";
}

function shapeOfSession(session: AtomPullSession, state: AtomPullState): LiveShape {
  return { drawn: state.drawn, hydrogens: state.hydrogens, hydrogenParents: state.hydrogenParents, hiddenHydrogens: session.standInHydrogens };
}

function extraOf(record: Model3dReadonly<Model3dRecordV1>): Record<string, unknown> {
  return structuredClone(Object.fromEntries(Object.entries(record).filter(([key]) => !RECORD_KEYS.has(key)))) as Record<string, unknown>;
}

function cloneModel(model: ModelState): ModelState {
  return { ...model, place: placeOf(model.place), settings: { ...model.settings } };
}

function samePlace(a: LivePlace, b: LivePlace): boolean {
  return a.unitsPerAngstrom === b.unitsPerAngstrom && a.offset.x === b.offset.x && a.offset.y === b.offset.y &&
    a.rotation.w === b.rotation.w && a.rotation.x === b.rotation.x && a.rotation.y === b.rotation.y && a.rotation.z === b.rotation.z;
}

function sameShape(a: Pick<LiveShape, "drawn" | "hydrogens">, b: Pick<LiveShape, "drawn" | "hydrogens">): boolean {
  return sameNumbers(a.drawn, b.drawn) && sameNumbers(a.hydrogens, b.hydrogens);
}

function sameNumbers(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function sameModel(a: ModelState, b: ModelState): boolean {
  return a.show === b.show && samePlace(a.place, b.place) && sameShape(a.shape, b.shape) &&
    JSON.stringify(a.settings) === JSON.stringify(b.settings) && sameValue(a.extra, b.extra);
}

/** Records compared by value: the window may store a copy of the one handed out. */
export function sameRecord(a: unknown, b: unknown): boolean {
  return a === b || sameValue(a, b);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a), keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(key => Object.hasOwn(b, key) && sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

function centroid(coords: Float64Array): AtomPullVec3 {
  const n = coords.length / 3 || 1;
  let x = 0, y = 0, z = 0;
  for (let i = 0; i < coords.length; i += 3) {
    x += coords[i]!;
    y += coords[i + 1]!;
    z += coords[i + 2]!;
  }
  return [x / n, y / n, z / n];
}

/** An opening that ends after `signal` aborted closes its session itself: no one else will. */
function ownedOpening(work: Promise<AtomPullOpening>, signal: AbortSignal): Promise<AtomPullOpening> {
  void work.then(opening => {
    if (signal.aborted && opening.status === "ready") opening.session.close();
  }, () => undefined);
  return work;
}

/** `work`, or a rejection as soon as `signal` aborts, so that nothing waits on past the model's end. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("the view closed"));
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error("the view closed"));
    signal.addEventListener("abort", stop, { once: true });
    work.then(value => {
      signal.removeEventListener("abort", stop);
      resolve(value);
    }, error => {
      signal.removeEventListener("abort", stop);
      reject(error);
    });
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultScheduleFrame(callback: () => void): () => void {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(() => callback());
    return () => cancelAnimationFrame(id);
  }
  const id = setTimeout(callback, 16);
  return () => clearTimeout(id);
}

// Spin 3D's strict drawing check, one per molecule object as the main window keeps it.
const stereoChecks = new WeakMap<MoleculeObject, Promise<(drawn: Float64Array) => string | undefined>>();
const defaultStereoCheck: LiveModel3dStereoCheck = molecule => {
  let check = stereoChecks.get(molecule);
  if (!check) {
    check = (async () => {
      const [{ loadRdkitWithAppLoader }, { Spin3dStereoReference }] = await Promise.all([
        import("../plugins/rdkitAppLoader"), import("../interaction/spin3dStereo")
      ]);
      const { ensureRdkit } = await loadRdkitWithAppLoader(() => import("@chemdraft/rdkit-adapter"));
      const reference = new Spin3dStereoReference(await ensureRdkit(), molecule);
      return (drawn: Float64Array) => reference.checkGeometry(drawn, true);
    })();
    check.catch(() => stereoChecks.delete(molecule));
    stereoChecks.set(molecule, check);
  }
  return check;
};
