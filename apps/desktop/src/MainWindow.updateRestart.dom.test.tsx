// @vitest-environment jsdom
// The app update's restart, through the real update flow (appUpdates.ts) and the real main window: the
// session it writes comes back in full whatever "Start with a fresh document" says, holds what was open
// when the installer or the restart took over, and editing goes on throughout, also after a failure. Only
// the native edges are faked: the updater, the relaunch, the dialog window, and the session file, which is
// kept as the JSON text it is on disk. The second half (a session written by another version) needs none of
// the update flow: it starts ChemDraft on the session files older versions wrote.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { deserializeDocument, type ChemDraftDocument, type TableObject } from "@chemdraft/chem-core";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import { planTableLayout } from "@chemdraft/layout-engine";
import { createNativeSavePayload, createPhase4Document, insertNativeTemplateMolecule, insertNativeTextObject } from "./documentWorkflow";
import type { DialogCloseReason, DialogMessage } from "./dialogs/dialogProtocol";
import type { DialogDelivery } from "./dialogs/dialogTransport";
import { buildDocumentSessionEnvelope, buildDocumentTabsSession, createDocumentSessionSource, DOCUMENT_SESSION_SAVE_DEBOUNCE_MS,
  RESTORED_AFTER_UPDATE_STATUS, type DocumentSessionEnvelope } from "./documentSession";
import { setNativePromptProvider, type NativePromptOptions } from "./nativePrompt";
import type { AvailableUpdate, UpdateFlowDeps } from "./appUpdates";
import type { QuitFlushPhase } from "./window-manager";
import { mountSessionHost, sessionDriver, type SessionDesktopDialogs, type SessionHost } from "./testSupport/sessionDrivers";
import { deferred } from "./testSupport/deferred";

type Platform = "windows" | "linux";
type Editor = "text box" | "atom label" | "table cell";
const native = vi.hoisted(() => ({
  platform: "windows" as "windows" | "linux",
  freshStart: false,
  /** `document-session.json`. */
  sessionFile: undefined as string | undefined,
  /** Holds the read of the session file, as a slow disk would, until it settles. */
  readGate: undefined as Promise<void> | undefined,
  saveSession: vi.fn<(value: unknown, options?: { strict?: boolean }) => Promise<void>>(),
  sessionWrites: Promise.resolve(),
  download: vi.fn<() => Promise<void>>(),
  install: vi.fn<() => Promise<void>>(),
  restart: vi.fn<() => Promise<void>>(),
  quitFlush: undefined as undefined | ((phase: QuitFlushPhase, requestId: number) => Promise<void>),
  promptQuit: undefined as undefined | ((id: number) => Promise<void>),
  quit: vi.fn(),
  openDocuments: undefined as undefined | (() => void),
  pendingOpen: [] as { path: string; displayName: string; contents: string; bytes?: number[] }[],
  /** Holds the native drain, so a startup's files can arrive after the restore. */
  drainGate: undefined as Promise<void> | undefined,
  cancelQuit: vi.fn<(id: number) => Promise<string>>()
}));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
vi.mock("./startupSettings", () => ({ loadStartWithFreshDocument: () => native.freshStart, saveStartWithFreshDocument: () => {} }));
vi.mock("./appUpdates", async original => {
  const actual = await original<typeof import("./appUpdates")>();
  return {
    ...actual,
    currentUpdateBuildInfo: async () => ({
      isDesktop: true, platform: native.platform, identifier: actual.STABLE_APP_IDENTIFIER, isDevServer: false
    }),
    tauriUpdateFlowDeps: (app: Parameters<typeof actual.tauriUpdateFlowDeps>[0]): UpdateFlowDeps => ({
      ...actual.tauriUpdateFlowDeps(app),
      check: async (): Promise<AvailableUpdate> => ({
        version: "9.9.9", currentVersion: "1.2.5",
        download: () => native.download(), install: () => native.install(), close: async () => {}
      }),
      showDocumentWindow: async () => {},
      restart: () => native.restart()
    })
  };
});
vi.mock("./window-manager", async original => ({
  ...await original<typeof import("./window-manager")>(),
  isDesktopRuntime: () => true,
  loadDocumentSession: async () => { await native.readGate; return native.sessionFile === undefined ? undefined : JSON.parse(native.sessionFile) as unknown; },
  // One write at a time, in order, as the real one.
  saveDocumentSession: (value: unknown, options?: { strict?: boolean }) => {
    const write = native.sessionWrites.then(() => native.saveSession(value, options));
    native.sessionWrites = write.catch(() => undefined);
    return write;
  },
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
  cancelQuit: native.cancelQuit,
  confirmQuitAfterFlush: native.quit,
  confirmPromptedQuit: native.quit
}));
vi.mock("./documentWindow/files/nativeFiles", async original => ({
  ...await original<typeof import("./documentWindow/files/nativeFiles")>(),
  listenForNativeOpenDocuments: async (handler: () => void) => {
    native.openDocuments = handler; return () => { native.openDocuments = undefined; };
  },
  takePendingNativeOpenDocuments: async () => { await native.drainGate; return native.pendingOpen.splice(0); }
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: async () => "/tmp/update-restart.chemdraft" }));
vi.mock("@tauri-apps/plugin-fs", async original => ({
  ...await original<typeof import("@tauri-apps/plugin-fs")>(), writeTextFile: async () => {}
}));

const dialogs = vi.hoisted(() => ({
  snapshot: undefined as DialogMessage | undefined,
  listener: undefined as ((delivery: DialogDelivery) => void) | undefined,
  publish: vi.fn<(hostId: string, message: DialogMessage) => Promise<void>>(),
  close: vi.fn<(hostId: string, reason: DialogCloseReason) => Promise<void>>()
}));
vi.mock("./dialogs/dialogTransport", () => ({ nativeDialogTransport: {
  subscribe: async (handler: (delivery: DialogDelivery) => void) => {
    dialogs.listener = handler; return () => { dialogs.listener = undefined; };
  },
  open: async (snapshot: DialogMessage) => { dialogs.snapshot = snapshot; return { hostId: "opaque", windowLabel: "page-size" }; },
  publish: dialogs.publish, close: dialogs.close
} }));
const DESKTOP: SessionDesktopDialogs = {
  snapshot: () => dialogs.snapshot, listener: () => dialogs.listener, windowLabel: () => dialogs.snapshot && "page-size",
  publish: dialogs.publish, close: dialogs.close
};

const writeSessionFile = async (value: unknown) => { native.sessionFile = JSON.stringify(value); };
const sessionOnDisk = () => JSON.parse(native.sessionFile!) as DocumentSessionEnvelope;
const sessionDocuments = () => sessionOnDisk().tabs!.map(tab => openChemDraftPayload(tab.contents).document!);
const texts = (document: ChemDraftDocument) => document.pages[0].objects.flatMap(object => object.type === "text" ? [object.text] : []);
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const autosave = () => settle(DOCUMENT_SESSION_SAVE_DEBOUNCE_MS + 100);

let host: SessionHost | undefined;
let prompts: { title: string; message: string }[];
/** Answers one prompt by hand: undefined leaves it to the default (install the update, otherwise cancel). */
let answer: ((prompt: NativePromptOptions) => Promise<string> | undefined) | undefined;
let errors: unknown[];
let restorePrompt: () => void;
const recordError = (event: ErrorEvent) => { errors.push(event.error ?? event.message); };

