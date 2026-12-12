// @vitest-environment jsdom
// F-save-during-preview, round 3: one preview registry, one flush base, one dirty rule. A MATRIX of every preview
// source against every reader that persists or copies the document. For each cell: what is written or copied is
// the document from before the EARLIEST active preview (the flush base), never a preview; and the unsaved flag is
// exactly "the flush base differs from the file". A press that previews nothing registers
// nothing, and a second pointer's press is refused while a held gesture previews (one gesture at a time). A second
// matrix ends each source three ways (release, Escape, back to its start then release) after a
// Save by key during the hold, on two platforms, and checks the flag. A third copies the selection by Cmd/Ctrl+C
// during the typed and hover previews, on two platforms. Real gestures, keys and commands.
import { readFileSync } from "node:fs";
import { act } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyPatches, deserializeDocument, type ChemDraftDocument, type MoleculeObject, type TableObject } from "@chemdraft/chem-core";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import { planTableLayout } from "@chemdraft/layout-engine";
import { ensureOclResources } from "@chemdraft/ocl-adapter";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { assistantDocumentContentUnchanged } from "./assistant/historyPort";
import { writeClipboardItems, writeClipboardText, writeClipboardTextItems } from "./clipboard";
import { activateDocumentTabCommandId, drawnStructureSettingsTemplateExportCommandId, moleculeStructureBondColorCommandId,
  objectCustomColorCommandId, selectionNudgeCommandId } from "./commands";
import { createDocumentFileSave } from "./documentFileFormats";
import { createDocumentSessionSource, DOCUMENT_SESSION_SAVE_DEBOUNCE_MS, type DocumentSessionEnvelope } from "./documentSession";
import { CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, copyAsScopedDocument, createNativeSingleBondMolecule, createPhase4Document,
  createSelectionClipboardPayload, exportPhase4Svg, selectDocumentObjects, serializeSelectionClipboardPayload } from "./documentWorkflow";
import { setNativePromptProvider } from "./nativePrompt";
import { RUNTIME_BUILD_STATUS_FILE } from "./runtimeBuildStatus";
import { selectionClipboardImageItems } from "./selectionClipboard";
import { copyAsMolfileForExport } from "./structureListExport";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";
import { sessionDriver, type SessionGesture, type SessionHost, type SessionPlatform } from "./testSupport/sessionDrivers";
import { keyWitnessed, withSessionHost } from "./testSupport/sessionAssertions";
import { PALETTE_COMMAND_CANCEL_EVENT, PALETTE_COMMAND_COMMIT_EVENT, PALETTE_COMMAND_PREVIEW_EVENT,
  type QuitFlushPhase } from "./window-manager";

const SAVE_PATH = "/tmp/matrix.chemdraft";
const SAVED = "Saved matrix.chemdraft";
const QUIT_PROMPT = "Save changes before quitting?";
const HELD_REFUSAL = "Finish or cancel the current drag first";

const native = vi.hoisted(() => ({
  saveSession: vi.fn<(value: DocumentSessionEnvelope, options?: { strict?: boolean }) => Promise<void>>(),
  writeFile: vi.fn<(path: string, contents: string) => Promise<void>>(),
  quitFlush: undefined as undefined | ((phase: QuitFlushPhase, requestId: number) => Promise<void>),
  promptQuit: undefined as undefined | ((id: number) => Promise<void>),
  quit: vi.fn()
}));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
vi.mock("./clipboard", async original => ({
  ...await original<typeof import("./clipboard")>(),
  writeClipboardText: vi.fn(async () => true),
  writeClipboardTextItems: vi.fn(async () => true),
  writeClipboardItems: vi.fn()
}));
// The selection copy's image step rasterizes natively; stand in with the JSON item and a token PNG.
vi.mock("./selectionClipboard", () => ({ selectionClipboardImageItems: vi.fn() }));
vi.mock("./window-manager", async original => ({
  ...await original<typeof import("./window-manager")>(),
  isDesktopRuntime: () => true,
  loadDocumentSession: async () => undefined,
  saveDocumentSession: native.saveSession,
  loadToolsetLayoutState: async () => undefined,
  listToolsetWindowStates: async () => [],
  setToolbarsMenu: async () => {},
  listenForQuitFlushRequest: async (handler: NonNullable<typeof native.quitFlush>) => {
    native.quitFlush = handler; return () => { native.quitFlush = undefined; };
  },
  listenForQuitPromptRequest: async (handler: (id: number) => Promise<void>) => {
    native.promptQuit = handler; return () => { native.promptQuit = undefined; };
  },
  listenForQuitSettings: async () => () => {},
  setQuitPromptEnabled: async () => {},
  prepareQuitPrompt: async () => true,
  resumeQuitAfterPrompt: async () => true,
  reportQuitPromptShowing: async () => true,
  cancelQuit: async () => "cancelled",
  confirmQuitAfterFlush: native.quit,
  confirmPromptedQuit: native.quit
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: async () => SAVE_PATH }));
vi.mock("@tauri-apps/plugin-fs", async original => ({
  ...await original<typeof import("@tauri-apps/plugin-fs")>(), writeTextFile: native.writeFile
}));

beforeAll(async () => {
  await ensureOclResources();
  installDomRdkitLoader();
  installDomRdkitLoader(setRdkitModuleLoader);
  await ensureRdkit();
});
afterAll(() => resetRdkitForTesting());

// ── Reading what was written ───────────────────────────────────────────────────────────────────────

function reopenPages(contents: string): ChemDraftDocument["pages"] {
  const document = openChemDraftPayload(contents).document;
  if (!document) throw new Error("The written text did not reopen as a document.");
  return document.pages;
}
/** A document as Save writes it, reopened. */
function asSaved(document: ChemDraftDocument) {
  const result = createDocumentFileSave(document);
  if (result.kind !== "text") throw new Error("Expected a text save.");
  return reopenPages(result.contents);
}
/** A document as the session writes it, reopened. */
function asSession(document: ChemDraftDocument) {
  return reopenPages(createDocumentSessionSource(document).contents);
}
function fileWrites(): string[] {
  for (const [path] of native.writeFile.mock.calls) expect([SAVE_PATH, RUNTIME_BUILD_STATUS_FILE]).toContain(path);
  return native.writeFile.mock.calls.filter(([path]) => path === SAVE_PATH).map(([, contents]) => contents);
}
async function settle() {
  await act(async () => {
    await vi.dynamicImportSettled();
    await import("@tauri-apps/plugin-fs");
    await vi.advanceTimersByTimeAsync(0);
    await vi.dynamicImportSettled();
  });
}
async function awaitFileWrites(count: number) {
  for (let round = 0; round < 40 && fileWrites().length < count; round += 1) await settle();
  expect(fileWrites()).toHaveLength(count);
}
async function advanceAutosave() {
  await act(async () => { await vi.advanceTimersByTimeAsync(DOCUMENT_SESSION_SAVE_DEBOUNCE_MS + 100); });
}
/** The newest session write: its first tab's reopened pages and unsaved flag. */
function lastSessionTab(index = 0) {
  const call = native.saveSession.mock.calls.at(-1);
  if (!call) throw new Error("Expected a session write.");
  const tab = call[0].tabs?.[index];
  if (!tab) throw new Error("Expected the session's tab.");
  return { pages: reopenPages(tab.contents), dirty: tab.dirty };
}
const copyMol = async (document: ChemDraftDocument) => copyAsMolfileForExport(document, "v3000", []);
const copySvg = async (document: ChemDraftDocument) =>
  (await exportPhase4Svg(copyAsScopedDocument(document), { includeWarnings: false, title: "matrix" })).contents;
