// @vitest-environment jsdom
// 1.2.7 fault 2, follow-up to round 4: a loose sign (one anchored to no atom) that a plugin write or a request write brings
// in charges nothing, and the user is told so. The notice is the opening rule's own line ("A charge or radical sign belongs
// to no atom ..."). A plugin write shows it on the status line; a request write lists it in the warnings list. Each is shown
// once, also when the write enlarges the page.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createEmptyDocument, DocumentObjectSchema,
  type ChemDraftDocument, type ElectronMarkObject, type MoleculeObject
} from "@chemdraft/chem-core";
import type { PluginCommandContext } from "@chemdraft/plugin-api";
import { MainWindow } from "./MainWindow";
import { getAssistantHistoryPort } from "./assistant/historyPort";
import { setDocumentCustomPageSize } from "./documentWorkflow";
import { setNativePromptProvider } from "./nativePrompt";
import type { DesktopPluginRuntime } from "./plugins/createPluginRuntime";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeAll(() => installDomRdkitLoader());
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
const captured = vi.hoisted(() => ({ runtime: undefined as DesktopPluginRuntime | undefined }));
vi.mock("./plugins/createPluginRuntime", async original => {
  const actual = await original<typeof import("./plugins/createPluginRuntime")>();
  return { ...actual, createPluginRuntime: (options: import("./plugins/createPluginRuntime").DesktopPluginRuntimeOptions) => {
    captured.runtime = actual.createPluginRuntime(options); return captured.runtime;
  } };
});
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root, container: HTMLDivElement, restorePrompt: (() => void) | undefined;
beforeEach(() => {
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); restorePrompt?.(); restorePrompt = undefined;
  captured.runtime = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const EXCESS_NOTICE = "N1: its signs show more charge than it saves; the saved charge is kept.";
const LOOSE_NOTICE = "A charge or radical sign belongs to no atom: no atom near it saves a charge or radical it could show. It stays where it is and changes no atom's charge.";
const current = () => getAssistantHistoryPort().read("initial")!;
const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
/** The warnings the window lists, in order. */
async function listedWarnings(): Promise<string[]> {
  const button = container.querySelector<HTMLButtonElement>("[data-open-warnings-button]");
  if (!button) return [];
  if (!container.querySelector("[data-open-warnings-list]")) await act(async () => { button.click(); });
  return [...container.querySelectorAll<HTMLElement>("[data-open-warnings-list] .open-warnings-message")].map(entry => entry.textContent ?? "");
}
const occurrences = (text: string, part: string) => text.split(part).length - 1;

const PAGE = 100;
/** "loose": a + with no atom; "anchored": the N is neutral and its own + is anchored to it; "sent": the N is sent with its +1; "excess": sent with +1 and two + of its own. */
type SignCase = "loose" | "anchored" | "sent" | "excess";
/**
 * An N and a + (no atom anchor) beside it, in one write. With `large`, the write also brings in an object bigger
 * than the page, which the host keeps where it was authored and answers by asking to enlarge the page.
 */
function insertion(pageId: string, large: boolean, how: SignCase) {
  const at = { x: 50, y: 50 };
  const molecule: MoleculeObject = DocumentObjectSchema.parse({ id: "k", type: "molecule", x: at.x, y: at.y, width: 0, height: 0, rotation: 0,
    style: {}, structureFormat: "unknown", structure: "", bonds: [], superatoms: [], rGroups: [],
    atoms: [{ id: "k-n", element: "N", x: at.x, y: at.y, formalCharge: how === "sent" || how === "excess" ? 1 : 0, ...how === "sent" || how === "excess" ? { markCharge: 1 } : {} }] }) as MoleculeObject;
  const loose: ElectronMarkObject = DocumentObjectSchema.parse({ id: "k-loose", type: "electron-mark", markKind: "charge", charge: 1,
    x: at.x - 4, y: at.y - 19, width: 8, height: 8, rotation: 0, style: {},
    ...how === "loose" ? { anchor: { kind: "point", point: { x: at.x, y: at.y - 15 } } }
      : { anchor: { kind: "atom", objectId: "k", atomId: "k-n" }, atomAssociation: "explicit" } }) as ElectronMarkObject;
  const oversized = DocumentObjectSchema.parse({ id: "oversized", type: "plus", x: 0, y: 0, width: 176, height: 184 });
  return { patches: [{ op: "addObject" as const, pageId, object: molecule }, { op: "addObject" as const, pageId, object: loose },
    ...how === "excess" ? [{ op: "addObject" as const, pageId, object: { ...loose, id: "k-second", x: at.x + 11, y: at.y + 11 } }] : [],
    ...large ? [{ op: "addObject" as const, pageId, object: oversized }] : []] };
}

async function mount() {
  const drawing: ChemDraftDocument = setDocumentCustomPageSize(createEmptyDocument(), { width: PAGE, height: PAGE, unit: "css-px" });
  await act(async () => root.render(<MainWindow initialDocument={drawing} shortcutPlatform="macos"
    initialPaletteMode="hidden" initialRulersVisible={false} nativePalette={false} />));
  return { runtime: captured.runtime!, pageId: current().pages[0]!.id };
}

describe.each([false, true])("a sign written by a plugin (page enlarged: %s)", large => {
  const PATHS = ["plugin write", "request write"] as const;

  /** One write of `patches` by a plugin command, by the direct route or as a request; `large` needs the page question. */
  async function write(path: (typeof PATHS)[number], how: SignCase) {
    const prompt = vi.fn(async () => "enlarge");
    restorePrompt = setNativePromptProvider(prompt);
    const { runtime, pageId } = await mount();
    const { patches } = insertion(pageId, large, how);
    const commandId = "plugin.sign.write";
    const handler = async (ctx: PluginCommandContext) => {
      if (path === "plugin write") return ctx.documents.applyPatch!({ reason: "Insert", patch: { op: "batch", patches } });
      const started = await ctx.requests!.begin({ label: "Insert" });
      if (!started.ok) throw new Error(started.error.message);
      const { requestId } = started.value;
      const context = await ctx.requests!.getContext({ requestId });
      if (!context.ok) throw new Error(context.error.message);
      let pageSpace: { pageId: string; decisionId: string } | undefined;
      if (large) {
        const decision = await ctx.requests!.requestPageSpace!({ requestId, pageId, revision: context.value.pages[0]!.revision,
          requiredBounds: { x: -1, y: -1, width: 178, height: 186 } });
        if (!decision.ok || decision.value.outcome === "unanswered") throw new Error(JSON.stringify(decision));
        pageSpace = { pageId, decisionId: decision.value.decisionId };
      }
      const result = await ctx.documents.applyRequestPatch!({ requestId, patch: { op: "batch", patches }, ...(pageSpace ? { pageSpace } : {}),
        expectedStructures: [{ kind: "insertion", opIndex: 0, sourceSmiles: how === "sent" || how === "excess" ? "[NH4+]" : "N" }] });
      await ctx.requests!.end({ requestId });
      return result;
    };
    let result: unknown;
    await act(async () => {
      runtime.registerPlugin({ id: "org.test.signWrite", name: "Sign write", version: "1.0.0", apiVersion: "^0.1.26", entry: "test.js",
        permissions: ["document.read", "selection.read", "document.write", "chemistry.compute"],
        contributes: { commands: [{ id: commandId, title: "Write" }] }
      }, { commandHandlers: { [commandId]: handler } });
      result = await runtime.invokeCommand(commandId);
    });
    for (let round = 0; round < 10; round += 1) await act(async () => { await Promise.resolve(); });
    expect(prompt).toHaveBeenCalledTimes(large ? 1 : 0);
    const after = current();
    expect(after.pages[0]).toMatchObject(large ? { width: 176, height: 184 } : { width: PAGE, height: PAGE });
    return { result, after, atom: (after.pages[0]!.objects.find(object => object.id === "k") as MoleculeObject).atoms[0]!,
      mark: after.pages[0]!.objects.find(object => object.id === "k-loose") };
  }

  it.each(PATHS)("%s: a loose + charges nothing, and the user is told once", async path => {
    const { result, atom, mark } = await write(path, "loose");
    expect(result).toMatchObject(path === "plugin write" ? { applied: true } : { ok: true });
    expect(atom.formalCharge).toBe(0);
    expect(mark).toMatchObject({ atomAssociation: "unresolved" });
    // A direct plugin write tells the user on the status line; a request write lists it in the warnings list.
    if (path === "plugin write") {
      expect(occurrences(status(), LOOSE_NOTICE)).toBe(1);
      expect(await listedWarnings()).toEqual([]);
    } else {
      expect(await listedWarnings()).toEqual([LOOSE_NOTICE]);
    }
  });

  it.each(PATHS)("%s: an N sent with +1 and its own + stays +1, and the user is told nothing", async path => {
    const { atom, mark } = await write(path, "sent");
    expect(atom).toMatchObject({ formalCharge: 1, markCharge: 1 });
    expect(mark).toMatchObject({ atomAssociation: "explicit", anchor: { kind: "atom", objectId: "k", atomId: "k-n" } });
    expect(occurrences(status(), LOOSE_NOTICE)).toBe(0);
    expect(await listedWarnings()).toEqual([]);
  });

  it.each(PATHS)("%s: an N sent with +1 and two + of its own stays +1, and the user is told once that the second shows more than it saves", async path => {
    const { atom } = await write(path, "excess");
    expect(atom).toMatchObject({ formalCharge: 1, markCharge: 1 });
    if (path === "plugin write") expect(occurrences(status(), EXCESS_NOTICE)).toBe(1);
    else expect(await listedWarnings()).toEqual([EXCESS_NOTICE]);
  });

  it("plugin write: a neutral N and its own anchored + in one write make it +1", async () => {
    const { atom, mark } = await write("plugin write", "anchored");
    expect(atom).toMatchObject({ formalCharge: 1, markCharge: 1 });
    expect(mark).toMatchObject({ atomAssociation: "explicit", anchor: { kind: "atom", objectId: "k", atomId: "k-n" } });
    expect(occurrences(status(), LOOSE_NOTICE)).toBe(0);
  });
});
