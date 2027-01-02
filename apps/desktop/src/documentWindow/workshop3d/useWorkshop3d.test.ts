// @vitest-environment jsdom
// What the controller lights and keeps for a model that is not selected until it is live: the part under the point the page
// gives (`hoverAt`), which a change of the page, the selection or the tool looks at again; a press or keys kept with the point
// and part lit for each, dropped by another tool, Esc or a change of the page that is not the model's own record, and handed
// over only where the live model lights the same part at that point.
import { createEmptyDocument, readModel3d, type ChemDraftDocument, type DocumentObject, type Model3dRecordV1, type MoleculeObject } from "@chemdraft/chem-core";
import { layoutStoredModel3d, shownStoredModel3d } from "@chemdraft/layout-engine";
import { storedModel3dMolecule } from "@chemdraft/layout-engine/testing";
import { describe, expect, it } from "vitest";
import type { LiveModel3d, LiveModel3dOptions } from "../../model3d";
import type { EditToolKind } from "../../model3d/edit/liveEdit";
import { KEPT_NOT_USED, KEY_PART_NOT_LIT, PRESS_PART_NOT_LIT } from "../../model3d/edit/editWords";
import { Workshop3dController } from "./useWorkshop3d";

const paper = { color: "#ffffff", dark: false };
const B = "beta";
/** Alanine's stored model without its hydrogens drawn, so that a ball is never covered by one of them. */
const model = (hydrogens = false) => storedModel3dMolecule("alanine", { id: B, ...(hydrogens ? {} : { settings: { hydrogens: "none" as const } }) });
const where = (molecule: MoleculeObject, index: number) => {
  const found = layoutStoredModel3d(molecule, shownStoredModel3d(molecule)!, paper)!.atoms.find(atom => atom.id === String(index))!;
  return { x: found.x, y: found.y };
};
const OFF = { x: 5, y: 5 };
const microtasks = () => new Promise<void>(resolve => setTimeout(resolve, 0));
type Target = ReturnType<LiveModel3d["editTarget"]>;

/** A live model that is at rest and lights whatever `lights` says for the point it was last told of, and records what it is given. */
function fakeLive(lights: (at: { x: number; y: number } | undefined) => Target, phase = "rest") {
  const commands: string[] = [];
  const hovers: { x: number; y: number }[] = [];
  let at: { x: number; y: number } | undefined;
  const live = {
    setSelected() {}, setEditor() {}, update() {}, documentChanged() {}, setPaper() {}, viewportChanged() {}, dispose() {}, drawNow() {},
    unfinished: () => false, unsettled: () => false, editing: () => false, standInRecord: () => undefined, box: () => undefined,
    state: () => ({ phase, show: "3d", hidesDrawing: false, held: false }),
    hitTest: () => undefined, press: () => "held", release() {}, move() {}, editTarget: () => lights(at),
    hoverAt: (pointer: { x: number; y: number } | undefined) => { at = pointer; if (pointer) hovers.push(pointer); },
    editCommand: (commandId: string) => { commands.push(commandId); }
  } as unknown as LiveModel3d;
  return { live, commands, hovers };
}

function setup(first: EditToolKind | "none", live: LiveModel3d, options: { hydrogens?: boolean; group?: boolean; selects?: boolean; selected?: boolean; mark?: { edited?: string } } = {}) {
  let tool = first;
  const empty = createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "p" });
  const grouped = { id: "g", type: "group", childObjectIds: [B] } as unknown as DocumentObject;
  let document: ChemDraftDocument = {
    ...empty, pages: [{ ...empty.pages[0]!, objects: [model(options.hydrogens), ...options.group ? [grouped] : []] }],
    selection: { pageId: "p", objectIds: options.selected ? [B] : [] }
  };
  const statuses: string[] = [];
  const owners: LiveModel3dOptions["owner"][] = [];
  const controller = new Workshop3dController(factory => { owners.push(factory.owner); return live; }, options.mark);
  const sync = () => controller.sync({
    document, page: document.pages[0]!, selectToolActive: tool === "keys", ...(tool === "none" ? {} : { editTool: tool }),
    ...(tool === "keys" || tool === "none" ? {} : { editToolActive: true }),
    paper, pxPerUnit: 2, setStatus: message => { statuses.push(message); }, cancelSpin3d: () => undefined,
    commit: update => { document = update(document); sync(); return true; },
    selectTool: () => true, modalDialogOpen: () => false,
    // A group takes the selection whole, as the window's selection does: no single molecule is selected.
    selectModel: id => { document = { ...document, selection: { pageId: "p", objectIds: options.selects === false ? [] : [options.group ? "g" : id] } }; sync(); }
  });
  const change = (update: (molecule: MoleculeObject) => MoleculeObject) => {
    document = { ...document, pages: [{ ...document.pages[0]!, objects: document.pages[0]!.objects.map(object => object.id === B ? update(object as MoleculeObject) : object) }] };
    sync();
  };
  sync();
  const group = window.document.createElementNS("http://www.w3.org/2000/svg", "g");
  return { controller, statuses, sync, change, group, owners, useTool: (next: EditToolKind | "none") => { tool = next; sync(); }, molecule: () => document.pages[0]!.objects[0] as MoleculeObject,
    select: () => { document = { ...document, selection: { pageId: "p", objectIds: [B] } }; sync(); },
    selectNothing: () => { document = { ...document, selection: { pageId: "p", objectIds: [] } }; sync(); } };
}

