import {
  attachModel3d, defaultModel3dSettings, model3dGraphSignature, readModel3d, withModel3d,
  type ChemDraftDocument, type DocumentPage, type Model3dReadResult, type Model3dRecordV1, type Model3dSettings, type Model3dShow,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { pageContentObjects, pageFitObjectVisualBounds } from "@chemdraft/document-workflow-core";
import { planPageSvgRender, storedModel3dOnPage, type Model3dPaper } from "@chemdraft/layout-engine";
import { subscribeToModalDialogChanges } from "@chemdraft/shortcut-engine";
import { createElement, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { engine3dMoleculeSizeLimitReason } from "../../engine3dSidecar";
import {
  formatElementList, nativeMoleculeUnmodeledMetalElements, singleMoleculeSelection, uncarriedMarksRefusal
} from "../../documentWorkflow";
import {
  LiveModel3d, createSvgLiveModel3dSurface,
  type LiveModel3dOptions, type LiveModel3dState, type LiveRect
} from "../../model3d";
import type { CommandSpec } from "../../commands";
import { isNativeMoleculeGraph } from "../documentLookup";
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
}

export interface Workshop3dPanelState {
  selectedId?: string;
  live: LiveModel3dState;
  settings: Model3dSettings;
  size?: number;
}

/** What a panel uses. Its state is worked out only when a subscriber reads it. */
export interface Workshop3dPanel {
  subscribe(listener: () => void): () => void;
  /** The same object until something changes (for `useSyncExternalStore`). */
  snapshot(): Workshop3dPanelState;
  setShow(id: string, show: Model3dShow): void;
  setSetting<K extends keyof Model3dSettings>(key: K, value: Model3dSettings[K]): void;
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
  setStatus(message: string): void;
  cancelSpin3d(): void;
  /** Switches to the Select tool; false, having said why, when that can't be done now. */
  selectTool(): boolean;
  /** A dialog that holds this tab's document is open now. */
  modalDialogOpen(): boolean;
}

export interface Workshop3dLayerModel {
  id: string;
  molecule: MoleculeObject;
  layerIndex: number;
  hidesDrawing: boolean;
  hidesStoredModel: boolean;
  hiddenMarkIds: readonly string[];
}

const IDLE: LiveModel3dState = { phase: "2d", show: "2d", hidesDrawing: false, held: false };
const WHITE: Model3dPaper = { color: "#ffffff", dark: false };

/**
 * One tab's selected live model. All other stored models stay on the page's own paint path. It holds no
 * resource until a `<g>` is attached, and can be used again after `release`.
 */
export class Workshop3dController {
  private syncState?: Workshop3dSync;
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private readonly opacities = new WeakMap<object, number>();
  private readonly menus = new WeakMap<MoleculeObject, Model3dReadResult>();
  private revision = 0;
  private ended = false;
  private enabled = false;
  private blocked = false;
  private syncing = false;
  private selectedId?: string;
  private panelCache?: { revision: number; state: Workshop3dPanelState };

  constructor(private readonly createLive: Workshop3dLiveFactory = options => new LiveModel3d(options)) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly snapshot = (): number => this.revision;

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
    this.enabled = next.selectToolActive && !blocked;
    const selected = selectedMolecule(next);
    const selectedChanged = selected?.id !== this.selectedId;
    this.selectedId = selected?.id;
    if (selectedChanged && selected) this.ended = false;
    const had = this.entries.size;

    for (const entry of [...this.entries.values()]) {
      const molecule = selected?.id === entry.id ? selected : undefined;
      // A request made from another tool waits for the Select tool; choosing another tool or a dialog drops it.
      if (!molecule || (!this.enabled && (wasEnabled || blocked || entry.live !== undefined))) {
        this.remove(entry);
        continue;
      }
      const graphChanged = entry.molecule !== molecule && model3dGraphSignature(entry.molecule) !== model3dGraphSignature(molecule);
      if (graphChanged) entry.ask = undefined;
      entry.molecule = molecule;
      entry.live?.update(molecule);
      if (previous && previous.paper !== next.paper) entry.live?.setPaper(next.paper);
      if (previous && previous.pxPerUnit !== next.pxPerUnit) entry.live?.viewportChanged();
      if (!this.wanted(entry)) {
        this.remove(entry);
        if (graphChanged) next.setStatus("The molecule changed, so its 3D model was closed");
      }
    }

    if (this.enabled && !this.ended && selected && !this.entries.has(selected.id)) {
      const read = readModel3d(selected);
      if (read.status === "current" && read.model.show !== "2d") this.ensure(selected);
    }
    if (selectedChanged || had > 0 || this.entries.size > 0) this.bump();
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
      sync.setStatus("Select a structure before opening 3D Workshop");
      return;
    }
    if (selection.uncarriedMarkIds.length > 0) {
      sync.setStatus(uncarriedMarksRefusal("3D Workshop", selection.uncarriedMarkIds.length));
      return;
    }
    if (selection.objectIds.length !== 1) {
      sync.setStatus("Select a single structure for 3D Workshop");
      return;
    }
    this.request(selection.objectIds[0]!, "open");
  };

  readonly setShow = (id: string, show: Model3dShow): void => this.request(id, show);

  readonly renew = (id: string): void => this.request(id, "renew");

  readonly setSetting = <K extends keyof Model3dSettings>(key: K, value: Model3dSettings[K]): void => {
    const id = this.selectedId;
    if (id) this.entries.get(id)?.live?.setSetting(key, value);
  };

  /** Ends every live model until the selection changes or one is asked for. */
  readonly end = (): void => {
    this.ended = true;
    if (this.entries.size === 0) return;
    for (const entry of [...this.entries.values()]) this.remove(entry);
    this.bump();
  };

  /** Lets go of every live model and keeps the requests, for a layer that is taken down. */
  readonly release = (): void => {
    for (const entry of this.entries.values()) this.drop(entry);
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
    let read = this.menus.get(object);
    if (!read) this.menus.set(object, read = readModel3d(object));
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
      ...(read.status === "outdated" || read.status === "unreadable" ? [{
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

  panelState(): Workshop3dPanelState {
    const id = this.selectedId;
    const entry = id ? this.entries.get(id) : undefined;
    const read = entry && readModel3d(entry.molecule);
    return {
      ...(id ? { selectedId: id } : {}),
      live: entry?.live?.state() ?? IDLE,
      settings: read?.status === "current" ? { ...read.model.settings } : { ...defaultModel3dSettings },
      size: entry?.live?.size()
    };
  }

  readonly panel: Workshop3dPanel = {
    subscribe: this.subscribe,
    snapshot: () => {
      if (this.panelCache?.revision !== this.revision) this.panelCache = { revision: this.revision, state: this.panelState() };
      return this.panelCache.state;
    },
    setShow: this.setShow,
    setSetting: this.setSetting,
    renew: this.renew
  };

  layerModels(): readonly Workshop3dLayerModel[] {
    const page = this.syncState?.page;
    if (!page || !this.enabled) return [];
    return [...this.entries.values()].map(entry => {
      const state = entry.live?.state() ?? IDLE;
      const hidesDrawing = entry.paintVisible && state.hidesDrawing;
      return {
        id: entry.id, molecule: entry.molecule, layerIndex: page.objects.findIndex(object => object.id === entry.id),
        hidesDrawing,
        hidesStoredModel: entry.paintVisible && state.show !== "2d",
        hiddenMarkIds: hidesDrawing ? this.hiddenMarks(entry, page) : []
      };
    });
  }

  models(): readonly LiveModel3d[] {
    return [...this.entries.values()].flatMap(entry => entry.live ? [entry.live] : []);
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
        status: message => this.syncState?.setStatus(message),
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
      sync.setStatus(refused ?? NOT_EDITABLE);
      return;
    }
    if (sync.modalDialogOpen()) {
      sync.setStatus("Answer the open dialog first, then use 3D Workshop");
      return;
    }
    const read = readModel3d(molecule);
    const live = this.entries.get(id)?.live;
    const current = read.status === "current" && read.model.show !== "2d" ? read.model.show : undefined;
    let ask: Ask;
    if (what === "open") {
      ask = current ?? "3d";
    } else if (what === "renew") {
      if (read.status !== "outdated" && read.status !== "unreadable") {
        sync.setStatus(read.status === "none" ? "This molecule has no 3D model yet" : "This 3D model is up to date");
        return;
      }
      ask = what;
    } else {
      // Already the drawing alone.
      if (what === "2d" && !live && !current) return;
      // An update is offered, never made unasked (docs/architecture/model3d-storage.md).
      if (what !== "2d" && (read.status === "outdated" || read.status === "unreadable")) {
        sync.setStatus(read.status === "outdated"
          ? "The drawing changed since this 3D model was made. Choose \u201cMake a new 3D model\u201d to update it."
          : `This 3D model can\u2019t be read: ${read.reason}. Choose \u201cMake a new 3D model\u201d to replace it.`);
        return;
      }
      ask = what;
    }
    if (!sync.selectToolActive && !sync.selectTool()) return;
    sync.cancelSpin3d();
    this.ended = false;
    const entry = this.ensure(molecule);
    entry.ask = ask;
    this.carryOut(entry);
    this.bump();
  }

  private carryOut(entry: Entry): void {
    const { live, ask } = entry;
    if (!live || ask === undefined) return;
    entry.asked = false;
    if (ask === "renew") live.renew();
    else live.setShow(ask);
    entry.asked = true;
    this.used(entry);
  }

  /** A request is done once nothing of it is still under way. */
  private used(entry: Entry): void {
    const phase = entry.live?.state().phase;
    if (entry.asked && (phase === "2d" || phase === "rest")) entry.ask = undefined;
  }

  private wanted(entry: Entry): boolean {
    if (entry.ask !== undefined) return true;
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
    let stored = false;
    let why = "the drawing couldn\u2019t be changed";
    try {
      stored = sync.commit(current => attachModel3d(current, entry.id, record), label);
    } catch (error) {
      why = error instanceof Error ? error.message.replace(/\.$/, "") : String(error);
    }
    if (stored) return;
    entry.live?.refused();
    sync.setStatus(`${label} was not kept: ${why}.`);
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

  /** The molecule's opacity as the page puts it on a stored model: read off the page's own plan, not worked out here. */
  private opacity(entry: Entry): number {
    const known = this.opacities.get(entry.molecule.style);
    if (known !== undefined) return known;
    const read = readModel3d(entry.molecule);
    const record = entry.live?.standInRecord() ??
      (read.status === "current" ? { ...(read.model as Model3dRecordV1), show: "3d" as const } : undefined);
    const page = this.syncState?.page;
    if (!record || !page) return 1;
    const model = planPageSvgRender({ ...page, objects: [withModel3d(entry.molecule, record)] })
      .fragments.find(fragment => fragment.attrs["data-model3d-style"] !== undefined);
    if (!model) return 1;
    const opacity = Number(model.attrs.opacity ?? 1);
    this.opacities.set(entry.molecule.style, opacity);
    return opacity;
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
    this.revision += 1;
    for (const listener of [...this.listeners]) listener();
  }
}

/** What the page shows beside `moleculeId`, where its model may not stand in Both. */
export function workshop3dSurroundings(
  page: DocumentPage,
  moleculeId: string,
  live: readonly { id: string; box: LiveRect }[] = []
): { page: LiveRect; taken: readonly LiveRect[] } {
  // The page's own measure: turned objects, arrows and stored models as painted, hidden marks left out.
  const taken: LiveRect[] = pageContentObjects(page).flatMap(object => {
    if (object.id === moleculeId) return [];
    const frame = pageFitObjectVisualBounds(object, page.objects);
    return [frame.x, frame.y, frame.width, frame.height].every(Number.isFinite) ? [frame] : [];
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
  pageElement: RefObject<HTMLDivElement | null>;
  createLive?: Workshop3dLiveFactory;
}

/**
 * `workshop` is the same object for the life of the tab, and `layer` for the life of its zoom, so that
 * a render with nothing changed does nothing here.
 */
export function useWorkshop3d(options: UseWorkshop3dOptions): { layer: ReactNode; workshop: Workshop3dController } {
  const latest = useRef(options);
  latest.current = options;
  const controller = useMemo(() => new Workshop3dController(latest.current.createLive), [options.tabId]);
  useLayoutEffect(() => {
    const { document, page, nativePartObjectId, selectToolActive, paper, pxPerUnit } = latest.current;
    controller.sync({
      document, page, nativePartObjectId, selectToolActive, paper, pxPerUnit,
      commit: (update, label) => latest.current.commit(update, label),
      setStatus: message => latest.current.setStatus(message),
      cancelSpin3d: () => latest.current.cancelSpin3d(),
      selectTool: () => latest.current.selectTool(),
      modalDialogOpen: () => latest.current.modalDialogOpen()
    });
  }, [controller, options.document, options.page, options.nativePartObjectId, options.selectToolActive, options.paper,
    options.pxPerUnit]);
  useEffect(() => subscribeToModalDialogChanges(controller.dialogsChanged), [controller]);
  useEffect(() => controller.release, [controller]);
  const layer = useMemo(
    () => createElement(Workshop3dLayer, { controller, pageElement: options.pageElement, pxPerUnit: options.pxPerUnit }),
    [controller, options.pageElement, options.pxPerUnit]);
  return { layer, workshop: controller };
}
