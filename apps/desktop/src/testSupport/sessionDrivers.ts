/**
 * Session test drivers: one shared way for DOM tests to mount the main window, see which element
 * holds pointer capture, and start, release or cancel a real pointer gesture with the platform
 * passed in as the `shortcutPlatform` prop.
 *
 * jsdom has no pointer capture and does not retarget later pointer events to a capture owner. The
 * host installs a truthful capture stub (an owner per pointer, a log of sets, owner releases, foreign
 * releases and implicit drops) and `pointerToOwner` routes a late event to the current owner, as a
 * browser does. Frames are queued by hand and run only on `flushFrames()`; under that queue the
 * agent bridge's `command()` never settles (it waits for frames), so commands travel on the DOM
 * command event instead.
 *
 * Nothing here is module state: every log, queue, clock offset and saved descriptor lives in the
 * host `mountSessionHost` returns, and a gesture carries the id of the tab it started in.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { expect } from "vitest";
import { graphicPathEditPoints } from "@chemdraft/art-engine";
import type { ChemDraftDocument, DocumentObject, GraphicObject, MechanismArrowObject, MoleculeObject } from "@chemdraft/chem-core";
import { MainWindow, type MainWindowProps } from "../MainWindow";
import {
  applyNativeTemplateToolAtPoint,
  createMechanismArrowBetween,
  createPhase4Document,
  insertNativeArtGraphicObject,
  insertNativeSingleBondMolecule,
  selectDocumentObjects
} from "../documentWorkflow";
import { DOCUMENT_HISTORY_LIMIT } from "../documentHistoryBudget";
import { DOM_COMMAND_EVENT } from "../window-manager";
import { DEFAULT_KEYBINDING_SETTINGS, KEYBINDING_STORAGE_KEY } from "../keybindingSettings";
import { MemoryStorage } from "./memoryStorage";

export const SESSION_PLATFORMS = ["macos", "windows", "linux"] as const;
export type SessionPlatform = typeof SESSION_PLATFORMS[number];
export interface SessionPoint { x: number; y: number }
export const HELD_GESTURE_UNDO_STATUS = "Finish or cancel the current drag first";

type AgentSnapshot = ReturnType<NonNullable<Window["__CHEMDRAFT_AGENT__"]>["snapshot"]>;

/** Marks the host's capture stub, so a second live host is refused before it changes anything. */
const SESSION_CAPTURE_STUB = Symbol.for("chemdraft.sessionDrivers.captureStub");
const CAPTURE_METHODS = Object.freeze(["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const);
const PAGE_WIDTH = 792;
const PAGE_HEIGHT = 612;

// ---------------------------------------------------------------------------------------------
// Molecule identity

export interface MoleculeIdentityAtom { id: string; element: string; formalCharge: number; isotope: number | undefined; markRadicals: number }
export interface MoleculeIdentityBond { id: string; order: MoleculeObject["bonds"][number]["order"]; fromAtomId: string; toAtomId: string }
export interface MoleculeIdentity {
  objectId: string;
  atomCount: number;
  bondCount: number;
  elements: string[];
  formalCharges: number[];
  bondOrders: Array<MoleculeIdentityBond["order"]>;
  structure: string;
  atoms: MoleculeIdentityAtom[];
  bonds: MoleculeIdentityBond[];
}

const byId = (left: { id: string }, right: { id: string }) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

function findObject(document: ChemDraftDocument, objectId: string): DocumentObject | undefined {
  for (const page of document.pages) {
    const object = page.objects.find(candidate => candidate.id === objectId);
    if (object) return object;
  }
  return undefined;
}

function moleculeById(document: ChemDraftDocument, objectId: string): MoleculeObject {
  const object = findObject(document, objectId);
  if (object?.type !== "molecule") throw new Error(`Expected molecule ${objectId}.`);
  return object;
}

/**
 * What a molecule is, apart from where it is: id-keyed atoms (element, charge, isotope, radical
 * count) and bonds (order and both endpoints), sorted by id. Positions are compared separately.
 */
export function moleculeIdentity(document: ChemDraftDocument, objectId: string): MoleculeIdentity {
  return identityOf(moleculeById(document, objectId));
}

function identityOf(molecule: MoleculeObject): MoleculeIdentity {
  const atoms = [...molecule.atoms].sort(byId).map(atom => ({
    id: atom.id, element: atom.element, formalCharge: atom.formalCharge, isotope: atom.isotope,
    markRadicals: atom.markRadicals ?? 0
  }));
  const bonds = [...molecule.bonds].sort(byId).map(bond => ({
    id: bond.id, order: bond.order, fromAtomId: bond.fromAtomId, toAtomId: bond.toAtomId
  }));
  return {
    objectId: molecule.id,
    atomCount: atoms.length,
    bondCount: bonds.length,
    elements: atoms.map(atom => atom.element),
    formalCharges: atoms.map(atom => atom.formalCharge),
    bondOrders: bonds.map(bond => bond.order),
    structure: molecule.structure,
    atoms,
    bonds
  };
}

// ---------------------------------------------------------------------------------------------
// Capture log

export interface CaptureRecord { element: Element; pointerId: number }
export interface ForeignCaptureRelease { element: Element; pointerId: number; owner: Element | undefined }
export type ImplicitDropCause = "pointerup" | "pointercancel" | "lost";
export interface ImplicitCaptureDrop { element: Element; pointerId: number; cause: ImplicitDropCause }

/**
 * The stub's record of pointer capture. `sets` and `releases` (by the owner only) store the element
 * and pointer; a release by any other element is a `foreignRelease` (caller, pointer, the recorded
 * owner) and neither throws nor changes the owner; an `implicitDrop` is a capture the browser would
 * end by itself. A second set transfers ownership. The stub dispatches no event.
 */
export interface CaptureLog {
  owner(pointerId: number): Element | undefined;
  readonly sets: readonly CaptureRecord[];
  readonly releases: readonly CaptureRecord[];
  readonly foreignReleases: readonly ForeignCaptureRelease[];
  readonly implicitDrops: readonly ImplicitCaptureDrop[];
  /** Clears the four lists; the current owners stay. */
  reset(): void;
}

/** One call of an app `lostpointercapture` listener registered on the window in the capture phase. */
export interface LostCaptureDelivery { pointerId: number | undefined; target: EventTarget | null; connected: boolean }

// ---------------------------------------------------------------------------------------------
// Host

export interface SessionPointerInit {
  buttons?: number;
  detail?: number;
  shiftKey?: boolean;
  altKey?: boolean;
  pressure?: number;
}

export type SessionPointerType = "pointerdown" | "pointermove" | "pointerup" | "pointercancel";

export interface SessionHistoryStacks { past: ChemDraftDocument[]; future: ChemDraftDocument[] }

export interface SessionHost {
  readonly container: HTMLDivElement;
  readonly platform: SessionPlatform;
  activeTabId(): string;
  page(): HTMLElement;
  objectElement(objectId: string): HTMLElement;
  snapshot(): AgentSnapshot;
  document(): ChemDraftDocument;
  status(): string;
  canUndo(): boolean;
  canRedo(): boolean;
  dirty(): boolean;
  command(commandId: string): Promise<void>;
  key(key: string, init?: KeyboardEventInit): Promise<void>;
  keyUp(key: string, init?: KeyboardEventInit): Promise<void>;
  /** Keydown and matching keyup with the platform's command modifier: Meta on macOS, Ctrl elsewhere. */
  commandKey(key: string, init?: KeyboardEventInit): Promise<void>;
  /** Shift+command+Z, or (off macOS only) Ctrl+Y. */
  redoKey(variant?: "shift-z" | "y"): Promise<void>;
  pointer(target: EventTarget, type: SessionPointerType, point: SessionPoint, pointerId: number, init?: SessionPointerInit): Promise<void>;
  /** As `pointer`, sent where a browser would deliver it: the connected capture owner, else the page. */
  pointerToOwner(type: SessionPointerType, point: SessionPoint, pointerId: number, init?: SessionPointerInit): Promise<void>;
  /** Drops the pointer's capture (cause `lost`) and sends `lostpointercapture` to `target ?? former owner ?? page`. */
  loseCapture(pointerId: number, target?: EventTarget): Promise<void>;
  flushFrames(): Promise<void>;
  /** Walks Undo then Redo through both stacks by command and returns to the present. Never while held. */
  historyStacks(expected?: { past: number; future: number }): Promise<SessionHistoryStacks>;
  /** Moves the clock 10 s on, so the next press is never the second press of a double press. */
  separatePresses(): void;
  /** Calls of the app's window capture-phase `lostpointercapture` listeners, oldest first. */
  lostCaptureDeliveries(): readonly LostCaptureDelivery[];
  readonly captures: CaptureLog;
  dispose(): Promise<void>;
}

export interface MountSessionHostOptions {
  document: ChemDraftDocument;
  platform: SessionPlatform;
  tool?: string;
  nativePalette?: boolean;
  props?: Omit<MainWindowProps, "initialDocument" | "initialActiveToolCommandId" | "shortcutPlatform">;
}

interface SavedProperty { target: object; key: PropertyKey; descriptor: PropertyDescriptor | undefined }

type ActGlobal = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

function pageRect(): DOMRect {
  return {
    x: 0, y: 0, left: 0, top: 0, right: PAGE_WIDTH, bottom: PAGE_HEIGHT, width: PAGE_WIDTH, height: PAGE_HEIGHT,
    toJSON: () => ({})
  } as DOMRect;
}

function isMarkedStub(value: unknown): boolean {
  return typeof value === "function" && (value as unknown as Record<symbol, unknown>)[SESSION_CAPTURE_STUB] === true;
}

function markStub<T extends object>(value: T): T {
  Object.defineProperty(value, SESSION_CAPTURE_STUB, { value: true });
  return value;
}

function keyCode(key: string): string | undefined {
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return undefined;
}

function cssEscape(value: string): string {
  return String(value).replace(/[^\w-]/g, character => `\\${character}`);
}

function listenerUsesCapture(options: boolean | AddEventListenerOptions | EventListenerOptions | undefined): boolean {
  return typeof options === "boolean" ? options : options?.capture === true;
}

/**
 * Mounts the main window in jsdom with every stub a gesture test needs, and returns its host. Only
 * one host may be live: a second mount is refused before it changes anything. `dispose()` (and a
 * mount that fails part way) unmounts and restores everything that was replaced, as it was.
 */
export async function mountSessionHost({
  document: initialDocument,
  platform,
  tool = "tool.select",
  nativePalette = true,
  props
}: MountSessionHostOptions): Promise<SessionHost> {
  if (CAPTURE_METHODS.some(method => isMarkedStub(Object.getOwnPropertyDescriptor(Element.prototype, method)?.value))) {
    throw new Error("A session host is already mounted");
  }

  const actGlobal = globalThis as ActGlobal;
  const globalTargets = [...new Set<object>([globalThis, window])];
  const saved: SavedProperty[] = [];
  const savedHref = window.location.href;
  const savedHistoryState: unknown = window.history.state;
  const save = (target: object, key: PropertyKey) => {
    saved.push({ target, key, descriptor: Object.getOwnPropertyDescriptor(target, key) });
  };
  /** Saves the property as it is (or its absence), then stubs it by assignment where it can. */
  const stub = (target: object, key: PropertyKey, value: unknown) => {
    save(target, key);
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (!descriptor || ("value" in descriptor && descriptor.writable)) {
      (target as Record<PropertyKey, unknown>)[key] = value;
      if ((target as Record<PropertyKey, unknown>)[key] === value) return;
    }
    Object.defineProperty(target, key, { configurable: true, enumerable: descriptor?.enumerable ?? true, writable: true, value });
  };

  // Host state. All of it belongs to this host.
  const owners = new Map<number, Element>();
  const sets: CaptureRecord[] = [];
  const releases: CaptureRecord[] = [];
  const foreignReleases: ForeignCaptureRelease[] = [];
  const implicitDrops: ImplicitCaptureDrop[] = [];
  const frames = new Map<number, FrameRequestCallback>();
  const deliveries: LostCaptureDelivery[] = [];
  const wrappedListeners = new WeakMap<object, EventListener>();
  const liveListeners: Array<{ target: EventTarget; type: string; wrapper: EventListener; options: boolean; remove: EventTarget["removeEventListener"] }> = [];
  const stubbedPages = new WeakSet<Element>();
  const clock = { offset: 0, nextFrame: 0, disposed: false };
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  const restore = () => {
    for (const { target, key, descriptor } of saved.splice(0).reverse()) {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
    }
  };

  const teardown = async () => {
    if (clock.disposed) return;
    clock.disposed = true;
    try {
      if (root) {
        const mounted = root;
        root = undefined;
        await act(async () => { mounted.unmount(); });
      }
    } finally {
      try {
        container?.remove();
        frames.clear();
        owners.clear();
        for (const { target, type, wrapper, options, remove } of liveListeners.splice(0)) {
          remove.call(target, type, wrapper, options);
        }
      } finally {
        try {
          restore();
        } finally {
          window.history.replaceState(savedHistoryState, "", savedHref);
        }
      }
    }
  };

  const capturesLog: CaptureLog = {
    owner: pointerId => owners.get(pointerId),
    sets,
    releases,
    foreignReleases,
    implicitDrops,
    reset() {
      sets.length = 0;
      releases.length = 0;
      foreignReleases.length = 0;
      implicitDrops.length = 0;
    }
  };

  const requireContainer = (): HTMLDivElement => {
    if (!container) throw new Error("The session host is not mounted.");
    return container;
  };

  const page = (): HTMLElement => {
    const element = requireContainer().querySelector<HTMLElement>(".page");
    if (!element) throw new Error("Expected rendered page.");
    if (!stubbedPages.has(element)) {
      element.getBoundingClientRect = pageRect;
      stubbedPages.add(element);
    }
    return element;
  };

  const snapshot = (): AgentSnapshot => {
    const bridge = window.__CHEMDRAFT_AGENT__;
    if (!bridge) throw new Error("Expected the agent bridge.");
    return bridge.snapshot();
  };

  const shell = () => requireContainer().querySelector<HTMLElement>("main[data-can-undo]");

  const dropOwner = (pointerId: number, cause: ImplicitDropCause) => {
    const owner = owners.get(pointerId);
    if (!owner) return undefined;
    owners.delete(pointerId);
    implicitDrops.push({ element: owner, pointerId, cause });
    return owner;
  };

  const dispatchPointer = (target: EventTarget, type: SessionPointerType, point: SessionPoint, pointerId: number,
    init: SessionPointerInit = {}) => {
    const ending = type === "pointerup" || type === "pointercancel";
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: init.buttons ?? (ending ? 0 : 1),
      clientX: point.x,
      clientY: point.y,
      detail: init.detail ?? 1,
      shiftKey: init.shiftKey ?? false,
      altKey: init.altKey ?? false
    });
    Object.defineProperties(event, {
      isPrimary: { value: true },
      pointerId: { value: pointerId },
      pointerType: { value: "mouse" },
      ...(init.pressure === undefined ? {} : { pressure: { value: init.pressure } })
    });
    target.dispatchEvent(event);
    // A browser ends capture by itself after pointerup and pointercancel, but only a capture that is
    // still held: an explicit release during the handler leaves nothing to drop.
    if (ending) dropOwner(pointerId, type);
  };

  const sendKey = async (type: "keydown" | "keyup", key: string, init: KeyboardEventInit = {}) => {
    const target: EventTarget = window.document.activeElement ?? window.document.body;
    await act(async () => {
      target.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init }));
    });
  };

  const commandKey = async (key: string, init: KeyboardEventInit = {}) => {
    const chord: KeyboardEventInit = {
      code: keyCode(key),
      ...(platform === "macos" ? { metaKey: true } : { ctrlKey: true }),
      ...init
    };
    await sendKey("keydown", key, chord);
    await sendKey("keyup", key, chord);
  };

  const flushFrames = async () => {
    await act(async () => {
      const pending = [...frames.values()];
      frames.clear();
      const now = performance.now();
      for (const callback of pending) callback(now);
    });
  };

  const command = async (commandId: string) => {
    await act(async () => {
      window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } }));
    });
  };

  const pointer = async (target: EventTarget, type: SessionPointerType, point: SessionPoint, pointerId: number,
    init?: SessionPointerInit) => {
    await act(async () => { dispatchPointer(target, type, point, pointerId, init); });
  };

  const host: SessionHost = {
    get container() { return requireContainer(); },
    platform,
    activeTabId() {
      const tab = requireContainer().querySelector('.document-tab[data-active="true"]');
      const id = tab?.getAttribute("data-document-tab-id");
      if (!id) throw new Error("Expected an active document tab.");
      return id;
    },
    page,
    objectElement(objectId) {
      const element = Array.from(requireContainer().querySelectorAll<HTMLElement>("[data-object-id]"))
        .find(candidate => candidate.getAttribute("data-object-id") === objectId);
      if (!element) throw new Error(`Expected rendered object ${objectId}.`);
      return element;
    },
    snapshot,
    document: () => snapshot().document,
    status: () => requireContainer().querySelector("[data-status-message]")?.textContent ?? "",
    canUndo: () => shell()?.getAttribute("data-can-undo") === "true",
    canRedo: () => shell()?.getAttribute("data-can-redo") === "true",
    dirty: () => snapshot().file.dirty,
    command,
    key: (key, init) => sendKey("keydown", key, init),
    keyUp: (key, init) => sendKey("keyup", key, init),
    commandKey,
    async redoKey(variant = "shift-z") {
      if (variant === "y") {
        if (platform === "macos") throw new Error("Ctrl+Y is not a redo key on macos");
        await commandKey("y");
        return;
      }
      await commandKey("z", { shiftKey: true });
    },
    pointer,
    async pointerToOwner(type, point, pointerId, init) {
      const owner = owners.get(pointerId);
      // A capture owner that left the document has lost its capture; the browser says so first.
      if (owner && !owner.isConnected) dropOwner(pointerId, "lost");
      await pointer(owners.get(pointerId) ?? page(), type, point, pointerId, init);
    },
    async loseCapture(pointerId, target) {
      const former = dropOwner(pointerId, "lost");
      const destination = target ?? former ?? page();
      await act(async () => {
        const event = new MouseEvent("lostpointercapture", { bubbles: true });
        Object.defineProperties(event, {
          isPrimary: { value: true },
          pointerId: { value: pointerId },
          pointerType: { value: "mouse" }
        });
        destination.dispatchEvent(event);
      });
    },
    flushFrames,
    async historyStacks(expected) {
      if (owners.size > 0) {
        throw new Error(`historyStacks walks history; pointer ${[...owners.keys()].join(", ")} is still captured.`);
      }
      const present = host.document();
      const past: ChemDraftDocument[] = [];
      const future: ChemDraftDocument[] = [];
      // Each outward walk is bounded before it starts: the expected count, or the history limit.
      const step = async (direction: "undo" | "redo", label: string) => {
        const available = direction === "undo" ? host.canUndo() : host.canRedo();
        if (!available) throw new Error(`${label}: ${direction === "undo" ? "Undo" : "Redo"} is not available.`);
        const before = host.document();
        await command(`edit.${direction}`);
        if (host.status() === HELD_GESTURE_UNDO_STATUS) throw new Error(`${label}: ${direction} was refused (${host.status()}).`);
        const after = host.document();
        if (after === before) throw new Error(`${label}: ${direction} did not change the present document.`);
        return after;
      };
      const pastLimit = expected?.past ?? DOCUMENT_HISTORY_LIMIT;
      for (let index = 0; index < pastLimit; index += 1) {
        if (!expected && !host.canUndo()) break;
        past.push(await step("undo", `past entry ${index + 1} of ${pastLimit}`));
      }
      if (host.canUndo()) {
        throw new Error(expected ? `Undo is still available after the expected ${pastLimit} past entries.`
          : `Undo is still available after ${pastLimit} entries, the history limit.`);
      }
      for (let index = past.length - 2; index >= -1; index -= 1) {
        const restored = await step("redo", `returning over past entry ${index + 2}`);
        expect(restored).toEqual(index >= 0 ? past[index] : present);
      }
      const futureLimit = expected?.future ?? DOCUMENT_HISTORY_LIMIT;
      for (let index = 0; index < futureLimit; index += 1) {
        if (!expected && !host.canRedo()) break;
        future.push(await step("redo", `future entry ${index + 1} of ${futureLimit}`));
      }
      if (host.canRedo()) {
        throw new Error(expected ? `Redo is still available after the expected ${futureLimit} future entries.`
          : `Redo is still available after ${futureLimit} entries, the history limit.`);
      }
      for (let index = future.length - 2; index >= -1; index -= 1) {
        const restored = await step("undo", `returning over future entry ${index + 2}`);
        expect(restored).toEqual(index >= 0 ? future[index] : present);
      }
      expect(host.document()).toEqual(present);
      return { past, future };
    },
    separatePresses() {
      clock.offset += 10_000;
    },
    lostCaptureDeliveries: () => deliveries,
    captures: capturesLog,
    dispose: teardown
  };

  try {
    stub(actGlobal, "IS_REACT_ACT_ENVIRONMENT", true);

    const storage = new MemoryStorage();
    storage.setItem(KEYBINDING_STORAGE_KEY, JSON.stringify(DEFAULT_KEYBINDING_SETTINGS));
    for (const target of globalTargets) {
      stub(target, "localStorage", storage);
      stub(target, "ResizeObserver", class SessionResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      });
    }

    const css = (globalThis as unknown as { CSS?: { escape?: unknown } }).CSS;
    if (!css) {
      for (const target of globalTargets) stub(target, "CSS", { escape: cssEscape });
    } else if (typeof css.escape !== "function") {
      stub(css, "escape", cssEscape);
    }

    const setCapture = markStub(function setPointerCapture(this: Element, pointerId: number) {
      owners.set(pointerId, this);
      sets.push({ element: this, pointerId });
    });
    const releaseCapture = markStub(function releasePointerCapture(this: Element, pointerId: number) {
      const owner = owners.get(pointerId);
      if (owner === this) {
        owners.delete(pointerId);
        releases.push({ element: this, pointerId });
      } else {
        foreignReleases.push({ element: this, pointerId, owner });
      }
    });
    const hasCapture = markStub(function hasPointerCapture(this: Element, pointerId: number) {
      return owners.get(pointerId) === this;
    });
    stub(Element.prototype, "setPointerCapture", setCapture);
    stub(Element.prototype, "releasePointerCapture", releaseCapture);
    stub(Element.prototype, "hasPointerCapture", hasCapture);

    const requestFrame = (callback: FrameRequestCallback) => {
      clock.nextFrame += 1;
      frames.set(clock.nextFrame, callback);
      return clock.nextFrame;
    };
    const cancelFrame = (handle: number) => { frames.delete(handle); };
    for (const target of globalTargets) {
      stub(target, "requestAnimationFrame", requestFrame);
      stub(target, "cancelAnimationFrame", cancelFrame);
    }

    const realNow = Date.now.bind(Date);
    stub(Date, "now", () => realNow() + clock.offset);

    // Observe the app's window capture-phase lostpointercapture listeners and let each run as usual.
    for (const target of globalTargets) {
      const eventTarget = target as EventTarget;
      const add = eventTarget.addEventListener;
      const remove = eventTarget.removeEventListener;
      const wrapped = (listener: EventListenerOrEventListenerObject) => {
        let wrapper = wrappedListeners.get(listener);
        if (!wrapper) {
          wrapper = function(this: unknown, event: Event) {
            const eventTargetNow = event.target;
            deliveries.push({
              pointerId: (event as { pointerId?: number }).pointerId,
              target: eventTargetNow,
              connected: eventTargetNow instanceof Node && eventTargetNow.isConnected
            });
            if (typeof listener === "function") listener.call(this, event);
            else listener.handleEvent(event);
          };
          wrappedListeners.set(listener, wrapper);
        }
        return wrapper;
      };
      stub(target, "addEventListener", function(this: EventTarget, type: string,
        listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
        const observed = type === "lostpointercapture" && listener && listenerUsesCapture(options) ? wrapped(listener) : listener;
        add.call(this, type, observed, options);
        if (observed && observed !== listener && !liveListeners.some(entry => entry.target === this && entry.type === type && entry.wrapper === observed)) {
          liveListeners.push({ target: this, type, wrapper: observed as EventListener, options: true, remove });
        }
      });
      stub(target, "removeEventListener", function(this: EventTarget, type: string,
        listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
        const observed = type === "lostpointercapture" && listener && listenerUsesCapture(options)
          ? wrappedListeners.get(listener) ?? listener : listener;
        remove.call(this, type, observed, options);
        const index = liveListeners.findIndex(entry => entry.target === this && entry.type === type && entry.wrapper === observed && entry.options === listenerUsesCapture(options));
        if (index !== -1) liveListeners.splice(index, 1);
      });
    }

    save(window, "__CHEMDRAFT_AGENT__");
    window.history.replaceState(null, "", "/?agentBridge=1&artStyleQa=0");

    container = window.document.createElement("div");
    window.document.body.append(container);
    const mountedRoot = createRoot(container);
    root = mountedRoot;
    await act(async () => {
      mountedRoot.render(createElement(MainWindow, {
        nativePalette,
        initialPaletteMode: "hidden",
        initialRulersVisible: false,
        initialCrosshairsVisible: false,
        ...props,
        initialDocument,
        initialActiveToolCommandId: tool,
        shortcutPlatform: platform
      }));
    });
    page();
    await act(async () => { await Promise.resolve(); });
    return host;
  } catch (error) {
    await teardown();
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// Gestures and drivers

export interface SessionGesture {
  readonly driverId: string;
  readonly tabId: string;
  readonly pointerId: number;
  readonly pressTarget: Element;
  readonly start: SessionPoint;
  readonly end: SessionPoint;
  /** The capture owner right after the press, before any move. */
  readonly ownerAtStart: Element | undefined;
  captureOwner(): Element | undefined;
  /** Pointerup at `end`, sent to the capture owner (or page), then a frame flush. */
  release(): Promise<void>;
  /** Pointercancel at `end`, sent to the capture owner (or page), then a frame flush. */
  cancel(): Promise<void>;
}

export interface SessionBeginOptions { tabId?: string; pointerId?: number }

export type SessionDriverFamily = "object" | "handle" | "region" | "draw";
export type SessionCaptureOwnerKind = "page" | "object" | "handle" | "none";

export interface SessionDriver {
  readonly id: string;
  readonly family: SessionDriverFamily;
  readonly tool: string;
  /** `page` is `host.page()`, `object` an element with `data-object-id`, `handle` any other element. */
  readonly captureOwnerKind: SessionCaptureOwnerKind;
  readonly previewsInDocument: boolean;
  readonly previewSelector?: string;
  readonly writesOnRelease: boolean;
  readonly undoEntriesOnRelease?: number;
  /** Exact status after Undo of the release's entry, for every write. */
  readonly undoStatus?: string;
  /** Exact status after Redo of the release's entry, for every write. */
  readonly redoStatus?: string;
  readonly cancelCapture: "explicit" | "implicit" | "none";
  /** Synchronous assertions on the released drawing and status. */
  checkRelease(host: SessionHost, doc0: ChemDraftDocument, gesture: SessionGesture): void;
  readonly holdsUndo: boolean;
  /** A ledger id, when the row pins a known defect. */
  readonly pinnedDefect?: string;
  /** The fixture: a new document on every call. */
  document(): ChemDraftDocument;
  prepare?(host: SessionHost): Promise<void>;
  begin(host: SessionHost, options?: SessionBeginOptions): Promise<SessionGesture>;
}

interface GesturePlan {
  pressTarget: Element;
  start: SessionPoint;
  moves: SessionPoint[];
}

async function beginGesture(host: SessionHost, driverId: string, options: SessionBeginOptions,
  plan: (host: SessionHost) => GesturePlan): Promise<SessionGesture> {
  host.separatePresses();
  const active = host.activeTabId();
  const tabId = options.tabId ?? active;
  if (tabId !== active) throw new Error(`Tab ${tabId} is not the active tab (${active})`);
  const pointerId = options.pointerId ?? 1;
  const { pressTarget, start, moves } = plan(host);
  await host.pointer(pressTarget, "pointerdown", start, pointerId);
  const ownerAtStart = host.captures.owner(pointerId);
  for (const point of moves) {
    await host.pointerToOwner("pointermove", point, pointerId);
    await host.flushFrames();
  }
  const end = moves.length > 0 ? moves[moves.length - 1] : start;
  return {
    driverId,
    tabId,
    pointerId,
    pressTarget,
    start,
    end,
    ownerAtStart,
    captureOwner: () => host.captures.owner(pointerId),
    async release() {
      await host.pointerToOwner("pointerup", end, pointerId);
      await host.flushFrames();
    },
    async cancel() {
      await host.pointerToOwner("pointercancel", end, pointerId);
      await host.flushFrames();
    }
  };
}

const offset = (point: SessionPoint, dx: number, dy: number): SessionPoint => ({ x: point.x + dx, y: point.y + dy });
const defaultMoves = (start: SessionPoint) => [offset(start, 40, 25), offset(start, 80, 50)];

const WRITE_UNDO_STATUS = "Undid last document change";
const WRITE_REDO_STATUS = "Redid document change";

function sessionDocument(): ChemDraftDocument {
  return createPhase4Document("Session drivers");
}

function rectangleDocument(): ChemDraftDocument {
  return insertNativeArtGraphicObject(sessionDocument(), { x: 400, y: 180 }, "tool.art.rect");
}

function benzeneDocument(point: SessionPoint): ChemDraftDocument {
  return applyNativeTemplateToolAtPoint(sessionDocument(), point, "benzene");
}

function onlyObject<T extends DocumentObject["type"]>(document: ChemDraftDocument, type: T): Extract<DocumentObject, { type: T }> {
  const objects = document.pages.flatMap(page => page.objects).filter(object => object.type === type);
  if (objects.length !== 1) throw new Error(`Expected exactly one ${type}, found ${objects.length}.`);
  return objects[0] as Extract<DocumentObject, { type: T }>;
}

function moleculeCenter(molecule: MoleculeObject): SessionPoint {
  const count = molecule.atoms.length;
  return molecule.atoms.reduce((sum, atom) => ({ x: sum.x + atom.x / count, y: sum.y + atom.y / count }), { x: 0, y: 0 });
}

function rectangleCenter(rectangle: GraphicObject): SessionPoint {
  return { x: rectangle.x + rectangle.width / 2, y: rectangle.y + rectangle.height / 2 };
}

function requireElement(host: SessionHost, selector: string): Element {
  const element = host.container.querySelector(selector);
  if (!element) throw new Error(`Expected ${selector}.`);
  return element;
}

/**
 * Every page holds the same objects in the same order as before; objects not named are equal, and
 * each named one passes its own check. Page fields other than the objects are unchanged.
 */
function expectOnlyChanged(doc0: ChemDraftDocument, released: ChemDraftDocument,
  changes: Record<string, (before: DocumentObject, after: DocumentObject) => void>) {
  expect(released.pages.map(page => page.objects.map(object => object.id)))
    .toEqual(doc0.pages.map(page => page.objects.map(object => object.id)));
  released.pages.forEach((page, pageIndex) => {
    const { objects: afterObjects, ...afterPage } = page;
    const { objects: beforeObjects, ...beforePage } = doc0.pages[pageIndex];
    expect(afterPage).toEqual(beforePage);
    afterObjects.forEach((after, index) => {
      const before = beforeObjects[index];
      const check = changes[after.id];
      if (check) check(before, after);
      else expect(after, `object ${after.id}`).toEqual(before);
    });
  });
  for (const id of Object.keys(changes)) expect(findObject(released, id), `object ${id}`).toBeDefined();
}

function expectPoint(actual: SessionPoint, expected: SessionPoint, label: string) {
  expect(actual.x, `${label} x`).toBeCloseTo(expected.x, 6);
  expect(actual.y, `${label} y`).toBeCloseTo(expected.y, 6);
}

/** A document object without its atoms, bonds and frame: what a move or turn must leave as it was. */
function withoutPlacement(object: DocumentObject): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...object };
  for (const key of ["x", "y", "width", "height", "atoms", "bonds"]) delete rest[key];
  return rest;
}

