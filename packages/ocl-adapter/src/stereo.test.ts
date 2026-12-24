import { beforeAll, describe, expect, it, vi } from "vitest";
import * as OCL from "openchemlib";
import { assertConstrainedLayoutIdentity, depictSmiles2D, ensureOclResources, generate3DConformerProgressive, perceiveUnrepresentableStereo } from "./index";

// 3D conformer generation/minimisation is CPU-heavy; under a fully parallel `vitest run` these
// cases run ~2-3s each but can tip past the 5s default when the machine is loaded. Give them headroom
// so a slow CI host does not flake.
vi.setConfig({ testTimeout: 20000 });

beforeAll(async () => { await ensureOclResources(); });

const SEED = 42;
// Per-center stereo diagnostics are useful when debugging a parity failure but noisy in CI.
// Gate them behind an env flag so a normal `vitest run` stays quiet.
const VERBOSE = Boolean((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.OCL_STEREO_VERBOSE);
const log = (message: string): void => {
  if (VERBOSE) console.log(message);
};

/** Signed tetrahedral volume of a center's first three heavy neighbours (Å³). Sign = handedness. */
function signedVolume(coords: Float64Array, center: number, neighbors: number[]): number {
  const v = (i: number) => [coords[i * 3] - coords[center * 3], coords[i * 3 + 1] - coords[center * 3 + 1], coords[i * 3 + 2] - coords[center * 3 + 2]];
  const [a, b, c] = [v(neighbors[0]), v(neighbors[1]), v(neighbors[2])];
  // (a × b) · c
  const cx = a[1] * b[2] - a[2] * b[1];
  const cy = a[2] * b[0] - a[0] * b[2];
  const cz = a[0] * b[1] - a[1] * b[0];
  return cx * c[0] + cy * c[1] + cz * c[2];
}

/** Heavy-atom neighbours of an atom, in OCL connection order (= molfile/original order). */
function heavyNeighbors(mol: OCL.Molecule, atom: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < mol.getConnAtoms(atom); k++) out.push(mol.getConnAtom(atom, k));
  return out;
}

/** Stereocenters of a 2D molecule + their CIP parity (1=R, 2=S per OCL). */
function stereoCenters(mol: OCL.Molecule): { atom: number; cip: number }[] {
  mol.ensureHelperArrays(OCL.Molecule.cHelperCIP);
  const centers: { atom: number; cip: number }[] = [];
  for (let a = 0; a < mol.getAllAtoms(); a++) {
    if (mol.isAtomStereoCenter(a)) centers.push({ atom: a, cip: mol.getAtomCIPParity(a) });
  }
  return centers;
}

// Made-up but valid isomeric SMILES. Each pair is (defined, enantiomer-or-epimer).
const CASES: { name: string; iso: string; ent: string; note: string }[] = [
  { name: "D/L-glyceraldehyde", iso: "OC[C@@H](O)C=O", ent: "OC[C@H](O)C=O", note: "simplest sugar, 1 center" },
  { name: "D/L-alanine", iso: "C[C@@H](N)C(=O)O", ent: "C[C@H](N)C(=O)O", note: "amino acid, 1 center" },
  { name: "L/D-threonine", iso: "C[C@@H](O)[C@@H](N)C(=O)O", ent: "C[C@H](O)[C@H](N)C(=O)O", note: "2 centers, both flip" },
  { name: "a-D-glucopyranose", iso: "OC[C@H]1O[C@H](O)[C@H](O)[C@@H](O)[C@@H]1O", ent: "OC[C@@H]1O[C@@H](O)[C@@H](O)[C@H](O)[C@H]1O", note: "sugar, 5 centers" },
  // made-up peptides (isomeric SMILES of the backbone alpha carbons)
  { name: "peptide L-Ala-L-Ala", iso: "C[C@@H](N)C(=O)N[C@@H](C)C(=O)O", ent: "C[C@H](N)C(=O)N[C@H](C)C(=O)O", note: "dipeptide, both L vs both D" },
  { name: "peptide L-Ala-L-Phe-Gly", iso: "C[C@@H](N)C(=O)N[C@@H](Cc1ccccc1)C(=O)NCC(=O)O", ent: "C[C@H](N)C(=O)N[C@H](Cc1ccccc1)C(=O)NCC(=O)O", note: "tripeptide, Gly achiral" }
];

