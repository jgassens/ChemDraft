/**
 * One live 3D model on the page: its shape, turn, size and place, its settings and what it shows (2D, 3D or Both),
 * the animations between the drawing and the model, turning, pulling atoms with Avogadro's UFF, and its box.
 * Framework-free: the main window passes pointer input in page units and stores what `owner.record` hands out.
 *
 * - The page and this share one input to `layoutModel3D` (`layoutStoredModel3d`), so a model at rest looks here
 *   exactly as the page draws the record handed out for it, and the window can swap one for the other.
 * - Records: every finished action (open, turn, pull, resize, move, setting, show) is noted as due, and one place,
 *   `handOut`, hands out what is due once the shape is at rest: no pull held or settling, no optimization running.
 *   Actions that finish while a pull is held or settles share the record of that settle, their labels joined in
 *   order. A record is handed out only when it differs from the last one in what a record holds. None during an
 *   action, none for a click that changed nothing. A record from outside (undo, redo) replaces what is shown and is
 *   never answered.
 * - No frame is asked for while nothing moves. Nothing it starts outlives `dispose()`.
 */
import {
  defaultModel3dSettings, model3dDrawingCenter, model3dGraphSignature, moleculeBeforeTilt, readModel3d,
  type Model3dAtom, type Model3dEngine, type Model3dReadonly, type Model3dRecordV1, type Model3dSettings, type Model3dShow, type MoleculeObject
} from "@chemdraft/chem-core";
import { moleculeDrawnBounds, transformPointForObject, type Model3dPaper, type StoredModel3dRecord } from "@chemdraft/layout-engine";
import type { Model3DLayout } from "@chemdraft/layout-engine/model3d";
import {
  openAtomPull, type AtomPullHydrogenPlacer, type AtomPullOpening, type AtomPullOptions, type AtomPullSession, type AtomPullState,
  type AtomPullVec3
} from "../atomPull/atomPullController";
import { assertDrawnHydrogenCounts, assertPullableAtoms, atomPullStandIns } from "../atomPull/engineInput";
import { bareReason, pullReasonWords, putBackStatus, refusalLastsForShape, withReason } from "../atomPull/pullReasons";
import { spinPullPreflight } from "../atomPull/spinAtomPull";
import type { HydrogenPlacement } from "../chemistry3d/hydrogens";
import {
  engine3dMoleculeSizeLimitReason, engine3dSidecarDisabledReason, readEngine3dSidecarStatus, serializeEngine3dMolfile
} from "../engine3dSidecar";
import { quatConjugate, quatNormalize, rotateVectorByQuat, trackballRotation } from "../interaction/rotation3d";
import { spinBondPairs } from "../interaction/spinFragmentPlacement";
import {
  firstModel3dShape, type FirstModel3dShapeOptions, type FirstModel3dShapeResult, type Model3dEmbed
} from "./firstShape";
import {
  LIVE_CORNERS, LIVE_LARGEST, LIVE_SMALLEST, boxAtScale, centerKeeping, keptReachable, liveBoxPartAt, liveHandles, liveModelBox,
  nearestFreePlace, oppositeCorner, reachableBox, rectInside, rectsMeet, resizedFrom,
  type LiveCorner, type LiveRect, type LiveResizeStart
} from "./liveBox";
import {
  blendPoses, drawingScale, flatPose, layoutLiveRecord, liveFrameRecord, liveTopology, placeOf, recordCoords,
  type LivePlace, type LivePose, type LiveShape, type LiveTopology
} from "./liveFrame";
import type { AtomLabelEditorFont } from "../atomLabelEditorWidth";
import { pageVectorInMoleculeFrame, shownTurn, smootherstep, turnOnScreen, type LivePoint } from "./liveGeometry";
import type { LiveModel3dEditMarks, LiveModel3dPicture, LiveModel3dSurface } from "./livePaint";
import { PressedHydrogens, liveAtomAt } from "./livePick";
import { MODEL3D_ENGINE, buildModel3dRecordFromSession, model3dSessionSeed } from "./record";
import { model3dDrawingView, storedModel3dView } from "./view";
import { hasZinc } from "./zinc";

/** At least this long, so that a small molecule does not snap into 3D. */
export const LIVE_OPEN_MS = 750;
export const LIVE_CLOSE_MS = 600;
/** Between 3D and Both the model travels to its place and back. */
const MOVE_MS = 400;
/** A settled pull eases in from where the pointer left it. */
const SETTLE_EASE_MS = 200;
/** Screen pixels a pointer may wander before a press becomes a drag. */
const DRAG_SLOP_PX = 3;
/** Screen pixels of the box a move or resize always leaves on the reachable page, so the model can be taken back. */
const KEEP_PX = 32;
/** Screen pixels: shorter gaps between a held atom and the pointer are not drawn. */
const LEAST_GAP_PX = 2;
/** Page units between a drawing and its model beside it in Both. */
const BESIDE_GAP = 14;
/** What made a new shape when the first-shape step does not say: RDKit's embed, refined by no force field. */
const EMBED_ENGINE: Model3dEngine = Object.freeze({ name: "rdkit" });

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
  /**
   * An editor holds an atom, or a drop on another model is under way: the model is drawn above the page's other models
   * until it ends.
   */
  raised?: true;
  /** Why atoms can't be pulled here, once known. */
  pullRefused?: string;
  /** The stored model is shown as stored and can't be changed here: only a new one ("Make a new 3D model") changes it. */
  displayOnly?: true;
  /** A new shape for an outdated or unusable record is being made: 3D or Both asked meanwhile joins it. */
  renewing?: true;
}

export interface LiveModel3dOwner {
  /** One per finished action: store it in the molecule (chem-core `attachModel3d`) as one Undo step named `label`. */
  record(record: Model3dRecordV1, label: string): void;
  /** One status line. */
  status(message: string): void;
  /** Changes with every status line written by anyone (the Workshop's `statusSerial`). */
  statusSerial?(): number;
  /** `state()` may answer differently: what it shows, whether it hides the drawing, whether it is held. */
  changed?(): void;
  /** A press and release that moved nothing: a click on the model. */
  clicked?(): void;
}

/**
 * Where the user had a molecule's model in Both, kept by the window for longer than one live model, which ends when the
 * molecule shows 2D. The offset is in the frame of the drawing as `molecule` had it.
 */
export interface LiveModel3dMemory {
  beside?: { offset: { x: number; y: number }; molecule: MoleculeObject };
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
  /**
   * The page and what stands on it, in page units, `taken` without this molecule (other objects and other models):
   * where the model may stand beside its drawing in Both.
   */
  surroundings?: () => { page: LiveRect; taken: readonly LiveRect[] };
  /** Milliseconds; `performance.now` unless a test passes its own. */
  clock?: () => number;
  /** Runs a callback at the next display frame and returns its cancel; requestAnimationFrame unless a test passes its own. */
  scheduleFrame?: (callback: () => void) => () => void;
  /** The system asks for reduced motion: animations happen at once. */
  reducedMotion?: () => boolean;
  hold?: LiveModel3dHold;
  memory?: LiveModel3dMemory;
  /** Test seams; the app leaves them out. */
  firstShape?: LiveModel3dFirstShape;
  embed?: Model3dEmbed;
  openPull?: LiveModel3dOpenPull;
  pullOptions?: Partial<AtomPullOptions>;
  stereoCheck?: LiveModel3dStereoCheck;
  /** Why pulling can't work for a molecule, known before anything starts. */
  preflight?: (molecule: MoleculeObject) => string | undefined;
}

/** The model at rest as the page would draw it now, for an editor. */
export interface LiveModel3dAtRest {
  molecule: MoleculeObject;
  shape: LiveShape;
  topology: LiveTopology;
  place: LivePlace;
  settings: Model3dSettings;
  show: Model3dShow;
  /** Where the page puts the model's middle. */
  center: LivePoint;
  paper: Readonly<Model3dPaper>;
  /** The frame as a record, and the page's layout of it. */
  record: StoredModel3dRecord;
  layout: Model3DLayout;
}

/**
 * What the pointer is on in the frame on the screen, by name: the drawn atom `atomId`, or its `hydrogen`-th added
 * hydrogen, or a drawn bond an editor takes; `frame`: that frame, the atoms of the very record it was drawn from, in that record's
 * order, and the bonds of the molecule it shows. `aimed`: the atom a key took, which stays the target though the model
 * moved it from under the pointer.
 */
export type LiveModel3dHit = { frame: { layout: Model3DLayout; atoms: readonly Model3dAtom[]; bonds: MoleculeObject["bonds"] } } &
  ({ atomId: string; hydrogen?: number; bondId?: undefined; aimed?: true } |
    { bondId: string; atomId?: undefined; hydrogen?: undefined; aimed?: undefined });

/** What a key would act on in a live model with an editor: an atom (`hydrogen`: one of the hydrogens the model adds to it), a bond, or a held press. */
export type LiveModel3dKeyTarget = { kind: "atom"; atomId: string; hydrogen?: true } | { kind: "bond"; bondId: string } | { kind: "held" };

/**
 * The label box an editor has open on an atom (Atom Label and Text tools): the name and charge it opened showing (`text`,
 * selected; empty on a plain carbon), where the atom is drawn, in page units, and the font of the drawing's labels. `serial`:
 * one for each opening.
 */
export interface LiveModel3dLabelBox { serial: number; atomId: string; text: string; at: LivePoint; font: AtomLabelEditorFont }

/** What the live model lets an editor (the 3D editing try-out, `edit/liveEdit.ts`) see and do. */
export interface LiveModel3dEditHost {
  molecule(): MoleculeObject;
  /** The newest record this model handed out, while it is not back in its molecule. */
  unsaved(): Model3dReadonly<Model3dRecordV1> | undefined;
  /** `molecule` holds that record, on the atoms and bonds of `molecule()`. */
  savedIn(molecule: MoleculeObject): boolean;
  /**
   * Undefined while the model opens, closes, is held, pulled or settles on the screen; `settling`: the shape on the screen
   * while it settles is given (what a press would take once it stops the settle), also while a new model first settles, for
   * a light that promises it and a press that records what it takes.
   */
  atRest(settling?: boolean): LiveModel3dAtRest | undefined;
  /** Ends a settle on the screen (and its ease) where it is, so that an edit starts from what is shown. */
  stopSettling(): void;
  /**
   * A model that can be edited is at rest, no engine works for it now, and none is about to (an opening of the model or
   * of its session, a settle, a landing still to come).
   */
  engineIdle(): boolean;
  /** What the pointer is on in the frame on the screen. */
  hit(pointer: LiveModel3dPointer): LiveModel3dHit | undefined;
  /** Page units per screen pixel. */
  px(): number;
  clock(): number;
  reducedMotion(): boolean;
  redraw(): void;
  status(message: string): void;
  /** Changes with every status line written by anyone; undefined where the owner does not count them. */
  statusSerial?(): number | undefined;
  /**
   * A record of `shape` on `molecule` at `place`, with this model's show, settings and extra keys; `look`: another model's
   * show and settings in their place (a molecule joined onto that one takes its look).
   */
  recordFor(molecule: MoleculeObject, shape: LiveShape, place: LivePlace, look?: { settings: Model3dSettings; show: Model3dShow }): Model3dRecordV1;
  /**
   * When `record` comes back in the molecule, the model eases in from `from` (its record order), then settles on if asked.
   * `zinc`: why a frame of the drawn atoms is not the zinc the edit kept; no frame of that settle may be.
   */
  land(landing: { record: Model3dRecordV1; from: Float64Array; settleOn: boolean; zinc?: (drawn: Float64Array) => string | undefined } | undefined): void;
  /** The press this editor holds turns the model instead, as one beside it does, from where it was pressed to `to`. */
  turn(from: LiveModel3dPointer, to: LiveModel3dPointer): void;
  /**
   * The first 3D shape of another molecule of the page, made as 3D Workshop makes one (`firstModel3dShape` with this model's
   * own embed and stereo check); `fresh` leaves a stored model aside. For a drop on a molecule with no model to join.
   */
  firstShape?(molecule: MoleculeObject, signal: AbortSignal, fresh: boolean): Promise<FirstModel3dShapeResult>;
  /** What the editor shows beyond the frame (its label box) changed: the owner draws again. */
  changed(): void;
  /** An editor that was asked to retire has nothing left to finish: the model hands over to the next tool's editor. */
  retired(): void;
}

