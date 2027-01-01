// What building a zinc complex asks before any engine or RDKit: what a typed name means on the model, what a key or a
// typed name does to an atom, what the Dative Bond tool does to a bond and to an atom, and who may join a zinc by a drop.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { ZincDrawing } from "../zincTestKit";
import { elementPlan, type AtomChange } from "./changeElement";
import { givingHydrogens, ringPartnerRefusal } from "./closeRing";
import type { EditShape } from "./editEngine";
import { dativeGrowthRefusal } from "./growCarbon";
import { dativePlan, nextBondOrder } from "./setBondOrder";
import { NO_GROUPS, HYDROGENS_FOLLOW, typedAtom } from "./typedAtom";
import { dativeDrop, NO_LONE_PAIR } from "./zincEdit";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const ARROW = { display: { bondStyle: "dashed" as const, dativeArrow: true as const } };

/**
 * A drawing and a made-up shape for it: each atom at its page place over 20, with the app's count of hydrogens around it
 * (a dative bond and a charge counted as the app counts them), each in its own direction.
 */
async function modeled(d: ZincDrawing): Promise<{ molecule: MoleculeObject; shape: EditShape }> {
  const molecule = d.molecule();
  const drawn = molecule.atoms.flatMap((atom, i) => [atom.x / 20, -atom.y / 20, (i % 3) * 0.3]);
  const hydrogens: number[] = [], hydrogenParents: number[] = [];
  drawnHydrogenCounts(molecule).forEach((count = 0, i) => {
    for (let k = 0; k < count; k++) {
      const angle = (2 * Math.PI * k) / count + i;
      hydrogens.push(drawn[3 * i]! + Math.cos(angle), drawn[3 * i + 1]! + Math.sin(angle), drawn[3 * i + 2]! + 0.4);
      hydrogenParents.push(i);
    }
  });
  return { molecule, shape: { drawn: Float64Array.from(drawn), hydrogens: Float64Array.from(hydrogens), hydrogenParents } };
}

/** Dimethylamine with a zinc on its nitrogen (a1 C, a2 N, a3 C, a4 Zn), the N–Zn bond ordinary or dative. */
function amineZinc(bond: "ordinary" | "dative", charge = 0): ZincDrawing {
  const d = new ZincDrawing();
  const c1 = d.atom({ element: "C", x: 0, y: 0 }), n = d.atom({ element: "N", x: 26, y: 15 }), c3 = d.atom({ element: "C", x: 52, y: 0 });
  const zn = d.atom({ element: "Zn", x: 26, y: 50, formalCharge: charge });
  d.bond(c1, n); d.bond(n, c3);
  if (bond === "dative") d.bond(n, zn, "single", ARROW); else d.bond(n, zn);
  return d;
}

describe("a typed name on the model", () => {
  it.each([
    ["Zn", { status: "atom", element: "Zn" }],
    ["Zn2+", { status: "atom", element: "Zn", charge: 2 }],
    [" O- ", { status: "atom", element: "O", charge: -1 }],
    ["N", { status: "atom", element: "N" }],
    ["Cl", { status: "atom", element: "Cl" }],
    ["", { status: "blank" }],
    ["Fe", { status: "refused", reason: "The 3D model can hold zinc, but not iron yet." }],
    ["Cu2+", { status: "refused", reason: "The 3D model can hold zinc, but not copper yet." }],
    ["Pd", { status: "refused", reason: "The 3D model can hold zinc, but not palladium yet." }],
    ["Mg", { status: "refused", reason: "The 3D model can hold zinc, but not magnesium yet." }],
    ["OMe", { status: "refused", reason: NO_GROUPS }],
    ["H", { status: "refused", reason: HYDROGENS_FOLLOW }],
    ["Qq", { status: "refused", reason: "\"Qq\" is not an element" }]
  ])("%j", (text, expected) => {
    expect(typedAtom(text)).toEqual(expected);
  });

  it("reads hydrogens spelled out with the charge", () => {
    expect(typedAtom("NH3+")).toEqual({ status: "atom", element: "N", charge: 1, hydrogens: 3 });
  });
});

