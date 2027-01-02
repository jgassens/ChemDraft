/**
 * The Bond tool on a live 3D model, a try-out behind a switch (`shouldEnableEdit3dTryout`). A click on an atom adds a
 * carbon (`growCarbon`), a drag moves the atom (`moveAtom`), a drag let go while snapped onto another atom closes
 * a ring (`closeRing`), and a click on the middle of a bond raises its order (`setBondOrder`). An element or number key
 * over a lit part does what it does in the flat drawing (`command`; `changeElement`), and waits in the same line as
 * clicks. Until one guarded commit
 * stores structure, drawing and 3D record as one Undo step, all of it is picture, drawn through the camera held at the
 * press so that what the edit does not move stays put on the screen. An edit belongs to the document as it was at its
 * press: Esc, Undo or any other change of the document but the edit's own commit drops what is held, running or queued
 * (`ticket`, `documentChanged`). The model storing its own record (a settled pull, a turn) is no such change to a press
 * or a queued click. Another tool lets go of what is not accepted (a press, a light) and finishes what is (a typed name, a
 * click or key, running or queued) with this editor's tool first (`retire`).
 */
import {
  applyPatches, attachModel3d, chemicalBonds, isDativeBond, model3dDrawingCenter, moleculeBeforeTilt, nativeDrawingStyleFromObjectStyle, readModel3d, reservedPartIdsInDocument,
  withModel3d, withoutModel3d, type ChemDraftDocument, type DocumentPatch, type Model3dReadonly, type Model3dRecordV1, type Model3dSettings, type Model3dShow,
  type MoleculeObject, type ReservedPartIds
} from "@chemdraft/chem-core";
import { phase4Timestamp } from "@chemdraft/document-workflow-core";
import type { Model3dPaper } from "@chemdraft/layout-engine";
import type { Model3DLayout, Model3DProjection } from "@chemdraft/layout-engine/model3d";
import {
  applyNativeAtomLabelClearTarget, applyNativeMoleculeDeleteTarget, moveDocumentObject, nativeAtomHasExplicitLabel, withOwnedElectronMarksRemoved,
  type NativeMoleculeDeleteTarget
} from "../../documentWorkflow";
import {
  layoutLiveRecord, liveFrameRecord, liveTopology, recordCoords, type LivePlace, type LiveShape, type LiveTopology
} from "../liveFrame";
import { pageVectorInMoleculeFrame, smootherstep, type LivePoint } from "../liveGeometry";
import {
  sameAtoms, sameRecord, type LiveModel3dAtRest, type LiveModel3dEditHost, type LiveModel3dEditor, type LiveModel3dHit, type LiveModel3dKeyTarget,
  type LiveModel3dLabelBox, type LiveModel3dPointer
} from "../liveModel";
import type { LiveModel3dEditMarks } from "../livePaint";
import { hasZinc } from "../zinc";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { changeElement, elementPlan, type AtomChange, type ElementPlan } from "./changeElement";
import { closeRing, givingHydrogens, ringPartnerRefusal } from "./closeRing";
import { declaredChange, type DeclaredChange } from "./declaredChange";
import { engineMolecule, messageOf, whole, type EditShape, type EditTools } from "./editEngine";
import { erase, erasePlan, type ErasePlan, type EraseTarget } from "./erase";
import { eraseLight, erasedParts } from "./eraseLight";
import { bracketsHold, exchangedAtoms, onlyExchanged, referredIn } from "./exchange";
import { add, at, bondLength, dot, norm, sub, unit, type Vec3 } from "./geometry";
import { dativeGrowthRefusal, defaultGrowPlace, growCarbon, NO_ROOM_ON_PAGE, pastPage, sketchGrowth } from "./growCarbon";
import { cameraProjection, frozenLayout, holdCamera, type EditCamera } from "./liveEditView";
import { bondAt, frontAt } from "./editPick";
import {
  asStatusSentence, bondClickWords, bondRefusal, changedNote, dativeClickWords, dativeWords, dropNoteWords, editStatus, elementName, elementWords,
  ALREADY_ERASING, erasedLastWords, erasedWords, HYDROGENS_FOLLOW, KEY_PART_NOT_LIT, letterGone, PRESS_PART_NOT_LIT, STILL_MOVING_ERASE, toCarbonWords, GROWN_NOTE, JOIN_DROPPED, JOIN_DROPPED_CHANGED, joinedDativeWords, joinedWords, joinRefusal, MAKING_OTHER_SHAPE, MARK_GONE, NO_SHAPE_FOR_OTHER,
  noZincReason, NOT_ON_MODEL, orderWords, SHAPE_NOTE, zincBondWords, type EditWordsKind
} from "./editWords";
import { noteOf } from "./dropNote";
import { anchoredPlace, flatModelSide } from "./flatSide";
import { JoinTargets, type FarAtom } from "./joinDrag";
import { documentWithModelsJoined, joinModels, modelsJoinedProblem, type JoinModelsResult, type ModelSide, type OtherModel } from "./joinModels";
import { labelBoxText } from "./labelBox";
import { moveAtom } from "./moveAtom";
import { movedPieceMarks, piecesOf } from "./pieces";
import { dativePlan, mirrorProblem, nextBondOrder, setBondOrder, type BondOrderValue } from "./setBondOrder";
import { typedAtom } from "./typedAtom";
import { atomOver, snap, SNAP_ON_PX, type SnapAtom, type SnapState } from "./snap";
import { dativeDrop, zincEditProblem, zincKept } from "./zincEdit";

/** Screen pixels a press may wander and still be a click, as in the flat drawing. */
export const EDIT_CLICK_PX = 6;
const SNAP_MS = 100;
/** Milliseconds a drop waits for a shape of the molecule dropped on before the status line says that one is being made. */
const MAKING_SAID_MS = 300;
const BACK_MS = 200;
/** A click this near the middle of an atom (a part of its drawn radius) takes its default place. */
const NEAR_MIDDLE = 0.4;

export type EditKind = "grow" | "move" | "close" | "order" | "element" | "join" | "erase";

/**
 * The tool the editor works with: the Bond tool; the Dative Bond tool; the Atom Label and Text tools, which open a label
 * box on an atom; the Eraser, whose click takes what it lights (`erasePlan`); or the Select arrow ("keys"), whose element,
 * number and Delete keys edit the lit atom or bond and whose presses are the model's own.
 */
export type EditToolKind = "bond" | "dative" | "label" | "erase" | "keys";

/** The editor's tool for the window's tool: none for a tool the model does not edit with. */
export function editToolFor(commandId: string): EditToolKind | undefined {
  switch (commandId) {
    case "tool.bond": return "bond";
    case "tool.dativeBond": return "dative";
    case "tool.atom": case "tool.text": return "label";
    case "tool.eraser": return "erase";
    case "tool.select": return "keys";
    default: return undefined;
  }
}

/** The tool a sync names; `editToolActive` alone is the Bond tool. */
export const editToolOf = (sync?: { editTool?: EditToolKind; editToolActive?: boolean }): EditToolKind | undefined =>
  sync?.editTool ?? (sync?.editToolActive ? "bond" : undefined);

export interface LiveEditOptions {
  tool?: EditToolKind;
  tools: EditTools;
  /** The tab's document now, as the window holds it (a commit or Undo shows here at once). */
  document(): ChemDraftDocument;
  /**
   * The window's guarded commit; `edited`: the id of the molecule the edit changes (none for a move), or the ids of the two a
   * join makes one; `check` throws for a final document that must not be stored. False when refused.
   */
  commit(update: (current: ChemDraftDocument) => ChemDraftDocument, label: string, edited: string | readonly string[] | undefined,
    check: (final: ChemDraftDocument) => void): boolean;
  /** The window holds back a record of this model (a drawing's handle is held) and stores it once that ends: it is still to come. */
  putOff?(): boolean;
  timeLimitMs?: number;
  /** Milliseconds from the click or release to the first frame showing the edit, and to its commit. */
  measured?(kind: EditKind, times: { firstFrame?: number; commit: number }): void;
}

/** What is drawn in place of the model: a shape of `molecule` through the camera held at the press. */
interface Picture {
  rest: LiveModel3dAtRest;
  camera: EditCamera;
  molecule: MoleculeObject;
  topology: LiveTopology;
  shape: LiveShape;
  /** Easing back to `shape` from these coordinates (record order). */
  back?: { from: Float64Array; start: number };
}

interface Job {
  kind: EditKind; ticket: number; abort: AbortController; molecule: MoleculeObject; document: ChemDraftDocument; started: number;
  firstFrame?: number; framed: boolean;
  /** The bond an order edit's click named: its refusal is that bond's. */
  bondId?: string;
  /** What a key meant to do, for the words of a refusal. */
  lead?: string;
  /** The added hydrogens the edit takes, by index, once that is known. */
  gone?: readonly number[];
  /** The atoms and bonds an erase takes, by id (what its press recorded), while it runs. */
  erases?: readonly string[];
}
/**
 * The atom by id and, when chosen, the hydrogen's index among the added hydrogens of `on`: the frame for a direct
 * hit (`onHydrogen`), the editor's view for a direction on the atom. A landed edit carries the index forward (`renumber`).
 */
interface Click {
  atomId: string; hydrogen?: number; on: LiveTopology["atoms"];
  /** An element key's, or a typed name's: what the atom becomes, or what the new atom on it is. */
  element?: string;
  /** A typed name's whole meaning: the element with the charge and hydrogens typed (`typed`), planned and changed as that. */
  change?: AtomChange;
  /** Pressed on one of the atom's drawn hydrogens; an element key there always makes a new atom. */
  onHydrogen?: true;
  /** The Dative Bond tool's click: a zinc is held on this atom with a dative bond. */
  dative?: true;
  /** A click of a label tool: it opens the label box on this atom, at its turn. */
  label?: true;
  /** The Eraser's click ("click"), or Delete or Backspace ("key"), which first clears the letter of an atom that has one. */
  erase?: EraseBy;
  /** What the press meant, decided once when it was made and unchangeable after. */
  meant?: Decision;
}
/**
 * A click on a drawn bond, by id: its order goes to the next one that fits, or to the `order` of a key; `dative`: the
 * Dative Bond tool's, which makes it a dative bond.
 */
interface BondClick {
  bondId: string; on: LiveTopology["atoms"]; order?: BondOrderValue; dative?: true;
  /** Erased: by the Eraser's click or a key, with the end nearer the pointer, which goes with it when both are end atoms. */
  erase?: EraseBy; litAtomId?: string; meant?: Decision;
}
type EraseBy = "click" | "key";
/** What an atom or bond does (`decide`), asked by the light, the press and the turn: clear the letter, erase these ids, or refuse. */
type Decision = { what: "letter"; same: boolean } | { what: "refused"; reason: string } |
  { what: "erase"; atoms: readonly string[]; bonds: readonly string[]; plan: Exclude<ErasePlan, { status: "refused" }> };
/** What a press that had nothing lit means: it takes nothing, and its turn can only refuse it. */
const NOTHING: Decision = { what: "refused", reason: "nothing was lit" };
/** What a press made while no shape was on show in its numbering (the model still moved) recorded: its turn clears a letter, or asks for the press again. */
const MOVING: Decision = { what: "refused", reason: "the model was still moving" };
type Queued = Click | BondClick;
const onBond = (click: Queued): click is BondClick => "bondId" in click;
/** An element key on the atom itself: the atom is what it named, and a place only says where a new one would go. */
const keyOnAtom = (click: Click) => click.element !== undefined && !click.onHydrogen;
interface Drag {
  picture: Picture; projection: Model3DProjection; index: number; moving: number[]; depth: number; from: Vec3; grab: LivePoint;
  possible: Map<number, string | undefined>; snap: SnapState;
  /** The atom whose refusal the status line says now. */
  told?: number;
  follow: Vec3; anim?: { from: Vec3; start: number };
  /** The side of the snap target the held atom takes, from where it was followed to when it snapped. */
  snapDir?: Vec3;
  /**
   * The two hydrogens that leave for the snap, worked out once when it snaps, with the held atom in its snapped place:
   * the pair lit and the pair the ring closes with, at any moment of the ease onto it.
   */
  snapPair?: readonly number[];
  /**
   * The layout of the newest frame drawn of this drag: the atoms a drop is on are those as the screen shows them, never a list made
   * at the press. Before any frame, the model's own at rest.
   */
  shown?: Model3DLayout;
  /**
   * The page's other models, worked out the first time the pointer left the held model's own box (null: none there). Their
   * atoms are snap targets past the held model's own (`JoinTargets`).
   */
  far?: JoinTargets | null;
  /** The held atom's offset from where it was pressed while snapped onto an atom of another model. */
  farGoal?: Vec3;
  /** Where the pointer was at its last move. */
  last?: LivePoint;
}
/** `atom`: what the press hit in the frame on the screen, by name: a drawn atom, or one of its hydrogens; none on a bond. */
interface Held {
  press: LiveModel3dPointer; atom?: { atomId: string; hydrogen: boolean }; click: Queued; dragged: boolean; drag?: Drag | string;
  /** An Eraser press on what an erase is taking: a release that was no drag says so, and adds nothing. */
  already?: true;
}
/**
 * The label box on an atom: `click` names it as a press did (an added hydrogen by `onHydrogen`); `text` is what it opened
 * showing and `draft` what stands in it now, `typed` once a key changed it.
 */
interface OpenBox { click: Click; serial: number; text: string; draft: string; typed: boolean; at: LivePoint }
/**
 * A commit waiting for its record to come back in the molecule; `document`: the window's right after the commit; `join`: of
 * a join of two models, which stays drawn above the others until then.
 */
interface Waiting { document?: ChemDraftDocument; follow: (click: Queued) => Queued | undefined; join?: true; erases?: readonly string[] }
/**
 * The bond a press took, or the bond or atom a key did, by id, where, and the zoom then: the next press or key within a
 * click of there means it again, though the edit moved the shape under the pointer (5.7). `touch`: a finger, which
 * leaves no hover to end it.
 */
type Target = { at: LivePoint; px: number; touch: boolean } & ({ bondId: string; atomId?: undefined } | { atomId: string; bondId?: undefined });
interface View { molecule: MoleculeObject; topology: LiveTopology; shape: LiveShape; projection: Model3DProjection }

const live = (shape: EditShape): LiveShape => ({ drawn: shape.drawn, hydrogens: shape.hydrogens, hydrogenParents: shape.hydrogenParents, hiddenHydrogens: [] });
const edit = ({ drawn, hydrogens, hydrogenParents }: LiveShape): EditShape => ({ drawn, hydrogens, hydrogenParents });
const point = (v: Vec3) => ({ x: v[0], y: v[1], z: v[2] });
const own = (shape: LiveShape, index: number) => shape.hydrogenParents.flatMap((parent, h) => parent === index ? [h] : []);

export class LiveEdit3d implements LiveModel3dEditor {
  private ticket = 0;
  private held?: Held;
  private hovered?: LiveModel3dPointer;
  private picture?: Picture;
  private job?: Job;
  /** Committed, and waiting for its record to come back in the molecule. */
  private waiting?: Waiting;
  /** The document the edits held, running and queued belong to: the one at the press, or the one an edit stored. */
  private base?: ChemDraftDocument;
  /** The newest of the model's own records that was seen in the document, or was handed out before this editor. */
  private seenStored?: Model3dReadonly<Model3dRecordV1>;
  private queue: Queued[] = [];
  private target?: Target;
  /** A dropped edit's picture is on the screen until the next frame: how a press on it reads in the model. */
  private stale?: (click: Queued) => Queued | undefined;
  /** An edit landed: until the next frame, the page may still show the numbering before it, which a press there follows into the new one. */
  private landedFollow?: (click: Queued) => Queued | undefined;
  /** The lit bond (or `hoveredZinc`), for the words said of it after the frame. */
  private lit?: string;
  private speaking = false;
  /** What the status line says of the lit bond, and its count of writes right after. */
  private said?: { bondId: string; words: string; serial: number | undefined };
  /** `nextBondOrder` asked once per bond, molecule and shape. */
  private asked?: { bondId: string; molecule: MoleculeObject; shape: LiveShape; words: string };
  /** A changed bond's note, said at its commit: the words for the next click follow it while it stands. */
  private noted?: { note: string; serial: number | undefined };
  /**
   * The status line's count of writes (`statusSerial`) right after this editor said a refusal or what an edit did: an edit
   * that lands with nothing to say clears it, if nothing was written since.
   */
  private told?: { serial: number | undefined };
  /**
   * What was lit when a refusal was said: its words stay until the light goes elsewhere. `at`: where the pointer was,
   * when the refusal was of something else: they stay only until it moves on.
   */
  private refused?: { lit: string | undefined; at?: LivePoint };
  /**
   * The words of an edit that just finished stand until the pointer goes to another atom or bond, or off the model and back
   * (`hover`): `spot`, the bond or atom under the pointer then, `at`, where it was. Nothing else is said meanwhile.
   */
  private finished?: { at: LivePoint; spot: string | undefined };

  /** The label box open on an atom, until its name is taken or given up. */
  private box?: OpenBox;
  private boxes = 0;
  /** What the zinc rules said of a carbon on an atom, once for each molecule. */
  private carbonAsked?: { atomId: string; molecule: MoleculeObject; refusal: string | undefined };
  /** What `dativeGrowthRefusal` said of an atom, once for each molecule and shape. */
  private dativeAsked?: { atomId: string; molecule: MoleculeObject; shape: LiveShape; refusal: string | undefined };
  private disposed = false;
  /** `erasePlan` asked once for each part, molecule and shape: what the Eraser lights. */
  private eraseAsked?: { key: string; molecule: MoleculeObject; shape: LiveShape; plan: ErasePlan };
  /**
   * Another tool was chosen while this editor had accepted work: it finishes that, takes nothing more and then hands the
   * model over (`retire`, `handOver`).
   */
  private retiring = false;
  /** What `raised` said last, told to the owner when it changes. */
  private wasRaised = false;
  /** Not the Select arrow's any more once retiring: a press on an atom is told to wait, not turned into the model's pull. */
  keysOnly: boolean;
  /** Bond and Dative Bond tools say what a click will do and show where a new atom goes. */
  private readonly speaks: boolean;
  private readonly tool: EditToolKind;

  constructor(private readonly host: LiveModel3dEditHost, private readonly options: LiveEditOptions) {
    const tool = options.tool ?? "bond";
    this.tool = tool;
    this.keysOnly = tool === "keys";
    this.speaks = tool === "bond" || tool === "dative";
    // An earlier record is on its way only while the document holds it: undone before the page drew it, it never comes.
    this.seenStored = host.unsaved();
    // The editor appeared on a model: a spare engine may be made after the frame, for the first edit.
    this.wantSpare();
  }

