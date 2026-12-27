import { describe, expect, it } from "vitest";
import { createEmptyDocument, mapMoleculesWithFlatDrawings, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import {
  FLAT_DRAWING_DROPPED_CODE, WRITTEN_BEFORE_TILT_CODE, carriesFlatDrawing, flatDrawingKey, isTilted, moleculeBeforeTilt, openedFlatDrawings,
  withCommittedFlatDrawings, withFlatDrawingMoved, withFlatDrawingOfTilt, withJoinedFlatDrawings, withSettledFlatDrawing, moleculeGraphText, writtenBeforeTiltWarnings
} from "./flatDrawing";
import { statesStereo } from "./drawnStereo";

const atom = (id: string, element: string, x: number, y: number): MoleculeAtom => ({ id, element, x, y, formalCharge: 0 });
const bond = (id: string, fromAtomId: string, toAtomId: string, bondStyle?: "wedge" | "hashed" | "wavy", order: MoleculeBond["order"] = "single"): MoleculeBond =>
  ({ id, fromAtomId, toAtomId, order, ...(bondStyle ? { display: { bondStyle } } : {}) });
const moleculeOf = (atoms: MoleculeAtom[], bonds: MoleculeBond[], id = "m"): MoleculeObject => ({
  id, type: "molecule", x: 80, y: 80, width: 40, height: 40, rotation: 0, style: {}, structureFormat: "smiles", structure: "",
  superatoms: [], rGroups: [], atoms, bonds
});

/** C[C@H](F)Cl about (100, 100), its mark on the bond to the methyl. */
const chiral = (id = "m") => moleculeOf([atom("c", "C", 100, 100), atom("f", "F", 108, 86), atom("cl", "Cl", 108, 114), atom("me", "C", 84, 100)],
  [bond("b1", "c", "f"), bond("b2", "c", "cl"), bond("b3", "c", "me", "wedge")], id);
/** The picture of a tilt: every y squeezed about 100, with some depth. */
const squeezed = (molecule: MoleculeObject, by = 0.5): MoleculeObject => ({ ...molecule, transform: { scaleX: 1, scaleY: 1, rotationDegrees: 0, tiltXDegrees: 60 },
  atoms: molecule.atoms.map((entry) => ({ ...entry, y: 100 + (entry.y - 100) * by, z: 3 })) });
const tilted = (id = "m") => withFlatDrawingOfTilt(chiral(id), squeezed(chiral(id)));
const places = (molecule: MoleculeObject) => Object.fromEntries(molecule.atoms.map(({ id, x, y }) => [id, [Number(x.toFixed(6)), Number(y.toFixed(6))]]));
const withRecord = (record: unknown, molecule = squeezed(chiral())): MoleculeObject =>
  ({ ...molecule, compatibility: { warnings: [], unknown: { [flatDrawingKey]: record } } });
const recordOf = (molecule: MoleculeObject) => molecule.compatibility!.unknown[flatDrawingKey] as { atoms: Record<string, unknown>; graph: string; seen: string };
const pageOf = (...objects: MoleculeObject[]): ChemDraftDocument => {
  const empty = createEmptyDocument();
  return { ...empty, pages: [{ ...empty.pages[0]!, objects }] };
};
const only = (document: ChemDraftDocument) => document.pages[0]!.objects[0] as MoleculeObject;

it("the mapper visits only molecules with a flat drawing, including one without an unknown bag", () => {
  const visited: string[] = [];
  const plain = { ...chiral("plain"), compatibility: { warnings: [] } } as unknown as MoleculeObject;
  const document = mapMoleculesWithFlatDrawings(pageOf(plain, tilted("tilted")), molecule => {
    visited.push(molecule.id);
    return molecule;
  });
  expect(visited).toEqual(["tilted"]);
  expect(document.pages[0]!.objects[0]).toBe(plain);
});

describe("the drawing from before the tilt", () => {
  it("is stored with the first tilt, kept by a later one, and dropped by a tilt back onto it", () => {
    const first = tilted();
    expect(recordOf(first)).toMatchObject({ v: 1, atoms: { c: [100, 100], f: [108, 86], cl: [108, 114], me: [84, 100] } });
    expect(isTilted(first)).toBe(true);
    const second = withFlatDrawingOfTilt(first, { ...first, atoms: squeezed(chiral(), -0.2).atoms });
    expect(recordOf(second).atoms).toEqual(recordOf(first).atoms);
    const back = withFlatDrawingOfTilt(second, { ...second, atoms: chiral().atoms.map((entry) => ({ ...entry, y: entry.y + 0.001, z: 0 })) });
    expect(back.compatibility?.unknown).toEqual({});
    expect(isTilted(back)).toBe(false);
    expect(places(back)).toEqual(places(chiral()));
  });

  it("is kept for a tilt too small to move the picture, which has depth all the same; one that moves nothing changes nothing", () => {
    const start = chiral();
    const slight = withFlatDrawingOfTilt(start, { ...start, atoms: start.atoms.map((entry, index) => ({ ...entry, x: entry.x + 0.002, z: index / 10 })) });
    expect(isTilted(slight)).toBe(true);
    const none = withFlatDrawingOfTilt(start, { ...start, atoms: start.atoms.map((entry, index) => ({ ...entry, y: entry.y + index / 1000, z: 0.001 })) });
    expect(isTilted(none)).toBe(false);
    expect(none.atoms).toEqual(start.atoms);
  });

  it("is read with no depth, no tilt and no record, about the middle of the picture; any other molecule is returned as it is", () => {
    const moved = { ...tilted(), atoms: tilted().atoms.map((entry) => ({ ...entry, x: entry.x + 50, y: entry.y - 20 })) };
    const flat = moleculeBeforeTilt(moved);
    expect(places(flat)).toEqual({ c: [150, 80], f: [158, 66], cl: [158, 94], me: [134, 80] });
    expect(flat.atoms.some((entry) => "z" in entry)).toBe(false);
    expect(flat.transform).toEqual({ scaleX: 1, scaleY: 1, rotationDegrees: 0 });
    expect(flat.compatibility!.unknown).toEqual({});
    expect(moleculeBeforeTilt(moved)).toBe(flat);
    const plain = chiral();
    expect(moleculeBeforeTilt(plain)).toBe(plain);
  });

  it("counts for nothing when it is broken or knows none of the atoms", () => {
    const good = recordOf(tilted());
    expect(isTilted(withRecord(good))).toBe(true);
    const broken: unknown[] = [null, 7, "flat", [], {}, { ...good, v: 2 }, { ...good, graph: 5 }, { ...good, seen: undefined }, { ...good, joined: 5 },
      { ...good, joined: [{ me: [84] }] }, { ...good, atoms: null }, { ...good, atoms: [] }, { ...good, atoms: {} }, { ...good, atoms: { other: [84, 100] } },
      { ...good, atoms: { ...good.atoms, me: [84] } }, { ...good, atoms: { ...good.atoms, me: ["84", 100] } },
      { ...good, atoms: { ...good.atoms, me: [Number.NaN, 100] } }, { ...good, atoms: { ...good.atoms, me: [84, 1e9] } }];
    for (const record of broken) {
      const molecule = withRecord(record);
      expect(isTilted(molecule), JSON.stringify(record)).toBe(false);
      expect(moleculeBeforeTilt(molecule), JSON.stringify(record)).toBe(molecule);
      expect(withSettledFlatDrawing(molecule).compatibility!.unknown, JSON.stringify(record)).toEqual({});
    }
  });

  it("takes over an edit of atoms and bonds that were there, and leaves them where they stand", () => {
    const start = tilted(), flat = moleculeBeforeTilt(start);
    const atoms = start.atoms.map((entry) => entry.id === "f" ? { ...entry, element: "Br", formalCharge: 1, isotope: 81 } : entry);
    const bonds = [{ ...start.bonds[0]!, order: "double" as const }, start.bonds[1]!, { ...start.bonds[2]!, display: { bondStyle: "hashed" as const } }];
    const edited = moleculeBeforeTilt({ ...start, atoms, bonds });
    expect(places(edited)).toEqual(places(flat));
    expect(edited.atoms[1]).toMatchObject({ element: "Br", formalCharge: 1, isotope: 81 });
    expect(edited.bonds).toEqual(bonds);
  });
});

describe("what an operation does to the flat drawing", () => {
  it("a mirror reaches it, a turn and a change of size take it along, a stretch takes the mean size", () => {
    const start = tilted();
    const after = (motion: Parameters<typeof withFlatDrawingMoved>[2]) => recordOf(withFlatDrawingMoved(start, start, motion)).atoms as Record<string, [number, number]>;
    expect(after({ mirror: "horizontal" }).f).toEqual([-108, 86]);
    expect(after({ mirror: "vertical" }).f).toEqual([108, -86]);
    expect(after({ turnDegrees: 90 }).f!.map(Math.round)).toEqual([-86, 108]);
    expect(after({ scaleX: 2, scaleY: 2 }).f).toEqual([216, 172]);
    expect(after({ scaleX: 4, scaleY: 1 }).f).toEqual([216, 172]);
    const plain = chiral();
    expect(withFlatDrawingMoved(plain, plain, { mirror: "horizontal" })).toBe(plain);
  });

  it("a move or turn of the whole molecule carries it exactly; nothing else does", () => {
    const start = withSettledFlatDrawing(tilted());
    const shifted = withSettledFlatDrawing({ ...start, atoms: start.atoms.map((entry) => ({ ...entry, x: entry.x + 40, y: entry.y - 25 })) });
    expect(recordOf(shifted).seen).not.toBe(recordOf(start).seen);
    expect(carriesFlatDrawing(start, shifted)).toBe(true);
    const turn = (degrees: number, centre = { x: 100, y: 100 }) => {
      const angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
      const atoms = start.atoms.map((entry) => ({ ...entry, x: centre.x + (entry.x - centre.x) * cos - (entry.y - centre.y) * sin,
        y: centre.y + (entry.x - centre.x) * sin + (entry.y - centre.y) * cos }));
      return withSettledFlatDrawing(withFlatDrawingMoved(start, { ...start, atoms }, { turnDegrees: degrees }));
    };
    expect(carriesFlatDrawing(start, turn(90))).toBe(true);
    expect(carriesFlatDrawing(start, turn(-37.5, { x: 300, y: 40 }))).toBe(true);
    // The picture turned, the drawing left behind; the drawing mirrored; one atom moved on its own; the record edited.
    const turnedPictureOnly = withSettledFlatDrawing({ ...start, atoms: turn(90).atoms });
    expect(carriesFlatDrawing(start, turnedPictureOnly)).toBe(false);
    const mirrored = withSettledFlatDrawing(withFlatDrawingMoved(start, { ...start, atoms: start.atoms.map((entry) => ({ ...entry, x: 200 - entry.x })) },
      { mirror: "horizontal" }));
    expect(carriesFlatDrawing(start, mirrored)).toBe(false);
    expect(carriesFlatDrawing(start, withSettledFlatDrawing({ ...start, atoms: start.atoms.map((entry, index) => index === 1 ? { ...entry, x: entry.x + 3 } : entry) })))
      .toBe(false);
    const record = recordOf(start) as unknown as { atoms: Record<string, [number, number]> };
    expect(carriesFlatDrawing(start, { ...start, compatibility: { warnings: [], unknown: { [flatDrawingKey]: { ...record,
      atoms: { ...record.atoms, f: [record.atoms.f![0], record.atoms.f![1] + 1] } } } } })).toBe(false);
    expect(carriesFlatDrawing(start, { ...shifted, compatibility: { ...shifted.compatibility!, unknown: { ...shifted.compatibility!.unknown, other: 1 } } }))
      .toBe(false);
    expect(carriesFlatDrawing(chiral(), chiral())).toBe(false);
  });

  it("a part keeps its part of it", () => {
    const whole = tilted();
    const part = withSettledFlatDrawing({ ...whole, atoms: whole.atoms.slice(0, 3), bonds: whole.bonds.slice(0, 2) });
    expect(Object.keys(recordOf(part).atoms)).toEqual(["c", "f", "cl"]);
    expect(withSettledFlatDrawing(part)).toBe(part);
  });

  const extended = (molecule: MoleculeObject, atoms: MoleculeAtom[], bonds: MoleculeBond[]) =>
    ({ ...molecule, atoms: [...molecule.atoms, ...atoms], bonds: [...molecule.bonds, ...bonds] });
  const recorded = (molecule: MoleculeObject) => recordOf(withSettledFlatDrawing(molecule)).atoms;
  // The picture has me on (84, 100), f on (108, 93) and cl on (108, 107); the flat drawing f on (108, 86) and cl on (108, 114).
  it("new atoms stand off their neighbor as they do in the picture, those bonded together as one rigid piece", () => {
    const ring = extended(tilted(), [atom("n1", "C", 110, 80), atom("n2", "C", 120, 90), atom("n3", "C", 122, 107)],
      [bond("r1", "f", "n1"), bond("r2", "n1", "n2"), bond("r3", "n2", "n3"), bond("r4", "n3", "cl")]);
    expect(recorded(ring)).toMatchObject({ f: [108, 86], cl: [108, 114], n1: [110, 73], n2: [120, 83], n3: [122, 100] });
  });

  it("a bond between two atoms that were there moves nothing; a part without a bond keeps its place beside the picture", () => {
    const before = recordOf(tilted()).atoms;
    expect(recorded(extended(tilted(), [], [bond("r", "f", "cl")]))).toEqual(before);
    expect(recorded(extended(tilted(), [atom("far", "O", 200, 150)], []))).toEqual({ ...before, far: [200, 150] });
  });

  it("a new ligand of a double bond goes to the free side, on which the picture has it", () => {
    const start = moleculeOf([atom("a", "C", 86, 108), atom("b", "C", 100, 100), atom("c", "C", 114, 108), atom("d", "C", 128, 100)],
      [bond("b1", "a", "b"), bond("b2", "b", "c", undefined, "double"), bond("b3", "c", "d")]);
    // Turned over about X: what was below is above, and the free side of b is below.
    const over = withFlatDrawingOfTilt(start, squeezed(start, -0.9));
    const at = recorded(extended(over, [atom("n", "Cl", 100, 116)], [bond("b4", "b", "n")]));
    const [x, y] = at.n as [number, number];
    expect((114 - 100) * (y - 100) - (108 - 100) * (x - 100)).toBeLessThan(0);
    expect(Math.hypot(x - 100, y - 100)).toBeCloseTo(16, 6);
  });

  const at = (molecule: MoleculeObject, id: string) => (recorded(molecule) as Record<string, [number, number]>)[id]!.map((value) => Number(value.toFixed(3)));
  // Turned over about X, the picture has f on (108, 107); turned over about X and Y, on (92, 107).
  it.each([["mirrored in a picture that is a mirror image", 1, -0.5, [118, 76]], ["turned back in a picture that is upside down", -1, -0.5, [98, 76]]])(
    "the offset of a new atom is %s", (_name, byX, byY, place) => {
      const start = chiral(), over = withFlatDrawingOfTilt(start, { ...squeezed(start, byY), atoms: squeezed(start, byY).atoms.map((entry) => ({ ...entry, x: 100 + (entry.x - 100) * byX })) });
      const f = over.atoms[1]!;
      expect(at(extended(over, [atom("n", "C", f.x + 10, f.y + 10)], [bond("r", "f", "n")]), "n")).toEqual(place);
    });

  it("a new piece is mirrored with its offset, unless a mark in it states a hand: that one is only turned", () => {
    const over = withFlatDrawingOfTilt(chiral(), squeezed(chiral(), -0.5));
    const piece = (mark?: "wedge") => extended(over, [atom("n1", "C", 118, 117), atom("n2", "C", 118, 127)], [bond("r1", "f", "n1"), bond("r2", "n1", "n2", mark)]);
    expect([at(piece(), "n1"), at(piece(), "n2")]).toEqual([[118, 76], [118, 66]]);
    expect([at(piece("wedge"), "n1"), at(piece("wedge"), "n2")]).toEqual([[118, 76], [128, 76]]);
  });

  it("a joined drawing is turned, not mirrored, when the picture it is joined to is turned over", () => {
    const host = withFlatDrawingOfTilt(chiral(), squeezed(chiral(), -0.5)), absorbed = chiral("n");
    const atomIds = new Map(absorbed.atoms.map(({ id }) => [id, `${id}2`])), newId = (id: string) => atomIds.get(id)!;
    const joined = { ...host, atoms: [...host.atoms, ...absorbed.atoms.map((entry) => ({ ...entry, id: newId(entry.id), x: entry.x + 60, y: entry.y + 40 }))],
      bonds: [...host.bonds, ...absorbed.bonds.map((entry) => ({ ...entry, id: `${entry.id}2`, fromAtomId: newId(entry.fromAtomId), toAtomId: newId(entry.toAtomId) }))] };
    const both = withJoinedFlatDrawings(host, absorbed, atomIds, joined), bonded = { ...both, bonds: [...both.bonds, bond("x", "f", "me2")] };
    const [f, me, c, f2] = ["f", "me2", "c2", "f2"].map((id) => at(bonded, id)) as [number[], number[], number[], number[]];
    // The bond has the mirrored offset of the picture, and the joined drawing keeps its shape and its hand.
    expect([me[0]! - f[0]!, me[1]! - f[1]!].map(Math.round)).toEqual([36, -33]);
    const side = (one: number[], other: number[]) => (one[0]! - c[0]!) * (other[1]! - c[1]!) - (one[1]! - c[1]!) * (other[0]! - c[0]!);
    expect(Math.hypot(me[0]! - c[0]!, me[1]! - c[1]!)).toBeCloseTo(16, 2);
    expect(side(me, f2)).toBeCloseTo((84 - 100) * (86 - 100) - 0 * (108 - 100), 0);
  });

  it("an edge-on picture shows no side: a new atom bends off a single bond, and from several takes the widest gap", () => {
    const edgeOn = withFlatDrawingOfTilt(chiral(), squeezed(chiral(), 0));
    // me is bonded to c alone, on its right: 120 degrees off that bond, on the side away from f, at the length the new bond
    // has in the picture.
    expect(at(extended(edgeOn, [atom("n", "C", 84, 80)], [bond("r", "me", "n")]), "n")).toEqual([74, 117.321]);
    // c has three bonds, the widest gap on its left of f and cl, where me stands: the new atom goes to the next one.
    const [x, y] = at(extended(edgeOn, [atom("n", "C", 100, 80)], [bond("r", "c", "n")]), "n") as [number, number];
    expect(Math.hypot(x - 100, y - 100)).toBeCloseTo(20, 2);
    expect(Math.min(...[[108, 86], [108, 114], [84, 100]].map(([u, v]) => Math.hypot(x - u!, y - v!)))).toBeGreaterThan(5);
  });

  // a=b-c, the double bond level and c above and to the right of it.
  const alkene = (order: MoleculeBond["order"] = "double") => moleculeOf([atom("a", "C", 84, 100), atom("b", "C", 100, 100), atom("c", "C", 108, 86)],
    [bond("b1", "a", "b", undefined, order), bond("b2", "b", "c")]);
  // The side of the line a-b: -1 above it (where c is), 1 below.
  const sideAt = (point: readonly number[]) => Math.sign(point[1]! - 100);
  it.each([
    ["trans as the picture has it", 0.1, 106, -1, 1], ["cis as the picture has it", 0.1, 94, -1, -1],
    ["trans in a mirrored picture", -0.1, 94, -1, 1], ["cis in a mirrored picture", -0.1, 106, -1, -1],
    ["trans where the picture gives no side", 0, 100, -1, 1]
  ])("near edge-on a new ligand of a double bond is %s", (_name, by, y, ofC, ofNew) => {
    const tilted = withFlatDrawingOfTilt(alkene(), squeezed(alkene(), by));
    const place = at(extended(tilted, [atom("n", "C", 70, y)], [bond("r", "a", "n")]), "n");
    expect([sideAt([108, 86]), sideAt(place)]).toEqual([ofC, ofNew]);
    expect((Math.atan2(place[1]! - 100, place[0]! - 84) * 180 / Math.PI) * ofNew).toBeCloseTo(120, 1);
  });

  it("a bond on a triple bond stays straight; a bent one that finds its place taken stays on its side", () => {
    const straight = withFlatDrawingOfTilt(alkene("triple"), squeezed(alkene("triple"), 0));
    expect(at(extended(straight, [atom("n", "C", 70, 100)], [bond("r", "a", "n")]), "n")).toEqual([70, 100]);
    // An atom stands where the trans ligand would go.
    const blocked = alkene(), length = 14;
    const spot = [84 - length / 2, 100 + length * Math.sqrt(3) / 2] as const;
    const whole = { ...blocked, atoms: [...blocked.atoms, atom("x", "O", spot[0], spot[1])] };
    const tilted = withFlatDrawingOfTilt(whole, squeezed(whole, 0));
    const place = at(extended(tilted, [atom("n", "C", 70, 100)], [bond("r", "a", "n")]), "n");
    expect(sideAt(place)).toBe(1);
    expect(Math.hypot(place[0]! - spot[0], place[1]! - spot[1])).toBeGreaterThanOrEqual(2);
  });

  it("no added atom shares a place with another, bonded to it or not", () => {
    const distances = (molecule: MoleculeObject) => {
      const points = Object.values(recorded(molecule) as Record<string, [number, number]>);
      return points.flatMap(([x, y], index) => points.slice(index + 1).map(([u, v]) => Math.hypot(u - x, v - y)));
    };
    // In the flat drawing the offset from me to (108, 93) ends on f, and the two new atoms of the second drawing on each other.
    const onFlatF = extended(tilted(), [atom("n", "C", 108, 86)], [bond("r", "me", "n")]);
    const twins = extended(tilted(), [atom("n1", "C", 84, 80), atom("n2", "C", 84, 80)], [bond("r1", "me", "n1"), bond("r2", "me", "n2")]);
    for (const molecule of [onFlatF, twins]) expect(Math.min(...distances(molecule))).toBeGreaterThanOrEqual(2);
  });

  it("a bond to a missing atom moves nothing and throws nothing: the commit refuses it", () => {
    const dangling = extended(tilted(), [], [bond("r", "me", "gone")]);
    expect(recorded(dangling)).toEqual(recordOf(tilted()).atoms);
    expect(recorded(extended(dangling, [atom("n", "C", 84, 80)], [bond("r2", "gone", "n")]))).toHaveProperty("n");
  });

  it("two bonded atoms never stand on one spot", () => {
    // The ring closes on cl, where the piece placed from f happens to end; and in the picture n2 lies on cl too.
    const closed = recorded(extended(tilted(), [atom("n1", "C", 112, 110), atom("n2", "C", 108, 121)], [bond("r1", "f", "n1"), bond("r2", "n1", "n2"), bond("r3", "n2", "cl")])) as Record<string, [number, number]>;
    const onSpot = recorded(extended(tilted(), [atom("n", "C", 84, 100)], [bond("r", "me", "n")])) as Record<string, [number, number]>;
    for (const [one, other] of [[closed.n2!, closed.cl!], [onSpot.n!, onSpot.me!]]) expect(Math.hypot(one![0] - other![0], one![1] - other![1])).toBeGreaterThan(0.5);
  });

  it("two joined molecules have both on the new ids; the bond that joins them gives the second its place", () => {
    const host = tilted(), absorbed = tilted("n");
    const atomIds = new Map(absorbed.atoms.map(({ id }) => [id, `${id}2`]));
    const newId = (id: string) => atomIds.get(id)!;
    const joined = { ...host, atoms: [...host.atoms, ...absorbed.atoms.map((entry) => ({ ...entry, id: newId(entry.id), x: entry.x + 60 }))],
      bonds: [...host.bonds, ...absorbed.bonds.map((entry) => ({ ...entry, id: `${entry.id}2`, fromAtomId: newId(entry.fromAtomId), toAtomId: newId(entry.toAtomId) }))] };
    const both = withJoinedFlatDrawings(host, absorbed, atomIds, joined);
    expect(recorded(both)).toMatchObject({ f: [108, 86], f2: [168, 86] });
    // f2 is 60 to the right of f in the picture, me2 is 36 to the right.
    expect(recorded({ ...both, bonds: [...both.bonds, bond("x", "f", "me2")] })).toMatchObject({ f: [108, 86], me2: [144, 93], c2: [160, 93], f2: [168, 79], cl2: [168, 107] });
    expect(recordOf(withSettledFlatDrawing(both))).not.toHaveProperty("joined");
    // Neither was tilted: there is nothing to keep.
    const plain = { ...joined, compatibility: undefined };
    expect(withJoinedFlatDrawings(chiral(), chiral("n"), atomIds, plain)).toBe(plain);
  });

  it("a commit keeps it over an edit and notes the picture", () => {
    const start = tilted();
    const edited = { ...start, atoms: start.atoms.map((entry) => ({ ...entry, x: entry.x + 9, formalCharge: 1 })) };
    const committed = only(withCommittedFlatDrawings(pageOf(edited)));
    expect(recordOf(committed).atoms).toEqual(recordOf(start).atoms);
    expect(recordOf(committed).seen).not.toBe(recordOf(start).seen);
    expect(recordOf(committed).graph).not.toBe(recordOf(start).graph);
    // Nothing to do: the same document, so the commit is not a change.
    const settled = pageOf(start, chiral("n"));
    expect(withCommittedFlatDrawings(settled)).toBe(settled);
  });
});

describe("a document read from a file", () => {
  it("keeps a flat drawing that was last seen with this picture, also through JSON", () => {
    const saved = JSON.parse(JSON.stringify(pageOf(tilted()))) as ChemDraftDocument;
    const opened = openedFlatDrawings(saved);
    expect(opened.document).toBe(saved);
    expect(opened.warnings).toEqual([]);
    expect(places(moleculeBeforeTilt(only(opened.document)))).toEqual(places(chiral()));
  });

  it("drops it, with one warning, where a version without the record moved, flipped or edited the molecule", () => {
    const start = tilted();
    const moved = { ...start, atoms: start.atoms.map((entry) => ({ ...entry, x: entry.x + 5 })) };
    const flipped = { ...start, atoms: start.atoms.map((entry) => ({ ...entry, x: 200 - entry.x })) };
    const edited = { ...start, atoms: start.atoms.map((entry) => entry.id === "f" ? { ...entry, element: "Br" } : entry) };
    const { me: _me, ...three } = recordOf(start).atoms;
    for (const changed of [moved, flipped, edited, withRecord({ foreign: true }), withRecord({ ...recordOf(start), graph: "other" }), withRecord({ ...recordOf(start), atoms: three }),
      withRecord({ ...recordOf(start), atoms: { ...recordOf(start).atoms, extra: [1, 2] } })]) {
      const { document, warnings } = openedFlatDrawings(pageOf(changed));
      expect(only(document).compatibility!.unknown).toEqual({});
      expect(warnings).toEqual([{ code: FLAT_DRAWING_DROPPED_CODE, sourceObjectId: "m",
        message: "A tilted structure no longer matches its stored flat drawing. It is now read as it is drawn." }]);
    }
    expect(openedFlatDrawings(pageOf(moved, { ...edited, id: "n" }), "Embedded drawing").warnings).toEqual([{ code: FLAT_DRAWING_DROPPED_CODE,
      message: "Embedded drawing: 2 tilted structures no longer match their stored flat drawings. They are now read as they are drawn." }]);
  });

  it("says nothing of a molecule without stereochemistry, whose meaning did not change", () => {
    const plain = moleculeOf(chiral().atoms, chiral().bonds.map(({ display: _display, ...rest }) => rest));
    const moved = { ...withFlatDrawingOfTilt(plain, squeezed(plain)), atoms: plain.atoms };
    const { document, warnings } = openedFlatDrawings(pageOf(moved));
    expect(only(document).compatibility!.unknown).toEqual({});
    expect(warnings).toEqual([]);
  });
});

it("the line for a text written from the flat drawing names a tilted molecule with stereochemistry only", () => {
  expect(writtenBeforeTiltWarnings(tilted(), 2)).toEqual([{ code: WRITTEN_BEFORE_TILT_CODE, severity: "info", objectId: "m",
    message: "Molecule 2 is tilted; written from the drawing before the tilt." }]);
  expect(writtenBeforeTiltWarnings(chiral(), 1)).toEqual([]);
  const plain = moleculeOf(chiral().atoms, chiral().bonds.map(({ display: _display, ...rest }) => rest));
  expect(writtenBeforeTiltWarnings(withFlatDrawingOfTilt(plain, squeezed(plain)), 1)).toEqual([]);
});

describe("one owner for the graph key and for what a drawing can state", () => {
  // The key is in files: sharing its spelling with the plugin writes must not change it.
  it("keeps the key that saved files hold", () => {
    expect(recordOf(tilted()).graph).toBe("3xek6m3x9d");
  });

  it("spells a graph without positions; a mark that states nothing for the caller is not told apart", () => {
    const fields = (entry: MoleculeAtom) => [entry.id, entry.element];
    const marked = chiral(), plain = { ...marked, bonds: marked.bonds.map(({ display: _display, ...entry }) => entry) };
    expect(moleculeGraphText(squeezed(marked), fields)).toBe(moleculeGraphText(marked, fields));
    expect(moleculeGraphText(plain, fields)).not.toBe(moleculeGraphText(marked, fields));
    expect(moleculeGraphText(plain, fields, () => false)).toBe(moleculeGraphText(marked, fields, () => false));
  });

  it("says that a wedge or a double bond with neighbors at both ends can state stereochemistry", () => {
    expect(statesStereo(chiral().bonds)).toBe(true);
    const chain = [bond("b1", "a", "b"), bond("b2", "b", "c", undefined, "double"), bond("b3", "c", "d")];
    expect(statesStereo(chain)).toBe(true);
    expect(statesStereo(chain.slice(0, 2))).toBe(false);
  });
});
