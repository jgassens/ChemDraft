// What reading a document does with a sign that lies on the H its own N now writes (`withElectronMarksOffMovedHydrogens`), beyond the
// first circle: a drawing from another program has its sign close to the N, where no spot of the circle it stands on is free, so
// it goes to the nearest free spot of the first wider circle (1 px more each time) that has one. A plain + or − is judged by its
// strokes, not the disc around them; a mark whose owner the new place would change is taken out and the rest are placed again, so
// that reading a saved result moves nothing; and only an electron mark is ever written to. Each test below fails without the change.
import { afterEach, describe, expect, it } from "vitest";
import type { ChemDraftDocument, DocumentObject, DocumentPage, ElectronMarkObject, MoleculeAtom, MoleculeObject } from "@chemdraft/chem-core";
import { atomLabelRunClipShapes, electronMarkDrawnInk, electronMarkPlacementReachPx, planMoleculeAtomLabels,
  planPageSvgRender, transformPointForObject, type PageSvgElementFragment, type PageSvgFragment } from "@chemdraft/layout-engine";
import { applySignOpeningDecisions, refreshNativeSingleBondGraph, withElectronMarksOffMovedHydrogens } from "../src/index";
import { documentOf, OLD_NH_MOLECULES, OLD_NH_TURNS, oldNhDrawing, oldNhObjects } from "../test/oldNhSigns";
import { randomSignPages } from "../test/randomSigns";

afterEach(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });

const read = withElectronMarksOffMovedHydrogens;
const objectOf = <T extends DocumentObject>(document: ChemDraftDocument, object: T) =>
  document.pages[0]!.objects.find(candidate => candidate === object || candidate.id === object.id) as T;
const marksOf = (document: ChemDraftDocument) => document.pages[0]!.objects.filter((object): object is ElectronMarkObject => object.type === "electron-mark");
const centerOf = (mark: ElectronMarkObject) => ({ x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 });
const savedAndOpened = (document: ChemDraftDocument): ChemDraftDocument => JSON.parse(JSON.stringify(document));
const fromAtom = (mark: ElectronMarkObject, atom: MoleculeAtom) => Math.hypot(centerOf(mark).x - atom.x, centerOf(mark).y - atom.y);

/** The glyph boxes of every letter of an unturned molecule, as `atomLabelRunClipShapes` gives them, in page coordinates. */
function letterBoxes(molecule: MoleculeObject) {
  return planMoleculeAtomLabels(molecule).flatMap(plan => (atomLabelRunClipShapes(plan.layout.runs, plan.drawingStyle) ?? [])
    .map(shape => ({ x: shape.box.x + plan.anchor.x, y: shape.box.y + plan.anchor.y, width: shape.box.width, height: shape.box.height })));
}
/**
 * How far the ink the page draws for a charge sign is from the nearest letter (below zero: it overlaps one): every circle of the render
 * plan as the disc it is drawn with, and every bar as points a tenth of a pixel apart, each less the stroke's half width.
 */