/** The molecule's graph identity is unchanged and every atom moved by `place`. */
function expectMoleculeMoved(before: DocumentObject, after: DocumentObject,
  place: (point: SessionPoint) => SessionPoint) {
  if (before.type !== "molecule" || after.type !== "molecule") throw new Error("Expected a molecule before and after.");
  expect(identityOf(after)).toEqual(identityOf(before));
  expect(after.atoms.map(atom => atom.id)).toEqual(before.atoms.map(atom => atom.id));
  before.atoms.forEach((atom, index) => {
    const moved = after.atoms[index];
    expectPoint(moved, place(atom), `atom ${atom.id}`);
    const strip = ({ x: _x, y: _y, ...rest }: MoleculeObject["atoms"][number]) => rest;
    expect(strip(moved), `atom ${atom.id} apart from its position`).toEqual(strip(atom));
  });
  expect(after.bonds).toEqual(before.bonds);
}

const objectDragGraphic: SessionDriver = {
  id: "object-drag-graphic",
  family: "object",
  tool: "tool.select",
  captureOwnerKind: "object",
  previewsInDocument: false,
  previewSelector: '[data-art-transform-preview="true"]',
  writesOnRelease: true,
  undoStatus: WRITE_UNDO_STATUS,
  redoStatus: WRITE_REDO_STATUS,
  cancelCapture: "explicit",
  holdsUndo: true,
  document: rectangleDocument,
  checkRelease(host, doc0) {
    const rectangle = onlyObject(doc0, "graphic");
    expect({ x: rectangle.x, y: rectangle.y }).toEqual({ x: 364, y: 160 });
    const released = host.document();
    expectOnlyChanged(doc0, released, {
      [rectangle.id]: (_before, after) => {
        expect(after).toEqual({ ...rectangle, x: 444, y: 210 });
      }
    });
    expect(released.selection).toEqual(doc0.selection);
    expect(host.status()).toBe("Moved selected object");
  },
  begin(host, options = {}) {
    return beginGesture(host, "object-drag-graphic", options, current => {
      const rectangle = onlyObject(current.document(), "graphic");
      const start = rectangleCenter(rectangle);
      return { pressTarget: current.objectElement(rectangle.id), start, moves: defaultMoves(start) };
    });
  }
};

