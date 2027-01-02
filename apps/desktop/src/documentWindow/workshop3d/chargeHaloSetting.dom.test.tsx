// @vitest-environment jsdom
// "Charge halo" in the 3D Workshop panel: Off takes away the halo behind a charged atom's ball, on the page and in the live
// view, and leaves the sign on the ball; one Undo brings the halo back; a model stored before the setting shows On.
import {
  createEmptyDocument, defaultModel3dSettings, readModel3d, type ChemDraftDocument, type MoleculeObject, type Model3dSettings
} from "@chemdraft/chem-core";
import { planPageSvgRender, type PageSvgElementFragment, type PageSvgFragment } from "@chemdraft/layout-engine";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { LIVE_OPEN_MS, LiveModel3d } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import type { Workshop3dPanelAction, Workshop3dPanelTargetState } from "./panelBridge";
import { Workshop3dBrowserPanel } from "./Workshop3dPanel";
import { Workshop3dController } from "./useWorkshop3d";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NS = "http://www.w3.org/2000/svg";

/** Carbon, carbon and a positively charged oxygen, in a row. */
const charged = (): MoleculeObject => ({
  id: "m", type: "molecule", x: 100, y: 100, width: 52, height: 26, rotation: 0, style: {},
  structureFormat: "molfile-v2000", structure: "",
  atoms: [
    { id: "a", element: "C", x: 100, y: 100, formalCharge: 0 },
    { id: "b", element: "C", x: 126, y: 100, formalCharge: 0 },
    { id: "c", element: "O", x: 152, y: 100, formalCharge: 1 }
  ],
  bonds: [
    { id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" },
    { id: "bc", fromAtomId: "b", toAtomId: "c", order: "single" }
  ],
  superatoms: [], rGroups: []
});

function setup() {
  const empty = createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "p" });
  let document_: ChemDraftDocument = {
    ...empty, pages: [{ ...empty.pages[0]!, objects: [charged()] }], selection: { pageId: "p", objectIds: ["m"] }
  };
  const labels: string[] = [];
  const sessions: FakeSession[] = [];
  const times: ReturnType<typeof manualTime>[] = [];
  const controller = new Workshop3dController(asked => {
    const time = manualTime();
    times.push(time);
    return new LiveModel3d({
      ...asked, clock: time.clock, scheduleFrame: time.schedule,
      firstShape: fakeFirstShape(), openPull: fakeOpenPull(sessions), stereoCheck: async () => () => undefined
    });
  });
  const sync = () => controller.sync({
    document: document_, page: document_.pages[0]!, selectToolActive: true, paper: { color: "#ffffff", dark: false }, pxPerUnit: 2,
    drawingHeld: false, selectTool: () => true, modalDialogOpen: () => false,
    commit(update, label) {
      document_ = update(document_);
      labels.push(label);
      sync();
      return true;
    },
    setStatus: () => undefined, statusSerial: () => labels.length, cancelSpin3d: () => undefined
  });
  sync();
  return {
    controller, labels, times, sessions,
    document: () => document_,
    replace(next: ChemDraftDocument) { document_ = next; sync(); }
  };
}

type Setup = ReturnType<typeof setup>;

async function finish(t: Setup) {
  await settle();
  for (const time of t.times) time.frame(0);
  for (const time of t.times) time.frame(LIVE_OPEN_MS + 1);
  t.sessions.forEach(session => session.converge());
  for (const time of t.times) time.frame();
}

const elementsOf = (fragments: readonly PageSvgFragment[]): PageSvgElementFragment[] =>
  fragments.flatMap(fragment => fragment.kind === "element" ? [fragment, ...elementsOf(fragment.children)] : []);
const isHalo = (tag: string, opacity: unknown, stroke: unknown) => tag === "circle" && String(opacity) === "0.28" && stroke === undefined;

/** The halo circles and the sign of the oxygen, as the page draws the stored model. */
function onPage(t: Setup) {
  const model = elementsOf(planPageSvgRender(t.document().pages[0]!).fragments);
  const texts = model.filter(shape => shape.tag === "text").map(shape => shape.children[0]?.kind === "text" ? shape.children[0].text : "");
  return { halos: model.filter(shape => isHalo(shape.tag, shape.attrs.opacity, shape.attrs.stroke)).length, texts };
}

/** The same, in the live view's group. */
function live(group: SVGGElement) {
  const model = group.querySelector("[data-live-model3d='model']")!;
  const texts = [...model.querySelectorAll("text")].map(text => text.textContent);
  const halos = [...model.querySelectorAll("circle")].filter(circle => isHalo("circle", circle.getAttribute("opacity"), circle.getAttribute("stroke") ?? undefined));
  return { halos: halos.length, texts };
}

const first = (t: Setup) => t.document().pages[0]!.objects[0] as MoleculeObject;
const stored = (t: Setup) => {
  const read = readModel3d(first(t));
  if (read.status !== "current") throw new Error(`the record is ${read.status}`);
  return read.model;
};

