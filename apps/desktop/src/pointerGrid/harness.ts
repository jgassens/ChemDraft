/**
 * Drives a mounted MainWindow with real DOM pointer events and reads back what it did. Test tooling only.
 *
 * Each pointer event is dispatched on the element a browser would hit, chosen from the render plan's geometry in
 * paint order (`planParts.ts`): jsdom has no layout, so `elementFromPoint` cannot answer. The plan names a fragment
 * (an atom or bond catcher, a ring catcher, a surface of a text box, arrow or charge mark, or nothing, i.e. the page);
 * the harness finds that fragment's element in the rendered DOM (catchers by tag, class and data attributes, the
 * n-th of its kind within its molecule's wrapper, as the DOM keeps the plan's order) and dispatches there with the
 * point's client coordinates. Pointer capture, which jsdom lacks too, is kept as a browser keeps it: while an element
 * holds the pointer, its moves and its release go to that element. The page is mapped 1:1 to client pixels (its
 * bounding box is pinned to 0,0 792x612 at zoom 1), so page points and client points are the same numbers. A window mounted
 * zoomed (`mount(..., { zoom })`: 2, 3 or 4, molecules only) pins the box to the camera's zoom about a page point instead, and
 * every event carries the client point of the page point (`clientOf`); the bond catchers are `1 / zoom` as wide in page units.
 *
 * HOVER is read from the rendered DOM: the `data-delete-hover-*` attributes the canvas draws its hover highlight from
 * (`DocumentObjectView`, fed by `highlightedNativeTarget`). PRESS is read from what the press did: the document change
 * it made (atoms and bonds added, changed or removed, objects added or removed), else the atom whose label editor it
 * opened, else the selection it left. FRESH is the highlight the app's own resolvers and its own rule give for the
 * point with no kept state, on a newly built copy of the document (`independent.ts`): the one pointer resolver for the
 * tools it serves (`interaction/pointerResolver.ts`), else each tool's own lookups.
 *
 * How a press is named where the document change alone would mislead:
 * - The Eraser drops a carbon left without a bond, so erasing a terminal bond and erasing its end atom leave the same
 *   document. The app's own status line ("Erased bond" / "Erased atom") tells them apart.
 * - A ring placed on a bond can also land on neighbouring atoms, and then shares several bonds with the drawing. The
 *   document does not say which of them was pressed: the answer names them all (`EITHER`) and is unresolved.
 * - A mark placed AT the pressed point is a new object, not a press on an atom, even where the document then assigns it
 *   to an atom and charges that atom: `new electron-mark [associated atom m1:a1]`. A mark placed beside an atom, at the
 *   app's own spot, was placed on that atom.
 * - An electron-pushing arrow does nothing on a click. Its press is followed by a drag to a fixed atom, and the answer is
 *   the end the arrow starts from. A press the tool refuses to start from is "none".
 *
 * `document.elementFromPoint`, which jsdom lacks and the app asks after an edit, Undo and Redo, is answered the same way
 * as the dispatch: from the plan of the picture on screen. While an event is handled that is the picture it began on
 * until the page has been redrawn (React has not drawn the new one yet), and the new document's from then on.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { isDeepStrictEqual } from "node:util";
import type { ChemDraftDocument, DocumentObject, MoleculeObject } from "@chemdraft/chem-core";
import { STORED_MODEL_HIT_SCREEN_PX } from "@chemdraft/document-workflow-core";
import { chargeValueForToolCommand, mechanismArrowKindForToolCommand } from "../documentWindow/commands/toolCommandSpecs";
import { MainWindow } from "../MainWindow";
import { nativeBondStyleForToolCommand, nativeLabelPressTarget } from "../documentWorkflow";
import { nativeTemplateForToolCommand } from "../ringTemplates";
import { canonicalCommandId } from "../renamedCommands";
import { hitToleranceForScale, nativeMoleculeCanvasHoverTarget, nativeMoleculeTemplateHoverTarget } from "../interaction/hitTest";
import { pointerPart, pointerToolFamily, resolvePointer, withBlankPaperBondRule } from "../interaction/pointerResolver";
import { saveKeybindingSettings } from "../keybindingSettings";
import { MemoryStorage } from "../testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "../window-manager";
import { isNativeMoleculeGraph } from "../documentWindow/documentLookup";
import { toggleRingInspectorCommandId } from "../commands";
import { independentCopy, independentPlanModel, type IndependentCopy } from "./independent";
import { EITHER } from "./outcomes";
import { toolRule } from "./tools";
import type { DispatchTarget, ObjectSurface, PlanModel, Point } from "./planParts";

const PAGE_RECT = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
const POINTER_ID = 7;

export type AnswerName = string;

/**
 * The objects a press adds that the plan model cannot name, each with the refusal it gives and the reason written on the
 * record of that press (`pictureUnmodelled`), so the baseline says the picture after the press was not modelled. Anything
 * else the model cannot name fails the recording.
 */
export const UNMODELLED_PICTURES: ReadonlyArray<{ type: string; refusal: RegExp; reason: string }> = [
  { type: "mechanism-arrow", refusal: /object type mechanism-arrow is not modelled by the namer/,
    reason: "the electron-pushing arrow the press adds is not modelled by the plan model: after it was placed, elementFromPoint answered the picture without it" },
  { type: "bracket", refusal: /object type bracket is not modelled by the namer/,
    reason: "the bracket the press adds is not modelled by the plan model: after it was placed, elementFromPoint answered the picture without it" },
  { type: "text", refusal: /text \S+ is not one plain line of Arial letters; not modelled/,
    reason: "the new text the press adds (empty, or not one plain line of Arial letters) is not modelled by the plan model: after it was placed, elementFromPoint answered the picture without it" },
  { type: "graphic", refusal: /graphic \S+ has no path; not modelled|path command "[A-Za-z]" is not modelled|object \S+ is rotated; not modelled/,
    reason: "the art shape the press adds (a circle, ellipse, rounded rectangle, arc, curve or rotated shape) is not modelled by the plan model: after it was placed, elementFromPoint answered the picture without it" },
  { type: "electron-mark", refusal: /object \S+ is rotated; not modelled/,
    reason: "the rotated charge mark the press adds is not modelled by the plan model: after it was placed, elementFromPoint answered the picture without it" }
];

/** The reason a picture holding these added objects, refused with `message`, is excused: every added type is catalogued. */
export function excusedUnmodelledPicture(types: readonly string[], message: string): string | undefined {
  const entries = types.map(type => UNMODELLED_PICTURES.find(entry => entry.type === type && entry.refusal.test(message)));
  return entries.length > 0 && entries.every(entry => entry !== undefined)
    ? [...new Set(entries.map(entry => entry!.reason))].sort().join("; ") : undefined;
}