  press(pointer: LiveModel3dPointer, hit: LiveModel3dHit): boolean {
    // Never done with this editor's tool, which is not the chosen one: it is told to wait, and taken all the same.
    if (this.retiring) {
      this.say(FINISHING);
      return true;
    }
    // The Select arrow's presses are the model's own.
    if (this.keysOnly) return false;
    // A click on another atom takes the name in the first box, which goes before it in the line, and opens the next.
    this.finishLabel(true);
    // A settle on the screen stops here, so that a drag starts from the shape it reached.
    this.host.stopSettling();
    // A new edit belongs to the document as it is now, after a record that stopping stored; one pressed while another
    // runs comes after that one's commit.
    if (!this.busy()) this.base = this.options.document();
    // Another atom than the one a key took ends that aim.
    if (hit.bondId === undefined && this.target?.atomId !== hit.atomId) this.target = undefined;
    // The Eraser takes nothing twice: a press on what an erase is taking already is taken, and says so at its release.
    if (this.tool === "erase" && hit.hydrogen === undefined && this.erasing().has(hit.bondId ?? hit.atomId)) {
      const on = hit.frame.atoms;
      this.held = { press: pointer, dragged: false, already: true, click: hit.bondId !== undefined ? { bondId: hit.bondId, on } : { atomId: hit.atomId, on } };
      return true;
    }
    let click = this.read(pointer, hit);
    // The Eraser's press records what it takes now, as lit; its release only queues it.
    if (click && this.tool === "erase") click = this.recorded(click, hit, pointer, "click");
    if (hit.bondId !== undefined && this.tool !== "erase") {
      this.target = click && { bondId: hit.bondId, at: { x: pointer.x, y: pointer.y }, px: this.host.px(), touch: pointer.pointerType === "touch" };
    }
    // Taken all the same: it must not fall through to another atom or to a turn.
    if (!click) return true;
    this.held = { press: pointer, dragged: false,
      ...(hit.atomId === undefined ? {} : { atom: { atomId: hit.atomId, hydrogen: hit.hydrogen !== undefined } }),
      click };
    return true;
  }

  /** What a press or a key on `hit` names, in the numbering the model will have at its turn; none for what is gone. */
  private read(pointer: LiveModel3dPointer, hit: LiveModel3dHit): Queued | undefined {
    let click: Queued | undefined;
    if (hit.bondId === undefined) {
      click = this.clickOf(hit, pointer);
    } else {
      // The frame may show a bond that is gone, or on a dropped edit's picture one of another order.
      const now = (this.picture?.molecule ?? this.host.molecule()).bonds.find(bond => bond.id === hit.bondId);
      const seen = hit.frame.bonds.find(bond => bond.id === hit.bondId);
      click = now && (!this.stale || now.order === seen?.order) ? { bondId: hit.bondId, on: hit.frame.atoms } : undefined;
    }
    if (click && this.stale) click = this.stale(click);
    if (click && this.landedFollow) click = this.landedFollow(click);
    // On a frame still in the numbering before a commit that comes back, it follows into the new one.
    if (click && this.waiting) click = this.waiting.follow(click);
    return click;
  }

  // ── Keys ─────────────────────────────────────────────────────────────────

  /**
   * What a key acts on: what a click would take under the pointer (the atom, one of its hydrogens named by the atom, or
   * a bond), or "held" while a press is, when no key does anything. None: the key is not the model's.
   */
  keyTarget(): LiveModel3dKeyTarget | undefined {
    // Every key is the box's while it is open.
    if (this.box) return undefined;
    // A drag's atom easing back moves under the pointer as a held press does.
    if (this.held || this.picture?.back) return { kind: "held" };
    const hit = this.hovered && this.host.hit(this.hovered);
    if (!hit) return undefined;
    if (hit.bondId !== undefined) return { kind: "bond", bondId: hit.bondId };
    // A hydrogen the model adds is named by its atom, and told from it by `hydrogen`.
    return { kind: "atom", atomId: hit.atomId, ...(hit.hydrogen !== undefined ? { hydrogen: true as const } : {}) };
  }

  /**
   * A key's command on that part: an element, order or Delete edit waits its turn as a click does; anything else is only
   * told. `repeat`: a held key's repeat, which takes nothing more.
   */
  command(commandId: string, repeat = false): void {
    if (this.retiring) return this.say(FINISHING);
    if (this.box || this.picture?.back) return;
    const pointer = this.hovered;
    const hit = pointer && !this.held ? this.host.hit(pointer) : undefined;
    if (!pointer || !hit) return;
    if (DELETE_COMMANDS.includes(commandId)) return this.deleteKey(pointer, hit, repeat);
    const asked = keyEdit(commandId, hit.bondId !== undefined);
    if (!asked) return this.say(NOT_ON_MODEL, hit.bondId);
    // As a press: a settle stops here, and the edit belongs to the document as it is now.
    this.host.stopSettling();
    if (!this.busy()) this.base = this.options.document();
    const click = this.read(pointer, hit);
    if (!click) return;
    // What the key acts on stays the target until the pointer moves; a new atom on it does not take the aim.
    const id = onBond(click) ? { bondId: click.bondId } : { atomId: click.atomId };
    const aimed = this.targetAt(pointer);
    if (aimed?.bondId !== id.bondId || aimed?.atomId !== id.atomId) {
      this.target = { ...id, at: { x: pointer.x, y: pointer.y }, px: this.host.px(), touch: false };
    }
    this.queue.push({ ...click, ...asked });
    this.next();
    this.host.redraw();
  }

  /** Delete or Backspace on what is lit: what it means is decided now and recorded (`recorded`); it waits its turn as a click does. */
  private deleteKey(pointer: LiveModel3dPointer, hit: LiveModel3dHit, repeat: boolean): void {
    if (repeat) return;
    if (hit.hydrogen !== undefined) return this.say(HYDROGENS_FOLLOW);
    if (this.erasing().has(hit.bondId ?? hit.atomId)) return this.say(ALREADY_ERASING);
    this.host.stopSettling();
    if (!this.busy()) this.base = this.options.document();
    const read = this.read(pointer, hit);
    if (!read) return;
    const click = this.recorded(read, hit, pointer, "key");
    if (click.meant?.what === "letter") {
      // The atom stays, a carbon: it stays the target, so that the next key erases it though its place moved a little.
      const aimed = this.targetAt(pointer);
      if (!onBond(click) && aimed?.atomId !== click.atomId) this.target = { atomId: click.atomId, at: { x: pointer.x, y: pointer.y }, px: this.host.px(), touch: false };
    } else this.target = undefined;
    this.queue.push(click);
    this.next();
    this.host.redraw();
  }

  /** `read` as an erase of `by`, with what it takes decided now on the model as shown (`decide`), or `MOVING` where none is shown in its numbering. */
  private recorded(read: Queued, hit: LiveModel3dHit, pointer: LivePoint, by: EraseBy): Queued {
    let click: Queued;
    if (onBond(read)) {
      click = { ...read, erase: by, litAtomId: nearerEnd(hit, pointer) };
    } else {
      // The Eraser takes the atom: a direction on it means nothing (a stale one would drop it).
      const { hydrogen: _direction, ...plain } = read;
      click = { ...(read.onHydrogen ? read : plain), erase: by };
    }
    const view = this.view(true);
    const named = !onBond(click) && click.onHydrogen === true;
    click.meant = named ? NOTHING : view && sameAtoms(click.on, view.topology.atoms)
      ? this.decide(view.molecule, view.shape, eraseTarget(click), by === "key") : MOVING;
    return click;
  }

  /**
   * The one decision. A key on a bonded atom with a letter clears the letter first, where that makes a carbon (or it is one);
   * every other atom, and the Eraser's click, is erased as the flat drawing erases, which never refuses an atom for what it is.
   */
  private decide(molecule: MoleculeObject, shape: LiveShape, target: EraseTarget, key: boolean): Decision {
    if (key && "atomId" in target && toCarbonFirst(molecule, target.atomId)) {
      const { status } = elementPlan(molecule, edit(shape), target.atomId, "C", false);
      // A carbon already: its letter goes alone only where the flat drawing's own clear leaves its hydrogens as they are.
      if (status === "changes" || (status === "same" && this.keepsHydrogens(molecule, target.atomId))) return { what: "letter", same: status === "same" };
    }
    let plan: ErasePlan;
    try {
      plan = this.planFor({ molecule, shape }, target);
    } catch (error) {
      plan = { status: "refused", reason: messageOf(error) };
    }
    if (plan.status === "refused") return { what: "refused", reason: plan.reason };
    const { atoms, bonds } = erasedParts(molecule, plan);
    return { what: "erase", atoms, bonds, plan };
  }

  /** What erases in line, running or waiting for their record are taking, by id: read when asked, never kept. */
  private erasing(): Set<string> {
    const queued = this.queue.flatMap(click => click.meant?.what === "erase" ? [...click.meant.atoms, ...click.meant.bonds] : []);
    return new Set([...queued, ...this.job?.erases ?? [], ...this.waiting?.erases ?? []]);
  }

  /** `erasePlan` of `view`, asked once for each part, molecule and shape. */
  private planFor(view: Pick<View, "molecule" | "shape">, target: EraseTarget): ErasePlan {
    const key = JSON.stringify(target);
    const asked = this.eraseAsked;
    if (asked?.key === key && asked.molecule === view.molecule && asked.shape === view.shape) return asked.plan;
    const plan = erasePlan(view.molecule, edit(view.shape), target);
    this.eraseAsked = { key, molecule: view.molecule, shape: view.shape, plan };
    return plan;
  }

  bondAt(pointer: LiveModel3dPointer, frame: LiveModel3dHit["frame"]): string | undefined {
    // The label tools take atoms only: a bond is no part of them.
    if (this.tool === "label") return undefined;
    const target = this.targetAt(pointer);
    if (target) return target.bondId;
    return bondAt(frame.layout, frame.atoms, frame.bonds, pointer, 1 / this.host.px());
  }

  /** The atom a key took, while it stays the target. */
  aimedAt(pointer: LiveModel3dPointer): string | undefined {
    return this.targetAt(pointer)?.atomId;
  }

  showing(): boolean {
    // Not while an atom only eases back: the model is there again in a moment.
    return this.picture !== undefined && !this.picture.back;
  }

  working(): boolean {
    return this.job !== undefined || this.waiting !== undefined || this.showing();
  }

  viewMoved(): void {
    this.target = undefined;
  }

  move(pointer: LiveModel3dPointer): void {
    const held = this.held;
    if (!held) return;
    if (!held.dragged && Math.hypot(pointer.x - held.press.x, pointer.y - held.press.y) / this.host.px() < EDIT_CLICK_PX) return;
    // The Eraser does not sweep: a press on a part that is dragged moves nothing and erases nothing.
    if (this.tool === "erase") {
      held.dragged = true;
      return;
    }
    if (!held.dragged && onBond(held.click)) {
      // A drag from a bond turns the model, as one beside it does: the model takes the press from where it was.
      this.held = this.target = undefined;
      return this.host.turn(held.press, pointer);
    }
    if (!held.dragged) {
      held.dragged = true;
      // A press on an atom that turns into a drag does nothing with the label tools.
      if (this.tool !== "label") held.drag = this.startDrag(held);
    }
    if (typeof held.drag === "object") this.follow(held.drag, pointer);
  }

  release(lost: boolean): void {
    const held = this.held;
    this.held = undefined;
    if (!held) return;
    const drag = held.drag;
    if (lost) {
      if (typeof drag === "object") this.picture = undefined;
    } else if (!held.dragged) {
      // A press while the model moves waits for it to be still, as a click behind an edit waits for that one.
      if (held.already) this.say(ALREADY_ERASING);
      else {
        this.queue.push(this.byTool(held.click));
        this.next();
      }
    } else if (typeof drag === "string") {
      this.say(drag);
    } else if (drag) {
      const { offset } = this.offsetAt(drag, this.host.clock());
      drag.picture.shape = moved(drag.picture.shape, drag.moving, offset);
      // Where the pointer is let go decides, never whether a frame was painted: the snap is the drop's, the same answer.
      if (drag.snap.target === undefined) this.dropOrPull(drag, drag.last);
      else this.close(drag);
    }
    this.host.redraw();
  }

  /** What the tool makes of a click: a dative bond's zinc, or a label box on the atom. The Eraser's was made at its press. */
  private byTool(click: Queued): Queued {
    if (onBond(click)) return this.tool === "dative" ? { ...click, dative: true } : click;
    if (this.tool !== "dative" && this.tool !== "label") return click;
    // Neither tool uses the direction pointed at, so a click on a plain atom names no hydrogen (a stale one would drop it).
    const { hydrogen: _direction, ...plain } = click;
    const named = click.onHydrogen ? click : plain;
    return this.tool === "dative" ? { ...named, dative: true } : { ...named, label: true };
  }

  cancel(): boolean {
    return this.stop(JOIN_DROPPED);
  }

  /** As Esc; a join under way that goes says so in `joinWords`, and the other molecule stays as it was. */
  private stop(joinWords?: string): boolean {
    const joining = this.job?.kind === "join";
    const had = this.box !== undefined || this.held !== undefined || this.job !== undefined || this.queue.length > 0 ||
      (this.picture !== undefined && !this.waiting);
    this.closeBox();
    this.ticket += 1;
    const job = this.job;
    job?.abort.abort();
    this.job = undefined;
    this.held = this.target = this.landedFollow = undefined;
    this.queue = [];
    if (!this.waiting) this.drop(job?.gone);
    this.host.redraw();
    this.wantSpare();
    if (joining && joinWords && !this.disposed) this.say(joinWords);
    this.noteRaised();
    this.handOver();
    return had;
  }

  raised(): boolean {
    return this.job?.kind === "join" || this.waiting?.join === true;
  }

  /** The owner hears when the model goes above the others for a join, and back into its layer. */
  private noteRaised(): void {
    if (this.disposed) return;
    const now = this.raised();
    if (now === this.wasRaised) return;
    this.wasRaised = now;
    this.host.changed();
  }

  documentChanged(): void {
    const document = this.options.document();
    const unsaved = this.host.unsaved();
    if (unsaved && holdsRecord(document, this.host.molecule().id, unsaved)) this.seenStored = unsaved;
    const waiting = this.waiting;
    if (waiting) {
      // Still committing: what the commit stored is judged right after it.
      if (!waiting.document) return;
      if (document === waiting.document) {
        this.base = document;
        return;
      }
      // An Undo (or anything else) came before the record was back in the molecule: it never will be.
      this.giveUp();
      return;
    }
    // With nothing held or queued nothing is compared: the next press takes `base` anew.
    if (document === this.base || (!this.held && !this.busy() && !this.box)) return;
    if (!this.job && this.onlySaved(document)) {
      // A press and queued clicks go on from what was stored. A drag's picture is of the shape before: the drag goes.
      if (this.held?.dragged) {
        this.held = undefined;
        this.picture = undefined;
        this.host.redraw();
      }
      this.base = document;
      return;
    }
    // Undo, Esc or any other change: what is held, running or queued was meant for the document before. No words, but
    // for a join, whose two molecules the user may still see apart.
    this.stop(JOIN_DROPPED_CHANGED);
  }

  /** `document` is `base` with the model's newest record stored in its molecule, and nothing else changed. */
  private onlySaved(document: ChemDraftDocument): boolean {
    const base = this.base;
    const { id } = this.host.molecule();
    const before = base && moleculeIn(base, id);
    const molecule = moleculeIn(document, id);
    if (!base || !before || !molecule || !this.host.savedIn(molecule)) return false;
    // Of the molecule only the record may differ. Every patch stamps the document's time: that alone is no change.
    return sameContent(withModel3d(before, this.host.unsaved()!), molecule) && othersAsBefore(base, document, id) &&
      sameFields(base, document, ["pages", "updatedAt"]) &&
      base.pages.every((page, p) => page === document.pages[p] || sameFields(page, document.pages[p]!, ["objects"]));
  }

  hover(pointer: LiveModel3dPointer | undefined): void {
    this.hovered = pointer;
    if (this.finished && !(pointer && this.stillOn(pointer, this.finished))) this.finished = undefined;
    // The bond a click took stays the target until the pointer moves on; a finger has no hover to say so.
    if (pointer) this.targetAt(pointer);
    else if (!this.target?.touch) this.target = undefined;
    // Pointing at the model may bring back a spare gone after a minute without an edit.
    if (pointer) this.wantSpare();
  }

  /** The pointer is where an edit finished: within a click of it, or on the same atom or bond. */
  private stillOn(pointer: LiveModel3dPointer, { at, spot }: { at: LivePoint; spot: string | undefined }): boolean {
    if (Math.hypot(pointer.x - at.x, pointer.y - at.y) / this.host.px() <= EDIT_CLICK_PX) return true;
    return spot !== undefined && this.spotAt(pointer) === spot;
  }

  /** The bond or atom under the pointer, by id. */
  private spotAt(pointer: LiveModel3dPointer): string | undefined {
    const hit = this.host.hit(pointer);
    return hit?.bondId ?? hit?.atomId;
  }

  moleculeChanged(landed: boolean, own = false): void {
    // The model's own record back changes nothing a held press or a queued click was read in.
    if (own && !this.job && !this.waiting) return this.wantSpare();
    const waiting = this.waiting;
    if (waiting) {
      this.waiting = undefined;
      this.picture = undefined;
      if (!landed) this.host.land(undefined);
      else this.landedFollow = waiting.follow;
    }
    if (landed) {
      // The next queued click starts from what this edit stored.
      this.base = waiting?.document ?? this.options.document();
      this.next();
    } else {
      this.stop(JOIN_DROPPED_CHANGED);
      // An Undo or another change: the lit bond's words may be said of it anew.
      this.refused = this.finished = undefined;
    }
    this.noteRaised();
    this.wantSpare();
  }

  dispose(): void {
    // Another tool or tab: the words of a lit bond go with its light, if still the line's own.
    this.lit = undefined;
    this.finished = undefined;
    this.speak();
    this.target = undefined;
    this.disposed = true;
    this.options.tools.spare?.end();
    this.stop();
    if (this.waiting) this.host.land(undefined);
    this.waiting = undefined;
    this.picture = undefined;
    this.base = undefined;
  }

