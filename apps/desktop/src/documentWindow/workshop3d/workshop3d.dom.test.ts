// @vitest-environment jsdom
import {
  createEmptyDocument, MODEL3D_KEY, readModel3d, withModel3d, withoutModel3d, type ChemDraftDocument, type DocumentObject, type Model3dShow,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { pageFitObjectVisualBounds } from "@chemdraft/document-workflow-core";
import { moleculeDrawnBounds, planPageSvgRender, storedModel3dOnPage } from "@chemdraft/layout-engine";
import { storedModel3dMolecule } from "@chemdraft/layout-engine/testing";
import { describe, expect, it } from "vitest";
import { LIVE_OPEN_MS, LiveModel3d, type LiveModel3dOptions } from "../../model3d";
import type { FirstModel3dShapeOptions } from "../../model3d/firstShape";
import { FakeSession, fakeFirstShape, fakeOpenPull, manualTime, settle } from "../../model3d/liveModelTestKit";
import { buildObjectCanvasMenu } from "../../canvasContextMenuModel";
import {
  MAKING_SHAPE_STATUS, NOT_FINISHED_STATUS, OUTDATED_STATUS, PAST_PAGE_STATUS, SETTLING_SHAPE_STATUS, Workshop3dController, statusWriteCounter,
  workshop3dSurroundings, WORKSHOP3D_RENEW_COMMAND_ID, WORKSHOP3D_SHOW_2D_COMMAND_ID, WORKSHOP3D_SHOW_3D_COMMAND_ID, WORKSHOP3D_SHOW_BOTH_COMMAND_ID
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

function setup(objects: DocumentObject[] = [molecule()], selected = ["m"], counter?: ReturnType<typeof statusWriteCounter>) {
  const empty = createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "p" });
  let document: ChemDraftDocument = {
    ...empty, pages: [{ ...empty.pages[0]!, objects }], selection: { pageId: "p", objectIds: selected }
  };
  const labels: string[] = [];
  const statuses: string[] = [];
  const sessions: FakeSession[] = [];
  /** Every shape asked of the engine: a new shape is one more. */
  const shapes: FirstModel3dShapeOptions[] = [];
  const options: LiveModel3dOptions[] = [];
  const times: ReturnType<typeof manualTime>[] = [];
  let cancelledSpin = 0;
  /** What the window would answer, for a test to change. */
  const window_ = {
    selectTool: true, canSelect: true, modal: false, commit: "store" as "store" | "refuse" | "throw",
    /** A drawing handle or the Rotate box is held. */
    drawingHeld: false
  };
  const controller = new Workshop3dController(asked => {
    options.push(asked);
    const time = manualTime();
    times.push(time);
    return new LiveModel3d({
      ...asked, clock: time.clock, scheduleFrame: time.schedule,
      firstShape: fakeFirstShape({ calls: shapes }), openPull: fakeOpenPull(sessions), stereoCheck: async () => () => undefined
    });
  });
  const paper = { color: "#102030", dark: true };
  const sync = () => controller.sync({
    document, page: document.pages[0]!, selectToolActive: window_.selectTool, paper, pxPerUnit: 2, drawingHeld: window_.drawingHeld,
    selectTool: () => {
      if (!window_.canSelect) return false;
      window_.selectTool = true;
      return true;
    },
    modalDialogOpen: () => window_.modal,
    commit(update, label) {
      if (window_.commit === "refuse") return false;
      if (window_.commit === "throw") throw new Error("Disk full.");
      document = update(document);
      labels.push(label);
      sync();
      return true;
    },
    setStatus: message => { counter?.write(message); statuses.push(message); },
    statusSerial: counter ? counter.serial : () => statuses.length, cancelSpin3d: () => { cancelledSpin += 1; }
  });
  sync();
  return {
    controller, sessions, shapes, options, times, labels, statuses, sync, window: window_,
    document: () => document,
    select(ids: string[]) { document = { ...document, selection: { ...document.selection, objectIds: ids } }; sync(); },
    replace(next: ChemDraftDocument) { document = next; sync(); },
    cancelledSpin: () => cancelledSpin,
    /** An edit lands in the document and no sync has seen it. */
    land(next: ChemDraftDocument) { document = next; }
  };
}