export interface PressResult {
  /** What the press acted on, by part name, sorted and comma-joined; "none" when it acted on nothing. */
  press: AnswerName;
  /** How the window was put back: "clean" (nothing to undo), "undo", "escape", or "remount" when neither restored it. */
  restore: "clean" | "undo" | "escape" | "remount";
  /** The reason the app's own status line gave for not acting (see `refusalReason`), read before the window was restored. */
  refusal?: string;
  /** Set when what the press added could not be named by the plan model and is catalogued as so (`UNMODELLED_PICTURES`): the reason. */
  pictureUnmodelled?: string;
}

/**
 * The reason the app's status line gives for a press that did not act on what was lit: "Placed <ring> separately: that
 * bond cannot accept a ring" (a ring tool that could not fuse or spiro onto the lit part and made a separate ring) and
 * "Cannot add <thing> here: <reason>" or "... to hovered atom: <reason>". Undefined for any other status.
 */
export function refusalReason(status: string): string | undefined {
  const separately = /^Placed .+ separately: (.+)$/.exec(status);
  if (separately) return separately[1];
  return /^Cannot add .+?(?: here| to hovered atom): (.+)$/.exec(status)?.[1];
}

/** The window `document.elementFromPoint` answers for (one is mounted at a time). */
let mountedWindow: MountedWindow | undefined;
let originalPlatform: PropertyDescriptor | undefined;

class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

/** Pointer capture as a browser keeps it: per pointer, taken only while a button is down, given up by the call or by the
 * pointer's release, each loss told with `lostpointercapture`. */
const captures = new Map<number, Element>();
let lostCaptures: Array<{ element: Element; pointerId: number }> = [];
let buttonDown = false;

function loseCapture(pointerId: number) {
  const element = captures.get(pointerId);
  if (!element) return;
  captures.delete(pointerId);
  lostCaptures.push({ element, pointerId });
}

function tellLostCaptures() {
  while (lostCaptures.length) {
    const { element, pointerId } = lostCaptures.shift()!;
    const event = new Event("lostpointercapture", { bubbles: true });
    Object.defineProperty(event, "pointerId", { value: pointerId });
    (element.isConnected ? element : globalThis.document).dispatchEvent(event);
  }
}

function resetCaptures() {
  captures.clear();
  lostCaptures = [];
  buttonDown = false;
}

const CAPTURE_METHODS = {
  setPointerCapture(this: Element, pointerId: number) {
    if (!this.isConnected) throw new DOMException("the element is not in the document", "InvalidStateError");
    if (!buttonDown || captures.get(pointerId) === this) return;
    loseCapture(pointerId);
    captures.set(pointerId, this);
  },
  releasePointerCapture(this: Element, pointerId: number) {
    if (captures.get(pointerId) === this) loseCapture(pointerId);
  },
  hasPointerCapture(this: Element, pointerId: number) {
    return captures.get(pointerId) === this;
  }
};

/** Process-wide stubs every pointer-grid file needs (jsdom has no pointer capture, ResizeObserver or canvas). */
export function installGlobals(vi: typeof import("vitest").vi) {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_700_000_000_000 });
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  for (const [name, value] of Object.entries(CAPTURE_METHODS)) Object.defineProperty(Element.prototype, name, { configurable: true, value });
  // jsdom reports the host's platform, and the app picks Cmd or Ctrl by it: pinned, so every CI host records the same.
  originalPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");
  Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
  Object.defineProperty(window.document, "elementFromPoint", {
    configurable: true, value: (x: number, y: number) => mountedWindow?.shownElementAt({ x, y }) ?? null
  });
  saveKeybindingSettings({ scheme: "chemdraw" });
  window.history.replaceState(null, "", "/?agentBridge=1");
}

