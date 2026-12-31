// The quick embed of a large molecule (largeEmbed.ts) on the real engine.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ensureRdkit, generate3DConformerProgressive, generateSmiles2DMolfile, resetRdkitForTesting, type RdkitMinimalModule
} from "./conformer";
import { quickLargeEmbed } from "./largeEmbed";
import { installRealRdkitModuleLoader } from "./testing";

const LIMIT = { timeout: 120_000 };
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installRealRdkitModuleLoader();
  rdkit = await ensureRdkit();
});
afterAll(() => resetRdkitForTesting());

const draw = (smiles: string) => generateSmiles2DMolfile(smiles, { standardOnly: true });
/** A shape the quick way has to have taken and found. */
function quickShape(molfile: string, seed: number) {
  const shape = quickLargeEmbed(rdkit, molfile, { seed, timeoutSeconds: 10 });
  expect(shape).toBeTypeOf("object");
  return shape as Exclude<typeof shape, string | undefined>;
}
const atomCountOf = (molfile: string) => Number(molfile.split("\n")[3]!.slice(0, 3));

describe("which carbons lose their hydrogens", () => {
  /** The molfile the engine is given to embed, and its atoms' valence fields. */
  function skeletonOf(molfile: string): { molfile: string; valences: number[] } {
    let embedded = "";
    const recording: RdkitMinimalModule = {
      get_mol(text, details) {
        const molecule = rdkit.get_mol(text, details);
        if (!molecule) return null;
        return {
          get_json: () => molecule.get_json!(),
          add_hs_in_place: () => molecule.add_hs_in_place!(),
          get_molblock: () => molecule.get_molblock!(),
          optimize_3d_conformer: (options) => molecule.optimize_3d_conformer(options),
          generate_3d_embed(options) {
            embedded = text;
            return molecule.generate_3d_embed(options);
          },
          delete: () => molecule.delete()
        };
      }
    };
    quickLargeEmbed(recording, molfile, { seed: 42, timeoutSeconds: 10 });
    const valences = embedded.split("\n").slice(4, 4 + atomCountOf(embedded)).map((line) => Number(line.slice(48, 51)));
    return { molfile: embedded, valences };
  }

  // One number per atom, in SMILES order: the drawn bond orders of a carbon left without hydrogens, else 0.
  it.each([
    ["not a stereocenter or a heteroatom", "CC[C@H](F)CO", [1, 2, 0, 0, 2, 0]],
    ["not a cis/trans pair, but an alkene without one", "CC/C=C/CC=C(C)C", [1, 2, 0, 0, 2, 3, 4, 1, 1]],
    ["not an aromatic nitrogen, but the carbons beside it", "Cc1ccc[nH]1", [1, 4, 3, 3, 3, 0]],
    ["not a bridged system or what is attached to it", "CCC1CC2CCC1C2", [1, 0, 0, 0, 0, 0, 0, 0, 0]],
    ["not the saturated part of a fused system, but its flat part", "c1ccc2c(c1)CCCC2", [3, 3, 3, 4, 4, 3, 0, 0, 0, 0]],
    ["a fused system with two saturated carbons", "c1ccc2c(c1)CCO2", [3, 3, 3, 4, 4, 3, 2, 2, 0]],
    ["a ring by itself", "CC1CCCCC1", [1, 3, 2, 2, 2, 2, 2]],
    ["not a carbanion", "CC[CH-]CC", [1, 2, 0, 2, 1]]
  ])("%s", async (_, smiles, expected) => {
    expect(skeletonOf(await draw(smiles)).valences).toEqual(expected);
  });

  it("not a carbon with a dative bond", async () => {
    const lines = (await draw("CCCC.[Zn]")).split("\n");
    lines.splice(lines.indexOf("M  END"), 0, "  4  5  9  0");
    lines[3] = `  5  4${lines[3]!.slice(6)}`;
    // The carbon at the dative bond stays at 0; the zinc's 15 (no valence) is the drawing's own.
    expect(skeletonOf(lines.join("\n")).valences).toEqual([1, 2, 2, 0, 15]);
  });

  it("not a radical, nor a carbon whose valence is stated; every other line stays as it was", async () => {
    const lines = (await draw("CCCCC")).split("\n");
    lines[5] = `${lines[5]!.slice(0, 48)}  4${lines[5]!.slice(51)}`;
    lines[8] = lines[8]!.slice(0, 39); // a short atom line, as some programs write
    lines.splice(lines.indexOf("M  END"), 0, "M  RAD  1   3   2");
    const skeleton = skeletonOf(lines.join("\n"));
    expect(skeleton.valences).toEqual([1, 4, 0, 2, 1]);
    const isChanged = (line: string, index: number) => line !== lines[index];
    expect(skeleton.molfile.split("\n").flatMap((line, index) => isChanged(line, index) ? [index] : [])).toEqual([4, 7, 8]);
  });
});

