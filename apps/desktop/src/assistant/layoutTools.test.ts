import { describe, expect, it, vi } from "vitest";
import {
  applyPatch, ArrowObjectSchema, DocumentObjectSchema, GroupObjectSchema, TextObjectSchema,
  type DocumentObject, type ElectronMarkObject
} from "@chemdraft/chem-core";
import { callAssistantTool } from "./assistantTools";
import { buildTableObject } from "@chemdraft/document-workflow-core";
import { testContext } from "./tools/testContext";
import type { AssistantToolContext } from "./AssistantToolContext";

function current(context: AssistantToolContext, id: string): DocumentObject {
  const object = context.getDocument()!.pages[0]!.objects.find(candidate => candidate.id === id);
  if (!object) throw new Error(`Missing ${id}`);
  return object;
}
function current33(context: AssistantToolContext): void {
  context.plugin.apiVersion = "^0.1.33";
}
function plus(id: string, x: number, y: number): DocumentObject {
  return DocumentObjectSchema.parse({ id, type: "plus", x, y, width: 20, height: 20, rotation: 0, style: {} });
}

describe("exact assistant layout moves", () => {
  it("moves every molecule coordinate by exactly dx and dy", async () => {
    const { context, molecule } = testContext();
    current33(context);
    const result = await callAssistantTool(context, "move_objects", { objectIds: [molecule.id], to: { by: { dx: 17.25, dy: -9.5 } } });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const moved = current(context, molecule.id);
    if (moved.type !== "molecule") throw new Error("molecule required");
    expect(moved.x - molecule.x).toBeCloseTo(17.25, 12);
    expect(moved.y - molecule.y).toBeCloseTo(-9.5, 12);
    moved.atoms.forEach((atom, index) => {
      expect(atom.x - molecule.atoms[index]!.x).toBeCloseTo(17.25, 12);
      expect(atom.y - molecule.atoms[index]!.y).toBeCloseTo(-9.5, 12);
    });
    expect(moved.bonds).toEqual(molecule.bonds);
  });

  it("carries charge marks with a molecule and condition labels with an arrow", async () => {
    const { context, molecule, replace } = testContext();
    current33(context);
    const mark: ElectronMarkObject = {
      id: "charge", type: "electron-mark", markKind: "charge", charge: 1,
      anchor: { kind: "atom", objectId: molecule.id, atomId: molecule.atoms[0]!.id }, atomAssociation: "explicit",
      x: 260, y: 220, width: 12, height: 12, rotation: 0, style: {}
    };
    const arrow = ArrowObjectSchema.parse({ id: "arrow", type: "reaction-arrow", arrowKind: "forward", x: 600, y: 600,
      width: 60, height: 8, start: { kind: "point", point: { x: 600, y: 604 } }, end: { kind: "point", point: { x: 660, y: 604 } } });
    const conditions = TextObjectSchema.parse({ id: "conditions", type: "text", x: 610, y: 570, width: 40, height: 20, text: "heat",
      arrowAttachment: { kind: "conditions", parentObjectId: arrow.id, side: "above", placement: "manual",
        frame: { origin: { x: 630, y: 604 }, tangent: { x: 1, y: 0 }, normal: { x: 0, y: -1 } }, offset: { x: 0, y: 30 } } });
    replace(applyPatch(context.getDocument()!, { op: "batch", patches: [
      { op: "addObject", pageId: context.getDocument()!.pages[0]!.id, object: mark },
      { op: "addObject", pageId: context.getDocument()!.pages[0]!.id, object: arrow },
      { op: "addObject", pageId: context.getDocument()!.pages[0]!.id, object: conditions }
    ] }));
    context.getSelectionAtSend = () => [molecule.id, arrow.id];
    const beforeMark = { ...mark };
    const beforeConditions = { ...conditions };
    const result = await callAssistantTool(context, "move_objects", { objectIds: [molecule.id, arrow.id], to: { by: { dx: -12, dy: 22 } } });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(current(context, mark.id)).toMatchObject({ x: beforeMark.x - 12, y: beforeMark.y + 22 });
    expect(current(context, conditions.id)).toMatchObject({ x: beforeConditions.x - 12, y: beforeConditions.y + 22 });
    expect(context.write).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), undefined,
      expect.arrayContaining([mark.id, conditions.id]));
  });

  it("moves the children when a whole group is named", async () => {
    const { context, text, replace } = testContext(false);
    current33(context);
    const group = GroupObjectSchema.parse({ id: "group", type: "group", x: text.x, y: text.y,
      width: text.width, height: text.height, childObjectIds: [text.id] });
    replace(applyPatch(context.getDocument()!, { op: "addObject", pageId: context.getDocument()!.pages[0]!.id, object: group }));
    context.getSelectionAtSend = () => [group.id];
    const result = await callAssistantTool(context, "move_objects", { objectIds: [group.id], to: { by: { dx: 8, dy: 11 } } });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(current(context, text.id)).toMatchObject({ x: text.x + 8, y: text.y + 11 });
    expect(current(context, group.id)).toEqual(group);
  });

  it("refuses a new overlap and an existing overlap that grows, naming the stationary object", async () => {
    for (const { otherX, dx } of [{ otherX: 150, dx: 40 }, { otherX: 110, dx: 10 }]) {
      const { context, replace } = testContext(false);
      current33(context);
      const document = context.getDocument()!;
      replace({ ...document, pages: [{ ...document.pages[0]!, objects: [plus("moving", 100, 100), plus("stationary", otherX, 100)] }] });
      context.getSelectionAtSend = () => ["moving"];
      const before = context.getDocument();
      const result = await callAssistantTool(context, "move_objects", { objectIds: ["moving"], to: { by: { dx, dy: 0 } } });
      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({ text: expect.stringContaining("stationary") });
      expect(context.getDocument()).toBe(before);
      expect(context.write).not.toHaveBeenCalled();
    }
  });

  it("allows an existing overlap to shrink", async () => {
    const { context, replace } = testContext(false);
    current33(context);
    const document = context.getDocument()!;
    replace({ ...document, pages: [{ ...document.pages[0]!, objects: [plus("moving", 100, 100), plus("stationary", 110, 100)] }] });
    context.getSelectionAtSend = () => ["moving"];
    const result = await callAssistantTool(context, "move_objects", { objectIds: ["moving"], to: { by: { dx: -10, dy: 0 } } });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(current(context, "moving").x).toBe(90);
  });

  it("uses the ordinary page-growth decision when the exact move leaves the page", async () => {
    const { context, replace } = testContext(false);
    current33(context);
    const document = context.getDocument()!;
    replace({ ...document, pages: [{ ...document.pages[0]!, objects: [plus("moving", 5, 50)] }] });
    context.getSelectionAtSend = () => ["moving"];
    context.confirmPageGrowth = vi.fn(async () => false);
    const result = await callAssistantTool(context, "move_objects", { objectIds: ["moving"], to: { by: { dx: -10, dy: 0 } } });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(context.confirmPageGrowth).toHaveBeenCalledOnce();
    expect(current(context, "moving").x).toBe(-5);
  });

  it("refuses out-of-scope ids, zero, non-finite and excessive distances without writing", async () => {
    const { context, molecule } = testContext();
    current33(context);
    expect((await callAssistantTool(context, "move_objects", { objectIds: ["outside"], to: { by: { dx: 1, dy: 0 } } })).structuredContent)
      .toMatchObject({ refused: true });
    for (const by of [{ dx: 0, dy: 0 }, { dx: Number.NaN, dy: 1 }, { dx: Infinity, dy: 1 }, { dx: 2001, dy: 0 }]) {
      expect((await callAssistantTool(context, "move_objects", { objectIds: [molecule.id], to: { by } })).isError).toBe(true);
    }
    expect(context.write).not.toHaveBeenCalled();
  });
});

