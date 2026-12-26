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

describe("3D Workshop with no model", () => {
  let root: ReturnType<typeof createRoot> | undefined;
  beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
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
    page.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 250, right: 500, bottom: 250, x: 0, y: 0, toJSON: () => ({}) });
    const added: string[] = [];
    const listen = page.addEventListener.bind(page);
    page.addEventListener = (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      if (type.startsWith("pointer")) added.push(type);
      listen(type, listener, options);
    };
    const event = () => new MouseEvent("pointermove", { bubbles: true, clientX: 20, clientY: 20 });
    const move = (count: number) => {
      const start = performance.now();
      for (let i = 0; i < count; i += 1) page.dispatchEvent(event());
      return performance.now() - start;
    };
    move(100);
    const before = move(1000);
    const host = window.document.createElement("div");
    window.document.body.append(host);
    root = createRoot(host);
    const layer = createElement(Workshop3dLayer, { controller, pageElement: { current: page }, pxPerUnit: 1 });
    await act(async () => root!.render(strict ? createElement(StrictMode, null, layer) : layer));
    const after = move(1000);
    console.info(`[workshop3d] 1,000 moves over 5,000 molecules: before ${before.toFixed(2)} ms, after ${after.toFixed(2)} ms`);
    expect(controller.models()).toHaveLength(0);
    expect(added).toEqual([]);
    // The new path installs no listener at all; this generous bound only catches an accidental per-object walk.
    expect(after).toBeLessThanOrEqual(before * 2 + 10);
    controller.release();
    host.remove();
    page.remove();
  });
});
