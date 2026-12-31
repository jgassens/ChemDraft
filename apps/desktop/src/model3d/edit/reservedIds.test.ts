// An id that the document's kept fields (a newer version's, held beside the molecule) still name is never given again by
// a 3D edit: not to a new carbon or another element, a ring closure, a joined piece, nor a join of two models, whichever
// molecule the field is kept for. Without `reserved` (or a document) the ids are those of before. The fake engine.
import {
  model3dDrawingCenter, reservedPartIdsInDocument, withModel3d, type ChemDraftDocument, type DocumentObject, type MoleculeObject
} from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { createPhase4Document } from "../../documentWorkflow";
import { buildModel3dRecordFromSession } from "../record";
import { model3dDrawingView } from "../view";
import { changeElement } from "./changeElement";
import { closeRing, nearestHydrogens } from "./closeRing";
import { coneShape, drawn, fakeTools } from "./editTestKit";
import { growCarbon } from "./growCarbon";
import { joinModels, modelPair, otherModels, type ModelSide } from "./joinModels";

const paper = { color: "#ffffff", dark: false };
type NativeExtension = NonNullable<ChemDraftDocument["compatibility"]["nativeExtensions"]>[number];
const pageWith = (objects: DocumentObject[]) => ({ ...createPhase4Document().pages[0]!, objects });

/** The document with `objects`, its kept fields naming `kept[id]` (text) for each molecule `id`: ids of parts that are gone. */
function documentKeeping(objects: DocumentObject[], kept: Record<string, string>): ChemDraftDocument {
  const document = { ...createPhase4Document(), pages: [pageWith(objects)] };
  const page = document.pages[0]!;
  const nativeExtensions: NativeExtension[] = Object.entries(kept).map(([objectId, text]) => ({
    path: ["pages", { id: page.id }, "objects", { id: objectId }, "futureNote"], kind: "field", originalValue: text
  }));
  return { ...document, compatibility: { ...document.compatibility, nativeExtensions } };
}

/** What the page hands an edit: the ids `molecule`'s own document still names. */
const reservedIn = (document: ChemDraftDocument, molecule: MoleculeObject) => reservedPartIdsInDocument(document, molecule);

/** Three carbons in a row: the next atom is atom_004, the next bond bond_003. */
const propane = () => drawn([["C", 0, 0], ["C", 17, -10], ["C", 34, 0]], [[1, 2], [2, 3]]);
const propaneCoords = [0, 0, 0, 1.3, 0.75, 0, 2.6, 0, 0];
const NAMES = "an atom atom_004 and a bond bond_003 that are gone";

describe("a new carbon or another element", () => {
  it.each([undefined, "F"])("skips what the kept fields name (%s), and without `reserved` takes the ids of before", async element => {
    const molecule = propane();
    const shape = await coneShape(molecule, propaneCoords);
    const reserved = reservedIn(documentKeeping([molecule], { [molecule.id]: NAMES }), molecule);
    expect(reserved.atoms.has("atom_004")).toBe(true);
    const grow = async (extra: { reserved?: typeof reserved }) => {
      const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[0]!.id, ...(element ? { element } : {}), tools: fakeTools().tools, timeLimitMs: 2000, ...extra });
      if (result.status !== "grown") throw new Error(result.reason);
      return result;
    };
    const [before, after] = [await grow({}), await grow({ reserved })];
    expect(before.newAtomId).toBe("atom_004");
    expect(before.molecule.bonds.at(-1)!.id).toBe("bond_003");
    expect(after.newAtomId).toBe("atom_005");
    expect(after.molecule.atoms.at(-1)).toMatchObject({ id: "atom_005", element: element ?? "C" });
    expect(after.molecule.bonds.at(-1)).toMatchObject({ id: "bond_004", toAtomId: "atom_005" });
    expect(after.declared.addedCarbons).toEqual(["atom_005"]);
  });

  it("is told by a field kept for the molecule's own page and object only; one kept for another object does not count", async () => {
    const molecule = propane();
    const other = { ...propane(), id: "elsewhere" };
    const document = documentKeeping([molecule, other], { elsewhere: NAMES });
    expect(reservedIn(document, molecule).atoms.has("atom_004")).toBe(false);
  });

  it("an element change makes no atom or bond: it takes `reserved` and keeps every id", async () => {
    const molecule = propane();
    const shape = await coneShape(molecule, propaneCoords);
    const reserved = reservedIn(documentKeeping([molecule], { [molecule.id]: NAMES }), molecule);
    const result = await changeElement({ molecule, shape, atomId: molecule.atoms[2]!.id, element: "O", tools: fakeTools().tools, timeLimitMs: 2000, reserved });
    if (result.status !== "changed") throw new Error(result.status === "refused" ? result.reason : "not changed");
    expect(result.molecule.atoms.map(atom => atom.id)).toEqual(molecule.atoms.map(atom => atom.id));
    expect(result.molecule.bonds.map(bond => bond.id)).toEqual(molecule.bonds.map(bond => bond.id));
  });
});

