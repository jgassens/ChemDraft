// Drawing a stored 3D model's view: the same drawing as Spin 3D makes, at the drawing's bond length whatever size the
// model is shown at, put where the model or the old drawing stood, with the model kept on it; atoms matched by id;
// refusals that leave the document as it was (a model of another stereoisomer at every angle); and the page objects
// Spin 3D's flatten carries (marks, mechanism arrows, brackets, crossings, the page's edge), each through `drawModel3dView`.
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import {
  MODEL3D_KEY, applyPatch, buildModel3dRecord, isDativeBond, readModel3d, removeModel3d, resolveRepeatUnitAtomMembership,
  type ChemDraftDocument, type MechanismArrowObject, type Model3dBond, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { flatDrawingKey, isTilted, moleculeBeforeTilt, moleculeGeometryFromAtoms, stereoPerceptionMolfile, withFlatDrawingOfTilt } from "@chemdraft/document-workflow-core";
import { atomDisplayLabel, layoutStoredModel3d, transformPointForObject } from "@chemdraft/layout-engine";
import { ensureRdkit } from "@chemdraft/rdkit-adapter";
import { describe, expect, it } from "vitest";
import { drawSmiles, relabel } from "../atomPull/atomPullTestKit";
import {
  applyChargeToolAtNativeAtom, attachSpin3dModelFromConformer, flattenSpunMolecule, normalizeCommittedDocument, readSpin3dModel,
  validSpin3dModelFor
} from "../documentWorkflow";
import { quatMultiply, quatNormalize, quatToViewMatrix, type Quaternion } from "../interaction/rotation3d";
import { Spin3dStereoReference, dropKeptDashedSingleWarning, omittedDativeContactStorageWarning } from "../interaction/spin3dStereo";
import { spinBondPairs } from "../interaction/spinFragmentPlacement";
import { medianBondLength2d, overlayScale } from "../interaction/spinOverlay";
import {
  DRAW_MODEL3D_VIEW_LABEL, drawModel3dView, prepareSpin3dFlatten, spin3dFlattenStatus, unrepresentableStereoNote,
  type DrawModel3dViewResult
} from "./drawView";
import {
  OCL, UPDATED_AT, axisTurn, documentWith, mirroredShape, moleculeIn, readCompound, recordFor, reversedRecord, storedDocument,
  storedShape, withRecord, type StoredShape
} from "./drawViewTestKit";
import { fakeShape } from "./liveModelTestKit";
import { model3dSessionSeed } from "./record";
import { twoZincCore } from "./zincTestKit";

const LIMIT = { timeout: 120_000 };
/** A picture to measure: every atom drawn, no perspective, no balls to hide one behind another. */
const MEASURED = { style: "wireframe", hydrogens: "all", perspective: 0 } as const;

function drawn(result: DrawModel3dViewResult): Extract<DrawModel3dViewResult, { status: "drawn" }> {
  if (result.status !== "drawn") throw new Error(result.reason);
  return result;
}

function draw(document: ChemDraftDocument, objectId: string, extra: Partial<Parameters<typeof drawModel3dView>[0]> = {}) {
  return ensureRdkit().then(rdkit => drawModel3dView({ document, objectId, rdkit, ocl: OCL, updatedAt: UPDATED_AT, ...extra }));
}

const recordOf = (molecule: MoleculeObject) => {
  const read = readModel3d(molecule);
  if (read.status !== "current") throw new Error(read.status === "none" ? "no model" : read.reason);
  return read.model as Model3dRecordV1;
};

/** Where the page paints each drawn atom of a stored model, by atom id: every one, as neither style nor hydrogens moves an atom. */
function paintedAtoms(molecule: MoleculeObject, record: Model3dRecordV1): Map<string, { x: number; y: number }> {
  const layout = layoutStoredModel3d(molecule, { ...record, settings: { ...record.settings, style: "wireframe", hydrogens: "all" } });
  if (!layout) throw new Error("the model is not drawn");
  return new Map(layout.atoms.flatMap(atom => {
    const id = record.atoms[Number(atom.id)]?.id;
    return id === undefined ? [] : [[id, { x: atom.x, y: atom.y }] as const];
  }));
}

const onPage = (molecule: MoleculeObject, atom: { x: number; y: number }) => transformPointForObject(molecule, atom);
const pageCentroid = (molecule: MoleculeObject) => {
  const sum = molecule.atoms.reduce((total, atom) => ({ x: total.x + atom.x, y: total.y + atom.y }), { x: 0, y: 0 });
  return onPage(molecule, { x: sum.x / molecule.atoms.length, y: sum.y / molecule.atoms.length });
};
const middleOf = (points: readonly { x: number; y: number }[]) => points.reduce(
  (sum, point) => ({ x: sum.x + point.x / points.length, y: sum.y + point.y / points.length }), { x: 0, y: 0 });
const turned = (shape: StoredShape, turn: Quaternion) => quatNormalize(quatMultiply(turn, shape.rotation));
function tilt(molecule: MoleculeObject, axis: "x" | "y", degrees: number): MoleculeObject {
  const flat = moleculeBeforeTilt(molecule);
  const middle = flat.atoms.reduce((sum, atom) => ({ x: sum.x + atom.x / flat.atoms.length, y: sum.y + atom.y / flat.atoms.length }), { x: 0, y: 0 });
  const angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  return withFlatDrawingOfTilt(molecule, {
    ...molecule, transform: { scaleX: 1, scaleY: 1, rotationDegrees: 0, ...molecule.transform,
      tiltXDegrees: axis === "x" ? degrees : 0, tiltYDegrees: axis === "y" ? degrees : 0 },
    atoms: molecule.atoms.map(atom => {
      const distance = axis === "x" ? atom.y - middle.y : atom.x - middle.x;
      return { ...atom, ...(axis === "x" ? { y: middle.y + distance * cos } : { x: middle.x + distance * cos }), z: distance * sin };
    })
  });
}

describe("the same drawing as Spin 3D", () => {
  it("from the same shape and angle: atoms, bonds, stored molfile, crossings and Spin 3D's own record", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "C[C@@H](O)C(=O)N[C@@H](C)c1ccc2ccccc2c1");
    const shape = await storedShape(drawing);
    // The model shown at another size than the drawing: Spin 3D's scale is the drawing's, and so is this one's.
    for (const [turn, size] of [[axisTurn([0, 1, 0], 50), 2.5], [axisTurn([1, 0.4, 0], -75), 0.4]] as const) {
      const { document, molecule, record } = storedDocument(drawing, shape, { turn, unitsPerAngstrom: shape.unitsPerAngstrom * size });
      const result = drawn(await draw(document, molecule.id));

      // Spin 3D's release, as MainWindow's flattenSpinView runs it, on the record's shape at the record's angle.
      const warnings: string[] = [];
      const molfile = stereoPerceptionMolfile(molecule, warnings);
      dropKeptDashedSingleWarning(molecule, warnings);
      const perAtom = OCL.perceiveStereoCentersFromMolfile(molfile);
      const stereoCenterAtomIds = new Set(molecule.atoms.flatMap((atom, index) => perAtom[index]?.isStereoCenter ? [atom.id] : []));
      const stereoReference = new Spin3dStereoReference(rdkit, molecule);
      const { coords } = model3dSessionSeed(molecule, record);
      const quat = turned(shape, turn);
      // MainWindow's spinPlacementFor for a fresh session: the drawing's middle, its bond length.
      const points = molecule.atoms.map(({ x, y }) => ({ x, y }));
      const placement = {
        centerX: points.reduce((sum, p) => sum + p.x, 0) / points.length,
        centerY: points.reduce((sum, p) => sum + p.y, 0) / points.length,
        scale: overlayScale(points, coords, spinBondPairs(molecule).chemicalBondPairs)
      };
      const outcome = flattenSpunMolecule(document, molecule.id, coords, quatToViewMatrix(quat), {
        placement, stereoCenterAtomIds, perceiveStereo: OCL.perceiveStereoCentersFromMolfile,
        perceiveDoubleBondStereo: OCL.perceiveDoubleBondStereoFromMolfile, stereoReference
      });
      expect(outcome.status, outcome.refusalReasons.join(" ")).toBe("committed");
      const spun = attachSpin3dModelFromConformer(outcome.document, molecule.id, {
        coords3d: outcome.depictionCoords3d ?? coords, orientation: quat, engine: record.engine
      });

      const ours = moleculeIn(result.document, molecule.id), theirs = moleculeIn(spun, molecule.id);
      expect(ours.atoms.map(atom => atom.id)).toEqual(theirs.atoms.map(atom => atom.id));
      expect(ours.atoms).toEqual(theirs.atoms);
      expect(ours.bonds).toEqual(theirs.bonds);
      expect({ x: ours.x, y: ours.y, width: ours.width, height: ours.height })
        .toEqual({ x: theirs.x, y: theirs.y, width: theirs.width, height: theirs.height });
      expect(ours.structure).toBe(theirs.structure);
      expect(result.document.pages[0]!.crossings).toEqual(spun.pages[0]!.crossings);
      const { updatedAt: _ours, orientation: ourTurn, ...ourSpin } = readSpin3dModel(ours)!;
      const { updatedAt: _theirs, orientation: theirTurn, ...theirSpin } = readSpin3dModel(theirs)!;
      expect(ourSpin).toEqual(theirSpin);
      // The same turn; ours went through the stored view's normalization, so the last digit may differ.
      for (const axis of ["w", "x", "y", "z"] as const) expect(ourTurn[axis]).toBeCloseTo(theirTurn[axis], 12);
      expect(validSpin3dModelFor(ours)).toBeDefined();

      // The preparation is MainWindow's: the same centers and readers.
      const prepared = prepareSpin3dFlatten(molecule, OCL);
      expect(prepared.stereoCenterAtomIds).toEqual(stereoCenterAtomIds);
      expect(prepared.notes).toEqual(warnings);
      expect(result.label).toBe(DRAW_MODEL3D_VIEW_LABEL);
    }
  });

  it("writes Spin 3D's status line in plain words, never a warning's code", () => {
    type Warnings = Parameters<typeof spin3dFlattenStatus>[0];
    const warnings = [
      { code: "perspective-cleanup", message: "" }, { code: "degenerate-drawn-parity", message: "" },
      { code: "degenerate-drawn-parity", message: "" }, { code: "ez-edge-on", message: "" }
    ] as Warnings;
    const kinds = ["allene", "atropisomer"] as const;
    const dashed = "V2000 has no coordination bond type: …";
    const edgeOn = "note: a double bond is seen almost edge-on, so its E/Z is hard to read";
    const stereoNote = ` — note: ${kinds.join(" & ")} stereochemistry isn't captured by the flat drawing (kept in the 3D model; lost on export or a structural edit)`;
    expect(spin3dFlattenStatus(warnings, [unrepresentableStereoNote(kinds), dashed]))
      .toBe(`Flattened to a 2D perspective — ${edgeOn}${stereoNote} — ${dashed}`);
    // Nothing for the user to know: only what was done. The old drawing's degenerate parity says nothing of the new one.
    expect(spin3dFlattenStatus(warnings.slice(0, 3), [unrepresentableStereoNote([]), undefined])).toBe("Flattened to a 2D perspective");
    // Counts where there are several; the stored copy's own sentence, said once even when a note says it too.
    const several = [
      { code: "ez-edge-on", message: "" }, { code: "ez-edge-on", message: "" }, { code: "ambiguous-crossing-depth", message: "" },
      { code: "cyclic-depth", message: "" }, { code: "stored-structure-lossy", message: dashed }
    ] as Warnings;
    expect(spin3dFlattenStatus(several, [dashed], { done: "Drew the 3D view as a new drawing" })).toBe(
      "Drew the 3D view as a new drawing — note: 2 double bonds are seen almost edge-on, so their E/Z is hard to read; " +
      "it is unclear which of two crossing bonds is in front; the crossing bonds can't all be layered front to back from this " +
      `angle; a slight turn may help — ${dashed}`);
    expect(spin3dFlattenStatus([{ code: "ambiguous-crossing-depth", message: "" }, { code: "ambiguous-crossing-depth", message: "" }] as Warnings, []))
      .toBe("Flattened to a 2D perspective — note: at 2 crossings it is unclear which bond is in front");
    for (const status of [spin3dFlattenStatus(several, []), spin3dFlattenStatus(warnings, [])]) {
      expect(status).not.toMatch(/ez-edge-on|crossing-depth|cyclic-depth|stored-structure-lossy|degenerate|warning\(s\)/);
    }
  });

  it("names a dashed bond the stored copy leaves out, as Spin 3D does", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const base = relabel(drawSmiles(rdkit, "C/C=C/CN"), { 4: "NH3" });
    const nh3 = base.atoms[4]!.id, carbon = base.atoms[3]!.id;
    const drawing = { ...base, bonds: base.bonds.map(bond => [bond.fromAtomId, bond.toAtomId].sort().join() === [nh3, carbon].sort().join()
      ? { ...bond, display: { bondStyle: "dashed" as const } } : bond) };
    const shape = await storedShape(drawing);
    const { document, molecule } = storedDocument(drawing, shape, { turn: axisTurn([1, 0, 0], 45) });
    const result = drawn(await draw(document, molecule.id));
    const reference = new Spin3dStereoReference(rdkit, molecule);
    expect(result.notes).toContain(omittedDativeContactStorageWarning(molecule, reference.omittedContact!));
    expect(result.statusLine).toContain(" — V2000 has no coordination bond type");
  });
});

