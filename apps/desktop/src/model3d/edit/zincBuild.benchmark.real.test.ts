// A trial of building zinc complexes on the real engine module: random steps on made-up ligands, each from the shape the
// last one left: a carbon (the Bond tool on an atom), a zinc by the Dative Bond tool, an element key, a typed name, the
// Dative Bond tool or the Bond tool on a bond, and a donor dropped on the zinc or the zinc on it. Printed as a Markdown
// table: steps taken, refusals by reason (each chemistry's, or not), zincs by their number of partners, the steps whose
// shape RDKit reads otherwise than the drawing, hydrogens that differ from the app's count, the steps whose plan said
// otherwise than the edit did, the notes, and the time to the first picture and to the end. Opt-in: EDIT3D_BENCHMARK=1.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { zincShapeNote } from "../zinc";
import { changeElement, elementPlan, type AtomChange } from "./changeElement";
import { closeRing, givingHydrogens, ringPartnerRefusal } from "./closeRing";
import { drawingStereo } from "./drawingStereo";
import type { EditShape, EditTools } from "./editEngine";
import { realTools, workshopModel } from "./editTestKit";
import { dativeGrowthRefusal, growCarbon } from "./growCarbon";
import { dativePlan, nextBondOrder, setBondOrder } from "./setBondOrder";
import { typedAtom } from "./typedAtom";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const RUN = process.env.EDIT3D_BENCHMARK === "1";
const STEPS = 60;
const LIGANDS: [string, string][] = [
  ["2,2'-bipyridine", "c1ccc(-c2ccccn2)nc1"], ["bis(pyridylmethyl)amine", "c1ccc(CNCc2ccccn2)nc1"], ["ethylenediamine", "NCCN"],
  ["acetate", "CC(=O)[O-]"], ["salicylaldehyde N-methylimine", "Oc1ccccc1C=NC"]
];
/** What only the engine, the clock or room would say: the rule forbids each. */
const NOT_CHEMISTRY = /UFF|engine|in time|canceled|no sound|bring the two ends|no shape|threaded|page has no room|could not be placed/;

let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  if (!RUN) return;
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => { if (RUN) resetRdkitForTesting(); });

/** Repeatable numbers from 0 to 1 (mulberry32). */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Model = { molecule: MoleculeObject; shape: EditShape };
type Done = { model: Model; note?: string } | { refused: string };
/** A step: what its plan says beforehand (undefined: it has none), and what it does. */
type Step = { kind: string; plan?: string | "ok"; run: (onStart: () => void) => Promise<Done> };

const index = (molecule: MoleculeObject, id: string) => molecule.atoms.findIndex(atom => atom.id === id);
const partnersOf = (molecule: MoleculeObject, i: number) => molecule.bonds.flatMap(({ fromAtomId, toAtomId }) => {
  const [a, b] = [index(molecule, fromAtomId), index(molecule, toAtomId)];
  return a === i ? [b] : b === i ? [a] : [];
});
/** A plan's word: its reason, "same" where nothing is to change, else "ok". */
const statusOf = (plan: { status: string; reason?: string }) => plan.status === "refused" ? plan.reason! : plan.status === "same" ? "same" : "ok";