export function uninstallGlobals(vi: typeof import("vitest").vi) {
  if (originalPlatform) Object.defineProperty(navigator, "platform", originalPlatform);
  else Reflect.deleteProperty(navigator, "platform");
  Reflect.deleteProperty(window.document, "elementFromPoint");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

export function pageObjects(document: ChemDraftDocument): readonly DocumentObject[] {
  return document.pages[0]!.objects;
}

/** The tool families the app itself derives from the active tool (MainWindow: `activeNativeTemplateId`,
 * `bondToolActive`, `chainToolActive`, `drawsFromAtomToolActive`, `toolEditsDrawingsActive` without the Eraser, which
 * the one resolver serves), from the same exported functions. */
export function toolFamily(commandId: string) {
  const id = canonicalCommandId(commandId);
  const template = nativeTemplateForToolCommand(id) !== undefined;
  const bond = nativeBondStyleForToolCommand(id) !== undefined;
  const chain = id === "tool.chain" || id === "tool.chainFlexible";
  const mechanismArrow = mechanismArrowKindForToolCommand(id) !== undefined;
  const editsDrawings = bond || chain || template || mechanismArrow || chargeValueForToolCommand(id) !== undefined || id === "tool.atom";
  return { template, drawsFromAtom: bond || chain || template, mechanismArrow, editsDrawings };
}

export function targetName(target: { kind: string; objectId: string; atomId?: string; bondId?: string } | undefined): AnswerName {
  if (!target) return "none";
  return target.kind === "atom" ? `atom ${target.objectId}:${target.atomId}` : `bond ${target.objectId}:${target.bondId}`;
}

export class MountedWindow {
  container!: HTMLDivElement;
  root!: Root;
  original!: ChemDraftDocument;
  tool = "tool.select";
  private planCache = new WeakMap<ChemDraftDocument, Map<boolean, PlanModel>>();
  private freshCopies = new WeakMap<ChemDraftDocument, IndependentCopy>();
  private ringInspector = false;
  /** The camera's zoom (1 unless the window was mounted zoomed) and the page point it is anchored on: the page's bounding box is
   * `anchor * (1 - zoom)` plus the page's size times `zoom`, so the anchor stays where it was (a zoom about the pointer). */
  zoom = 1;
  private zoomAbout: Point = { x: 0, y: 0 };
  /** How often the window had to be mounted again to get the drawing back. */
  remounts = 0;

  async mount(document: ChemDraftDocument, tool: string, options: { ringInspector?: boolean; zoom?: number; zoomAbout?: Point } = {}) {
    this.original = document;
    this.tool = tool;
    this.ringInspector = options.ringInspector ?? false;
    this.zoom = options.zoom ?? 1;
    this.zoomAbout = options.zoomAbout ?? { x: 0, y: 0 };
    resetCaptures();
    this.container = globalThis.document.createElement("div");
    globalThis.document.body.append(this.container);
    this.root = createRoot(this.container);
    await act(async () => this.root.render(createElement(MainWindow, {
      initialActiveToolCommandId: tool,
      initialCrosshairsVisible: false,
      initialDocument: document,
      initialPaletteMode: "hidden",
      initialRulersVisible: false,
      // The ring inspector opens in the page only: jsdom has no native window to open it in.
      nativePalette: !this.ringInspector
    })));
    for (const element of this.container.querySelectorAll<HTMLElement>(".page, .canvas-region")) {
      element.getBoundingClientRect = () => PAGE_RECT;
    }
    const scale = (this.snapshot().viewport as { scale?: number }).scale;
    if (scale !== 1) throw new Error(`pointer-grid: expected zoom 1, got ${String(scale)}`);
    if (this.zoom !== 1) await this.zoomTo(this.zoom);
    // Tells `shownElementAt` when the page has been drawn again since an event began.
    this.redraws = new MutationObserver(() => { this.redrawn = true; });
    this.mountedIds = new Set(this.document().pages[0]!.objects.map((object) => object.id));
    this.redraws.observe(this.page(), { subtree: true, childList: true, attributes: true, characterData: true });
    if (this.snapshot().activeToolCommandId !== canonicalCommandId(tool)) await this.useTool(tool);
    mountedWindow = this;
    if (this.ringInspector) {
      await this.command(toggleRingInspectorCommandId);
      if (!this.ringCatchersLive()) throw new Error("pointer-grid: the ring inspector did not open");
    }
  }

  async unmount() {
    if (mountedWindow === this) mountedWindow = undefined;
    // A mount that failed part way may have made neither.
    await act(async () => this.root?.unmount());
    this.container?.remove();
    resetCaptures();
    delete window.__CHEMDRAFT_AGENT__;
  }

  /** The camera at `zoom` (the document zoom steps are 100, 200, 300 and 400 percent), the page's box following it. */
  private async zoomTo(zoom: number) {
    const scale = () => (this.snapshot().viewport as { scale: number }).scale;
    this.page().getBoundingClientRect = () => {
      const s = scale(), left = this.zoomAbout.x * (1 - s), top = this.zoomAbout.y * (1 - s);
      return { x: left, y: top, left, top, width: PAGE_RECT.width * s, height: PAGE_RECT.height * s, right: left + PAGE_RECT.width * s,
        bottom: top + PAGE_RECT.height * s, toJSON: () => ({}) } as DOMRect;
    };
    // Presets to 200 or 400 %, the step command in between (a 300 % step follows the 200 % one).
    await this.command(zoom === 3 ? "view.zoomPercent.200" : `view.zoomPercent.${Math.round(zoom * 100)}`);
    if (zoom === 3) await this.command("view.zoomIn");
    if (Math.abs(scale() - zoom) > 1e-9) throw new Error(`pointer-grid: wanted zoom ${zoom}, the window is at ${scale()}`);
  }

  /** A page point as the client point the browser reports for it at the camera's zoom (the page's box is `zoomAbout`-anchored). */
  clientOf(point: Point): Point {
    return { x: this.zoomAbout.x * (1 - this.zoom) + point.x * this.zoom, y: this.zoomAbout.y * (1 - this.zoom) + point.y * this.zoom };
  }

  /** The page point of a client point (the inverse of `clientOf`). */
  pageOf(client: Point): Point {
    return { x: (client.x - this.zoomAbout.x * (1 - this.zoom)) / this.zoom, y: (client.y - this.zoomAbout.y * (1 - this.zoom)) / this.zoom };
  }

  async remount() {
    this.remounts += 1;
    await this.renew();
  }

  /** A new window on the drawing as it was first mounted (a restore that needs one is counted: `remount`). */
  async renew() {
    await this.unmount();
    await this.mount(this.original, this.tool, { ringInspector: this.ringInspector, zoom: this.zoom, zoomAbout: this.zoomAbout });
  }

  snapshot() {
    const bridge = window.__CHEMDRAFT_AGENT__;
    if (!bridge) throw new Error("pointer-grid: agent bridge not mounted");
    return bridge.snapshot();
  }

  document(): ChemDraftDocument {
    return this.snapshot().document;
  }

  /** Dispatches one event and lets React settle. jsdom only logs what a listener throws, so an exception in the app (or
   * in this harness, called back by it) is caught here and fails the recording instead of leaving a half-done answer. */
  private async dispatch(send: () => void) {
    let thrown: ErrorEvent | undefined;
    const note = (event: ErrorEvent) => { thrown ??= event; };
    window.addEventListener("error", note);
    try { await act(async () => { send(); tellLostCaptures(); }); } finally { window.removeEventListener("error", note); }
    if (thrown) throw thrown.error ?? new Error(`pointer-grid: an event listener threw: ${thrown.message}`);
    this.failOnUnnamedAdded();
  }

  /** What the namer could not name, by object types and its refusal, beside `unnamedAdded`'s text. */
  private unnamed: Array<{ types: string[]; message: string }> = [];
  private excused = new Set<string>();

  /** The reason to record, once, for the press just made if what it added could not be named but is catalogued
   * (`UNMODELLED_PICTURES`); and the end of that press's account. */
  takeUnnamedAdded(): string | undefined {
    const reason = this.excused.size > 0 ? [...this.excused].sort().join("; ") : undefined;
    this.excused.clear();
    this.unnamedAdded = [];
    this.unnamed = [];
    return reason;
  }

  /** `elementFromPoint` answers the picture without an object the plan model could not name: a silent approximation, so the
   * recording fails (naming the object and why), unless the object is catalogued as unmodelled (`UNMODELLED_PICTURES`), in
   * which case the press's record carries the reason. */
  private failOnUnnamedAdded() {
    if (this.unnamed.length === 0) return;
    const reasons = this.unnamed.map(entry => excusedUnmodelledPicture(entry.types, entry.message));
    if (reasons.every(reason => reason !== undefined)) {
      for (const reason of reasons) this.excused.add(reason!);
      this.unnamed = [];
      this.unnamedAdded = [];
      return;
    }
    const text = this.unnamedAdded.join("; ");
    this.unnamedAdded = [];
    this.unnamed = [];
    throw new Error(`pointer-grid: the plan model could not name what a press added, so elementFromPoint answered the picture without it (${text}). Model it, or add it to UNMODELLED_PICTURES with a reason.`);
  }

  /** A command as the native menu delivers it (the agent bridge's own command waits two animation frames). */
  async command(commandId: string) {
    this.noteShown();
    await this.dispatch(() => window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  }

  async useTool(tool: string, remember = true) {
    if (remember) this.tool = tool;
    await this.command(tool);
    const active = this.snapshot().activeToolCommandId;
    if (active !== canonicalCommandId(tool)) throw new Error(`pointer-grid: tool ${tool} did not activate (active: ${active})`);
  }

  /** The plan model of the document as it is now (cached per document instance). */
  planModel(ringsLive = this.ringCatchersLive()): PlanModel {
    const document = this.document();
    const cached = this.planCache.get(document)?.get(ringsLive);
    if (cached) return cached;
    // Problem badges and stereo markers take pointer events (App.css) but are not in the render plan, so the plan
    // cannot say what a browser hits where they are drawn: refuse to measure rather than measure the wrong picture.
    const badges = [...this.container.querySelectorAll(".native-atom-invalid-marker")]
      .map(marker => marker.getAttribute("data-invalid-atom-id") ?? marker.getAttribute("data-unspecified-bond-id"));
    if (badges.length) throw new Error(`pointer-grid: chrome outside the plan takes pointer events here (problem badges: ${badges.join(", ")})`);
    return this.buildModel(document, ringsLive);
  }

  private buildModel(document: ChemDraftDocument, ringsLive: boolean): PlanModel {
    const model = independentPlanModel(document, { ringCatchersLive: ringsLive, scale: this.zoom });
    const byRings = this.planCache.get(document) ?? new Map<boolean, PlanModel>();
    this.planCache.set(document, byRings.set(ringsLive, model));
    return model;
  }

  /** The rings whose interior holds `point`, while their catchers take the pointer. */
  ringsAround(point: Point): AnswerName {
    return this.planModel().pointerPartsAt(point).filter(part => part.startsWith("ring ")).join(",");
  }

  ringCatchersLive(): boolean {
    return this.container.querySelector('[data-ring-inspector-open="true"]') !== null;
  }

  /** The DOM element standing for a plan fragment. Throws when the DOM does not have it: the plan and the page disagree. */
  element(target: DispatchTarget): Element {
    if (target.kind === "page") return this.page();
    if (target.kind === "object") return this.objectElement(target.objectId, target.surface, target.index ?? 0);
    const wrapper = this.container.querySelector(`.native-molecule-object[data-object-id="${target.objectId}"]`);
    const found = wrapper?.querySelectorAll(`.native-molecule-overlay-visual ${target.selector}`)[target.index];
    if (!found) throw new Error(`pointer-grid: no DOM catcher ${target.selector} #${target.index} in ${target.objectId}`);
    return found;
  }

  private objectElement(objectId: string, surface: ObjectSurface, index: number): Element {
    const root = `[data-page-svg-object-visual="${objectId}"]`;
    const selector = {
      "text": `${root} text`,
      "grab": `${root} [data-electron-mark-hit-target="${objectId}"]`,
      // The mark's painted fragments, in the plan's order, after its grab rectangle.
      "mark-ink": `${root} > :not([data-electron-mark-hit-target])`,
      "catcher": `${root} .graphic-glyph-hit-target`,
      "shaft": `${root} .graphic-glyph-stroke`,
      "head": `${root} [data-graphic-marker]`
    }[surface];
    const found = this.container.querySelectorAll(selector)[index];
    if (!found) throw new Error(`pointer-grid: no DOM element for the ${surface} of object ${objectId} (${selector} #${index})`);
    return found;
  }

  page(): Element {
    const page = this.container.querySelector(".page");
    if (!page) throw new Error("pointer-grid: no .page element");
    return page;
  }

  /** The element a browser would hit at `point` on the picture showing now. */
  elementAt(point: Point): Element {
    return this.element(this.planModel().plan(point).target);
  }

  private shown: { document: ChemDraftDocument; ringsLive: boolean } | undefined;

  /** Notes the picture on screen as an event begins, for `document.elementFromPoint`. */
  private noteShown() {
    this.shown = { document: this.document(), ringsLive: this.ringCatchersLive() };
    this.redraws?.takeRecords();
    this.redrawn = false;
  }

  private mountedIds: ReadonlySet<string> = new Set();
  private redraws: MutationObserver | undefined;
  private redrawn = false;

  /** What `document.elementFromPoint` answers: the picture the event began on until the page is drawn again, then the
   * document's own. */
  shownElementAt(client: Point): Element {
    const point = this.pageOf(client);
    if (!this.shown) throw new Error("pointer-grid: elementFromPoint asked outside an event");
    if (this.redraws?.takeRecords().length) this.redrawn = true;
    const { document, ringsLive } = this.redrawn ? { document: this.document(), ringsLive: this.ringCatchersLive() } : this.shown;
    // The picture as it is, what presses added included: a foreground object a press just made is under the pointer too.
    // Only where the namer cannot model what was added is the picture without it answered (and the reason kept).
    const model = this.planCache.get(document)?.get(ringsLive) ?? this.tryModel(document, ringsLive);
    if (model) return this.element(model.plan(point).target);
    const namable = withoutAdded(document, this.mountedIds);
    const fallback = this.planCache.get(namable)?.get(ringsLive) ?? this.buildModel(namable, ringsLive);
    return this.element(fallback.plan(point).target);
  }

  /** Why the picture with the objects a press added could not be named (so `elementFromPoint` answered without them). */
  unnamedAdded: string[] = [];

  private tryModel(document: ChemDraftDocument, ringsLive: boolean): PlanModel | undefined {
    const added = document.pages[0]!.objects.filter((object) => !this.mountedIds.has(object.id));
    if (added.length === 0) return this.buildModel(document, ringsLive);
    try {
      return this.buildModel(document, ringsLive);
    } catch (error) {
      this.unnamedAdded.push(`${added.map((object) => object.type).join(", ")}: ${(error as Error).message}`);
      this.unnamed.push({ types: added.map((object) => object.type), message: (error as Error).message });
      return undefined;
    }
  }

  /** One pointer event, on `target` or, while an element holds the pointer, on that element. */
  async pointer(type: "pointermove" | "pointerdown" | "pointerup" | "pointercancel", point: Point, target: Element, init: { shiftKey?: boolean; altKey?: boolean } = {}) {
    const buttons = type === "pointerdown" ? 1 : type === "pointermove" && this.held ? 1 : 0;
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons, clientX: this.clientOf(point).x, clientY: this.clientOf(point).y, detail: 1,
      shiftKey: init.shiftKey ?? false, altKey: init.altKey ?? false
    });
    this.noteShown();
    Object.defineProperties(event, { pointerId: { value: POINTER_ID }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    await this.dispatch(() => {
      buttonDown = buttons === 1;
      if (captures.get(POINTER_ID)?.isConnected === false) loseCapture(POINTER_ID);
      const receiver = type === "pointerdown" ? target : captures.get(POINTER_ID) ?? target;
      receiver.dispatchEvent(event);
      if (type === "pointerup" || type === "pointercancel") loseCapture(POINTER_ID);
    });
  }

  /** The element holding the pointer, if any. */
  captureHolder(): Element | undefined {
    return captures.get(POINTER_ID);
  }

  private held = false;

  private async keyEvent(type: "keydown" | "keyup", key: string, init: KeyboardEventInit) {
    this.noteShown();
    await this.dispatch(() => (globalThis.document.activeElement ?? globalThis.document.body)
      .dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init })));
  }

  /** A key pressed and released, its modifiers pressed before it and released after it. The app keeps its own note of a
   * held Shift, so a chord without its key-ups would turn every later click into a shift-click. */
  async key(key: string, modifiers: { metaKey?: boolean; shiftKey?: boolean } = {}) {
    const { metaKey = false, shiftKey = false } = modifiers;
    if (shiftKey) await this.keyEvent("keydown", "Shift", { shiftKey });
    if (metaKey) await this.keyEvent("keydown", "Meta", { metaKey, shiftKey });
    await this.keyEvent("keydown", key, { metaKey, shiftKey });
    await this.keyEvent("keyup", key, { metaKey, shiftKey });
    if (metaKey) await this.keyEvent("keyup", "Meta", { shiftKey });
    if (shiftKey) await this.keyEvent("keyup", "Shift", {});
  }

  /** Runs `during` with Shift held down (the rotate handles show only then). */
  async withShiftHeld(during: () => Promise<void>) {
    await this.keyEvent("keydown", "Shift", { shiftKey: true });
    try { await during(); } finally { await this.keyEvent("keyup", "Shift", {}); }
  }

  /** Throws when something is selected: a press measured then would add to or toggle an earlier one. */
  assertNothingSelected(where: string) {
    const snapshot = this.snapshot();
    if (snapshot.selection.objectIds.length || snapshot.selectedNativeMoleculePart !== undefined) {
      throw new Error(`pointer-grid: a selection was left over before the press at ${where}: ${selectionName(snapshot)}`);
    }
  }

  /** A real pointer move to `point`, dispatched on what the plan puts there. */
  async hover(point: Point) {
    await this.pointer("pointermove", point, this.elementAt(point));
  }

  /** What the canvas lights up now, read from the DOM. */
  readHover(): AnswerName {
    const lit = [...this.container.querySelectorAll<HTMLElement>(".native-molecule-object[data-delete-hover-kind]")].map(wrapper => {
      const objectId = wrapper.getAttribute("data-object-id");
      const kind = wrapper.getAttribute("data-delete-hover-kind");
      return kind === "atom" ? `atom ${objectId}:${wrapper.getAttribute("data-delete-hover-atom-id")}`
        : kind === "bond" ? `bond ${objectId}:${wrapper.getAttribute("data-delete-hover-bond-id")}` : `${kind} ${objectId}`;
    });
    return lit.length ? lit.sort().join(",") : "none";
  }

  /** The text, arrow or mark whose element the event lands on, which owns the pointer (the app's rule in
   * `updateNativeCanvasHover`), or undefined. */
  private foreground(eventTarget: Element): DocumentObject | undefined {
    const owner = eventTarget.closest("[data-page-svg-object-visual], [data-object-id]");
    const ownerId = owner?.getAttribute("data-page-svg-object-visual") ?? owner?.getAttribute("data-object-id");
    const object = ownerId ? pageObjects(this.document()).find(candidate => candidate.id === ownerId) : undefined;
    return object && (object.type !== "molecule" || !isNativeMoleculeGraph(object)) ? object : undefined;
  }

  /** `object <id>` when a text, arrow or mark owns the pointer at this element, else "". */
  front(eventTarget: Element): AnswerName {
    const object = this.foreground(eventTarget);
    return object ? `object ${object.id}` : "";
  }

  /**
   * What the canvas would light at `point` with no kept state: the app's own resolvers and its own rule
   * (`updateNativeCanvasHover`: the one pointer resolver for the tools it serves), on a newly built copy of the document. `eventTarget` is the element a browser would hit;
   * the resolvers read a hint off it, so they are given a detached stand-in carrying the copy's ids.
   */
  fresh(point: Point, eventTarget: Element): AnswerName {
    const document = this.document();
    let copy = this.freshCopies.get(document);
    if (!copy) this.freshCopies.set(document, copy = independentCopy(document));
    const selectionFamily = pointerToolFamily(this.tool);
    if (selectionFamily) {
      const resolved = resolvePointer({ document: copy.document, point, scale: this.zoom, tool: selectionFamily, surface: standIn(eventTarget, copy) });
      return copy.original(targetName(pointerPart(resolved)));
    }
    const owner = this.foreground(eventTarget);
    const grabArea = owner?.type === "electron-mark" &&
      eventTarget.closest("[data-electron-mark-hit-target]")?.getAttribute("data-electron-mark-hit-target") === owner.id;
    const hinted = standIn(eventTarget, copy);
    const tolerance = hitToleranceForScale(this.zoom);
    const family = toolFamily(this.tool);
    const targetAtPoint = () => family.template
      ? nativeMoleculeTemplateHoverTarget(copy.document, point, tolerance)
      : nativeMoleculeCanvasHoverTarget(copy.document, point, hinted, tolerance);
    const found = owner ? undefined : targetAtPoint();
    const foundByLabel = family.drawsFromAtom && (!owner || grabArea)
      ? nativeLabelPressTarget(copy.document.pages[0]!, point, owner ? targetAtPoint() : found, STORED_MODEL_HIT_SCREEN_PX / this.zoom)
      : undefined;
    // The tools that edit drawings take no bond on blank paper beside a part of it a label covers (`updateNativeCanvasHover`).
    const rule = (part: typeof found) => family.editsDrawings ? withBlankPaperBondRule(copy.document, point, hinted, part, { drawing: true }) : part;
    return copy.original(targetName(rule(foundByLabel) ?? rule(found)));
  }

  /** Press and release at `point` (no movement), dispatched on what the plan puts there; then read what it acted on
   * and put the window back exactly as it was. */
  async press(point: Point, init: { shiftKey?: boolean } = {}): Promise<PressResult> {
    const answer = await this.pressNoRestore(point, init);
    const refusal = this.refusal();
    const restore = await this.restore();
    const pictureUnmodelled = this.takeUnnamedAdded();
    return { press: answer, restore, ...(refusal ? { refusal } : {}), ...(pictureUnmodelled ? { pictureUnmodelled } : {}) };
  }

  /** The reason the app gave, on its status line, for the press just made not acting on what was lit; read before the
   * window is restored (Undo and Escape write the status line too). */
  refusal(): string | undefined {
    return refusalReason(this.status());
  }

  /** Press and release at `point` on what the plan of the picture showing now puts there; returns what it acted on. */
  async pressNoRestore(point: Point, init: { shiftKey?: boolean } = {}): Promise<AnswerName> {
    const before = this.document();
    this.assertNothingSelected(`${point.x},${point.y} (${this.tool})`);
    if (toolFamily(this.tool).mechanismArrow) return this.pressMechanismArrow(point);
    return this.click(point, before, init);
  }

  /** A click with no check on what is selected already (a selection being built up by shift-clicks). */
  async click(point: Point, before = this.document(), init: { shiftKey?: boolean } = {}): Promise<AnswerName> {
    const target = this.elementAt(point);
    // Presses are a second apart, so no two of them read as a double click.
    vi_advanceClock();
    this.held = true;
    await this.pointer("pointerdown", point, target, init);
    this.held = false;
    await this.release(point, target, init);
    return this.readPress(before, point);
  }

  /** The release, which goes to the element holding the pointer; where none does, to the pressed element, or to the page
   * when the press took that element out of the document. */
  private async release(point: Point, pressed: Element, init: { shiftKey?: boolean; altKey?: boolean } = {}) {
    await this.pointer("pointerup", point, pressed.isConnected ? pressed : this.page(), init);
  }

  /**
   * A press, a drag in steps and a release. The press goes to what the plan puts at `from` (or `target`); the moves and
   * the release go to whatever holds the pointer, and to the pressed element while nothing does.
   */
  async drag(from: Point, to: Point, target: Element = this.elementAt(from), init: { shiftKey?: boolean } = {}, steps = 6) {
    vi_advanceClock();
    this.held = true;
    await this.pointer("pointerdown", from, target, init);
    for (let step = 1; step <= steps; step++) {
      const point = { x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps };
      await this.pointer("pointermove", point, target.isConnected ? target : this.page(), init);
    }
    this.held = false;
    await this.release(to, target, init);
  }

  /** Presses at `point`, drags to the first atom that is in the clear and releases there, then reads the end the new arrow
   * starts from. One press only: a second would find the hover this drag left behind. The app says when a press does not
   * start an arrow, and when it started from the very atom the drag ended on. */
  private async pressMechanismArrow(point: Point): Promise<AnswerName> {
    const before = this.document();
    const model = this.planModel();
    const end = pageObjects(before).flatMap(object => object.type === "molecule"
      ? object.atoms.filter(atom => model.plan(atom).part === `atom ${object.id}:${atom.id}`)
        .map(atom => ({ name: `atom ${object.id}:${atom.id}`, x: atom.x, y: atom.y })) : [])[0];
    if (!end) throw new Error("pointer-grid: the drawing has no atom in the clear for an arrow to end on");
    vi_advanceClock();
    const pressed = this.elementAt(point);
    this.held = true;
    await this.pointer("pointerdown", point, pressed);
    const started = this.status().startsWith("Electron push: release");
    if (started && !this.captureHolder()) throw new Error("pointer-grid: an electron-pushing drag started without capturing the pointer");
    if (started) await this.pointer("pointermove", end, this.page());
    this.held = false;
    await this.release(started ? end : point, pressed);
    const old = new Set(pageObjects(before).map(object => object.id));
    const arrow = pageObjects(this.document()).find(object => !old.has(object.id));
    if (!started) return this.readPress(before, point);
    if (!arrow) {
      if (this.status() === "Electron push arrows need two different ends") return end.name;
      throw new Error(`pointer-grid: an electron-pushing arrow started but was not placed (${this.status()})`);
    }
    if (arrow.type !== "mechanism-arrow") throw new Error(`pointer-grid: an electron-pushing press made a ${arrow.type}`);
    const source = arrow.source as { kind: string; objectId?: string; atomId?: string };
    return source.kind === "atom" ? `atom ${source.objectId}:${source.atomId}` : `object ${source.objectId}`;
  }

  /** The app's status line. */
  status(): string {
    return this.container.querySelector("[data-status-message]")?.textContent ?? "";
  }

  readPress(before: ChemDraftDocument, pressedAt: Point): AnswerName {
    const after = this.document();
    if (canonicalCommandId(this.tool) === "tool.eraser" && this.status().startsWith("Erased bond")) {
      const erased = pageObjects(before).flatMap(object => {
        if (object.type !== "molecule") return [];
        const now = pageObjects(after).find(candidate => candidate.id === object.id);
        const left = new Set(now?.type === "molecule" ? now.bonds.map(bond => bond.id) : []);
        return object.bonds.filter(bond => !left.has(bond.id)).map(bond => `bond ${object.id}:${bond.id}`);
      });
      // Only the pressed bond goes; anything else is a change this naming does not know.
      if (erased.length === 1) return erased[0]!;
      if (erased.length > 1) throw new Error(`pointer-grid: "Erased bond" removed ${erased.join(", ")}`);
    }
    const touched = documentChange(pageObjects(before), pageObjects(after), { ringTool: toolFamily(this.tool).template, pressedAt });
    if (touched.length) return touched.sort().join(",");
    const editor = this.container.querySelector<HTMLElement>('[data-atom-label-editor="true"]');
    if (editor) {
      // The editor sits in its object's chrome (`data-object-chrome`), or inside the object itself.
      const objectId = editor.closest("[data-object-chrome]")?.getAttribute("data-object-chrome") ??
        editor.closest("[data-object-id]")?.getAttribute("data-object-id") ?? "?";
      return `atom ${objectId}:${editor.dataset.atomId ?? "?"}`;
    }
    return selectionName(this.snapshot());
  }

  /** True when the window shows exactly the drawing it was mounted with, nothing selected or open, the tool in hand. */
  clean(): boolean {
    const snapshot = this.snapshot();
    return isDeepStrictEqual(snapshot.document.pages, this.original.pages) &&
      snapshot.selection.objectIds.length === 0 && snapshot.selectedNativeMoleculePart === undefined &&
      this.container.querySelector('[data-atom-label-editor="true"]') === null &&
      snapshot.activeToolCommandId === canonicalCommandId(this.tool);
  }

  /**
   * Puts the window back as it was mounted: Escape (closes an editor, cancels a pending multi-click gesture; under any
   * tool but Select it also hands the canvas to Select), Undo when the document changed, the tool back in hand, and a
   * click on far blank paper with the Select tool when something is still selected. Remounts when that is not enough.
   * A tool whose click acts at once (`leavesNoGesture`) has nothing to cancel: Escape only closes an editor for it.
   */
  async restore(): Promise<PressResult["restore"]> {
    const single = this.leavesNoGesture();
    const select = canonicalCommandId(this.tool).startsWith("tool.select") || canonicalCommandId(this.tool) === "tool.lasso";
    if (this.clean() && (single || select)) return "clean";
    let used: PressResult["restore"] = "escape";
    if (!single || this.container.querySelector('[data-atom-label-editor="true"]')) await this.key("Escape");
    if (!isDeepStrictEqual(this.document().pages, this.original.pages)) {
      used = "undo";
      await this.command("edit.undo");
    }
    if (this.snapshot().selection.objectIds.length > 0 || this.snapshot().selectedNativeMoleculePart !== undefined) await this.clearSelection();
    if (this.snapshot().activeToolCommandId !== canonicalCommandId(this.tool)) await this.useTool(this.tool);
    if (this.clean()) return used;
    await this.remount();
    if (!this.clean()) throw new Error(`pointer-grid: remount did not restore the drawing for ${this.tool}`);
    return "remount";
  }

  /** Tools whose press and release is the whole gesture: those that act on a part, but for the electron-pushing arrow
   * (which waits for a second click) and Text (which opens a text editor on blank paper). Every other tool may leave one pending that no document or selection state shows (a
   * path being drawn, an arrow waiting for its second click), so its presses always end with Escape. */
  private leavesNoGesture(): boolean {
    const id = canonicalCommandId(this.tool);
    return id !== "tool.select" && id !== "tool.lasso" && id !== "tool.art.directEdit" && id !== "tool.text" &&
      toolRule(id).actsOn.length > 0 && mechanismArrowKindForToolCommand(id) === undefined;
  }

  async clearSelection() {
    const tool = this.snapshot().activeToolCommandId;
    if (tool !== "tool.select") await this.useTool("tool.select", false);
    vi_advanceClock();
    const far = { x: 760, y: 590 };
    this.held = true;
    await this.pointer("pointerdown", far, this.page());
    this.held = false;
    await this.pointer("pointerup", far, this.page());
  }
}