type Setup = ReturnType<typeof setup>;
function attach(t: Setup, id = "m") {
  const group = document.createElementNS(NS, "g") as SVGGElement;
  t.controller.attach(id, group);
  return group;
}
/** Runs every opening to its end. */
async function finish(t: Setup) {
  await settle();
  for (const time of t.times) time.frame(0);
  for (const time of t.times) time.frame(LIVE_OPEN_MS + 1);
  t.sessions.forEach(session => session.converge());
  for (const time of t.times) time.frame();
}
const first = (t: Setup) => t.document().pages[0]!.objects[0] as MoleculeObject;
const stored = (t: Setup) => {
  const read = readModel3d(first(t));
  if (read.status !== "current") throw new Error(`the record is ${read.status}`);
  return read.model;
};
async function opened(t: Setup, show: Model3dShow = "3d") {
  if (show === "3d") t.controller.open();
  else t.controller.setShow("m", show);
  attach(t);
  await finish(t);
  expect(readModel3d(first(t)).status).toBe("current");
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
    t.controller.setSetting("m", "style", "stick");
    expect(t.labels).toEqual(["Show in 3D", "Change 3D style"]);
    t.replace(openedDocument);
    expect(t.labels).toHaveLength(2);
    expect((readModel3d(t.document().pages[0]!.objects[0] as MoleculeObject) as { model: { settings: { style: string } } }).model.settings.style)
      .toBe("ball-stick");
  });

  it("sends every panel setting and size to the model and record, only shows a moving slider, and follows undo", async () => {
    const t = setup();
    await opened(t);
    const choices = [
      ["style", "stick"], ["look", "glossy"], ["hydrogens", "polar"], ["atomLabels", "heteroatoms"],
      ["background", "card"], ["chargeHalo", "off"]
    ] as const;
    for (const [key, value] of choices) {
      t.controller.panel.setSetting("m", key, value);
      expect(stored(t).settings[key]).toBe(value);
      expect(t.controller.panel.snapshot().settings[key]).toBe(value);
    }
    const moving = t.document();
    const shown = t.controller.panel.snapshot();
    t.controller.panel.preview("m", "perspective", 0.3);
    t.controller.panel.preview("m", "perspective", 0.7);
    t.controller.panel.preview("other", "perspective", 0.9);
    expect(t.document()).toBe(moving);
    // A preview only draws: the panel's state is the stored one, the same object, and nothing is published.
    expect(t.controller.panel.snapshot()).toBe(shown);
    expect(t.controller.panel.snapshot().settings.perspective).toBe(stored(t).settings.perspective);
    t.controller.panel.setSetting("m", "perspective", 0.7);
    expect(stored(t).settings.perspective).toBe(0.7);
    expect(t.labels.filter(label => label === "Change 3D perspective")).toHaveLength(1);

    const center = stored(t).view.offset;
    t.controller.panel.setSize("m", 1.5);
    expect(stored(t).view.offset).toEqual(center);
    expect(t.controller.panel.snapshot().size).toBe(1.5);
    const beforeUndo = t.document();
    t.controller.panel.setSetting("m", "style", "wireframe");
    t.replace(beforeUndo);
    expect(t.controller.panel.snapshot().settings.style).toBe("stick");
  });

  it.each(["another selection", "another tool", "a deleted molecule"] as const)(
    "writes nothing of a slider that was not let go when its model ends with %s", async how => {
      const t = setup([molecule(), molecule("other", 400)]);
      await opened(t);
      t.controller.panel.preview("m", "perspective", 0.8);
      const before = first(t);
      const labels = t.labels.length;
      if (how === "another selection") t.select(["other"]);
      else if (how === "another tool") {
        t.window.selectTool = false;
        t.sync();
      } else t.replace({ ...t.document(), pages: [{ ...t.document().pages[0]!, objects: [molecule("other", 400)] }] });
      t.controller.panel.setSetting("m", "perspective", 0.8);
      if (how === "another tool") expect(first(t)).toBe(before);
      expect(t.labels).toHaveLength(labels);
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
    // Said once: the drawing shows, and the menu updates the model.
    expect(t.statuses.at(-1)).toBe(OUTDATED_STATUS);
    expect(t.statuses.filter(status => status === OUTDATED_STATUS)).toHaveLength(1);
    t.replace({ ...t.document() });
    expect(t.statuses.filter(status => status === OUTDATED_STATUS)).toHaveLength(1);
    expect(t.controller.contextCommands("m").some(command => command.id === WORKSHOP3D_RENEW_COMMAND_ID)).toBe(true);
    expect(t.controller.panel.snapshot()).toMatchObject({ modelStatus: "outdated", show: "2d" });
  });

  it("signals a change of the selected molecule whose stored model is shown in 2D", () => {
    const t = setup([storedModel3dMolecule("caffeine", { id: "m", show: "2d" })]);
    const revision = t.controller.snapshot();
    t.sync();
    expect(t.controller.snapshot()).toBe(revision);
    changeStructure(t);
    expect(t.controller.snapshot()).toBeGreaterThan(revision);
    expect(t.controller.panel.snapshot().modelStatus).toBe("outdated");

    const beforeRemoval = t.controller.snapshot();
    t.replace({ ...t.document(), pages: [{ ...t.document().pages[0]!, objects: [withoutModel3d(first(t))] }] });
    expect(t.controller.snapshot()).toBeGreaterThan(beforeRemoval);
    expect(t.controller.panel.snapshot().modelStatus).toBe("none");

    const plain = setup();
    const plainRevision = plain.controller.snapshot();
    changeStructure(plain);
    expect(plain.controller.snapshot()).toBe(plainRevision);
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
    t.controller.release();
  });

  it("keeps only the selected of two models live", async () => {
    const first = molecule("first", 100), second = molecule("second", 400);
    const t = setup([first, second], ["second"]);
    t.controller.open();
    attach(t, "second");
    await settle();
    t.times[0]?.frame(0);
    t.times[0]?.frame(LIVE_OPEN_MS + 1);
    t.sessions[0]?.converge();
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

  it("refuses empty and multiple selections, nonstructures, metals and oversized structures", async () => {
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
    expect(withMetal.controller.panel.snapshot().status).toContain("3D Workshop can't model Pt");
    withMetal.window.selectTool = false;
    withMetal.sync();
    expect(withMetal.controller.panel.snapshot().status).toBe("");
    withMetal.window.selectTool = true;
    withMetal.sync();
    expect(withMetal.controller.panel.snapshot().status).toBe("");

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
    // A mark on one of the molecule's own atoms goes with it: that selection opens its model. Recorded explicit, as the
    // charge tool records it (1.2.7: only an explicit atom link owns a sign).
    const ownMark: DocumentObject = { ...mark, x: 143, y: 82, anchor: { kind: "atom", objectId: "m", atomId: "c" }, atomAssociation: "explicit" };
    const own = setup([molecule(), ownMark], ["m", "mark"]);
    const before = own.document();
    own.controller.open();
    attach(own);
    await settle();
    expect(own.statuses.join(" ")).not.toContain("cannot keep the selected mark");
    expect(own.controller.models()).toHaveLength(1);
    expect(own.document().pages).toEqual(before.pages);
  });
});