describe("size and place", () => {
  it("alone, the model is replaced where it stands, at the drawing's bond length", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "CC(=O)Nc1ccc(O)cc1");
    const shape = await storedShape(drawing);
    for (const rotation of [0, 35]) {
      const turnedDrawing = { ...drawing, rotation };
      // Shown at the drawing's own size and without perspective, the new drawing lies on the model atom for atom.
      const { document, molecule, record } = storedDocument(turnedDrawing, shape,
        { turn: axisTurn([0.3, 1, 0], 60), show: "3d", offset: { x: 140, y: -60 }, settings: MEASURED });
      const painted = paintedAtoms(molecule, record);
      const next = moleculeIn(drawn(await draw(document, molecule.id)).document, molecule.id);
      expect(next.rotation).toBe(rotation);
      for (const atom of next.atoms) {
        const at = onPage(next, atom), model = painted.get(atom.id)!;
        expect(Math.hypot(at.x - model.x, at.y - model.y), `${atom.id} at ${rotation}°`).toBeLessThan(0.05);
      }
    }
  });

  it("alone, the drawing's middle lands on the middle of the model as painted, perspective included", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "CC(=O)Nc1ccc(OC)cc1");
    const shape = await storedShape(drawing);
    for (const [perspective, rotation] of [[undefined, 0], [undefined, 40], [1, 0], [1, -25]] as const) {
      const settings = perspective === undefined ? {} : { perspective };
      const { document, molecule, record } = storedDocument({ ...drawing, rotation }, shape,
        { turn: axisTurn([1, 0.5, 0], 70), show: "3d", offset: { x: 60, y: 40 }, settings });
      const seen = middleOf([...paintedAtoms(molecule, record).values()]);
      const next = moleculeIn(drawn(await draw(document, molecule.id)).document, molecule.id);
      const landed = pageCentroid(next);
      expect(Math.hypot(landed.x - seen.x, landed.y - seen.y), `perspective ${perspective ?? "default"} at ${rotation}°`)
        .toBeLessThan(0.02);
      // The test can tell: at full perspective the middle seen is not the middle without it.
      if (perspective === 1) {
        const flat = middleOf([...paintedAtoms(molecule, { ...record, settings: { ...record.settings, perspective: 0 } }).values()]);
        expect(Math.hypot(flat.x - seen.x, flat.y - seen.y)).toBeGreaterThan(0.1);
      }
    }
  });

  it("beside the drawing, it takes the old drawing's place, turned or not", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "C[C@H](N)C(=O)O");
    const shape = await storedShape(drawing);
    for (const rotation of [0, -120]) {
      const { document, molecule } = storedDocument({ ...drawing, rotation }, shape,
        { turn: axisTurn([1, 0, 0], 70), show: "both", offset: { x: 90, y: 30 } });
      const next = moleculeIn(drawn(await draw(document, molecule.id)).document, molecule.id);
      const [was, is] = [pageCentroid(molecule), pageCentroid(next)];
      expect(Math.hypot(was.x - is.x, was.y - is.y), `${rotation}°`).toBeLessThan(0.02);
      // Face-on bonds keep the drawing's length; a turned view only shortens them.
      const pairs = spinBondPairs(next).chemicalBondPairs;
      expect(Math.max(...pairs.map(([a, b]) => Math.hypot(next.atoms[a]!.x - next.atoms[b]!.x, next.atoms[a]!.y - next.atoms[b]!.y))))
        .toBeLessThan(medianBondLength2d(molecule.atoms, pairs) * 1.1);
    }
  });

  it("keeps the old drawing's bond length whatever size the model is shown at, and the model keeps its size and place", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    // Flat, so face-on its bonds are drawn at full length.
    const flat = drawSmiles(rdkit, "O=C(O)c1ccc(cc1)C=O");
    const shape = await storedShape(flat);
    const turn = axisTurn([0.2, 1, 0], 35);
    for (const show of ["3d", "both"] as const) {
      const seen: Record<string, { x: number; y: number }[]> = {};
      for (const size of [0.3, 0.5, 1, 2, 3.5]) {
        for (const [name, angle] of [["face-on", undefined], ["turned", turn]] as const) {
          const { document, molecule, record } = storedDocument(flat, shape,
            { show, turn: angle, unitsPerAngstrom: shape.unitsPerAngstrom * size, offset: { x: 30, y: -20 } });
          const result = drawn(await draw(document, molecule.id));
          const next = moleculeIn(result.document, molecule.id);
          const pairs = spinBondPairs(next).chemicalBondPairs;
          const label = `${show}, ×${size}, ${name}`;
          if (name === "face-on") {
            expect(medianBondLength2d(next.atoms, pairs) / medianBondLength2d(molecule.atoms, pairs), label).toBeCloseTo(1, 1);
          }
          // The same drawing at every size: beside the drawing in the same place; alone, centered where the model is.
          const middle = pageCentroid(next);
          const shapeOf = next.atoms.map(atom => show === "3d" ? { x: atom.x - middle.x, y: atom.y - middle.y } : { x: atom.x, y: atom.y });
          const first = (seen[name] ??= shapeOf);
          shapeOf.forEach((point, index) => {
            expect(Math.hypot(point.x - first[index]!.x, point.y - first[index]!.y), `${label}, atom ${index}`).toBeLessThan(1e-6);
          });
          // Switched to 3D, the model is the same size in the same place.
          const before = paintedAtoms(molecule, { ...record, show: "3d" });
          const after = paintedAtoms(next, { ...recordOf(next), show: "3d" });
          for (const [id, point] of after) {
            expect(Math.hypot(point.x - before.get(id)!.x, point.y - before.get(id)!.y), `${label}, ${id}`).toBeLessThan(0.03);
          }
        }
      }
    }
  });

  it("drawing twice in a row moves nothing", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "C[C@@H](O)C(=O)N[C@@H](C)c1ccccc1");
    const shape = await storedShape(drawing);
    for (const [show, size] of [["3d", 0.5], ["both", 2]] as const) {
      const { document, molecule } = storedDocument(drawing, shape,
        { show, turn: axisTurn([1, 0.6, 0.2], 65), unitsPerAngstrom: shape.unitsPerAngstrom * size, offset: { x: -40, y: 25 } });
      const once = normalizeCommittedDocument(drawn(await draw(document, molecule.id)).document);
      const first = moleculeIn(once, molecule.id);
      const twice = moleculeIn(drawn(await draw(once, molecule.id)).document, molecule.id);
      expect(twice.bonds).toEqual(first.bonds);
      twice.atoms.forEach((atom, index) => {
        const was = first.atoms[index]!;
        expect(Math.hypot(atom.x - was.x, atom.y - was.y), `${show}, ${atom.id}`).toBeLessThan(0.01);
      });
    }
  });

  it("follows a drawing turned, flipped, scaled and tilted since the model was stored", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    // No wedges, so a flip keeps the model current.
    const drawing = drawSmiles(rdkit, "CC(=O)Nc1ccc(OC)cc1");
    const shape = await storedShape(drawing);
    const { document, molecule } = storedDocument(drawing, shape, { turn: axisTurn([0, 1, 0], 40), show: "3d", settings: MEASURED });
    const middle = moleculeGeometryFromAtoms(molecule.atoms);
    const cx = middle.x + middle.width / 2, cy = middle.y + middle.height / 2;
    const angle = 40 * Math.PI / 180;
    // Turned 40°, scaled 1.3, flipped left to right, and foreshortened top to bottom as a tilt does.
    const atoms = molecule.atoms.map(atom => {
      const dx = atom.x - cx, dy = atom.y - cy;
      const x = 1.3 * (Math.cos(angle) * dx - Math.sin(angle) * dy), y = 1.3 * (Math.sin(angle) * dx + Math.cos(angle) * dy);
      return { ...atom, x: cx - x, y: cy + 0.85 * y };
    });
    const moved = normalizeCommittedDocument(applyPatch(document, {
      op: "updateObject", objectId: molecule.id, changes: { atoms, ...moleculeGeometryFromAtoms(atoms) }
    }));
    const changed = moleculeIn(moved, molecule.id);
    expect(readModel3d(changed).status).toBe("current");
    const painted = paintedAtoms(changed, recordOf(changed));
    const next = moleculeIn(drawn(await draw(moved, molecule.id)).document, molecule.id);
    // The model as the page turned it, drawn at the drawing's bond length: the same figure, centered on it.
    const seen = middleOf([...painted.values()]), landed = pageCentroid(next);
    const from = next.atoms.map(atom => ({ x: atom.x - landed.x, y: atom.y - landed.y }));
    const to = next.atoms.map(atom => ({ x: painted.get(atom.id)!.x - seen.x, y: painted.get(atom.id)!.y - seen.y }));
    const k = from.reduce((sum, p, i) => sum + p.x * to[i]!.x + p.y * to[i]!.y, 0) / from.reduce((sum, p) => sum + p.x * p.x + p.y * p.y, 0);
    expect(Math.hypot(landed.x - seen.x, landed.y - seen.y)).toBeLessThan(0.02);
    from.forEach((p, i) => expect(Math.hypot(k * p.x - to[i]!.x, k * p.y - to[i]!.y), next.atoms[i]!.id).toBeLessThan(0.05));
  });
});

