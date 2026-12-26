// Draw 3D View's chemistry beyond drawView.test.ts: a specified stereo axis is refused, an unspecified one beside a real
// wedged stereocenter is drawn; Draw 3D View of a stored Spin 3D shape and Spin 3D's own reopen and flatten at the same
// angle give the same drawing; and a refusal's words name atoms only where an id stands as one, and say plainly when
// something failed inside the app.
import { applyPatch, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { atomPullStandIns } from "../atomPull/engineInput";
import { drawSmiles } from "../atomPull/atomPullTestKit";
import { placeHydrogensOnShape } from "../chemistry3d/hydrogens";
import {
  attachSpin3dModelFromConformer, flattenSpunMolecule, normalizeCommittedDocument, spin3dModelCoordsForMolecule, validSpin3dModelFor
} from "../documentWorkflow";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { quatMultiply, quatNormalize, quatToViewMatrix, type Quaternion } from "../interaction/rotation3d";
import { Spin3dStereoReference } from "../interaction/spin3dStereo";
import { spinBondPairs } from "../interaction/spinFragmentPlacement";
import { orientedOverlayScale, overlayScale, type ScreenPlacement } from "../interaction/spinOverlay";
import { drawModel3dView, prepareSpin3dFlatten, readableModel3dReason, type DrawModel3dViewResult } from "./drawView";
import {
  OCL, UPDATED_AT, axisTurn, documentWith, moleculeIn, readCompound, recordFor, storedDocument, storedShape, withRecord,
  type StoredShape
} from "./drawViewTestKit";

const LIMIT = { timeout: 180_000 };

afterEach(() => { vi.restoreAllMocks(); });

function drawn(result: DrawModel3dViewResult): Extract<DrawModel3dViewResult, { status: "drawn" }> {
  if (result.status !== "drawn") throw new Error(result.reason);
  return result;
}

async function draw(document: ChemDraftDocument, objectId: string) {
  return drawModel3dView({ document, objectId, rdkit: await ensureRdkit(), ocl: OCL, updatedAt: UPDATED_AT });
}

/** A wedge from the atom at `from` to the atom at `to`, drawn from that end. */
function wedged(molecule: MoleculeObject, from: number, to: number): MoleculeObject {
  const [a, b] = [molecule.atoms[from]!.id, molecule.atoms[to]!.id];
  return { ...molecule, bonds: molecule.bonds.map(bond => (bond.fromAtomId === a && bond.toAtomId === b) || (bond.fromAtomId === b && bond.toAtomId === a)
    ? { ...bond, fromAtomId: a, toAtomId: b, display: { ...bond.display, bondStyle: "wedge" as const } } : bond) };
}

describe("stereo axes", () => {
  it("refuses a specified allene axis and a specified biaryl axis, leaving the document as it was", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    for (const [molecule, words] of [
      [wedged(drawSmiles(rdkit, "CC=C=CC"), 1, 0), "an allene axis"],
      [wedged(drawSmiles(rdkit, "Cc1cccc([N+](=O)[O-])c1-c1c(C)cccc1[N+](=O)[O-]"), 5, 9), "a biaryl axis"]
    ] as const) {
      const { document } = storedDocument(molecule, await storedShape(molecule), { turn: axisTurn([0, 1, 0], 30) });
      const result = await draw(document, molecule.id);
      if (result.status !== "refused") throw new Error("drawn");
      expect(result.document).toBe(document);
      expect(result.reason).toContain(`specifies the stereochemistry of ${words}`);
    }
  });

  it("draws a molecule whose axis is not specified beside a real stereocenter with a wedge, keeping the center", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    for (const [smiles, kind] of [
      ["C[C@H](O)C=C=CC", "allene"],
      ["Cc1cccc([N+](=O)[O-])c1-c1c(C)cccc1[C@H](C)O", "atropisomer"]
    ] as const) {
      const molecule = drawSmiles(rdkit, smiles);
      // The drawing has a wedge, at a true stereocenter, and an axis OpenChemLib names.
      const prepared = prepareSpin3dFlatten(molecule, OCL);
      expect(prepared.unrepresentableStereoKinds, smiles).toContain(kind);
      const wedges = molecule.bonds.filter(bond => bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed");
      expect(wedges.length, smiles).toBeGreaterThan(0);
      for (const bond of wedges) expect(prepared.stereoCenterAtomIds?.has(bond.fromAtomId), smiles).toBe(true);

      const { document } = storedDocument(molecule, await storedShape(molecule), { turn: axisTurn([0.3, 1, 0], 40) });
      const result = drawn(await draw(document, molecule.id));
      const before = readCompound(rdkit, moleculeIn(document, molecule.id));
      const after = readCompound(rdkit, moleculeIn(result.document, molecule.id));
      expect(after, smiles).toEqual(before);
      expect(result.statusLine, smiles).toContain(`note: ${kind} stereochemistry isn't captured by the flat drawing`);
    }
  });
});