/** Starts ChemDraft: what is on disk now is what the launch reads. */
async function launch(document = createPhase4Document("Untitled"), tool = "tool.select"): Promise<SessionHost> {
  if (host) await host.dispose();
  dialogs.snapshot = undefined;
  host = await mountSessionHost({ document, platform: native.platform, tool, desktop: DESKTOP });
  await settle();
  return host;
}
const tabs = () => [...host!.container.querySelectorAll('[role="tab"]')];
const editor = () => host!.container.querySelector<HTMLTextAreaElement | HTMLInputElement>(
  ".text-object-editor, [data-atom-label-editor], [data-table-cell-editor] textarea");

async function type(value: string) {
  const target = editor()!;
  await act(async () => {
    const prototype = target instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(target, value);
    target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
  });
}
/** Opens the inline editor of the drawing's text box, atom label or first table body cell. */
async function openEditor(kind: Editor) {
  const { container } = host!;
  const objects = host!.document().pages[0].objects;
  host!.separatePresses();
  if (kind === "atom label") {
    const molecule = objects.find(object => object.type === "molecule")!;
    await host!.command("tool.atom");
    await host!.pointer(host!.objectElement(molecule.id), "pointerdown", molecule.atoms[0], 7);
    await host!.pointerToOwner("pointerup", molecule.atoms[0], 7);
  } else {
    let point: { x: number; y: number };
    let target: Element;
    if (kind === "text box") {
      const text = objects.find(object => object.type === "text")!;
      point = { x: text.x + 5, y: text.y + 5 };
      target = container.querySelector(`[data-page-svg-object-visual="${text.id}"] text`)!;
    } else {
      const table = objects.find(object => object.type === "table") as TableObject;
      const box = planTableLayout(table).cells.find(cell => cell.rowIndex === 1 && cell.columnIndex === 0)!.box;
      const scale = (host!.snapshot().viewport as { scale: number }).scale;
      point = { x: (box.x + box.width / 2) * scale, y: (box.y + box.height / 2) * scale };
      target = container.querySelector("[data-table-hit-target]")!;
      for (let press = 0; press < 2; press += 1) {
        await host!.pointer(target, "pointerdown", point, 7);
        await host!.pointerToOwner("pointerup", point, 7);
      }
    }
    await act(async () => { target.dispatchEvent(new MouseEvent("dblclick", {
      bubbles: true, cancelable: true, detail: 2, clientX: point.x, clientY: point.y
    })); });
  }
  await settle(100);
  expect(editor()).not.toBeNull();
}
const draftText = (kind: Editor, document: ChemDraftDocument) => {
  const objects = document.pages[0].objects;
  if (kind === "text box") return texts(document)[0];
  if (kind === "atom label") return objects.find(object => object.type === "molecule")!.atoms[0].element;
  return (objects.find(object => object.type === "table") as TableObject).rows[1].cells[0].text;
};