  frame(now: number): { layout: Model3DLayout; topology: LiveTopology; bonds: MoleculeObject["bonds"]; moving: boolean } | undefined {
    this.stale = this.landedFollow = undefined;
    // A click waiting for the model to be still: it is now. Not inside the frame being drawn.
    if (this.queue.length && !this.job && !this.waiting && this.host.atRest()) queueMicrotask(() => this.next());
    const picture = this.picture;
    if (!picture) return undefined;
    let moving = false;
    let shape = picture.shape;
    const drag = this.held?.drag;
    if (typeof drag === "object" && drag.picture === picture) {
      const at = this.offsetAt(drag, now);
      shape = moved(shape, drag.moving, at.offset);
      moving = at.moving;
    }
    let coords = recordCoords(shape, picture.topology);
    if (picture.back) {
      const k = this.host.reducedMotion() ? 1 : smootherstep((now - picture.back.start) / BACK_MS);
      if (k >= 1) {
        this.picture = undefined;
        return undefined;
      }
      const from = picture.back.from;
      coords = coords.map((value, i) => value + (1 - k) * (from[i]! - value));
      moving = true;
    }
    const layout = layoutOf(picture, coords);
    if (typeof drag === "object" && drag.picture === picture) drag.shown = layout;
    const job = this.job;
    if (job && !job.framed && picture.molecule !== job.molecule) {
      job.framed = true;
      job.firstFrame = performance.now() - job.started;
    }
    return { layout, topology: picture.topology, bonds: picture.molecule.bonds, moving };
  }

  marks(frame: LiveModel3dHit["frame"]): LiveModel3dEditMarks | undefined {
    // No light for a tool that is no longer the chosen one.
    if (this.retiring) return undefined;
    // The Eraser lights what its click takes, and nothing else.
    if (this.tool === "erase") return this.eraseMarks(frame);
    const { layout } = frame;
    const drag = this.held?.drag;
    const lit = typeof drag === "object" ? undefined : this.litBond();
    const zinc = this.speaks && lit === undefined && typeof drag !== "object" ? this.hoveredZinc() : undefined;
    // Only a tool that clicks says what the click will do; the Select arrow and the label tools light quietly.
    const spoken = this.speaks ? lit ?? zinc : undefined;
    if (spoken !== this.lit || spoken !== undefined) {
      this.lit = spoken;
      // Words after the frame, not inside it.
      if (!this.speaking) {
        this.speaking = true;
        queueMicrotask(() => { this.speaking = false; this.speak(); });
      }
    }
    if (typeof drag === "object") return this.dragMarks(drag, layout);
    if (lit !== undefined) return this.bondMarks(lit, frame);
    // The atom a key took stays lit where the model settled it to, in place of what the pointer is on now.
    const aimed = this.hovered && this.aimedAt(this.hovered);
    const ring = aimed === undefined ? undefined : drawnAt(layout, frame.atoms.findIndex(atom => atom.id === aimed));
    const light = ring && { rings: [{ x: ring.x, y: ring.y, radius: ring.radius + 3 * this.host.px(), held: false }] };
    if (zinc !== undefined) return light;
    if (!this.speaks || this.held || this.picture || this.job || !this.hovered) return light;
    const hit = this.host.hit(this.hovered);
    const view = hit?.atomId !== undefined && this.view();
    if (!view || view.shape.hiddenHydrogens.length || !sameAtoms(hit.frame.atoms, view.topology.atoms)) return light;
    const click = this.clickOf(hit as AtomHit, this.hovered, view);
    const index = view.molecule.atoms.findIndex(candidate => candidate.id === click.atomId);
    const dative = this.tool === "dative";
    // A zinc is held where the atom has room: a hydrogen's place is none of it.
    const h = dative || unsure(click, view) ? undefined : placeIn(click, view);
    const drawn = drawnAt(layout, index);
    if ((h === undefined && !dative) || !drawn) return light;
    const full = whole(view.shape);
    const from = at(full, index);
    const length = bondLength(view.molecule.atoms[index]!.element, dative ? "Zn" : "C", "single") ?? (dative ? 2 : 1.5);
    const way = h === undefined ? openWay(view, index) : unit(sub(at(full, view.molecule.atoms.length + h), from));
    const to = view.projection.project(point(add(from, way, length)));
    return { ...light, arrow: { from: { x: drawn.x, y: drawn.y }, to: { x: to.x, y: to.y }, ...(dative ? { dashed: true as const } : {}) } };
  }

  /**
   * Under the pointer, exactly what the Eraser's click takes (`erasePlan` of the model as shown): the atoms with their
   * hydrogens and the bonds. Nothing on a hydrogen, on what an erase in line takes, or where the plan refuses; the model's
   * own light never shows meanwhile.
   */
  private eraseMarks(frame: LiveModel3dHit["frame"]): LiveModel3dEditMarks | undefined {
    const pointer = this.hovered;
    const hit = pointer && !this.held?.dragged ? this.host.hit(pointer) : undefined;
    if (!pointer || !hit) return undefined;
    const none: LiveModel3dEditMarks = { rings: [] };
    // The shape on the screen, settling or not: a press stops the settle and takes it. Where a press would be refused for the
    // whole molecule (a drawing turned on the page), nothing is lit: no light promises what it won't do.
    const view = this.view(true);
    if (hit.hydrogen !== undefined || this.erasing().has(hit.bondId ?? hit.atomId) || !view || !sameAtoms(hit.frame.atoms, view.topology.atoms) ||
      this.wholeRefusal(view.molecule, view.shape)) return none;
    const { molecule, shape, topology } = view;
    const decision = this.decide(molecule, shape, hit.bondId !== undefined ? { bondId: hit.bondId, litAtomId: nearerEnd(hit, pointer) } : { atomId: hit.atomId }, false);
    if (decision.what !== "erase") return none;
    const { layout } = frame;
    return eraseLight(molecule, decision, {
      atom: index => drawnAt(layout, index),
      hydrogens: index => own(shape, index).flatMap(h => layout.atoms.find(each => topology.engineAtom[Number(each.id)] === topology.drawnCount + h) ?? [])
    }, this.host.px());
  }

  // ── Bonds: the target, its light and its words ───────────────────────────

  /**
   * The bond or atom that stays the target, while the pointer stays within a click of there, the zoom is the same and it
   * is there (the model moved or turned, and the document changed, end it where they happen). Page units: a scroll moves
   * the pointer across them.
   */
  private targetAt(pointer: LivePoint): Target | undefined {
    const target = this.target;
    if (!target) return undefined;
    const px = this.host.px();
    const there = [this.picture?.molecule, this.host.molecule()].some(molecule => target.bondId !== undefined
      ? molecule?.bonds.some(bond => bond.id === target.bondId) : molecule?.atoms.some(atom => atom.id === target.atomId));
    if (px === target.px && there && Math.hypot(pointer.x - target.at.x, pointer.y - target.at.y) / px <= EDIT_CLICK_PX) return target;
    this.target = undefined;
    return undefined;
  }

  /** The bond pressed, the target, or the bond under the hover; never during a drag. */
  private litBond(): string | undefined {
    const held = this.held;
    if (held) return !held.dragged && onBond(held.click) ? held.click.bondId : undefined;
    const pointer = this.hovered;
    if (!pointer) return this.target?.bondId;
    return this.host.hit(pointer)?.bondId;
  }

  /**
   * Under the hover, an atom the click can't be made on, as `ZINC_ATOM` (the Bond tool: the zinc rules refuse the carbon) or
   * `DATIVE_ATOM` (the Dative Bond tool: it has no lone pair to give) and its id: the words say why.
   */
  private hoveredZinc(): string | undefined {
    if (this.held || !this.hovered) return undefined;
    const atomId = this.host.hit(this.hovered)?.atomId;
    if (atomId === undefined) return undefined;
    if (this.tool === "dative") return this.dativeRefusal(atomId) ? DATIVE_ATOM + atomId : undefined;
    return this.carbonRefusal(this.host.molecule(), atomId) ? ZINC_ATOM + atomId : undefined;
  }

  /** Why the zinc rules refuse a carbon on the atom: asked as the growth asks them, of the drawing with the carbon, once for each molecule. */
  private carbonRefusal(molecule: MoleculeObject, atomId: string): string | undefined {
    if (!hasZinc(molecule)) return undefined;
    const asked = this.carbonAsked;
    if (asked?.atomId === atomId && asked.molecule === molecule) return asked.refusal;
    let refusal: string | undefined;
    try {
      refusal = zincEditProblem(molecule, sketchGrowth(molecule, atomId, "C").molecule);
    } catch {
      // Not told from the drawing: the click says.
    }
    this.carbonAsked = { atomId, molecule, refusal };
    return refusal;
  }

  /** Why the Dative Bond tool can't put a zinc on the atom, asked once for each molecule and shape. */
  private dativeRefusal(atomId: string, rest = this.host.atRest()): string | undefined {
    if (!rest) return undefined;
    const asked = this.dativeAsked;
    if (asked?.atomId === atomId && asked.molecule === rest.molecule && asked.shape === rest.shape) return asked.refusal;
    const refusal = dativeGrowthRefusal(rest.molecule, edit(rest.shape), atomId);
    this.dativeAsked = { atomId, molecule: rest.molecule, shape: rest.shape, refusal };
    return refusal;
  }

  /** What the status line says of the atom lit by `hoveredZinc`. */
  private atomWords(rest: LiveModel3dAtRest, spoken: string): string | undefined {
    if (!spoken.startsWith(DATIVE_ATOM)) return this.carbonWords(rest.molecule, spoken);
    const atomId = spoken.slice(DATIVE_ATOM.length);
    const refusal = this.dativeRefusal(atomId, rest);
    const index = rest.molecule.atoms.findIndex(atom => atom.id === atomId);
    return refusal && index >= 0 ? noZincSentence(dativeWords(nameOf(rest.molecule, index), "").cantPut, nameOf(rest.molecule, index),
      rest.molecule.atoms[index]!.element, refusal) : undefined;
  }

  /** What the status line says of the atom a `hoveredZinc` lit for the Bond tool; undefined for a bond, or an atom the rules now take. */
  private carbonWords(molecule: MoleculeObject, spoken: string): string | undefined {
    const atomId = spoken.startsWith(ZINC_ATOM) ? spoken.slice(ZINC_ATOM.length) : undefined;
    const reason = atomId === undefined ? undefined : this.carbonRefusal(molecule, atomId);
    return reason && editStatus("grow", reason, { atom: nameOf(molecule, molecule.atoms.findIndex(atom => atom.id === atomId)) });
  }

  /** The whole bond lit, and no atom ring or growth arrow: a click takes the bond. */
  private bondMarks(bondId: string, { layout, atoms, bonds }: LiveModel3dHit["frame"]): LiveModel3dEditMarks {
    const bond = bonds.find(candidate => candidate.id === bondId);
    // By id: the frame's atoms may be in another order than the drawing's.
    const [from, to] = bond ? [bond.fromAtomId, bond.toAtomId].map(id => drawnAt(layout, atoms.findIndex(atom => atom.id === id))) : [];
    if (!from || !to) return { rings: [] };
    return { bond: { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, ...(this.held ? {} : { lit: true as const }) }, rings: [] };
  }

  /**
   * The status line says once what a click on the lit bond will do, when the bond or that changes, and only of the
   * model at rest: after a click the words follow to the next order once it is stored. They go with the light, if
   * nobody wrote since.
   */
  private speak(): void {
    // What an edit just said stands: the next thing is said once the pointer moves on.
    if (this.finished) return;
    const bondId = this.lit;
    if (this.refused) {
      const { lit, at } = this.refused;
      const moved = at && this.hovered && Math.hypot(this.hovered.x - at.x, this.hovered.y - at.y) / this.host.px() > EDIT_CLICK_PX;
      if (lit === bondId && !moved) return;
      this.refused = undefined;
    }
    const said = this.said;
    if (bondId === undefined) {
      this.said = undefined;
      if (said && said.serial === this.host.statusSerial?.()) this.host.status("");
      return;
    }
    // A finger has no hover: it is told at its press.
    const held = this.held;
    if (this.disposed || this.busy() || this.picture || (held && (held.dragged || held.press.pointerType !== "touch"))) {
      // Not this bond's words yet, and the line still holds another's (an edit of it runs): no words until they can be known.
      if (said && said.bondId !== bondId) {
        this.said = undefined;
        if (said.serial === this.host.statusSerial?.()) this.host.status("");
      }
      return;
    }
    const rest = this.host.atRest();
    const zinc = rest && this.atomWords(rest, bondId);
    if (!rest || (!zinc && !rest.molecule.bonds.some(bond => bond.id === bondId))) return;
    const asked = this.asked;
    let words: string;
    if (zinc) words = zinc;
    else if (this.tool === "bond" && ordinaryToZinc(rest.molecule, bondId)) words = this.zincWords(rest, bondId);
    else if (asked?.bondId === bondId && asked.molecule === rest.molecule && asked.shape === rest.shape) {
      words = asked.words;
    } else {
      try {
        words = this.tool === "dative" ? dativeClickWords(dativePlan(rest.molecule, edit(rest.shape), bondId), bondName(rest.molecule, bondId))
          : bondClickWords(nextBondOrder(rest.molecule, edit(rest.shape), bondId));
      } catch (error) {
        words = editStatus("order", messageOf(error));
      }
      this.asked = { bondId, molecule: rest.molecule, shape: rest.shape, words };
    }
    if (said?.bondId === bondId && said.words === words) return;
    const noted = this.noted;
    this.noted = undefined;
    const serial = this.host.statusSerial?.();
    // A changed bond's note still standing stays in front.
    this.host.status(noted && noted.serial === serial ? `${noted.note} ${words}` : words);
    this.said = { bondId, words, serial: this.host.statusSerial?.() };
  }

