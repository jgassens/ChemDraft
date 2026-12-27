// @vitest-environment jsdom
import { createEmptyDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Workshop3dLayer } from "./Workshop3dLayer";
import { Workshop3dController } from "./useWorkshop3d";

function smallMolecule(index: number): MoleculeObject {
  const x = (index % 100) * 5, y = Math.floor(index / 100) * 5;
  return {
    id: `m${index}`, type: "molecule", x, y, width: 4, height: 4, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "",
    atoms: [{ id: "a", element: "C", x, y, formalCharge: 0 }, { id: "b", element: "C", x: x + 3, y, formalCharge: 0 }],
    bonds: [{ id: "b", fromAtomId: "a", toAtomId: "b", order: "single" }], superatoms: [], rGroups: []
  };
}

// Records every pointer and mouse listener added to or removed from the given targets, until `cleanup`
// puts the original methods back. `added` names each one added; `live` holds those still attached.
function watchPointerListeners(targets: Record<string, EventTarget>, cleanup: (() => void)[]) {
  const added: string[] = [], live: { name: string; type: string; listener: unknown; capture: boolean }[] = [];
  const capture = (options?: boolean | EventListenerOptions) => typeof options === "boolean" ? options : Boolean(options?.capture);
  const find = (name: string, type: string, listener: unknown, options?: boolean | EventListenerOptions) =>
    live.findIndex((entry) => entry.name === name && entry.type === type && entry.listener === listener && entry.capture === capture(options));
  for (const [name, target] of Object.entries(targets)) {
    const { addEventListener: add, removeEventListener: remove } = target;
    cleanup.push(() => Object.assign(target, { addEventListener: add, removeEventListener: remove }));
    target.addEventListener = (type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) => {
      if (/^(pointer|mouse)/.test(type)) {
        added.push(`${type} on ${name}`);
        if (find(name, type, listener, options) < 0) live.push({ name, type, listener, capture: capture(options) });
      }
      add.call(target, type, listener, options);
    };
    target.removeEventListener = (type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) => {
      const index = find(name, type, listener, options);
      if (index >= 0) live.splice(index, 1);
      remove.call(target, type, listener, options);
    };
  }
  return { added, live: () => live.map((entry) => `${entry.type} on ${entry.name}`) };
}

describe("3D Workshop with no model", () => {
  let root: ReturnType<typeof createRoot> | undefined;
  const cleanup: (() => void)[] = [];
  beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    for (const step of cleanup.splice(0)) step();
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  });

  it.each([["as released", false], ["under StrictMode", true]] as const)(
    "adds no pointer work over a page of 5,000 molecules, %s", async (_, strict) => {
    const empty = createEmptyDocument({ pageId: "p" });
    const document = { ...empty, pages: [{ ...empty.pages[0]!, objects: Array.from({ length: 5000 }, (_, i) => smallMolecule(i)) }] };
    const controller = new Workshop3dController();
    controller.sync({
      document, page: document.pages[0]!, selectToolActive: true, paper: { color: "#ffffff", dark: false }, pxPerUnit: 1,
      commit: () => true, setStatus: () => undefined, cancelSpin3d: () => undefined, selectTool: () => true,
      modalDialogOpen: () => false
    });
    const page = window.document.createElement("div");
    window.document.body.append(page);
    cleanup.push(() => { controller.release(); page.remove(); });
    page.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 250, right: 500, bottom: 250, x: 0, y: 0, toJSON: () => ({}) });
    // Everything a pointer event over the page passes through; started after the setup above.
    const { added, live } = watchPointerListeners({
      window, document: window.document, root: window.document.documentElement, body: window.document.body, page
    }, cleanup);
    const event = () => new MouseEvent("pointermove", { bubbles: true, clientX: 20, clientY: 20 });
    const move = (count: number) => {
      const start = performance.now();
      for (let i = 0; i < count; i += 1) page.dispatchEvent(event());
      return performance.now() - start;
    };
    const layer = createElement(Workshop3dLayer, { controller, pageElement: { current: page }, pxPerUnit: 1 });
    const mounted = async (work: () => number) => {
      const host = window.document.createElement("div");
      window.document.body.append(host);
      cleanup.push(() => host.remove());
      root = createRoot(host);
      await act(async () => root!.render(strict ? createElement(StrictMode, null, layer) : layer));
      expect(controller.models()).toHaveLength(0);
      expect(added).toEqual([]);
      const time = work();
      expect(added).toEqual([]);
      await act(async () => root!.unmount());
      root = undefined;
      host.remove();
      expect(live()).toEqual([]);
      return time;
    };
    const ROUNDS = 7, MOVES = 2000;
    move(100);
    await mounted(() => move(100));
    const before: number[] = [], after: number[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      before.push(move(MOVES));
      after.push(await mounted(() => move(MOVES)));
    }
    const [fastestBefore, fastestAfter] = [Math.min(...before), Math.min(...after)];
    console.info(`[workshop3d] ${MOVES.toLocaleString("en-US")} moves over 5,000 molecules, best of ${ROUNDS}: before ${fastestBefore.toFixed(2)} ms, after ${fastestAfter.toFixed(2)} ms`);
    // The two sides alternate, so a slow stretch of the computer hits both; noise only ever adds time,
    // so the smallest sample of each side is the honest one to compare.
    expect(fastestAfter).toBeLessThanOrEqual(fastestBefore * 1.5 + 4);
  });
});
