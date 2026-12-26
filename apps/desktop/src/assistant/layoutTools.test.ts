import { describe, expect, it, vi } from "vitest";
import {
  applyPatch, ArrowObjectSchema, DocumentObjectSchema, GroupObjectSchema, TextObjectSchema,
  type DocumentObject, type ElectronMarkObject
} from "@chemdraft/chem-core";
import { callAssistantTool, listAssistantTools } from "./assistantTools";
import { buildTableObject } from "@chemdraft/document-workflow-core";
import { testContext } from "./tools/testContext";
import { moveDistanceWords, turnWords } from "./writeBuilder";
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

  it("never asks about the page: a move off the page is refused with how far it can go", async () => {
    const { context, replace } = testContext(false);
    current33(context);
    const document = context.getDocument()!;
    replace({ ...document, pages: [{ ...document.pages[0]!, objects: [plus("moving", 5, 50)] }] });
    context.getSelectionAtSend = () => ["moving"];
    const before = context.getDocument();
    const result = await callAssistantTool(context, "move_objects", { objectIds: ["moving"], to: { by: { dx: -10, dy: 0 } } });
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ text: expect.stringMatching(/5 units past the left edge.*at most 5 units left.*dx from -5 to/) });
    expect(context.confirmPageGrowth).not.toHaveBeenCalled();
    expect(context.write).not.toHaveBeenCalled();
    expect(context.getDocument()).toBe(before);
    const within = await callAssistantTool(context, "move_objects", { objectIds: ["moving"], to: { by: { dx: -5, dy: 0 } } });
    expect(within.isError, JSON.stringify(within)).not.toBe(true);
    expect(current(context, "moving").x).toBe(0);
    expect(context.confirmPageGrowth).not.toHaveBeenCalled();
  });

  it("moves an object already off the page without asking, as long as it goes no further off", async () => {
    const { context, replace } = testContext(false);
    current33(context);
    const document = context.getDocument()!;
    replace({ ...document, pages: [{ ...document.pages[0]!, objects: [plus("moving", -8, 50)] }] });
    context.getSelectionAtSend = () => ["moving"];
    const along = await callAssistantTool(context, "move_objects", { objectIds: ["moving"], to: { by: { dx: 3, dy: 40 } } });
    expect(along.isError, JSON.stringify(along)).not.toBe(true);
    expect(current(context, "moving")).toMatchObject({ x: -5, y: 90 });
    const further = await callAssistantTool(context, "move_objects", { objectIds: ["moving"], to: { by: { dx: -1, dy: 0 } } });
    expect(further.isError).toBe(true);
    expect(further.content[0]).toMatchObject({ text: expect.stringContaining("at most 0 units left") });
    expect(context.confirmPageGrowth).not.toHaveBeenCalled();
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

describe("the 1.2.6 move_objects a plugin for 0.1.32 or older sees", () => {
  // Pinned as text: the 1.2.6 description and wire schema, byte for byte.
  const DESCRIPTION_1_2_6 = "Move up to 100 in-scope objects beside another object or into a row/grid, using host coordinates.";
  const SCHEMA_1_2_6 = '{"$schema":"http://json-schema.org/draft-07/schema#","type":"object","properties":{"objectIds":{"minItems":1,' +
    '"maxItems":100,"type":"array","items":{"type":"string","minLength":1,"maxLength":256}},"to":{"anyOf":[{"type":"object",' +
    '"properties":{"relativeTo":{"type":"string","minLength":1,"maxLength":256},"side":{"type":"string","enum":["above","below",' +
    '"left","right"]}},"required":["relativeTo","side"],"additionalProperties":false},{"type":"object","properties":{"arrange":' +
    '{"type":"string","enum":["row","grid"]}},"required":["arrange"],"additionalProperties":false}]}},"required":["objectIds","to"],' +
    '"additionalProperties":false}';

  it.each([undefined, "^0.1.21", "^0.1.32", "0.1.32"])("is the 1.2.6 tool for %s, with no rotate_objects", declared => {
    const tools = listAssistantTools(declared);
    const move = tools.find(tool => tool.name === "move_objects")!;
    expect(move.description).toBe(DESCRIPTION_1_2_6);
    expect(JSON.stringify(move.inputSchema)).toBe(SCHEMA_1_2_6);
    expect(tools.map(tool => tool.name)).not.toContain("rotate_objects");
  });

  it("tells a 0.1.33 plugin the units, the directions and the refusals", () => {
    const tools = listAssistantTools("^0.1.33");
    const move = tools.find(tool => tool.name === "move_objects")!;
    const rotate = tools.find(tool => tool.name === "rotate_objects")!;
    expect(move.description).toMatch(/same page units as x and y in get_document \(96 per inch, not points\).*positive dx is right, positive dy is down/);
    expect(move.description).toMatch(/refused.*overlap other objects.*off its page/);
    const schema = JSON.stringify(move.inputSchema);
    expect(schema).toContain("96 per inch");
    expect(schema).toContain("positive is right");
    expect(schema).toContain("positive is down");
    expect(rotate.description).toMatch(/positive turns clockwise on the page, about the middle of each molecule's atoms/);
    expect(rotate.description).toMatch(/overlap other objects or take a molecule off its page/);
    expect(JSON.stringify(rotate.inputSchema)).toContain("Positive turns clockwise");
  });
});

describe("clear refusals of a tidying call", () => {
  it("says a turn is too small rather than naming an operation count", async () => {
    const { context, molecule } = testContext();
    current33(context);
    const result = await callAssistantTool(context, "rotate_objects", { objectIds: [molecule.id], degrees: 0.01 });
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining("too small to change anything") });
    expect(JSON.stringify(result)).not.toContain("1..256");
  });

  it("says a move too small to change anything is too small", async () => {
    const { context, molecule } = testContext();
    current33(context);
    const result = await callAssistantTool(context, "move_objects", { objectIds: [molecule.id], to: { by: { dx: 1e-300, dy: 0 } } });
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining("too small to move any object") });
  });

  it("says a call changing more than 256 objects is too large, in a sentence", async () => {
    const { context, replace } = testContext(false);
    current33(context);
    const document = context.getDocument()!;
    // 100 named texts, each with two condition labels attached to its arrow: 300 objects would change.
    const objects: DocumentObject[] = [];
    const named: string[] = [];
    for (let index = 0; index < 100; index++) {
      const x = 20 + (index % 10) * 70, y = 20 + Math.floor(index / 10) * 90;
      const arrow = ArrowObjectSchema.parse({ id: `arrow${index}`, type: "reaction-arrow", arrowKind: "forward", x, y: y + 40,
        width: 40, height: 8, start: { kind: "point", point: { x, y: y + 44 } }, end: { kind: "point", point: { x: x + 40, y: y + 44 } } });
      named.push(arrow.id);
      objects.push(arrow);
      for (const [side, offset] of [["above", 0], ["below", 60]] as const) {
        objects.push(TextObjectSchema.parse({ id: `label${index}${side}`, type: "text", x, y: y + offset, width: 30, height: 14, text: "x",
          arrowAttachment: { kind: "conditions", parentObjectId: arrow.id, side, placement: "manual",
            frame: { origin: { x: x + 20, y: y + 44 }, tangent: { x: 1, y: 0 }, normal: { x: 0, y: -1 } }, offset: { x: 0, y: 30 } } }));
      }
    }
    replace({ ...document, pages: [{ ...document.pages[0]!, objects }] });
    context.getSelectionAtSend = () => named;
    const result = await callAssistantTool(context, "move_objects", { objectIds: named, to: { by: { dx: 1, dy: 1 } } });
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ text: expect.stringMatching(/would change 300 objects.*at most 256.*Split it/) });
    expect(context.write).not.toHaveBeenCalled();
  });
});

