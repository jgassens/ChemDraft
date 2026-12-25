// A group inside a chain whose file said which end meets which bond (`MoleculeAtom.labelEnds`) reads with each end at its
// own bond, however the chain is flipped or turned; every label without the record is drawn as before.

import { createEmptyDocument, DocumentStylePreset, SketchStylePreset, stylePresetToObjectStyle, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { afterEach, describe, expect, it } from "vitest";
import {
  atomLabelAtPoint, atomLabelRunAdvance, atomLabelRunClipShapes, nativeAtomHitRadiusPx, nativeAtomLabelHydrogensHitBoxes, nativeAtomLabelPressBoxes, nativeLabelEndsReading,
  nativeLabelSplit, nativeLabelTurned, nativeLabelUnits, planMoleculeAtomLabels, planPageSvgRender, type AtomLabelPlan
} from "./index";
import { elementFragments } from "./testing";

// The sweeps run without a pause; this lets the test runner answer between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
const documentStyle = stylePresetToObjectStyle(DocumentStylePreset);
const handwriting = stylePresetToObjectStyle(SketchStylePreset);
const center = { x: 300, y: 300 };
const page = createEmptyDocument({ now: "2026-12-24T00:00:00.000Z" }).pages[0]!;

/** Each group's two parts, the first at the left bond of the unturned drawing. */
const groups: Readonly<Record<string, readonly [string, string]>> = {
  CONH: ["CO", "NH"], NHCO: ["NH", "CO"], COO: ["CO", "O"], CO2: ["CO", "O"], OCO: ["O", "CO"], SO2NH: ["SO2", "NH"], CONMe: ["CO", "NMe"],
  CH2CONH: ["CH2CO", "NH"]
};

/** The group "g" at (300, 300) with the neighbors "a", "b", ... at these offsets; "a" and "b" are the recorded ones. */
function chain(label: string, offsets: readonly Point[], atom: Partial<MoleculeAtom> = {}, style: Record<string, unknown> = documentStyle): MoleculeObject {
  const ids = offsets.map((_, index) => "abcd"[index]!);
  const parts = groups[label];
  return { id: "m", type: "molecule", x: 0, y: 0, width: 600, height: 600, rotation: 0, structureFormat: "smiles", structure: "",
    superatoms: [], rGroups: [], style,
    atoms: [
      { id: "g", element: label, ...center, formalCharge: 0, labelLiteral: true,
        ...(parts ? { labelEnds: parts.map((text, index) => ({ text, atomId: "ab"[index]! })) } : {}), ...atom },
      ...ids.map((id, index) => ({ id, element: "C", x: center.x + offsets[index]!.x, y: center.y + offsets[index]!.y, formalCharge: 0 }))
    ],
    bonds: ids.map((id, index) => ({ id: `b${index}`, fromAtomId: "g", toAtomId: id, order: "single" })) };
}
const at = (degrees: number, length = 22): Point => ({ x: length * Math.cos(degrees * Math.PI / 180), y: length * Math.sin(degrees * Math.PI / 180) });
const planOf = (molecule: MoleculeObject): AtomLabelPlan => planMoleculeAtomLabels(molecule).find((plan) => plan.atom.id === "g")!;
/** The label's lines as drawn, top to bottom, its charge left out. */
const linesOf = (plan: AtomLabelPlan): string[] => {
  const upper = plan.labelAnchor?.stacked?.upper;
  return upper === undefined ? [plan.label] : [plan.label.slice(0, upper), plan.label.slice(upper)];
};
const drawn = (molecule: MoleculeObject) => linesOf(planOf(molecule));

/** Each letter as drawn: its character, the line it is on and its ink on the page. */
function lettersOf(plan: AtomLabelPlan): { text: string; upper: boolean; box: Box }[] {
  let seen = 0;
  return plan.layout.runs.flatMap((run) => {
    const advance = atomLabelRunAdvance(run, plan.drawingStyle);
    let x = run.textAnchor === "middle" ? run.x - advance / 2 : run.textAnchor === "end" ? run.x - advance : run.x;
    return [...run.text].map((text) => {
      const letter = { ...run, text, x, textAnchor: "start" as const };
      x += atomLabelRunAdvance(letter, plan.drawingStyle);
      const { box } = atomLabelRunClipShapes([letter], plan.drawingStyle)![0]!;
      return { text, upper: seen++ < (plan.labelAnchor?.stacked?.upper ?? Infinity), box: { ...box, x: box.x + plan.anchor.x, y: box.y + plan.anchor.y } };
    });
  });
}
const middle = (box: Box): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const distance = (box: Box, point: Point) =>
  Math.hypot(Math.max(box.x - point.x, 0, point.x - box.x - box.width), Math.max(box.y - point.y, 0, point.y - box.y - box.height));

describe("the letters of an in-chain group", () => {
  it.each([
    ["CONH", "HNOC"], ["NHCO", "OCHN"], ["COO", "OOC"], ["CO2", "O2C"], ["OCO", "OCO"], ["SO2NH", "HNO2S"], ["CONMe", "MeNOC"], ["CH2CONH", "HNOCH2C"]
  ])("%s turned is %s, and turned again is itself", (label, turned) => {
    expect(nativeLabelTurned(label)).toBe(turned);
    expect(nativeLabelTurned(turned)).toBe(label);
    expect(nativeLabelEndsReading(label, groups[label]!.map((text) => ({ text })))).toBe("forward");
  });

  it("reads a label written backward, and none that is not made of the two parts", () => {
    const ends = [{ text: "CO" }, { text: "NH" }];
    expect(nativeLabelEndsReading("HNOC", ends)).toBe("turned");
    for (const label of ["CONMe", "NHCO", "CO", "CONH2"]) expect(nativeLabelEndsReading(label, ends)).toBeUndefined();
    expect(nativeLabelSplit("HNOC", 2, true)).toEqual(["CO", "NH"]);
  });

  it("splits no label with a mass number, parentheses or a charge", () => {
    for (const label of ["13CONH", "CO(NH)", "CO+NH"]) expect(nativeLabelUnits(label)).toBeUndefined();
  });
});

describe("an in-chain group with a record of its ends", () => {
  // The chain as opened: the first neighbor to the lower left, the second to the lower right.
  const left = { x: -26, y: 15 }, right = { x: 26, y: 15 };
  const turned = ({ x, y }: Point): Point => ({ x: -y, y: x });
  const poses: readonly [string, (point: Point) => Point][] = [
    ["as opened", (point) => point],
    ["flipped left to right", ({ x, y }) => ({ x: -x, y })],
    ["flipped top to bottom", ({ x, y }) => ({ x, y: -y })],
    ["turned 90", turned],
    ["turned 180", (point) => turned(turned(point))],
    ["turned 270", (point) => turned(turned(turned(point)))]
  ];
  // Turned 90 degrees clockwise the bonds pull to the left with the first on top, turned 270 to the right with the second on top.
  it.each<[string, string, string, readonly [string, string], readonly [string, string]]>([
    ["CONH", "CONH", "HNOC", ["CO", "NH"], ["HN", "OC"]],
    ["NHCO", "NHCO", "OCHN", ["NH", "CO"], ["OC", "HN"]],
    ["COO", "COO", "OOC", ["CO", "O"], ["O", "OC"]],
    ["CO2", "CO2", "O2C", ["CO", "O"], ["O", "OC"]],
    ["OCO", "OCO", "OCO", ["O", "CO"], ["OC", "O"]],
    ["SO2NH", "SO2NH", "HNO2S", ["SO2", "NH"], ["HN", "O2S"]],
    ["CONMe", "CONMe", "MeNOC", ["CO", "NMe"], ["MeN", "OC"]],
    ["CH2CONH", "CH2CONH", "HNOCH2C", ["CH2CO", "NH"], ["HN", "OCH2C"]]
  ])("%s turns with its bonds", (label, forward, backward, on90, on270) => {
    const expected = [[forward], [backward], [forward], on90, [backward], on270];
    expect(poses.map(([, pose]) => drawn(chain(label, [pose(left), pose(right)])))).toEqual(expected);
  });

  it("is drawn to the last number as it was where its order already fits", () => {
    for (const label of Object.keys(groups)) {
      expect(planOf(chain(label, [left, right])).layout).toEqual(planOf(chain(label, [left, right], { labelEnds: undefined })).layout);
    }
  });

  // The count stays a small letter below the line and the charge is the atom's own, not the count read into it.
  it.each<[string, string, string, readonly [string, string], readonly [string, string]]>([
    ["CONH", "CONH", "HNOC", ["CO", "NH"], ["HN", "OC"]],
    ["SO2NH", "SO2NH", "HNO2S", ["SO2", "NH"], ["HN", "O2S"]],
    ["CO2", "CO2", "O2C", ["CO", "O"], ["O", "OC"]]
  ])("%s with a charge turns with its bonds and shows that charge", (label, forward, backward, on90, on270) => {
    const expected = [[forward], [backward], [forward], on90, [backward], on270];
    for (const [formalCharge, charge] of [[1, "+"], [-1, "-"], [2, "2+"]] as const) for (const [index, [name, pose]] of poses.entries()) {
      const plan = planOf(chain(label, [pose(left), pose(right)], { formalCharge })), message = `${name} ${charge}`;
      const runs = plan.layout.runs, letters = runs.slice(0, -1), upper = plan.labelAnchor?.stacked?.upper;
      const text = letters.map((run) => run.text).join("");
      expect(upper === undefined ? [text] : [text.slice(0, upper), text.slice(upper)], message).toEqual(expected[index]);
      expect(runs.at(-1), message).toMatchObject({ text: charge, script: "superscript" });
      expect(letters.every((run) => run.script === (/\d/.test(run.text) ? "subscript" : "normal")), message).toBe(true);
      expect(plan.layout.chargeHitBounds, message).toBeDefined();
      expect(plan.label, message).toBe(`${text}${charge}`);
    }
  });

  it("draws a charged label in its stored order as it was where its text already told the charge", () => {
    for (const [label, formalCharge] of [["CONH", 1], ["CONH", -1], ["SO2NH", 1]] as const) {
      expect(planOf(chain(label, [left, right], { formalCharge })).layout)
        .toEqual(planOf(chain(label, [left, right], { formalCharge, labelEnds: undefined })).layout);
    }
  });

  it.each([
    ["the document font", documentStyle], ["the handwriting font", handwriting], ["bold", { ...documentStyle, atomLabelFontWeight: 700 }]
  ])("sets no letter of a turned label against the next, in %s", (_name, style) => {
    const labels = { ...groups, SO2CH2: ["SO2", "CH2"], CH2OCH2: ["CH2O", "CH2"] };
    for (const [label, parts] of Object.entries(labels)) for (const formalCharge of [0, 1]) {
      const plan = planOf(chain(label, [right, left], { formalCharge, labelEnds: parts.map((text, index) => ({ text, atomId: "ab"[index]! })) }, style));
      expect(plan.labelAnchor?.inChain?.redrawn).toBe(true);
      const { runs } = plan.layout;
      const ink = runs.map((run) => atomLabelRunClipShapes([run], plan.drawingStyle)!.map(({ box }) => box));
      for (let index = 1; index < runs.length; index++) {
        const end = Math.max(...ink[index - 1]!.map((box) => box.x + box.width)), start = Math.min(...ink[index]!.map((box) => box.x));
        expect(start - end, `${label} ${formalCharge} ${runs[index - 1]!.text}|${runs[index]!.text}`).toBeGreaterThan(0);
      }
    }
  });

  // Changed with the mirror rule (a turned label on one line stands as the mirror image of the stored one, so it now reads the
  // file's text position instead of ignoring it): only the stacked label still ignores `labelOffset` and stands on its atom.
  it("stands on its atom where it is on two lines, and where the file wrote its text in its stored order", () => {
    const labelOffset = { x: -13.9, y: 5 };
    for (const [name, pose] of poses) for (const formalCharge of [0, 1]) {
      const offsets = [pose(left), pose(right)];
      const moved = chain("CONH", offsets, { labelOffset, formalCharge }), plan = planOf(moved), plain = chain("CONH", offsets, { formalCharge });
      if (plan.label.startsWith("CONH") && !plan.labelAnchor?.stacked) {
        expect(plan.anchor, name).toEqual({ x: center.x + labelOffset.x, y: center.y + labelOffset.y });
        continue;
      }
      if (!plan.labelAnchor?.stacked) continue;
      expect(plan.anchor, name).toEqual(center);
      expect(plan.layout, name).toEqual(planOf(plain).layout);
      expect(bondLines(moved), name).toEqual(bondLines(plain));
      expect(nativeAtomLabelPressBoxes(moved), name).toEqual(nativeAtomLabelPressBoxes(plain));
      expect(nativeAtomLabelHydrogensHitBoxes(moved), name).toEqual(nativeAtomLabelHydrogensHitBoxes(plain));
    }
  });

  it("stands where the stored label's text position puts it, mirrored, where it is turned on one line", () => {
    const labelOffset = { x: -13.9, y: 5 };
    for (const formalCharge of [0, 1]) {
      const stored = planOf(chain("CONH", [left, right], { labelOffset, formalCharge }));
      const turnedPlan = planOf(chain("CONH", [right, left], { labelOffset, formalCharge }));
      expect(turnedPlan.label.startsWith("HNOC")).toBe(true);
      expect(turnedPlan.anchor).toEqual(center);
      const inkMiddle = (plan: AtomLabelPlan, shift: Point) => {
        const letters = lettersOf(plan).filter(({ text }) => text !== "+");
        return (Math.min(...letters.map(({ box }) => box.x)) + Math.max(...letters.map(({ box }) => box.x + box.width))) / 2 - shift.x;
      };
      expect(Math.abs(inkMiddle(turnedPlan, center) + inkMiddle(stored, center))).toBeLessThan(0.05);
      expect(turnedPlan.layout.runs[0]!.y).toBeCloseTo(labelOffset.y, 6);
    }
  });

  it("turns a label its file holds backward", () => {
    const record = { labelEnds: [{ text: "CO", atomId: "a" }, { text: "NH", atomId: "b" }] };
    expect(drawn(chain("HNOC", [left, right], record))).toEqual(["CONH"]);
    expect(drawn(chain("HNOC", [right, left], record))).toEqual(["HNOC"]);
  });

  it("stays on one line at exactly 45 degrees, whatever the rounding", () => {
    for (const turn of [45, 135, 225, 315]) for (const off of [-1e-6, 0, 1e-6]) {
      const lines = drawn(chain("CONH", [at(turn + off), at(turn + 180 + off)]));
      expect(lines, `${turn} ${off}`).toEqual([turn === 135 || turn === 225 ? "CONH" : "HNOC"]);
    }
  });

  it.each<[string, readonly Point[], [string | undefined, string | undefined], string[]]>([
    ["one known neighbor at the left", [left], ["a", undefined], ["CONH"]],
    ["one known neighbor at the right", [right], ["a", undefined], ["HNOC"]],
    ["the second end's neighbor at the left", [left], [undefined, "a"], ["HNOC"]],
    ["both known neighbors, whatever third one is drawn", [right, left, at(-90)], ["a", "b"], ["HNOC"]],
    ["a new neighbor at the one free end", [right, left], ["a", undefined], ["HNOC"]],
    ["a new neighbor at the one free end, in a chain that runs up", [at(80), at(-80)], [undefined, "a"], ["OC", "HN"]]
  ])("turns with %s", (_name, offsets, [first, second], expected) => {
    const end = (text: string, atomId: string | undefined) => ({ text, ...(atomId ? { atomId } : {}) });
    expect(drawn(chain("CONH", offsets, { labelEnds: [end("CO", first), end("NH", second)] }))).toEqual(expected);
  });

  it.each<[string, readonly Point[], Partial<MoleculeAtom>]>([
    ["no neighbor is known", [right, left], { labelEnds: [{ text: "CO" }, { text: "NH" }] }],
    ["two new neighbors are drawn", [right, left, at(90)], { labelEnds: [{ text: "CO", atomId: "a" }, { text: "NH" }] }],
    ["the label no longer spells the parts", [right, left], { element: "CONMe" }],
    ["the label was typed", [right, left], { labelEnds: undefined }],
    ["the label was typed, in a chain that runs up", [at(80), at(-80)], { labelEnds: undefined }]
  ])("is drawn as any label when %s", (_name, offsets, atom) => {
    const molecule = chain("CONH", offsets, atom);
    const plain = chain("CONH", offsets, { ...atom, labelEnds: undefined });
    expect(planOf(molecule).label).toBe(molecule.atoms[0]!.element);
    expect(planOf(molecule).layout).toEqual(planOf(plain).layout);
  });

  it.each([
    { atomLabelAlignment: "left" }, { atomLabelAlignment: "right" }, { atomLabelAlignment: "center" },
    { atomLabelPlacement: "above" }, { atomLabelPlacement: "below" }
  ])("leaves a label with an alignment or a place of its own alone: %o", (setting) => {
    const style = { ...documentStyle, ...setting };
    for (const offsets of [[right, left], [at(90), at(-90)]]) {
      expect(planOf(chain("CONH", offsets, {}, style)).layout).toEqual(planOf(chain("CONH", offsets, { labelEnds: undefined }, style)).layout);
    }
  });
});

describe("an in-chain group on two lines", () => {
  const pose = { pullsLeft: [at(120), at(-120)], pullsRight: [at(60), at(-60)], straight: [at(90), at(-90)] };
  const styles = [["the document font", documentStyle], ["the handwriting font", handwriting]] as const;

  it("turns only the line whose own bond goes to the right in a straight chain, however long its bonds are", () => {
    for (const lengths of [[22, 22], [22, 34], [34, 22]] as const) {
      const lines = (first: number) => drawn(chain("CONH", [at(first, lengths[0]), at(first + 180, lengths[1])]));
      expect([60, 90, 120, 240, 270, 300].map(lines)).toEqual([["NH", "OC"], ["NH", "CO"], ["HN", "CO"], ["CO", "HN"], ["CO", "NH"], ["OC", "NH"]]);
    }
  });

  it("turns each line by its own bond where that goes clearly to one side, and by both bonds where it is nearer to upright", () => {
    const lines = (first: number, second: number) => drawn(chain("CONH", [at(first), at(second)]));
    expect(lines(65, 215)).toEqual(["NH", "OC"]);
    expect(lines(115, 325)).toEqual(["HN", "CO"]);
    for (const angle of [80, 90, 100]) {
      expect(lines(angle, 230), `pull to the left, ${angle}`).toEqual(["NH", "CO"]);
      expect(lines(angle, 310), `pull to the right, ${angle}`).toEqual(["HN", "OC"]);
      expect(lines(angle, angle + 180), `no pull, ${angle}`).toEqual(["NH", "CO"]);
    }
  });

  it.each<[string, readonly [string, string], readonly [string, string]]>([
    ["C2CH2", ["C2", "CH2"], ["H2C", "C2"]], ["C4", ["C3", "C"], ["C", "C3"]], ["CH2C2", ["CH2", "C2"], ["C2", "H2C"]]
  ])("%s keeps the letter its bond meets on the atom, with the count after it", (label, on90, on270) => {
    const labelEnds = on90.map((text, index) => ({ text, atomId: "ab"[index]! }));
    expect(drawn(chain(label, [...pose.pullsLeft].reverse(), { labelEnds }))).toEqual(on90);
    expect(drawn(chain(label, pose.pullsRight, { labelEnds }))).toEqual(on270);
    for (const offsets of Object.values(pose)) for (const order of [offsets, [...offsets].reverse()]) {
      const plan = planOf(chain(label, order, { labelEnds })), letters = lettersOf(plan);
      for (const upper of [true, false]) {
        const line = letters.filter((letter) => letter.upper === upper), carbon = line.findIndex(({ text }) => text === "C");
        expect(middle(line[carbon]!.box).x).toBeCloseTo(center.x, 0);
        expect(line.slice(carbon + 1).every(({ box }) => box.x > line[carbon]!.box.x + line[carbon]!.box.width)).toBe(true);
      }
    }
    // Drawn at every angle, with and without a charge.
    for (let angle = 0; angle < 360; angle += 5) for (const bend of [120, 180]) for (const formalCharge of [0, 1, -2]) {
      expect(planOf(chain(label, [at(angle), at(angle + bend)], { labelEnds, formalCharge })).layout.runs.length).toBeGreaterThan(1);
    }
  });

  it("puts the N of CONiPr on the atom, not an Ni", () => {
    const labelEnds = [{ text: "CO", atomId: "a" }, { text: "NiPr", atomId: "b" }];
    for (const [offsets, line] of [[pose.pullsLeft, "NiPr"], [pose.pullsRight, "iPrN"]] as const) {
      const molecule = chain("CONiPr", offsets, { labelEnds });
      expect(drawn(molecule)).toContain(line);
      expect(middle(lettersOf(planOf(molecule)).find(({ text }) => text === "N")!.box).x).toBeCloseTo(center.x, 0);
    }
  });

  it.each(styles)("keeps the ink of the lines apart, counts included, and is centered on its atom, in %s", (_name, style) => {
    for (const label of Object.keys(groups)) for (const [name, offsets] of Object.entries(pose)) for (const order of [offsets, [...offsets].reverse()]) {
      const plan = planOf(chain(label, order, {}, style)), letters = lettersOf(plan);
      const upper = letters.filter((letter) => letter.upper), lower = letters.filter((letter) => !letter.upper);
      const bottom = Math.max(...upper.map(({ box }) => box.y + box.height)), top = Math.min(...lower.map(({ box }) => box.y));
      expect(top - bottom, `${label} ${name}`).toBeGreaterThan(0.04 * plan.fontSizePx);
      // The bonded symbol of each line stands on the atom's x: the first letter, or the last where the bonds pull right.
      for (const line of [upper, lower]) {
        const { box } = name === "pullsRight" ? line[line.length - 1]! : line[0]!;
        const reach = name === "pullsRight" ? box.x + box.width : box.x;
        expect(Math.abs(reach - center.x), `${label} ${name}`).toBeLessThan(plan.fontSizePx * 0.95);
        expect(name === "pullsRight" ? reach >= center.x : reach <= center.x, `${label} ${name}`).toBe(true);
      }
      const letterRows = plan.layout.runs.filter((run) => run.script === "normal").map((run) => run.y);
      const plain = planOf(chain(label, order, { labelEnds: undefined }, style)).layout.runs[0]!.y;
      expect((Math.min(...letterRows) + Math.max(...letterRows)) / 2).toBeCloseTo(plain, 6);
    }
  });

  it("keeps a charge at the end of the label, clear of both bonds and both lines", () => {
    for (const label of ["CONH", "SO2NH", "CO2"]) for (const bend of [120, 180]) for (let angle = 0; angle < 360; angle += 5) {
      const molecule = chain(label, [at(angle), at(angle + bend)], { formalCharge: 1 });
      const plan = planOf(molecule);
      if (!plan.labelAnchor?.stacked) continue;
      const letters = lettersOf(plan), sign = letters.find(({ text }) => text === "+")!;
      const inked = letters.filter((letter) => letter !== sign);
      const apart = Math.min(...inked.map(({ box }) => Math.hypot(
        Math.max(box.x - sign.box.x - sign.box.width, 0, sign.box.x - box.x - box.width), Math.max(box.y - sign.box.y - sign.box.height, 0, sign.box.y - box.y - box.height))));
      expect(apart, `${label} ${bend} ${angle}`).toBeGreaterThan(0);
      for (const { from, to } of bondLines(molecule)) for (let step = 0; step <= 20; step++) {
        expect(distance(sign.box, { x: from.x + (to.x - from.x) * step / 20, y: from.y + (to.y - from.y) * step / 20 }), `${label} ${bend} ${angle}`).toBeGreaterThan(0.5);
      }
    }
  });

  it.each([["with no text position", undefined], ["with a text position in the file", { x: 14, y: -9 }]])("gives every letter of both lines to its atom, %s", (_name, labelOffset) => {
    let stacked = 0;
    for (const label of ["CONH", "SO2NH"]) for (const bend of [120, 180]) for (let angle = 0; angle < 360; angle += 15) {
      const molecule = chain(label, [at(angle), at(angle + bend)], labelOffset ? { labelOffset } : {}), plan = planOf(molecule);
      if (!plan.labelAnchor?.stacked) continue;
      stacked++;
      for (const { text, box } of lettersOf(plan)) {
        const point = middle(box);
        const held = Math.hypot(point.x - center.x, point.y - center.y) <= nativeAtomHitRadiusPx ||
          nativeAtomLabelHydrogensHitBoxes(molecule).some((hit) => hit.atomId === "g" && distance(hit, point) === 0);
        expect(held, `${label} ${angle} ${text}`).toBe(true);
        expect(atomLabelAtPoint(nativeAtomLabelPressBoxes(molecule), point), `${label} ${angle} ${text}`).toMatchObject({ atomId: "g" });
      }
    }
    expect(stacked).toBeGreaterThan(20);
  });
});

/** The drawn lines of the group's bonds: `from` the end at the group, `to` the neighbor's. */
function bondLines(molecule: MoleculeObject): { id: string; from: Point; to: Point }[] {
  return planPageSvgRender({ ...page, objects: [molecule] }).fragments.flatMap(elementFragments)
    .filter((fragment) => fragment.tag === "line" && String(fragment.attrs.class).includes("native-bond-line"))
    .map(({ attrs }) => {
      const ends = [{ x: Number(attrs.x1), y: Number(attrs.y1) }, { x: Number(attrs.x2), y: Number(attrs.y2) }]
        .sort((first, second) => Math.hypot(first.x - center.x, first.y - center.y) - Math.hypot(second.x - center.x, second.y - center.y));
      return { id: String(attrs["data-bond-id"]), from: ends[0]!, to: ends[1]! };
    });
}

describe("the bonds of an in-chain group on two lines", () => {
  const bends = [100, 120, 130, 140, 150, 160, 170, 180];
  const labels = Object.keys(groups);
  /**
   * The chain angles at which some bond does not end at its own letter, or runs through a letter. Another letter may be
   * nearer to the bond's end by up to `tie` pixels.
   */
  const missed = (label: string, bend: number, style: Record<string, unknown>, lengths: readonly [number, number], step = 5, tie = 0) =>
    Array.from({ length: 360 / step }, (_, index) => index * step).filter((angle) => {
      const offsets = [at(angle, lengths[0]), at(angle + bend, lengths[1])] as const;
      const molecule = chain(label, offsets, {}, style), plan = planOf(molecule);
      if (!plan.labelAnchor?.stacked) return false;
      const letters = lettersOf(plan), lines = bondLines(molecule);
      if (lines.length !== 2) return true;
      return lines.some(({ id, from, to }) => {
        const end = id === "b0" ? 0 : 1, upper = offsets[end].y < offsets[1 - end]!.y;
        const own = letters.filter((letter) => letter.upper === upper && letter.text === groups[label]![end][0]);
        const reach = (some: typeof letters) => Math.min(...some.map(({ box }) => distance(box, from)));
        const through = Array.from({ length: 21 }, (_, part) => ({ x: from.x + (to.x - from.x) * part / 20, y: from.y + (to.y - from.y) * part / 20 }))
          .some((point) => letters.some(({ box }) => distance(box, point) === 0));
        return through || reach(own) > reach(letters) + tie || Math.hypot(to.x - from.x, to.y - from.y) < 4;
      });
    });

  it.each(labels)("end at their own letters all the way round, at every bend, in the document font: %s", (label) => {
    for (const bend of bends) for (const lengths of [[22, 22], [22, 34], [34, 22]] as const) {
      expect(missed(label, bend, documentStyle, lengths), `${bend} ${lengths.join()}`).toEqual([]);
    }
  });

  // At a bend of 100 a level bond meets the corner between the two lines, about as near to one letter as to the other.
  it.each(labels)("cross no letter at any whole degree in the document font: %s", (label) => {
    for (const bend of bends) expect(missed(label, bend, documentStyle, [22, 22], 1, 0.3), `${bend}`).toEqual([]);
  });

  // Known limit, one pose at a bend of 130: the lower bond runs nearly level and ends nearer to the upper line's count
  // (the 2 of SO2 or CH2) than to its own N.
  const handwritingMisses: Readonly<Record<string, Readonly<Record<number, readonly number[]>>>> = { SO2NH: { 130: [255] }, CH2CONH: { 130: [255] } };
  it.each(labels)("end at their own letters all the way round in the handwriting font, but for the known poses: %s", (label) => {
    for (const bend of bends) for (const lengths of [[22, 22], [22, 34], [34, 22]] as const) {
      expect(missed(label, bend, handwriting, lengths), `${bend} ${lengths.join()}`).toEqual(handwritingMisses[label]?.[bend] ?? []);
    }
  });
});

/** What the drawing shows of atom `id`'s label: its plan, the end of each of its bonds at it and its own click boxes. */
function labelAsDrawn(molecule: MoleculeObject, id: string) {
  const plan = planMoleculeAtomLabels(molecule).find((candidate) => candidate.atom.id === id)!;
  const atom = molecule.atoms.find((candidate) => candidate.id === id)!;
  const own = new Set(molecule.bonds.filter((bond) => bond.fromAtomId === id || bond.toAtomId === id).map((bond) => bond.id));
  const bondEnds = planPageSvgRender({ ...page, objects: [molecule] }).fragments.flatMap(elementFragments)
    .filter((fragment) => fragment.tag === "line" && String(fragment.attrs.class).includes("native-bond-line") && own.has(String(fragment.attrs["data-bond-id"])))
    .map(({ attrs }) => [{ x: Number(attrs.x1), y: Number(attrs.y1) }, { x: Number(attrs.x2), y: Number(attrs.y2) }]
      .sort((first, second) => Math.hypot(first.x - atom.x, first.y - atom.y) - Math.hypot(second.x - atom.x, second.y - atom.y))[0]!);
  return {
    label: plan.label, labelAnchor: plan.labelAnchor, anchor: plan.anchor, layout: plan.layout, bondEnds,
    hitBoxes: nativeAtomLabelHydrogensHitBoxes(molecule).filter((box) => box.atomId === id)
  };
}

/** A molecule of single bonds, its atoms at these offsets from `center`. */
function singleBonded(atoms: readonly (Partial<MoleculeAtom> & { id: string } & Point)[], bonds: readonly (readonly [string, string])[]): MoleculeObject {
  return {
    id: "mol", type: "molecule", x: center.x - 100, y: center.y - 100, width: 200, height: 200, rotation: 0, style: documentStyle,
    atoms: atoms.map((atom) => ({ element: "C", formalCharge: 0, ...atom, x: center.x + atom.x, y: center.y + atom.y })),
    bonds: bonds.map(([fromAtomId, toAtomId], index) => ({ id: `b${index}`, fromAtomId, toAtomId, order: "single" as const })),
    structureKind: "native", warnings: []
  } as unknown as MoleculeObject;
}

describe("an in-chain group and a typed NH in one molecule", () => {
  // A zigzag: the group "g" between "a" and "b", the typed NH "n" between "b" and "c".
  const molecule = (pose: (point: Point) => Point, labeled: readonly string[]) => singleBonded(([
    ["a", -52, 15], ["g", -26, 0], ["b", 0, 15], ["n", 26, 0], ["c", 52, 15]
  ] as const).map(([id, x, y]) => ({
    id, ...pose({ x, y }),
    ...(!labeled.includes(id) ? {} : id === "n" ? { element: "NH", labelLiteral: true }
      : { element: "CONH", labelLiteral: true, labelEnds: [{ text: "CO", atomId: "a" }, { text: "NH", atomId: "b" }] })
  })), [["a", "g"], ["g", "b"], ["b", "n"], ["n", "c"]]);
  const turned = ({ x, y }: Point): Point => ({ x: -y, y: x });

  // The group's lines, and where the NH's H goes: by the zigzag's own bonds, or after its N.
  it.each<[string, (point: Point) => Point, readonly string[], string]>([
    ["as opened", (point) => point, ["CONH"], "above"],
    ["flipped left to right", ({ x, y }) => ({ x: -x, y }), ["HNOC"], "above"],
    ["flipped top to bottom", ({ x, y }) => ({ x, y: -y }), ["CONH"], "below"],
    ["turned 90", turned, ["CO", "NH"], "right"],
    ["turned 180", (point) => turned(turned(point)), ["HNOC"], "below"]
  ])("draws each as it is drawn alone, %s", (_name, pose, lines, hydrogen) => {
    const both = molecule(pose, ["g", "n"]);
    expect(linesOf(planMoleculeAtomLabels(both).find((plan) => plan.atom.id === "g")!)).toEqual(lines);
    for (const id of ["g", "n"]) expect(labelAsDrawn(both, id), id).toEqual(labelAsDrawn(molecule(pose, [id]), id));
    expect(labelAsDrawn(both, "n").labelAnchor?.hydrogens ?? "right").toBe(hydrogen);
    // Both kinds of click box are given together: the moved H's and the two lines'.
    expect(labelAsDrawn(both, "n").hitBoxes.length > 0).toBe(hydrogen !== "right");
    expect(labelAsDrawn(both, "g").hitBoxes.length > 0).toBe(lines.length === 2);
  });
});

describe("a typed NH with a record of ends that is not its own", () => {
  const records: readonly [string, NonNullable<MoleculeAtom["labelEnds"]>][] = [
    ["a group's parts on its own two neighbors", [{ text: "CO", atomId: "a" }, { text: "NH", atomId: "b" }]],
    ["N and H on atoms it is not bonded to", [{ text: "N", atomId: "far" }, { text: "H", atomId: "farther" }]],
    ["N and H on atoms that are gone", [{ text: "N", atomId: "gone" }, { text: "H", atomId: "lost" }]],
    ["N and H with no atoms", [{ text: "N" }, { text: "H" }]]
  ];
  const nh = (element: string, angle: number, bend: number, labelEnds?: MoleculeAtom["labelEnds"]) => singleBonded([
    { id: "n", element, labelLiteral: true, x: 0, y: 0, ...(labelEnds ? { labelEnds } : {}) },
    { id: "a", ...at(angle) }, { id: "b", ...at(angle + bend) }, { id: "far", x: -60, y: -60 }, { id: "farther", x: 60, y: -60 }
  ], [["n", "a"], ["n", "b"], ["a", "far"], ["b", "farther"]]);

  it.each(records)("is drawn like the same NH without it: %s", (_name, labelEnds) => {
    const places = new Set<string>();
    for (const element of ["NH", "HN"]) for (const bend of [108, 120, 180]) for (let angle = 0; angle < 360; angle += 30) {
      const plain = labelAsDrawn(nh(element, angle, bend), "n");
      expect(labelAsDrawn(nh(element, angle, bend, labelEnds), "n"), `${element} ${angle} ${bend}`).toEqual(plain);
      places.add(plain.labelAnchor?.hydrogens ?? "right");
    }
    // The typed rule acts on these: the H takes every side.
    expect([...places].sort()).toEqual(["above", "below", "left", "right"]);
  });
});