describe("the model held on the new drawing", () => {
  it("keeps its shape, settings and later keys, shows the drawing, and shows the same angle in the same place in 3D", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "O[C@@H]1CCCC[C@H]1N");
    const shape = await storedShape(drawing);
    for (const [rotation, show] of [[0, "3d"], [25, "both"], [-70, "3d"]] as const) {
      const extra = { "chemdraft.model3d.later": { kept: [1, "two"] } };
      const { document, molecule, record } = storedDocument({ ...drawing, rotation }, shape,
        { turn: axisTurn([1, 1, 0], 110), show, offset: { x: -50, y: 80 }, settings: MEASURED, extra });
      const result = drawn(await draw(document, molecule.id));
      const next = moleculeIn(result.document, molecule.id);
      const stored = recordOf(next);
      expect(stored).toMatchObject({
        show: "2d", atoms: record.atoms, bonds: record.bonds, coords3d: record.coords3d, settings: record.settings, engine: record.engine,
        updatedAt: UPDATED_AT, ...extra
      });
      // Switched to 3D, the model stands where it stood, at the same angle.
      const before = paintedAtoms(molecule, { ...record, show: "3d" });
      const after = paintedAtoms(next, { ...stored, show: "3d" });
      expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
      for (const [id, point] of after) {
        expect(Math.hypot(point.x - before.get(id)!.x, point.y - before.get(id)!.y), `${id} at ${rotation}°`).toBeLessThan(0.03);
      }
      // Spin 3D's record is current, so its rotate handles go on from this shape.
      const spin = validSpin3dModelFor(next)!;
      expect(spin.atomIds).toEqual(next.atoms.map(atom => atom.id));
      // The window's check on what it installs passes.
      expect(() => result.verify(normalizeCommittedDocument(result.document))).not.toThrow();
    }
  });

  it("uses a model handed in (a live view's) instead of the stored one", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "C[C@H](O)CC=C");
    const shape = await storedShape(drawing);
    const { document, molecule } = storedDocument(drawing, shape);
    const live = recordFor(molecule, shape, { turn: axisTurn([0, 1, 0], 120) });
    const next = moleculeIn(drawn(await draw(document, molecule.id, { record: live })).document, molecule.id);
    const q = recordOf(next).view.rotation, want = turned(shape, axisTurn([0, 1, 0], 120));
    expect(Math.abs(q.w * want.w + q.x * want.x + q.y * want.y + q.z * want.z)).toBeCloseTo(1, 6);
  });
});