describe("what a tidying call counts as in the way", () => {
  it("never counts a group's or a reaction's invisible frame as an obstacle", async () => {
    for (const frame of [
      GroupObjectSchema.parse({ id: "frame", type: "group", x: 0, y: 0, width: 600, height: 600, childObjectIds: ["far"] }),
      DocumentObjectSchema.parse({ id: "frame", type: "reaction", x: 0, y: 0, width: 600, height: 600, rotation: 0, style: {},
        components: [{ role: "reactant", objectId: "far" }], conditionsTextObjectIds: [], mappingState: "unknown" })
    ]) {
      const { context, replace } = testContext(false);
      current33(context);
      const document = context.getDocument()!;
      replace({ ...document, pages: [{ ...document.pages[0]!, objects: [frame, plus("far", 560, 560), plus("moving", 100, 100)] }] });
      context.getSelectionAtSend = () => ["moving"];
      const result = await callAssistantTool(context, "move_objects", { objectIds: ["moving"], to: { by: { dx: 30, dy: 30 } } });
      expect(result.isError, `${frame.type}: ${JSON.stringify(result)}`).not.toBe(true);
      expect(current(context, "moving")).toMatchObject({ x: 130, y: 130 });
    }
  });

  it("refuses two molecules turned by one call that would newly overlap each other", async () => {
    const { context, molecule, replace } = testContext();
    current33(context);
    const xs = molecule.atoms.map(atom => atom.x);
    const length = Math.max(...xs) - Math.min(...xs);
    const below = { ...molecule, id: "below", y: molecule.y + length * 0.7,
      atoms: molecule.atoms.map(atom => ({ ...atom, id: `below-${atom.id}`, y: atom.y + length * 0.7 })),
      bonds: molecule.bonds.map(bond => ({ ...bond, id: `below-${bond.id}`, fromAtomId: `below-${bond.fromAtomId}`, toAtomId: `below-${bond.toAtomId}` })) };
    replace(applyPatch(context.getDocument()!, { op: "addObject", pageId: context.getDocument()!.pages[0]!.id, object: below }));
    context.getSelectionAtSend = () => [molecule.id, below.id];
    const before = context.getDocument();
    const result = await callAssistantTool(context, "rotate_objects", { objectIds: [molecule.id, below.id], degrees: 90 });
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining(`objects changed by this call would newly overlap or overlap more with each other (${["below", molecule.id].sort().join(" and ")})`) });
    expect(context.getDocument()).toBe(before);
  });

  it("refuses a reaction named without its parts and a legacy path, as the 1.2.6 move did", async () => {
    const { context, replace } = testContext(false);
    current33(context);
    const document = context.getDocument()!;
    const reaction = DocumentObjectSchema.parse({ id: "reaction", type: "reaction", x: 0, y: 0, width: 300, height: 100, rotation: 0, style: {},
      components: [{ role: "reactant", objectId: "part" }], conditionsTextObjectIds: [], mappingState: "unknown" });
    const legacy = DocumentObjectSchema.parse({ id: "legacy", type: "graphic", graphicKind: "path", x: 400, y: 400, width: 20, height: 20,
      rotation: 0, style: {}, data: { pathD: "M 400 400 L 420 420" } });
    replace({ ...document, pages: [{ ...document.pages[0]!, objects: [reaction, plus("part", 100, 100), legacy] }] });
    context.getSelectionAtSend = () => ["reaction", "part", "legacy"];
    const alone = await callAssistantTool(context, "move_objects", { objectIds: ["reaction"], to: { by: { dx: 10, dy: 0 } } });
    expect(alone.content[0]).toMatchObject({ text: expect.stringContaining("Cannot move reaction reaction without its parts part") });
    const path = await callAssistantTool(context, "move_objects", { objectIds: ["legacy"], to: { by: { dx: 10, dy: 0 } } });
    expect(path.content[0]).toMatchObject({ text: expect.stringContaining("legacy path legacy") });
    expect(context.write).not.toHaveBeenCalled();
    const whole = await callAssistantTool(context, "move_objects", { objectIds: ["reaction", "part"], to: { by: { dx: 10, dy: 0 } } });
    expect(whole.isError, JSON.stringify(whole)).not.toBe(true);
    expect(current(context, "reaction")).toMatchObject({ x: 10 });
    expect(current(context, "part")).toMatchObject({ x: 110 });
  });
});