describe("the part of a model that is not selected under the point the page gives", () => {
  it("is lit where the page says the pointer is, looked at again after a change of the page or the selection, and off where it is not", () => {
    const { controller, change, select, selectNothing, molecule } = setup("keys", fakeLive(() => undefined).live);
    controller.hoverAt(where(molecule(), 0));
    const atomId = molecule().atoms[0]!.id;
    expect(controller.editTarget()).toEqual({ kind: "atom", atomId });
    expect(controller.storedLight()).toBeDefined();
    // Another document (an Undo, Select All, any edit): the same point is looked at again, and the atom stays lit.
    const light = controller.storedLight();
    change(object => ({ ...object }));
    expect(controller.editTarget()).toEqual({ kind: "atom", atomId });
    expect(controller.storedLight()).toBe(light);
    // The atom is gone from the page: nothing is lit there, and no key is the model's.
    change(object => ({ ...object, atoms: object.atoms.slice(1), bonds: [] }));
    expect(controller.editTarget()).toBeUndefined();
    expect(controller.storedLight()).toBeUndefined();
    change(() => model());
    expect(controller.editTarget()).toEqual({ kind: "atom", atomId });
    // The model selected (live): the page lights nothing of it.
    select();
    expect(controller.storedLight()).toBeUndefined();
    selectNothing();
    expect(controller.editTarget()).toEqual({ kind: "atom", atomId });
    controller.hoverAt(OFF);
    expect(controller.editTarget()).toBeUndefined();
  });

  it("asks a live model with the point the page kept when it goes live and after each change of the page, and not where it left", () => {
    const fake = fakeLive(() => undefined);
    const rests: { x: number; y: number }[] = [];
    Object.assign(fake.live, { hitTest: () => "atom", restAt: (pointer: { x: number; y: number }) => { rests.push(pointer); } });
    const { controller, change, select, group, molecule } = setup("keys", fake.live);
    const point = where(molecule(), 0);
    controller.hoverAt(point);
    expect(rests).toEqual([]);
    // Gone live under the resting pointer: it is asked at once, without a move.
    select();
    controller.attach(B, group);
    expect(rests.at(-1)).toMatchObject(point);
    // An Undo, Redo or any change of the page: asked again with the same point.
    rests.length = 0;
    change(object => ({ ...object }));
    expect(rests.at(-1)).toMatchObject(point);
    rests.length = 0;
    controller.hoverAt(undefined);
    change(object => ({ ...object }));
    expect(rests).toEqual([]);
  });

  it("keeps no molecule whole before any edit of its model", () => {
    const { controller, select, group } = setup("keys", fakeLive(() => undefined).live);
    select();
    controller.attach(B, group);
    expect(controller.keepsWhole()).toBe(false);
  });

  describe("a Delete never takes the whole molecule by surprise", () => {
    const editing = (over: Record<string, unknown> = {}) => {
      const fake = fakeLive(() => undefined);
      Object.assign(fake.live, { editing: () => true, finishEdits: () => true, ...over });
      return fake.live;
    };

    it("counts an edit that finishes for another tool as an edit that runs", () => {
      const { controller, select, group, useTool } = setup("bond", editing());
      select();
      controller.attach(B, group);
      expect(controller.keepsWhole()).toBe(true);
      // A tool that edits no model is chosen: the editor finishes its edit first, and the model is still the edit's.
      useTool("none");
      expect(controller.models()).toEqual([]);
      expect(controller.keepsWhole()).toBe(true);
    });

    it("is selected anew by a click of the Select tool only, not by the Bond tool's unmoved press on the box", () => {
      const viaSelect = { edited: B };
      const a = setup("keys", fakeLive(() => undefined).live, { selected: true, mark: viaSelect });
      a.controller.attach(B, a.group);
      expect(a.controller.keepsWhole()).toBe(true);
      a.owners[0]!.clicked!();
      expect(viaSelect.edited).toBeUndefined();
      expect(a.controller.keepsWhole()).toBe(false);
      const viaBond = { edited: B };
      const b = setup("bond", fakeLive(() => undefined).live, { selected: true, mark: viaBond });
      b.controller.attach(B, b.group);
      b.owners[0]!.clicked!();
      expect(viaBond.edited).toBe(B);
      expect(b.controller.keepsWhole()).toBe(true);
    });

    it("keeps the mark of an edited model for the tab across a controller made anew for it, as the selection is kept", () => {
      const mark = { edited: B };
      // Another tab was shown and this one returns: its controller is made anew, with the mark the window kept for the tab.
      const { controller } = setup("bond", fakeLive(() => undefined).live, { selected: true, mark });
      expect(controller.keepsWhole()).toBe(true);
      // A selection made anew afterwards still ends it.
      controller.selectedAnew();
      expect(controller.keepsWhole()).toBe(false);
    });
  });

  it("is not lit while a button is down, a label is typed or a dialog is open, nor for a model in a group", () => {
    const empty = createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "p" });
    const molecule = model();
    const base = {
      document: { ...empty, pages: [{ ...empty.pages[0]!, objects: [molecule] }], selection: { pageId: "p", objectIds: [] } } as ChemDraftDocument,
      selectToolActive: true, editTool: "keys" as const, paper, pxPerUnit: 2, setStatus: () => undefined, cancelSpin3d: () => undefined,
      commit: () => true, selectTool: () => true
    };
    const lit = (extra: { held?: boolean; draft?: boolean; dialog?: boolean }) => {
      const controller = new Workshop3dController();
      controller.sync({ ...base, page: base.document.pages[0]!, gestureHeld: () => extra.held === true, draftOpen: () => extra.draft === true,
        modalDialogOpen: () => extra.dialog === true });
      controller.hoverAt(where(molecule, 0));
      return controller.editTarget() !== undefined;
    };
    expect(lit({})).toBe(true);
    expect(lit({ held: true })).toBe(false);
    expect(lit({ draft: true })).toBe(false);
    expect(lit({ dialog: true })).toBe(false);
    const { controller } = setup("keys", fakeLive(() => undefined).live, { group: true });
    controller.hoverAt(where(molecule, 0));
    expect(controller.editTarget()).toBeUndefined();
    expect(controller.editable(B)).toBe(false);
  });
});

