// @vitest-environment jsdom
// The (!) of a tilted molecule in the real window, with the real readers: OpenChemLib on this thread and RDKit in its worker.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildModel3dRecord, readModel3d, withModel3d, type ChemDraftDocument, type Model3dBond, type Model3dShow, type MoleculeObject } from "@chemdraft/chem-core";
import { isTilted, moleculeSmiles } from "@chemdraft/document-workflow-core";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { MainWindow } from "./MainWindow";
import { atomProblemCommandId, SHOW_FLAT_DRAWING_LABEL, showFlatDrawingCommandId } from "./atomProblemCommands";
import { getAssistantHistoryPort } from "./assistant/historyPort";
import { loadCommitStereoEngine } from "./commitChemistryGuard";
import { inspectStructureOffThread } from "./depiction2d/identityClient";
import { dialogEnvelope, type DialogMessage, type DialogSnapshot } from "./dialogs/dialogProtocol";
import type { DialogDelivery } from "./dialogs/dialogTransport";
import {
  CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, createSelectionClipboardPayload, normalizeCommittedDocument, openNativeDocument, scaleDocumentObjectsAroundPoint,
  serializeSelectionClipboardPayload
} from "./documentWorkflow";
import { createDocumentFileSave } from "./documentFileFormats";
import { deferred } from "./testSupport/deferred";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { cdxmlPage, drawing, DRAWINGS, moleculeOf, moleculesOf, opened, tiltedTo, wedgeOnChain } from "./testSupport/tiltDrawings";
import { commitUserEditForTests } from "./testing/userEditCommit";
import { DOM_COMMAND_EVENT } from "./window-manager";

const native = vi.hoisted(() => ({ receive: undefined as ((delivery: DialogDelivery) => void) | undefined, open: vi.fn(), publish: vi.fn(), close: vi.fn(),
  desktop: true }));
vi.mock("./dialogs/dialogTransport", () => ({ nativeDialogTransport: {
  subscribe: async (receive: typeof native.receive) => { native.receive = receive; return () => { native.receive = undefined; }; },
  open: native.open, publish: native.publish, close: native.close
} }));
vi.mock("./window-manager", async (original) => ({ ...await original<typeof import("./window-manager")>(), isDesktopRuntime: () => native.desktop,
  listToolsetWindowStates: async () => [] }));