describe("2D→3D stereochemistry fidelity", () => {
  // ABSOLUTE: the generated 3D geometry, re-perceived by OCL purely from coordinates,
  // must yield the SAME canonical stereo (idCode + per-center CIP) as the input drawing.
  for (const { name, iso, note } of CASES) {
    it(`${name}: 3D geometry re-perceives the input config (${note})`, () => {
      const ref = OCL.Molecule.fromSmiles(iso);
      const refId = ref.getIDCode();
      const refCenters = stereoCenters(ref);

      const work = new OCL.Molecule(0, 0);
      ref.copyMolecule(work);
      const conf = new OCL.ConformerGenerator(SEED).getOneConformerAsMolecule(work)!;
      expect(conf).toBeTruthy();

      // Round-trip through a 3D molfile: fromMolfile re-derives stereo from coordinates,
      // not from any wedge/parity carried along.
      const back = OCL.Molecule.fromMolfile(conf.toMolfile());
      expect(back.is3D()).toBe(true);
      const backId = back.getIDCode();
      const backCenters = stereoCenters(back);

      // eslint-disable-next-line no-console
      log(`${name.padEnd(22)} centers=${refCenters.length} refCIP=[${refCenters.map(c => c.cip)}] 3dCIP=[${backCenters.map(c => c.cip)}] idMatch=${backId === refId}`);

      expect(backCenters.length).toBe(refCenters.length);
      expect(backId).toBe(refId); // canonical stereo identical → absolute config preserved
    }, 30_000);
  }

  // RELATIVE, through the ACTUAL adapter: an enantiomer/epimer must produce mirror-image
  // 3D at every flipped center (opposite signed volume), proving the embed RESPECTS the
  // drawn parity rather than ignoring or randomizing it.
  for (const { name, iso, ent, note } of CASES) {
    it(`${name}: adapter 2D→3D flips handedness for the enantiomer (${note})`, async () => {
      const make = async (smi: string) => {
        const m = OCL.Molecule.fromSmiles(smi);
        const centers = stereoCenters(m).map((c) => ({ ...c, nbrs: heavyNeighbors(m, c.atom) }));
        const molfile = m.toMolfile();
        const prog = await generate3DConformerProgressive({ molfile }, { seed: SEED, optimize: "auto" });
        const refined = prog.refineFromEmbedded!(800); // single capped minimise, as the app ships
        return { coords: refined.mapping.coords3dByOriginalAtom, centers };
      };
      const A = await make(iso);
      const B = await make(ent);
      const coordsA = A.coords;
      const coordsB = B.coords;

      expect(A.centers.length).toBeGreaterThan(0);
      let flipped = 0;
      for (let i = 0; i < A.centers.length; i++) {
        const ca = A.centers[i], cb = B.centers[i];
        if (ca.nbrs.length < 3) continue;
        const va = signedVolume(coordsA, ca.atom, ca.nbrs);
        const vb = signedVolume(coordsB, cb.atom, cb.nbrs);
        // eslint-disable-next-line no-console
        log(`  ${name} center#${i} atom${ca.atom}: volA=${va.toFixed(2)} volB=${vb.toFixed(2)} ${Math.sign(va) !== Math.sign(vb) ? "FLIP✓" : "same✗"}`);
        if (Math.sign(va) !== Math.sign(vb) && Math.abs(va) > 0.3 && Math.abs(vb) > 0.3) flipped++;
      }
      // Every defined center that differs between the two SMILES must flip in 3D.
      expect(flipped).toBe(A.centers.length);
    }, 30_000);
  }
});

describe("perceiveUnrepresentableStereo — axial chirality a flat drawing can't hold", () => {
  const molfileOf = (smiles: string) => OCL.Molecule.fromSmiles(smiles).toMolfile();

  it("flags an allene axial stereocenter", () => {
    const result = perceiveUnrepresentableStereo(molfileOf("CC=C=CC")); // 2,3-pentadiene
    expect(result.alleneAtoms.length).toBeGreaterThan(0);
  });

  it("flags an atropisomer (BINAP) axis", () => {
    const result = perceiveUnrepresentableStereo(molfileOf("Oc1ccc2ccccc2c1-c1c(O)ccc2ccccc12")); // BINOL
    expect(result.atropisomerBonds.length).toBeGreaterThan(0);
  });

  it("does NOT flag ordinary molecules (no cry-wolf)", () => {
    for (const smiles of ["C[C@H](N)C(=O)O", "c1ccccc1", "C/C=C/C", "C1CCCCC1", "OC[C@@H](O)[C@H](O)[C@@H](O)[C@@H](O)C=O"]) {
      const result = perceiveUnrepresentableStereo(molfileOf(smiles));
      expect(result.alleneAtoms.length + result.atropisomerBonds.length, smiles).toBe(0);
    }
  });
});

