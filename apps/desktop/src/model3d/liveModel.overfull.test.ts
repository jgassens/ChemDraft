// A 3D model whose drawing has an overfull atom (a carbon with five lines; a carbonyl carbon with a fourth neighbor), on
// the real engine and RDKit: stored in the record and read back current, opened by 3D Workshop's live model, shown,
// turned, and pulled at an atom away from the overfull one.
import { readModel3d, withModel3d, type Model3dRecordV1, type MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, resetRdkitForTesting, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AtomPullHydrogenPlacer } from "../atomPull/atomPullController";
import { directHydrogenPlacer, drawSmiles, moduleTransport, spin3dShape, strictStereoCheck } from "../atomPull/atomPullTestKit";
import { atomPullStandIns } from "../atomPull/engineInput";
import { refreshNativeSingleBondGraph } from "../documentWorkflow";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import type { EditShape } from "./edit/editEngine";
import { overfullAtoms } from "./fullAtoms";
import { drawingScale } from "./liveFrame";
import { LiveModel3d } from "./liveModel";
import { recordingOwner, recordingSurface } from "./liveModelTestKit";
import { buildModel3dRecordFromSession, model3dSessionSeed } from "./record";
import { model3dDrawingView } from "./view";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

const LIMIT = { timeout: 180_000 };
let rdkit: RdkitMinimalModule;
let placeHydrogens: AtomPullHydrogenPlacer;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  rdkit = await ensureRdkit();
  placeHydrogens = await directHydrogenPlacer();
}, 60_000);
afterAll(() => resetRdkitForTesting());

/**
 * `smiles` with a single bond added from atom `a` to atom `b`, and a shape for it: RDKit's conformer of `analog`, the
 * same atoms in the same order with a phosphorus where the overfull atom is (a valence RDKit embeds), and RDKit's hydrogens.
 */
async function overfullModel(analog: string, smiles: string, a: number, b: number): Promise<{ molecule: MoleculeObject; shape: EditShape }> {
  const coords = await spin3dShape(drawSmiles(rdkit, analog));
  const drawn = drawSmiles(rdkit, smiles);
  const bonds = [...drawn.bonds, { id: "bond_extra", fromAtomId: drawn.atoms[a]!.id, toAtomId: drawn.atoms[b]!.id, order: "single" as const }];
  const molecule = refreshNativeSingleBondGraph(drawn, drawn.atoms, bonds);
  const placed = await placeHydrogens(atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, [])).molfile, coords, new AbortController().signal);
  if (placed.status !== "placed") throw new Error("no hydrogens");
  return { molecule, shape: { drawn: coords, hydrogens: placed.placement.coords, hydrogenParents: placed.placement.parents } };
}

// Whether a pull there lands: the engine holds which ligands of a five-neighbor center lie opposite each other as the
// shape starts with them (engine3d_session.cpp), and this start is no trigonal bipyramid, so it puts the pull back.
const MODELS = [
  ["2,2-dimethylpentane with a bond from C2 to C6 (a carbon with five neighbors)", "CP1(C)(C)CCC1", "CC(C)(C)CCC", 1, 6, false],
  ["pentan-2-one with a bond from C2 to C5 (four neighbors, one of them double)", "CP1(=O)CCC1", "CC(=O)CCC", 1, 5, true]
] as const;