describe("atoms matched by id", () => {
  it("a record holding its atoms in another order gives the identical drawing", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "C[C@@H](O)C(=O)N[C@@H](C)c1ccccc1");
    const shape = await storedShape(drawing);
    for (const [show, rotation] of [["3d", 0], ["both", 30], ["3d", -60]] as const) {
      const { document, molecule, record } = storedDocument({ ...drawing, rotation }, shape,
        { show, turn: axisTurn([0.4, 1, 0.1], 75), offset: { x: 50, y: -30 } });
      const reversed = reversedRecord(molecule, record);
      // Every drawn atom has another place in the list, so a match by position would draw another molecule.
      const drawnIds = (atoms: Model3dRecordV1["atoms"]) => atoms.flatMap(atom => atom.id === undefined ? [] : [atom.id]);
      expect(drawnIds(reversed.atoms)).toEqual(drawnIds(record.atoms).reverse());
      const ours = moleculeIn(drawn(await draw(document, molecule.id)).document, molecule.id);
      const theirs = moleculeIn(drawn(await draw(withRecord(document, molecule.id, reversed), molecule.id)).document, molecule.id);
      expect(theirs.bonds).toEqual(ours.bonds);
      theirs.atoms.forEach((atom, index) => {
        const same = ours.atoms[index]!;
        expect(atom.id).toBe(same.id);
        expect(Math.hypot(atom.x - same.x, atom.y - same.y), `${show}, ${atom.id}`).toBeLessThan(1e-6);
      });
      // The model kept is the one handed in, in its own order.
      expect(recordOf(theirs).atoms).toEqual(reversed.atoms);
    }
  });
});