let clockAdvance: (() => void) | undefined;
/** The fake clock (installed by `installGlobals`) moves a second per press. */
export function setClockAdvance(advance: () => void) { clockAdvance = advance; }
function vi_advanceClock() { clockAdvance?.(); }

function selectionName(snapshot: ReturnType<MountedWindow["snapshot"]>): AnswerName {
  const part = snapshot.selectedNativeMoleculePart as
    | { objectId: string; kind: "atom"; atomId: string }
    | { objectId: string; kind: "bond"; bondId: string }
    | { objectId: string; kind: "ring"; ringKey: string }
    | { objectId: string; kind: "rings"; rings: Array<{ ringKey: string }> }
    | { objectId: string; kind: "parts"; atomIds: string[]; bondIds: string[] }
    | undefined;
  const names: string[] = [];
  if (part) {
    if (part.kind === "atom") names.push(`atom ${part.objectId}:${part.atomId}`);
    else if (part.kind === "bond") names.push(`bond ${part.objectId}:${part.bondId}`);
    else if (part.kind === "ring") names.push(`ring ${part.objectId}:${part.ringKey}`);
    else if (part.kind === "rings") names.push(...part.rings.map(ring => `ring ${part.objectId}:${ring.ringKey}`));
    else names.push(...part.atomIds.map(id => `atom ${part.objectId}:${id}`), ...part.bondIds.map(id => `bond ${part.objectId}:${id}`));
  }
  const objects = pageObjects(snapshot.document);
  for (const id of snapshot.selection.objectIds) {
    if (part && id === part.objectId) continue;
    names.push(objects.find(object => object.id === id)?.type === "molecule" ? `molecule ${id}` : `object ${id}`);
  }
  return names.length ? names.sort().join(",") : "none";
}

