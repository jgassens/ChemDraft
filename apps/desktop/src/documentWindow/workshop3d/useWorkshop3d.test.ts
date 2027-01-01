// @vitest-environment jsdom
// What the controller keeps for a model that is not selected until it is live: a press or a key, in order, dropped by another
// tool, Esc or a change of the page that is not the model's own record, and handed over only where the live model names the
// same atom or bond.
import { createEmptyDocument, readModel3d, type ChemDraftDocument, type Model3dRecordV1, type MoleculeObject } from "@chemdraft/chem-core";
import { layoutStoredModel3d, shownStoredModel3d } from "@chemdraft/layout-engine";
import { storedModel3dMolecule } from "@chemdraft/layout-engine/testing";
import { describe, expect, it, vi } from "vitest";
import type { LiveModel3d, LiveModel3dOptions } from "../../model3d";
import type { EditToolKind } from "../../model3d/edit/liveEdit";
import { KEY_PART_NOT_LIT, PRESS_PART_NOT_LIT } from "../../model3d/edit/editWords";
import { Workshop3dController } from "./useWorkshop3d";

const paper = { color: "#ffffff", dark: false };
const B = "beta";
const model = () => storedModel3dMolecule("alanine", { id: B, settings: { hydrogens: "none" } });
const where = (molecule: MoleculeObject, index: number) => {
  const found = layoutStoredModel3d(molecule, shownStoredModel3d(molecule)!, paper)!.atoms.find(atom => atom.id === String(index))!;
  return { x: found.x, y: found.y };
};
const microtasks = () => new Promise<void>(resolve => setTimeout(resolve, 0));

/** A live model that is at rest and lights whatever `lights` says, and records the commands it is given. */
function fakeLive(lights: () => ReturnType<LiveModel3d["editTarget"]>, phase = "rest") {
  const commands: string[] = [];
  const hovers: unknown[] = [];
  const live = {
    setSelected() {}, setEditor() {}, update() {}, documentChanged() {}, setPaper() {}, viewportChanged() {}, dispose() {}, drawNow() {},
    unfinished: () => false, unsettled: () => false, standInRecord: () => undefined, box: () => undefined,
    state: () => ({ phase, show: "3d", hidesDrawing: false, held: false }),
    hitTest: () => undefined, press: () => undefined, editTarget: lights,
    hoverAt: (pointer: unknown) => { hovers.push(pointer); },
    editCommand: (commandId: string) => { commands.push(commandId); }
  } as unknown as LiveModel3d;
  return { live, commands, hovers };
}

function setup(tool: EditToolKind, live: LiveModel3d) {
  const empty = createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "p" });
  let document: ChemDraftDocument = { ...empty, pages: [{ ...empty.pages[0]!, objects: [model()] }], selection: { pageId: "p", objectIds: [] } };
  const statuses: string[] = [];
  const owners: LiveModel3dOptions["owner"][] = [];
  const controller = new Workshop3dController(options => { owners.push(options.owner); return live; });
  const sync = () => controller.sync({
    document, page: document.pages[0]!, selectToolActive: tool === "keys", editTool: tool, ...(tool === "keys" ? {} : { editToolActive: true }),
    paper, pxPerUnit: 2, setStatus: message => { statuses.push(message); }, cancelSpin3d: () => undefined,
    commit: update => { document = update(document); sync(); return true; },
    selectTool: () => true, modalDialogOpen: () => false,
    selectModel: id => { document = { ...document, selection: { pageId: "p", objectIds: [id] } }; sync(); }
  });
  const change = (update: (molecule: MoleculeObject) => MoleculeObject) => {
    document = { ...document, pages: [{ ...document.pages[0]!, objects: document.pages[0]!.objects.map(object => update(object as MoleculeObject)) }] };
    sync();
  };
  sync();
  const group = window.document.createElementNS("http://www.w3.org/2000/svg", "g");
  return { controller, statuses, sync, change, group, owners, molecule: () => document.pages[0]!.objects[0] as MoleculeObject,
    select: () => { document = { ...document, selection: { pageId: "p", objectIds: [B] } }; sync(); } };
}

describe("a press or a key kept for a model that is not selected", () => {
  it("keeps a press through the record a model stores of itself, which makes every molecule a new object, and drops it for any other change", () => {
    const { controller, change, select, molecule, group, owners } = setup("erase", fakeLive(() => undefined, "opening").live);
    const press = { pointerId: 1, ...where(molecule(), 0), pointerType: "mouse", button: 0 };
    controller.keepPress(B, press);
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

  it("keeps keys in order, selects the model once, hands them over where the live model lights the same atom, and ignores a repeat", async () => {
    const molecule = model();
    const atomId = molecule.atoms[0]!.id;
    const fake = fakeLive(() => ({ kind: "atom", atomId }));
    const { controller, group, molecule: stored } = setup("keys", fake.live);
    controller.hoverAt(where(molecule, 0));
    expect(controller.editTarget()).toEqual({ kind: "atom", atomId });
    controller.editCommand("edit.delete");
    // Pressed again before the model is live: still the same target, kept after the first, a repeat taking nothing.
    expect(controller.editTarget()).toEqual({ kind: "atom", atomId });
    controller.editCommand("atom.element.o");
    controller.editCommand("atom.element.n", true);
    expect(fake.commands).toEqual([]);
    controller.attach(B, group);
    await microtasks();
    expect(fake.commands).toEqual(["edit.delete", "atom.element.o"]);
    expect(fake.hovers[0]).toMatchObject(where(stored(), 0));
    expect(controller.keepsPress()).toBe(false);
  });

  it("does nothing, and says so, where the live model lights another atom; Esc and another tool drop what waits", async () => {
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
    const again = setup("erase", fakeLive(() => undefined).live);
    again.controller.keepPress(B, { pointerId: 1, ...where(molecule, 0), pointerType: "mouse", button: 0 });
    again.select();
    again.controller.attach(B, again.group);
    await microtasks();
    expect(again.statuses.at(-1)).toBe(PRESS_PART_NOT_LIT);
    // Esc.
    const esc = setup("keys", fakeLive(() => ({ kind: "atom", atomId: molecule.atoms[0]!.id })).live);
    esc.controller.hoverAt(where(molecule, 0));
    esc.controller.editCommand("edit.delete");
    expect(esc.controller.keepsPress()).toBe(true);
    esc.controller.dropKept();
    expect(esc.controller.editTarget()).toBeUndefined();
    vi.restoreAllMocks();
  });
});