describe("a model of another stereoisomer is no view of the drawing", () => {
  const ANGLES = [
    axisTurn([0, 0, 1], 0), axisTurn([0, 1, 0], 60), axisTurn([1, 0, 0], 90), axisTurn([1, 1, 0], 130),
    axisTurn([0, 0, 1], 90), axisTurn([0, 1, 0], 180)
  ];
  const expectRefusedEverywhere = async (drawing: MoleculeObject, shape: StoredShape) => {
    for (const [index, turn] of ANGLES.entries()) {
      for (const show of ["3d", "both"] as const) {
        const { document, molecule } = storedDocument(drawing, shape, { turn, show });
        const result = await draw(document, molecule.id);
        if (result.status !== "refused") throw new Error(`drawn at angle ${index}, ${show}`);
        expect(result.document).toBe(document);
        // What is wrong is the model, and turning it can't help.
        expect(result.reason).toMatch(/^The 3D model doesn't match the drawing \(.*(stereo|geometry).*\)\. A new 3D model can be made from the drawing\.$/);
        expect(result.reason).not.toMatch(/Rotate|could not be drawn/);
        for (const atom of molecule.atoms) expect(result.reason).not.toContain(atom.id);
      }
    }
  };

  it("the enantiomer", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "C[C@H](N)C(=O)O");
    await expectRefusedEverywhere(drawing, mirroredShape(await storedShape(drawing)));
  });

  it("a diastereomer", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    // The same atoms in the same order, one center the other way round.
    const [drawing, epimer] = ["C[C@@H](O)[C@H](N)CC", "C[C@@H](O)[C@@H](N)CC"].map(smiles => drawSmiles(rdkit, smiles));
    expect(epimer!.atoms.map(atom => atom.id)).toEqual(drawing!.atoms.map(atom => atom.id));
    await expectRefusedEverywhere(drawing!, await storedShape(epimer!));
  });

  it("Z for a drawn E double bond", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const [drawing, other] = ["C/C=C/C(=O)O", "C/C=C\\C(=O)O"].map(smiles => drawSmiles(rdkit, smiles));
    await expectRefusedEverywhere(drawing!, await storedShape(other!));
  });
});

