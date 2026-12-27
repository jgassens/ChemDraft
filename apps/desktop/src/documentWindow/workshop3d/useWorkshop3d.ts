import {
  attachModel3d, defaultModel3dSettings, model3dGraphSignature, readModel3d, withModel3d, withoutModel3d,
  type ChemDraftDocument, type DocumentPage, type Model3dReadResult, type Model3dRecordV1, type Model3dSettings, type Model3dShow,
  type MoleculeObject
} from "@chemdraft/chem-core";
import {
  holdsStoredModel3d, moleculeDrawingHidden, pageContentObjects, pageFitObjectVisualBounds, setShownStoredModel3d
} from "@chemdraft/document-workflow-core";
import {
  nativeMoleculeObjectOpacity, storedModel3dOnPage, type Model3dPaper
} from "@chemdraft/layout-engine";
import { subscribeToModalDialogChanges } from "@chemdraft/shortcut-engine";
import {
  createElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode,
  type RefObject
} from "react";
import { flushSync } from "react-dom";
import { engine3dMoleculeSizeLimitReason } from "../../engine3dSidecar";
import {
  formatElementList, nativeMoleculeUnmodeledMetalElements, singleMoleculeSelection, uncarriedMarksRefusal
} from "../../documentWorkflow";
import {
  LiveModel3d, createSvgLiveModel3dSurface, model3dSessionSeed,
  type LiveModel3dMemory, type LiveModel3dOptions, type LiveModel3dState, type LiveRect
} from "../../model3d";
import { canvasPointCoveredAbove, hitToleranceForScale } from "../../interaction/hitTest";
import { structureDrawModel3dViewCommandId, type CommandSpec } from "../../commands";
import { isNativeMoleculeGraph } from "../documentLookup";
import { WEB_DEMO } from "../../webDemo/flag";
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
  /** The marks the page's rule leaves out while the model stands in for the drawing, per page. */
  marks?: { page: DocumentPage; ids: readonly string[] };
  /** 3D or Both asked while a renewal waits for its live model: the renewal opens to it. */
  joinShow?: Model3dShow;
  /** Draw 3D View wrote a new drawing: the model on show, as it was, folds into it at the next sync. */
  fold?: Model3dShow;
  /** That fold is under way. */
  folding?: boolean;
}

/** A record waiting to be stored. `left` is the page its model was left on: stored only over that very drawing. */
interface Waiting { id: string; record: Model3dRecordV1; label: string; left?: DocumentPage }

/** What models that are ending hand out and say, until they are gone. */
interface Leaving { records: Waiting[]; words: { id: string; text: string }[] }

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
  nativePartObjectId?: string;
  selectToolActive: boolean;
  paper: Model3dPaper;
  pxPerUnit: number;
  commit(update: (current: ChemDraftDocument) => ChemDraftDocument, label: string): boolean;
  /** Runs `run` and shows what it changed at once: a tab about to be closed or quit is then seen as changed. */
  atOnce?(run: () => void): void;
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
}

const IDLE: LiveModel3dState = { phase: "2d", show: "2d", hidesDrawing: false, held: false };
const WHITE: Model3dPaper = { color: "#ffffff", dark: false };

/**
 * One tab's selected live model. All other stored models stay on the page's own paint path. It holds no
 * resource until a `<g>` is attached, and can be used again after `release`.
 */
export class Workshop3dController {
  /** Temporary, gone with the old window: the browser demo keeps that one, so the Workshop never hears of its page. */
  get off(): boolean { return WEB_DEMO; }
  private syncState?: Workshop3dSync;
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private readonly menus = new WeakMap<MoleculeObject, Model3dReadResult>();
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
  private deferred: Waiting[] = [];
  /** Set while models are ending: what they hand out and say is kept here until they are gone. */
  private leaving?: Leaving;
  /** Records that were not kept, so that Draw 3D View never draws an older view than the one on show. */
  private lostCount = 0;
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
  private panelStatus?: { text: string; molecule: MoleculeObject; show: Model3dShow; selectToolActive: boolean };
  private panelCache?: { revision: number; state: Workshop3dPanelState };