/** The picture without what presses have added to the drawing. A press that makes something (a bracket, an arrow, a
 * symbol) leaves the Select tool on, which asks what is under the pointer while the new object is on screen, and the
 * namer does not model every kind: answered then from the mounted drawing's own objects. No recorded answer is
 * measured over an added one. */
function withoutAdded(document: ChemDraftDocument, mounted: ReadonlySet<string>): ChemDraftDocument {
  const page = document.pages[0]!;
  const objects = page.objects.filter((object) => mounted.has(object.id));
  return objects.length === page.objects.length ? document : { ...document, pages: [{ ...page, objects }, ...document.pages.slice(1)] };
}

/** A detached copy of the element an event lands on, as far as the resolvers read it: its hit-target attributes, the
 * object that painted it, and a mark's grab area, all under the copy's ids. */
function standIn(eventTarget: Element, copy: IndependentCopy): Element {
  const element = (eventTarget.closest("[data-hit-target]") ?? eventTarget).cloneNode(false) as Element;
  const grab = eventTarget.closest("[data-electron-mark-hit-target]")?.getAttribute("data-electron-mark-hit-target");
  if (grab) element.setAttribute("data-electron-mark-hit-target", copy.id(grab));
  const visual = eventTarget.closest("[data-page-svg-object-visual], [data-object-id]")?.getAttribute("data-page-svg-object-visual");
  if (element.hasAttribute("data-page-svg-object-visual")) element.removeAttribute("data-page-svg-object-visual");
  const owner = visual ?? eventTarget.closest("[data-object-id]")?.getAttribute("data-object-id");
  if (element.hasAttribute("data-object-id")) element.removeAttribute("data-object-id");
  if (owner) {
    const wrapper = globalThis.document.createElement("div");
    wrapper.setAttribute("data-object-id", copy.id(owner));
    wrapper.append(element);
  }
  return element;
}

