import {
  attachModel3d, defaultModel3dSettings, model3dGraphSignature, readModel3d, withModel3d, withoutModel3d,
  type ChemDraftDocument, type DocumentPage, type Model3dReadResult, type Model3dRecordV1, type Model3dSettings, type Model3dShow,
  type MoleculeObject
} from "@chemdraft/chem-core";
import {
  STORED_MODEL_HIT_SCREEN_PX, holdsStoredModel3d, moleculeDrawingHidden, pageContentObjects, pageFitObjectVisualBounds, setShownStoredModel3d,
  storedModelAtPoint
} from "@chemdraft/document-workflow-core";
import {
  nativeMoleculeObjectOpacity, shownStoredModel3d, storedModel3dOnPage, type Model3dPaper
} from "@chemdraft/layout-engine";
import { subscribeToModalDialogChanges } from "@chemdraft/shortcut-engine";
import {
  createElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode,
  type RefObject
} from "react";
import { engine3dMoleculeSizeLimitReason } from "../../engine3dSidecar";
import {
  nativeMoleculeUnmodeledMetalElements, selectableDocumentObjectIdForSelection, singleMoleculeSelection, uncarriedMarksRefusal
} from "../../documentWorkflow";
import {
  LiveModel3d, createSvgLiveModel3dSurface, firstModel3dShape, model3dSessionSeed, type FirstModel3dShapeResult,
  type LiveModel3dMemory, type LiveModel3dOptions, type LiveModel3dPicture, type LiveModel3dPointer, type LiveModel3dState, type LiveRect
} from "../../model3d";
import { LiveEdit3d, editToolOf, type EditToolKind } from "../../model3d/edit/liveEdit";
import {
  editStatus, JOIN_DROPPED, JOIN_DROPPED_CHANGED, KEPT_NOT_USED, KEY_PART_NOT_LIT, MAKING_HELD_SHAPE, MODEL_SELECTED, PRESS_PART_NOT_LIT
} from "../../model3d/edit/editWords";
import { flatOntoModelRefusal, joinFlatOntoModel } from "../../model3d/edit/flatSide";
import { otherModels, type OtherModel } from "../../model3d/edit/joinModels";
import { SNAP_ON_PX } from "../../model3d/edit/snap";
import { samePick, storedPickAt, storedPickModel, type StoredPart, type StoredPick, type StoredPickModel } from "../../model3d/edit/storedPick";
import { liveModelStereoCheck } from "../../model3d/liveModel";
import { pageEditTools } from "../../model3d/edit/pageTools";
import { canvasPointCoveredAbove, hitToleranceForScale } from "../../interaction/hitTest";
import { model3dDrawViewMetalReason } from "../../model3d/drawView";
import { model3dMetalRefusal, zincShapeNote } from "../../model3d/zinc";
import { structureDrawModel3dViewCommandId, type CommandSpec } from "../../commands";
import { isNativeMoleculeGraph } from "../documentLookup";
import {
  DRAW_MODEL3D_VIEW_LABEL, DRAW_MODEL3D_VIEW_SETTLING, drawModel3dViewDisabledReason, model3dDrawViewReason
} from "./drawModel3dView";
import { Workshop3dLayer } from "./Workshop3dLayer";

export const WORKSHOP3D_SHOW_2D_COMMAND_ID = "structure.model3d.show2d";
export const WORKSHOP3D_SHOW_3D_COMMAND_ID = "structure.model3d.show3d";
export const WORKSHOP3D_SHOW_BOTH_COMMAND_ID = "structure.model3d.showBoth";
export const WORKSHOP3D_RENEW_COMMAND_ID = "structure.model3d.makeNew";

export type Workshop3dLiveFactory = (options: LiveModel3dOptions) => LiveModel3d;

/** What was asked of a model and is not carried out yet. */
type Ask = Model3dShow | "renew";

interface Entry {
  id: string;
  molecule: MoleculeObject;
  /** Kept until it is carried out, so that a live model made again (a remount) is asked again. */
  ask?: Ask;
  /** `live` has been told the request; until then nothing it reports can finish it. */
  asked?: boolean;
  live?: LiveModel3d;
  group?: SVGGElement;
  paintVisible: boolean;
  /** A tool that edits no model was chosen while an edit was accepted: the model stays, drawn, until that is stored (`finishEdits`). */
  leaving?: true;
  /** The marks the page's rule leaves out while the model stands in for the drawing, per page. */
  marks?: { page: DocumentPage; ids: readonly string[] };
  /** 3D or Both asked while a renewal waits for its live model: the renewal opens to it. */
  joinShow?: Model3dShow;
  /** Draw 3D View wrote a new drawing: the model on show, as it was, folds into it at the next sync. */
  fold?: Model3dShow;
  /** That fold is under way. */
  folding?: boolean;
}

export interface Workshop3dPanelState {
  selectedId?: string;
  live: LiveModel3dState;
  settings: Model3dSettings;
  size?: number;
  show: Model3dShow;
  modelStatus: Model3dReadResult["status"];
  modelReason?: string;
  status: string;
  selectToolActive: boolean;
  /** Why Draw 3D View is disabled: the command's own reason. */
  drawViewReason?: string;
  /** A quiet note while the model is shown: its shape around zinc is the force field's estimate (`zincShapeNote`). */
  shapeNote?: string;
}

/** What a panel uses. Its state is worked out only when a subscriber reads it. */
export interface Workshop3dPanel {
  subscribe(listener: () => void): () => void;
  /** The same object until something changes (for `useSyncExternalStore`). */
  snapshot(): Workshop3dPanelState;
  setShow(id: string, show: Model3dShow): void;
  /** Ignored when `from` is given and another value is stored. */
  setSetting<K extends keyof Model3dSettings>(id: string, key: K, value: Model3dSettings[K], from?: Model3dSettings[K]): void;
  setSize(id: string, size: number): void;
  /** Only drawn: the panel's state keeps the stored value, so nothing is published. Ignored unless `from` is stored. */
  preview(id: string, key: "depthFade" | "perspective", value: number, from?: number): void;
  /** What a moving slider only shows is stored: the panel is closing. */
  storePreview(): void;
  /** What a moving slider only shows is dropped: the panel starts afresh and holds no slider. */
  dropPreview(): void;
  renew(id: string): void;
}

export interface Workshop3dSync {
  document: ChemDraftDocument;
  page: DocumentPage;
  /** The molecules of the selected parts. */
  nativePartObjectIds?: readonly string[];
  selectToolActive: boolean;
  /**
   * The 3D editing try-out is switched on and its tool (Bond) is chosen: the model stays live and takes presses on
   * its atoms as edits. Always false with the switch off.
   */
  editToolActive?: boolean;
  /**
   * Which of the try-out's tools is chosen (`editToolOf`), with the switch on: "keys" is the Select arrow, whose keys edit
   * the lit part of a live model and nothing else. Left out, `editToolActive` alone means the Bond tool.
   */
  editTool?: EditToolKind;
  paper: Model3dPaper;
  pxPerUnit: number;
  commit(update: (current: ChemDraftDocument) => ChemDraftDocument, label: string): boolean;
  /**
   * The tab's document as the window holds it now, which a commit or an Undo changes at once (`document` is the one
   * last drawn). For the 3D editing try-out.
   */
  currentDocument?(): ChemDraftDocument;
  /**
   * An edit in 3D: the window's guarded commit, with a flat click's chemistry policy for a structure change of the molecules
   * `edited` names (both, for a join of two).
   */
  commitEdit?(update: (current: ChemDraftDocument) => ChemDraftDocument, label: string, edited: string | readonly string[] | undefined,
    check: (final: ChemDraftDocument) => void): boolean;
  setStatus(message: string): void;
  /** Takes `text` off this tab's status line if the line still says just that. */
  clearStatus?(text: string): void;
  /** Adds to what the status line says now. */
  appendStatus?(message: string): void;
  /** Changes with every status written, so that an edit's own words are told from older ones. */
  statusSerial?(): number;
  cancelSpin3d(): void;
  /** Switches to the Select tool; false, having said why, when that can't be done now. */
  selectTool(): boolean;
  /** A dialog that holds this tab's document is open now. */
  modalDialogOpen(): boolean;
  /**
   * A handle of a drawing is held, or its Rotate or stretch box is open: a record stored now would cut that gesture
   * off and lose its change, so records wait until it ends.
   */
  drawingHeld?: boolean;
  /** A pointer holds a gesture on the page now (a drag of a body, a part, a handle): records wait for its end. */
  gestureHeld?(): boolean;
  /** An atom's label is being typed: its draft is in the document, and the edit has not said what it did yet. */
  draftOpen?(): boolean;
  /** Objects whose move, turn or resize is being previewed: their live models give way to the page's picture. */
  movingIds?: readonly string[];
  /** Selects the model of `id` as a click on it does: the document's selection only, no Undo step of its own. */
  selectModel?(id: string): void;
}

export interface Workshop3dLayerModel {
  id: string;
  molecule: MoleculeObject;
  layerIndex: number;
  hidesDrawing: boolean;
  hidesStoredModel: boolean;
  hiddenMarkIds: readonly string[];
  /** The molecule is being moved, turned or resized: the page's own picture moves with it, the live one waits. */
  moving: boolean;
  /** An atom of it is held, or dropped on another model and being joined: it is drawn above every other object. */
  raised?: true;
}

const IDLE: LiveModel3dState = { phase: "2d", show: "2d", hidesDrawing: false, held: false };

/** Where the pointer was for a press or a key, and the part of the model that was lit there. */
interface LitAt { at: { x: number; y: number }; part: StoredPart }

/**
 * The 3D editing try-out: what was pressed on a model that was not selected, which the press selected. It waits until the
 * model is live and at rest, and is then given to it as if the model had been live: only where the live model lights the same
 * part at the same point (`lights`); if not, nothing changes and the status line says so. One or the other:
 * - a click (`click`): its press and what was lit there, and the path the pointer takes after it, until the button is let go
 *   (`end`: where, or `lost`). `handed`: the live model holds the press now.
 * - keys (`keys`), in order, each with where the pointer was and what was lit for it. `latest`: where the pointer is now.
 * `objects` and `tool`: the page and tool it was pressed on; another of either drops it (the model's own stored record is no
 * change of the page). `document`: the document it was kept on: the selection of the model is in the first one after it.
 */
interface KeptPress {
  id: string;
  objects: DocumentPage["objects"];
  document: ChemDraftDocument;
  tool: EditToolKind | undefined;
  handed?: LiveModel3d;
  click?: { press: LiveModel3dPointer; lit: LitAt; path: LiveModel3dPointer[]; end?: { at?: LiveModel3dPointer; lost: boolean } };
  keys?: { lit: LitAt; commandId: string }[];
  latest?: LiveModel3dPointer;
}
const WHITE: Model3dPaper = { color: "#ffffff", dark: false };
/** How long a first shape for a flat drop on a model takes before the status line says it is being made. */
const FLAT_JOIN_SAID_MS = 300;

