// A drawing of an older version, or of another program, has its label "NH" centered on the N; now the N stands on the atom
// and the H goes to a side of it, often to the spot where a + or a lone pair of that N already was. Reading the document
// slides such a sign around its own atom (`withElectronMarksOffMovedHydrogens`), and nothing else: every "stays" below has an
// old pyrrole beside it whose sign does slide, so none of them passes when the step does not run.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, DocumentObject, ElectronMarkObject, MoleculeAtom, MoleculeObject } from "@chemdraft/chem-core";
import { atomLabelRunClipShapes, electronMarkDrawnInk, planMoleculeAtomLabels, transformPointForObject } from "@chemdraft/layout-engine";
import { applySignOpeningDecisions, committedElectronMarkAssignments, readNativeDocumentContents, refreshNativeSingleBondGraph, withElectronMarksOffMovedHydrogens } from "../src/index";
import { documentOf, OLD_NH_MOLECULES, oldNhDrawing, oldNhObjects } from "../test/oldNhSigns";

const slide = vi.hoisted(() => ({ fails: false, failed: 0 }));
vi.mock("@chemdraft/layout-engine", async original => {
  const actual = await original<typeof import("@chemdraft/layout-engine")>();
  return { ...actual, electronMarksKeptOffLetters: (...input: Parameters<typeof actual.electronMarksKeptOffLetters>) => {
    if (!slide.fails) return actual.electronMarksKeptOffLetters(...input);
    slide.failed += 1;
    throw new Error("an odd file");
  } };
});

afterEach(async () => {
  slide.fails = false;
  slide.failed = 0;
  await new Promise<void>(resolve => setImmediate(resolve));
});

const read = (document: ChemDraftDocument) => readNativeDocumentContents("", () => ({ document, warnings: [] })).document!;
const objectOf = <T extends DocumentObject>(document: ChemDraftDocument, object: T) =>
  document.pages[0]!.objects.find(candidate => candidate.id === object.id) as T;
const centerOf = (mark: ElectronMarkObject) => ({ x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 });
/** Whether the ink of `mark` overlaps a glyph's ink box of one atom's label (an unturned molecule). */
function onLabel(molecule: MoleculeObject, atomId: string, mark: ElectronMarkObject): boolean {
  const plan = planMoleculeAtomLabels(molecule).find(candidate => candidate.atom.id === atomId)!;
  return atomLabelRunClipShapes(plan.layout.runs, plan.drawingStyle)!.some(({ box }) => electronMarkDrawnInk(mark).some(disc => {
    const x = disc.x - plan.anchor.x, y = disc.y - plan.anchor.y;
    return Math.hypot(Math.max(box.x - x, 0, x - box.x - box.width), Math.max(box.y - y, 0, y - box.y - box.height)) < disc.r;
  }));
}
/** The old pyrrole whose H now stands below its N, where its + is. */
const oldPyrrole = (id = "old", at: readonly [number, number] = [0, 0]) => oldNhObjects("pyrrole", 60, id, at);

/**
 * `document` as read, where the signs in `slid` moved and no other object changed. Since 1.2.7 reading first records each
 * sign's owner (`applySignOpeningDecisions`), so every object is compared with the document as the opening rule leaves it:
 * an object the rule did not touch is the very same object, and one it recorded is equal to its recorded form.
 */
function readMovingOnly(document: ChemDraftDocument, ...slid: ElectronMarkObject[]): ChemDraftDocument {
  const after = read(document), decided = applySignOpeningDecisions(document).document;
  for (const object of document.pages[0]!.objects) {
    if (slid.some(mark => mark.id === object.id)) continue;
    const recorded = objectOf(decided, object);
    if (recorded === object) expect(objectOf(after, object), object.id).toBe(object);
    else expect(objectOf(after, object), object.id).toEqual(recorded);
  }
  for (const mark of slid) {
    const { x, y, rotation } = objectOf(after, mark);
    expect(Math.hypot(x - mark.x, y - mark.y), mark.id).toBeGreaterThan(1);
    expect(objectOf(after, mark)).toEqual({ ...objectOf(decided, mark), x, y, rotation });
  }
  return after;
}

