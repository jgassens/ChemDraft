import {
  attachModel3d, defaultModel3dSettings, model3dGraphSignature, readModel3d,
  type ChemDraftDocument, type DocumentPage, type Model3dRecordV1, type Model3dSettings, type Model3dShow, type MoleculeObject
} from "@chemdraft/chem-core";
import { storedModel3dOnPage, type Model3dPaper } from "@chemdraft/layout-engine";
import { createElement, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { engine3dMoleculeSizeLimitReason } from "../../engine3dSidecar";
import {
  formatElementList, nativeMoleculeUnmodeledMetalElements, singleMoleculeSelection, uncarriedMarksRefusal
} from "../../documentWorkflow";
import {
  LiveModel3d, connectLiveModel3dPointer, createSvgLiveModel3dSurface,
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
type LiveOptionsWithSurroundings = LiveModel3dOptions & {
  surroundings?: () => { page: LiveRect; taken: readonly LiveRect[] };
};

interface Entry {
  id: string;
  molecule: MoleculeObject;
  requested: boolean;
  live?: LiveModel3d;
  group?: SVGGElement;
  paintVisible: boolean;
  pendingShow?: Model3dShow;
  pendingRenew?: boolean;
}

export interface Workshop3dPanelState {
  selectedId?: string;
  live: LiveModel3dState;
  settings: Model3dSettings;
  size?: number;
}

export interface Workshop3dSync {
  document: ChemDraftDocument;
  page: DocumentPage;
  nativePartObjectId?: string;
  enabled: boolean;
  paper: Model3dPaper;
  pxPerUnit: number;
  commit(update: (current: ChemDraftDocument) => ChemDraftDocument, label: string): boolean;
  setStatus(message: string): void;
  cancelSpin3d(): void;
}

export interface Workshop3dLayerModel {
  id: string;
  molecule: MoleculeObject;
  layerIndex: number;
  hidesDrawing: boolean;
  hidesStoredModel: boolean;
}

const IDLE: LiveModel3dState = { phase: "2d", show: "2d", hidesDrawing: false, held: false };
const WHITE: Model3dPaper = { color: "#ffffff", dark: false };

/** One tab's selected live model. All other stored models stay on the page's own paint path. */
export class Workshop3dController {
  private syncState?: Workshop3dSync;
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private disposed = false;
  private ended = false;
  private selectedId?: string;

  constructor(private readonly createLive: Workshop3dLiveFactory = options => new LiveModel3d(options)) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly snapshot = (): number => this.revision;

  sync(next: Workshop3dSync): void {
    if (this.disposed) return;
    const previous = this.syncState;
    this.syncState = next;
    const selection = singleMoleculeSelection(next.document,
      next.nativePartObjectId ? [next.nativePartObjectId] : []);
    const id = selection.objectIds.length === 1 ? selection.objectIds[0] : undefined;
    const selected = next.page.objects.find(object => object.id === id);
    const selectedId = selected?.type === "molecule" ? selected.id : undefined;
    if (selectedId !== this.selectedId) {
      this.selectedId = selectedId;
      if (selectedId !== undefined) this.ended = false;
    }
    let changed = previous?.document !== next.document || previous?.page !== next.page ||
      previous?.enabled !== next.enabled || previous?.nativePartObjectId !== next.nativePartObjectId;

    for (const entry of [...this.entries.values()]) {
      const molecule = selectedId === entry.id && selected?.type === "molecule" ? selected : undefined;
      if (!next.enabled || !molecule) {
        this.remove(entry);
        changed = true;
        continue;
      }
      const oldSignature = model3dGraphSignature(entry.molecule);
      const graphChanged = oldSignature !== model3dGraphSignature(molecule);
      if (graphChanged) {
        entry.requested = false;
        entry.pendingShow = entry.pendingRenew = undefined;
      }
      entry.molecule = molecule;
      entry.live?.update(molecule);
      entry.live?.setSelected(true);
      entry.live?.setPaper(next.paper);
      if (previous?.pxPerUnit !== next.pxPerUnit) entry.live?.viewportChanged();
      const read = readModel3d(molecule);
      const wanted = entry.requested || (read.status === "current" && read.model.show !== "2d");
      if (!wanted) {
        this.remove(entry);
        changed = true;
        if (graphChanged) next.setStatus("The molecule changed, so its 3D model was closed");
      }
    }

    if (next.enabled && !this.ended && selected?.type === "molecule") {
      const read = readModel3d(selected);
      if (read.status === "current" && read.model.show !== "2d" && !this.entries.has(selected.id)) {
        this.ensure(selected);
        changed = true;
      }
    }
    if (changed) this.bump();
  }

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
    const id = selection.objectIds[0]!;
    const molecule = sync.page.objects.find(object => object.id === id);
    if (!this.refusal(molecule, sync)) {
      sync.cancelSpin3d();
      const read = readModel3d(molecule as MoleculeObject);
      this.ask(id!, "show", read.status === "current" && read.model.show !== "2d" ? undefined : "3d");
    }
  };

  readonly setShow = (id: string, show: Model3dShow): void => {
    const sync = this.syncState;
    const molecule = sync?.page.objects.find(object => object.id === id);
    if (!sync || this.refusal(molecule, sync)) return;
    sync.cancelSpin3d();
    this.ask(id, "show", show);
  };

  readonly renew = (id: string): void => {
    const sync = this.syncState;
    const molecule = sync?.page.objects.find(object => object.id === id);
    if (!sync || this.refusal(molecule, sync)) return;
    sync.cancelSpin3d();
    this.ask(id, "renew");
  };

  readonly setSetting = <K extends keyof Model3dSettings>(key: K, value: Model3dSettings[K]): void => {
    const id = this.syncState && selectedEntryId(this.syncState);
    if (id) this.entries.get(id)?.live?.setSetting(key, value);
  };

  readonly end = (): void => {
    this.ended = true;
    let changed = false;
    for (const entry of [...this.entries.values()]) {
      this.remove(entry);
      changed = true;
    }
    if (changed) this.bump();
  };

  readonly contextCommands = (id: string): readonly CommandSpec[] => {
    const object = this.syncState?.page.objects.find(candidate => candidate.id === id);
    if (object?.type !== "molecule") return [];
    const read = readModel3d(object);
    const show = read.status === "current" || read.status === "outdated" ? read.model.show : "2d";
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

  readonly invoke = (commandId: string): boolean => {
    const id = this.syncState && selectedEntryId(this.syncState);
    if (!id) return false;
    if (commandId === WORKSHOP3D_SHOW_2D_COMMAND_ID) this.setShow(id, "2d");
    else if (commandId === WORKSHOP3D_SHOW_3D_COMMAND_ID) this.setShow(id, "3d");
    else if (commandId === WORKSHOP3D_SHOW_BOTH_COMMAND_ID) this.setShow(id, "both");
    else if (commandId === WORKSHOP3D_RENEW_COMMAND_ID) this.renew(id);
    else return false;
    return true;
  };

  panelState(): Workshop3dPanelState {
    const sync = this.syncState;
    const id = sync && selectedEntryId(sync);
    const entry = id ? this.entries.get(id) : undefined;
    const molecule = entry?.molecule;
    const read = molecule && readModel3d(molecule);
    return {
      ...(id ? { selectedId: id } : {}),
      live: entry?.live?.state() ?? IDLE,
      settings: read?.status === "current" ? { ...read.model.settings } : { ...defaultModel3dSettings },
      size: entry?.live?.size()
    };
  }

  layerModels(): readonly Workshop3dLayerModel[] {
    const page = this.syncState?.page;
    if (!page) return [];
    return [...this.entries.values()].map(entry => {
      const state = entry.live?.state() ?? IDLE;
      return {
        id: entry.id, molecule: entry.molecule, layerIndex: page.objects.findIndex(object => object.id === entry.id),
        hidesDrawing: entry.paintVisible && state.hidesDrawing,
        hidesStoredModel: entry.paintVisible && state.show !== "2d"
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
    if (!entry || entry.group === group) return;
    entry.live?.dispose();
    entry.live = undefined;
    entry.group = group ?? undefined;
    entry.paintVisible = false;
    if (!group || !this.syncState) {
      this.bump();
      return;
    }
    const sync = this.syncState;
    const surface = createSvgLiveModel3dSurface(group);
    const options: LiveOptionsWithSurroundings = {
      molecule: entry.molecule,
      owner: {
        record: (record, label) => this.record(entry, record, label),
        status: sync.setStatus,
        changed: () => this.bump()
      },
      surface: {
        draw: picture => {
          surface.draw(picture);
          const opacity = moleculeOpacity(entry.molecule);
          const painted = group.querySelector("[data-live-model3d='model']");
          if (painted) {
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
    };
    entry.live = this.createLive(options);
    entry.live.setSelected(true);
    if (entry.pendingRenew) entry.live.renew();
    else if (entry.pendingShow) entry.live.setShow(entry.pendingShow);
    entry.pendingRenew = entry.pendingShow = undefined;
    this.bump();
  }

  private ask(id: string, kind: "show" | "renew", show?: Model3dShow): void {
    this.ended = false;
    const sync = this.syncState;
    const object = sync?.page.objects.find(candidate => candidate.id === id);
    if (!sync || object?.type !== "molecule") return;
    const read = readModel3d(object);
    if (kind === "show" && show === "2d" && !this.entries.get(id)?.live &&
      (read.status !== "current" || read.model.show === "2d")) return;
    const entry = this.ensure(object);
    entry.requested = kind === "renew" || show !== "2d";
    entry.pendingShow = kind === "show" ? show : undefined;
    entry.pendingRenew = kind === "renew";
    if (entry.live) {
      if (entry.pendingRenew) entry.live.renew();
      else if (entry.pendingShow) entry.live.setShow(entry.pendingShow);
      entry.pendingRenew = entry.pendingShow = undefined;
    }
    this.bump();
  }

  private ensure(molecule: MoleculeObject): Entry {
    const existing = this.entries.get(molecule.id);
    if (existing) return existing;
    const entry: Entry = { id: molecule.id, molecule, requested: false, paintVisible: false };
    this.entries.set(molecule.id, entry);
    return entry;
  }

  private refusal(molecule: ChemDraftDocument["pages"][number]["objects"][number] | undefined, sync: Workshop3dSync): string | undefined {
    if (molecule?.type !== "molecule" || !isNativeMoleculeGraph(molecule) || molecule.atoms.length < 2) {
      sync.setStatus("3D Workshop needs an editable native molecule");
      return "not a structure";
    }
    const metals = nativeMoleculeUnmodeledMetalElements(molecule);
    if (metals.length) {
      sync.setStatus(`3D Workshop can't model ${formatElementList(metals)}: UFF has no usable parameters for coordination geometry`);
      return "metal";
    }
    const tooLarge = engine3dMoleculeSizeLimitReason(molecule);
    if (tooLarge) {
      sync.setStatus(workshop3dSizeLimitStatus(tooLarge));
      return "too large";
    }
    return undefined;
  }

  private record(entry: Entry, record: Model3dRecordV1, label: string): void {
    const sync = this.syncState;
    if (!sync || this.entries.get(entry.id) !== entry) return;
    entry.requested = false;
    sync.commit(current => attachModel3d(current, entry.id, record), label);
  }

  private surroundings(id: string): { page: LiveRect; taken: readonly LiveRect[] } {
    const page = this.syncState!.page;
    return workshop3dSurroundings(page, id,
      [...this.entries.values()].flatMap(entry => {
        if (entry.id === id) return [];
        const box = entry.live?.box();
        return box ? [{ id: entry.id, box }] : [];
      }));
  }

  private remove(entry: Entry): void {
    entry.live?.dispose();
    entry.live = undefined;
    entry.group = undefined;
    entry.paintVisible = false;
    this.entries.delete(entry.id);
  }

  private bump(): void {
    if (this.disposed) return;
    this.revision += 1;
    for (const listener of [...this.listeners]) listener();
  }

  dispose(): void {
    if (this.disposed) return;
    this.end();
    this.disposed = true;
    this.listeners.clear();
  }
}

/** Frames the first-shape code can use to put a Both model beside its drawing. */
export function workshop3dSurroundings(
  page: DocumentPage,
  moleculeId: string,
  live: readonly { id: string; box: LiveRect }[] = []
): { page: LiveRect; taken: readonly LiveRect[] } {
  const taken: LiveRect[] = page.objects.flatMap(object => {
    const frame = { x: object.x, y: object.y, width: object.width, height: object.height };
    return object.id !== moleculeId && Object.values(frame).every(Number.isFinite) ? [frame] : [];
  });
  const stored = storedModel3dOnPage(page);
  for (const [object, model] of stored?.models ?? []) {
    if (object.id !== moleculeId) taken.push(model.bounds);
  }
  for (const model of live) if (model.id !== moleculeId) taken.push(model.box);
  return { page: { x: 0, y: 0, width: page.width, height: page.height }, taken };
}

export function workshop3dSizeLimitStatus(reason: string): string {
  const counts = /\(got (\d+) atoms, (\d+) bonds\)/.exec(reason);
  return "3D Workshop unavailable: 3D Workshop handles at most 999 atoms and 999 bonds" +
    (counts ? ` (this structure has ${counts[1]} atoms and ${counts[2]} bonds).` : ".");
}

export function useWorkshop3dPaper(pageRef: RefObject<HTMLDivElement | null>): Model3dPaper {
  const [paper, setPaper] = useState<Model3dPaper>(WHITE);
  useEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    const read = () => setPaper(current => {
      const next = model3dPaperForElement(page);
      return current.color === next.color && current.dark === next.dark ? current : next;
    });
    read();
    const observer = new MutationObserver(read);
    observer.observe(page, { attributes: true, attributeFilter: ["style", "class"] });
    observer.observe(page.ownerDocument.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-theme"] });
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

function selectedEntryId(sync: Workshop3dSync): string | undefined {
  const selection = singleMoleculeSelection(sync.document, sync.nativePartObjectId ? [sync.nativePartObjectId] : []);
  return selection.objectIds.length === 1 ? selection.objectIds[0] : undefined;
}

function moleculeOpacity(molecule: MoleculeObject): number {
  const value = Number(molecule.style.opacity ?? 1);
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
}

export interface UseWorkshop3dOptions extends Omit<Workshop3dSync, "pxPerUnit" | "enabled" | "nativePartObjectId"> {
  tabId: string;
  suspended?: boolean;
  pageElement: RefObject<HTMLDivElement | null>;
  nativePartObjectId?: string;
  activeToolCommandId: string;
  pxPerUnit: number;
  createLive?: Workshop3dLiveFactory;
}

export function useWorkshop3d(options: UseWorkshop3dOptions): {
  layer: ReactNode;
  open(): void;
  end(): void;
  contextCommands(id: string): readonly CommandSpec[];
  invoke(commandId: string): boolean;
  state: Workshop3dPanelState;
  setShow(id: string, show: Model3dShow): void;
  setSetting<K extends keyof Model3dSettings>(key: K, value: Model3dSettings[K]): void;
  renew(id: string): void;
} {
  const controller = useMemo(() => new Workshop3dController(options.createLive), [options.tabId]);
  useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  useLayoutEffect(() => {
    controller.sync({
      document: options.document, page: options.page, nativePartObjectId: options.nativePartObjectId,
      enabled: options.activeToolCommandId === "tool.select" && !options.suspended,
      paper: options.paper, pxPerUnit: options.pxPerUnit,
      commit: options.commit, setStatus: options.setStatus, cancelSpin3d: options.cancelSpin3d
    });
  }, [controller, options.document, options.page, options.nativePartObjectId, options.activeToolCommandId,
    options.suspended, options.paper, options.pxPerUnit, options.commit, options.setStatus, options.cancelSpin3d]);
  useEffect(() => () => controller.dispose(), [controller]);
  return {
    layer: createElement(Workshop3dLayer, { controller, pageElement: options.pageElement, pxPerUnit: options.pxPerUnit }),
    open: controller.open, end: controller.end, contextCommands: controller.contextCommands, invoke: controller.invoke,
    state: controller.panelState(), setShow: controller.setShow, setSetting: controller.setSetting, renew: controller.renew
  };
}
