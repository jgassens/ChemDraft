import {
  buildModel3dRecord, createEmptyDocument, withModel3d,
  type BuildModel3dInput, type DocumentObject, type DocumentPage, type Model3dAtom, type MoleculeObject
} from "@chemdraft/chem-core";
import data from "./storedModel3d.fixture.json";

// The JSON was made once with the vendored rdkit-adapter MinimalLib: for each SMILES, the drawing is
// set_new_coords(false) and the shape generate_3d_embed({ seed: 42 }), read from their V2000 molblocks
// (drawn atoms first, then the added hydrogens; bond rows are [from, to, order, stereo]). RDKit leaves
// a lone ion at the origin, so the sodium was moved by hand to 2.4 Å from the oxygens.
export type StoredModel3dFixture = keyof typeof data;

const UNITS_PER_ANGSTROM = 16;

/** The named molecule drawn around (x, y) with 22-unit bonds, holding its 3D model above the drawing. */
export function storedModel3dMolecule(name: StoredModel3dFixture, options: {
  id?: string;
  x?: number;
  y?: number;
  /** Leave the wedges out, so that a flipped drawing is the same structure. */
  plain?: boolean;
  show?: BuildModel3dInput["show"];
  settings?: BuildModel3dInput["settings"];
  view?: Partial<BuildModel3dInput["view"]>;
} = {}): MoleculeObject {
  const { drawn, drawnBonds, shape, addedBonds } = data[name];
  const size = 22 / 1.5, x = options.x ?? 300, y = options.y ?? 300;
  const atoms = drawn.map(([element, formalCharge, dx, dy], index) => ({
    id: `a${index}`, element: String(element), formalCharge: Number(formalCharge), x: x + Number(dx) * size, y: y - Number(dy) * size
  }));
  const order = (value: number) => value === 2 ? "double" as const : "single" as const;
  const molecule: MoleculeObject = {
    id: options.id ?? name, type: "molecule", x: x - 100, y: y - 60, width: 200, height: 120, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "", superatoms: [], rGroups: [], atoms,
    bonds: drawnBonds.map(([from, to, kind, stereo], index) => ({
      id: `b${index}`, fromAtomId: `a${from}`, toAtomId: `a${to}`, order: order(kind!),
      ...(stereo && !options.plain ? { display: { bondStyle: stereo === 1 ? "wedge" as const : "hashed" as const } } : {})
    }))
  };
  const modelAtoms = shape.map(([element], index): Model3dAtom => index < atoms.length
    ? { id: `a${index}`, element: String(element), formalCharge: atoms[index]!.formalCharge }
    : { parent: addedBonds.find(([, hydrogen]) => hydrogen === index)![0]!, element: String(element) });
  return withModel3d(molecule, buildModel3dRecord({
    molecule, atoms: modelAtoms,
    bonds: [...drawnBonds.map(([from, to, kind]) => [from!, to!, order(kind!)] as const),
      ...addedBonds.map(([from, to]) => [from!, to!, "single"] as const)],
    coords3d: shape.flatMap(([, ...position]) => position.map(Number)),
    view: { rotation: { w: 0.95, x: -0.25, y: 0.15, z: 0.05 }, unitsPerAngstrom: UNITS_PER_ANGSTROM, offset: { x: 0, y: -130 }, ...options.view },
    show: options.show ?? "3d", settings: { hydrogens: "all", ...options.settings }, updatedAt: "2026-12-25T08:00:00.000Z"
  }));
}

export function storedModel3dPage(objects: DocumentObject[]): DocumentPage {
  return { ...createEmptyDocument({ now: "2026-12-25T08:00:00.000Z", pageId: "page_1" }).pages[0]!, objects };
}