vi.mock("@scena/react-ruler", () => ({ default: () => createElement("canvas") }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("./depiction2d/identityClient", async (original) => {
  const actual = await original<typeof import("./depiction2d/identityClient")>();
  return { inspectStructureOffThread: vi.fn(actual.inspectStructureOffThread) };
});
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

const SHOWS_R = "Tilted: the picture now shows R here. The molecule is S.";
const TILTED = "3D rotate applied";
let container: HTMLDivElement, root: Root, snapshot: DialogSnapshot;
const inspect = vi.mocked(inspectStructureOffThread);
const realInspect = inspect.getMockImplementation()!;

beforeAll(async () => { expect(await loadCommitStereoEngine()).toBeDefined(); });
beforeEach(() => {
  inspect.mockReset().mockImplementation(realInspect);
  native.desktop = true;
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  // jsdom has no pointer capture.
  Object.assign(Element.prototype, { setPointerCapture: () => {}, releasePointerCapture: () => {}, hasPointerCapture: () => false });
  vi.spyOn(window, "focus").mockImplementation(() => {});
  native.open.mockReset().mockImplementation(async (sent: DialogSnapshot) => { snapshot = sent; return { hostId: "opaque", windowLabel: "dialog-main-atomProblem-1" }; });
  native.publish.mockReset().mockImplementation(async (_id: string, sent: DialogMessage) => { if (sent.type === "snapshot") snapshot = sent; });
  native.close.mockReset().mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  for (const name of ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"]) Reflect.deleteProperty(Element.prototype, name);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const current = (): ChemDraftDocument => getAssistantHistoryPort().read("initial")!;
const molecule = (): MoleculeObject => moleculeOf(current());
const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
const badges = () => [...container.querySelectorAll<SVGGElement>("[data-tilt-mark]")];
const command = (commandId: string) => act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
const sleep = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const eventually = (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check(); }, { timeout: 15_000, interval: 25 });
/** RDKit is asked about one drawing after another: it is done when the answers so far have brought no further question. */
async function rdkitDone() {
  for (let asked = -1; asked < inspect.mock.results.length;) {
    asked = inspect.mock.results.length;
    await act(async () => {
      await Promise.allSettled(inspect.mock.results.map(({ value }) => value));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}
const selected = (document: ChemDraftDocument, ...ids: string[]): ChemDraftDocument =>
  ({ ...document, selection: { ...document.selection, pageId: document.pages[0]!.id, objectIds: ids.length ? ids : [moleculeOf(document).id] } });

async function mount(initialDocument: ChemDraftDocument) {
  await act(async () => root.render(createElement(MainWindow, { initialDocument, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
    initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true })));
}
function pointer(target: Element, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y });
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: "mouse" } });
  return act(async () => { target.dispatchEvent(event); });
}
/** Open the X/Y box of the selection and type Y (and X). */
async function type(y?: string, x?: string) {
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true, bubbles: true })); });
  await act(async () => { container.querySelector("[data-selection-tilt3d-handle]")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })); });
  for (const [axis, value] of [["X", x], ["Y", y]] as const) if (value !== undefined) {
    const field = container.querySelector<HTMLInputElement>(`input[aria-label="${axis} rotation degrees"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
}
async function keep() {
  await act(async () => { container.querySelector<HTMLInputElement>('input[aria-label="Y rotation degrees"]')!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true })); });
}
async function deliver(type: "ready" | "action", data: object) {
  await act(async () => { native.receive!({ senderWindowId: "dialog-main-atomProblem-1", windowLabel: "dialog-main-atomProblem-1",
    message: { ...dialogEnvelope(snapshot), requestId: crypto.randomUUID(), type, data } as DialogMessage }); });
}
const marked = (count: number) => eventually(() => expect(badges()).toHaveLength(count));
const wedgeTilted = () => normalizeCommittedDocument(tiltedTo(drawing("wedge"), 0, 120));

describe("the (!) after a tilt", () => {
  it("appears after the typed tilt, not while the box is open; goes with undo and a tilt back; comes with redo", async () => {
    await mount(selected(drawing("wedge")));
    await type("120");
    await sleep(500);
    expect(badges()).toHaveLength(0);
    expect(inspect).not.toHaveBeenCalled();
    await keep();
    await marked(1);
    await eventually(() => expect(status()).toBe("Rotation applied. The picture now reads differently at 1 place; click a (!)."));
    const [badge] = badges();
    expect(badge!.dataset.invalidAtomId).toBe(molecule().atoms[0]!.id);
    expect(badge!.querySelector("title")!.textContent).toBe(SHOWS_R);
    expect(badge!.getAttribute("aria-label")).toBe(`Atom problem: ${SHOWS_R}`);
    expect(badge!.getAttribute("role")).toBe("button");
    expect(badge!.getAttribute("tabindex")).toBe("0");
    await command("edit.undo");
    expect(badges()).toHaveLength(0);
    await command("edit.redo");
    // Known since the tilt: no wait after redo.
    expect(badges()).toHaveLength(1);
    // RDKit may still be at the earlier tilt. After this, the calls counted are those for the next one.
    await rdkitDone();
    inspect.mockClear();
    await type("30");
    await keep();
    // The status says "Rotation applied" before the readers start: wait for their reading to be over first.
    await eventually(() => expect(inspect).toHaveBeenCalled());
    await rdkitDone();
    await eventually(() => expect(status()).toBe("Rotation applied"));
    expect(isTilted(molecule())).toBe(true);
    expect(badges()).toHaveLength(0);
  }, 40_000);

  it("a drag of the tilt handle shows nothing until the release", async () => {
    await mount(selected(drawing("wedge")));
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) {
      element.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) });
    }
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true, bubbles: true })); });
    const handle = container.querySelector("[data-selection-tilt3d-handle]")!, page = container.querySelector(".page")!;
    await pointer(handle, "pointerdown", 100, 100);
    for (const x of [130, 160, 190, 220]) await pointer(page, "pointermove", x, 100);
    await sleep(600);
    expect(isTilted(molecule())).toBe(true);
    expect(badges()).toHaveLength(0);
    expect(inspect).not.toHaveBeenCalled();
    await pointer(page, "pointerup", 220, 100);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true })); });
    expect(status()).toBe(TILTED);
    await eventually(() => expect(status()).toBe("3D rotate applied. The picture now reads differently at 1 place; click a (!)."));
    expect(badges()).toHaveLength(1);
    await eventually(() => expect(inspect).toHaveBeenCalled());
  }, 40_000);

  it("stands beside the double bond for E/Z", async () => {
    await mount(selected(normalizeCommittedDocument(tiltedTo(drawing("E-but-2-ene"), 90, 0))));
    await marked(1);
    expect(badges()[0]!.dataset.tiltedBondId).toBe(molecule().bonds.find(({ order }) => order === "double")!.id);
    expect(badges()[0]!.getAttribute("aria-label")).toMatch(/^Double bond problem: Tilted: /);
  }, 40_000);

  it("two molecules, one tilted: only that one is marked", async () => {
    const other = DRAWINGS.hash.replace(/p="([\d.]+) /g, (_match, x: string) => `p="${Number(x) + 150} `);
    const start = opened(cdxmlPage(DRAWINGS.wedge, other)), [first, second] = moleculesOf(start);
    await mount(selected(normalizeCommittedDocument(tiltedTo(start, 0, 120)), first!.id));
    await marked(1);
    expect(badges()[0]!.closest("[data-object-chrome], [data-object-controls], [data-object-id]")!.outerHTML).toContain(first!.id);
    expect(isTilted(moleculesOf(current()).find(({ id }) => id === second!.id)!)).toBe(false);
  }, 40_000);

  it("hides while the molecule is shown as its model alone, and comes back with 2D", async () => {
    const start = wedgeTilted(), tilted = moleculeOf(start), ids = tilted.atoms.map(({ id }) => id);
    const model = buildModel3dRecord({ molecule: tilted, atoms: tilted.atoms.map(({ id, element }) => ({ id, element })),
      bonds: tilted.bonds.map(bond => [ids.indexOf(bond.fromAtomId), ids.indexOf(bond.toAtomId), bond.order] as Model3dBond),
      coords3d: ids.flatMap((_id, index) => [index * 1.4, (index % 2) * 1.1, (index % 3) * 0.7]),
      view: { rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 18, offset: { x: 0, y: 0 } }, show: "2d", updatedAt: "2026-12-26T00:00:00.000Z" });
    // The record's show, as the 3D Workshop stores it.
    const shown = (show: Model3dShow) => selected({ ...start, pages: start.pages.map((page) => ({ ...page,
      objects: page.objects.map((object) => object.id === tilted.id ? withModel3d(tilted, { ...model, show }) : object) })) });
    await mount(shown("2d"));
    await marked(1);
    await act(async () => { commitUserEditForTests(shown("3d"), "3D"); });
    expect(readModel3d(molecule())).toMatchObject({ status: "current", model: { show: "3d" } });
    await sleep(300);
    expect(badges()).toHaveLength(0);
    await act(async () => { commitUserEditForTests(shown("2d"), "2D"); });
    await marked(1);
  }, 40_000);

  it("survives duplicate, copy and paste, resize, and save and reopen", async () => {
    await mount(selected(wedgeTilted()));
    await marked(1);
    await command("layout.duplicate");
    await marked(2);
    await command("edit.undo");
    await marked(1);
    const payload = serializeSelectionClipboardPayload(createSelectionClipboardPayload(selected(current()))!);
    await act(async () => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { types: [CHEMDRAFT_SELECTION_CLIPBOARD_TYPE], items: [], files: [],
        getData: (type: string) => type === CHEMDRAFT_SELECTION_CLIPBOARD_TYPE ? payload : "" } });
      document.body.dispatchEvent(event);
    });
    await marked(2);
    await act(async () => { commitUserEditForTests(scaleDocumentObjectsAroundPoint(current(), moleculesOf(current()).map(({ id }) => id), { x: 200, y: 200 }, 1.5, 1.5), "Resize"); });
    await marked(2);
    const saved = createDocumentFileSave(current(), "a.chemdraft");
    const reopened = openNativeDocument("contents" in saved ? saved.contents : saved.bytes).document!;
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(reopened);
    await marked(2);
  }, 60_000);
});