describe("assertConstrainedLayoutIdentity compares every center on request", () => {
  /** The atom lines of a V2000 molfile with new coordinates; everything else (wedges included) stays. */
  const moved = (molfile: string, at: (x: number, y: number, atom: number) => [number, number]) => {
    const lines = molfile.split("\n"), atomCount = Number(lines[3]!.slice(0, 3));
    return lines.map((line, k) => {
      if (k < 4 || k >= 4 + atomCount) return line;
      const [x, y] = at(Number(line.slice(0, 10)), Number(line.slice(10, 20)), k - 4);
      return x.toFixed(4).padStart(10) + y.toFixed(4).padStart(10) + line.slice(20);
    }).join("\n");
  };
  const mirrored = (molfile: string) => moved(molfile, (x, y) => [-x, y]);
  /** Two allenes with a wedge on one outer bond of each. */
  const twoAllenes = () => {
    const molecule = OCL.Molecule.fromSmiles("CC=C=CCC=C=CC");
    molecule.inventCoordinates();
    molecule.ensureHelperArrays(OCL.Molecule.cHelperCIP);
    const centers = [2, 6];
    centers.forEach((atom, k) => { molecule.setAtomParity(atom, k ? OCL.Molecule.cAtomParity2 : OCL.Molecule.cAtomParity1, false); });
    molecule.setStereoBondsFromParity();
    return molecule.toMolfile();
  };
  /** Two binaphthyl axes joined by a chain. */
  const twoAxes = () => {
    const molecule = OCL.Molecule.fromSmiles("Oc1ccc2ccccc2c1-c1c(OCCOc2ccc3ccccc3c2-c2c(O)ccc3ccccc23)ccc2ccccc12");
    molecule.inventCoordinates();
    molecule.ensureHelperArrays(OCL.Molecule.cHelperCIP);
    const axes = Array.from({ length: molecule.getAllBonds() }, (_, bond) => bond).filter(bond => molecule.isBINAPChiralityBond(bond));
    expect(axes).toHaveLength(2);
    axes.forEach((bond, k) => {
      molecule.setBondParity(bond, k ? OCL.Molecule.cBondParityEor1 : OCL.Molecule.cBondParityZor2, false);
      molecule.setStereoBondFromBondParity(bond);
    });
    return molecule.toMolfile();
  };

  it.each([
    { label: "the two centers of a meso compound", before: () => depictSmiles2D("C[C@H](O)[C@H](O)C").molfile, after: mirrored },
    { label: "two allenes of opposite hand", before: twoAllenes, after: mirrored },
    { label: "two axes of opposite hand", before: twoAxes, after: mirrored },
    { label: "an E and a Z double bond", before: () => depictSmiles2D("C/C=C/CC/C=C\\C").molfile, after: () => depictSmiles2D("C/C=C\\CC/C=C/C").molfile }
  ])("refuses $label that trade places, which the canonical code cannot see", ({ before, after }) => {
    const drawn = before();
    expect(() => assertConstrainedLayoutIdentity(drawn, after(drawn))).not.toThrow();
    expect(() => assertConstrainedLayoutIdentity(drawn, after(drawn), { everyCenter: true }))
      .toThrow("Clean Up Selection refused: the constrained layout would change stereochemistry. The drawing was kept unchanged.");
    expect(() => assertConstrainedLayoutIdentity(drawn, moved(drawn, (x, y) => [-y, x]), { everyCenter: true })).not.toThrow();
  });

  it.each([
    { label: "a ring with two groups cis or trans to each other, turned over with its wedges", before: () => depictSmiles2D("C[C@H]1CC[C@@H](O)CC1").molfile, after: mirrored },
    // Pulled out of shape, a ring double bond gets an E/Z parity from the engine, although it has no E/Z.
    { label: "a small ring back in shape", before: () => moved(depictSmiles2D("CC1=CCC(CC1)C(=C)C").molfile, (x, y, atom) => atom === 2 ? [x - 1.5, y - 0.5] : [x, y]),
      after: () => depictSmiles2D("CC1=CCC(CC1)C(=C)C").molfile }
  ])("accepts $label", ({ before, after }) => {
    const drawn = before();
    expect(() => assertConstrainedLayoutIdentity(drawn, after(drawn), { everyCenter: true })).not.toThrow();
  });
});
