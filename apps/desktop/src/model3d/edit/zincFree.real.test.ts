// An erase is never refused for what stands around a zinc, and the Bond tool's drop of a zinc and an atom with no hydrogen to
// give makes the dative bond, on the real engine module, on made-up complexes. The zinc is read back here (`readZinc`), not by
// the code under test. Lengths hold for an engine with and without zinc's measured ones.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { zincDativeBonds } from "../zinc";
import { closeRing, givingHydrogens, ringPartnerRefusal } from "./closeRing";
import type { EditShape, EditTools } from "./editEngine";
import { realTools } from "./editTestKit";
import { bondRefusal } from "./editWords";
import { erase } from "./erase";
import { growCarbon } from "./growCarbon";
import { piecesOf } from "./pieces";
import { dativeDrop } from "./zincEdit";
import { bentAbout, readZinc, zincAndEthanol, zincBridged, zincEther, zincModel } from "./zincEditKit";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 120_000 };
const SLOW = 30_000;
type Model = { molecule: MoleculeObject; shape: EditShape };
let tools: EditTools;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools } = await realTools());
}, 60_000);
afterAll(() => resetRdkitForTesting());

const indexOf = (molecule: MoleculeObject, id: string) => molecule.atoms.findIndex(atom => atom.id === id);
/** The atoms bonded to a zinc by any bond, by index. */
const donors = (molecule: MoleculeObject) => molecule.atoms.flatMap((atom, i) => atom.element !== "Zn" && molecule.bonds.some(({ fromAtomId, toAtomId }) =>
  (fromAtomId === atom.id && molecule.atoms[indexOf(molecule, toAtomId)]!.element === "Zn") ||
  (toAtomId === atom.id && molecule.atoms[indexOf(molecule, fromAtomId)]!.element === "Zn")) ? [i] : []);

/** Erased with the settle on: never refused, and every zinc with the partners it had left and no atom beside it. */
async function erased(now: Model, index: number): Promise<Model & { note: unknown }> {
  const { molecule } = now;
  const name = `${molecule.atoms[index]!.element}${index + 1}`;
  const result = await erase({ ...now, target: { atomId: molecule.atoms[index]!.id }, tools, settle: true, timeLimitMs: SLOW });
  if (result.status !== "erased") throw new Error(`${name}: ${result.reason}`);
  const after = { molecule: result.molecule, shape: result.settled! };
  expect(after.molecule.atoms, name).toHaveLength(molecule.atoms.length - 1);
  // No charge changes: every atom that stays has the charge it had.
  expect(after.molecule.atoms.map(atom => atom.formalCharge), name).toEqual(molecule.atoms.filter((_, i) => i !== index).map(atom => atom.formalCharge));
  const was = readZinc(molecule, now.shape), is = readZinc(after.molecule, after.shape);
  expect(is.map(({ partners }) => partners.length), name).toEqual(was.map(({ partners }) => partners.length - (partners.includes(index) ? 1 : 0)));
  // Nothing beside a zinc: no new hydrogen nearer than the bond's own reach (2 Angstrom), no atom that is not a partner.
  for (const zinc of is) expect(zinc.closest, `${name}: Zn${zinc.zinc + 1}`).toBeGreaterThanOrEqual(2);
  return { ...after, note: result.note };
}

