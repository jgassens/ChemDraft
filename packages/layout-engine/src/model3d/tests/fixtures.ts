import { isHydrogen } from "../elements";
import type { Model3DInput, Model3DBond, Model3DSettings } from "../types";
import ethanol from "./ethanol.json";
import caffeine from "./caffeine.json";
import ibuprofen from "./ibuprofen.json";
import large from "./large.json";

// Node, vendored rdkit-adapter/node installNodeRdkitModuleLoader(), then ensureRdkit().
// For each SMILES, get_mol(smiles).generate_3d_embed(JSON.stringify({ seed: 42, useRandomCoords: name === "large" })).
// V2000 molblock coordinates and one-based bond rows include generated H. Show ibuprofen's ring as aromatic.
const fixtures = { ethanol, caffeine, ibuprofen, large };

export function fixture(name: keyof typeof fixtures, settings: Partial<Model3DSettings> = {}): Model3DInput {
  const data = fixtures[name];
  const bonds = data.bonds.map(([a, b, order]): Model3DBond => ({
    a: String(a), b: String(b),
    order: name === "ibuprofen" && Math.min(a, b) >= 5 && Math.max(a, b) <= 10
      ? "aromatic" : order === 2 ? "double" : "single"
  }));
  const atoms = data.atoms.map(([element, x, y, z], i) => {
    const id = String(i + 1);
    const parentAtomId = isHydrogen(String(element)) ? bonds.find(b => b.b === id)?.a : undefined;
    return { id, element: String(element), position: { x: +x, y: +y, z: +z }, parentAtomId };
  });
  const rotation = { w: 1, x: name === "ibuprofen" ? 0.45 : -0.2, y: name === "ibuprofen" ? 0.3 : 0.05, z: 0.05 };
  return { atoms, bonds, settings, idPrefix: name,
    view: { rotation, center: { x: 300, y: 240 }, unitsPerAngstrom: 52, dark: false, paper: "#ffffff" } };
}
