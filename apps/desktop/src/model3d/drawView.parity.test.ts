// `degenerate-drawn-parity` says only that the OLD drawing was too flat at a center for an extra check against the 3D
// shape. These prove that for glucose (five centers) and testosterone (six), the NEW drawing that Spin 3D's flatten and
// Draw 3D View make reads back with every center, by RDKit and by OpenChemLib, and that each of its wedges is long
// enough to read: so the status line leaves that code out (`spin3dFlattenWarningSummary`).
import { DEFAULT_MIN_PROJECTED_BOND_LENGTH_FRACTION, type FlattenWarning, type MoleculeObject } from "@chemdraft/chem-core";
import { stereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import { ensureRdkit } from "@chemdraft/rdkit-adapter";
import { describe, expect, it } from "vitest";
import { drawSmiles } from "../atomPull/atomPullTestKit";
import { flattenSpunMolecule } from "../documentWorkflow";
import { quatMultiply, quatNormalize, quatToViewMatrix } from "../interaction/rotation3d";
import { Spin3dStereoReference, dropKeptDashedSingleWarning } from "../interaction/spin3dStereo";
import { spinBondPairs } from "../interaction/spinFragmentPlacement";
import { medianBondLength2d, overlayScale } from "../interaction/spinOverlay";
import { drawModel3dView, spin3dFlattenStatus, spin3dFlattenWarningSummary } from "./drawView";
import { OCL, UPDATED_AT, axisTurn, moleculeIn, readCompound, storedDocument, storedShape } from "./drawViewTestKit";
import { model3dSessionSeed } from "./record";

const LIMIT = { timeout: 180_000 };

const CASES = [
  { name: "beta-D-glucopyranose", smiles: "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O", centers: 5 },
  { name: "testosterone", smiles: "C[C@]12CC[C@H]3[C@H]([C@@H]1CC[C@@H]2O)CCC4=CC(=O)CC[C@]34C", centers: 6 }
] as const;

const TURNS = [
  { name: "y 30°", turn: axisTurn([0, 1, 0], 30) },
  { name: "(1,1,0) 70°", turn: axisTurn([Math.SQRT1_2, Math.SQRT1_2, 0], 70) },
  { name: "x -120°", turn: axisTurn([1, 0, 0], -120) }
];

/** Every wedge and hash of a drawing reaches the flatten's own least readable length. */
function expectReadableWedges(molecule: MoleculeObject, where: string) {
  const index = new Map(molecule.atoms.map((atom, at) => [atom.id, at]));
  const median = medianBondLength2d(molecule.atoms, spinBondPairs(molecule).chemicalBondPairs);
  const wedges = molecule.bonds.filter(bond => bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed");
  expect(wedges.length, where).toBeGreaterThan(0);
  for (const bond of wedges) {
    const a = molecule.atoms[index.get(bond.fromAtomId)!]!, b = molecule.atoms[index.get(bond.toAtomId)!]!;
    expect(Math.hypot(a.x - b.x, a.y - b.y), `${where}: ${bond.id}`).toBeGreaterThanOrEqual(DEFAULT_MIN_PROJECTED_BOND_LENGTH_FRACTION * median);
  }
}

/** A CIP label for each of `count` centers, by both readers. */
function expectEveryCenter(reading: ReturnType<typeof readCompound>, count: number, where: string) {
  expect((JSON.parse(reading.rdkitCip) as [unknown[], unknown[]])[0], where).toHaveLength(count);
  expect(JSON.parse(reading.oclCip) as unknown[], where).toHaveLength(count);
}

const parityCount = (warnings: readonly FlattenWarning[]) => warnings.filter(warning => warning.code === "degenerate-drawn-parity").length;

describe("degenerate-drawn-parity is about the old drawing: the new one reads back whole", () => {
  for (const { name, smiles, centers } of CASES) {
    it(`${name}: Spin 3D's flatten and Draw 3D View`, LIMIT, async () => {
      const rdkit = await ensureRdkit();
      const drawing = drawSmiles(rdkit, smiles);
      const shape = await storedShape(drawing);
      for (const { name: angle, turn } of TURNS) {
        const where = `${name}, ${angle}`;
        const { document, molecule, record } = storedDocument(drawing, shape, { turn });
        const before = readCompound(rdkit, molecule);
        expectEveryCenter(before, centers, `${where}, before`);

        // Spin 3D: spun to this angle, then flattened, as MainWindow's flattenSpinView runs it.
        const notes: string[] = [];
        const molfile = stereoPerceptionMolfile(molecule, notes);
        dropKeptDashedSingleWarning(molecule, notes);
        const perAtom = OCL.perceiveStereoCentersFromMolfile(molfile);
        const stereoCenterAtomIds = new Set(molecule.atoms.flatMap((atom, at) => perAtom[at]?.isStereoCenter ? [atom.id] : []));
        const { coords } = model3dSessionSeed(molecule, record);
        const points = molecule.atoms.map(({ x, y }) => ({ x, y }));
        const placement = {
          centerX: points.reduce((sum, p) => sum + p.x, 0) / points.length,
          centerY: points.reduce((sum, p) => sum + p.y, 0) / points.length,
          scale: overlayScale(points, coords, spinBondPairs(molecule).chemicalBondPairs)
        };
        const spun = flattenSpunMolecule(document, molecule.id, coords, quatToViewMatrix(quatNormalize(quatMultiply(turn, shape.rotation))), {
          placement, stereoCenterAtomIds, perceiveStereo: OCL.perceiveStereoCentersFromMolfile,
          perceiveDoubleBondStereo: OCL.perceiveDoubleBondStereoFromMolfile, stereoReference: new Spin3dStereoReference(rdkit, molecule)
        });
        expect(spun.status, `${where}: ${spun.refusalReasons.join(" ")}`).toBe("committed");
        expect(parityCount(spun.warnings), where).toBe(centers);
        const flattened = moleculeIn(spun.document, molecule.id);
        expect(readCompound(rdkit, flattened), `${where}, Spin 3D`).toEqual(before);
        expectReadableWedges(flattened, `${where}, Spin 3D`);

        // Draw 3D View of the same stored model at the same angle.
        const result = drawModel3dView({ document, objectId: molecule.id, rdkit, ocl: OCL, updatedAt: UPDATED_AT });
        if (result.status !== "drawn") throw new Error(`${where}: ${result.reason}`);
        expect(parityCount(result.warnings), where).toBe(centers);
        const viewed = moleculeIn(result.document, molecule.id);
        expect(readCompound(rdkit, viewed), `${where}, Draw 3D View`).toEqual(before);
        expectReadableWedges(viewed, `${where}, Draw 3D View`);

        // So neither status line names the code, nor counts it as a warning.
        expect(spin3dFlattenWarningSummary(spun.warnings.filter(warning => warning.code === "degenerate-drawn-parity"))).toBeUndefined();
        expect(spin3dFlattenStatus(spun.warnings, [])).not.toMatch(/degenerate|parity|warning/);
        expect(result.statusLine).not.toMatch(/degenerate|parity|warning/);
      }
    });
  }
});
