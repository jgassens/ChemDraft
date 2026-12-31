// Erasing beside stated centers: each neighbor, the wedge on the erased bond, on another, and with two marks.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serializeEngine3dMolfile } from "../../engine3dSidecar";
import { declaredChange } from "./declaredChange";
import { drawingStereo } from "./drawingStereo";
import type { EditShape, EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { erase } from "./erase";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));
const LIMIT = { timeout: 120_000 };
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => resetRdkitForTesting());

type Model = { molecule: MoleculeObject; shape: EditShape };
const canonical = (text: string) => { const mol = rdkit.get_mol(text)!; try { return mol.get_smiles!(); } finally { mol.delete(); } };
const smiles = (molecule: MoleculeObject) => canonical(serializeEngine3dMolfile(molecule, []));
const marked = (style?: string) => style === "wedge" || style === "hashed";

/** Move the drawing's marks without changing the compound or its agreement with this model. */
function marks(now: Model, target: string, variant: "erased" | "another" | "two"): Model {
  const center = now.molecule.bonds.find(bond => bond.id === target)!.fromAtomId;
  const other = now.molecule.bonds.find(bond => bond.id !== target && bond.fromAtomId === center)!.id;
  const wanted = variant === "erased" ? [target] : variant === "another" ? [other] : [target, other];
  const plain = now.molecule.bonds.map(({ display, ...bond }) => {
    const { bondStyle: _style, ...rest } = display ?? {};
    return { ...bond, ...(Object.keys(rest).length ? { display: rest } : {}) };
  });
  for (const first of ["wedge", "hashed"] as const) for (const second of ["wedge", "hashed"] as const) {
    const molecule = {
      ...now.molecule,
      bonds: plain.map(bond => wanted.includes(bond.id) ? { ...bond, display: { ...bond.display, bondStyle: bond.id === target ? first : second } } : bond)
    };
    if (smiles(molecule) === smiles(now.molecule) && drawingStereo(rdkit, molecule).check(now.shape.drawn) === undefined) return { molecule, shape: now.shape };
  }
  throw new Error(`no ${variant} mark arrangement keeps the starting center`);
}

describe("erase beside a stated center", () => {
  const cases = [
    { text: "[C@H](F)(Cl)Br", neighbors: ["F", "Cl", "Br"], expected: { F: "C(Cl)Br", Cl: "C(F)Br", Br: "C(F)Cl" } },
    { text: "[C@](C)(F)(Cl)Br", neighbors: ["C", "F", "Cl", "Br"], expected: { C: "[C@H](F)(Cl)Br", F: "[C@@H](C)(Cl)Br", Cl: "[C@H](C)(F)Br", Br: "[C@@H](C)(F)Cl" } }
  ];
  for (const { text, neighbors, expected } of cases) for (const element of neighbors) for (const variant of ["erased", "another", "two"] as const) {
    it(`${text}, erase ${element}, mark ${variant}`, LIMIT, async () => {
      const opening = await workshopModel(tools, rdkit, text);
      const bond = opening.molecule.bonds.find(({ fromAtomId, toAtomId }) =>
        (fromAtomId === opening.molecule.atoms[0]!.id && opening.molecule.atoms.find(atom => atom.id === toAtomId)?.element === element) ||
        (toAtomId === opening.molecule.atoms[0]!.id && opening.molecule.atoms.find(atom => atom.id === fromAtomId)?.element === element))!;
      const now = marks(opening, bond.id, variant);
      const result = await erase({ ...now, target: { bondId: bond.id, litAtomId: element === "C" && text.startsWith("[C@H]") ? undefined : bond.fromAtomId === opening.molecule.atoms[0]!.id ? bond.toAtomId : bond.fromAtomId }, tools, settle: true, timeLimitMs: 15_000 });
      if (result.status !== "erased") throw new Error(result.reason);
      expect(smiles(result.molecule)).toBe(canonical(expected[element as keyof typeof expected]!));
      expect(declaredChange(now.molecule, result.molecule, result.declared)).toBeUndefined();
      expect(drawingStereo(rdkit, result.molecule).check(result.settled!.drawn)).toBeUndefined();
      const lostElsewhere = now.molecule.bonds.filter(old => marked(old.display?.bondStyle) && old.id !== bond.id &&
        !result.declared.erased!.marked?.includes(old.id) && !marked(result.molecule.bonds.find(bond => bond.id === old.id)?.display?.bondStyle)).map(old => old.id);
      const restored = result.declared.erased!.marked ?? [];
      expect(lostElsewhere.sort()).toEqual([...result.declared.erased!.marksGone].filter(id => !restored.includes(id)).sort());
    });
  }
});