const objectDragMolecule: SessionDriver = {
  id: "object-drag-molecule",
  family: "object",
  tool: "tool.select",
  captureOwnerKind: "object",
  previewsInDocument: false,
  previewSelector: '[data-object-move-preview="true"]',
  writesOnRelease: true,
  undoStatus: WRITE_UNDO_STATUS,
  redoStatus: WRITE_REDO_STATUS,
  cancelCapture: "explicit",
  holdsUndo: true,
  document: () => benzeneDocument({ x: 200, y: 260 }),
  checkRelease(host, doc0) {
    const molecule = onlyObject(doc0, "molecule");
    const released = host.document();
    expectOnlyChanged(doc0, released, {
      [molecule.id]: (before, after) => {
        expectMoleculeMoved(before, after, point => offset(point, 80, 50));
        expect({ x: after.x, y: after.y }).toEqual({ x: before.x + 80, y: before.y + 50 });
        expect({ width: after.width, height: after.height }).toEqual({ width: before.width, height: before.height });
        expect(withoutPlacement(after)).toEqual(withoutPlacement(before));
      }
    });
    expect(moleculeIdentity(released, molecule.id)).toEqual(moleculeIdentity(doc0, molecule.id));
    expect(released.selection).toEqual(doc0.selection);
    expect(host.status()).toBe("Moved selected object");
  },
  begin(host, options = {}) {
    return beginGesture(host, "object-drag-molecule", options, current => {
      const molecule = onlyObject(current.document(), "molecule");
      const start = { x: molecule.atoms[0].x, y: molecule.atoms[0].y };
      return { pressTarget: current.objectElement(molecule.id), start, moves: defaultMoves(start) };
    });
  }
};

