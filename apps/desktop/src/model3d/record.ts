import {
  buildModel3dRecord, chemicalBonds, isDativeBond, moleculeBeforeTilt,
  type BuildModel3dInput, type Model3dAtom, type Model3dBond, type Model3dBondOrder, type Model3dEngine,
  type Model3dReadonly, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { atomPullStandIns, molfileAtomSymbols } from "../atomPull/engineInput";
import type { AtomPullSession, AtomPullState } from "../atomPull/atomPullController";
import type { HydrogenPlacement } from "../chemistry3d/hydrogens";
import { serializeEngine3dMolfile } from "../engine3dSidecar";
import { isModel3dDrawingView, type Model3dDrawingView } from "./view";

export const MODEL3D_ENGINE: Model3dEngine = Object.freeze({
  name: "avogadro3d-wasm", version: "engine3d-module-1", forceField: "UFF"
});

export interface Model3dSessionRecordInput {
  molecule: MoleculeObject;
  session: Pick<AtomPullSession, "standInAtoms" | "standInHydrogens">;
  state: Pick<AtomPullState, "drawn" | "hydrogens" | "hydrogenParents">;
  /** On the drawing as it is now; a record's own view is refused (`storedModel3dView` moves it there). */
  view: Model3dDrawingView;
  show?: BuildModel3dInput["show"];
  settings?: BuildModel3dInput["settings"];
  engine?: Model3dEngine;
  updatedAt?: string;
  extra?: Record<string, unknown>;
}

/** The session's checked shape as a stored record; the engine's bond orders never replace the drawing's. */
export function buildModel3dRecordFromSession(input: Model3dSessionRecordInput): Model3dRecordV1 {
  const { molecule, session, state } = input;
  if (!isModel3dDrawingView(input.view)) {
    throw new RangeError("The 3D model's view must be placed on the drawing as it is now (model3dDrawingView or storedModel3dView).");
  }
  const drawnCount = molecule.atoms.length;
  if (state.drawn.length !== drawnCount * 3 || state.hydrogens.length !== state.hydrogenParents.length * 3) {
    throw new RangeError("The 3D session's coordinates do not match its atoms.");
  }
  const standing = atomPullStandIns(moleculeBeforeTilt(molecule), serializeEngine3dMolfile(molecule, []));
  // The engine's own atoms: a label ("OH", "Me", "OMe") is the element the engine simulated in its place,
  // never the label's text. D and T stay as drawn, for the renderer.
  const symbols = molfileAtomSymbols(standing.molfile);
  const hidden = new Set(session.standInHydrogens);
  const atoms: Model3dAtom[] = molecule.atoms.map((atom, index) => ({
    element: atom.element === "D" || atom.element === "T" ? atom.element : symbols[index] ?? "",
    // The drawing's charge: a stand-in's own ("NO2" as N+) would show a charge the label does not have.
    ...(atom.formalCharge ? { formalCharge: atom.formalCharge } : {}),
    id: atom.id
  }));
  const bonds: Model3dBond[] = chemicalBonds(molecule.bonds).map(bond => [
    molecule.atoms.findIndex(atom => atom.id === bond.fromAtomId),
    molecule.atoms.findIndex(atom => atom.id === bond.toAtomId),
    (isDativeBond(bond) ? "dative" : bond.order) as Model3dBondOrder
  ]);
  const coords3d = Array.from(state.drawn);
  state.hydrogenParents.forEach((parent, h) => {
    const engineAtom = drawnCount + h;
    if (hidden.has(engineAtom)) return;
    if (!Number.isInteger(parent) || parent < 0 || parent >= drawnCount) {
      throw new RangeError("The 3D session has a hydrogen on no drawn atom.");
    }
    const recordIndex = atoms.length;
    atoms.push({ element: "H", parent });
    bonds.push([parent, recordIndex, "single"]);
    coords3d.push(state.hydrogens[3 * h]!, state.hydrogens[3 * h + 1]!, state.hydrogens[3 * h + 2]!);
  });
  const { rotation, unitsPerAngstrom, offset } = input.view;
  return buildModel3dRecord({
    molecule, atoms, bonds, coords3d, view: { rotation, unitsPerAngstrom, offset }, show: input.show, settings: input.settings,
    engine: input.engine ?? MODEL3D_ENGINE, updatedAt: input.updatedAt, extra: input.extra
  });
}

export interface Model3dSessionSeed {
  /** Drawn atoms in the molecule's atom order, as openAtomPull takes them. */
  coords: Float64Array;
  /** Ordinary added hydrogens; stand-in hydrogens are deliberately absent and placed afresh. */
  givenHydrogens: HydrogenPlacement;
}

/** Maps a current record back to the session's atom order without trusting its stored order. */
export function model3dSessionSeed(
  molecule: MoleculeObject, record: Model3dReadonly<Model3dRecordV1>
): Model3dSessionSeed {
  if (record.coords3d.length !== record.atoms.length * 3) throw new RangeError("The stored model has incomplete coordinates.");
  const standing = atomPullStandIns(moleculeBeforeTilt(molecule), serializeEngine3dMolfile(molecule, []));
  const byId = new Map(record.atoms.flatMap((atom, index) => atom.id === undefined ? [] : [[atom.id, index] as const]));
  const recordIndex = molecule.atoms.map(atom => byId.get(atom.id));
  if (byId.size !== molecule.atoms.length || recordIndex.some(index => index === undefined)) {
    throw new RangeError("The stored model's drawn atoms do not match this molecule.");
  }
  const coords = new Float64Array(molecule.atoms.length * 3);
  recordIndex.forEach((stored, drawn) => {
    for (let axis = 0; axis < 3; axis += 1) coords[3 * drawn + axis] = record.coords3d[3 * stored! + axis]!;
  });
  const hydrogenCoords: number[] = [];
  const parents: number[] = [];
  record.atoms.forEach((atom, stored) => {
    if (atom.id !== undefined) return;
    if (atom.element !== "H") throw new RangeError("The stored model has hidden heavy atoms this session cannot reopen.");
    const parentRecord = record.atoms[atom.parent];
    if (!parentRecord?.id) throw new RangeError("The stored model has a hydrogen with no drawn parent.");
    const parent = molecule.atoms.findIndex(candidate => candidate.id === parentRecord.id);
    if (parent < 0) throw new RangeError("The stored model has a hydrogen on an unknown atom.");
    // The view omits these hydrogens because they represent the rest of a label, not drawn chemistry.
    if (standing.atoms.includes(parent)) return;
    parents.push(parent);
    hydrogenCoords.push(...record.coords3d.slice(3 * stored, 3 * stored + 3));
  });
  if (![...coords, ...hydrogenCoords].every(Number.isFinite)) throw new RangeError("The stored model has coordinates that are not finite.");
  return { coords, givenHydrogens: { coords: Float64Array.from(hydrogenCoords), parents } };
}
