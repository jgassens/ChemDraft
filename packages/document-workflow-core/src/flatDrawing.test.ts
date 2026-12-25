import { describe, expect, it } from "vitest";
import { createEmptyDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import {
  FLAT_DRAWING_DROPPED_CODE, WRITTEN_BEFORE_TILT_CODE, endedFlatDrawings, flatDrawingKey, isTilted, moleculeBeforeTilt, openedFlatDrawings,
  withCommittedFlatDrawings, withFlatDrawingMoved, withFlatDrawingOfPart, withFlatDrawingOfTilt, withJoinedFlatDrawings, withoutFlatDrawing,
  moleculeGraphText, writtenBeforeTiltWarnings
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

  it("counts for nothing when it is broken, foreign or another graph's", () => {
    const good = recordOf(tilted());
    expect(isTilted(withRecord(good))).toBe(true);
    const { me: _me, ...three } = good.atoms;
    const broken: unknown[] = [null, 7, "flat", [], {}, { ...good, v: 2 }, { ...good, graph: 5 }, { ...good, seen: undefined }, { ...good, graph: "other" },
      { ...good, atoms: null }, { ...good, atoms: [] }, { ...good, atoms: three }, { ...good, atoms: { ...three, other: [84, 100] } },
      { ...good, atoms: { ...good.atoms, extra: [1, 2] } }, { ...good, atoms: { ...good.atoms, me: [84] } }, { ...good, atoms: { ...good.atoms, me: ["84", 100] } },
      { ...good, atoms: { ...good.atoms, me: [Number.NaN, 100] } }, { ...good, atoms: { ...good.atoms, me: [84, 1e9] } }];
    for (const record of broken) {
      const molecule = withRecord(record);
      expect(isTilted(molecule), JSON.stringify(record)).toBe(false);
      expect(moleculeBeforeTilt(molecule), JSON.stringify(record)).toBe(molecule);
    }
  });

  it("ends with an edit of the chemistry, not with one of the look or of a hydrogen bond", () => {
    const start = tilted();
    const edit = (change: Partial<MoleculeObject>) => isTilted({ ...start, ...change });
    const atoms = (change: Partial<MoleculeAtom>) => edit({ atoms: start.atoms.map((entry) => entry.id === "f" ? { ...entry, ...change } : entry) });
    const bonds = (change: Partial<MoleculeBond>, id = "b3") => edit({ bonds: start.bonds.map((entry) => entry.id === id ? { ...entry, ...change } : entry) });
    for (const kept of [atoms({ color: "#ff0000" } as Partial<MoleculeAtom>), bonds({ display: { bondStyle: "bold" } }, "b1"), edit({ style: { bondLengthPx: 30 } }),
      bonds({ fromAtomId: "f", toAtomId: "c" }, "b1"), edit({ bonds: [...start.bonds, bond("h", "f", "me", undefined, "hydrogen")] })]) expect(kept).toBe(true);
    for (const ended of [atoms({ element: "Br" }), atoms({ formalCharge: 1 }), atoms({ isotope: 18 }), atoms({ hydrogenCount: 1 }), bonds({ order: "double" }, "b1"),
      bonds({ display: { bondStyle: "hashed" } }), bonds({ display: { bondStyle: "wavy" } }), bonds({ fromAtomId: "me", toAtomId: "c" }), edit({ bonds: start.bonds.slice(1) }),
      edit({ atoms: [...start.atoms, atom("new", "C", 0, 0)], bonds: [...start.bonds, bond("b4", "me", "new")] })]) expect(ended).toBe(false);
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

  it("a part keeps its part of it", () => {
    const whole = tilted();
    const part = withFlatDrawingOfPart(whole, { ...whole, atoms: whole.atoms.slice(0, 3), bonds: whole.bonds.slice(0, 2) });
    expect(isTilted(part)).toBe(true);
    expect(Object.keys(recordOf(part).atoms)).toEqual(["c", "f", "cl"]);
    // An atom that was not there has no place in it.
    expect(isTilted(withFlatDrawingOfPart(whole, { ...whole, atoms: [...whole.atoms, atom("new", "C", 0, 0)] }))).toBe(false);
  });

  it("two joined molecules have both, on the new ids, until a chemical bond joins them", () => {
    const host = tilted(), absorbed = chiral("n");
    const atomIds = new Map(absorbed.atoms.map(({ id }) => [id, `${id}2`]));
    const newId = (id: string) => atomIds.get(id)!;
    const joined = { ...host, atoms: [...host.atoms, ...absorbed.atoms.map((entry) => ({ ...entry, id: newId(entry.id) }))],
      bonds: [...host.bonds, ...absorbed.bonds.map((entry) => ({ ...entry, id: `${entry.id}2`, fromAtomId: newId(entry.fromAtomId), toAtomId: newId(entry.toAtomId) }))] };
    const both = withJoinedFlatDrawings(host, absorbed, atomIds, joined);
    expect(isTilted(both)).toBe(true);
    expect(recordOf(both).atoms).toMatchObject({ f: [108, 86], f2: [108, 86] });
    expect(isTilted({ ...both, bonds: [...both.bonds, bond("h", "f", "f2", undefined, "hydrogen")] })).toBe(true);
    expect(isTilted({ ...both, bonds: [...both.bonds, bond("x", "me", "me2")] })).toBe(false);
    // Neither was tilted: there is nothing to keep.
    const plain = { ...joined, compatibility: undefined };
    expect(withJoinedFlatDrawings(chiral(), absorbed, atomIds, plain)).toBe(plain);
  });

  it("a commit keeps it over the charge a mark writes, notes the picture, and drops one that no longer belongs", () => {
    const start = tilted();
    const moved = { ...start, atoms: start.atoms.map((entry) => ({ ...entry, x: entry.x + 9 })) };
    const charged = { ...moved, atoms: moved.atoms.map((entry) => entry.id === "f" ? { ...entry, formalCharge: 1 } : entry) };
    const committed = only(withCommittedFlatDrawings(pageOf(moved), pageOf(charged)));
    expect(isTilted(committed)).toBe(true);
    expect(recordOf(committed).seen).not.toBe(recordOf(start).seen);
    const edited = only(withCommittedFlatDrawings(pageOf(charged), pageOf(charged)));
    expect(edited.compatibility!.unknown).toEqual({});
    // Nothing to do: the same document, so the commit is not a change.
    const settled = pageOf(start, chiral("n"));
    expect(withCommittedFlatDrawings(settled, settled)).toBe(settled);
  });

  it("names the molecules whose edit ended it, for the status line", () => {
    const before = pageOf(tilted(), tilted("n"));
    const pageId = before.pages[0]!.id;
    expect(endedFlatDrawings(before, pageOf(withoutFlatDrawing(tilted()), tilted("n")))).toEqual([{ pageId, objectId: "m" }]);
    expect(endedFlatDrawings(before, before)).toEqual([]);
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
    for (const changed of [moved, flipped, edited, withRecord({ foreign: true })]) {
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
