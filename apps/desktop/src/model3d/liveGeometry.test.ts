// The user turns and moves a model on the screen; a view is stored in the molecule's own frame. These pin the
// one conversion between them against what the page itself draws, for a molecule turned by 40 degrees.
import { defaultModel3dSettings, model3dDrawingCenter, type MoleculeObject } from "@chemdraft/chem-core";
import { transformPointForObject } from "@chemdraft/layout-engine";
import { normalizeNativeMoleculeGeometry, withFlatDrawingOfTilt } from "@chemdraft/document-workflow-core";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drawSmiles } from "../atomPull/atomPullTestKit";
import { quatFromAxisAngle, rotateVectorByQuat } from "../interaction/rotation3d";
import { flatPose, layoutLiveRecord, liveFrameRecord, liveTopology, type LivePlace, type LiveShape } from "./liveFrame";
import { pageVectorInMoleculeFrame, turnOnScreen } from "./liveGeometry";

const LIMIT = { timeout: 60_000 };
let molecule: MoleculeObject;
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  molecule = { ...drawSmiles(await ensureRdkit(), "C[C@H](N)C(=O)O"), rotation: 40 };
}, 60_000);
afterAll(() => resetRdkitForTesting());

/** Each drawn atom's place in the view frame (page units over scale, y up, and the depth), as the page draws it. */
function viewPoints(place: LivePlace, perspective: number) {
  const coords = Float64Array.from(molecule.atoms.flatMap((atom, index) => [atom.x / 30, -atom.y / 30, 0.4 * Math.sin(index)]));
  const shape: LiveShape = { drawn: coords, hydrogens: new Float64Array(), hydrogenParents: [], hiddenHydrogens: [] };
  const topology = liveTopology(molecule, shape, place);
  const record = liveFrameRecord(molecule, topology, { ...place, coords }, { ...defaultModel3dSettings, perspective }, "3d");
  const layout = layoutLiveRecord(molecule, record, { color: "#ffffff", dark: false })!;
  const middle = model3dDrawingCenter(molecule);
  const center = transformPointForObject(molecule, { x: middle.x + place.offset.x, y: middle.y + place.offset.y });
  return molecule.atoms.map((_, index) => {
    const atom = layout.atoms.find(candidate => candidate.id === String(index))!;
    return [(atom.x - center.x) / place.unitsPerAngstrom, -(atom.y - center.y) / place.unitsPerAngstrom, atom.depth] as const;
  });
}