  constructor(private readonly createLive: Workshop3dLiveFactory = options => new LiveModel3d(options)) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly snapshot = (): number => this.revision;
  /** Changes when a live view hides or gives back a drawing the record does not: picks are asked again. */
  readonly standInKey = (): string => this.standInIds;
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
    if (this.off || this.syncing) return;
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
    this.enabled = next.selectToolActive && !blocked;
    const selected = selectedMolecule(next);
    const selectedChanged = selected?.id !== this.selectedId;
    const selectedObjectChanged = selectedChanged || selected !== this.selectedObject &&
      (selected !== undefined && holdsStoredModel3d(selected) || this.selectedObject !== undefined && holdsStoredModel3d(this.selectedObject));
    if (selectedChanged) this.panelStatus = undefined;
    this.selectedObject = selected;
    this.selectedId = selected?.id;
    if (selectedChanged && selected) this.ended = this.paused = false;
    const had = this.entries.size;
    // Read before anything is written here: whether an edit (an Undo, a tool) has spoken since the last call.
    const serial = next.statusSerial?.();
    const ownWords = this.progress !== undefined && !this.progress.quiet && this.progress.serial === serial;
    const spoken = !ownWords && serial !== this.statusSeen;
    const leaving: Leaving = { records: [], words: [] };
    // Only the selection, the tool, a dialog or the tab changed: else a record would be a step over that change.
    const drawingKept = had > 0 && previous !== undefined && sameDrawing(previous.page, next.page);

    for (const entry of [...this.entries.values()]) {
      const molecule = selected?.id === entry.id ? selected : undefined;
      // A request made from another tool waits for the Select tool; choosing another tool or a dialog drops it.
      if (!molecule || (!this.enabled && (wasEnabled || blocked || entry.live !== undefined))) {
        this.leave(entry, next.page, drawingKept, "the drawing changed", leaving);
        continue;
      }
      const graphChanged = entry.molecule !== molecule && model3dGraphSignature(entry.molecule) !== model3dGraphSignature(molecule);
      if (graphChanged) entry.ask = undefined;
      const redrawn = entry.molecule !== molecule;
      entry.molecule = molecule;
      this.follow(entry, molecule, next.page, leaving);
      if (entry.fold && redrawn) this.foldIntoNewDrawing(entry);
      // A committed move takes its preview off in this frame: the live picture is there with it.
      if (redrawn) entry.live?.drawNow();
      if (previous && previous.paper !== next.paper) entry.live?.setPaper(next.paper);
      if (previous && previous.pxPerUnit !== next.pxPerUnit) entry.live?.viewportChanged();
      if (!this.wanted(entry)) this.remove(entry);
    }
    this.deferred.push(...leaving.records);
    const status = this.panelStatus;
    const statusCleared = status !== undefined && (status.molecule !== selected ||
      status.show !== (selected ? this.showOf(selected) : "2d") || status.selectToolActive !== next.selectToolActive);
    if (statusCleared) this.panelStatus = undefined;

