/**
 * The yardstick's own tests: the plan-part namer on small synthetic plans (paint order, catcher shapes, caps, the ring
 * gate, the surfaces of marks and arrows, unmodelled geometry refused), the naming rules, the independent copy, what
 * counts as a disagreement and what is only an outcome, and the baseline comparison's strictness (a disagreement that
 * disappears, a changed answer, a missing or extra record, a reordering, the compact form's round trip).
 */
import { describe, expect, it } from "vitest";
import type { ChemDraftDocument, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import { atomLabelInkBoxes, planMoleculeAtomLabels, planPageSvgRender, type PageSvgElementFragment, type PageSvgRenderPlan } from "@chemdraft/layout-engine";
import { createPhase4Document } from "../documentWorkflow";
import { diffRecords, judge, parseBaselineText, serializeCompact, summarize, type GridPointInfo, type PointRecord } from "./baseline";
import { independentCopy } from "./independent";
import { disagreements, EITHER, litButRefused, outcomeOf, routing, targets, unresolvedLit, type Answers } from "./outcomes";
import { buildPlanModel, labelRunPart, parseStraightPath, partOwner } from "./planParts";
import { drawingByName } from "./drawings";
import { targetedPoints } from "./points";
import { documentChange, refusalReason } from "./harness";
import { freshView } from "./afterChange";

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
    expect(model.plan({ x: 200, y: 200 })).toEqual({ part: "blank", target: { kind: "page" }, surface: "page" });
  });

  it("lets the atom catcher's stroke catch: pointer-events all takes the outer half of it", () => {
    const model = buildPlanModel(document, syntheticPlan());
    // The circle of radius 8 round (40, 0) with the default 1 px stroke: 8.5 px catches.
    expect(model.plan({ x: 40, y: 8.4 }).part).toBe("atom m1:a1");
    expect(model.plan({ x: 48.6, y: 0 }).part).not.toBe("atom m1:a1");
    // The sign's box, 50..56 by -5..5, takes half a pixel more on every side.
    expect(model.plan({ x: 56.4, y: 0 }).part).toBe("sign m1:a2");
  });

  it("names the event surface of each answer: the atom catcher's body or its stroke, a bond, a ring, the page", () => {
    const model = buildPlanModel(document, syntheticPlan(), { ringCatchersLive: true });
    expect(model.plan({ x: 40, y: 7 }).surface).toBe("atom-catcher");
    expect(model.plan({ x: 40, y: 8.4 }).surface).toBe("atom-catcher-stroke");
    expect(model.plan({ x: 52, y: 0 }).surface).toBe("atom-catcher");
    expect(model.plan({ x: 56.4, y: 0 }).surface).toBe("atom-catcher-stroke");
    expect(model.plan({ x: 20, y: 0 }).surface).toBe("bond-catcher");
    expect(model.plan({ x: 20, y: 40 }).surface).toBe("ring-catcher");
    expect(model.plan({ x: 200, y: 200 }).surface).toBe("page");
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

  it("draws the hash strokes of a hashed bond, a group, as that bond's ink", () => {
    const hashed = drawingByName("stereo-bonds").build();
    const plan = planPageSvgRender(hashed.pages[0]!);
    const model = buildPlanModel(hashed, plan);
    const strokes: PageSvgElementFragment[] = [];
    const collect = (fragment: PageSvgElementFragment) => {
      if (fragment.attrs.class === "native-bond-hash" && fragment.tag === "line") strokes.push(fragment);
      fragment.children.forEach(child => { if (child.kind === "element") collect(child); });
    };
    plan.fragments.forEach(fragment => { if (fragment.kind === "element") collect(fragment); });
    expect(strokes.length).toBeGreaterThan(2);
    for (const stroke of strokes) {
      const middle = { x: (Number(stroke.attrs.x1) + Number(stroke.attrs.x2)) / 2, y: (Number(stroke.attrs.y1) + Number(stroke.attrs.y2)) / 2 };
      // A stroke under its atoms' labels or junctions is named by what is drawn over it.
      expect(model.ink(middle)).toMatch(/^(bond m1:b6|atom m1:a[37]|label-run m1:a[37] \d+|digit m1:a[37] \d+)$/);
    }
    expect(strokes.map(stroke => model.ink({ x: (Number(stroke.attrs.x1) + Number(stroke.attrs.x2)) / 2, y: (Number(stroke.attrs.y1) + Number(stroke.attrs.y2)) / 2 })))
      .toContain("bond m1:b6");
    expect(model.approximations.join()).not.toContain("<g>");
    const aimed = targetedPoints(hashed).filter(point => point.name.startsWith("bond-hash "));
    expect(aimed.map(point => point.name)).toEqual(["bond-hash m1:b6"]);
    expect(model.ink(aimed[0]!)).toBe("bond m1:b6");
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
  const base: PointRecord = { section: "grid", drawing: "d", tool: "tool.select", point: "p", x: 1, y: 2,
    catcher: "atom m1:a1", surface: "atom-catcher", visible: "blank", front: "", incident: "", inside: "",
    hover: "atom m1:a1", press: "atom m1:a1", fresh: "atom m1:a1", disagree: [] };
  const merged = { ...base, ...overrides };
  if (merged.press === undefined) delete merged.press; else merged.outcome = outcomeOf(merged.press, merged.front);
  return judge(merged);
};

const answers = (overrides: Partial<Answers>): Answers =>
  ({ tool: "tool.select", catcher: "blank", visible: "blank", front: "", incident: "", inside: "", hover: "none", fresh: "none", ...overrides });

describe("what a press did, and what counts as a disagreement", () => {
  it("names targets by their owners and classes the outcomes", () => {
    expect(targets("sign m1:a1,label-run m1:a1 0,new graphic")).toEqual(["atom m1:a1"]);
    expect(targets("new electron-mark")).toEqual([]);
    expect(targets("atom m1:a1,new electron-mark")).toEqual(["atom m1:a1"]);
    expect(outcomeOf("atom m1:a1", "")).toBe("target");
    expect(outcomeOf("new molecule", "")).toBe("new");
    expect(outcomeOf("new electron-mark", "")).toBe("new");
    expect(outcomeOf("atom m1:a1,new electron-mark", "")).toBe("target");
    expect(outcomeOf("none", "object t1")).toBe("none");
    expect(outcomeOf("object t1", "object t1")).toBe("foreground");
    expect(outcomeOf("object t1", "")).toBe("target");
    expect(outcomeOf(`bond m1:ab${EITHER}bond m1:bc`, "")).toBe("unresolved");
    // A ring's key holds "|", which separates nothing here.
    expect(targets("ring m1:b1|b2|b3")).toEqual(["ring m1:b1|b2|b3"]);
  });

  it("counts a lit target the press did not act on as lit-but-refused, for every tool, and as no target disagreement", () => {
    const bondLit = { hover: "bond m1:b1", fresh: "bond m1:b1", visible: "bond m1:b1" };
    const atomLit = { hover: "atom m1:a1", fresh: "atom m1:a1" };
    // No tool is excused: drawing new art, an atom tool refusing a bond, a mark placed beside an atom, Select or Eraser doing
    // nothing, a bond tool drawing elsewhere. Each lit a part and did not act on it.
    const refused: Array<[string, Partial<Answers>, string]> = [
      ["tool.art.line", bondLit, "new graphic"],
      ["tool.atom", bondLit, "none"],
      ["tool.plus", bondLit, "new electron-mark"],
      ["tool.wavyBond", bondLit, "none"],
      ["tool.select", bondLit, "none"],
      ["tool.eraser", atomLit, "none"],
      ["tool.bond", bondLit, "new molecule"],
      ["tool.plus", atomLit, "new electron-mark"],
      ["tool.benzene", bondLit, "new molecule"]
    ];
    for (const [tool, lit, press] of refused) {
      const given = answers({ ...lit, tool, press });
      expect(disagreements(given), `${tool} ${press}`).toEqual([]);
      expect(litButRefused(given), `${tool} ${press}`).toBe(true);
    }
    // Nothing lit, nothing refused; a press that acted on its target refused nothing; neither did one that cannot say.
    expect(litButRefused(answers({ tool: "tool.bond", press: "new molecule" }))).toBe(false);
    expect(litButRefused(answers({ ...bondLit, press: "bond m1:b1" }))).toBe(false);
    expect(litButRefused(answers({ ...bondLit, press: "atom m1:a2" }))).toBe(false);
    expect(litButRefused(answers({ ...bondLit, tool: "tool.benzene", press: `bond m1:b1${EITHER}bond m1:b7` }))).toBe(false);
    expect(litButRefused(answers({ ...bondLit }))).toBe(false);
    // A press that cannot say which target it used is never an agreement and never a disagreement.
    expect(outcomeOf(`bond m1:b1${EITHER}bond m1:b7`, "")).toBe("unresolved");
    expect(disagreements(answers({ ...bondLit, tool: "tool.benzene", press: `bond m1:b1${EITHER}bond m1:b7` }))).toEqual([]);
    expect(unresolvedLit(answers({ ...bondLit, tool: "tool.benzene", press: `bond m1:b1${EITHER}bond m1:b7` }))).toBe(true);
    // Lit target NOT among the candidates: counted as a hover-press disagreement (and press-fresh, if FRESH is outside too).
    const outside = { hover: "bond m1:b2", visible: "bond m1:b2", tool: "tool.benzene", press: `bond m1:b10${EITHER}bond m1:b8${EITHER}bond m1:b9` };
    expect(disagreements(answers({ ...outside, fresh: "bond m1:b2" }))).toEqual(["hover-press", "press-fresh"]);
    expect(disagreements(answers({ ...outside, fresh: "bond m1:b8" }))).toEqual(["hover-press", "hover-fresh"]);
    expect(unresolvedLit(answers({ ...outside, fresh: "bond m1:b2" }))).toBe(false);
    // Lit target among the candidates: no disagreement, kept in the unresolved total.
    const among = { ...outside, hover: "bond m1:b8", fresh: "bond m1:b8", visible: "bond m1:b8" };
    expect(disagreements(answers(among))).toEqual([]);
    expect(unresolvedLit(answers(among))).toBe(true);
    expect(unresolvedLit(answers({ ...among, hover: "none" }))).toBe(false);
    expect(unresolvedLit(answers({ ...among, press: "bond m1:b8" }))).toBe(false);
    // `judge` fills in both.
    const judged = judge({ ...record({}), tool: "tool.select", hover: "bond m1:b1", fresh: "bond m1:b1", press: "none", outcome: "none", visible: "bond m1:b1" });
    expect(judged).toMatchObject({ disagree: [], litButRefused: true });
  });

  it("counts a press on another target, and a press into a molecule where nothing was lit", () => {
    expect(disagreements(answers({ hover: "bond m1:b1", fresh: "bond m1:b1", press: "atom m1:a2" }))).toEqual(["hover-press", "press-fresh"]);
    expect(disagreements(answers({ press: "atom m1:a2" }))).toEqual(["hover-press", "press-fresh"]);
    expect(disagreements(answers({ hover: "none", fresh: "atom m1:a2", press: "atom m1:a2" }))).toEqual(["hover-press", "hover-fresh"]);
    // An object pressed where the canvas lights nothing for objects is no disagreement.
    expect(disagreements(answers({ press: "object q1" }))).toEqual([]);
  });

  it("compares what owns the pointer with what the press acted on", () => {
    const front = { front: "object t1", catcher: "object t1", visible: "object t1" };
    expect(disagreements(answers({ ...front, press: "object t1" }))).toEqual([]);
    expect(disagreements(answers({ ...front, press: "object t2" }))).toEqual(["hover-press", "press-fresh"]);
    expect(disagreements(answers({ ...front, press: "bond m1:b1" }))).toEqual(["hover-press", "press-fresh"]);
    expect(disagreements(answers({ ...front, hover: "bond m1:b1", press: "object t1" }))).toEqual(["hover-press", "hover-fresh"]);
  });

  it("agrees a ring press with a point inside that ring only, whatever catcher lies over it", () => {
    const ring = "ring m1:b1|b2|b3";
    expect(disagreements(answers({ catcher: ring, inside: ring, press: ring }))).toEqual([]);
    expect(disagreements(answers({ catcher: "bond m1:b5", inside: ring, press: ring }))).toEqual([]);
    expect(disagreements(answers({ catcher: "ring m1:b4|b5|b6", inside: "ring m1:b4|b5|b6", press: ring }))).toEqual(["hover-press", "press-fresh"]);
    // A lit atom or bond and a selected ring are two targets.
    expect(disagreements(answers({ inside: ring, hover: "bond m1:b1", fresh: "bond m1:b1", press: ring }))).toEqual(["hover-press", "press-fresh"]);
  });

  it("compares the highlight with the visible part, not with the catcher", () => {
    // Blank paper over a bond's catcher, within tolerance: the catcher and the halo are counted apart.
    const halo = answers({ catcher: "bond m1:b1", hover: "bond m1:b1", fresh: "bond m1:b1" });
    expect(disagreements(halo)).toEqual([]);
    expect(routing(halo)).toEqual(["catcherNotVisible", "highlightOverBlankInk"]);
    expect(disagreements(answers({ visible: "digit m1:a1 1", hover: "bond m1:b1", fresh: "bond m1:b1" }))).toEqual(["hover-visible"]);
    expect(disagreements(answers({ visible: "digit m1:a1 1", fresh: "atom m1:a1" }))).toEqual(["hover-fresh", "hover-visible"]);
    expect(disagreements(answers({ visible: "digit m1:a1 1", hover: "atom m1:a1", fresh: "atom m1:a1" }))).toEqual([]);
    // Where the tool's own rule acts on that kind of part, lighting nothing on its ink counts, whatever FRESH says; a tool
    // that acts on neither, or only on the other kind, is not expected to light it.
    expect(disagreements(answers({ visible: "bond m1:b1" }))).toEqual(["hover-visible"]);
    expect(disagreements(answers({ visible: "bond m1:b1", tool: "tool.text" }))).toEqual([]);
    expect(disagreements(answers({ visible: "digit m1:a1 1", tool: "tool.text" }))).toEqual(["hover-visible"]);
    expect(disagreements(answers({ visible: "label-run m1:a1 0", tool: "tool.eraser" }))).toEqual(["hover-visible"]);
    expect(disagreements(answers({ visible: "sign m1:a1", tool: "tool.art.line" }))).toEqual([]);
    const joint = answers({ visible: "bond m1:b1", incident: "atom m1:a1,atom m1:a2", hover: "atom m1:a2", fresh: "atom m1:a2", catcher: "atom m1:a2" });
    expect(disagreements(joint)).toEqual([]);
    expect(routing(joint)).toEqual(["catcherNotVisible", "atomOnOwnBondInk"]);
    expect(routing(answers({ catcher: "atom m2:a2", hover: "bond m1:b2", fresh: "bond m1:b2", visible: "bond m1:b2" })))
      .toEqual(["catcherNotHover", "catcherNotVisible"]);
  });
});

describe("the independent copy", () => {
  it("shares no object with the drawing, gives each document object a new id, and names things by the old ones", () => {
    const document = drawingByName("charged-labels").build();
    const copy = independentCopy(document);
    const [molecule, mark] = document.pages[0]!.objects;
    const [copied, copiedMark] = copy.document.pages[0]!.objects;
    expect(copied).not.toBe(molecule);
    expect((copied as MoleculeObject).atoms[0]).not.toBe((molecule as MoleculeObject).atoms[0]);
    expect([copied!.id, copiedMark!.id]).toEqual([copy.id("m1"), copy.id("q1")]);
    expect(copy.id("m1")).not.toBe("m1");
    expect(copy.original(`bond ${copy.id("m1")}:b1,object ${copy.id("q1")}`)).toBe("bond m1:b1,object q1");
    expect(independentCopy(document).id("m1")).not.toBe(copy.id("m1"));
    expect(mark!.id).toBe("q1");
  });
});

describe("the after-change point finders' views", () => {
  it("are copies with ids no other copy and no mounted document has, translated back by the case's own ids", () => {
    const document = drawingByName("subscript-labels").build();
    const [first, second] = [freshView(document), freshView(document)];
    const original = document.pages[0]!.objects[0]!;
    expect(first.document.pages[0]!.objects[0]).not.toBe(original);
    expect(first.document.pages[0]!.objects[0]!.id).toBe(first.id("m1"));
    expect([first.id("m1"), second.id("m1")]).not.toContain("m1");
    expect(first.id("m1")).not.toBe(second.id("m1"));
    expect(new Set([original.id, first.id("m1"), second.id("m1")]).size).toBe(3);
  });
});

describe("the app's own reason for not acting", () => {
  it("is read from its status line: a ring placed apart, or a thing it cannot add", () => {
    expect(refusalReason("Placed benzene separately: that bond cannot accept a ring")).toBe("that bond cannot accept a ring");
    expect(refusalReason("Cannot add a double bond here: that atom has no free valence")).toBe("that atom has no free valence");
    expect(refusalReason("Cannot add carbonyl or oxo to hovered atom: that structure cannot be edited")).toBe("that structure cannot be edited");
    expect(refusalReason("Fused benzene template")).toBeUndefined();
    expect(refusalReason("Cannot add a bond here")).toBeUndefined();
    expect(refusalReason("")).toBeUndefined();
  });
});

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
    expect(documentChange([before], [alongTwo], ring)).toEqual([`bond m1:ab${EITHER}bond m1:bc`]);
    expect(documentChange([before], [alongTwo])).toEqual(["atom m1:a", "atom m1:c"]);
  });

  it("tells a mark placed at the pressed point from a mark placed on an atom", () => {
    const mark = (x: number, y: number) => ({
      id: "charge_1", type: "electron-mark" as const, x: x - 9, y: y - 9, width: 18, height: 18, rotation: 0, style: {},
      markKind: "charge" as const, charge: 1, anchor: { kind: "atom" as const, objectId: "m1", atomId: "b" }
    });
    const charged = { ...before, atoms: before.atoms.map(atom => atom.id === "b" ? { ...atom, formalCharge: 1, markCharge: 1 } : atom) };
    // The mark is new, and the charge the document gives its atom is a change to that atom, not hidden behind the mark.
    expect(documentChange([before], [charged, mark(30, 4)], { pressedAt: { x: 30, y: 4 } }))
      .toEqual(["atom m1:b", "new electron-mark"]);
    const floating = { ...mark(30, 4), anchor: { kind: "point" as const, point: { x: 30, y: 4 } } };
    expect(documentChange([before], [before, floating], { pressedAt: { x: 30, y: 4 } })).toEqual(["new electron-mark"]);
    expect(documentChange([before], [charged, mark(20, -22)], { pressedAt: { x: 20, y: 0 } })).toEqual(["atom m1:b"]);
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

  const charged = drawingByName("charged-labels").build();
  const marks = buildPlanModel(charged, planPageSvgRender(charged.pages[0]!));

  it("tells a mark's painted ink from its grab area, and an arrow's head and shaft from its catcher", () => {
    expect(marks.plan({ x: 335, y: 335 }).target).toMatchObject({ kind: "object", objectId: "q1", surface: "mark-ink" });
    expect(marks.plan({ x: 347, y: 347 }).target).toEqual({ kind: "object", objectId: "q1", surface: "grab" });
    expect([marks.ink({ x: 335, y: 335 }), marks.ink({ x: 347, y: 347 })]).toEqual(["object q1", "blank"]);
    const arrow = document.pages[0]!.objects.find(object => object.id === "art_arrow_003")!;
    // The shaft runs from (292, 280) to the head's base: on it, 5 px off it, and on the head.
    expect(model.plan({ x: 309.69, y: 289.31 }).target).toMatchObject({ objectId: arrow.id, surface: "shaft" });
    expect(model.plan({ x: 307.36, y: 293.73 }).target).toEqual({ kind: "object", objectId: arrow.id, surface: "catcher" });
    // Only the catcher reaches there: what is drawn under the pointer is the bond below the arrow.
    expect(model.ink({ x: 307.36, y: 293.73 })).toBe("bond m1:b2");
    expect(model.plan({ x: 358.56, y: 315.03 }).target).toMatchObject({ objectId: arrow.id, surface: "head" });
    // The recorded event surface names which of them it is.
    expect([{ x: 309.69, y: 289.31 }, { x: 307.36, y: 293.73 }, { x: 358.56, y: 315.03 }].map(point => model.plan(point).surface))
      .toEqual(["arrow-shaft", "arrow-catcher", "arrow-head"]);
    expect([{ x: 347, y: 347 }, { x: 335, y: 335 }].map(point => marks.plan(point).surface)).toEqual(["mark-grab", "mark-ink"]);
  });

  it("strokes the arrow shaft with round caps, as the stylesheet does", () => {
    // The shaft starts at (292, 280), running towards (309.69, 289.31): 0.6 px behind that end lies inside its round cap
    // (the stroke is 2 px wide) and outside a butt cap; 2 px behind lies outside both.
    const along = { x: 17.69 / Math.hypot(17.69, 9.31), y: 9.31 / Math.hypot(17.69, 9.31) };
    const behind = (distance: number) => ({ x: 292 - along.x * distance, y: 280 - along.y * distance });
    expect(model.ink(behind(0.6))).toBe("object art_arrow_003");
    expect(model.plan(behind(0.6)).surface).toBe("arrow-shaft-cap");
    expect(model.plan(behind(2)).surface).toBe("arrow-catcher");
    expect(model.ink(behind(2))).not.toBe("object art_arrow_003");
  });

  it("hits an arrow on its head beyond the shaft's catcher", () => {
    // The head's lower corner lies 8 px off the shaft, whose catcher reaches 7.
    expect(model.plan({ x: 350.7, y: 319.1 }).part).toBe("object art_arrow_003");
    expect(model.plan({ x: 349, y: 322 }).part).not.toBe("object art_arrow_003");
  });
});

describe("the baseline comparison", () => {
  it("fails on a disagreement that disappears, naming drawing, tool, point and both answers", () => {
    const before = [record({ hover: "bond m1:b1" })];
    const after = [record({})];
    const differences = diffRecords(before, after);
    expect(differences.join("\n")).toMatch(/grid \| d \| tool\.select \| p: disagreement disappeared \[hover-press, hover-fresh\]/);
    expect(differences.join("\n")).toMatch(/hover was "bond m1:b1", now "atom m1:a1"/);
  });

  it("counts lit-but-refused as a kind of its own, per drawing, tool and outcome, apart from the disagreements", () => {
    const refused = (overrides: Partial<PointRecord>) => record({ hover: "bond m1:b1", fresh: "bond m1:b1", ...overrides });
    const records = [
      refused({ point: "a", tool: "tool.benzene", press: "new molecule", refusal: "that bond cannot accept a ring" }),
      refused({ point: "b", tool: "tool.atom", press: "none" }),
      refused({ point: "c", tool: "tool.atom", drawing: "e", press: "none" }),
      refused({ point: "d", tool: "tool.atom", press: "bond m1:b1" }),
      record({ point: "e", hover: "bond m1:b1", press: "atom m1:a2" })
    ];
    const summary = summarize(records);
    expect(summary).toMatchObject({
      litButRefused: 3, litButRefusedByOutcome: { new: 1, none: 2 }, litButRefusedWithAppReason: 1,
      litButRefusedByDrawing: { d: 2, e: 1 }, litButRefusedByTool: { "tool.atom": 2, "tool.benzene": 1 },
      disagreements: { "hover-fresh": 1, "hover-press": 1, "press-fresh": 1 }
    });
    // None of them is in the disagreement totals by drawing and tool.
    expect(summary.byTool).toEqual({ "tool.select": { "hover-fresh": 1, "hover-press": 1, "press-fresh": 1 } });
  });

  it("fails on a changed, missing, extra or reordered record", () => {
    const a = record({ point: "a" }), b = record({ point: "b" });
    expect(diffRecords([a, b], [a, b])).toEqual([]);
    expect(diffRecords([a, b], [a, record({ point: "b", press: "none" })]).length).toBeGreaterThan(0);
    expect(diffRecords([a, b], [a])[0]).toMatch(/missing from the recording/);
    expect(diffRecords([a], [a, b])[0]).toMatch(/not in the baseline/);
    expect(diffRecords([a, b], [b, a])).toEqual(["records are in a different order"]);
    expect(diffRecords([a], [{ ...a, x: 1.01 }])[0]).toMatch(/x was 1, now 1.01/);
  });

  it("round-trips the compact form, a tool that skips points included, and refuses records that are not the points in order", () => {
    const points: GridPointInfo[] = ["p1", "p2"].map((point, index) =>
      ({ point, x: index, y: index, catcher: "atom m1:a1", surface: "atom-catcher", visible: "blank", front: "", incident: "", inside: "" }));
    const [p1, p2] = points as [GridPointInfo, GridPointInfo];
    const records = [
      record({ ...p1 }), record({ ...p2, hover: "bond m1:b1", restoreFailed: true, remounts: 1 }),
      record({ ...p2, tool: "tool.bond", press: undefined }),
      record({ ...p1, tool: "tool.benzene", hover: "bond m1:b1", fresh: "bond m1:b1", press: "new molecule", refusal: "that bond cannot accept a ring" }),
      record({ ...p2, tool: "tool.mechanismArrow", press: "atom m1:a1", pictureUnmodelled: "the new arrow is not modelled" })
    ];
    const unobservable = [{ point: "p3", x: 3, y: 3, reason: "not known here" }];
    const parsed = parseBaselineText(serializeCompact(records, { points, notes: ["note"], unobservable }));
    expect(parsed.summary).toEqual(summarize(records, 1));
    expect(parsed.unobservable).toEqual(unobservable);
    expect(parsed.notes).toEqual(["note"]);
    expect(parsed.records).toEqual(records.map(entry => JSON.parse(JSON.stringify(entry))));
    expect(() => serializeCompact([records[1]!, records[0]!], { points })).toThrow(/not the next point/);
    expect(() => serializeCompact([records[0]!, records[2]!, records[1]!], { points })).toThrow(/not together/);
    expect(() => serializeCompact([{ ...records[0]!, catcher: "blank" }], { points })).toThrow(/another catcher/);
    expect(() => serializeCompact([{ ...records[0]!, surface: "bond-catcher" }], { points })).toThrow(/another surface/);
    // The refused one keeps its flag and the app's reason through the compact form.
    expect(parsed.records.at(-2)).toMatchObject({ litButRefused: true, refusal: "that bond cannot accept a ring", outcome: "new" });
    // A press whose added object the plan model could not name says so, and nothing else on the record changes.
    expect(parsed.records.at(-1)).toMatchObject({ pictureUnmodelled: "the new arrow is not modelled", press: "atom m1:a1" });
    expect(parsed.records.at(-1)).not.toHaveProperty("refusal");
  });
});
