/**
 * The yardstick's own tests: the plan-part namer on small synthetic plans (paint order, catcher shapes, caps, the ring
 * gate, unmodelled geometry refused), the naming rules, and the baseline comparison's strictness (a disagreement
 * that disappears, a changed answer, a missing or extra record, a reordering, the compact form's round trip).
 */
import { describe, expect, it } from "vitest";
import type { ChemDraftDocument, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import { atomLabelInkBoxes, planMoleculeAtomLabels, planPageSvgRender, type PageSvgElementFragment, type PageSvgRenderPlan } from "@chemdraft/layout-engine";
import { createPhase4Document } from "../documentWorkflow";
import { diffRecords, disagreements, parseBaselineText, serializeCompact, summarize, type PointRecord } from "./baseline";
import { buildPlanModel, labelRunPart, parseStraightPath, partOwner } from "./planParts";
import { drawingByName } from "./drawings";
import { documentChange } from "./harness";

const element = (tag: string, key: string, attrs: PageSvgElementFragment["attrs"], children: PageSvgElementFragment[] = []): PageSvgElementFragment =>
  ({ kind: "element", tag, key, attrs, children });

function syntheticDocument(objects: ChemDraftDocument["pages"][number]["objects"]): ChemDraftDocument {
  const document = createPhase4Document("synthetic");
  return { ...document, pages: [{ ...document.pages[0]!, objects }] };
}

const molecule = (id: string): MoleculeObject => ({
  id, type: "molecule", x: 0, y: 0, width: 100, height: 100, rotation: 0, style: {}, structureFormat: "smiles", structure: "",
  superatoms: [], rGroups: [], atoms: [], bonds: []
});

/** A molecule plan: a bond catcher from (0,0) to (40,0), a ring catcher, an atom circle at (40,0) and a sign box. */
function syntheticPlan(objectId = "m1"): PageSvgRenderPlan {
  const own = { "data-object-id": objectId };
  return {
    crossings: [], warnings: [],
    fragments: [
      element("path", `ring-hit-${objectId}-r`, { ...own, class: "native-molecule-ring-hit-target", "data-ring-hit-key": "r", d: "M 0 20 L 40 20 L 40 60 L 0 60 Z" }),
      element("g", `bond-layer-${objectId}-b1`, { ...own, "data-bond-layer-id": "b1" }, [
        element("line", `bond-hit-${objectId}-b1-0`, { class: "native-bond-hit-target", "data-hit-target": "bond", "data-bond-id": "b1", x1: 0, y1: 0, x2: 40, y2: 0 }),
        element("line", `bond-${objectId}-b1-0-0`, { class: "native-bond-line native-bond-single", "data-bond-id": "b1", x1: 0, y1: 0, x2: 40, y2: 0, "stroke-width": 2 })
      ]),
      element("rect", `atom-charge-hit-${objectId}-a2`, { ...own, class: "native-atom-hit-target", "data-atom-id": "a2", x: 50, y: -5, width: 6, height: 10 }),
      element("circle", `atom-hit-${objectId}-a1`, { ...own, class: "native-atom-hit-target", "data-atom-id": "a1", cx: 40, cy: 0, r: 8 })
    ]
  };
}

describe("plan-part namer on a synthetic plan", () => {
  const document = syntheticDocument([molecule("m1")]);

  it("names the topmost pointer catcher in paint order", () => {
    const model = buildPlanModel(document, syntheticPlan());
    expect(model.plan({ x: 20, y: 0 }).part).toBe("bond m1:b1");
    // The atom circle is painted after the bond catcher, so it wins where both reach.
    expect(model.plan({ x: 36, y: 2 }).part).toBe("atom m1:a1");
    expect(model.plan({ x: 52, y: 0 }).part).toBe("sign m1:a2");
    expect(model.plan({ x: 200, y: 200 })).toEqual({ part: "blank", target: { kind: "page" } });
  });

  it("models the bond catcher as a 20 px stroke with butt caps", () => {
    const model = buildPlanModel(document, syntheticPlan());
    expect(model.plan({ x: 20, y: 9.9 }).part).toBe("bond m1:b1");
    expect(model.plan({ x: 20, y: 10.1 }).part).toBe("blank");
    // Past the end there is no cap.
    expect(model.plan({ x: -2, y: 0 }).part).toBe("blank");
  });

  it("lets ring catchers take the pointer only while the ring inspector is open", () => {
    expect(buildPlanModel(document, syntheticPlan()).plan({ x: 20, y: 40 }).part).toBe("blank");
    expect(buildPlanModel(document, syntheticPlan(), { ringCatchersLive: true }).plan({ x: 20, y: 40 }).part).toBe("ring m1:r");
  });

  it("names the dispatch element of each catcher by its selector and position", () => {
    const model = buildPlanModel(document, syntheticPlan());
    expect(model.plan({ x: 20, y: 0 }).target).toEqual({ kind: "catcher", objectId: "m1", selector: 'line.native-bond-hit-target[data-bond-id="b1"]', index: 0 });
    expect(model.plan({ x: 40, y: 0 }).target).toEqual({ kind: "catcher", objectId: "m1", selector: 'circle.native-atom-hit-target[data-atom-id="a1"]', index: 0 });
  });

  it("puts a later object above an earlier one", () => {
    const two = syntheticDocument([molecule("m1"), molecule("m2")]);
    const model = buildPlanModel(two, { crossings: [], warnings: [], fragments: [...syntheticPlan("m1").fragments, ...syntheticPlan("m2").fragments] });
    expect(model.plan({ x: 20, y: 0 }).part).toBe("bond m2:b1");
    expect(model.pointerPartsAt({ x: 20, y: 0 })).toEqual(["bond m1:b1", "bond m2:b1"]);
  });

  it("draws bond ink at its own stroke width for the ink answer", () => {
    const model = buildPlanModel(document, syntheticPlan());
    expect(model.ink({ x: 20, y: 0.9 })).toBe("bond m1:b1");
    expect(model.ink({ x: 20, y: 1.5 })).toBe("blank");
  });

  it("refuses geometry it does not model", () => {
    const rotated = syntheticDocument([{ ...molecule("m1"), rotation: 30 }]);
    expect(() => buildPlanModel(rotated, syntheticPlan())).toThrow(/rotated/);
    const transformed = syntheticPlan();
    transformed.fragments[3] = element("circle", "atom-hit-m1-a1", { "data-object-id": "m1", class: "native-atom-hit-target", "data-atom-id": "a1", cx: 0, cy: 0, r: 8, transform: "scale(2)" });
    expect(() => buildPlanModel(document, transformed)).toThrow(/transformed/);
    const ellipse = syntheticPlan();
    ellipse.fragments[3] = element("ellipse", "atom-hit-m1-a1", { "data-object-id": "m1", class: "native-atom-hit-target", "data-atom-id": "a1" });
    expect(() => buildPlanModel(document, ellipse)).toThrow(/not modelled/);
  });
});

describe("plan-part naming rules", () => {
  it("names label runs as digits, signs or letters", () => {
    expect(labelRunPart("m1", "a1", 0, "13", false)).toBe("digit m1:a1 0");
    expect(labelRunPart("m1", "a1", 2, "3", false)).toBe("digit m1:a1 2");
    expect(labelRunPart("m1", "a1", 3, "+", true)).toBe("sign m1:a1");
    expect(labelRunPart("m1", "a1", 3, "2+", false)).toBe("sign m1:a1");
    expect(labelRunPart("m1", "a1", 1, "CH", false)).toBe("label-run m1:a1 1");
  });

  it("gives every label part to its atom", () => {
    expect(partOwner("digit m1:a1 2")).toBe("atom m1:a1");
    expect(partOwner("sign m1:a1")).toBe("atom m1:a1");
    expect(partOwner("label-run m1:a1 0")).toBe("atom m1:a1");
    expect(partOwner("bond m1:b2")).toBe("bond m1:b2");
    expect(partOwner("object text_1")).toBe("object text_1");
    expect(partOwner("blank")).toBeUndefined();
    expect(partOwner("new molecule")).toBeUndefined();
    expect(partOwner("molecule m1")).toBe("molecule m1");
  });

  it("reads straight path data and refuses curves", () => {
    expect(parseStraightPath("M 0 0 L 10 0 L 10 10 Z")).toEqual([[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 0 }]]);
    expect(() => parseStraightPath("M 0 0 C 1 1 2 2 3 3")).toThrow(/not modelled/);
  });

  it("names the digit and sign runs of a real label by their ink boxes", () => {
    const document = drawingByName("charged-labels").build();
    const model = buildPlanModel(document, planPageSvgRender(document.pages[0]!));
    const object = document.pages[0]!.objects[0] as MoleculeObject;
    const plan = planMoleculeAtomLabels(object).find(candidate => candidate.atom.id === "a1")!;
    const boxes = atomLabelInkBoxes(plan);
    const centre = (index: number) => ({ x: plan.anchor.x + boxes[index]!.x + boxes[index]!.width / 2, y: plan.anchor.y + boxes[index]!.y + boxes[index]!.height / 2 });
    const kinds = plan.layout.runs.map((run, index) => model.ink(centre(index)).split(" ")[0]);
    expect(plan.label).toBe("H3N+");
    // The N under the atom's own circle is still letters as drawn: ink names what is painted, not what catches.
    expect(kinds).toEqual(["label-run", "digit", "label-run", "sign"]);
  });
});