describe("the badge", () => {
  it("a real press on it opens the window and starts no gesture; the button shows the flat drawing as one undo step", async () => {
    const start = selected(wedgeTilted());
    await mount(start);
    await marked(1);
    await eventually(() => expect(inspect.mock.calls.length).toBeGreaterThanOrEqual(6));
    await sleep(300);
    const before = current(), id = molecule().id, atomId = molecule().atoms[0]!.id;
    await pointer(badges()[0]!, "pointerdown", 100, 100);
    await pointer(badges()[0]!, "pointerup", 100, 100);
    await act(async () => { badges()[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })); });
    expect(current()).toBe(before);
    expect(native.open).toHaveBeenCalledOnce();
    if (snapshot.dialogKind !== "atomProblem") throw new Error("Expected the atom problem window");
    expect(snapshot.data.explanation).toBe(SHOWS_R);
    expect(snapshot.data.fixes).toEqual([{ action: "restore", label: SHOW_FLAT_DRAWING_LABEL }]);
    expect(badges()[0]!.dataset.commandId).toBe(atomProblemCommandId({ objectId: id, atomId }));
    await deliver("ready", {});
    await deliver("action", { action: "restore", targetVersion: snapshot.data.targetVersion });
    expect(isTilted(molecule())).toBe(false);
    expect(current().selection.objectIds).toEqual([id]);
    expect(badges()).toHaveLength(0);
    expect(status()).toBe("The flat drawing from before the tilt is shown again");
    expect(native.close).toHaveBeenCalledOnce();
    await command("edit.undo");
    expect(status()).toBe(`Undid ${SHOW_FLAT_DRAWING_LABEL}`);
    expect(molecule().atoms).toEqual(moleculeOf(start).atoms);
    expect(badges()).toHaveLength(1);
    expect(container.querySelector("main")!.dataset.canUndo).toBe("false");
  }, 40_000);

  it.each(["Enter", " "])("%j on the focused badge opens the window; the flat drawing has its own command", async (key) => {
    await mount(selected(wedgeTilted()));
    await marked(1);
    await act(async () => { badges()[0]!.focus(); badges()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
    expect(native.open).toHaveBeenCalledOnce();
    await command(showFlatDrawingCommandId(molecule().id));
    expect(isTilted(molecule())).toBe(false);
  }, 40_000);
});