describe("a ring closure", () => {
  it("skips the bond id the kept fields name", async () => {
    const molecule = drawn([["C", 0, 0], ["C", 17, -10], ["C", 34, 0], ["C", 51, -10]], [[1, 2], [2, 3], [3, 4]]);
    const shape = await coneShape(molecule, [0, 0, 0, 1.5, 0, 0, 1.5, 1.5, 0, 0, 1.5, 0]);
    const reserved = reservedIn(documentKeeping([molecule], { [molecule.id]: "a bond bond_004 that is gone" }), molecule);
    const close = async (extra: { reserved?: typeof reserved }) => {
      const result = await closeRing({
        molecule, shape, fromAtomId: molecule.atoms[0]!.id, toAtomId: molecule.atoms[3]!.id, hydrogens: nearestHydrogens(shape, 0, 3)!, tools: fakeTools().tools, timeLimitMs: 5000, ...extra
      });
      if (result.status !== "closed") throw new Error(result.status === "refused" ? result.reason : "joined");
      return result.molecule.bonds.at(-1)!.id;
    };
    expect(await close({})).toBe("bond_004");
    expect(await close({ reserved })).toBe("bond_005");
  });
});

describe("a join of two pieces", () => {
  it("skips the bond id the kept fields name", async () => {
    const molecule = drawn([["C", 0, 0], ["C", 30, 0], ["C", 200, 0], ["C", 230, 0]], [[1, 2], [3, 4]]);
    const shape = await coneShape(molecule, [0, 0, 0, 1.5, 0, 0, 8, 0, 0, 9.5, 0, 0]);
    const reserved = reservedIn(documentKeeping([molecule], { [molecule.id]: "a bond bond_003 that is gone" }), molecule);
    const join = async (extra: { reserved?: typeof reserved }) => {
      const result = await closeRing({
        molecule, shape, fromAtomId: molecule.atoms[1]!.id, toAtomId: molecule.atoms[2]!.id, hydrogens: nearestHydrogens(shape, 1, 2)!, tools: fakeTools().tools, timeLimitMs: 5000, ...extra
      });
      if (result.status !== "joined") throw new Error(result.status === "refused" ? result.reason : "closed a ring");
      return result.molecule.bonds.at(-1)!.id;
    };
    expect(await join({})).toBe("bond_003");
    expect(await join({ reserved })).toBe("bond_004");
  });
});

