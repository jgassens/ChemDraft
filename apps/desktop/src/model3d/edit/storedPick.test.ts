// What a key or a click takes on a model that is not selected: the live model's own picks (`liveAtomAt`, `bondAt`) on the
// stored model's layout, the front-most model only, atoms only for the label tools; and the light, in the live look.
import { layoutStoredModel3d, shownStoredModel3d } from "@chemdraft/layout-engine";
import { storedModel3dMolecule } from "@chemdraft/layout-engine/testing";
import { describe, expect, it } from "vitest";
import { samePick, storedPickAt, storedPickModels, storedPickPicture } from "./storedPick";

const paper = { color: "#ffffff", dark: false };
const PX = 2;
/** Alanine's stored model without hydrogens, so that a ball is never covered by one of them. */
const alanine = (id: string, x = 300) => storedModel3dMolecule("alanine", { id, x, settings: { hydrogens: "none" } });
const drawn = (molecule: ReturnType<typeof alanine>, index: number) =>
  layoutStoredModel3d(molecule, shownStoredModel3d(molecule)!, paper)!.atoms.find(atom => atom.id === String(index))!;

describe("picking on a model that is not selected", () => {
  it("names the atom under the pointer as the live model does, and the bond by its middle part", () => {
    const molecule = alanine("one");
    const models = storedPickModels([molecule], paper, () => true);
    const [a, b] = [drawn(molecule, 0), drawn(molecule, 1)];
    const atom = storedPickAt(models, [molecule], { x: a.x, y: a.y }, PX, "bond")!;
    expect(atom).toMatchObject({ id: "one", atomId: molecule.atoms[0]!.id });
    expect(atom.ring).toEqual({ x: a.x, y: a.y, radius: a.radius });
    expect(storedPickAt(models, [molecule], { x: a.x + 400, y: a.y }, PX, "bond")).toBeUndefined();
    const bond = molecule.bonds.find(each => [each.fromAtomId, each.toAtomId].every(end => [molecule.atoms[0]!.id, molecule.atoms[1]!.id].includes(end)))!;
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    expect(storedPickAt(models, [molecule], middle, PX, "bond")).toMatchObject({ id: "one", bondId: bond.id });
    // The label tools take atoms only.
    expect(storedPickAt(models, [molecule], middle, PX, "label")?.bondId).toBeUndefined();
  });

  it("goes to the front-most model only, and never to one that is not editable or to a model behind it", () => {
    const [back, front] = [alanine("back"), alanine("front")];
    const at = { x: drawn(front, 0).x, y: drawn(front, 0).y };
    const both = storedPickModels([back, front], paper, () => true);
    expect(storedPickAt(both, [back, front], at, PX, "keys")?.id).toBe("front");
    // The front one is not editable: the model behind is not reached through it.
    const onlyBack = storedPickModels([back, front], paper, id => id === "back");
    expect([...onlyBack.keys()]).toEqual(["back"]);
    expect(storedPickAt(onlyBack, [back, front], at, PX, "keys")).toBeUndefined();
  });

  it("lights an atom with the live model's ring and a bond with its line, in red for the Eraser, and nothing on a hydrogen", () => {
    const ring = { x: 10, y: 20, radius: 4 };
    const line = { from: { x: 0, y: 0 }, to: { x: 10, y: 0 } };
    expect(storedPickPicture({ id: "m", atomId: "a", ring }, "bond", 0.5)!.lit).toEqual({ x: 10, y: 20, radius: 5.5, held: false });
    expect(storedPickPicture({ id: "m", bondId: "b", line }, "keys", 0.5)!.edit).toEqual({ rings: [], bond: { ...line, lit: true } });
    expect(storedPickPicture({ id: "m", atomId: "a", ring }, "erase", 0.5)!.edit).toEqual({ erase: { rings: [{ x: 10, y: 20, radius: 5.5 }], bonds: [] } });
    expect(storedPickPicture({ id: "m", bondId: "b", line }, "erase", 0.5)!.edit).toEqual({ erase: { rings: [], bonds: [line] } });
    expect(storedPickPicture({ id: "m", atomId: "a", hydrogen: true, ring }, "erase", 0.5)).toBeUndefined();
    expect(samePick({ id: "m", atomId: "a", ring }, { id: "m", atomId: "a", ring: { ...ring } })).toBe(true);
    expect(samePick({ id: "m", atomId: "a", ring }, { id: "m", atomId: "b", ring })).toBe(false);
  });
});