describe("the badge under other controls", () => {
  it("does not take a press on the open X/Y box above it", async () => {
    await mount(selected(wedgeTilted()));
    await marked(1);
    await type();
    const field = container.querySelector<HTMLInputElement>('input[aria-label="Y rotation degrees"]')!;
    // jsdom has no layout: the badge is where the field is.
    vi.spyOn(badges()[0]!, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 } as DOMRect);
    await pointer(field, "pointerdown", 100, 100);
    await pointer(field, "pointerup", 100, 100);
    await act(async () => { field.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 })); });
    expect(native.open).not.toHaveBeenCalled();
  }, 40_000);
});

describe("the open window", () => {
  const openAt = async () => {
    await act(async () => { badges()[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })); });
    await deliver("ready", {});
  };
  const shown = () => {
    if (snapshot.dialogKind !== "atomProblem") throw new Error("Expected the atom problem window");
    return snapshot.data;
  };

  it("closes after Ignore at an atom that has a valence problem and a tilt mark", async () => {
    // Three stated hydrogens at the wedged center: one bond too many, beside what the tilt does there.
    const start = drawing("wedge"), { id, atoms } = moleculeOf(start);
    const crowded = normalizeCommittedDocument({ ...start, pages: start.pages.map((page) => ({ ...page, objects: page.objects.map((object) =>
      object.id === id ? { ...object, atoms: atoms.map((atom, index) => index === 0 ? { ...atom, hydrogenCount: 3 } : atom) } as MoleculeObject : object) })) });
    await mount(selected(normalizeCommittedDocument(tiltedTo(crowded, 0, 120))));
    const center = molecule().atoms[0]!.id;
    await eventually(() => expect(badges().some((badge) => badge.dataset.invalidAtomId === center)).toBe(true));
    await sleep(500);
    await command(atomProblemCommandId({ objectId: id, atomId: center }));
    await deliver("ready", {});
    expect(shown().fixes.map(({ action }) => action)).toEqual(expect.arrayContaining(["restore", "ignore"]));
    await deliver("action", { action: "ignore", targetVersion: shown().targetVersion });
    await eventually(() => expect(native.close).toHaveBeenCalledOnce());
    await sleep(500);
    expect(native.close).toHaveBeenCalledOnce();
  }, 40_000);

  it("follows a further tilt, and closes when the picture reads right again", async () => {
    await mount(selected(wedgeTilted()));
    await marked(1);
    await eventually(() => expect(inspect.mock.calls.length).toBeGreaterThanOrEqual(6));
    await sleep(300);
    await openAt();
    const { targetVersion } = shown();
    await type("150");
    await keep();
    expect(native.close).not.toHaveBeenCalled();
    await eventually(() => expect(shown().targetVersion).toBeGreaterThan(targetVersion));
    expect(shown().explanation).toBe(SHOWS_R);
    await type("20");
    await keep();
    await eventually(() => expect(native.close).toHaveBeenCalledOnce());
    expect(badges()).toHaveLength(0);
  }, 40_000);

  it("shows the flat drawing in the tab it was opened from", async () => {
    await mount(selected(wedgeTilted()));
    await marked(1);
    await eventually(() => expect(inspect.mock.calls.length).toBeGreaterThanOrEqual(6));
    await sleep(300);
    const id = molecule().id;
    await openAt();
    await command("document.new");
    await deliver("action", { action: "restore", targetVersion: shown().targetVersion });
    await command("document.activateTab.initial");
    expect(isTilted(molecule())).toBe(false);
    expect(current().selection.objectIds).toEqual([id]);
    await command("edit.undo");
    expect(isTilted(molecule())).toBe(true);
    await marked(1);
  }, 40_000);
});