const ATOM_GEOMETRY = new Set(["x", "y", "z"]);
/** The atom fields the document itself keeps from the marks near an atom (charge-mark reconciliation). */
const MARK_CHEMISTRY = new Set(["formalCharge", "markCharge", "markRadicals"]);
/** How near the pressed point a new object's centre is when it was placed at that point. */
const PLACED_AT_POINT_PX = 0.5;

/** The parts a document change touched: atoms and bonds removed, changed, or given a new bond; objects removed or
 * changed; new objects by type, or by the atom a new mark or arrow was placed on. A mark placed at `pressedAt` is new,
 * whatever atom the document assigns it to, and the charge that assignment gives an atom is no press on that atom.
 * Molecule-level derived fields (structure, chemistry, bounds) are not parts. */
export function documentChange(before: readonly DocumentObject[], after: readonly DocumentObject[], options: { ringTool?: boolean; pressedAt?: Point } = {}): string[] {
  const touched = new Set<string>();
  const afterById = new Map(after.map(object => [object.id, object]));
  const beforeById = new Map(before.map(object => [object.id, object]));
  const anchorPart = (object: DocumentObject) => {
    const anchor = (object as { anchor?: { objectId?: string; atomId?: string; bondId?: string } }).anchor;
    if (anchor?.objectId && anchor.atomId) return `atom ${anchor.objectId}:${anchor.atomId}`;
    return anchor?.objectId && anchor.bondId ? `bond ${anchor.objectId}:${anchor.bondId}` : undefined;
  };
  const added = after.filter(object => !beforeById.has(object.id));
  const atPoint = added.filter(object => object.type === "electron-mark" && options.pressedAt !== undefined &&
    Math.hypot(object.x + object.width / 2 - options.pressedAt.x, object.y + object.height / 2 - options.pressedAt.y) <= PLACED_AT_POINT_PX);
  const associated = new Set<string>();
  for (const old of before) {
    const now = afterById.get(old.id);
    if (!now) { touched.add(old.type === "molecule" ? `molecule ${old.id}` : `object ${old.id}`); continue; }
    if (old.type === "molecule" && now.type === "molecule") {
      moleculeChange(old, now, options.ringTool ?? false, atPoint.length ? associated : undefined).forEach(part => touched.add(part));
    } else if (!isDeepStrictEqual(old, now)) touched.add(`object ${old.id}`);
  }
  for (const object of added) {
    const part = anchorPart(object);
    if (atPoint.includes(object)) {
      const atoms = [...new Set([...(part ? [part] : []), ...associated])].sort();
      touched.add(atoms.length ? `new ${object.type} [associated ${atoms.join(" and ")}]` : `new ${object.type}`);
    } else touched.add(part ?? `new ${object.type}`);
  }
  return [...touched];
}

