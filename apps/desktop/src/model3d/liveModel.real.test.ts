// The live model on the real Avogadro module and RDKit: (S)-ibuprofen from its drawing to the settled record, whose
// hand is the drawing's, with Avogadro's optimization running under the opening animation.
import { readFileSync } from "node:fs";
import { readModel3d, withModel3d, type Model3dRecordV1, type MoleculeObject } from "@chemdraft/chem-core";
import { transformPointForObject } from "@chemdraft/layout-engine";
import { ensureRdkit, generate3DConformerProgressive, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AtomPullTrace } from "../atomPull/atomPullController";
import { directHydrogenPlacer, drawSmiles, handedness, moduleTransport, strictStereoCheck } from "../atomPull/atomPullTestKit";
import { openNativeDocument } from "../documentWorkflow";
import type { Model3dEmbed } from "./firstShape";
import { LIVE_OPEN_MS, LiveModel3d } from "./liveModel";
import { recordingOwner, recordingSurface } from "./liveModelTestKit";
import { zincComplexIssue } from "./zinc";
import { ZincDrawing } from "./zincTestKit";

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

/** The smallest principal variance is the mean squared distance to the best-fit plane. */
function bestFitPlaneRms(coords: ArrayLike<number>): number {
  const count = coords.length / 3;
  const axes = [0, 1, 2].map(axis => {
    const values = Array.from({ length: count }, (_, index) => coords[3 * index + axis]!);
    const mean = values.reduce((sum, value) => sum + value, 0) / count;
    return values.map(value => value - mean);
  });
  const covariance = axes.map(a => axes.map(b => a.reduce((sum, value, index) => sum + value * b[index]!, 0) / count));
  // Cyclic Jacobi rotations diagonalize the symmetric 3 × 3 covariance matrix.
  for (let sweep = 0; sweep < 12; sweep += 1) {
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      if (Math.abs(covariance[p]![q]!) < 1e-14) continue;
      const angle = Math.atan2(2 * covariance[p]![q]!, covariance[q]![q]! - covariance[p]![p]!) / 2;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      for (const row of covariance) [row[p], row[q]] = [c * row[p]! - s * row[q]!, s * row[p]! + c * row[q]!];
      for (let column = 0; column < 3; column += 1) {
        const a = covariance[p]![column]!;
        const b = covariance[q]![column]!;
        covariance[p]![column] = c * a - s * b;
        covariance[q]![column] = s * a + c * b;
      }
    }
  }
  return Math.sqrt(Math.max(0, Math.min(...covariance.map((row, index) => row[index]!))));
}