describe("assistant molecule rotation", () => {
  it("rotates two molecules about their own centres and keeps atom labels upright", async () => {
    const { context, molecule, replace } = testContext();
    current33(context);
    const second = { ...molecule, id: "second", atoms: molecule.atoms.map(atom => ({ ...atom, id: `second-${atom.id}`, x: atom.x + 200 })),
      bonds: molecule.bonds.map(bond => ({ ...bond, id: `second-${bond.id}`, fromAtomId: `second-${bond.fromAtomId}`, toAtomId: `second-${bond.toAtomId}` })) };
    replace(applyPatch(context.getDocument()!, { op: "addObject", pageId: context.getDocument()!.pages[0]!.id, object: second }));
    context.getSelectionAtSend = () => [molecule.id, second.id];
    const centres = [molecule, second].map(item => {
      const xs = item.atoms.map(atom => atom.x), ys = item.atoms.map(atom => atom.y);
      return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    });
    const result = await callAssistantTool(context, "rotate_objects", { objectIds: [molecule.id, second.id], degrees: 90 });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    [molecule.id, second.id].forEach((id, index) => {
      const rotated = current(context, id);
      if (rotated.type !== "molecule") throw new Error("molecule required");
      const xs = rotated.atoms.map(atom => atom.x), ys = rotated.atoms.map(atom => atom.y);
      expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(centres[index]!.x, 8);
      expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(centres[index]!.y, 8);
      expect(rotated.rotation).toBe(0);
      expect(rotated.atoms.map(atom => atom.labelOffset)).toEqual(index === 0 ? molecule.atoms.map(atom => atom.labelOffset) : second.atoms.map(atom => atom.labelOffset));
    });
  });

  it("refuses a rotation that newly overlaps a stationary object", async () => {
    const { context, molecule, replace } = testContext();
    current33(context);
    replace(applyPatch(context.getDocument()!, { op: "addObject", pageId: context.getDocument()!.pages[0]!.id,
      object: plus("stationary", 245, 270) }));
    const before = context.getDocument();
    const result = await callAssistantTool(context, "rotate_objects", { objectIds: [molecule.id], degrees: 90 });
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining("stationary") });
    expect(context.getDocument()).toBe(before);
    expect(context.write).not.toHaveBeenCalled();
  });

  it("refuses text, arrows, tables and groups, and invalid angles, without writing", async () => {
    const { context, text, molecule, replace } = testContext();
    current33(context);
    let tableId = 0;
    const objects = [text,
      ArrowObjectSchema.parse({ id: "arrow", type: "reaction-arrow", arrowKind: "forward", x: 600, y: 600, width: 60, height: 8,
        start: { kind: "point", point: { x: 600, y: 604 } }, end: { kind: "point", point: { x: 660, y: 604 } } }),
      buildTableObject({ columns: [{ header: "x" }], rows: [["y"]] },
        { id: "table", x: 600, y: 400, newId: prefix => `${prefix}-${++tableId}` }).object,
      GroupObjectSchema.parse({ id: "group", type: "group", x: 0, y: 0, width: 1, height: 1, childObjectIds: [] })
    ];
    for (const [index, object] of objects.entries()) {
      if (!context.getDocument()!.pages[0]!.objects.some(candidate => candidate.id === object.id)) {
        replace(applyPatch(context.getDocument()!, { op: "addObject", pageId: context.getDocument()!.pages[0]!.id, object }));
      }
      context.getSelectionAtSend = () => [object.id];
      const result = await callAssistantTool(context, "rotate_objects", { objectIds: [object.id], degrees: 30 });
      expect(result.isError, `case ${index}`).toBe(true);
      expect(result.content[0]).toMatchObject({ text: expect.stringContaining("whole molecules only") });
    }
    context.getSelectionAtSend = () => [molecule.id];
    for (const degrees of [0, 181, -181, Number.NaN, Infinity]) {
      expect((await callAssistantTool(context, "rotate_objects", { objectIds: [molecule.id], degrees })).isError).toBe(true);
    }
    expect(context.write).not.toHaveBeenCalled();
  });

  it("keeps the 0.1.32 catalog and parser free of rotation and to.by", async () => {
    const { context, molecule } = testContext();
    context.plugin.apiVersion = "^0.1.32";
    expect((await callAssistantTool(context, "rotate_objects", { objectIds: [molecule.id], degrees: 30 })).isError).toBe(true);
    expect((await callAssistantTool(context, "move_objects", { objectIds: [molecule.id], to: { by: { dx: 1, dy: 1 } } })).isError).toBe(true);
    expect(context.write).not.toHaveBeenCalled();
  });
});