/** `shape` moved to other drawn coordinates, with RDKit's hydrogens placed on them again, as the Workshop stores one. */
function shapeOn(molecule: MoleculeObject, rdkit: RdkitMinimalModule, coords: Float64Array, rotation: Quaternion, unitsPerAngstrom: number): StoredShape {
  const standIn = atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, []));
  const placement = placeHydrogensOnShape(rdkit, standIn.molfile, coords);
  return {
    coords, hydrogens: Float64Array.from(placement.coords), hydrogenParents: [...placement.parents],
    standInAtoms: [...standIn.atoms], rotation, unitsPerAngstrom
  };
}

/** Spin 3D's flatten as MainWindow's `flattenSpinView` runs it, with the placement it opened at. */
function spinFlatten(
  rdkit: RdkitMinimalModule, document: ChemDraftDocument, molecule: MoleculeObject, coords: Float64Array, quat: Quaternion,
  placement: ScreenPlacement
): ChemDraftDocument {
  const prepared = prepareSpin3dFlatten(molecule, OCL);
  const outcome = flattenSpunMolecule(document, molecule.id, coords, quatToViewMatrix(quat), {
    placement, stereoCenterAtomIds: prepared.stereoCenterAtomIds, perceiveStereo: prepared.perceiveStereo,
    perceiveDoubleBondStereo: prepared.perceiveDoubleBondStereo, stereoReference: new Spin3dStereoReference(rdkit, molecule)
  });
  if (outcome.status !== "committed") throw new Error(outcome.refusalReasons.join(" "));
  return normalizeCommittedDocument(attachSpin3dModelFromConformer(outcome.document, molecule.id, {
    coords3d: outcome.depictionCoords3d ?? coords, orientation: quat
  }));
}

const middle = (molecule: MoleculeObject) => ({
  centerX: molecule.atoms.reduce((sum, atom) => sum + atom.x, 0) / molecule.atoms.length,
  centerY: molecule.atoms.reduce((sum, atom) => sum + atom.y, 0) / molecule.atoms.length
});