describe("a join of two models", () => {
  const turnAbout = (axis: [number, number, number], degrees: number) => {
    const n = Math.hypot(...axis), s = Math.sin(degrees * Math.PI / 360);
    return { w: Math.cos(degrees * Math.PI / 360), x: axis[0] / n * s, y: axis[1] / n * s, z: axis[2] / n * s };
  };
  async function side(molecule: MoleculeObject, place: ModelSide["place"]): Promise<ModelSide> {
    const middle = model3dDrawingCenter(molecule);
    const coords = molecule.atoms.flatMap((atom, i) => [(atom.x - middle.x) / 20, (middle.y - atom.y) / 20, i % 2 ? 0.35 : -0.35]);
    return { molecule, shape: await coneShape(molecule, coords), place };
  }
  /** The held model and the other stored on the page, as a drag finds them; `kept`: what each one's kept fields name. */
  async function models(kept: { held?: string; other?: string }) {
    const [drawing, drawingOther] = [propane(), propane()];
    const held = await side({ ...drawing, id: "held" }, { rotation: turnAbout([1, 1, 0], 50), unitsPerAngstrom: 20, offset: { x: 12, y: -7 } });
    const before = await side({ ...drawingOther, id: "other", x: drawingOther.x + 260, atoms: drawingOther.atoms.map(atom => ({ ...atom, x: atom.x + 260 })) },
      { rotation: turnAbout([0, 1, 1], -70), unitsPerAngstrom: 50, offset: { x: -20, y: 9 } });
    const record = buildModel3dRecordFromSession({
      molecule: before.molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: before.shape, view: model3dDrawingView(before.place)
    });
    const stored = withModel3d(before.molecule, record);
    const document = documentKeeping([held.molecule, stored], { ...(kept.held ? { held: kept.held } : {}), ...(kept.other ? { other: kept.other } : {}) });
    const other = otherModels(document.pages[0]!, "held", paper)[0]!;
    if (other.refused) throw new Error(other.refused);
    return { held, other, document };
  }
  const join = async (kept: { held?: string; other?: string }, withDocument = true) => {
    const { held, other, document } = await models(kept);
    const result = await joinModels({
      held, other, fromAtomId: held.molecule.atoms[2]!.id, toAtomId: other.molecule.atoms[0]!.id, tools: fakeTools().tools, timeLimitMs: 2000,
      ...(withDocument ? { document } : {})
    });
    if (result.status !== "joined") throw new Error(result.reason);
    return { result, pair: modelPair(held, other, withDocument ? document : undefined) };
  };
  const ids = (molecule: MoleculeObject) => [...molecule.atoms.map(atom => atom.id), ...molecule.bonds.map(bond => bond.id)];

  it("without a document, numbers the other's atoms and bonds, and the new bond, as before", async () => {
    const { result } = await join({ held: NAMES }, false);
    expect(result.molecule.atoms.map(atom => atom.id)).toEqual(["atom_001", "atom_002", "atom_003", "atom_004", "atom_005", "atom_006"]);
    expect(result.molecule.bonds.map(bond => bond.id)).toEqual(["bond_001", "bond_002", "bond_003", "bond_004", "bond_005"]);
  });

  it.each([["the held molecule's", { held: NAMES }], ["the other molecule's", { other: NAMES }]] as const)(
    "skips the ids a field kept for %s names, in the pair and in the joined molecule", async (_, kept) => {
      const { result, pair } = await join(kept);
      if ("status" in pair) throw new Error(pair.reason);
      for (const molecule of [pair.molecule, result.molecule]) {
        expect(molecule.atoms.map(atom => atom.id)).not.toContain("atom_004");
        expect(molecule.bonds.map(bond => bond.id)).not.toContain("bond_003");
        expect(new Set(ids(molecule)).size).toBe(molecule.atoms.length + molecule.bonds.length);
      }
      expect(result.molecule.atoms.map(atom => atom.id)).toEqual(["atom_001", "atom_002", "atom_003", "atom_005", "atom_006", "atom_007"]);
      expect([...pair.atomIdMap.values()]).toEqual(["atom_005", "atom_006", "atom_007"]);
    });

  it("gives the joining bond an id the fields kept for the other molecule do not name", async () => {
    // Without the names the bond is bond_005 (three bonds, then the new one by count); named for the other molecule, it is not.
    const [plain, named] = [await join({}), await join({ other: "a bond bond_005 that is gone" })];
    expect(plain.result.molecule.bonds.at(-1)!.id).toBe("bond_005");
    expect(named.result.molecule.bonds.at(-1)!.id).toBe("bond_006");
    expect(named.result.molecule.bonds.at(-1)).toMatchObject({ fromAtomId: "atom_003" });
  });
});