describe("what a key or a typed name does to an atom", () => {
  const typed = (element: string, charge?: number): AtomChange => ({ element, typed: true, ...(charge !== undefined ? { charge } : {}) });
  it.each<[string, number, string | AtomChange, string]>([
    ["Zn2+ typed over a zinc", 3, typed("Zn", 2), "changes"],
    ["Zn typed over a zinc of no charge", 3, typed("Zn"), "same"],
    ["key o on the zinc", 3, "O", "changes"],
    ["key o on a carbon", 0, "O", "changes"],
    ["Zn typed over a carbon", 0, typed("Zn"), "changes"],
    ["O- typed over a carbon", 0, typed("O", -1), "changes"]
  ])("%s", async (_, atom, change, status) => {
    const { molecule, shape } = await modeled(amineZinc("ordinary"));
    expect(elementPlan(molecule, shape, molecule.atoms[atom]!.id, change, false)).toMatchObject({ status });
  });

  it.each(["Fe", "Pd", "Mg"])("typing %s over the zinc is refused by its name, and the drawing stays", async metal => {
    const { molecule, shape } = await modeled(amineZinc("ordinary"));
    const before = structuredClone(molecule);
    const plan = elementPlan(molecule, shape, "a4", typed(metal), false);
    expect(plan).toMatchObject({ status: "refused" });
    expect((plan as { reason: string }).reason).toMatch(/^The 3D model can hold zinc, but not /);
    expect(molecule).toEqual(before);
  });
});

describe("the Dative Bond tool", () => {
  it("makes an ordinary N–Zn bond an arrow from the nitrogen", async () => {
    const { molecule, shape } = await modeled(amineZinc("ordinary"));
    expect(dativePlan(molecule, shape, "b3")).toEqual({ status: "dative", donorAtomId: "a2", metalAtomId: "a4" });
  });

  it("leaves a dative bond as it is, and the Bond tool makes it ordinary again", async () => {
    const { molecule, shape } = await modeled(amineZinc("dative", 2));
    expect(dativePlan(molecule, shape, "b3")).toEqual({ status: "same" });
    expect(nextBondOrder(molecule, shape, "b3")).toMatchObject({ status: "next", from: "dative", order: "single" });
  });

  it.each<[string, string]>([
    ["b1", "a dative bond goes to a metal, and neither atom of this one is"]
  ])("refuses %s", async (bondId, reason) => {
    const { molecule, shape } = await modeled(amineZinc("ordinary"));
    expect(dativePlan(molecule, shape, bondId)).toEqual({ status: "refused", reason });
  });

  it("refuses a carbon as a donor, on a bond and as an atom", async () => {
    const d = new ZincDrawing();
    const c = d.atom({ element: "C", x: 0, y: 0 }), zn = d.atom({ element: "Zn", x: 30, y: 0 });
    d.bond(c, zn);
    const { molecule, shape } = await modeled(d);
    expect(dativePlan(molecule, shape, "b1")).toEqual({ status: "refused", reason: NO_LONE_PAIR });
    expect(dativeGrowthRefusal(molecule, shape, "a1")).toBe(NO_LONE_PAIR);
  });

  it("puts a zinc on a nitrogen or an oxygen, but never on a zinc", async () => {
    const { molecule, shape } = await modeled(amineZinc("dative", 2));
    expect(dativeGrowthRefusal(molecule, shape, "a4")).toBe("Zn4 is a metal: it takes dative bonds and gives none");
    const water = new ZincDrawing();
    water.atom({ element: "O", x: 0, y: 0 });
    const alone = await modeled(water);
    expect(dativeGrowthRefusal(alone.molecule, alone.shape, "a1")).toBeUndefined();
  });

  it("refuses a donor without a lone pair left", async () => {
    // Ammonium can't give: its nitrogen's four bonds use every pair.
    const d = new ZincDrawing();
    d.atom({ element: "N", x: 0, y: 0, formalCharge: 1 });
    const { molecule, shape } = await modeled(d);
    expect(dativeGrowthRefusal(molecule, shape, "a1")).toMatch(/lone pair/);
  });
});