const same = (a: ChemDraftDocument, b: ChemDraftDocument) => assistantDocumentContentUnchanged(a, b);

// ── The preview sources ────────────────────────────────────────────────────────────────────────────

interface Active {
  /** The flush base: the document from before the earliest active preview. */
  readonly base: ChemDraftDocument;
  release(): Promise<void>;
  escape(): Promise<void>;
  /** Brings the preview back to where it started, then commits it; absent where that has no meaning. */
  returnToStart?(): Promise<void>;
}
interface Source {
  readonly id: string;
  readonly tool: string;
  readonly nativePalette?: boolean;
  /** Whether a preview is in the document while held (an idle press shows the other pointer's). */
  readonly previews: boolean;
  /** A held pointer gesture refuses commands such as Copy As (decision 2). */
  readonly copyRefusedWhileHeld: boolean;
  /** Whether the preview can be brought back to its start and then committed. */
  readonly returnsToStart: boolean;
  document(): ChemDraftDocument;
  begin(host: SessionHost): Promise<Active>;
}

async function typeInto(host: SessionHost, label: string, value: string) {
  const input = host.container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
  expect(input, label).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submitEntry(host: SessionHost, label: string) {
  const form = host.container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!.form;
  expect(form).not.toBeNull();
  await act(async () => { form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}
async function palette(event: string, commandId: string) {
  await act(async () => window.dispatchEvent(new CustomEvent(event, { detail: { commandId } })));
}
async function escape(host: SessionHost) {
  await keyWitnessed(host, "Escape");
  await host.flushFrames();
}

/** A held pointer gesture of a session driver, ended by release, Escape, or a move back to its press point. */
function heldDriver(id: string, driverId: string): Source {
  const driver = sessionDriver(driverId);
  return {
    id, tool: driver.tool, previews: true, copyRefusedWhileHeld: true, returnsToStart: driverId !== "placement-bond-on-page",
    document: () => driver.document(),
    async begin(host) {
      await driver.prepare?.(host);
      const base = host.document();
      const gesture = await driver.begin(host);
      return {
        base,
        release: () => gesture.release(),
        escape: () => escape(host),
        returnToStart: driverId === "placement-bond-on-page" ? undefined : async () => {
          await host.pointerToOwner("pointermove", gesture.start, gesture.pointerId);
          await host.flushFrames();
          await host.pointerToOwner("pointerup", gesture.start, gesture.pointerId);
          await host.flushFrames();
        }
      };
    }
  };
}

// One pointer gesture at a time (owner ruling 2026-12-12, R-HD-03a round 4): while a pointer holds a gesture that
// previews, a press from another pointer is refused with the #674 message and starts nothing; a held press that has
// shown nothing yet (a resting palm) is ended by the other pointer's press, which then proceeds.

type SecondPress = "the same rotate handle" | "a resize corner" | "a second Bond press";

/** Pointer 2's press, where `second` says, during pointer 1's held gesture. Returns the press point. */
async function pressSecond(host: SessionHost, second: SecondPress, first: SessionGesture): Promise<{ x: number; y: number }> {
  if (second === "a second Bond press") {
    const point = { x: 650, y: 520 };
    await host.pointer(host.page(), "pointerdown", point, 2);
    return point;
  }
  if (second === "the same rotate handle") {
    const handle = host.container.querySelector('[data-selection-rotate-handle="true"]');
    expect(handle, "the rotate handle during the rotate").not.toBeNull();
    await host.pointer(handle!, "pointerdown", first.end, 2);
    return first.end;
  }
  return pressCorner(host, 2);
}

/** Pointer `pointerId` presses the bottom-right resize corner; returns the press point. */
async function pressCorner(host: SessionHost, pointerId: number): Promise<{ x: number; y: number }> {
  const corner = host.container.querySelector('[data-object-resize-corner="bottom-right"]');
  expect(corner, "the resize handle").not.toBeNull();
  const rect = (corner as HTMLElement).getBoundingClientRect();
  const press = { x: rect.left + 1, y: rect.top + 1 };
  await host.pointer(corner!, "pointerdown", press, pointerId);
  return press;
}

/** Drags `pointerId` from `press` by 20 then 40 px on both axes, a frame after each move. */
async function dragBy(host: SessionHost, press: { x: number; y: number }, pointerId: number) {
  for (const step of [20, 40]) {
    await host.pointerToOwner("pointermove", { x: press.x + step, y: press.y + step }, pointerId);
    await host.flushFrames();
  }
  return { x: press.x + 40, y: press.y + 40 };
}

/**
 * A held gesture on pointer 1 that previews (a rotate, or a Bond placement), then pointer 2 presses and tries to drag:
 * refused, nothing changes, and pointer 2 stays down (its moves and release do nothing) while each reader runs.
 * Pointer 1 then releases, cancels or returns to its start normally.
 */
function secondPressRefused(second: SecondPress): Source {
  const bond = second === "a second Bond press";
  const driver = sessionDriver(bond ? "placement-bond-on-page" : "rotate-molecule");
  return {
    id: `a second pointer's press on ${second}, refused while the first previews`,
    tool: driver.tool, previews: true, copyRefusedWhileHeld: true, returnsToStart: !bond,
    document: () => driver.document(),
    async begin(host) {
      await driver.prepare?.(host);
      const base = host.document();
      const first: SessionGesture = await driver.begin(host, { pointerId: 1 });
      const held = host.document();
      expect(same(held, base), "pointer 1 previews").toBe(false);
      const couldUndo = host.canUndo();
      const press = await pressSecond(host, second, first);
      expect(host.status(), "refused with the #674 message").toBe(HELD_REFUSAL);
      expect(host.document(), "the refused press changes nothing").toBe(held);
      const end = await dragBy(host, press, 2);
      expect(host.document(), "pointer 2's moves change nothing").toBe(held);
      expect(host.canUndo(), "no Undo step").toBe(couldUndo);
      const releaseSecond = async () => {
        await host.pointerToOwner("pointerup", end, 2);
        await host.flushFrames();
      };
      return {
        base,
        async release() { await releaseSecond(); await first.release(); },
        // One Escape: only pointer 1 holds a gesture.
        async escape() { await escape(host); await releaseSecond(); },
        returnToStart: bond ? undefined : async () => {
          await host.pointerToOwner("pointermove", first.start, 1);
          await host.flushFrames();
          await host.pointerToOwner("pointerup", first.start, 1);
          await host.flushFrames();
          await releaseSecond();
        }
      };
    }
  };
}

/**
 * The palm rule: pointer 1 rests on the rotate handle and shows nothing; pointer 2 presses a resize corner. The idle
 * press ends (nothing written, no Undo step), the resize proceeds and previews, and pointer 1's later moves and
 * release do nothing.
 */
function idlePressThenSecond(): Source {
  const rotate = sessionDriver("rotate-molecule");
  return {
    id: "an idle press on pointer 1, ended by pointer 2's resize, which proceeds",
    tool: rotate.tool, previews: true, copyRefusedWhileHeld: true, returnsToStart: true,
    document: () => rotate.document(),
    async begin(host) {
      await rotate.prepare?.(host);
      const base = host.document();
      const couldUndo = host.canUndo();
      const palm = await pressIdleRotate(host, 1);
      expect(host.captures.owner(1), "the idle press holds its pointer").toBeDefined();
      expect(host.document(), "an idle press shows nothing").toBe(base);
      const press = await pressCorner(host, 2);
      expect(host.status()).not.toBe(HELD_REFUSAL);
      expect(host.captures.owner(1), "the idle press ended").toBeUndefined();
      const end = await dragBy(host, press, 2);
      expect(same(host.document(), base), "pointer 2's resize previews").toBe(false);
      const resized = host.document();
      await host.pointerToOwner("pointermove", { x: palm.x + 30, y: palm.y + 30 }, 1);
      await host.flushFrames();
      expect(host.document(), "the ended press's moves do nothing").toBe(resized);
      expect(host.canUndo(), "ending the idle press wrote no Undo step").toBe(couldUndo);
      const releasePalm = async () => {
        await host.pointerToOwner("pointerup", { x: palm.x + 30, y: palm.y + 30 }, 1);
        await host.flushFrames();
      };
      return {
        base,
        async release() {
          await host.pointerToOwner("pointerup", end, 2);
          await host.flushFrames();
          const released = host.document();
          await releasePalm();
          expect(host.document(), "the ended press's release does nothing").toBe(released);
        },
        async escape() { await escape(host); await releasePalm(); },
        async returnToStart() {
          await host.pointerToOwner("pointermove", press, 2);
          await host.flushFrames();
          await host.pointerToOwner("pointerup", press, 2);
          await host.flushFrames();
          await releasePalm();
        }
      };
    }
  };
}

/** Pointer `pointerId` presses the Z rotate handle and does not move. Returns the press point. */
async function pressIdleRotate(host: SessionHost, pointerId: number): Promise<{ x: number; y: number }> {
  host.separatePresses();
  const handle = host.container.querySelector('[data-selection-rotate-handle="true"]');
  expect(handle, "the rotate handle").not.toBeNull();
  const molecule = host.document().pages[0]!.objects.find(object => object.type === "molecule")!;
  const point = { x: molecule.x + molecule.width / 2, y: molecule.y - 30 };
  await host.pointer(handle!, "pointerdown", point, pointerId);
  return point;
}

function bondMolecule(): ChemDraftDocument {
  let drawing = createPhase4Document("Matrix hover");
  const molecule = createNativeSingleBondMolecule(drawing, { x: 200, y: 200 });
  molecule.style.bondColor = "#000000";
  drawing = applyPatches(drawing, [{ op: "addObject", pageId: drawing.pages[0]!.id, object: molecule }]);
  return selectDocumentObjects(drawing, drawing.pages[0]!.id, [molecule.id]);
}

const hoverColor: Source = {
  id: "palette hover color", tool: "tool.bond", nativePalette: false, previews: true, copyRefusedWhileHeld: false,
  returnsToStart: true, document: bondMolecule,
  async begin(host) {
    const base = host.document();
    const blue = moleculeStructureBondColorCommandId("#0000ff");
    await palette(PALETTE_COMMAND_PREVIEW_EVENT, blue);
    return {
      base,
      release: () => palette(PALETTE_COMMAND_COMMIT_EVENT, blue),
      escape: () => palette(PALETTE_COMMAND_CANCEL_EVENT, "palette.preview.cancel"),
      async returnToStart() {
        const black = moleculeStructureBondColorCommandId("#000000");
        await palette(PALETTE_COMMAND_PREVIEW_EVENT, black);
        await palette(PALETTE_COMMAND_COMMIT_EVENT, black);
      }
    };
  }
};

function typedEntry(kind: "rotate" | "stretch"): Source {
  const field = kind === "rotate" ? "Z rotation degrees" : "X stretch percent";
  const driver = sessionDriver("rotate-molecule");
  return {
    id: kind === "rotate" ? "typed Rotate entry" : "typed Stretch entry",
    tool: "tool.select", previews: true, copyRefusedWhileHeld: false, returnsToStart: true, document: () => driver.document(),
    async begin(host) {
      const base = host.document();
      if (kind === "rotate") {
        await host.command("layout.rotateMolecule");
      } else {
        const corner = host.container.querySelector("[data-object-resize-corner]");
        expect(corner).not.toBeNull();
        await act(async () => { corner!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
      }
      await typeInto(host, field, kind === "rotate" ? "30" : "150");
      return {
        base,
        release: () => submitEntry(host, field),
        escape: () => escape(host),
        async returnToStart() {
          await typeInto(host, field, kind === "rotate" ? "0" : "100");
          await submitEntry(host, field);
        }
      };
    }
  };
}

const SOURCES: readonly Source[] = [
  heldDriver("held rotate", "rotate-molecule"),
  heldDriver("held part drag", "part-drag"),
  heldDriver("held Bond placement", "placement-bond-on-page"),
  secondPressRefused("the same rotate handle"),
  secondPressRefused("a resize corner"),
  secondPressRefused("a second Bond press"),
  idlePressThenSecond(),
  hoverColor,
  typedEntry("rotate"),
  typedEntry("stretch")
];

// ── The readers ────────────────────────────────────────────────────────────────────────────────────

interface Cell { host: SessionHost; source: Source; active: Active; live: ChemDraftDocument }
interface Reader {
  readonly id: string;
  /** Makes an unsaved edit before the preview, so the reader has something to ask about. */
  readonly needsUnsavedEdit?: boolean;
  read(cell: Cell): Promise<void>;
}

const READERS: readonly Reader[] = [
  {
    id: "Save",
    async read({ host, active }) {
      const before = fileWrites().length;
      await host.command("document.save");
      await awaitFileWrites(before + 1);
      expect(reopenPages(fileWrites().at(-1)!)).toEqual(asSaved(active.base));
      expect(host.status()).toBe(SAVED);
      expect(host.dirty(), "the file holds the flush base").toBe(false);
    }
  },
  {
    id: "Save As",
    async read({ host, active }) {
      const before = fileWrites().length;
      await host.command("document.saveAs");
      await awaitFileWrites(before + 1);
      expect(reopenPages(fileWrites().at(-1)!)).toEqual(asSaved(active.base));
      expect(host.dirty(), "the file holds the flush base").toBe(false);
    }
  },
  {
    id: "autosave",
    async read({ active }) {
      native.saveSession.mockClear();
      await advanceAutosave();
      expect(native.saveSession).toHaveBeenCalled();
      const tab = lastSessionTab();
      expect(tab.pages).toEqual(asSession(active.base));
      // The dirty rule, against the stored flush base: the file already holds it.
      expect(tab.dirty).toBe(false);
    }
  },
  {
    id: "prompted quit Save",
    needsUnsavedEdit: true,
    async read({ host, active }) {
      const before = fileWrites().length;
      native.saveSession.mockClear();
      await act(async () => { await native.promptQuit!(1); });
      await awaitFileWrites(before + 1);
      // The quit's cleanup rolls every preview back first (a hover color is never committed), then Save writes.
      expect(reopenPages(fileWrites().at(-1)!)).toEqual(asSaved(active.base));
      expect(native.quit).toHaveBeenCalledExactlyOnceWith(1);
      const tab = lastSessionTab();
      expect(tab.pages).toEqual(asSession(active.base));
      expect(tab.dirty).toBe(false);
      expect(same(host.document(), active.base)).toBe(true);
    }
  },
  {
    id: "committed quit",
    async read({ host, active }) {
      native.saveSession.mockClear();
      await act(async () => { await native.quitFlush!("committed", 42); });
      expect(native.quit).toHaveBeenCalledExactlyOnceWith(42);
      const tab = lastSessionTab();
      expect(tab.pages).toEqual(asSession(active.base));
      expect(tab.dirty).toBe(false);
      expect(host.dirty()).toBe(false);
    }
  },
  {
    id: "tab switch, then autosave",
    async read({ host, active }) {
      await host.command("document.new");
      expect(host.activeTabId()).not.toBe("initial");
      native.saveSession.mockClear();
      await advanceAutosave();
      expect(native.saveSession).toHaveBeenCalled();
      // The parked tab holds the flush base, unsaved only if that differs from its file (it does not).
      const parked = lastSessionTab(0);
      expect(parked.pages).toEqual(asSession(active.base));
      expect(parked.dirty).toBe(false);
      await host.command(activateDocumentTabCommandId("initial"));
      expect(same(host.document(), active.base)).toBe(true);
      expect(host.dirty()).toBe(false);
    }
  },
  {
    id: "Copy As MOL and SVG",
    async read({ host, source, active, live }) {
      const molWriter = vi.mocked(writeClipboardText);
      const svgWriter = vi.mocked(writeClipboardTextItems);
      molWriter.mockClear();
      svgWriter.mockClear();
      await host.command("clipboard.copyAs.mol");
      if (source.copyRefusedWhileHeld) {
        // A held pointer gesture refuses the command outright: nothing reaches the clipboard at all.
        expect(host.status()).toBe(HELD_REFUSAL);
        await host.command("clipboard.copyAs.svg");
        expect(host.status()).toBe(HELD_REFUSAL);
        await settle();
        expect(molWriter).not.toHaveBeenCalled();
        expect(svgWriter).not.toHaveBeenCalled();
        return;
      }
      await vi.waitFor(() => expect(molWriter).toHaveBeenCalledTimes(1));
      expect(molWriter.mock.calls[0]![0]).toBe(await copyMol(active.base));
      await host.command("clipboard.copyAs.svg");
      await vi.waitFor(() => expect(svgWriter).toHaveBeenCalledTimes(1));
      const items = svgWriter.mock.calls[0]![0] as Array<{ type: string; text: string }>;
      const svg = items.find(item => item.type === "text/plain")!.text;
      expect(svg).toBe(await copySvg(active.base));
      // Discriminating: the live preview would have copied something else.
      if (!same(active.base, live)) expect(await copySvg(live)).not.toBe(svg);
    }
  }
];

// ── The cells ──────────────────────────────────────────────────────────────────────────────────────

async function withMatrixHost(source: Source, platform: SessionPlatform, body: (host: SessionHost) => Promise<void>) {
  vi.clearAllMocks();
  native.writeFile.mockReset().mockResolvedValue();
  native.saveSession.mockReset().mockResolvedValue();
  vi.mocked(selectionClipboardImageItems).mockReset().mockImplementation(async (_source, payload) => ({
    items: [{ type: CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, text: serializeSelectionClipboardPayload(payload), required: true },
      { type: "image/png", bytes: Uint8Array.from([137, 80]), required: true }], warnings: []
  }));
  vi.mocked(writeClipboardItems).mockReset().mockResolvedValue({ ok: true,
    written: [CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, "image/png"], failed: [], warnings: [] });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const restorePrompt = setNativePromptProvider(async prompt => prompt.title === QUIT_PROMPT ? "save" : "cancel");
  try {
    await withSessionHost({ document: source.document(), platform, tool: source.tool, nativePalette: source.nativePalette },
      async host => {
        // The tab gets its file: the written document the dirty rule compares with.
        await host.command("document.save");
        await awaitFileWrites(1);
        // A fixture may save with a compatibility warning (the table fixture does).
        expect(host.status().startsWith(SAVED)).toBe(true);
        expect(host.dirty()).toBe(false);
        await body(host);
      });
  } finally {
    restorePrompt();
    vi.useRealTimers();
  }
}

/** A committed, unsaved nudge of everything; a fixture that had no selection gets none back (a click on empty page). */
async function unsavedEdit(host: SessionHost, source: Source) {
  const selection = [...host.document().selection.objectIds];
  await host.command("edit.selectAll");
  await host.command(selectionNudgeCommandId("right", true));
  expect(host.dirty()).toBe(true);
  if (selection.length === 0) {
    await host.command("tool.select");
    host.separatePresses();
    await host.pointer(host.page(), "pointerdown", { x: 900, y: 700 }, 3);
    await host.pointerToOwner("pointerup", { x: 900, y: 700 }, 3);
    await host.flushFrames();
    expect(host.document().selection.objectIds).toEqual([]);
    await host.command(source.tool);
  }
  await host.flushFrames();
}

describe("every preview source × every reader writes or copies the flush base (macos)", () => {
  for (const source of SOURCES) {
    describe(source.id, () => {
      for (const reader of READERS) {
        it(`${reader.id}`, () => withMatrixHost(source, "macos", async host => {
          if (reader.needsUnsavedEdit) await unsavedEdit(host, source);
          const active = await source.begin(host);
          const live = host.document();
          if (source.previews) expect(same(live, active.base), "the preview is in the document").toBe(false);
          // No preview ever makes a tab unsaved.
          expect(host.dirty()).toBe(reader.needsUnsavedEdit === true);
          await reader.read({ host, source, active, live });
        }));
      }
    });
  }
});

// ── The dirty flag after each way out ──────────────────────────────────────────────────────────────

type Ending = "release" | "Escape" | "back to the start, then release";

function saveChord(platform: SessionPlatform): KeyboardEventInit {
  return { code: "KeyS", metaKey: platform === "macos", ctrlKey: platform !== "macos" };
}

describe.each(["macos", "windows"] as const)("the dirty rule after a Save by key during the preview (%s)", platform => {
  for (const source of SOURCES) {
    const endings: Ending[] = source.returnsToStart ? ["release", "Escape", "back to the start, then release"] : ["release", "Escape"];
    for (const ending of endings) {
      it(`${source.id}: Save, then ${ending}`, () => withMatrixHost(source, platform, async host => {
        const active = await source.begin(host);
        const chord = saveChord(platform);
        expect((await keyWitnessed(host, "s", chord)).defaultPrevented).toBe(true);
        await host.keyUp("s", chord);
        await awaitFileWrites(2);
        // Once, and the flush base.
        expect(reopenPages(fileWrites()[1]!)).toEqual(asSaved(active.base));
        expect(host.dirty(), "saved at the preview").toBe(false);

        if (ending === "release") await active.release();
        else if (ending === "Escape") await active.escape();
        else await active.returnToStart!();
        await host.flushFrames();
        await settle();

        // The rule: unsaved exactly when what the tab now holds differs from the file (the flush base).
        const unsaved = !same(host.document(), active.base);
        expect(host.dirty(), "unsaved exactly when the drawing differs from the file").toBe(unsaved);
        if (ending === "Escape") expect(unsaved, "Escape restores the flush base").toBe(false);
        if (ending === "release") expect(unsaved, "a release commits a change").toBe(true);

        // The next Save writes what the tab holds and cleans it.
        await host.command("document.save");
        await awaitFileWrites(3);
        expect(reopenPages(fileWrites()[2]!)).toEqual(asSaved(host.document()));
        expect(host.dirty()).toBe(false);
      }));
    }
  }
});

// ── Cmd/Ctrl+C selection copy during a typed or hover preview ──────────────────────────────────────

/** The selection as the canvas copy serializes it. */
const selectionJson = (document: ChemDraftDocument) => {
  const payload = createSelectionClipboardPayload(document);
  if (!payload) throw new Error("Expected a selection to copy.");
  return serializeSelectionClipboardPayload(payload);
};

function copyChord(platform: SessionPlatform): KeyboardEventInit {
  return { code: "KeyC", metaKey: platform === "macos", ctrlKey: platform !== "macos" };
}

/**
 * Cmd/Ctrl+C as the WebView delivers it: the keydown falls through unprevented to the native clipboard event
 * (MainWindow's handleCopy), which the WebView then fires at the focused element. jsdom fires no copy event of its
 * own, so the test sends it. Returns whether the canvas took the copy (the event's default was prevented).
 */
async function copyByChord(host: SessionHost, platform: SessionPlatform): Promise<boolean> {
  const chord = copyChord(platform);
  expect((await keyWitnessed(host, "c", chord)).defaultPrevented, "the chord falls through to the copy event").toBe(false);
  const copy = new Event("copy", { bubbles: true, cancelable: true });
  await act(async () => { (window.document.activeElement ?? window.document.body).dispatchEvent(copy); });
  await host.keyUp("c", chord);
  await settle();
  return copy.defaultPrevented;
}

const COPY_SOURCES: readonly Source[] = [typedEntry("rotate"), typedEntry("stretch"), hoverColor];

describe.each(["macos", "windows"] as const)("Cmd/Ctrl+C copies the flush base's selection during a preview (%s)", platform => {
  for (const source of COPY_SOURCES) {
    it(`${source.id}: the copied selection is the pre-preview document's`, () => withMatrixHost(source, platform, async host => {
      const active = await source.begin(host);
      const live = host.document();
      expect(same(live, active.base), "the preview is in the document").toBe(false);
      // Discriminating: the live preview's selection would serialize differently.
      expect(selectionJson(live)).not.toBe(selectionJson(active.base));
      // The typed entry's field takes focus; with focus elsewhere (the entry stays open) the chord is the canvas copy.
      const field = window.document.activeElement;
      if (field instanceof HTMLInputElement) await act(async () => { field.blur(); });
      expect(window.document.activeElement).not.toBeInstanceOf(HTMLInputElement);

      expect(await copyByChord(host, platform), "the canvas takes the copy").toBe(true);
      await vi.waitFor(() => expect(writeClipboardItems).toHaveBeenCalledTimes(1));
      expect(selectionClipboardImageItems).toHaveBeenCalledTimes(1);
      const [copiedSource, copiedPayload] = vi.mocked(selectionClipboardImageItems).mock.calls[0]!;
      expect(copiedSource.pages).toEqual(active.base.pages);
      expect(serializeSelectionClipboardPayload(copiedPayload)).toBe(selectionJson(active.base));
      const items = vi.mocked(writeClipboardItems).mock.calls[0]![0];
      const json = items.find(item => item.type === CHEMDRAFT_SELECTION_CLIPBOARD_TYPE);
      expect(json && "text" in json ? json.text : undefined).toBe(selectionJson(active.base));
      expect(host.status()).toContain("Copied ChemDraft selection");

      // The copy neither ends nor commits the preview, and the tab stays clean.
      expect(host.document()).toEqual(live);
      expect(host.dirty()).toBe(false);
      // Back in the entry's field, Escape cancels it as usual.
      if (field instanceof HTMLInputElement) await act(async () => { field.focus(); });
      await active.escape();
      await host.flushFrames();
      expect(same(host.document(), active.base)).toBe(true);
      expect(host.dirty()).toBe(false);
    }));
  }

  it("held rotate: the chord is refused and nothing reaches the clipboard", () =>
    withMatrixHost(SOURCES[0]!, platform, async host => {
      await SOURCES[0]!.begin(host);
      // Refused: the event is still stopped, so the WebView copies nothing either.
      expect(await copyByChord(host, platform)).toBe(true);
      expect(host.status()).toBe(HELD_REFUSAL);
      expect(selectionClipboardImageItems).not.toHaveBeenCalled();
      expect(writeClipboardItems).not.toHaveBeenCalled();
    }));
});

// ── One pointer gesture at a time: the round-3 findings, with their new outcomes ─────────────────────

/** A host fixture with no preview source of its own. */
function fixture(document: () => ChemDraftDocument, tool: string, nativePalette?: boolean): Source {
  return { id: "fixture", tool, nativePalette, previews: false, copyRefusedWhileHeld: false, returnsToStart: false, document,
    begin: async () => { throw new Error("A fixture has no preview source."); } };
}
async function saveNow(host: SessionHost) {
  const before = fileWrites().length;
  await host.command("document.save");
  await awaitFileWrites(before + 1);
  return reopenPages(fileWrites().at(-1)!);
}
const rotateDriver = sessionDriver("rotate-molecule");
const bondDriver = sessionDriver("placement-bond-on-page");

describe.each(["macos", "windows"] as const)("one pointer gesture at a time (%s)", platform => {
  it("finding 1: a second press on the same rotate handle, idle then dragging, is refused; Save writes the base", () =>
    withMatrixHost(fixture(rotateDriver.document, rotateDriver.tool), platform, async host => {
      await rotateDriver.prepare?.(host);
      const base = host.document();
      const first = await rotateDriver.begin(host, { pointerId: 1 });
      const rotated = host.document();
      const handle = host.container.querySelector('[data-selection-rotate-handle="true"]');
      await host.pointer(handle!, "pointerdown", first.end, 2);
      expect(host.status()).toBe(HELD_REFUSAL);
      expect(await saveNow(host), "idle second press: the file is the base").toEqual(asSaved(base));
      expect(host.dirty()).toBe(false);
      await dragBy(host, first.end, 2);
      expect(host.document(), "pointer 2 rotates nothing").toBe(rotated);
      expect(await saveNow(host), "dragged second press: the file is the base").toEqual(asSaved(base));
      expect(host.dirty()).toBe(false);
      await host.pointerToOwner("pointerup", { x: first.end.x + 40, y: first.end.y + 40 }, 2);
      await first.release();
      // Pointer 1's rotate commits as its own; the tab is unsaved again.
      expect(same(host.document(), rotated)).toBe(true);
      expect(host.dirty()).toBe(true);
    }));

  it("finding 1: a second Bond press is refused; the file gets no unreleased bond", () =>
    withMatrixHost(fixture(bondDriver.document, bondDriver.tool), platform, async host => {
      const base = host.document();
      await host.pointer(host.page(), "pointerdown", { x: 500, y: 400 }, 1);
      await host.flushFrames();
      const one = host.document();
      expect(same(one, base), "pointer 1's placement previews").toBe(false);
      await host.pointer(host.page(), "pointerdown", { x: 650, y: 520 }, 2);
      await host.flushFrames();
      expect(host.status()).toBe(HELD_REFUSAL);
      expect(host.document()).toBe(one);
      const saved = await saveNow(host);
      expect(saved).toEqual(asSaved(base));
      expect(saved[0]!.objects).toHaveLength(base.pages[0]!.objects.length);
      expect(host.dirty()).toBe(false);
      await escape(host);
      expect(same(host.document(), base)).toBe(true);
      await host.pointerToOwner("pointerup", { x: 650, y: 520 }, 2);
      await host.flushFrames();
      expect(same(host.document(), base), "the refused press's release places nothing").toBe(true);
      expect(host.canUndo()).toBe(false);
    }));

  it("finding 2: rotate on pointer 1, a refused resize drag on pointer 2, pointer 1 cancels: canvas and file are the base", () =>
    withMatrixHost(fixture(rotateDriver.document, rotateDriver.tool), platform, async host => {
      await rotateDriver.prepare?.(host);
      const base = host.document();
      const first = await rotateDriver.begin(host, { pointerId: 1 });
      const press = await pressCorner(host, 2);
      expect(host.status()).toBe(HELD_REFUSAL);
      await dragBy(host, press, 2);
      await first.cancel();
      expect(same(host.document(), base), "the canvas returns to the base").toBe(true);
      expect(await saveNow(host)).toEqual(asSaved(base));
      expect(host.dirty()).toBe(false);
      expect(host.canUndo()).toBe(false);
    }));

  it("finding 3: rotate on pointer 1, a refused idle press on pointer 2, pointer 1 cancels, New: the parked tab is the base", () =>
    withMatrixHost(fixture(rotateDriver.document, rotateDriver.tool), platform, async host => {
      await rotateDriver.prepare?.(host);
      const base = host.document();
      const first = await rotateDriver.begin(host, { pointerId: 1 });
      await pressCorner(host, 2);
      expect(host.status()).toBe(HELD_REFUSAL);
      await first.cancel();
      expect(same(host.document(), base)).toBe(true);
      await host.command("document.new");
      expect(host.activeTabId()).not.toBe("initial");
      native.saveSession.mockClear();
      await advanceAutosave();
      const parked = lastSessionTab(0);
      expect(parked.pages).toEqual(asSession(base));
      expect(parked.dirty).toBe(false);
    }));

  it("finding 9: resize on pointer 1, a refused rotate on pointer 2, one Escape restores the base with nothing to undo", () =>
    withMatrixHost(fixture(rotateDriver.document, rotateDriver.tool), platform, async host => {
      await rotateDriver.prepare?.(host);
      const base = host.document();
      const resizePress = await pressCorner(host, 1);
      await dragBy(host, resizePress, 1);
      const resized = host.document();
      expect(same(resized, base), "pointer 1's resize previews").toBe(false);
      const handle = host.container.querySelector('[data-selection-rotate-handle="true"]');
      expect(handle).not.toBeNull();
      const molecule = base.pages[0]!.objects.find(object => object.type === "molecule")!;
      const rotatePress = { x: molecule.x + molecule.width / 2, y: molecule.y - 30 };
      await host.pointer(handle!, "pointerdown", rotatePress, 2);
      expect(host.status()).toBe(HELD_REFUSAL);
      await dragBy(host, rotatePress, 2);
      expect(host.document()).toBe(resized);
      await escape(host);
      expect(same(host.document(), base), "Escape ends the one gesture").toBe(true);
      await escape(host);
      expect(same(host.document(), base)).toBe(true);
      expect(await saveNow(host)).toEqual(asSaved(base));
      expect(host.dirty()).toBe(false);
      expect(host.canUndo()).toBe(false);
    }));

  it("finding 9: a hover preview during a held rotate is ignored; Escape leaves no Undo entry", () =>
    withMatrixHost(fixture(rotateDriver.document, rotateDriver.tool, false), platform, async host => {
      await rotateDriver.prepare?.(host);
      const base = host.document();
      await rotateDriver.begin(host, { pointerId: 1 });
      const rotated = host.document();
      const blue = moleculeStructureBondColorCommandId("#0000ff");
      await palette(PALETTE_COMMAND_PREVIEW_EVENT, blue);
      expect(host.document(), "the hover shows nothing").toBe(rotated);
      await escape(host);
      expect(same(host.document(), base)).toBe(true);
      expect(host.canUndo(), "no Undo entry").toBe(false);
      expect(await saveNow(host)).toEqual(asSaved(base));
      expect(host.dirty()).toBe(false);
      // Discriminating: with nothing held, the same hover previews.
      await palette(PALETTE_COMMAND_PREVIEW_EVENT, blue);
      expect(same(host.document(), base), "the hover previews once nothing is held").toBe(false);
      await palette(PALETTE_COMMAND_CANCEL_EVENT, "palette.preview.cancel");
      expect(same(host.document(), base)).toBe(true);
    }));

  it("finding 10: a refused idle press on pointer 2 does not keep pointer 1's lost capture from ending its rotate", () =>
    withMatrixHost(fixture(rotateDriver.document, rotateDriver.tool), platform, async host => {
      await rotateDriver.prepare?.(host);
      const base = host.document();
      await rotateDriver.begin(host, { pointerId: 1 });
      const press = await pressCorner(host, 2);
      expect(host.status()).toBe(HELD_REFUSAL);
      await host.loseCapture(1);
      await host.flushFrames();
      expect(same(host.document(), base), "the lost capture ends the rotate").toBe(true);
      await host.pointerToOwner("pointerup", press, 2);
      await host.flushFrames();
      await host.command("edit.undo");
      expect(host.status(), "Undo is not refused").not.toBe(HELD_REFUSAL);
      expect(same(host.document(), base)).toBe(true);
    }));

  it("lockout guard: a rotate whose pointer lost its capture unannounced does not block pointer 2", () =>
    withMatrixHost(fixture(rotateDriver.document, rotateDriver.tool), platform, async host => {
      await rotateDriver.prepare?.(host);
      const base = host.document();
      const first = await rotateDriver.begin(host, { pointerId: 1 });
      expect(same(host.document(), base)).toBe(false);
      // The capture ends with no lostpointercapture reaching the app: the rotate's slot is stranded.
      const owner = host.captures.owner(1);
      expect(owner).toBeDefined();
      owner!.releasePointerCapture(1);
      const press = await pressCorner(host, 2);
      expect(host.status(), "not refused").not.toBe(HELD_REFUSAL);
      expect(same(host.document(), base), "the stranded rotate ended, restoring its start").toBe(true);
      const end = await dragBy(host, press, 2);
      const resized = host.document();
      expect(same(resized, base), "pointer 2's resize previews").toBe(false);
      expect(await saveNow(host), "the file is the base while the resize previews").toEqual(asSaved(base));
      await host.pointerToOwner("pointerup", end, 2);
      await host.flushFrames();
      const committed = host.document();
      expect(same(committed, base)).toBe(false);
      expect(host.dirty()).toBe(true);
      await host.pointerToOwner("pointerup", first.end, 1);
      await host.flushFrames();
      expect(host.document(), "the stranded pointer's release does nothing").toBe(committed);
      await host.command("edit.undo");
      expect(same(host.document(), base), "one Undo step: the resize").toBe(true);
      expect(host.canUndo()).toBe(false);
    }));
});

// ── Finding 4: a hover is rolled back before the open drafts are finished ───────────────────────────

async function typeAtomLabel(host: SessionHost, text: string) {
  await host.command("tool.atom");
  const molecule = host.document().pages[0]!.objects[0] as MoleculeObject;
  const atom = molecule.atoms[0]!;
  await host.pointer(host.objectElement(molecule.id), "pointerdown", { x: atom.x, y: atom.y }, 7);
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  const field = host.container.querySelector<HTMLInputElement | HTMLTextAreaElement>("[data-atom-label-editor]");
  expect(field, "the atom label editor").not.toBeNull();
  await act(async () => {
    const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, text);
    field!.setSelectionRange(text.length, text.length);
    field!.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  });
}
const bondColorOf = (pages: ChemDraftDocument["pages"]) => (pages[0]!.objects[0] as MoleculeObject).style.bondColor;
const firstElementOf = (pages: ChemDraftDocument["pages"]) => (pages[0]!.objects[0] as MoleculeObject).atoms[0]!.element;

describe.each(["macos", "windows"] as const)("finding 4: a typed atom label and a hover color, then New or a prompted quit (%s)", platform => {
  it("New: the parked tab keeps the label and not the hover color", () =>
    withMatrixHost(fixture(bondMolecule, "tool.bond", false), platform, async host => {
      await typeAtomLabel(host, "N");
      await palette(PALETTE_COMMAND_PREVIEW_EVENT, moleculeStructureBondColorCommandId("#0000ff"));
      expect(bondColorOf(host.document().pages), "the hover previews").toBe("#0000ff");
      await host.command("document.new");
      expect(host.activeTabId()).not.toBe("initial");
      native.saveSession.mockClear();
      await advanceAutosave();
      const parked = lastSessionTab(0);
      expect(firstElementOf(parked.pages)).toBe("N");
      expect(bondColorOf(parked.pages)).toBe("#000000");
      expect(parked.dirty).toBe(true);
      await host.command(activateDocumentTabCommandId("initial"));
      expect(firstElementOf(host.document().pages)).toBe("N");
      expect(bondColorOf(host.document().pages)).toBe("#000000");
    }));

  it("prompted quit Save: the file keeps the label and not the hover color", () =>
    withMatrixHost(fixture(bondMolecule, "tool.bond", false), platform, async host => {
      await typeAtomLabel(host, "N");
      await palette(PALETTE_COMMAND_PREVIEW_EVENT, moleculeStructureBondColorCommandId("#0000ff"));
      expect(bondColorOf(host.document().pages)).toBe("#0000ff");
      const before = fileWrites().length;
      await act(async () => { await native.promptQuit!(1); });
      await awaitFileWrites(before + 1);
      const file = reopenPages(fileWrites().at(-1)!);
      expect(firstElementOf(file)).toBe("N");
      expect(bondColorOf(file)).toBe("#000000");
      expect(native.quit).toHaveBeenCalledExactlyOnceWith(1);
    }));
});

// ── Finding 5: the Drawn Structure Settings template export reads the flush base ──────────────────────

/** The drawing settings of each exported template, oldest first (the export time is left out). */
function templateWrites(): unknown[] {
  return native.writeFile.mock.calls.filter(([path]) => path.endsWith(".template"))
    .map(([, contents]) => (JSON.parse(contents) as { drawing: unknown }).drawing);
}

describe("finding 5: a typed 150% stretch does not change the exported template's bond length", () => {
  it("exports the bond length from before the stretch, and the stretched one once it is committed", () =>
    withMatrixHost(fixture(rotateDriver.document, "tool.select"), "macos", async host => {
      await host.command(drawnStructureSettingsTemplateExportCommandId);
      await vi.waitFor(() => expect(templateWrites()).toHaveLength(1));
      const baseline = templateWrites()[0]!;
      const stretch = await typedEntry("stretch").begin(host);
      expect(same(host.document(), stretch.base), "the stretch previews").toBe(false);
      await host.command(drawnStructureSettingsTemplateExportCommandId);
      await vi.waitFor(() => expect(templateWrites()).toHaveLength(2));
      expect(templateWrites()[1], "the preview is not exported").toEqual(baseline);
      // Discriminating: once the stretch is committed, the export changes.
      await stretch.release();
      await host.command(drawnStructureSettingsTemplateExportCommandId);
      await vi.waitFor(() => expect(templateWrites()).toHaveLength(3));
      expect(templateWrites()[2]).not.toEqual(baseline);
      expect((templateWrites()[2] as { bondLengthPx: number }).bondLengthPx)
        .not.toBe((baseline as { bondLengthPx: number }).bondLengthPx);
    }));
});

// ── (e) An open table-cell draft is flushed the same way with or without a preview showing ─────────────

const tableDocument = () => deserializeDocument(readFileSync("packages/fixtures/tables/sharpless-reagent-table.json", "utf8"));
const tableOf = (pages: ChemDraftDocument["pages"]) => pages[0]!.objects.find(object => object.type === "table") as TableObject;
const cellText = (pages: ChemDraftDocument["pages"]) => tableOf(pages).rows[1]!.cells[0]!.text;

async function typeTableCell(host: SessionHost, text: string) {
  const table = tableOf(host.document().pages);
  const box = planTableLayout(table).cells.find(cell => cell.rowIndex === 1 && cell.columnIndex === 0)!.box;
  const scale = (host.snapshot().viewport as { scale: number }).scale;
  const point = { x: (box.x + box.width / 2) * scale, y: (box.y + box.height / 2) * scale };
  const hit = host.container.querySelector("[data-table-hit-target]");
  expect(hit, "the table's hit target").not.toBeNull();
  for (const target of [hit!, host.page(), hit!, host.page()]) {
    host.separatePresses();
    await host.pointer(target, target === hit ? "pointerdown" : "pointerup", point, 7);
  }
  await act(async () => { hit!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, detail: 2,
    clientX: point.x, clientY: point.y })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  const editor = host.container.querySelector<HTMLTextAreaElement>("[data-table-cell-editor] textarea");
  expect(editor, "the cell editor").not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor, text);
    editor!.setSelectionRange(text.length, text.length);
    editor!.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  });
}

type FlushReader = "Save" | "autosave" | "committed quit";
const FLUSH_READERS: readonly FlushReader[] = ["Save", "autosave", "committed quit"];
const tableStyleOf = (pages: ChemDraftDocument["pages"]) => tableOf(pages).style;

/** What the reader writes, and the tab's unsaved flag after it. */
async function flushThrough(host: SessionHost, reader: FlushReader) {
  if (reader === "Save") {
    const before = fileWrites().length;
    await host.command("document.save");
    await awaitFileWrites(before + 1);
    return { pages: reopenPages(fileWrites().at(-1)!), dirty: host.dirty() };
  }
  native.saveSession.mockClear();
  if (reader === "autosave") await advanceAutosave();
  else await act(async () => { await native.quitFlush!("committed", 42); });
  expect(native.saveSession).toHaveBeenCalled();
  const tab = lastSessionTab();
  return { pages: tab.pages, dirty: tab.dirty };
}

describe("(e) an open table-cell draft during a hover preview", () => {
  for (const reader of FLUSH_READERS) {
    it(`${reader} flushes the draft as it does with no preview, and never the hover`, async () => {
      const outcome = async (hover: boolean) => {
        let result: { pages: ChemDraftDocument["pages"]; dirty: boolean; dirtyAfter: boolean } | undefined;
        await withMatrixHost(fixture(tableDocument, "tool.select", false), "macos", async host => {
          await typeTableCell(host, "Hello");
          const typed = host.document();
          if (hover) {
            await palette(PALETTE_COMMAND_PREVIEW_EVENT, objectCustomColorCommandId("#0000ff"));
            expect(same(host.document(), typed), "the hover previews").toBe(false);
          }
          const flushed = await flushThrough(host, reader);
          // The hover then ends where it began: the flag is what it would be with no hover at all. (A committed
          // quit freezes the window; nothing ends after it.)
          if (reader !== "committed quit") {
            if (hover) await palette(PALETTE_COMMAND_CANCEL_EVENT, "palette.preview.cancel");
            expect(same(host.document(), typed)).toBe(true);
          }
          result = { ...flushed, dirtyAfter: host.dirty() };
        });
        return result!;
      };
      const plain = await outcome(false);
      const hovered = await outcome(true);
      expect(cellText(plain.pages), "with no preview the draft is flushed").toBe("Hello");
      expect(cellText(hovered.pages), "the draft is flushed during the hover too").toBe("Hello");
      expect(hovered.pages).toEqual(plain.pages);
      expect(tableStyleOf(hovered.pages), "the hover color is not flushed").toEqual(tableStyleOf(plain.pages));
      expect(hovered.dirty).toBe(plain.dirty);
      expect(hovered.dirtyAfter).toBe(plain.dirtyAfter);
    });
  }
});