describe("a press or a key kept for a model that is not selected", () => {
  it("keeps a press through the record a model stores of itself, which makes every molecule a new object, and drops it for any other change", () => {
    const { controller, change, select, molecule, group, owners } = setup("bond", fakeLive(() => undefined, "opening").live);
    const press = { pointerId: 1, ...where(molecule(), 0), pointerType: "mouse", button: 0 };
    controller.keepPress(B, press);
    expect(controller.keepsPress()).toBe(true);
    select();
    controller.attach(B, group);
    const read = readModel3d(molecule());
    if (read.status !== "current") throw new Error("the fixture's model should read");
    const again: Model3dRecordV1 = { ...JSON.parse(JSON.stringify(read.model)) as Model3dRecordV1, updatedAt: "2027-01-01T08:00:00.000Z" };
    owners[0]!.record(again, "Settle 3D model");
    expect(controller.keepsPress()).toBe(true);
    // Any other change (the molecule moved) is not the model's own: the press is dropped.
    change(object => ({ ...object, x: object.x + 10 }));
    expect(controller.keepsPress()).toBe(false);
  });

  it("keeps a press only where a part is lit, and only one on the model it selected", () => {
    const { controller, molecule } = setup("bond", fakeLive(() => undefined).live);
    controller.keepPress(B, { pointerId: 1, ...OFF, pointerType: "mouse", button: 0 });
    expect(controller.keepsPress()).toBe(false);
    controller.keepPress("another", { pointerId: 1, ...where(molecule(), 0), pointerType: "mouse", button: 0 });
    expect(controller.keepsPress()).toBe(false);
  });

  it("keeps keys in order, selects the model once, hands each over where the live model lights the same atom at its point, and ignores a repeat", async () => {
    const molecule = model();
    const [first, second] = [molecule.atoms[0]!.id, molecule.atoms[1]!.id];
    const [one, two] = [where(molecule, 0), where(molecule, 1)];
    const fake = fakeLive(at => at?.x === one.x ? { kind: "atom", atomId: first } : at?.x === two.x ? { kind: "atom", atomId: second } : undefined);
    const { controller, group, molecule: stored, statuses } = setup("keys", fake.live);
    controller.hoverAt(one);
    expect(controller.editTarget()).toEqual({ kind: "atom", atomId: first });
    controller.editCommand("edit.delete");
    // The pointer moves on to another atom of the same model, which is not live yet: that atom is lit, and the key is its own.
    controller.hoverAt(two);
    expect(controller.editTarget()).toEqual({ kind: "atom", atomId: second });
    controller.editCommand("atom.element.o");
    controller.editCommand("atom.element.n", true);
    // Where nothing is lit a key is not kept.
    controller.hoverAt(OFF);
    expect(controller.editTarget()).toBeUndefined();
    controller.editCommand("atom.element.s");
    expect(fake.commands).toEqual([]);
    controller.attach(B, group);
    await microtasks();
    expect(fake.commands).toEqual(["edit.delete", "atom.element.o"]);
    expect(fake.hovers[0]).toMatchObject(where(stored(), 0));
    expect(fake.hovers[1]).toMatchObject(where(stored(), 1));
    expect(controller.keepsPress()).toBe(false);
    expect(statuses).not.toContain(KEY_PART_NOT_LIT);
  });

  it("does nothing, and says so, where the live model lights another atom, or the atom where a hydrogen was lit; Esc and another tool drop what waits", async () => {
    const molecule = model();
    const other = molecule.atoms[1]!.id;
    const fake = fakeLive(() => ({ kind: "atom", atomId: other }));
    const { controller, group, statuses } = setup("keys", fake.live);
    controller.hoverAt(where(molecule, 0));
    controller.editCommand("edit.delete");
    controller.attach(B, group);
    await microtasks();
    expect(fake.commands).toEqual([]);
    expect(statuses.at(-1)).toBe(KEY_PART_NOT_LIT);
    // A press that was on an atom of the stored model and is not on one of the live model is never lost in silence either.
    const again = setup("bond", fakeLive(() => undefined).live);
    again.controller.keepPress(B, { pointerId: 1, ...where(molecule, 0), pointerType: "mouse", button: 0 });
    again.select();
    again.controller.attach(B, again.group);
    await microtasks();
    expect(again.statuses.at(-1)).toBe(PRESS_PART_NOT_LIT);
    // A hydrogen lit for the key, and the live model lights its parent atom there: not the same part.
    const withHydrogens = model(true);
    const index = shownStoredModel3d(withHydrogens)!.atoms.findIndex(atom => atom.id === undefined);
    const parent = withHydrogens.atoms[(shownStoredModel3d(withHydrogens)!.atoms[index] as { parent: number }).parent]!.id;
    const lone = fakeLive(() => ({ kind: "atom", atomId: parent }));
    const hydrogen = setup("keys", lone.live, { hydrogens: true });
    hydrogen.controller.hoverAt(where(withHydrogens, index));
    expect(hydrogen.controller.editTarget()).toEqual({ kind: "atom", atomId: parent });
    hydrogen.controller.editCommand("atom.element.n");
    hydrogen.controller.attach(B, hydrogen.group);
    await microtasks();
    expect(lone.commands).toEqual([]);
    expect(hydrogen.statuses.at(-1)).toBe(KEY_PART_NOT_LIT);
    // The live model tells a hydrogen from its atom by `hydrogen`: the same hydrogen is the same part.
    const asHydrogen: NonNullable<Target> = { kind: "atom", atomId: parent, hydrogen: true };
    const same = fakeLive(() => asHydrogen);
    const again2 = setup("keys", same.live, { hydrogens: true });
    again2.controller.hoverAt(where(withHydrogens, index));
    again2.controller.editCommand("atom.element.n");
    again2.controller.attach(B, again2.group);
    await microtasks();
    expect(same.commands).toEqual(["atom.element.n"]);
    // Esc.
    const esc = setup("keys", fakeLive(() => ({ kind: "atom", atomId: molecule.atoms[0]!.id })).live);
    esc.controller.hoverAt(where(molecule, 0));
    esc.controller.editCommand("edit.delete");
    expect(esc.controller.keepsPress()).toBe(true);
    esc.controller.dropKept();
    expect(esc.controller.keepsPress()).toBe(false);
    expect(esc.controller.editTarget()).toBeUndefined();
  });

  it("drops what waits with a word when the model does not become the selected one, and never keeps it for ever", () => {
    const { controller, statuses, molecule } = setup("keys", fakeLive(() => undefined).live, { selects: false });
    controller.hoverAt(where(molecule(), 0));
    controller.editCommand("edit.delete");
    expect(controller.keepsPress()).toBe(false);
    expect(statuses.at(-1)).toBe(KEPT_NOT_USED);
  });
});