/**
 * One tab's selected live model. All other stored models stay on the page's own paint path. It holds no
 * resource until a `<g>` is attached, and can be used again after `release`.
 */
export class Workshop3dController {
  private syncState?: Workshop3dSync;
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private readonly menus = new WeakMap<MoleculeObject, Model3dReadResult>();
  /** `zincShapeNote` per molecule object, worked out once. */
  private readonly shapeNotes = new WeakMap<MoleculeObject, { note?: string }>();
  /** What each molecule with a record read last time, to say once that an edit left its model out of date. */
  private readonly readsSeen = new Map<string, { molecule: MoleculeObject; status: Model3dReadResult["status"]; seen: boolean }>();
  private statusSeen?: number;
  /** Where each molecule's model stood in Both (`LiveModel3dMemory`). */
  private readonly memories = new Map<string, LiveModel3dMemory>();
  /** Molecules picks see as their live view shows them, and what each was told. */
  private standIns = new Map<MoleculeObject, MoleculeObject>();
  private standInIds = "";
  /** A selected model waits for a held gesture to end before it goes live. */
  private postponed = false;
  /** An edit under way has changed the page: whether it left a model out of date is asked once it is finished. */
  private unchecked = false;
  private seenObjects?: readonly DocumentPage["objects"][number][];
  /** Records handed out while a drawing's handle was held, stored in order once it is let go. */
  private deferred: { id: string; record: Model3dRecordV1; label: string }[] = [];
  /** Records that were not kept, so that Draw 3D View never draws an older view than the one on show. */
  private lostCount = 0;
  /** An unfinished model is being told of a change: the not-finished sentence is the only one about it. */
  private muted = false;
  private revision = 0;
  /** Draw 3D View is finishing a live model: its records are stored at once, even under a held pointer. */
  private finishing = false;
  private ended = false;
  /**
   * The end was asked only while a question about this tab is open (closing it, quitting): `resume` undoes it once the
   * question is answered without closing the tab. A real end (`end`) makes it final.
   */
  private paused = false;
  /**
   * What the status line is to say about a shape being made, the status write that said it (`statusSerial`), and
   * whether something else has spoken since: its words are then not replaced.
   */
  private progress?: { text: string; serial?: number; quiet?: boolean };
  private enabled = false;
  private blocked = false;
  private syncing = false;
  private selectedId?: string;
  private selectedObject?: MoleculeObject;
  /** The molecule whose live model was edited since it was selected: a Delete with nothing of it lit never takes it whole (`keepsWhole`). */
  private readonly mark: { edited?: string };
  private panelStatus?: { text: string; molecule: MoleculeObject; show: Model3dShow; selectToolActive: boolean };
  private kept?: KeptPress;
  private handing = false;
  /** The page's models as a drop target, worked out once for each page, molecule held and paper (`modelAtomAt`). */
  /** How the layer listens to the window for a kept press, and how it stops while it does (`keepPress`). */
  private keptListen?: () => () => void;
  private unlistenKept?: () => void;
  /** The Bond tool's flat drop on a model being joined (`joinFlatDrop`). */
  private flatJoin?: AbortController;
  private targets?: { objects: DocumentPage["objects"]; heldId: string; paper: Model3dPaper; models: readonly OtherModel[] };
  /** Where the page says the pointer is on blank paper, or on a drawing that takes nothing there (`hoverAt`). */
  private hovered?: { x: number; y: number };
  /** The atom or bond of a model that is not selected that the pointer is on, with the point it was found at. */
  private lit?: { pick: StoredPick; at: { x: number; y: number } };
  /** Each molecule object's model as picks see it, worked out once for the record and paper it was worked out for. */
  private readonly prepared = new WeakMap<MoleculeObject, { record: unknown; paper: Model3dPaper; model?: StoredPickModel }>();
  /** The ring on a model's atom a flat drag would be let go on, in page units. */
  private target?: { x: number; y: number; radius: number };
  private panelCache?: { revision: number; state: Workshop3dPanelState };