describe("3D Workshop page contracts", () => {
  it("answers surroundings with what the page paints beside this molecule", async () => {
    const own = molecule("own", 100), other = molecule("other", 400);
    const t = setup([own, other], ["other"]);
    t.controller.open();
    attach(t, "other");
    await finish(t);
    const page = t.document().pages[0]!;
    const surroundings = workshop3dSurroundings(page, "other", [{ id: "other", box: { x: 0, y: 0, width: 1, height: 1 } }]);
    expect(surroundings.page).toEqual({ x: 0, y: 0, width: page.width, height: page.height });
    expect(surroundings.taken).toEqual([pageFitObjectVisualBounds(own, page.objects)]);
    expect(t.options[0]!.surroundings!().taken).toEqual(surroundings.taken);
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

describe("3D Workshop in a window that takes its layer down and puts it back", () => {
  /** What StrictMode does to a ref and an effect: detach, let go, attach again. */
  const remount = (t: Setup) => {
    t.controller.attach("m", null);
    t.controller.release();
    attach(t);
  };

  it("keeps the request until it is carried out", async () => {
    const t = setup();
    t.controller.open();
    attach(t);
    remount(t);
    await finish(t);
    expect(stored(t).show).toBe("3d");
    expect(t.labels).toEqual(["Show in 3D"]);
    expect(t.controller.models()).toHaveLength(1);
    expect(t.sessions.filter(session => !session.closed)).toHaveLength(1);
    // Carried out: a later remount shows the stored model and writes nothing.
    remount(t);
    await finish(t);
    expect(t.labels).toHaveLength(1);
  });

  it("keeps a request for a new model too", async () => {
    const t = setup();
    await opened(t);
    const old = first(t);
    const changed = { ...old, atoms: old.atoms.map((atom, index) => index === 0 ? { ...atom, element: "N" } : atom) };
    t.replace({ ...t.document(), pages: [{ ...t.document().pages[0]!, objects: [changed] }] });
    t.controller.renew("m");
    attach(t);
    remount(t);
    await finish(t);
    expect(readModel3d(first(t)).status).toBe("current");
    expect(t.labels).toEqual(["Show in 3D", "Update 3D model"]);
  });
});

describe("3D Workshop from any tool and beside dialogs", () => {
  it("changes to the Select tool and opens; choosing another tool then leaves the model still", async () => {
    const t = setup();
    t.window.selectTool = false;
    t.sync();
    t.controller.open();
    expect(t.window.selectTool).toBe(true);
    attach(t);
    t.sync();
    await finish(t);
    expect(stored(t).show).toBe("3d");
    t.window.selectTool = false;
    t.sync();
    expect(t.controller.models()).toHaveLength(0);
    expect(t.controller.layerModels()).toEqual([]);
    expect(stored(t).show).toBe("3d");
  });

  it("asks for nothing when the Select tool can't be chosen", () => {
    const t = setup();
    t.window.selectTool = false;
    t.window.canSelect = false;
    t.sync();
    t.controller.open();
    expect(t.controller.models()).toHaveLength(0);
    expect(t.controller.layerModels()).toEqual([]);
  });

  it("says why behind a modal dialog, and comes back when it closes", async () => {
    const t = setup();
    await opened(t);
    t.window.modal = true;
    t.controller.dialogsChanged();
    expect(t.sessions.every(session => session.closed)).toBe(true);
    expect(t.controller.models()).toHaveLength(0);
    t.controller.open();
    expect(t.statuses.at(-1)).toBe("Answer the open dialog first, then use 3D Workshop");
    t.controller.invoke(WORKSHOP3D_SHOW_BOTH_COMMAND_ID);
    expect(t.statuses.at(-1)).toBe("Answer the open dialog first, then use 3D Workshop");
    t.window.modal = false;
    t.controller.dialogsChanged();
    attach(t);
    expect(t.controller.models()).toHaveLength(1);
    expect(t.labels).toHaveLength(1);
  });
});

describe("3D Workshop menu choices", () => {
  const ids = (t: Setup, id = "m") => t.controller.contextCommands(id).map(command => command.id);
  const checked = (t: Setup) => t.controller.contextCommands("m").filter(command => command.checked).map(command => command.title);
  const changeElement = (t: Setup) => {
    const old = first(t);
    const changed = { ...old, atoms: old.atoms.map((atom, index) => index === 0 ? { ...atom, element: "N" } : atom) };
    t.replace({ ...t.document(), pages: [{ ...t.document().pages[0]!, objects: [changed] }] });
  };

  it("leaves them out with several objects selected", () => {
    const t = setup([molecule(), molecule("other", 400)], ["m", "other"]);
    expect(ids(t)).toEqual([]);
    expect(ids(t, "other")).toEqual([]);
  });

  it("checks what is shown of an out-of-date model, and offers the update instead of making it", async () => {
    const t = setup();
    await opened(t);
    changeElement(t);
    expect(checked(t)).toEqual(["2D"]);
    expect(ids(t)).toContain(WORKSHOP3D_RENEW_COMMAND_ID);
    const before = t.document();
    t.controller.invoke(WORKSHOP3D_SHOW_3D_COMMAND_ID, "m");
    expect(t.document()).toBe(before);
    expect(t.controller.models()).toHaveLength(0);
    expect(t.statuses.at(-1)).toContain("Make a new 3D model");
  });

  it("says why there is nothing to renew", async () => {
    const t = setup();
    t.controller.renew("m");
    expect(t.statuses.at(-1)).toBe("This molecule has no 3D model yet");
    await opened(t);
    t.controller.renew("m");
    expect(t.statuses.at(-1)).toBe("This 3D model is up to date");
    expect(t.labels).toHaveLength(1);
  });
});

describe("3D Workshop when the drawing refuses a change", () => {
  it.each([
    ["refuse", "Change 3D style was not kept: the drawing couldn\u2019t be changed."],
    ["throw", "Change 3D style was not kept: Disk full."]
  ] as const)("goes back to what the document holds (%s)", async (how, message) => {
    const t = setup();
    await opened(t);
    const before = t.document();
    t.window.commit = how;
    t.controller.setSetting("m", "style", "stick");
    expect(t.document()).toBe(before);
    expect(t.statuses.at(-1)).toBe(message);
    expect(t.controller.panel.snapshot().settings.style).toBe("ball-stick");
    expect(t.controller.model("m")?.state()).toMatchObject({ phase: "rest", show: "3d" });
    expect(t.controller.model("m")?.standInRecord()?.settings.style).toBe("ball-stick");
  });

  it.each([["Disk full", "Disk full."], ["Disk full.", "Disk full."], ["Disk full...", "Disk full."], ["Disk full. ", "Disk full."]] as const)(
    "ends what it says with exactly one full stop, whatever the reason ends in (%j)", async (reason, said) => {
      const t = setup();
      await opened(t);
      // The drawing throws this reason at the next write: `setup`'s commit reads the answer first.
      const answer = Object.getOwnPropertyDescriptor(t.window, "commit")!;
      Object.defineProperty(t.window, "commit", { configurable: true, get: () => { throw new Error(reason); } });
      try {
        t.controller.setSetting("m", "style", "stick");
      } finally {
        Object.defineProperty(t.window, "commit", answer);
      }
      expect(t.statuses.at(-1)).toBe(`Change 3D style was not kept: ${said}`);
    });

  it("says why an unreadable model can't be shown with exactly one full stop before what to do", () => {
    const unreadable: MoleculeObject = {
      ...molecule(), compatibility: { unknown: { [MODEL3D_KEY]: { kind: "something else" } }, warnings: [] }
    };
    const read = readModel3d(unreadable);
    expect(read.status).toBe("unreadable");
    // The reason itself ends in a full stop.
    expect((read as { reason: string }).reason.endsWith(".")).toBe(true);
    const t = setup([unreadable]);
    t.controller.setShow("m", "3d");
    const said = t.statuses.at(-1)!;
    expect(said).toMatch(/^This 3D model can\u2019t be read: .+[^.]\. Choose \u201cMake a new 3D model\u201d to replace it\.$/);
    expect(said).not.toMatch(/\.\s*\./);
  });

  it("returns a refused opening to the drawing", async () => {
    const t = setup();
    t.window.commit = "refuse";
    t.controller.open();
    attach(t);
    await finish(t);
    expect(readModel3d(first(t)).status).toBe("none");
    expect(t.controller.model("m")?.state()).toMatchObject({ phase: "2d", hidesDrawing: false });
    expect(t.controller.layerModels()[0]).toMatchObject({ hidesDrawing: false, hidesStoredModel: false });
    expect(t.statuses.at(-1)).toContain("was not kept");
  });
});

describe("3D Workshop painting", () => {
  it("fades a model as much as the page fades its stored model", async () => {
    const faded = { ...molecule(), style: { opacity: 0.4 } };
    const t = setup([faded]);
    t.controller.open();
    const group = attach(t);
    await finish(t);
    const onPage = planPageSvgRender(t.document().pages[0]!).fragments
      .find(fragment => fragment.attrs["data-model3d-style"] !== undefined);
    expect(onPage?.attrs.opacity).toBe(0.4);
    expect(group.querySelector("[data-live-model3d='model']")?.getAttribute("opacity")).toBe("0.4");
  });

  it("hides the marks of the drawing for as long as it hides the drawing, the opening included", async () => {
    const mark: DocumentObject = {
      id: "mark", type: "electron-mark", x: 143, y: 82, width: 18, height: 18, rotation: 0, style: {},
      markKind: "charge", anchor: { kind: "atom", objectId: "m", atomId: "c" }, charge: 1
    };
    const t = setup([molecule(), mark]);
    t.controller.open();
    attach(t);
    await settle();
    t.times[0]?.frame(0);
    t.times[0]?.frame(1);
    const opening = t.controller.layerModels()[0]!;
    expect(t.controller.model("m")?.state().phase).toBe("opening");
    expect(opening.hidesDrawing).toBe(true);
    expect(opening.hiddenMarkIds).toEqual(["mark"]);
  });
});

/** An edit that changes the structure: the stored model is out of date after it. */
function changeStructure(t: Setup) {
  const old = first(t);
  const changed = { ...old, atoms: old.atoms.map((atom, index) => index === 0 ? { ...atom, element: "N" } : atom) };
  t.replace({ ...t.document(), pages: [{ ...t.document().pages[0]!, objects: [changed] }] });
}

describe("3D Workshop beside other models", () => {
  it("counts another molecule in Both as two taken areas, its drawing and its model, so the gap between is free", () => {
    const own = molecule("m", 100);
    const other = storedModel3dMolecule("caffeine", { id: "other", x: 500, show: "both" });
    const empty = createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "p" });
    const page = { ...empty.pages[0]!, objects: [own, other] };
    const { taken } = workshop3dSurroundings(page, "m");
    const model = storedModel3dOnPage(page)!.models.get(other)!.bounds;
    expect(taken).toHaveLength(2);
    expect(taken).toContainEqual(model);
    const drawingAlone = withoutModel3d(other);
    expect(taken).toContainEqual(pageFitObjectVisualBounds(drawingAlone, [own, drawingAlone]));
    // Two areas, not one around both: the gap between the drawing and its model is free.
    expect(model.y + model.height).toBeLessThan(moleculeDrawnBounds(other)!.y);
    // Alone, the model is the one area, measured as painted.
    const alone = storedModel3dMolecule("caffeine", { id: "other", x: 500 });
    const lonePage = { ...page, objects: [own, alone] };
    expect(workshop3dSurroundings(lonePage, "m").taken).toEqual([storedModel3dOnPage(lonePage)!.models.get(alone)!.bounds]);
  });
});

describe("3D Workshop renewals", () => {
  /** A current record the engine can't take up: one hydrogen more than the structure has. */
  function displayOnlyPage(t: Setup) {
    const record = stored(t);
    const odd = {
      ...structuredClone(record), atoms: [...record.atoms, { element: "C", parent: 0 }],
      bonds: [...record.bonds, [0, record.atoms.length, "single"]], coords3d: [...record.coords3d, 1, 1, 1]
    } as typeof record;
    const shown = withModel3d(first(t), odd);
    expect(readModel3d(shown).status).toBe("current");
    return { ...t.document(), pages: [{ ...t.document().pages[0]!, objects: [shown] }] };
  }

  it("offers a new model for a record shown but not changed, and makes it instead of calling it up to date", async () => {
    const t = setup();
    await opened(t);
    t.select([]);
    t.replace(displayOnlyPage(t));
    // Not live: judged from the record.
    expect(t.controller.contextCommands("m").some(command => command.id === WORKSHOP3D_RENEW_COMMAND_ID)).toBe(true);
    t.select(["m"]);
    attach(t);
    t.times.forEach(time => time.frame());
    expect(t.controller.model("m")?.state().displayOnly).toBe(true);
    expect(t.controller.contextCommands("m").some(command => command.id === WORKSHOP3D_RENEW_COMMAND_ID)).toBe(true);
    t.controller.renew("m");
    expect(t.statuses.at(-1)).not.toBe("This 3D model is up to date");
    await finish(t);
    expect(t.labels.at(-1)).toBe("Update 3D model");
    expect(readModel3d(first(t)).status).toBe("current");
    expect(t.controller.model("m")?.state().displayOnly).toBeUndefined();
  });

  it.each([["before the model is attached", false], ["while it is prepared", true]] as const)(
    "joins 3D or Both chosen while an out-of-date model is remade (%s)", async (_, attached) => {
    const t = setup();
    await opened(t);
    changeStructure(t);
    t.controller.renew("m");
    if (attached) {
      attach(t);
      expect(t.controller.model("m")?.state().renewing).toBe(true);
    }
    const before = t.labels.length;
    t.controller.setShow("m", "both");
    // Not refused as out of date, and nothing stored on its own.
    expect(t.statuses.at(-1) ?? "").not.toContain("changed since this 3D model was made");
    expect(t.labels).toHaveLength(before);
    if (!attached) attach(t);
    await finish(t);
    for (let frame = 0; frame < 3; frame += 1) t.times.forEach(time => time.frame(5_000 * (frame + 1)));
    expect(t.labels).toContain("Update 3D model");
    expect(stored(t).show).toBe("both");
  });
});

describe("3D Workshop while the drawing's own handle is held", () => {
  it("stores a record made meanwhile once the handle is let go, as its own step", async () => {
    const t = setup();
    await opened(t);
    t.window.drawingHeld = true;
    t.sync();
    t.controller.setSetting("m", "style", "stick");
    expect(t.labels).toEqual(["Show in 3D"]);
    t.window.drawingHeld = false;
    t.sync();
    expect(t.labels).toEqual(["Show in 3D", "Change 3D style"]);
    expect(stored(t).settings.style).toBe("stick");
  });

  it("drops it, and says so, when the structure changed meanwhile", async () => {
    const t = setup();
    await opened(t);
    t.window.drawingHeld = true;
    t.sync();
    t.controller.setSetting("m", "style", "stick");
    changeStructure(t);
    t.window.drawingHeld = false;
    t.sync();
    expect(t.labels).toEqual(["Show in 3D"]);
    expect(t.statuses).toContain("Change 3D style was not kept: the drawing changed.");
  });
});

describe("3D Workshop on the status line", () => {
  const progress = (t: Setup) => t.statuses.filter(status => status === MAKING_SHAPE_STATUS || status === SETTLING_SHAPE_STATUS || status === "");

  it("says a shape is made, then that it settles, and takes those words off once it is ready", async () => {
    const t = setup();
    t.controller.open();
    attach(t);
    expect(t.statuses.at(-1)).toBe(MAKING_SHAPE_STATUS);
    await settle();
    for (const time of t.times) time.frame(0);
    for (const time of t.times) time.frame(LIVE_OPEN_MS + 1);
    expect(t.statuses.at(-1)).toBe(SETTLING_SHAPE_STATUS);
    t.sessions.forEach(session => session.converge());
    for (const time of t.times) time.frame();
    expect(progress(t)).toEqual([MAKING_SHAPE_STATUS, SETTLING_SHAPE_STATUS, ""]);
  });

  it("leaves a newer message alone, and says nothing about a model that only opens", async () => {
    const t = setup();
    t.controller.open();
    attach(t);
    t.statuses.push("Something else");
    await finish(t);
    expect(t.statuses.at(-1)).toBe("Something else");
    expect(progress(t)).toEqual([MAKING_SHAPE_STATUS]);
    t.select([]);
    t.select(["m"]);
    attach(t);
    await finish(t);
    expect(progress(t)).toEqual([MAKING_SHAPE_STATUS]);
  });

  it("takes its words off though a write that changed nothing came between", async () => {
    const counter = statusWriteCounter("");
    const t = setup([molecule()], ["m"], counter);
    t.controller.open();
    attach(t);
    expect(t.statuses.at(-1)).toBe(MAKING_SHAPE_STATUS);
    // The same text again, and an update that keeps what the line says: no one spoke.
    counter.write(MAKING_SHAPE_STATUS);
    counter.write(present => present === "Editing text" ? "" : present);
    await finish(t);
    expect(progress(t)).toEqual([MAKING_SHAPE_STATUS, SETTLING_SHAPE_STATUS, ""]);
    expect(t.statuses.at(-1)).toBe("");
  });

  it("counts only status writes that change the line", () => {
    const counter = statusWriteCounter("");
    counter.write("");
    counter.write(present => present);
    expect(counter.serial()).toBe(0);
    counter.write("Nothing to redo");
    counter.write("Nothing to redo");
    expect(counter.serial()).toBe(1);
    counter.write(present => `${present}.`);
    counter.write("");
    expect(counter.serial()).toBe(3);
  });

  it("takes its words off when the making is given up", () => {
    const t = setup();
    t.controller.open();
    attach(t);
    t.select([]);
    expect(t.statuses.slice(-2)).toEqual([MAKING_SHAPE_STATUS, NOT_FINISHED_STATUS]);
  });

  it.each([
    ["wholly", 2000, 100], ["partly", -20, 100], ["above, partly", 100, -10]
  ] as const)("says once, for 2D or Both, that a drawing %s past the page's edge can be brought back, and moves nothing", async (_how, x, y) => {
    const t = setup([{ ...molecule("m", x), y, atoms: molecule("m", x).atoms.map(atom => ({ ...atom, y })) }]);
    await opened(t);
    const before = first(t);
    const labels = t.labels.length;
    t.controller.invoke(WORKSHOP3D_SHOW_2D_COMMAND_ID, "m");
    expect(t.statuses.at(-1)).toBe(PAST_PAGE_STATUS);
    expect(t.statuses.filter(status => status === PAST_PAGE_STATUS)).toHaveLength(1);
    expect(t.labels).toHaveLength(labels);
    await finish(t);
    expect(first(t)).toMatchObject({ x: before.x, y: before.y, atoms: before.atoms });
    t.controller.setShow("m", "both");
    expect(t.statuses.at(-1)).toBe(PAST_PAGE_STATUS);
  });

  it("says nothing of the page's edge when the choice changes nothing", async () => {
    const t = setup([molecule("m", 2000)]);
    await opened(t);
    t.controller.invoke(WORKSHOP3D_SHOW_2D_COMMAND_ID, "m");
    await finish(t);
    t.statuses.push("Something else");
    t.controller.invoke(WORKSHOP3D_SHOW_2D_COMMAND_ID, "m");
    expect(t.statuses.at(-1)).toBe("Something else");
    t.controller.setShow("m", "both");
    attach(t);
    await finish(t);
    for (let frame = 0; frame < 3; frame += 1) t.times.forEach(time => time.frame(5_000 * (frame + 1)));
    expect(stored(t).show).toBe("both");
    t.statuses.push("Something else");
    t.controller.setShow("m", "both");
    expect(t.statuses.at(-1)).toBe("Something else");
    expect(t.statuses.filter(status => status === PAST_PAGE_STATUS)).toHaveLength(2);
  });

  it("says nothing of the page's edge when the choice was not kept: the refusal shows", async () => {
    const t = setup([molecule("m", 2000)]);
    await opened(t);
    // A record shown but not changed here goes to 2D at once, so its refusal comes before the call returns.
    const record = stored(t);
    const odd = {
      ...structuredClone(record), atoms: [...record.atoms, { element: "C", parent: 0 }],
      bonds: [...record.bonds, [0, record.atoms.length, "single"]], coords3d: [...record.coords3d, 1, 1, 1]
    } as typeof record;
    t.select([]);
    t.replace({ ...t.document(), pages: [{ ...t.document().pages[0]!, objects: [withModel3d(first(t), odd)] }] });
    t.select(["m"]);
    attach(t);
    t.times.forEach(time => time.frame());
    expect(t.controller.model("m")?.state().displayOnly).toBe(true);
    t.window.commit = "refuse";
    t.controller.invoke(WORKSHOP3D_SHOW_2D_COMMAND_ID, "m");
    expect(t.statuses.at(-1)).toBe("Show in 2D was not kept: the drawing couldn\u2019t be changed.");
    expect(t.statuses).not.toContain(PAST_PAGE_STATUS);
  });

  it("says nothing of the page's edge for a drawing on the page", async () => {
    const t = setup();
    await opened(t);
    t.controller.invoke(WORKSHOP3D_SHOW_BOTH_COMMAND_ID, "m");
    t.controller.invoke(WORKSHOP3D_SHOW_2D_COMMAND_ID, "m");
    expect(t.statuses).not.toContain(PAST_PAGE_STATUS);
  });
});

describe("3D Workshop paused for a question about its tab", () => {
  it("stands still while the question is open, and comes back as it was: no new shape, record or step", async () => {
    const t = setup();
    await opened(t);
    const document = t.document();
    const labels = [...t.labels];
    const shapes = t.shapes.length;
    const size = t.controller.panel.snapshot().size;
    t.controller.pause();
    expect(t.controller.layerModels()).toHaveLength(0);
    // A render meanwhile keeps it still.
    t.sync();
    expect(t.controller.layerModels()).toHaveLength(0);
    t.controller.resume();
    expect(t.controller.layerModels()).toHaveLength(1);
    attach(t);
    await finish(t);
    expect(t.controller.model("m")?.state()).toMatchObject({ phase: "rest", show: "3d" });
    // The size the panel shows, in whole percent: the reopened model measures it again.
    expect(Math.round(t.controller.panel.snapshot().size! * 100)).toBe(Math.round(size! * 100));
    expect(t.document()).toBe(document);
    expect(t.labels).toEqual(labels);
    expect(t.shapes).toHaveLength(shapes);
  });

  it("keeps an end asked before the question or while it is open", async () => {
    const t = setup();
    await opened(t);
    t.controller.end();
    t.controller.pause();
    t.controller.resume();
    expect(t.controller.layerModels()).toHaveLength(0);
    // Another selection and back, as always.
    t.select([]);
    t.select(["m"]);
    expect(t.controller.layerModels()).toHaveLength(1);
    t.controller.pause();
    t.controller.end();
    t.controller.resume();
    expect(t.controller.layerModels()).toHaveLength(0);
    // A resume with no question asked does nothing.
    t.controller.resume();
    expect(t.controller.layerModels()).toHaveLength(0);
  });
});