describe("refusals leave the document as it was", () => {
  it("no model, an outdated one, a damaged one, one that is not this molecule's, no molecule", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "C[C@H](O)CC");
    const shape = await storedShape(drawing);
    const { document, molecule, record } = storedDocument(drawing, shape);
    const expectRefused = async (doc: ChemDraftDocument, pattern: RegExp, extra: Partial<Parameters<typeof drawModel3dView>[0]> = {}, id = molecule.id) => {
      const result = await draw(doc, id, extra);
      if (result.status !== "refused") throw new Error("drawn");
      expect(result.document).toBe(doc);
      expect(result.reason).toMatch(pattern);
      // A plain sentence: no internal id, no prefix twice.
      for (const atom of molecule.atoms) expect(result.reason).not.toContain(atom.id);
      expect(result.reason).not.toMatch(/: The 3D model/);
    };
    await expectRefused(documentWith(drawing), /has no 3D model/);
    const edited = applyPatch(document, { op: "updateObject", objectId: molecule.id, changes: {
      atoms: molecule.atoms.map((atom, index) => index === 0 ? { ...atom, element: "N" } : atom)
    } });
    await expectRefused(edited, /no longer matches the drawing: Atoms, labels or charges changed.*A new 3D model can be made from the drawing\.$/);
    const damaged = applyPatch(document, { op: "updateObject", objectId: molecule.id, changes: {
      compatibility: { warnings: [], unknown: { [MODEL3D_KEY]: { ...record, settings: { ...record.settings, style: "sculpture" } } } }
    } });
    await expectRefused(damaged, /could not be read: unknown style "sculpture"/);
    const other = drawSmiles(rdkit, "CCCCO");
    await expectRefused(document, /^The 3D model no longer matches the drawing: .*A new 3D model can be made from the drawing\.$/,
      { record: recordFor(other, await storedShape(other)) });
    // Signed for this drawing, and yet another element at a drawn atom: named by element and number, never by id.
    const wrongElement = applyPatch(document, { op: "updateObject", objectId: molecule.id, changes: {
      compatibility: { warnings: [], unknown: { [MODEL3D_KEY]: { ...record, atoms: record.atoms.map(atom =>
        atom.id === molecule.atoms[0]!.id ? { ...atom, element: "N" } : atom) } } }
    } });
    await expectRefused(wrongElement, /^The 3D model is damaged: it has another element or charge for the drawn atom C1\. A new 3D model/);
    await expectRefused(document, /no molecule/, {}, "nothing-here");
  });

  it("a shape whose stereocenters lie flat: the model doesn't match the drawing, at any angle", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "C[C@@H](O)[C@H](N)CC");
    const shape = await storedShape(drawing);
    const flat = { ...shape, coords: shape.coords.map((value, index) => index % 3 === 2 ? 0 : value), hydrogens: new Float64Array(), hydrogenParents: [] };
    for (const turn of [axisTurn([0, 0, 1], 0), axisTurn([1, 0, 0], 70)]) {
      const { document, molecule } = storedDocument(drawing, flat, { turn });
      const result = await draw(document, molecule.id);
      if (result.status !== "refused") throw new Error("drawn");
      expect(result.document).toBe(document);
      expect(result.reason).toMatch(/^The 3D model doesn't match the drawing \(the stereocenter at C\d+ .*\)\. A new 3D model can be made/);
    }
  });

  it("a molecule with a metal: its model is shown, and no view of it is drawn", LIMIT, async () => {
    const zinc = twoZincCore();
    const copper = { ...zinc, atoms: zinc.atoms.map(atom => atom.element === "Zn" ? { ...atom, element: "Cu" } : atom) };
    for (const [drawing, metal] of [[zinc, "Zn"], [copper, "Cu"]] as const) {
      const placed = documentWith(drawing);
      const molecule = moleculeIn(placed, drawing.id);
      const index = new Map(molecule.atoms.map((atom, i) => [atom.id, i]));
      const document = withRecord(placed, molecule.id, buildModel3dRecord({
        molecule, coords3d: Array.from(fakeShape(molecule)),
        atoms: molecule.atoms.map(atom => ({ id: atom.id, element: atom.element === "NH3" ? "N" : atom.element,
          ...(atom.formalCharge ? { formalCharge: atom.formalCharge } : {}) })),
        bonds: molecule.bonds.map(bond => [index.get(bond.fromAtomId)!, index.get(bond.toAtomId)!, isDativeBond(bond) ? "dative" : bond.order] as Model3dBond),
        view: { rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 20, offset: { x: 0, y: 0 } }
      }));
      expect(readModel3d(moleculeIn(document, molecule.id)).status).toBe("current");
      const result = await draw(document, molecule.id);
      expect(result).toMatchObject({ status: "refused",
        reason: `The 3D view could not be drawn: a new drawing of a molecule with ${metal} isn't supported yet.` });
      expect(result.document).toBe(document);
    }
  });

  it("verify refuses a document that no longer holds the compound, or the model", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "C[C@H](O)CC=C");
    const { document, molecule } = storedDocument(drawing, await storedShape(drawing), { turn: axisTurn([0, 1, 0], 50) });
    const result = drawn(await draw(document, molecule.id));
    const present = normalizeCommittedDocument(result.document);
    expect(() => result.verify(present)).not.toThrow();
    // The center drawn the other way round.
    const next = moleculeIn(present, molecule.id);
    const flipped = normalizeCommittedDocument(applyPatch(present, { op: "updateObject", objectId: molecule.id, changes: {
      bonds: next.bonds.map(bond => bond.display?.bondStyle === "wedge" ? { ...bond, display: { bondStyle: "hashed" as const } }
        : bond.display?.bondStyle === "hashed" ? { ...bond, display: { bondStyle: "wedge" as const } } : bond)
    } }));
    expect(next.bonds.some(bond => bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed")).toBe(true);
    expect(() => result.verify(flipped)).toThrow();
    // The model gone from the new drawing.
    expect(() => result.verify(removeModel3d(present, molecule.id))).toThrow(/3D model would no longer fit/);
  });
});

describe("labels", () => {
  it("a typed OMe reads away from its bond on either side, and a side-dependent SCN keeps its meaning", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    for (const [smiles, at, label] of [["C[C@@H](O)CC", 2, "OMe"], ["CC(C)S", 3, "SCN"]] as const) {
      const drawing = relabel(drawSmiles(rdkit, smiles), { [at]: label });
      const shape = await storedShape(drawing);
      const sides = new Set<string>();
      for (const degrees of [0, 180]) {
        const { document, molecule } = storedDocument(drawing, shape, { turn: axisTurn([0, 0, 1], degrees) });
        const next = moleculeIn(drawn(await draw(document, molecule.id)).document, molecule.id);
        expect(readCompound(rdkit, next)).toEqual(readCompound(rdkit, molecule));
        expect(next.atoms[at]!.labelBondSide).toEqual(molecule.atoms[at]!.labelBondSide);
        expect(readModel3d(next).status).toBe("current");
        const atom = next.atoms[at]!;
        const bond = next.bonds.find(b => b.fromAtomId === atom.id || b.toAtomId === atom.id)!;
        const neighbor = next.atoms.find(a => a.id === (bond.fromAtomId === atom.id ? bond.toAtomId : bond.fromAtomId))!;
        const shown = atomDisplayLabel(atom, next.bonds, undefined, next.atoms)!;
        const right = neighbor.x > atom.x + 0.001;
        sides.add(right ? "right" : "left");
        // The letters its bond meets face the bond: "MeO" with the bond on the right, "OMe" on the left.
        if (label === "OMe") expect(shown).toBe(right ? "MeO" : "OMe");
        else expect(shown).toBe(right ? "NCS" : "SCN");
      }
      expect(sides.size, label).toBe(2);
    }
  });
});