/** Takes presses on atoms first, and may draw in place of the model. */
export interface LiveModel3dEditor {
  /**
   * Only the keys are this editor's (the Select arrow): a press, a drag, the box and the cursor are the model's own, as
   * without an editor. What is lit under the pointer is still its key target.
   */
  readonly keysOnly?: boolean;
  /** A press on what `hit` names, read in the frame on the screen before anything moved; false: not taken. */
  press(pointer: LiveModel3dPointer, hit: LiveModel3dHit): boolean;
  /** The drawn bond under the pointer in `frame` that this editor takes, before any atom there. */
  bondAt?(pointer: LiveModel3dPointer, frame: LiveModel3dHit["frame"]): string | undefined;
  /** The atom that stays the target here, before anything else under the pointer. */
  aimedAt?(pointer: LiveModel3dPointer): string | undefined;
  /** What a key would act on now; none: the key is not the model's. */
  keyTarget?(): LiveModel3dKeyTarget | undefined;
  /** A key's command for what `keyTarget` names; `repeat`: a held key's repeat. */
  command?(commandId: string, repeat?: boolean): void;
  /** The label box open on an atom, if any; the editor owns what is typed in it until it is taken or given up. */
  labelBox?(): LiveModel3dLabelBox | undefined;
  /** The box's text changed: something was typed. */
  labelDraft?(text: string): void;
  /** The box ends: `take` the typed name, or give it up. Nothing when no box is open. */
  finishLabel?(take: boolean): void;
  move(pointer: LiveModel3dPointer): void;
  /** `lost`: the pointer was lost or the window left, not let go: nothing is done. */
  release(lost: boolean): void;
  /** Esc: what the edit shows goes and nothing is stored. False when there was nothing. */
  cancel(): boolean;
  hover(pointer: LiveModel3dPointer | undefined): void;
  /** What to draw in place of the model, through which topology, and whether it moves on by itself. */
  frame(now: number): { layout: Model3DLayout; topology: LiveTopology; bonds: MoleculeObject["bonds"]; moving: boolean } | undefined;
  /** The marks on the frame about to be shown. */
  marks(frame: LiveModel3dHit["frame"]): LiveModel3dEditMarks | undefined;
  /** An edit's own picture stands in for the model, which would turn unseen behind it. */
  showing?(): boolean;
  /** A drop on another model is under way: the model stays drawn above the others (`LiveModel3dState.raised`). */
  raised?(): boolean;
  /** An edit runs, shows its picture or waits for its record: a box moved or resized now would end it, or be stored under it. */
  working?(): boolean;
  /** The model on the screen was moved, scaled, turned or shown another way, apart from an edit. */
  viewMoved?(): void;
  /**
   * The molecule changed; `landed`: into the record this editor stored; `own`: only into a record this model stored
   * itself (a show), with the same atoms, bonds and shape.
   */
  moleculeChanged(landed: boolean, own?: boolean): void;
  /**
   * Another tool was chosen. True when the editor has accepted work (a typed name, a click or key, running or waiting): it
   * lets go of what it has not accepted, takes nothing more, finishes that work and then calls `host.retired`. False: it
   * has none, and ends now (`dispose`).
   */
  retire?(): boolean;
  /** The tab's document may have changed (each sync and render of the window while an editor exists). */
  documentChanged(): void;
  dispose(): void;
}

/** What is shown, or was stored: plain values only; a view object is made afresh for each record. */
interface ModelState {
  shape: LiveShape;
  topology: LiveTopology;
  place: LivePlace;
  settings: Model3dSettings;
  show: Model3dShow;
  extra: Record<string, unknown>;
  /** What made the shape; undefined only for a stored record that named none. */
  engine?: Model3dEngine;
}

/** The pull, apart from the pointer: held by it, let go and settling in the engine, or neither. */
type PullState = "none" | "held" | "settling";

/** What part of a record an action changes: its label is kept in a shared record only when that part changed. */
type Aspect = "model" | "shape" | "place" | "show" | keyof Model3dSettings;

