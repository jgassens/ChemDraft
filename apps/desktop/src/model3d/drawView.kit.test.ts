/**
 * Test support for drawing a stored 3D model's view: a molecule placed on a page, a record stored for it as the
 * Workshop stores one (Spin 3D's conformer, RDKit's hydrogens on it, the app's record builder), and both chemistry
 * readers' view of a drawing (canonical SMILES with stereo, CIP labels). The other drawView tests import it; its one
 * test checks that the readers tell a compound from its mirror image.
 */
import {
  applyPatch, readModel3d, withModel3d, type ChemDraftDocument, type Model3dQuaternion, type Model3dRecordV1,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { liveStereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import * as ocl from "@chemdraft/ocl-adapter";
import { ensureRdkit, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { Molecule } from "openchemlib";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { beforeAll, describe, expect, it } from "vitest";
import { atomPullStandIns } from "../atomPull/engineInput";
import { drawSmiles, relabel, spin3dShape } from "../atomPull/atomPullTestKit";
import { placeHydrogensOnShape } from "../chemistry3d/hydrogens";
import { createPhase4Document, getSelectedMolecule, insertNativeMolfileMolecule, normalizeCommittedDocument } from "../documentWorkflow";
import { supportedDativeContact } from "../interaction/overfilledSpelledLabels";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { quatFromAxisAngle, quatMultiply, quatNormalize, type Quaternion } from "../interaction/rotation3d";
import { placeSpinFragments, spinBondPairs } from "../interaction/spinFragmentPlacement";
import { drawingFittedViewQuaternion, overlayScale } from "../interaction/spinOverlay";
import { buildModel3dRecordFromSession } from "./record";
import { model3dDrawingView } from "./view";
import type { Spin3dFlattenOcl } from "./drawView";

// Registered in every file that imports this one, as the Spin 3D tests load RDKit.
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  await ensureRdkit();
}, 60_000);

/** The module the window loads, as it hands it in. */
export const OCL: Spin3dFlattenOcl = ocl;

export const UPDATED_AT = "2026-12-25T12:00:00.000Z";

/** A committed document (normalized as every commit is) whose first page holds `molecule`, then `others`. */
export function documentWith(molecule: MoleculeObject, others: ChemDraftDocument["pages"][number]["objects"] = []): ChemDraftDocument {
  const base = createPhase4Document("Draw view");
  const page = base.pages[0]!;
  return normalizeCommittedDocument({ ...base, pages: [{ ...page, objects: [molecule, ...others], crossings: [] }, ...base.pages.slice(1)] });
}

/** `molecule` on a committed page, as the app holds it, with a record of `shape` stored on it. */
export function storedDocument(
  molecule: MoleculeObject, shape: StoredShape, options: Parameters<typeof recordFor>[2] = {},
  others: ChemDraftDocument["pages"][number]["objects"] = []
): { document: ChemDraftDocument; molecule: MoleculeObject; record: Model3dRecordV1 } {
  const placed = documentWith(molecule, others);
  const committed = moleculeIn(placed, molecule.id);
  const record = recordFor(committed, shape, options);
  const document = withRecord(placed, molecule.id, record);
  return { document, molecule: moleculeIn(document, molecule.id), record };
}

export function moleculeIn(document: ChemDraftDocument, objectId: string): MoleculeObject {
  const found = document.pages.flatMap(page => page.objects).find(object => object.id === objectId);
  if (found?.type !== "molecule") throw new Error(`no molecule ${objectId}`);
  return found;
}

/** `drawSmiles`, keeping the hydrogens the SMILES writes out (a hashed hydrogen on a center). */
export function drawSmilesWithHydrogens(rdkit: RdkitMinimalModule, smiles: string): MoleculeObject {
  const mol = rdkit.get_mol(smiles, JSON.stringify({ removeHs: false })) as
    (ReturnType<RdkitMinimalModule["get_mol"]> & { get_molblock(): string; set_new_coords(useCoordGen?: boolean): boolean }) | null;
  if (!mol) throw new Error(`RDKit can't read ${smiles}`);
  let molfile: string;
  try {
    mol.set_new_coords(true);
    molfile = mol.get_molblock();
  } finally {
    mol.delete();
  }
  const molecule = getSelectedMolecule(insertNativeMolfileMolecule(createPhase4Document(), { x: 400, y: 400 }, molfile, "molfile-v2000"));
  if (!molecule) throw new Error(`no molecule for ${smiles}`);
  return molecule;
}

/** A drawing for each kind of structure the tests need. */
export interface Structure {
  name: string;
  draw: (rdkit: RdkitMinimalModule) => MoleculeObject;
  /** Fewer angles for large molecules, to keep a file under two minutes. */
  large?: boolean;
}

const fromSmiles = (name: string, smiles: string, large = false): Structure => ({ name, draw: rdkit => drawSmiles(rdkit, smiles), large });

/** A molecule's bonds edited by id order: `[index, changes]`. */
function withBonds(molecule: MoleculeObject, edits: readonly [number, Partial<MoleculeObject["bonds"][number]>][]): MoleculeObject {
  const bonds = molecule.bonds.map((bond, index) => {
    const edit = edits.find(([at]) => at === index);
    return edit ? { ...bond, ...edit[1] } : bond;
  });
  return { ...molecule, bonds };
}

/** The bond between the atoms at two indices. */
function bondIndex(molecule: MoleculeObject, a: number, b: number): number {
  const [ida, idb] = [molecule.atoms[a]!.id, molecule.atoms[b]!.id];
  const found = molecule.bonds.findIndex(bond => (bond.fromAtomId === ida && bond.toAtomId === idb) || (bond.fromAtomId === idb && bond.toAtomId === ida));
  if (found < 0) throw new Error(`no bond ${a}-${b}`);
  return found;
}

export const STRUCTURES: readonly Structure[] = [
  fromSmiles("beta-D-glucopyranose", "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O"),
  fromSmiles("D-fructofuranose", "OC[C@H]1O[C@@](O)(CO)[C@@H](O)[C@@H]1O"),
  fromSmiles("cholesterol", "C[C@H](CCCC(C)C)[C@H]1CC[C@@H]2[C@@]1(CC[C@H]3[C@H]2CC=C4[C@@]3(CC[C@@H](C4)O)C)C", true),
  fromSmiles("testosterone", "C[C@]12CC[C@H]3[C@H]([C@@H]1CC[C@@H]2O)CCC4=CC(=O)CC[C@]34C", true),
  fromSmiles("camphor (bridged)", "CC1(C)[C@@H]2CC[C@@]1(C)C(=O)C2"),
  fromSmiles("cubane (cage)", "C12C3C4C1C5C2C3C45"),
  fromSmiles("adamantane (cage)", "C1C2CC3CC1CC(C2)C3"),
  fromSmiles("spiro center", "C[C@H]1CCC2(C1)CCCCC2"),
  fromSmiles("methyl phenyl sulfoxide", "C[S@@](=O)c1ccccc1"),
  fromSmiles("betaine (quaternary ammonium)", "C[N+](C)(C)CC(=O)[O-]"),
  fromSmiles("(2E,4Z)-hexadiene", "C/C=C/C=C\\C"),
  { name: "wedge with a hashed hydrogen", draw: rdkit => drawSmilesWithHydrogens(rdkit, "[H][C@@](C)(F)Cl") },
  { name: "typed OMe", draw: rdkit => relabel(drawSmiles(rdkit, "C[C@@H](O)CC"), { 2: "OMe" }) },
  { name: "typed Ph", draw: rdkit => relabel(drawSmiles(rdkit, "C[C@@H](C)CCO"), { 2: "Ph" }) },
  { name: "typed OH", draw: rdkit => relabel(drawSmiles(rdkit, "C[C@@H](O)c1ccccc1"), { 2: "OH" }) },
  fromSmiles("L-alanine zwitterion (charges)", "C[C@@H]([NH3+])C(=O)[O-]"),
  fromSmiles("ethanol-1-d (isotope center)", "C[C@@H]([2H])O"),
  fromSmiles("propyl radical", "CC[CH2]"),
  {
    name: "typed NH3 on a dative bond",
    draw: rdkit => {
      const molecule = relabel(drawSmiles(rdkit, "C/C=C/CN"), { 4: "NH3" });
      return withBonds(molecule, [[bondIndex(molecule, 3, 4), { display: { bondStyle: "dashed" } }]]);
    }
  },
  {
    name: "salicylaldehyde with its hydrogen bond",
    draw: rdkit => {
      const molecule = drawSmiles(rdkit, "O=Cc1ccccc1O");
      const [carbonyl, hydroxyl] = [molecule.atoms[0]!, molecule.atoms[8]!];
      return { ...molecule, bonds: [...molecule.bonds, { id: "hbond", fromAtomId: hydroxyl.id, toAtomId: carbonyl.id, order: "hydrogen" }] };
    }
  },
  fromSmiles("alanine and HCl (two fragments)", "C[C@@H](N)C(=O)O.Cl"),
  fromSmiles("crotonic acid (E)", "C/C=C/C(=O)O"),
  {
    name: "2-butene drawn open (either)",
    draw: rdkit => {
      const molecule = drawSmiles(rdkit, "CC=CC");
      return withBonds(molecule, [[bondIndex(molecule, 1, 2), { stereo: "either" }]]);
    }
  },
  fromSmiles("2,3-pentadiene (allene axis)", "CC=C=CC"),
  fromSmiles("dimethyl dinitro biphenyl (biaryl axis)", "Cc1cccc([N+](=O)[O-])c1-c1c(C)cccc1[N+](=O)[O-]"),
  fromSmiles("meso-tartaric acid", "O[C@H]([C@@H](O)C(=O)O)C(=O)O"),
  fromSmiles("menthol", "CC(C)[C@@H]1CC[C@@H](C)C[C@H]1O"),
  fromSmiles("nicotine", "CN1CCC[C@H]1c1cccnc1"),
  fromSmiles("(Z)-cyclooctene", "C1CC/C=C\\CCC1")
];

export interface StoredShape {
  /** Drawn atoms, molecule order. */
  coords: Float64Array;
  hydrogens: Float64Array;
  hydrogenParents: number[];
  standInAtoms: number[];
  /** The Workshop's opening turn and scale for this drawing. */
  rotation: Quaternion;
  unitsPerAngstrom: number;
}

/** The shape the Workshop would store for `molecule`: Spin 3D's conformer, its fragments placed, RDKit's hydrogens. */
export async function storedShape(molecule: MoleculeObject, seed = 42): Promise<StoredShape> {
  const rdkit = await ensureRdkit();
  const raw = await spin3dShape(molecule, seed);
  const points = molecule.atoms.map(({ x, y }) => ({ x, y }));
  const rotation = drawingFittedViewQuaternion(raw, points);
  const { chemicalBondPairs } = spinBondPairs(molecule);
  const coords = placeSpinFragments(points, raw, chemicalBondPairs, rotation);
  const standIn = atomPullStandIns(molecule, serializeEngine3dMolfile(molecule, []));
  const placement = placeHydrogensOnShape(rdkit, standIn.molfile, coords);
  return {
    coords, hydrogens: Float64Array.from(placement.coords), hydrogenParents: [...placement.parents],
    standInAtoms: [...standIn.atoms], rotation, unitsPerAngstrom: overlayScale(points, coords, chemicalBondPairs)
  };
}

/** A record of `shape` stored on `molecule` as the drawing is now, turned by `turn` from the opening view. */
export function recordFor(
  molecule: MoleculeObject, shape: StoredShape,
  options: { turn?: Quaternion; show?: Model3dRecordV1["show"]; offset?: { x: number; y: number }; extra?: Record<string, unknown>;
    settings?: Partial<Model3dRecordV1["settings"]>; unitsPerAngstrom?: number } = {}
): Model3dRecordV1 {
  const rotation = quatNormalize(quatMultiply(options.turn ?? { x: 0, y: 0, z: 0, w: 1 }, shape.rotation));
  const drawnCount = molecule.atoms.length;
  const standInHydrogens = shape.hydrogenParents.flatMap((parent, h) => shape.standInAtoms.includes(parent) ? [drawnCount + h] : []);
  return buildModel3dRecordFromSession({
    molecule,
    session: { standInAtoms: shape.standInAtoms, standInHydrogens },
    state: { drawn: shape.coords, hydrogens: shape.hydrogens, hydrogenParents: shape.hydrogenParents },
    view: model3dDrawingView({
      rotation: { w: rotation.w, x: rotation.x, y: rotation.y, z: rotation.z },
      unitsPerAngstrom: options.unitsPerAngstrom ?? shape.unitsPerAngstrom, offset: options.offset ?? { x: 0, y: 0 }
    }),
    show: options.show ?? "both",
    settings: options.settings,
    updatedAt: UPDATED_AT,
    extra: options.extra
  });
}

export function withRecord(document: ChemDraftDocument, objectId: string, record: Model3dRecordV1): ChemDraftDocument {
  const molecule = moleculeIn(document, objectId);
  const stored = withModel3d(molecule, record);
  if (readModel3d(stored).status !== "current") throw new Error("the test record is not current");
  return applyPatch(document, { op: "updateObject", objectId, changes: { compatibility: stored.compatibility } });
}

export const axisTurn = (axis: [number, number, number], degrees: number): Quaternion =>
  quatFromAxisAngle(axis, degrees * Math.PI / 180);

/** A unit quaternion in the record's field order. */
export const asModelQuat = (q: Quaternion): Model3dQuaternion => ({ w: q.w, x: q.x, y: q.y, z: q.z });

type ReadMol = { get_smiles(): string; get_stereo_tags(): string; delete(): void };

export interface CompoundReading {
  /** Dative bonds by their two atoms, donor first: no molfile both readers read keeps them with a typed NH3. */
  dative: string;
  rdkitSmiles: string;
  rdkitCip: string;
  oclSmiles: string;
  oclCip: string;
}

/**
 * What both readers make of a drawing, read on the live reading (groups written out, one-element labels spelled), as
 * the commit chemistry guard reads it: RDKit's canonical SMILES with stereo and its CIP labels, OpenChemLib's
 * isomeric SMILES (canonicalized by RDKit, so only meaning differs) and its CIP labels per drawn atom.
 */
export function readCompound(rdkit: RdkitMinimalModule, drawn: MoleculeObject): CompoundReading {
  // A typed NH3 on a dashed bond is read without that bond, as Spin 3D's reference reads it; the bond is compared apart.
  const contact = supportedDativeContact(drawn);
  const molecule = contact ? { ...drawn, bonds: drawn.bonds.filter(bond => bond.id !== contact.bondId) } : drawn;
  const dative = JSON.stringify(drawn.bonds.filter(bond => bond.display?.bondStyle === "dashed").map(bond => [bond.id, bond.fromAtomId, bond.toAtomId, bond.order]));
  const { molfile } = liveStereoPerceptionMolfile(molecule);
  const mol = rdkit.get_mol(molfile) as unknown as ReadMol | null;
  if (!mol) throw new Error("RDKit can't read the drawing");
  let rdkitSmiles: string, rdkitCip: string;
  try {
    rdkitSmiles = mol.get_smiles();
    const tags = JSON.parse(mol.get_stereo_tags()) as { CIP_atoms?: [number, string][]; CIP_bonds?: [number, number, string][] };
    rdkitCip = JSON.stringify([
      (tags.CIP_atoms ?? []).filter(([index]) => index < molecule.atoms.length).sort((a, b) => a[0] - b[0]),
      (tags.CIP_bonds ?? []).map(([a, b, label]): [number, number, string] => [Math.min(a, b), Math.max(a, b), label])
        .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    ]);
  } finally {
    mol.delete();
  }
  const oclMolecule = Molecule.fromMolfile(molfile);
  const oclRaw = oclMolecule.toIsomericSmiles();
  const canonical = rdkit.get_mol(oclRaw) as unknown as ReadMol | null;
  let oclSmiles = oclRaw;
  if (canonical) {
    try { oclSmiles = canonical.get_smiles(); } finally { canonical.delete(); }
  }
  const oclCip = JSON.stringify(ocl.perceiveStereoCentersFromMolfile(molfile).slice(0, molecule.atoms.length)
    .map((atom, index) => atom.descriptor === "unspecified" ? undefined : [index, atom.descriptor]).filter(Boolean));
  return { dative, rdkitSmiles, rdkitCip, oclSmiles, oclCip };
}

describe("the test readers", () => {
  it("tell (R)- from (S)-2-butanol by SMILES and CIP in both readers", async () => {
    const { drawSmiles } = await import("../atomPull/atomPullTestKit");
    const rdkit = await ensureRdkit();
    const [r, s] = ["C[C@@H](O)CC", "C[C@H](O)CC"].map(smiles => readCompound(rdkit, drawSmiles(rdkit, smiles)));
    expect(r!.rdkitSmiles).not.toBe(s!.rdkitSmiles);
    expect(r!.oclSmiles).toBe(r!.rdkitSmiles);
    expect(r!.rdkitCip).toMatch(/R/);
    expect(s!.oclCip).toMatch(/S/);
  });
});
