// @vitest-environment jsdom
import {
  createEmptyDocument, readModel3d, withModel3d, type ChemDraftDocument, type DocumentObject, type Model3dShow, type MoleculeObject
} from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dOptions } from "../../model3d";
import { FakeSession, fakeFirstShape, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import { buildObjectCanvasMenu } from "../../canvasContextMenuModel";
import {
  Workshop3dController, workshop3dSurroundings, WORKSHOP3D_RENEW_COMMAND_ID, WORKSHOP3D_SHOW_BOTH_COMMAND_ID
} from "./useWorkshop3d";

const NS = "http://www.w3.org/2000/svg";
const molecule = (id = "m", x = 100): MoleculeObject => ({
  id, type: "molecule", x, y: 100, width: 52, height: 26, rotation: 0, style: {},
  structureFormat: "molfile-v2000", structure: "",
  atoms: [
    { id: "a", element: "C", x, y: 100, formalCharge: 0 },
    { id: "b", element: "C", x: x + 26, y: 100, formalCharge: 0 },
    { id: "c", element: "O", x: x + 52, y: 100, formalCharge: 0 }
  ],
  bonds: [
    { id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" },
    { id: "bc", fromAtomId: "b", toAtomId: "c", order: "single" }
  ],
  superatoms: [], rGroups: []
});

function setup(objects: DocumentObject[] = [molecule()], selected = ["m"]) {
  const empty = createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "p" });
  let document: ChemDraftDocument = {
    ...empty, pages: [{ ...empty.pages[0]!, objects }], selection: { pageId: "p", objectIds: selected }
  };
  const labels: string[] = [];
  const statuses: string[] = [];
  const sessions: FakeSession[] = [];
  const options: LiveModel3dOptions[] = [];
  const times: ReturnType<typeof manualTime>[] = [];
  let cancelledSpin = 0;
  const controller = new Workshop3dController(asked => {
    options.push(asked);
    const time = manualTime();
    times.push(time);
    return new LiveModel3d({
      ...asked, clock: time.clock, scheduleFrame: time.schedule,
      firstShape: fakeFirstShape(), openPull: fakeOpenPull(sessions), stereoCheck: async () => () => undefined
    });
  });
  const sync = () => controller.sync({
    document, page: document.pages[0]!, enabled: true, paper: { color: "#102030", dark: true }, pxPerUnit: 2,
    commit(update, label) {
      document = update(document);
      labels.push(label);
      sync();
      return true;
    },
    setStatus: message => statuses.push(message), cancelSpin3d: () => { cancelledSpin += 1; }
  });
  sync();
  return {
    controller, sessions, options, times, labels, statuses, sync,
    document: () => document,
    select(ids: string[]) { document = { ...document, selection: { ...document.selection, objectIds: ids } }; sync(); },
    replace(next: ChemDraftDocument) { document = next; sync(); },
    cancelledSpin: () => cancelledSpin
  };
}

type Setup = ReturnType<typeof setup>;
function attach(t: Setup, id = "m") {
  const group = document.createElementNS(NS, "g") as SVGGElement;
  t.controller.attach(id, group);
  return group;
}
async function opened(t: Setup, show: Model3dShow = "3d") {
  if (show === "3d") t.controller.open();
  else t.controller.setShow("m", show);
  attach(t);
  await settle();
  for (const time of t.times) time.frame(0);
  for (const time of t.times) time.frame(LIVE_OPEN_MS + 1);
  t.sessions.forEach(session => session.send({ phase: "ready" }));
  for (const time of t.times) time.frame();
  expect(readModel3d(t.document().pages[0]!.objects[0] as MoleculeObject).status).toBe("current");
}

