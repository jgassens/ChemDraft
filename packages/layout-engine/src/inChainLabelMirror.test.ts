// A group in a chain whose file said which end meets which bond (`MoleculeAtom.labelEnds`), drawn turned on one line, stands as the
// mirror image of the same label in its stored order: its letters take the room mirrored about the atom, at the same height. What
// its bonds end at is measured here by the ink nearest the drawn end of each. Stacked labels and labels in stored order are in
// `inChainLabel.test.ts`.

import { createEmptyDocument, DocumentStylePreset, SketchStylePreset, stylePresetToObjectStyle, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { afterEach, describe, expect, it } from "vitest";
import { atomLabelRunAdvance, atomLabelRunClipShapes, atomLabelRunIsChargeSign, planMoleculeAtomLabels, planPageSvgRender, type AtomLabelPlan } from "./index";
import { elementFragments } from "./testing";

// The sweeps run without a pause; this lets the test runner answer between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
const documentStyle = stylePresetToObjectStyle(DocumentStylePreset);
const handwriting = stylePresetToObjectStyle(SketchStylePreset);
const center = { x: 300, y: 300 };
const page = createEmptyDocument({ now: "2026-12-24T00:00:00.000Z" }).pages[0]!;

/**
 * Each group as its two ends write it: the text of the end at the first bond and of the end at the second, and the things the
 * label names with the end each of their characters belongs to ("x" for the O of the O2 of CO2, which is both ends' O).
 */
const groups: Readonly<Record<string, { ends: readonly [string, string]; things: readonly (readonly [string, string])[] }>> = {
  CONH: { ends: ["CO", "NH"], things: [["C", "0"], ["O", "0"], ["N", "1"], ["H", "1"]] },
  NHCO: { ends: ["NH", "CO"], things: [["N", "0"], ["H", "0"], ["C", "1"], ["O", "1"]] },
  COO: { ends: ["CO", "O"], things: [["C", "0"], ["O", "0"], ["O", "1"]] },
  CO2: { ends: ["CO", "O"], things: [["C", "0"], ["O2", "x1"]] },
  SO2NH: { ends: ["SO2", "NH"], things: [["S", "0"], ["O2", "00"], ["N", "1"], ["H", "1"]] },
  CONMe: { ends: ["CO", "NMe"], things: [["C", "0"], ["O", "0"], ["N", "1"], ["Me", "11"]] },
  CHMeCH2: { ends: ["CHMe", "CH2"], things: [["C", "0"], ["H", "0"], ["Me", "00"], ["C", "1"], ["H2", "11"]] },
  CH2CONH: { ends: ["CH2CO", "NH"], things: [["C", "0"], ["H2", "00"], ["C", "0"], ["O", "0"], ["N", "1"], ["H", "1"]] },
  C2CH2: { ends: ["C2", "CH2"], things: [["C2", "00"], ["C", "1"], ["H2", "11"]] },
  CN: { ends: ["C", "N"], things: [["C", "0"], ["N", "1"]] }
};
const labels = Object.keys(groups);
const textPositions = [0, -28, -10, 10] as const;
const charges = [0, 1, -1] as const;
const textAt = (x: number): Partial<MoleculeAtom> => x === 0 ? {} : { labelOffset: { x, y: 0 } };

/** The group "g" with a carbon at each of `offsets` from it; `more` are atoms and bonds beside it. */
function chain(label: string, offsets: readonly [Point, Point], atom: Partial<MoleculeAtom> = {}, style: Record<string, unknown> = documentStyle,
  more: Pick<MoleculeObject, "atoms" | "bonds"> = { atoms: [], bonds: [] }): MoleculeObject {
  const ids = ["a", "b"];
  return { id: "m", type: "molecule", x: 0, y: 0, width: 600, height: 600, rotation: 0, structureFormat: "smiles", structure: "",
    superatoms: [], rGroups: [], style,
    atoms: [
      { id: "g", element: label, ...center, formalCharge: 0, labelLiteral: true,
        labelEnds: groups[label]?.ends.map((text, index) => ({ text, atomId: ids[index]! })), ...atom },
      ...ids.map((id, index) => ({ id, element: "C", x: center.x + offsets[index]!.x, y: center.y + offsets[index]!.y, formalCharge: 0 })),
      ...more.atoms
    ],
    bonds: [...ids.map((id, index) => ({ id: `b${index}`, fromAtomId: "g", toAtomId: id, order: "single" as const })), ...more.bonds] };
}
const planOf = (molecule: MoleculeObject): AtomLabelPlan => planMoleculeAtomLabels(molecule).find((plan) => plan.atom.id === "g")!;
const isTurned = (plan: AtomLabelPlan) => plan.labelAnchor?.inChain?.redrawn === true;

/** Where each of the group's two bonds is drawn to end at the group. */
function bondEnds(molecule: MoleculeObject): [Point, Point] {
  const lines = planPageSvgRender({ ...page, objects: [molecule] }).fragments.flatMap(elementFragments)
    .filter((fragment) => fragment.tag === "line" && String(fragment.attrs.class).includes("native-bond-line"));
  return ["b0", "b1"].map((id) => {
    const { attrs } = lines.find((line) => line.attrs["data-bond-id"] === id)!;
    const [near] = [{ x: Number(attrs.x1), y: Number(attrs.y1) }, { x: Number(attrs.x2), y: Number(attrs.y2) }]
      .sort((first, second) => Math.hypot(first.x - center.x, first.y - center.y) - Math.hypot(second.x - center.x, second.y - center.y));
    return near!;
  }) as [Point, Point];
}

interface Glyph { text: string; box: Box; end: string }
/** Each character of the label as drawn, left to right: its ink on the page and the end it belongs to, "sign" for the charge. */
function glyphsOf(plan: AtomLabelPlan, label: string): Glyph[] {
  const things = [...groups[label]!.things];
  const ends = (isTurned(plan) ? things.reverse() : things).flatMap(([, of]) => [...of]);
  let seen = 0;
  return plan.layout.runs.flatMap((run) => {
    const advance = atomLabelRunAdvance(run, plan.drawingStyle);
    let x = run.textAnchor === "middle" ? run.x - advance / 2 : run.textAnchor === "end" ? run.x - advance : run.x;
    return [...run.text].map((text) => {
      const letter = { ...run, text, x, textAnchor: "start" as const };
      x += atomLabelRunAdvance(letter, plan.drawingStyle);
      const { box } = atomLabelRunClipShapes([letter], plan.drawingStyle)![0]!;
      return { text, box: { ...box, x: box.x + plan.anchor.x, y: box.y + plan.anchor.y }, end: atomLabelRunIsChargeSign(run) ? "sign" : ends[seen++]! };
    });
  });
}
const distance = (box: Box, point: Point) =>
  Math.hypot(Math.max(box.x - point.x, 0, point.x - box.x - box.width), Math.max(box.y - point.y, 0, point.y - box.y - box.height));
const lettersIn = (glyphs: readonly Glyph[]) => glyphs.filter((glyph) => glyph.end !== "sign");
/** The middle of the room the letters take, from the atom. */
const middleOf = (glyphs: readonly Glyph[]) => {
  const boxes = lettersIn(glyphs).map(({ box }) => box);
  return (Math.min(...boxes.map((box) => box.x)) + Math.max(...boxes.map((box) => box.x + box.width))) / 2 - center.x;
};
/** The end the character nearest to where a bond ends belongs to. */
const nearestEnd = (glyphs: readonly Glyph[], point: Point) =>
  glyphs.reduce((best, glyph) => distance(glyph.box, point) < distance(best.box, point) ? glyph : best).end;
const isOwn = (end: string, bond: number) => end === "x" || end === String(bond);

/** Long enough that the neighbor lies clear of the widest label at every text position: at 44 px it can lie under the letters. */
const bondLength = 100;
/** A neighbor to the left or right, its bond `degrees` below level. */
const toward = (side: "left" | "right", degrees: number, length = bondLength): Point =>
  ({ x: (side === "left" ? -1 : 1) * length * Math.cos(degrees * Math.PI / 180), y: length * Math.sin(degrees * Math.PI / 180) });
const asStored = (point: Point): Point => point;
const upsideDown = ({ x, y }: Point): Point => ({ x, y: -y });
/** Each pose, whether it turns the label, and the pose its mirror image, the label in its stored order, is seen in. */
const poses: readonly { name: string; pose: (point: Point) => Point; turns: boolean; mirrored: (point: Point) => Point }[] = [
  { name: "flipped left to right", pose: ({ x, y }) => ({ x: -x, y }), turns: true, mirrored: asStored },
  { name: "flipped top to bottom", pose: upsideDown, turns: false, mirrored: upsideDown },
  { name: "turned 180 degrees", pose: ({ x, y }) => ({ x: -x, y: -y }), turns: true, mirrored: upsideDown }
];

describe("a group turned on one line stands as the mirror image of its stored label", () => {
  it.each([["the document font", documentStyle], ["the handwriting font", handwriting]])(
    "its letters read in the order of the bonds, their middle mirrored about the atom and their height kept, in %s", (_name, style) => {
      for (const label of labels) for (const position of textPositions) for (const y of position === 0 ? [0] : [0, 6]) for (const formalCharge of charges) {
        const atom = { formalCharge, ...(position === 0 ? {} : { labelOffset: { x: position, y } }) };
        for (const { name, pose, turns, mirrored } of poses) for (const [below, above] of [[0, 0], [20, 10], [-30, 20]] as const) {
          const message = `${label} ${position},${y} ${formalCharge} ${name} ${below} ${above}`;
          const offsets = [toward("left", below), toward("right", above)] as const;
          const plan = planOf(chain(label, [pose(offsets[0]), pose(offsets[1])], atom, style));
          const stored = planOf(chain(label, [mirrored(offsets[0]), mirrored(offsets[1])], atom, style));
          expect([isTurned(plan), isTurned(stored)], message).toEqual([turns, false]);
          const [glyphs, storedGlyphs] = [glyphsOf(plan, label), glyphsOf(stored, label)];
          const things = groups[label]!.things.map(([text]) => text);
          expect(lettersIn(glyphs).map(({ text }) => text).join(""), message).toBe((turns ? things.reverse() : things).join(""));
          expect(glyphs.every(({ box }, index) => index === 0 || box.x > glyphs[index - 1]!.box.x), message).toBe(true);
          const expected = middleOf(storedGlyphs) * (turns ? -1 : 1);
          expect(Math.abs(middleOf(glyphs) - expected), message).toBeLessThan(0.05);
          const heightOf = (of: AtomLabelPlan) => of.anchor.y + of.layout.runs.find((run) => run.script === "normal")!.y;
          expect(Math.abs(heightOf(plan) - heightOf(stored)), message).toBeLessThan(0.05);
        }
      }
    });

  it("CN, whose stored label has its C on the atom, turns with its C on the atom", () => {
    const [stored, turned] = [planOf(chain("CN", [toward("left", 0), toward("right", 0)])), planOf(chain("CN", [toward("right", 0), toward("left", 0)]))];
    expect(stored.labelAnchor).toEqual({ side: "start", length: 1 });
    expect(turned.label).toBe("NC");
    expect(middleOf(glyphsOf(stored, "CN"))).toBeGreaterThan(4);
    for (const plan of [stored, turned]) {
      const { box } = glyphsOf(plan, "CN").find(({ text }) => text === "C")!;
      expect(Math.abs(box.x + box.width / 2 - center.x), plan.label).toBeLessThan(0.1);
    }
  });
});

describe("the charge sign of a turned group", () => {
  const signOf = (plan: AtomLabelPlan) => glyphsOf(plan, "CONH").find(({ end }) => end === "sign")!.box;

  // CONH+ with its text 7.5 px to the left of its atom and 7.5 px below; how far from the C and from the sign its bond ends.
  const besideC = (style: Record<string, unknown>) => {
    const molecule = chain("CONH", [toward("right", 0, 44), toward("left", 0, 44)], { formalCharge: 1, labelOffset: { x: -7.5, y: 7.5 } }, style);
    const plan = planOf(molecule), [first] = bondEnds(molecule);
    expect(plan.label).toBe("HNOC+");
    return { c: distance(glyphsOf(plan, "CONH").find(({ text }) => text === "C")!.box, first), sign: distance(signOf(plan), first) };
  };

  it("keeps clear of a level bond that ends at the C beside it, in the 15.28 px letters of the document style", () => {
    // Not the imported picture, whose 10 pt letters are 13.33 px: these larger ones bring the sign so near the bond that it is moved down.
    const { c, sign } = besideC(documentStyle);
    expect(c).toBeLessThan(2.5);
    expect(sign).toBeGreaterThan(5);
  });

  it("exception: in the 13.33 px letters of an imported 10 pt label the same bond ends at the sign", () => {
    // Why: the smaller sign stands just far enough below the bond to be left where it is, and the bond ends at it before it reaches the C.
    const { c, sign } = besideC({ ...documentStyle, atomLabelFontSizePx: 40 / 3 });
    expect(sign).toBeLessThan(2.5);
    expect(c).toBeGreaterThan(5);
  });

  // The same letters at the same place in a label that is not turned: written that way round, its text put there by the file.
  it.each(["CONH", "NHCO", "COO"])("stands where it would on a label written that way round at the same place: %s", (label) => {
    // Another bond, and the letter at its end, beside the sign of a label moved far off its atom.
    const beside = { atoms: [{ id: "c", element: "C", x: center.x + 53, y: center.y - 60, formalCharge: 0 }, { id: "d", element: "F", x: center.x + 53, y: center.y - 14, formalCharge: 0 }],
      bonds: [{ id: "b2", fromAtomId: "c", toAtomId: "d", order: "single" as const }] };
    let movedByOthers = 0;
    for (const position of textPositions) for (const y of [0, 7.5]) for (const formalCharge of [1, -1, 2]) for (const below of [-30, 0, 20]) for (const above of [-20, 0, 30]) {
      const offsets = [toward("right", below), toward("left", above)] as const;
      const places = [undefined, beside].map((more) => {
        const plan = planOf(chain(label, offsets, { formalCharge, labelOffset: { x: position, y } }, documentStyle, more));
        const [letters] = plan.layout.runs;
        const written = planOf(chain(plan.label.replace(/\d?[+-]$/, ""), offsets,
          { formalCharge, labelEnds: undefined, labelOffset: { x: letters!.x, y: letters!.y } }, documentStyle, more));
        const message = `${label} ${position},${y} ${formalCharge} ${below} ${above} ${more ? "beside another bond" : ""}`;
        expect(isTurned(plan), message).toBe(true);
        expect([written.label, written.labelAnchor], message).toEqual([plan.label, undefined]);
        const [sign, other] = [plan, written].map((of) => ({ x: of.anchor.x + of.layout.runs.at(-1)!.x, y: of.anchor.y + of.layout.runs.at(-1)!.y }));
        expect(sign!.x, message).toBeCloseTo(other!.x, 6);
        expect(sign!.y, message).toBeCloseTo(other!.y, 6);
        return sign!;
      });
      if (Math.hypot(places[0]!.x - places[1]!.x, places[0]!.y - places[1]!.y) > 0.1) movedByOthers++;
    }
    expect(movedByOthers).toBeGreaterThan(0);
  });
});

describe("what the bonds of a group on one line end at", () => {
  // A charge sign is written at the right end of the text, so it is the right-hand bond that can end at it, whichever end of the
  // group that is. Where the stored picture's right-hand bond ends at the sign, the turned one's may too. The exceptions, and why:
  // - a "-" beside any of these labels: it stands just above the line of the bond, clear of it, and nearer to it than the letters;
  // - a "+" after a label with a count in it: no rule moves that sign off a bond, and it stands in the bond's line;
  // - a "+" after the stored CN: its C is held on the atom, and no rule moves the sign of a label held so;
  // - a "+" of a text wholly to the left of its atom: the right-hand bond begins at the atom, and the sign is the last character before it.
  it.each(labels)("a level bond ends at the letter of its own end, or at the sign where the stored picture's right-hand bond does: %s", (label) => {
    for (const position of textPositions) for (const formalCharge of charges) for (const { name, pose, mirrored } of poses) {
      const atom = { ...textAt(position), formalCharge }, message = `${label} ${position} ${formalCharge} ${name}`;
      const endsIn = (place: (point: Point) => Point) => {
        const molecule = chain(label, [place(toward("left", 0)), place(toward("right", 0))], atom), glyphs = glyphsOf(planOf(molecule), label);
        return bondEnds(molecule).map((point) => nearestEnd(glyphs, point));
      };
      const stored = endsIn(mirrored), rightHand = pose({ x: 1, y: 0 }).x > 0 ? 1 : 0;
      for (const [bond, end] of endsIn(pose).entries()) {
        if (end !== "sign") {
          expect(isOwn(end, bond), `${message} b${bond}`).toBe(true);
          continue;
        }
        expect(bond, message).toBe(rightHand);
        // One case is left: the "-" of the stored CH2CONH stands over its H, not beside it (a stored label is laid out by estimated
        // widths, too small for this one), so the bond there ends at the H; turned, the "-" stands clear of the C and the bond ends at it.
        if (label === "CH2CONH" && formalCharge === -1) expect(stored[1], message).toBe("1");
        else expect(stored[1], message).toBe("sign");
      }
    }
  });

  const angles = [-40, -30, -20, -10, 0, 10, 20, 30, 40];
  /** The angles off level, above or below, at which a bond ends nearest a letter of the other end: in the stored order and turned. */
  type Failing = { stored: readonly number[]; turned: readonly number[] };
  // Wide labels, known limit, ledger wide-chain-label-bond-ends-at-inner-letter; both bonds aim at the group's one atom. By label and
  // by where the file put its text (0: on the atom). A text off its atom makes a narrow label a wide one to the bond that crosses it.
  const wideLabels: Readonly<Record<string, Readonly<Record<number, Failing>>>> = {
    CONH: { [-28]: { stored: [20, 30, 40], turned: [20, 30, 40] }, 10: { stored: [40], turned: [40] } },
    NHCO: { [-28]: { stored: [20, 30, 40], turned: [20, 30, 40] }, [-10]: { stored: [40], turned: [40] } },
    COO: { [-28]: { stored: [20, 30, 40], turned: [20, 30, 40] }, 10: { stored: [30, 40], turned: [30, 40] } },
    CO2: { [-28]: { stored: [30, 40], turned: [20] }, [-10]: { stored: [], turned: [40] }, 10: { stored: [40], turned: [30, 40] } },
    SO2NH: { 0: { stored: [30, 40], turned: [30, 40] }, [-28]: { stored: [30, 40], turned: [40] }, 10: { stored: [20, 30, 40], turned: [20, 30, 40] } },
    CONMe: { [-28]: { stored: [20, 30, 40], turned: [20, 30, 40] }, [-10]: { stored: [40], turned: [40] } },
    CHMeCH2: { 0: { stored: [40], turned: [] }, [-28]: { stored: [20, 30, 40], turned: [30, 40] }, 10: { stored: [20, 30, 40], turned: [30, 40] } },
    CH2CONH: { 0: { stored: [20, 30, 40], turned: [20, 30, 40] }, [-28]: { stored: [40], turned: [40] }, [-10]: { stored: [20, 30, 40], turned: [20, 30, 40] }, 10: { stored: [10, 20, 30, 40], turned: [10, 20, 30, 40] } },
    C2CH2: { 0: { stored: [40], turned: [40] }, [-28]: { stored: [20, 30, 40], turned: [30, 40] }, 10: { stored: [20, 30, 40], turned: [30, 40] } },
    CN: { [-28]: { stored: [30, 40], turned: [30, 40] }, 10: { stored: [30, 40], turned: [30, 40] } }
  };

  /** At which angles a slanted bond ends nearest a letter that is not its own end's, the sign left out. */
  function failingAngles(label: string, atom: Partial<MoleculeAtom>): Failing {
    const failing = { stored: new Set<number>(), turned: new Set<number>() };
    for (const { pose, turns } of [{ pose: asStored, turns: false }, ...poses]) for (const below of angles) for (const above of angles) {
      const molecule = chain(label, [pose(toward("left", below)), pose(toward("right", above))], atom);
      const glyphs = lettersIn(glyphsOf(planOf(molecule), label));
      for (const [bond, point] of bondEnds(molecule).entries()) {
        if (!isOwn(nearestEnd(glyphs, point), bond)) failing[turns ? "turned" : "stored"].add(Math.abs(bond === 0 ? below : above));
      }
    }
    const sorted = (of: Set<number>) => [...of].sort((one, other) => one - other);
    return { stored: sorted(failing.stored), turned: sorted(failing.turned) };
  }
  const listed = (label: string, position: number): Failing => wideLabels[label]?.[position] ?? { stored: [], turned: [] };

  it.each(labels)("a slanted bond ends at a letter of its own end at every angle tried but those listed: %s", (label) => {
    for (const position of textPositions) expect(failingAngles(label, textAt(position)), `${label} ${position}`).toEqual(listed(label, position));
  });

  // The exceptions are those of the group without a charge, and for the same reason: both bonds aim at the one atom of a wide label.
  // The sign is left out here, because it stands at the right end of the text and may be nearer still to the end of the right-hand bond.
  it.each(labels)("the sign left out, a slanted bond of a charged group ends nearer a letter of its own end than one of the other at the same angles: %s", (label) => {
    for (const position of textPositions) for (const formalCharge of [1, -1]) {
      expect(failingAngles(label, { ...textAt(position), formalCharge }), `${label} ${position} ${formalCharge}`).toEqual(listed(label, position));
    }
  });
});