  /** `mark`: the edited-since-selected mark, kept by the hook for the tab, so that the controller made anew for it on a return finds it. */
  constructor(private readonly createLive: Workshop3dLiveFactory = options => new LiveModel3d(options), mark: { edited?: string } = {}) {
    this.mark = mark;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly snapshot = (): number => this.revision;
  /** Changes when a live view hides or gives back a drawing the record does not: picks are asked again. */
  readonly standInKey = (): string => this.standInIds;
  /** The exact models whose layer rules hide their drawing's transform frame. */
  readonly hiddenDrawingKey = (): string => this.layerModels().flatMap(model => model.hidesDrawing ? [model.id] : []).join(" ");
  /** Whether the live model of `id` is not at rest, so that its record is not yet what is on show. */
  readonly unsettled = (id: string): boolean => this.entries.get(id)?.live?.unsettled() === true;
  /** Changes when a live model starts or stops moving: the window asks its menus again. */
  readonly unsettledKey = (): string => [...this.entries.keys()].filter(this.unsettled).join(" ");

  /** Something waits for the gesture now held to end. */
  get waiting(): boolean {
    return this.postponed || this.unchecked || this.deferred.length > 0;
  }

  /** Called when the document, selection, tool, dialogs, page, paper or zoom changed. */
  sync(next: Workshop3dSync): void {
    // Asking about dialogs can report a change back here before this call has finished.
    if (this.syncing) return;
    this.syncing = true;
    try {
      this.apply(next);
    } finally {
      this.syncing = false;
    }
  }

  private apply(next: Workshop3dSync): void {
    const blocked = next.modalDialogOpen();
    const previous = this.syncState;
    this.syncState = next;
    this.blocked = blocked;
    const wasEnabled = this.enabled;
    // Another tool, or another page or document content (an Undo, any change) drops a press or key not handed on yet; a held
    // one that was handed on is the model's, which hears of the change itself.
    const kept = this.kept;
    // A flat drag's target on a model goes with the Bond tool.
    if (this.target && editToolOf(next) !== "bond") this.target = undefined;
    if (kept && (editToolOf(next) !== kept.tool || (!kept.handed && !this.keptSurvives(kept, next.page.objects)) || blocked)) this.dropKept();
    this.enabled = (next.selectToolActive || next.editToolActive === true) && !blocked;
    const selected = selectedMolecule(next);
    const selectedChanged = selected?.id !== this.selectedId;
    const selectedObjectChanged = selectedChanged || selected !== this.selectedObject &&
      (selected !== undefined && holdsStoredModel3d(selected) || this.selectedObject !== undefined && holdsStoredModel3d(this.selectedObject));
    if (selectedChanged) this.panelStatus = undefined;
    // A selection made anew (another object and back, a click on the model after blank paper, Select All) ends it; Undo and Redo don't.
    // The first sync of a controller made anew for a tab (no previous) is no new selection: the mark it was given stays.
    if (previous && (selectedChanged || next.document.selection !== previous.document.selection && next.document.pages === previous.document.pages)) this.mark.edited = undefined;
    this.selectedObject = selected;
    this.selectedId = selected?.id;
    if (selectedChanged && selected) this.ended = this.paused = false;
    // The selection the kept press or key asked for comes with the first document after it: if that is not the model, it
    // will not be live, and nothing waits for it.
    if (this.kept && !this.kept.handed && next.document !== this.kept.document && selected?.id !== this.kept.id) this.abandon();
    const had = this.entries.size;
    let unfinished: string | undefined;

    for (const entry of [...this.entries.values()]) {
      const molecule = selected?.id === entry.id ? selected : undefined;
      const fresh = entry.live?.unfinished() === true;
      if (this.enabled) entry.leaving = undefined;
      // A request made from another tool waits for the Select tool; choosing another tool or a dialog drops it, but an edit a
      // tool that edits no model interrupts is stored first.
      const unwanted = !molecule || (!this.enabled && (wasEnabled || blocked || entry.live !== undefined));
      if (unwanted && !(molecule && !blocked && this.leaves(entry))) {
        if (fresh) unfinished = entry.id;
        this.remove(entry);
        continue;
      }
      const graphChanged = entry.molecule !== molecule && model3dGraphSignature(entry.molecule) !== model3dGraphSignature(molecule);
      if (graphChanged) entry.ask = undefined;
      const redrawn = entry.molecule !== molecule;
      entry.molecule = molecule;
      this.muted = fresh;
      // Before the molecule: an editor tells its own commit from any other change by the document (none without one).
      entry.live?.documentChanged();
      entry.live?.update(molecule);
      this.muted = false;
      if (entry.fold && redrawn) this.foldIntoNewDrawing(entry);
      // A committed move takes its preview off in this frame: the live picture is there with it.
      if (redrawn) entry.live?.drawNow();
      if (previous && previous.paper !== next.paper) entry.live?.setPaper(next.paper);
      if (previous && previous.pxPerUnit !== next.pxPerUnit) entry.live?.viewportChanged();
      if (!this.wanted(entry)) this.remove(entry);
      if (fresh && !entry.live?.unfinished()) unfinished = entry.id;
    }
    const status = this.panelStatus;
    const statusCleared = status !== undefined && (status.molecule !== selected ||
      status.show !== (selected ? this.showOf(selected) : "2d") || status.selectToolActive !== next.selectToolActive);
    if (statusCleared) this.panelStatus = undefined;

    // A press that selects may be a drag: the picture pressed stays the one that moves, and the live one takes over after.
    this.postponed = false;
    if (this.enabled && !this.ended && selected && !this.entries.has(selected.id)) {
      const read = readModel3d(selected);
      if (read.status === "current" && read.model.show !== "2d") {
        // The press that selected it is held for the model: it goes live under it at once.
        if (next.gestureHeld?.() && this.kept?.id !== selected.id) this.postponed = true;
        else this.ensure(selected);
      }
    }
    if (editToolOf(next) !== editToolOf(previous)) {
      // Another tool is another editor: what the first holds, shows or has open ends with it, but what it has accepted (a
      // typed name, a click or key) is finished first, and the last tool chosen takes its place. No tool: it ends at once.
      for (const entry of this.entries.values()) if (!entry.leaving) entry.live?.setEditor(this.editorFor());
    }
    if (unfinished !== undefined) this.sayNotFinished(next, unfinished, true);
    // Said after the edit's own words: not while a label is typed or a drag previews the edit.
    const editing = this.held() || next.draftOpen?.() === true;
    this.unchecked = editing && this.readsSeen.size > 0 && next.page.objects !== this.seenObjects;
    if (!editing) {
      const outdated = this.newlyOutdated(next.page);
      if (outdated && outdated !== unfinished) this.say(next, OUTDATED_STATUS, outdated, true);
      this.statusSeen = next.statusSerial?.();
    }
    if (!this.held() && this.deferred.length) this.flushDeferred(next);
    // The page, the selection or the tool changed: the part under the pointer is looked at again where it rests.
    this.relight();
    if (selectedObjectChanged || statusCleared || previous !== undefined && previous.selectToolActive !== next.selectToolActive ||
        had > 0 || this.entries.size > 0) this.bump();
  }

  /** Another tool, one that edits no model, is chosen: whether an edit the editor has accepted is finished and stored first, the model going after it. */
  private leaves(entry: Entry): boolean {
    const gone = () => {
      if (this.entries.get(entry.id) === entry) this.remove(entry);
      this.bump();
    };
    if (!entry.leaving && entry.live?.finishEdits(gone)) entry.leaving = true;
    return entry.leaving === true;
  }

  private say(sync: Workshop3dSync, message: string, id?: string, afterEdit = false): void {
    const object = id === undefined ? undefined : sync.page.objects.find(candidate => candidate.id === id);
    this.panelStatus = object?.type === "molecule" ? {
      text: message, molecule: object, show: this.showOf(object), selectToolActive: sync.selectToolActive
    } : undefined;
    // An edit's own warning follows its words; it never replaces them.
    if (afterEdit && sync.appendStatus && sync.statusSerial?.() !== this.statusSeen) sync.appendStatus(message);
    else sync.setStatus(message);
    this.spoke();
    this.bump();
  }

  /**
   * A new model ended before it was finished: said unless its molecule went, in place of the words about its shape,
   * and after an edit's own.
   */
  private sayNotFinished(sync: Workshop3dSync, id: string, afterEdit = false): void {
    const molecule = sync.page.objects.find(object => object.id === id);
    if (molecule?.type !== "molecule") return;
    const read = readModel3d(molecule);
    const ownWords = this.progress !== undefined && !this.progress.quiet && this.progress.serial === sync.statusSerial?.();
    this.say(sync, read.status === "current" && read.model.show !== "2d" ? NOT_FINISHED_EARLIER_STATUS : NOT_FINISHED_STATUS,
      id, afterEdit && !ownWords);
  }

  private held(): boolean {
    return Boolean(this.syncState?.drawingHeld || this.syncState?.gestureHeld?.());
  }

  /**
   * Whether an edit (from the drawing in Both, an agent, a plugin, Undo) just left out of date some molecule's model that
   * was on show, so that the drawing takes its place. A page without models walks its object list once per change, one key lookup per molecule.
   */
  private newlyOutdated(page: DocumentPage): string | undefined {
    if (page.objects === this.seenObjects) return undefined;
    const first = this.seenObjects === undefined;
    this.seenObjects = page.objects;
    let found: string | undefined;
    const present = new Set<string>();
    for (const object of page.objects) {
      if (!holdsStoredModel3d(object)) continue;
      present.add(object.id);
      const seen = this.readsSeen.get(object.id);
      if (seen?.molecule === object) continue;
      const status = this.readOf(object).status;
      if (!first && seen?.seen && status === "outdated") found ??= object.id;
      const read = this.readOf(object);
      this.readsSeen.set(object.id, { molecule: object, status, seen: read.status === "current" && read.model.show !== "2d" });
    }
    for (const id of this.readsSeen.keys()) if (!present.has(id)) this.readsSeen.delete(id);
    return found;
  }

  private readOf(molecule: MoleculeObject): Model3dReadResult {
    let read = this.menus.get(molecule);
    if (!read) this.menus.set(molecule, read = readModel3d(molecule));
    return read;
  }

  /** Records that waited for a drawing's handle, stored now, each its own Undo step, unless the structure changed. */
  private flushDeferred(sync: Workshop3dSync): void {
    for (const { id, record, label } of this.deferred.splice(0)) {
      const molecule = sync.page.objects.find(object => object.id === id);
      if (molecule?.type !== "molecule" || model3dGraphSignature(molecule) !== record.graphSignature) {
        this.lostCount += 1;
        this.say(sync, `${label} was not kept: the drawing changed.`, id);
        continue;
      }
      this.store(id, record, label);
    }
  }

  /** A dialog opened or closed: the same view, judged again. */
  readonly dialogsChanged = (): void => {
    const sync = this.syncState;
    if (sync && !this.syncing && sync.modalDialogOpen() !== this.blocked) this.sync(sync);
  };

  readonly open = (): void => {
    const sync = this.syncState;
    if (!sync) return;
    const selection = singleMoleculeSelection(sync.document, sync.nativePartObjectIds);
    if (selection.objectIds.length === 0) {
      this.say(sync, "Select a structure before opening 3D Workshop");
      return;
    }
    if (selection.uncarriedMarkIds.length > 0) {
      this.say(sync, uncarriedMarksRefusal("3D Workshop", selection.uncarriedMarkIds.length));
      return;
    }
    if (selection.objectIds.length !== 1) {
      this.say(sync, "Select a single structure for 3D Workshop");
      return;
    }
    this.request(selection.objectIds[0]!, "open");
  };

  readonly setShow = (id: string, show: Model3dShow): void => this.request(id, show);

  readonly renew = (id: string): void => this.request(id, "renew");

  readonly setSetting = <K extends keyof Model3dSettings>(id: string, key: K, value: Model3dSettings[K], from?: Model3dSettings[K]): void => {
    if (id !== this.selectedId) return;
    this.entries.get(id)?.live?.setSetting(key, value, from);
    this.bump();
  };

  readonly preview = (id: string, key: "depthFade" | "perspective", value: number, from?: number): void => {
    if (id !== this.selectedId) return;
    this.entries.get(id)?.live?.preview(key, value, from);
  };

  readonly storePreview = (): void => {
    for (const entry of this.entries.values()) entry.live?.storePreview();
  };

  readonly dropPreview = (): void => {
    for (const entry of this.entries.values()) entry.live?.dropPreview();
  };

  readonly setSize = (id: string, size: number): void => {
    if (id !== this.selectedId) return;
    this.entries.get(id)?.live?.setSize(size);
    this.bump();
  };

  /** Ends every live model until the selection changes or one is asked for. */
  readonly end = (): void => {
    this.paused = false;
    this.stop();
  };

  /**
   * As `end`, while a question about this tab is open (its save question, quitting): the model stands still. `resume`
   * brings it back as it was if the tab stays; an end asked before or meanwhile stays an end.
   */
  readonly pause = (): void => {
    if (this.ended) return;
    this.paused = true;
    this.stop();
  };

  /** The question is answered and the tab stays (Cancel, a save given up or failed): the live model is back as it was. */
  readonly resume = (): void => {
    if (!this.paused) return;
    this.paused = this.ended = false;
    const sync = this.syncState;
    if (sync) this.sync(sync);
  };

  private stop(): void {
    this.ended = true;
    if (this.entries.size === 0) return;
    for (const entry of [...this.entries.values()]) {
      const fresh = entry.live?.unfinished() === true;
      this.remove(entry);
      if (fresh && this.syncState) this.sayNotFinished(this.syncState, entry.id);
    }
    this.bump();
  }

  /** Lets go of every live model and keeps the requests, for a layer that is taken down. */
  readonly release = (): void => {
    this.dropKept();
    this.stopKeptListening();
    this.hovered = this.lit = undefined;
    this.flatJoin?.abort();
    this.flatJoin = undefined;
    this.showDropTarget(undefined);
    for (const entry of this.entries.values()) this.drop(entry);
    this.publishStandIns();
    // No shape is made here now: the tab, left or not, must not keep saying one is.
    const shown = this.progress;
    this.progress = undefined;
    if (shown) this.syncState?.clearStatus?.(shown.text);
  };

  /**
   * The choices for the molecule that was right-clicked; none with several objects selected. The window passes the
   * selection of the render that builds the menu, which the last sync does not hold yet.
   */
  readonly contextCommands = (
    id: string, selection?: Pick<Workshop3dSync, "document" | "nativePartObjectIds">
  ): readonly CommandSpec[] => {
    const sync = this.syncState;
    const object = sync?.page.objects.find(candidate => candidate.id === id);
    if (!sync || object?.type !== "molecule") return [];
    const { document, nativePartObjectIds } = selection ?? sync;
    if (new Set([...document.selection.objectIds, ...nativePartObjectIds ?? []]).size > 1) {
      const single = singleMoleculeSelection(document, nativePartObjectIds);
      if (single.objectIds.length !== 1 || single.objectIds[0] !== id || single.uncarriedMarkIds.length > 0) return [];
    }
    const read = this.readOf(object);
    const live = this.entries.get(id)?.live?.state();
    // The check mark is at what the page shows: an outdated record shows the drawing, whatever it says.
    const show = live && live.phase !== "2d" ? live.show : read.status === "current" ? read.model.show : "2d";
    const action = (commandId: string, title: string, value: Model3dShow): CommandSpec => ({
      id: commandId, title, icon: "style", source: "core", checked: show === value
    });
    return [
      action(WORKSHOP3D_SHOW_2D_COMMAND_ID, "2D", "2d"),
      action(WORKSHOP3D_SHOW_3D_COMMAND_ID, "3D", "3d"),
      action(WORKSHOP3D_SHOW_BOTH_COMMAND_ID, "Both", "both"),
      drawViewAction(object, read, this.unsettled(id)),
      ...(read.status === "outdated" || read.status === "unreadable" || this.displayOnly(id, object, read) ? [{
        id: WORKSHOP3D_RENEW_COMMAND_ID, title: "Make a new 3D model", icon: "style" as const, source: "core" as const
      }] : [])
    ];
  };

  /** Runs one of the menu's commands on `id`, or on the selected molecule. False for any other command. */
  readonly invoke = (commandId: string, id?: string): boolean => {
    const show: Model3dShow | "renew" | undefined = commandId === WORKSHOP3D_SHOW_2D_COMMAND_ID ? "2d"
      : commandId === WORKSHOP3D_SHOW_3D_COMMAND_ID ? "3d"
        : commandId === WORKSHOP3D_SHOW_BOTH_COMMAND_ID ? "both"
          : commandId === WORKSHOP3D_RENEW_COMMAND_ID ? "renew" : undefined;
    if (show === undefined) return false;
    const target = id ?? this.selectedId;
    if (target === undefined) this.syncState?.setStatus("Select a single structure for 3D Workshop");
    else this.request(target, show);
    return true;
  };

  // ── Draw 3D View (`drawModel3dView.ts`) ────────────────────────────────

  /**
   * A held turn, move or resize of `id` ends and is stored now, before Draw 3D View reads the record. False when it
   * could not be stored: the status line says so, and the model is back at its stored view.
   */
  readonly finishLive = (id: string): boolean => {
    const live = this.entries.get(id)?.live;
    const sync = this.syncState;
    if (!live || !sync) return true;
    const lost = this.lostCount;
    this.finishing = true;
    try {
      if (this.deferred.length) this.flushDeferred(sync);
      return live.finish() && this.lostCount === lost;
    } finally {
      this.finishing = false;
    }
  };

  /** Draw 3D View has written a new drawing of `id`: the model still on show folds into it, as "2D" folds it. */
  readonly foldNewDrawing = (id: string): void => {
    const entry = this.entries.get(id);
    const state = entry?.live?.state();
    if (entry && state && state.phase !== "2d" && state.show !== "2d") entry.fold = state.show;
  };

  private foldIntoNewDrawing(entry: Entry): void {
    const shown = entry.fold!;
    entry.fold = undefined;
    const read = this.readOf(entry.molecule);
    if (read.status !== "current" || read.model.show !== "2d") return;
    entry.live?.foldFrom(shown);
    entry.folding = true;
  }

  panelState(): Workshop3dPanelState {
    const id = this.selectedId;
    const entry = id ? this.entries.get(id) : undefined;
    const selected = id ? this.syncState?.page.objects.find(object => object.id === id) : undefined;
    const molecule = entry?.molecule ?? (selected?.type === "molecule" ? selected : undefined);
    const read = molecule ? this.readOf(molecule) : undefined;
    const live = entry?.live;
    const show = molecule ? this.showOf(molecule, read) : "2d";
    const selectToolActive = this.syncState?.selectToolActive ?? false;
    const status = this.panelStatus;
    const sync = this.syncState;
    const drawViewReason = id && sync
      ? drawModel3dViewDisabledReason(sync.document, sync.nativePartObjectIds, this.unsettled, molecule => this.readOf(molecule)) : undefined;
    const phase = live?.state().phase;
    const shown = molecule && show !== "2d" && (phase === "opening" || phase === "settling" || phase === "rest");
    const shapeNote = shown ? this.shapeNoteOf(molecule) : undefined;
    return {
      ...(id ? { selectedId: id } : {}),
      ...(drawViewReason ? { drawViewReason } : {}),
      ...(shapeNote ? { shapeNote } : {}),
      live: live?.state() ?? IDLE,
      settings: live?.settings() ?? (read?.status === "current" || read?.status === "outdated"
        ? { ...read.model.settings } : { ...defaultModel3dSettings }),
      size: live?.size(),
      show,
      modelStatus: read?.status ?? "none",
      ...(read?.status === "unreadable" || read?.status === "outdated" ? { modelReason: read.reason } : {}),
      status: status !== undefined && status.molecule === molecule && status.show === show && status.selectToolActive === selectToolActive ? status.text : "",
      selectToolActive
    };
  }

  private shapeNoteOf(molecule: MoleculeObject): string | undefined {
    let known = this.shapeNotes.get(molecule);
    if (!known) this.shapeNotes.set(molecule, known = { note: zincShapeNote(molecule) });
    return known.note;
  }

  private showOf(molecule: MoleculeObject, read = this.readOf(molecule)): Model3dShow {
    const live = this.entries.get(molecule.id)?.live;
    return live && live.state().phase !== "2d" ? live.state().show : read.status === "current" ? read.model.show : "2d";
  }

  readonly panel: Workshop3dPanel = {
    subscribe: this.subscribe,
    snapshot: () => {
      if (this.panelCache?.revision !== this.revision) this.panelCache = { revision: this.revision, state: this.panelState() };
      return this.panelCache.state;
    },
    setShow: this.setShow,
    setSetting: this.setSetting,
    setSize: this.setSize,
    preview: this.preview,
    storePreview: this.storePreview,
    dropPreview: this.dropPreview,
    renew: this.renew
  };

  layerModels(): readonly Workshop3dLayerModel[] {
    const page = this.syncState?.page;
    if (!page) return [];
    const moving = new Set(this.syncState?.movingIds ?? []);
    return [...this.entries.values()].filter(entry => this.enabled || entry.leaving).map(entry => {
      const state = entry.live?.state() ?? IDLE;
      const hidesDrawing = entry.paintVisible && state.hidesDrawing;
      const isMoving = moving.has(entry.id);
      return {
        id: entry.id, molecule: entry.molecule, layerIndex: page.objects.findIndex(object => object.id === entry.id),
        // While the page's own picture moves, turns or resizes, it must be seen.
        hidesDrawing: hidesDrawing && !isMoving,
        hidesStoredModel: entry.paintVisible && state.show !== "2d" && !isMoving,
        hiddenMarkIds: hidesDrawing && !isMoving ? this.hiddenMarks(entry, page) : [],
        moving: isMoving,
        ...(state.raised ? { raised: true as const } : {})
      };
    });
  }

  /** The live models that take pointers and keys: one that is finishing an edit for another tool takes none. */
  models(): readonly LiveModel3d[] {
    return [...this.entries.values()].flatMap(entry => entry.live && !entry.leaving ? [entry.live] : []);
  }

  /**
   * The 3D editing try-out: the part of a live model a key acts on now, if any is lit or held; else the atom or bond of a
   * model that is not selected which the page lights (`hoverAt`). Where nothing is lit, no part is a key's target.
   */
  editTarget(): ReturnType<LiveModel3d["editTarget"]> {
    for (const live of this.models()) {
      const target = live.editTarget();
      if (target) return target;
    }
    const pick = this.lit?.pick;
    if (!pick) return undefined;
    return pick.bondId !== undefined ? { kind: "bond", bondId: pick.bondId } : { kind: "atom", atomId: pick.atomId! };
  }

  /**
   * A key's command for what `editTarget` names; `repeat`: a held key's repeat. For a model that is not selected it selects the
   * model and keeps the key with the point and the part that were lit (`keys`) until the model is live and at rest. A key
   * pressed meanwhile is kept after it, in order, with its own point and part; a held key's repeat takes nothing.
   */
  editCommand(commandId: string, repeat = false): void {
    const live = this.models().find(candidate => candidate.editTarget());
    if (live) return live.editCommand(commandId, repeat);
    const sync = this.syncState;
    const lit = this.lit;
    if (!sync?.selectModel || !lit || repeat) return;
    const key = { lit: { at: lit.at, part: partOf(lit.pick) }, commandId };
    const waiting = this.kept;
    if (waiting?.keys && !waiting.handed && waiting.id === lit.pick.id) {
      waiting.keys.push(key);
      return;
    }
    // Another model's key, or a click that waits: the new key is the one kept, and the other says it was not used.
    if (waiting) this.abandon();
    this.kept = { id: lit.pick.id, objects: sync.page.objects, document: sync.document, tool: editToolOf(sync), keys: [key] };
    this.startKeptListening();
    sync.selectModel(lit.pick.id);
    this.bump();
  }

  // ── The light on a model that is not selected ───────────────────────────

  /**
   * The page says where the pointer is when nothing of a flat drawing is hit there: its point (page units), else undefined
   * (it left, a button went down, a drawing takes the point). The part of a model that is not selected under it is lit; a
   * change of the page, the selection or the tool looks again at the same point.
   */
  hoverAt(point: { x: number; y: number } | undefined): void {
    this.hovered = point && { x: point.x, y: point.y };
    this.relight();
  }

  /** What is lit for a model that is not selected, as the layer draws it. */
  storedLight(): LiveModel3dPicture | undefined {
    return this.lit?.pick.picture;
  }

  /** Looks at the part under `hovered` again. No light while a button is down, a label is being typed or a dialog is open. */
  private relight(): void {
    const sync = this.syncState;
    const tool = editToolOf(sync);
    let pick: StoredPick | undefined;
    if (this.hovered && sync && tool) {
      if (this.blocked || sync.gestureHeld?.() || sync.draftOpen?.()) this.hovered = undefined;
      else pick = this.pickAt(sync, this.hovered, tool);
    }
    this.restLive();
    if (samePick(this.lit?.pick, pick)) {
      if (this.lit && this.hovered) this.lit.at = this.hovered;
      return;
    }
    this.lit = pick && { pick, at: this.hovered! };
    this.bump();
  }

  /**
   * The live model under the kept point, if it knows no pointer of its own (after an Undo or Redo, or just gone live), is asked
   * with that point, as a move there would: the part under a resting pointer is lit at once.
   */
  private restLive(): void {
    const at = this.hovered;
    if (!at) return;
    const pointer = { pointerId: -1, x: at.x, y: at.y, pointerType: "mouse" };
    for (const live of this.models()) if (live.hitTest(pointer) !== undefined && !this.covered(live, at, null)) live.restAt(pointer);
  }

  /**
   * The part a key or click would take at `point`: the front-most model's, prepared alone. Nothing where a live model takes
   * the point, or where the front-most model is not one that can be edited from outside.
   */
  private pickAt(sync: Workshop3dSync, point: { x: number; y: number }, tool: EditToolKind): StoredPick | undefined {
    if (this.takesPoint(point)) return undefined;
    const top = storedModelAtPoint(sync.page.objects, point, STORED_MODEL_HIT_SCREEN_PX / (sync.pxPerUnit || 1));
    const molecule = top && this.editable(top.objectId) ? sync.page.objects.find(object => object.id === top.objectId) : undefined;
    const model = molecule?.type === "molecule" ? this.pickModel(molecule) : undefined;
    return model && storedPickAt(model, point, sync.pxPerUnit || 1, tool);
  }

  /** `molecule`'s model for picks, worked out once for each molecule object (and its shown record and paper). */
  private pickModel(molecule: MoleculeObject): StoredPickModel | undefined {
    const record = shownStoredModel3d(molecule);
    const paper = this.syncState?.paper ?? WHITE;
    const known = this.prepared.get(molecule);
    if (known && known.record === record && known.paper === paper) return known.model;
    const model = storedPickModel(molecule, paper);
    this.prepared.set(molecule, { record, paper, model });
    return model;
  }

  /** The 3D editing try-out: the pointer is on a live model's box with nothing of it lit, where a Delete takes nothing. */
  editSpace(): boolean {
    return this.models().some(live => live.editSpace());
  }

  /** The molecule was selected anew (Select All, even where that changed nothing): a Delete may take it whole again. */
  readonly selectedAnew = (): void => { this.mark.edited = undefined; };

  /**
   * The 3D editing try-out: the live model of the selected molecule was edited since that was selected (an edit still running
   * counts), so a Delete or Backspace with nothing of it lit never takes the molecule whole, wherever the pointer is.
   */
  keepsWhole(): boolean {
    const entry = this.entries.get(this.selectedId ?? "");
    // An edit finishing for another tool (`leaving`) still runs.
    if (entry?.live !== undefined && entry.live.editing()) return true;
    // Live or not: with a tool that edits no model there is no live model, and the molecule is no less edited.
    const molecule = this.selectedObject;
    return molecule !== undefined && this.mark.edited === molecule.id && shownStoredModel3d(molecule) !== undefined;
  }

  /**
   * The 3D editing try-out: a tool that edits no 3D model is picked (Benzene, a shape, an arrow) and the pointer is on the stored
   * picture of the selected model, an atom, a bond or its card: a Delete or Backspace there takes nothing. No light and no live
   * model stand behind it here, so erasing single atoms with these tools is not done.
   */
  storedSpace(): boolean {
    const sync = this.syncState;
    const at = this.hovered;
    const molecule = this.selectedObject;
    if (!sync || !at || !molecule || editToolOf(sync) !== undefined || this.blocked || shownStoredModel3d(molecule) === undefined) return false;
    return storedModelAtPoint(sync.page.objects, at, STORED_MODEL_HIT_SCREEN_PX / (sync.pxPerUnit || 1))?.objectId === molecule.id;
  }

  /** The label box open on an atom of a live model (Atom Label and Text tools), if any. */
  labelBox(): ReturnType<LiveModel3d["labelBox"]> {
    for (const live of this.models()) {
      const box = live.labelBox();
      if (box) return box;
    }
    return undefined;
  }

  /** Something was typed in the box. */
  labelDraft(text: string): void {
    this.models().find(live => live.labelBox())?.labelDraft(text);
  }

  /** The box ends: its name is taken as an edit that waits its turn, or given up. */
  finishLabelBox(take: boolean): void {
    this.models().find(live => live.labelBox())?.finishLabelBox(take);
  }

  /** Whether something drawn over `live` takes a pointer at `at` (`canvasPointCoveredAbove`). */
  covered(live: LiveModel3d, at: { x: number; y: number }, eventTarget: EventTarget | null): boolean {
    const sync = this.syncState;
    const entry = [...this.entries.values()].find(candidate => candidate.live === live);
    if (!sync || !entry) return false;
    // The selected model's handles and outline are its controls: what is drawn over them never takes them.
    const part = live.hitTest({ pointerId: -1, x: at.x, y: at.y, pointerType: "mouse" });
    if (part !== undefined && part !== "atom" && part !== "space") return false;
    const objects = sync.page.objects;
    const layer = objects.findIndex(object => object.id === entry.id);
    // Text, shapes, arrows and marks take their own events. A molecule's frame is not its drawing: geometry decides.
    const ownerId = eventTarget instanceof Element
      ? eventTarget.closest("[data-object-id],[data-page-svg-object-visual]") : null;
    const id = ownerId?.getAttribute("data-object-id") ?? ownerId?.getAttribute("data-page-svg-object-visual");
    const owner = objects.findIndex(object => object.id === id);
    if (owner > layer && objects[owner]!.type !== "molecule") return true;
    return canvasPointCoveredAbove(objects, layer, at, eventTarget, hitToleranceForScale(sync.pxPerUnit));
  }

  /** Whether a live model takes a press at `at`, so that the page lights nothing under it. */
  takesPoint(at: { x: number; y: number }, eventTarget: EventTarget | null = null): boolean {
    const pointer = { pointerId: -1, x: at.x, y: at.y, pointerType: "mouse" };
    return this.models().some(live => live.hitTest(pointer) !== undefined && !this.covered(live, at, eventTarget));
  }

  page(): DocumentPage | undefined { return this.syncState?.page; }
  model(id: string): LiveModel3d | undefined { return this.entries.get(id)?.live; }

  attach(id: string, group: SVGGElement | null): void {
    const entry = this.entries.get(id);
    if (!entry || entry.group === (group ?? undefined)) return;
    this.drop(entry);
    entry.group = group ?? undefined;
    const sync = this.syncState;
    if (!group || !sync) {
      this.bump();
      return;
    }
    const surface = createSvgLiveModel3dSurface(group);
    entry.live = this.createLive({
      molecule: entry.molecule,
      owner: {
        record: (record, label) => this.record(entry, record, label),
        status: message => {
          const sync = this.syncState;
          if (sync && !this.muted) this.say(sync, message, id);
        },
        statusSerial: () => this.syncState?.statusSerial?.() ?? 0,
        changed: () => {
          this.used(entry);
          this.bump();
        },
        // The Select tool's click on the model (no pull, turn or drag; a click with the Bond or a label tool is an edit's) selects it anew: a Delete with
        // nothing lit may take it whole again, until an edit ends that.
        clicked: () => { if (entry.id === this.selectedId && this.syncState?.selectToolActive === true) this.selectedAnew(); }
      },
      surface: {
        draw: picture => {
          surface.draw(picture);
          const painted = group.querySelector("[data-live-model3d='model']");
          if (painted) {
            const opacity = this.opacity(entry);
            if (opacity === 1) painted.removeAttribute("opacity");
            else painted.setAttribute("opacity", String(opacity));
          }
          if (!entry.paintVisible && this.entries.get(id) === entry) {
            entry.paintVisible = true;
            this.bump();
          }
        },
        clear: surface.clear
      },
      paper: sync.paper,
      memory: this.memoryOf(id),
      pxPerUnit: () => this.syncState?.pxPerUnit ?? 1,
      reachable: () => {
        const page = this.syncState?.page;
        return page ? { x: 0, y: 0, width: page.width, height: page.height } : undefined;
      },
      surroundings: () => this.surroundings(id)
    });
    entry.live.setSelected(true);
    entry.live.setEditor(this.editorFor());
    this.restLive();
    this.carryOut(entry);
    this.bump();
  }

  /**
   * The window drew again: a commit undone in the same render leaves the drawn document as it was, so no sync comes,
   * and an editor waiting for its record must still hear of it. Only while the try-out's tool is chosen.
   */
  documentSeen(): void {
    for (const entry of this.entries.values()) entry.live?.documentChanged();
  }

  /** The try-out's editor for a model while its tool is chosen; none otherwise. */
  private editorFor(): Parameters<LiveModel3d["setEditor"]>[0] {
    const tool = editToolOf(this.syncState);
    if (!tool) return undefined;
    return host => new LiveEdit3d(host, {
      tool, tools: pageEditTools(),
      document: () => this.syncState!.currentDocument?.() ?? this.syncState!.document,
      // A throw (the edit's final check) is the editor's to put in words.
      commit: (update, label, edited, check) => {
        const done = this.syncState?.commitEdit?.(update, label, edited, check) === true;
        if (done) this.mark.edited = host.molecule().id;
        return done;
      },
      putOff: () => this.deferred.some(held => held.id === host.molecule().id)
    });
  }

  private request(id: string, what: Ask | "open"): void {
    const sync = this.syncState;
    if (!sync) return;
    const molecule = sync.page.objects.find(object => object.id === id);
    const refused = refusal(molecule);
    if (refused !== undefined || molecule?.type !== "molecule") {
      this.say(sync, refused ?? NOT_EDITABLE, id);
      return;
    }
    if (sync.modalDialogOpen()) {
      this.say(sync, "Answer the open dialog first, then use 3D Workshop", id);
      return;
    }
    const read = readModel3d(molecule);
    const live = this.entries.get(id)?.live;
    const current = read.status === "current" && read.model.show !== "2d" ? read.model.show : undefined;
    let ask: Ask;
    if (what === "open") {
      ask = current ?? "3d";
    } else if (what === "renew") {
      // A model shown as stored that can't be changed here reads as current, and only a new one changes it.
      if (read.status !== "outdated" && read.status !== "unreadable" && !this.displayOnly(id, molecule, read)) {
        this.say(sync, read.status === "none" ? "This molecule has no 3D model yet" : "This 3D model is up to date", id);
        return;
      }
      ask = what;
    } else {
      // Already the drawing alone: nothing changes, so nothing is said.
      if (what === "2d" && !live && !current) return;
      // A new model is already being made: 3D or Both goes with it.
      const entry = this.entries.get(id);
      if (what !== "2d" && entry && (entry.ask === "renew" || live?.state().renewing)) {
        if (live?.state().renewing) live.setShow(what);
        else entry.joinShow = what;
        this.bump();
        return;
      }
      // An update is offered, never made unasked (docs/architecture/model3d-storage.md).
      if (what !== "2d" && (read.status === "outdated" || read.status === "unreadable")) {
        this.say(sync, read.status === "outdated"
          ? "The drawing changed since this 3D model was made. Choose \u201cMake a new 3D model\u201d to update it."
          : `This 3D model can\u2019t be read: ${withoutFullStop(read.reason)}. Choose \u201cMake a new 3D model\u201d to replace it.`, id);
        return;
      }
      ask = what;
    }
    // The try-out's Bond tool keeps the model live: it is kept, not swapped for the Select tool.
    if (!sync.selectToolActive && sync.editToolActive !== true && !sync.selectTool()) return;
    sync.cancelSpin3d();
    this.ended = this.paused = false;
    // Said only for a choice that changes what is shown and is kept: a refusal stored at once is what shows.
    const changes = this.showOf(molecule, read) !== ask;
    const lost = this.lostCount;
    const entry = this.ensure(molecule);
    entry.ask = ask;
    this.carryOut(entry);
    this.bump();
    if ((ask === "2d" || ask === "both") && changes && this.lostCount === lost) this.sayIfPastPage(molecule);
  }

  /**
   * A drawing left where it was while its model alone was moved (by design) may lie past the page's edge, where nothing
   * is painted: 2D or Both would seem to lose it. Only said: an arrow key brings it back, since a move is held to the page.
   */
  private sayIfPastPage(molecule: MoleculeObject): void {
    const sync = this.syncState;
    if (!sync || !drawingPastPage(molecule, sync.page)) return;
    sync.setStatus(PAST_PAGE_STATUS);
    this.spoke();
  }

  /** This controller has said something else: words about a shape being made are not put back over it. */
  private spoke(): void {
    if (this.progress) this.progress = { text: this.progress.text, quiet: true };
  }

  private carryOut(entry: Entry): void {
    const { live, ask } = entry;
    if (!live || ask === undefined) return;
    entry.asked = false;
    if (ask === "renew") {
      live.renew();
      if (entry.joinShow) live.setShow(entry.joinShow);
    } else {
      live.setShow(ask);
    }
    entry.joinShow = undefined;
    entry.asked = true;
    this.used(entry);
  }

  /** A request is done once nothing of it is still under way. */
  private used(entry: Entry): void {
    const phase = entry.live?.state().phase;
    if (entry.asked && (phase === "2d" || phase === "rest")) entry.ask = undefined;
  }

  private wanted(entry: Entry): boolean {
    if (entry.ask !== undefined || entry.fold !== undefined) return true;
    if (entry.folding && entry.live?.state().phase === "closing") return true;
    entry.folding = false;
    const read = readModel3d(entry.molecule);
    return read.status === "current" && read.model.show !== "2d";
  }

  private ensure(molecule: MoleculeObject): Entry {
    const existing = this.entries.get(molecule.id);
    if (existing) return existing;
    const entry: Entry = { id: molecule.id, molecule, paintVisible: false };
    this.entries.set(molecule.id, entry);
    return entry;
  }

  private record(entry: Entry, record: Model3dRecordV1, label: string): void {
    const sync = this.syncState;
    if (!sync || this.entries.get(entry.id) !== entry) return;
    entry.ask = undefined;
    // The gesture's own change lands first; this record, made for the drawing as it was, turns with it (drawnAt).
    if (this.held() && !this.finishing) {
      this.deferred.push({ id: entry.id, record, label });
      return;
    }
    this.flushDeferred(sync);
    this.store(entry.id, record, label);
  }

  private store(id: string, record: Model3dRecordV1, label: string): void {
    const sync = this.syncState;
    if (!sync) return;
    let stored = false;
    let why = "the drawing couldn\u2019t be changed";
    try {
      stored = sync.commit(current => attachModel3d(current, id, record), label);
    } catch (error) {
      why = withoutFullStop(error instanceof Error ? error.message : String(error));
    }
    if (stored) return;
    this.lostCount += 1;
    this.entries.get(id)?.live?.refused();
    this.say(sync, `${label} was not kept: ${why}.`, id);
  }

  /**
   * The 3D editing try-out: a press of a tool that edits models selected the model of `id` (the page has found nothing of a flat
   * drawing in front there). A press on the atom or bond the model lights there is kept, with the path the pointer takes, until
   * the model is live, and then handed to it where it began (a drag as a drag, a click as a click, also when the button was let
   * go meanwhile). Where nothing is lit the press only selected the model.
   */
  keepPress(id: string, press: LiveModel3dPointer): void {
    this.dropKept();
    const sync = this.syncState;
    const tool = editToolOf(sync);
    if (!sync || !tool || (press.button ?? 0) !== 0) return;
    const pick = this.pickAt(sync, press, tool);
    if (pick?.id !== id) return;
    this.kept = {
      id, objects: sync.page.objects, document: sync.document, tool,
      click: { press, lit: { at: { x: press.x, y: press.y }, part: partOf(pick) }, path: [] }
    };
    this.startKeptListening();
  }

  /** The window is listened to only while a press or key is kept: a page with none has no pointer work of this. */
  private startKeptListening(): void {
    if (!this.unlistenKept && this.keptListen) {
      const stop = this.keptListen();
      this.unlistenKept = () => { this.unlistenKept = undefined; stop(); };
    }
  }

  /** The layer's way to follow the pointer of a kept press (`keepPress`): it starts listening, and returns how to stop. */
  listenForKept(start: (() => () => void) | undefined): void {
    this.keptListen = start;
    if (!start) this.unlistenKept?.();
  }

  /** No press kept: the layer stops listening to the window. */
  stopKeptListening(): void {
    if (!this.kept) this.unlistenKept?.();
  }

  /**
   * The page's pointer event for a kept press (`keepPress`): a move, a let-go ("up") or a cancel or lost capture ("lost"),
   * and any other press ("down"), which drops it. True when the event was the kept press's and nothing else is to take it.
   */
  keptPointer(kind: "down" | "move" | "up" | "lost", pointer: LiveModel3dPointer): boolean {
    const kept = this.kept;
    if (!kept) return false;
    const click = kept.click;
    if (!click) {
      // Kept keys take no pointer event: a press drops them, and the pointer is only followed.
      if (kind === "down") this.dropKept();
      else if (kind === "move") kept.latest = pointer;
      return false;
    }
    if (kind === "down") {
      // The very press that is kept, heard here after the window kept it, is no second press.
      const same = !kept.handed && !click.end && click.path.length === 0 && pointer.pointerId === click.press.pointerId &&
        Math.abs(pointer.x - click.press.x) < 1e-6 && Math.abs(pointer.y - click.press.y) < 1e-6;
      if (!same) this.dropKept();
      return false;
    }
    if (pointer.pointerId !== click.press.pointerId || click.end) return false;
    const live = kept.handed;
    if (live) {
      if (kind === "move") live.move(pointer);
      else {
        this.kept = undefined;
        live.release(pointer.pointerId, kind === "lost", kind === "up" ? pointer : undefined);
      }
      return true;
    }
    if (kind === "move") click.path.push(pointer);
    else click.end = kind === "up" ? { at: pointer, lost: false } : { lost: true };
    this.handKept();
    return true;
  }

  /**
   * The window lost focus: a kept press ends as the ordinary held one does on a blur (`livePointer.ts`), not let go, so that it does
   * nothing, whether it still waits for its model or is handed on. A press already let go, waiting for its model, stays.
   */
  keptBlurred(): void {
    const kept = this.kept;
    if (kept?.click && !kept.click.end) this.dropKept();
  }

  /**
   * Esc while a flat molecule's drop on a model is still being worked out (`joinFlatDrop`): that work is dropped, nothing is joined
   * afterwards, and the status line says so. False when there was none.
   */
  cancelFlatJoin(): boolean {
    const job = this.flatJoin;
    if (!job) return false;
    this.flatJoin = undefined;
    job.abort();
    this.syncState?.setStatus(JOIN_DROPPED);
    return true;
  }

  /** Esc, a second press, another tool or tab, an Undo or any change of the page: a kept press is dropped. */
  dropKept(): void {
    const kept = this.kept;
    this.kept = undefined;
    // Handed on and still held: not let go, so the edit does nothing.
    if (kept?.handed && kept.click) kept.handed.release(kept.click.press.pointerId, true);
    // The model it waited for is no longer lit as a stored one.
    if (kept) this.relight();
  }

  /** The kept press or key will not be used, because its model does not go live: dropped, and the status line says so. */
  private abandon(): void {
    const kept = this.kept;
    this.dropKept();
    if (kept) this.syncState?.setStatus(KEPT_NOT_USED);
  }

  /**
   * The 3D editing try-out: the atom of a 3D model of the page (not the molecule `heldId`) within the snap of `point` (page
   * units), the one in front first, as the Bond tool's drag from a flat molecule would join onto it; none off every model.
   */
  modelAtomAt(point: { x: number; y: number }, heldId: string): { model: OtherModel; atom: OtherModel["atoms"][number] } | undefined {
    const sync = this.syncState;
    if (!sync || editToolOf(sync) !== "bond") return undefined;
    let targets = this.targets;
    if (!targets || targets.objects !== sync.page.objects || targets.heldId !== heldId || targets.paper !== sync.paper) {
      let models: readonly OtherModel[] = [];
      try {
        models = otherModels(sync.page, heldId, sync.paper);
      } catch {
        // A page whose models can't be read offers none.
      }
      targets = this.targets = { objects: sync.page.objects, heldId, paper: sync.paper, models };
    }
    const reach = SNAP_ON_PX / (sync.pxPerUnit || 1);
    for (const model of targets.models) {
      const near = model.atoms.map(atom => ({ atom, away: Math.hypot(atom.x - point.x, atom.y - point.y) }))
        .filter(each => each.away <= reach).sort((a, b) => a.away - b.away)[0];
      if (near) return { model, atom: near.atom };
    }
    return undefined;
  }

  /** Shows the ring on a model's atom a flat drag would be let go on; none takes it off. */
  showDropTarget(ring?: { x: number; y: number; radius: number }): void {
    const before = this.target;
    if (before === ring || (before && ring && before.x === ring.x && before.y === ring.y && before.radius === ring.radius)) return;
    this.target = ring;
    this.bump();
  }

  dropTarget(): { x: number; y: number; radius: number } | undefined {
    return this.target;
  }

  /**
   * The Bond tool's drag from atom `fromAtomId` of the flat molecule `flatId` let go on a model's atom (`modelAtomAt`): the two
   * become one molecule in one Undo step (`joinFlatOntoModel`), or the status line says why not, and that stays.
   */
  joinFlatDrop(flatId: string, fromAtomId: string, target: { model: OtherModel; atom: OtherModel["atoms"][number] }): void {
    this.showDropTarget(undefined);
    const sync = this.syncState;
    if (!sync?.commitEdit) return;
    const document = sync.currentDocument?.() ?? sync.document;
    const flat = document.pages.flatMap(page => page.objects).find(object => object.id === flatId);
    if (flat?.type !== "molecule") return;
    const refused = flatOntoModelRefusal(flat, fromAtomId, target.model, target.atom.id);
    if (refused) {
      sync.setStatus(refused);
      return;
    }
    this.flatJoin?.abort();
    const job = this.flatJoin = new AbortController();
    const tools = pageEditTools();
    // A first shape takes a moment: past one, the status line says what is being made.
    const saying = setTimeout(() => { if (this.flatJoin === job) this.syncState?.setStatus(MAKING_HELD_SHAPE); }, FLAT_JOIN_SAID_MS);
    const said = (words: string) => { if (this.flatJoin === job) this.syncState?.setStatus(words); };
    void joinFlatOntoModel({
      document, flat, fromAtomId, model: target.model, toAtomId: target.atom.id, firstShape: this.firstShape, tools,
      paper: sync.paper, signal: job.signal
    }).then(result => {
      if (job.signal.aborted || this.flatJoin !== job) return;
      if (result.status === "refused") return said(result.words);
      const now = this.syncState;
      if (!now?.commitEdit || (now.currentDocument?.() ?? now.document) !== document) return said(JOIN_DROPPED_CHANGED);
      // One Undo step, checked as an edit in 3D is; a refusal of the window's guard says its own words.
      if (now.commitEdit(() => result.stored, "Join molecules", result.edited, result.check)) said(result.done);
    }).catch(error => {
      // The engine's, or a commit that threw: in plain words, as after any other refusal. The engine's own sentences are for the log.
      console.warn(error);
      said(editStatus("join", error instanceof Error ? error.message : String(error)));
    }).finally(() => {
      clearTimeout(saying);
      if (this.flatJoin === job) this.flatJoin = undefined;
      tools.spare?.end();
    });
  }

  /**
   * 3D Workshop's first shape of `molecule`, made as its live models make one (`firstModel3dShape` with their embed and stereo
   * check); `fresh` leaves a stored model aside.
   */
  readonly firstShape = async (molecule: MoleculeObject, signal: AbortSignal, fresh: boolean): Promise<FirstModel3dShapeResult> => {
    const live = this.models()[0];
    if (live) return live.firstShapeOf(molecule, signal, fresh);
    try {
      const checkStereo = await liveModelStereoCheck(molecule);
      return await firstModel3dShape({ molecule, checkStereo, signal, fresh });
    } catch (error) {
      return { status: "unavailable", reason: error instanceof Error ? error.message : String(error) };
    }
  };

  /** Whether a press is kept for a model that is not live yet. */
  keepsPress(): boolean {
    return this.kept !== undefined && !this.kept.handed;
  }

  /** The kept press or keys go to their model once that is live and at rest. */
  private handKept(): void {
    const kept = this.kept;
    if (!kept || kept.handed) return;
    const live = this.entries.get(kept.id)?.live;
    if (!live || kept.id !== this.selectedId) return;
    const state = live.state();
    if (state.displayOnly) return this.abandon();
    if (state.phase !== "rest") return;
    // Read where the page drew it, in the frame now on the screen.
    live.drawNow();
    if (kept.keys) return this.handKeys(kept, kept.keys, live);
    const { press, lit, path, end } = kept.click!;
    if (!this.lights(live, press, lit.part) || live.press(press) !== "held") {
      this.kept = undefined;
      this.syncState?.setStatus(PRESS_PART_NOT_LIT);
      return this.relight();
    }
    kept.handed = live;
    // The press counts: the words that told to press again are no longer true.
    this.syncState?.clearStatus?.(MODEL_SELECTED);
    for (const pointer of path) {
      live.move(pointer);
      // Each step as it was shown, the frame the next move reads its atoms from.
      live.drawNow();
    }
    if (end) {
      this.kept = undefined;
      live.release(press.pointerId, end.lost, end.at);
    }
    this.relight();
  }

  /**
   * The keys go one after another, each with the pointer put where it was for it, but only if the live model lights the same
   * atom (or hydrogen) or bond there. If not, that key changes nothing and the status line says so.
   */
  private handKeys(kept: KeptPress, keys: NonNullable<KeptPress["keys"]>, live: LiveModel3d): void {
    this.kept = undefined;
    this.stopKeptListening();
    for (const { lit, commandId } of keys) {
      if (this.lights(live, { pointerId: -1, x: lit.at.x, y: lit.at.y, pointerType: "mouse" }, lit.part)) live.editCommand(commandId, false);
      else this.syncState?.setStatus(KEY_PART_NOT_LIT);
    }
    // The pointer has moved on since: the model follows it, as it does when no key waited.
    if (kept.latest) live.hoverAt(kept.latest);
    this.relight();
  }

  /** Whether `live`, with the pointer at `pointer`, lights exactly `part`: the atom, the hydrogen of an atom, or the bond. */
  private lights(live: LiveModel3d, pointer: LiveModel3dPointer, part: StoredPart): boolean {
    live.hoverAt({ pointerId: pointer.pointerId, x: pointer.x, y: pointer.y, pointerType: "mouse" });
    live.drawNow();
    const now = live.editTarget();
    if (part.bondId !== undefined) return now?.kind === "bond" && now.bondId === part.bondId;
    return now?.kind === "atom" && now.atomId === part.atomId && (now.hydrogen === true) === (part.hydrogen === true);
  }

  /**
   * Whether a kept press or key stays for the page `objects`: the same page, or one with every object equal in content except
   * the stored 3D records (the window's selection change can make every molecule a new one after an edit, and a model stores
   * a record of itself as it goes live or settles).
   */
  private keptSurvives(kept: KeptPress, objects: DocumentPage["objects"]): boolean {
    if (!sameObjects(objects, kept.objects) && !sameContent(withoutRecords(objects), withoutRecords(kept.objects))) return false;
    kept.objects = objects;
    return true;
  }

  /**
   * The 3D editing try-out: whether the model of `id`, shown on the page and not selected, can be edited, so that a press of
   * a tool that edits models selects it and it goes live. Not a model shown as stored only, out of date or refused.
   */
  editable(id: string): boolean {
    const objects = this.syncState?.page.objects ?? [];
    const object = objects.find(candidate => candidate.id === id);
    // The selected model is live, unless a key or press kept for it waits for that.
    const waiting = this.kept?.id === id && !this.kept.handed;
    if (object?.type !== "molecule" || (id === this.selectedId && !waiting) || refusal(object, true) !== undefined) return false;
    // A model in a group is not edited from outside: selecting it selects the group, and no model goes live.
    if (selectableDocumentObjectIdForSelection(objects, id) !== id) return false;
    const read = this.readOf(object);
    const live = this.entries.get(id)?.live?.state();
    // Not a model shown as stored only: a live one says so; a stored one is prepared for picks once, and is not if it can't be opened.
    return read.status === "current" && read.model.show !== "2d" && (live ? live.displayOnly !== true : this.pickModel(object) !== undefined);
  }

  /** Whether the stored model of `molecule` is shown as stored but can't be changed here (`LiveModel3d` display-only). */
  private displayOnly(id: string, molecule: MoleculeObject, read: Model3dReadResult): boolean {
    if (read.status !== "current") return false;
    const live = this.entries.get(id)?.live?.state();
    if (live) return live.displayOnly === true;
    try {
      model3dSessionSeed(molecule, read.model);
      return false;
    } catch {
      return true;
    }
  }

  private surroundings(id: string): { page: LiveRect; taken: readonly LiveRect[] } {
    const page = this.syncState!.page;
    return workshop3dSurroundings(page, id,
      [...this.entries.values()].flatMap(entry => {
        const box = entry.id === id ? undefined : entry.live?.box();
        return box ? [{ id: entry.id, box }] : [];
      }));
  }

  private hiddenMarks(entry: Entry, page: DocumentPage): readonly string[] {
    if (entry.marks?.page === page) return entry.marks.ids;
    const record = entry.live?.standInRecord();
    if (!record) return [];
    const shown = { ...page, objects: page.objects.map(object =>
      object.id === entry.id ? withModel3d(entry.molecule, record) : object) };
    const ids = [...storedModel3dOnPage(shown)?.hiddenMarkIds ?? []];
    entry.marks = { page, ids };
    return ids;
  }

  /** The molecule's opacity as the page puts it on a stored model: the page's own rule (layout-engine). */
  private opacity(entry: Entry): number {
    return nativeMoleculeObjectOpacity(entry.molecule);
  }

  private memoryOf(id: string): LiveModel3dMemory {
    let memory = this.memories.get(id);
    if (!memory) this.memories.set(id, memory = {});
    return memory;
  }

  /**
   * Tells picks which drawings a live view hides that the record does not yet (a model still opening), so that they go by
   * what is shown (`setShownStoredModel3d`).
   */
  private publishStandIns(): void {
    const next = new Map<MoleculeObject, MoleculeObject>();
    const ids: string[] = [];
    for (const entry of this.entries.values()) {
      if (!(this.enabled || entry.leaving) || !entry.paintVisible || !entry.live?.state().hidesDrawing) continue;
      let shown = this.standIns.get(entry.molecule);
      if (!shown) {
        if (moleculeDrawingHidden(entry.molecule)) continue;
        const record = entry.live.standInRecord();
        if (!record) continue;
        shown = withModel3d(entry.molecule, record);
      }
      next.set(entry.molecule, shown);
      ids.push(entry.id);
    }
    for (const molecule of this.standIns.keys()) if (!next.has(molecule)) setShownStoredModel3d(molecule, undefined);
    for (const [molecule, shown] of next) setShownStoredModel3d(molecule, shown);
    this.standIns = next;
    this.standInIds = ids.join(" ");
  }

  private drop(entry: Entry): void {
    entry.live?.dispose();
    entry.live = undefined;
    entry.asked = false;
    entry.group = undefined;
    entry.paintVisible = false;
    entry.marks = undefined;
  }

  private remove(entry: Entry): void {
    if (this.kept?.id === entry.id) this.abandon();
    this.drop(entry);
    this.entries.delete(entry.id);
  }

  private bump(): void {
    if (this.kept && !this.kept.handed && !this.handing) {
      // Not inside the live model's own report: it may still be using itself.
      this.handing = true;
      queueMicrotask(() => { this.handing = false; this.handKept(); });
    }
    this.publishStandIns();
    this.revision += 1;
    this.sayProgress();
    for (const listener of [...this.listeners]) listener();
  }

  /**
   * Tells the status line, as the panel tells itself, that a shape is being made or settles, and takes those words off
   * once the model is ready, refused or given up. Words that something else wrote since are never replaced.
   */
  private sayProgress(): void {
    const sync = this.syncState;
    const live = this.selectedId === undefined ? undefined : this.entries.get(this.selectedId)?.live?.state();
    const shown = this.progress;
    // Opening after a shape was made keeps its words; opening a stored model says nothing.
    const text = live?.phase === "preparing" ? MAKING_SHAPE_STATUS
      : live?.phase === "settling" || live?.renewing ? SETTLING_SHAPE_STATUS
        : live?.phase === "opening" ? shown?.text : undefined;
    if (!sync || text === shown?.text) return;
    const ours = shown !== undefined && !shown.quiet && shown.serial === sync.statusSerial?.();
    if (text === undefined) {
      this.progress = undefined;
      if (ours) sync.setStatus("");
      return;
    }
    // Something else has spoken since these words: they go on unsaid until this shape is done.
    if (shown && !ours) {
      this.progress = { text, quiet: true };
      return;
    }
    sync.setStatus(text);
    this.progress = { text, serial: sync.statusSerial?.() };
  }
}

/**
 * Counts the status writes that change the line (`Workshop3dSync.statusSerial`): one that leaves it as it is (the same
 * text, an empty one on an empty line) is no one speaking, so words about a shape still go when it is done. `next`
 * must be pure, as React's own updater.
 */
export function statusWriteCounter(initial: string): { write(next: string | ((present: string) => string)): void; serial(): number } {
  let text = initial;
  let serial = 0;
  return {
    write(next) {
      const value = typeof next === "function" ? next(text) : next;
      if (value !== text) serial += 1;
      text = value;
    },
    serial: () => serial
  };
}

/** What the page shows beside `moleculeId`, where its model may not stand in Both. */
export function workshop3dSurroundings(
  page: DocumentPage,
  moleculeId: string,
  live: readonly { id: string; box: LiveRect }[] = []
): { page: LiveRect; taken: readonly LiveRect[] } {
  // The page's own measure: turned objects, arrows and stored models as painted, hidden marks left out. A molecule in
  // Both takes its drawing and its model, two areas: the gap between them is free.
  const models = storedModel3dOnPage(page)?.models;
  const finite = (frame: LiveRect) => [frame.x, frame.y, frame.width, frame.height].every(Number.isFinite);
  const taken: LiveRect[] = pageContentObjects(page).flatMap(object => {
    if (object.id === moleculeId) return [];
    const model = object.type === "molecule" ? models?.get(object) : undefined;
    const frames = model && !model.hidesDrawing ? [pageFitObjectVisualBounds(withoutModel3d(object as MoleculeObject), page.objects), model.bounds]
      : [pageFitObjectVisualBounds(object, page.objects)];
    return frames.filter(finite);
  });
  for (const model of live) if (model.id !== moleculeId) taken.push(model.box);
  return { page: { x: 0, y: 0, width: page.width, height: page.height }, taken };
}

export function workshop3dSizeLimitStatus(reason: string): string {
  const counts = /\(got (\d+) atoms, (\d+) bonds\)/.exec(reason);
  return "3D Workshop unavailable: 3D Workshop handles at most 999 atoms and 999 bonds" +
    (counts ? ` (this structure has ${counts[1]} atoms and ${counts[2]} bonds).` : ".");
}

const NOT_EDITABLE = "3D Workshop needs an editable native molecule";
/** The status line while a new shape is made, and while it settles. */
export const MAKING_SHAPE_STATUS = "Making the 3D shape\u2026";
export const SETTLING_SHAPE_STATUS = "The 3D shape is settling\u2026";
/** Said when a new model ended before it was finished, with the drawing shown instead, or an earlier model. */
export const NOT_FINISHED_STATUS =
  "The 3D model was not finished, so the drawing was kept. Choose 3D Workshop again.";
export const NOT_FINISHED_EARLIER_STATUS = "The 3D model was not finished, so the earlier 3D model was kept.";
/** Said when 2D or Both is chosen for a drawing that lies partly or wholly past the page's edge. */
export const PAST_PAGE_STATUS = "The 2D drawing lies past the page\u2019s edge. Press an arrow key to bring it back.";

/** A reason that may end in a full stop, without it: the sentence it goes into adds exactly one. */
function withoutFullStop(reason: string): string {
  return reason.trim().replace(/[.\s]+$/, "");
}

/** Whether the drawing's own frame (the one a move holds to the page) reaches past the page's edge. */
function drawingPastPage(molecule: MoleculeObject, page: DocumentPage): boolean {
  const { x, y, width, height } = molecule;
  const slack = 1e-6;
  return x < -slack || y < -slack || x + width > page.width + slack || y + height > page.height + slack;
}
/** Said once when an edit leaves a stored model out of date: the drawing shows, and the molecule's menu updates it. */
export const OUTDATED_STATUS = "The 3D model is out of date: the structure changed, so the drawing is shown. " +
  "To update it, right-click the molecule and choose \u201cMake a new 3D model\u201d.";

/** Said when a drawing tool presses a molecule shown as its 3D model alone: its drawing is hidden, so nothing is edited. */
export const MODEL_ONLY_EDIT_STATUS = "This molecule is shown as its 3D model. To edit its drawing, show it in 2D first: " +
  "right-click the molecule and choose 2D.";

/** Said when a drawing tool presses a model that lies over another drawing. */
export const MODEL_COVERS_STATUS = "A 3D model lies over the drawing here. Move the model to edit what is under it.";

/** Draw 3D View in the molecule's menu: enabled for a current model on show and at rest, else disabled with the reason. */
function drawViewAction(molecule: MoleculeObject, read: Model3dReadResult, unsettled: boolean): CommandSpec {
  const disabledReason = unsettled ? DRAW_MODEL3D_VIEW_SETTLING : model3dDrawViewReason(read) ?? model3dDrawViewMetalReason(molecule);
  return {
    id: structureDrawModel3dViewCommandId, title: DRAW_MODEL3D_VIEW_LABEL, icon: "style", source: "core",
    enabled: disabledReason === undefined, ...(disabledReason ? { disabledReason } : {})
  };
}

/**
 * Why this object can't have a model made, or undefined when it can. `reopening`: a model it already has is opened again, which
 * takes a molecule of any size (an erase leaves one atom); only making a shape wants two atoms.
 */
function refusal(object: ChemDraftDocument["pages"][number]["objects"][number] | undefined, reopening = false): string | undefined {
  if (object?.type !== "molecule" || !isNativeMoleculeGraph(object) || object.atoms.length < (reopening ? 1 : 2)) return NOT_EDITABLE;
  const metals = nativeMoleculeUnmodeledMetalElements(object);
  const metal = metals.length ? model3dMetalRefusal(object, metals) : undefined;
  if (metal) return metal;
  const tooLarge = engine3dMoleculeSizeLimitReason(object);
  return tooLarge ? workshop3dSizeLimitStatus(tooLarge) : undefined;
}

/** Equal all through, as values: new objects made of the same content. */
function sameContent(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => sameContent(value, b[index]));
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && sameContent(left[key], right[key]));
}