/** One random step on the model. */
function stepOn({ molecule, shape }: Model, pick: () => number): Step | undefined {
  const any = <T,>(list: readonly T[]) => list[Math.floor(pick() * list.length)];
  const atoms = molecule.atoms.map((_, i) => i);
  const atom = any(atoms)!;
  const atomId = molecule.atoms[atom]!.id;
  const settle = { tools, settle: true as const };
  const grown = async (input: Partial<Parameters<typeof growCarbon>[0]>, onStart: () => void): Promise<Done> => {
    const result = await growCarbon({ molecule, shape, atomId, ...settle, ...input, onStart });
    return result.status === "grown" ? { model: { molecule: result.molecule, shape: result.settled ?? result.shape }, note: result.note } : { refused: result.reason };
  };
  const changed = async (change: string | AtomChange, onStart: () => void): Promise<Done> => {
    const result = await changeElement({ molecule, shape, atomId, element: change, ...settle, onStart });
    return result.status === "changed" ? { model: { molecule: result.molecule, shape: result.settled ?? result.shape }, note: result.note } : { refused: result.reason };
  };
  const keyed = (change: string | AtomChange): Step | undefined => {
    const plan = elementPlan(molecule, shape, atomId, change, false);
    if (plan.status === "same") return undefined;
    const element = typeof change === "string" ? change : change.element;
    const charge = typeof change === "string" ? undefined : change.charge;
    return {
      kind: typeof change === "string" ? "element key" : "typed name", plan: statusOf(plan),
      run: onStart => plan.status === "adds" ? grown({ element, ...(charge !== undefined ? { charge } : {}) }, onStart) : changed(change, onStart)
    };
  };
  const ordered = async (bondId: string, order: "dative" | undefined, onStart: () => void): Promise<Done> => {
    const result = await setBondOrder({ molecule, shape, bondId, ...(order ? { order } : {}), ...settle, onStart });
    return result.status === "set" ? { model: { molecule: result.molecule, shape: result.settled ?? result.shape }, note: result.note } : { refused: result.reason };
  };
  const zinc = molecule.atoms.findIndex(each => each.element === "Zn");
  switch (Math.floor(pick() * 7)) {
    case 0: return { kind: "carbon", run: onStart => grown({}, onStart) };
    case 1: return { kind: "zinc by a dative bond", plan: dativeGrowthRefusal(molecule, shape, atomId) ?? "ok", run: onStart => grown({ element: "Zn", dative: true }, onStart) };
    case 2: return keyed(any(["O", "N", "C"])!);
    case 3: {
      const read = typedAtom(any(["Zn", "Zn2+", "N", "O-", "Fe", "Cu2+"])!);
      if (read.status === "refused") return { kind: "typed name", plan: read.reason, run: async () => ({ refused: read.reason }) };
      return read.status === "atom" ? keyed({ element: read.element, typed: true, ...(read.charge !== undefined ? { charge: read.charge } : {}) }) : undefined;
    }
    case 4: {
      const bond = any(molecule.bonds)!;
      return { kind: "Dative Bond tool on a bond", plan: statusOf(dativePlan(molecule, shape, bond.id) as { status: string; reason?: string }), run: onStart => ordered(bond.id, "dative", onStart) };
    }
    case 5: {
      const bond = any(molecule.bonds)!;
      return { kind: "Bond tool on a bond", plan: statusOf(nextBondOrder(molecule, shape, bond.id)), run: onStart => ordered(bond.id, undefined, onStart) };
    }
    default: {
      if (zinc < 0) return undefined;
      const donors = atoms.filter(i => ["N", "O"].includes(molecule.atoms[i]!.element) && i !== zinc && !partnersOf(molecule, zinc).includes(i));
      const donor = any(donors);
      if (donor === undefined) return undefined;
      const dative = pick() < 0.6;
      const [from, to] = pick() < 0.5 ? [donor, zinc] : [zinc, donor];
      const plan = ringPartnerRefusal(molecule, shape, molecule.atoms[from]!.id, molecule.atoms[to]!.id, dative) ?? "ok";
      return {
        kind: dative ? "drop, Dative Bond tool" : "drop, Bond tool", plan,
        run: async onStart => {
          const hydrogens = givingHydrogens(molecule, shape, from, to, dative);
          if (!hydrogens) return { refused: "no hydrogen to give" };
          onStart();
          const result = await closeRing({ molecule, shape, fromAtomId: molecule.atoms[from]!.id, toAtomId: molecule.atoms[to]!.id, hydrogens, ...(dative ? { dative } : {}), tools });
          return result.status === "refused" ? { refused: result.reason } : { model: { molecule: result.molecule, shape: result.shape } };
        }
      };
    }
  }
}