describe("turning on the screen, stored in the molecule's frame", () => {
  it("a turn on the screen turns the page's picture by exactly that turn, with the molecule turned by 40 degrees", LIMIT, () => {
    const before: LivePlace = { rotation: quatFromAxisAngle([0.2, 1, 0.1], 0.6), unitsPerAngstrom: 30, offset: { x: 12, y: -5 } };
    const screen = quatFromAxisAngle([1, 0.3, 0], 0.7);
    const after: LivePlace = { ...before, rotation: turnOnScreen(molecule, before.rotation, screen) };
    const was = viewPoints(before, 0);
    const now = viewPoints(after, 0);
    was.forEach((point, index) => {
      const expected = rotateVectorByQuat(screen, point);
      for (let axis = 0; axis < 3; axis += 1) expect(now[index]![axis]).toBeCloseTo(expected[axis]!, 9);
    });
  });

  it("a turn about the viewing axis is a turn of the picture on the page, whatever the molecule's rotation", LIMIT, () => {
    const before: LivePlace = { rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 25, offset: { x: 0, y: 0 } };
    const quarter = quatFromAxisAngle([0, 0, 1], Math.PI / 2);
    const now = viewPoints({ ...before, rotation: turnOnScreen(molecule, before.rotation, quarter) }, 0.2);
    const was = viewPoints(before, 0.2);
    was.forEach((point, index) => {
      expect(now[index]![0]).toBeCloseTo(-point[1], 9);
      expect(now[index]![1]).toBeCloseTo(point[0], 9);
    });
  });

  it("a move on the page is a move of the offset in the molecule's frame", () => {
    const middle = model3dDrawingCenter(molecule);
    const page = { x: 17, y: -9 };
    const offset = pageVectorInMoleculeFrame(molecule, page);
    const from = transformPointForObject(molecule, middle);
    const to = transformPointForObject(molecule, { x: middle.x + offset.x, y: middle.y + offset.y });
    expect(to.x - from.x).toBeCloseTo(page.x, 9);
    expect(to.y - from.y).toBeCloseTo(page.y, 9);
  });

  it("the flat pose puts every drawn atom where the page draws it, in perspective", LIMIT, () => {
    const rotation = quatFromAxisAngle([0.4, 1, 0.2], 1.1);
    const coords = Float64Array.from(molecule.atoms.flatMap((_, index) => [index, -index / 2, index % 3]));
    // Added hydrogens too: they start inside their atoms.
    const shape: LiveShape = {
      drawn: coords, hydrogens: Float64Array.from([1, 1, 1, 2, 2, 2]), hydrogenParents: [0, 0], hiddenHydrogens: []
    };
    const topology = liveTopology(molecule, shape, { rotation, unitsPerAngstrom: 28, offset: { x: 0, y: 0 } });
    const flat = flatPose(molecule, topology, rotation, 28);
    const record = liveFrameRecord(molecule, topology, flat, { ...defaultModel3dSettings, perspective: 1 }, "3d");
    const layout = layoutLiveRecord(molecule, record, { color: "#ffffff", dark: false })!;
    molecule.atoms.forEach((atom, index) => {
      const drawn = layout.atoms.find(candidate => candidate.id === String(index))!;
      const page = transformPointForObject(molecule, atom);
      expect(Math.abs(drawn.x - page.x)).toBeLessThan(1e-9);
      expect(Math.abs(drawn.y - page.y)).toBeLessThan(1e-9);
    });
  });

  it("the opening and closing endpoint is the squeezed picture at 88 degrees", LIMIT, () => {
    const middle = model3dDrawingCenter(molecule), angle = 88 * Math.PI / 180;
    const tilted = withFlatDrawingOfTilt(molecule, normalizeNativeMoleculeGeometry({ ...molecule,
      transform: { scaleX: 1, scaleY: 1, rotationDegrees: 0, tiltXDegrees: 88, tiltYDegrees: 0 },
      atoms: molecule.atoms.map(atom => ({ ...atom, y: middle.y + (atom.y - middle.y) * Math.cos(angle),
        z: (atom.y - middle.y) * Math.sin(angle) })) }));
    const rotation = quatFromAxisAngle([0.4, 1, 0.2], 1.1);
    const coords = Float64Array.from(tilted.atoms.flatMap((_, index) => [index, -index / 2, index % 3]));
    const shape: LiveShape = {
      drawn: coords, hydrogens: Float64Array.from([1, 1, 1, 2, 2, 2]), hydrogenParents: [0, 0], hiddenHydrogens: []
    };
    const topology = liveTopology(tilted, shape, { rotation, unitsPerAngstrom: 28, offset: { x: 0, y: 0 } });
    // startMorph uses this one pose for the opening's first frame and the closing's last.
    const flat = flatPose(tilted, topology, rotation, 28);
    const record = liveFrameRecord(tilted, topology, flat, { ...defaultModel3dSettings, perspective: 1 }, "3d");
    const layout = layoutLiveRecord(tilted, record, { color: "#ffffff", dark: false })!;
    tilted.atoms.forEach((atom, index) => {
      const drawn = layout.atoms.find(candidate => candidate.id === String(index))!;
      const page = transformPointForObject(tilted, atom);
      expect(Math.abs(drawn.x - page.x)).toBeLessThan(1e-9);
      expect(Math.abs(drawn.y - page.y)).toBeLessThan(1e-9);
    });
  });
});