const rotateMolecule: SessionDriver = {
  id: "rotate-molecule",
  family: "handle",
  tool: "tool.select",
  captureOwnerKind: "page",
  previewsInDocument: true,
  writesOnRelease: true,
  undoStatus: WRITE_UNDO_STATUS,
  redoStatus: WRITE_REDO_STATUS,
  cancelCapture: "explicit",
  holdsUndo: true,
  document: () => benzeneDocument({ x: 200, y: 260 }),
  async prepare(host) {
    // The Z rotation handle shows while Shift is held.
    await host.key("Shift", { code: "ShiftLeft", shiftKey: true });
  },
  checkRelease(host, doc0) {
    const molecule = onlyObject(doc0, "molecule");
    const center = moleculeCenter(molecule);
    const released = host.document();
    expectOnlyChanged(doc0, released, {
      [molecule.id]: (before, after) => {
        // Clockwise on the page (y down): c + (u, v) goes to c + (-v, u).
        expectMoleculeMoved(before, after, point => ({
          x: center.x - (point.y - center.y),
          y: center.y + (point.x - center.x)
        }));
        if (before.type !== "molecule" || after.type !== "molecule") throw new Error("Expected a molecule.");
        expect(after.transform?.rotationDegrees).toBeCloseTo(90, 6);
        expect(after.transform).toEqual({ scaleX: 1, scaleY: 1, rotationDegrees: 90 });
        expect(after.rotation).toBe(0);
        expect(after.x).toBeCloseTo(170, 6);
        expect(after.y).toBeCloseTo(224.94744111674234, 6);
        expect(after.width).toBeCloseTo(60, 6);
        expect(after.height).toBeCloseTo(70.10511776651535, 6);
        // The frame (x, y, width, height) and transform state follow the turned atoms; nothing else changes.
        const { transform: _transform, ...rest } = withoutPlacement(after);
        const { transform: _before, ...restBefore } = withoutPlacement(before);
        expect(rest).toEqual(restBefore);
      }
    });
    expect(moleculeIdentity(released, molecule.id)).toEqual(moleculeIdentity(doc0, molecule.id));
    expect(released.selection).toEqual(doc0.selection);
    expect(host.status()).toBe("Rotated selected molecule");
  },
  begin(host, options = {}) {
    return beginGesture(host, "rotate-molecule", options, current => {
      const center = moleculeCenter(onlyObject(current.document(), "molecule"));
      return {
        pressTarget: requireElement(current, '[data-selection-rotate-handle="true"]'),
        start: offset(center, 0, -60),
        moves: [offset(center, 30, -30), offset(center, 60, 0)]
      };
    });
  }
};