function inkGapToLetters(molecule: MoleculeObject, page: DocumentPage, mark: ElectronMarkObject): number {
  const flat = (fragments: readonly PageSvgFragment[]): PageSvgElementFragment[] => fragments.flatMap(fragment => fragment.kind === "element" ? [fragment, ...flat(fragment.children)] : []);
  const drawn = flat(planPageSvgRender({ ...page, objects: [mark] }).fragments).filter(element => element.attrs["data-object-id"] === mark.id);
  const discs: { x: number; y: number; r: number }[] = [];
  for (const element of drawn) {
    const { attrs } = element, half = attrs.stroke === undefined || attrs.stroke === "none" ? 0 : Number(attrs["stroke-width"]) / 2;
    if (element.tag === "circle") discs.push({ x: Number(attrs.cx), y: Number(attrs.cy), r: Number(attrs.r) + half });
    if (element.tag === "line") {
      const [x1, y1, x2, y2] = [attrs.x1, attrs.y1, attrs.x2, attrs.y2].map(Number) as [number, number, number, number];
      const steps = Math.ceil(Math.hypot(x2 - x1, y2 - y1) * 10);
      for (let step = 0; step <= steps; step++) discs.push({ x: x1 + (x2 - x1) * step / steps, y: y1 + (y2 - y1) * step / steps, r: half });
    }
  }
  expect(discs.length, "the page draws the sign").toBeGreaterThan(0);
  let least = Infinity;
  for (const box of letterBoxes(molecule)) for (const disc of discs) {
    least = Math.min(least, Math.hypot(Math.max(box.x - disc.x, 0, disc.x - box.x - box.width), Math.max(box.y - disc.y, 0, disc.y - box.y - box.height)) - disc.r);
  }
  return least;
}
/** The same for any mark, by the ink `electronMarkDrawnInk` gives it (what the placement itself keeps clear). */
function drawnInkGapToLetters(molecule: MoleculeObject, mark: ElectronMarkObject): number {
  let least = Infinity;
  for (const box of letterBoxes(molecule)) for (const disc of electronMarkDrawnInk(mark)) {
    least = Math.min(least, Math.hypot(Math.max(box.x - disc.x, 0, disc.x - box.x - box.width), Math.max(box.y - disc.y, 0, disc.y - box.y - box.height)) - disc.r);
  }
  return least;
}

/** A protonated N with single bonds to carbons at `degrees` (y down) around it, 22 px long, at (300, 300) unless `at` says otherwise. */
function nh(degrees: readonly number[], id = "m", at: readonly [number, number] = [300, 300]): MoleculeObject {
  const atoms: MoleculeAtom[] = [
    { id: "x", element: "N", x: at[0], y: at[1], formalCharge: 1, markCharge: 1 },
    ...degrees.map((degree, index) => ({ id: `c${index}`, element: "C", formalCharge: 0,
      x: at[0] + 22 * Math.cos(degree * Math.PI / 180), y: at[1] + 22 * Math.sin(degree * Math.PI / 180) }))
  ];
  const base: MoleculeObject = { id, type: "molecule", x: at[0] - 22, y: at[1] - 22, width: 44, height: 44, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms: [], bonds: [] };
  return refreshNativeSingleBondGraph(base, atoms, degrees.map((_, index) => ({ id: `b${index}`, fromAtomId: "x", toAtomId: `c${index}`, order: "single" as const })));
}
/** A + (or the lone pair `kind` says) of `molecule`'s N, linked explicitly, its center at (dx, dy) from the N. */
function signOf(molecule: MoleculeObject, dx: number, dy: number, style: "circled" | "plain" | "pair" = "circled", id = `${molecule.id}_sign`): ElectronMarkObject {
  const atom = molecule.atoms[0]!, size = style === "pair" ? 12 : 18;
  return { id, type: "electron-mark", markKind: style === "pair" ? "lone-pair" : "charge", ...(style === "pair" ? {} : { charge: 1, chargeStyle: style }),
    x: atom.x + dx - size / 2, y: atom.y + dy - size / 2, width: size, height: size, rotation: 0, style: { source: "chemdraft-native-charge" },
    anchor: { kind: "atom", objectId: molecule.id, atomId: atom.id }, atomAssociation: "explicit" } as ElectronMarkObject;
}
/** Where the side rule writes the H of each ring-less NH2+ below: left of the N, above it, and below it. */
const SIDES = { left: { bonds: [-30, 30], out: [-1, 0] }, above: { bonds: [60, 120], out: [0, -1] }, below: { bonds: [0, 180], out: [0, 1] } } as const;
const hydrogenSide = (molecule: MoleculeObject) => planMoleculeAtomLabels(molecule).find(plan => plan.atom.id === "x")?.labelAnchor?.hydrogens;
/** The farthest a sign goes from its atom here: what a charge may stand today. */
const limitOf = (molecule: MoleculeObject) => electronMarkPlacementReachPx(molecule) + 1e-6;