describe("the charge halo switch, on the page and in the live view", () => {
  it("takes away the halo and leaves the sign, in one Undo step that brings it back", async () => {
    const t = setup();
    t.controller.open();
    const group = document.createElementNS(NS, "g") as SVGGElement;
    t.controller.attach("m", group);
    await finish(t);
    // A model made today has no entry, and the halo is there.
    expect(stored(t).settings.chargeHalo).toBeUndefined();
    expect(onPage(t).halos).toBe(3);
    expect(live(group).halos).toBe(3);
    expect(onPage(t).texts).toContain("+");
    expect(live(group).texts).toContain("+");

    const before = t.document();
    t.controller.panel.setSetting("m", "chargeHalo", "off");
    await finish(t);
    expect(t.labels.at(-1)).toBe("Change 3D charge halo");
    expect(t.labels.filter(label => label === "Change 3D charge halo")).toHaveLength(1);
    expect(stored(t).settings.chargeHalo).toBe("off");
    // The halo goes, the sign stays, the rest of the model is the same.
    expect(onPage(t)).toEqual({ halos: 0, texts: expect.arrayContaining(["+"]) });
    expect(live(group)).toEqual({ halos: 0, texts: expect.arrayContaining(["+"]) });
    expect(t.controller.panel.snapshot().settings.chargeHalo).toBe("off");

    // Choosing what already holds is no step.
    const steps = t.labels.length;
    t.controller.panel.setSetting("m", "chargeHalo", "off");
    expect(t.labels).toHaveLength(steps);

    // One Undo: the document before the change.
    t.replace(before);
    await finish(t);
    expect(stored(t).settings.chargeHalo).toBeUndefined();
    expect(onPage(t).halos).toBe(3);
    expect(live(group).halos).toBe(3);
    expect(t.controller.panel.snapshot().settings.chargeHalo ?? "on").toBe("on");
  });

  it("does not make an entry of choosing On for a model that has none", async () => {
    const t = setup();
    t.controller.open();
    t.controller.attach("m", document.createElementNS(NS, "g") as SVGGElement);
    await finish(t);
    const steps = t.labels.length;
    const record = first(t);
    t.controller.panel.setSetting("m", "chargeHalo", "on");
    expect(t.labels).toHaveLength(steps);
    expect(first(t)).toBe(record);
  });
});

function state(settings: Partial<Model3dSettings>): Workshop3dPanelTargetState {
  return {
    tabId: "tab", selectedId: "m", live: { phase: "rest", show: "3d", hidesDrawing: true, held: false },
    settings: { ...defaultModel3dSettings, ...settings }, size: 1, show: "3d", modelStatus: "current", status: "", selectToolActive: true
  };
}

async function panel(settings: Partial<Model3dSettings>, onAction: (action: Workshop3dPanelAction) => void = () => undefined) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(Workshop3dBrowserPanel, { state: state(settings), onAction, onClose: () => undefined }));
  });
  const select = () => container.querySelector<HTMLSelectElement>("select[data-setting='chargeHalo']")!;
  const done = async () => { await act(async () => root.unmount()); container.remove(); };
  return { container, select, done };
}

describe("the charge halo row of the panel", () => {
  it("shows On for a model stored before the setting, and what is stored otherwise", async () => {
    for (const [settings, shown] of [[{}, "on"], [{ chargeHalo: "on" }, "on"], [{ chargeHalo: "off" }, "off"]] as const) {
      const p = await panel(settings);
      expect(p.select().value).toBe(shown);
      expect(p.select().selectedOptions[0]?.textContent).toBe(shown === "on" ? "On" : "Off");
      await p.done();
    }
  });

  it("is a labeled choice of On and Off right after Atom labels, reached like the rows around it", async () => {
    const p = await panel({});
    const fields = [...p.container.querySelectorAll<HTMLLabelElement>("label.workshop3d-field")];
    const titles = fields.map(field => field.querySelector("span")?.textContent);
    expect(titles.indexOf("Charge halo")).toBe(titles.indexOf("Atom labels") + 1);
    const field = fields[titles.indexOf("Charge halo")]!;
    expect(field.querySelector("select")).toBe(p.select());
    expect(p.select().className).toBe(fields[titles.indexOf("Atom labels")]!.querySelector("select")!.className);
    expect([...p.select().options].map(option => [option.value, option.textContent])).toEqual([["on", "On"], ["off", "Off"]]);
    expect(p.select().disabled).toBe(false);
    // Tab order is document order, and nothing in the row takes another tabindex.
    expect(p.select().tabIndex).toBe(0);
    await p.done();
  });

  it("sends the choice to the document once, as a setting", async () => {
    const onAction = vi.fn();
    const p = await panel({}, onAction);
    await act(async () => {
      p.select().value = "off";
      p.select().dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onAction.mock.calls.filter(([action]) => action.kind === "setting")).toEqual([
      [expect.objectContaining({ kind: "setting", key: "chargeHalo", value: "off", tabId: "tab", moleculeId: "m" })]
    ]);
    await p.done();
  });
});