// Public molecules: macrocycles, fused rings, long chains and separate parts, with 0 to 21 stereocenters.
const ATORVASTATIN = "CC(C)c1c(C(=O)Nc2ccccc2)c(-c2ccccc2)c(-c2ccc(F)cc2)n1CC[C@@H](O)C[C@@H](O)CC(=O)";
const MOLECULES: [name: string, smiles: string][] = [
  ["atorvastatin", `${ATORVASTATIN}O`],
  ["paclitaxel", "CC1=C2[C@H](C(=O)[C@@]3([C@H](C[C@@H]4[C@]([C@H]3[C@@H]([C@@](C2(C)C)(C[C@@H]1OC(=O)[C@@H]([C@H](c5ccccc5)NC(=O)c6ccccc6)O)O)OC(=O)c7ccccc7)(CO4)OC(=O)C)O)C)OC(=O)C"],
  ["cyclosporin A", "CC[C@H]1C(=O)N(CC(=O)N([C@H](C(=O)N[C@H](C(=O)N([C@H](C(=O)N[C@H](C(=O)N[C@@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N1)[C@@H]([C@H](C)C/C=C/C)O)C)C(C)C)C)CC(C)C)C)CC(C)C)C)C)C)CC(C)C)C)C(C)C)CC(C)C)C)C"],
  ["erythromycin", "CC[C@@H]1[C@@]([C@@H]([C@H](C(=O)[C@@H](C[C@@]([C@@H]([C@H]([C@@H]([C@H](C(=O)O1)C)O[C@H]2C[C@@]([C@H]([C@@H](O2)C)O)(C)OC)C)O[C@H]3[C@@H]([C@H](C[C@H](O3)C)N(C)C)O)(C)O)C)C)O)(C)O"],
  ["digoxin, a steroid glycoside", "C[C@@H]1[C@H]([C@H](C[C@@H](O1)O[C@@H]2[C@H](O[C@H](C[C@@H]2O)O[C@@H]3[C@H](O[C@H](C[C@@H]3O)O[C@H]4CC[C@]5([C@@H](C4)CC[C@@H]6[C@@H]5C[C@H]([C@]7([C@@]6(CC[C@@H]7C8=CC(=O)OC8)O)C)O)C)C)C)O)O"],
  ["atorvastatin calcium, three parts", `${ATORVASTATIN}[O-].${ATORVASTATIN}[O-].[Ca+2]`],
  ["roxithromycin, an oxime ether", "CC[C@@H]1[C@@]([C@@H]([C@H](/C(=N/OCOCCOC)/[C@@H](C[C@@]([C@@H]([C@H]([C@@H]([C@H](C(=O)O1)C)O[C@H]2C[C@@]([C@H]([C@@H](O2)C)O)(C)OC)C)O[C@H]3[C@@H]([C@H](C[C@H](O3)C)N(C)C)O)(C)O)C)C)O)(C)O"],
  ["menaquinone-7, trisubstituted alkenes", `CC1=C(C(=O)c2ccccc2C1=O)C${"/C=C(\\C)/CC".repeat(6)}C=C(C)C`]
];

/** RDKit's own identity of a structure, read from its 3D coordinates when it has them. */
function identity(molfile: string): string {
  const molecule = rdkit.get_mol(molfile, JSON.stringify({ removeHs: true }))!;
  try {
    return molecule.get_smiles!();
  } finally {
    molecule.delete();
  }
}