/** `element` with single bonds to carbons at `degrees` around it, and its sign, `kind`, with its center at (dx, dy) from it. */
function small(id: string, element: string, degrees: readonly number[], at: readonly [number, number], sign: Partial<ElectronMarkObject>, dx: number, dy: number): [MoleculeObject, ElectronMarkObject] {
  const charge = sign.markKind === "charge" ? 1 : 0;
  const atoms: MoleculeAtom[] = [
    { id: "x", element, x: at[0], y: at[1], formalCharge: charge, ...(charge ? { markCharge: charge } : {}) },
    ...degrees.map((degree, index) => ({ id: `c${index}`, element: "C", formalCharge: 0,
      x: at[0] + 22 * Math.cos(degree * Math.PI / 180), y: at[1] + 22 * Math.sin(degree * Math.PI / 180) }))
  ];
  const base: MoleculeObject = { id, type: "molecule", x: at[0] - 22, y: at[1] - 22, width: 44, height: 44, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms: [], bonds: [] };
  return [refreshNativeSingleBondGraph(base, atoms, degrees.map((_, index) =>
    ({ id: `b${index}`, fromAtomId: "x", toAtomId: `c${index}`, order: "single" as const }))),
  { id: `${id}_sign`, type: "electron-mark", markKind: "charge", ...(charge ? { charge } : {}), x: at[0] + dx - 9, y: at[1] + dy - 9, width: 18, height: 18, rotation: 0,
    style: {}, anchor: { kind: "atom", objectId: id, atomId: "x" }, atomAssociation: "explicit", ...sign }];
}

describe("reading an old drawing slides a sign off the H of its own atom", () => {
  it("moves the sign and nothing else, at the same distance from its atom, and reading the result again moves nothing", () => {
    const [molecule, sign] = oldPyrrole();
    expect(onLabel(molecule, "a3", sign)).toBe(true);
    const after = readMovingOnly(documentOf(molecule, sign), sign), moved = objectOf(after, sign), atom = molecule.atoms[3]!;
    expect(onLabel(molecule, "a3", moved)).toBe(false);
    const from = (mark: ElectronMarkObject) => Math.hypot(centerOf(mark).x - atom.x, centerOf(mark).y - atom.y);
    expect(from(moved)).toBeCloseTo(from(sign), 9);
    expect(read(after)).toBe(after);
  });

  it("a + on the H of a typed NH2+ slides off the letters too, and reading the result again moves nothing", () => {
    const [keyed, sign] = oldPyrrole();
    // The label typed with the text tool: "NH2" as stored text, its charge the sign's.
    const molecule = { ...keyed, atoms: keyed.atoms.map(atom => atom.id === "a3" ? { ...atom, element: "NH2", labelLiteral: true } : atom) };
    const plan = planMoleculeAtomLabels(molecule).find(candidate => candidate.atom.id === "a3")!;
    expect([plan.label, plan.labelAnchor?.hydrogens]).toEqual(["NH2", "below"]);
    expect(onLabel(molecule, "a3", sign)).toBe(true);
    const after = readMovingOnly(documentOf(molecule, sign), sign);
    expect(onLabel(molecule, "a3", objectOf(after, sign))).toBe(false);
    expect(read(after)).toBe(after);
  });

  it("a lone pair on the H slides too, and turns with its place; a + on the same N keeps clear of it", () => {
    const [molecule, sign] = oldPyrrole();
    const pair: ElectronMarkObject = { ...sign, id: "pair", markKind: "lone-pair", charge: undefined, rotation: 0 };
    const alone = objectOf(readMovingOnly(documentOf(molecule, pair), pair), pair);
    const angle = (mark: ElectronMarkObject) => Math.atan2(centerOf(mark).y - molecule.atoms[3]!.y, centerOf(mark).x - molecule.atoms[3]!.x) * 180 / Math.PI;
    const turned = ((angle(alone) - angle(pair)) % 360 + 360) % 360;
    expect(alone.rotation).toBeCloseTo(turned, 6);
    expect(onLabel(molecule, "a3", alone)).toBe(false);
    // Both on one N: the pair already stands clear, where the + alone would go, so the + takes the other side.
    const [upright, on] = oldNhObjects("pyrrole", 90), free = objectOf(readMovingOnly(documentOf(upright, on), on), on);
    const clear: ElectronMarkObject = { ...pair, anchor: on.anchor, x: free.x, y: free.y };
    const plus = objectOf(readMovingOnly(documentOf(upright, on, clear), on), on);
    expect(onLabel(upright, "a3", plus)).toBe(false);
    expect(Math.abs(plus.x - clear.x) >= 18 || Math.abs(plus.y - clear.y) >= 18, "the two signs' frames do not meet").toBe(true);
  });

  it("both documents of a conflict are read so", () => {
    const [molecule, sign] = oldPyrrole(), [other, otherSign] = oldNhObjects("piperidine", 30);
    const conflict = { embeddedDocument: documentOf(molecule, sign), visibleDocument: documentOf(other, otherSign) };
    const result = readNativeDocumentContents("", () => ({ conflict, warnings: [] })).conflict!;
    expect(result.embeddedDocument).toEqual(read(conflict.embeddedDocument));
    expect(result.visibleDocument).toEqual(read(conflict.visibleDocument));
    expect(objectOf(result.embeddedDocument, sign)).not.toEqual(sign);
    expect(objectOf(result.visibleDocument!, otherSign)).not.toEqual(otherSign);
  });
});