describe("what Spin 3D's flatten carries, through this function", () => {
  it("a charge mark stays with its atom, at its distance", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const plain = documentWith(drawSmiles(rdkit, "C[C@H](N)C(=O)O"));
    const base = moleculeIn(plain, plain.pages[0]!.objects[0]!.id);
    const oxygen = base.atoms[5]!;
    const charged = normalizeCommittedDocument(applyChargeToolAtNativeAtom(plain, { kind: "charge", charge: -1 },
      { kind: "atom", objectId: base.id, atomId: oxygen.id, distanceToPointer: 0 }));
    const chargedMolecule = moleculeIn(charged, base.id);
    const shape = await storedShape(chargedMolecule);
    const document = withRecord(charged, base.id, recordFor(chargedMolecule, shape, { turn: axisTurn([0, 1, 0], 70) }));
    const mark = document.pages[0]!.objects.find(object => object.type === "electron-mark")!;
    expect(mark).toBeDefined();
    const result = drawn(await draw(document, base.id));
    const next = moleculeIn(result.document, base.id);
    const carried = result.document.pages[0]!.objects.find(object => object.id === mark.id);
    if (carried?.type !== "electron-mark" || mark.type !== "electron-mark") throw new Error("the mark is gone");
    expect(carried.anchor).toMatchObject({ kind: "atom", objectId: base.id, atomId: oxygen.id });
    const distance = (m: typeof mark, molecule: MoleculeObject) => {
      const atom = onPage(molecule, molecule.atoms.find(a => a.id === oxygen.id)!);
      return Math.hypot(m.x + m.width / 2 - atom.x, m.y + m.height / 2 - atom.y);
    };
    expect(distance(carried, next)).toBeCloseTo(distance(mark, moleculeIn(document, base.id)), 6);
    expect(readCompound(rdkit, next)).toEqual(readCompound(rdkit, moleculeIn(document, base.id)));
  });

  it("a mechanism arrow keeps its atom anchors, which now name the new atoms", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "CC(=O)OC");
    const arrow: MechanismArrowObject = {
      id: "arrow", type: "mechanism-arrow", arrowKind: "full-headed", rotation: 0, style: {}, x: 0, y: 0, width: 10, height: 10,
      controlPoints: [], warnings: [],
      source: { kind: "atom", objectId: drawing.id, atomId: drawing.atoms[2]!.id },
      target: { kind: "atom", objectId: drawing.id, atomId: drawing.atoms[1]!.id }
    };
    const shape = await storedShape(drawing);
    const { document, molecule } = storedDocument(drawing, shape, { turn: axisTurn([1, 0, 0], 60) }, [arrow]);
    const result = drawn(await draw(document, molecule.id));
    const after = result.document.pages[0]!.objects.find(object => object.id === "arrow");
    expect(after).toEqual(document.pages[0]!.objects.find(object => object.id === "arrow"));
    const next = moleculeIn(result.document, molecule.id);
    expect(next.atoms.map(atom => atom.id)).toContain(arrow.source.kind === "atom" ? arrow.source.atomId : "");
    expect(next.atoms).not.toEqual(molecule.atoms);
  });

  it("a polymer bracket keeps the atoms it encloses, or the view is refused with the bracket's reason", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const opened = normalizeCommittedDocument(openChemDraftPayload(`<CDXML>
      <page id="1" BoundingBox="0 0 612 792">
        <fragment id="10">
          <n id="11" Element="9" p="330 300"/>
          <n id="12" Element="6" p="300 300"/>
          <n id="13" Element="17" p="285 274"/>
          <n id="14" Element="35" p="285 326"/>
          <b id="15" B="11" E="12" Order="1"/>
          <b id="16" B="12" E="13" Order="1" Display="WedgeBegin"/>
          <b id="17" B="12" E="14" Order="1"/>
        </fragment>
        <graphic id="20" GraphicType="Bracket" BracketType="Square" BoundingBox="273 310 280 260"/>
        <graphic id="21" GraphicType="Bracket" BracketType="Square" BoundingBox="310 260 317 310"/>
        <bracketedgroup id="30" BracketedObjectIDs="12 13" BracketUsage="SRU" SRULabel="n">
          <bracketattachment id="31" GraphicID="20"><crossingbond id="32" BondID="17" InnerAtomID="12"/></bracketattachment>
          <bracketattachment id="33" GraphicID="21"><crossingbond id="34" BondID="15" InnerAtomID="12"/></bracketattachment>
        </bracketedgroup>
      </page>
    </CDXML>`).document!);
    const molecule = opened.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
    const shape = await storedShape(molecule);
    const members = (doc: ChemDraftDocument) => {
      const { objects } = doc.pages[0]!;
      const { members: found, unresolved } = resolveRepeatUnitAtomMembership(objects.filter(object => object.type === "bracket"), objects,
        { atomPosition: transformPointForObject });
      return JSON.stringify([found.map(member => member.atomIds), unresolved]);
    };
    const outcomes = new Set<string>();
    for (const degrees of [0, 30, 90, 150, 200, 260]) {
      const document = withRecord(opened, molecule.id, recordFor(molecule, shape, { turn: axisTurn([0, 1, 0.3], degrees) }));
      const result = await draw(document, molecule.id);
      if (result.status === "refused") {
        expect(result.document).toBe(document);
        expect(result.reason).toMatch(/polymer bracket|stereo|chemistry/);
        outcomes.add("refused");
        continue;
      }
      outcomes.add("drawn");
      expect(members(result.document)).toBe(members(document));
      expect(readCompound(rdkit, moleculeIn(result.document, molecule.id))).toEqual(readCompound(rdkit, molecule));
    }
    expect(outcomes.has("drawn")).toBe(true);
  });

  it("crossings: depth decides which bond is in front, and old overrides of this molecule go", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "C12C3C4C1C5C2C3C45");
    const shape = await storedShape(drawing);
    const { document: stored, molecule } = storedDocument(drawing, shape, { turn: axisTurn([1, 1, 0.2], 35) });
    const [b0, b1] = molecule.bonds;
    const stale = { bonds: [{ objectId: molecule.id, bondId: b0!.id }, { objectId: molecule.id, bondId: b1!.id }], front: { objectId: molecule.id, bondId: b0!.id } };
    const document = { ...stored, pages: [{ ...stored.pages[0]!, crossings: [stale] }, ...stored.pages.slice(1)] } as ChemDraftDocument;
    const result = drawn(await draw(document, molecule.id));
    const { crossings } = result.document.pages[0]!;
    expect(crossings.length).toBeGreaterThan(0);
    expect(crossings).not.toContainEqual(stale);
    for (const crossing of crossings) expect(crossing.bonds.every(ref => ref.objectId === molecule.id)).toBe(true);
  });

  it("the page's edge: a drawing that would fall off the page is kept on it", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const base = drawSmiles(rdkit, "CC(=O)Nc1ccc(O)cc1");
    const page = documentWith(base).pages[0]!;
    const shift = page.width - 40 - Math.max(...base.atoms.map(atom => atom.x));
    const drawing = { ...base, x: base.x + shift, atoms: base.atoms.map(atom => ({ ...atom, x: atom.x + shift })) };
    const shape = await storedShape(drawing);
    const { document, molecule } = storedDocument(drawing, shape, { show: "3d", offset: { x: 300, y: 0 }, turn: axisTurn([0, 1, 0], 30) });
    const next = moleculeIn(drawn(await draw(document, molecule.id)).document, molecule.id);
    const frame = moleculeGeometryFromAtoms(next.atoms);
    expect(frame.x).toBeGreaterThanOrEqual(0);
    expect(frame.x + frame.width).toBeLessThanOrEqual(page.width + 1e-6);
  });
});


