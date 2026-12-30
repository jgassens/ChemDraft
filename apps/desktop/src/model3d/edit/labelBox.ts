// What the label box shows on an atom of a model: the flat drawing's own opening text, with the charge it is drawn with.
import type { MoleculeAtom, MoleculeObject } from "@chemdraft/chem-core";
import { atomLabelEditOpeningText } from "../../documentWindow/atomLabelEditSession";
import { atomChargeLabelSuffix } from "../../documentWorkflow";

/** The present name and charge ("Zn2+"), which the box selects whole; empty on a plain carbon, as the flat box opens. */
export function labelBoxText(molecule: MoleculeObject, atom: MoleculeAtom): string {
  const name = atomLabelEditOpeningText(molecule, atom);
  return name && `${name}${atomChargeLabelSuffix(atom.formalCharge)}`;
}