describe("every other sign stays where it is", () => {
  it("on a label whose H the side rule did not move, even where it touches a letter: OH, NH2, NH3, N, and NH2 between two bonds", () => {
    const pair = { markKind: "lone-pair" } as const, plus = { markKind: "charge" } as const;
    const signs = [small("oh", "O", [180], [100, 100], pair, 14, 0), small("nh2", "N", [180], [100, 200], pair, 14, 0),
      small("nh3", "N", [180], [100, 300], plus, 16, 0), small("n", "N", [90, 210, 330], [100, 400], pair, 0, -6)];
    const labels = signs.map(([molecule]) => planMoleculeAtomLabels(molecule).find(plan => plan.atom.id === "x")!);
    expect(labels.map(plan => plan.label)).toEqual(["OH", "NH2", "NH3", "N"]);
    // The ring NH2 whose label is still centered: no bond comes near its H.
    const [centered, centeredSign] = oldNhObjects("pyrrole", 0, "centered", [200, 300]);
    labels.push(planMoleculeAtomLabels(centered).find(plan => plan.atom.id === "a3")!);
    expect(labels.map(plan => plan.labelAnchor)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    const touching: ElectronMarkObject = { ...centeredSign, x: centeredSign.x - 6 };
    for (const [molecule, sign] of signs) expect(onLabel(molecule, "x", sign), molecule.id).toBe(true);
    expect(onLabel(centered, "a3", touching)).toBe(true);
    const ordinary = documentOf(...signs.flat(), centered, touching);
    expect(withElectronMarksOffMovedHydrogens(ordinary)).toBe(ordinary);
    const [molecule, sign] = oldPyrrole();
    readMovingOnly(documentOf(...ordinary.pages[0]!.objects, molecule, sign), sign);
  });

  it("a sign that belongs to no atom, and one of a neighboring atom, that lie on this H", () => {
    const [molecule, sign] = oldPyrrole();
    const at = centerOf(sign);
    const free: ElectronMarkObject = { ...sign, id: "free", anchor: { kind: "point", point: at }, atomAssociation: "explicit" };
    const neighbors: ElectronMarkObject = { ...sign, id: "neighbors", markKind: "lone-pair", charge: undefined, atomAssociation: "explicit",
      anchor: { kind: "atom", objectId: "old", atomId: "a2" } };
    for (const mark of [free, neighbors]) {
      expect(onLabel(molecule, "a3", mark)).toBe(true);
      readMovingOnly(documentOf(molecule, sign, mark), sign);
      // A neighbor in another molecule, too.
      const [next, nextSign] = oldPyrrole("next", [200, 0]);
      readMovingOnly(documentOf(molecule, { ...mark, ...(mark === neighbors ? { anchor: { kind: "atom", objectId: "next", atomId: "a0" } } : {}) }, next, nextSign), nextSign);
    }
  });

  it("a sign with no free spot around its atom", () => {
    const [molecule, sign] = oldPyrrole(), atom = molecule.atoms[3]!;
    const ring = Array.from({ length: 24 }, (_, index): ElectronMarkObject => {
      const x = atom.x + 22 * Math.cos(index * Math.PI / 12), y = atom.y + 22 * Math.sin(index * Math.PI / 12);
      return { ...sign, id: `ring${index}`, x: x - 9, y: y - 9, anchor: { kind: "point", point: { x, y } }, atomAssociation: "explicit" };
    });
    const [next, nextSign] = oldPyrrole("next", [200, 200]);
    readMovingOnly(documentOf(molecule, sign, ...ring, next, nextSign), nextSign);
  });

  it("a sign with no stored link whose nearest atom the new place would change (a turned molecule); the linked one slides", () => {
    const [flat, sign] = oldNhObjects("pyrrole", 90), molecule = { ...flat, rotation: 20 };
    const atom = transformPointForObject(molecule, flat.atoms[3]!), radians = 20 * Math.PI / 180;
    const dx = centerOf(sign).x - flat.atoms[3]!.x, dy = centerOf(sign).y - flat.atoms[3]!.y;
    const center = { x: atom.x + dx * Math.cos(radians) - dy * Math.sin(radians), y: atom.y + dx * Math.sin(radians) + dy * Math.cos(radians) };
    const linked: ElectronMarkObject = { ...sign, x: center.x - 9, y: center.y - 9 };
    const loose: ElectronMarkObject = { ...linked, anchor: { kind: "point", point: center } };
    const owner = (document: ChemDraftDocument) => committedElectronMarkAssignments(document.pages[0]!).anchorByMarkId.get(sign.id);
    const slid = objectOf(readMovingOnly(documentOf(molecule, linked), linked), linked);
    // Since 1.2.7 a sign with no stored link counts toward no atom wherever it stands (no owner by distance), so the slide
    // never moves it; the sliding linked sign beside it shows the step ran.
    expect(slid).not.toEqual(linked);
    expect(owner(documentOf(molecule, loose))).toBeUndefined();
    expect(owner(documentOf(molecule, { ...loose, x: slid.x, y: slid.y }))).toBeUndefined();
    const unopened = documentOf(molecule, loose, ...oldPyrrole("next", [200, 200]));
    expect(objectOf(withElectronMarksOffMovedHydrogens(unopened), loose)).toBe(loose);
    // Read as the app reads it, opening gives the loose sign its N once (it is the only atom in reach), and then it slides.
    const [next, nextSign] = oldPyrrole("next", [200, 200]);
    const opened = readMovingOnly(documentOf(molecule, loose, next, nextSign), loose, nextSign);
    expect(owner(opened)).toEqual({ objectId: "m", atomId: "a3" });
  });

  it("a sign outside `only`, the objects of a paste", () => {
    // Both as opening records them (1.2.7), so each has an owner and would slide.
    const document = applySignOpeningDecisions(documentOf(...oldPyrrole(), ...oldPyrrole("pasted", [200, 0]))).document;
    const [molecule, sign, pasted, pastedSign] = document.pages[0]!.objects as [MoleculeObject, ElectronMarkObject, MoleculeObject, ElectronMarkObject];
    expect([molecule.id, pasted.id]).toEqual(["old", "pasted"]);
    expect(withElectronMarksOffMovedHydrogens(document, new Set([sign.id]))).not.toBe(document);
    const after = withElectronMarksOffMovedHydrogens(document, new Set(["pasted", pastedSign.id]));
    expect(objectOf(after, sign)).toBe(sign);
    expect(objectOf(after, pastedSign)).not.toEqual(pastedSign);
  });
});

describe("what the step costs and risks", () => {
  it("a document without signs comes back as the same object, and no molecule of it is read", () => {
    let reads = 0;
    const molecules = OLD_NH_MOLECULES.map((name, index) => {
      const [molecule] = oldNhObjects(name, 60, name, [index * 100, 0]), { atoms } = molecule;
      return Object.defineProperty({ ...molecule }, "atoms", { enumerable: true, get: () => { reads += 1; return atoms; } });
    });
    const document = documentOf(...molecules);
    expect(withElectronMarksOffMovedHydrogens(document)).toBe(document);
    expect(reads).toBe(0);
  });

  it("a slide that throws leaves the document as it was, with no error", () => {
    // The drawing as opening leaves it (1.2.7), so reading changes it only by the slide.
    const document = applySignOpeningDecisions(oldNhDrawing("pyrrole", 60)).document;
    expect(read(document)).not.toBe(document);
    slide.failed = 0;
    slide.fails = true;
    expect(read(document)).toBe(document);
    expect(slide.failed).toBe(1);
    slide.fails = false;
    expect(read(document)).not.toBe(document);
  });
});
