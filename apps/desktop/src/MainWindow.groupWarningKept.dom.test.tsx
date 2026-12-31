// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readMainWindowSources } from "./testSupport/mainWindowSources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyAnalysisRun } from "@chemdraft/analysis-core";
import { sourceInterpretation } from "@chemdraft/rdkit-adapter/constants";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { MainWindow } from "./MainWindow";
import { normalizeCommittedDocument, openNativeDocument, selectDocumentObjects } from "./documentWorkflow";
import { MemoryStorage } from "./testSupport/memoryStorage";

/**
 * Delete on the label of a closed group removes the structure the label hid (here carbon-13), which the status line says. The
 * Molecular Inspector's re-analysis that follows the edit is no user action: it must not replace that line, and the notice is
 * also in the warnings list (never stored in the document). The same F-CONH-Cl source as labelDeleteNotice127.test.ts.
 */
const source = `<CDXML><page id="1"><fragment id="2"><n id="3" p="40 70" Element="9"/>
  <n id="5" p="60 60" NodeType="Fragment" BondOrdering="4 10"><t id="6" p="56 63"><s>CONH</s></t>
   <fragment id="7" ConnectionOrder="26 28"><n id="20" p="60 60" Isotope="13"/><n id="21" p="60 40" Element="8"/><n id="24" p="80 70" Element="7"/><b id="22" B="20" E="21" Order="2"/><b id="25" B="20" E="24"/>
    <n id="26" p="40 70" NodeType="ExternalConnectionPoint"/><b id="27" B="26" E="20"/><n id="28" p="100 60" NodeType="ExternalConnectionPoint"/><b id="29" B="28" E="24"/></fragment></n>
  <n id="8" p="100 60" Element="17"/>
  <b id="4" B="3" E="5" BeginAttach="1"/><b id="10" B="5" E="8" EndAttach="2"/></fragment>
  <bracketedgroup id="80" BracketedObjectIDs="8"/></page></CDXML>`;

const host = vi.hoisted(() => ({ analyze: vi.fn(), open: vi.fn(), publish: vi.fn(), cancel: vi.fn() }));
vi.mock("./analysisClient", () => ({ analysisClient: () => ({ analyze: host.analyze, cancel: host.cancel }) }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("./window-manager", async original => ({ ...await original<typeof import("./window-manager")>(), isDesktopRuntime: () => true,
  listToolsetWindowStates: async () => [], openToolsetWindow: vi.fn(async () => ({ open: true })) }));
vi.mock("./plugins/panelBridge", async original => ({ ...await original<typeof import("./plugins/panelBridge")>(),
  openPluginPanelWindow: host.open, broadcastAnalysisWindowSnapshot: host.publish }));

const opened = (): ChemDraftDocument => {
  const document = normalizeCommittedDocument(openNativeDocument(source).document!, { preserveElectronMarks: true });
  const molecule = document.pages[0]!.objects.find(object => object.type === "molecule")!;
  return selectDocumentObjects(document, document.pages[0]!.id, [molecule.id]);
};

let root: Root, container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  host.open.mockResolvedValue(undefined); host.publish.mockResolvedValue(undefined);
  host.analyze.mockImplementation(async (_slot, spec) => emptyAnalysisRun({ runId: crypto.randomUUID(),
    startedAt: "2026-12-30T00:00:00Z", interpretation: sourceInterpretation(spec.format, spec.value), status: "unsupported",
    warnings: [{ code: "test.unsupported", severity: "info", message: "Test result", affectedResultIds: [] }] }));
  window.history.replaceState(null, "", "/?agentBridge=1");
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); delete window.__CHEMDRAFT_AGENT__;
  window.history.replaceState(null, "", "/");
});

const command = async (id: string) => { await act(async () => { await window.__CHEMDRAFT_AGENT__!.command(id); }); };
const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
const statusLine = () => container.querySelector("[data-status-message]")!.textContent ?? "";
const warningsButton = () => container.querySelector<HTMLButtonElement>("[data-open-warnings-button]");
const moleculeOf = () => window.__CHEMDRAFT_AGENT__!.snapshot().document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;

