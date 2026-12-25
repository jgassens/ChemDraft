import { chemicalBonds, chemicalMolecule } from "./bondGraph";
import type { MoleculeObject } from "./schemas";

// The drawing signatures saved 3D shapes are checked against (Spin 3D and the 3D Workshop).
// Moved here unchanged from the desktop app so chem-core can judge a stored shape without the app;
// saved files hold these strings, so not one byte of their output may change
// (__fixtures__/model3d/conformerSignatures.json).

/** Ligand-relative 2D stereo, independent of CIP priorities and atom traversal. The same
 * ligand ids are used before/after projection; reflection flips both sides together.
 * This is a conservative geometry guard, not a second chemical stereo perceiver. */
export function doubleBondStereoState(molecule: MoleculeObject): Map<string, "either" | -1 | 0 | 1> {
  const atoms = new Map(molecule.atoms.map(atom => [atom.id, atom]));
  const neighbors = new Map<string, string[]>();
  // A hydrogen-bonded partner is no ligand of the double bond.
  for (const bond of chemicalBonds(molecule.bonds)) {
    for (const [a, b] of [[bond.fromAtomId, bond.toAtomId], [bond.toAtomId, bond.fromAtomId]]) {
      const adjacent = neighbors.get(a) ?? [];
      adjacent.push(b);
      neighbors.set(a, adjacent);
    }
  }
  const states = new Map<string, "either" | -1 | 0 | 1>();
  for (const bond of molecule.bonds) {
    if (bond.order !== "double") continue;
    if (bond.stereo === "either") { states.set(bond.id, "either"); continue; }
    const a = atoms.get(bond.fromAtomId);
    const b = atoms.get(bond.toAtomId);
    if (!a || !b) continue;
    const left = (neighbors.get(a.id) ?? []).filter(id => id !== b.id).sort()[0];
    const right = (neighbors.get(b.id) ?? []).filter(id => id !== a.id).sort()[0];
    if (!left || !right) continue; // terminal double bond, including C=O
    const side = (id: string, origin: typeof a) => {
      const ligand = atoms.get(id);
      if (!ligand) return 0;
      const dx = b.x - a.x, dy = b.y - a.y;
      const lx = ligand.x - origin.x, ly = ligand.y - origin.y;
      const cross = (dx * ly - dy * lx) / (Math.hypot(dx, dy) * Math.hypot(lx, ly));
      return !Number.isFinite(cross) || Math.abs(cross) < 1e-5 ? 0 : Math.sign(cross);
    };
    states.set(bond.id, side(left, a) * side(right, b) as -1 | 0 | 1);
  }
  return states;
}

/** Exact pre-stereo signature (373f5111), used only to recognize saved legacy models. */
export function legacyConformerGraphSignature(drawn: MoleculeObject): string {
  const molecule = chemicalMolecule(drawn);
  const atoms = molecule.atoms.map((atom) => `${atom.id}:${atom.element}:${atom.formalCharge}`).join(",");
  const bonds = molecule.bonds.map((bond) => `${bond.fromAtomId}>${bond.toAtomId}:${bond.order}`).join(",");
  return `${atoms}|${bonds}`;
}

// Fingerprint drawing stereo intent without an engine or conformer geometry. Double-bond
// relative sides and wedged-centre neighbour turns are conservative drawing checks, not perception.
// A conformer is built without hydrogen bonds, so drawing or erasing one keeps it valid.
export function conformerGraphSignature(drawn: MoleculeObject): string {
  const molecule = chemicalMolecule(drawn);
  const atoms = molecule.atoms.map((atom) => `${atom.id}:${atom.element}:${atom.formalCharge}`).join(",");
  const doubleStereo = doubleBondStereoState(molecule);
  const bonds = molecule.bonds.map((bond) => `${bond.fromAtomId}>${bond.toAtomId}:${bond.order}` +
    (doubleStereo.has(bond.id) ? `:${doubleStereo.get(bond.id)}` : "") +
    (["wedge", "hashed"].includes(bond.display?.bondStyle ?? "") ? `:${bond.display!.bondStyle}` : "")).join(",");
  const atomsById = new Map(molecule.atoms.map(atom => [atom.id, atom]));
  const neighbors = new Map<string, string[]>();
  const wedgedCenters = new Set<string>();
  for (const bond of molecule.bonds) {
    for (const [a, b] of [[bond.fromAtomId, bond.toAtomId], [bond.toAtomId, bond.fromAtomId]]) {
      const adjacent = neighbors.get(a) ?? [];
      adjacent.push(b);
      neighbors.set(a, adjacent);
    }
    if (["wedge", "hashed"].includes(bond.display?.bondStyle ?? "")) wedgedCenters.add(bond.fromAtomId);
  }
  // Bond styles above record which ligands point towards/away. Signed turns of every
  // id-ordered neighbour pair record ligand-order changes. Neighbour-triangle turns
  // also catch inversion with four explicit ligands when one moves across the other
  // ligands' line without changing its direction from the centre.
  // Translation and in-plane rotation preserve them; reflection reverses them. This may
  // invalidate a harmless geometry edit too, which is safer than reusing the wrong enantiomer.
  const parity = [...wedgedCenters].sort().map(id => {
    const center = atomsById.get(id);
    const adjacent = [...new Set(neighbors.get(id))].sort();
    const turns: number[] = [];
    for (let i = 0; i < adjacent.length; i++) {
      for (let j = i + 1; j < adjacent.length; j++) {
        const a = atomsById.get(adjacent[i]), b = atomsById.get(adjacent[j]);
        if (!center || !a || !b) { turns.push(0); continue; }
        const ax = a.x - center.x, ay = a.y - center.y;
        const bx = b.x - center.x, by = b.y - center.y;
        const cross = (ax * by - ay * bx) / (Math.hypot(ax, ay) * Math.hypot(bx, by));
        turns.push(!Number.isFinite(cross) || Math.abs(cross) < 1e-8 ? 0 : Math.sign(cross));
        for (let k = j + 1; k < adjacent.length; k++) {
          const c = atomsById.get(adjacent[k]);
          if (!c) { turns.push(0); continue; }
          const abx = b.x - a.x, aby = b.y - a.y;
          const acx = c.x - a.x, acy = c.y - a.y;
          const triangle = (abx * acy - aby * acx) / (Math.hypot(abx, aby) * Math.hypot(acx, acy));
          turns.push(!Number.isFinite(triangle) || Math.abs(triangle) < 1e-8 ? 0 : Math.sign(triangle));
        }
      }
    }
    return `${id}:${adjacent.join(",")}:${turns.join(",")}`;
  });
  return `${atoms}|${bonds}${parity.length ? `|wedge-turns:${parity.join(";")}` : ""}`;
}