/** File ▸ Check for Updates…, with "Install and Restart" chosen; runs until the first pending native step. */
async function installUpdate() {
  await host!.command("app.checkForUpdates");
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(window, "focus").mockImplementation(() => {});
  native.freshStart = false;
  native.sessionFile = undefined;
  native.readGate = undefined;
  native.saveSession.mockReset().mockImplementation(writeSessionFile);
  native.sessionWrites = Promise.resolve();
  dialogs.publish.mockReset().mockResolvedValue(undefined);
  dialogs.close.mockReset().mockImplementation(async () => { dialogs.snapshot = undefined; });
  native.cancelQuit.mockReset().mockResolvedValue("cancelled");
  for (const step of [native.download, native.install, native.restart]) step.mockReset().mockResolvedValue(undefined);
  native.pendingOpen.length = 0;
  native.drainGate = undefined;
  prompts = [];
  answer = undefined;
  restorePrompt = setNativePromptProvider(async prompt => {
    prompts.push({ title: prompt.title, message: prompt.message });
    const byHand = answer?.(prompt);
    if (byHand) return byHand;
    return prompt.choices.some(choice => choice.id === "update") ? "update" : prompt.choices.find(choice => choice.cancel)!.id;
  });
  errors = [];
  window.addEventListener("error", recordError);
});
afterEach(async () => {
  await host?.dispose(); host = undefined;
  window.removeEventListener("error", recordError);
  restorePrompt();
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

const drawings = {
  "text box": () => insertNativeTextObject(createPhase4Document("Draft"), { x: 100, y: 100 }, "Conditions"),
  "atom label": () => insertNativeTemplateMolecule(createPhase4Document("Draft"), { x: 300, y: 300 }, "cyclohexane"),
  "table cell": () => deserializeDocument(readFileSync("packages/fixtures/tables/sharpless-reagent-table.json", "utf8"))
};

describe.each<[Platform, string]>([["windows", "Win32"], ["linux", "Linux x86_64"]])("update restart (%s)", (platform, navigatorPlatform) => {
  beforeEach(() => {
    native.platform = platform;
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue(navigatorPlatform);
  });
  /** The step the last save follows: the download on Windows, the install with its password prompt on Linux. */
  const openStep = platform === "windows" ? native.download : native.install;
  /** The step that ends this process when it succeeds. */
  const lastStep = platform === "windows" ? native.install : native.restart;
  const failure = platform === "windows" ? "The operation was canceled by the user. (os error 1223)" : "not allowed";
  /** Holds `openStep`, the write the last save begins with, and `lastStep`, so a test can edit during each. */
  function heldSteps() {
    const open = deferred<void>(), write = deferred<Error | void>(), last = deferred<void>();
    openStep.mockReturnValueOnce(open.promise);
    lastStep.mockReturnValueOnce(last.promise.then(() => { throw new Error(failure); }));
    return {
      /** Begins the last save. Its first write reads the session now, as the native call does, and stays pending. */
      save: async () => {
        native.saveSession.mockClear();
        native.saveSession.mockImplementationOnce(async value => {
          const contents = JSON.stringify(value);
          const error = await write.promise;
          if (error) throw error;
          native.sessionFile = contents;
        });
        open.resolve();
        await settle();
        expect(native.saveSession, "the last save's first write is under way").toHaveBeenCalledOnce();
        expect(lastStep, "nothing restarts before the save is done").not.toHaveBeenCalled();
      },
      /** Ends that write and returns the session on disk when the installer or the restart takes over. */
      takeOver: async () => {
        write.resolve();
        await settle();
        expect(lastStep).toHaveBeenCalledOnce();
        expect(sessionOnDisk().updateRestart).toBe(true);
        return sessionOnDisk();
      },
      endWrite: async (error?: Error) => { write.resolve(error); await settle(); },
      fail: async () => { last.resolve(); await settle(); }
    };
  }
  async function expectUsable() {
    // Commands, typing and autosave all work again, and nothing left on disk changes a later launch.
    expect(sessionOnDisk()).not.toHaveProperty("updateRestart");
    const count = tabs().length;
    await host!.command("document.new");
    expect(tabs()).toHaveLength(count + 1);
    await host!.command("tool.text");
    await host!.pointer(host!.page(), "pointerdown", { x: 300, y: 700 }, 8);
    await host!.pointerToOwner("pointerup", { x: 300, y: 700 }, 8);
    await settle(100);
    await type("Drawn afterwards");
    native.saveSession.mockClear();
    await autosave();
    expect(native.saveSession).toHaveBeenCalled();
    expect(sessionOnDisk()).not.toHaveProperty("updateRestart");
    expect(texts(sessionDocuments().at(-1)!)).toEqual(["Drawn afterwards"]);
    await host!.key("Escape");
    expect(texts(host!.document())).toEqual(["Drawn afterwards"]);
  }

  describe("the session of the restart", () => {
    it.each([true, false])("reopens every unsaved tab, for one launch (start fresh: %s)", async freshStart => {
      native.freshStart = freshStart;
      lastStep.mockReturnValue(new Promise(() => {}));
      await launch(drawings["text box"]());
      await host!.command("document.save");
      await openEditor("text box");
      await type("First, edited");
      await host!.command("document.new");
      await host!.command("tool.text");
      await host!.pointer(host!.page(), "pointerdown", { x: 200, y: 200 }, 7);
      await host!.pointerToOwner("pointerup", { x: 200, y: 200 }, 7);
      await settle(100);
      await type("Second, still typing");
      await installUpdate();
      expect(lastStep).toHaveBeenCalledOnce();
      expect(sessionOnDisk().updateRestart).toBe(true);

      await launch();
      expect(tabs().map(tab => tab.getAttribute("title"))).toEqual(["update-restart.chemdraft", "Untitled"]);
      expect(tabs().map(tab => tab.querySelector('[aria-label="Unsaved changes"]') !== null)).toEqual([true, true]);
      expect(tabs().map(tab => tab.getAttribute("aria-selected"))).toEqual(["false", "true"]);
      expect(texts(host!.document())).toEqual(["Second, still typing"]);
      await act(async () => { (tabs()[0] as HTMLElement).click(); });
      expect(texts(host!.document())).toEqual(["First, edited"]);
      expect(host!.snapshot().file).toMatchObject({ path: "/tmp/update-restart.chemdraft", dirty: true });

      // The next write is an ordinary one, so the setting decides again from the launch after.
      await autosave();
      expect(sessionOnDisk().tabs).toHaveLength(2);
      expect(sessionOnDisk()).not.toHaveProperty("updateRestart");
      await launch();
      expect(tabs()).toHaveLength(freshStart ? 1 : 2);
    });

    it("starts fresh from the session of an ordinary quit, as before", async () => {
      native.freshStart = true;
      await launch(drawings["text box"]());
      await act(async () => { await native.quitFlush!("committed", 3); });
      expect(sessionOnDisk().tabs).toHaveLength(1);
      expect(sessionOnDisk()).not.toHaveProperty("updateRestart");
      await launch();
      expect(tabs()).toHaveLength(1);
      expect(texts(host!.document())).toEqual([]);
    });

    it("restores files, warnings and unreadable tabs exactly as with the setting off", async () => {
      const source = createDocumentSessionSource(drawings["text box"]());
      const warnings = { displayName: "Warned.cdxml", sourceLabel: "CDXML", warnings: [{ code: "example", message: "Kept a warning." }] };
      const session = buildDocumentTabsSession([
        { ...buildDocumentSessionEnvelope(source, { path: "/tmp/Warned.cdxml", dirty: false }, "Warned.cdxml", false), openWarnings: warnings },
        { ...buildDocumentSessionEnvelope(source, { dirty: true }, "Unsaved", false) },
        { ...buildDocumentSessionEnvelope({ contents: "not a document", payloadHash: "x" }, { dirty: true }, "Damaged", false) }
      ], 1);
      const restored = async (freshStart: boolean, updateRestart: boolean) => {
        native.freshStart = freshStart;
        if (updateRestart) session.updateRestart = true; else delete session.updateRestart;
        native.sessionFile = JSON.stringify(session);
        prompts = [];
        await launch();
        await autosave();
        const { tabs: written, activeTabIndex, unrestoredTabs, ...rest } = sessionOnDisk();
        return { prompts, activeTabIndex, unrestoredTabs, keys: Object.keys(rest),
          written: written!.map(tab => ({ ...tab, savedAt: "", contents: "" })), shown: tabs().map(tab => tab.textContent) };
      };
      const settingOff = await restored(false, false);
      expect(settingOff.shown).toHaveLength(2);
      expect(settingOff.unrestoredTabs).toHaveLength(1);
      expect(settingOff.written[0]).toMatchObject({ path: "/tmp/Warned.cdxml", openWarnings: { warnings: warnings.warnings } });
      expect(settingOff.prompts[0].title).toBe("1 drawing didn't open");
      expect(await restored(true, true)).toEqual(settingOff);
    });
  });

  describe("what the session holds when the installer or the restart takes over", () => {
    it.each(["text box", "atom label", "table cell"] as const)("holds the %s typed while the write is pending", async kind => {
      const steps = heldSteps();
      await launch(drawings[kind]());
      await host!.command("document.save");
      await settle();
      expect(host!.dirty()).toBe(false);
      await installUpdate();
      expect(prompts).toHaveLength(1);
      await openEditor(kind);
      const open = editor()!;
      await type("N");
      await steps.save();
      await type("O");
      expect(open.value).toBe("O");
      const stored = await steps.takeOver();
      expect(stored.tabs![0]).toMatchObject({ path: "/tmp/update-restart.chemdraft", dirty: true });
      expect(draftText(kind, sessionDocuments()[0])).toBe("O");
      expect(native.saveSession, "one more write, then nothing had changed").toHaveBeenCalledTimes(2);

      // Typing goes on in the same editor, and autosave with it, while the restart is under way and after it fails.
      expect(editor()).toBe(open);
      await type("P");
      await autosave();
      expect(draftText(kind, sessionDocuments()[0])).toBe("P");
      expect(sessionOnDisk().updateRestart, "an autosave behind the last save keeps the mark").toBe(true);
      await steps.fail();
      expect(editor()).toBe(open);
      expect(open.readOnly).toBe(false);
      await type("S");
      await autosave();
      expect(draftText(kind, sessionDocuments()[0])).toBe("S");
      await host!.key("Escape");
      expect(editor()).toBeNull();
      await expectUsable();
      expect(errors).toEqual([]);
    });

    it("holds the new file and the saved state of a Save As that finishes during the write", async () => {
      const steps = heldSteps();
      await launch(drawings["text box"]());
      await openEditor("text box");
      await type("Edited");
      await host!.key("Escape");
      await installUpdate();
      await steps.save();
      expect((native.saveSession.mock.lastCall![0] as DocumentSessionEnvelope).tabs![0].dirty).toBe(true);
      await host!.command("document.saveAs");
      await settle();
      expect(host!.dirty()).toBe(false);
      const stored = await steps.takeOver();
      expect(stored.tabs![0]).toMatchObject({ path: "/tmp/update-restart.chemdraft", displayName: "update-restart.chemdraft", dirty: false });
      expect(texts(sessionDocuments()[0])).toEqual(["Edited"]);
      await steps.fail();
      await expectUsable();
    });

    it("holds a page size applied to a background tab during the write", async () => {
      const steps = heldSteps();
      await launch(drawings["text box"]());
      const tabId = host!.activeTabId();
      await host!.command("page.setSizeCustom");
      await host!.dialogs().send(tabId, "ready", {});
      await host!.command("document.new");
      await installUpdate();
      await steps.save();
      const request = await host!.dialogs().send(tabId, "action", { action: "apply", width: 200, height: 300, unit: "mm" });
      await host!.dialogs().drain(() => host!.dialogs().results(request).length > 1);
      expect(host!.dialogs().results(request)).toEqual([{ status: "accepted" }, { status: "applied" }]);
      const stored = await steps.takeOver();
      expect(stored.activeTabIndex).toBe(1);
      expect(stored.tabs![0].dirty).toBe(true);
      expect(sessionDocuments()[0].pages[0].layout).toMatchObject({ presetId: "custom", sourceWidth: 200, sourceHeight: 300, sourceUnit: "mm" });
      await steps.fail();
      await expectUsable();
    });

    it("holds a file that opens during the write, and the tab in front", async () => {
      const steps = heldSteps();
      await launch(drawings["text box"]());
      await installUpdate();
      await steps.save();
      const file = insertNativeTextObject(createPhase4Document("Arrived"), { x: 100, y: 100 }, "Arrived");
      native.pendingOpen.push({ path: "/tmp/arrived.chemdraft", displayName: "arrived.chemdraft", contents: createNativeSavePayload(file).contents });
      await act(async () => { native.openDocuments!(); });
      await settle();
      expect(tabs()).toHaveLength(2);
      const stored = await steps.takeOver();
      expect(stored.activeTabIndex).toBe(1);
      expect(stored.tabs!.map(tab => tab.path)).toEqual([undefined, "/tmp/arrived.chemdraft"]);
      expect(texts(sessionDocuments()[1])).toEqual(["Arrived"]);
      await steps.fail();
      await expectUsable();
    });

    it("holds a drag that ends during the write", async () => {
      const steps = heldSteps();
      const driver = sessionDriver("rotate-molecule");
      await launch(driver.document());
      await installUpdate();
      await driver.prepare?.(host!);
      const start = host!.document();
      const gesture = await driver.begin(host!);
      await steps.save();
      await gesture.release();
      driver.checkRelease(host!, start, gesture);
      await steps.takeOver();
      expect(sessionDocuments()[0].pages).toEqual(openChemDraftPayload(createNativeSavePayload(host!.document()).contents).document!.pages);
      expect(errors).toEqual([]);
    });

    it("holds the drawing as it is now when an autosave wrote another one behind the pending write", async () => {
      const steps = heldSteps();
      await launch(drawings["text box"]());
      await installUpdate();
      await steps.save();
      await host!.command("document.new");
      await autosave();
      await host!.command("document.closeTab");
      await settle();
      expect(tabs()).toHaveLength(1);
      const stored = await steps.takeOver();
      expect(stored.tabs).toHaveLength(1);
      expect(texts(sessionDocuments()[0])).toEqual(["Conditions"]);
    });

    it("writes once when nothing changes, and scrolling or zooming is no change", async () => {
      const steps = heldSteps();
      await launch(drawings["text box"]());
      await installUpdate();
      await steps.save();
      const scale = () => (host!.snapshot().viewport as { scale: number }).scale;
      const before = scale();
      await host!.command("view.zoomIn");
      expect(scale()).not.toBe(before);
      await steps.takeOver();
      expect(native.saveSession).toHaveBeenCalledOnce();
    });

    it("goes on after five writes when every one meets a new edit", async () => {
      const steps = heldSteps();
      await launch(drawings["text box"]());
      await installUpdate();
      await openEditor("text box");
      await steps.save();
      let edits = 0;
      native.saveSession.mockImplementation(async value => {
        await writeSessionFile(value);
        edits += 1;
        await type(`Edit ${edits}`);
      });
      await type("Edit 0");
      await steps.takeOver();
      expect(native.saveSession).toHaveBeenCalledTimes(5);
      expect(texts(sessionDocuments()[0])).toEqual(["Edit 3"]);
    });
  });

  describe("ChemDraft keeps running", () => {
    it.each(["first", "second"])("stops, and edits on, when the %s write of the last save fails", async which => {
      const steps = heldSteps();
      await launch(drawings["text box"]());
      await installUpdate();
      await openEditor("text box");
      await type("Kept");
      await steps.save();
      if (which === "first") await steps.endWrite(new Error("disk full"));
      else {
        native.saveSession.mockRejectedValueOnce(new Error("disk full"));
        await type("Kept, while saving");
        await steps.endWrite();
      }
      expect(lastStep).not.toHaveBeenCalled();
      expect(prompts.at(-1)!.message).toContain("disk full");
      expect(sessionOnDisk()).not.toHaveProperty("updateRestart");
      expect(texts(sessionDocuments()[0])).toEqual([which === "first" ? "Kept" : "Kept, while saving"]);
      await type("Kept, and more");
      await host!.key("Escape");
      expect(texts(host!.document())).toEqual(["Kept, and more"]);
      await expectUsable();
    });

    it("replaces the marked session before it says why it did not restart", async () => {
      const steps = heldSteps();
      await launch(drawings["text box"]());
      await installUpdate();
      await steps.save();
      await steps.takeOver();
      await openEditor("text box");
      await type("Typed since");
      let whenReported: DocumentSessionEnvelope | undefined;
      answer = () => { whenReported = sessionOnDisk(); return undefined; };
      await steps.fail();
      expect(prompts.at(-1)!.message).toContain(failure);
      expect(whenReported!.tabs).toHaveLength(1);
      expect(whenReported).not.toHaveProperty("updateRestart");
      expect(texts(sessionDocuments()[0])).toEqual(["Typed since"]);
      await expectUsable();
    });

    it("asks about unsaved work as usual when a quit comes during the update", async () => {
      const steps = heldSteps();
      await launch(drawings["text box"]());
      await installUpdate();
      await openEditor("text box");
      await type("Unsaved");
      await steps.save();
      await steps.takeOver();
      await act(async () => { await native.promptQuit!(1); });
      await settle();
      expect(prompts.at(-1)!.title).toBe("Save changes before quitting?");
      expect(native.cancelQuit).toHaveBeenCalledExactlyOnceWith(1);
      expect(native.quit).not.toHaveBeenCalled();
      await steps.fail();
      await expectUsable();
    });
  });
});

// A session written by another version. ChemDraft 1.2.5 writes no `savedByVersion` and no `updateRestart`
// (what `v1.2.5`'s code writes: `old()` below drops the new field from what this code writes), so after an
// update the preference "Start with a fresh document" would show one blank tab over the saved drawings and
// the first edit would destroy them. The running version is 1.2.6 here; every launch reads the file as it
// is on disk.
describe("a session written by another version", () => {
  beforeEach(() => {
    native.platform = "windows";
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Win32");
    vi.stubGlobal("__APP_VERSION__", "1.2.6");
  });

  const STATUS = RESTORED_AFTER_UPDATE_STATUS;
  const drawing = (name: string) => insertNativeTextObject(createPhase4Document(name), { x: 100, y: 100 }, name);
  /** One tab of a session, as the app writes it: a real drawing, never edited blank, or any field changed. */
  const tab = (name: string, over: Partial<DocumentSessionEnvelope> = {}): DocumentSessionEnvelope => ({
    ...buildDocumentSessionEnvelope(createDocumentSessionSource(drawing(name)), { dirty: false }, name, false),
    pristine: false, ...over
  });
  const blankTab = (over: Partial<DocumentSessionEnvelope> = {}): DocumentSessionEnvelope => ({
    ...buildDocumentSessionEnvelope(createDocumentSessionSource(createPhase4Document("Untitled")), { dirty: false }, "Untitled", true),
    pristine: true, ...over
  });
  /** The session file as the running app writes it. */
  const written = (tabs: DocumentSessionEnvelope[], active = 0) => JSON.parse(JSON.stringify(buildDocumentTabsSession(tabs, active))) as Record<string, unknown>;
  /** The same as ChemDraft 1.2.5 writes it: no version, no mark. */
  const old = (tabs: DocumentSessionEnvelope[], active = 0) => {
    const { savedByVersion: _version, updateRestart: _mark, ...file } = written(tabs, active);
    return file;
  };
  const put = (file: unknown) => { native.sessionFile = JSON.stringify(file); return native.sessionFile; };
  const titles = () => tabs().map(element => element.getAttribute("title"));
  const selected = () => titles()[tabs().findIndex(element => element.getAttribute("aria-selected") === "true")];
  const outer = () => sessionOnDisk() as unknown as Record<string, unknown>;
  const settle0 = () => settle(0);
  /** Types "Drawn" into a new text box of the tab shown. */
  async function edit() {
    await host!.command("tool.text");
    await host!.pointer(host!.page(), "pointerdown", { x: 300, y: 700 }, 8);
    await host!.pointerToOwner("pointerup", { x: 300, y: 700 }, 8);
    await settle(100);
    await type("Drawn");
    await host!.key("Escape");
  }
  /** Quits the way an ordinary quit does and leaves the file as it is then. */
  const quit = () => act(async () => { await native.quitFlush!("committed", 3); });
  /** The three-tab session of an app that was updated with unsaved drawings, the middle one in front. */
  const threeTabs = () => [tab("Alpha"), tab("Beta", { dirty: true }), tab("Gamma", { dirty: true })];

  /** The next start is an ordinary fresh one and leaves the file alone until an edit. */
  async function expectFreshNextStart() {
    const before = native.sessionFile;
    native.saveSession.mockClear();
    await launch();
    expect(titles()).toEqual(["Untitled"]);
    expect(texts(host!.document())).toEqual([]);
    expect(host!.status()).not.toContain(STATUS);
    await autosave();
    await quit();
    expect(native.saveSession, "no write of a blank fresh start").not.toHaveBeenCalled();
    expect(native.sessionFile).toBe(before);
    // A quit locks the window; the edit is made in the launch after it.
    await launch();
    await edit();
    await autosave();
    expect(native.saveSession).toHaveBeenCalled();
    expect(sessionOnDisk().tabs, "the first edit writes the session of this launch").toHaveLength(1);
  }

  describe("with the preference on", () => {
    beforeEach(() => { native.freshStart = true; });

    it.each([
      ["of ChemDraft 1.2.5 (no version)", old, undefined],
      ["of an older version", old, "1.2.5"],
      ["of a newer version", old, "1.3.0"]
    ])("brings back every tab once: a session %s", async (_what, build, version) => {
      const file: Record<string, unknown> = build(threeTabs(), 1);
      if (version) file.savedByVersion = version;
      const before = put(file);
      expect(JSON.parse(before)).not.toHaveProperty("updateRestart");
      await launch();
      expect(titles()).toEqual(["Alpha", "Beta", "Gamma"]);
      expect(selected(), "the tab that was in front").toBe("Beta");
      expect(texts(host!.document())).toEqual(["Beta"]);
      expect(host!.status()).toBe(STATUS);
      expect(tabs().map(element => element.querySelector('[aria-label="Unsaved changes"]') !== null)).toEqual([false, true, true]);
      for (const [index, name] of ["Alpha", "Beta", "Gamma"].entries()) {
        await act(async () => { (tabs()[index] as HTMLElement).click(); });
        expect(texts(host!.document())).toEqual([name]);
      }

      // Written at once, with nothing waited for: this version, no mark, the same three tabs.
      expect(native.saveSession).toHaveBeenCalledOnce();
      expect(outer().savedByVersion).toBe("1.2.6");
      expect(outer()).not.toHaveProperty("updateRestart");
      expect(sessionOnDisk().tabs!.map(each => each.displayName)).toEqual(["Alpha", "Beta", "Gamma"]);
      expect(sessionOnDisk().activeTabIndex).toBe(1);
      expect(sessionDocuments().map(texts)).toEqual([["Alpha"], ["Beta"], ["Gamma"]]);
      // Every later write is this version's too.
      await autosave();
      expect(outer().savedByVersion).toBe("1.2.6");
      expect(sessionOnDisk().tabs).toHaveLength(3);
      await expectFreshNextStart();
    });

    it("leaves the session of this version alone: one fresh tab, and the file untouched until an edit", async () => {
      const before = put({ ...old(threeTabs(), 1), savedByVersion: "1.2.6" });
      await launch();
      expect(titles()).toEqual(["Untitled"]);
      expect(host!.status()).not.toContain(STATUS);
      await autosave();
      await quit();
      expect(native.saveSession).not.toHaveBeenCalled();
      expect(native.sessionFile).toBe(before);
      await launch();
      await edit();
      await autosave();
      expect(sessionOnDisk().tabs).toHaveLength(1);
    });

    it("takes the written session of this very app as its own: fresh on the next start", async () => {
      await launch(drawing("Alpha"));
      await host!.command("document.new");
      await autosave();
      expect(outer().savedByVersion).toBe("1.2.6");
      expect(sessionOnDisk().tabs).toHaveLength(2);
      await expectFreshNextStart();
    });

    it.each([
      ["a different version", "1.2.5"],
      ["the version missing", undefined]
    ])("restores no tab when none is worth it: only an untouched blank tab, %s", async (_what, version) => {
      for (const tabs of [[blankTab()], [blankTab(), blankTab()], [blankTab({ pristine: undefined })]]) {
        const file: Record<string, unknown> = old(tabs);
        if (version) file.savedByVersion = version;
        const before = put(file);
        native.saveSession.mockClear();
        await launch();
        expect(titles()).toEqual(["Untitled"]);
        expect(host!.status()).not.toContain(STATUS);
        expect(host!.status()).not.toContain("Restored");
        await autosave();
        await quit();
        expect(native.saveSession).not.toHaveBeenCalled();
        expect(native.sessionFile, "the file stays as it was").toBe(before);
      }
    });

    it("leaves out a blank tab that was never touched, among real ones, and keeps the tab in front", async () => {
      put(old([tab("Alpha"), blankTab(), tab("Gamma", { dirty: true })], 2));
      await launch();
      expect(titles()).toEqual(["Alpha", "Gamma"]);
      expect(selected()).toBe("Gamma");
      expect(texts(host!.document())).toEqual(["Gamma"]);
      expect(host!.status()).toBe(STATUS);
      expect(sessionOnDisk().tabs!.map(each => each.displayName)).toEqual(["Alpha", "Gamma"]);
      expect(sessionOnDisk().activeTabIndex).toBe(1);
    });

    it("brings back a blank tab that was edited, has a file, or has unsaved changes, and leaves out the rest", async () => {
      const file = tab("File", { blank: true });
      for (const [what, kept] of [
        ["edited, then erased", blankTab({ pristine: false })],
        ["with a file", blankTab({ path: "/tmp/empty.chemdraft" })],
        ["with unsaved changes", blankTab({ dirty: true })]
      ] as const) {
        put(old([tab("Alpha"), blankTab({ displayName: "Left out" }), kept], 0));
        await launch();
        expect(titles().length, what).toBe(3 - 1);
        expect(titles()[0]).toBe("Alpha");
        expect(titles(), what).not.toContain("Left out");
        expect(host!.status(), what).toBe(STATUS);
      }
      // Nothing but such a tab is something to bring back too.
      put(old([blankTab({ pristine: false }), blankTab()], 0));
      await launch();
      expect(titles()).toHaveLength(1);
      expect(host!.status()).toBe(STATUS);
      expect(sessionOnDisk().tabs).toHaveLength(1);
      expect(sessionOnDisk().tabs![0]).toMatchObject({ pristine: false, blank: true });
      void file;
    });

    it("keeps drawings that cannot be read in the session, among good ones, and never loses them", async () => {
      const damaged = tab("Damaged", { contents: "not a document", payloadHash: "x" });
      const invalid = { version: 99, displayName: "Invalid envelope", contents: "kept verbatim" };
      const raw = old([tab("Alpha"), damaged, tab("Gamma", { dirty: true }), invalid as never], 2);
      put(raw);
      await launch();
      expect(titles()).toEqual(["Alpha", "Gamma"]);
      expect(host!.status(), "the notice about kept drawings follows").toBe(`${STATUS} 2 drawings are kept for later.`);
      expect(prompts[0].title).toBe("2 drawings didn't open");
      expect(outer().savedByVersion).toBe("1.2.6");
      const kept = sessionOnDisk().unrestoredTabs!;
      expect(kept).toHaveLength(2);
      expect(kept).toEqual(expect.arrayContaining([(raw.tabs as unknown[])[1], invalid]));
      // The start after is fresh, and neither it nor its first edit drops them.
      native.saveSession.mockClear();
      await launch();
      expect(titles()).toEqual(["Untitled"]);
      await autosave();
      expect(native.saveSession).not.toHaveBeenCalled();
      expect(sessionOnDisk().unrestoredTabs).toHaveLength(2);
      await edit();
      await autosave();
      expect(sessionOnDisk().tabs).toHaveLength(1);
      expect(sessionOnDisk().unrestoredTabs).toEqual(kept);
    });

    it("starts fresh, as before, when only unreadable drawings are saved", async () => {
      const invalid = { version: 99, displayName: "Invalid envelope", contents: "kept verbatim" };
      const before = put({ ...old([blankTab()]), tabs: [invalid], activeTabIndex: 0 });
      await launch();
      expect(titles()).toEqual(["Untitled"]);
      expect(host!.status()).not.toContain(STATUS);
      await autosave();
      await quit();
      expect(native.saveSession).not.toHaveBeenCalled();
      expect(native.sessionFile).toBe(before);
      await launch();
      await edit();
      await autosave();
      expect(sessionOnDisk().unrestoredTabs).toEqual([invalid]);
    });

    it("leaves an unreadable session alone and autosave closed", async () => {
      for (const damaged of [{ version: 1, tabs: "not a list" }, { version: 1, tabs: [], activeTabIndex: 0 }, { version: 7, tabs: [tab("A")] }, "text", 7]) {
        const before = put(damaged);
        native.saveSession.mockClear();
        await launch();
        expect(host!.status(), JSON.stringify(damaged)).toBe("Could not read the last session; this session will not be autosaved");
        expect(titles()).toEqual(["Untitled"]);
        await edit();
        await autosave();
        await quit();
        expect(native.saveSession).not.toHaveBeenCalled();
        expect(native.sessionFile).toBe(before);
      }
    });

    it("brings the tabs back again when the first write fails, and the file is untouched until then", async () => {
      const before = put(old(threeTabs(), 1));
      native.saveSession.mockRejectedValueOnce(new Error("disk full"));
      await launch();
      expect(titles()).toEqual(["Alpha", "Beta", "Gamma"]);
      expect(native.saveSession).toHaveBeenCalledOnce();
      expect(native.sessionFile, "a failed write leaves the old file").toBe(before);
      expect(errors).toEqual([]);

      await launch();
      expect(titles(), "the next start brings them back again").toEqual(["Alpha", "Beta", "Gamma"]);
      expect(host!.status()).toBe(STATUS);
      expect(outer().savedByVersion).toBe("1.2.6");
      await expectFreshNextStart();
    });

    it("brings the tabs back again after a crash before the write", async () => {
      const before = put(old(threeTabs(), 1));
      const hold = deferred<void>();
      native.saveSession.mockImplementationOnce(() => hold.promise);
      await launch();
      expect(titles()).toEqual(["Alpha", "Beta", "Gamma"]);
      expect(native.saveSession).toHaveBeenCalledOnce();
      expect(native.sessionFile).toBe(before);
      // The process dies: the window is gone with no quit and no flush, and the write never finished.
      await host!.dispose(); host = undefined;
      native.sessionWrites = Promise.resolve();
      expect(native.sessionFile).toBe(before);

      await launch();
      expect(titles()).toEqual(["Alpha", "Beta", "Gamma"]);
      expect(selected()).toBe("Beta");
      expect(host!.status()).toBe(STATUS);
      expect(outer().savedByVersion).toBe("1.2.6");
      hold.resolve();
      await expectFreshNextStart();
    });

    it("writes the session with the version when ChemDraft is quit right after the start", async () => {
      const before = put(old(threeTabs(), 1));
      native.saveSession.mockRejectedValueOnce(new Error("disk full"));
      await launch();
      expect(native.sessionFile).toBe(before);
      await quit();
      expect(native.quit).toHaveBeenCalledOnce();
      expect(outer().savedByVersion).toBe("1.2.6");
      expect(sessionOnDisk().tabs!.map(each => each.displayName)).toEqual(["Alpha", "Beta", "Gamma"]);
      expect(sessionOnDisk().activeTabIndex).toBe(1);
      await expectFreshNextStart();
    });

    it("brings the tabs back beside a file that was opened at startup, once", async () => {
      const file = insertNativeTextObject(createPhase4Document("Arrived"), { x: 100, y: 100 }, "Arrived");
      native.pendingOpen.push({ path: "/tmp/arrived.chemdraft", displayName: "arrived.chemdraft", contents: createNativeSavePayload(file).contents });
      put(old(threeTabs(), 1));
      await launch();
      await settle(100);
      expect(titles().sort()).toEqual(["Alpha", "Beta", "Gamma", "arrived.chemdraft"].sort());
      await autosave();
      expect(outer().savedByVersion).toBe("1.2.6");
      expect(sessionOnDisk().tabs!.map(each => each.displayName).sort()).toEqual(["Alpha", "Beta", "Gamma", "arrived.chemdraft"].sort());
      expect(sessionDocuments().flatMap(texts).sort()).toEqual(["Alpha", "Arrived", "Beta", "Gamma"]);
      native.pendingOpen.length = 0;
      await launch();
      expect(titles(), "once: the next start is fresh").toEqual(["Untitled"]);
    });

    it("appends the old tabs to work begun before the session was read, and says so", async () => {
      const read = deferred<void>();
      native.readGate = read.promise;
      put(old([tab("Alpha"), tab("Beta", { dirty: true })], 1));
      await launch(drawing("Began"));
      expect(texts(host!.document())).toEqual(["Began"]);
      await edit();
      read.resolve();
      await settle();
      expect(titles()).toEqual(["Began", "Alpha", "Beta"]);
      expect(selected(), "the work in hand stays in front").toBe("Began");
      expect(texts(host!.document())).toEqual(["Began", "Drawn"]);
      expect(host!.status()).toBe(STATUS);
      expect(outer().savedByVersion).toBe("1.2.6");
      expect(sessionOnDisk().tabs).toHaveLength(3);
      expect(sessionDocuments().flatMap(texts).sort()).toEqual(["Alpha", "Beta", "Began", "Drawn"].sort());
    });

    it.each([
      ["a drawing", () => ({ ...tab("Single", { dirty: true }), tabs: undefined }), ["Single"]],
      ["a blank saved file", () => ({ ...blankTab({ pristine: undefined, path: "/tmp/single.chemdraft", displayName: "single.chemdraft" }) }), ["single.chemdraft"]],
      ["an untouched blank canvas", () => ({ ...blankTab({ pristine: undefined }) }), undefined]
    ])("reads the old single-document form: %s", async (_what, build, expected) => {
      const { tabs: _tabs, ...single } = build();
      const before = put(single);
      expect(JSON.parse(before)).not.toHaveProperty("tabs");
      await launch();
      if (!expected) {
        expect(titles()).toEqual(["Untitled"]);
        expect(host!.status()).not.toContain(STATUS);
        await autosave();
        expect(native.sessionFile).toBe(before);
        return;
      }
      expect(titles()).toEqual(expected);
      expect(host!.status()).toBe(STATUS);
      expect(outer().savedByVersion).toBe("1.2.6");
      expect(sessionOnDisk().tabs).toHaveLength(1);
      await expectFreshNextStart();
    });
  });

  describe("the preference's own value", () => {
    it.each(["missing", "older", "newer", "same"])("changes nothing with the preference off: %s version", async version => {
      native.freshStart = false;
      const file: Record<string, unknown> = old(threeTabs(), 1);
      if (version !== "missing") file.savedByVersion = { older: "1.2.5", newer: "1.3.0", same: "1.2.6" }[version];
      put(file);
      await launch();
      expect(titles()).toEqual(["Alpha", "Beta", "Gamma"]);
      expect(selected()).toBe("Beta");
      expect(host!.status()).toBe("Restored last session — Beta (unsaved changes)");
      expect(native.saveSession, "no write at once: the ordinary autosave does it").not.toHaveBeenCalled();
      await autosave();
      expect(outer().savedByVersion).toBe("1.2.6");
      expect(sessionOnDisk().tabs).toHaveLength(3);
      // With the preference off the next start brings them back too.
      await launch();
      expect(titles()).toEqual(["Alpha", "Beta", "Gamma"]);
    });

    it("keeps its value: nothing here saves the preference", async () => {
      native.freshStart = true;
      put(old(threeTabs(), 1));
      await launch();
      expect(native.freshStart).toBe(true);
    });
  });

  // The restore is over once its tabs are in: the notices, the prompt and the waiting files still follow, once.
  describe("while a restored tab's notice is open", () => {
    const NEWER = "Newer ChemDraft file";
    /** A tab whose drawing says a newer ChemDraft made it, so restoring it shows a notice. */
    const newer = (name: string, document = drawing(name)) => tab(name, {
      contents: JSON.stringify({ ...document, formatVersion: "1.10.0", minAppVersion: "1.10.2" }), payloadHash: name
    });
    const ringed = () => newer("Beta", insertNativeTemplateMolecule(drawing("Beta"), { x: 300, y: 300 }, "cyclohexane"));
    /** Leaves every notice open until the test answers it, in order. */
    function holdNotices() {
      const open: ((choice: string) => void)[] = [];
      answer = prompt => {
        if (prompt.title !== NEWER) return undefined;
        const held = deferred<string>();
        open.push(held.resolve);
        return held.promise;
      };
      return { open, answer: async (index: number) => { open[index]!("ok"); await settle(100); } };
    }
    const asked = (title: string) => prompts.filter(prompt => prompt.title === title).length;
    const session = () => [newer("Alpha"), ringed(), tab("Damaged", { contents: "not a document", payloadHash: "x" })];
    function openAtStartup() {
      const file = insertNativeTextObject(createPhase4Document("Arrived"), { x: 100, y: 100 }, "Arrived");
      native.pendingOpen.push({ path: "/tmp/arrived.chemdraft", displayName: "arrived.chemdraft", contents: createNativeSavePayload(file).contents });
    }
    async function pickAtom() {
      const molecule = host!.document().pages[0].objects.find(object => object.type === "molecule")!;
      await host!.command("tool.atom");
      host!.separatePresses();
      await host!.pointer(host!.objectElement(molecule.id), "pointerdown", molecule.atoms[0], 7);
      await host!.pointerToOwner("pointerup", molecule.atoms[0], 7);
      await settle(100);
    }

    it.each([true, false])("installs each tab once when an atom is picked under it (start fresh: %s)", async freshStart => {
      native.freshStart = freshStart;
      const notices = holdNotices();
      openAtStartup();
      put(old(session(), 1));
      await launch();
      expect(notices.open).toHaveLength(1);
      expect(titles()).toEqual(["Alpha", "Beta"]);
      // Another version's session is written at once; with the preference off the autosave does it, as ever.
      if (!freshStart) await autosave();
      expect(outer().savedByVersion, "written before the notice is answered").toBe("1.2.6");

      await pickAtom();
      await autosave();
      expect(titles()).toEqual(["Alpha", "Beta"]);
      expect(sessionOnDisk().tabs!.map(each => each.displayName)).toEqual(["Alpha", "Beta"]);
      expect(sessionOnDisk().unrestoredTabs).toHaveLength(1);
      expect(notices.open, "one notice at a time, and none a second time").toHaveLength(1);
      expect(asked("1 drawing didn't open"), "the prompt comes after the notices").toBe(0);

      await host!.key("Escape");
      await notices.answer(0);
      expect(notices.open).toHaveLength(2);
      expect(titles(), "a startup file waits for the notices").toEqual(["Alpha", "Beta"]);
      await notices.answer(1);
      await autosave();

      expect(asked(NEWER)).toBe(2);
      expect(asked("1 drawing didn't open")).toBe(1);
      expect(titles()).toEqual(["Alpha", "Beta", "arrived.chemdraft"]);
      expect(sessionOnDisk().tabs!.map(each => each.displayName)).toEqual(["Alpha", "Beta", "arrived.chemdraft"]);
      expect(sessionOnDisk().unrestoredTabs).toHaveLength(1);
      expect(errors).toEqual([]);
    });

    it("asks nothing more after ChemDraft is closed under it", async () => {
      const notices = holdNotices();
      openAtStartup();
      put(old(session(), 1));
      await launch();
      await host!.dispose(); host = undefined;
      const after = native.sessionFile;
      notices.open[0]!("ok");
      await settle(1000);
      expect(notices.open).toHaveLength(1);
      expect(prompts).toHaveLength(1);
      expect(native.sessionFile).toBe(after);
    });
  });

  describe("started by opening a file", () => {
    beforeEach(() => { native.freshStart = true; });
    const payload = (name: string) => ({ path: `/tmp/${name}`, displayName: name,
      contents: createNativeSavePayload(insertNativeTextObject(createPhase4Document(name), { x: 100, y: 100 }, name)).contents });
    const broken = (name: string) => ({ path: `/tmp/${name}`, displayName: name, contents: "not a document" });
    const times = () => host!.status().split(STATUS).length - 1;

    /** Starts with these files waiting; `late` delivers them only after the restore is done. */
    async function startWith(late: boolean, ...files: ReturnType<typeof payload>[]) {
      const drain = deferred<void>();
      if (late) native.drainGate = drain.promise;
      native.pendingOpen.push(...files);
      put(old(threeTabs(), 1));
      await launch();
      drain.resolve();
      await settle(100);
    }
    async function openLater() {
      native.drainGate = undefined;
      native.pendingOpen.push(payload("later.chemdraft"));
      await act(async () => { native.openDocuments!(); });
      await settle(100);
      expect(selected()).toBe("later.chemdraft");
      expect(host!.status()).toContain("later.chemdraft");
      expect(host!.status()).not.toContain(STATUS);
    }

    it.each([false, true])("says the drawings are back after the open message (files late: %s)", async late => {
      await startWith(late, payload("arrived.chemdraft"));
      expect(titles()).toEqual(["Alpha", "Beta", "Gamma", "arrived.chemdraft"]);
      expect(selected()).toBe("arrived.chemdraft");
      expect(host!.status()).toMatch(/^Opened arrived\.chemdraft/);
      expect(host!.status().endsWith(`. ${STATUS}`)).toBe(true);
      expect(times()).toBe(1);
      await openLater();
    });

    it.each([false, true])("says it after the message that the open failed (files late: %s)", async late => {
      await startWith(late, broken("broken.chemdraft"));
      expect(host!.status()).toMatch(/^Could not open broken\.chemdraft/);
      expect(host!.status().endsWith(` ${STATUS}`)).toBe(true);
      expect(times()).toBe(1);
      await openLater();
    });

    it("says it once after the summary of several files", async () => {
      await startWith(false, payload("one.chemdraft"), broken("broken.chemdraft"), payload("two.chemdraft"));
      expect(host!.status()).toMatch(/^Opened 2 of 3 files\. Could not open broken\.chemdraft/);
      expect(host!.status().endsWith(` ${STATUS}`)).toBe(true);
      expect(times()).toBe(1);
      await openLater();
    });

    it("keeps the failure in front when the user was already typing as the old session arrived", async () => {
      const read = deferred<void>();
      native.readGate = read.promise;
      native.pendingOpen.push({ ...broken("broken.chemdraft"), contents: "", bytes: [999] });
      put(old(threeTabs(), 1));
      await launch(drawing("Began"));
      expect(host!.status()).toMatch(/^Could not open broken\.chemdraft/);
      await edit();
      read.resolve();
      await settle(100);
      expect(titles()).toEqual(["Began", "Alpha", "Beta", "Gamma"]);
      expect(host!.status()).toMatch(/^Could not open broken\.chemdraft/);
      expect(host!.status().endsWith(` — ${STATUS}`)).toBe(true);
      expect(times()).toBe(1);
    });
  });

  it("leaves out the blank tab that was in front, and shows the first tab brought back", async () => {
    native.freshStart = true;
    put(old([tab("Alpha"), blankTab(), tab("Gamma")], 1));
    await launch();
    expect(titles()).toEqual(["Alpha", "Gamma"]);
    expect(selected()).toBe("Alpha");
    expect(texts(host!.document())).toEqual(["Alpha"]);
    expect(host!.status()).toBe(STATUS);
    expect(sessionOnDisk().activeTabIndex).toBe(0);
    expect(sessionOnDisk().tabs!.map(each => each.displayName)).toEqual(["Alpha", "Gamma"]);
  });

  describe("with the update's mark", () => {
    beforeEach(() => { native.freshStart = true; });

    it.each([
      ["missing", undefined, true],
      ["a different version", "1.2.5", true],
      ["the same version", "1.2.6", false]
    ])("brings the tabs back once, version %s", async (_what, version, newStatus) => {
      const file: Record<string, unknown> = { ...old(threeTabs(), 1), updateRestart: true };
      if (version) file.savedByVersion = version;
      put(file);
      await launch();
      expect(titles(), "one restore, not two").toEqual(["Alpha", "Beta", "Gamma"]);
      expect(selected()).toBe("Beta");
      expect(host!.status()).toBe(newStatus ? STATUS : "Restored last session — Beta (unsaved changes)");
      if (newStatus) {
        // Written at once: this version, and the mark gone.
        expect(native.saveSession).toHaveBeenCalledOnce();
        expect(outer().savedByVersion).toBe("1.2.6");
        expect(outer()).not.toHaveProperty("updateRestart");
      } else {
        // As before: the mark alone, until the first ordinary write.
        expect(native.saveSession).not.toHaveBeenCalled();
        expect(outer().updateRestart).toBe(true);
        await autosave();
      }
      expect(sessionOnDisk().tabs).toHaveLength(3);
      expect(outer().savedByVersion).toBe("1.2.6");
      expect(outer()).not.toHaveProperty("updateRestart");
      await expectFreshNextStart();
    });

    it("keeps every tab the mark promised, blank ones too, when another version also wrote it", async () => {
      put({ ...old([tab("Alpha"), blankTab({ displayName: "Blank" })], 0), updateRestart: true });
      await launch();
      expect(titles()).toEqual(["Alpha", "Blank"]);
      expect(host!.status()).toBe(STATUS);
    });

    it("brings untouched blank tabs back with the ordinary status when there is nothing else", async () => {
      native.pendingOpen.length = 0;
      put({ ...old([blankTab({ displayName: "One" }), blankTab({ displayName: "Two" })], 1), updateRestart: true });
      await launch();
      expect(titles()).toEqual(["One", "Two"]);
      expect(host!.status()).toBe("Restored last session — Two");
      // Still written at once, so the next start is an ordinary one.
      expect(outer().savedByVersion).toBe("1.2.6");
      expect(outer()).not.toHaveProperty("updateRestart");
    });

    it("restores what the mark restored, as before, when the session holds nothing but a blank tab", async () => {
      const before = put({ ...old([blankTab()]), updateRestart: true });
      await launch();
      expect(titles()).toEqual(["Untitled"]);
      expect(host!.status()).not.toContain(STATUS);
      expect(native.sessionFile).toBe(before);
    });

    it("is read as it always was with the preference off, whatever the version", async () => {
      native.freshStart = false;
      put({ ...old(threeTabs(), 1), updateRestart: true });
      await launch();
      expect(titles()).toEqual(["Alpha", "Beta", "Gamma"]);
      expect(host!.status()).toBe("Restored last session — Beta (unsaved changes)");
    });
  });
});
