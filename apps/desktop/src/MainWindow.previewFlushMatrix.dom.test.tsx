// @vitest-environment jsdom
// F-save-during-preview, round 3: one preview registry, one flush base, one dirty rule. A MATRIX of every preview
// source against every reader that persists or copies the document. For each cell: what is written or copied is
// the document from before the EARLIEST active preview (the flush base), never a preview; and the unsaved flag is
// exactly "the flush base differs from the file". A second pointer's press that previews nothing registers
// nothing. A second matrix ends each source three ways (release, Escape, back to its start then release) after a
// Save by key during the hold, on two platforms, and checks the flag. A third copies the selection by Cmd/Ctrl+C
// during the typed and hover previews, on two platforms. Real gestures, keys and commands.
import { act } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyPatches, type ChemDraftDocument } from "@chemdraft/chem-core";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import { ensureOclResources } from "@chemdraft/ocl-adapter";
import { ensureRdkit, resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { assistantDocumentContentUnchanged } from "./assistant/historyPort";
import { writeClipboardItems, writeClipboardText, writeClipboardTextItems } from "./clipboard";
import { activateDocumentTabCommandId, moleculeStructureBondColorCommandId, selectionNudgeCommandId } from "./commands";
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

/** A held rotate on pointer 1, then a resize handle pressed by pointer 2: dragged past its threshold or idle. */
function secondPointer(id: string, drags: boolean): Source {
  const rotate = sessionDriver("rotate-molecule");
  return {
    id, tool: rotate.tool, previews: true, copyRefusedWhileHeld: true, returnsToStart: !drags,
    document: () => rotate.document(),
    async begin(host) {
      await rotate.prepare?.(host);
      const base = host.document();
      const first: SessionGesture = await rotate.begin(host, { pointerId: 1 });
      const rotated = host.document();
      expect(rotated.pages).not.toEqual(base.pages);
      const corner = host.container.querySelector('[data-object-resize-corner="bottom-right"]');
      expect(corner, "the resize handle during the rotate").not.toBeNull();
      const rect = (corner as HTMLElement).getBoundingClientRect();
      const press = { x: rect.left + 1, y: rect.top + 1 };
      await host.pointer(corner!, "pointerdown", press, 2);
      if (drags) {
        for (const step of [20, 40]) {
          await host.pointerToOwner("pointermove", { x: press.x + step, y: press.y + step }, 2);
          await host.flushFrames();
        }
      }
      const releaseSecond = async () => {
        await host.pointerToOwner("pointerup", drags ? { x: press.x + 40, y: press.y + 40 } : press, 2);
        await host.flushFrames();
      };
      return {
        base,
        async release() { await releaseSecond(); await first.release(); },
        // The first Escape cancels the second pointer's resize; the second cancels the rotate.
        async escape() { await escape(host); await escape(host); },
        returnToStart: drags ? undefined : async () => {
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
  secondPointer("a second pointer's press that previews", true),
  secondPointer("a second pointer's idle press", false),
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
        expect(host.status()).toBe(SAVED);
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