    // A press that selects may be a drag: the picture pressed stays the one that moves, and the live one takes over after.
    this.postponed = false;
    if (this.enabled && !this.ended && selected && !this.entries.has(selected.id)) {
      const read = readModel3d(selected);
      if (read.status === "current" && read.model.show !== "2d") {
        if (next.gestureHeld?.()) this.postponed = true;
        else this.ensure(selected);
      }
    }
    for (const { id, text } of leaving.words) this.say(next, text, id, spoken);
    // Said after the edit's own words: not while a label is typed or a drag previews the edit.
    const editing = this.held() || next.draftOpen?.() === true;
    this.unchecked = editing && this.readsSeen.size > 0 && next.page.objects !== this.seenObjects;
    if (!editing) {
      const outdated = this.newlyOutdated(next.page);
      if (outdated) this.say(next, OUTDATED_STATUS, outdated, next.statusSerial?.() !== this.statusSeen);
      this.statusSeen = next.statusSerial?.();
    }
    if (!this.held() && this.deferred.length) this.flushDeferred(next);
    if (selectedObjectChanged || statusCleared || previous !== undefined && previous.selectToolActive !== next.selectToolActive ||
        had > 0 || this.entries.size > 0) this.bump();
  }

  private say(sync: Workshop3dSync, message: string, id?: string, afterEdit = false): void {
    const object = id === undefined ? undefined : sync.page.objects.find(candidate => candidate.id === id);
    this.panelStatus = object?.type === "molecule" ? {
      text: message, molecule: object, show: this.showOf(object), selectToolActive: sync.selectToolActive
    } : undefined;
    // An edit's own warning follows its words; it never replaces them.
    if (afterEdit && sync.appendStatus) sync.appendStatus(message);
    else sync.setStatus(message);
    this.spoke();
    this.bump();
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
    for (const waiting of this.deferred.splice(0)) this.storeWaiting(sync, waiting);
  }

  private storeWaiting(sync: Workshop3dSync, { id, record, label, left }: Waiting): void {
    const molecule = sync.page.objects.find(object => object.id === id);
    if (molecule?.type !== "molecule" || model3dGraphSignature(molecule) !== record.graphSignature) {
      this.lostCount += 1;
      this.say(sync, `${label} was not kept: the drawing changed.`, id);
      return;
    }
    this.store(id, record, label, left);
  }

  /**
   * Ends a model the user did not put back to 2D. With the drawing as it was, a new shape that only settles is kept.
   * With the drawing changed, nothing is stored: a record now would be a new step, taking Redo away or bringing back
   * what was undone. A new model lost either way is said to be, unless its molecule went.
   */
  private leave(entry: Entry, page: DocumentPage, drawingKept: boolean, why: string, leaving: Leaving): void {
    this.ending(entry, page, leaving, () => {
      if (drawingKept) entry.live?.keepSettling();
      else entry.live?.discardDue(why);
      this.remove(entry);
    });
  }

  /** The live model is told of the molecule as it is now, which may end a new shape: said as `leave` says it. */
  private follow(entry: Entry, molecule: MoleculeObject, page: DocumentPage, leaving: Leaving): void {
    const live = entry.live;
    if (!live?.unfinished()) live?.update(molecule);
    else this.ending(entry, page, leaving, () => live.update(molecule), () => live.unfinished());
  }

  private ending(
    entry: Entry, page: DocumentPage, leaving: Leaving, run: () => void, goesOn: () => boolean = () => false
  ): void {
    const fresh = entry.live?.unfinished() === true;
    const handedOut = leaving.records.length;
    const said = leaving.words.length;
    this.leaving = leaving;
    try {
      run();
    } finally {
      this.leaving = undefined;
    }
    if (!fresh || goesOn() || leaving.records.length > handedOut) return;
    // One sentence says it: whatever the ending model said of its parts is dropped.
    leaving.words.length = said;
    const molecule = page.objects.find(object => object.id === entry.id);
    if (molecule?.type === "molecule") leaving.words.push({ id: entry.id, text: notFinishedStatus(molecule) });
  }

  /** A dialog opened or closed: the same view, judged again. */
  readonly dialogsChanged = (): void => {
    const sync = this.syncState;
    if (sync && !this.syncing && sync.modalDialogOpen() !== this.blocked) this.sync(sync);
  };

  readonly open = (): void => {
    const sync = this.syncState;
    if (!sync) return;
    const selection = singleMoleculeSelection(sync.document,
      sync.nativePartObjectId ? [sync.nativePartObjectId] : []);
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
    const sync = this.syncState;
    if (!sync || this.entries.size === 0 && this.deferred.length === 0) return;
    // A drag or a typed entry under way has its preview in the document: a write now would keep it.
    const clear = !this.held();
    const leaving: Leaving = { records: [], words: [] };
    for (const entry of [...this.entries.values()]) {
      this.leave(entry, sync.page, clear, "the drawing was being changed", leaving);
    }
    for (const { id, text } of leaving.words) this.say(sync, text, id);
    // Stored before this returns: whether to ask about saving the tab is decided right after.
    const waiting = clear ? [...this.deferred.splice(0), ...leaving.records] : [];
    if (waiting.length) {
      const store = () => { for (const next of waiting) this.storeWaiting(sync, next); };
      if (sync.atOnce) sync.atOnce(store);
      else store();
    }
    this.bump();
  }

  /** Lets go of every live model and keeps the requests, for a layer that is taken down. */
  readonly release = (): void => {
    for (const entry of this.entries.values()) this.drop(entry);
    this.publishStandIns();
    // No shape is made here now: the tab, left or not, must not keep saying one is.
    const shown = this.progress;
    this.progress = undefined;
    if (shown) this.syncState?.clearStatus?.(shown.text);
  };

  /** The choices for the molecule that was right-clicked; none with several objects selected. */
  readonly contextCommands = (id: string): readonly CommandSpec[] => {
    const sync = this.syncState;
    const object = sync?.page.objects.find(candidate => candidate.id === id);
    if (!sync || object?.type !== "molecule") return [];
    if (sync.document.selection.objectIds.length > 1) {
      const single = singleMoleculeSelection(sync.document, sync.nativePartObjectId ? [sync.nativePartObjectId] : []);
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
      drawViewAction(read, this.unsettled(id)),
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
      ? drawModel3dViewDisabledReason(sync.document, sync.nativePartObjectId, this.unsettled, molecule => this.readOf(molecule)) : undefined;
    return {
      ...(id ? { selectedId: id } : {}),
      ...(drawViewReason ? { drawViewReason } : {}),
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
    if (!page || !this.enabled) return [];
    const moving = new Set(this.syncState?.movingIds ?? []);
    return [...this.entries.values()].map(entry => {
      const state = entry.live?.state() ?? IDLE;
      const hidesDrawing = entry.paintVisible && state.hidesDrawing;
      const isMoving = moving.has(entry.id);
      return {
        id: entry.id, molecule: entry.molecule, layerIndex: page.objects.findIndex(object => object.id === entry.id),
        // While the page's own picture moves, turns or resizes, it must be seen.
        hidesDrawing: hidesDrawing && !isMoving,
        hidesStoredModel: entry.paintVisible && state.show !== "2d" && !isMoving,
        hiddenMarkIds: hidesDrawing && !isMoving ? this.hiddenMarks(entry, page) : [],
        moving: isMoving
      };
    });
  }

  models(): readonly LiveModel3d[] {
    return [...this.entries.values()].flatMap(entry => entry.live ? [entry.live] : []);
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
          if (this.leaving) this.leaving.words.push({ id, text: message });
          else if (sync) this.say(sync, message, id);
        },
        changed: () => {
          this.used(entry);
          this.bump();
        }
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
    this.carryOut(entry);
    this.bump();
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
    if (!sync.selectToolActive && !sync.selectTool()) return;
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
    if (this.leaving) {
      this.leaving.records.push({ id: entry.id, record, label, left: sync.page });
      return;
    }
    // The gesture's own change lands first; this record, made for the drawing as it was, turns with it (drawnAt).
    if (this.held() && !this.finishing) {
      this.deferred.push({ id: entry.id, record, label });
      return;
    }
    this.flushDeferred(sync);
    this.store(entry.id, record, label);
  }

  private store(id: string, record: Model3dRecordV1, label: string, left?: DocumentPage): void {
    const sync = this.syncState;
    if (!sync) return;
    let stored = false;
    let why = "the drawing couldn\u2019t be changed";
    try {
      stored = sync.commit(current => {
        if (left) {
          // A press that left the model may have gone on to drag what it selected: that is the user's own step.
          const moved = new Set(current.selection.objectIds);
          moved.delete(id);
          if (!sameDrawing(left, current.pages[0]!, moved)) {
            why = "the drawing changed";
            return current;
          }
        }
        return attachModel3d(current, id, record);
      }, label);
    } catch (error) {
      why = withoutFullStop(error instanceof Error ? error.message : String(error));
    }
    if (stored) return;
    this.lostCount += 1;
    this.entries.get(id)?.live?.refused();
    this.say(sync, `${label} was not kept: ${why}.`, id);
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
    for (const entry of this.enabled ? this.entries.values() : []) {
      if (!entry.paintVisible || !entry.live?.state().hidesDrawing) continue;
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
    this.drop(entry);
    this.entries.delete(entry.id);
  }

  private bump(): void {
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
/** Said when a new model ended before it was kept, with the drawing shown instead, or an earlier model. */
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
function drawViewAction(read: Model3dReadResult, unsettled: boolean): CommandSpec {
  const disabledReason = unsettled ? DRAW_MODEL3D_VIEW_SETTLING : model3dDrawViewReason(read);
  return {
    id: structureDrawModel3dViewCommandId, title: DRAW_MODEL3D_VIEW_LABEL, icon: "style", source: "core",
    enabled: disabledReason === undefined, ...(disabledReason ? { disabledReason } : {})
  };
}

/** Why this object can't have a model, or undefined when it can. */
function refusal(object: ChemDraftDocument["pages"][number]["objects"][number] | undefined): string | undefined {
  if (object?.type !== "molecule" || !isNativeMoleculeGraph(object) || object.atoms.length < 2) return NOT_EDITABLE;
  const metals = nativeMoleculeUnmodeledMetalElements(object);
  if (metals.length) {
    return `3D Workshop can't model ${formatElementList(metals)}: UFF has no usable parameters for coordination geometry`;
  }
  const tooLarge = engine3dMoleculeSizeLimitReason(object);
  return tooLarge ? workshop3dSizeLimitStatus(tooLarge) : undefined;
}

/** Whether the page holds the very same objects as `before`, but for any named in `moved`. */
function sameDrawing(before: DocumentPage, after: DocumentPage, moved?: ReadonlySet<string>): boolean {
  return before.width === after.width && before.height === after.height && before.objects.length === after.objects.length &&
    before.objects.every((object, index) => {
      const now = after.objects[index]!;
      return now === object || now.id === object.id && moved?.has(object.id) === true;
    });
}

/** What the status line says of a new model that ended before it was kept, going by what the page shows instead. */
function notFinishedStatus(molecule: MoleculeObject): string {
  const read = readModel3d(molecule);
  return read.status === "current" && read.model.show !== "2d" ? NOT_FINISHED_EARLIER_STATUS : NOT_FINISHED_STATUS;
}

function selectedMolecule(sync: Workshop3dSync): MoleculeObject | undefined {
  const selection = singleMoleculeSelection(sync.document, sync.nativePartObjectId ? [sync.nativePartObjectId] : []);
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
  /** `Workshop3dController.unsettledKey`: what is enabled for a model at rest is asked again when it changes. */
  unsettledKey: string;
  /** A held gesture ended: what waited for it goes on. */
  gestureEnded(): void;
} {
  const latest = useRef(options);
  latest.current = options;
  const controller = useMemo(() => new Workshop3dController(latest.current.createLive), [options.tabId]);
  const standInKey = useSyncExternalStore(controller.subscribe, controller.standInKey, controller.standInKey);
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
    if (!view || waiting.current.off) return;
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
    const { document, page, nativePartObjectId, selectToolActive, paper, pxPerUnit, drawingHeld, movingIds } = latest.current;
    // A controller is made for each tab: what it says goes to its own tab, also once another is shown, so that words
    // about a shape made here never land on the tab shown next.
    const tab = latest.current.tabId;
    controller.sync({
      document, page, nativePartObjectId, selectToolActive, paper, pxPerUnit, drawingHeld, movingIds,
      // Never into another tab's document.
      commit: (update, label) => latest.current.tabId === tab && latest.current.commit(update, label),
      atOnce: run => flushSync(run),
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
      cancelSpin3d: () => latest.current.cancelSpin3d(),
      selectTool: () => latest.current.selectTool(),
      modalDialogOpen: () => latest.current.modalDialogOpen()
    });
  }, [controller, options.document, options.page, options.nativePartObjectId, options.selectToolActive, options.paper,
    options.pxPerUnit, options.drawingHeld, options.movingIds, gesturesEnded]);
  useEffect(() => subscribeToModalDialogChanges(controller.dialogsChanged), [controller]);
  useEffect(() => controller.release, [controller]);
  const layer = useMemo(
    () => createElement(Workshop3dLayer, { controller, pageElement: options.pageElement, pxPerUnit: options.pxPerUnit }),
    [controller, options.pageElement, options.pxPerUnit]);
  return { layer, workshop: controller, standInKey, unsettledKey, gestureEnded };
}