const mechanismHandle: SessionDriver = {
  id: "mechanism-handle",
  family: "handle",
  tool: "tool.select",
  captureOwnerKind: "handle",
  previewsInDocument: true,
  writesOnRelease: true,
  undoStatus: WRITE_UNDO_STATUS,
  redoStatus: WRITE_REDO_STATUS,
  cancelCapture: "implicit",
  holdsUndo: true,
  document() {
    const document = benzeneDocument({ x: 250, y: 260 });
    const molecule = onlyObject(document, "molecule");
    return createMechanismArrowBetween(document, "full-headed",
      { kind: "atom", objectId: molecule.id, atomId: molecule.atoms[0].id },
      { kind: "atom", objectId: molecule.id, atomId: molecule.atoms[3].id });
  },
  checkRelease(host, doc0) {
    const arrow = onlyObject(doc0, "mechanism-arrow");
    expect(arrow.controlPoints[0]).toEqual({ x: 236, y: 260 });
    const released = host.document();
    expectOnlyChanged(doc0, released, {
      [arrow.id]: (before, after) => {
        if (before.type !== "mechanism-arrow" || after.type !== "mechanism-arrow") throw new Error("Expected an arrow.");
        expect(after.source).toEqual(before.source);
        expect(after.target).toEqual(before.target);
        expect(after.arrowKind).toBe(before.arrowKind);
        expect(after.x).toBeCloseTo(241.87249108133813, 6);
        expect(after.y).toBeCloseTo(233.000272339342, 6);
        expect(after.width).toBeCloseTo(86.12750891866187, 6);
        expect(after.height).toBeCloseTo(88.99972766065801, 6);
        expect(after.controlPoints[0]).toEqual({ x: 316, y: 310 });
        expect(after.controlPoints.slice(1)).toEqual(before.controlPoints.slice(1));
        const strip = ({ controlPoints: _points, x: _x, y: _y, width: _width, height: _height, ...rest }: MechanismArrowObject) => rest;
        expect(strip(after)).toEqual(strip(before));
      }
    });
    expect(released.selection).toEqual(doc0.selection);
    expect(host.status()).toBe("Adjusted electron push arrow");
  },
  begin(host, options = {}) {
    return beginGesture(host, "mechanism-handle", options, current => {
      const arrow = onlyObject(current.document(), "mechanism-arrow");
      const start = { ...arrow.controlPoints[0] };
      return {
        pressTarget: requireElement(current, '[data-mechanism-handle-index="0"]'),
        start,
        moves: defaultMoves(start)
      };
    });
  }
};

function regionDocument(): ChemDraftDocument {
  const document = rectangleDocument();
  return selectDocumentObjects(document, document.pages[0].id, []);
}

function regionDriver(id: "marquee" | "lasso", tool: string, previewSelector: string, moves: SessionPoint[]): SessionDriver {
  return {
    id,
    family: "region",
    tool,
    captureOwnerKind: "page",
    previewsInDocument: false,
    previewSelector,
    writesOnRelease: false,
    cancelCapture: "explicit",
    holdsUndo: true,
    document: regionDocument,
    checkRelease(host, doc0) {
      const rectangle = onlyObject(doc0, "graphic");
      const released = host.document();
      expect(doc0.selection.objectIds).toEqual([]);
      expect(released.selection).toEqual({ ...doc0.selection, objectIds: [rectangle.id] });
      expect(released.pages).toEqual(doc0.pages);
      expect(host.status()).toBe("Selected object");
    },
    begin(host, options = {}) {
      return beginGesture(host, id, options, current => ({
        pressTarget: current.page(),
        start: { x: 100, y: 100 },
        moves
      }));
    }
  };
}

