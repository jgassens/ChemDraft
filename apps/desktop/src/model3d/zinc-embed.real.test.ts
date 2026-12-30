// Zn2+ with four small partners on dative bonds, on the real RDKit alone: its ordinary start finds no conformer for
// these with any seed, so the first shape needs the random-coordinates retry that 3D Workshop's requests ask for.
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

const embedWith = (retryRandomCoords: boolean): Model3dEmbed => async ({ seed = 42, ...input }) =>
  (await generate3DConformerProgressive(input, { optimize: "none", seed, embedCandidates: 4, retryRandomCoords })).embedded;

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

async function first(molecule: MoleculeObject, retryRandomCoords: boolean) {
  return firstModel3dShape({ molecule, checkStereo: await strictStereoCheck(molecule), embed: embedWith(retryRandomCoords) });
}

describe("zinc with four small partners, on RDKit alone", () => {
  const cases: Array<[string, () => MoleculeObject]> = [
    ["four ammonias", () => zincWith("N", 4)],
    ["three ammonias and NH2F", zincWithThreeAmmoniasAndNh2f]
  ];
  it.each(cases)("opens %s with the random-coordinates retry", async (_name, draw) => {
    expect((await first(draw(), true)).status).toBe("ready");
  }, 120_000);

  it.each(cases)("does not open %s without it", async (_name, draw) => {
    expect((await first(draw(), false)).status).not.toBe("ready");
  }, 120_000);
});
