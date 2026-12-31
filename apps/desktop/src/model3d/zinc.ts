/**
 * The zinc(II) complexes 3D Workshop can model, and what the 3D views need to read one. Pure: drawn molecules in,
 * sentences and molecules out, importing only other pure code, so that the 3D editor can use the same rules.
 *
 * A zinc complex is drawn as Zn with charge +2 and dative (dashed single) bonds from its donors, or as Zn with
 * charge 0 or +1 and ordinary single bonds to its anionic partners beside dative ones. A dashed bond may be drawn
 * either way round; a dative arrow must start at the donor. The engine has measured bond lengths for O, N, Cl, S and
 * I on zinc, each at the partner counts listed in `PARTNER_COUNTS`; a partner's label must be the element's own
 * spelling ("Cl", not "cl"), which is what the molfile writer sends as that element.
 *
 * A zinc with fewer than four partners is one being built: it is modeled by plain UFF and only noted
 * (`zincShapeNote`). A carbon may hold on by an ordinary bond at any count (a new atom is a carbon until its key), and
 * is noted too. A charge that does not fit the bonds is noted, never refused.
 */
import { chemicalBonds, isDativeBond, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { expandNativeMoleculeLabelGroups } from "@chemdraft/document-workflow-core";
import { overfilledSpelledLabels } from "../interaction/overfilledSpelledLabels";
import {
  atomDrawnHydrogenCount, dativeDeprotonationCount, nativeElementFromAtomLabel, nativeSingleHeavyElementLabelValence
} from "@chemdraft/layout-engine";

/** The metals the 3D model can hold; every other one is refused by its name. */
export const MODELED_METALS: readonly string[] = ["Zn"];

/** How many partners a zinc may have with a partner of each kind; any other kind is refused. */
const PARTNER_COUNTS: Readonly<Record<string, readonly number[]>> = {
  O: [4, 5, 6], N: [4, 5, 6], Cl: [4, 5], S: [4], I: [4]
};
/** Below this many partners a zinc is unfinished: plain UFF shapes it, and only a note says so. */
const FINISHED = 4;
/** An N with a triple bond, or a double bond to its only other neighbor. */
const LINEAR_N_COUNTS: readonly number[] = [4, 5];

/** Whether an atom is drawn as zinc. A label is zinc only when it is the symbol itself. */
function isZincAtom(atom: Pick<MoleculeAtom, "element">): boolean {
  return atom.element === "Zn";
}

/** Whether the molecule has a zinc atom: the one scan a molecule without zinc costs. */
export function hasZinc(molecule: Pick<MoleculeObject, "atoms">): boolean {
  return molecule.atoms.some(isZincAtom);
}

/** The molecule without its dative bonds to zinc; the same object when it has none. */
export function withoutZincDativeBonds(molecule: MoleculeObject): MoleculeObject {
  if (!hasZinc(molecule)) return molecule;
  const zinc = zincIds(molecule);
  const kept = molecule.bonds.filter(bond => !isZincDativeBond(bond, zinc));
  return kept.length === molecule.bonds.length ? molecule : { ...molecule, bonds: kept };
}

/** The dative bonds to zinc, each with its donor and its zinc atom. */
export function zincDativeBonds(molecule: MoleculeObject): { donorAtomId: string; zincAtomId: string }[] {
  if (!hasZinc(molecule)) return [];
  const zinc = zincIds(molecule);
  return molecule.bonds.filter(bond => isZincDativeBond(bond, zinc)).map(bond => zinc.has(bond.toAtomId)
    ? { donorAtomId: bond.fromAtomId, zincAtomId: bond.toAtomId }
    : { donorAtomId: bond.toAtomId, zincAtomId: bond.fromAtomId });
}

function zincIds(molecule: Pick<MoleculeObject, "atoms">): Set<string> {
  return new Set(molecule.atoms.filter(isZincAtom).map(atom => atom.id));
}

/** A dative bond from a donor to zinc, drawn either way round. Zinc to zinc is no donor bond. */
function isZincDativeBond(bond: MoleculeObject["bonds"][number], zinc: ReadonlySet<string>): boolean {
  return isDativeBond(bond) && zinc.has(bond.fromAtomId) !== zinc.has(bond.toAtomId);
}

/**
 * Why 3D Workshop can't model a molecule with metals, or undefined when it can. `metals` are the drawing's metal
 * elements (`nativeMoleculeUnmodeledMetalElements`): any but zinc gets the sentence every metal had before; a zinc
 * the rules of `zincComplexIssue` refuse gets that reason.
 */
export function model3dMetalRefusal(molecule: MoleculeObject, metals: readonly string[]): string | undefined {
  const others = metals.filter(metal => !MODELED_METALS.includes(metal));
  if (others.length) {
    return `3D Workshop can't model ${elementList(others)}: UFF has no usable parameters for coordination geometry`;
  }
  if (!metals.includes("Zn")) return undefined;
  const issue = zincComplexIssue(molecule);
  return issue ? `3D Workshop can't model this zinc complex: ${issue}` : undefined;
}

/** What keeps the molecule's zinc atoms from being modeled, as a clause; undefined when every one can be. */
export function zincComplexIssue(molecule: MoleculeObject): string | undefined {
  if (!hasZinc(molecule)) return undefined;
  const { atoms } = molecule;
  const bonds = chemicalBonds(molecule.bonds);
  const indexById = new Map(atoms.map((atom, index) => [atom.id, index]));
  const name = (index: number) => atomName(atoms[index]!, index);
  let engineAtoms: ReturnType<typeof engineAtomKinds> | undefined;
  let overfilled: ReturnType<typeof overfilledSpelledLabels> | undefined;
  for (const [zincIndex, zinc] of atoms.entries()) {
    if (!isZincAtom(zinc)) continue;
    const own = bonds.filter(bond => bond.fromAtomId === zinc.id || bond.toAtomId === zinc.id);
    const partners = [...new Set(own.map(bond => indexById.get(bond.fromAtomId === zinc.id ? bond.toAtomId : bond.fromAtomId)!))];
    const multiple = own.find(bond => bond.order !== "single");
    if (multiple) {
      const other = indexById.get(multiple.fromAtomId === zinc.id ? multiple.toAtomId : multiple.fromAtomId)!;
      return `the bond between ${name(zincIndex)} and ${name(other)} must be single or dative, not ${multiple.order}`;
    }
    // An arrow points from its bond's first atom to its second, and a donor's arrow ends at zinc.
    const backwards = own.find(bond => isDativeBond(bond) && bond.display?.dativeArrow === true && bond.fromAtomId === zinc.id);
    if (backwards) {
      const donor = indexById.get(backwards.toAtomId)!;
      return `the dative arrow between ${name(zincIndex)} and ${name(donor)} starts at ${name(zincIndex)}, but it must start at ` +
        `the donor ${name(donor)}`;
    }
    if (partners.length > 6) {
      return `${name(zincIndex)} has ${plural(partners.length, "partner")}; zinc is modeled with 4 to 6`;
    }
    const partnerIds = new Set(partners.map(index => atoms[index]!.id));
    const touching = bonds.find(bond => partnerIds.has(bond.fromAtomId) && partnerIds.has(bond.toAtomId));
    if (touching) {
      return `${name(indexById.get(touching.fromAtomId)!)} and ${name(indexById.get(touching.toAtomId)!)} are bonded to each ` +
        `other and both to ${name(zincIndex)}, which isn't supported yet`;
    }
    const stereo = molecule.bonds.find(bond => (bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed") &&
      (bond.fromAtomId === zinc.id || bond.toAtomId === zinc.id || partnerIds.has(bond.fromAtomId) || partnerIds.has(bond.toAtomId)));
    if (stereo) {
      return `the ${stereo.display?.bondStyle} bond at ${name(indexById.get(stereo.fromAtomId)!)} touches ${name(zincIndex)} ` +
        "or an atom bound to it, which the 3D check can't read yet; draw it as a plain bond";
    }
    engineAtoms ??= engineAtomKinds(molecule);
    for (const partner of partners) {
      const kind = engineAtoms[partner];
      const bond = own.find(candidate => candidate.fromAtomId === atoms[partner]!.id || candidate.toAtomId === atoms[partner]!.id)!;
      const unfinished = partners.length < FINISHED;
      // A carbon may hold on by an ordinary bond at any count: plain UFF has its length, and the note says so.
      const carbon = kind === "C" && !isDativeBond(bond);
      const counts = kind === undefined ? undefined : kind === "N" && linearNitrogen(molecule, partner, zinc.id)
        ? LINEAR_N_COUNTS : PARTNER_COUNTS[kind];
      if (!carbon && (!kind || !counts)) {
        const label = atoms[partner]!.element.trim();
        return `zinc bound to ${kind === label ? kind : `"${label}"`} isn't supported yet`;
      }
      // Cl- and I- have no bond to spare: an ordinary one is one too many, and the drawing can't be read either way.
      if ((kind === "Cl" || kind === "I") && atoms[partner]!.formalCharge === -1 && !isDativeBond(bond)) {
        return `${name(partner)} has charge -1 and an ordinary bond to ${name(zincIndex)}; make that bond dative, ` +
          `or take the charge off ${name(partner)}`;
      }
      if (!carbon && !unfinished && !counts!.includes(partners.length)) {
        return `${name(zincIndex)} has ${partners.length} partners, and zinc bound to ${name(partner)} is modeled only with ` +
          `${counts!.join(" or ")}`;
      }
      // The molfile writer sends a label with more bonds than its hydrogens allow as a placeholder, not as its element.
      overfilled ??= overfilledSpelledLabels(withoutZincDativeBonds(molecule));
      if (overfilled.has(atoms[partner]!.id)) {
        return `${name(partner)} has more bonds than its hydrogens allow beside its bond to ${name(zincIndex)}; draw that bond as a dative bond`;
      }
      if (isDativeBond(bond) && dativeDeprotonationCount(atoms[partner]!, molecule.bonds, atoms) > 0) {
        return `${name(partner)} is drawn without the hydrogen its dative bond to zinc takes away; ` +
          "draw it with charge -1 instead";
      }
    }
  }
  return undefined;
}

/**
 * What to know of a zinc as it is modeled, in sentences, else undefined: one with a carbon on it, or else with fewer than
 * four partners, whose shape is plain UFF's; one whose charge and ordinary bonds do not make 2 (and the label that
 * would); and a shape that is the force field's assumption rather than a measured one: a zinc with six partners, or two
 * atoms that bridge the same two zincs. Where more than one holds, all are said.
 */
export function zincShapeNote(molecule: MoleculeObject): string | undefined {
  if (!hasZinc(molecule)) return undefined;
  const bonds = chemicalBonds(molecule.bonds);
  const zincs = molecule.atoms.filter(isZincAtom);
  const partnersOf = new Map(zincs.map(zinc => [zinc.id, new Set(bonds.flatMap(bond =>
    bond.fromAtomId === zinc.id ? [bond.toAtomId] : bond.toAtomId === zinc.id ? [bond.fromAtomId] : []))]));
  const indexById = new Map(molecule.atoms.map((atom, index) => [atom.id, index]));
  const name = (atom: MoleculeAtom) => atomName(atom, indexById.get(atom.id)!);
  const kinds = engineAtomKinds(molecule);
  const notes: string[] = [];
  for (const zinc of zincs) {
    const who = zincs.length === 1 ? "The zinc" : name(zinc);
    const partners = partnersOf.get(zinc.id)!;
    const count = partners.size;
    if ([...partners].some(id => kinds[indexById.get(id)!] === "C")) {
      notes.push(`${who} is bonded to carbon, which isn't modeled yet. Its shape is only a rough guide.`);
    } else if (count < FINISHED) {
      notes.push(`${who} has ${plural(count, "partner")}. Its shape is only a rough guide until it has ${FINISHED}.`);
    }
    const ordinary = bonds.filter(bond => (bond.fromAtomId === zinc.id || bond.toAtomId === zinc.id) && !isDativeBond(bond)).length;
    const fits = 2 - ordinary;
    if (zinc.formalCharge !== fits) {
      const has = `${who} has charge ${zinc.formalCharge > 0 ? "+" : ""}${zinc.formalCharge} and ${plural(ordinary, "ordinary bond")}; ` +
        "together they must make 2.";
      // A bare "Zn" typed in the flat drawing keeps the atom's charge, so for 0 the charge has to be taken off instead.
      const fix = fits === 0 ? "take the charge off it" : `type Zn${chargeText(fits)} on it`;
      const sentence = (words: string) => words[0]!.toUpperCase() + words.slice(1) + ".";
      // Too much charge: with ordinary bonds, their donors are better dative, and until then the bonds the force field
      // draws are short. Those come from ordinary bonds to neutral donors only: with none, the lengths are right.
      notes.push(zinc.formalCharge < fits ? `${has} ${sentence(fix)}`
        : ordinary ? `${has} Make the bonds from neutral donors dative, or ${fix}. Until then some bonds may be too short.`
          : `${has} ${sentence(fix)}`);
    }
  }
  const reasons = zincs.filter(zinc => partnersOf.get(zinc.id)!.size === 6).map(zinc => `${name(zinc)} has six partners`);
  for (const [i, a] of zincs.entries()) {
    for (const b of zincs.slice(i + 1)) {
      const shared = [...partnersOf.get(a.id)!].filter(id => partnersOf.get(b.id)!.has(id));
      if (shared.length >= 2) reasons.push(`two atoms bridge ${name(a)} and ${name(b)}`);
    }
  }
  if (reasons.length) notes.push(`The shape around zinc is an estimate: ${reasons.join(", and ")}.`);
  return notes.length ? notes.join(" ") : undefined;
}

/** A charge as a typed label writes it after the symbol: "", "+", "2+", "-". */
export function chargeText(charge: number): string {
  return charge === 0 ? "" : `${Math.abs(charge) === 1 ? "" : Math.abs(charge)}${charge > 0 ? "+" : "-"}`;
}

/**
 * Per drawn atom, the element the engine gets: an element label spelled as the symbol itself ("Cl", never "cl", which
 * the molfile writer sends as a placeholder), a typed label naming one heavy element with its hydrogens as that element
 * ("NH3" is N), a group as the atom it is attached through ("OMe" is O), and undefined for a placeholder ("R", a bonded
 * "Ar", "cl").
 */
export function engineAtomKinds(molecule: MoleculeObject): (string | undefined)[] {
  const { molecule: expanded, expansions, placeholderAtoms } = expandNativeMoleculeLabelGroups(molecule);
  const grouped = new Set(expansions.map(expansion => expansion.atomId));
  return molecule.atoms.map((atom, index) => {
    if (placeholderAtoms.has(atom.id)) return undefined;
    if (grouped.has(atom.id)) {
      const attached = expanded.atoms[index];
      return attached?.id === atom.id ? nativeElementFromAtomLabel(attached.element) : undefined;
    }
    const label = atom.element.trim();
    return nativeElementFromAtomLabel(label) === label ? label : nativeSingleHeavyElementLabelValence(label)?.element;
  });
}

/** An N with a triple bond, or with a double bond to its only neighbor besides zinc, hydrogens counted. */
function linearNitrogen(molecule: MoleculeObject, index: number, zincId: string): boolean {
  const atom = molecule.atoms[index]!;
  const own = chemicalBonds(molecule.bonds).filter(bond =>
    (bond.fromAtomId === atom.id || bond.toAtomId === atom.id) && bond.fromAtomId !== zincId && bond.toAtomId !== zincId);
  if (own.some(bond => bond.order === "triple")) return true;
  const spelled = nativeSingleHeavyElementLabelValence(atom.element.trim());
  const hydrogens = nativeElementFromAtomLabel(atom.element)
    ? atomDrawnHydrogenCount(atom, molecule.bonds, molecule.atoms) ?? 0 : spelled?.hydrogens ?? 0;
  return own.length + hydrogens === 1 && own[0]?.order === "double";
}

/** An atom as messages name it: an element by its symbol and 1-based place ("N4"), a typed label quoted ("NH3"). */
function atomName(atom: MoleculeAtom, index: number): string {
  const label = atom.element.trim();
  return nativeElementFromAtomLabel(label) === label ? `${label}${index + 1}` : `"${label}"`;
}

function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? "" : "s"}`;
}

/** "Cu", "Cu and Fe", "Co, Cu and Fe". */
function elementList(elements: readonly string[]): string {
  return elements.length <= 1 ? elements[0] ?? "" : `${elements.slice(0, -1).join(", ")} and ${elements.at(-1)}`;
}