  /** What the Bond tool says of an ordinary bond to the zinc: the Dative Bond tool's own question decides what helps. */
  private zincWords(rest: LiveModel3dAtRest, bondId: string): string {
    const { molecule } = rest;
    const plan = dativePlan(molecule, edit(rest.shape), bondId);
    const bond = molecule.bonds.find(each => each.id === bondId)!;
    const ends = [bond.fromAtomId, bond.toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id));
    const partner = ends.find(i => molecule.atoms[i]!.element !== "Zn") ?? ends[0]!;
    return zincBondWords(plan.status === "refused" ? plan.reason : undefined, nameOf(molecule, partner), molecule.atoms[partner]!.element);
  }

  /**
   * A spare engine for the next edit, made off the press path and only while nothing here works: no press held, no
   * edit running, waiting or queued, no picture, and no engine working for the model (it would slow the settle).
   */
  private wantSpare(): void {
    // A closed panel leaves this editor working on the page, so the lease stays until the editor itself goes.
    if (!this.disposed) this.options.tools.spare?.want(this.quiet);
  }

  private readonly quiet = (): boolean =>
    !this.disposed && !this.held && !this.busy() && !this.picture && this.host.engineIdle();

  // ── Clicks: a carbon ─────────────────────────────────────────────────────

  /** An edit runs, waits for its record, or is queued. */
  private busy(): boolean {
    return this.job !== undefined || this.waiting !== undefined || this.queue.length > 0;
  }

  /**
   * The model's own record is still on its way to the molecule: put off by the window, or stored and not drawn yet. One
   * seen in the document and gone again (an Undo before the page drew it) never comes, nor is one from before this
   * editor waited for unless the document holds it, or the window still holds it back.
   */
  private comingBack(): boolean {
    const unsaved = this.host.unsaved();
    return unsaved !== undefined &&
      (unsaved !== this.seenStored || this.options.putOff?.() === true || holdsRecord(this.options.document(), this.host.molecule().id, unsaved));
  }

  private next(): void {
    // An edit is made from the molecule, so it waits for that record; with a box open, nothing goes on until it ends.
    if (!(this.job || this.waiting || this.box || this.comingBack())) {
      const click = this.queue.shift();
      if (click?.erase) this.eraseAt({ ...click, erase: click.erase });
      else if (click && onBond(click)) this.order(click);
      else if (click?.label) this.openBox(click);
      else if (click?.element !== undefined) this.element({ ...click, element: click.element });
      else if (click) this.grow(click);
    }
    this.handOver();
  }

  // ── Another tool chosen ──────────────────────────────────────────────────

  /**
   * Another tool was chosen (`LiveModel3dEditor.retire`). A box still open takes its name, as leaving it does; what is
   * accepted (a name, a click or key, running or queued) is finished first with this editor's own tool. What is not
   * (a press held, the light and its words) ends now. Nothing here takes a click or key meanwhile: it is told to wait.
   */
  retire(): boolean {
    if (this.disposed) return false;
    this.finishLabel(true);
    if (!this.busy()) return false;
    if (!this.retiring) {
      this.retiring = true;
      this.keysOnly = false;
      this.release(true);
      this.lit = this.finished = this.target = undefined;
      this.speak();
      this.host.redraw();
    }
    return true;
  }

  /** A retiring editor with nothing left to finish gives the model to the next tool's editor. */
  private handOver(): void {
    if (this.retiring && !this.disposed && !this.busy()) this.host.retired();
  }

  // ── The label box ────────────────────────────────────────────────────────

  /** The box on the atom a label tool's click named, at its turn: showing the atom's name and charge, selected. */
  private openBox(click: Click): void {
    const ready = this.ready();
    if (ready === STILL_MOVING) return void this.queue.unshift(click);
    if (typeof ready === "string") {
      this.say(editStatus("element", ready, {}, "Can't change this atom"));
      return this.next();
    }
    const { rest } = ready;
    const atom = rest.molecule.atoms.find(each => each.id === click.atomId);
    // Named in a numbering the model does not have (the page has not drawn it yet): dropped, never put somewhere else.
    const at = atom && !unsure(click, rest) ? this.boxPlace(click, rest) : undefined;
    if (!atom || !at) {
      this.wantSpare();
      return this.next();
    }
    // An added hydrogen opens empty: what is typed there becomes a new atom in its place.
    const text = click.onHydrogen ? "" : labelBoxText(rest.molecule, atom);
    this.base = this.options.document();
    this.boxes += 1;
    this.box = { click, serial: this.boxes, text, draft: text, typed: false, at };
    this.host.changed();
  }

  /** Where the box stands: the atom, or the hydrogen it was opened on, as the page draws them now. */
  private boxPlace(click: Click, rest: LiveModel3dAtRest): LivePoint | undefined {
    const index = rest.molecule.atoms.findIndex(atom => atom.id === click.atomId);
    const parent = drawnAt(rest.layout, index);
    if (click.hydrogen === undefined || !parent) return parent && { x: parent.x, y: parent.y };
    const { drawnCount, engineAtom } = rest.topology;
    const drawn = rest.layout.atoms.find(each => engineAtom[Number(each.id)] === drawnCount + click.hydrogen!);
    return drawn ? { x: drawn.x, y: drawn.y } : { x: parent.x, y: parent.y };
  }

  labelBox(): LiveModel3dLabelBox | undefined {
    const box = this.box;
    if (!box) return undefined;
    const rest = this.host.atRest();
    const at = (rest && this.boxPlace(box.click, rest)) ?? box.at;
    box.at = at;
    return { serial: box.serial, atomId: box.click.atomId, text: box.text, at, font: nativeDrawingStyleFromObjectStyle(this.host.molecule().style) };
  }

  labelDraft(text: string): void {
    const box = this.box;
    if (!box) return;
    box.draft = text;
    box.typed = true;
  }

  /** The box ends: its name is taken as a click in the line, or given up. Nothing typed, or the same text, changes nothing. */
  finishLabel(take: boolean): void {
    const box = this.box;
    if (!box) return;
    this.closeBox();
    if (take && box.typed) this.typed(box.click, box.draft);
    this.host.redraw();
  }

  /** What was typed on the atom, read by the app's own readers: a refusal is said at once; a name waits its turn like a key. */
  private typed(click: Click, text: string): void {
    const read = typedAtom(text);
    if (read.status === "blank") return void this.next();
    if (read.status === "refused") {
      this.say(read.reason);
      return void this.next();
    }
    const { element, charge, hydrogens } = read;
    const change: AtomChange = { element, typed: true, ...(charge === undefined ? {} : { charge }), ...(hydrogens === undefined ? {} : { hydrogens }) };
    // The press that opened the box, as it was; a click on it is its own again at this turn.
    const { label: _label, ...named } = click;
    this.queue.unshift({ ...named, element, change });
    this.next();
  }

  private closeBox(): void {
    if (!this.box) return;
    this.box = undefined;
    this.host.changed();
  }

  /** A carbon on the atom, or an element key's new atom. */
  private grow(click: Click): void {
    const begun = this.begin("grow");
    if (typeof begun === "string") {
      if (begun === STILL_MOVING) return void this.queue.unshift(click);
      this.say(editStatus("grow", begun));
      return this.next();
    }
    const { job, rest, camera } = begun;
    const index = rest.molecule.atoms.findIndex(atom => atom.id === click.atomId);
    if (index < 0) return this.refuse(job, editStatus("grow", "the atom is gone"));
    const names = { atom: nameOf(rest.molecule, index) };
    const dative = click.dative === true;
    // The Dative Bond tool puts a zinc on the atom, held by a dative bond: the Bond tool's clicks are carbons.
    const element = dative ? "Zn" : click.element;
    const charge = dative ? ZINC_CHARGE : click.change?.charge;
    const words = element === undefined ? undefined : elementWords(names.atom, element, charge);
    const dativeSaid = dativeWords(names.atom, "");
    job.lead = dative ? dativeSaid.cantPut : words?.cantAdd;
    if (dative) {
      // Known before anything runs: carbon has no lone pair to give.
      const refusal = dativeGrowthRefusal(rest.molecule, edit(rest.shape), click.atomId);
      if (refusal) {
        this.job = undefined;
        this.say(noZincSentence(dativeSaid.cantPut, names.atom, rest.molecule.atoms[index]!.element, refusal));
        this.wantSpare();
        return this.next();
      }
    }
    const page = job.document.pages.find(candidate => candidate.objects.includes(rest.molecule));
    // Named in a numbering the model does not have (the page has not drawn it yet): dropped, never put somewhere else.
    if (unsure(click, rest)) {
      this.job = undefined;
      this.wantSpare();
      return this.next();
    }
    // No hydrogen of the donor goes for a dative bond: it has no place of its own to take.
    const place = dative ? undefined : placeIn(click, rest);
    job.gone = place === undefined ? [] : [place];
    void growCarbon({
      ...(element === undefined ? {} : { element }),
      ...(charge === undefined ? {} : { charge }), ...(dative ? { dative: true as const } : {}),
      molecule: rest.molecule, shape: edit(rest.shape), atomId: click.atomId, ...(place === undefined ? {} : { place }),
      tools: this.options.tools, signal: job.abort.signal, timeLimitMs: this.options.timeLimitMs, settle: true,
      // A place whose drawing stays on the page comes first, then one that fits it once moved back whole.
      ...(page ? { page } : {}),
      referred: referredIn(job.document, rest.molecule.id), reserved: reservedFor(job, rest.molecule),
      onStart: start => this.show(job, rest, camera, start)
    }).then(result => {
      if (!this.current(job)) return;
      if (result.status === "refused") return this.refuse(job, editStatus("grow", result.reason, names, job.lead));
      const note = result.note && (words ? SHAPE_NOTE : GROWN_NOTE)[result.note];
      this.land(job, rest, {
        label: dative ? "Add dative bond in 3D" : words ? "Add an atom" : "Add atom in 3D", structure: true,
        molecule: result.molecule, shape: live(result.settled ?? result.shape),
        from: live(result.shape), anchors: rest.molecule.atoms.map((_, i) => i), settleOn: result.settleOn, gone: job.gone,
        declared: result.declared,
        ...(result.from ? { grownFrom: result.from } : {}),
        ...(dative ? { done: dativeSaid.zincAdded } : words ? { done: words.added } : {}), ...(note ? { note } : {})
      });
    }).catch(error => this.failed(job, "grow", error));
  }

  /** An element key at its turn: what the element makes of the atom as the model has it now. */
  private element(click: Click & { element: string }): void {
    const ready = this.ready();
    if (ready === STILL_MOVING) return void this.queue.unshift(click);
    const { molecule } = typeof ready === "string" ? { molecule: this.host.molecule() } : ready.rest;
    const index = molecule.atoms.findIndex(atom => atom.id === click.atomId);
    const name = index < 0 ? "this atom" : nameOf(molecule, index);
    const words = elementWords(name, click.element, click.change?.charge);
    let plan: ElementPlan;
    if (typeof ready === "string" || index < 0) {
      plan = { status: "refused", reason: typeof ready === "string" ? ready : "the atom is gone" };
    } else {
      try {
        plan = elementPlan(molecule, edit(ready.rest.shape), click.atomId, click.change ?? click.element, click.onHydrogen === true);
      } catch (error) {
        plan = { status: "refused", reason: messageOf(error) };
      }
      if (plan.status === "adds") return this.grow(click);
      if (plan.status === "changes") return this.change(click, name, ready.rest, ready.camera);
    }
    // Nothing is stored, and what waits behind goes on.
    this.say(plan.status === "refused"
      ? editStatus("element", plan.reason, { atom: name }, click.onHydrogen ? words.cantAdd : words.cantChange) : words.already);
    this.wantSpare();
    this.next();
  }

  /** The atom becomes the element, and the shape settles again. */
  private change(click: Click & { element: string }, name: string, rest: LiveModel3dAtRest, camera: EditCamera, done?: string, cleared?: MoleculeObject): void {
    const job = this.jobFor("element", rest.molecule);
    const words = elementWords(name, click.element, click.change?.charge);
    job.lead = words.cantChange;
    void changeElement({
      molecule: rest.molecule, shape: edit(rest.shape), atomId: click.atomId, element: click.change ?? click.element, tools: this.options.tools,
      signal: job.abort.signal, timeLimitMs: this.options.timeLimitMs, settle: true, referred: referredIn(job.document, rest.molecule.id),
      reserved: reservedFor(job, rest.molecule), onStart: start => this.show(job, rest, camera, start)
    }).then(result => {
      if (!this.current(job)) return;
      if (result.status === "refused") return this.refuse(job, editStatus("element", result.reason, { atom: name }, job.lead));
      job.gone = result.gone;
      const { changedElement } = result.declared as DeclaredChange & { changedElement?: { marksGone: readonly string[] } };
      const note = [result.note && SHAPE_NOTE[result.note], changedElement?.marksGone.length ? MARK_GONE : undefined]
        .filter(Boolean).join(" ");
      this.land(job, rest, {
        // A typed name is named as the flat drawing names a relabel.
        label: click.change?.typed ? "Edit Atom Label" : "Change element", structure: true,
        // A first Delete clears the label: the atom is a plain carbon, as the flat drawing leaves it, and its letter does not show.
        molecule: cleared ? withoutLetter(result.molecule, click.atomId) : result.molecule, shape: live(result.settled ?? result.shape),
        from: live(result.shape), anchors: unmoved(rest.shape, result.shape), settleOn: result.settleOn, gone: result.gone,
        declared: result.declared, ...(result.mirrored ? { mirrored: result.mirrored } : {}), ...(cleared ? { cleared: { id: click.atomId, flat: cleared } } : {}),
        done: done ?? words.changed, ...(note ? { note } : {})
      });
    }).catch(error => this.failed(job, "element", error));
  }

  /**
   * An erase at its turn: the same decision on the molecule as it is now, held to what the press recorded. A letter that can't
   * be cleared any more never becomes an erase; one that came meanwhile is cleared (the smaller change); an erase that would
   * take what was not lit takes nothing. What goes is the flat drawing's delete (`erase`), or the whole object (`eraseAll`).
   */
  private eraseAt(click: Queued & { erase: EraseBy }): void {
    const ready = this.ready();
    if (ready === STILL_MOVING) return void this.queue.unshift(click);
    const molecule = typeof ready === "string" ? this.host.molecule() : ready.rest.molecule;
    const skip = (words: string) => {
      this.say(words);
      this.wantSpare();
      this.next();
    };
    const index = onBond(click) ? -1 : molecule.atoms.findIndex(atom => atom.id === click.atomId);
    if (onBond(click) ? !molecule.bonds.some(bond => bond.id === click.bondId) : index < 0) return skip(click.erase === "key" ? KEY_PART_NOT_LIT : PRESS_PART_NOT_LIT);
    const name = onBond(click) ? bondName(molecule, click.bondId) : nameOf(molecule, index);
    const lead = onBond(click) ? `Can't erase the bond ${name}` : `Can't erase ${name}`;
    if (typeof ready === "string") return skip(editStatus("erase", ready, {}, lead));
    if (!onBond(click) && click.onHydrogen) return skip(HYDROGENS_FOLLOW);
    const { rest, camera } = ready;
    const meant = click.meant ?? NOTHING;
    const target = eraseTarget(click);
    const now = this.decide(molecule, rest.shape, target, click.erase === "key");
    if (meant.what === "letter" && now.what !== "letter") return skip(letterGone(name));
    if (now.what === "refused") return skip(editStatus("erase", now.reason, onBond(click) ? {} : { atom: name }, lead));
    const lit = meant.what === "erase" ? [...meant.atoms, ...meant.bonds] : [];
    const moreThanLit = () => skip(`${lead}: it would take more than was lit when it was pressed.`);
    // Pressed while no shape was on show: one atom's letter goes (the smallest change there is), an erase waits for another press.
    if (now.what === "letter") return (meant.what === "refused" && meant !== MOVING) || onBond(click) ? moreThanLit() : this.clearLetter(click, now.same, name, rest, camera, skip);
    if (meant === MOVING) return skip(STILL_MOVING_ERASE(click.erase === "key"));
    const goes = [...now.atoms, ...now.bonds];
    if (goes.some(id => !lit.includes(id))) return moreThanLit();
    const { plan } = now;
    const job = this.jobFor("erase", molecule);
    job.lead = lead;
    job.erases = goes;
    if (plan.status === "empties") return this.eraseAll(rest, target, name, job);
    const erased = { atoms: plan.atoms, bonds: plan.bonds };
    void erase({
      molecule, shape: edit(rest.shape), target, tools: this.options.tools, signal: job.abort.signal, timeLimitMs: this.options.timeLimitMs,
      settle: true, onStart: start => this.show(job, rest, camera, start)
    }).then(result => {
      if (!this.current(job)) return;
      if (result.status === "refused") return this.refuse(job, editStatus("erase", result.reason, onBond(click) ? {} : { atom: name }, job.lead));
      job.gone = result.gone;
      const note = result.note && SHAPE_NOTE[result.note];
      this.land(job, rest, {
        label: plan.cuts ? "Cut in two" : "Erase", structure: true, molecule: result.molecule, shape: live(result.settled ?? result.shape),
        from: live(result.shape), anchors: [], settleOn: result.settleOn, gone: result.gone, declared: result.declared, erased,
        done: erasedWords(molecule, target, plan.cuts, result.declared, result.molecule), ...(note ? { note } : {})
      });
    }).catch(error => this.failed(job, "erase", error));
  }

  /** Delete on a labeled atom with bonds, as the flat drawing's (`applyNativeAtomLabelClearTarget`): it is a plain carbon, `same`: only its letter goes. */
  private clearLetter(click: Click & { erase: EraseBy }, same: boolean, name: string, rest: LiveModel3dAtRest, camera: EditCamera, skip: (words: string) => void): void {
    const { erase: _erase, meant: _meant, ...atom } = click;
    const flat = this.flatCleared(rest.molecule, this.base ?? this.options.document(), click.atomId);
    if (!flat) return skip(editStatus("element", "the drawing would not clear the label", { atom: name }, elementWords(name, "C").cantChange));
    const carbon = { ...atom, element: "C" };
    if (same) this.letterGoes(carbon, name, rest, flat);
    else this.change(carbon, name, rest, camera, toCarbonWords(name), flat);
  }

  /** Whether the flat drawing's clear of `atomId`'s letter leaves the hydrogens drawn on it as they are (a stated count goes with the letter). */
  private keepsHydrogens(molecule: MoleculeObject, atomId: string): boolean {
    const flat = this.flatCleared(molecule, this.base ?? this.options.document(), atomId);
    const index = molecule.atoms.findIndex(atom => atom.id === atomId);
    try {
      return flat !== undefined && drawnHydrogenCounts(flat)[index] === drawnHydrogenCounts(molecule)[index];
    } catch { return false; }
  }

  /** The atom as the flat drawing's first Delete leaves it, with the molecule around it: none where that drawing leaves it as it is. */
  private flatCleared(molecule: MoleculeObject, document: ChemDraftDocument, atomId: string): MoleculeObject | undefined {
    // The molecule as given (a picture's may not be the document's object) stands in its place in the document.
    const page = document.pages.find(candidate => candidate.objects.some(object => object.id === molecule.id));
    if (!page) return undefined;
    const target = { kind: "atom", atomId, distanceToPointer: 0, objectId: molecule.id } as unknown as NativeMoleculeDeleteTarget;
    const put = { ...document, pages: document.pages.map(candidate => candidate !== page ? candidate
      : { ...page, objects: page.objects.map(object => object.id === molecule.id ? molecule : object) }) };
    const cleared = applyNativeAtomLabelClearTarget(put, target, page.id);
    const done = cleared === put ? undefined : cleared.pages.find(candidate => candidate.id === page.id)?.objects.find(object => object.id === molecule.id);
    return done?.type === "molecule" ? done : undefined;
  }

  /** The letter of a carbon drawn with it goes: the drawing is the flat drawing's, and the shape of the model is the one it has. */
  private letterGoes(click: Click & { element: string }, name: string, rest: LiveModel3dAtRest, flat: MoleculeObject): void {
    const job = this.jobFor("element", rest.molecule);
    job.lead = elementWords(name, "C").cantChange;
    this.land(job, rest, {
      label: "Clear atom label", structure: true, molecule: flat, shape: rest.shape, from: rest.shape, anchors: unmoved(rest.shape, edit(rest.shape)),
      settleOn: false, declared: { addedCarbons: [], addedBonds: [] }, cleared: { id: click.atomId, flat, same: true }, done: toCarbonWords(name)
    });
  }

  /**
   * The molecule's last atom, or the last bond with its atoms: the object goes, by the flat drawing's own delete, with the
   * marks its atoms owned, as one Undo step. The engine has nothing to do; the model goes with its object.
   */
  private eraseAll(rest: LiveModel3dAtRest, target: EraseTarget, name: string, job: Job): void {
    const { document } = job;
    const id = rest.molecule.id;
    const notKept = (reason: string) => this.refuse(job, editStatus("erase", reason, {}, job.lead));
    if (objectsWithId(document, id) !== 1) return notKept(SAME_ID);
    const page = document.pages.find(candidate => candidate.objects.includes(rest.molecule));
    if (!page) return notKept("the molecule is not on a page");
    const flat = ("atomId" in target ? { kind: "atom", atomId: target.atomId, distanceToPointer: 0, objectId: id }
      : { kind: "bond", bondId: target.bondId, terminalAtomId: target.litAtomId, distanceToPointer: 0, objectId: id }) as unknown as NativeMoleculeDeleteTarget;
    const stored = applyNativeMoleculeDeleteTarget(document, flat);
    if (stored === document || objectsWithId(stored, id) !== 0) return notKept("the drawing refused the erase");
    if (this.options.document() !== document) return notKept("the document changed");
    // The final document is the flat delete's own: the molecule gone, the marks its atoms owned with it, nothing else.
    const check = (final: ChemDraftDocument) => {
      if (objectsWithId(final, id) !== 0) throw new Error("the molecule would still be there");
      if (final.pages.length !== stored.pages.length || stored.pages.some((each, p) => each.objects.length !== final.pages[p]!.objects.length ||
        each.objects.some((object, k) => !sameContent(object, final.pages[p]!.objects[k])))) throw new Error("the erase would change other objects");
    };
    this.job = undefined;
    let kept: boolean | string;
    try {
      kept = this.options.commit(current => current === document ? stored : current, "Erase", id, check);
    } catch (error) {
      kept = messageOf(error);
    }
    if (kept !== true) {
      this.job = job;
      return typeof kept === "string" ? notKept(kept) : this.refuse(job, undefined);
    }
    this.host.status(erasedLastWords(name, "atomId" in target));
    this.told = { serial: this.host.statusSerial?.() };
    this.refused = this.finished = undefined;
    this.options.measured?.("erase", { commit: performance.now() - job.started });
    this.next();
  }

  /** The bond's order goes to the next one that fits, or to a key's, and the shape settles again; only chemistry refuses. */
  private order(click: BondClick): void {
    // A key's own words: the order it asked for, on the bond by its atoms' names. The Dative Bond tool has its own.
    const name = bondName(this.host.molecule(), click.bondId);
    const dative = click.dative === true;
    const words = click.order && !dative ? orderWords(name, click.order) : undefined;
    const dativeSaid = dativeWords("", name);
    const lead = dative ? dativeSaid.cantMake : words?.cant;
    const begun = this.begin("order");
    if (typeof begun === "string") {
      if (begun === STILL_MOVING) return void this.queue.unshift(click);
      this.say(editStatus("order", begun, {}, lead), click.bondId);
      return this.next();
    }
    const { job, rest, camera } = begun;
    // The Bond tool leaves an ordinary bond to the zinc as it is: it says what the Dative Bond tool would make of it.
    if (!dative && click.order === undefined && ordinaryToZinc(rest.molecule, click.bondId)) {
      this.job = undefined;
      this.say(this.zincWords(rest, click.bondId), click.bondId);
      this.wantSpare();
      return this.next();
    }
    job.bondId = click.bondId;
    job.lead = lead;
    const bond = rest.molecule.bonds.find(each => each.id === click.bondId);
    if (!bond) return this.refuse(job, editStatus("order", "the bond is gone", {}, job.lead));
    // What the Dative Bond tool will do, asked without RDKit or the engine.
    let holds: string | undefined;
    if (dative) {
      const plan = dativePlan(rest.molecule, edit(rest.shape), click.bondId);
      if (plan.status === "refused") return this.refuse(job, editStatus("order", plan.reason, {}, job.lead));
      if (plan.status === "same") {
        this.job = undefined;
        this.say(dativeSaid.already, click.bondId);
        this.wantSpare();
        return this.next();
      }
      holds = dativeWords(nameOf(rest.molecule, rest.molecule.atoms.findIndex(atom => atom.id === plan.donorAtomId)), name).holds;
    }
    if (words && bond.order === click.order && !isDativeBond(bond)) {
      this.job = undefined;
      this.say(words.already, click.bondId);
      this.wantSpare();
      return this.next();
    }
    void setBondOrder({
      molecule: rest.molecule, shape: edit(rest.shape), bondId: click.bondId,
      ...(dative ? { order: "dative" as const } : click.order ? { order: click.order } : {}),
      tools: this.options.tools, signal: job.abort.signal,
      timeLimitMs: this.options.timeLimitMs, settle: true, referred: referredIn(job.document, rest.molecule.id),
      onStart: start => this.show(job, rest, camera, start)
    }).then(result => {
      if (!this.current(job)) return;
      if (result.status === "refused") return this.refuse(job, editStatus("order", result.reason, {}, job.lead));
      job.gone = result.gone;
      const note = changedNote(result.note, result.markDropped);
      this.land(job, rest, {
        label: dative ? "Make bond dative in 3D" : "Change bond order in 3D", structure: true, molecule: result.molecule,
        shape: live(result.settled ?? result.shape),
        from: live(result.shape), anchors: unmoved(rest.shape, result.shape), settleOn: result.settleOn, gone: result.gone,
        declared: result.declared, ...(result.mirrored ? { mirrored: result.mirrored } : {}),
        ...(holds ? { done: holds } : words ? { done: words.done } : {}), ...(note ? { note } : {})
      });
    }).catch(error => this.failed(job, "order", error));
  }

  /** The edit's start, accepted by the engine, in place of the model until it is stored. */
  private show(job: Job, rest: LiveModel3dAtRest, camera: EditCamera, start: { molecule: MoleculeObject; shape: EditShape }): void {
    if (!this.current(job)) return;
    try {
      const shape = live(start.shape);
      this.picture = { rest, camera, molecule: start.molecule, topology: liveTopology(start.molecule, shape, rest.place), shape };
      this.host.redraw();
    } catch {
      // Not drawable as a record: the commit below says why.
    }
  }

  /**
   * An edit landed that took the added hydrogens `gone` of the numbering `before`: the others keep their order, and a
   * new carbon's come after them. Every click remembered in `before`, queued or held, follows. One whose hydrogen went
   * takes its atom's default place (after a carbon: a second one there, on purpose), as an element key on the atom does.
   * With `order` (after a new order or element, where that place may be another side of the atom) a press on that drawn
   * hydrogen goes; one on the atom itself takes the atom's hydrogen that now lies nearest the same way.
   */
  private renumber(before: Click["on"], after: Click["on"], gone: readonly number[],
    order?: { molecule: MoleculeObject; from: LiveShape; to: LiveShape }, went?: ReadonlySet<string>): (click: Queued) => Queued | undefined {
    const follow = (click: Queued): Queued | undefined => {
      // What an erase took is gone: a click, key or held press on it is dropped, whatever numbering it was read in.
      if (went?.has(onBond(click) ? click.bondId : click.atomId)) return undefined;
      if (!sameAtoms(click.on, before)) return click;
      if (onBond(click)) return { ...click, on: after };
      const { hydrogen, ...rest } = click;
      if (hydrogen !== undefined && gone.includes(hydrogen)) {
        if (!order || keyOnAtom(click)) return { ...rest, on: after };
        if (click.onHydrogen) return undefined;
        const index = order.molecule.atoms.findIndex(atom => atom.id === click.atomId);
        return { ...rest, on: after, hydrogen: likeHydrogen(order.from, order.to, index, hydrogen) };
      }
      return { ...rest, on: after, ...(hydrogen === undefined ? {} : { hydrogen: hydrogen - gone.filter(h => h < hydrogen).length }) };
    };
    this.queue = this.queue.flatMap(click => follow(click) ?? []);
    if (this.held) {
      const click = follow(this.held.click);
      if (click) this.held.click = click;
      else this.held = undefined;
    }
    return follow;
  }

  /** Measure the press in the frame on screen. A direction chooses a place in the view the editor can read now. */
  private clickOf(hit: AtomHit, pointer: LivePoint, view?: View): Click {
    const { atomId, frame: { atoms: on, layout } } = hit;
    // The pointer is not on it any more: it takes its default place.
    if (hit.aimed) return { atomId, on };
    const pressed = on.findIndex(atom => atom.id === atomId);
    if (hit.hydrogen !== undefined) {
      const record = on.flatMap((atom, i) => atom.parent === pressed ? [i] : [])[hit.hydrogen];
      return { atomId, on, onHydrogen: true, ...(record === undefined ? {} : { hydrogen: record - on.filter(atom => atom.id !== undefined).length }) };
    }
    const drawn = drawnAt(layout, pressed);
    if (!drawn) return { atomId, on };
    const dx = pointer.x - drawn.x, dy = pointer.y - drawn.y;
    if (Math.hypot(dx, dy) <= NEAR_MIDDLE * drawn.radius) return { atomId, on };
    view ??= this.view();
    if (!view) return { atomId, on };
    const { molecule, shape, topology, projection } = view;
    const index = molecule.atoms.findIndex(atom => atom.id === atomId);
    if (index < 0) return { atomId, on };
    const full = whole(shape);
    const project = (i: number) => projection.project(point(at(full, i)));
    const middle = project(index);
    // During an ease, use the drawn directions only if the frame numbers the hydrogens as the view does.
    const shown = sameAtoms(on, topology.atoms) ? layout.atoms : undefined;
    const score = (h: number) => {
      const i = topology.drawnCount + h;
      const hydrogen = shown?.find(atom => topology.engineAtom[Number(atom.id)] === i);
      const [from, to] = hydrogen ? [drawn, hydrogen] : [middle, project(i)];
      const [x, y] = [to.x - from.x, to.y - from.y];
      return (x * dx + y * dy) / (Math.hypot(x, y) || 1);
    };
    const hydrogen = own(shape, index).sort((a, b) => score(b) - score(a))[0];
    return { atomId, on: topology.atoms, hydrogen };
  }

  // ── Drags: a moved atom, or a ring ───────────────────────────────────────

  private startDrag(held: Held): Drag | string {
    if (this.job || this.waiting || this.picture) return "Wait until the last edit is stored, then drag again.";
    const ready = this.ready();
    if (typeof ready === "string") return editStatus("move", ready);
    const { rest, camera } = ready;
    const n = rest.topology.drawnCount;
    if (!held.atom || held.atom.hydrogen) return "Drag the atom itself, not one of its hydrogens.";
    const pressed = held.atom.atomId;
    // The atom pressed, found again in the model now: an edit may have landed while it was held.
    const index = rest.molecule.atoms.findIndex(atom => atom.id === pressed);
    if (index === -1) return editStatus("move", "the atom is gone");
    const projection = cameraProjection(camera, rest.settings);
    const full = whole(rest.shape);
    const from = at(full, index);
    const page = projection.project(point(from));
    const picture: Picture = { rest, camera, molecule: rest.molecule, topology: rest.topology, shape: rest.shape };
    this.picture = picture;
    return {
      picture, projection, index, moving: [index, ...own(rest.shape, index).map(h => n + h)], depth: projection.toView(point(from)).z, from,
      grab: { x: page.x - held.press.x, y: page.y - held.press.y }, possible: new Map(), snap: {}, follow: [0, 0, 0]
    };
  }

  /** The held atom follows the pointer in the plane of the screen; over another atom that can take a bond, it snaps. */
  private follow(drag: Drag, pointer: LivePoint): void {
    const to = drag.projection.unproject({ x: pointer.x + drag.grab.x, y: pointer.y + drag.grab.y }, drag.depth);
    drag.last = { x: pointer.x, y: pointer.y };
    const now = this.host.clock();
    const before = this.offsetAt(drag, now).offset;
    drag.follow = sub([to.x, to.y, to.z], drag.from);
    const px = this.host.px();
    const { atoms } = this.candidates(drag, pointer);
    const next = snap(drag.snap, { x: pointer.x / px, y: pointer.y / px }, atoms);
    if (next.target === undefined) this.tellRefused(drag, pointer, atoms);
    this.snapTo(drag, next, now, before);
  }

  /** The snap is `next` now: the held atom eases to its new goal, and the two hydrogens the bond takes are worked out where it changed. */
  private snapTo(drag: Drag, next: SnapState, now: number, before: Vec3): void {
    const changed = next.target !== drag.snap.target;
    drag.snap = next;
    if (!changed) return;
    drag.anim = { from: before, start: now };
    const snapped = next.target === undefined ? undefined : this.farAtom(drag, next.target);
    if (snapped) return this.snapFar(drag, snapped);
    drag.snapDir = next.target === undefined ? undefined : this.approach(drag, next.target);
    // One on each atom that gives one: none for a dative bond, the donor's for an ordinary bond to the zinc.
    drag.snapPair = next.target === undefined ? undefined
      : givingHydrogens(drag.picture.rest.molecule, edit(moved(drag.picture.rest.shape, drag.moving, snapGoal(drag, next.target))), drag.index, next.target,
        this.tool === "dative");
  }

  /**
   * Every atom a drop at `pointer` could be on, as the frame on the screen draws them (`drag.shown`), for the one function that
   * says which atom is meant (`snap`, `atomOver`), with `possible` and `blocking` as the held atom can or can't take the bond.
   * The atoms of the held model's own, and, where the pointer is over none of them (`farAtoms`), those of another molecule.
   */
  private candidates(drag: Drag, pointer: LivePoint): { atoms: SnapAtom[]; far: readonly FarAtom[] } {
    const px = this.host.px();
    const n = drag.picture.rest.topology.drawnCount;
    const layout = drag.shown ?? drag.picture.rest.layout;
    const atoms: SnapAtom[] = [];
    let over = false;
    for (const ball of layout.atoms) {
      const index = Number(ball.id);
      if (!(index < n) || index === drag.index) continue;
      const [away, front] = [Math.hypot(ball.x - pointer.x, ball.y - pointer.y) / px, frontAt(ball, pointer)];
      const covered = front > -Infinity;
      if (away <= SNAP_ON_PX || covered) over = true;
      atoms.push({ index, x: ball.x / px, y: ball.y / px, possible: (away <= 3 * SNAP_ON_PX || covered) && this.possible(drag, index),
        ...(covered ? { front } : {}) });
    }
    const far = this.farAtoms(drag, pointer, over);
    // One that can't take the bond is still the atom meant where it is nearest the pointer: no snap to a neighbor then (`snap`).
    for (const atom of far) {
      const front = atom.ball ? frontAt(atom.ball, pointer) : -Infinity;
      const [covered, near] = [front > -Infinity, Math.hypot(atom.x - pointer.x, atom.y - pointer.y) / px <= 3 * SNAP_ON_PX];
      const cannot = (near || covered) && this.farRefusal(drag, atom) !== undefined;
      atoms.push({ index: atom.snap, x: atom.x / px, y: atom.y / px, possible: (near || covered) && !cannot, blocking: cannot,
        ...(covered ? { front } : {}) });
    }
    return { atoms, far };
  }

  /**
   * The atoms of another molecule that count under the pointer: none while it is over one of the held model's own atoms (`over`),
   * which are in front while held, or snapped onto one of them. The other molecules are looked for once a drag, the first time
   * the pointer is over none of the held model's own atoms, wherever in the held model's box that is: a drag within one model costs
   * nothing more.
   */
  private farAtoms(drag: Drag, pointer: LivePoint, over: boolean): readonly FarAtom[] {
    if (over) return [];
    const n = drag.picture.rest.topology.drawnCount;
    drag.far ??= this.joinTargets(drag);
    if (!drag.far || (drag.snap.target !== undefined && drag.snap.target < n)) return [];
    return drag.far.atomsAt(pointer, this.host.px(), drag.snap.target);
  }

  /** The page's other models for this drag, from the document the edit belongs to; null when there are none. */
  private joinTargets(drag: Drag): JoinTargets | null {
    const { rest } = drag.picture;
    const document = this.base ?? this.options.document();
    const page = document.pages.find(candidate => candidate.objects.includes(rest.molecule));
    if (!page) return null;
    try {
      const targets = new JoinTargets(page, heldSide(rest), rest.paper, rest.topology.drawnCount, document);
      return targets.empty ? null : targets;
    } catch {
      // A page whose other models can't be read offers none: the drag goes on within its own model.
      return null;
    }
  }

  private farAtom(drag: Drag, target: number): FarAtom | undefined {
    return target >= drag.picture.rest.topology.drawnCount ? drag.far?.atom(target) : undefined;
  }

  private farRefusal(drag: Drag, atom: FarAtom): string | undefined {
    const { molecule } = drag.picture.rest;
    return drag.far?.refusal(atom, molecule.atoms[drag.index]!.id, this.tool === "dative");
  }

  /**
   * Snapped onto an atom of another model: the held atom stands a bond's length from it on the screen, on the side it came
   * from, and the two hydrogens lit are the two the join takes (`givingHydrogens` of the pair, as `joinModels` asks it).
   */
  private snapFar(drag: Drag, far: FarAtom): void {
    const { projection } = drag;
    const { molecule } = drag.picture.rest;
    const was = projection.project(point(add(drag.from, drag.follow)));
    const [dx, dy] = [was.x - far.x, was.y - far.y];
    const away = Math.hypot(dx, dy) > 1e-9 ? { x: dx / Math.hypot(dx, dy), y: dy / Math.hypot(dx, dy) } : { x: 1, y: 0 };
    const length = bondLength(molecule.atoms[drag.index]!.element, far.target.molecule.atoms[far.index]!.element, "single") ?? 1.5;
    const reach = length * projection.projectView({ x: 0, y: 0, z: drag.depth }).scale;
    const to = projection.unproject({ x: far.x + away.x * reach, y: far.y + away.y * reach }, drag.depth);
    drag.snapDir = undefined;
    drag.farGoal = sub([to.x, to.y, to.z], drag.from);
    // A molecule with no model to join has no hydrogens yet: only the two atoms are lit.
    const pair = far.target.model ? drag.far!.pair(far.target.model) : "no model yet";
    drag.snapPair = typeof pair === "string" ? undefined
      : givingHydrogens(pair.molecule, pair.shape, drag.index, molecule.atoms.length + far.index, this.tool === "dative");
  }

  private possible(drag: Drag, other: number): boolean {
    return this.partnerRefusal(drag, other) === undefined;
  }

  /** Why the held atom can't bond to `other`, worked out once a drag. */
  private partnerRefusal(drag: Drag, other: number): string | undefined {
    if (!drag.possible.has(other)) {
      const { molecule, shape } = drag.picture.rest;
      drag.possible.set(other, ringPartnerRefusal(molecule, edit(shape), molecule.atoms[drag.index]!.id, molecule.atoms[other]!.id,
        this.tool === "dative" ? true : undefined));
    }
    return drag.possible.get(other);
  }

  /** Over an atom it can't snap to, the status line says why once; its own neighbors need no words. */
  private tellRefused(drag: Drag, pointer: LivePoint, atoms: readonly SnapAtom[]): void {
    const px = this.host.px();
    const over = atomOver({ x: pointer.x / px, y: pointer.y / px }, atoms);
    if (over?.index === drag.told) return;
    drag.told = over?.index;
    const reason = over && this.refusalOf(drag, over.index);
    if (over && reason && reason.text !== "the two atoms are bonded already") this.tell(reason.words);
  }

  /**
   * Why the held atom can't be bonded to the atom of the snap's index `index` (its own model's or another molecule's), and the
   * status line's words for it; undefined where it can.
   */
  private refusalOf(drag: Drag, index: number): { text: string; words: string } | undefined {
    const { molecule } = drag.picture.rest;
    const far = this.farAtom(drag, index);
    if (far) {
      const text = this.farRefusal(drag, far);
      return text === undefined ? undefined : { text, words: farWords(molecule, drag.index, far, text) };
    }
    const text = this.partnerRefusal(drag, index);
    return text === undefined ? undefined : { text, words: closeStatus(molecule, drag.index, index, text) };
  }

  /** From the target to where the held atom was followed when it snapped: the side it came from. */
  private approach(drag: Drag, target: number): Vec3 {
    const at3 = at(whole(drag.picture.rest.shape), target);
    const side = sub(add(drag.from, drag.follow), at3);
    return norm(side) > 1e-6 ? unit(side) : unit(sub(drag.from, at3));
  }

  /** Where the held atom is now, from where it was pressed: following the pointer, snapped, or easing between them. */
  private offsetAt(drag: Drag, now: number): { offset: Vec3; moving: boolean } {
    const goal = drag.snap.target === undefined ? drag.follow : snapGoal(drag, drag.snap.target);
    const anim = drag.anim;
    if (!anim || this.host.reducedMotion()) return { offset: goal, moving: false };
    const k = smootherstep((now - anim.start) / SNAP_MS);
    if (k >= 1) drag.anim = undefined;
    return { offset: add(anim.from, sub(goal, anim.from), k), moving: k < 1 };
  }

  private dragMarks(drag: Drag, layout: Model3DLayout): LiveModel3dEditMarks {
    const px = this.host.px();
    const ring = (index: number, held: boolean) => {
      const atom = layout.atoms.find(candidate => Number(candidate.id) === index);
      return atom && { x: atom.x, y: atom.y, radius: atom.radius + 3 * px, held };
    };
    const held = ring(drag.index, true);
    const target = drag.snap.target;
    if (target === undefined || !held) return { rings: held ? [held] : [] };
    const far = this.farAtom(drag, target);
    if (far) return farMarks(drag, far, held, layout, px);
    const other = ring(target, true)!;
    // The two hydrogens that give way, the snap's own pair; only where the look shows hydrogens, since a ring on a
    // hidden one would float over nothing (and over the flat drawing in Both).
    const pair = drag.snapPair ?? [];
    const { engineAtom, drawnCount } = drag.picture.topology;
    const hydrogens = pair.flatMap(h => {
      const drawn = layout.atoms.find(candidate => engineAtom[Number(candidate.id)] === drawnCount + h);
      return drawn ? [{ x: drawn.x, y: drawn.y, radius: drawn.radius + 2 * px, held: false }] : [];
    });
    return { rings: [held, other, ...hydrogens], bond: { from: { x: held.x, y: held.y }, to: { x: other.x, y: other.y } } };
  }

  /**
   * A release where the held atom is not snapped: a pull, but never on an atom, of its own model or of another molecule. The atom
   * meant at the release is the one the snap asks for (`atomOver`); a drop on one that can take the bond is that bond, and on one that
   * can't never silently becomes a pull: the atom goes back at once, and why no bond was made is the last word.
   */
  private dropOrPull(drag: Drag, pointer: LivePoint | undefined): void {
    const px = this.host.px();
    const { atoms } = pointer ? this.candidates(drag, pointer) : { atoms: [] };
    const over = pointer && atomOver({ x: pointer.x / px, y: pointer.y / px }, atoms);
    if (over) {
      const reason = this.refusalOf(drag, over.index);
      if (reason) return this.refuse(undefined, reason.words, true);
      // Nothing refuses it: the release is on it, and the bond is made.
      const now = this.host.clock();
      this.snapTo(drag, { target: over.index }, now, this.offsetAt(drag, now).offset);
      return this.close(drag);
    }
    this.moveTo(drag, add(drag.from, drag.follow));
  }

  private moveTo(drag: Drag, release: Vec3): void {
    const { rest } = drag.picture;
    const job = this.jobFor("move", rest.molecule);
    const atomId = rest.molecule.atoms[drag.index]!.id;
    const atomName = nameOf(rest.molecule, drag.index);
    void moveAtom({
      molecule: rest.molecule, shape: edit(rest.shape), atomId, release, tools: this.options.tools, signal: job.abort.signal,
      timeLimitMs: this.options.timeLimitMs
    }).then(result => {
      if (!this.current(job)) return;
      if (result.status === "back") return this.refuse(job, editStatus("back", result.reason, { atom: atomName }), true);
      this.land(job, rest, {
        label: "Move atom in 3D", structure: false, molecule: rest.molecule, shape: live(result.shape), from: drag.picture.shape,
        anchors: rest.molecule.atoms.flatMap((_, i) => i === drag.index ? [] : [i]), settleOn: !result.resting,
        declared: { addedCarbons: [], addedBonds: [] }
      });
    }).catch(error => this.failed(job, "back", error));
  }

  private close(drag: Drag): void {
    const { rest, shape } = drag.picture;
    const target = drag.snap.target!;
    const far = this.farAtom(drag, target);
    if (far) return this.join(drag, far);
    const job = this.jobFor("close", rest.molecule);
    const [fromAtomId, toAtomId] = [drag.index, target].map(i => rest.molecule.atoms[i]!.id) as [string, string];
    // The pair the snap lit: nearest each other with the held atom snapped, not at a moment of the ease onto it. A dative bond
    // where the Dative Bond tool drops, and where any tool drops the zinc and an atom with no hydrogen but a lone pair left.
    const dative = dativeDrop(rest.molecule, fromAtomId, toAtomId, this.tool === "dative");
    const pair = drag.snapPair;
    const names = { atom: nameOf(rest.molecule, drag.index), other: nameOf(rest.molecule, target) };
    if (!pair) return this.refuse(job, editStatus("close", "an atom has no free place for a bond"), true);
    // The donor, whichever of the two was dragged.
    const donorId = rest.molecule.atoms[drag.index]!.element === "Zn" ? toAtomId : fromAtomId;
    void closeRing({
      molecule: rest.molecule, shape: edit(rest.shape), fromAtomId, toAtomId, hydrogens: pair, ...(dative ? { dative: true as const } : {}),
      tools: this.options.tools, signal: job.abort.signal, timeLimitMs: this.options.timeLimitMs, reserved: reservedFor(job, rest.molecule),
      // Two pieces of one drawing: the held piece moves, so no repeat-unit bracket may hold its atoms; equal groups may be exchanged.
      bracketed: atoms => job.document.pages.some(candidate => bracketsHold(candidate, rest.molecule.id, atoms, true)),
      referred: referredIn(job.document, rest.molecule.id)
    }).then(result => {
      if (!this.current(job)) return;
      if (result.status === "refused") return this.refuse(job, closeStatus(rest.molecule, drag.index, target, result.reason), true);
      const kept = shape.hydrogenParents.flatMap((_, h) => result.gone.includes(h) ? [] : [h]);
      const from: LiveShape = {
        drawn: shape.drawn, hydrogens: Float64Array.from(kept.flatMap(h => at(shape.hydrogens, h))),
        hydrogenParents: kept.map(h => shape.hydrogenParents[h]!), hiddenHydrogens: []
      };
      const donor = nameOf(rest.molecule, rest.molecule.atoms.findIndex(atom => atom.id === donorId));
      // What the drop made, and what came with it.
      const note = noteOf(result);
      const made = dative ? dativeWords(donor, "").holds
        : result.status === "joined" ? joinedWords(names.atom, names.other) : closedWords(names.atom, names.other);
      const done = withNote(made, dropNoteWords(result.molecule, note, { before: rest.molecule }));
      // Two pieces of one drawing joined: the held one's piece of the flat drawing moved, and its marks go with it.
      const piece = result.status === "joined" ? piecesOf(rest.molecule).find(each => each.has(fromAtomId)) : undefined;
      // An exchanged atom has no mark (`referred`), and its place is no part of the piece's move.
      const swapped = result.status === "joined" && result.from ? exchangedAtoms(rest.molecule, result.from) : new Set<string>();
      this.land(job, rest, {
        // Two pieces of one drawing joined have the name that joining two molecules has: the line says "Joined C2 to C4."
        label: dative ? "Add dative bond in 3D" : result.status === "joined" ? "Join molecules" : "Close ring in 3D", structure: true, molecule: result.molecule, shape: live(result.shape), from,
        // A settle on the page takes every piece along: with more than one left it does not go on, as the other edits don't. One
        // the engine could not settle is landed as it is, as a grown atom is, and does not go on settling into something else. The
        // function's own answer (`settleOn`) is honored: the page may only say no as well, never yes instead.
        anchors: rest.molecule.atoms.flatMap((_, i) => i === drag.index ? [] : [i]),
        settleOn: (result.settleOn ?? !result.resting) && piecesOf(result.molecule).length === 1 && note?.shape !== "unsettled",
        gone: result.gone, declared: result.declared,
        ...(result.status === "joined" && result.from ? { grownFrom: result.from } : {}),
        ...(piece ? { movedPiece: [...piece].filter(atom => !swapped.has(atom)) } : {}),
        done
      });
    }).catch(error => this.failed(job, "close", error));
  }

  /**
   * A drop on an atom of another molecule: the two become one molecule (`joinModels`), the held object going on. A molecule with
   * no model to join as it stands (shown in 2D only, or out of date) gets its first 3D shape now (`flatModelSide`), and goes
   * in as the other side. Only chemistry, or no shape at all, refuses; then the held atom goes back and nothing moves.
   */
  private join(drag: Drag, far: FarAtom): void {
    const { rest } = drag.picture;
    const job = this.jobFor("join", rest.molecule);
    this.noteRaised();
    const fromAtomId = rest.molecule.atoms[drag.index]!.id;
    const page = job.document.pages.find(candidate => candidate.objects.includes(rest.molecule));
    const donor = farDonor(rest.molecule, drag.index, far);
    const side = far.target.model ? Promise.resolve(far.target.model) : this.firstSide(job, rest, far);
    void side.then(async other => {
      if (!this.current(job)) return;
      if ("status" in other) return this.refuse(job, NO_SHAPE_FOR_OTHER, true);
      const result = await joinModels({
        held: heldSide(rest), other, fromAtomId, toAtomId: far.id, ...(this.tool === "dative" ? { dative: true as const } : {}),
        tools: this.options.tools, signal: job.abort.signal, ...(this.options.timeLimitMs === undefined ? {} : { timeLimitMs: this.options.timeLimitMs }),
        // A flat place whose drawing stays on the page comes first.
        ...(page ? { page: { width: page.width, height: page.height } } : {}),
        // No new atom or bond takes an id the document's kept fields still name for either molecule.
        document: job.document
      });
      if (!this.current(job)) return;
      if (result.status === "refused") return this.refuse(job, farWords(rest.molecule, drag.index, far, result.reason), true);
      // Which bond the join made, as it says itself: the Dative Bond tool's, or a drop of the zinc and an atom with no hydrogen to give.
      const made = result.declared.addedDative && donor ? joinedDativeWords(donor) : joinedWords(nameOf(rest.molecule, drag.index), farName(far));
      // The joined molecule's atoms are named as the words above name them: the held one's by number, the other's "of the other molecule".
      const nh = rest.molecule.atoms.length;
      const name = (atomId: string) => {
        const k = result.molecule.atoms.findIndex(atom => atom.id === atomId);
        return k < 0 ? undefined : k < nh ? nameOf(result.molecule, k) : `${result.molecule.atoms[k]!.element}${k - nh + 1} of the other molecule`;
      };
      const done = withNote(made, dropNoteWords(result.molecule, noteOf(result), { before: result.pair.molecule, name }));
      this.landJoin(job, rest, other, result, done);
    }).catch(error => this.failed(job, "join", error));
  }

  /**
   * The first 3D shape of the molecule `far` is on, made as 3D Workshop makes one, as a side of a join; or why none could be
   * made. The status line says it is being made when that takes longer than a moment.
   */
  private firstSide(job: Job, rest: LiveModel3dAtRest, far: FarAtom): ReturnType<typeof flatModelSide> {
    const firstShape = this.host.firstShape?.bind(this.host);
    if (!firstShape) return Promise.resolve({ status: "unavailable", reason: "no 3D shape can be made here" });
    const timer = setTimeout(() => { if (this.job === job && !job.abort.signal.aborted) this.say(MAKING_OTHER_SHAPE); }, MAKING_SAID_MS);
    // A molecule shown in 2D only has no look: the joined model keeps the held one's, at its size, the atom dropped on where
    // the page draws it. An out-of-date model keeps its own look and size.
    const kept = far.target.flat?.kept;
    return flatModelSide({
      molecule: far.target.molecule, firstShape, tools: this.options.tools, paper: rest.paper, signal: job.abort.signal,
      show: rest.show === "2d" ? "3d" : rest.show,
      ...(kept ? { kept } : { look: { settings: rest.settings, unitsPerAngstrom: rest.place.unitsPerAngstrom, at: { atomId: far.id, x: far.x, y: far.y } } })
    }).finally(() => clearTimeout(timer));
  }

  /**
   * The joined molecule stored in place of the held one, without the other, as one Undo step ("Join molecules"): its model
   * takes the other's look and stands where the other's atoms were on the page, and eases in from the two as they were shown
   * (`pair.from`). The window's guard is told both molecules; the editor's own check is `modelsJoinedProblem`.
   */
  private landJoin(job: Job, rest: LiveModel3dAtRest, other: OtherModel, result: Extract<JoinModelsResult, { status: "joined" }>, done: string): void {
    const { document, molecule: held } = job;
    const id = held.id;
    const notKept = (reason: string) => this.refuse(job, editStatus("join", reason), true);
    const page = document.pages.find(candidate => candidate.objects.includes(held));
    if (!page) return notKept("the molecule is not on a page");
    if (!page.objects.includes(other.molecule)) return notKept("the document changed");
    if (objectsWithId(document, id) !== 1 || objectsWithId(document, other.molecule.id) !== 1) return notKept(SAME_ID);
    const look = { settings: { ...other.record.settings }, show: other.record.show };
    let molecule = result.molecule;
    if (pastPage(molecule, page)) {
      // Moved back onto the page whole where only the drawing moves; room never refuses a join.
      const placed = withObject(document, molecule);
      const moved = moveDocumentObject(placed, id, { x: molecule.x, y: molecule.y }, { clampToPage: true });
      const onPage = moleculeIn(moved, id)!;
      if (othersAsBefore(placed, moved, id) && !pastPage(onPage, page)) molecule = onPage;
    }
    const shape = live(result.shape);
    // A shape the engine could not settle is landed as it is, and does not go on settling into something else.
    // The function's own answer is honored; the page may only say no as well.
    const { settleOn, zinc } = zincHeld(molecule, shape, (result.settleOn ?? !result.resting) && noteOf(result)?.shape !== "unsettled");
    let record, from, stored;
    try {
      const topology = liveTopology(molecule, shape, result.place);
      // The two as they were shown, less the hydrogens that gave way.
      const { from: shown } = result.pair;
      const kept = shown.hydrogenParents.flatMap((_, h) => result.gone.includes(h) ? [] : [h]);
      const eased: LiveShape = { drawn: shown.drawn, hydrogens: Float64Array.from(kept.flatMap(h => at(shown.hydrogens, h))),
        hydrogenParents: kept.map(h => shown.hydrogenParents[h]!), hiddenHydrogens: [] };
      const coords = recordCoords(shape, topology);
      from = kept.length === shape.hydrogenParents.length ? recordCoords(eased, topology) : coords;
      // The other's atoms stay where the page drew them.
      const nh = held.atoms.length;
      const before = new Map(other.atoms.map(atom => [String(nh + atom.index), atom]));
      const [was, now] = [model3dDrawingCenter(result.molecule), model3dDrawingCenter(molecule)];
      const start = { ...result.place, offset: { x: result.place.offset.x + was.x - now.x, y: result.place.offset.y + was.y - now.y } };
      const place = anchoredPlace(molecule, topology, coords, start, look, rest.paper, before, other.atoms.map(atom => nh + atom.index));
      const joined = attachModel3d(withObject(document, molecule), id, this.host.recordFor(molecule, shape, place, look))
        .pages.flatMap(candidate => candidate.objects).find(object => object.id === id) as MoleculeObject;
      const read = readModel3d(joined);
      if (read.status !== "current") throw new Error(`the 3D model would read back as ${read.status}`);
      record = read.model as Model3dRecordV1;
      stored = documentWithModelsJoined(document, held, other.molecule, joined, result.pair, result.from);
      // The new molecule is selected.
      stored = { ...stored, selection: { ...stored.selection, pageId: page.id, objectIds: [id] } };
    } catch (error) {
      return notKept(messageOf(error));
    }
    if (!this.current(job)) return;
    if (this.options.document() !== document) return notKept("the document changed");
    const check = (final: ChemDraftDocument) => {
      const problem = modelsJoinedProblem(document, final, held, other.molecule, result);
      if (problem) throw new Error(withoutIds(problem, document, held));
      const after = moleculeIn(final, id);
      const read = after && readModel3d(after);
      if (read?.status !== "current") throw new Error(`the 3D model would read back as ${read?.status ?? "gone"}`);
    };
    const hh = rest.shape.hydrogenParents.length;
    this.store(job, {
      document, stored, record, landing: { record, from, settleOn, ...(zinc ? { zinc } : {}) }, label: "Join molecules",
      edited: [id, other.molecule.id], check, notKept, done, join: true,
      // The held molecule's hydrogens come first in the joined one, those that stay in their order.
      follow: () => this.renumber(rest.topology.atoms, record.atoms, result.gone.filter(h => h < hh))
    });
  }

  // ── Jobs and the commit ──────────────────────────────────────────────────

  /** The model at rest and its camera held, or why an edit can't start. */
  private ready(): { rest: LiveModel3dAtRest; camera: EditCamera } | string {
    this.host.stopSettling();
    const rest = this.host.atRest();
    if (!rest) return STILL_MOVING;
    const { molecule } = rest;
    const whole = this.wholeRefusal(molecule, rest.shape);
    if (whole) return whole;
    const problem = storedProblem(rest);
    if (problem) return problem;
    const camera = holdCamera(molecule, rest.record, { center: rest.center, rotation: rest.place.rotation,
      unitsPerAngstrom: rest.place.unitsPerAngstrom }, rest.paper, rest.layout);
    return camera ? { rest, camera } : "the model can't be held still on this page";
  }

  /** Why no edit of this molecule can be made at all (an erase included), whatever part it names; none where one may. */
  private wholeRefusal(molecule: MoleculeObject, shape: LiveShape): string | undefined {
    if (molecule.rotation) return "a drawing turned on the page can't be edited in 3D yet";
    if (moleculeBeforeTilt(molecule) !== molecule) return "a squeezed drawing can't be edited in 3D yet";
    if (shape.hiddenHydrogens.length) return "a molecule with a typed label can't be edited in 3D yet";
    // Replacing by id would take the other object too.
    if (objectsWithId(this.base ?? this.options.document(), molecule.id) !== 1) return SAME_ID;
    return undefined;
  }

  private begin(kind: EditKind): { job: Job; rest: LiveModel3dAtRest; camera: EditCamera } | string {
    const ready = this.ready();
    return typeof ready === "string" ? ready : { ...ready, job: this.jobFor(kind, ready.rest.molecule) };
  }

  private jobFor(kind: EditKind, molecule: MoleculeObject): Job {
    this.job = {
      kind, ticket: this.ticket, abort: new AbortController(), molecule, document: this.base ?? this.options.document(),
      started: performance.now(), framed: !chemical(kind)
    };
    return this.job;
  }

  /**
   * Nothing has changed the edit's molecule since it started: its result may still land. One that may not never stays
   * behind: it ends as with Esc, with what it shows and what is held.
   */
  private current(job: Job): boolean {
    if (job.ticket === this.ticket && !job.abort.signal.aborted && this.host.molecule() === job.molecule) return this.job === job;
    if (this.job === job) this.stop(JOIN_DROPPED_CHANGED);
    return false;
  }

  /** A refused growth, order or element leaves the molecule unchanged. Drop clicks on atoms and bonds that never came to be. */
  private refuse(job: Job | undefined, message: string | undefined, back = false): void {
    if (job && this.job === job) this.job = undefined;
    const picture = this.picture;
    // What was read on the edit's picture goes back to the numbering before the edit, or goes.
    const before = picture ? unnumber(picture, job?.gone) : (click: Queued) => click;
    const still = (next: Queued) => job !== undefined && (onBond(next) ? job.molecule.bonds.some(bond => bond.id === next.bondId)
      : job.molecule.atoms.some(atom => atom.id === next.atomId));
    const held = this.held;
    if (picture && held && !held.dragged && !sameAtoms(held.click.on, picture.rest.topology.atoms)) {
      // A held press stays when it named a hydrogen that was there, or anything an order edit leaves.
      const named = job?.kind === "order" || job?.kind === "element" || job?.kind === "erase" || (!onBond(held.click) && held.click.hydrogen !== undefined);
      const kept = named && sameAtoms(held.click.on, picture.topology.atoms) ? before(held.click) : undefined;
      if (kept && still(kept)) held.click = kept;
      else this.held = undefined;
    }
    if (back && picture) {
      this.picture = {
        ...picture, molecule: picture.rest.molecule, topology: picture.rest.topology, shape: picture.rest.shape,
        back: { from: recordCoords(picture.shape, picture.topology), start: this.host.clock() }
      };
    } else this.drop(job?.gone);
    this.queue = job && chemical(job.kind) ? this.queue.flatMap(click => before(click) ?? []).filter(still) : [];
    if (message) this.say(message, job?.bondId);
    else {
      // The window refused, in words of its own.
      this.keepWords(job?.bondId);
      this.host.redraw();
    }
    this.next();
    this.wantSpare();
    this.noteRaised();
  }

  /** The picture goes; the screen shows it until the next frame. */
  private drop(gone?: readonly number[]): void {
    if (this.picture) this.stale = unnumber(this.picture, gone);
    this.picture = undefined;
  }

  /** The record stored will not come back in the molecule: the edit's picture goes and the editor is ready again. */
  private giveUp(): void {
    this.waiting = undefined;
    this.host.land(undefined);
    this.cancel();
    this.picture = undefined;
    this.noteRaised();
  }

  /** A throw where none was meant: the edit ends with its reason, as a refusal does, and nothing is stored. */
  private failed(job: Job, kind: EditWordsKind, error: unknown): void {
    if (this.job !== job) return;
    this.queue = [];
    this.refuse(job, editStatus(kind, messageOf(error), {}, job.lead), kind !== "grow" && kind !== "order" && kind !== "element" && kind !== "erase");
  }

  /** A refusal, or why nothing could be done; `clicked`: the bond it was about. */
  private tell(message: string, clicked?: string): void {
    this.finished = undefined;
    this.host.status(message);
    this.told = { serial: this.host.statusSerial?.() };
    this.keepWords(clicked);
  }

  /** The words just said are not to be written over by what a click on the lit bond does. */
  private keepWords(clicked?: string): void {
    this.said = undefined;
    const lit = this.litBond() ?? this.hoveredZinc();
    // Lit is another bond than the one refused: its own words are due once the pointer moves.
    this.refused = { lit, ...(lit !== undefined && lit !== clicked && this.hovered ? { at: this.hovered } : {}) };
  }

  private say(message: string, clicked?: string): void {
    this.tell(message, clicked);
    this.host.redraw();
  }

  private land(job: Job, rest: LiveModel3dAtRest, change: {
    label: string; structure: boolean; molecule: MoleculeObject; shape: LiveShape; from: LiveShape; anchors: number[];
    settleOn: boolean; declared: DeclaredChange; note?: string;
    /** What an element key did, said once it is stored. */
    done?: string;
    /** The added hydrogens of `rest` the edit took. */
    gone?: readonly number[];
    /** The drawing grown from, when not the document's: two equal groups exchanged in their flat places. */
    grownFrom?: MoleculeObject;
    /** The drawing changed from, when not the document's: its smaller side mirrored over these bonds. */
    mirrored?: { molecule: MoleculeObject; over: readonly string[] };
    /** The atoms of a piece of the flat drawing the edit moved (a join of two pieces): their marks go along. */
    movedPiece?: readonly string[];
    /** An erase: the atoms and bonds it took, by id. What a press named of them is dropped; the marks the atoms owned go. */
    erased?: { atoms: readonly string[]; bonds: readonly string[] };
    /** A first Delete on a labeled atom: it must be as the flat drawing's Delete leaves it (`flat`); `same`: a carbon, which only loses its letter. */
    cleared?: { id: string; flat: MoleculeObject; same?: true };
  }): void {
    const { document, molecule: before } = job;
    const { label } = change;
    const id = before.id;
    // The picture of a new carbon or order has other hydrogens than the model: it does not ease back.
    const notKept = (reason: string) => this.refuse(job, editStatus(job.kind, reason, {}, job.lead), job.kind === "move" || job.kind === "close");
    // No new atom: the drawing keeps its place, so room never refuses it.
    const keeps = job.kind === "order" || job.kind === "element";
    const page = document.pages.find(candidate => candidate.objects.includes(before));
    if (!page) return notKept("the molecule is not on a page");
    if (objectsWithId(document, id) !== 1) return notKept(SAME_ID);
    let molecule = change.molecule;
    // An erase moves no atom of the drawing and adds none: it never reaches further than before, and room never refuses it.
    if (job.kind !== "erase" && pastPage(molecule, page)) {
      // The drawing moves back onto the page whole: hidden in 3D; in Both only for a new atom, which looked for a place
      // on the page first and found none, and took one that fits the page once moved, and a new order or element, which
      // is taken.
      if (rest.show !== "3d" && !chemical(job.kind)) return notKept("the drawing would reach past the page's edge");
      const moved = moveDocumentObject(withObject(document, molecule), id, { x: molecule.x, y: molecule.y }, { clampToPage: true });
      const onPage = moleculeIn(moved, id)!;
      // Only the drawing may move: a mark the move takes along (or anything else it changes) refuses the edit.
      const problem = !othersAsBefore(document, moved, id) ? "moving the drawing back onto the page would move other objects too"
        : pastPage(onPage, page) ? NO_ROOM_ON_PAGE : undefined;
      if (!problem) molecule = onPage;
      else if (!keeps) return notKept(problem);
      // Room never refuses an order or element: the drawing keeps its center where it was, past the page's edge.
      else molecule = centeredAs(document, molecule, before);
    }
    const shift = { x: molecule.atoms[0]!.x - change.molecule.atoms[0]!.x, y: molecule.atoms[0]!.y - change.molecule.atoms[0]!.y };
    let record, from, stored, others = document;
    // A settle that goes on is held to the zinc this shape has; where that can't be told it does not go on.
    const { settleOn, zinc } = zincHeld(molecule, change.shape, change.settleOn);
    try {
      const topology = liveTopology(molecule, change.shape, rest.place);
      // A picture with other hydrogens than the new model (the flat drawing gave an atom one with the new bond) has nothing to ease
      // from: the model is shown as it is, as after a join of two models.
      const sameAtoms = change.from.hydrogenParents.length === change.shape.hydrogenParents.length && change.from.drawn.length === change.shape.drawn.length;
      from = recordCoords(sameAtoms ? change.from : change.shape, topology);
      const place = change.erased ? this.erasedPlace(molecule, topology, from, rest, change.from) : this.landingPlace(molecule, topology, from, rest, change.anchors);
      const attached = attachModel3d(withObject(document, molecule), id, this.host.recordFor(molecule, change.shape, place))
        .pages.flatMap(candidate => candidate.objects).find(object => object.id === id) as MoleculeObject;
      // Only the molecule is taken: every other object stays its old self, the same object, not a copy.
      stored = withObject(document, attached);
      // The charges, radicals and lone pairs of a piece the join of two pieces moved go with it, in the same commit.
      const marks: DocumentPatch[] = change.movedPiece ? movedPieceMarks(page, before, molecule, change.movedPiece) : [];
      if (marks.length) {
        stored = applyPatches(stored, marks, { now: phase4Timestamp, preserveRepeatUnitBrackets: true });
        others = applyPatches(document, marks, { now: phase4Timestamp, preserveRepeatUnitBrackets: true });
      }
      // The charges, radicals and lone pairs the erased atoms owned go in the same commit, as the flat drawing's delete
      // takes them; every other object stays as it was.
      if (change.erased) others = stored = withOwnedElectronMarksRemoved(document, stored, [id], page.id);
      // The record as the molecule will hold it, which the live model knows again when it comes back.
      const read = readModel3d(attached);
      if (read.status !== "current") throw new Error(`the 3D model would read back as ${read.status}`);
      record = read.model as Model3dRecordV1;
    } catch (error) {
      return notKept(messageOf(error));
    }
    // The ticket, right before the commit: Esc, Undo, another tool or any other change since the press drops it.
    if (!this.current(job)) return;
    if (this.options.document() !== document) return notKept("the document changed");
    const { grownFrom, mirrored } = change;
    const basis = grownFrom ? { molecule: grownFrom, problem: () => onlyExchanged(before, grownFrom) }
      : mirrored ? { molecule: mirrored.molecule, problem: () => mirrorProblem(before, mirrored) } : undefined;
    const check = (final: ChemDraftDocument) => {
      try { finalCheck(document, final, before, shift, change.declared, basis, others, change.cleared); } catch (error) { throw new Error(withoutIds(messageOf(error), document, before)); }
    };
    this.store(job, {
      document, stored, record, landing: { record, from, settleOn, ...(zinc ? { zinc } : {}) }, label, edited: change.structure ? id : undefined, check,
      follow: () => this.renumber(rest.topology.atoms, record.atoms, change.gone ?? [],
        keeps ? { molecule: rest.molecule, from: rest.shape, to: change.shape } : undefined,
        change.erased ? new Set([...change.erased.atoms, ...change.erased.bonds]) : undefined),
      notKept, ...(change.done ? { done: change.done } : {}), ...(change.note ? { note: change.note } : {})
    });
  }

  /**
   * The guarded commit of a landed edit, as one Undo step, and what waits for its record: what is remembered in the old
   * numbering follows the hydrogens the edit takes (`follow`), before the commit, since the molecule may come back inside
   * it. Not kept, the edit is refused: the press and queue are restored. `edited`: as `LiveEditOptions.commit`.
   */
  private store(job: Job, step: {
    document: ChemDraftDocument; stored: ChemDraftDocument; record: Model3dRecordV1;
    landing: NonNullable<Parameters<LiveModel3dEditHost["land"]>[0]>; label: string; edited: string | readonly string[] | undefined;
    check: (final: ChemDraftDocument) => void; follow: () => (click: Queued) => Queued | undefined; notKept: (reason: string) => void;
    done?: string; note?: string; join?: true;
  }): void {
    const { document, stored, record, label, check, notKept } = step;
    const id = job.molecule.id;
    this.job = undefined;
    const { held, queue } = this;
    const pressed = held?.click;
    const follow = step.follow();
    const waiting: Waiting = { follow, ...(step.join ? { join: true as const } : {}), ...(job.erases ? { erases: job.erases } : {}) };
    this.waiting = waiting;
    this.host.land(step.landing);
    let kept: boolean | string;
    try {
      kept = this.options.commit(current => current === document ? stored : current, label, step.edited, check);
    } catch (error) {
      // The final check refused the document: nothing was stored.
      kept = messageOf(error);
    }
    if (this.waiting !== waiting) return;
    if (kept !== true) {
      this.host.land(undefined);
      this.waiting = undefined;
      if (this.ticket === job.ticket) {
        this.queue = queue;
        this.held = held;
      }
      if (held && held === this.held && pressed) held.click = pressed;
      // A refusal the window gave has its own words already.
      return typeof kept === "string" ? notKept(kept) : this.refuse(job, undefined);
    }
    // The window holds what it stored at once. One that does not hold this record (a commit that changed nothing)
    // never brings it back: nothing waits for it.
    const now = this.options.document();
    if (holdsRecord(now, id, record)) waiting.document = now;
    else this.giveUp();
    this.options.measured?.(job.kind, { ...(job.firstFrame === undefined ? {} : { firstFrame: job.firstFrame }), commit: performance.now() - job.started });
    // What a key did, and what the shape still lacks; or nothing to say, and a refusal said before, still shown, is no
    // longer true.
    const { done, note } = step;
    const words = done && note ? `${done.replace(/\.$/, "")}. ${note}` : done ?? note;
    if (words || (this.told && this.told.serial === this.host.statusSerial?.())) this.host.status(words ?? "");
    this.noted = job.kind === "order" && note ? { note, serial: this.host.statusSerial?.() } : undefined;
    // An edit's words replace the last one's, and go on the line when the next edit has none; the pointer keeps them
    // from being written over by what a second click would do.
    this.told = words ? { serial: this.host.statusSerial?.() } : undefined;
    this.refused = undefined;
    this.finished = undefined;
    // What an edit said stands, and so does silence over an atom: a zinc just made full would say at once what a click
    // would do now, as if this one had failed. A bond's words follow to its next order.
    const hit = this.hovered && this.host.hit(this.hovered);
    if (this.hovered && hit && (done || hit.atomId !== undefined)) {
      this.said = undefined;
      this.finished = { at: { x: this.hovered.x, y: this.hovered.y }, spot: hit.bondId ?? hit.atomId };
    }
    this.wantSpare();
    this.noteRaised();
  }

  /**
   * The stored offset that leaves the atoms the edit did not move where the picture shows them: the page centers the
   * model on the mean of its atoms and places it from the drawing's middle, and an edit moves both.
   */
  private landingPlace(molecule: MoleculeObject, topology: LiveTopology, from: Float64Array, rest: LiveModel3dAtRest, anchors: number[]) {
    const picture = this.picture;
    const shown = picture ? layoutOf(picture, recordCoords(picture.shape, picture.topology)) : rest.layout;
    const before = new Map(shown.atoms.map(atom => [atom.id, atom]));
    const [was, now] = [model3dDrawingCenter(rest.molecule), model3dDrawingCenter(molecule)];
    const start = { ...rest.place, offset: { x: rest.place.offset.x + was.x - now.x, y: rest.place.offset.y + was.y - now.y } };
    return anchoredPlace(molecule, topology, from, start, rest, rest.paper, before, anchors);
  }

  /**
   * The stored offset of an erase that leaves every atom that stays where it was on the screen: the atoms that did not move
   * (all but a piece a cut slid away) are anchored where the model at rest drew them, found by id in the old numbering.
   */
  private erasedPlace(molecule: MoleculeObject, topology: LiveTopology, from: Float64Array, rest: LiveModel3dAtRest, start: LiveShape) {
    const oldOf = molecule.atoms.map(atom => rest.molecule.atoms.findIndex(old => old.id === atom.id));
    const still = oldOf.flatMap((old, k) => old >= 0 && [0, 1, 2].every(axis => rest.shape.drawn[3 * old + axis] === start.drawn[3 * k + axis]) ? [k] : []);
    const anchors = still.length ? still : oldOf.map((_, k) => k);
    const before = new Map(anchors.flatMap(k => {
      const shown = drawnAt(rest.layout, oldOf[k]!);
      return shown ? [[String(k), shown] as [string, { x: number; y: number }]] : [];
    }));
    const [was, now] = [model3dDrawingCenter(rest.molecule), model3dDrawingCenter(molecule)];
    const place = { ...rest.place, offset: { x: rest.place.offset.x + was.x - now.x, y: rest.place.offset.y + was.y - now.y } };
    return anchoredPlace(molecule, topology, from, place, rest, rest.paper, before, anchors);
  }

  /** The picture's shape and camera, or the model's own at rest; `settling`: the shape on the screen while it settles, as a press will take it. */
  private view(settling = false): View | undefined {
    const picture = this.picture;
    if (picture) return { ...picture, projection: cameraProjection(picture.camera, picture.rest.settings) };
    const rest = this.host.atRest(settling);
    if (!rest || storedProblem(rest)) return undefined;
    const camera = holdCamera(rest.molecule, rest.record, { center: rest.center, rotation: rest.place.rotation,
      unitsPerAngstrom: rest.place.unitsPerAngstrom }, rest.paper, rest.layout);
    return camera ? { ...rest, projection: cameraProjection(camera, rest.settings) } : undefined;
  }
}