describe("an erase beside a zinc", () => {
  it("takes every donor of the bridged complex, the new hydrogen no longer at the zinc, and the result is edited again", LIMIT, async () => {
    const model = await zincModel(tools, zincBridged());
    const { molecule } = model;
    expect(molecule.atoms).toHaveLength(41);
    const list = donors(molecule);
    // The phenolate O, then each arm's amine N and two pyridine Ns.
    expect(list.map(i => molecule.atoms[i]!.element)).toEqual(["O", "N", "N", "N", "N", "N", "N"]);
    for (const index of list) {
      const done = await erased(model, index);
      expect(done.note, `${molecule.atoms[index]!.element}${index + 1}`).toBeUndefined();
    }
    // The shape that is kept opens again: a growth on the atom that got the hydrogen (the left arm's CH2, C10, beside the
    // amine N11 that went), then a second erase, of the other arm's amine.
    const first = await erased(model, 10);
    const grown = await growCarbon({ ...first, atomId: molecule.atoms[9]!.id, tools, settle: true, timeLimitMs: SLOW });
    if (grown.status !== "grown") throw new Error(`growth: ${grown.reason}`);
    const next = { molecule: grown.molecule, shape: grown.settled! };
    await erased(next, indexOf(next.molecule, molecule.atoms[26]!.id));
  });

  it("takes the O when it is neutral and on one zinc by an ordinary bond, and a carbon in its place", LIMIT, async () => {
    for (const stands of ["open", "carbon"] as const) {
      const model = await zincModel(tools, zincBridged(stands));
      const done = await erased(model, 6);
      expect(done.note, stands).toBeUndefined();
    }
  });

  it("takes the O of an ether on a zinc, which cuts the molecule in three, each piece judged by the ones settled so far, and turns a hydrogen the settle left at the zinc", LIMIT, async () => {
    // The ether as it opens, then its two methyls bent down toward the zinc (60 degrees at the O), so that the new hydrogen of each
    // stands nearer than 2 Angstrom to it in the first shape, which no shape of the engine's own settle is asked to keep.
    let model = await zincModel(tools, zincEther());
    const zinc = model.molecule.atoms.findIndex(atom => atom.element === "Zn");
    for (const carbon of [1, 2]) model = bentAbout(model, 0, carbon, zinc, 60);
    const result = await erase({ ...model, target: { atomId: model.molecule.atoms[0]!.id }, tools, settle: true, timeLimitMs: SLOW });
    if (result.status !== "erased") throw new Error(result.reason);
    expect(piecesOf(result.molecule)).toHaveLength(3);
    const [first, settled] = [result.shape, result.settled!];
    // The first shape has a hydrogen at the zinc: it was refused before.
    expect(readZinc(result.molecule, first)[0]!.closest).toBeLessThan(2);
    // The first piece (the methane of C2) settled, though the second piece's hydrogen still stood at the zinc while it did.
    const moved = first.hydrogenParents.flatMap((parent, h) => parent === 0 ? [h] : []).some(h => [0, 1, 2].some(axis => first.hydrogens[3 * h + axis] !== settled.hydrogens[3 * h + axis]));
    expect(moved).toBe(true);
    // Where no frame of a piece came out right, its first shape is kept with its note, and nothing is left beside the zinc.
    const [after] = readZinc(result.molecule, settled);
    expect(result.note).toBeDefined();
    expect(after!.partners).toHaveLength(2);
    expect(after!.closest).toBeGreaterThanOrEqual(2);
    // The shape that is kept takes the next edit: a growth on the carbon that got that hydrogen.
    const next = await growCarbon({ molecule: result.molecule, shape: settled, atomId: result.molecule.atoms[1]!.id, tools, settle: true, timeLimitMs: SLOW });
    expect(next.status).toBe("grown");
  });
});

