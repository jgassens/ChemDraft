// What a click shows on a molecule of about 200 atoms with a zinc, and how the settle that goes on after it behaves with
// and without the zinc held (`zincKept`), on the real engine module: the click's own result (at rest or not), then the
// optimization of the stored shape in a real session, its frames, time and every frame the zinc check refused, and the
// cost of one call of the check. Printed as one line of JSON per case. Opt-in: EDIT3D_BENCHMARK=1.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openAtomPull, type AtomPullTrace } from "../../atomPull/atomPullController";
import { moduleTransport } from "../../atomPull/atomPullTestKit";
import { ZincDrawing } from "../zincTestKit";
import { drawingStereo } from "./drawingStereo";
import { engineMolecule, whole, type EditShape, type EditTools } from "./editEngine";
import { realTools } from "./editTestKit";
import { growCarbon } from "./growCarbon";
import { readZinc, zincModel } from "./zincEditKit";
import { zincChange, zincKept } from "./zincEdit";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const RUN = process.env.EDIT3D_BENCHMARK === "1";
let tools: EditTools;
let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  if (!RUN) return;
  installNodeRdkitModuleLoader();
  ({ tools, rdkit } = await realTools());
}, 60_000);
afterAll(() => { if (RUN) resetRdkitForTesting(); });

/** Zn(2+) with three waters and the amine end of a chain of `units` glycyl units, which ends in an acid: about 200 atoms. */
function zincPeptide(units: number): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
  for (const [x, y] of [[70, 100], [100, 130], [100, 70]]) d.dative(d.atom({ element: "O", x: x!, y: y! }), zinc);
  let last = d.atom({ element: "N", x: 130, y: 100 });
  d.dative(last, zinc);
  let x = 130;
  for (let unit = 0; unit < units; unit += 1) {
    const alpha = d.atom({ element: "C", x: x += 26, y: unit % 2 ? 100 : 115 });
    d.bond(last, alpha);
    const carbonyl = d.atom({ element: "C", x: x += 26, y: unit % 2 ? 115 : 100 });
    d.bond(alpha, carbonyl);
    d.bond(carbonyl, d.atom({ element: "O", x, y: unit % 2 ? 145 : 70 }), "double");
    last = d.atom({ element: unit === units - 1 ? "O" : "N", x: x += 26, y: unit % 2 ? 100 : 115 });
    d.bond(carbonyl, last);
  }
  return d.molecule("zinc-peptide");
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;

describe.runIf(RUN)("the settle that goes on after a click, on a zinc complex of about 200 atoms", () => {
  it("shows what the click did, and what the settle does with and without the zinc held", { timeout: 600_000 }, async () => {
    const molecule = zincPeptide(48);
    const model = await zincModel(tools, molecule);
    const alpha = molecule.atoms.findIndex((atom, i) => i > 30 && atom.element === "C");
    const grown = await growCarbon({ ...model, atomId: molecule.atoms[alpha]!.id, tools, settle: true });
    if (grown.status !== "grown") throw new Error(grown.reason);
    const stored: EditShape = grown.settled ?? grown.shape;
    const graph = engineMolecule(grown.molecule, stored.hydrogenParents).graph;
    const drawn = grown.molecule.atoms.length;
    const guard = zincKept(graph, stored.drawn, drawn)!;
    const base = drawingStereo(rdkit, grown.molecule).check;
    const calls: number[] = [];
    const cost = () => { const from = performance.now(); guard(stored.drawn.slice()); calls.push(performance.now() - from); };
    for (let i = 0; i < 200; i += 1) cost();

    const settleOn = async (held: boolean) => {
      let refused = 0;
      const traces: AtomPullTrace[] = [];
      const opening = await openAtomPull({
        molecule: grown.molecule, coords: stored.drawn, givenHydrogens: { coords: stored.hydrogens, parents: [...stored.hydrogenParents] },
        checkStereo: frame => base(frame) ?? (held ? (() => { const why = guard(frame); if (why) refused += 1; return why; })() : undefined),
        placeHydrogens: tools.placeHydrogens, transport: moduleTransport(), engineStatus: async () => undefined, trace: event => traces.push(event),
        timeouts: { startMs: 120_000, hydrogensMs: 120_000, frameMs: 120_000, settleMs: 120_000 }
      });
      if (opening.status !== "ready") throw new Error(opening.reason);
      const { session } = opening;
      const started = performance.now();
      session.optimize();
      const after = await session.whenIdle();
      const wallMs = Math.round(performance.now() - started);
      const state = session.state;
      const full = Float64Array.from([...state.drawn, ...state.hydrogens]);
      const stillHeld = zincChange(graph, full, whole(stored), drawn, graph);
      session.close();
      return {
        frames: traces.filter(event => event.kind === "optimize").length, wallMs, stopReason: after.optimizationStopReason,
        reason: after.optimizationReason, zincRefusals: refused, zincAfter: stillHeld ?? "kept"
      };
    };
    const [without, withZinc] = [await settleOn(false), await settleOn(true)];
    console.log(`ZINC_SETTLE ${JSON.stringify({
      drawnAtoms: drawn, atoms: graph.elements.length, click: { resting: grown.resting, settleOn: grown.settleOn, note: grown.note, times: grown.times },
      checkMedianMs: +median(calls).toFixed(3), zinc: readZinc(grown.molecule, stored).map(({ partners, closest }) => ({ partners: partners.length, closest: +closest.toFixed(2) })),
      withoutTheCheck: without, withTheCheck: withZinc
    })}`);
    expect(withZinc.zincAfter).toBe("kept");
  });
});