/** Each bond's length, the drawn bonds first (all of these molecules' hydrogens are added ones). */
function bondLengths(molblock: string, coords: number[]): number[] {
  const lines = molblock.split("\n");
  const firstBond = 4 + coords.length / 3;
  return lines.slice(firstBond, firstBond + Number(lines[3]!.slice(3, 6))).map((line) => {
    const [a, b] = [Number(line.slice(0, 3)) - 1, Number(line.slice(3, 6)) - 1];
    return Math.hypot(...[0, 1, 2].map((axis) => coords[3 * a + axis]! - coords[3 * b + axis]!));
  });
}

function relax(molblock: string, maxIters: number): number[] {
  const molecule = rdkit.get_mol(molblock, JSON.stringify({ removeHs: false }))!;
  try {
    return JSON.parse(molecule.optimize_3d_conformer(JSON.stringify({ forceField: "uff", maxIters }))).coords3dByEngineAtom;
  } finally {
    molecule.delete();
  }
}

describe("the quick embed of real molecules", () => {
  it.each(MOLECULES)("%s", LIMIT, async (_, smiles) => {
    const molfile = await draw(smiles);
    const drawnBondCount = Number(molfile.split("\n")[3]!.slice(3, 6));
    const seeds = [42, 7, 1001];
    const shapes = seeds.map((seed) => quickShape(molfile, seed));
    const relaxedLengths = bondLengths(shapes[0]!.molblock, relax(shapes[0]!.molblock, 2000));
    for (const { molblock, coords3dByEngineAtom } of shapes) {
      expect(identity(molblock)).toBe(identity(molfile));
      const ratios = bondLengths(molblock, coords3dByEngineAtom).map((length, bond) => length / relaxedLengths[bond]!);
      const drawnBonds = ratios.slice(0, drawnBondCount);
      expect(Math.min(...drawnBonds)).toBeGreaterThan(0.9);
      expect(Math.max(...drawnBonds)).toBeLessThan(1.2);
      // The short relaxation leaves a bond to a crowded hydrogen up to 15% off in about 1 shape of 12.
      expect(Math.min(...ratios)).toBeGreaterThan(0.8);
      expect(Math.max(...ratios)).toBeLessThan(1.3);
    }

    // What the app gets: the same shape again, with the atoms and hydrogens of an ordinary embed.
    const input = { molfile, originalAtomCount: atomCountOf(molfile) };
    const quick = await generate3DConformerProgressive(input, { seed: seeds[0], embedCandidates: 4, quickLargeEmbed: true });
    const ordinary = await generate3DConformerProgressive(input, { seed: seeds[0] });
    const { coords3dByOriginalAtom, ...mapping } = quick.embedded.mapping;
    expect([...coords3dByOriginalAtom]).toEqual(shapes[0]!.coords3dByEngineAtom.slice(0, coords3dByOriginalAtom.length));
    const { coords3dByOriginalAtom: ordinaryCoords, ...ordinaryMapping } = ordinary.embedded.mapping;
    expect(ordinaryCoords).toHaveLength(coords3dByOriginalAtom.length);
    expect(mapping).toEqual(ordinaryMapping);
    expect({ ...quick.embedded, mapping }).toEqual({ ...ordinary.embedded, mapping });

    const refined = quick.refineFromEmbedded!(20, { forceField: "uff" });
    expect(refined.forceField?.status).not.toBe("setup-failed");
    expect(refined.mapping.coords3dByOriginalAtom).not.toEqual(coords3dByOriginalAtom);
  });
});