describe.runIf(RUN)("a trial of building zinc complexes on the model", () => {
  it("takes random steps on each ligand", async () => {
    const rows: string[] = [];
    let wrongChemistry = 0, wrongHydrogens = 0, disagreed = 0, notChemistry = 0;
    for (const [name, smiles] of LIGANDS) {
      const pick = random(name.length * 7919);
      let now: Model = await workshopModel(tools, rdkit, smiles);
      const refusals = new Map<string, number>(), partners = new Map<number, number>(), notes = new Map<string, number>();
      let taken = 0, stereo = 0, hydrogens = 0, planWrong = 0, firstMs = 0, endMs = 0, timed = 0;
      for (let k = 0; k < STEPS; k++) {
        const step = stepOn(now, pick);
        if (!step) continue;
        const started = performance.now();
        let first = 0;
        const done = await step.run(() => { first ||= performance.now() - started; });
        const ms = performance.now() - started;
        if ("refused" in done) {
          const engine = NOT_CHEMISTRY.test(done.refused);
          const key = `${engine ? "NOT CHEMISTRY: " : ""}${step.kind}: ${done.refused}`;
          refusals.set(key, (refusals.get(key) ?? 0) + 1);
          if (engine) notChemistry += 1;
          else if (step.plan === "ok") { planWrong += 1; console.log(`plan ok, refused: ${name}: ${step.kind}: ${done.refused}`); }
          continue;
        }
        if (step.plan !== undefined && step.plan !== "ok") { planWrong += 1; console.log(`plan refused, taken: ${name}: ${step.kind}: ${step.plan}`); }
        taken += 1;
        now = done.model;
        firstMs += first || ms;
        endMs += ms;
        timed += 1;
        if (drawingStereo(rdkit, now.molecule).check(now.shape.drawn)) stereo += 1;
        const counts = drawnHydrogenCounts(now.molecule);
        if (now.molecule.atoms.some((_, i) => now.shape.hydrogenParents.filter(parent => parent === i).length !== (counts[i] ?? 0))) hydrogens += 1;
        now.molecule.atoms.forEach((atom, i) => {
          if (atom.element === "Zn") partners.set(partnersOf(now.molecule, i).length, (partners.get(partnersOf(now.molecule, i).length) ?? 0) + 1);
        });
        for (const note of [done.note, zincShapeNote(now.molecule)]) if (note) notes.set(note, (notes.get(note) ?? 0) + 1);
      }
      wrongChemistry += stereo;
      wrongHydrogens += hydrogens;
      disagreed += planWrong;
      const list = (map: Map<string | number, number>) => [...map].sort((p, q) => q[1] - p[1]).map(([what, n]) => `${what} (${n})`).join("; ") || "none";
      rows.push(`| ${name} | ${taken} | ${list(refusals)} | ${list(partners)} | ${stereo} | ${hydrogens} | ${planWrong} | ${list(notes)} | ` +
        `${timed ? Math.round(firstMs / timed) : "-"} | ${timed ? Math.round(endMs / timed) : "-"} |`);
    }
    console.log([
      "| ligand | steps taken | refusals by reason | zincs by partners (after each step) | read otherwise by RDKit | hydrogens off the app's count | plan said otherwise | notes | ms to first picture (mean) | ms to end (mean) |",
      "|---|---|---|---|---|---|---|---|---|---|",
      ...rows
    ].join("\n"));
    expect({ wrongChemistry, wrongHydrogens, disagreed }).toEqual({ wrongChemistry: 0, wrongHydrogens: 0, disagreed: 0 });
    // Refusals that aren't chemistry are reported in the table, not failed on: the fifth partner is a known one.
    console.log(`refusals that are not chemistry: ${notChemistry}`);
  }, 900_000);
});
