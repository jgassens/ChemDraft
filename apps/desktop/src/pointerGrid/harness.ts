/**
 * Drives a mounted MainWindow with real DOM pointer events and reads back what it did. Test tooling only.
 *
 * Each pointer event is dispatched on the element a browser would hit, chosen from the render plan's geometry in
 * paint order (`planParts.ts`): jsdom has no layout, so `elementFromPoint` cannot answer. The plan names a fragment
 * (an atom or bond catcher, a ring catcher, the glyph of a text box, arrow or charge mark, or nothing, i.e. the page);
 * the harness finds that fragment's element in the rendered DOM (catchers by tag, class and data attributes, the
 * n-th of its kind within its molecule's wrapper, as the DOM keeps the plan's order) and dispatches there with the
 * point's client coordinates. The page is mapped 1:1 to client pixels (its bounding box is pinned to 0,0 792x612 at
 * zoom 1), so page points and client points are the same numbers.
 *
 * HOVER is read from the rendered DOM: the `data-delete-hover-*` attributes the canvas draws its hover highlight from
 * (`DocumentObjectView`, fed by `highlightedNativeTarget`). PRESS is read from what the press did: the document change
 * it made (atoms and bonds added, changed or removed, objects added or removed), else the atom whose label editor it
 * opened, else the selection it left. FRESH calls the app's own resolvers on the current document with no kept state.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { isDeepStrictEqual } from "node:util";
import type { ChemDraftDocument, DocumentObject, MoleculeObject } from "@chemdraft/chem-core";
import { planPageSvgRender } from "@chemdraft/layout-engine";
import { STORED_MODEL_HIT_SCREEN_PX } from "@chemdraft/document-workflow-core";
import { MainWindow } from "../MainWindow";
import { nativeBondStyleForToolCommand, nativeLabelPressTarget } from "../documentWorkflow";
import { nativeTemplateForToolCommand } from "../ringTemplates";
import { canonicalCommandId } from "../renamedCommands";
import { hitToleranceForScale, nativeMoleculeCanvasHoverTarget, nativeMoleculeTemplateHoverTarget } from "../interaction/hitTest";
import { saveKeybindingSettings } from "../keybindingSettings";
import { MemoryStorage } from "../testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "../window-manager";
import { buildPlanModel, type DispatchTarget, type PlanModel, type Point } from "./planParts";

const PAGE_RECT = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
const POINTER_ID = 7;

export type AnswerName = string;

export interface PressResult {
  /** What the press acted on, by part name, sorted and comma-joined; "none" when it acted on nothing. */
  press: AnswerName;
  /** How the window was put back: "clean" (nothing to undo), "undo", "escape", or "remount" when neither restored it. */
  restore: "clean" | "undo" | "escape" | "remount";
}

class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

/** Process-wide stubs every pointer-grid file needs (jsdom has no pointer capture, ResizeObserver or canvas). */
export function installGlobals(vi: typeof import("vitest").vi) {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_700_000_000_000 });
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  for (const name of ["setPointerCapture", "releasePointerCapture"] as const) {
    Object.defineProperty(Element.prototype, name, { configurable: true, value: () => undefined });
  }
  Object.defineProperty(Element.prototype, "hasPointerCapture", { configurable: true, value: () => false });
  saveKeybindingSettings({ scheme: "chemdraw" });
  window.history.replaceState(null, "", "/?agentBridge=1");
}

export function pageObjects(document: ChemDraftDocument): readonly DocumentObject[] {
  return document.pages[0]!.objects;
}

/** The tool families the app itself derives from the active tool (MainWindow: `activeNativeTemplateId`,
 * `bondToolActive`, `chainToolActive`, `drawsFromAtomToolActive`), from the same exported functions. */