/** The held atom's offset from where it was pressed once snapped onto `target`, on the side it came from. */
function snapGoal(drag: Drag, target: number): Vec3 {
  if (target >= drag.picture.rest.topology.drawnCount) return drag.farGoal ?? drag.follow;
  const there = at(whole(drag.picture.rest.shape), target);
  const atoms = drag.picture.molecule.atoms;
  const length = bondLength(atoms[drag.index]!.element, atoms[target]!.element, "single") ?? 1.5;
  return sub(add(there, drag.snapDir ?? unit(sub(drag.from, there)), length), drag.from);
}

type AtomHit = Extract<LiveModel3dHit, { atomId: string }>;

/** The held model as a side of a join: as it stands at rest, with its look. */
const heldSide = (rest: LiveModel3dAtRest): ModelSide => ({ molecule: rest.molecule, shape: edit(rest.shape), place: rest.place, settings: rest.settings });

/** The ids the document still names for `molecule` beyond its own (newer-version fields): no new atom or bond of an edit takes one. */
const reservedFor = (job: Job, molecule: MoleculeObject): ReservedPartIds => reservedPartIdsInDocument(job.document, molecule);

/** An atom of another molecule as the words name it: "C2 of the other molecule". */
const farName = (far: FarAtom) => `${far.target.molecule.atoms[far.index]!.element}${far.index + 1} of the other molecule`;

