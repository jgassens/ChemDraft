// @vitest-environment jsdom
// The app update's restart, through the real update flow (appUpdates.ts) and the real main window: the
// session it writes comes back in full whatever "Start with a fresh document" says, holds what was open
// when the installer or the restart took over, and editing goes on throughout, also after a failure. Only
// the native edges are faked: the updater, the relaunch, the dialog window, and the session file, which is
// kept as the JSON text it is on disk.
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
  type DocumentSessionEnvelope } from "./documentSession";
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
  saveSession: vi.fn<(value: unknown, options?: { strict?: boolean }) => Promise<void>>(),
  sessionWrites: Promise.resolve(),
  download: vi.fn<() => Promise<void>>(),
  install: vi.fn<() => Promise<void>>(),
  restart: vi.fn<() => Promise<void>>(),
  quitFlush: undefined as undefined | ((phase: QuitFlushPhase, requestId: number) => Promise<void>),
  promptQuit: undefined as undefined | ((id: number) => Promise<void>),
  quit: vi.fn(),
  openDocuments: undefined as undefined | (() => void),
  pendingOpen: [] as { path: string; displayName: string; contents: string }[],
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
  loadDocumentSession: async () => native.sessionFile === undefined ? undefined : JSON.parse(native.sessionFile) as unknown,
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
  takePendingNativeOpenDocuments: async () => native.pendingOpen.splice(0)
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
  native.saveSession.mockReset().mockImplementation(writeSessionFile);
  native.sessionWrites = Promise.resolve();
  dialogs.publish.mockReset().mockResolvedValue(undefined);
  dialogs.close.mockReset().mockImplementation(async () => { dialogs.snapshot = undefined; });
  native.cancelQuit.mockReset().mockResolvedValue("cancelled");
  for (const step of [native.download, native.install, native.restart]) step.mockReset().mockResolvedValue(undefined);
  native.pendingOpen.length = 0;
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