describe("a sign close to its N goes to the nearest free spot of the first circle that has one", () => {
  const cases = Object.keys(SIDES).flatMap(side => [6, 10].flatMap(distance => (["circled", "plain"] as const).map(style => ({ side: side as keyof typeof SIDES, distance, style }))));
  it.each(cases)("$style sign $distance px from an N whose H is $side: it moves out, in whole pixels, to a spot clear of the letters", ({ side, distance, style }) => {
    const { bonds, out } = SIDES[side], molecule = nh(bonds), sign = signOf(molecule, out[0] * distance, out[1] * distance, style);
    expect(hydrogenSide(molecule)).toBe(side);
    const page = documentOf(molecule, sign).pages[0]!;
    expect(inkGapToLetters(molecule, page, sign), "it lies on a letter").toBeLessThan(0);
    const document = documentOf(molecule, sign), after = read(document), moved = objectOf(after, sign);
    expect(moved, "it moved").not.toBe(sign);
    expect(moved).toEqual({ ...sign, x: moved.x, y: moved.y });
    expect(objectOf(after, molecule)).toBe(molecule);
    expect(inkGapToLetters(molecule, after.pages[0]!, moved), "and is clear of them").toBeGreaterThan(1);
    // On the circle it stood on, or the first of the wider ones (1 px more each) that has a free spot, no farther than a charge may stand.
    const wider = fromAtom(moved, molecule.atoms[0]!) - distance;
    expect(Math.abs(wider - Math.round(wider)), `${wider} px wider`).toBeLessThan(1e-6);
    expect(wider).toBeGreaterThanOrEqual(1);
    expect(fromAtom(moved, molecule.atoms[0]!)).toBeLessThanOrEqual(limitOf(molecule));
    expect(read(savedAndOpened(after))).toEqual(savedAndOpened(after));
  });

  it.each([["circled", 255], ["plain", 265]] as const)("a %s sign 6 px above an N whose H is on its left: the first free spot is straight out", (style, degrees) => {
    const molecule = nh(SIDES.left.bonds), radians = degrees * Math.PI / 180;
    const sign = signOf(molecule, 6 * Math.cos(radians), 6 * Math.sin(radians), style), atom = molecule.atoms[0]!;
    const moved = objectOf(read(documentOf(molecule, sign)), sign), start = centerOf(sign), end = centerOf(moved);
    expect(moved).not.toBe(sign);
    const cross = (start.x - atom.x) * (end.y - atom.y) - (start.y - atom.y) * (end.x - atom.x);
    const along = (start.x - atom.x) * (end.x - atom.x) + (start.y - atom.y) * (end.y - atom.y);
    expect(Math.abs(cross), "on the ray from the N through where it stood").toBeLessThan(1e-6);
    expect(along).toBeGreaterThan(0);
    expect(fromAtom(moved, atom)).toBeGreaterThan(7);
  });

  it("a lone pair goes as far out as a charge may stand and no farther; a sign with no free spot out to there stays", () => {
    // Twelve, twenty-four and thirty-six marks round the N at 8, 16 and 24 px cover every spot out to 33 px; the pair and the
    // + could only go beyond the 24.3 px a charge may stand, so both stay while the sign of the other molecule slides.
    const molecule = nh(SIDES.left.bonds), atom = molecule.atoms[0]!, plus = signOf(molecule, 0, -6), pair = signOf(molecule, 3, -6, "pair", "pair");
    const crowd: ElectronMarkObject[] = [];
    for (const [ring, count] of [[8, 12], [16, 24], [24, 36]] as const) for (let index = 0; index < count; index++) {
      const x = atom.x + ring * Math.cos(index * 2 * Math.PI / count), y = atom.y + ring * Math.sin(index * 2 * Math.PI / count);
      crowd.push({ ...plus, id: `crowd${ring}_${index}`, x: x - 9, y: y - 9, anchor: { kind: "point", point: { x, y } } });
    }
    const other = nh(SIDES.left.bonds, "other", [300, 600]), otherSign = signOf(other, 0, -6);
    const document = documentOf(molecule, plus, pair, ...crowd, other, otherSign), after = read(document);
    expect(objectOf(after, otherSign)).not.toBe(otherSign);
    for (const object of document.pages[0]!.objects) if (object !== otherSign) expect(objectOf(after, object), object.id).toBe(object);
  });

  it("a sign with no free spot anywhere stays, beside one that has", () => {
    const [molecule, sign] = oldNhObjects("pyrrole", 60), atom = molecule.atoms[3]!;
    const ring = Array.from({ length: 24 }, (_, index): ElectronMarkObject => {
      const x = atom.x + 22 * Math.cos(index * Math.PI / 12), y = atom.y + 22 * Math.sin(index * Math.PI / 12);
      return { ...sign, id: `ring${index}`, x: x - 9, y: y - 9, anchor: { kind: "point", point: { x, y } }, atomAssociation: "explicit" };
    });
    const near = nh(SIDES.below.bonds, "near", [300, 600]), nearSign = signOf(near, 0, 6);
    const document = documentOf(molecule, sign, ...ring, near, nearSign), after = read(document);
    expect(objectOf(after, nearSign)).not.toBe(nearSign);
    for (const object of document.pages[0]!.objects) if (object !== nearSign) expect(objectOf(after, object), object.id).toBe(object);
  });
});