/** What a kept press or key must be the same in: the objects without their stored 3D records. */
const withoutRecords = (objects: DocumentPage["objects"]) => objects.map(object => object.type === "molecule" ? withoutModel3d(object) : object);

/** The part of a model a pick names. */
const partOf = ({ atomId, bondId, hydrogen }: StoredPick): StoredPart => bondId !== undefined ? { bondId } : { atomId, ...(hydrogen ? { hydrogen } : {}) };

/** The same objects, each the very same, in the same order: only the selection may have changed. */
const sameObjects = (a: DocumentPage["objects"], b: DocumentPage["objects"]) => a === b || (a.length === b.length && a.every((object, i) => object === b[i]));

function selectedMolecule(sync: Workshop3dSync): MoleculeObject | undefined {
  const selection = singleMoleculeSelection(sync.document, sync.nativePartObjectIds);
  if (selection.objectIds.length !== 1) return undefined;
  const object = sync.page.objects.find(candidate => candidate.id === selection.objectIds[0]);
  return object?.type === "molecule" ? object : undefined;
}

/**
 * The paper the models are drawn on. Read from around the page, not from it: the window flips the
 * page's own color for one frame at each selection change to repaint it.
 */
export function useWorkshop3dPaper(pageRef: RefObject<HTMLDivElement | null>): Model3dPaper {
  const [paper, setPaper] = useState<Model3dPaper>(WHITE);
  useEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    const source = page.parentElement ?? page;
    const read = () => setPaper(current => {
      const next = model3dPaperForElement(source);
      return current.color === next.color && current.dark === next.dark ? current : next;
    });
    read();
    const observer = new MutationObserver(read);
    const themed = { attributes: true, attributeFilter: ["style", "class", "data-theme"] };
    observer.observe(page.ownerDocument.documentElement, themed);
    observer.observe(page.ownerDocument.body, themed);
    const print = page.ownerDocument.defaultView?.matchMedia?.("print");
    print?.addEventListener("change", read);
    return () => {
      observer.disconnect();
      print?.removeEventListener("change", read);
    };
  }, [pageRef]);
  return paper;
}