describe("3D Workshop controller", () => {
  it("opens once per finished action, keeps selection free of writes, and adopts outside records", async () => {
    const t = setup();
    const before = t.document();
    t.controller.end();
    expect(t.document()).toBe(before);
    await opened(t);
    expect(t.labels).toEqual(["Show in 3D"]);
    expect(t.cancelledSpin()).toBe(1);
    expect(t.options[0]?.paper).toEqual({ color: "#102030", dark: true });
    expect(t.options[0]?.pxPerUnit?.()).toBe(2);

    t.select([]);
    expect(t.sessions[0]?.closed).toBe(true);
    expect(t.labels).toHaveLength(1);
    t.select(["m"]);
    expect(t.labels).toHaveLength(1);
    attach(t);
    expect(t.sessions).toHaveLength(1);

    const openedDocument = t.document();
    t.controller.setSetting("style", "stick");
    expect(t.labels).toEqual(["Show in 3D", "Change 3D style"]);
    t.replace(openedDocument);
    expect(t.labels).toHaveLength(2);
    expect((readModel3d(t.document().pages[0]!.objects[0] as MoleculeObject) as { model: { settings: { style: string } } }).model.settings.style)
      .toBe("ball-stick");
  });

  it("ends on a structure change with the outdated record kept and no new write", async () => {
    const t = setup();
    await opened(t);
    const old = t.document().pages[0]!.objects[0] as MoleculeObject;
    const changed = { ...old, atoms: old.atoms.map((atom, index) => index === 0 ? { ...atom, element: "N" } : atom) };
    t.replace({ ...t.document(), pages: [{ ...t.document().pages[0]!, objects: [changed] }] });
    expect(readModel3d(changed).status).toBe("outdated");
    expect(t.sessions[0]?.closed).toBe(true);
    expect(t.controller.model("m")).toBeUndefined();
    expect(t.labels).toHaveLength(1);
    expect(t.statuses.at(-1)).toBe("The molecule changed, so its 3D model was closed");
    expect(t.controller.contextCommands("m").some(command => command.id === WORKSHOP3D_RENEW_COMMAND_ID)).toBe(true);
  });

  it("ends everything without committing an unfinished opening", async () => {
    const t = setup();
    t.controller.open();
    attach(t);
    await settle();
    expect(t.controller.model("m")?.state().phase).toBe("opening");
    t.controller.end();
    expect(t.sessions.every(session => session.closed)).toBe(true);
    expect(t.times.every(time => time.waiting() === 0)).toBe(true);
    expect(t.labels).toEqual([]);
    t.controller.dispose();
  });

  it("keeps only the selected of two models live", async () => {
    const first = molecule("first", 100), second = molecule("second", 400);
    const t = setup([first, second], ["second"]);
    t.controller.open();
    attach(t, "second");
    await settle();
    t.times[0]?.frame(0);
    t.times[0]?.frame(LIVE_OPEN_MS + 1);
    t.sessions[0]?.send({ phase: "ready" });
    t.times[0]?.frame();
    const secondRecord = readModel3d(t.document().pages[0]!.objects[1] as MoleculeObject);
    expect(secondRecord.status).toBe("current");
    t.select(["first"]);
    expect(t.sessions[0]?.closed).toBe(true);
    expect(t.controller.models()).toHaveLength(0);
    t.controller.open();
    attach(t, "first");
    expect(t.controller.models()).toHaveLength(1);
    expect(t.controller.layerModels().map(model => model.id)).toEqual(["first"]);
  });

  it("refuses empty and multiple selections, nonstructures, metals and oversized structures", () => {
    const empty = setup([molecule()], []);
    empty.controller.open();
    expect(empty.statuses.at(-1)).toBe("Select a structure before opening 3D Workshop");
    empty.select(["m", "other"]);
    empty.controller.open();
    expect(empty.statuses.at(-1)).toBe("Select a single structure for 3D Workshop");

    const single = { ...molecule(), atoms: molecule().atoms.slice(0, 1), bonds: [] };
    const notStructure = setup([single]);
    notStructure.controller.open();
    expect(notStructure.statuses.at(-1)).toBe("3D Workshop needs an editable native molecule");

    const metal = { ...molecule(), atoms: molecule().atoms.map((atom, index) => index === 0 ? { ...atom, element: "Pt" } : atom) };
    const withMetal = setup([metal]);
    withMetal.controller.open();
    expect(withMetal.statuses.at(-1)).toContain("3D Workshop can't model Pt");

    const atoms = Array.from({ length: 1000 }, (_, index) => ({ ...molecule().atoms[0]!, id: `a${index}` }));
    const large = { ...molecule(), atoms };
    const oversized = setup([large]);
    oversized.controller.open();
    expect(oversized.statuses.at(-1)).toContain("3D Workshop handles at most 999 atoms");

    const mark: DocumentObject = {
      id: "mark", type: "electron-mark", x: 600, y: 600, width: 18, height: 18, rotation: 0, style: {},
      markKind: "charge", anchor: { kind: "point", point: { x: 609, y: 609 } }, charge: 1
    };
    const uncarried = setup([molecule(), mark], ["m", "mark"]);
    uncarried.controller.open();
    expect(uncarried.statuses.at(-1)).toContain("3D Workshop cannot keep the selected mark");
    expect(uncarried.controller.models()).toHaveLength(0);
  });
});

describe("3D Workshop page contracts", () => {
  it("answers surroundings with other object and model frames, excluding this molecule", async () => {
    const own = molecule("own", 100), other = molecule("other", 400);
    const t = setup([own, other], ["other"]);
    t.controller.open();
    attach(t, "other");
    await settle();
    t.times[0]?.frame(0);
    t.times[0]?.frame(LIVE_OPEN_MS + 1);
    t.sessions[0]?.send({ phase: "ready" });
    t.times[0]?.frame();
    const surroundings = workshop3dSurroundings(t.document().pages[0]!, "other", [{ id: "other", box: { x: 0, y: 0, width: 1, height: 1 } }]);
    expect(surroundings.page).toEqual({ x: 0, y: 0, width: t.document().pages[0]!.width, height: t.document().pages[0]!.height });
    expect(surroundings.taken).toContainEqual({ x: own.x, y: own.y, width: own.width, height: own.height });
    expect(surroundings.taken.some(frame => frame.x === other.x && frame.y === other.y)).toBe(false);
    const passed = t.options[0] as LiveModel3dOptions & { surroundings(): { taken: readonly unknown[] } };
    expect(passed.surroundings().taken.length).toBeGreaterThan(0);
  });

  it("puts 2D, 3D and Both in the shared molecule context menu", async () => {
    const t = setup();
    await opened(t, "both");
    const actions = t.controller.contextCommands("m");
    expect(actions.find(command => command.id === WORKSHOP3D_SHOW_BOTH_COMMAND_ID)?.checked).toBe(true);
    const menu = buildObjectCanvasMenu({ model3dActions: actions, objectIndex: 0, objectCount: 1, targetKind: "object" });
    expect(menu[0]).toEqual({ kind: "title", label: "3D Workshop" });
    expect(menu.slice(1, 4).map(item => item.kind === "command" && item.label)).toEqual(["2D", "3D", "Both"]);
  });

  it("keeps an existing record as a valid record when it is stored again", async () => {
    const t = setup();
    await opened(t);
    const current = t.document().pages[0]!.objects[0] as MoleculeObject;
    const record = readModel3d(current);
    if (record.status !== "current") throw new Error("no record");
    expect(readModel3d(withModel3d(current, record.model)).status).toBe("current");
  });
});
