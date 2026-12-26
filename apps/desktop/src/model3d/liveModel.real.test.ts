// The live model on the real Avogadro module and RDKit: (S)-ibuprofen from its drawing to the settled record, whose
// hand is the drawing's, with Avogadro's optimization running under the opening animation.
import { readModel3d, withModel3d, type Model3dRecordV1 } from "@chemdraft/chem-core";
import { transformPointForObject } from "@chemdraft/layout-engine";
import { ensureRdkit, generate3DConformerProgressive, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AtomPullTrace } from "../atomPull/atomPullController";
import { directHydrogenPlacer, drawSmiles, handedness, moduleTransport, strictStereoCheck } from "../atomPull/atomPullTestKit";
import type { Model3dEmbed } from "./firstShape";
import { LIVE_OPEN_MS, LiveModel3d } from "./liveModel";
import { recordingOwner, recordingSurface } from "./liveModelTestKit";

const LIMIT = { timeout: 180_000 };
let placeHydrogens: Awaited<ReturnType<typeof directHydrogenPlacer>>;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  await ensureRdkit();
  placeHydrogens = await directHydrogenPlacer();
}, 60_000);
afterAll(() => resetRdkitForTesting());

const embed: Model3dEmbed = async input => {
  const { embedded } = await generate3DConformerProgressive(input, { optimize: "none", seed: 42, embedCandidates: 4 });
  return embedded;
};

describe("the live model on the real engine", () => {
  it("opens (S)-ibuprofen from its drawing into Avogadro's settled shape, of the drawing's hand", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "CC(C)Cc1ccc(cc1)[C@@H](C)C(=O)O");
    const checkStereo = await strictStereoCheck(molecule);
    const owner = recordingOwner();
    const drawing = recordingSurface();
    const traces: { at: number; event: AtomPullTrace }[] = [];
    let opened = Infinity;
    let next: (record: Model3dRecordV1) => void = () => undefined;
    const nextRecord = () => new Promise<Model3dRecordV1>(resolve => { next = resolve; });
    owner.owner.record = (record, label) => { owner.records.push({ record, label }); next(record); };
    const recorded = nextRecord();
    const live = new LiveModel3d({
      molecule, owner: owner.owner, surface: drawing.surface, embed,
      scheduleFrame: callback => { const id = setTimeout(callback, 8); return () => clearTimeout(id); },
      stereoCheck: async () => checkStereo,
      pullOptions: {
        placeHydrogens, transport: moduleTransport(), engineStatus: async () => undefined,
        trace: event => traces.push({ at: performance.now(), event })
      }
    });
    owner.owner.changed = () => {
      if (live.state().phase === "opening" && opened === Infinity) opened = performance.now();
    };
    try {
      live.setShow("3d");
      const record = await recorded;
      expect(owner.records).toHaveLength(1);

      // The animation started from the drawing's own positions.
      const first = drawing.pictures[0]!;
      molecule.atoms.forEach((atom, index) => {
        const drawn = first.atoms.find(candidate => candidate.id === String(index))!;
        const page = transformPointForObject(molecule, atom);
        expect(Math.hypot(drawn.x - page.x, drawn.y - page.y)).toBeLessThan(1e-6);
      });
      // Avogadro's optimization ran from the start and was shown under the animation.
      const chunks = traces.filter(({ event }) => event.kind === "optimize");
      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks.filter(({ at, event }) => event.kind === "optimize" && event.shown && at < opened + LIVE_OPEN_MS).length).toBeGreaterThan(0);
      const last = chunks.at(-1)!.event;
      expect(last.kind === "optimize" && last.settled).toBe(true);

      // The settled record: current for the drawing, and of its hand.
      const stored = withModel3d(molecule, record);
      expect(readModel3d(stored).status).toBe("current");
      expect(record.show).toBe("3d");
      expect(record.engine).toMatchObject({ forceField: "UFF" });
      const drawn = Float64Array.from(record.coords3d.slice(0, molecule.atoms.length * 3));
      expect(checkStereo(drawn)).toBeUndefined();
      // The stereocenter is the SMILES's eleventh atom, as RDKit numbers the drawing.
      const center = 10;
      const ligands = molecule.bonds.flatMap(bond => bond.fromAtomId === molecule.atoms[center]!.id
        ? [molecule.atoms.findIndex(atom => atom.id === bond.toAtomId)]
        : bond.toAtomId === molecule.atoms[center]!.id ? [molecule.atoms.findIndex(atom => atom.id === bond.fromAtomId)] : []);
      expect(ligands).toHaveLength(3);
      // The same hand as a shape the drawing's own check accepts, mirrored it would be refused.
      expect(handedness(drawn, [center, ...ligands])).not.toBe(0);
      const mirrored = drawn.map((value, index) => index % 3 === 2 ? -value : value);
      expect(checkStereo(mirrored)).toBeDefined();
      expect(handedness(mirrored, [center, ...ligands])).toBe(-handedness(drawn, [center, ...ligands]));

      // A pull on the real engine: the atom follows the pointer, and Avogadro's settle is the one record.
      live.update(stored);
      await new Promise(resolve => setTimeout(resolve, 30));
      const oxygen = molecule.atoms.findIndex((atom, index) => atom.element === "O" && index > center);
      const from = drawing.last()!.atoms.find(atom => atom.id === String(oxygen))!;
      const pulled = nextRecord();
      expect(live.press({ pointerId: 1, x: from.x, y: from.y, pointerType: "mouse" })).toBe("held");
      for (let step = 1; step <= 8; step += 1) {
        live.move({ pointerId: 1, x: from.x + 3 * step, y: from.y - 2 * step, pointerType: "mouse" });
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      await new Promise(resolve => setTimeout(resolve, 300));
      const held = drawing.last()!.atoms.find(atom => atom.id === String(oxygen))!;
      expect(Math.hypot(held.x - (from.x + 24), held.y - (from.y - 16))).toBeLessThan(Math.hypot(24, 16) / 2);
      live.release(1);
      const after = await pulled;
      expect(owner.records.map(entry => entry.label)).toEqual(["Show in 3D", "Pull atom in 3D"]);
      expect(readModel3d(withModel3d(molecule, after)).status).toBe("current");
      expect(checkStereo(Float64Array.from(after.coords3d.slice(0, molecule.atoms.length * 3)))).toBeUndefined();
    } finally {
      live.dispose();
    }
  });
});