/** A finished action waiting for its record. */
interface Due { label: string; aspect: Aspect }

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
  /** Records handed out and not yet seen back in the molecule, oldest first. */
  private pending: Model3dReadonly<Model3dRecordV1>[] = [];
  /** The newest of this model's records seen in the molecule. */
  private lastSeen?: Model3dReadonly<Model3dRecordV1>;
  /** Finished actions whose record waits for the shape to come to rest, in the order they finished. */
  private due: Due[] = [];
  private pull: PullState = "none";
  /**
   * Pulls let go that the engine may still be answering, oldest first, and whether Esc put each back. Only the
   * newest can still be put back (the session's cancel reaches its newest gesture alone), and only while the
   * engine has not answered it: a put-back it reports ends the oldest pull it can belong to.
   */
  private letGo: { cancelled: boolean }[] = [];
  /** The engine put back the pull the pointer holds (it failed in the middle): its release leaves nothing to answer. */
  private heldPutBack = false;
  /** The session's count of ended pulls when its last state was read (`AtomPullState.endedPulls`). */
  private endedSeen = 0;
  /** A pull let go was answered since the session last left settling (with `endedPulls`, `letGo` empties as they end). */
  private letGoAnswered = false;
  /**
   * The newest shape that was at rest and what made it: what a record made at once (at `dispose`) holds while a
   * pull is unsettled, and the engine a pull put back to it keeps.
   */
  private rest?: { shape: LiveShape; engine?: Model3dEngine };
  /** The model shown is the committed record itself: draw that record. */
  private restIsCommitted = false;
  /** The opening is a renewal of an outdated record: its label says so. */
  private renewing = false;
  /** The opening under way brings a new shape (its record is the whole model), not only a show. */
  private opensFresh = false;
  /** Settings changed while a new shape is prepared or opens: the new model gets them, or the old one if it is given up. */
  private freshSettings: Partial<Model3dSettings> = {};
  /**
   * Where the model last stood alone (3D) in this view, in its own frame: alone it stands in its drawing's place
   * unless the user put it elsewhere, and Both and back do not lose that.
   */
  private aloneOffset?: { x: number; y: number };
  /** Where the model sat before an opening that only changes what it shows: a given-up opening goes back there. */
  private placeBeforeOpening?: LivePlace;
  /** The fold into the drawing gives up the opening it interrupted. */
  private abandoning = false;
  /** The fold into a new drawing of this model's view (Draw 3D View), whose record shows 2D already: nothing is due at its end. */
  private folding = false;
  private opening?: AbortController;
  private openingSignature?: string;
  private session?: AtomPullSession;
  /** The chemistry the session was opened for: one of another bond order or element is never taken up again. */
  private sessionSignature?: string;
  private unsubscribe?: () => void;
  private sessionOpening?: AbortController;
  /** The session runs the opening's optimization. */
  private optimizing = false;
  /** Under reduced motion, the opening waits for the optimization to end before it shows anything. */
  private waitingToShow = false;
  private morph?: Morph;
  private ease?: { from: Float64Array; start: number };
  private gesture?: Gesture;
  private lastPutBack?: string;
  private pullRefused?: string;
  /**
   * The shape and drawing pulling was refused for when it was tried (not a session that worked and then stopped): an
   * Undo or Redo back to that very shape keeps the refusal, and says nothing new.
   */
  private refusedFor?: { shape: LiveShape; drawing: string };
  private engineMissing = false;
  private hover?: LiveModel3dPointer;
  private selected = false;
  private frameCancel?: () => void;
  /** The frame on the screen and the atoms of the very record it was drawn from, set and cleared together. */
  private onScreen?: LiveModel3dHit["frame"];
  private lastPose?: LivePose;
  /** Where a moving slider is: only drawn, never reported by `settings()`, part of the model or a record. */
  private previewed: Partial<Model3dSettings> = {};
  private readonly pressedHydrogens = new PressedHydrogens();
  private disposed = false;
  private readonly lifetime = new AbortController();
  private reported = "";
  /** A record shown as stored that this session can't take up: it can go to 2D and back, and be renewed. */
  private displayOnly?: Model3dReadonly<Model3dRecordV1>;
  private preflightChecked?: { molecule: MoleculeObject; refusal: string | undefined };
  private editor?: LiveModel3dEditor;
  /** The editor of the tool chosen while the one above finishes what it accepted (`retire`); the last tool chosen counts. */
  private nextEditor?: { create?: (host: LiveModel3dEditHost) => LiveModel3dEditor; done?: () => void };
  /** The pointer holding a press the editor took. */
  private editHeld?: number;
  private landing?: { record: Model3dRecordV1; from: Float64Array; settleOn: boolean; zinc?: (drawn: Float64Array) => string | undefined };
  /** Asked of every frame of the settle a landing went on with, until it ends. */
  private settleZinc?: (drawn: Float64Array) => string | undefined;
  private landedNow = false;
  /** The session opening a landing asked to settle on: only that opening optimizes when it opens. */
  private settleWhenOpened?: AbortController;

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
      phase: this.phase, show, hidesDrawing: this.drawsModel() && show === "3d", held: this.gesture !== undefined || this.editHeld !== undefined,
      ...(this.editHeld !== undefined || this.editor?.raised?.() ? { raised: true as const } : {}),
      ...(this.pullRefused ? { pullRefused: bareReason(pullReasonWords(this.pullRefused, "refused")) } : {}),
      ...(!this.model && this.displayOnly ? { displayOnly: true as const } : {}),
      ...(this.renewing ? { renewing: true as const } : {})
    };
  }

  /** The box in page units while the model is drawn. */
  box(): LiveRect | undefined {
    if (!this.onScreen || !this.drawsModel()) return undefined;
    return reachableBox(liveModelBox(this.onScreen.layout.bounds, this.px()), this.options.reachable?.());
  }

  /** The model's size as a part of the drawing's (1 is 100 %), while it has one. */
  size(): number | undefined {
    const model = this.model;
    if (!model) return undefined;
    const full = drawingScale(this.molecule, model.shape.drawn);
    return full > 0 ? model.place.unitsPerAngstrom / full : undefined;
  }

  /**
   * The stored values for a settings window, without a slider's preview: a preview is never shown as stored. A setting
   * chosen while a new shape is made is shown at once, so that the state answering it already holds it.
   */
  settings(): Model3dSettings | undefined {
    const settings = this.model ? this.model.settings : this.displayOnly?.settings;
    if (settings && Object.keys(this.freshSettings).length === 0) return { ...settings };
    if (!settings && this.phase !== "preparing") return undefined;
    // As the panel shows a molecule without a live model: its record's settings, else the defaults.
    const read = settings ? undefined : readModel3d(this.molecule);
    const base = settings ?? (read?.status === "current" || read?.status === "outdated" ? read.model.settings : defaultModel3dSettings);
    return { ...base, ...this.freshSettings };
  }

  /**
   * A slider that is still moving: its value is only shown, until `setSetting` stores one. `from` is the stored value
   * the slider moved from: a preview that an Undo overtook names an older one, and is never drawn or stored.
   */
  preview(key: "depthFade" | "perspective", value: number, from?: number): void {
    if (this.disposed || !this.model || (from !== undefined && this.settings()?.[key] !== from)) return;
    this.previewed = { ...this.previewed, [key]: value };
    // A preview moves what is drawn (perspective) as a stored setting does.
    this.editor?.viewMoved?.();
    this.requestDraw();
  }

  /** The settings window is closing and can no longer let its slider go: what is shown is stored. */
  storePreview(): void {
    for (const [key, value] of Object.entries(this.previewed)) this.setSetting(key as "depthFade" | "perspective", value as number);
  }

  /** A settings window that starts afresh (new or reloaded) holds no slider: a preview it left behind goes. */
  dropPreview(): void {
    if (this.disposed || Object.keys(this.previewed).length === 0) return;
    this.previewed = {};
    this.requestDraw();
  }

  /** Sets the model's size about its own middle, leaving the drawing's size alone. */
  setSize(size: number): void {
    const model = this.model;
    if (this.disposed || !model || !this.onScreen || !Number.isFinite(size)) return;
    const full = drawingScale(this.molecule, model.shape.drawn);
    if (!(full > 0)) return;
    const target = Math.min(LIVE_LARGEST, Math.max(LIVE_SMALLEST, size));
    if (target === this.size()) return;
    const center = this.center();
    const resize = { units: model.place.unitsPerAngstrom, center, bounds: { ...this.onScreen.layout.bounds } };
    model.place = this.resizedPlace(placeOf(model.place), resize, full * target, center);
    this.editor?.viewMoved?.();
    this.restIsCommitted = false;
    if (this.committed && !this.opensFresh) {
      this.due.push({ label: "Resize 3D model", aspect: "place" });
      this.handOut();
    }
    this.requestDraw();
  }

  // ── The document ─────────────────────────────────────────────────────────

  /** The molecule as it is now (after an edit, undo or redo). Never produces a record. */
  update(molecule: MoleculeObject): void {
    if (this.disposed || molecule === this.molecule) return;
    // For an editor: only this model's own record came back, on the same atoms and bonds.
    const own = this.editor !== undefined && this.cameBack(molecule, this.pending);
    const before = this.molecule;
    this.molecule = molecule;
    // A new shape has no record yet to carry it with the drawing: it is moved, turned and scaled here.
    if (this.model && this.opensFresh) this.rebase(this.model, before, molecule);
    const read = readModel3d(molecule);
    const shape = this.model?.shape;
    if (read.status === "current") {
      this.readBack(read.model);
    } else if (read.status === "none" && this.pending.length > 0 && !this.lastSeen && this.committed &&
        model3dGraphSignature(molecule) === this.committed.record.graphSignature) {
      // The first record is still on its way to the molecule: an edit stored before it changes nothing here.
    } else if (this.committed || this.displayOnly || !this.openingSignature || model3dGraphSignature(molecule) !== this.openingSignature) {
      // The record went (undo of the opening) or no longer describes the drawing: the model goes with it, at once.
      this.toDrawing(read.status === "none" ? "the 3D model was taken away" : "the drawing changed");
    }
    const landed = this.landedNow;
    this.landedNow = false;
    this.editor?.moleculeChanged(landed, own && this.model?.shape === shape);
    this.requestDraw();
    this.report();
  }

  /** `molecule` holds one of `records`, on the same atoms and bonds as the molecule here. */
  private cameBack(molecule: MoleculeObject, records: readonly Model3dReadonly<Model3dRecordV1>[]): boolean {
    const read = readModel3d(molecule);
    return read.status === "current" && records.some(entry => sameRecord(entry, read.model)) &&
      JSON.stringify([this.molecule.atoms, this.molecule.bonds]) === JSON.stringify([molecule.atoms, molecule.bonds]);
  }

  /** The tab's document may have changed: an editor drops what belonged to the document before. */
  documentChanged(): void {
    if (!this.disposed) this.editor?.documentChanged();
  }

  /**
   * The 3D editing try-out: `create` makes the editor while a drawing tool edits the model; undefined ends it. A new `create`
   * with an editor that has accepted work (a typed name, a click) lets that finish first, then takes its place.
   */
  setEditor(create: ((host: LiveModel3dEditHost) => LiveModel3dEditor) | undefined): void {
    if (this.disposed || (!create && !this.editor)) return;
    this.nextEditor = undefined;
    if (create && this.editor?.retire?.()) {
      this.nextEditor = { create };
      return;
    }
    if (this.editor) {
      this.editor.dispose();
      this.editor = undefined;
      if (this.editHeld !== undefined && this.hold.holder === this) this.hold.holder = undefined;
      this.editHeld = undefined;
    }
    if (create) {
      this.editor = create(this.editHost());
      // A pointer already resting here lights an atom: a key acts on that one.
      this.editor.hover(this.hover);
    }
    this.requestDraw();
    this.report();
  }

  /**
   * A tool that edits no model was chosen: what the editor has accepted is finished and stored as any edit is, then the editor
   * ends and `done` is called. False, with nothing called: it has none, and nothing waits.
   */
  finishEdits(done: () => void): boolean {
    if (this.disposed || !this.editor?.retire?.()) return false;
    this.nextEditor = { done };
    return true;
  }

  /** An edit of the editor runs, shows its picture or waits for its record. */
  editing(): boolean {
    return !this.disposed && this.editor?.working?.() === true;
  }

  private editHost(): LiveModel3dEditHost {
    return {
      molecule: () => this.molecule,
      unsaved: () => this.pending.at(-1),
      savedIn: molecule => this.cameBack(molecule, this.pending.slice(-1)),
      atRest: settling => this.atRest(settling),
      stopSettling: () => {
        // A settle asked of a session still opening ends here too: it would start under the press or the edit.
        this.settleWhenOpened = undefined;
        if (this.phase !== "rest") return;
        if (this.ease) {
          this.ease = undefined;
          this.requestDraw();
        }
        if (!this.optimizing) return;
        this.optimizing = false;
        this.session?.cancel();
      },
      // Only a model that can be edited counts (at rest, with a model: not after a failed opening, nor a display-only
      // record), and a session still opening is an engine at work.
      engineIdle: () => !this.disposed && this.phase === "rest" && this.model !== undefined && !this.morph && !this.ease &&
        !this.landing && !this.sessionOpening && !this.settleWhenOpened && this.shapeAtRest(),
      hit: pointer => this.hitAt(pointer),
      px: () => this.px(),
      clock: () => this.clock(),
      reducedMotion: () => this.options.reducedMotion?.() ?? false,
      redraw: () => this.requestDraw(),
      status: message => this.sayStatus(message),
      statusSerial: () => this.owner.statusSerial?.(),
      recordFor: (molecule, shape, place, look) => buildModel3dRecordFromSession({
        molecule, session: { standInAtoms: [], standInHydrogens: shape.hiddenHydrogens }, state: shape,
        view: model3dDrawingView(placeOf(place)), show: look?.show ?? this.model!.show, settings: look?.settings ?? this.model!.settings,
        extra: this.model!.extra,
        engine: MODEL3D_ENGINE
      }),
      land: landing => { this.landing = landing; },
      firstShape: (molecule, signal, fresh) => this.firstShapeOf(molecule, signal, fresh),
      changed: () => this.owner.changed?.(),
      // Not inside the editor's own call: it may still be using itself.
      retired: () => queueMicrotask(() => {
        const next = this.nextEditor;
        if (!next || this.disposed) return;
        this.setEditor(next.create);
        next.done?.();
      }),
      turn: (from, to) => {
        if (this.editHeld !== undefined) this.release(this.editHeld, true);
        // About the model's own middle, whatever lies under the pointer.
        if (this.phase !== "rest" || !this.model || !this.onScreen) return;
        this.take(from, "space");
        this.move(to);
      }
    };
  }

  private atRest(settling = false): LiveModel3dAtRest | undefined {
    const model = this.model;
    // A new model's first settle (phase "settling") counts too, when asked with `settling`: the shape on the screen is what a press takes.
    const there = this.phase === "rest" || (settling && this.phase === "settling");
    if (this.disposed || !there || !model || this.morph || this.gesture || this.pull !== "none" || (this.optimizing && !settling)) return undefined;
    const settings = this.shownSettings(model);
    const show = this.shownMode();
    const record = liveFrameRecord(this.molecule, model.topology, { ...placeOf(model.place), coords: recordCoords(model.shape, model.topology) },
      settings, show);
    const paper = this.paper ?? WHITE;
    const layout = layoutLiveRecord(this.molecule, record, paper);
    return layout && {
      molecule: this.molecule, shape: model.shape, topology: model.topology, place: placeOf(model.place), settings, show,
      center: this.center(), paper, record, layout
    };
  }

  /**
   * The first 3D shape of a molecule of the page, made as this model's own is (`firstModel3dShape` with its embed and stereo
   * check); `fresh` leaves a stored model aside. For the 3D editing try-out's drops on a molecule with no model to join.
   */
  async firstShapeOf(molecule: MoleculeObject, signal: AbortSignal, fresh: boolean): Promise<FirstModel3dShapeResult> {
    try {
      const checkStereo = await untilAborted(this.stereoCheck(molecule), signal);
      return await this.firstShape({ molecule, checkStereo, signal, fresh, ...(this.options.embed ? { embed: this.options.embed } : {}) });
    } catch (error) {
      return { status: "unavailable", reason: messageOf(error) };
    }
  }

  /** Draws what is waiting for the next frame now: the window moved the drawing and takes its move preview off. */
  drawNow(): void {
    if (this.disposed || !this.frameCancel) return;
    this.frameCancel();
    this.frameCancel = undefined;
    if (this.draw()) this.requestDraw();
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

  /**
   * 2D, 3D or Both. From 2D the model opens out of the drawing; to 2D it folds back into it. In Both it stands
   * beside the drawing, and back in 3D in the drawing's place.
   */
  setShow(show: Model3dShow): void {
    if (this.disposed) return;
    if (!this.model && this.displayOnly && (this.phase === "2d" || this.phase === "rest")) {
      this.showStored(show);
    } else {
      switch (this.phase) {
        case "2d":
          if (show !== "2d") this.open(show, false);
          break;
        case "preparing":
          if (show === "2d") {
            this.abandonOpening();
            // A renewal of a record shown as stored, given up: that record goes to 2D as asked.
            if (!this.model && this.displayOnly) this.showStored("2d");
          } else {
            this.target = show;
          }
          break;
        case "opening":
        case "settling":
          if (show === "2d") this.close(true);
          else this.retarget(show);
          break;
        case "closing":
          if (show !== "2d") this.reopen(show);
          break;
        case "rest":
          if (show === "2d") this.close(false);
          else if (this.model && show !== this.model.show) this.changeShow(show);
          break;
      }
    }
    this.requestDraw();
    this.report();
  }

  /**
   * A fresh shape for a record that is outdated or can't be used, keeping its settings, show and extra keys. A
   * record that showed only the drawing gets its new shape without being shown.
   */
  renew(): void {
    if (this.disposed || this.pull !== "none" || this.due.length > 0) return;
    if (this.phase !== "2d" && !(this.displayOnly && !this.model && this.phase === "rest")) return;
    const read = readModel3d(this.molecule);
    // This model's newest record, which may still be on its way to the molecule, else the stored one.
    const stored = this.committed?.record ?? (read.status === "outdated" || read.status === "current" ? read.model : undefined);
    const show = stored?.show ?? "both";
    this.renewing = true;
    this.open(show, true);
    this.requestDraw();
    this.report();
  }

  /** `from`: the stored value a slider started from. Ignored while another is stored (an Undo overtook the slider). */
  setSetting<K extends keyof Model3dSettings>(key: K, value: Model3dSettings[K], from?: Model3dSettings[K]): void {
    if (this.disposed) return;
    if (key in this.previewed) {
      delete this.previewed[key];
      this.requestDraw();
    }
    if (from !== undefined && this.settings()?.[key] !== from) return;
    if (this.phase === "preparing") {
      // No new model yet: it gets the setting when it is made, in its record.
      this.freshSettings = { ...this.freshSettings, [key]: value };
      return;
    }
    if (!this.model || (this.model.settings[key] ?? MISSING_SETTING[key]) === value) return;
    this.model.settings = { ...this.model.settings, [key]: value };
    this.editor?.viewMoved?.();
    this.restIsCommitted = false;
    if (this.opensFresh) this.freshSettings = { ...this.freshSettings, [key]: value };
    // A new shape's opening hands out the whole model; anything else is its own step.
    if (this.committed && !this.opensFresh) {
      this.due.push({ label: settingLabel(key), aspect: key });
      this.handOut();
    }
    this.requestDraw();
  }

  /** The window did not store the record just handed out: show what the molecule holds again. Says nothing. */
  refused(): void {
    if (this.disposed) return;
    this.backToStored();
    this.requestDraw();
    this.report();
  }

  /** What the molecule holds is shown again, and nothing is due: the page and Draw 3D View never disagree. */
  private backToStored(): void {
    this.pending = [];
    this.due = [];
    const read = readModel3d(this.molecule);
    if (read.status === "current") this.adopt(read.model);
    else this.toDrawing("the change was refused");
  }

  /** The record the model would have if it showed only itself, for the page's rules about stored models. */
  standInRecord(): Model3dRecordV1 | undefined {
    if (!this.model) return undefined;
    try {
      return this.recordOf({ ...this.snapshot(), show: "3d" });
    } catch {
      return undefined;
    }
  }

  /**
   * Not at rest: being made or shown, folding, optimizing, or a pull held or settling. A turn, move or resize under
   * way is not counted: `finish` ends it at once.
   */
  unsettled(): boolean {
    return !this.disposed && (this.phase !== "2d" && this.phase !== "rest" || !this.shapeAtRest());
  }

  /**
   * For a reader of the record (Draw 3D View), on a model at rest: a held press is let go, which stores what it did.
   * False when it could not be stored: the model went back to its stored view (`backToStored`) and is a new one.
   */
  finish(): boolean {
    const shown = this.model;
    if (this.gesture) this.release(this.gesture.pointerId);
    return this.model === shown;
  }

  /**
   * The molecule's record shows 2D now because a new drawing was made from this model's view (Draw 3D View). The model,
   * as it stood a moment ago in `shown`, folds into the new drawing as "2D" folds it, and hands out no record.
   */
  foldFrom(shown: Model3dShow): void {
    const model = this.model;
    if (this.disposed || shown === "2d" || this.phase !== "2d" || !model || !this.committed) return;
    model.show = shown;
    if (shown === "3d") this.aloneOffset = { ...model.place.offset };
    else this.rememberBeside(model);
    this.folding = true;
    this.target = "2d";
    this.startMorph("close", model);
    this.report();
  }

  // ── The pointer ──────────────────────────────────────────────────────────

  /** What of the model is under the pointer, or undefined where it is not. */
  hitTest(pointer: LiveModel3dPointer): LiveModel3dPart | undefined {
    if (this.disposed || !this.onScreen || !this.lastPose || !this.model) return undefined;
    if (this.phase !== "rest" && this.phase !== "settling" && this.phase !== "opening") return undefined;
    const px = this.px();
    const box = this.box();
    if (!box) return undefined;
    const atRest = this.phase !== "opening";
    const part = liveBoxPartAt(box, pointer, px, atRest && this.selected, this.options.reachable?.());
    // Asked before the box: the bond a click took, and the atom a key took, stay the target where the shape has since
    // drawn back from them.
    if (!pointer.altKey && (!part || part === "inside") && (this.aimedUnder(pointer) !== undefined || this.bondUnder(pointer))) return "atom";
    if (!part) return undefined;
    if (pointer.altKey) return "space";
    if (part !== "inside") return part;
    return this.atomAt(pointer) !== undefined ? "atom" : "space";
  }

  /** The 3D editing try-out: what a key would act on here; none while the model is held by its own gesture. */
  editTarget(): LiveModel3dKeyTarget | undefined {
    if (this.disposed || !this.editor) return undefined;
    // The model's own turn, move, resize or pull: what is under the pointer is moving, so a key reaches no part through the
    // place it had, and none goes on to the page's selection (a Delete would take the drawing).
    return this.gesture ? { kind: "held" } : this.editor.keyTarget?.();
  }

  /**
   * The 3D editing try-out: the pointer is on this model's box, an editor is on, and nothing of the model is lit for a key
   * (`editTarget`): a Delete there takes nothing, neither a part nor the whole object.
   */
  editSpace(): boolean {
    if (this.disposed || !this.editor || this.gesture || !this.hover) return false;
    return this.hitTest(this.hover) !== undefined;
  }

  /** The label box open on an atom of this model, if any. */
  labelBox(): LiveModel3dLabelBox | undefined {
    return this.disposed ? undefined : this.editor?.labelBox?.();
  }

  /** Something was typed in the box. */
  labelDraft(text: string): void {
    if (!this.disposed) this.editor?.labelDraft?.(text);
  }

  /** The box ends: its typed name is taken (an edit that waits its turn), or given up. */
  finishLabelBox(take: boolean): void {
    if (this.disposed) return;
    this.editor?.finishLabel?.(take);
    this.requestDraw();
    this.report();
  }

  /** A key's command for what `editTarget` names; `repeat`: a held key's repeat. */
  editCommand(commandId: string, repeat = false): void {
    if (this.disposed) return;
    this.editor?.command?.(commandId, repeat);
    this.requestDraw();
    this.report();
  }

  /** The pointer over the page, or undefined when it left: the atom a press would take lights up. */
  hoverAt(pointer: LiveModel3dPointer | undefined): void {
    if (this.disposed) return;
    const before = this.hover;
    this.hover = pointer && pointer.pointerType !== "touch" ? pointer : undefined;
    this.editor?.hover(this.hover);
    if (before || this.hover) this.requestDraw();
  }

  /**
   * The page's own pointer, kept by the window where no pointer of this model is known (an Undo, a model just gone live): it
   * lights what is under it as a move would.
   */
  restAt(pointer: LiveModel3dPointer): void {
    if (!this.disposed && !this.hover) this.hoverAt(pointer);
  }

  /** The cursor for the pointer here, or undefined off the model. */
  cursorAt(pointer?: LiveModel3dPointer): LiveModel3dCursor | undefined {
    if (this.editHeld !== undefined) return "grabbing";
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
    if (this.editHeld !== undefined) {
      if (this.editHeld !== pointer.pointerId) return "ignored";
      this.release(pointer.pointerId, true);
    }
    if (this.gesture) {
      // A pointer can't press twice without a release: one that does lost its release somewhere.
      if (this.gesture.pointerId !== pointer.pointerId) return "ignored";
      this.release(pointer.pointerId);
    }
    if ((pointer.button ?? 0) !== 0) return undefined;
    // Read the press in the frame on the screen, even when a different picture is waiting.
    if (this.editor && !this.onScreen) this.drawNow();
    const part = this.hitTest(pointer);
    if (!part) return undefined;
    const opening = this.phase === "opening" || this.phase === "settling";
    // An editor takes the atom drawn under the pointer, even in the opening's last frame, by name before anything moves.
    const hit = this.takesPresses() && (part === "atom" || (opening && part === "space" && !pointer.altKey)) ? this.hitAt(pointer) : undefined;
    // A press during the opening ends it, with the shape Avogadro has reached, and takes hold.
    if (opening) this.endOpening();
    if (this.phase !== "rest" || !this.model || !this.onScreen) return undefined;
    if (hit && this.editor?.press(pointer, hit)) {
      this.editHeld = pointer.pointerId;
      this.hold.holder = this;
      this.requestDraw();
      this.report();
      return "held";
    }
    return this.take(pointer, part);
  }

  /** The model's own press on `part`: a pull, a turn, a move or a resize. */
  private take(pointer: LiveModel3dPointer, part: LiveModel3dPart): "held" {
    const base = {
      pointerId: pointer.pointerId, pointerType: pointer.pointerType, press: { x: pointer.x, y: pointer.y },
      latest: { x: pointer.x, y: pointer.y }, moved: false, cancelled: false
    };
    const start = placeOf(this.model!.place);
    const atom = part === "atom" && !this.noPull() ? this.atomAt(pointer) : undefined;
    if (atom !== undefined) {
      this.startPull(base, atom);
    } else if (part === "space" || part === "atom") {
      this.gesture = { ...base, kind: "turn", start, last: base.press, center: this.center(), radius: this.turnRadius() };
    } else if (part === "outline") {
      this.gesture = { ...base, kind: "move", start, box: liveModelBox(this.onScreen!.layout.bounds, this.px()) };
    } else {
      const full = drawingScale(this.molecule, this.model!.shape.drawn);
      this.gesture = {
        ...base, kind: "resize", start, least: full * LIVE_SMALLEST, most: full * LIVE_LARGEST,
        resize: { corner: part, units: start.unitsPerAngstrom, center: this.center(), bounds: { ...this.onScreen!.layout.bounds } }
      };
    }
    this.hold.holder = this;
    this.requestDraw();
    this.report();
    return "held";
  }

  /** A move of the holding pointer; false for any other. */
  move(pointer: LiveModel3dPointer): boolean {
    if (!this.disposed && this.editHeld !== undefined && this.editHeld === pointer.pointerId) {
      // The page sends no hover while a press is held: the lit atom and the arrow after the release follow this.
      this.hover = pointer.pointerType !== "touch" ? pointer : undefined;
      this.editor?.hover(this.hover);
      this.editor?.move(pointer);
      this.requestDraw();
      return true;
    }
    const gesture = this.gesture;
    if (this.disposed || !gesture || gesture.pointerId !== pointer.pointerId) return false;
    gesture.latest = { x: pointer.x, y: pointer.y };
    if (gesture.cancelled || !this.model) return true;
    const by = { x: pointer.x - gesture.press.x, y: pointer.y - gesture.press.y };
    if (!gesture.moved && Math.hypot(by.x, by.y) < DRAG_SLOP_PX * this.px()) return true;
    // Behind an edit's picture a turn would go unseen: a drag that would begin one does nothing.
    // A move or resize of the box does the same while any edit works: stored, it would end the edit.
    if (!gesture.moved && (gesture.kind === "turn" ? this.editor?.showing?.() : gesture.kind !== "pull" && this.editor?.working?.())) {
      gesture.moved = gesture.cancelled = true;
      return true;
    }
    gesture.moved = true;
    this.editor?.viewMoved?.();
    const model = this.model;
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
        model.place = this.resizedPlace(gesture.start, gesture.resize, units, center);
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

  /**
   * The holding pointer's release, cancel or lost capture: what it did is kept. False for any other pointer. `lost`:
   * not let go (a cancel, a lost capture): a press the editor holds does nothing. `at`: where a press the editor holds
   * was let go, its last move (the Select tool's gestures end where their last move was).
   */
  release(pointerId: number, lost = false, at?: LiveModel3dPointer): boolean {
    if (!this.disposed && this.editHeld !== undefined && this.editHeld === pointerId) {
      if (at && !lost) this.move(at);
      // The editor may have handed the press back as a turn on that last move: the turn ends here.
      if (this.editHeld === undefined) return this.release(pointerId, lost, at);
      this.editHeld = undefined;
      if (this.hold.holder === this) this.hold.holder = undefined;
      this.editor?.release(lost);
      this.requestDraw();
      this.report();
      return true;
    }
    const gesture = this.gesture;
    if (this.disposed || !gesture || gesture.pointerId !== pointerId) return false;
    this.gesture = undefined;
    if (this.hold.holder === this) this.hold.holder = undefined;
    if (this.editor) {
      // The pointer is where it was let go, not where the gesture began: a key acts on what is there now, or on nothing.
      this.hover = at && !lost && at.pointerType !== "touch" ? at : undefined;
      this.editor.hover(this.hover);
      this.drawNow();
    }
    if (gesture.kind === "pull") {
      if (!gesture.cancelled && gesture.grabbed && this.session) {
        this.session.release();
        if (gesture.moved) this.due.push({ label: "Pull atom in 3D", aspect: "shape" });
      }
      this.noteLetGo(gesture);
      this.pull = this.sessionBusy() ? "settling" : "none";
    } else if (!gesture.cancelled && gesture.moved) {
      this.due.push({ label: { turn: "Turn 3D model", move: "Move 3D model", resize: "Resize 3D model" }[gesture.kind], aspect: "place" });
    }
    if (!gesture.moved && !gesture.cancelled) this.owner.clicked?.();
    this.handOut();
    this.requestDraw();
    this.report();
    return true;
  }

  /**
   * Esc: puts back what the press is doing (a pull, its settle, a turn, a move, a resize). False when there is none:
   * a put-back the engine is still taking up again has nothing left to put back. Esc reaches the newest pull only:
   * after Esc on a second pull, the first one's settle is no longer Esc's and finishes as the engine answers it.
   */
  escape(): boolean {
    if (this.disposed) return false;
    if (this.editor?.cancel()) {
      this.requestDraw();
      return true;
    }
    const gesture = this.gesture;
    if (gesture && !gesture.cancelled) {
      gesture.cancelled = true;
      if (gesture.kind === "pull") {
        if (gesture.grabbed) this.session?.cancel();
      } else if (this.model) {
        this.model.place = gesture.start;
      }
      if (gesture.kind === "resize") this.sayStatus("");
      this.restIsCommitted = this.matchesCommitted() && this.shapeAtRest();
      this.requestDraw();
      return true;
    }
    const newest = this.letGo.at(-1);
    if (this.pull === "settling" && newest && !newest.cancelled && this.session) {
      newest.cancelled = true;
      this.session.cancel();
      this.requestDraw();
      return true;
    }
    return false;
  }

  /** The window lost focus: a press the editor holds is given up. */
  blurred(): void {
    if (this.editHeld !== undefined) this.release(this.editHeld, true);
  }

  /** A double click: on a handle, back to exactly the drawing's size, with the opposite corner where it was. */
  doubleClick(pointer: LiveModel3dPointer): boolean {
    if (this.disposed || this.gesture || this.phase !== "rest" || !this.model || !this.onScreen) return false;
    const part = this.hitTest(pointer);
    if (!part || !LIVE_CORNERS.includes(part as LiveCorner)) return false;
    // The same as a drag of the corner: while an edit works, nothing is resized.
    if (this.editor?.working?.()) return true;
    const model = this.model;
    const full = drawingScale(this.molecule, model.shape.drawn);
    if (!(full > 0) || full === model.place.unitsPerAngstrom) return true;
    const start = { corner: part as LiveCorner, units: model.place.unitsPerAngstrom, center: this.center(), bounds: { ...this.onScreen.layout.bounds } };
    const center = centerKeeping(start, full, oppositeCorner(part as LiveCorner), this.px());
    model.place = this.resizedPlace(placeOf(model.place), start, full, center);
    this.editor?.viewMoved?.();
    this.restIsCommitted = false;
    this.sayStatus("3D model: 100 % of the drawing's size");
    this.due.push({ label: "Resize 3D model", aspect: "place" });
    this.handOut();
    this.requestDraw();
    return true;
  }

  /** A new shape not finished yet: ended now, it leaves no record. Not one folding back because the user chose 2D. */
  unfinished(): boolean {
    return !this.disposed && this.opensFresh && this.phase !== "closing";
  }

  /**
   * Ends everything: no frame, session, wait or listener of this model is left. What finished and is still due
   * is handed out first, with the last shape at rest: a pull whose settle had not come back is said to be lost.
   */
  dispose(): void {
    if (this.disposed) return;
    this.storeAtEnd();
    this.editor?.dispose();
    this.editor = undefined;
    this.nextEditor = undefined;
    this.disposed = true;
    this.previewed = {};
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
    this.due.length = 0;
    this.pending = [];
    this.pull = "none";
    this.letGo = [];
    this.letGoAnswered = false;
    this.surface.clear();
  }

  // ── Opening and closing ──────────────────────────────────────────────────

  private open(show: Model3dShow, fresh: boolean): void {
    const read = readModel3d(this.molecule);
    this.target = show;
    const model = this.model;
    // The model is known (stored, or still on its way there): it opens out of the drawing as it was.
    const known = !fresh && model !== undefined && (this.due.length > 0 || this.pull !== "none" || this.pending.length > 0 ||
      (this.committed !== undefined && read.status === "current" && sameRecord(read.model, this.committed.record)));
    if (known) {
      this.opensFresh = false;
      this.placeBeforeOpening = placeOf(model.place);
      this.placeFor(model, model.show, show);
      this.startMorph("open", model);
      return;
    }
    void this.prepare(show, fresh, read);
  }

  private async prepare(show: Model3dShow, fresh: boolean, read: ReturnType<typeof readModel3d>): Promise<void> {
    const abort = new AbortController();
    this.opening = abort;
    this.phase = "preparing";
    this.target = show;
    this.opensFresh = true;
    this.placeBeforeOpening = undefined;
    // A new shape is judged anew.
    this.pullRefused = this.refusedFor = undefined;
    const molecule = this.molecule;
    const meant = moleculeBeforeTilt(molecule);
    this.openingSignature = model3dGraphSignature(molecule);
    // A fresh shape for an outdated or unusable record keeps that record's choices.
    // This model's newest record first: the molecule may not hold it yet.
    const old = this.committed?.record ?? (read.status === "current" || read.status === "outdated" ? read.model : undefined);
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
        this.sayStatus(withReason("No 3D model: ", first.reason));
        this.openingFailed();
        this.requestDraw();
        this.report();
        return;
      }
      const shape = first.shape;
      if (shape.storedNotUsed && shape.source === "embedded" && read.status !== "none") {
        this.sayStatus(withReason("A new 3D shape was made: ", shape.storedNotUsed));
      }
      const opening = await live(ownedOpening(this.openPull({
        ...this.options.pullOptions, molecule: meant, coords: shape.coords, checkStereo, signal,
        scheduleFrame: this.scheduleFrame, ...(shape.givenHydrogens ? { givenHydrogens: shape.givenHydrogens } : {})
      }), signal));
      const place = placeOf(shape.view);
      let liveShape: LiveShape;
      if (opening.status === "ready") {
        this.attachSession(opening.session, molecule);
        liveShape = shapeOfSession(opening.session, opening.session.state);
      } else {
        // RDKit's first shape alone is no model of zinc: a new one the engine did not take is not recorded.
        if (shape.source === "embedded" && hasZinc(meant)) throw new Error(opening.reason);
        this.refusePull(opening.reason);
        // Without the engine the record still holds the hydrogens, so that a later opening with one can pull it.
        const own = shape.givenHydrogens ? { placement: shape.givenHydrogens, hidden: [] }
          : await live(this.ownHydrogens(meant, shape.coords, signal));
        liveShape = {
          drawn: shape.coords, hydrogens: own?.placement.coords ?? new Float64Array(),
          hydrogenParents: own?.placement.parents ?? [], hiddenHydrogens: own?.hidden ?? []
        };
      }
      // Read after the last wait: a setting chosen during any of them is the user's newest choice.
      const base = this.committed ? kept : shape.stored ?? kept;
      const settings = { ...(base?.settings ?? defaultModel3dSettings), ...this.freshSettings };
      const extra = base?.extra ?? {};
      const engine = shape.engine ?? (shape.source === "embedded" ? EMBED_ENGINE : undefined);
      this.model = {
        shape: liveShape, topology: liveTopology(molecule, liveShape, place), place, settings, show: "2d", extra,
        ...(engine ? { engine } : {})
      };
      if (opening.status !== "ready" && this.pullRefused !== undefined && refusalLastsForShape(opening.code, opening.reason)) {
        this.refusedFor = { shape: liveShape, drawing: drawingKey(molecule) };
      }
      this.displayOnly = undefined;
      this.previewed = {};
      // The shape was placed on the drawing as it was when this began; it may have been turned, scaled or moved since.
      if (this.molecule !== molecule) this.rebase(this.model, molecule, this.molecule);
      this.rest = { shape: liveShape, ...(engine ? { engine } : {}) };
      this.restIsCommitted = false;
      this.opening = undefined;
      // A stored 3D record taken up again stands alone where it was stored.
      if (shape.stored && old?.show === "3d") this.aloneOffset ??= { ...place.offset };
      if (this.target !== "2d") this.placeFor(this.model, "2d", this.target);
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
      this.sayStatus(withReason("No 3D model: ", messageOf(error)));
      this.openingFailed();
    }
    this.requestDraw();
    this.report();
  }

  /** The new shape could not be made: what was there before stays, with the settings changed meanwhile. */
  private openingFailed(): void {
    this.opening = undefined;
    this.openingSignature = undefined;
    this.renewing = false;
    this.opensFresh = false;
    this.phase = !this.model && this.displayOnly && this.displayOnly.show !== "2d" ? "rest" : "2d";
    this.keepFreshSettings();
  }

  /** Settings changed during a new shape that is not kept go to the model there is, each its own step. */
  private keepFreshSettings(): void {
    const settings = this.freshSettings;
    this.freshSettings = {};
    for (const [key, value] of Object.entries(settings) as [keyof Model3dSettings, never][]) this.setSetting(key, value);
  }

  /** A half-made new shape never stays to be opened or stored later: the stored model is shown again. */
  private revertToCommitted(): void {
    this.closeSession();
    this.model = this.committed ? cloneModel(this.committed.model) : undefined;
    this.rest = this.restOf(this.model);
    this.restIsCommitted = this.model !== undefined;
  }

  /** RDKit's hydrogens on a shape the engine never took, as the engine would have them; undefined where they can't be placed. */
  private async ownHydrogens(
    molecule: MoleculeObject, coords: Float64Array, signal: AbortSignal
  ): Promise<{ placement: HydrogenPlacement; hidden: number[] } | undefined> {
    try {
      const standIn = atomPullStandIns(moleculeBeforeTilt(molecule), serializeEngine3dMolfile(molecule, []));
      const place = this.options.pullOptions?.placeHydrogens ?? workerHydrogens;
      const outcome = await place(standIn.molfile, coords.slice(), signal);
      if (outcome.status !== "placed") return undefined;
      assertDrawnHydrogenCounts(molecule, outcome.placement, standIn.atoms);
      const drawnCount = molecule.atoms.length;
      return {
        placement: outcome.placement,
        hidden: outcome.placement.parents.flatMap((parent, h) => standIn.atoms.includes(parent) ? [drawnCount + h] : [])
      };
    } catch {
      return undefined;
    }
  }

  private startMorph(direction: Morph["direction"], model: ModelState, ms?: number): void {
    const instant = this.options.reducedMotion?.() ?? false;
    const full = drawingScale(this.molecule, model.shape.drawn);
    const flat = flatPose(this.molecule, model.topology, model.place.rotation, full > 0 ? full : model.place.unitsPerAngstrom);
    const current = this.lastPose && this.drawsModel() ? this.lastPose : undefined;
    this.ease = undefined;
    if (direction === "open") {
      this.morph = { direction, duration: instant ? 0 : ms ?? LIVE_OPEN_MS, from: current ?? flat, to: () => this.poseOf(this.model!) };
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

  /** The opening's step: the model as Avogadro left it, shown as asked; its record is due. */
  private finishOpening(): void {
    const model = this.model;
    this.phase = this.target === "2d" ? "2d" : "rest";
    this.waitingToShow = false;
    this.optimizing = false;
    this.openingSignature = undefined;
    const label = this.renewing ? "Update 3D model" : showLabel(this.target);
    const aspect: Aspect = this.opensFresh ? "model" : "show";
    this.renewing = false;
    this.opensFresh = false;
    this.freshSettings = {};
    this.placeBeforeOpening = undefined;
    if (this.phase === "2d") {
      this.surface.clear();
      this.onScreen = undefined;
      this.lastPose = undefined;
    }
    if (!model) return;
    model.show = this.target;
    this.restIsCommitted = false;
    this.due.push({ label, aspect });
    this.handOut();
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
    this.editor?.viewMoved?.();
    const leaving = this.phase === "rest" ? this.model.show : this.target;
    if (leaving === "3d") this.aloneOffset = { ...this.model.place.offset };
    if (leaving === "both") this.rememberBeside(this.model);
    this.cancelGesture();
    this.abandoning = abandoning;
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
    const model = this.model;
    if (!model) return;
    // Back out of a fold into a new drawing: the record shows 2D, so this opening is recorded as any other.
    this.folding = false;
    if (!this.abandoning) {
      // The fold was from rest: this opening only changes what is shown, from where the model was.
      this.opensFresh = false;
      this.placeBeforeOpening = placeOf(model.place);
    }
    this.abandoning = false;
    this.target = show;
    this.placeFor(model, model.show, show);
    this.startMorph("open", model);
  }

  /** Another show asked for while opening: the model heads for that one's place. */
  private retarget(show: Model3dShow): void {
    const from = this.target;
    this.target = show;
    if (this.model && from !== show) this.placeFor(this.model, from, show);
  }

  /** Between 3D and Both at rest: the model travels to its place, and the change is recorded when it is there. */
  private changeShow(show: Model3dShow): void {
    const model = this.model!;
    this.cancelGesture();
    this.editor?.viewMoved?.();
    const before = placeOf(model.place);
    this.target = show;
    this.opensFresh = false;
    this.placeBeforeOpening = before;
    this.placeFor(model, model.show, show);
    if (samePlace(before, model.place)) this.finishOpening();
    else this.startMorph("open", model, MOVE_MS);
  }

  /** The fold into the drawing is over: the drawing alone shows. */
  private toFlat(): void {
    const model = this.model;
    const abandoned = this.abandoning;
    this.abandoning = false;
    this.phase = "2d";
    this.surface.clear();
    this.onScreen = undefined;
    this.lastPose = undefined;
    if (this.folding) {
      // The record says 2D already (`foldFrom`).
      this.folding = false;
      if (model) model.show = "2d";
      this.restIsCommitted = this.matchesCommitted();
      if (this.session && this.due.length === 0) this.closeSession();
      return;
    }
    if (!model || !this.committed || (abandoned && this.opensFresh)) {
      // A new shape given up before its first step is never stored, now or later.
      this.dropDue("the new 3D shape was given up");
      this.revertToCommitted();
      this.openingSignature = undefined;
      this.renewing = false;
      this.opensFresh = false;
      this.keepFreshSettings();
      return;
    }
    if (abandoned && this.placeBeforeOpening) model.place = this.placeBeforeOpening;
    // From Both the 2D record keeps where the model stood alone, so a reopened document shows it there.
    else if (model.show === "both") model.place = { ...model.place, offset: { ...this.aloneOffset ?? { x: 0, y: 0 } } };
    this.placeBeforeOpening = undefined;
    this.renewing = false;
    model.show = "2d";
    this.due.push({ label: showLabel("2d"), aspect: "show" });
    this.handOut();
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
    this.renewing = false;
    this.opensFresh = false;
    this.placeBeforeOpening = undefined;
    this.revertToCommitted();
    if (!this.model && this.displayOnly && this.displayOnly.show !== "2d") this.phase = "rest";
    this.keepFreshSettings();
  }

  /** The record went from the drawing, or no longer describes it: the model goes, with no animation and no record. */
  private toDrawing(why: string): void {
    this.dropDue(why);
    this.opening?.abort();
    this.opening = undefined;
    this.cancelGesture();
    this.closeSession();
    this.morph = undefined;
    this.ease = undefined;
    this.model = undefined;
    this.committed = undefined;
    this.displayOnly = undefined;
    this.pending = [];
    this.lastSeen = undefined;
    this.rest = undefined;
    this.optimizing = this.waitingToShow = this.renewing = this.opensFresh = this.abandoning = this.folding = false;
    this.placeBeforeOpening = undefined;
    this.openingSignature = undefined;
    this.freshSettings = {};
    this.previewed = {};
    this.aloneOffset = undefined;
    this.phase = "2d";
    this.target = "2d";
    this.onScreen = undefined;
    this.lastPose = undefined;
    this.surface.clear();
  }

  // ── Where the model stands ───────────────────────────────────────────────

  /**
   * Going to Both stands the model beside its drawing. Alone (3D) it stands where it last stood alone, which is the
   * drawing's place unless the user moved it there. A record in 2D holds that place (Both to 2D stores it), so 2D to
   * 3D keeps the record's place; a record stored in Both alone can't say it, so Both to 3D then takes the drawing's.
   */
  private placeFor(model: ModelState, from: Model3dShow, to: Model3dShow): void {
    if (from === to) return;
    // In 2D a record keeps where the model stood alone (`toFlat`), so 2D to 3D keeps the record's place.
    if (from === "3d" || from === "2d") this.aloneOffset = { ...model.place.offset };
    if (from === "both") this.rememberBeside(model);
    if (to === "both") this.standBeside(model);
    else if (to === "3d" && from !== "2d") model.place = { ...model.place, offset: { ...this.aloneOffset ?? { x: 0, y: 0 } } };
  }

  private rememberBeside(model: ModelState): void {
    const memory = this.options.memory;
    if (memory) memory.beside = { offset: { ...model.place.offset }, molecule: this.molecule };
  }

  /** The place in Both the user last had, carried with the drawing since as a stored model is. */
  private rememberedBeside(model: ModelState): { x: number; y: number } | undefined {
    const memory = this.options.memory?.beside;
    if (!memory) return undefined;
    if (memory.molecule === this.molecule || memory.molecule.atoms === this.molecule.atoms) return memory.offset;
    try {
      const record = buildModel3dRecordFromSession({
        molecule: memory.molecule, session: { standInAtoms: [], standInHydrogens: model.shape.hiddenHydrogens },
        state: model.shape, view: model3dDrawingView({ ...placeOf(model.place), offset: memory.offset }), show: "both",
        settings: model.settings, extra: {}, engine: model.engine ?? MODEL3D_ENGINE
      });
      return { ...storedModel3dView(this.molecule, record).offset };
    } catch {
      return undefined; // Another structure now: its place in Both is chosen afresh.
    }
  }

  /**
   * Where the user had the model in Both; else where it is, if that leaves the drawing free; else right of the drawing,
   * below, left or above, at the first place that is wholly on the reachable page and covers no other object and no other
   * model; else the free place on the reachable page nearest to the drawing (`nearestFreePlace`); else the first of the
   * four over other things; else right of it, pulled onto the reachable page.
   */
  private standBeside(model: ModelState): void {
    const remembered = this.rememberedBeside(model);
    if (remembered) {
      model.place = { ...model.place, offset: { ...remembered } };
      return;
    }
    const box = this.restBox(model);
    if (!box) return;
    const drawing = drawingBox(this.molecule);
    if (!rectsMeet(box, drawing)) return;
    const around = this.options.surroundings?.();
    const reachable = this.options.reachable?.();
    // Where the user can take it back: the page as far as it can be reached.
    const area = around && reachable ? rectsMeet(around.page, reachable) ?? reachable : reachable ?? around?.page;
    const middle = { x: drawing.x + drawing.width / 2 - box.x - box.width / 2, y: drawing.y + drawing.height / 2 - box.y - box.height / 2 };
    const shifts: LivePoint[] = [
      { x: drawing.x + drawing.width + BESIDE_GAP - box.x, y: middle.y },
      { x: middle.x, y: drawing.y + drawing.height + BESIDE_GAP - box.y },
      { x: drawing.x - BESIDE_GAP - box.x - box.width, y: middle.y },
      { x: middle.x, y: drawing.y - BESIDE_GAP - box.y - box.height }
    ];
    const at = (shift: LivePoint): LiveRect => ({ ...box, x: box.x + shift.x, y: box.y + shift.y });
    const inside = area ? shifts.filter(shift => rectInside(at(shift), area)) : shifts;
    const free = inside.find(candidate => (around?.taken ?? []).every(other => !rectsMeet(at(candidate), other))) ??
      (area ? nearestFreePlace(box, drawing, area, around?.taken ?? [], BESIDE_GAP) : undefined);
    // Infinite keep: wholly inside where it fits, else covering all of it, never out of reach.
    const shift = free ?? inside[0] ?? (area ? keptReachable(box, shifts[0]!, area, Infinity) : shifts[0]!);
    const by = pageVectorInMoleculeFrame(this.molecule, shift);
    model.place = { ...model.place, offset: { x: model.place.offset.x + by.x, y: model.place.offset.y + by.y } };
  }

  /**
   * `model`'s place, taken against the drawing `from`, moved onto the drawing `to` as the page would carry a stored
   * model: turned, flipped and scaled with it (`storedModel3dView`). Kept as it was when the two can't be compared.
   */
  private rebase(model: ModelState, from: MoleculeObject, to: MoleculeObject): void {
    if (from === to || from.atoms === to.atoms) return;
    try {
      const record = buildModel3dRecordFromSession({
        molecule: from, session: { standInAtoms: [], standInHydrogens: model.shape.hiddenHydrogens }, state: model.shape,
        view: model3dDrawingView(placeOf(model.place)), show: "3d", settings: model.settings, extra: {},
        engine: model.engine ?? MODEL3D_ENGINE
      });
      const place = placeOf(storedModel3dView(to, record));
      if (this.placeBeforeOpening) this.placeBeforeOpening = placeOf(storedModel3dView(to, { ...record, view: {
        ...model3dDrawingView(placeOf(this.placeBeforeOpening)), drawnAt: record.view.drawnAt } }));
      if (this.aloneOffset) {
        const alone = storedModel3dView(to, { ...record, view: { ...record.view, offset: { ...this.aloneOffset } } });
        this.aloneOffset = { ...alone.offset };
      }
      model.place = place;
      if (this.gesture && this.gesture.kind !== "pull") this.cancelGesture();
      this.restIsCommitted = false;
    } catch {
      // Not comparable (another structure): `update` takes the model away.
    }
  }

  /** The box of `model` at rest where it stands, in page units. */
  private restBox(model: ModelState): LiveRect | undefined {
    const pose = { ...placeOf(model.place), coords: recordCoords(model.shape, model.topology) };
    const layout = layoutLiveRecord(this.molecule, liveFrameRecord(this.molecule, model.topology, pose, model.settings, this.shownMode()), this.paper ?? WHITE);
    return layout && liveModelBox(layout.bounds, this.px());
  }

  /** The place for a resize to `units` about `center`, shifted only as far as keeps the box on the reachable page. */
  private resizedPlace(start: LivePlace, resize: Omit<LiveResizeStart, "corner">, units: number, center: LivePoint): LivePlace {
    const reachable = this.options.reachable?.();
    let at = center;
    if (reachable) {
      const fix = keptReachable(boxAtScale(resize, units, center, this.px()), { x: 0, y: 0 }, reachable, KEEP_PX * this.px());
      at = { x: center.x + fix.x, y: center.y + fix.y };
    }
    const shift = pageVectorInMoleculeFrame(this.molecule, { x: at.x - resize.center.x, y: at.y - resize.center.y });
    return { ...start, unitsPerAngstrom: units, offset: { x: start.offset.x + shift.x, y: start.offset.y + shift.y } };
  }

  // ── Records ──────────────────────────────────────────────────────────────

  /** The engine has the shape at rest: no pull held or settling, no optimization, nothing it is still answering. */
  private shapeAtRest(): boolean {
    if (this.pull !== "none" || this.optimizing) return false;
    const phase = this.session?.state.phase;
    return phase === undefined || phase === "ready" || phase === "closed";
  }

  private sessionBusy(): boolean {
    const phase = this.session?.state.phase;
    return phase === "pulling" || phase === "settling";
  }

  /**
   * The one place that hands out records: once the model is at rest, what is due goes out as one record, in the
   * order it finished, unless nothing a record holds changed. At rest in 2D the engine session ends.
   */
  private handOut(): void {
    if (this.disposed || !(this.phase === "rest" || this.phase === "2d") || this.morph || !this.shapeAtRest()) return;
    this.rest = this.restOf(this.model);
    const due = this.due.splice(0);
    if (due.length && this.model) this.store(this.snapshot(), due);
    if (this.phase === "2d" && this.session && this.due.length === 0) this.closeSession();
  }

  /** What a record made now holds: the place a turn, move or resize under way started from. */
  private snapshot(): ModelState {
    const model = cloneModel(this.model!);
    const gesture = this.gesture;
    if (gesture && gesture.kind !== "pull") model.place = placeOf(gesture.start);
    return model;
  }

  /** Hands out the record of `model` for `due`, unless it holds what the last record holds. */
  private store(model: ModelState, due: readonly Due[]): void {
    let record: Model3dRecordV1;
    try {
      record = this.recordOf(model);
    } catch (error) {
      // Not left turned on the screen with nothing due: the next Draw 3D View would draw an older view than is shown.
      this.backToStored();
      this.requestDraw();
      this.report();
      this.sayStatus(withReason("The 3D model could not be stored: ", messageOf(error)));
      return;
    }
    const before = this.committed?.record;
    if (before && sameStored(before, record)) {
      this.committed = { model: cloneModel(model), record: before };
      this.restIsCommitted = this.restMatches();
      return;
    }
    const kept = before ? due.filter(entry => entry.aspect === "model" || changedIn(before, record, entry.aspect)) : due;
    const label = joinLabels([...new Set((kept.length ? kept : due.slice(-1)).map(entry => entry.label))]);
    this.committed = { model: cloneModel(model), record };
    this.pending.push(record);
    this.restIsCommitted = this.restMatches();
    this.owner.record(record, label);
    // An editor sees its own save at once (unless the window put it off), so an Undo right after is not taken for it.
    this.editor?.documentChanged();
  }

  private recordOf(model: ModelState): Model3dRecordV1 {
    return buildModel3dRecordFromSession({
      molecule: this.molecule,
      session: { standInAtoms: [], standInHydrogens: model.shape.hiddenHydrogens },
      state: model.shape,
      view: model3dDrawingView(placeOf(model.place)),
      show: model.show, settings: model.settings, extra: model.extra, engine: model.engine ?? MODEL3D_ENGINE
    });
  }

  /** The model ends: what is due is stored at once, with the newest shape at rest, never a strained one. */
  private storeAtEnd(): void {
    const due = this.due.splice(0);
    const model = this.model;
    if (!due.length || !model) return;
    const atRest = this.shapeAtRest();
    const snapshot = this.snapshot();
    const rest = atRest ? this.restOf(model) : this.rest ?? this.restOf(this.committed?.model);
    if (!rest) return;
    if (rest.shape !== snapshot.shape) {
      snapshot.shape = rest.shape;
      snapshot.topology = liveTopology(this.molecule, rest.shape, snapshot.place);
      if (rest.engine) snapshot.engine = rest.engine;
      else delete snapshot.engine;
    }
    this.store(snapshot, due);
    if (!atRest && this.letGo.some(entry => !entry.cancelled) && due.some(entry => entry.aspect === "shape")) {
      this.sayStatus("The last pull in 3D was not kept: the 3D engine had not settled it.");
    }
  }

  /** What is due can't be stored any more: said, unless it changed nothing. */
  private dropDue(why: string, alsoLost: readonly string[] = []): void {
    const due = this.due.splice(0);
    let lost = due.map(entry => entry.label);
    if (!due.length || !this.model || !this.committed) lost = [];
    else {
      try {
        if (sameStored(this.committed.record, this.recordOf(this.snapshot()))) lost = [];
      } catch {
        // Not storable either way.
      }
    }
    const labels = [...new Set([...lost, ...alsoLost])];
    if (labels.length) this.sayStatus(withReason(`${joinLabels(labels)} was not kept: `, why));
  }

  /** The draw shows the committed record itself only when nothing moves and it is what is shown. */
  private restMatches(): boolean {
    return this.phase === "rest" && !this.gesture && !this.ease && this.shapeAtRest() && this.matchesCommitted();
  }

  /** A record of this model's own came back in the molecule, or another one arrived. */
  private readBack(record: Model3dReadonly<Model3dRecordV1>): void {
    const mine = this.pending.findIndex(entry => sameRecord(entry, record));
    if (mine >= 0) {
      this.pending.splice(0, mine + 1);
      this.lastSeen = record;
      // An older one of several on their way changes nothing: the newest one is what is shown.
      if (this.pending.length === 0) this.follow(record);
    } else if (this.pending.length > 0 && this.lastSeen && sameRecord(this.lastSeen, record)) {
      // The window has not stored the newest records yet.
    } else if (this.pending.length === 0 &&
        (this.committed && sameRecord(this.committed.record, record) || !this.model && this.displayOnly && sameRecord(this.displayOnly, record))) {
      this.follow(record);
    } else {
      this.adopt(record);
    }
  }

  /** The record handed out is in the molecule now: only where the drawing sits may have changed. */
  private follow(record: Model3dReadonly<Model3dRecordV1>): void {
    this.lastSeen = record;
    if (!this.committed) {
      if (this.displayOnly) this.displayOnly = record;
      return;
    }
    const place = placeOf(storedModel3dView(this.molecule, record));
    const moved = !samePlace(place, this.committed.model.place);
    this.committed = { model: { ...cloneModel(this.committed.model), place }, record };
    if (!moved || !this.model) return;
    // The drawing was moved, turned or scaled under the model: what was shown goes with it.
    if (this.gesture?.kind !== "pull") this.cancelGesture();
    this.model.place = place;
    this.restIsCommitted = this.restMatches();
  }

  /** A record from outside replaces what is shown. Nothing else moves, and it is never answered. */
  private adopt(record: Model3dReadonly<Model3dRecordV1>): void {
    const settingsBefore = this.model?.settings;
    // Settings chosen while a new shape was made were meant for it; the record from outside replaces both.
    const chosen = (Object.keys(this.freshSettings) as (keyof Model3dSettings)[]).map(settingLabel);
    this.dropDue("another change replaced the 3D model", chosen);
    this.opening?.abort();
    this.opening = undefined;
    this.cancelGesture();
    this.morph = undefined;
    this.ease = undefined;
    this.optimizing = this.waitingToShow = this.renewing = this.opensFresh = this.abandoning = this.folding = false;
    this.placeBeforeOpening = undefined;
    this.openingSignature = undefined;
    let model: ModelState | undefined;
    try {
      const seed = model3dSessionSeed(this.molecule, record);
      const shape: LiveShape = {
        drawn: seed.coords, hydrogens: seed.givenHydrogens.coords, hydrogenParents: seed.givenHydrogens.parents, hiddenHydrogens: []
      };
      const place = placeOf(storedModel3dView(this.molecule, record));
      model = {
        shape, topology: liveTopology(this.molecule, shape, place), place, settings: { ...record.settings }, show: record.show,
        extra: extraOf(record), ...(record.engine ? { engine: { ...record.engine } } : {})
      };
    } catch (error) {
      // Drawn as stored, but this session can't take it up (a record another program made, say).
      this.sayStatus(withReason("This 3D model can be shown but not changed here: ", messageOf(error)));
    }
    const session = this.session;
    if (session && model && this.pull === "none" && session.state.phase === "ready" && this.sessionSignature === model3dGraphSignature(this.molecule) &&
        sameHeldShape(shapeOfSession(session, session.state), model.shape)) {
      // The engine has this very shape (an undo of a setting, say): it goes on, in its own atom order.
      model.shape = shapeOfSession(session, session.state);
      model.topology = liveTopology(this.molecule, model.shape, model.place);
    } else {
      this.closeSession();
    }
    this.pull = "none";
    this.letGo = [];
    this.letGoAnswered = false;
    this.freshSettings = {};
    // A new shape or drawing is judged anew, and a session that stopped refused only its own shape; the very shape
    // refused for a cause of its own when it was tried (an Undo and Redo back to it) stays refused, without a word.
    const refused = this.refusedFor;
    if (!model || !refused || refused.drawing !== drawingKey(this.molecule) || !sameHeldShape(refused.shape, model.shape)) {
      this.pullRefused = this.refusedFor = undefined;
    }
    this.model = model;
    // The slider keeps its preview unless this setting's stored value changed (it drops its own on the same rule).
    this.previewed = previewsKept(this.previewed, settingsBefore, model?.settings);
    this.rest = this.restOf(model);
    this.committed = model ? { model: cloneModel(model), record } : undefined;
    this.pending = [];
    this.lastSeen = record;
    this.restIsCommitted = true;
    this.phase = record.show === "2d" ? "2d" : "rest";
    this.target = record.show;
    if (this.phase === "2d") {
      this.closeSession();
      this.surface.clear();
      this.onScreen = undefined;
      this.lastPose = undefined;
    }
    this.displayOnly = model ? undefined : record;
    const landing = this.landing;
    this.landing = undefined;
    this.settleZinc = undefined;
    if (landing && model && sameRecord(landing.record, record)) {
      // An edit stored this record: the model eases in from what the edit showed, as a settled pull does.
      this.landedNow = true;
      if (!(this.options.reducedMotion?.() ?? false) && landing.from.length === recordCoords(model.shape, model.topology).length) {
        this.ease = { from: landing.from, start: this.clock() };
        this.restIsCommitted = false;
      }
      if (landing.settleOn) {
        const before = this.sessionOpening;
        this.settleZinc = landing.zinc;
        this.openSession();
        if (this.sessionOpening !== before) this.settleWhenOpened = this.sessionOpening;
        else this.settleZinc = undefined;
      }
    }
  }

  /** A record this session can't take up goes to 2D and back as it is: only what it shows changes. */
  private showStored(show: Model3dShow): void {
    const stored = this.displayOnly!;
    if (stored.show === show) return;
    const record = { ...structuredClone(stored), show, updatedAt: new Date().toISOString() } as Model3dRecordV1;
    this.displayOnly = record;
    this.phase = show === "2d" ? "2d" : "rest";
    this.target = show;
    if (this.phase === "2d") {
      this.surface.clear();
      this.onScreen = undefined;
      this.lastPose = undefined;
    }
    this.pending.push(record);
    this.owner.record(record, showLabel(show));
  }

  // ── Pulling ──────────────────────────────────────────────────────────────

  private startPull(base: GestureBase, atom: number): void {
    const model = this.model!;
    // The engine's own positions: the picture may show pressed hydrogens held apart, or a settle easing in.
    const coords = recordCoords(model.shape, model.topology);
    const drawnAtom = this.onScreen!.layout.atoms.find(candidate => Number(candidate.id) === atom);
    this.gesture = {
      ...base, kind: "pull", atom, grabbed: false,
      startModel: [coords[3 * atom]!, coords[3 * atom + 1]!, coords[3 * atom + 2]!],
      startCenter: centroid(coords),
      scale: drawnAtom?.scale ?? model.place.unitsPerAngstrom
    };
    this.pull = "held";
    this.heldPutBack = false;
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
    // An opening that replaces another does not take up its settle.
    this.settleWhenOpened = undefined;
    const model = this.model;
    if (!model || this.pullRefused || this.engineMissing) return;
    const abort = new AbortController();
    this.sessionOpening = abort;
    const molecule = moleculeBeforeTilt(this.molecule);
    const shape = model.shape;
    const hidden = new Set(shape.hiddenHydrogens);
    const given = { coords: [] as number[], parents: [] as number[] };
    shape.hydrogenParents.forEach((parent, h) => {
      if (hidden.has(shape.drawn.length / 3 + h)) return;
      given.parents.push(parent);
      given.coords.push(shape.hydrogens[3 * h]!, shape.hydrogens[3 * h + 1]!, shape.hydrogens[3 * h + 2]!);
    });
    void (async (): Promise<AtomPullOpening> => {
      const stereo = await untilAborted(this.stereoCheck(molecule), abort.signal);
      // A settle that goes on after an edit keeps the zinc the edit kept: a frame that doesn't is none, as for the drawing's stereo.
      const checkStereo = (drawn: Float64Array) => stereo(drawn) ?? (this.optimizing ? this.settleZinc?.(drawn) : undefined);
      return untilAborted(ownedOpening(this.openPull({
        ...this.options.pullOptions, molecule, coords: shape.drawn, checkStereo, signal: abort.signal, scheduleFrame: this.scheduleFrame,
        givenHydrogens: { coords: Float64Array.from(given.coords), parents: given.parents }
      }), abort.signal), abort.signal);
    })().then(opening => this.sessionOpened(abort, shape, opening, molecule), error => this.sessionOpened(abort, shape, {
      status: "unavailable", code: "start-failed", reason: messageOf(error)
    }, molecule));
  }

  private sessionOpened(abort: AbortController, shape: LiveShape, opening: AtomPullOpening, molecule: MoleculeObject): void {
    // A settle asked of this opening ends with it, whether it opened, failed or was dropped.
    const settle = this.settleWhenOpened === abort;
    if (settle) this.settleWhenOpened = undefined;
    const current = this.sessionOpening === abort && !this.disposed && this.model?.shape === shape;
    if (this.sessionOpening === abort) this.sessionOpening = undefined;
    if (!current) {
      if (settle) this.settleZinc = undefined;
      if (opening.status === "ready") opening.session.close();
      return;
    }
    if (opening.status === "unavailable") {
      if (settle) this.settleZinc = undefined;
      if (abort.signal.aborted) return;
      // Only a refusal the shape itself causes is kept for it; a passing one is tried again after Undo or Redo.
      this.refusePull(opening.reason, refusalLastsForShape(opening.code, opening.reason) ? shape : undefined);
      const gesture = this.gesture;
      // That press turns the model instead, from where the pointer is now.
      if (gesture?.kind === "pull" && !gesture.cancelled && this.model) {
        this.gesture = { ...gesture, kind: "turn", start: placeOf(this.model.place), last: gesture.latest, center: this.center(), radius: this.turnRadius() };
      }
      if (this.pull === "held" && this.gesture?.kind !== "pull") this.pull = "none";
      this.handOut();
      this.requestDraw();
      this.report();
      return;
    }
    this.attachSession(opening.session, molecule);
    const model = this.model!;
    // The same atoms in the session's order: stand-in hydrogens come after the given ones.
    model.shape = shapeOfSession(opening.session, opening.session.state);
    model.topology = liveTopology(this.molecule, model.shape, model.place);
    if (this.shapeAtRest()) this.rest = this.restOf(model);
    if (settle && !this.gesture) {
      // An edit stored the newest sound shape before it was at rest: it settles on here, and stores nothing more.
      opening.session.optimize();
      this.optimizing = opening.session.state.phase === "optimizing";
    }
    if (!this.optimizing) this.settleZinc = undefined;
    this.grab();
    this.requestDraw();
  }

  private attachSession(session: AtomPullSession, molecule: MoleculeObject): void {
    this.closeSession();
    this.session = session;
    this.sessionSignature = model3dGraphSignature(molecule);
    this.endedSeen = session.state.endedPulls ?? 0;
    this.letGoAnswered = false;
    this.unsubscribe = session.subscribe(state => this.sessionState(session, state));
  }

  private closeSession(): void {
    this.sessionOpening?.abort();
    this.sessionOpening = undefined;
    this.settleWhenOpened = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.session?.close();
    this.session = undefined;
    // A settle that can no longer come back ends here; a pull still held ends at its release.
    this.pull = this.gesture?.kind === "pull" ? "held" : "none";
    this.letGo = [];
    this.letGoAnswered = false;
  }

  private sessionState(session: AtomPullSession, state: AtomPullState): void {
    if (session !== this.session || this.disposed) return;
    const model = this.model;
    if (state.phase === "closed") {
      // The engine stopped and could not go on: the shape it last showed (at rest) stays, and the model only turns now.
      this.unsubscribe?.();
      this.unsubscribe = undefined;
      this.session = undefined;
      this.refusePull(state.closedReason ?? "the 3D engine stopped");
      if (this.gesture?.kind === "pull") this.gesture.cancelled = true;
      if (model && !sameShape(state, model.shape)) this.takeShape(model, session, state);
      // The engine closed on a shape at rest: a model ended before the pointer lets go stores it.
      if (model) this.rest = this.restOf(model);
      this.letGo = [];
      this.letGoAnswered = false;
      this.pull = this.gesture?.kind === "pull" ? "held" : "none";
      this.optimizingEnded();
      this.handOut();
      this.requestDraw();
      this.report();
      return;
    }
    if (model && !sameShape(state, model.shape)) {
      const settle = this.pull === "settling" && state.phase === "ready" && !(this.options.reducedMotion?.() ?? false);
      if (settle && this.lastPose) this.ease = { from: this.lastPose.coords, start: this.clock() };
      this.takeShape(model, session, state);
    }
    if (state.endedPulls !== undefined) {
      // Pulls end in the order they were grabbed: the oldest let go first, then the one held. A put-back reported with
      // them ends the newest of them, not the oldest still waiting.
      const ended = state.endedPulls - this.endedSeen;
      this.endedSeen = state.endedPulls;
      let last: { cancelled: boolean } | "held" | undefined;
      for (let count = 0; count < ended; count += 1) {
        last = this.letGo.shift() ?? (this.pull === "held" ? "held" : undefined);
        if (last && last !== "held") this.letGoAnswered = true;
      }
      if (ended > 0 && state.putBack) {
        if (last === "held") this.heldPutBack = true;
        // A pull Esc put back goes back anyway: the engine failing on its settle is not news, nor the held pull's.
        if (last === "held" || (last && !last.cancelled)) this.sayStatus(putBackStatus(state.putBack));
      }
    } else if (state.putBack && state.putBack !== this.lastPutBack) {
      this.sayStatus(putBackStatus(state.putBack));
      // A cancel is never reported as put back: pulls cancelled before the first kept one were answered too.
      const first = this.letGo.findIndex(entry => !entry.cancelled);
      if (first >= 0) this.letGo.splice(0, first + 1);
      else if (this.pull === "held") this.heldPutBack = true;
    }
    this.lastPutBack = state.putBack;
    if (state.phase !== "settling") {
      // Every pull let go has its answer. One that settled while another is held is the newest shape at rest.
      if (state.phase === "pulling" && (this.letGo.length || this.letGoAnswered) && model && this.pull === "held") {
        this.rest = this.restOf(model);
      }
      this.letGo = [];
      this.letGoAnswered = false;
    }
    if (this.optimizing && state.phase !== "optimizing") this.optimizingEnded();
    if (this.pull === "settling" && state.phase === "ready") this.pull = "none";
    this.handOut();
    this.requestDraw();
    this.report();
  }

  /** The engine's newest shape. One it moved is its own; one it put back is what it was at rest. */
  private takeShape(model: ModelState, session: AtomPullSession, state: AtomPullState): void {
    model.shape = shapeOfSession(session, state);
    const rest = this.rest;
    if (rest && sameHeldShape(rest.shape, model.shape)) {
      if (rest.engine) model.engine = rest.engine;
      else delete model.engine;
    } else {
      model.engine = MODEL3D_ENGINE;
    }
    this.restIsCommitted = false;
  }

  private restOf(model: ModelState | undefined): { shape: LiveShape; engine?: Model3dEngine } | undefined {
    return model && { shape: model.shape, ...(model.engine ? { engine: model.engine } : {}) };
  }

  /** The opening's optimization ended (settled, stopped, or the engine went). */
  private optimizingEnded(): void {
    if (!this.optimizing) return;
    this.settleZinc = undefined;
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

  /** A pull the pointer let go: the engine answers it later, unless it never had it or already put it back. */
  private noteLetGo(gesture: { grabbed: boolean; cancelled: boolean }): void {
    if (gesture.grabbed && this.session && !this.heldPutBack) this.letGo.push({ cancelled: gesture.cancelled });
    this.heldPutBack = false;
  }

  /** `shape`: pulling was tried on it and refused, rather than a session that worked having stopped. */
  private refusePull(reason: string, shape?: LiveShape): void {
    if (this.pullRefused !== undefined) return;
    this.pullRefused = reason;
    this.refusedFor = shape && { shape, drawing: drawingKey(this.molecule) };
    this.sayStatus(withReason("Atoms can't be pulled. Dragging turns the model. Reason: ", pullReasonWords(reason, "refused")));
  }

  private async checkBuild(): Promise<void> {
    const status = await untilAborted(readEngine3dSidecarStatus(), this.lifetime.signal).catch(() => undefined);
    if (this.disposed) return;
    this.engineMissing = engine3dSidecarDisabledReason(status) !== undefined;
    this.requestDraw();
  }

  /** Ends a press without keeping what it did; a pull's put-back settles in the engine. */
  private cancelGesture(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    this.gesture = undefined;
    if (this.hold.holder === this) this.hold.holder = undefined;
    if (gesture.kind === "pull") {
      if (gesture.grabbed && !gesture.cancelled) this.session?.cancel();
      this.noteLetGo({ ...gesture, cancelled: true });
      this.pull = this.sessionBusy() ? "settling" : "none";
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
      this.onScreen = undefined;
      this.lastPose = undefined;
      this.report();
      return false;
    }
    const edited = !this.morph && this.phase === "rest" ? this.editor?.frame(now) : undefined;
    if (edited) {
      // An edit's picture stands in for the model: an ease that was under way ends under it.
      this.ease = undefined;
      this.onScreen = { layout: edited.layout, atoms: edited.topology.atoms, bonds: edited.bonds };
      this.surface.draw(this.picture(edited.layout));
      this.report();
      return edited.moving;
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
          this.restIsCommitted = this.restMatches();
        }
      }
      // At rest the record itself is drawn, exactly as the page draws it.
      const asStored = this.restIsCommitted && Object.keys(this.previewed).length === 0;
      if (this.phase === "rest" && asStored && !this.ease && this.committed) record = this.committed.record;
    }
    if (!model) record = this.displayOnly;
    else if (!record && pose) record = liveFrameRecord(this.molecule, model.topology, pose, this.shownSettings(model), this.shownMode());
    const layout = record ? layoutLiveRecord(this.molecule, record, this.paper ?? WHITE) : undefined;
    this.onScreen = layout && record ? { layout, atoms: record.atoms, bonds: this.molecule.bonds } : undefined;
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
      const reachable = this.options.reachable?.();
      const rect = reachableBox(liveModelBox(layout.bounds, px), reachable);
      // The very squares `hitTest` takes a press on.
      picture.box = { rect, busy: gesture !== undefined, ...(this.selected ? { handles: liveHandles(rect, px, reachable) } : {}) };
    }
    // An editor for keys alone marks only what a key would act on: not while the model's own gesture is held.
    const edit = this.editor?.keysOnly && gesture ? undefined : this.editor?.marks(this.onScreen!);
    if (edit) picture.edit = edit;
    const lit = edit?.rings ? undefined : gesture?.kind === "pull" && !gesture.cancelled ? gesture.atom
      : !gesture && this.hover && atRest ? this.atomAt(this.hover, false, this.editor?.keysOnly === true) : undefined;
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

  private shownSettings(model: ModelState): Model3dSettings {
    return { ...model.settings, ...this.previewed };
  }

  /**
   * The mode on show, as the window hides marks by it: in Both a visible mark keeps its own charge, so a moving
   * frame drawn as if shown alone would put that charge on the model a second time.
   */
  private shownMode(): Model3dShow {
    const show = this.state().show;
    return show === "2d" ? "3d" : show;
  }

  /** What `model` looks like now: its shape as the engine has it, hydrogens a pull pressed together held apart. */
  private poseOf(model: ModelState): LivePose {
    const coords = this.pressedHydrogens.show(model.topology, recordCoords(model.shape, model.topology), this.pull !== "none");
    return { ...placeOf(model.place), coords };
  }

  /** The record atom under the pointer in the frame on the screen; `opening`: in an opening's frame too. */
  private atomAt(pointer: LiveModel3dPointer, opening = false, forKeys = false): number | undefined {
    const layout = this.onScreen?.layout;
    const model = this.model;
    // An editor takes the atom all the same: its edit does without the pull engine, or says why not. A key's target too.
    if (!layout || !model || (!this.takesPresses() && !(forKeys && this.editor) && this.noPull())) return undefined;
    if (this.phase === "opening" && !opening) return undefined;
    return liveAtomAt(layout.atoms, pointer, 1 / this.px(), model.place.unitsPerAngstrom, spinBondPairs(this.molecule).chemicalBondPairs);
  }

  /** The atom under the pointer, named by the record the frame on the screen was drawn from. */
  private hitAt(pointer: LiveModel3dPointer): LiveModel3dHit | undefined {
    const frame = this.onScreen;
    const aimed = this.aimedUnder(pointer, true);
    const bondId = aimed === undefined ? this.bondUnder(pointer, true) : undefined;
    if (frame && bondId) return { bondId, frame };
    const index = this.atomAt(pointer, true, true);
    // With the pointer on the aimed atom itself, where it is on it still counts.
    if (frame && aimed !== undefined && (index === undefined || frame.atoms[index]?.id !== aimed)) {
      return { atomId: aimed, frame, aimed: true };
    }
    const atom = index === undefined ? undefined : frame?.atoms[index];
    if (!frame || !atom) return undefined;
    if (atom.id !== undefined) return { atomId: atom.id, frame };
    const atomId = frame.atoms[atom.parent]?.id;
    return atomId === undefined ? undefined
      : { atomId, hydrogen: frame.atoms.slice(0, index).filter(each => each.parent === atom.parent).length, frame };
  }

  /** The atom that stays an editor's target under the pointer. */
  private aimedUnder(pointer: LiveModel3dPointer, forKeys = false): string | undefined {
    return this.onScreen && (forKeys || this.takesPresses()) ? this.editor?.aimedAt?.(pointer) : undefined;
  }

  /** The bond an editor takes under the pointer. */
  private bondUnder(pointer: LiveModel3dPointer, forKeys = false): string | undefined {
    return this.onScreen && (forKeys || this.takesPresses()) ? this.editor?.bondAt?.(pointer, this.onScreen) : undefined;
  }

  /** An editor that takes presses: its targets count for the pointer. One for keys alone leaves the pointer to the model. */
  private takesPresses(): boolean {
    return this.editor !== undefined && this.editor.keysOnly !== true;
  }

  /** The model's own pulls can't work here. */
  private noPull(): boolean {
    return this.engineMissing || this.pullRefused !== undefined || this.preflightRefusal() !== undefined;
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
    const bounds = this.onScreen?.layout.bounds;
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
    const key = JSON.stringify([this.state(), this.unsettled()]);
    if (key === this.reported) return;
    this.reported = key;
    this.owner.changed?.();
  }
}

