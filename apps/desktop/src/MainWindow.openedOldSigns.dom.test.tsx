// @vitest-environment jsdom
// A drawing of an older version, whose + lies on the H its N now writes (document-workflow-core's test/oldNhSigns.ts), opened,
// turned and pasted in the mounted window. Opening slides the + off the H as part of reading the file: no unsaved mark, nothing
// to undo. The turns after it keep the + clear of the letters, as they do for a drawing made today. A paste slides the pasted +
// only, in the paste's own Undo step.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { applySignOpeningDecisions } from "@chemdraft/document-workflow-core";
import { electronMarkMeetsLabelInk } from "@chemdraft/layout-engine";
import { documentOf, oldNhDrawing, oldNhObjects } from "../../../packages/document-workflow-core/test/oldNhSigns";
import * as workflow from "./documentWorkflow";
import { withSessionHost } from "./testSupport/sessionAssertions";
import type { SessionHost } from "./testSupport/sessionDrivers";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
afterEach(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });

const objects = (document: ChemDraftDocument) => document.pages[0].objects;
const moleculesOf = (document: ChemDraftDocument) => objects(document).filter((object): object is MoleculeObject => object.type === "molecule");
const signsOf = (document: ChemDraftDocument) => objects(document).filter((object): object is ElectronMarkObject => object.type === "electron-mark");
const place = (sign: ElectronMarkObject) => [sign.x, sign.y];
/** Whether a sign of the document comes within the clearance of a letter of its own molecule. */
const onLetter = (document: ChemDraftDocument) => signsOf(document).some(sign =>
  electronMarkMeetsLabelInk(moleculesOf(document).find(molecule => molecule.id === sign.anchor.objectId)!, sign));

async function open(host: SessionHost, contents: string) {
  const input = host.container.querySelector<HTMLInputElement>('input[aria-label="Open native ChemDraft document"]')!;
  const file = new File([contents], "old.chemdraft", { type: "application/json" });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await file.text(); });
  for (let round = 0; round < 50 && objects(host.document()).length === 0; round += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
  }
}

/** Turns the selected molecule by a drag of its rotation handle, which shows while Shift is held. */
async function turn(host: SessionHost, degrees: number) {
  const { x, y, width, height } = moleculesOf(host.document())[0];
  const center = { x: x + width / 2, y: y + height / 2 };
  const at = (angle: number) => ({ x: center.x + 60 * Math.sin(angle * Math.PI / 180), y: center.y - 60 * Math.cos(angle * Math.PI / 180) });
  host.separatePresses();
  await host.key("Shift", { code: "ShiftLeft", shiftKey: true });
  await host.pointer(host.container.querySelector('[data-selection-rotate-handle="true"]')!, "pointerdown", at(0), 7, { shiftKey: true });
  await host.pointerToOwner("pointermove", at(degrees / 2), 7, { shiftKey: true });
  await host.pointerToOwner("pointermove", at(degrees), 7, { shiftKey: true });
  await host.flushFrames();
  await host.pointerToOwner("pointerup", at(degrees), 7, { shiftKey: true });
  await host.keyUp("Shift", { code: "ShiftLeft" });
  await host.flushFrames();
}

describe.each(["macos", "windows", "linux"] as const)("a drawing of an older version in the window (%s)", platform => {
  it("opens with the + off the H, clean and with nothing to undo, and the + stays clear when it is turned by 30 and by 90 degrees", async () => {
    const old = oldNhDrawing("pyrrole", 60);
    expect(onLetter(old)).toBe(true);
    await withSessionHost({ document: workflow.createPhase4Document("Start"), platform }, async host => {
      await open(host, workflow.createNativeSavePayload(old).contents);
      const opened = host.document();
      expect(moleculesOf(opened)[0].atoms).toEqual(moleculesOf(old)[0].atoms);
      expect(place(signsOf(opened)[0])).not.toEqual(place(signsOf(old)[0]));
      expect(onLetter(opened)).toBe(false);
      expect(host.dirty()).toBe(false);
      expect(host.canUndo()).toBe(false);
      expect(host.canRedo()).toBe(false);
      await host.command("edit.selectAll");
      const formula = moleculesOf(opened)[0].chemistry?.formula;
      for (const degrees of [30, 90]) {
        const before = moleculesOf(host.document())[0];
        await turn(host, degrees);
        const after = moleculesOf(host.document())[0], angle = (molecule: MoleculeObject) =>
          Math.atan2(molecule.atoms[3].y - molecule.atoms[0].y, molecule.atoms[3].x - molecule.atoms[0].x) * 180 / Math.PI;
        expect(((angle(after) - angle(before)) % 360 + 360) % 360, `turned by ${degrees}`).toBeCloseTo(degrees, 3);
        expect(onLetter(host.document()), `turned by ${degrees}`).toBe(false);
        expect(after.chemistry?.formula).toBe(formula);
      }
      expect(host.dirty()).toBe(true);
    });
  });

  it("a paste slides the pasted + only, and one Undo takes back the paste and the slide", async () => {
    // A + of the drawing already on the page lies on its H too: this paste must leave it there. Its owner recorded as
    // opening records it (1.2.7; an unrecorded sign would be committed unresolved, no atom's).
    const start = workflow.normalizeCommittedDocument(applySignOpeningDecisions(documentOf(...oldNhObjects("piperidine", 30, "here", [150, 200]))).document);
    expect(signsOf(start)[0]).toMatchObject({ atomAssociation: "explicit", anchor: { kind: "atom", objectId: "here" } });
    expect(onLetter(start)).toBe(true);
    const old = oldNhDrawing("pyrrole", 60), selected = { ...old, selection: { pageId: old.pages[0].id, objectIds: objects(old).map(object => object.id) } };
    const text = workflow.serializeSelectionClipboardPayload(workflow.createSelectionClipboardPayload(selected)!);
    await withSessionHost({ document: start, platform }, async host => {
      const before = host.document();
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { types: [workflow.CHEMDRAFT_SELECTION_CLIPBOARD_TYPE],
        getData: (type: string) => type === workflow.CHEMDRAFT_SELECTION_CLIPBOARD_TYPE ? text : "" } });
      await act(async () => { window.dispatchEvent(event); });
      for (let round = 0; round < 20; round += 1) await act(async () => { await Promise.resolve(); });
      const after = host.document(), pasted = objects(after).filter(object => !objects(before).some(({ id }) => id === object.id));
      expect(pasted.map(object => object.type).sort()).toEqual(["electron-mark", "molecule"]);
      expect(objects(after).filter(object => !pasted.includes(object))).toEqual(objects(before));
      expect(onLetter({ ...after, pages: [{ ...after.pages[0], objects: pasted }] })).toBe(false);
      await host.command("edit.undo");
      expect(host.document().pages).toEqual(before.pages);
      expect(host.canUndo()).toBe(false);
    });
  });
});