describe("the readers", () => {
  it("a molecule without stereochemistry asks nobody, and a flat one neither", async () => {
    await mount(selected(drawing("no stereo")));
    await type("90");
    await keep();
    // A deliberate wait that nothing happens: the readers would start TILT_MARKS_DELAY_MS after the tilt.
    await sleep(700);
    expect(status()).toBe("Rotation applied");
    expect(isTilted(molecule())).toBe(true);
    expect(badges()).toHaveLength(0);
    expect(inspect).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(drawing("wedge"));
    await sleep(500);
    expect(inspect).not.toHaveBeenCalled();
  }, 40_000);

  it("the first reader's marks do not wait for RDKit; a late answer for an older drawing is thrown away", async () => {
    const answer = deferred<void>();
    inspect.mockImplementation(async (...args) => { await answer.promise; return realInspect(...args); });
    await mount(selected(drawing("wedge")));
    await type("120");
    await keep();
    await marked(1);
    expect(status()).toBe("Rotation applied. The picture now reads differently at 1 place; click a (!).");
    await type("20");
    await keep();
    await eventually(() => expect(status()).toBe("Rotation applied. Checking how the picture reads…"));
    expect(badges()).toHaveLength(0);
    answer.resolve();
    await eventually(() => expect(status()).toBe("Rotation applied"));
    expect(badges()).toHaveLength(0);
  }, 40_000);

  it("500 atoms: the tilt is committed and its first marks shown while RDKit never answers", async () => {
    let everyInspectSawCommittedTilt = true;
    inspect.mockImplementation(() => {
      everyInspectSawCommittedTilt &&= isTilted(molecule()) && container.querySelector("main")!.dataset.canUndo === "true";
      return new Promise(() => {});
    });
    await mount(selected(wedgeOnChain()));
    await type("120");
    await keep();
    expect(isTilted(molecule())).toBe(true);
    expect(status()).toMatch(/^Rotation applied(?:\. The picture now reads differently at 1 place; click a \(!\)\.)?$/);
    expect(container.querySelector("main")!.dataset.canUndo).toBe("true");
    await marked(1);
    // RDKit may start before this await on a slow host; whenever it starts, the commit and Undo are already visible.
    expect(everyInspectSawCommittedTilt).toBe(true);
  }, 40_000);

  it("RDKit fails: the first reader's marks stay, and the status line says at every tilt that one reader was used", async () => {
    inspect.mockRejectedValue(new Error("no worker"));
    await mount(selected(drawing("wedge")));
    const said = "Rotation applied. The picture now reads differently at 1 place; click a (!). Only one of two readers checked how the picture reads.";
    await type("120");
    await keep();
    await eventually(() => expect(status()).toBe(said));
    expect(badges()).toHaveLength(1);
    await type("130");
    await keep();
    await eventually(() => expect(status()).toBe(said));
    await sleep(500);
    expect(status()).toBe(said);
  }, 40_000);

  // RDKit answers for no molecule with a valence problem anywhere, so this one has one reader at each of its tilts.
  it("a molecule RDKit cannot read says so at every tilt of it", async () => {
    const start = drawing("wedge"), { id, atoms } = moleculeOf(start);
    await mount(selected(normalizeCommittedDocument({ ...start, pages: start.pages.map((page) => ({ ...page, objects: page.objects.map((object) =>
      object.id === id ? { ...object, atoms: atoms.map((atom, index) => index === 1 ? { ...atom, formalCharge: -1 } : atom) } as MoleculeObject : object) })) })));
    for (const angle of ["89.6", "89.8"]) {
      await type(angle, "0");
      await keep();
      await eventually(() => expect(status()).toMatch(/Only one of two readers checked how the picture reads\.$/));
      await command("edit.deselectAll");
      await command("edit.selectAll");
    }
  }, 40_000);

  it("a preview cancelled while RDKit is reading is no failed reading: the molecule is read again", async () => {
    const answer = deferred<void>();
    inspect.mockImplementation(async (...args) => { await answer.promise; return realInspect(...args); });
    await mount(selected(drawing("wedge")));
    await type("89.6", "0");
    await keep();
    await eventually(() => expect(inspect).toHaveBeenCalled());
    // Type again while the worker is still answering, let it answer into the preview, then Escape.
    await type("60");
    answer.resolve();
    await sleep(500);
    await act(async () => { container.querySelector('input[aria-label="Y rotation degrees"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true })); });
    await marked(1);
    expect(status()).not.toContain("one of two");
  }, 40_000);
});

describe("the status line", () => {
  const edited = (change: (molecule: MoleculeObject) => MoleculeObject) => act(async () => {
    const document = current();
    expect(commitUserEditForTests({ ...document, pages: document.pages.map((page) => ({ ...page,
      objects: page.objects.map((object) => object.type === "molecule" ? change(object) : object) })) }, "Edit")).toBe(true);
  });

  it("an edit of the chemistry keeps the drawing and its (!), in one undo step", async () => {
    const start = wedgeTilted(), meaning = (object: MoleculeObject) => moleculeSmiles(object, 0, [], computeStructureIdentifiers);
    await mount(selected(start));
    await marked(1);
    const meant = await meaning(molecule());
    await edited((object) => ({ ...object, atoms: object.atoms.map((atom) => atom.element === "Cl" ? { ...atom, element: "Br" } : atom) }));
    const after = molecule();
    expect(isTilted(after)).toBe(true);
    expect(await meaning(after)).toBe(meant.replace("Cl", "Br"));
    await marked(1);
    expect(badges()[0]!.querySelector("title")!.textContent).toBe(SHOWS_R);
    await command("edit.undo");
    expect(molecule()).toEqual(moleculeOf(start));
    expect(await meaning(molecule())).toBe(meant);
    await command("edit.redo");
    expect(molecule()).toEqual(after);
  }, 40_000);

  it("Save says once that other programs may read the picture differently, and changes nothing", async () => {
    native.desktop = false;
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:saved", revokeObjectURL: () => {} }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await mount(selected(wedgeTilted()));
    await marked(1);
    await command("document.save");
    await eventually(() => expect(status()).toMatch(/^Saved .*\. Other programs may read R\/S or E\/Z differently at 1 place; click a \(!\)\.$/));
    await command("edit.undo");
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount(drawing("wedge"));
    await command("document.save");
    await eventually(() => expect(status()).toMatch(/^Saved [^ ]*$/));
  }, 40_000);
});