/** Said once a drop closed a ring within one molecule. */
const closedWords = (atom: string, other: string) => `Closed a ring from ${atom} to ${other}.`;

/** What a drop did, then what came with it (`dropNoteWords`), as one status line. */
const withNote = (done: string, note: string) => note ? `${done} ${note}` : done;

/** The donor of a bond between the held atom and `far`, by name, when one of the two is the zinc. */
function farDonor(molecule: MoleculeObject, held: number, far: FarAtom): string | undefined {
  const zincs = [molecule.atoms[held]!.element, far.target.molecule.atoms[far.index]!.element].map(element => element === "Zn");
  if (zincs[0] === zincs[1]) return undefined;
  return zincs[0] ? farName(far) : nameOf(molecule, held);
}

/** What the status line says of a drop on `far` that can't join the two molecules, as within one model. */
const farWords = (molecule: MoleculeObject, held: number, far: FarAtom, reason: string) =>
  joinRefusal(reason, { atom: nameOf(molecule, held), other: farName(far) });

/**
 * Snapped onto an atom of another model: rings on the held atom and on that atom where the page draws it, the bond between
 * them, and rings on the two hydrogens that give way, each where its own model draws it.
 */
function farMarks(drag: Drag, far: FarAtom, held: { x: number; y: number; radius: number; held: boolean }, layout: Model3DLayout, px: number): LiveModel3dEditMarks {
  const other = { x: far.x, y: far.y, radius: far.radius + 3 * px, held: true };
  const hh = drag.picture.rest.shape.hydrogenParents.length;
  const no = far.target.molecule.atoms.length;
  const { engineAtom, drawnCount } = drag.picture.topology;
  // Of the pair's hydrogens, the held model's come first; the other's stand in its record after its drawn atoms.
  const hydrogens = (drag.snapPair ?? []).flatMap(h => {
    const drawn = h < hh ? layout.atoms.find(candidate => engineAtom[Number(candidate.id)] === drawnCount + h)
      : far.target.model?.layout.atoms.find(candidate => Number(candidate.id) === no + h - hh);
    return drawn ? [{ x: drawn.x, y: drawn.y, radius: drawn.radius + 2 * px, held: false }] : [];
  });
  return { rings: [held, other, ...hydrogens], bond: { from: { x: held.x, y: held.y }, to: { x: other.x, y: other.y } } };
}