export function toolFamily(commandId: string) {
  const id = canonicalCommandId(commandId);
  const template = nativeTemplateForToolCommand(id) !== undefined;
  const bond = nativeBondStyleForToolCommand(id) !== undefined;
  const chain = id === "tool.chain" || id === "tool.chainFlexible";
  return { template, drawsFromAtom: bond || chain || template };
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
  private planCache: { document: ChemDraftDocument; ringsLive: boolean; model: PlanModel } | undefined;
  remounts = 0;

  async mount(document: ChemDraftDocument, tool: string) {
    this.original = document;
    this.tool = tool;
    this.container = globalThis.document.createElement("div");
    globalThis.document.body.append(this.container);
    this.root = createRoot(this.container);
    await act(async () => this.root.render(createElement(MainWindow, {
      initialActiveToolCommandId: tool,
      initialCrosshairsVisible: false,
      initialDocument: document,
      initialPaletteMode: "hidden",
      initialRulersVisible: false,
      nativePalette: true
    })));
    for (const element of this.container.querySelectorAll<HTMLElement>(".page, .canvas-region")) {
      element.getBoundingClientRect = () => PAGE_RECT;
    }
    const scale = (this.snapshot().viewport as { scale?: number }).scale;
    if (scale !== 1) throw new Error(`pointer-grid: expected zoom 1, got ${String(scale)}`);
    if (this.snapshot().activeToolCommandId !== canonicalCommandId(tool)) await this.useTool(tool);
  }

  async unmount() {
    await act(async () => this.root.unmount());
    this.container.remove();
    delete window.__CHEMDRAFT_AGENT__;
  }

  async remount() {
    this.remounts += 1;
    await this.unmount();
    await this.mount(this.original, this.tool);
  }

  snapshot() {
    const bridge = window.__CHEMDRAFT_AGENT__;
    if (!bridge) throw new Error("pointer-grid: agent bridge not mounted");
    return bridge.snapshot();
  }

  document(): ChemDraftDocument {
    return this.snapshot().document;
  }

  /** A command as the native menu delivers it (the agent bridge's own command waits two animation frames). */
  async command(commandId: string) {
    await act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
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
    if (this.planCache?.document === document && this.planCache.ringsLive === ringsLive) return this.planCache.model;
    // Problem badges and stereo markers take pointer events (App.css) but are not in the render plan, so the plan
    // cannot say what a browser hits where they are drawn: refuse to measure rather than measure the wrong picture.
    const badges = [...this.container.querySelectorAll(".native-atom-invalid-marker")]
      .map(marker => marker.getAttribute("data-invalid-atom-id") ?? marker.getAttribute("data-unspecified-bond-id"));
    if (badges.length) throw new Error(`pointer-grid: chrome outside the plan takes pointer events here (problem badges: ${badges.join(", ")})`);
    const model = buildPlanModel(document, planPageSvgRender(document.pages[0]!), { ringCatchersLive: ringsLive });
    this.planCache = { document, ringsLive, model };
    return model;
  }

  ringCatchersLive(): boolean {
    return this.container.querySelector('[data-ring-inspector-open="true"]') !== null;
  }

  /** The DOM element standing for a plan fragment. Throws when the DOM does not have it: the plan and the page disagree. */
  element(target: DispatchTarget): Element {
    if (target.kind === "page") return this.page();
    if (target.kind === "object") {
      const object = pageObjects(this.document()).find(candidate => candidate.id === target.objectId);
      const selector = object?.type === "electron-mark" ? `[data-electron-mark-hit-target="${target.objectId}"]`
        : object?.type === "graphic" ? `[data-page-svg-object-visual="${target.objectId}"] .graphic-glyph-hit-target`
          : `[data-page-svg-object-visual="${target.objectId}"] text`;
      const found = this.container.querySelector(selector);
      if (!found) throw new Error(`pointer-grid: no DOM element for object ${target.objectId} (${selector})`);
      return found;
    }
    const wrapper = this.container.querySelector(`.native-molecule-object[data-object-id="${target.objectId}"]`);
    const found = wrapper?.querySelectorAll(`.native-molecule-overlay-visual ${target.selector}`)[target.index];
    if (!found) throw new Error(`pointer-grid: no DOM catcher ${target.selector} #${target.index} in ${target.objectId}`);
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

  async pointer(type: "pointermove" | "pointerdown" | "pointerup", point: Point, target: Element, init: { shiftKey?: boolean; altKey?: boolean } = {}) {
    const buttons = type === "pointerdown" ? 1 : type === "pointermove" && this.held ? 1 : 0;
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons, clientX: point.x, clientY: point.y, detail: 1,
      shiftKey: init.shiftKey ?? false, altKey: init.altKey ?? false
    });
    Object.defineProperties(event, { pointerId: { value: POINTER_ID }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    await act(async () => { target.dispatchEvent(event); });
  }

  private held = false;

  async key(key: string, init: KeyboardEventInit = {}, keyup = false) {
    await act(async () => {
      (globalThis.document.activeElement ?? globalThis.document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
    });
    if (!keyup) return;
    await act(async () => {
      (globalThis.document.activeElement ?? globalThis.document.body).dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true, ...init }));
    });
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

  /** The app's own resolvers at `point`, on the current document, with no kept state. `eventTarget` is the element a
   * browser would hit there; a non-molecule glyph in front owns the point (the app's rule in `updateNativeCanvasHover`). */
  fresh(point: Point, eventTarget: Element): AnswerName {
    const document = this.document();
    const owner = eventTarget.closest("[data-page-svg-object-visual], [data-object-id]");
    const ownerId = owner?.getAttribute("data-page-svg-object-visual") ?? owner?.getAttribute("data-object-id");
    const ownerObject = ownerId ? pageObjects(document).find(object => object.id === ownerId) : undefined;
    if (ownerObject && ownerObject.type !== "molecule") return `object ${ownerObject.id}`;
    const tolerance = hitToleranceForScale(1);
    const family = toolFamily(this.tool);
    const target = family.template
      ? nativeMoleculeTemplateHoverTarget(document, point, tolerance)
      : nativeMoleculeCanvasHoverTarget(document, point, eventTarget, tolerance);
    const labelPress = family.drawsFromAtom
      ? nativeLabelPressTarget(document.pages[0]!, point, target, STORED_MODEL_HIT_SCREEN_PX)
      : undefined;
    return targetName(labelPress ?? target);
  }

  /** Press and release at `point` (no movement), dispatched on what the plan puts there; then read what it acted on
   * and put the window back exactly as it was. */
  async press(point: Point, init: { shiftKey?: boolean } = {}): Promise<PressResult> {
    const answer = await this.pressNoRestore(point, init);
    const restore = await this.restore();
    return { press: answer, restore };
  }

  /** Press and release at `point` on what the plan of the picture showing now puts there; returns what it acted on. */
  async pressNoRestore(point: Point, init: { shiftKey?: boolean } = {}): Promise<AnswerName> {
    const before = this.document();
    const target = this.elementAt(point);
    // Presses are a second apart, so no two of them read as a double click.
    vi_advanceClock();
    this.held = true;
    await this.pointer("pointerdown", point, target, init);
    this.held = false;
    await this.pointer("pointerup", point, target, init);
    return this.readPress(before);
  }

  /**
   * A press, a drag in steps and a release. The press goes to what the plan puts at `from` (or `target`); the moves and
   * the release go to the same element, as pointer capture would deliver them in a browser (jsdom has no capture).
   */
  async drag(from: Point, to: Point, target: Element = this.elementAt(from), init: { shiftKey?: boolean } = {}, steps = 6) {
    vi_advanceClock();
    this.held = true;
    await this.pointer("pointerdown", from, target, init);
    for (let step = 1; step <= steps; step++) {
      const point = { x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps };
      await this.pointer("pointermove", point, target, init);
    }
    this.held = false;
    await this.pointer("pointerup", to, target, init);
  }

  readPress(before: ChemDraftDocument): AnswerName {
    const after = this.document();
    const touched = documentChange(pageObjects(before), pageObjects(after));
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
   */
  async restore(): Promise<PressResult["restore"]> {
    if (this.clean() && !this.pendingGestureTool()) return "clean";
    let used: PressResult["restore"] = "escape";
    await this.key("Escape");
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

  /** Tools whose click can leave a gesture pending that no document or selection state shows (a path being drawn, an
   * arrow waiting for its second click): their presses always end with Escape. */
  private pendingGestureTool(): boolean {
    const id = canonicalCommandId(this.tool);
    return !id.startsWith("tool.select") && id !== "tool.lasso";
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

const ATOM_GEOMETRY = new Set(["x", "y", "z"]);

/** The parts a document change touched: atoms and bonds removed, changed, or given a new bond; objects removed or
 * changed; new objects by type (or by the atom a new mark or arrow is anchored to). Molecule-level derived fields
 * (structure, chemistry, bounds) are not parts. */
export function documentChange(before: readonly DocumentObject[], after: readonly DocumentObject[]): string[] {
  const touched = new Set<string>();
  const afterById = new Map(after.map(object => [object.id, object]));
  const beforeById = new Map(before.map(object => [object.id, object]));
  for (const old of before) {
    const now = afterById.get(old.id);
    if (!now) { touched.add(old.type === "molecule" ? `molecule ${old.id}` : `object ${old.id}`); continue; }
    if (old.type === "molecule" && now.type === "molecule") moleculeChange(old, now).forEach(part => touched.add(part));
    else if (!isDeepStrictEqual(old, now)) touched.add(`object ${old.id}`);
  }
  for (const object of after) {
    if (beforeById.has(object.id)) continue;
    const anchor = (object as { anchor?: { objectId?: string; atomId?: string; bondId?: string } }).anchor;
    if (anchor?.objectId && anchor.atomId) touched.add(`atom ${anchor.objectId}:${anchor.atomId}`);
    else if (anchor?.objectId && anchor.bondId) touched.add(`bond ${anchor.objectId}:${anchor.bondId}`);
    else touched.add(`new ${object.type}`);
  }
  return [...touched];
}

function moleculeChange(old: MoleculeObject, now: MoleculeObject): string[] {
  const touched: string[] = [];
  const nowAtoms = new Map(now.atoms.map(atom => [atom.id, atom]));
  const oldAtomIds = new Set(old.atoms.map(atom => atom.id));
  const removedAtoms = new Set<string>();
  for (const atom of old.atoms) {
    const next = nowAtoms.get(atom.id);
    if (!next) { removedAtoms.add(atom.id); touched.push(`atom ${old.id}:${atom.id}`); continue; }
    const strip = (value: object) => Object.fromEntries(Object.entries(value).filter(([key]) => !ATOM_GEOMETRY.has(key)));
    const moved = Math.hypot(next.x - atom.x, next.y - atom.y) > 0.01;
    if (!isDeepStrictEqual(strip(atom), strip(next)) || moved) touched.push(`atom ${old.id}:${atom.id}`);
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