describe("what the quick embed leaves alone or must get right", () => {
  const shapeOf = async (molfile: string, quickLargeEmbed: boolean) =>
    (await generate3DConformerProgressive({ molfile, originalAtomCount: atomCountOf(molfile) },
      { seed: 42, embedCandidates: 4, quickLargeEmbed })).embedded;

  it("gives no shape with a stretched bond for a strained chain", LIMIT, async () => {
    const molfile = await draw("C(C)".repeat(23));
    const { mapping: { coords3dByOriginalAtom: coords }, embed } = await shapeOf(molfile, true);
    expect(embed.status).toBe("ok");
    const lines = molfile.split("\n");
    const bonds = lines.slice(4 + atomCountOf(molfile), 4 + atomCountOf(molfile) + Number(lines[3]!.slice(3, 6)));
    expect(bonds).toHaveLength(45);
    for (const line of bonds) {
      const [a, b] = [Number(line.slice(0, 3)) - 1, Number(line.slice(3, 6)) - 1];
      expect(Math.hypot(...[0, 1, 2].map((axis) => coords[3 * a + axis]! - coords[3 * b + axis]!))).toBeLessThan(1.7);
    }
  });

  it("embeds an allene drawn with a wedge and a hash the ordinary way", LIMIT, async () => {
    const source = rdkit.get_mol(
      "FC([H])=C=C([H])CCCCc1ccccc1-c1ccccc1-c1ccccc1-c1ccccc1-c1ccccc1", JSON.stringify({ removeHs: false }))!;
    source.set_new_coords!(false);
    const lines = source.get_molblock!().split("\n");
    source.delete();
    const atomCount = Number(lines[3]!.slice(0, 3));
    expect(atomCount).toBe(40);
    // The first carbon's fluorine gets the wedge and its hydrogen the hash, both from the carbon.
    lines[4 + atomCount] = "  2  1  1  1";
    lines[5 + atomCount] = "  2  3  1  6";
    const molfile = lines.join("\n");
    expect(quickLargeEmbed(rdkit, molfile, { seed: 42, timeoutSeconds: 10 })).toBe("not-taken");
    expect(await shapeOf(molfile, true)).toEqual(await shapeOf(molfile, false));
  });

  it("takes a zinc complex with four dative bonds", LIMIT, async () => {
    const ligands = ["CC[C@H](C)", "CC[C@@H](C)", "CC[C@H](C)", "CC[C@@H](C)"].map((group) => `${group}c1ccncc1`);
    const lines = (await draw(`${ligands.join(".")}.[Zn+2]`)).split("\n");
    const atomCount = Number(lines[3]!.slice(0, 3));
    const elements = lines.slice(4, 4 + atomCount).map((line) => line.slice(31, 34).trim());
    const zinc = elements.indexOf("Zn");
    const nitrogens = elements.flatMap((element, index) => element === "N" ? [index] : []);
    expect([atomCount, nitrogens.length]).toEqual([41, 4]);
    // The app's own V3000 is not taken, so the four bonds are written as type 9 of a V2000 bond block.
    const field = (value: number) => String(value).padStart(3);
    const bondCount = Number(lines[3]!.slice(3, 6));
    lines.splice(4 + atomCount + bondCount, 0, ...nitrogens.map((atom) => `${field(atom + 1)}${field(zinc + 1)}  9  0`));
    lines[3] = `${lines[3]!.slice(0, 3)}${field(bondCount + 4)}${lines[3]!.slice(6)}`;
    const molfile = lines.join("\n");

    const { coords3dByEngineAtom: coords, molblock } = quickShape(molfile, 42);
    expect(identity(molblock)).toBe(identity(molfile));
    expect(identity(molblock).match(/@+/g)).toHaveLength(4);
    for (const atom of nitrogens) {
      const length = Math.hypot(...[0, 1, 2].map((axis) => coords[3 * atom + axis]! - coords[3 * zinc + axis]!));
      expect(length).toBeGreaterThan(1.6);
      expect(length).toBeLessThan(2.4);
    }
  });
});

describe("what the quick embed must not make worse", () => {
  it("embeds tetradodecylammonium bromide, which needs the random-coordinate retry", LIMIT, async () => {
    const molfile = await draw("CCCCCCCCCCCC[N+](CCCCCCCCCCCC)(CCCCCCCCCCCC)CCCCCCCCCCCC.[Br-]");
    const { embedded } = await generate3DConformerProgressive(
      { molfile, originalAtomCount: atomCountOf(molfile) }, { seed: 42, embedCandidates: 4, quickLargeEmbed: true });
    expect(embedded.embed.status).toBe("ok");
  });

  it("takes simeprevir, whose cyclopropane is far above the limit of a heavy atom, with its stereo as drawn", LIMIT, async () => {
    const molfile = await draw("COc1ccc2c(c1C)nc(cc2O[C@H]1C[C@@H]2[C@@H](C1)C(=O)N(C)CCCC/C=C\\[C@@H]1C[C@]1(NC2=O)C(=O)NS(=O)(=O)C1CC1)-c1nc(cs1)C(C)C");
    const { molblock } = quickShape(molfile, 42);
    expect(identity(molblock)).toBe(identity(molfile));
  });
});
