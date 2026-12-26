/**
 * Test support for drawing a stored 3D model's view: a molecule placed on a page, a record stored for it as the
 * Workshop stores one (Spin 3D's conformer, RDKit's hydrogens on it, the app's record builder), the structures the
 * corpus draws, and both chemistry readers' view of a drawing (canonical SMILES with stereo, CIP labels, and the
 * bonds SMILES can't show). `drawView.kit.test.ts` checks that each structure is what its name says.
 */
import {
  applyPatch, buildModel3dRecord, isDativeBond, readModel3d, withModel3d, type ChemDraftDocument, type DocumentObject,
  type Model3dAtom, type Model3dBond, type Model3dQuaternion, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { liveStereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import * as ocl from "@chemdraft/ocl-adapter";
import { ensureRdkit, type RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { Molecule } from "openchemlib";
import { beforeAll } from "vitest";
import { atomPullStandIns } from "../atomPull/engineInput";
import { drawSmiles, relabel, spin3dShape } from "../atomPull/atomPullTestKit";
import { placeHydrogensOnShape } from "../chemistry3d/hydrogens";
import {
  applyChargeToolAtNativeAtom, createPhase4Document, getSelectedMolecule, insertNativeMolfileMolecule, normalizeCommittedDocument,
  reconcileNativeChargeMarks
} from "../documentWorkflow";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { supportedDativeContact } from "../interaction/overfilledSpelledLabels";
import { quatFromAxisAngle, quatMultiply, quatNormalize, type Quaternion } from "../interaction/rotation3d";
import { placeSpinFragments, spinBondPairs } from "../interaction/spinFragmentPlacement";
import { drawingFittedViewQuaternion, overlayScale } from "../interaction/spinOverlay";
import type { Spin3dFlattenOcl } from "./drawView";
import { buildModel3dRecordFromSession } from "./record";
import { model3dDrawingView } from "./view";

// Registered in every test file that imports this one, as the Spin 3D tests load RDKit.
beforeAll(async () => {
  installNodeRdkitModuleLoader();
  await ensureRdkit();
}, 60_000);

/** The module the window loads, as it hands it in. */
export const OCL: Spin3dFlattenOcl = ocl;

export const UPDATED_AT = "2026-12-25T12:00:00.000Z";

type PageObjects = ChemDraftDocument["pages"][number]["objects"];

/** A committed document (normalized as every commit is) whose first page holds `molecule`, then `others`. */
export function documentWith(molecule: MoleculeObject, others: PageObjects = []): ChemDraftDocument {
  const base = createPhase4Document("Draw view");
  const page = base.pages[0]!;
  return normalizeCommittedDocument({ ...base, pages: [{ ...page, objects: [molecule, ...others], crossings: [] }, ...base.pages.slice(1)] });
}

/** `molecule` on a committed page, as the app holds it, with a record of `shape` stored on it. */
export function storedDocument(
  molecule: MoleculeObject, shape: StoredShape, options: Parameters<typeof recordFor>[2] = {}, others: PageObjects = []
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
  /** Radical dots put on atoms (by index) as the charge tool puts them: how ChemDraft stores a radical. */
  radicalAt?: readonly number[];
  /** Fewer angles for large molecules, to keep a file under two minutes. */
  large?: boolean;
  /** The views that may be refused: none for any structure not listed with a reason. */
  refusals?: { upTo: number | "every"; why: string; reason?: RegExp };
}

/** A structure on a committed page: the molecule as the page holds it, and the marks beside it. */
export function placeStructure(structure: Structure, rdkit: RdkitMinimalModule): { molecule: MoleculeObject; others: PageObjects } {
  const drawing = structure.draw(rdkit);
  let document = documentWith(drawing);
  for (const index of structure.radicalAt ?? []) {
    const atom = moleculeIn(document, drawing.id).atoms[index]!;
    document = normalizeCommittedDocument(reconcileNativeChargeMarks(applyChargeToolAtNativeAtom(document, { kind: "radical-dot" },
      { kind: "atom", objectId: drawing.id, atomId: atom.id, distanceToPointer: 0 })));
  }
  const objects = document.pages[0]!.objects;
  return { molecule: moleculeIn(document, drawing.id), others: objects.filter(object => object.id !== drawing.id) as DocumentObject[] };
}

const fromSmiles = (name: string, smiles: string, extra: Partial<Structure> = {}): Structure =>
  ({ name, draw: rdkit => drawSmiles(rdkit, smiles), ...extra });

/** A molecule's bonds edited by index: `[index, changes]`. */
function withBonds(molecule: MoleculeObject, edits: readonly [number, Partial<MoleculeObject["bonds"][number]>][]): MoleculeObject {
  const bonds = molecule.bonds.map((bond, index) => {
    const edit = edits.find(([at]) => at === index);
    return edit ? { ...bond, ...edit[1] } : bond;
  });
  return { ...molecule, bonds };
}

/** The bond between the atoms at two indices. */
export function bondIndex(molecule: MoleculeObject, a: number, b: number): number {
  const [ida, idb] = [molecule.atoms[a]!.id, molecule.atoms[b]!.id];
  const found = molecule.bonds.findIndex(bond => (bond.fromAtomId === ida && bond.toAtomId === idb) || (bond.fromAtomId === idb && bond.toAtomId === ida));
  if (found < 0) throw new Error(`no bond ${a}-${b}`);
  return found;
}

/** A wedge from the atom at `from` to the atom at `to`, drawn from that end. */
function wedgeFrom(molecule: MoleculeObject, from: number, to: number, style: "wedge" | "hashed" = "wedge"): MoleculeObject {
  return withBonds(molecule, [[bondIndex(molecule, from, to),
    { fromAtomId: molecule.atoms[from]!.id, toAtomId: molecule.atoms[to]!.id, display: { bondStyle: style } }]]);
}

/**
 * (R)-1-chloro-1-fluoroethane drawn with its hydrogen hashed and one more bond of the center wedged: the first
 * of the center's other bonds whose wedge keeps what both readers read, so the two marks agree.
 */
function wedgeAndHashedHydrogen(rdkit: RdkitMinimalModule): MoleculeObject {
  // Atoms: 0 H (hashed from the center), 1 the center, 2 C, 3 F, 4 Cl.
  const hashed = drawSmilesWithHydrogens(rdkit, "[H][C@@](C)(F)Cl");
  const reading = readCompound(rdkit, hashed);
  for (const other of [2, 3, 4]) {
    const both = wedgeFrom(hashed, 1, other);
    if (JSON.stringify(readCompound(rdkit, both)) === JSON.stringify(reading)) return both;
  }
  throw new Error("no wedge agrees with the hashed hydrogen");
}

export const STRUCTURES: readonly Structure[] = [
  fromSmiles("beta-D-glucopyranose", "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O", {
    refusals: { upTo: 1, why: "turned 45° about x, a center's bonds overlap in the view and its wedge can't be drawn; Spin 3D asks for a slight turn",
      reason: /would lose its stereo assignment from this view/ }
  }),
  fromSmiles("D-fructofuranose", "OC[C@H]1O[C@@](O)(CO)[C@@H](O)[C@@H]1O"),
  fromSmiles("cholesterol", "C[C@H](CCCC(C)C)[C@H]1CC[C@@H]2[C@@]1(CC[C@H]3[C@H]2CC=C4[C@@]3(CC[C@@H](C4)O)C)C", { large: true }),
  fromSmiles("testosterone", "C[C@]12CC[C@H]3[C@H]([C@@H]1CC[C@@H]2O)CCC4=CC(=O)CC[C@]34C", {
    large: true, refusals: { upTo: 1, why: "edge-on about x, a center's bonds overlap in the view and its wedge can't be drawn; Spin 3D asks for a slight turn",
      reason: /would lose its stereo assignment from this view/ }
  }),
  fromSmiles("camphor (bridged)", "CC1(C)[C@@H]2CC[C@@]1(C)C(=O)C2"),
  fromSmiles("cubane (cage)", "C12C3C4C1C5C2C3C45"),
  fromSmiles("adamantane (cage)", "C1C2CC3CC1CC(C2)C3"),
  fromSmiles("spiro center", "C[C@H]1CCC2(C1)CCCCC2"),
  fromSmiles("methyl phenyl sulfoxide", "C[S@@](=O)c1ccccc1"),
  fromSmiles("betaine (quaternary ammonium)", "C[N+](C)(C)CC(=O)[O-]"),
  fromSmiles("(2E,4Z)-hexadiene", "C/C=C/C=C\\C"),
  { name: "one center with a wedge and a hashed hydrogen", draw: wedgeAndHashedHydrogen },
  { name: "typed OMe", draw: rdkit => relabel(drawSmiles(rdkit, "C[C@@H](O)CC"), { 2: "OMe" }) },
  // Drawn with Br so the center is wedged, then the Br typed over as "Ph".
  { name: "a specified center beside a typed Ph", draw: rdkit => relabel(drawSmiles(rdkit, "C[C@@H](Br)CCO"), { 2: "Ph" }) },
  { name: "typed OH", draw: rdkit => relabel(drawSmiles(rdkit, "C[C@@H](O)c1ccccc1"), { 2: "OH" }) },
  fromSmiles("L-alanine zwitterion (charges)", "C[C@@H]([NH3+])C(=O)[O-]"),
  fromSmiles("ethanol-1-d (isotope center)", "C[C@@H]([2H])O"),
  { name: "propyl radical (a radical dot)", draw: rdkit => drawSmiles(rdkit, "CCC"), radicalAt: [2] },
  {
    name: "typed NH3 on a dative bond",
    draw: rdkit => {
      const molecule = relabel(drawSmiles(rdkit, "C/C=C/CN"), { 4: "NH3" });
      return withBonds(molecule, [[bondIndex(molecule, 3, 4), { display: { bondStyle: "dashed" } }]]);
    },
    // Known: the commit guard's OpenChemLib reading of the flattened E double bond beside the dative NH3 comes out
    // unspecified at four angles (face-on, y 30°, y 180°, z 90°), so the guard refuses rather than change it.
    refusals: { upTo: 4, why: "the commit guard reads the E double bond beside the dative NH3 as unspecified", reason: /would read no E\/Z/ }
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
  fromSmiles("2,3-pentadiene (allene, axis not specified)", "CC=C=CC"),
  {
    name: "2,3-pentadiene with a specified axis",
    // A wedge from an end of the allene to its methyl.
    draw: rdkit => wedgeFrom(drawSmiles(rdkit, "CC=C=CC"), 1, 0),
    refusals: { upTo: "every", why: "a flat drawing can't keep a specified allene axis", reason: /specifies the stereochemistry of an allene axis/ }
  },
  fromSmiles("dimethyl dinitro biphenyl (biaryl, axis not specified)", "Cc1cccc([N+](=O)[O-])c1-c1c(C)cccc1[N+](=O)[O-]"),
  {
    name: "dimethyl dinitro biphenyl with a specified axis",
    // A wedge on a ring bond at the axis, as an atropisomer is drawn: RDKit reads the axis as P.
    draw: rdkit => wedgeFrom(drawSmiles(rdkit, "Cc1cccc([N+](=O)[O-])c1-c1c(C)cccc1[N+](=O)[O-]"), 5, 9),
    refusals: { upTo: "every", why: "a flat drawing can't keep a specified biaryl axis", reason: /specifies the stereochemistry of a biaryl axis/ }
  },
  fromSmiles("meso-tartaric acid (R,S)", "OC(=O)[C@H](O)[C@H](O)C(=O)O"),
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

/** `shape` seen in a mirror (z turned over): the shape of the other enantiomer, the same in every other way. */
export function mirroredShape(shape: StoredShape): StoredShape {
  const mirror = (coords: Float64Array) => coords.map((value, index) => index % 3 === 2 ? -value : value);
  return { ...shape, coords: mirror(shape.coords), hydrogens: mirror(shape.hydrogens) };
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

/** `record` with its atoms in reverse order (parents, bonds and coordinates moved with them), signed again for `molecule`. */
export function reversedRecord(molecule: MoleculeObject, record: Model3dRecordV1): Model3dRecordV1 {
  const count = record.atoms.length;
  const moved = (index: number) => count - 1 - index;
  const atoms = record.atoms.map((_, index) => record.atoms[moved(index)]!)
    .map((atom): Model3dAtom => atom.id !== undefined ? atom : { ...atom, parent: moved(atom.parent) });
  const bonds = record.bonds.map(([from, to, order]): Model3dBond => [moved(from), moved(to), order]);
  const coords3d = atoms.flatMap((_, index) => record.coords3d.slice(3 * moved(index), 3 * moved(index) + 3));
  const { drawnAt: _drawnAt, ...view } = record.view;
  return buildModel3dRecord({
    molecule, atoms, bonds, coords3d, view, show: record.show, settings: record.settings, engine: record.engine, updatedAt: record.updatedAt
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
  /**
   * Hydrogen and dative bonds by their two atoms, from first, with order and style: SMILES has no hydrogen bond, and no
   * molfile both readers read keeps a dative bond to a typed NH3.
   */
  contacts: string;
  /** Radical electrons by atom id, as the page holds them (each from a radical dot). */
  radicals: string;
  rdkitSmiles: string;
  rdkitCip: string;
  oclSmiles: string;
  oclCip: string;
}

/**
 * What both readers make of a drawing, read on the live reading (groups written out, one-element labels spelled), as
 * the commit chemistry guard reads it: RDKit's canonical SMILES with stereo and its CIP labels, OpenChemLib's
 * isomeric SMILES (canonicalized by RDKit, so only meaning differs) and its CIP labels per drawn atom; and the
 * contacts and radicals by atom id.
 */
export function readCompound(rdkit: RdkitMinimalModule, drawn: MoleculeObject): CompoundReading {
  // A typed NH3 on a dashed bond is read without that bond, as Spin 3D's reference reads it; the bond is compared apart.
  const contact = supportedDativeContact(drawn);
  const molecule = contact ? { ...drawn, bonds: drawn.bonds.filter(bond => bond.id !== contact.bondId) } : drawn;
  const contacts = JSON.stringify(drawn.bonds.filter(bond => bond.order === "hydrogen" || isDativeBond(bond) || bond.display?.bondStyle === "dashed")
    .map(bond => [bond.id, bond.fromAtomId, bond.toAtomId, bond.order, bond.display?.bondStyle ?? ""]).sort());
  const radicals = JSON.stringify(drawn.atoms.flatMap(atom => atom.markRadicals ? [[atom.id, atom.markRadicals]] : []));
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
  return { contacts, radicals, rdkitSmiles, rdkitCip, oclSmiles, oclCip };
}
