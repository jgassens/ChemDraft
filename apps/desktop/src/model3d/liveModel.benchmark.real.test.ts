// Frame times of the live model on the real engine (docs/benchmarks/atom-pull.md, "The 3D Workshop's live view").
// Run with LIVE_MODEL3D_BENCHMARK=1; it is skipped otherwise.
import type { Model3dSettings } from "@chemdraft/chem-core";
import { ensureRdkit, generate3DConformerProgressive, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { directHydrogenPlacer, drawSmiles, moduleTransport, strictStereoCheck } from "../atomPull/atomPullTestKit";
import type { Model3dEmbed } from "./firstShape";
import { LiveModel3d } from "./liveModel";
import { recordingOwner, recordingSurface } from "./liveModelTestKit";

const run = process.env.LIVE_MODEL3D_BENCHMARK === "1";
const MOLECULES = [
  ["(S)-ibuprofen", "CC(C)Cc1ccc(cc1)[C@@H](C)C(=O)O"],
  ["testosterone", "C[C@]12CC[C@H]3[C@@H](CCC4=CC(=O)CC[C@]34C)[C@@H]1CC[C@@H]2O"],
  ["cyclosporin A", "CC[C@H]1C(=O)N(CC(=O)N([C@H](C(=O)N[C@H](C(=O)N([C@H](C(=O)N[C@H](C(=O)N[C@@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N([C@H](C(=O)N1)[C@@H]([C@H](C)C/C=C/C)O)C)C(C)C)C)CC(C)C)C)CC(C)C)C)C(C)C)C)C(C)C)C)C(C)C)CC(C)C)C)C"]
] as const;

let placeHydrogens: Awaited<ReturnType<typeof directHydrogenPlacer>>;
beforeAll(async () => {
  if (!run) return;
  installNodeRdkitModuleLoader();
  await ensureRdkit();
  placeHydrogens = await directHydrogenPlacer();
}, 60_000);
afterAll(() => { if (run) resetRdkitForTesting(); });

const embed: Model3dEmbed = async input => {
  const { embedded } = await generate3DConformerProgressive(input, { optimize: "none", seed: 42, embedCandidates: 4 });
  return embedded;
};

const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? NaN;
  return `${sorted.length} frames, median ${at(0.5).toFixed(1)} ms, p95 ${at(0.95).toFixed(1)} ms, max ${(sorted.at(-1) ?? NaN).toFixed(1)} ms`;
};

describe.runIf(run)("live model frame times", () => {
  it.each(MOLECULES)("%s", { timeout: 600_000 }, async (name, smiles) => {
    const molecule = drawSmiles(await ensureRdkit(), smiles);
    const checkStereo = await strictStereoCheck(molecule);
    const owner = recordingOwner();
    const drawing = recordingSurface();
    let recorded: () => void = () => undefined;
    owner.owner.record = (record, label) => { owner.records.push({ record, label }); recorded(); };
    const live = new LiveModel3d({
      molecule, owner: owner.owner, surface: drawing.surface, embed, pxPerUnit: () => 1,
      scheduleFrame: callback => { const id = setTimeout(callback, 4); return () => clearTimeout(id); },
      stereoCheck: async () => checkStereo,
      pullOptions: { placeHydrogens, transport: moduleTransport(), engineStatus: async () => undefined }
    });
    // Only the live model's own frame: the record-shaped input, the page's layout and the picture handed over.
    const phases: Record<string, number[]> = {};
    let phase = "opening";
    const draw = (live as unknown as { draw: () => boolean }).draw.bind(live);
    (live as unknown as { draw: () => boolean }).draw = () => {
      const started = performance.now();
      const moving = draw();
      (phases[phase] ??= []).push(performance.now() - started);
      return moving;
    };
    const until = (done: () => boolean) => new Promise<void>(resolve => {
      const poll = () => done() ? resolve() : setTimeout(poll, 5);
      poll();
    });
    try {
      const started = performance.now();
      const first = new Promise<void>(resolve => { recorded = resolve; });
      live.setShow("3d");
      await until(() => live.state().phase !== "preparing" && live.state().phase !== "2d");
      const shown = performance.now();
      await first;
      const settled = performance.now();
      const lines = [`${name}: ${molecule.atoms.length} drawn atoms, ${owner.records[0]!.record.atoms.length} with hydrogens; ` +
        `shape and engine ${(shown - started).toFixed(0)} ms, then opening and settling ${(settled - shown).toFixed(0)} ms`];
      lines.push(`  opening animation and settling: ${stats(phases.opening ?? [])}`);
      for (const style of ["ball-stick", "space-filling"] as Model3dSettings["style"][]) {
        live.setSetting("style", style);
        live.setSetting("hydrogens", "all");
        await new Promise(resolve => setTimeout(resolve, 20));
        phase = `turning, ${style}, all hydrogens`;
        const box = live.box()!;
        const at = { x: box.x + 3, y: box.y + 3 };
        expect(live.press({ pointerId: 1, x: at.x, y: at.y, pointerType: "mouse", altKey: true })).toBe("held");
        for (let step = 1; step <= 60; step += 1) {
          live.move({ pointerId: 1, x: at.x + 4 * step, y: at.y + 2 * step, pointerType: "mouse" });
          await new Promise(resolve => setTimeout(resolve, 6));
        }
        live.release(1);
        lines.push(`  ${phase}: ${stats(phases[phase] ?? [])}`);
      }
      console.log(lines.join("\n"));
    } finally {
      live.dispose();
    }
  });
});