/** The bonds at `center` drawn toward it (none begins there) or away from it, the one to `gone` marked `style`. */
function drawnAt(now: Model, center: string, gone: string, toward: boolean, style: "wedge" | "hashed"): Model {
  const bonds = now.molecule.bonds.map(bond => {
    if (bond.fromAtomId !== center && bond.toAtomId !== center) return bond;
    const other = bond.fromAtomId === center ? bond.toAtomId : bond.fromAtomId;
    const { display, ...rest } = bond;
    const { bondStyle: _style, ...look } = display ?? {};
    const plain = { ...rest, ...(Object.keys(look).length ? { display: look } : {}) };
    if (other === gone) return { ...plain, fromAtomId: center, toAtomId: other, display: { ...look, bondStyle: style } };
    return toward ? { ...plain, fromAtomId: other, toAtomId: center } : { ...plain, fromAtomId: center, toAtomId: other };
  });
  return { molecule: { ...now.molecule, bonds }, shape: now.shape };
}

describe("a center that no mark can keep", () => {
  // 1-fluoro-4-methylcyclohexane's two centers are read only as a pair: erase one's methyl, and cis and trans still differ.
  for (const text of ["F[C@]1(C)CC[C@@H](C)CC1", "F[C@@]1(C)CC[C@@H](C)CC1"]) for (const toward of [true, false]) {
    it(`${text}: bonds drawn ${toward ? "toward" : "away from"} the center, erase its methyl`, LIMIT, async () => {
      const opening = await workshopModel(tools, rdkit, text);
      const [center, methyl] = [opening.molecule.atoms[1]!.id, opening.molecule.atoms[2]!.id];
      // The mark on the erased bond that shows this model's centers: only such a drawing can be edited at all.
      const now = (["wedge", "hashed"] as const).map(style => drawnAt(opening, center, methyl, toward, style))
        .find(each => drawingStereo(rdkit, each.molecule).check(each.shape.drawn) === undefined)!;
      expect(now).toBeDefined();
      const before = drawingStereo(rdkit, now.molecule);
      expect([...before.centers].sort()).toEqual([center, opening.molecule.atoms[5]!.id].sort());
      const result = await erase({ ...now, target: { atomId: methyl }, tools, settle: true, timeLimitMs: 15_000 });
      if (result.status !== "erased") throw new Error(result.reason);
      expect(declaredChange(now.molecule, result.molecule, result.declared)).toBeUndefined();
      const reading = drawingStereo(rdkit, result.molecule);
      expect(reading.check(result.settled!.drawn)).toBeUndefined();
      const { unstated = [], marked = [] } = result.declared.erased!;
      for (const id of before.centers) expect(reading.centers.has(id) || unstated.includes(id)).toBe(true);
      if (toward) {
        // No bond of the center can carry a mark: both centers are named, and no mark is left at either that says nothing.
        expect([...unstated].sort()).toEqual([...before.centers].sort());
        for (const id of unstated) expect(result.molecule.bonds.some(bond => bond.fromAtomId === id && ["wedge", "hashed"].includes(bond.display?.bondStyle ?? ""))).toBe(false);
        expect(result.declared.erased!.marksGone.length).toBeGreaterThan(0);
        expect(reading.centers.size).toBe(0);
      } else {
        expect(unstated).toEqual([]);
        expect(marked).toHaveLength(1);
        expect(reading.centers.size).toBe(2);
      }
    });
  }

  it("names a center whose two ways round one ring look alike, and not the one that surely ended", LIMIT, async () => {
    // The methyl of the other center goes: that one is a CH2 now, and the first has two ways round that look alike, no center
    // the drawing can read, and nothing that proves it ended.
    const opening = await workshopModel(tools, rdkit, "F[C@]1(C)CC[C@@H](C)CC1");
    const result = await erase({ ...opening, target: { atomId: opening.molecule.atoms[6]!.id }, tools, settle: true, timeLimitMs: 15_000 });
    if (result.status !== "erased") throw new Error(result.reason);
    expect(declaredChange(opening.molecule, result.molecule, result.declared)).toBeUndefined();
    const reading = drawingStereo(rdkit, result.molecule);
    expect(reading.centers.has(opening.molecule.atoms[1]!.id) || result.declared.erased!.unstated?.includes(opening.molecule.atoms[1]!.id)).toBe(true);
    expect(result.declared.erased!.unstated?.includes(opening.molecule.atoms[5]!.id) ?? false).toBe(false);
  });

  it("does not name a center that surely ended: two hydrogens", LIMIT, async () => {
    const opening = await workshopModel(tools, rdkit, "C[C@H](F)CC");
    const result = await erase({ ...opening, target: { atomId: opening.molecule.atoms[3]!.id }, tools, settle: true, timeLimitMs: 15_000 });
    if (result.status !== "erased") throw new Error(result.reason);
    expect(result.declared.erased!.unstated).toBeUndefined();
  });
});