describe("the 60 drawings of the version before the moved H", () => {
  // Where each of the 31 signs that lay on a letter went before a sign could leave the circle it stands on (the signs' own x and y):
  // each is on its own circle and the nearest spot of it, so it goes to the same place now. The other 29 were clear and stay.
  const PLACES: readonly (readonly [string, number, number, number])[] = [
    ["pyrrole", 60, 318.516209, 316.659473], ["pyrrole", 90, 277.607249, 325.381033], ["pyrrole", 150, 260.784174, 315.019990],
    ["pyrrole", 180, 257.219762, 276.858673], ["pyrrole", 210, 259.487545, 268.395035], ["pyrrole", 270, 277.607249, 256.618967],
    ["pyrrole", 300, 318.516209, 265.340527], ["indole", 30, 253.577420, 327.667844], ["indole", 60, 244.307741, 284.134953],
    ["indole", 120, 257.226361, 251.061533], ["indole", 150, 303.353976, 250.907457], ["indole", 300, 298.756244, 330.824911],
    ["imidazole", 0, 314.143795, 262.368361], ["imidazole", 150, 315.394400, 319.577611], ["imidazole", 240, 257.896722, 311.858579],
    ["imidazole", 270, 255.865443, 273.459458], ["imidazole", 330, 272.321486, 256.018249], ["piperidine", 30, 321.052580, 321.052595],
    ["piperidine", 60, 277.607249, 330.453774], ["piperidine", 120, 256.391052, 317.556361], ["piperidine", 150, 252.147021, 276.858673],
    ["piperidine", 180, 255.094422, 265.858665], ["piperidine", 240, 277.607248, 251.546226], ["piperidine", 270, 321.052579, 260.947404],
    ["diethylamine", 0, 277.607249, 313.953773], ["diethylamine", 60, 270.680471, 309.306360], ["diethylamine", 90, 268.647022, 276.858673],
    ["diethylamine", 120, 269.383842, 274.108665], ["diethylamine", 180, 277.607249, 268.046227], ["diethylamine", 210, 312.802579, 275.236825],
    ["diethylamine", 330, 312.802579, 306.763175]
  ];
  // As the app reads them: since 1.2.7 each old sign gets its owner once, on opening (`applySignOpeningDecisions`), and the slide
  // moves only a sign with an owner.
  const drawings = OLD_NH_MOLECULES.flatMap(name => OLD_NH_TURNS.map(turn =>
    ({ name, turn, document: applySignOpeningDecisions(oldNhDrawing(name, turn)).document })));

  it("the 31 signs on a letter go to the places they went to before, and the other 29 stay", () => {
    expect(PLACES).toHaveLength(31);
    for (const { name, turn, document } of drawings) {
      const after = read(document), place = PLACES.find(([placed, at]) => placed === name && at === turn), label = `${name} at ${turn}`;
      if (!place) { expect(after, label).toBe(document); continue; }
      expect(marksOf(after)[0]!.x, label).toBeCloseTo(place[2], 4);
      expect(marksOf(after)[0]!.y, label).toBeCloseTo(place[3], 4);
    }
  });

  it("every sign is clear of the letters after reading, and reading the result moves nothing", () => {
    for (const { name, turn, document } of drawings) {
      const after = read(document), [molecule] = oldNhObjects(name, turn), sign = marksOf(after)[0]!;
      expect(inkGapToLetters(molecule, after.pages[0]!, sign), `${name} at ${turn}`).toBeGreaterThan(0);
      expect(read(after), `${name} at ${turn}`).toBe(after);
    }
  });
});

