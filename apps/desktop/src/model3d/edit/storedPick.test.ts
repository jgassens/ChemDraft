// What a key or a click takes on a model that is not selected: the live model's own picks (`liveAtomAt`, `bondAt`) on the
// stored model's layout, atoms only for the label tools; the light in the live look, and for the Eraser exactly what its
// click takes (`erasePlan`), nothing on a hydrogen or where the plan refuses.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { layoutStoredModel3d, shownStoredModel3d } from "@chemdraft/layout-engine";
import { storedModel3dMolecule } from "@chemdraft/layout-engine/testing";
import { describe, expect, it } from "vitest";
import { erasePlan } from "./erase";
import { samePick, storedPickAt, storedPickModel } from "./storedPick";

const paper = { color: "#ffffff", dark: false };
const ZOOM = 2;
const PX = 1 / ZOOM;
/** Alanine's stored model, without its hydrogens drawn unless asked, so that a ball is never covered by one of them. */
const alanine = (id: string, hydrogens = false) => storedModel3dMolecule("alanine", { id, x: 300, ...(hydrogens ? {} : { settings: { hydrogens: "none" as const } }) });
const layoutOf = (molecule: MoleculeObject) => layoutStoredModel3d(molecule, shownStoredModel3d(molecule)!, paper)!;
const drawn = (molecule: MoleculeObject, index: number) => layoutOf(molecule).atoms.find(atom => atom.id === String(index))!;
const prepared = (molecule: MoleculeObject) => storedPickModel(molecule, paper)!;
const rings = (picture: { edit?: unknown } | undefined) => (picture?.edit as { erase?: { rings: { x: number; y: number }[]; bonds: unknown[] } } | undefined)?.erase;

describe("picking on a model that is not selected", () => {
  it("prepares a model that a session can open, and none that is not current", () => {
    const molecule = alanine("one");
    expect(prepared(molecule)).toMatchObject({ molecule });
    expect(storedPickModel({ ...molecule, atoms: molecule.atoms.slice(1) }, paper)).toBeUndefined();
  });

  it("names the atom under the pointer as the live model does, and the bond by its middle part", () => {
    const molecule = alanine("one");
    const model = prepared(molecule);
    const [a, b] = [drawn(molecule, 0), drawn(molecule, 1)];
    const atom = storedPickAt(model, { x: a.x, y: a.y }, ZOOM, "bond")!;
    expect(atom).toMatchObject({ id: "one", atomId: molecule.atoms[0]!.id });
    expect(atom.picture.lit).toEqual({ x: a.x, y: a.y, radius: a.radius + 3 * PX, held: false });
    expect(storedPickAt(model, { x: a.x + 400, y: a.y }, ZOOM, "bond")).toBeUndefined();
    const bond = molecule.bonds.find(each => [each.fromAtomId, each.toAtomId].every(end => [molecule.atoms[0]!.id, molecule.atoms[1]!.id].includes(end)))!;
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const picked = storedPickAt(model, middle, ZOOM, "keys")!;
    expect(picked).toMatchObject({ id: "one", bondId: bond.id });
    const [from, to] = bond.fromAtomId === molecule.atoms[0]!.id ? [a, b] : [b, a];
    expect(picked.picture.edit).toEqual({ rings: [], bond: { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, lit: true } });
    // The label tools take atoms only.
    expect(storedPickAt(model, middle, ZOOM, "label")?.bondId).toBeUndefined();
  });

  it("lights exactly what the Eraser's click takes: a bond's end atom that goes with it, and the bond", () => {
    const molecule = alanine("one");
    const model = prepared(molecule);
    const degree = (id: string) => molecule.bonds.filter(bond => bond.fromAtomId === id || bond.toAtomId === id).length;
    const bond = molecule.bonds.find(each => degree(each.fromAtomId) === 1 || degree(each.toAtomId) === 1)!;
    const leaf = degree(bond.fromAtomId) === 1 ? bond.fromAtomId : bond.toAtomId;
    const other = leaf === bond.fromAtomId ? bond.toAtomId : bond.fromAtomId;
    const [ball, far] = [leaf, other].map(id => drawn(molecule, molecule.atoms.findIndex(atom => atom.id === id)));
    const middle = { x: (ball!.x + far!.x) / 2, y: (ball!.y + far!.y) / 2 };
    const pick = storedPickAt(model, middle, ZOOM, "erase")!;
    expect(pick).toMatchObject({ id: "one", bondId: bond.id });
    const plan = erasePlan(molecule, model.shape, { bondId: bond.id, litAtomId: leaf });
    if (plan.status !== "erases") throw new Error("the fixture's leaf bond should erase");
    // One ring for each atom the plan takes, and the line of each bond: what the click takes, no less.
    expect(rings(pick.picture)!.rings).toHaveLength(plan.atoms.length);
    expect(rings(pick.picture)!.bonds).toHaveLength(plan.bonds.length);
    expect(rings(pick.picture)!.rings[0]).toMatchObject({ x: ball!.x, y: ball!.y });
    // An atom: its ring, a little larger than the model's own.
    const atom = storedPickAt(model, { x: ball!.x, y: ball!.y }, ZOOM, "erase")!;
    expect(rings(atom.picture)!.rings[0]).toEqual({ x: ball!.x, y: ball!.y, radius: ball!.radius + 3 * PX });
  });

  it("lights nothing for the Eraser on a hydrogen the model adds, and gives no target there", () => {
    const molecule = alanine("one", true);
    const model = prepared(molecule);
    const index = model.record.atoms.findIndex(atom => atom.id === undefined);
    const ball = drawn(molecule, index);
    expect(ball).toBeDefined();
    // Other tools light the hydrogen, named by its atom and told from it.
    expect(storedPickAt(model, { x: ball.x, y: ball.y }, ZOOM, "keys")).toMatchObject({ hydrogen: true });
    expect(storedPickAt(model, { x: ball.x, y: ball.y }, ZOOM, "erase")).toBeUndefined();
  });

  it("lights nothing where the plan refuses", () => {
    const molecule = alanine("one");
    const model = prepared(molecule);
    const ball = drawn(molecule, 0);
    // A molecule the flat drawing's delete can't take the atom of leaves nothing to light.
    const refused = { ...model, molecule: { ...molecule, atoms: molecule.atoms.map((atom, i) => i === 0 ? { ...atom, labelLiteral: true } : atom) } };
    expect(storedPickAt(refused, { x: ball.x, y: ball.y }, ZOOM, "erase")).toBeUndefined();
  });

  it("tells the same pick from another by its part and its light", () => {
    const molecule = alanine("one");
    const model = prepared(molecule);
    const a = drawn(molecule, 0);
    const pick = storedPickAt(model, { x: a.x, y: a.y }, ZOOM, "keys")!;
    expect(samePick(pick, storedPickAt(model, { x: a.x, y: a.y }, ZOOM, "keys"))).toBe(true);
    expect(samePick(pick, storedPickAt(model, { x: a.x, y: a.y }, ZOOM * 2, "keys"))).toBe(false);
    expect(samePick(pick, { ...pick, atomId: "other" })).toBe(false);
    expect(samePick(pick, undefined)).toBe(false);
  });
});