const record = (overrides: Partial<PointRecord>): PointRecord => {
  const base: PointRecord = { section: "grid", drawing: "d", tool: "tool.select", point: "p", x: 1, y: 2, plan: "atom m1:a1", ink: "blank",
    hover: "atom m1:a1", press: "atom m1:a1", fresh: "atom m1:a1", disagree: [] };
  const merged = { ...base, ...overrides };
  return { ...merged, disagree: disagreements(merged) };
};

describe("what a press acted on", () => {
  const bond = (id: string, fromAtomId: string, toAtomId: string, order: MoleculeBond["order"] = "single"): MoleculeBond => ({ id, fromAtomId, toAtomId, order });
  const chain = (ids: string[], bonds: MoleculeBond[]): MoleculeObject => ({
    ...molecule("m1"), bonds, atoms: ids.map((id, index) => ({ id, element: "C", x: index * 20, y: 0, formalCharge: 0 }))
  });
  const before = chain(["a", "b", "c"], [bond("ab", "a", "b"), bond("bc", "b", "c")]);

  it("names the atom a bond was grown from, a changed bond, an erased atom", () => {
    expect(documentChange([before], [chain(["a", "b", "c", "n"], [...before.bonds, bond("cn", "c", "n")])])).toEqual(["atom m1:c"]);
    expect(documentChange([before], [chain(["a", "b", "c"], [bond("ab", "a", "b", "double"), before.bonds[1]!])])).toEqual(["bond m1:ab"]);
    expect(documentChange([before], [chain(["a", "b"], [before.bonds[0]!])])).toEqual(["atom m1:c"]);
  });

  it("names the bond a ring was placed on, or every bond it may have been placed on", () => {
    const ring = { ringTool: true };
    const onEdge = chain(["a", "b", "c", "n"], [...before.bonds, bond("an", "a", "n"), bond("bn", "b", "n")]);
    expect(documentChange([before], [onEdge], ring)).toEqual(["bond m1:ab"]);
    const alongTwo = chain(["a", "b", "c", "n"], [...before.bonds, bond("an", "a", "n"), bond("cn", "c", "n")]);
    expect(documentChange([before], [alongTwo], ring)).toEqual(["bond m1:ab|bond m1:bc"]);
    expect(documentChange([before], [alongTwo])).toEqual(["atom m1:a", "atom m1:c"]);
  });

  it("agrees with one of the bonds a ring shares, and with no other part", () => {
    const answer = (press: string, hover: string) => disagreements({ plan: hover, hover, press, fresh: hover });
    expect(answer("bond m1:ab|bond m1:bc", "bond m1:bc")).toEqual([]);
    expect(answer("bond m1:ab|bond m1:bc", "bond m1:cd")).toEqual(["hover-press", "press-fresh"]);
    expect(answer("bond m1:ab|bond m1:bc", "none")).toEqual(["hover-press", "press-fresh"]);
  });
});

