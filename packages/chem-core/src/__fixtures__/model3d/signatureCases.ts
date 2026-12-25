import type { MoleculeAtom, MoleculeBond, MoleculeObject } from "../../schemas";

// Drawings whose conformer signatures saved files already hold. The expected strings were
// captured from the desktop implementation before it moved into chem-core; they must never change.

type AtomInput = Partial<MoleculeAtom> & Pick<MoleculeAtom, "id" | "element" | "x" | "y">;
type BondInput = Partial<MoleculeBond> & Pick<MoleculeBond, "id" | "fromAtomId" | "toAtomId">;

export function signatureMolecule(atoms: AtomInput[], bonds: BondInput[], extra: Partial<MoleculeObject> = {}): MoleculeObject {
  return {
    id: "mol", type: "molecule", x: 0, y: 0, width: 100, height: 100, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "",
    atoms: atoms.map(atom => ({ formalCharge: 0, ...atom })),
    bonds: bonds.map(bond => ({ order: "single", ...bond })),
    superatoms: [], rGroups: [], ...extra
  };
}

const chain = signatureMolecule(
  [{ id: "a0", element: "C", x: 100, y: 100 }, { id: "a1", element: "C", x: 130, y: 100 },
    { id: "a2", element: "C", x: 160, y: 100 }, { id: "a3", element: "C", x: 190, y: 100 }],
  [{ id: "b0", fromAtomId: "a0", toAtomId: "a1" }, { id: "b1", fromAtomId: "a1", toAtomId: "a2" },
    { id: "b2", fromAtomId: "a2", toAtomId: "a3" }]);

const center = (style: "wedge" | "hashed", hydrogen: boolean) => signatureMolecule(
  [{ id: "a0", element: "C", x: 0, y: 0 }, { id: "a1", element: "F", x: 2, y: 0 },
    { id: "a2", element: "Cl", x: -1, y: 2 }, { id: "a3", element: "Br", x: -1, y: -2 },
    ...(hydrogen ? [{ id: "a4", element: "H", x: -0.5, y: 0 }] : [])],
  ["a1", "a2", "a3", ...(hydrogen ? ["a4"] : [])].map((id, i) => ({
    id: `b${i}`, fromAtomId: "a0", toAtomId: id, ...(i === 0 ? { display: { bondStyle: style } } : {})
  })));

const alkene = (y3: number, either = false) => signatureMolecule(
  [{ id: "a0", element: "C", x: 100, y: 130 }, { id: "a1", element: "C", x: 130, y: 100 },
    { id: "a2", element: "C", x: 160, y: 100 }, { id: "a3", element: "C", x: 190, y: y3 }],
  [{ id: "b0", fromAtomId: "a0", toAtomId: "a1" },
    { id: "b1", fromAtomId: "a1", toAtomId: "a2", order: "double", ...(either ? { stereo: "either" as const } : {}) },
    { id: "b2", fromAtomId: "a2", toAtomId: "a3" }]);

export const signatureCases: { name: string; molecule: MoleculeObject }[] = [
  { name: "empty", molecule: signatureMolecule([], []) },
  { name: "chain", molecule: chain },
  { name: "wedge", molecule: center("wedge", false) },
  { name: "hashed with H", molecule: center("hashed", true) },
  { name: "trans alkene", molecule: alkene(70) },
  { name: "cis alkene", molecule: alkene(130) },
  { name: "either alkene", molecule: alkene(70, true) },
  { name: "charged labels and a hydrogen bond", molecule: signatureMolecule(
    [{ id: "n", element: "N", x: 0, y: 0, formalCharge: 1 }, { id: "o", element: "OMe", x: 20, y: 0 },
      { id: "h", element: "H", x: 0, y: 20 }, { id: "o2", element: "O", x: 0, y: 40, formalCharge: -1 }],
    [{ id: "b0", fromAtomId: "n", toAtomId: "o", order: "aromatic" }, { id: "b1", fromAtomId: "n", toAtomId: "h" },
      { id: "hb", fromAtomId: "h", toAtomId: "o2", order: "hydrogen" }, { id: "b2", fromAtomId: "o", toAtomId: "o2", order: "triple",
        display: { bondStyle: "bold" } }]) },
  { name: "unknown order and wavy", molecule: signatureMolecule(
    [{ id: "x", element: "C", x: 0, y: 0 }, { id: "y", element: "C", x: 10, y: 5 }, { id: "z", element: "S", x: 20, y: 0 }],
    [{ id: "b0", fromAtomId: "x", toAtomId: "y", order: "unknown" }, { id: "b1", fromAtomId: "y", toAtomId: "z", display: { bondStyle: "wavy" } }]) },
  { name: "dative", molecule: signatureMolecule(
    [{ id: "fe", element: "Fe", x: 0, y: 0 }, { id: "n", element: "NH3", x: 10, y: 0 }],
    [{ id: "d", fromAtomId: "n", toAtomId: "fe", display: { bondStyle: "dashed", dativeArrow: true } }]) }
];
