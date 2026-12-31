// Zn2+ with small partners on dative bonds, on the real RDKit alone: written with its drawn charge, zinc comes out
// linear and no start can embed these, so the molfile for RDKit carries charge -2 on a zinc no ligand chelates, and the first start is enough.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, generate3DConformerProgressive, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { strictStereoCheck } from "../atomPull/atomPullTestKit";
import { firstModel3dShape, type Model3dEmbed } from "./firstShape";
import { ZincDrawing, zincWith } from "./zincTestKit";

beforeAll(async () => {
  installNodeRdkitModuleLoader();
  await ensureRdkit();
}, 60_000);
afterAll(() => resetRdkitForTesting());

/** Zn(2+) with three ammonias and one NH2F, each on a dative bond. */
function zincWithThreeAmmoniasAndNh2f(): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
  for (let i = 0; i < 4; i += 1) {
    const angle = (Math.PI * i) / 2;
    const n = d.atom({ element: "N", x: 100 + 30 * Math.cos(angle), y: 100 + 30 * Math.sin(angle) });
    d.dative(n, zinc);
    if (i === 3) d.bond(n, d.atom({ element: "F", x: 100 + 60 * Math.cos(angle), y: 100 + 60 * Math.sin(angle) }));
  }
  return d.molecule("zinc-nh2f");
}

/** Zn(2+) with one acetonitrile and the rest ammonias. */
function zincWithAcetonitriles(count: number, ammonias: number): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
  for (let i = 0; i < count + ammonias; i += 1) {
    const angle = (2 * Math.PI * i) / (count + ammonias);
    const at = (r: number) => ({ x: 100 + r * Math.cos(angle), y: 100 + r * Math.sin(angle) });
    const n = d.atom({ element: "N", ...at(30) });
    d.dative(n, zinc);
    if (i < count) d.bond(d.atom({ element: "C", ...at(55) }), n, "triple"), d.bond(d.atoms.length - 1, d.atom({ element: "C", ...at(80) }));
  }
  return d.molecule("zinc-acetonitriles");
}

/** Zn(2+) with two ethylenediamines, each N on a dative bond: a chelated zinc, which keeps its drawn charge. */
function zincWithTwoEthylenediamines(): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
  for (const y of [40, 160]) {
    const [n1, c1, c2, n2] = [d.atom({ element: "N", x: 70, y }), d.atom({ element: "C", x: 85, y }), d.atom({ element: "C", x: 115, y }), d.atom({ element: "N", x: 130, y })];
    d.bond(n1, c1), d.bond(c1, c2), d.bond(c2, n2), d.dative(n1, zinc), d.dative(n2, zinc);
  }
  return d.molecule("zinc-en2");
}

describe("zinc with small partners, on RDKit alone", () => {
  const cases: Array<[string, () => MoleculeObject]> = [
    ["four ammonias", () => zincWith("N", 4)],
    ["three ammonias and NH2F", zincWithThreeAmmoniasAndNh2f],
    ["one acetonitrile and three ammonias", () => zincWithAcetonitriles(1, 3)],
    ["four acetonitriles", () => zincWithAcetonitriles(4, 0)],
    ["six ammonias", () => zincWith("N", 6)],
    ["two ethylenediamines, which chelate it", zincWithTwoEthylenediamines]
  ];
  it.each(cases)("opens %s on the first start", async (_name, draw) => {
    const molecule = draw();
    let calls = 0;
    const embed: Model3dEmbed = async ({ seed = 42, ...input }) => {
      calls += 1;
      return (await generate3DConformerProgressive(input, { optimize: "none", seed, embedCandidates: 4 })).embedded;
    };
    const result = await firstModel3dShape({ molecule, checkStereo: await strictStereoCheck(molecule), embed });
    expect(result.status).toBe("ready");
    expect(calls).toBe(1);
  }, 120_000);
});