/** `held`: the first Inspector run is one the user started and that has not answered when the label is deleted; the returned function lets it answer. */
async function mountAndDeleteLabel(held = false) {
  let release = () => {};
  let userRun: Promise<void> | undefined;
  await act(async () => root.render(createElement(MainWindow, { initialDocument: opened(), initialActiveToolCommandId: "tool.select",
    initialPaletteMode: "hidden", initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: true })));
  const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
  for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) element.getBoundingClientRect = () => rect;
  // The Inspector opens on the selected molecule and analyzes it.
  if (held) {
    const answer = host.analyze.getMockImplementation()!;
    const gate = new Promise<void>(resolve => { release = resolve; });
    host.analyze.mockImplementationOnce(async (...args: unknown[]) => { await gate; return answer(...args); });
    userRun = Promise.resolve(window.__CHEMDRAFT_AGENT__!.command("analyze.molecularProperties")).then(() => undefined);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  } else await command("analyze.molecularProperties");
  expect(host.analyze).toHaveBeenCalledTimes(1);
  const group = moleculeOf().atoms.find(atom => atom.element === "CONH")!;
  await act(async () => {
    const event = new MouseEvent("pointermove", { bubbles: true, clientX: group.x, clientY: group.y });
    Object.defineProperties(event, { pointerId: { value: 77 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    container.querySelector(".page")!.dispatchEvent(event);
  });
  expect(window.__CHEMDRAFT_AGENT__!.snapshot().hoveredNativeTarget).toMatchObject({ kind: "atom", atomId: group.id });
  await command("edit.deleteHoveredNativeTarget");
  expect(moleculeOf().atoms.find(atom => atom.id === group.id)!.element).toBe("C");
  return { answerUserRun: async () => { release(); await act(async () => { await userRun; }); } };
}

describe("the notice that a group's hidden structure was removed", () => {
  it("stays on the status line when the Inspector re-analyzes", async () => {
    await mountAndDeleteLabel();
    const notice = statusLine();
    expect(notice).toMatch(/^Deleted atom label\. /);
    expect(notice).toContain('group "CONH" (it held an isotope)');
    // The automatic re-analysis after the edit runs (debounced), and does not replace the line.
    await wait(400);
    expect(host.analyze).toHaveBeenCalledTimes(2);
    expect(statusLine()).toBe(notice);
    expect(statusLine()).not.toContain("Analyzed");
    // Nothing is stored in the document.
    expect(JSON.stringify(window.__CHEMDRAFT_AGENT__!.snapshot().document)).not.toContain("the structure stored for a group was removed");
  });

  it("is in the warnings list as one entry", async () => {
    await mountAndDeleteLabel();
    expect(warningsButton()?.textContent).toBe("1 warning");
  });

  it("lists the notice in full, and a user action afterwards replaces the status line as usual", async () => {
    await mountAndDeleteLabel();
    const notice = statusLine();
    await wait(400);
    await act(async () => warningsButton()!.click());
    expect(container.textContent).toContain("the structure stored for a group was removed");
    expect(container.textContent).toContain('group "CONH"');
    await command("edit.undo");
    expect(statusLine()).not.toBe(notice);
    // The list keeps the entry (undo need not remove it).
    expect(warningsButton()?.textContent).toBe("1 warning");
  });

  it("is replaced by an Inspector run the user asks for", async () => {
    await mountAndDeleteLabel();
    expect(statusLine()).toContain('group "CONH"');
    await command("analyze.molecularProperties");
    // The mocked run declines everything, so its status is the run's own warning.
    expect(statusLine()).toBe("Test result");
    expect(warningsButton()?.textContent).toBe("1 warning");
  });

  it("lists the notice under its own heading, naming the molecule, not as a warning of the file's open", async () => {
    await mountAndDeleteLabel();
    await wait(400);
    await act(async () => warningsButton()!.click());
    expect(warningsButton()?.getAttribute("title")).toContain("editing");
    const headings = [...container.querySelectorAll(".open-warnings-heading")].map(heading => heading.textContent);
    expect(headings).toEqual(["Edited Imported CDXML.chemdraft: 1 warning"]);
    expect(container.textContent).not.toMatch(/Opened .* as /);
    expect(container.textContent).not.toContain("Whole file");
    expect(container.textContent).toMatch(/Molecule \(CDXML fragment/);
  });

  it("is not replaced by the answer of an Inspector run the user started before the edit", async () => {
    const { answerUserRun } = await mountAndDeleteLabel(true);
    const notice = statusLine();
    expect(notice).toContain('group "CONH"');
    await answerUserRun();
    expect(statusLine()).toBe(notice);
  });

  it("is told by every hydrogen-bond drawing path through the notice path, never by a plain status write", () => {
    const text = readMainWindowSources();
    expect(text).not.toMatch(/setStatus\(\s*nativeDrawnBondStatus/);
    for (const use of text.matchAll(/nativeDrawnBondStatus\(/g)) {
      const before = text.slice(Math.max(0, use.index! - 900), use.index!);
      expect(before, `a use of nativeDrawnBondStatus at ${use.index}`).toMatch(/setStatusWithNotices\(|placementStatus|drawnStatus = $/);
    }
    expect(text).toContain("setStatusWithNotices(drag.startDocument, bond?.document ?? drag.placementDocument, placementStatus)");
    expect(text).toMatch(/setStatusWithNotices\(sourceDocument, nextDocument,\s*nextDocument === sourceDocument/);
  });
});