describe("a tilted source drawing", () => {
  it("draws the same view as the untilted drawing, drops the old flat drawing and keeps a current model", LIMIT, async () => {
    const drawing = { ...drawSmiles(await ensureRdkit(), "C/C=C/C"), rotation: 30 };
    const shape = await storedShape(drawing);
    const stored = storedDocument(drawing, shape, { show: "3d" });
    const tilted = tilt(stored.molecule, "y", 60);
    expect(readModel3d(tilted).status).toBe("current");
    const document = applyPatch(stored.document, { op: "updateObject", objectId: stored.molecule.id, changes: {
      atoms: tilted.atoms, x: tilted.x, y: tilted.y, width: tilted.width, height: tilted.height,
      transform: tilted.transform, compatibility: tilted.compatibility
    } });
    const result = drawn(await draw(document, stored.molecule.id));
    const expected = drawn(await draw(stored.document, stored.molecule.id));
    const next = moleculeIn(result.document, stored.molecule.id), plain = moleculeIn(expected.document, stored.molecule.id);
    expect(next.atoms).toEqual(plain.atoms);
    expect(next.bonds).toEqual(plain.bonds);
    expect(next.compatibility?.unknown[flatDrawingKey]).toBeUndefined();
    expect(isTilted(next)).toBe(false);
    expect(readModel3d(next).status).toBe("current");
    expect(recordOf(next).graphSignature).toBe(recordOf(plain).graphSignature);
    result.verify(result.document);
  });
});

/**
 * F–C(Cl)=C=C(Br)–C, the F on a wedge (it marks the allene's axis), and the last carbon at the head of a chain of
 * `links` carbons each bearing a typed Ts. With 85 links: 177 drawn atoms, 942 atoms and 1,026 bonds written out.
 */
function alleneOnTsylChain(links: number): MoleculeObject {
  const atom = (id: string, element: string, x: number, y: number, extra: object = {}) => ({ id, element, x, y, formalCharge: 0, ...extra });
  const atoms: MoleculeObject["atoms"] = [atom("c1", "C", 100, 200), atom("f", "F", 83, 170), atom("cl", "Cl", 83, 230),
    atom("c2", "C", 134, 200), atom("c3", "C", 168, 200), atom("br", "Br", 185, 170)];
  const bonds: MoleculeObject["bonds"] = [{ id: "c1-f", fromAtomId: "c1", toAtomId: "f", order: "single", display: { bondStyle: "wedge" } },
    { id: "c1-cl", fromAtomId: "c1", toAtomId: "cl", order: "single" }, { id: "c1-c2", fromAtomId: "c1", toAtomId: "c2", order: "double" },
    { id: "c2-c3", fromAtomId: "c2", toAtomId: "c3", order: "double" }, { id: "c3-br", fromAtomId: "c3", toAtomId: "br", order: "single" }];
  for (let link = 0; link <= links; link += 1) {
    const x = 185 + 30 * link, y = link % 2 ? 200 : 230;
    atoms.push(atom(`k${link}`, "C", x, y));
    bonds.push({ id: `k${link}-before`, fromAtomId: link ? `k${link - 1}` : "c3", toAtomId: `k${link}`, order: "single" });
    if (link === 0) continue;
    atoms.push(atom(`t${link}`, "Ts", x, y + (link % 2 ? -34 : 34), { labelLiteral: true }));
    bonds.push({ id: `k${link}-t`, fromAtomId: `k${link}`, toAtomId: `t${link}`, order: "single" });
  }
  return { id: "chain", type: "molecule", x: 80, y: 160, width: 30 * links + 120, height: 110, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds };
}

/** A record of the drawing lying flat: enough for the checks that come before any shape is read. */
function flatShape(molecule: MoleculeObject): StoredShape {
  return {
    coords: Float64Array.from(molecule.atoms.flatMap(({ x, y }) => [x / 22, -y / 22, 0])), hydrogens: new Float64Array(0),
    hydrogenParents: [], standInAtoms: molecule.atoms.flatMap((atom, index) => atom.element === "Ts" ? [index] : []),
    rotation: { x: 0, y: 0, z: 0, w: 1 }, unitsPerAngstrom: 22
  };
}

describe("a drawing whose groups written out are past what the axis check can read", () => {
  it("is the specified allene axis it looks like while it is small", LIMIT, async () => {
    const molecule = alleneOnTsylChain(1);
    expect(prepareSpin3dFlatten(molecule, OCL).unrepresentableStereoKinds).toEqual(["allene"]);
  });

  it("says its axes could not be checked, never that it has none", () => {
    const molecule = alleneOnTsylChain(85);
    expect(molecule.atoms).toHaveLength(177);
    const kinds = prepareSpin3dFlatten(molecule, OCL).unrepresentableStereoKinds;
    expect(kinds).toEqual(["unchecked"]);
    expect(unrepresentableStereoNote(kinds)).toContain("could not be checked");
  });

  it("is not drawn from a 3D view while a wedge may specify an axis, and says why", LIMIT, async () => {
    const molecule = alleneOnTsylChain(85);
    const stored = storedDocument(molecule, flatShape(molecule));
    const result = await draw(stored.document, molecule.id);
    expect(result.status).toBe("refused");
    expect(result.status === "refused" && result.reason).toContain("allene or biaryl axis");
  });
});