/**
 * A click read on an edit's picture, in the numbering from before the edit; undefined when what it named was not there
 * then, or can't be told. `gone`: the hydrogens the edit takes, where known. Without that, an atom left with fewer can't
 * say which ones are left. A press on the atom itself is never lost: it takes the hydrogen that lay nearest the same way.
 */
function unnumber({ rest, topology, shape }: Picture, gone?: readonly number[]): (click: Queued) => Queued | undefined {
  const { molecule } = rest;
  const on = rest.topology.atoms;
  return click => {
    if (!sameAtoms(click.on, topology.atoms) || sameAtoms(click.on, on)) return click;
    if (onBond(click)) return molecule.bonds.some(bond => bond.id === click.bondId) ? { ...click, on } : undefined;
    const index = molecule.atoms.findIndex(atom => atom.id === click.atomId);
    if (index < 0) return undefined;
    if (click.hydrogen === undefined) return { ...click, on };
    const before = own(rest.shape, index), after = own(shape, index);
    // The hydrogens that stay come first, in their old order, then the new ones.
    const hydrogen = gone ? rest.shape.hydrogenParents.flatMap((_, h) => gone.includes(h) ? [] : [h])[click.hydrogen]
      : after.length < before.length ? undefined : before[after.indexOf(click.hydrogen)];
    if (hydrogen !== undefined && before.includes(hydrogen)) return { ...click, on, hydrogen };
    return click.onHydrogen ? undefined : { ...click, on, hydrogen: likeHydrogen(shape, rest.shape, index, click.hydrogen) };
  };
}