/** The six gestures whose recipes already exist in DOM tests, in this order. */
export const PRECEDENT_SESSION_DRIVERS: readonly SessionDriver[] = Object.freeze([
  objectDragGraphic,
  objectDragMolecule,
  rotateMolecule,
  mechanismHandle,
  regionDriver("marquee", "tool.select", ".selection-marquee", [{ x: 350, y: 250 }, { x: 600, y: 400 }]),
  regionDriver("lasso", "tool.lasso", ".selection-lasso-surface", [{ x: 650, y: 100 }, { x: 650, y: 450 }, { x: 100, y: 450 }])
]);

const partDrag: SessionDriver = {
  id: "part-drag", family: "object", tool: "tool.select", captureOwnerKind: "page",
  previewsInDocument: true, writesOnRelease: true, undoStatus: "Undid Move", redoStatus: "Redid Move",
  cancelCapture: "explicit", holdsUndo: true,
  document: () => benzeneDocument({ x: 300, y: 300 }),
  async prepare(host) {
    const molecule = onlyObject(host.document(), "molecule");
    const atom = molecule.atoms[0];
    await host.pointer(host.objectElement(molecule.id), "pointerdown", atom, 2, { shiftKey: true });
    await host.pointerToOwner("pointerup", atom, 2, { shiftKey: true });
    expect(host.snapshot().selectedNativeMoleculePart).toEqual({ objectId: molecule.id, kind: "atom", atomId: atom.id });
  },
  checkRelease(host, doc0) {
    const molecule = onlyObject(doc0, "molecule");
    const q = molecule.atoms[1];
    const a = molecule.atoms[0];
    const length = Math.hypot(a.x + 80 - q.x, a.y + 50 - q.y);
    const released = host.document();
    expectOnlyChanged(doc0, released, {
      [molecule.id]: (before, after) => {
        if (before.type !== "molecule" || after.type !== "molecule") throw new Error("Expected a molecule.");
        expect(identityOf(after)).toEqual(identityOf(before));
        after.atoms.forEach((atom, index) => {
          const expected = index === 0 ? { x: q.x + length * Math.cos(Math.PI / 6), y: q.y + length * 0.5 } : before.atoms[index];
          expect(atom.x).toBeCloseTo(expected.x, 3);
          expect(atom.y).toBeCloseTo(expected.y, 3);
        });
      }
    });
    expect(host.status()).toBe("Moved selected molecule part");
  },
  begin(host, options = {}) {
    return beginGesture(host, "part-drag", options, current => {
      const molecule = onlyObject(current.document(), "molecule");
      const start = molecule.atoms[0];
      return { pressTarget: current.objectElement(molecule.id), start, moves: defaultMoves(start) };
    });
  }
};

const resizeMolecule: SessionDriver = {
  id: "resize-molecule",
  family: "handle",
  tool: "tool.select",
  captureOwnerKind: "page",
  previewsInDocument: true,
  writesOnRelease: true,
  undoStatus: "Undid Resize molecule",
  redoStatus: "Redid Resize molecule",
  cancelCapture: "explicit",
  holdsUndo: true,
  document: () => benzeneDocument({ x: 200, y: 260 }),
  checkRelease(host, doc0) {
    const molecule = onlyObject(doc0, "molecule");
    const center = moleculeCenter(molecule);
    const released = host.document();
    expectOnlyChanged(doc0, released, {
      [molecule.id]: (before, after) => {
        expectMoleculeMoved(before, after, point => ({
          x: center.x + 1.75 * (point.x - center.x),
          y: center.y + 1.75 * (point.y - center.y)
        }));
        if (after.type !== "molecule") throw new Error("Expected a molecule.");
        expect(after.transform?.scaleX).toBeCloseTo(1.75, 6);
        expect(after.transform?.scaleY).toBeCloseTo(1.75, 6);
      }
    });
    expect(released.selection).toEqual(doc0.selection);
    expect(host.status()).toBe("Resized selected molecule");
  },
  begin(host, options = {}) {
    return beginGesture(host, "resize-molecule", options, current => {
      const center = moleculeCenter(onlyObject(current.document(), "molecule"));
      return {
        pressTarget: requireElement(current, '[data-object-resize-corner="bottom-right"]'),
        start: offset(center, 40, 40),
        moves: [offset(center, 55, 55), offset(center, 70, 70)]
      };
    });
  }
};

function graphicHandleDriver(kind: "rotate" | "resize" | "tilt" | "corner" | "path"): SessionDriver {
  const id = kind === "corner" ? "corner-radius" : kind === "path" ? "path-edit" : `${kind}-graphic`;
  const selector = kind === "rotate" ? '[data-selection-rotate-handle="true"]' :
    kind === "resize" ? '[data-object-resize-corner="bottom-right"]' :
    kind === "tilt" ? '[data-selection-tilt3d-handle="true"]' :
    kind === "corner" ? '[data-graphic-corner-radius-handle="true"]' : '[data-graphic-path-handle="middle"]';
  return {
    id, family: "handle", tool: "tool.select", captureOwnerKind: "page",
    previewsInDocument: kind !== "rotate",
    ...(kind === "rotate" ? { previewSelector: '[data-art-transform-preview="true"]' } : {}),
    writesOnRelease: true,
    undoStatus: kind === "resize" ? "Undid Resize object" : WRITE_UNDO_STATUS,
    redoStatus: kind === "resize" ? "Redid Resize object" : WRITE_REDO_STATUS,
    cancelCapture: "explicit", holdsUndo: true,
    document: () => insertNativeArtGraphicObject(sessionDocument(), { x: 220, y: 180 },
      kind === "corner" ? "tool.art.roundedRectShadow" : kind === "path" ? "tool.art.line" : "tool.art.rect"),
    async prepare(host) {
      if (kind === "rotate" || kind === "tilt") await host.key("Shift", { code: "ShiftLeft", shiftKey: true });
    },
    checkRelease(host, doc0, gesture) {
      const before = onlyObject(doc0, "graphic");
      const after = onlyObject(host.document(), "graphic");
      expect(after.id).toBe(before.id);
      expect(host.document().selection).toEqual(doc0.selection);
      if (kind === "rotate") expect(after.rotation).toBeCloseTo(90, 6);
      if (kind === "resize") {
        expect(after.x).toBeCloseTo(101.6428, 3);
        expect(after.y).toBeCloseTo(114.246, 3);
        expect(after.width).toBeCloseTo(236.7144, 3);
        expect(after.height).toBeCloseTo(131.508, 3);
      }
      if (kind === "tilt") {
        expect(after.style.tiltXDegrees).toBe(-50);
        expect(after.style.tiltYDegrees).toBe(80);
      }
      if (kind === "corner") expect(after.data.cornerRadiusPx).toBe(20);
      if (kind === "path") {
        expect(after.data.artPathKind).toBe("quadratic");
        expect(after.data.pathControlPoint).toEqual(offset(gesture.start, 80, 50));
        const points = graphicPathEditPoints(before);
        expect(points).toBeDefined();
        expect(after.data.lineStart).toEqual(points?.start);
        expect(after.data.lineEnd).toEqual(points?.end);
      }
      expect(host.status()).toBe(kind === "rotate" ? "Rotated selected art object" :
        kind === "resize" ? "Resized selected art object" : kind === "tilt" ? "3D rotate applied" :
        kind === "corner" ? "Adjusted corner radius" : "Bent selected line into a curve");
    },
    begin(host, options = {}) {
      return beginGesture(host, id, options, current => {
        const graphic = onlyObject(current.document(), "graphic");
        let start = { x: graphic.x + graphic.width, y: graphic.y + graphic.height };
        if (kind === "path") {
          const result = window.__CHEMDRAFT_AGENT__!.debugArtObject(graphic.id);
          if (!result.ok || !result.projectedEditPoints?.middle) throw new Error("Expected projected middle point.");
          start = result.projectedEditPoints.middle;
        }
        const center = rectangleCenter(graphic);
        return { pressTarget: requireElement(current, selector), start,
          moves: kind === "rotate" ? [offset(center, 8, 28), offset(center, -20, 36)] : defaultMoves(start) };
      });
    }
  };
}