describe("a donor dropped on the zinc, or the zinc on it", () => {
  /** Ethylenediamine on a zinc by one nitrogen: a1 N, a2 C, a3 C, a4 N, a5 Zn. */
  async function diamine() {
    const d = new ZincDrawing();
    const n1 = d.atom({ element: "N", x: 0, y: 0 }), c2 = d.atom({ element: "C", x: 26, y: -15 }), c3 = d.atom({ element: "C", x: 52, y: 0 });
    const n4 = d.atom({ element: "N", x: 52, y: 30 }), zn = d.atom({ element: "Zn", x: 10, y: 30, formalCharge: 2 });
    d.bond(n1, c2); d.bond(c2, c3); d.bond(c3, n4); d.bond(n1, zn, "single", ARROW);
    return modeled(d);
  }

  it("takes the Dative Bond tool's drop either way, with no hydrogen", async () => {
    const { molecule, shape } = await diamine();
    expect(ringPartnerRefusal(molecule, shape, "a4", "a5", true)).toBeUndefined();
    expect(ringPartnerRefusal(molecule, shape, "a5", "a4", true)).toBeUndefined();
    expect(givingHydrogens(molecule, shape, 3, 4, true)).toEqual([]);
  });

  it("takes the Bond tool's drop for one of the donor's hydrogens", async () => {
    const { molecule, shape } = await diamine();
    expect(ringPartnerRefusal(molecule, shape, "a4", "a5")).toBeUndefined();
    const given = givingHydrogens(molecule, shape, 3, 4)!;
    expect(given).toHaveLength(1);
    expect(shape.hydrogenParents[given[0]!]).toBe(3);
  });

  it("lets any tool bond a donor without a hydrogen to the zinc, and says of a carbon that it has nothing to give", async () => {
    // 2-(Aminomethyl)pyridine on a zinc by its amine.
    const d = new ZincDrawing();
    const ring = d.ring(0, 0, 0, ["N", "C", "C", "C", "C", "C"]);
    const c = d.atom({ element: "C", x: 30, y: 52 }), n = d.atom({ element: "N", x: 60, y: 52 });
    const zn = d.atom({ element: "Zn", x: 60, y: 22, formalCharge: 2 });
    d.bond(ring[1]!, c); d.bond(c, n); d.bond(n, zn, "single", ARROW);
    const { molecule, shape } = await modeled(d);
    // The pyridine N has no hydrogen but a lone pair left: the Bond tool's drop is the dative bond, and gives no hydrogen.
    expect(ringPartnerRefusal(molecule, shape, molecule.atoms[ring[0]!]!.id, molecule.atoms[zn]!.id)).toBeUndefined();
    expect(dativeDrop(molecule, molecule.atoms[ring[0]!]!.id, molecule.atoms[zn]!.id)).toBe(true);
    expect(givingHydrogens(molecule, shape, ring[0]!, zn)).toEqual([]);
    expect(ringPartnerRefusal(molecule, shape, molecule.atoms[ring[0]!]!.id, molecule.atoms[zn]!.id, true)).toBeUndefined();
    // A ring carbon with a chain on it has neither a hydrogen nor a lone pair; the Dative Bond tool refuses it as well.
    expect(ringPartnerRefusal(molecule, shape, molecule.atoms[ring[1]!]!.id, molecule.atoms[zn]!.id)).toBe("C2 has no hydrogen or lone pair to give to the zinc");
    expect(ringPartnerRefusal(molecule, shape, molecule.atoms[ring[1]!]!.id, molecule.atoms[zn]!.id, true)).toBe(NO_LONE_PAIR);
  });
});