/** The bonds of `molecule` on the shortest path between two of its atoms. */
function bondsBetween(molecule: MoleculeObject, from: string, to: string): string[] | undefined {
  const paths = new Map<string, string[]>([[from, []]]);
  const queue = [from];
  for (let atomId = queue.shift(); atomId !== undefined; atomId = queue.shift()) {
    if (atomId === to) return paths.get(atomId);
    for (const bond of molecule.bonds) {
      const next = bond.fromAtomId === atomId ? bond.toAtomId : bond.toAtomId === atomId ? bond.fromAtomId : undefined;
      if (next === undefined || paths.has(next)) continue;
      paths.set(next, [...paths.get(atomId)!, bond.id]);
      queue.push(next);
    }
  }
  return undefined;
}

/** `marked` collects, instead of naming, the atoms that changed only in what a nearby mark gives them. */
function moleculeChange(old: MoleculeObject, now: MoleculeObject, ringTool: boolean, marked?: Set<string>): string[] {
  const touched: string[] = [];
  const nowAtoms = new Map(now.atoms.map(atom => [atom.id, atom]));
  const oldAtomIds = new Set(old.atoms.map(atom => atom.id));
  const removedAtoms = new Set<string>();
  for (const atom of old.atoms) {
    const next = nowAtoms.get(atom.id);
    if (!next) { removedAtoms.add(atom.id); touched.push(`atom ${old.id}:${atom.id}`); continue; }
    const strip = (value: object, skipped: ReadonlySet<string> = new Set()) =>
      Object.fromEntries(Object.entries(value).filter(([key]) => !ATOM_GEOMETRY.has(key) && !skipped.has(key)));
    const moved = Math.hypot(next.x - atom.x, next.y - atom.y) > 0.01;
    if (isDeepStrictEqual(strip(atom), strip(next)) && !moved) continue;
    if (marked && !moved && isDeepStrictEqual(strip(atom, MARK_CHEMISTRY), strip(next, MARK_CHEMISTRY))) marked.add(`atom ${old.id}:${atom.id}`);
    else touched.push(`atom ${old.id}:${atom.id}`);
  }
  const nowBonds = new Map(now.bonds.map(bond => [bond.id, bond]));
  const oldBondIds = new Set(old.bonds.map(bond => bond.id));
  for (const bond of old.bonds) {
    const next = nowBonds.get(bond.id);
    if (!next) {
      if (!removedAtoms.has(bond.fromAtomId) && !removedAtoms.has(bond.toAtomId)) touched.push(`bond ${old.id}:${bond.id}`);
    } else if (!isDeepStrictEqual(bond, next)) touched.push(`bond ${old.id}:${bond.id}`);
  }
  const grown = new Set<string>();
  for (const bond of now.bonds) {
    if (oldBondIds.has(bond.id)) continue;
    for (const end of [bond.fromAtomId, bond.toAtomId]) if (oldAtomIds.has(end)) grown.add(end);
  }
  // A ring tool's new ring meets the drawing at two atoms: it was placed on one of the bonds it shares between them (it
  // redraws the double bonds of a neighbouring ring too, which is not what was pressed).
  if (ringTool && grown.size === 2 && removedAtoms.size === 0) {
    const [a, b] = [...grown];
    const shared = bondsBetween(old, a!, b!);
    if (shared?.length) return [shared.sort().map(id => `bond ${old.id}:${id}`).join(EITHER)];
  }
  // New bonds grown from exactly the two ends of one existing, unchanged bond (a ring fused onto that edge) and
  // nothing else touched: the press acted on that bond.
  if (touched.length === 0 && grown.size === 2) {
    const [a, b] = [...grown];
    const edge = old.bonds.find(bond => (bond.fromAtomId === a && bond.toAtomId === b) || (bond.fromAtomId === b && bond.toAtomId === a));
    if (edge && isDeepStrictEqual(edge, nowBonds.get(edge.id))) return [`bond ${old.id}:${edge.id}`];
  }
  for (const end of grown) touched.push(`atom ${old.id}:${end}`);
  return [...new Set(touched)];
}