describe("the Bond tool's drop of a zinc and an atom with no hydrogen to give", () => {
  it("makes a dative bond with the second zinc, whichever of the two is held, and leaves the other zinc's bond as it was", LIMIT, async () => {
    const model = await zincModel(tools, zincBridged("open"));
    const { molecule, shape } = model;
    const oxygen = molecule.atoms[6]!;
    const [left, right] = molecule.atoms.filter(atom => atom.element === "Zn");
    const ordinary = molecule.bonds.find(({ fromAtomId, toAtomId }) => [fromAtomId, toAtomId].sort().join() === [oxygen.id, left!.id].sort().join())!;
    expect(zincDativeBonds(molecule).some(({ donorAtomId }) => donorAtomId === oxygen.id)).toBe(false);
    for (const [from, to] of [[right!, oxygen], [oxygen, right!]] as const) {
      const [a, b] = [indexOf(molecule, from.id), indexOf(molecule, to.id)];
      // The Bond tool's own questions: the flag is not set, and the atom has no hydrogen to give.
      expect(ringPartnerRefusal(molecule, shape, from.id, to.id)).toBeUndefined();
      expect(dativeDrop(molecule, from.id, to.id)).toBe(true);
      const hydrogens = givingHydrogens(molecule, shape, a, b);
      expect(hydrogens).toEqual([]);
      const result = await closeRing({ molecule, shape, fromAtomId: from.id, toAtomId: to.id, hydrogens, tools, timeLimitMs: SLOW });
      if (result.status === "refused") throw new Error(result.reason);
      expect(result.declared.addedDative).toBe(true);
      expect(result.declared.addedBonds).toEqual([[oxygen.id, right!.id]]);
      expect(result.gone).toEqual([]);
      expect(result.molecule.bonds).toHaveLength(molecule.bonds.length + 1);
      expect(zincDativeBonds(result.molecule)).toEqual([...zincDativeBonds(molecule), { donorAtomId: oxygen.id, zincAtomId: right!.id }]);
      // The bond to the other zinc is untouched, and no charge changed.
      expect(result.molecule.bonds.find(bond => bond.id === ordinary.id)).toEqual(ordinary);
      expect(result.molecule.atoms.map(atom => atom.formalCharge)).toEqual(molecule.atoms.map(atom => atom.formalCharge));
      const [, after] = readZinc(result.molecule, result.shape);
      expect(after!.partners).toContain(indexOf(result.molecule, oxygen.id));
    }
  });

  it("says, for an atom that has neither, that it has nothing to give, as the Dative Bond tool refuses it as well", LIMIT, async () => {
    const model = await zincModel(tools, zincBridged("open"));
    const { molecule, shape } = model;
    // The zinc the O is free of, an amine N (N11) that holds the other zinc already, and a full ring carbon (C1).
    const right = molecule.atoms.filter(atom => atom.element === "Zn")[1]!;
    const [held, carbon] = [molecule.atoms[10]!, molecule.atoms[0]!];
    expect(dativeDrop(molecule, held.id, right.id)).toBe(false);
    for (const [atom, words] of [[held, "has no lone pair left for the zinc"], [carbon, "has no hydrogen or lone pair to give to the zinc"]] as const) {
      const name = `${atom.element}${indexOf(molecule, atom.id) + 1}`;
      const reason = ringPartnerRefusal(molecule, shape, right.id, atom.id);
      expect(reason).toBe(`${name} ${words}`);
      expect(bondRefusal(reason!)).toBe(`${name} ${words}.`);
      // The Dative Bond tool refuses it as well.
      expect(ringPartnerRefusal(molecule, shape, right.id, atom.id, true)).toBeDefined();
    }
  });

  it("still takes an alcohol's hydrogen for the ordinary bond to the zinc", LIMIT, async () => {
    const model = await zincModel(tools, zincAndEthanol());
    const { molecule, shape } = model;
    const [oxygen, zinc] = [molecule.atoms[2]!, molecule.atoms[3]!];
    expect(dativeDrop(molecule, oxygen.id, zinc.id)).toBe(false);
    expect(ringPartnerRefusal(molecule, shape, oxygen.id, zinc.id)).toBeUndefined();
    const hydrogens = givingHydrogens(molecule, shape, 2, 3);
    expect(hydrogens).toHaveLength(1);
    const result = await closeRing({ molecule, shape, fromAtomId: oxygen.id, toAtomId: zinc.id, hydrogens, tools, timeLimitMs: SLOW });
    if (result.status === "refused") throw new Error(result.reason);
    expect(result.declared.addedDative).toBeUndefined();
    expect(result.gone).toEqual(hydrogens);
    expect(zincDativeBonds(result.molecule).map(({ donorAtomId }) => donorAtomId)).not.toContain(oxygen.id);
    expect(result.molecule.bonds).toHaveLength(molecule.bonds.length + 1);
  });
});