describe("a plain + or − is judged by the strokes it draws", () => {
  const [molecule, sign] = oldNhObjects("pyrrole", 90), atom = molecule.atoms[3]!;
  const at = (dx: number, dy: number, chargeStyle: "plain" | "circled" = "plain"): ElectronMarkObject =>
    ({ ...sign, chargeStyle, atomAssociation: "explicit", x: atom.x + dx - 9, y: atom.y + dy - 9 });

  it("a plain sign whose strokes are clear of every letter stays, though the disc around it is not; one whose strokes overlap a letter moves", () => {
    for (const [dx, dy, gap] of [[-8, 21.5, 2.8], [-8, 19, 0.3]] as const) {
      const mark = at(dx, dy), document = documentOf(molecule, mark);
      expect(inkGapToLetters(molecule, document.pages[0]!, mark), `(${dx}, ${dy}): the strokes are clear`).toBeGreaterThan(gap);
      expect(drawnInkGapToLetters(molecule, mark), `(${dx}, ${dy}): the disc around them is not`).toBeLessThan(0);
      expect(read(document), `(${dx}, ${dy})`).toBe(document);
    }
    const plain = at(-6, 18), document = documentOf(molecule, plain);
    expect(inkGapToLetters(molecule, document.pages[0]!, plain), "the strokes overlap").toBeLessThan(0);
    const after = read(document), moved = objectOf(after, plain);
    expect(moved).not.toBe(plain);
    expect(inkGapToLetters(molecule, after.pages[0]!, moved)).toBeGreaterThan(1);
  });

  it("a circled sign is the disc it draws: it moves from the place a plain one stays at", () => {
    const circled = at(-8, 21.5, "circled"), document = documentOf(molecule, circled);
    expect(inkGapToLetters(molecule, document.pages[0]!, circled)).toBeLessThan(0);
    expect(objectOf(read(document), circled)).not.toBe(circled);
    const plain = documentOf(molecule, at(-8, 21.5));
    expect(read(plain)).toBe(plain);
  });
});