describe("the same drawing as Spin 3D's own reopen and flatten", () => {
  it.each([
    ["an amide with two centers", "C[C@@H](O)C(=O)N[C@@H](C)c1ccccc1"],
    ["beta-D-glucopyranose", "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O"],
    ["crotonic acid (E)", "C/C=C/C(=O)O"],
    ["camphor", "CC1(C)[C@@H]2CC[C@@]1(C)C(=O)C2"],
    ["nicotine", "CN1CCC[C@H]1c1cccnc1"]
  ])("%s", async (_name, smiles) => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, smiles);
    const first = await storedShape(drawing);
    // Spin 3D, opened fresh and flattened at an angle: the molecule now holds Spin 3D's own shape.
    const plain = documentWith(drawing);
    const opened = quatNormalize(quatMultiply(axisTurn([0.4, 1, 0], 35), first.rotation));
    const fresh = moleculeIn(plain, drawing.id);
    const spun = spinFlatten(rdkit, plain, fresh, first.coords, opened, {
      ...middle(fresh), scale: overlayScale(fresh.atoms, first.coords, spinBondPairs(fresh).chemicalBondPairs)
    });
    const molecule = moleculeIn(spun, drawing.id);
    const stored = validSpin3dModelFor(molecule, OCL.storedCoordinatesMatchStereo);
    const coords = stored && spin3dModelCoordsForMolecule(stored, molecule);
    if (!stored || !coords) throw new Error("no Spin 3D model");

    // Reopened at its committed angle (MainWindow's `spinPlacementFor`), turned further, and flattened.
    const angle = quatNormalize(quatMultiply(axisTurn([1, 0.3, 0], 50), stored.orientation));
    const reopened = spinFlatten(rdkit, spun, molecule, coords, angle, {
      ...middle(molecule),
      scale: orientedOverlayScale(molecule.atoms, coords, spinBondPairs(molecule).chemicalBondPairs, quatToViewMatrix(stored.orientation))
    });

    // The same shape at the same angle in the Workshop's record, beside the drawing, and drawn from there.
    const record = recordFor(molecule, shapeOn(molecule, rdkit, coords, angle, first.unitsPerAngstrom), { show: "both", offset: { x: 80, y: 0 } });
    const result = drawn(await draw(withRecord(spun, drawing.id, record), drawing.id));

    // The record keeps coordinates to 1e-4 Å and Spin 3D's own model keeps them whole, so the two shapes differ by up to
    // 5e-5 Å: a thousandth of a page unit at this size. Everything else is equal.
    const ours = moleculeIn(result.document, drawing.id), theirs = moleculeIn(reopened, drawing.id);
    const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
    expect(ours.atoms.map(({ id, element }) => ({ id, element }))).toEqual(theirs.atoms.map(({ id, element }) => ({ id, element })));
    ours.atoms.forEach((atom, index) => {
      const other = theirs.atoms[index]!;
      expect(near(atom.x, other.x) && near(atom.y, other.y), `${atom.id}: ${atom.x},${atom.y} against ${other.x},${other.y}`).toBe(true);
    });
    expect(ours.bonds).toEqual(theirs.bonds);
    expect(ours.rotation).toBe(theirs.rotation);
    for (const key of ["x", "y", "width", "height"] as const) expect(near(ours[key], theirs[key]), key).toBe(true);
    expect(readCompound(rdkit, ours)).toEqual(readCompound(rdkit, drawing));
  }, LIMIT.timeout);
});