describe("plan parts of text and arrows", () => {
  const document = drawingByName("object-over-molecule").build();
  const model = buildPlanModel(document, planPageSvgRender(document.pages[0]!));

  it("hits a text by its glyph cells, not its frame, and says where the edge is uncertain", () => {
    const text = document.pages[0]!.objects.find(object => object.id === "text_002")!;
    // "Tx" at 18 px is 20 px wide in a 36 px frame.
    expect(model.pointerPartsAt({ x: text.x + 10, y: text.y + 10 })).toContain("object text_002");
    expect(model.pointerPartsAt({ x: text.x + 30, y: text.y + 10 })).not.toContain("object text_002");
    expect(model.uncertain({ x: text.x + 10, y: text.y + 10 })).toBeUndefined();
    expect(model.uncertain({ x: text.x + 20, y: text.y + 10 })).toMatch(/glyph cells of text text_002/);
  });

  it("hits an arrow on its head beyond the shaft's catcher", () => {
    // The head's lower corner lies 8 px off the shaft, whose catcher reaches 7.
    expect(model.plan({ x: 350.7, y: 319.1 }).part).toBe("object art_arrow_003");
    expect(model.plan({ x: 349, y: 322 }).part).not.toBe("object art_arrow_003");
  });
});

describe("disagreements and the baseline comparison", () => {
  it("compares owners, so a label part agrees with its atom", () => {
    expect(disagreements({ plan: "sign m1:a1", hover: "atom m1:a1", press: "atom m1:a1", fresh: "atom m1:a1" })).toEqual([]);
    expect(disagreements({ plan: "atom m1:a1", hover: "bond m1:b1", press: "atom m1:a1", fresh: "atom m1:a1" }))
      .toEqual(["hover-press", "hover-fresh", "hover-plan"]);
    expect(disagreements({ plan: "blank", hover: "none", press: "new molecule", fresh: "none" })).toEqual([]);
    // Hover vs plan counts only where a molecule part is involved: no highlight for a text box by design.
    expect(disagreements({ plan: "object t1", hover: "none", press: "object t1", fresh: "object t1" })).toEqual(["hover-press", "hover-fresh"]);
  });

  it("fails on a disagreement that disappears, naming drawing, tool, point and both answers", () => {
    const before = [record({ hover: "bond m1:b1" })];
    const after = [record({})];
    const differences = diffRecords(before, after);
    expect(differences.join("\n")).toMatch(/grid \| d \| tool\.select \| p: disagreement disappeared \[hover-press, hover-fresh, hover-plan\]/);
    expect(differences.join("\n")).toMatch(/hover was "bond m1:b1", now "atom m1:a1"/);
  });

  it("fails on a changed, missing, extra or reordered record", () => {
    const a = record({ point: "a" }), b = record({ point: "b" });
    expect(diffRecords([a, b], [a, b])).toEqual([]);
    expect(diffRecords([a, b], [a, { ...b, press: "none", disagree: disagreements({ ...b, press: "none" }) }]).length).toBeGreaterThan(0);
    expect(diffRecords([a, b], [a])[0]).toMatch(/missing from the recording/);
    expect(diffRecords([a], [a, b])[0]).toMatch(/not in the baseline/);
    expect(diffRecords([a, b], [b, a])).toEqual(["records are in a different order"]);
    expect(diffRecords([a], [{ ...a, x: 1.01 }])[0]).toMatch(/x was 1, now 1.01/);
  });

  it("round-trips the compact grid form exactly, and refuses records that are not a tools x points matrix", () => {
    const records = ["tool.select", "tool.bond"].flatMap(tool => ["p1", "p2"].map((point, index) => record({
      tool, point, x: index, y: index, ...(tool === "tool.bond" && point === "p2" ? { press: undefined, hover: "none", restore: "remount" as const } : {})
    })));
    const unobservable = [{ point: "p3", x: 3, y: 3, reason: "not known here" }];
    const parsed = parseBaselineText(serializeCompact(records, ["note"], unobservable));
    expect(parsed.summary).toEqual(summarize(records, 1));
    expect(parsed.unobservable).toEqual(unobservable);
    expect(parsed.notes).toEqual(["note"]);
    expect(parsed.records).toEqual(records.map(entry => JSON.parse(JSON.stringify(entry))));
    expect(() => serializeCompact([records[0]!, records[2]!, records[1]!, records[3]!])).toThrow(/matrix/);
    expect(() => serializeCompact([records[0]!, records[1]!, { ...records[2]!, plan: "blank" }, records[3]!])).toThrow(/differ between tools/);
  });
});