const bondDraw: SessionDriver = {
  id: "bond-draw", family: "draw", tool: "tool.bond", captureOwnerKind: "object",
  previewsInDocument: false, previewSelector: ".native-freeform-bond-preview", writesOnRelease: true,
  undoStatus: "Undid Add Bond", redoStatus: "Redid Add Bond", cancelCapture: "explicit", holdsUndo: true,
  document: () => benzeneDocument({ x: 300, y: 300 }),
  checkRelease(host, doc0) {
    const before = onlyObject(doc0, "molecule");
    const after = onlyObject(host.document(), "molecule");
    expect(after.id).toBe(before.id);
    expect(after.atoms.slice(0, 6)).toEqual(before.atoms);
    expect(after.bonds.slice(0, 6)).toEqual(before.bonds);
    expect(after.atoms).toHaveLength(7);
    expect(after.bonds).toHaveLength(7);
    expect(after.atoms[6]).toMatchObject({ id: "atom_007", element: "C", formalCharge: 0, x: before.atoms[0].x, y: before.atoms[0].y - 40 });
    expect(after.atoms[6].isotope).toBeUndefined();
    expect(after.atoms[6].markRadicals ?? 0).toBe(0);
    expect(after.bonds[6]).toMatchObject({ id: "bond_007", fromAtomId: "atom_001", toAtomId: "atom_007", order: "single" });
    expect(host.status()).toBe("Placed freeform carbon bond; molecule has 7 atoms");
  },
  begin(host, options = {}) {
    return beginGesture(host, "bond-draw", options, current => {
      const molecule = onlyObject(current.document(), "molecule");
      const start = molecule.atoms[0];
      return { pressTarget: current.objectElement(molecule.id), start, moves: [offset(start, 0, -20), offset(start, 0, -40)] };
    });
  }
};

const placementChain: SessionDriver = {
  id: "placement-chain-on-atom", family: "draw", tool: "tool.chain", captureOwnerKind: "object",
  previewsInDocument: true, writesOnRelease: true, undoStatus: "Undid Add Chain", redoStatus: "Redid Add Chain",
  cancelCapture: "explicit", holdsUndo: true,
  document: () => benzeneDocument({ x: 200, y: 260 }),
  checkRelease(host, doc0) {
    const before = onlyObject(doc0, "molecule");
    const after = onlyObject(host.document(), "molecule");
    expect(after.id).toBe(before.id);
    expect(after.atoms.slice(0, 6)).toEqual(before.atoms);
    expect(after.bonds.slice(0, 6)).toEqual(before.bonds);
    expect(after.atoms).toHaveLength(12);
    expect(after.bonds).toHaveLength(12);
    for (let i = 6; i < 12; i += 1) {
      const id = String(i + 1).padStart(3, "0");
      const previous = i === 6 ? "002" : String(i).padStart(3, "0");
      expect(after.atoms[i]).toMatchObject({ id: `atom_${id}`, element: "C", formalCharge: 0 });
      expect(after.atoms[i].isotope).toBeUndefined();
      expect(after.atoms[i].markRadicals ?? 0).toBe(0);
      expect(after.bonds[i]).toMatchObject({ id: `bond_${id}`, fromAtomId: `atom_${previous}`, toAtomId: `atom_${id}`, order: "single" });
    }
    expect(host.status()).toBe("Inserted carbon chain");
  },
  begin(host, options = {}) {
    return beginGesture(host, "placement-chain-on-atom", options, current => {
      const molecule = onlyObject(current.document(), "molecule");
      const start = molecule.atoms.reduce((a, b) => b.x > a.x ? b : a);
      return { pressTarget: current.objectElement(molecule.id), start,
        moves: Array.from({ length: 6 }, (_, i) => offset(start, 20 * (i + 1), 0)) };
    });
  }
};

const placementBond: SessionDriver = {
  id: "placement-bond-on-page", family: "draw", tool: "tool.bond", captureOwnerKind: "page",
  previewsInDocument: true, writesOnRelease: true, undoStatus: "Undid Add Bond", redoStatus: "Redid Add Bond",
  cancelCapture: "explicit", holdsUndo: true,
  document() {
    const doc = insertNativeSingleBondMolecule(sessionDocument(), { x: 300, y: 300 });
    return selectDocumentObjects(doc, doc.pages[0].id, []);
  },
  checkRelease(host, doc0) {
    const original = onlyObject(doc0, "molecule");
    const objects = host.document().pages[0].objects;
    expect(objects).toHaveLength(2);
    expect(objects[0]).toEqual(original);
    const added = objects[1];
    if (added.type !== "molecule") throw new Error("Expected a molecule.");
    expect(host.document().selection.objectIds).toEqual([added.id]);
    expect(added.atoms).toHaveLength(2);
    expect(added.bonds).toHaveLength(1);
    expect(added.atoms[0]).toMatchObject({ id: "atom_001", element: "C", formalCharge: 0, x: 500, y: 400 });
    expect(added.atoms[1]).toMatchObject({ id: "atom_002", element: "C", formalCharge: 0 });
    expect(added.atoms[1].x).toBeCloseTo(500 + 22 * Math.cos(Math.PI / 6), 6);
    expect(added.atoms[1].y).toBeCloseTo(411, 6);
    for (const atom of added.atoms) {
      expect(atom.isotope).toBeUndefined();
      expect(atom.markRadicals ?? 0).toBe(0);
    }
    expect(added.bonds[0]).toMatchObject({ id: "bond_001", fromAtomId: "atom_001", toAtomId: "atom_002", order: "single" });
    expect(host.status()).toBe("Inserted rotated single bond molecule");
  },
  begin(host, options = {}) {
    return beginGesture(host, "placement-bond-on-page", options, current => {
      const start = { x: 500, y: 400 };
      return { pressTarget: current.page(), start, moves: defaultMoves(start) };
    });
  }
};

function artDrawDriver(polyline: boolean): SessionDriver {
  const id = polyline ? "polyline-draw" : "freehand";
  return {
    id, family: "draw", tool: polyline ? "tool.art.polyline" : "tool.art.pencil",
    captureOwnerKind: polyline ? "none" : "page", previewsInDocument: false,
    previewSelector: polyline ? '[data-polyline-art-preview-layer="true"]' : '[data-freehand-art-preview-path][data-active="true"]',
    writesOnRelease: true, undoStatus: WRITE_UNDO_STATUS, redoStatus: WRITE_REDO_STATUS,
    cancelCapture: polyline ? "none" : "explicit", holdsUndo: !polyline, document: sessionDocument,
    checkRelease(host, doc0) {
      const released = host.document();
      expect(released.pages[0].objects).toHaveLength(doc0.pages[0].objects.length + 1);
      const graphic = onlyObject(released, "graphic");
      expect(released.selection.objectIds).toEqual([graphic.id]);
      expect(graphic.data.artPathKind).toBe(polyline ? "polyline" : "freehand");
      if (polyline) {
        expect(graphic.data.pathClosed).toBe(false);
        expect(graphic.data.pathNodes).toEqual([{ point: { x: 160, y: 140 } }, { point: { x: 220, y: 168 } }]);
      } else {
        expect(graphic.data.freehandPoints).toEqual([
          { x: 180, y: 180, pressure: 0.2 }, { x: 214, y: 196, pressure: 0.9 }, { x: 252, y: 178, pressure: 0.45 }
        ]);
      }
      expect(host.status()).toBe(polyline ? "Selection: click object or canvas; drag moves or selects; choose another tool" :
        "Pencil: drag to draw; keep dragging to continue; release ends, Esc cancels");
      expect(host.container.querySelector('[data-active-tool="tool.select"]')).not.toBeNull();
    },
    async begin(host, options = {}) {
      host.separatePresses();
      const active = host.activeTabId();
      const tabId = options.tabId ?? active;
      if (tabId !== active) throw new Error(`Tab ${tabId} is not the active tab (${active})`);
      const pointerId = options.pointerId ?? 1;
      const pressTarget = host.page();
      const start = polyline ? { x: 160, y: 140 } : { x: 180, y: 180 };
      const end = polyline ? { x: 220, y: 168 } : { x: 252, y: 178 };
      await host.pointer(pressTarget, "pointerdown", start, pointerId, polyline ? undefined : { pressure: 0.2 });
      const ownerAtStart = host.captures.owner(pointerId);
      if (polyline) await host.pointerToOwner("pointermove", end, pointerId, { buttons: 0 });
      else {
        await host.pointerToOwner("pointermove", { x: 214, y: 196 }, pointerId, { pressure: 0.9 });
        await host.pointerToOwner("pointermove", end, pointerId, { pressure: 0.45 });
      }
      await host.flushFrames();
      return {
        driverId: id, tabId, pointerId, pressTarget, start, end, ownerAtStart,
        captureOwner: () => host.captures.owner(pointerId),
        async release() {
          if (polyline) {
            await host.pointer(host.page(), "pointerdown", end, pointerId);
            await host.key("Enter");
          } else await host.pointerToOwner("pointerup", end, pointerId, { pressure: 0.45 });
          await host.flushFrames();
        },
        async cancel() {
          await host.pointerToOwner("pointercancel", end, pointerId);
          await host.flushFrames();
        }
      };
    }
  };
}