describe("a mark whose owner the new place would change is taken out, and the others are placed without it", () => {
  /** How far apart the ink of two marks is (below zero: they overlap). */
  const inkGap = (a: ElectronMarkObject, b: ElectronMarkObject) =>
    Math.min(...electronMarkDrawnInk(a).flatMap(first => electronMarkDrawnInk(b).map(second => Math.hypot(first.x - second.x, first.y - second.y) - first.r - second.r)));

  /** The review's page: a pyrrole turned 90 degrees, turned 20 more as an object, a circled charge linked to nothing but a point, and an explicitly linked pair. */
  function reviewed(charge: { size: number; dx: number; dy: number }, pair: { dx: number; dy: number }) {
    const [flat] = oldNhObjects("pyrrole", 90), molecule: MoleculeObject = { ...flat, rotation: 20 }, nitrogen = flat.atoms[3]!;
    const place = (dx: number, dy: number) => transformPointForObject(molecule, { x: nitrogen.x + dx, y: nitrogen.y + dy });
    const where = place(charge.dx, charge.dy), there = place(pair.dx, pair.dy);
    const plus: ElectronMarkObject = { id: "plus", type: "electron-mark", markKind: "charge", charge: 1, chargeStyle: "circled", style: {},
      x: where.x - charge.size / 2, y: where.y - charge.size / 2, width: charge.size, height: charge.size, rotation: 0, anchor: { kind: "point", point: where } };
    const lone: ElectronMarkObject = { id: "pair", type: "electron-mark", markKind: "lone-pair", style: {}, x: there.x - 6, y: there.y - 6, width: 12, height: 12,
      rotation: 20, anchor: { kind: "atom", objectId: "m", atomId: nitrogen.id }, atomAssociation: "explicit" };
    return { molecule, plus, lone, document: documentOf(molecule, plus, lone) };
  }

  it.each([
    ["(a) an 8 px charge at (1, 20) and the pair at (-3, 10)", { size: 8, dx: 1, dy: 20 }, { dx: -3, dy: 10 }],
    ["(b) an 18 px charge at (-4, 16) and the pair at (9, 20)", { size: 18, dx: -4, dy: 16 }, { dx: 9, dy: 20 }]
  ] as const)("%s: reading the saved result moves nothing, and no two marks end on each other", (_, charge, pair) => {
    const { document, plus, lone } = reviewed(charge, pair), after = read(document);
    expect(after).not.toBe(document);
    expect(read(after), "read again").toBe(after);
    expect(read(savedAndOpened(after)), "saved, opened and read").toEqual(savedAndOpened(after));
    expect(inkGap(objectOf(after, plus), objectOf(after, lone)), "the two marks' ink").toBeGreaterThan(0);
    // Positions only (and the pair's turn).
    expect(objectOf(after, plus)).toEqual({ ...plus, x: objectOf(after, plus).x, y: objectOf(after, plus).y });
    expect(objectOf(after, lone)).toEqual({ ...lone, x: objectOf(after, lone).x, y: objectOf(after, lone).y, rotation: objectOf(after, lone).rotation });
  });

  it("a random mix of 200 pages, one to four marks near the N of each (fixed seed): reading, saving and reading again moves nothing, and no mark moves onto another", () => {
    let moved = 0;
    randomSignPages(200).forEach((page, index) => {
      const after = read(page), before = marksOf(page), now = marksOf(after);
      if (after !== page) moved += 1;
      expect(read(savedAndOpened(after)), `page ${index} read again`).toEqual(savedAndOpened(after));
      now.forEach((mark, i) => now.forEach((other, j) => {
        if (i !== j && mark !== before[i] && inkGap(before[i]!, before[j]!) > 0) expect(inkGap(mark, other), `page ${index}: ${mark.id} on ${other.id}`).toBeGreaterThan(0);
      }));
    });
    expect(moved, "pages with a sign that moved").toBeGreaterThan(100);
  });
});

describe("only an electron mark is written to", () => {
  it("another object that shares a moved mark's id is left as it is", () => {
    const [molecule, old] = oldNhObjects("pyrrole", 60), [shares] = oldNhObjects("piperidine", 30, old.id, [200, 200]);
    // The sign as opening records it (1.2.7): explicit on its N, so it has an owner and slides.
    const sign: ElectronMarkObject = { ...old, atomAssociation: "explicit" };
    const after = read(documentOf(molecule, sign, shares));
    expect(objectOf(after, sign)).not.toBe(sign);
    expect(after.pages[0]!.objects.filter(object => object.type === "molecule" && object.id === sign.id)).toEqual([shares]);
    expect(after.pages[0]!.objects.find(object => object.id === sign.id && object.type === "molecule")).toBe(shares);
  });
});

describe("a damaged file's huge bond length does not make reading search without end", () => {
  // The sign sits on the H of its N and one very large mark covers every spot around it, so nothing is free: the search runs to its
  // end. It is bounded by 40 px, not by the molecule's bond length, so the sign comes back unmoved in well under 500 ms.
  it.each([1e6, 1e9])("bondLengthPx %d: the sign with every spot blocked stays, in under 500 ms", bondLengthPx => {
    const flat = nh(SIDES.left.bonds), molecule: MoleculeObject = { ...flat, style: { ...flat.style, bondLengthPx } };
    const sign = signOf(molecule, -6, 0), atom = molecule.atoms[0]!;
    const cover: ElectronMarkObject = { ...signOf(molecule, 0, -6, "circled", "cover"), x: atom.x - 500, y: atom.y - 500, width: 1000, height: 1000,
      anchor: { kind: "point", point: { x: atom.x, y: atom.y } } };
    const document = documentOf(molecule, sign, cover), started = performance.now(), after = read(document), took = performance.now() - started;
    expect(objectOf(after, sign)).toBe(sign);
    expect(took, `${took} ms`).toBeLessThan(500);
  });
});