/** The hydrogen of drawn atom `index` in `to` that lies nearest the way `hydrogen` of `from` did; none when it has none. */
function likeHydrogen(from: LiveShape, to: LiveShape, index: number, hydrogen: number): number | undefined {
  const way = (shape: LiveShape, h: number) => unit(sub(at(shape.hydrogens, h), at(shape.drawn, index)));
  const was = way(from, hydrogen);
  return own(to, index).sort((a, b) => dot(way(to, b), was) - dot(way(to, a), was))[0];
}

/** The drawn atoms an edit left where they were (the same coordinates in `start`), or all of them if none: held still on the screen. */
function unmoved(opening: LiveShape, start: EditShape): number[] {
  const all = Array.from({ length: opening.drawn.length / 3 }, (_, i) => i);
  const same = all.filter(i => [0, 1, 2].every(axis => opening.drawn[3 * i + axis] === start.drawn[3 * i + axis]));
  return same.length ? same : all;
}

/** A hydrogen named in other record atoms than `view`'s: which hydrogen it was can't be told, so nothing is done. */
const unsure = (click: Click, { topology }: Pick<View, "topology">) => click.hydrogen !== undefined && !sameAtoms(click.on, topology.atoms);

/** The place `click` takes in `view`: the hydrogen it named, else the atom's default one. Not for an `unsure` click. */
const placeIn = (click: Click, { molecule, shape }: Pick<View, "molecule" | "shape">) =>
  click.hydrogen ?? defaultGrowPlace(molecule, edit(shape), click.atomId);

const ZINC_ATOM = "zinc atom ";
const DATIVE_ATOM = "dative atom ";
/** The charge of the zinc a dative click puts on: the only metal the model holds. */
const ZINC_CHARGE = 2;

/** `Can't put a zinc on C3: carbon has no lone pair to give.` */
const noZincSentence = (lead: string, atom: string, element: string, reason: string) => `${lead}: ${noZincReason(atom, element, reason)}.`;

/** Where a zinc would stand on atom `index`, for the arrow only: opposite its bonds, hydrogens included, else along the screen's x. */
function openWay(view: View, index: number): Vec3 {
  const full = whole(view.shape);
  const from = at(full, index);
  const id = view.molecule.atoms[index]!.id;
  let sum: Vec3 = [0, 0, 0];
  for (const bond of view.molecule.bonds) {
    const other = bond.fromAtomId === id ? bond.toAtomId : bond.toAtomId === id ? bond.fromAtomId : undefined;
    const k = other === undefined ? -1 : view.molecule.atoms.findIndex(atom => atom.id === other);
    if (k >= 0) sum = add(sum, unit(sub(at(full, k), from)));
  }
  for (const h of own(view.shape, index)) sum = add(sum, unit(sub(at(view.shape.hydrogens, h), from)));
  return norm(sum) > 1e-3 ? unit(sub([0, 0, 0], sum)) : [1, 0, 0];
}
/** An ordinary (not dative) bond that has the zinc at one end. */
function ordinaryToZinc(molecule: MoleculeObject, bondId: string): boolean {
  const bond = molecule.bonds.find(each => each.id === bondId);
  return bond !== undefined && !isDativeBond(bond) &&
    [bond.fromAtomId, bond.toAtomId].some(id => molecule.atoms.find(atom => atom.id === id)?.element === "Zn");
}

const drawnAt = (layout: Model3DLayout, index: number) => layout.atoms.find(candidate => Number(candidate.id) === index);

/** The app's Delete and Backspace commands, by its own key tables. */
const DELETE_COMMANDS = ["edit.deleteHoveredNativeTarget", "edit.forwardDeleteHoveredNativeTarget"];

/** What an erase click or key names, as `erase` takes it. */
const eraseTarget = (click: Queued): EraseTarget => onBond(click)
  ? { bondId: click.bondId, ...(click.litAtomId === undefined ? {} : { litAtomId: click.litAtomId }) } : { atomId: click.atomId };

/** Of a bond under the pointer, the end nearer it, as the frame on the screen draws them. */
function nearerEnd(hit: LiveModel3dHit, pointer: LivePoint): string | undefined {
  if (hit.bondId === undefined) return undefined;
  const bond = hit.frame.bonds.find(each => each.id === hit.bondId);
  if (!bond) return undefined;
  const away = (id: string) => {
    const drawn = drawnAt(hit.frame.layout, hit.frame.atoms.findIndex(atom => atom.id === id));
    return drawn ? Math.hypot(drawn.x - pointer.x, drawn.y - pointer.y) : Infinity;
  };
  return away(bond.fromAtomId) <= away(bond.toAtomId) ? bond.fromAtomId : bond.toAtomId;
}

/**
 * Delete on this atom clears its label first, as the flat drawing's Delete does (`applyNativeAtomLabelClearTarget`): an atom
 * with a label (another element, or a carbon drawn with its letter) that has bonds. A plain carbon goes at once.
 */
function toCarbonFirst(molecule: MoleculeObject, atomId: string): boolean {
  const atom = molecule.atoms.find(each => each.id === atomId);
  return atom !== undefined && nativeAtomHasExplicitLabel(atom) &&
    chemicalBonds(molecule.bonds).some(bond => bond.fromAtomId === atomId || bond.toAtomId === atomId);
}

/** The molecule with the carbon's letter not showing, as the flat drawing's Delete leaves a labeled atom. */
const withoutLetter = (molecule: MoleculeObject, atomId: string): MoleculeObject => ({
  ...molecule, atoms: molecule.atoms.map(atom => {
    if (atom.id !== atomId) return atom;
    const { labelVisible: _letter, ...plain } = atom;
    return plain;
  })
});

/** What a label writes on an atom: the flat drawing's clear (`nativeAtomWithElement`) takes all of it away, a stated hydrogen count too. */
const LETTER_FIELDS = ["labelVisible", "labelLiteral", "labelAsGroup", "labelBondSide", "labelEnds", "warningSuppressed", "hydrogenCount"] as const;

/** `atom` with the letter fields of `was` as they were, and nothing else of it changed (its place is the new drawing's). */
function withLetterOf(atom: MoleculeObject["atoms"][number], was: MoleculeObject["atoms"][number] | undefined): MoleculeObject["atoms"][number] {
  const back: Record<string, unknown> = { ...atom };
  for (const field of LETTER_FIELDS) {
    if (was && was[field] !== undefined) back[field] = was[field];
    else delete back[field];
  }
  return back as MoleculeObject["atoms"][number];
}

/** The atom's name as the edit functions write it in a reason. */
const nameOf = (molecule: MoleculeObject, index: number) => `${molecule.atoms[index]!.element}${index + 1}`;

/** A reason as the user reads it: the ids of the document's objects, atoms and bonds are names inside the program. */
function withoutIds(text: string, document: ChemDraftDocument, molecule: MoleculeObject): string {
  const names = new Map<string, string>([
    ...document.pages.flatMap(page => page.objects.map(object => [object.id, object.id === molecule.id ? "the drawing" : "another object"] as [string, string])),
    ...molecule.bonds.map(bond => [bond.id, "a bond"] as [string, string]),
    ...molecule.atoms.flatMap((atom, i) => [[`${atom.element} ${atom.id}`, nameOf(molecule, i)], [atom.id, nameOf(molecule, i)]] as [string, string][])
  ]);
  // Each id once, where it stands as a word of its own (an id may be one letter), longest first; what is put in is not read again.
  const alone = [...names.keys()].sort((a, b) => b.length - a.length).map(id => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return alone.length ? text.replace(new RegExp(`(?<![\\w])(?:${alone.join("|")})(?![\\w])`, "g"), found => names.get(found)!) : text;
}

/** What the status line says of a drop that can't bond the held atom to another: an atom with nothing to give the zinc says so. */
function closeStatus(molecule: MoleculeObject, held: number, other: number, reason: string): string {
  return bondRefusal(reason) ?? editStatus("close", reason, { atom: nameOf(molecule, held), other: nameOf(molecule, other) });
}

/** A bond's name by its atoms', the lower number first ("C2-C3"). */
function bondName(molecule: MoleculeObject, bondId: string): string {
  const bond = molecule.bonds.find(each => each.id === bondId);
  if (!bond) return "this bond";
  const ends = [bond.fromAtomId, bond.toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id));
  return ends.sort((a, b) => a - b).map(index => nameOf(molecule, index)).join("-");
}

/** The edit a key's command asks of an atom or a bond; none for a command that has none on a model yet. */
function keyEdit(commandId: string, bond: boolean): { element?: string; order?: BondOrderValue } | undefined {
  if (bond) {
    const order = /^bond\.setHoveredBondOrder\.(single|double|triple)$/.exec(commandId)?.[1] as BondOrderValue | undefined;
    return order && { order };
  }
  // What a click there does.
  if (commandId === "atom.addSingleBondToHoveredAtom") return {};
  const element = /^atom\.setHoveredElement\.(\w+)$/.exec(commandId)?.[1];
  return element === undefined ? undefined : { element };
}

/**
 * Whether a landing's settle goes on, held to the zinc `shape` has (`zincKept`): where that can't be told it does not go on.
 */
function zincHeld(molecule: MoleculeObject, shape: LiveShape, settleOn: boolean): { settleOn: boolean; zinc?: (drawn: Float64Array) => string | undefined } {
  if (!settleOn || !hasZinc(molecule)) return { settleOn };
  try {
    return { settleOn, zinc: zincKept(engineMolecule(molecule, shape.hydrogenParents).graph, shape.drawn, molecule.atoms.length) };
  } catch {
    return { settleOn: false };
  }
}

/** An edit of the structure by a click or a key: what waits behind it goes on, and room refuses only a new atom. */
const chemical = (kind: EditKind) => kind === "grow" || kind === "order" || kind === "element" || kind === "erase";

function layoutOf(picture: Picture, coords: Float64Array): Model3DLayout {
  const { rest } = picture;
  const record = liveFrameRecord(picture.molecule, picture.topology, { ...rest.place, coords }, rest.settings, rest.show);
  return frozenLayout(picture.molecule, record, picture.camera, rest.paper);
}

/** `shape` with the atoms `moving` (drawn atoms, then n + hydrogen) moved by `offset`. */
function moved(shape: LiveShape, moving: readonly number[], offset: Vec3): LiveShape {
  const drawn = shape.drawn.slice();
  const hydrogens = shape.hydrogens.slice();
  const n = drawn.length / 3;
  for (const i of moving) {
    const [array, k] = i < n ? [drawn, i] : [hydrogens, i - n];
    for (let axis = 0; axis < 3; axis += 1) array[3 * k + axis]! += offset[axis]!;
  }
  return { ...shape, drawn, hydrogens };
}

/** `molecule` with the center of its bounds where `before` has it; as it is, when that move would take another object along. */
function centeredAs(document: ChemDraftDocument, molecule: MoleculeObject, before: MoleculeObject): MoleculeObject {
  const moved = moveDocumentObject(withObject(document, molecule), molecule.id,
    { x: before.x + (before.width - molecule.width) / 2, y: before.y + (before.height - molecule.height) / 2 }, { clampToPage: false });
  return othersAsBefore(document, moved, molecule.id) ? moleculeIn(moved, molecule.id)! : molecule;
}

function withObject(document: ChemDraftDocument, molecule: MoleculeObject): ChemDraftDocument {
  return { ...document, pages: document.pages.map(page => page.objects.some(object => object.id === molecule.id)
    ? { ...page, objects: page.objects.map(object => object.id === molecule.id ? molecule : object) } : page) };
}

const STILL_MOVING = "the 3D model is still moving: try again when it is still";
/** Said for a click or key made while the last tool's edit is still being finished: it is not done with either tool. */
const FINISHING = "The last edit is still being finished. Try again in a moment.";
const SAME_ID = "another object in the document has the same id as this molecule";
const OTHER_PARENT = "the stored model disagrees about which atom a hydrogen is bonded to";
const OTHER_ORDER = "a 3D model stored with its atoms in another order can't be edited in 3D yet";

function objectsWithId(document: ChemDraftDocument, id: string): number {
  return document.pages.reduce((count, page) => count + page.objects.filter(object => object.id === id).length, 0);
}

/** The same content, whatever the order of keys (a document's patch rebuilds every object in the schema's order). */
const sameContent = (a: unknown, b: unknown) => a === b || sameRecord(JSON.parse(JSON.stringify(a ?? null)), JSON.parse(JSON.stringify(b ?? null)));

/** Every object of `after` but the molecule `id` has the content it had in `before`, in the same place. */
function othersAsBefore(before: ChemDraftDocument, after: ChemDraftDocument, id: string): boolean {
  return after.pages.length === before.pages.length && before.pages.every((page, p) => {
    const objects = after.pages[p]!.objects;
    return objects.length === page.objects.length &&
      page.objects.every((object, k) => object.id === id ? objects[k]!.id === id : sameContent(objects[k], object));
  });
}

/** The same content in every field but `skip`. */
function sameFields(a: object, b: object, skip: readonly string[]): boolean {
  return Object.keys({ ...a, ...b }).every(key => skip.includes(key) || sameContent(Reflect.get(a, key), Reflect.get(b, key)));
}

function moleculeIn(document: ChemDraftDocument, id: string): MoleculeObject | undefined {
  const found = document.pages.flatMap(page => page.objects).find(object => object.id === id);
  return found?.type === "molecule" ? found : undefined;
}

/** The molecule `id` in `document` holds `record`. */
function holdsRecord(document: ChemDraftDocument, id: string, record: Model3dReadonly<Model3dRecordV1>): boolean {
  const molecule = moleculeIn(document, id);
  if (!molecule) return false;
  const read = readModel3d(molecule);
  return read.status === "current" && sameRecord(read.model, record);
}

/** The editor reads the drawing's atom order and hydrogen parents. The page draws the stored atoms and bonds. */
function storedProblem(rest: LiveModel3dAtRest): string | undefined {
  const read = readModel3d(rest.molecule);
  if (read.status !== "current") return undefined;
  const { atoms, bonds } = read.model;
  if (!sameAtoms(atoms, rest.topology.atoms)) return OTHER_ORDER;
  for (const [a, b] of bonds) {
    const [pa, pb] = [atoms[a]!.parent, atoms[b]!.parent];
    if ((pa !== undefined && pa !== b) || (pb !== undefined && pb !== a)) return OTHER_PARENT;
  }
}

/**
 * The final document, as it will be stored, holds the declared change and nothing else: the record reads back as
 * current, the molecule differs only as declared (and by the whole move onto the page), it is the only object with
 * its id, and every other object is as it was when the edit started. An edit from another drawing (`from`: two equal
 * groups exchanged, or a side mirrored) is compared with that one, once `problem` finds it made right from the document's.
 */
function finalCheck(document: ChemDraftDocument, final: ChemDraftDocument, before: MoleculeObject, shift: LivePoint,
  declared: DeclaredChange, from?: { molecule: MoleculeObject; problem: () => string | undefined }, others = document,
  cleared?: { id: string; flat: MoleculeObject; same?: true }): void {
  if (objectsWithId(final, before.id) !== 1) throw new Error(SAME_ID);
  const after = final.pages.flatMap(page => page.objects).find(object => object.id === before.id);
  if (after?.type !== "molecule") throw new Error("the molecule would be gone");
  const read = readModel3d(after);
  if (read.status !== "current") throw new Error(`the 3D model would read back as ${read.status}`);
  const problem = from?.problem();
  if (problem) throw new Error(`the edit would change more than it should: ${problem}`);
  const old = new Map((from?.molecule ?? before).atoms.map(atom => [atom.id, atom]));
  // A label that goes leaves the atom as the flat drawing's Delete leaves it; the declaration is checked on the atom with its letter
  // put back: every letter field of the old atom for a carbon that was one (`same`), else the letter an element key makes.
  const flatAtom = cleared && cleared.flat.atoms.find(atom => atom.id === cleared.id);
  const own = cleared && after.atoms.find(atom => atom.id === cleared.id);
  if (cleared && (!flatAtom || !own || own.labelVisible !== undefined || !sameContent({ ...own, x: 0, y: 0 }, { ...flatAtom, x: 0, y: 0 }))) {
    throw new Error("the atom would not be as the flat drawing's Delete leaves it");
  }
  const unshifted = withoutModel3d({ ...after, atoms: after.atoms.map(atom0 => {
    const atom = cleared && atom0.id === cleared.id ? cleared.same ? withLetterOf(atom0, old.get(atom0.id)) : { ...atom0, labelVisible: true as const } : atom0;
    const was = old.get(atom.id);
    const [x, y] = [atom.x - shift.x, atom.y - shift.y];
    return was && Math.abs(x - was.x) < 1e-9 && Math.abs(y - was.y) < 1e-9 ? { ...atom, x: was.x, y: was.y } : { ...atom, x, y };
  }) });
  const reason = declaredChange(withoutModel3d(from?.molecule ?? before), unshifted, declared);
  if (reason) throw new Error(`the edit would change more than it should: ${reason}`);
  if (final.pages.length !== others.pages.length) throw new Error("the edit would change the pages");
  // Every other object as the edit leaves it: as it was, or a mark carried with its moved piece.
  others.pages.forEach((page, p) => {
    const objects = final.pages[p]!.objects;
    if (objects.length !== page.objects.length) throw new Error("the edit would add or remove objects");
    page.objects.forEach((object, k) => {
      if (object.id === before.id) return;
      if (!sameContent(objects[k], object)) throw new Error(`the edit would change ${object.id}`);
    });
  });
}