export function model3dPaperForElement(element: Element): Model3dPaper {
  const view = element.ownerDocument.defaultView;
  const color = view?.getComputedStyle(element).getPropertyValue("--cd-bg-page").trim() || "#ffffff";
  const rgb = parsePaperRgb(color) ?? [255, 255, 255];
  const dark = (0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!) / 255 < 0.45;
  return { color, dark };
}

function parsePaperRgb(color: string): [number, number, number] | undefined {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) return [1, 3, 5].map(index => parseInt(hex[1]!.slice(index, index + 2), 16)) as [number, number, number];
  const rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)[, ]+\s*(\d+(?:\.\d+)?)[, ]+\s*(\d+(?:\.\d+)?)/.exec(color);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : undefined;
}

export interface UseWorkshop3dOptions extends Workshop3dSync {
  tabId: string;
  /** Writes a tab's status whether it is shown or not (`setStatus` writes the shown one's). */
  setTabStatus?(tabId: string, message: string): void;
  /** As `setTabStatus`, made of the tab's present status. */
  updateTabStatus?(tabId: string, next: (present: string) => string): void;
  pageElement: RefObject<HTMLDivElement | null>;
  createLive?: Workshop3dLiveFactory;
}

/**
 * `workshop` is the same object for the life of the tab, and `layer` for the life of its zoom, so that
 * a render with nothing changed does nothing here.
 */