/** Spin 3D's preflight for a caller that places hydrogens itself, so that no hydrogen worker is needed. */
function withOwnHydrogens(molecule: MoleculeObject): string | undefined {
  try {
    const drawing = moleculeBeforeTilt(molecule);
    return engine3dMoleculeSizeLimitReason(drawing) ??
      void assertPullableAtoms(drawing, atomPullStandIns(drawing, serializeEngine3dMolfile(drawing, [])).molfile);
  } catch (error) {
    return messageOf(error);
  }
}

/** The conformer worker's hydrogens, as the pull session places them. */
const workerHydrogens: AtomPullHydrogenPlacer = async (molfile, shape, signal) => {
  const { getConformerWorkerClient } = await import("../conformerClient");
  const client = getConformerWorkerClient();
  if (!client) return { status: "failed", message: "this window has no worker for hydrogens" };
  return client.placeHydrogens(molfile, shape, signal);
};

/** The drawing's box on the page: what it draws, or its frame. */
function drawingBox(molecule: MoleculeObject): LiveRect {
  return moleculeDrawnBounds(molecule) ?? { x: molecule.x, y: molecule.y, width: molecule.width, height: molecule.height };
}

const WHITE: Readonly<Model3dPaper> = Object.freeze({ color: "#ffffff", dark: false });