describe("a refusal's words", () => {
  it("names an atom by element and number only where its id stands as an id", () => {
    const molecule = {
      id: "m", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structureFormat: "molfile-v2000", structure: "",
      atoms: [
        { id: "the", element: "C", x: 0, y: 0, formalCharge: 0 },
        { id: "3", element: "O", x: 1, y: 0, formalCharge: 0 },
        { id: "model", element: "N", x: 2, y: 0, formalCharge: 0 }
      ],
      bonds: [{ id: "a", fromAtomId: "the", toAtomId: "3", order: "single" }],
      superatoms: [], rGroups: []
    } as MoleculeObject;
    expect(readableModel3dReason("The 3D model no longer matches the drawing: 3 atoms changed.", molecule))
      .toBe("The 3D model no longer matches the drawing: 3 atoms changed.");
    expect(readableModel3dReason("The 3D model has no atom for the drawn atom the.", molecule))
      .toBe("The 3D model has no atom for the drawn atom C1.");
    expect(readableModel3dReason(`Cannot apply "Draw 3D View" without changing the chemistry of molecule "m": its atom "3" would be removed.`, molecule))
      .toBe(`Cannot apply "Draw 3D View" without changing the chemistry of the molecule: its atom O2 would be removed.`);
    expect(readableModel3dReason("flatten would change specified E/Z stereo at bond a; re-orient and try again", molecule))
      .toBe("flatten would change specified E/Z stereo at bond C1–O2; re-orient and try again");
    // Each id of the list after "atoms", quoted or bare, and the words after the list kept.
    expect(readableModel3dReason(`its double bond between atoms "the" and "3" would read no E/Z`, molecule))
      .toBe("its double bond between atoms C1 and O2 would read no E/Z");
    expect(readableModel3dReason("atoms the, 3 and model the model kept", molecule)).toBe("atoms C1, O2 and N3 the model kept");
    // A longer id is never read as a shorter one followed by more letters.
    expect(readableModel3dReason("the radicals on atom models would change", molecule)).toBe("the radicals on atom models would change");
  });

  it("a molecule whose ids are plain words keeps the words of an outdated model's reason", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "C[C@H](O)CC");
    const words = ["The", "model", "drawing", "3D", "A"];
    const renamed: MoleculeObject = {
      ...drawing,
      atoms: drawing.atoms.map((atom, index) => ({ ...atom, id: words[index]! })),
      bonds: drawing.bonds.map(bond => ({
        ...bond, fromAtomId: words[drawing.atoms.findIndex(atom => atom.id === bond.fromAtomId)]!,
        toAtomId: words[drawing.atoms.findIndex(atom => atom.id === bond.toAtomId)]!
      }))
    };
    const { document, molecule } = storedDocument(renamed, await storedShape(renamed));
    const edited = applyPatch(document, { op: "updateObject", objectId: molecule.id, changes: {
      atoms: molecule.atoms.map((atom, index) => index === 4 ? { ...atom, element: "N" } : atom)
    } });
    const result = await draw(edited, molecule.id);
    if (result.status !== "refused") throw new Error("drawn");
    expect(result.reason).toMatch(/^The 3D model no longer matches the drawing: .*A new 3D model can be made from the drawing\.$/);
    expect(result.reason).not.toMatch(/C\d|O\d|N\d/);
  });

  it("gives the reason the record's builder refuses with, not the words for a fault", LIMIT, async () => {
    const drawing = drawSmiles(await ensureRdkit(), "CCO");
    const { document, molecule } = storedDocument(drawing, await storedShape(drawing), { turn: axisTurn([0, 1, 0], 20) });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // `buildModel3dRecord` throws a RangeError for a record it could not read back.
    const result = drawModel3dView({ document, objectId: molecule.id, rdkit: await ensureRdkit(), ocl: OCL, updatedAt: "yesterday" });
    if (result.status !== "refused") throw new Error("drawn");
    expect(result.document).toBe(document);
    expect(result.reason).toBe("The 3D model cannot be stored: updatedAt is not an ISO 8601 date and time.");
    expect(logged).not.toHaveBeenCalled();
  });

  it("says plainly that something failed inside the app, and puts the error in the console", LIMIT, async () => {
    const rdkit = await ensureRdkit();
    const drawing = drawSmiles(rdkit, "C[C@H](O)CC");
    const { document, molecule } = storedDocument(drawing, await storedShape(drawing), { turn: axisTurn([0, 1, 0], 20) });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // An engine without its methods: Spin 3D's stereo reference fails with a TypeError.
    const result = drawModel3dView({ document, objectId: molecule.id, rdkit: {} as RdkitMinimalModule, ocl: OCL, updatedAt: UPDATED_AT });
    if (result.status !== "refused") throw new Error("drawn");
    expect(result.document).toBe(document);
    expect(result.reason).toBe("The 3D view could not be drawn: something went wrong inside ChemDraft (the details are in the console).");
    expect(logged).toHaveBeenCalledWith("The 3D view could not be drawn:", expect.any(TypeError));
  });
});