export function useWorkshop3d(options: UseWorkshop3dOptions): {
  layer: ReactNode;
  workshop: Workshop3dController;
  /** Changes when a live view hides or shows a drawing the record does not: the window filters its picks again. */
  standInKey: string;
  /** Changes when the layer starts or stops hiding a drawing's transform frame. */
  hiddenDrawingKey: string;
  /** `Workshop3dController.unsettledKey`: what is enabled for a model at rest is asked again when it changes. */
  unsettledKey: string;
  /** A held gesture ended: what waited for it goes on. */
  gestureEnded(): void;
} {
  const latest = useRef(options);
  latest.current = options;
  // The edited-since-selected mark is the tab's, kept across the controller made anew for it (the selection is the tab's too).
  const marks = useRef(new Map<string, { edited?: string }>());
  const controller = useMemo(() => {
    const mark = marks.current.get(options.tabId) ?? {};
    marks.current.set(options.tabId, mark);
    return new Workshop3dController(latest.current.createLive, mark);
  }, [options.tabId]);
  const standInKey = useSyncExternalStore(controller.subscribe, controller.standInKey, controller.standInKey);
  const hiddenDrawingKey = useSyncExternalStore(controller.subscribe, controller.hiddenDrawingKey, controller.hiddenDrawingKey);
  const unsettledKey = useSyncExternalStore(controller.subscribe, controller.unsettledKey, controller.unsettledKey);
  const [gesturesEnded, setGesturesEnded] = useState(0);
  const waiting = useRef(controller);
  waiting.current = controller;
  const gestureEnded = useCallback(() => {
    if (waiting.current.waiting) setGesturesEnded(count => count + 1);
  }, []);
  useEffect(() => {
    // A gesture whose end path releases no capture (a lost one) still ends with its pointer.
    const view = latest.current.pageElement.current?.ownerDocument.defaultView;
    if (!view) return;
    let timer: number | undefined;
    const ended = () => {
      view.clearTimeout(timer);
      timer = view.setTimeout(gestureEnded, 0);
    };
    const events = ["pointerup", "pointercancel", "lostpointercapture", "blur"] as const;
    for (const type of events) view.addEventListener(type, ended, true);
    return () => {
      view.clearTimeout(timer);
      for (const type of events) view.removeEventListener(type, ended, true);
    };
  }, [gestureEnded]);
  useLayoutEffect(() => {
    const { document, page, nativePartObjectIds, selectToolActive, editToolActive, editTool, paper, pxPerUnit, drawingHeld, movingIds } = latest.current;
    // A controller is made for each tab: what it says goes to its own tab, also once another is shown, so that words
    // about a shape made here never land on the tab shown next.
    const tab = latest.current.tabId;
    controller.sync({
      document, page, nativePartObjectIds, selectToolActive, paper, pxPerUnit, drawingHeld, movingIds,
      ...(editToolActive ? { editToolActive } : {}),
      ...(editTool ? { editTool } : {}),
      // Never into another tab's document.
      commit: (update, label) => latest.current.tabId === tab && latest.current.commit(update, label),
      commitEdit: (update, label, edited, check) =>
        latest.current.tabId === tab && latest.current.commitEdit?.(update, label, edited, check) === true,
      currentDocument: () => latest.current.tabId === tab ? latest.current.currentDocument?.() ?? latest.current.document : document,
      setStatus: message => {
        const { setTabStatus, setStatus } = latest.current;
        if (setTabStatus) setTabStatus(tab, message);
        else setStatus(message);
      },
      clearStatus: text => latest.current.updateTabStatus?.(tab, present => present === text ? "" : present),
      appendStatus: message => latest.current.appendStatus?.(message),
      statusSerial: () => latest.current.statusSerial?.() ?? 0,
      gestureHeld: () => latest.current.gestureHeld?.() === true,
      draftOpen: () => latest.current.draftOpen?.() === true,
      selectModel: id => { if (latest.current.tabId === tab) latest.current.selectModel?.(id); },
      cancelSpin3d: () => latest.current.cancelSpin3d(),
      selectTool: () => latest.current.selectTool(),
      modalDialogOpen: () => latest.current.modalDialogOpen()
    });
  }, [controller, options.document, options.page, JSON.stringify(options.nativePartObjectIds), options.selectToolActive, options.editToolActive, options.editTool, options.paper,
    options.pxPerUnit, options.drawingHeld, options.movingIds, gesturesEnded]);
  // Every render, after the sync: see `documentSeen`. Nothing runs with the try-out's tool not chosen.
  useLayoutEffect(() => {
    if (editToolOf(latest.current)) controller.documentSeen();
  });
  useEffect(() => subscribeToModalDialogChanges(controller.dialogsChanged), [controller]);
  useEffect(() => controller.release, [controller]);
  const layer = useMemo(
    () => createElement(Workshop3dLayer, { controller, pageElement: options.pageElement, pxPerUnit: options.pxPerUnit }),
    [controller, options.pageElement, options.pxPerUnit]);
  return { layer, workshop: controller, standInKey, hiddenDrawingKey, unsettledKey, gestureEnded };
}