export const HANDLE_AND_DRAW_SESSION_DRIVERS: readonly SessionDriver[] = Object.freeze([
  partDrag, resizeMolecule,
  graphicHandleDriver("rotate"), graphicHandleDriver("resize"), graphicHandleDriver("tilt"),
  graphicHandleDriver("corner"), graphicHandleDriver("path"), bondDraw, placementChain, placementBond,
  artDrawDriver(false), artDrawDriver(true)
]);

export function sessionDriver(id: string): SessionDriver {
  const driver = PRECEDENT_SESSION_DRIVERS.find(candidate => candidate.id === id)
    ?? HANDLE_AND_DRAW_SESSION_DRIVERS.find(candidate => candidate.id === id);
  if (!driver) throw new Error(`Unknown session driver: ${id}`);
  return driver;
}

// ---------------------------------------------------------------------------------------------
// Contract

export interface SessionContractResult {
  driverId: string;
  platform: SessionPlatform;
  doc0: ChemDraftDocument;
  released: ChemDraftDocument;
  ownerAtStart: string;
  ownerAtRelease: string;
  captureSets: string[];
  explicitReleases: string[];
  implicitDrops: string[];
  preview: string;
  releaseStatus: string;
  undoStatus?: string;
  redoStatus?: string;
}

function describeElement(host: SessionHost, element: Element | undefined): string {
  if (!element) return "none";
  if (element === host.page()) return "page";
  const objectId = element.getAttribute("data-object-id");
  if (objectId) return `object ${objectId}`;
  const attributes = [...element.attributes].filter(attribute => attribute.name.startsWith("data-"))
    .map(attribute => `${attribute.name}="${attribute.value}"`);
  return `${element.tagName.toLowerCase()}${attributes.length > 0 ? `[${attributes.join(" ")}]` : ""}`;
}

function expectOwnerKind(host: SessionHost, driver: SessionDriver, gesture: SessionGesture, owner: Element | undefined, label: string) {
  switch (driver.captureOwnerKind) {
    case "none":
      expect(owner, label).toBeUndefined();
      return;
    case "page":
      expect(owner, label).toBe(host.page());
      return;
    case "object":
      expect(owner, label).toBe(gesture.pressTarget);
      expect(owner?.hasAttribute("data-object-id"), label).toBe(true);
      return;
    case "handle":
      expect(owner, label).toBe(gesture.pressTarget);
      expect(owner?.hasAttribute("data-object-id"), label).toBe(false);
      expect(owner, label).not.toBe(host.page());
      return;
  }
}

/**
 * The contract every driver must pass, on one platform: capture owner and preview while held, the
 * held-drag Undo refusal, the release's drawing, status, unsaved flag and capture, a late lost
 * capture that changes nothing, and the history the release leaves.
 */
export async function runSessionDriverContract(driver: SessionDriver, platform: SessionPlatform): Promise<SessionContractResult> {
  const host = await mountSessionHost({ document: driver.document(), platform, tool: driver.tool });
  try {
    await driver.prepare?.(host);
    const doc0 = host.document();
    const dirty0 = host.dirty();
    const canUndo0 = host.canUndo();
    expect(canUndo0).toBe(false);
    expect(host.canRedo()).toBe(false);
    const stacks0 = await host.historyStacks({ past: 0, future: 0 });
    expect(stacks0).toEqual({ past: [], future: [] });
    host.captures.reset();

    const gesture = await driver.begin(host);
    expect(host.activeTabId()).toBe(gesture.tabId);
    expectOwnerKind(host, driver, gesture, gesture.ownerAtStart, "owner at start");
    expectOwnerKind(host, driver, gesture, gesture.captureOwner(), "owner while held");
    const held = host.document();
    if (driver.previewsInDocument) expect(held).not.toEqual(doc0);
    else expect(held).toEqual(doc0);
    if (driver.previewSelector) expect(host.container.querySelector(driver.previewSelector), driver.previewSelector).not.toBeNull();
    expect(host.canUndo()).toBe(canUndo0);
    expect(host.dirty()).toBe(dirty0);
    const preview = driver.previewsInDocument ? "document" : driver.previewSelector ?? "none";

    const heldOwner = gesture.captureOwner();
    await host.command("edit.undo");
    expect(host.document()).toBe(held);
    expect(gesture.captureOwner()).toBe(heldOwner);
    expect(host.status()).toBe(driver.holdsUndo ? HELD_GESTURE_UNDO_STATUS : "Nothing to undo");

    const ownerBeforeRelease = gesture.captureOwner();
    await gesture.release();
    const released = host.document();
    const releaseStatus = host.status();
    const releaseDirty = host.dirty();
    const releaseCanUndo = host.canUndo();
    const releaseCanRedo = host.canRedo();
    driver.checkRelease(host, doc0, gesture);
    expect(releaseDirty).toBe(driver.writesOnRelease ? true : dirty0);
    expect(releaseCanUndo).toBe(driver.writesOnRelease ? true : canUndo0);
    expect(releaseCanRedo).toBe(false);
    expect(gesture.captureOwner()).toBeUndefined();
    if (driver.previewSelector) expect(host.container.querySelector(driver.previewSelector), driver.previewSelector).toBeNull();

    // A late loss of the released pointer reaches the app and changes nothing.
    const deliveriesBefore = host.lostCaptureDeliveries().length;
    const former = ownerBeforeRelease ?? host.page();
    await host.loseCapture(gesture.pointerId, former);
    if (!former.isConnected) await host.loseCapture(gesture.pointerId, host.page());
    const lateTarget = former.isConnected ? former : host.page();
    expect(host.lostCaptureDeliveries().slice(deliveriesBefore), "the app's window capture listener received the late loss")
      .toContainEqual({ pointerId: gesture.pointerId, target: lateTarget, connected: true });
    expect(host.document()).toBe(released);
    expect(host.status()).toBe(releaseStatus);
    expect(host.dirty()).toBe(releaseDirty);
    expect(host.canUndo()).toBe(releaseCanUndo);
    expect(host.canRedo()).toBe(releaseCanRedo);

    const result: SessionContractResult = {
      driverId: driver.id,
      platform,
      doc0,
      released,
      ownerAtStart: describeElement(host, gesture.ownerAtStart),
      ownerAtRelease: describeElement(host, ownerBeforeRelease),
      captureSets: host.captures.sets.map(record => `${describeElement(host, record.element)} #${record.pointerId}`),
      explicitReleases: host.captures.releases.map(record => `${describeElement(host, record.element)} #${record.pointerId}`),
      implicitDrops: host.captures.implicitDrops.map(drop => `${describeElement(host, drop.element)} #${drop.pointerId} ${drop.cause}`),
      preview,
      releaseStatus
    };

    if (driver.writesOnRelease) {
      const entries = driver.undoEntriesOnRelease ?? 1;
      const stacks = await host.historyStacks({ past: stacks0.past.length + entries, future: 0 });
      expect(entries).toBe(1);
      expect(stacks).toEqual({ past: [doc0, ...stacks0.past], future: [] });
      await host.command("edit.undo");
      expect(host.document()).toEqual(doc0);
      expect(host.status()).toBe(driver.undoStatus);
      result.undoStatus = host.status();
      await host.command("edit.redo");
      expect(host.document()).toEqual(released);
      expect(host.status()).toBe(driver.redoStatus);
      result.redoStatus = host.status();
    } else {
      expect(await host.historyStacks({ past: stacks0.past.length, future: stacks0.future.length })).toEqual(stacks0);
    }
    expect(host.captures.foreignReleases).toEqual([]);
    return result;
  } finally {
    await host.dispose();
  }
}
