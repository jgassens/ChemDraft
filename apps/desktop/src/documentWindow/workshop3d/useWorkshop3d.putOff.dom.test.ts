// @vitest-environment jsdom
// The Bond tool's editor made after the window put off a record of the model (a drawing's handle is held) is told that
// the record is still to come, so that a click waits for it instead of being lost when it is stored.
import { createEmptyDocument, readModel3d, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import { LIVE_OPEN_MS, LiveModel3d } from "../../model3d";
import { fakeTools } from "../../model3d/edit/editTestKit";
import { fakeFirstShape, fakeOpenPull, manualTime, settle, type FakeSession } from "../../model3d/liveModelTestKit";
import { Workshop3dController } from "./useWorkshop3d";

vi.mock("../../model3d/edit/pageTools", () => ({ pageEditTools: () => fakeTools().tools }));

const NS = "http://www.w3.org/2000/svg";
const drawing = (): MoleculeObject => ({
  id: "m", type: "molecule", x: 100, y: 100, width: 52, height: 26, rotation: 0, style: {},
  structureFormat: "molfile-v2000", structure: "",
  atoms: [
    { id: "a", element: "C", x: 100, y: 100, formalCharge: 0 },
    { id: "b", element: "C", x: 126, y: 100, formalCharge: 0 },
    { id: "c", element: "O", x: 152, y: 100, formalCharge: 0 }
  ],
  bonds: [
    { id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" },
    { id: "bc", fromAtomId: "b", toAtomId: "c", order: "single" }
  ],
  superatoms: [], rGroups: []
});

function setup() {
  const empty = createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "p" });
  let document: ChemDraftDocument = { ...empty, pages: [{ ...empty.pages[0]!, objects: [drawing()] }], selection: { pageId: "p", objectIds: ["m"] } };
  const labels: string[] = [];
  const sessions: FakeSession[] = [];
  const models: LiveModel3d[] = [];
  const times: ReturnType<typeof manualTime>[] = [];
  const window_ = { drawingHeld: false, editTool: false };
  const controller = new Workshop3dController(asked => {
    const time = manualTime();
    times.push(time);
    const live = new LiveModel3d({
      ...asked, clock: time.clock, scheduleFrame: time.schedule, firstShape: fakeFirstShape(), openPull: fakeOpenPull(sessions),
      stereoCheck: async () => () => undefined
    });
    models.push(live);
    return live;
  });
  const sync = () => controller.sync({
    document, page: document.pages[0]!, selectToolActive: !window_.editTool, paper: { color: "#102030", dark: true }, pxPerUnit: 2,
    drawingHeld: window_.drawingHeld, ...(window_.editTool ? { editToolActive: true } : {}),
    selectTool: () => true, modalDialogOpen: () => false,
    commit(update, label) {
      document = update(document);
      labels.push(label);
      sync();
      return true;
    },
    setStatus: () => {}, statusSerial: () => labels.length, cancelSpin3d: () => {}
  });
  sync();
  return { controller, sessions, times, models, labels, sync, window: window_, document: () => document };
}

describe("3D Workshop, the Bond tool's editor and a record put off for a held handle", () => {
  it("says the record is still to come to an editor made after it was put off, until it is stored (point 3)", async () => {
    const t = setup();
    t.controller.open();
    t.controller.attach("m", globalThis.document.createElementNS(NS, "g") as SVGGElement);
    await settle();
    for (const time of t.times) time.frame(0);
    for (const time of t.times) time.frame(LIVE_OPEN_MS + 1);
    t.sessions.forEach(session => session.converge());
    for (const time of t.times) time.frame();
    expect(readModel3d(t.document().pages[0]!.objects[0] as MoleculeObject).status).toBe("current");
    t.window.drawingHeld = true;
    t.sync();
    t.controller.setSetting("m", "style", "stick");
    expect(t.labels).toEqual(["Show in 3D"]);
    // The Bond tool is chosen while the handle is still held.
    t.window.editTool = true;
    t.sync();
    const editor = (t.models[0] as unknown as { editor: { comingBack(): boolean } }).editor;
    expect(editor.comingBack()).toBe(true);
    t.window.drawingHeld = false;
    t.sync();
    expect(t.labels).toEqual(["Show in 3D", "Change 3D style"]);
  });
});