describe("the live model on the real engine", () => {
  // RDKit's unrefined embed of a large ring can be warped, and only Avogadro's optimization follows it here.
  it("opens porphine flat: the settled 24 ring atoms lie in one plane", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "C1=CC2=NC1=CC3=CC=C(N3)C=C4C=CC(=N4)C=C5C=CC(=C2)N5");
    expect(molecule.atoms).toHaveLength(24);
    const owner = recordingOwner();
    let next: (record: Model3dRecordV1) => void = () => undefined;
    const recorded = new Promise<Model3dRecordV1>(resolve => { next = resolve; });
    owner.owner.record = (record, label) => { owner.records.push({ record, label }); next(record); };
    const live = new LiveModel3d({
      molecule, owner: owner.owner, surface: recordingSurface().surface, embed,
      scheduleFrame: callback => { const id = setTimeout(callback, 8); return () => clearTimeout(id); },
      stereoCheck: async () => strictStereoCheck(molecule),
      pullOptions: { placeHydrogens, transport: moduleTransport(), engineStatus: async () => undefined }
    });
    try {
      live.setShow("3d");
      const record = await recorded;
      expect(record.engine).toMatchObject({ forceField: "UFF" });
      expect(bestFitPlaneRms(record.coords3d.slice(0, 3 * molecule.atoms.length))).toBeLessThan(0.3);
    } finally {
      live.dispose();
    }
  });

  // Typed groups reach the engine through stand-ins; the drawn E/Z has to hold in the settled shape.
  it.each(["r4-typed-ch3-et-cis-alkene", "r4-pasted-et-right-cis-alkene"].flatMap(name => [42, 5, 10, 14].map(seed => [name, seed] as const)))(
    "opens the typed-label alkene %s (conformer seed %i) with the drawn E/Z", LIMIT, async (name, seed) => {
    const opened = openNativeDocument(readFileSync(`apps/desktop/src/__fixtures__/${name}.chemdraft`, "utf8"));
    const molecule = opened.document!.pages.flatMap(page => page.objects)
      .find((object): object is MoleculeObject => object.type === "molecule")!;
    expect(molecule.atoms.some(atom => atom.element === "Et")).toBe(true);
    const checkStereo = await strictStereoCheck(molecule);
    const owner = recordingOwner();
    let next: (record: Model3dRecordV1) => void = () => undefined;
    const recorded = new Promise<Model3dRecordV1>(resolve => { next = resolve; });
    owner.owner.record = (record, label) => { owner.records.push({ record, label }); next(record); };
    const live = new LiveModel3d({
      molecule, owner: owner.owner, surface: recordingSurface().surface,
      embed: async input => (await generate3DConformerProgressive(input, { optimize: "none", seed, embedCandidates: 4 })).embedded,
      scheduleFrame: callback => { const id = setTimeout(callback, 8); return () => clearTimeout(id); },
      stereoCheck: async () => checkStereo,
      pullOptions: { placeHydrogens, transport: moduleTransport(), engineStatus: async () => undefined }
    });
    try {
      live.setShow("3d");
      const record = await recorded;
      expect(record.engine).toMatchObject({ forceField: "UFF" });
      const drawn = Float64Array.from(record.coords3d.slice(0, 3 * molecule.atoms.length));
      expect(checkStereo(drawn)).toBeUndefined();
      expect(readModel3d(withModel3d(molecule, record)).status).toBe("current");
    } finally {
      live.dispose();
    }
  });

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

  // The engine refuses this complex's first shape (the second dashed bond, to BH3, takes a hydrogen RDKit places on N);
  // RDKit's shape alone, without the hydrogens of the drawing, is not a model of zinc and is never recorded.
  it("records nothing for a zinc complex with a second dashed bond that is not to zinc, and says why", LIMIT, async () => {
    const d = new ZincDrawing();
    const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
    for (const [x, y] of [[70, 100], [100, 130], [100, 70]]) d.dative(d.atom({ element: "O", x: x!, y: y! }), zinc);
    const donor = d.atom({ element: "N", x: 130, y: 100 });
    d.dative(donor, zinc);
    const first = d.atom({ element: "C", x: 156, y: 115 });
    const second = d.atom({ element: "C", x: 182, y: 100 });
    const other = d.atom({ element: "N", x: 208, y: 115 });
    d.bond(donor, first);
    d.bond(first, second);
    d.bond(second, other);
    d.dative(other, d.atom({ element: "BH3", x: 234, y: 100 }));
    const molecule = d.molecule();
    expect(zincComplexIssue(molecule)).toBeUndefined();
    const owner = recordingOwner();
    const live = new LiveModel3d({
      molecule, owner: owner.owner, surface: recordingSurface().surface, embed,
      scheduleFrame: callback => { const id = setTimeout(callback, 8); return () => clearTimeout(id); },
      stereoCheck: async () => () => undefined,
      pullOptions: { placeHydrogens, transport: moduleTransport(), engineStatus: async () => undefined }
    });
    try {
      live.setShow("3d");
      await vi.waitFor(() => expect(owner.statuses.some(status => status.startsWith("No 3D model: "))).toBe(true), { timeout: 60_000 });
      expect(owner.statuses).toContain("No 3D model: N8 would have 1 hydrogen in 3D where the drawing has 2.");
      expect(owner.records).toEqual([]);
      expect(live.state().phase).toBe("2d");
    } finally {
      live.dispose();
    }
  });
});