describe("plain-word step summaries", () => {
  it("describes exact moves in inches", () => {
    expect(moveDistanceWords(0, 96)).toBe("1 inch down");
    expect(moveDistanceWords(-48, -120)).toBe("0.5 inches left and 1.25 inches up");
    expect(moveDistanceWords(100, 0)).toBe("1.04 inches right");
    expect(moveDistanceWords(0.3, 0)).toBe("less than 0.01 inches right");
    expect(moveDistanceWords(192, 0)).toBe("2 inches right");
  });

  it("describes turns in degrees and direction", () => {
    expect(turnWords(90)).toBe("90° clockwise");
    expect(turnWords(-45)).toBe("45° counterclockwise");
    expect(turnWords(12.3456)).toBe("12.35° clockwise");
  });

  it("puts the words into the step the user reads", async () => {
    const { context, molecule, replace } = testContext();
    current33(context);
    const move = await callAssistantTool(context, "move_objects", { objectIds: [molecule.id], to: { by: { dx: 0, dy: 96 } } });
    expect((move.structuredContent as { summary?: string }).summary).toBe("Moved 2 objects 1 inch down");
    context.getSelectionAtSend = () => [molecule.id];
    const one = await callAssistantTool(context, "rotate_objects", { objectIds: [molecule.id], degrees: 90 });
    expect(one.isError, JSON.stringify(one)).not.toBe(true);
    expect((one.structuredContent as { summary?: string }).summary).toBe("Turned 1 molecule 90° clockwise");
    const second = { ...molecule, id: "second", atoms: molecule.atoms.map(atom => ({ ...atom, id: `second-${atom.id}`, x: atom.x + 200 })),
      bonds: molecule.bonds.map(bond => ({ ...bond, id: `second-${bond.id}`, fromAtomId: `second-${bond.fromAtomId}`, toAtomId: `second-${bond.toAtomId}` })) };
    replace(applyPatch(context.getDocument()!, { op: "addObject", pageId: context.getDocument()!.pages[0]!.id, object: second }));
    context.getSelectionAtSend = () => [molecule.id, second.id];
    const turn = await callAssistantTool(context, "rotate_objects", { objectIds: [molecule.id, second.id], degrees: -45 });
    expect(turn.isError, JSON.stringify(turn)).not.toBe(true);
    expect((turn.structuredContent as { summary?: string }).summary).toBe("Turned 2 molecules 45° counterclockwise, each about its own center");
    expect(JSON.stringify(turn)).not.toContain("degrees (positive");
  });
});
