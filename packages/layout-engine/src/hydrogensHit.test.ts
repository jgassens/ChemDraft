// The H of a ring or chain NH is part of its atom, wherever the label puts it. `hydrogenSideAnchor` draws the hydrogens
// beside the N, before it, or on a line of their own below or above it, so that every bond starts at the N; the middle of
// such an H lies 11 to 17 px from its atom, outside the 8 px hit circle every tool reads (the label "NH" centered on the
// N had it 5.4 px away, inside). A moved charge sign has a hit box of its own for the same reason (ammoniumChargeHit.test.ts);
// the moved hydrogens (the H and its count) get one too (`nativeAtomLabelHydrogensHitBoxes`), joined to the circle so that
// no strip between them is dead. Only a label with moved hydrogens has one: OH, NH2, CH3, typed labels keep the targets
// they had.

import { createEmptyDocument, DocumentStylePreset, stylePresetToObjectStyle, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import {
  atomLabelAtPoint,
  atomLabelInkBoxes,
  atomLabelRunAdvance,
  atomLabelRunClipShapes,
  nativeAtomHitRadiusPx,
  nativeAtomLabelChargeHitBoxes,
  nativeAtomLabelHydrogensHitBoxes,
  nativeAtomLabelPressBoxes,
  planMoleculeAtomLabels,
  planPageSvgRender,
  type AtomLabelLayoutRun,
  type AtomLabelPlan
} from "./index";
import { elementFragments } from "./testing";

type Style = Record<string, unknown>;
type Box = { x: number; y: number; width: number; height: number };
const documentStyle: Style = stylePresetToObjectStyle(DocumentStylePreset);
const bondLength = 22;
const emptyPage = createEmptyDocument({ now: "2026-12-24T00:00:00.000Z" }).pages[0]!;

/** A molecule from atoms (id, element, x, y, extra) and bonds (id, from, to, order). */
function moleculeOf(
  atoms: readonly [id: string, element: string, x: number, y: number, extra?: Partial<MoleculeAtom>][],
  bonds: readonly [id: string, from: string, to: string, order?: MoleculeObject["bonds"][number]["order"]][],
  style: Style = documentStyle
): MoleculeObject {
  return { id: "m", type: "molecule", x: 0, y: 0, width: 600, height: 600, rotation: 0, structureFormat: "smiles", structure: "",
    superatoms: [], rGroups: [], style,
    atoms: atoms.map(([id, element, x, y, extra]) => ({ id, element, x, y, formalCharge: 0, ...extra })),
    bonds: bonds.map(([id, fromAtomId, toAtomId, order = "single"]) => ({ id, fromAtomId, toAtomId, order })) };
}

/** A regular ring of `orders.length` atoms with side 22, its first atom the N (id "n") at (300, 300), turned about it by `degrees`. */
function ring(orders: MoleculeObject["bonds"][number]["order"][], degrees: number, nitrogen: Partial<MoleculeAtom> = {}, style: Style = documentStyle): MoleculeObject {
  const size = orders.length;
  const radius = bondLength / 2 / Math.sin(Math.PI / size);
  const turn = degrees * Math.PI / 180;
  const atoms = Array.from({ length: size }, (_, index): [string, string, number, number, Partial<MoleculeAtom>?] => {
    const angle = 2 * Math.PI * index / size;
    const [x, y] = [radius * Math.sin(angle), radius - radius * Math.cos(angle)];
    return [index === 0 ? "n" : `c${index}`, index === 0 ? "N" : "C",
      300 + x * Math.cos(turn) - y * Math.sin(turn), 300 + x * Math.sin(turn) + y * Math.cos(turn), index === 0 ? nitrogen : undefined];
  });
  return moleculeOf(atoms, atoms.map(([id], index) => [`b${index}`, id, atoms[(index + 1) % size]![0], orders[index]!]), style);
}

/** Diethylamine, CCNCC, as a zigzag with its N at (300, 300) between two ethyls, turned about the N by `degrees`. */
function diethylamine(degrees: number, style: Style = documentStyle): MoleculeObject {
  const across = bondLength * Math.sqrt(3) / 2;
  const turn = degrees * Math.PI / 180;
  const at = (x: number, y: number): [number, number] => [300 + x * Math.cos(turn) - y * Math.sin(turn), 300 + x * Math.sin(turn) + y * Math.cos(turn)];
  return moleculeOf([["n", "N", ...at(0, 0)], ["c1", "C", ...at(-across, -bondLength / 2)], ["c2", "C", ...at(-2 * across, 0)],
    ["c3", "C", ...at(across, -bondLength / 2)], ["c4", "C", ...at(2 * across, 0)]],
  [["b1", "n", "c1"], ["b2", "c1", "c2"], ["b3", "n", "c3"], ["b4", "c3", "c4"]], style);
}

const pyrrole = (degrees: number, style?: Style, labelOffset?: { x: number; y: number }) =>
  ring(["single", "double", "single", "double", "single"], degrees, labelOffset ? { labelOffset } : {}, style);
// The N's label may stand off its atom by `labelOffset`, as a file's text position puts it.
const piperidine = (degrees: number, style?: Style, labelOffset?: { x: number; y: number }) =>
  ring(Array(6).fill("single"), degrees, labelOffset ? { labelOffset } : {}, style);
const piperidinium = (degrees: number, style?: Style, labelOffset?: { x: number; y: number }) =>
  ring(Array(6).fill("single"), degrees, { formalCharge: 1, ...(labelOffset ? { labelOffset } : {}) }, style);

const nitrogenPlan = (molecule: MoleculeObject): AtomLabelPlan => planMoleculeAtomLabels(molecule).find((plan) => plan.atom.id === "n")!;

/** The page point in the middle of the ink of the label's H (not its count), glyph by glyph: where a pointer would be put on it. */
function middleOfH(plan: AtomLabelPlan): { x: number; y: number } {
  const found: { x: number; y: number }[] = [];
  for (const run of plan.layout.runs) {
    if (run.script !== "normal") continue;
    const advance = atomLabelRunAdvance(run, plan.drawingStyle);
    let x = run.textAnchor === "middle" ? run.x - advance / 2 : run.textAnchor === "end" ? run.x - advance : run.x;
    for (const text of run.text) {
      const glyph: AtomLabelLayoutRun = { ...run, text, x, textAnchor: "start" };
      x += atomLabelRunAdvance(glyph, plan.drawingStyle);
      if (text !== "H") continue;
      const [{ box }] = atomLabelRunClipShapes([glyph], plan.drawingStyle)!;
      found.push({ x: plan.anchor.x + box.x + box.width / 2, y: plan.anchor.y + box.y + box.height / 2 });
    }
  }
  expect(found).toHaveLength(1);
  return found[0]!;
}

const holds = (box: Box, point: { x: number; y: number }) =>
  point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
const heldBy = (boxes: readonly Box[], point: { x: number; y: number }) => boxes.some((box) => holds(box, point));
const away = (plan: AtomLabelPlan, point: { x: number; y: number }) => Math.hypot(point.x - plan.atom.x, point.y - plan.atom.y);
/** Where the label has its hydrogens: `after` the element (its anchor has no `hydrogens`), or the anchor's `left`, `below`, `above`; undefined where they stand as they were. */
const placeOf = (plan: AtomLabelPlan) => plan.labelAnchor === undefined ? undefined : plan.labelAnchor.hydrogens ?? "after";

const turns = Array.from({ length: 24 }, (_, index) => index * 15);
const molecules = [
  { name: "pyrrole", build: pyrrole },
  { name: "piperidine", build: piperidine },
  { name: "diethylamine", build: diethylamine },
  { name: "piperidinium", build: piperidinium }
] as const;

describe("the moved hydrogens of a ring or chain NH are hit boxes of their atom", () => {
  it.each(molecules)("$name: the box holds the middle of the H, turned in steps of 15 degrees, and no strip between the circle and it is dead", ({ build }) => {
    let moved = 0;
    for (const degrees of turns) {
      const molecule = build(degrees);
      const plan = nitrogenPlan(molecule);
      const boxes = nativeAtomLabelHydrogensHitBoxes(molecule);
      const middle = middleOfH(plan);
      if (placeOf(plan) === undefined) {
        // The label as it is drawn otherwise, centered: the middle of its H lies inside the circle, which keeps it.
        expect(boxes, `turned ${degrees}`).toEqual([]);
        expect(away(plan, middle), `turned ${degrees}`).toBeLessThanOrEqual(nativeAtomHitRadiusPx);
        continue;
      }
      moved++;
      // The H moved off the atom: the circle no longer holds it.
      expect(away(plan, middle), `turned ${degrees}, ${placeOf(plan)}`).toBeGreaterThan(nativeAtomHitRadiusPx);
      expect(boxes.length, `turned ${degrees}`).toBeGreaterThan(0);
      expect(boxes.every((box) => box.atomId === "n"), `turned ${degrees}`).toBe(true);
      expect(heldBy(boxes, middle), `turned ${degrees}, ${placeOf(plan)}`).toBe(true);
      // Every point from the atom to the middle of the H is the circle's or the boxes'.
      for (let step = 0; step <= 40; step++) {
        const along = { x: plan.atom.x + (middle.x - plan.atom.x) * step / 40, y: plan.atom.y + (middle.y - plan.atom.y) * step / 40 };
        expect(away(plan, along) <= nativeAtomHitRadiusPx || heldBy(boxes, along), `turned ${degrees}, ${placeOf(plan)}, ${step}/40`).toBe(true);
      }
      // And it is the H's, not the atom's far side: the point opposite the H is no target.
      const opposite = { x: 2 * plan.atom.x - middle.x, y: 2 * plan.atom.y - middle.y };
      expect(heldBy(boxes, opposite), `turned ${degrees}, ${placeOf(plan)}`).toBe(false);
    }
    expect(moved).toBeGreaterThanOrEqual(12);
  });

  it("puts the H below, above, to the left and to the right of its N among those turns, and every one has its box", () => {
    const places = new Set<string>();
    for (const { build } of molecules) for (const degrees of turns) {
      const place = placeOf(nitrogenPlan(build(degrees)));
      if (place) places.add(place);
    }
    expect([...places].sort()).toEqual(["above", "after", "below", "left"]);
  });

  it("holds the blank between the two lines of a stacked label, which the press boxes call the gap", () => {
    // Large labels, so that the H on its own line stands clear of the element's ink and the circle with a gap between.
    let stacked = 0;
    for (const { build } of molecules) for (const degrees of turns) {
      const molecule = build(degrees, { ...documentStyle, atomLabelFontSizePx: 30 });
      const plan = nitrogenPlan(molecule);
      if (plan.labelAnchor?.hydrogens !== "below" && plan.labelAnchor?.hydrogens !== "above") continue;
      const label = nativeAtomLabelPressBoxes(molecule).labels.find(({ atomId }) => atomId === "n")!;
      const boxes = nativeAtomLabelHydrogensHitBoxes(molecule);
      expect(label.gap, `${build.name} turned ${degrees}`).toBeDefined();
      expect(boxes.length).toBeGreaterThan(0);
      const gap = label.gap!;
      for (const corner of [[gap.x, gap.y], [gap.x + gap.width, gap.y], [gap.x, gap.y + gap.height], [gap.x + gap.width, gap.y + gap.height]] as const) {
        expect(heldBy(boxes, { x: corner[0], y: corner[1] }), `${build.name} turned ${degrees}`).toBe(true);
      }
      stacked++;
    }
    expect(stacked).toBeGreaterThan(10);
  });

  it("follows the depth cue the fill is drawn with, about the label anchor", () => {
    let cued = 0;
    for (const { build } of molecules) for (const degrees of turns) {
      const flat = build(degrees);
      const molecule: MoleculeObject = { ...flat, bonds: flat.bonds.map((bond) => ({ ...bond, display: { depthWeight: 1 } })) };
      const plan = nitrogenPlan(molecule);
      if (placeOf(plan) === undefined) continue;
      const middle = middleOfH(plan);
      const scale = 1.08;
      const drawn = { x: plan.anchor.x + (middle.x - plan.anchor.x) * scale, y: plan.anchor.y + (middle.y - plan.anchor.y) * scale };
      expect(heldBy(nativeAtomLabelHydrogensHitBoxes(molecule), drawn), `${build.name} turned ${degrees}`).toBe(true);
      cued++;
    }
    expect(cued).toBeGreaterThan(10);
  });

  it("are the boxes the canvas draws as the atom's hit target, under the circles, each with a key of its own", () => {
    const molecule = piperidinium(180);
    expect(placeOf(nitrogenPlan(molecule))).toBe("below");
    const fragments = planPageSvgRender({ ...emptyPage, objects: [molecule] }).fragments.flatMap(elementFragments);
    const targets = fragments.filter((fragment) => fragment.attrs.class === "native-atom-hit-target");
    const rects = targets.filter((fragment) => fragment.tag === "rect");
    const [sign] = nativeAtomLabelChargeHitBoxes(molecule);
    const hydrogens = nativeAtomLabelHydrogensHitBoxes(molecule);
    // A label with a sign that lies outside the circle and moved hydrogens (the H and its count) has a box of each, under their own keys.
    expect(sign).toBeDefined();
    expect(hydrogens).toHaveLength(2);
    expect(rects.map((fragment) => fragment.key)).toEqual(["atom-charge-hit-m-n", "atom-hydrogens-hit-m-n-0", "atom-hydrogens-hit-m-n-1"]);
    hydrogens.forEach((box, index) => {
      const drawn = rects.find((fragment) => fragment.key === `atom-hydrogens-hit-m-n-${index}`)!;
      expect(drawn.attrs["data-atom-id"]).toBe("n");
      for (const key of ["x", "y", "width", "height"] as const) expect(Number(drawn.attrs[key])).toBeCloseTo(box[key], 9);
    });
    // Every circle follows every rect, so a point both cover is the circle's.
    const lastRect = Math.max(...rects.map((rect) => targets.indexOf(rect)));
    const firstCircle = Math.min(...targets.filter((fragment) => fragment.tag === "circle").map((circle) => targets.indexOf(circle)));
    expect(firstCircle).toBeGreaterThan(lastRect);
  });

  it("leave the blank beside the H and above its count to the page, as the press boxes do", () => {
    let checked = 0;
    for (const degrees of turns) {
      const molecule = piperidinium(degrees);
      const plan = nitrogenPlan(molecule);
      if (plan.labelAnchor?.hydrogens !== "below" && plan.labelAnchor?.hydrogens !== "above") continue;
      // The runs are N, H, its count, the sign; the count is set lower than the H, so that its upper right corner is blank.
      const [, h, count] = atomLabelInkBoxes(plan);
      const blank = { x: plan.anchor.x + count!.x + count!.width * 0.75, y: plan.anchor.y + (h!.y + count!.y) / 2 };
      const label = nativeAtomLabelPressBoxes(molecule).labels.find(({ atomId }) => atomId === "n")!;
      expect(count!.y, `turned ${degrees}`).toBeGreaterThan(h!.y + 1);
      expect(atomLabelAtPoint(nativeAtomLabelPressBoxes(molecule), blank), `turned ${degrees}`).toBeUndefined();
      expect(label.letters.some((box) => holds(box, blank))).toBe(false);
      expect(heldBy(nativeAtomLabelHydrogensHitBoxes(molecule), blank), `turned ${degrees}`).toBe(false);
      checked++;
    }
    expect(checked).toBeGreaterThan(5);
  });

  it("has a label with moved hydrogens and a sign take a point on the H for the H's box, and the sign's for the sign's", () => {
    const molecule = piperidinium(180);
    const plan = nitrogenPlan(molecule);
    const [sign] = nativeAtomLabelChargeHitBoxes(molecule);
    expect(heldBy(nativeAtomLabelHydrogensHitBoxes(molecule), middleOfH(plan))).toBe(true);
    expect(holds(sign!, middleOfH(plan))).toBe(false);
  });

  it("reads the press boxes as it did: a point on the H is its label's, with or without the new box", () => {
    for (const degrees of turns) {
      const molecule = piperidine(degrees);
      const plan = nitrogenPlan(molecule);
      if (placeOf(plan) === undefined) continue;
      const hit = atomLabelAtPoint(nativeAtomLabelPressBoxes(molecule), middleOfH(plan));
      expect(hit, `turned ${degrees}`).toMatchObject({ atomId: "n", drawn: true });
    }
  });

  it("gives no box where the circle holds all of the hydrogens, and caches the boxes per molecule", () => {
    const tiny = piperidine(180, { ...documentStyle, atomLabelFontSizePx: 4 });
    expect(placeOf(nitrogenPlan(tiny))).toBeDefined();
    expect(nativeAtomLabelHydrogensHitBoxes(tiny)).toEqual([]);
    const molecule = piperidine(180);
    expect(nativeAtomLabelHydrogensHitBoxes(molecule)).toHaveLength(1);
    expect(nativeAtomLabelHydrogensHitBoxes(molecule)).toBe(nativeAtomLabelHydrogensHitBoxes(molecule));
  });

  it("gives no box to a label whose hydrogens stand as they were: OH, NH2, a typed label, a file's text position", () => {
    // Phenol and aniline: one bond each, so the label is OH and NH2, centered on the atom (or "HO", "H2N" at a bond from the right).
    const aryl = (element: string, label?: Partial<MoleculeAtom>) => moleculeOf([["x", element, 300, 300, label], ["c1", "C", 322, 300], ["c2", "C", 333, 319.05], ["c3", "C", 322, 338.1]],
      [["b1", "x", "c1"], ["b2", "c1", "c2", "double"], ["b3", "c2", "c3"]]);
    for (const molecule of [aryl("O"), aryl("N"), moleculeOf([["x", "O", 300, 300], ["c1", "C", 278, 300]], [["b1", "x", "c1"]]),
      aryl("N", { element: "NH2", labelLiteral: true }), aryl("O", { element: "OH", labelLiteral: true })]) {
      expect(nativeAtomLabelHydrogensHitBoxes(molecule)).toEqual([]);
      expect(nativeAtomLabelChargeHitBoxes(molecule)).toEqual([]);
      const rects = planPageSvgRender({ ...emptyPage, objects: [molecule] }).fragments.flatMap(elementFragments)
        .filter((fragment) => fragment.tag === "rect" && fragment.attrs.class === "native-atom-hit-target");
      expect(rects).toEqual([]);
    }
    // A ring N typed "NH" is a literal label with no hydrogens of its own to move.
    expect(nativeAtomLabelHydrogensHitBoxes(ring(Array(6).fill("single"), 0, { element: "NH", labelLiteral: true }))).toEqual([]);
    // An N drawn at a file's text position (`labelOffset`) with its hydrogens after it never moved them.
    for (const degrees of turns) {
      const molecule = ring(Array(6).fill("single"), degrees, { labelOffset: { x: 0, y: 0 } });
      if (nitrogenPlan(molecule).labelAnchor?.hydrogens === undefined) expect(nativeAtomLabelHydrogensHitBoxes(molecule), `turned ${degrees}`).toEqual([]);
    }
  });

  it("gives a label that stands away from its atom no box, so that no box runs across the drawing to a bond", () => {
    // A 22 px piperidinium turned 30 degrees, its N label put 8 px right and 38 px down (`labelOffset`, as an imported drawing has it):
    // the H is still placed below the element, but the label stands well off the N.
    const molecule = piperidinium(30, undefined, { x: 8, y: 38 });
    const plan = nitrogenPlan(molecule);
    expect(placeOf(plan)).toBe("below");
    expect(away(plan, plan.anchor)).toBeGreaterThan(nativeAtomHitRadiusPx);
    expect(nativeAtomLabelHydrogensHitBoxes(molecule)).toEqual([]);
    // The middle of every bond, the C-C bond after the N's own included, lies in no hydrogens box: it is the bond's.
    const boxes = nativeAtomLabelHydrogensHitBoxes(molecule);
    for (const bond of molecule.bonds) {
      const [from, to] = [bond.fromAtomId, bond.toAtomId].map((id) => molecule.atoms.find((atom) => atom.id === id)!);
      expect(heldBy(boxes, { x: (from!.x + to!.x) / 2, y: (from!.y + to!.y) / 2 }), bond.id).toBe(false);
    }
    // Nor does the canvas draw a hydrogens rect for it.
    const keys = planPageSvgRender({ ...emptyPage, objects: [molecule] }).fragments.flatMap(elementFragments).map((fragment) => String(fragment.key));
    expect(keys.filter((key) => key.startsWith("atom-hydrogens-hit-"))).toEqual([]);
  });

  it("gives a label standing 11 px off its atom no box, so that the eraser at the middle of a C-C bond takes the bond, not the N", () => {
    // A regular 22 px piperidine turned 14 degrees about its N at (300, 300), the label put (+7.778, +7.778) off the N: the element's
    // letter still met the 8 px circle, so the box that joins the H to the circle ran across the middle of the bond after the N's own.
    const molecule = piperidine(14, undefined, { x: 7.778, y: 7.778 });
    const plan = nitrogenPlan(molecule);
    expect(placeOf(plan)).toBeDefined();
    expect(away(plan, plan.anchor)).toBeGreaterThan(8);
    const bond = { x: 313.164, y: 325.956 };
    const [c1, c2] = [molecule.atoms.find((atom) => atom.id === "c1")!, molecule.atoms.find((atom) => atom.id === "c2")!];
    expect(Math.hypot(bond.x - (c1.x + c2.x) / 2, bond.y - (c1.y + c2.y) / 2)).toBeLessThan(0.01);
    expect(nativeAtomLabelHydrogensHitBoxes(molecule)).toEqual([]);
    expect(heldBy(nativeAtomLabelHydrogensHitBoxes(molecule), bond)).toBe(false);
  });

  it("keeps the box of a label moved by 0 to 3 px in any of eight directions, with the middle of the H in it", () => {
    let checked = 0;
    for (const build of [piperidine, piperidinium]) for (const degrees of turns) for (const px of [0, 1, 2, 3]) for (let direction = 0; direction < 8; direction++) {
      const angle = direction * Math.PI / 4;
      const offset = { x: px * Math.cos(angle), y: px * Math.sin(angle) };
      const molecule = build(degrees, undefined, offset);
      const plan = nitrogenPlan(molecule);
      // Moved off its place, the label may have its hydrogens after the element, where a file's text position never moved them.
      if (plan.labelAnchor?.hydrogens === undefined) continue;
      const boxes = nativeAtomLabelHydrogensHitBoxes(molecule);
      const middle = middleOfH(plan);
      const where = `${build.name} turned ${degrees}, ${px} px at ${direction * 45}, ${placeOf(plan)}`;
      expect(away(plan, middle) > nativeAtomHitRadiusPx, where).toBe(true);
      expect(boxes.length, where).toBeGreaterThan(0);
      expect(heldBy(boxes, middle), where).toBe(true);
      checked++;
    }
    expect(checked).toBeGreaterThan(400);
  });

  it("holds the middle of no ring bond that does not end at the N, at any turn or offset, unless the H's own ink does", () => {
    // Default style; piperidine, piperidinium and pyrrole turned in steps of 10 degrees, the N's label put 0 to 20 px off it in eight directions.
    const inkOfH = (plan: AtomLabelPlan): Box[] => plan.layout.runs.flatMap((run) => {
      if (run.script !== "normal") return [];
      const advance = atomLabelRunAdvance(run, plan.drawingStyle);
      let x = run.textAnchor === "middle" ? run.x - advance / 2 : run.textAnchor === "end" ? run.x - advance : run.x;
      return [...run.text].flatMap((text) => {
        const glyph: AtomLabelLayoutRun = { ...run, text, x, textAnchor: "start" };
        x += atomLabelRunAdvance(glyph, plan.drawingStyle);
        if (text !== "H") return [];
        const [{ box }] = atomLabelRunClipShapes([glyph], plan.drawingStyle)!;
        return [{ x: plan.anchor.x + box.x, y: plan.anchor.y + box.y, width: box.width, height: box.height }];
      });
    });
    let swept = 0, kept = 0;
    const taken: string[] = [];
    for (const build of [piperidine, piperidinium, pyrrole]) for (let degrees = 0; degrees < 360; degrees += 10) for (let px = 0; px <= 20; px += 2) for (let direction = 0; direction < 8; direction++) {
      const angle = direction * Math.PI / 4;
      const molecule = build(degrees, undefined, { x: px * Math.cos(angle), y: px * Math.sin(angle) });
      const plan = nitrogenPlan(molecule);
      const boxes = nativeAtomLabelHydrogensHitBoxes(molecule);
      swept++;
      if (boxes.length > 0) kept++;
      const hydrogen = inkOfH(plan);
      for (const bond of molecule.bonds) {
        if (bond.fromAtomId === "n" || bond.toAtomId === "n") continue;
        const [from, to] = [bond.fromAtomId, bond.toAtomId].map((id) => molecule.atoms.find((atom) => atom.id === id)!);
        const middle = { x: (from!.x + to!.x) / 2, y: (from!.y + to!.y) / 2 };
        if (heldBy(boxes, middle) && !heldBy(hydrogen, middle)) taken.push(`${build.name} turned ${degrees}, ${px} px at ${direction * 45}, ${bond.id}`);
      }
    }
    expect(taken).toEqual([]);
    expect(swept).toBe(3 * 36 * 11 * 8);
    // The sweep reaches labels that keep their box (those at the atom), so a passing sweep is not an empty one.
    expect(kept).toBeGreaterThan(100);
  }, 120_000);

  it("gives the H of a hydrogen bond the box too, where the bond turns it to the acceptor", () => {
    // An amide N-H...O=C: the N has one ordinary bond and a hydrogen bond to the O of a carbonyl, so its H is drawn on the dashed line.
    let moved = 0;
    for (const degrees of turns) {
      const turn = degrees * Math.PI / 180;
      const at = (x: number, y: number): [number, number] => [300 + x * Math.cos(turn) - y * Math.sin(turn), 300 + x * Math.sin(turn) + y * Math.cos(turn)];
      const molecule = moleculeOf([["n", "N", ...at(0, 0)], ["c1", "C", ...at(-19, 11)], ["o", "O", ...at(45, 0)], ["c2", "C", ...at(60, 17)]],
        [["b1", "n", "c1"], ["b2", "o", "c2", "double"], ["bh", "n", "o", "hydrogen"]]);
      const plan = nitrogenPlan(molecule);
      if (placeOf(plan) === undefined) {
        expect(nativeAtomLabelHydrogensHitBoxes(molecule), `turned ${degrees}`).toEqual([]);
        continue;
      }
      moved++;
      const middle = middleOfH(plan);
      if (away(plan, middle) <= nativeAtomHitRadiusPx) {
        expect(nativeAtomLabelHydrogensHitBoxes(molecule), `turned ${degrees}`).toEqual([]);
      } else {
        const boxes = nativeAtomLabelHydrogensHitBoxes(molecule);
        expect(boxes.length, `turned ${degrees}`).toBeGreaterThan(0);
        expect(boxes.every((box) => box.atomId === "n"), `turned ${degrees}`).toBe(true);
        expect(heldBy(boxes, middle), `turned ${degrees}, ${placeOf(plan)}`).toBe(true);
      }
    }
    expect(moved).toBeGreaterThan(0);
  });
});

// Exports skip every `native-atom-hit-target` by its class, as for the sign's rect, so the new rect never reaches an SVG or a PDF.
describe("the new hit rect is a native-atom-hit-target like the sign's, which exports leave out", () => {
  it("carries the class and every attribute of the sign's rect", () => {
    const rects = planPageSvgRender({ ...emptyPage, objects: [piperidinium(180)] }).fragments.flatMap(elementFragments);
    const sign = rects.find((fragment) => fragment.key === "atom-charge-hit-m-n")!;
    const hydrogens = rects.find((fragment) => fragment.key === "atom-hydrogens-hit-m-n-0")!;
    expect(sign).toBeDefined();
    expect(hydrogens).toBeDefined();
    expect(Object.keys(hydrogens.attrs).sort()).toEqual(Object.keys(sign.attrs).sort());
    expect(hydrogens.attrs.class).toBe("native-atom-hit-target");
    expect(hydrogens.attrs["data-hit-target"]).toBe("atom");
  });
});