describe("a 3D model with an overfull atom", () => {
  it.each(MODELS)("of %s is stored, read back current, and opened as it was", LIMIT, async (_name, analog, smiles, a, b) => {
    const { molecule, shape } = await overfullModel(analog, smiles, a, b);
    expect(overfullAtoms(molecule).size).toBe(1);
    // RDKit gave the overfull atom no hydrogen, every other atom the drawing's.
    expect(shape.hydrogenParents).not.toContain(1);
    const record = buildModel3dRecordFromSession({
      molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: shape, show: "3d",
      view: model3dDrawingView({ rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: drawingScale(molecule, shape.drawn), offset: { x: 0, y: 0 } })
    });
    const stored = withModel3d(molecule, record);
    expect(readModel3d(stored).status).toBe("current");
    const seed = model3dSessionSeed(stored, record);
    expect(seed.givenHydrogens.parents).toEqual(shape.hydrogenParents);
    seed.coords.forEach((value, i) => expect(value).toBeCloseTo(shape.drawn[i]!, 3));
    // The drawing's stereo check takes the stored shape, as the live model asks it before opening one.
    expect((await strictStereoCheck(stored))(seed.coords)).toBeUndefined();
  });

  it.each(MODELS)("of %s is shown by the live model, turns, and pulls at a far atom or says why not", LIMIT, async (_name, analog, smiles, a, b, lands) => {
    const { molecule, shape } = await overfullModel(analog, smiles, a, b);
    const record = buildModel3dRecordFromSession({
      molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: shape, show: "3d",
      view: model3dDrawingView({ rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: drawingScale(molecule, shape.drawn), offset: { x: 0, y: 0 } })
    });
    let current = withModel3d(molecule, record);
    const owner = recordingOwner();
    const drawing = recordingSurface();
    let next: (record: Model3dRecordV1) => void = () => undefined;
    const nextRecord = () => new Promise<Model3dRecordV1>(resolve => { next = resolve; });
    owner.owner.record = (made, label) => { owner.records.push({ record: made, label }); next(made); };
    const live = new LiveModel3d({
      molecule: current, owner: owner.owner, surface: drawing.surface,
      scheduleFrame: callback => { const id = setTimeout(callback, 8); return () => clearTimeout(id); },
      stereoCheck: async () => strictStereoCheck(current),
      pullOptions: { placeHydrogens, transport: moduleTransport(), engineStatus: async () => undefined }
    });
    try {
      // Shown at once from the record: every drawn atom.
      await vi.waitFor(() => expect(drawing.last()?.atoms.map(atom => Number(atom.id)).sort((p, q) => p - q)).toEqual(molecule.atoms.map((_, i) => i)));
      expect(live.state()).toMatchObject({ phase: "rest", show: "3d" });

      // A turn: a press with Alt anywhere on the model turns it.
      const box = live.box()!;
      const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const turned = nextRecord();
      expect(live.press({ pointerId: 1, ...center, pointerType: "mouse", altKey: true })).toBe("held");
      for (let step = 1; step <= 5; step += 1) live.move({ pointerId: 1, x: center.x + 6 * step, y: center.y + 2 * step, pointerType: "mouse", altKey: true });
      live.release(1);
      const afterTurn = await turned;
      expect(owner.records.map(entry => entry.label)).toEqual(["Turn 3D model"]);
      expect(afterTurn.view.rotation).not.toEqual(record.view.rotation);
      current = withModel3d(molecule, afterTurn);
      expect(readModel3d(current).status).toBe("current");
      live.update(current);
      await new Promise(resolve => setTimeout(resolve, 30));

      // A pull at the far end of the chain (the last atom), away from the overfull one.
      const far = molecule.atoms.length - 2;
      const from = drawing.last()!.atoms.find(atom => atom.id === String(far))!;
      const pulled = nextRecord();
      expect(live.press({ pointerId: 2, x: from.x, y: from.y, pointerType: "mouse" })).toBe("held");
      for (let step = 1; step <= 8; step += 1) {
        live.move({ pointerId: 2, x: from.x + 3 * step, y: from.y - 2 * step, pointerType: "mouse" });
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      await new Promise(resolve => setTimeout(resolve, 300));
      const statusesBefore = owner.statuses.length;
      live.release(2);
      const outcome = await Promise.race([
        pulled.then(made => ({ made })),
        vi.waitFor(() => {
          const said = owner.statuses.slice(statusesBefore).find(status => /pull|put back|can't|couldn't/i.test(status));
          if (!said) throw new Error("nothing said yet");
          return { said };
        }, { timeout: 60_000 })
      ]);
      if (lands) {
        expect("made" in outcome).toBe(true);
        expect(owner.records.map(entry => entry.label)).toEqual(["Turn 3D model", "Pull atom in 3D"]);
        const made = (outcome as { made: Model3dRecordV1 }).made;
        expect(readModel3d(withModel3d(molecule, made)).status).toBe("current");
        expect((await strictStereoCheck(molecule))(Float64Array.from(made.coords3d.slice(0, 3 * molecule.atoms.length)))).toBeUndefined();
      } else {
        // Said in plain words, never the engine's own sentence, and the model stays as it was.
        expect(outcome).toEqual({ said: "The pull was put back: it would change which ligands lie opposite each other." });
        expect(owner.records.map(entry => entry.label)).toEqual(["Turn 3D model"]);
      }
      expect(owner.statuses.join("\n")).not.toMatch(/RDKit couldn't|Rejected UFF step/);
    } finally {
      live.dispose();
    }
  });
});