function showLabel(show: Model3dShow): string {
  return show === "3d" ? "Show in 3D" : show === "both" ? "Show 2D and 3D" : "Show in 2D";
}

/** What a setting that an older record leaves out means, so that choosing it again is no change. */
const MISSING_SETTING: Partial<Model3dSettings> = { chargeHalo: "on" };

function settingLabel(key: keyof Model3dSettings): string {
  const names: Record<keyof Model3dSettings, string> = {
    style: "style", look: "look", hydrogens: "hydrogens", atomLabels: "atom labels", depthFade: "depth fade",
    perspective: "perspective", background: "background", chargeHalo: "charge halo"
  };
  return `Change 3D ${names[key]}`;
}

/** One Undo name for actions that share a record: "Pull atom in 3D and turn 3D model". */
function joinLabels(labels: readonly string[]): string {
  const parts = labels.map((label, index) => index === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1));
  return parts.length <= 1 ? parts[0] ?? "" : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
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

/** Every number of the engine's shape, stand-ins included: for what is drawn, not for what is stored. */
function sameShape(a: Pick<LiveShape, "drawn" | "hydrogens">, b: Pick<LiveShape, "drawn" | "hydrogens">): boolean {
  return sameNumbers(a.drawn, b.drawn) && sameNumbers(a.hydrogens, b.hydrogens);
}

