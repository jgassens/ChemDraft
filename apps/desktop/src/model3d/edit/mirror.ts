/**
 * The flat drawing with one side of a bond mirrored over it, as the app's own E/Z flip does it: each atom of that side
 * goes to its mirror image in the bond's line, and wedges and hashed bonds there change places, so that every center
 * keeps its side. Around a single bond, or a double bond with two equal groups at one end, that draws the same
 * compound the other way round (`setBondOrder` has RDKit check it). Ids, and what is kept under them, stay. Pure.
 */
import { chemicalMolecule, reflectPointAcrossLine, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { normalizeNativeMoleculeGeometry } from "@chemdraft/document-workflow-core";
import { doubleBondReflectionEnd } from "../../documentWorkflow";
import { stable } from "./declaredChange";
import { groupsName } from "./exchange";
import { hasStatedSide } from "./setBondOrderGroups";
import { withoutZincDativeBonds } from "../zinc";

/** Whether something else in the document refers to one of these atoms or bonds, or (`moved`) would no longer hold them. */
export type Referred = (atoms: ReadonlySet<string>, bonds: ReadonlySet<string>, moved?: boolean) => boolean;

/**
 * The atoms on each side of `bond`, the smaller side first; undefined for a bond in a ring. Worked out on the whole
 * drawing, so that a zinc a ligand holds by one donor turns with it. Only where a ring goes through the bond is it
 * worked out again without the dative bonds to zinc: a ring only they close is none, and those bonds stay on their
 * atoms, drawn across.
 */
function sidesOf(drawn: MoleculeObject, bond: MoleculeBond): [Set<string>, Set<string>] | undefined {
  const whole = sidesIn(drawn, bond);
  if (whole) return whole;
  const bare = withoutZincDativeBonds(drawn);
  return bare === drawn ? undefined : sidesIn(bare, bond);
}

function sidesIn(molecule: MoleculeObject, bond: MoleculeBond): [Set<string>, Set<string>] | undefined {
  const smaller = doubleBondReflectionEnd(molecule, bond);
  if (!smaller) return undefined;
  // The other side: all that hangs on the other end, not the molecule's other pieces.
  const other = new Set([smaller.has(bond.fromAtomId) ? bond.toAtomId : bond.fromAtomId]);
  const { bonds } = chemicalMolecule(molecule);
  for (const id of other) for (const { id: edge, fromAtomId: a, toAtomId: b } of bonds) {
    if (edge === bond.id) continue;
    if (a === id) other.add(b);
    if (b === id) other.add(a);
  }
  return [smaller, other];
}

const OPPOSITE = { wedge: "hashed", hashed: "wedge", left: "right", right: "left" } as const;
const opposite = <T extends string | undefined>(value: T) => (OPPOSITE[value as keyof typeof OPPOSITE] ?? value) as T;

function mirroredSide(molecule: MoleculeObject, bond: MoleculeBond, side: ReadonlySet<string>): MoleculeObject {
  const [from, to] = [bond.fromAtomId, bond.toAtomId].map(id => molecule.atoms.find(atom => atom.id === id)!);
  const atoms = molecule.atoms.map(atom => side.has(atom.id) && atom !== from && atom !== to
    ? { ...atom, ...reflectPointAcrossLine(atom, from!, to!) } : atom);
  const bonds = molecule.bonds.map(edge => {
    // A mark belongs to the atom at its narrow end; one on the mirrored bond itself, too.
    const within = side.has(edge.fromAtomId) && side.has(edge.toAtomId);
    if (!edge.display || !(within || (edge.id === bond.id && side.has(edge.fromAtomId)))) return edge;
    const { bondStyle, doubleBondSide } = edge.display;
    return { ...edge, display: {
      ...edge.display, ...(bondStyle ? { bondStyle: opposite(bondStyle) } : {}),
      // The second line stays on the same side of its neighbors: inside a ring it stays inside.
      ...(within && doubleBondSide ? { doubleBondSide: opposite(doubleBondSide) } : {})
    } };
  });
  return normalizeNativeMoleculeGeometry({ ...molecule, atoms, bonds });
}

/**
 * `molecule` with the smaller side of `bondId` mirrored, or the other one where something with a place of its own holds
 * on to an atom or bond that would move: another object of the document (`referred`), a superatom or an R-group. A
 * reason when neither side can move.
 */
export function mirroredOver(molecule: MoleculeObject, bondId: string, referred: Referred = () => false): MoleculeObject | { reason: string } {
  const bond = molecule.bonds.find(each => each.id === bondId);
  const sides = bond && sidesOf(molecule, bond);
  if (!bond || !sides) return { reason: "the drawing can't be turned over a bond in a ring" };
  for (const side of sides) {
    // The end on the line stays where it is.
    const atoms = new Set([...side].filter(id => id !== bond.fromAtomId && id !== bond.toAtomId));
    const bonds = new Set(molecule.bonds.filter(each => atoms.has(each.fromAtomId) || atoms.has(each.toAtomId)).map(each => each.id));
    if (!groupsName(molecule, atoms, bonds) && !referred(atoms, bonds, true)) return mirroredSide(molecule, bond, side);
  }
  return { reason: "something drawn at both sides of the bond would be left behind if the drawing were turned to match the model" };
}

/** Why `mirrored.molecule` is not exactly `before` mirrored over those bonds, or undefined: made again and compared. */
export function mirrorProblem(before: MoleculeObject, mirrored: { molecule: MoleculeObject; over: readonly string[] }): string | undefined {
  if (!mirrored.over.length || new Set(mirrored.over).size !== mirrored.over.length) return "the drawing was mirrored over no bond, or twice over one";
  // Which side moved is not said: each bond has two, so every choice is made.
  let made = [before];
  for (const id of mirrored.over) {
    const bond = before.bonds.find(each => each.id === id);
    if (!bond || !["single", "double"].includes(bond.order)) return `the drawing can't be mirrored over ${id}`;
    if (!sidesOf(before, bond)) return `${id} is in a ring, so the drawing can't be mirrored over it`;
    // Turned over, a double bond that has a side states the other one: that is another compound.
    if ([before, mirrored.molecule].some(each => hasStatedSide(each, id))) return `${id} is a double bond with a stated side, which turning the drawing would change`;
    made = made.flatMap(each => sidesOf(each, bond)!.map(side => mirroredSide(each, bond, side)));
  }
  const text = stable(mirrored.molecule);
  return made.some(each => stable(each) === text) ? undefined : "the drawing changed by more than the mirrored side";
}
