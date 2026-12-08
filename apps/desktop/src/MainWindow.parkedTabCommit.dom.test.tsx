// @vitest-environment jsdom
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Molecule } from "openchemlib";
import { applyPatches, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { nativeSingleBondGraphSmiles } from "@chemdraft/document-workflow-core";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";
import { MainWindow } from "./MainWindow";
import { inspectStructureOffThread } from "./depiction2d/identityClient";
import { getAssistantHistoryPort } from "./assistant/historyPort";
import { atomProblemCommandId } from "./atomProblemCommands";
import { saveCompoundLayoutSettings, type CompoundLayoutSettings } from "./compoundLayoutSettings";
import {
  arrangeSelectedDocumentObjects, createNativeArtLineGraphicObject, createNativeSingleBondMolecule,
  createPhase4Document, selectDocumentObjects
} from "./documentWorkflow";
import { DOCUMENT_SESSION_SAVE_DEBOUNCE_MS, parseDocumentSessionEnvelope } from "./documentSession";
import { setNativePromptProvider } from "./nativePrompt";
import { saveAskToSaveBeforeQuit } from "./quitSettings";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { problemDocument, problemMolecule } from "./testSupport/atomProblemFixtures";
import { DOM_COMMAND_EVENT, setToolbarsMenu } from "./window-manager";
import { broadcastAnalysisWindowSnapshot, respondToProposalDecision } from "./plugins/panelBridge";
import type { ChemDraftAgentBridge } from "./agentBridge";
import type { DesktopPreferences } from "./desktopPreferences";
import type { DialogMessage } from "./dialogs/dialogProtocol";
import type { DialogDelivery } from "./dialogs/dialogTransport";
import type { QuitFlushPhase, ToolsetWindowState } from "./window-manager";
import { posix, win32 } from "node:path";

const perfState = vi.hoisted(() => ({ current: undefined as import("./perf/probe").PerfProbe | undefined }));
vi.mock("./perf/runtime", async original => ({
  ...await original<typeof import("./perf/runtime")>(),
  get perfProbe() { return perfState.current; }
}));

const native = vi.hoisted(() => ({
  desktop: true,
  preferences: {} as DesktopPreferences,
  savePreferences: vi.fn(),
  suspendUtilities: false,
  suspensionDepth: 0,
  visibilityChanges: [] as string[],
  toolsetWindows: new Map<string, boolean>(),
  suspendedToolsets: [] as string[],
  loadToolsetLayout: vi.fn<() => Promise<unknown>>(),
  listToolsets: vi.fn<() => Promise<ToolsetWindowState[]>>(),
  openToolset: vi.fn<(id: string) => Promise<ToolsetWindowState>>(),
  session: undefined as unknown,
  load: vi.fn<() => Promise<unknown>>(),
  saveSession: vi.fn<(value: unknown) => Promise<void>>(),
  quitFlush: undefined as undefined | ((phase: QuitFlushPhase, requestId: number) => Promise<void>),
  quit: vi.fn(),
  promptQuit: undefined as undefined | ((id: number) => Promise<void>),
  quitId: 0,
  prepareQuit: vi.fn(),
  resumeQuit: vi.fn(),
  promptShowing: vi.fn(),
  cancelQuit: vi.fn(),
  requestAfterClose: vi.fn(),
  suspendFailure: false,
  suspendPending: undefined as Promise<void> | undefined,
  clipboardPending: undefined as Promise<{ types: string[]; textItems: { type: string; text: string }[] }> | undefined,
  events: new Map<string, (payload: unknown) => void>(),
  picker: vi.fn<() => Promise<string | string[] | null>>(),
  pendingOpenDocuments: [] as Array<{ path: string; displayName: string; contents: string; bytes?: number[] }>,
  drainOpenDocuments: vi.fn<() => Promise<unknown>>(),
  savePicker: vi.fn<() => Promise<string | null>>(),
  readFile: vi.fn<(path: string) => Promise<Uint8Array>>(),
  writeFile: vi.fn<(path: string, contents: string) => Promise<void>>(),
  dialogSnapshot: undefined as DialogMessage | undefined,
  dialogListener: undefined as ((delivery: DialogDelivery) => void) | undefined,
  dialogWindowLabel: undefined as string | undefined,
  dialogHostId: undefined as string | undefined,
  dialogClose: vi.fn(),
  dialogPublish: vi.fn()
}));
vi.mock("./desktopPreferences", () => ({
  desktopPreferences: async (patch?: DesktopPreferences) => {
    if (patch) {
      native.savePreferences(patch);
      native.preferences = { ...native.preferences, ...patch };
    }
    return { ...native.preferences };
  }
}));
vi.mock("./dialogs/dialogTransport", () => ({ nativeDialogTransport: {
  subscribe: async (handler: (delivery: DialogDelivery) => void) => { native.dialogListener = handler; return () => { native.dialogListener = undefined; }; },
  open: async (snapshot: DialogMessage) => {
    native.dialogSnapshot = snapshot;
    native.dialogHostId = "fixture-host";
    native.dialogWindowLabel = "fixture-window";
    return { hostId: native.dialogHostId, windowLabel: native.dialogWindowLabel };
  },
  publish: native.dialogPublish, close: native.dialogClose
} }));
vi.mock("./documentWorkflow", async (original) => {
  const actual = await original<typeof import("./documentWorkflow")>();
  return { ...actual, createNativeSavePayload: vi.fn(actual.createNativeSavePayload), openNativeDocument: vi.fn(actual.openNativeDocument) };
});
/** Tab documents the autosave serialized: `createDocumentSessionSource` built new contents rather than reusing its own. */
const sessionSerializations = vi.hoisted(() => ({ count: 0 }));
vi.mock("./documentSession", async (original) => {
  const actual = await original<typeof import("./documentSession")>();
  const built = new WeakSet<object>();
  return { ...actual, createDocumentSessionSource: (document: Parameters<typeof actual.createDocumentSessionSource>[0]) => {
    const source = actual.createDocumentSessionSource(document);
    if (!built.has(source)) {
      built.add(source);
      sessionSerializations.count += 1;
    }
    return source;
  } };
});
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("./window-manager", async (original) => ({
  ...await original<typeof import("./window-manager")>(),
  isDesktopRuntime: () => native.desktop,
  loadDocumentSession: native.load,
  saveDocumentSession: native.saveSession,
  loadToolsetLayoutState: native.loadToolsetLayout,
  openToolsetWindow: native.openToolset,
  listToolsetWindowStates: native.listToolsets,
  closeToolsetWindow: async (toolsetId: string) => {
    native.toolsetWindows.set(toolsetId, false);
    return { toolsetId, open: false, focused: false };
  },
  setToolbarsMenu: vi.fn().mockResolvedValue(undefined),
  listenForQuitFlushRequest: async (handler: NonNullable<typeof native.quitFlush>) => {
    native.quitFlush = handler;
    return () => { if (native.quitFlush === handler) native.quitFlush = undefined; };
  },
  confirmQuitAfterFlush: native.quit,
  listenForQuitPromptRequest: async (handler: (id: number) => Promise<void>) => {
    native.promptQuit = handler;
    return () => { if (native.promptQuit === handler) native.promptQuit = undefined; };
  },
  listenForQuitSettings: async () => () => {},
  setQuitPromptEnabled: vi.fn().mockResolvedValue(undefined),
  prepareQuitPrompt: native.prepareQuit,
  resumeQuitAfterPrompt: native.resumeQuit,
  confirmPromptedQuit: native.quit,
  reportQuitPromptShowing: native.promptShowing,
  cancelQuit: native.cancelQuit,
  requestQuitAfterClose: native.requestAfterClose
}));
vi.mock("./window-manager/tauriEvents", async (original) => {
  const listen = async (name: string, handler: (event: { payload: unknown }) => void) => {
    const callback = (payload: unknown) => {
      // Model the native queue: only the pending-drain invoke delivers document payloads to React.
      if (name === "chemdraft://open-document" && payload) {
        native.pendingOpenDocuments.push(payload as typeof native.pendingOpenDocuments[number]);
      }
      handler({ payload });
    };
    native.events.set(name, callback);
    return () => { if (native.events.get(name) === callback) native.events.delete(name); };
  };
  return { ...await original<typeof import("./window-manager/tauriEvents")>(),
    listenTauriEvent: listen, listenCurrentWindowEvent: listen };
});
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  isTauri: () => native.suspendUtilities,
  invoke: vi.fn(async (command: string, options?: { suspended?: boolean; path?: string }) => {
    if (command === "take_pending_open_document") return native.drainOpenDocuments();
    if (command === "plugin:path|basename" && options?.path) {
      const pathApi = /^[a-z]:|^\\\\/i.test(options.path) ? win32 : posix;
      return pathApi.basename(options.path);
    }
    if (command === "read_clipboard_payload") return native.clipboardPending ?? { types: [], textItems: [] };
    if (command === "suspend_toolset_windows") {
      if (native.suspendFailure && options?.suspended) throw new Error("Native utility hide refused");
      if (native.suspendPending && options?.suspended) await native.suspendPending;
      if (options?.suspended) {
        if (native.suspensionDepth++ === 0) {
          native.visibilityChanges.push("hide");
          native.suspendedToolsets = [...native.toolsetWindows].filter(([, visible]) => visible).map(([id]) => id);
          for (const id of native.suspendedToolsets) native.toolsetWindows.set(id, false);
        }
      } else if (--native.suspensionDepth === 0) {
        native.visibilityChanges.push("restore");
        for (const id of native.suspendedToolsets) native.toolsetWindows.set(id, true);
      }
    }
    return null;
  })
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: native.picker, save: native.savePicker }));
vi.mock("@tauri-apps/plugin-fs", async (original) => ({
  ...await original<typeof import("@tauri-apps/plugin-fs")>(), readFile: native.readFile, writeTextFile: native.writeFile,
  stat: async () => ({ size: 0 }),
  open: async (path: string) => {
    const bytes = await native.readFile(path);
    let offset = 0;
    return {
      read: async (buffer: Uint8Array) => {
        const count = Math.min(buffer.length, bytes.length - offset);
        buffer.set(bytes.subarray(offset, offset + count));
        offset += count;
        return count;
      },
      close: async () => {}
    };
  }
}));
vi.mock("./plugins/createPluginRuntime", async (original) => {
  const actual = await original<typeof import("./plugins/createPluginRuntime")>();
  return { ...actual, createPluginRuntime: vi.fn(actual.createPluginRuntime) };
});
vi.mock("./plugins/panelBridge", async (original) => {
  const actual = await original<typeof import("./plugins/panelBridge")>();
  return { ...actual, broadcastAnalysisWindowSnapshot: vi.fn().mockResolvedValue(undefined),
    respondToProposalDecision: vi.fn().mockResolvedValue(undefined) };
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** What one dialog row pins: the fixture, how its window opens, what it applies, and what it must leave behind. */
interface ParkedRow {
  name: string;
  fixture: () => ChemDraftDocument;
  settings?: CompoundLayoutSettings;
  open: () => Promise<void>;
  action: () => object;
  /** `before` is the mounted document (movement, selection, Undo); `fixture` is the document the test built, for identity. */
  changed: (document: ChemDraftDocument, before: ChemDraftDocument, fixture: ChemDraftDocument) => void;
  label: string;
  status: string;
  selection: (document: ChemDraftDocument, before: ChemDraftDocument) => string[];
  part?: { kind: "atom"; objectId: string; atomId: string };
}

const CC_SMILES = Molecule.fromSmiles("CC").toIsomericSmiles();

function singleMoleculeDocument(title: string) {
  const empty = createPhase4Document(title);
  return applyPatches(empty, [{ op: "addObject", pageId: empty.pages[0].id,
    object: createNativeSingleBondMolecule(empty, { x: 200, y: 200 }) }]);
}
const molecules = (document: ChemDraftDocument) =>
  document.pages.flatMap(page => page.objects).filter((object): object is MoleculeObject => object.type === "molecule");
const moleculeById = (document: ChemDraftDocument, id: string) => {
  const found = molecules(document).find(object => object.id === id);
  expect(found, `molecule ${id}`).toBeDefined();
  return found!;
};
const smilesOf = (molecule: MoleculeObject) =>
  Molecule.fromSmiles(nativeSingleBondGraphSmiles(molecule.atoms!, molecule.bonds!)).toIsomericSmiles();
/** A neutral CC: two atoms, one single bond, no radicals. */
function expectNeutralCC(molecule: MoleculeObject) {
  expect(molecule.atoms).toHaveLength(2);
  expect(molecule.bonds).toHaveLength(1);
  expect(molecule.bonds![0]!.order).toBe("single");
  for (const atom of molecule.atoms!) {
    expect(atom.element).toBe("C");
    expect(atom.formalCharge).toBe(0);
    expect(atom.markRadicals ?? 0).toBe(0);
  }
  expect(smilesOf(molecule)).toBe(CC_SMILES);
}
/** The molecule in `document` carries the same atoms and bonds, by id, as in `expected`. */
function expectSameGraph(molecule: MoleculeObject, expected: MoleculeObject) {
  expect(molecule.atoms).toHaveLength(expected.atoms!.length);
  expect(molecule.bonds).toHaveLength(expected.bonds!.length);
  for (const atom of expected.atoms!) {
    const found = molecule.atoms!.find(candidate => candidate.id === atom.id);
    expect(found, `atom ${atom.id}`).toBeDefined();
    expect(found!.element).toBe(atom.element);
    expect(found!.formalCharge).toBe(atom.formalCharge);
    expect(found!.markRadicals ?? 0).toBe(atom.markRadicals ?? 0);
  }
  for (const bond of expected.bonds!) {
    const found = molecule.bonds!.find(candidate => candidate.id === bond.id);
    expect(found, `bond ${bond.id}`).toBeDefined();
    expect(found!.order).toBe(bond.order);
    expect(found!.fromAtomId).toBe(bond.fromAtomId);
    expect(found!.toAtomId).toBe(bond.toAtomId);
  }
  expect(smilesOf(molecule)).toBe(smilesOf(expected));
}

/** A molecule's identity, with no positions: each atom by id (element, charge, isotope, radical) and each bond by id (order, endpoints). */
interface GraphIdentity {
  atoms: Record<string, { element: string; formalCharge: number; isotope: number | undefined; markRadicals: number | undefined }>;
  bonds: Record<string, { order: string; fromAtomId: string; toAtomId: string }>;
}
function graphsOf(document: ChemDraftDocument): Record<string, GraphIdentity> {
  return Object.fromEntries(molecules(document).map(molecule => [molecule.id, {
    atoms: Object.fromEntries(molecule.atoms!.map(atom => [atom.id, {
      element: atom.element, formalCharge: atom.formalCharge, isotope: atom.isotope, markRadicals: atom.markRadicals }])),
    bonds: Object.fromEntries(molecule.bonds!.map(bond => [bond.id, {
      order: bond.order, fromAtomId: bond.fromAtomId, toAtomId: bond.toAtomId }]))
  }]));
}
/** The molecule ids of a document as a list, so a repeated id stays visible. */
function moleculeIds(document: ChemDraftDocument): string[] {
  return molecules(document).map(molecule => molecule.id).sort();
}
/** The document holds exactly the reference's molecule ids (as a list), each with the same atoms and bonds by id. */
function expectSameIdentity(document: ChemDraftDocument, reference: ChemDraftDocument) {
  expect(moleculeIds(document)).toEqual(moleculeIds(reference));
  expect(graphsOf(document)).toEqual(graphsOf(reference));
}
/** The one conditions text attached to the reaction arrow of `reference`, resolved once per document snapshot. */
const resolvedConditions = new WeakMap<ChemDraftDocument, Map<string, { id: string; text: string }>>();
function conditionsText(document: ChemDraftDocument, arrowId: string) {
  const known = resolvedConditions.get(document)?.get(arrowId);
  if (known) return known;
  const text = document.pages[0]!.objects.find(object => object.type === "text" &&
    (object as { arrowAttachment?: { kind: string; parentObjectId: string } }).arrowAttachment?.kind === "conditions" &&
    (object as { arrowAttachment?: { kind: string; parentObjectId: string } }).arrowAttachment?.parentObjectId === arrowId);
  expect(text, "conditions text of the arrow").toBeDefined();
  const resolved = text as unknown as { id: string; text: string };
  const perArrow = resolvedConditions.get(document) ?? new Map<string, { id: string; text: string }>();
  perArrow.set(arrowId, resolved);
  resolvedConditions.set(document, perArrow);
  return resolved;
}

function arrowIdOf(snapshot: ChemDraftDocument) {
  return snapshot.pages[0]!.objects.find(object => object.type === "graphic")!.id;
}

const rows: ParkedRow[] = [
  {
    name: "page size",
    fixture: () => singleMoleculeDocument("Untitled"),
    open: async () => { await commandOf("page.setSizeCustom"); },
    action: () => ({ action: "apply", width: 200, height: 300, unit: "mm" }),
    changed: (document, _before, fixture) => {
      expect(document.pages[0]!.layout).toMatchObject({ presetId: "custom", sourceWidth: 200, sourceHeight: 300, sourceUnit: "mm" });
      expectSameIdentity(document, fixture);
      for (const molecule of molecules(document)) expectNeutralCC(molecule);
    },
    label: "Set Custom Page Size",
    status: "Page size: custom 200 × 300 mm",
    selection: (_document, before) => before.selection.objectIds
  },
  {
    name: "spacing",
    fixture: () => {
      let source = createPhase4Document("Spacing source");
      for (let i = 0; i < 3; i++) source = applyPatches(source, [{ op: "addObject", pageId: source.pages[0].id,
        object: createNativeSingleBondMolecule(source, { x: 200 + i * 100, y: 300 }) }]);
      source = selectDocumentObjects(source, source.pages[0].id, source.pages[0].objects.map(o => o.id));
      return arrangeSelectedDocumentObjects(source, "circle", { gap: 100 }).document;
    },
    settings: { enabled: true },
    open: async () => { await commandOf("layout.adjustArrangementSpacing"); },
    action: () => ({ action: "apply", percent: 80 }),
    changed: (document, before, fixture) => {
      const original = molecules(before);
      expect(original).toHaveLength(3);
      const moved = original.some(source => {
        const now = moleculeById(document, source.id);
        return now.x !== source.x || now.y !== source.y;
      });
      expect(moved).toBe(true);
      expectSameIdentity(document, fixture);
      for (const source of original) expectNeutralCC(moleculeById(document, source.id));
      expect(document.selection).toEqual(before.selection);
    },
    label: "Adjust arrangement spacing",
    status: "Spacing adjusted to 80%",
    selection: (_document, before) => before.selection.objectIds
  },
  {
    name: "atom fix",
    fixture: () => problemDocument(problemMolecule("N", Array(4).fill("C"))),
    open: async () => { await act(async () => { await bridge().command(atomProblemCommandId({ objectId: "problem_molecule", atomId: "a0" })); }); },
    action: () => {
      const data = (native.dialogSnapshot as unknown as { data: { targetVersion: number } }).data;
      return { action: "charge", targetVersion: data.targetVersion };
    },
    changed: (document, _before, fixture) => {
      expect(moleculeIds(document)).toEqual(moleculeIds(fixture));
      const now = graphsOf(document)["problem_molecule"]!;
      const was = graphsOf(fixture)["problem_molecule"]!;
      expect(Object.keys(now.atoms).sort()).toEqual(Object.keys(was.atoms).sort());
      expect(Object.keys(now.bonds).sort()).toEqual(Object.keys(was.bonds).sort());
      expect(now.bonds).toEqual(was.bonds);
      const { a0: fixedAtom, ...otherAtoms } = now.atoms;
      const { a0: fixtureAtom, ...fixtureOthers } = was.atoms;
      expect(otherAtoms).toEqual(fixtureOthers);
      expect(fixedAtom).toEqual({ ...fixtureAtom, formalCharge: 1 });
      const molecule = moleculeById(document, "problem_molecule");
      expect(molecule.atoms).toHaveLength(5);
      expect(molecule.bonds).toHaveLength(4);
      expect(molecule.bonds!.every(bond => bond.order === "single")).toBe(true);
      expect(molecule.atoms!.find(atom => atom.id === "a0")!.formalCharge).toBe(1);
      for (const atom of molecule.atoms!.filter(candidate => candidate.id !== "a0")) {
        expect(atom.element).toBe("C");
        expect(atom.formalCharge).toBe(0);
      }
      expect(molecule.atoms!.every(atom => (atom.markRadicals ?? 0) === 0)).toBe(true);
      expect(smilesOf(molecule)).toBe(Molecule.fromSmiles("C[N+](C)(C)C").toIsomericSmiles());
    },
    label: "Set formal charge to +1",
    status: 'Formal charge set to +1 for "N"',
    selection: () => ["problem_molecule"],
    part: { kind: "atom", objectId: "problem_molecule", atomId: "a0" }
  },
  {
    name: "reaction conditions",
    fixture: () => {
      let document = createPhase4Document("Conditions drawing");
      const arrow = createNativeArtLineGraphicObject(document, { x: 100, y: 250 }, { x: 340, y: 250 }, "tool.art.reactionArrow")!;
      document = applyPatches(document, [{ op: "addObject", pageId: document.pages[0].id, object: arrow }]);
      return selectDocumentObjects(document, document.pages[0].id, [arrow.id]);
    },
    settings: { enabled: true, formattedReactionConditions: true },
    open: async () => { await commandOf("arrow.conditions"); },
    action: () => ({ action: "apply", draft: { side: "above", spans: [{ text: "THF", script: "normal" }] } }),
    changed: (document, before) => {
      expect(conditionsText(document, arrowIdOf(before)).text).toBe("THF");
    },
    label: "Edit reaction conditions",
    status: "Reaction conditions saved",
    selection: (document, before) => [conditionsText(document, arrowIdOf(before)).id]
  }
];

function bridge(): ChemDraftAgentBridge {
  return (window as Window & { __CHEMDRAFT_AGENT__: ChemDraftAgentBridge }).__CHEMDRAFT_AGENT__;
}
async function commandOf(commandId: string) {
  await act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
}

describe.each(["macos", "windows", "linux"] as const)("parked tab commits (%s)", (platform: ShortcutPlatform) => {
  beforeAll(async () => {
    expect((await inspectStructureOffThread("smiles", "C")).valid).toBe(true);
  }, 20_000);
  let container: HTMLDivElement;
  let root: Root | undefined;
  let restorePromptProvider: () => void;
  let restoreCapture: (() => void) | undefined;
  const captureOwners = new Map<number, Element>();

  beforeEach(() => {
    restorePromptProvider = setNativePromptProvider(() => new Promise(() => {}));
    vi.clearAllMocks();
    vi.stubGlobal("localStorage", new MemoryStorage());
    saveAskToSaveBeforeQuit(false);
    native.promptShowing.mockResolvedValue(true);
    native.cancelQuit.mockResolvedValue("cancelled");
    native.prepareQuit.mockResolvedValue(true);
    native.resumeQuit.mockResolvedValue(true);
    native.quitId = 0;
    native.suspendFailure = false;
    native.suspendPending = undefined;
    native.clipboardPending = undefined;
    native.requestAfterClose.mockImplementation(async () => { await native.promptQuit!(++native.quitId); });
    vi.mocked(setToolbarsMenu).mockResolvedValue(undefined);
    vi.mocked(broadcastAnalysisWindowSnapshot).mockResolvedValue(undefined);
    vi.mocked(respondToProposalDecision).mockResolvedValue(undefined);
    native.desktop = true;
    native.preferences = {};
    native.dialogSnapshot = undefined;
    native.dialogListener = undefined;
    native.dialogWindowLabel = undefined;
    native.dialogHostId = undefined;
    native.dialogClose.mockReset().mockResolvedValue(undefined);
    // The atom-problem window republishes its snapshot after `ready`; later deliveries must carry it.
    native.dialogPublish.mockReset().mockImplementation(async (_hostId: string, message: DialogMessage) => {
      if (message.type === "snapshot") native.dialogSnapshot = message;
    });
    native.suspendUtilities = false;
    native.suspensionDepth = 0;
    native.visibilityChanges = [];
    native.toolsetWindows.clear();
    native.suspendedToolsets = [];
    native.loadToolsetLayout.mockResolvedValue(undefined);
    native.listToolsets.mockImplementation(async () => [...native.toolsetWindows]
      .map(([toolsetId, open]) => ({ toolsetId, open, focused: false })));
    native.openToolset.mockImplementation(async (toolsetId) => {
      if (!native.suspensionDepth) native.toolsetWindows.set(toolsetId, true);
      return { toolsetId, open: native.toolsetWindows.get(toolsetId) ?? false, focused: false };
    });
    native.session = undefined;
    native.pendingOpenDocuments = [];
    native.drainOpenDocuments.mockReset().mockImplementation(async () => native.pendingOpenDocuments.splice(0));
    native.events.clear();
    native.load.mockImplementation(async () => native.session);
    native.saveSession.mockImplementation(async (value) => { native.session = JSON.parse(JSON.stringify(value)); });
    native.savePicker.mockResolvedValue(null);
    native.writeFile.mockResolvedValue();
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.spyOn(window, "focus").mockImplementation(() => {});
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(async () => {
    restorePromptProvider();
    await act(async () => { root?.unmount(); });
    perfState.current?.stop(); perfState.current = undefined;
    root = undefined;
    restoreCapture?.(); restoreCapture = undefined; captureOwners.clear();
    container?.remove();
    saveCompoundLayoutSettings({ enabled: false });
    window.history.replaceState(null, "", "/");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function mount(initialDocument: ChemDraftDocument, strict = false, shortcutPlatform?: ShortcutPlatform) {
    root = createRoot(container);
    await act(async () => {
      const main = createElement(MainWindow, {
        initialDocument, initialActiveToolCommandId: "tool.select", shortcutPlatform,
        initialPaletteMode: "hidden", initialCrosshairsVisible: false, initialRulersVisible: false, nativePalette: true
      });
      root!.render(strict ? createElement(StrictMode, null, main) : main);
    });
  }
  const command = commandOf;
  async function deliver(type: "ready" | "action", data: unknown) {
    const requestId = crypto.randomUUID();
    await act(async () => { native.dialogListener!({ senderWindowId: native.dialogWindowLabel!, windowLabel: native.dialogWindowLabel!,
      message: { ...native.dialogSnapshot!, type, data, requestId } as DialogMessage }); });
    return requestId;
  }
  async function autosave() {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, DOCUMENT_SESSION_SAVE_DEBOUNCE_MS)); });
    return parseDocumentSessionEnvelope(native.session)!;
  }
  const read = (tabId = "initial") => getAssistantHistoryPort().read(tabId)!;
  const dirtyDot = (tabId = "initial") =>
    container.querySelector(`[data-document-tab-id="${tabId}"] [aria-label="Unsaved changes"]`);
  const status = () => container.querySelector('[role="status"]')?.textContent;
  const canUndo = () => container.querySelector("main")!.dataset.canUndo;
  const tabOrder = () => Array.from(container.querySelectorAll<HTMLElement>("[data-document-tab-id]"))
    .map(element => element.dataset.documentTabId!);

  /** New tab: exactly `initial` plus one added id, which must be the showing tab. */
  async function addTab() {
    await command("document.new");
    const order = tabOrder();
    expect(order).toHaveLength(2);
    expect(order).toContain("initial");
    const added = order.find(id => id !== "initial")!;
    expect(container.querySelector(`[data-document-tab-id="${added}"]`)!.getAttribute("data-active")).toBe("true");
    return { added, order };
  }

  type Saved = NonNullable<ReturnType<typeof parseDocumentSessionEnvelope>> & { tabs: { contents: string }[]; activeTabIndex: number };
  const savedTab = (saved: Saved, order: string[], tabId: string) => saved.tabs[order.indexOf(tabId)]!;

  interface Hooks {
    /** Runs once the fixture is mounted and saved, before the write's `before` is captured. */
    prepared?: (reference: ChemDraftDocument) => Promise<void>;
    afterNew?: (saved: Saved, order: string[]) => void;
    afterWrite?: (saved: Saved, order: string[]) => void;
  }
  /** Write through the dialog into the parked `initial` tab, then return to it and undo. */
  async function parkedWrite(row: ParkedRow, fixture: ChemDraftDocument, hooks: Hooks = {}) {
    if (row.settings) saveCompoundLayoutSettings(row.settings);
    // The identity reference: the fixture itself, before the window mounts and normalizes it.
    const reference = structuredClone(fixture);
    await mount(fixture, false, platform);
    await autosave();
    await hooks.prepared?.(reference);
    const before = structuredClone(read("initial"));
    await row.open();
    await deliver("ready", {});
    native.saveSession.mockClear();
    const { added, order } = await addTab();
    const other = bridge().snapshot().document;
    const afterNew = await autosave() as Saved;
    expect(native.saveSession).toHaveBeenCalled();
    expect(afterNew.tabs).toHaveLength(2);
    expect(afterNew.activeTabIndex).toBe(order.indexOf(added));
    hooks.afterNew?.(afterNew, order);
    native.saveSession.mockClear();
    await deliver("action", row.action());

    // Still showing the added tab; the write went into the parked one.
    expect(container.querySelector(`[data-document-tab-id="${added}"]`)!.getAttribute("data-active")).toBe("true");
    expect(bridge().snapshot().document).toBe(other);
    const parked = structuredClone(read("initial"));
    row.changed(parked, before, reference);
    expect(dirtyDot("initial")).not.toBeNull();
    const saved = await autosave() as Saved;
    expect(native.saveSession).toHaveBeenCalled();
    expect(saved.activeTabIndex).toBe(order.indexOf(added));
    expect(savedTab(saved, order, added)).toMatchObject({ blank: true, dirty: false });
    expect(savedTab(saved, order, "initial")).toMatchObject({ dirty: true, pristine: false });
    row.changed(JSON.parse(savedTab(saved, order, "initial").contents) as ChemDraftDocument, before, reference);
    hooks.afterWrite?.(saved, order);

    // Return: the tab shows what was written, labeled and undoable.
    await command("document.activateTab.initial");
    expect(bridge().snapshot().document).toEqual(parked);
    expect(status()).toBe(row.status);
    expect(bridge().snapshot().file.dirty).toBe(true);
    expect(canUndo()).toBe("true");
    expect(bridge().snapshot().document.selection.objectIds).toEqual(row.selection(parked, before));
    expect(bridge().snapshot().selectedNativeMoleculePart).toEqual(row.part);
    return { before, parked, reference };
  }

  /** Undo the parked write on return, then undo again, then redo. */
  async function undoUndoRedo(row: ParkedRow, written: { before: ChemDraftDocument; parked: ChemDraftDocument; reference: ChemDraftDocument }) {
    const { before, parked, reference } = written;
    await command("edit.undo");
    expect(bridge().snapshot().document).toEqual(before);
    expect(status()).toBe(`Undid ${row.label}`);
    expect(canUndo()).toBe("false");
    await command("edit.undo");
    expect(status()).toBe("Nothing to undo");
    await command("edit.redo");
    row.changed(bridge().snapshot().document, before, reference);
    expect(bridge().snapshot().document).toEqual(parked);
  }

  it.each(rows)("$name: parked write, one labeled undo entry on return", async row => {
    await undoUndoRedo(row, await parkedWrite(row, row.fixture()));
  });

  it("page size on a blank parked tab marks it non-pristine", async () => {
    const pageSize = rows[0]!;
    const written = await parkedWrite(pageSize, createPhase4Document("Untitled"), {
      afterNew: (saved, order) => {
        expect(savedTab(saved, order, "initial")).toMatchObject({ pristine: true, blank: true, dirty: false });
      },
      afterWrite: (saved, order) => {
        expect(savedTab(saved, order, "initial")).toMatchObject({ pristine: false, dirty: true });
      }
    });
    await undoUndoRedo(pageSize, written);
  });

  // --- earlier history and the atom part selection ---

  function installPointerCapture() {
    const proto = Element.prototype as unknown as Record<string, unknown>;
    const saved = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"]
      .map(name => [name, Object.getOwnPropertyDescriptor(proto, name)] as const);
    Object.defineProperty(proto, "setPointerCapture", { configurable: true, writable: true,
      value(this: Element, id: number) { captureOwners.set(id, this); } });
    Object.defineProperty(proto, "releasePointerCapture", { configurable: true, writable: true,
      value(this: Element, id: number) { if (captureOwners.get(id) === this) captureOwners.delete(id); } });
    Object.defineProperty(proto, "hasPointerCapture", { configurable: true, writable: true,
      value(this: Element, id: number) { return captureOwners.get(id) === this; } });
    restoreCapture = () => {
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(proto, name, descriptor); else delete proto[name];
      }
    };
  }
  function installPageGeometry() {
    const canvas = container.querySelector<HTMLElement>(".canvas-region")!;
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) };
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) {
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue(rect);
    }
    vi.spyOn(canvas, "clientWidth", "get").mockReturnValue(792);
    vi.spyOn(canvas, "clientHeight", "get").mockReturnValue(612);
  }
  async function pointer(target: Element, type: string, x: number, y: number) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0,
      buttons: type === "pointerdown" ? 1 : 0, clientX: x, clientY: y });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    await act(async () => target.dispatchEvent(event));
  }
  async function clickFirstAtom(molecule: MoleculeObject) {
    const atom = molecule.atoms![0]!;
    const target = container.querySelector(
      `[data-object-id="${molecule.id}"] [data-hit-target="atom"][data-atom-id="${atom.id}"]`);
    expect(target).not.toBeNull();
    await pointer(target!, "pointerdown", atom.x, atom.y);
    const page = container.querySelector(".page");
    expect(page).not.toBeNull();
    expect(captureOwners.get(1)).toBe(page);
    // Selecting the part re-keys the molecule view, so the element above is detached: release on the live hit target.
    const live = container.querySelector(
      `[data-object-id="${molecule.id}"] [data-hit-target="atom"][data-atom-id="${atom.id}"]`);
    expect(live).not.toBeNull();
    await pointer(live!, "pointerup", atom.x, atom.y);
    // The application's own handlers release the page's capture of pointer 1.
    expect(captureOwners.size).toBe(0);
    expect(bridge().snapshot().selectedNativeMoleculePart).toEqual({ kind: "atom", objectId: molecule.id, atomId: atom.id });
  }

  it("page size keeps earlier history and the atom part selection of the parked tab", async () => {
    const pageSize = rows[0]!;
    let fixture = singleMoleculeDocument("Untitled");
    const original = molecules(fixture)[0]!;
    fixture = selectDocumentObjects(fixture, fixture.pages[0].id, [original.id]);
    const fixtureGraph = graphsOf(fixture)[original.id]!;
    const atomPart = { kind: "atom" as const, objectId: original.id, atomId: original.atoms![0]!.id };
    let beforeDuplicate!: ChemDraftDocument;
    let copyId!: string;
    let copyGraph!: GraphIdentity;

    const { before, parked } = await parkedWrite({ ...pageSize, part: atomPart }, fixture, {
      prepared: async reference => {
        installPointerCapture();
        installPageGeometry();
        expect(read("initial").selection.objectIds).toEqual([original.id]);
        beforeDuplicate = structuredClone(read("initial"));
        await command("layout.duplicate");
        const duplicated = molecules(read("initial"));
        expect(duplicated).toHaveLength(2);
        expectSameGraph(moleculeById(read("initial"), original.id), original);
        const copy = duplicated.find(molecule => molecule.id !== original.id)!;
        expectNeutralCC(copy);
        expect(read("initial").selection.objectIds).toEqual([copy.id]);
        // The copy's graph, by the id Duplicate gave it, before the Page Size write.
        copyId = copy.id;
        const afterDuplicate = graphsOf(read("initial"));
        expect(Object.keys(afterDuplicate).sort()).toEqual([original.id, copyId].sort());
        expect(afterDuplicate[original.id]).toEqual(fixtureGraph);
        copyGraph = afterDuplicate[copyId]!;
        // Page Size must leave the fixture's molecule and the copy Duplicate made, so the reference now holds both.
        reference.pages[0]!.objects.push(structuredClone(copy));

        await clickFirstAtom(moleculeById(read("initial"), original.id));
        expect(read("initial").selection.objectIds).toEqual([original.id]);
      }
    });
    expect(before.selection.objectIds).toEqual([original.id]);

    // The shared procedure has returned to `initial`: the original is the sole selection and the atom part survived.
    const returned = bridge().snapshot().document;
    expect(Object.keys(graphsOf(returned)).sort()).toEqual([original.id, copyId].sort());
    expect(graphsOf(returned)[original.id]).toEqual(fixtureGraph);
    expect(graphsOf(returned)[copyId]).toEqual(copyGraph);
    expectSameGraph(moleculeById(returned, original.id), original);
    expectNeutralCC(moleculeById(returned, copyId));
    expect(returned).toEqual(parked);

    await command("edit.undo");
    expect(bridge().snapshot().document).toEqual(before);
    expect(status()).toBe("Undid Set Custom Page Size");
    expect(canUndo()).toBe("true");
    expect(bridge().snapshot().file.dirty).toBe(true);
    await command("edit.undo");
    expect(bridge().snapshot().document).toEqual(beforeDuplicate);
    expect(status()).toBe("Undid last document change");
    expect(canUndo()).toBe("false");
    expect(bridge().snapshot().file.dirty).toBe(true);
    expect(molecules(bridge().snapshot().document)).toHaveLength(1);
    expectSameGraph(moleculeById(bridge().snapshot().document, original.id), original);
    expect(graphsOf(bridge().snapshot().document)[original.id]).toEqual(fixtureGraph);
    await command("edit.undo");
    expect(status()).toBe("Nothing to undo");
  });
});