/** What a record holds of two shapes is the same: drawn atoms and shown hydrogens, to its four decimals. */
function sameHeldShape(a: LiveShape, b: LiveShape): boolean {
  const held = (shape: LiveShape) => {
    const hidden = new Set(shape.hiddenHydrogens);
    const drawnCount = shape.drawn.length / 3;
    const out = Array.from(shape.drawn, value => Math.round(value * 10_000));
    shape.hydrogenParents.forEach((parent, h) => {
      if (hidden.has(drawnCount + h)) return;
      out.push(parent, ...Array.from(shape.hydrogens.subarray(3 * h, 3 * h + 3), value => Math.round(value * 10_000)));
    });
    return out;
  };
  return sameNumbers(held(a), held(b));
}

/** The drawing as the engine is given it (`moleculeBeforeTilt`): any change to it is judged anew. */
function drawingKey(molecule: MoleculeObject): string {
  const { atoms, bonds } = moleculeBeforeTilt(molecule);
  return JSON.stringify([atoms, bonds]);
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

/** Two records hold the same model: everything but when they were made. */
function sameStored(a: Model3dReadonly<Model3dRecordV1>, b: Model3dReadonly<Model3dRecordV1>): boolean {
  return sameValue({ ...a, updatedAt: "" }, { ...b, updatedAt: "" });
}

/** Whether the part of a record that `aspect` names differs between two records. */
function changedIn(before: Model3dReadonly<Model3dRecordV1>, after: Model3dReadonly<Model3dRecordV1>, aspect: Aspect): boolean {
  switch (aspect) {
    case "model": return true;
    case "shape": return !sameValue(before.coords3d, after.coords3d) || !sameValue(before.atoms, after.atoms);
    case "place": return !sameValue(before.view, after.view);
    case "show": return before.show !== after.show;
    default: return (before.settings[aspect] ?? MISSING_SETTING[aspect]) !== (after.settings[aspect] ?? MISSING_SETTING[aspect]);
  }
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
export const liveModelStereoCheck: LiveModel3dStereoCheck = molecule => defaultStereoCheck(molecule);
const stereoChecks = new WeakMap<MoleculeObject, Promise<(drawn: Float64Array) => string | undefined>>();
const defaultStereoCheck: LiveModel3dStereoCheck = molecule => {
  let check = stereoChecks.get(molecule);
  if (!check) {
    check = (async () => {
      const [{ loadRdkitWithAppLoader }, { model3dStereoReference }] = await Promise.all([
        import("../plugins/rdkitAppLoader"), import("./zincStereo")
      ]);
      const { ensureRdkit } = await loadRdkitWithAppLoader(() => import("@chemdraft/rdkit-adapter"));
      // A zinc complex is read without its dative bonds to zinc, once that is shown to lose no drawn stereo.
      const reference = model3dStereoReference(await ensureRdkit(), moleculeBeforeTilt(molecule));
      return (drawn: Float64Array) => reference.checkGeometry(drawn, true);
    })();
    check.catch(() => stereoChecks.delete(molecule));
    stereoChecks.set(molecule, check);
  }
  return check;
};

/** The previews of settings whose stored value `before` and `after` share; none without both. */
function previewsKept(
  previewed: Partial<Model3dSettings>, before: Model3dSettings | undefined, after: Model3dSettings | undefined
): Partial<Model3dSettings> {
  if (!before || !after) return {};
  const kept: Partial<Model3dSettings> = {};
  for (const key of Object.keys(previewed) as ("depthFade" | "perspective")[]) {
    if (before[key] === after[key]) kept[key] = previewed[key];
  }
  return kept;
}

/** The same record atoms in the same order: a layout drawn through one reads the same through the other. */
export function sameAtoms(a: readonly Model3dAtom[], b: readonly Model3dAtom[]): boolean {
  if (a === b) return true;
  return a.length === b.length &&
    a.every((atom, i) => atom.id === b[i]!.id && atom.parent === b[i]!.parent && atom.element === b[i]!.element);
}
