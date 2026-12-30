import { atomicNumberForElementSymbol, atomStatedHydrogenCount, chemicalBonds, ChemDraftSyntheticStylePreset, normalizeAtomIsotope, type MoleculeAtom, type MoleculeBond, type MoleculeObject, type Point } from "@chemdraft/chem-core";
import { atomDerivedHydrogenCount, nativeAtomLabelReading, nativeBondOrderResolution, nativeStatedLabelCharge, nativeTypedChargedLabel, type NativeAtomLabelReading } from "@chemdraft/layout-engine";
import { schemeSodiumHydroxideAbbreviation, type AbbreviationDefinition } from "@chemdraft/template-library";
import type { CompatibilityConversionWarning } from "./index";
import { cdxElementFromOrderedTree, type CdxElement } from "./cdxBinary";
import { abbreviationExpansionIssue } from "./abbreviationExpansion";
import { cdxmlToCssPx, cssPxToCdxml, formatPoint } from "./coordinates";
import { drawingOf, neighborsAtEnds, placeHiddenBody, planHiddenBodies, type ClosedGroup, type OpenedSurroundings } from "./hiddenGroupBody";
import { cdxmlConnectionPointElementNamesAtom, cdxmlConnectionPointElementReading, cdxmlElementLabelIsAcylium, cdxmlElementReading, cdxmlElementReadingIsElement, cdxmlElementTextReading, cdxmlNodeIsIsotopicElement, cdxmlNodeLabelRead, cdxmlNodeOwnLabelText, cdxmlNodeTypeIsLabel, cdxmlReadsHydrogenBond, cdxmlTypedAtomLabel, elementFromCdxmlAtom, isCdxmlConnectionPoint } from "./cdxmlNodeReading";

export { abbreviationExpansionIssue, cdxmlNodeIsIsotopicElement };

/**
 * Whether filtering a connection point would discard explicitly declared chemistry. The caller has
 * already decided the node is a connection point; its NodeType is not consulted, so an Element that
 * is also a group label ("Ar", "Ac", "Pr", "Ts") is read as the element it names even when the
 * attributes carry no NodeType.
 */
export function cdxmlConnectionPointDeclaresAtom(attributes: Record<string, string>): boolean {
  if (attributes.Isotope !== undefined && attributes.Isotope.trim() !== "") return true;
  const charge = Number(attributes.Charge);
  if (Number.isFinite(charge) && charge !== 0) return true;
  if (attributes.Radical !== undefined && !["None", "0"].includes(attributes.Radical)) return true;
  const reading = cdxmlConnectionPointElementReading(attributes);
  return reading.kind === "hydrogenIsotope" || cdxmlElementReadingIsElement(reading);
}

interface SourceAbbreviation {
  atomIds: string[];
  expanded: boolean;
  source: CdxElement;
  /** Older snapshots also stored the parser's ordered view beside a flattened codec tree. */
  sourceNode?: { name: string; attributes: Record<string, string>; children: Record<string, unknown>[] };
  depth?: number;
  superatomIndex?: number;
  /** For a closed group: the drawing around it as opened, and whether it was flipped an odd number of times since. */
  outside?: OpenedSurroundings;
  mirrored?: boolean;
  /** The atom as it was opened. Older snapshots have no `hydrogens` or `markCharge`: those edits then go unseen. */
  nativeState?: Omit<ReturnType<typeof cdxmlAtomNativeState>, "markCharge"> & { markCharge?: number; hydrogens?: number };
  /** The opened file's LabelFont and LabelSize, kept for a typed node whose text states a font or size. */
  labelDefaults?: CdxmlLabelDefaults;
}

export interface CdxmlLabelDefaults {
  font?: string;
  size?: string;
}

const element = (name: string, attrs: Record<string, string>, kids: CdxElement[] = [], text = ""): CdxElement =>
  ({ name, attrs, kids, text });
const sameMembers = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every(id => right.includes(id));
const elementText = (node: CdxElement): string => node.text + node.kids.map(elementText).join("");
const labelText = (source: CdxElement): string | undefined => {
  const label = source.kids.find(child => child.name === "t");
  return label ? elementText(label) : undefined;
};
const abbreviationLabel = (source: CdxElement): string | undefined => cdxmlNodeOwnLabelText(source.attrs, labelText(source));

/**
 * Use the same source interpretation on import and before restoring a literal source node.
 * `sourceLabel` is the label `cdxmlNodeLabelRead` gives the node, if any. A node stating an element
 * with an isotope (`cdxmlNodeIsIsotopicElement`) is that element and takes neither a literal label
 * nor the group marker.
 */
export function cdxmlAtomChemistry(attributes: Record<string, string>, sourceLabel?: string) {
  const isotopicElement = cdxmlNodeIsIsotopicElement(attributes);
  const literalLabel = isotopicElement ? undefined : sourceLabel;
  const element = elementFromCdxmlAtom(attributes.Element) ?? "*";
  const reading = cdxmlElementReading(attributes);
  const textLabel = reading.kind === "label" && reading.groupMeaning !== undefined;
  const charge = Number(attributes.Charge);
  return normalizeAtomIsotope({
    element: literalLabel ?? element,
    ...(attributes.Isotope === undefined ? {} : { isotope: Number(attributes.Isotope) }),
    formalCharge: Number.isInteger(charge) ? charge : 0,
    ...(["Doublet", "2"].includes(attributes.Radical) ? { markRadicals: 1 }
      : ["Triplet", "3"].includes(attributes.Radical) ? { markRadicals: 2 } : {}),
    ...(literalLabel || textLabel ? { labelLiteral: true } : {}),
    ...(!literalLabel && cdxmlElementLabelIsAcylium(attributes) ? { labelAsGroup: true } : {})
  });
}

/** Compare native values with native values, not with source attributes ignored by import.
 * Nulls survive native JSON saves, including the absence of a native hydrogen constraint.
 */
export function cdxmlAtomNativeState(atom: MoleculeAtom, stereochemistry: readonly string[] = []) {
  return {
    element: atom.element, isotope: atom.isotope ?? null, formalCharge: atom.formalCharge,
    markCharge: atom.markCharge ?? 0, markRadicals: atom.markRadicals ?? 0, hydrogenCount: atom.hydrogenCount ?? null,
    labelLiteral: atom.labelLiteral === true, labelBondSide: atom.labelBondSide ?? null,
    stereo: stereochemistry.filter(value => value.startsWith(`${atom.id}:`)).map(value => value.slice(atom.id.length + 1)),
    x: atom.x, y: atom.y
  };
}

/** Each atom's hydrogens: a typed label's stated count, else the count the atom states or its bonds leave room for. */
export function cdxmlAtomHydrogens({ atoms, bonds }: Pick<MoleculeObject, "atoms" | "bonds">): (atom: MoleculeAtom) => number | undefined {
  const resolution = nativeBondOrderResolution(atoms, bonds);
  return atom => atom.labelLiteral ? atom.hydrogenCount
    : atomStatedHydrogenCount(atom, resolution.bondsByAtom.get(atom.id) ?? []) ?? atomDerivedHydrogenCount(atom, bonds, atoms, resolution);
}

const sourceChemistry = (source: CdxElement) => cdxmlAtomChemistry(source.attrs, cdxmlNodeLabelRead(source.attrs,
  { text: labelText(source), hasFragment: source.kids.some(child => child.name === "fragment") }));

// Released snapshots predate nativeState. Reproduce their import policy without treating an
// opaque NumHydrogens on an ordinary atom as an edit to its engine-derived implicit H count.
function legacyNativeState(source: CdxElement, atom: MoleculeAtom, molecule: MoleculeObject) {
  const original = sourceChemistry(source);
  const hydrogenCount = Number(source.attrs.NumHydrogens);
  const aromatic = molecule.bonds.some(bond => bond.order === "aromatic" &&
    [bond.fromAtomId, bond.toAtomId].includes(atom.id));
  const stereo = source.attrs.AS?.trim().toUpperCase();
  return cdxmlAtomNativeState({ ...original, id: atom.id, x: atom.x, y: atom.y,
    ...((original.labelLiteral || aromatic) && Number.isInteger(hydrogenCount) && hydrogenCount >= 0
      ? { hydrogenCount } : {})
  }, stereo === "R" || stereo === "S" ? [`${atom.id}:${stereo}`] : []);
}

/** The molecule's records of opened nodes, each with its source in the parser's order. */
function abbreviationRecords(molecule: MoleculeObject): SourceAbbreviation[] {
  const stored = molecule.compatibility?.unknown.cdxmlAbbreviations;
  return (Array.isArray(stored) ? stored : []).filter((value): value is SourceAbbreviation =>
    !!value && typeof value === "object" && Array.isArray(value.atomIds) &&
    value.atomIds.every((id: unknown) => typeof id === "string") && typeof value.expanded === "boolean" &&
    value.source?.name === "n" && !!value.source.attrs && Array.isArray(value.source.kids))
    .map(record => {
      const ordered = record.sourceNode;
      return ordered?.name === "n" && ordered.attributes && Array.isArray(ordered.children)
        ? { ...record, source: cdxElementFromOrderedTree([{ CDXML: [{ n: ordered.children, ":@": ordered.attributes }] }]).kids[0] }
        : record;
    });
}

/** What a record needs to tell later whether the text's font or size said more than the file's own settings. */
export function cdxmlTypedLabelDefaults(source: CdxElement, defaults: CdxmlLabelDefaults): { labelDefaults?: CdxmlLabelDefaults } {
  const stated = source.kids.find(child => child.name === "t")?.kids
    .some(({ attrs }) => attrs.font !== undefined || attrs.size !== undefined);
  return stated && cdxmlTypedAtomLabel(source.attrs, labelText(source)) !== undefined ? { labelDefaults: defaults } : {};
}

/**
 * Atoms opened from a typed one-atom node (`cdxmlTypedAtomLabel`) and given another label or charge since. The
 * atom is written exactly as a new one is; what the node held beyond that is named (`warnSourceDataNotKept`).
 */
export function cdxmlRetypedAtomIds(molecule: MoleculeObject): ReadonlySet<string> {
  const atomsById = new Map(molecule.atoms.map(atom => [atom.id, atom]));
  return new Set(abbreviationRecords(molecule).flatMap(record => {
    const atom = record.expanded ? undefined : atomsById.get(record.atomIds[0]);
    if (!atom || cdxmlTypedAtomLabel(record.source.attrs, labelText(record.source)) === undefined) return [];
    const original = record.nativeState ?? legacyNativeState(record.source, atom, molecule);
    return atom.element !== original.element || (atom.labelLiteral === true) !== original.labelLiteral ||
      atom.formalCharge !== original.formalCharge ? [atom.id] : [];
  }));
}

/**
 * Warns where a typed node's text is written anew and another program had formatted it: a font or size other than
 * the file's LabelFont and LabelSize, bold or another style, or a second color (the node keeps one). Raised and lowered runs (face 32, 64, 96) are only how
 * the label is drawn.
 */
function warnFormattingNotKept(record: SourceAbbreviation, atom: MoleculeAtom, warnings: CompatibilityConversionWarning[]): void {
  const text = record.source.kids.find(child => child.name === "t");
  const runs = text?.kids.filter(child => child.name === "s") ?? [];
  const { font, size } = record.labelDefaults ?? {};
  if (!runs.some(({ attrs }) => attrs.font !== undefined && attrs.font !== font ||
      attrs.size !== undefined && Number(attrs.size) !== Number(size) || (Number(attrs.face ?? 0) & 31) !== 0) &&
      new Set(runs.map(run => run.attrs.color ?? text!.attrs.color)).size < 2) return;
  warnings.push({ code: "cdxml.atom_snapshot_attribute_not_written", sourceObjectId: record.source.attrs.id, atomIds: [atom.id],
    message: `Source atom node ${record.source.attrs.id ?? atom.id}: the label's formatting was not kept.` });
}

/**
 * Node attributes a retype rewrites from the drawing or keeps (place, stacking order, color), stereo, which a
 * relabel clears, the editor's redraw flag, and the label's own font and side settings, which are formatting.
 */
const rewrittenNodeAttributes = new Set(["id", "p", "xyz", "Z", "color", "bgcolor", "Element", "Isotope", "Charge", "Radical",
  "NumHydrogens", "NodeType", "GenericNickname", "AS", "NeedsClean", "LabelFont", "LabelSize", "LabelFace", "LabelDisplay"]);

/** Names what a retyped node held that the new node does not: an atom number, an annotation, a tag, another setting. */
function warnSourceDataNotKept(record: SourceAbbreviation, atom: MoleculeAtom, warnings: CompatibilityConversionWarning[]): void {
  const { attrs, kids } = record.source;
  const left = new Set([
    ...Object.keys(attrs).filter(name => !rewrittenNodeAttributes.has(name))
      .map(name => name === "AtomNumber" || name === "ShowAtomNumber" ? "the atom number" : `the ${name} setting`),
    // A nested fragment has its own warning; "#text" is the file's indentation.
    ...kids.filter(({ name }) => name !== "t" && name !== "fragment" && !name.startsWith("#"))
      .map(({ name }) => name === "objecttag" ? "an object tag" : name === "annotation" ? "an annotation" : `a ${name} element`)
  ]);
  if (!left.size) return;
  warnings.push({ code: "cdxml.atom_snapshot_attribute_not_written", sourceObjectId: attrs.id, atomIds: [atom.id],
    message: `Source atom node ${attrs.id ?? atom.id}, now "${atom.element}": ${[...left].join(", ")} ${left.size > 1 ? "were" : "was"} left out.` });
}

/** Change label text only when its native meaning changed; untouched styled runs stay intact. */
function mergeLabel(source: CdxElement, label: string, warn: (reason: string) => void): void {
  const text = source.kids.find(child => child.name === "t");
  if (text && elementText(text).trim() === label) return;
  if (source.attrs.GenericNickname !== undefined) source.attrs.GenericNickname = label;
  if (!text) {
    source.kids.push(element("t", {}, [element("s", {}, [], label)]));
    return;
  }
  const runs = text.kids.filter(child => child.name === "s");
  if (runs.length > 1 || (runs.length > 0 && (text.text || text.kids.some(child => child.name === "#text" && child.text)))) {
    warn("edited label text uses the first source text segment's formatting; the original run formatting and boundaries could not be carried.");
  }
  const replacement = element("s", text.text ? {} : { ...runs[0]?.attrs }, [], label);
  text.text = "";
  text.kids = [replacement, ...text.kids.filter(child => child.name !== "s" && child.name !== "#text")];
}

function warnNestedFragmentNotWritten(record: SourceAbbreviation, atom: MoleculeAtom,
  warnings: CompatibilityConversionWarning[]): void {
  warnings.push({ code: "cdxml.abbreviation_expansion_not_written",
    sourceObjectId: record.source.attrs.id, atomIds: [atom.id],
    message: `Source atom node ${record.source.attrs.id ?? atom.id}: the retained nested fragment is NOT written because it would replace the live atom after edits. The source expansion remains in the native document.` });
}

const nativeIsotope = (state: { element: string; isotope?: number | null }): number | undefined =>
  state.element === "D" ? 2 : state.element === "T" ? 3 : state.isotope ?? undefined;

type Superatom = MoleculeObject["superatoms"][number];

/** An isotope as a comparable key: hydrogen's D and T are hydrogen of mass 2 and 3. */
const isotopeKey = (element: string, mass: number) => `${["D", "T"].includes(element) ? "H" : element}:${mass}`;
const isHydrogen = (element: string) => element === "H" || element === "D" || element === "T";

/** What a group label says, read by layout-engine's label grammar alone. */
interface LabelReading {
  /** Heavy atoms the label spells, by element; hydrogen and its isotopes are not counted. */
  heavy: Map<string, number>;
  /** Isotopes the label shows (`isotopeKey`). The grammar shows only D and T, never a mass number. */
  isotopes: Set<string>;
  /** The charge the label states; 0 when it writes none. */
  charge: number;
}

function readingComposition(reading: NativeAtomLabelReading): Pick<LabelReading, "heavy" | "isotopes"> | undefined {
  const heavy = new Map<string, number>();
  const add = (element: string, count = 1) => {
    if (!isHydrogen(element)) heavy.set(element, (heavy.get(element) ?? 0) + count);
  };
  const addGroup = (definition: AbbreviationDefinition) => definition.atoms.forEach(atom => add(atom.element));
  switch (reading.kind) {
    case "element":
    case "spelled":
      add(reading.element);
      return { heavy, isotopes: new Set() };
    case "heavy-hydrogen":
      return { heavy, isotopes: new Set([isotopeKey(reading.element, reading.element === "D" ? 2 : 3)]) };
    case "group":
      if (reading.group.kind === "abbreviation") addGroup(reading.group.definition);
      else {
        add(reading.group.head);
        reading.group.substituents.forEach(addGroup);
      }
      return { heavy, isotopes: new Set() };
    case "formula":
      reading.counts.forEach((count, element) => add(element, count));
      return { heavy, isotopes: new Set() };
    default:
      return undefined;
  }
}

/**
 * A group label as the grammar reads it, or undefined when the grammar cannot read it. Text with
 * a charge is split by the grammar's own readers: `nativeTypedChargedLabel` ("NH3+", "Zn2+"), then
 * `nativeStatedLabelCharge`, which states a lone sign that ends the label ("OMe-", "Me⁻"), so the
 * text before that last character is what is read.
 */
function readGroupLabel(label: string): LabelReading | undefined {
  const context = { bonded: true } as const;
  const plain = readingComposition(nativeAtomLabelReading(label, context));
  if (plain) return { ...plain, charge: 0 };
  const typed = nativeTypedChargedLabel(label.trim());
  const typedComposition = typed && readingComposition(typed.reading);
  if (typed && typedComposition) return { ...typedComposition, charge: typed.charge };
  const stated = nativeStatedLabelCharge(label);
  if (stated === undefined) return undefined;
  const body = readingComposition(nativeAtomLabelReading(label.trim().slice(0, -1), context));
  return body && { ...body, charge: stated };
}

/** The group a label names, whatever its spelling ("OMe", "MeO") or the sign it ends in; text the grammar cannot place names itself. */
function groupNamed(label: string): string {
  const text = label.trim().replace(/[+\-\u2212\u207A\u207B]$/, ""), reading = nativeAtomLabelReading(text, { bonded: true });
  return JSON.stringify(reading.kind === "group" ? { ...reading.group, label: "" } : reading.kind === "spelled" ? reading : text);
}

function groupAtoms(group: Superatom, atomsById: ReadonlyMap<string, MoleculeAtom>): MoleculeAtom[] {
  return group.atomIds?.flatMap(id => {
    const atom = atomsById.get(id);
    return atom ? [atom] : [];
  }) ?? [];
}

/**
 * What a readable label can't carry about its group's live atoms (rules 2 and 3), or undefined.
 * `readable` is false when the grammar cannot read the label, or reads atoms the group does not
 * hold ("O13CH3" reads as thirteen oxygens): such a label is kept as written, never judged.
 */
function readableLabelIssue(group: Superatom, atoms: readonly MoleculeAtom[]):
  { readable: false } | { readable: true; issue?: "isotope" | "charge" } {
  const reading = readGroupLabel(group.label);
  if (!reading) return { readable: false };
  const heavy = new Map<string, number>();
  for (const atom of atoms) if (!isHydrogen(atom.element)) heavy.set(atom.element, (heavy.get(atom.element) ?? 0) + 1);
  if (heavy.size !== reading.heavy.size || [...heavy].some(([element, count]) => reading.heavy.get(element) !== count)) {
    return { readable: false };
  }
  const inner = new Set(atoms.flatMap(atom => {
    const mass = nativeIsotope(atom);
    return mass === undefined ? [] : [isotopeKey(atom.element, mass)];
  }));
  if ([...inner].some(key => !reading.isotopes.has(key)) || [...reading.isotopes].some(key => !inner.has(key))) {
    return { readable: true, issue: "isotope" };
  }
  const netCharge = atoms.reduce((sum, atom) => sum + atom.formalCharge, 0);
  return { readable: true, issue: netCharge === reading.charge ? undefined : "charge" };
}

type AtomEdit = "isotope" | "charge" | "element" | "radical" | "hydrogen count";

/** What an atom no longer has in common with the source node it was opened from, or undefined. */
function atomEdit(atom: MoleculeAtom, original: NonNullable<SourceAbbreviation["nativeState"]>, hydrogens: number | undefined): AtomEdit | undefined {
  const symbol = (element: string) => isHydrogen(element) ? "H" : element;
  if (nativeIsotope(atom) !== nativeIsotope(original)) return "isotope";
  // A charge drawn as a mark of its own since is written as that mark, so no text may draw it too.
  if (atom.formalCharge !== original.formalCharge ||
    (original.markCharge !== undefined && (atom.markCharge ?? 0) !== original.markCharge)) return "charge";
  if (symbol(atom.element) !== symbol(original.element) || (atom.labelLiteral === true) !== original.labelLiteral) return "element";
  if ((atom.markRadicals ?? 0) !== original.markRadicals) return "radical";
  return original.hydrogens !== undefined && hydrogens !== original.hydrogens ? "hydrogen count" : undefined;
}

/**
 * Why a group must be written as its live atoms because its label can't carry them, or undefined.
 * A label the grammar reads is judged against the live atoms; one it cannot read is kept as
 * written. Rule 4: an imported label described its source atoms, so it goes when one was edited since.
 */
function abbreviationLabelIssue(group: Superatom, source: SourceAbbreviation | undefined,
  edits: ReadonlyMap<string, AtomEdit>, atomsById: ReadonlyMap<string, MoleculeAtom>): AtomEdit | undefined {
  const judged = readableLabelIssue(group, groupAtoms(group, atomsById));
  if (judged.readable && judged.issue) return judged.issue;
  if (!source || abbreviationLabel(source.source) !== group.label) return undefined;
  return group.atomIds?.map(id => edits.get(id)).find(edit => edit !== undefined);
}

function mergeSourceAtom(copy: CdxElement, generated: CdxElement, atom: MoleculeAtom,
  record: SourceAbbreviation, molecule: MoleculeObject, warnings: CompatibilityConversionWarning[]): void {
  const original = record.nativeState ?? legacyNativeState(record.source, atom, molecule);
  const current = cdxmlAtomNativeState(atom, molecule.chemistry?.stereochemistry);
  const warn = (reason: string) => warnings.push({ code: "cdxml.atom_snapshot_attribute_not_written",
    sourceObjectId: record.source.attrs.id, atomIds: [atom.id],
    message: `Source atom node ${record.source.attrs.id ?? atom.id}: ${reason}` });
  const set = (key: string, value: string | undefined) => {
    if (value === undefined) delete copy.attrs[key]; else copy.attrs[key] = value;
  };
  if (current.formalCharge !== original.formalCharge) set("Charge", String(current.formalCharge));
  if (current.markRadicals !== original.markRadicals) set("Radical", generated.attrs.Radical);
  if (current.hydrogenCount !== original.hydrogenCount) set("NumHydrogens", generated.attrs.NumHydrogens);
  const isotope = nativeIsotope;
  if (isotope(current) !== isotope(original)) set("Isotope", generated.attrs.Isotope);
  const nestedSource = record.source.kids.some(child => child.name === "fragment");
  const isotopeCleared = cdxmlNodeIsIsotopicElement(record.source.attrs) && !cdxmlNodeIsIsotopicElement(copy.attrs);
  if (isotopeCleared && (nestedSource || cdxmlNodeTypeIsLabel(record.source.attrs))) {
    // The source node was read as an element only because it stated an isotope. Without that
    // isotope its kept label kind, text or nested group would reopen as a literal label or an
    // expansion, so write the live node. A plain element node reads the same either way and keeps
    // its source kind, text and label position.
    for (const key of ["NodeType", "GenericNickname", "Element"]) set(key, generated.attrs[key]);
    if (copy.kids.some(child => child.name === "fragment")) warnNestedFragmentNotWritten(record, atom, warnings);
    copy.kids = [...copy.kids.filter(child => child.name !== "t" && child.name !== "fragment"),
      ...generated.kids.filter(child => child.name === "t")];
  } else if (isotopeCleared && !current.labelLiteral && !cdxmlElementReadingIsElement(cdxmlElementReading(copy.attrs))) {
    // A plain node whose Element is also a group label ("Pr", "Ac", "Ar", "Ts") was that element
    // only because it stated an isotope. Without it, the symbol would reopen as the group (n-propyl
    // for "Pr"), so write the live element's atomic number.
    set("Element", generated.attrs.Element ?? "6");
  }
  if (current.element !== original.element) {
    // A literal's element field IS its label. Its source Element is independent wrapper data.
    if (!current.labelLiteral) set("Element", generated.attrs.Element ?? "6");
    else if (copy.attrs.Element === original.element) set("Element", current.element);
    if (current.labelLiteral) {
      const sourceLabel = abbreviationLabel(record.source);
      const label = sourceLabel === "H" && ["H", "D", "T"].includes(current.element) ? "H" : current.element;
      mergeLabel(copy, label, warn);
    }
  }
  if (current.labelLiteral !== original.labelLiteral) {
    set("NodeType", generated.attrs.NodeType);
    set("GenericNickname", generated.attrs.GenericNickname);
    set("Element", generated.attrs.Element ?? (current.labelLiteral ? undefined : "6"));
    if (current.labelLiteral) mergeLabel(copy, current.element, warn);
  }
  if (!sameMembers(current.stereo, original.stereo)) {
    set("AS", current.stereo.length === 1 && ["R", "S"].includes(current.stereo[0]) ? current.stereo[0] : undefined);
    if (current.stereo.length && copy.attrs.AS === undefined) warn("the edited atom stereo assignment cannot be written as AS; it remains only in the native document.");
    // The shown "(R)" and the order of a center's bonds say what AS says, and go with it.
    if (!nestedSource) set("BondOrdering", undefined);
    copy.kids = copy.kids.filter(child => child.name !== "objecttag" || !["stereo", "cip"].includes((child.attrs.Name ?? "").trim().toLowerCase()));
  }
  if (JSON.stringify(current.labelBondSide) !== JSON.stringify(original.labelBondSide)) {
    warn("the edited side-dependent label interpretation has no source attribute; only its drawn bond side is visible.");
  }
  const moved = record.nativeState ? current.x !== original.x || current.y !== original.y
    : JSON.stringify(record.source.attrs.p?.trim().split(/\s+/).map(Number)) !== JSON.stringify(generated.attrs.p?.split(/\s+/).map(Number));
  if (moved || copy.attrs.p === undefined) copy.attrs.p = generated.attrs.p;
  // An old depth does not belong to a new place; a kept one is in the generated node.
  if (moved && record.source.attrs.xyz !== undefined) set("xyz", generated.attrs.xyz);
}

/** How far an atom is from where its source node was opened, in points. */
function atomMove({ nativeState, source }: SourceAbbreviation, atom: MoleculeAtom): Point {
  const [x, y] = nativeState ? [nativeState.x, nativeState.y]
    : (source.attrs.p ?? source.attrs.xyz ?? "").trim().split(/\s+/).map(value => cdxmlToCssPx(Number(value)));
  return Number.isFinite(x) && Number.isFinite(y) ? { x: cssPxToCdxml(atom.x - x), y: cssPxToCdxml(atom.y - y) } : { x: 0, y: 0 };
}

/** A bond with the atoms it joins, because the id of a deleted bond is given out again. */
export const cdxmlBondKey = (bond: MoleculeBond): string => [bond.id, ...[bond.fromAtomId, bond.toAtomId].sort()].join(" ");

/** Attributes that name objects by id, also ones outside the node that holds them. A name that no longer holds is left out. */
const references = ["BondOrdering", "Attachments", "AltGroupID", "BasisObjects", "BracketedObjectIDs", "GraphicID", "BondID", "InnerAtomID", "SupersededBy", "ChemicalPropertyDisplayID"];

/** Give absorbed source records their own IDs before combining two molecules. */
export function remapJoinedAbbreviationSources(host: MoleculeObject, absorbed: MoleculeObject): MoleculeObject {
  const left = host.compatibility?.unknown, right = absorbed.compatibility?.unknown;
  if (!right || !left) return absorbed;
  const records = (unknown: typeof right): SourceAbbreviation[] => Array.isArray(unknown.cdxmlAbbreviations)
    ? unknown.cdxmlAbbreviations as SourceAbbreviation[] : [];
  const trees = (unknown: typeof right) => records(unknown).map(record => record.sourceNode?.name === "n"
    ? cdxElementFromOrderedTree([{ CDXML: [{ n: record.sourceNode.children, ":@": record.sourceNode.attributes }] }]).kids[0]
    : record.source);
  const walk = (node: CdxElement, visit: (node: CdxElement) => void) => {
    if (!node?.attrs || !Array.isArray(node.kids)) return;
    visit(node); node.kids.forEach(child => walk(child, visit));
  };
  const fields = ["id", "B", "E", "BondCircularOrdering", "ConnectionOrder", "CrossingBonds", ...references];
  const ids = (unknown: typeof right, includeReferences = true) => {
    const result = new Set<string>();
    for (const tree of trees(unknown)) walk(tree, node => {
      for (const field of includeReferences ? fields : ["id"]) for (const id of (node.attrs[field] ?? "").trim().split(/\s+/))
        if (id && id !== "0") result.add(id);
    });
    for (const key of ["cdxmlAtomIdsByAtomId", "cdxmlBondIdsByBondId"] as const) {
      const value = unknown[key];
      if (value && typeof value === "object" && !Array.isArray(value))
        for (const id of Object.values(value)) if (typeof id === "string" && id) result.add(id);
    }
    const bonds = unknown.cdxmlAbbreviationBonds;
    if (bonds && typeof bonds === "object" && !Array.isArray(bonds)) Object.keys(bonds).forEach(id => result.add(id));
    return result;
  };
  const used = ids(left), leftOwned = ids(left, false), rightIds = ids(right), owned = ids(right, false);
  const reserved = new Set([...used, ...rightIds]);
  const remap = new Map<string, string>();
  let next = 1;
  for (const id of rightIds) {
    if (owned.has(id) && used.has(id)) {
      while (reserved.has(String(next))) next++;
      const fresh = String(next++); reserved.add(fresh); remap.set(id, fresh);
    } else if (!owned.has(id) && leftOwned.has(id)) remap.set(id, "gone");
  }
  if (!remap.size) return absorbed;
  const rewrite = (value: string) => value.split(/(\s+)/).map(id => remap.get(id) ?? id).join("");
  const unknown = { ...right }, sourceTrees = trees(right);
  unknown.cdxmlAbbreviations = records(right).map((record, index) => {
    const source = structuredClone(sourceTrees[index]);
    walk(source, node => { for (const field of fields) if (node.attrs[field]) node.attrs[field] = rewrite(node.attrs[field]); });
    const { sourceNode: _sourceNode, ...rest } = record;
    return { ...rest, source };
  });
  for (const key of ["cdxmlAtomIdsByAtomId", "cdxmlBondIdsByBondId"] as const) {
    const value = right[key];
    if (value && typeof value === "object" && !Array.isArray(value)) unknown[key] = Object.fromEntries(
      Object.entries(value).map(([native, id]) => [native, typeof id === "string" ? remap.get(id) ?? id : id]));
  }
  const bonds = right.cdxmlAbbreviationBonds;
  if (bonds && typeof bonds === "object" && !Array.isArray(bonds)) unknown.cdxmlAbbreviationBonds = Object.fromEntries(
    Object.entries(bonds).map(([id, value]) => [remap.get(id) ?? id, value]));
  return { ...absorbed, compatibility: { ...absorbed.compatibility!, unknown } };
}

/**
 * The declarations (Element, Isotope, Charge, Radical) a rebuilt connection point carries from its
 * source. The drawing never held the source connection point, so without them the rebuilt one would
 * lose an atom it declares, and with it the import's report that the declared atom is not drawn.
 * They are carried only from the group's one source connection point, only when it declares an atom
 * (`cdxmlConnectionPointDeclaresAtom`) and its Element names one: text that names no element ("Foo")
 * would otherwise reach the CDX writer on a connection point. Every declaring source connection
 * point that is not carried is reported, never dropped quietly (AGENTS.md §7).
 */
function connectionPointDeclarations(sourcePoints: readonly CdxElement[], attached: boolean, label: string,
  warn: (point: CdxElement, reason: string) => void): Record<string, string> {
  const declaring = sourcePoints.filter(point => cdxmlConnectionPointDeclaresAtom(point.attrs));
  // Only points that have an id can share one; points without an id are not said to.
  const ids = sourcePoints.flatMap(point => point.attrs.id === undefined ? [] : [point.attrs.id]);
  const sharedId = new Set(ids).size < ids.length;
  for (const point of declaring) {
    const reason = !attached
      ? `abbreviation "${label}" does not attach to the drawing, so no connection point is written for it.`
      : sourcePoints.length > 1
        ? `abbreviation "${label}" has ${sourcePoints.length} source connection points${sharedId ? " sharing an id" : ""}, ` +
          "so which one the written connection point stands for cannot be told."
        : !cdxmlConnectionPointElementNamesAtom(point.attrs)
          ? `its Element "${point.attrs.Element}" names no element, so the declared atom cannot be written on a connection point.`
          : undefined;
    if (reason !== undefined) warn(point, reason);
  }
  if (!attached || sourcePoints.length !== 1 || declaring.length !== 1 || !cdxmlConnectionPointElementNamesAtom(declaring[0].attrs)) return {};
  return Object.fromEntries(["Element", "Isotope", "Charge", "Radical"]
    .flatMap(key => declaring[0].attrs[key] === undefined ? [] : [[key, declaring[0].attrs[key]]]));
}

/** Restore grouping around the live graph. Chemistry always reads the graph, never this snapshot. */
export function restoreCdxmlAbbreviations(
  fragment: CdxElement,
  molecule: MoleculeObject,
  atomIds: ReadonlyMap<string, string>,
  nextId: () => string,
  warnings: CompatibilityConversionWarning[],
  positionLabel: (source: CdxElement, atom: MoleculeAtom) => void,
  shiftPositions: (source: CdxElement, by: Point) => void,
  ownIds: ReadonlyMap<string, string>,
  pageIds: ReadonlyMap<string, string>,
  bondLength: number
): Set<string> {
  const restoredAtoms = new Set<string>();
  const sources = abbreviationRecords(molecule);
  const retyped = cdxmlRetypedAtomIds(molecule);
  const warn = (label: string, reason: string, remains = "label and source data remain") => warnings.push({ code: "cdxml.superatom_not_collapsed",
    message: `Abbreviation "${label}" is written as its live expanded atoms: ${reason} The ${remains} in the native document.`,
    sourceObjectId: molecule.id });

  // The id this file gives what a source id named; none for a bond that is gone or was replaced.
  const bondIds = new Map(fragment.kids.filter(child => child.name === "b").map((bond, index) => [cdxmlBondKey(molecule.bonds[index]), bond.attrs.id]));
  // A document of an older version has no record; there the ids its own bonds kept tell it.
  const keys = new Map([...bondIds].map(([key, id]) => [id, key]));
  const openedBonds = (molecule.compatibility?.unknown.cdxmlAbbreviationBonds ??
    Object.fromEntries([...ownIds].flatMap(([id, now]) => keys.has(now) ? [[id, keys.get(now)]] : []))) as Record<string, string>;
  const openedKeys = new Set(Object.values(openedBonds));
  const written = new Map<string, string | undefined>(ownIds);
  for (const [id, key] of Object.entries(openedBonds)) written.set(id, bondIds.get(key));
  for (const { source, atomIds: [atomId], expanded } of sources) written.set(source.attrs.id, expanded ? undefined : atomIds.get(atomId));

  // Remap *all* descendant IDs and their references together. Repeated labels and fragments must
  // never accidentally share connection points or text-object IDs with another abbreviation.
  const cloneSource = (source: CdxElement, rootId: string, opened = false): CdxElement => {
    const copy = structuredClone(source);
    const ids = new Map<string, string>();
    const walk = (node: CdxElement, visit: (node: CdxElement) => void) => {
      visit(node); node.kids.forEach(child => walk(child, visit));
    };
    walk(copy, node => { if (node.attrs.id) ids.set(node.attrs.id, node === copy ? rootId : nextId()); });
    // First what the node holds, then this molecule's own atoms and bonds, then the page's objects that are no molecule.
    // The atoms and bonds an opened group holds are written from their own records, not from this copy.
    const named = (id: string) => id === "0" ? id : ids.has(id) && !(opened && written.has(id)) ? ids.get(id) : written.has(id) ? written.get(id) : pageIds.get(id);
    walk(copy, node => {
      for (const key of ["id", "B", "E", "BondCircularOrdering", "ConnectionOrder", "CrossingBonds"]) {
        if (node.attrs[key]) node.attrs[key] = node.attrs[key].split(/\s+/).map(id => ids.get(id) ?? id).join(" ");
      }
      for (const key of references) {
        const now = node.attrs[key]?.trim().split(/\s+/).map(named);
        if (now?.includes(undefined)) delete node.attrs[key]; else if (now) node.attrs[key] = now.join(" ");
      }
    });
    copy.attrs.id = rootId;
    return copy;
  };

  const atomsById = new Map(molecule.atoms.map(atom => [atom.id, atom]));
  const moves = new Map(sources.flatMap(record => {
    const atom = record.expanded ? undefined : atomsById.get(record.atomIds[0]);
    return atom ? [[atom.id, atomMove(record, atom)] as const] : [];
  }));
  const edits = new Map<string, AtomEdit>();
  const warnOrder = (sourceId: string | undefined, atomId: string, kept: boolean) => warnings.push({
    code: "cdxml.atom_snapshot_attribute_not_written", sourceObjectId: sourceId, atomIds: [atomId],
    message: `Source atom node ${sourceId ?? atomId}: BondOrdering, which says which bond meets which end of the group, ` +
      `${kept ? "does not name a new bond whose end cannot be told" : "is not written, because the bonds it named cannot all be told"}.` });
  const hydrogensOf = sources.length ? cdxmlAtomHydrogens(molecule) : () => undefined;

  const closed = sources.filter(({ expanded, atomIds: [id], source }) =>
    !expanded && atomsById.has(id) && source.kids.some(child => child.name === "fragment"));
  const drawing = drawingOf(molecule.atoms, chemicalBonds(molecule.bonds), new Set(closed.map(({ atomIds: [id] }) => id)));
  const closedGroups = new Map(closed.map((record): [SourceAbbreviation, ClosedGroup & { order?: (string | undefined)[]; unplaced: boolean }] => {
    const atom = atomsById.get(record.atomIds[0])!;
    const neighbors = drawing.neighbors(atom);
    const names = record.source.attrs.BondOrdering?.trim();
    // One place for each end of the group, 0 where its bond is gone. One new bond can only meet the one free end; nothing else is guessed.
    const order = names ? names.split(/\s+/).map(id => id === "0" ? id : openedBonds[id] ? bondIds.get(openedBonds[id]) ?? "0" : undefined) : undefined;
    const drawnSince = order ? neighbors.map(({ bond }) => cdxmlBondKey(bond)).filter(key => !openedKeys.has(key)) : [];
    const redrawn = drawnSince.length > 0;
    if (drawnSince.length === 1 && order!.filter(id => id === "0").length === 1) order![order!.indexOf("0")] = bondIds.get(drawnSince.pop()!);
    const ends = neighborsAtEnds(record.source, neighbors, order, bond => bondIds.get(cdxmlBondKey(bond)));
    const opened = Array.isArray(record.outside?.atoms) && Array.isArray(record.outside.places) ? record.outside : undefined;
    return [record, { atom, source: record.source, opened, mirrored: record.mirrored === true, redrawn, ends, order, unplaced: drawnSince.length > 0 }];
  }));
  const hiddenPlans = planHiddenBodies([...closedGroups.values()], drawing);

  for (const record of sources.filter(source => !source.expanded)) {
    const id = atomIds.get(record.atomIds[0]);
    const index = fragment.kids.findIndex(child => child.name === "n" && child.attrs.id === id);
    if (index < 0) continue;
    const nativeAtom = molecule.atoms.find(atom => atom.id === record.atomIds[0]);
    if (!nativeAtom) continue;
    const original = record.nativeState ?? legacyNativeState(record.source, nativeAtom, molecule);
    const hydrogens = hydrogensOf(nativeAtom);
    const edit = atomEdit(nativeAtom, original, hydrogens);
    if (edit) edits.set(nativeAtom.id, edit);
    if (retyped.has(nativeAtom.id)) {
      // The generated node is the new atom's, with this one's id and place. Only the stacking order is the source's.
      const fresh = fragment.kids[index];
      if (record.source.attrs.Z !== undefined) fresh.attrs.Z = record.source.attrs.Z;
      positionLabel(fresh, nativeAtom);
      warnFormattingNotKept(record, nativeAtom, warnings);
      warnSourceDataNotKept(record, nativeAtom, warnings);
      if (record.source.kids.some(child => child.name === "fragment")) warnNestedFragmentNotWritten(record, nativeAtom, warnings);
      continue;
    }
    const copy = cloneSource(record.source, id!);
    const meeting = () => chemicalBonds(molecule.bonds).filter(bond => [bond.fromAtomId, bond.toAtomId].includes(nativeAtom.id));
    // Text stays upright on the page, so all a node holds moves exactly as its own atom did, however the group moved.
    shiftPositions(copy, moves.get(nativeAtom.id)!);
    // What the group hides is then placed by how the drawing around it changed.
    const closedGroup = closedGroups.get(record);
    const handUnsure = !!closedGroup && placeHiddenBody(copy, closedGroup, hiddenPlans.get(closedGroup)!, drawing, bondLength, shiftPositions);
    // The numbers and the sign of a typed "OH" or "O-" say the atom as it was opened. An unchanged label still says its own count.
    const now = !edit || !nativeAtom.labelLiteral || cdxmlTypedAtomLabel(record.source.attrs, labelText(record.source)) === undefined
      ? undefined : edit === "hydrogen count" ? record.source : fragment.kids[index];
    mergeSourceAtom(copy, fragment.kids[index], nativeAtom, record, molecule, warnings);
    positionLabel(copy, nativeAtom);
    if (now) {
      for (const key of ["Element", "NumHydrogens", "Charge", "GenericNickname"]) {
        if (now.attrs[key] === undefined) delete copy.attrs[key]; else copy.attrs[key] = now.attrs[key];
      }
      if (now !== record.source) {
        copy.kids = [...copy.kids.filter(child => child.name !== "t"), ...now.kids.filter(child => child.name === "t")];
        warnFormattingNotKept(record, nativeAtom, warnings);
      }
    }
    if (edit && !nativeAtom.labelLiteral && abbreviationLabel(copy) !== undefined) {
      // Text that no longer describes the edited atom. Without it a reader draws the atom from its attributes.
      copy.kids = copy.kids.filter(child => child.name !== "t");
      delete copy.attrs.GenericNickname;
      if (cdxmlNodeTypeIsLabel(copy.attrs)) delete copy.attrs.NodeType;
      // Bonds of order 1.5 cannot say which ring atom has the hydrogen; the text may have been all that did.
      // Its count holds while only the isotope changed and no bond came or went. A carbon's "C" may leave its hydrogens unsaid.
      // Without the opened group's record, a ring atom with only its two ring bonds is as it was opened.
      // A hydrogen bond is no bond of the atom here, in the file as in the document.
      const text = cdxmlElementTextReading(abbreviationLabel(record.source) ?? "", nativeAtom.element);
      const openedWith = sources.flatMap(({ source }) => source.kids.flatMap(body => body.kids))
        .filter(({ name, attrs }) => name === "b" && [attrs.B, attrs.E].includes(record.source.attrs.id) && !cdxmlReadsHydrogenBond(attrs));
      const holds = text && (text.hydrogensShown || nativeAtom.element !== "C") && nativeAtom.hydrogenCount === undefined &&
        (openedWith.length || 2) === meeting().length && !atomEdit({ ...nativeAtom, isotope: original.isotope ?? undefined }, original, hydrogens);
      const count = holds ? text.hydrogens : hydrogens;
      if (count !== undefined && meeting().some(bond => bond.order === "aromatic")) copy.attrs.NumHydrogens = String(count);
    }
    const nested = copy.kids.filter(child => child.name === "fragment");
    if (nested.length && closedGroup?.order) {
      const kept = !closedGroup.order.includes(undefined);
      if (kept) copy.attrs.BondOrdering = closedGroup.order.join(" "); else delete copy.attrs.BondOrdering;
      if (!kept || closedGroup.unplaced) warnOrder(record.source.attrs.id, nativeAtom.id, kept);
    }
    // A new label may be the old group spelled another way, or the only atom the body draws. Otherwise the body is not this atom's any more.
    const drawn = nested.flatMap(body => body.kids.filter(child => child.name === "n" && !isCdxmlConnectionPoint(child.attrs)));
    const only = drawn.length === 1 ? sourceChemistry(drawn[0]) : undefined;
    const relabeled = nativeAtom.element !== original.element && groupNamed(nativeAtom.element) !== groupNamed(original.element) &&
      !(only?.element === nativeAtom.element && [nativeIsotope(only), nativeIsotope(only) ?? nativeIsotope(original)].includes(nativeIsotope(nativeAtom)) &&
        [only.formalCharge, only.formalCharge || original.formalCharge].includes(nativeAtom.formalCharge));
    if (nested.length && (relabeled || abbreviationExpansionIssue(copy.attrs,
      nested.map(body => ({ atoms: body.kids.filter(child => child.name === "n").map(child => child.attrs),
        bonds: body.kids.filter(child => child.name === "b").map(child => child.attrs) })),
      fragment.kids.filter(child => child.name === "b").map(child => child.attrs), record.depth ?? 0) === undefined)) {
      // This source was not expanded on import. An edit may remove its blocking charge,
      // isotope, radical or attachment constraint; restoring its now-expandable body would
      // replace the authoritative live atom with stale chemistry on the next open.
      copy.kids = copy.kids.filter(child => child.name !== "fragment");
      // Without its fragment the node must still reopen as the live atom. A typed group node
      // (Nickname, Fragment, Unspecified) whose text is the live label keeps its kind: taking the
      // generated node's kind alone would reopen the text "Ar" as carbon, or as its Element "Ac".
      // Next try the generated kind with the source Element and text, as before; failing both, write
      // the live node's kind, Element and label.
      const generated = fragment.kids[index];
      const readsAsLive = (attrs: Record<string, string>) => {
        const read = cdxmlAtomChemistry(attrs, cdxmlNodeLabelRead(attrs, { text: labelText(copy), hasFragment: false }));
        return read.element === nativeAtom.element && (read.labelLiteral === true) === (nativeAtom.labelLiteral === true);
      };
      const withGenerated = (attrs: Record<string, string>, keys: readonly string[]) => {
        const result = { ...attrs };
        for (const key of keys) {
          if (generated.attrs[key] === undefined) delete result[key]; else result[key] = generated.attrs[key];
        }
        return result;
      };
      // The generated node leaves carbon's number out.
      const number = generated.attrs.Element ?? (nativeAtom.element === "C" ? "6" : "");
      if (nativeAtom.element !== original.element && /^\d+$/.test(number)) {
        // An element typed over the group. Without its number a reader sees an unknown group; the charge and isotope are the live atom's.
        copy.attrs = { ...withGenerated(copy.attrs, ["NodeType", "GenericNickname", "Charge", "Isotope"]), Element: number,
          ...(nativeAtom.labelLiteral ? { NodeType: "GenericNickname", GenericNickname: nativeAtom.element } : {}) };
      } else if (!readsAsLive(copy.attrs)) {
        const generatedKind = withGenerated(copy.attrs, ["NodeType", "GenericNickname"]);
        if (readsAsLive(generatedKind)) copy.attrs = generatedKind;
        else {
          copy.attrs = withGenerated(copy.attrs, ["NodeType", "GenericNickname", "Element"]);
          copy.kids = [...copy.kids.filter(child => child.name !== "t"), ...generated.kids.filter(child => child.name === "t")];
        }
      }
      warnNestedFragmentNotWritten(record, nativeAtom, warnings);
    }
    if (handUnsure && copy.kids.some(child => child.name === "fragment")) warnings.push({ code: "cdxml.hidden_group_hand_not_written",
      sourceObjectId: record.source.attrs.id, atomIds: [nativeAtom.id],
      message: `Label "${nativeAtom.element}": the R/S or E/Z inside this label or beside it was left out of the file, or may read ` +
        "differently in another program. Check it there. The drawing in ChemDraft is unchanged." });
    fragment.kids[index] = copy;
    restoredAtoms.add(nativeAtom.id);
  }

  const nativeIdByVisibleId = new Map([...atomIds].map(([nativeId, visibleId]) => [visibleId, nativeId]));
  const nodeMembers = new Map(fragment.kids.filter(node => node.name === "n").map(node => [node,
    new Set([nativeIdByVisibleId.get(node.attrs.id)!])]));
  const displayIds = new Map(atomIds);
  // Associate sources before sorting. A membership-only lookup aliases nested groups whose
  // expansions are identical; each source record must be used by its own superatom exactly once.
  const unusedSources = new Set(sources.filter(record => record.expanded));
  const groups = molecule.superatoms.map((group, index) => {
    const candidates = [...unusedSources].filter(record => sameMembers(record.atomIds, group.atomIds ?? []));
    const source = candidates.find(record => record.superatomIndex === index)
      // Older native payloads have no index. Match their labels first, then their source preorder.
      ?? candidates.find(record => record.superatomIndex === undefined &&
        abbreviationLabel(record.source) === group.label)
      ?? candidates.find(record => record.superatomIndex === undefined);
    if (source) unusedSources.delete(source);
    return { group, source, sourceIndex: source ? sources.indexOf(source) : -1 };
  }).sort((a, b) => (a.group.atomIds?.length ?? 0) - (b.group.atomIds?.length ?? 0) ||
    (b.source?.depth ?? 0) - (a.source?.depth ?? 0) ||
    // Source records are in preorder, including in older payloads without an explicit depth.
    b.sourceIndex - a.sourceIndex);
  for (const { group, source } of groups) {
    const members = new Set(group.atomIds);
    const anchors = group.attachmentPoints.filter(anchor => anchor.kind === "atom" &&
      anchor.objectId === molecule.id && anchor.atomId && members.has(anchor.atomId));
    const crossingBonds = molecule.bonds.filter(bond => members.has(bond.fromAtomId) !== members.has(bond.toAtomId));
    const anchorId = anchors[0]?.atomId;
    if (!members.size || members.size !== group.atomIds?.length || [...members].some(id => !atomIds.has(id))) {
      // What the native document still holds for the group: a group that lost atoms has no source data any more
      // (chem-core's deletedPartRecords.ts), while one with no atom list, or one never cleaned, keeps it.
      const keepsSource = source !== undefined || group.expandedStructure !== undefined;
      warn(group.label, "its expanded atom membership is missing or no longer valid.", keepsSource ? undefined : "label remains"); continue;
    }
    if (group.attachmentPoints.length > 1 || (crossingBonds.length > 0 && (anchors.length !== 1 ||
      crossingBonds.some(bond => (members.has(bond.fromAtomId) ? bond.fromAtomId : bond.toAtomId) !== anchorId)))) {
      warn(group.label, "its bonds no longer meet a single recorded attachment atom."); continue;
    }
    const nodes = [...nodeMembers].filter(([, ids]) => [...ids].some(id => members.has(id)));
    if (nodes.some(([, ids]) => [...ids].some(id => !members.has(id)))) {
      warn(group.label, "it overlaps another abbreviation without containing it."); continue;
    }
    const labelIssue = abbreviationLabelIssue(group, source, edits, atomsById);
    if (labelIssue) {
      warn(group.label, `its label can't carry the ${labelIssue}.`); continue;
    }
    const ids = new Set(nodes.map(([node]) => node.attrs.id));
    const bodyBonds = fragment.kids.filter(node => node.name === "b" && ids.has(node.attrs.B) && ids.has(node.attrs.E));
    const wrapperId = nextId();
    const sourceCopy = source ? cloneSource(source.source, wrapperId, true) : undefined;
    if (source) written.set(source.source.attrs.id, wrapperId);
    // What the group's node holds stands on its attachment atom, however the rest moved.
    const moved = moves.get(anchorId ?? group.atomIds![0]) ?? { x: 0, y: 0 };
    if (sourceCopy) shiftPositions(sourceCopy, moved);
    const attributes: Record<string, string> = { ...sourceCopy?.attrs, id: wrapperId, NodeType: sourceCopy?.attrs.NodeType ?? "Nickname" };
    const anchorNode = fragment.kids.find(node => node.name === "n" && node.attrs.id === displayIds.get(anchorId ?? group.atomIds![0]));
    if (anchorNode) attributes.p = anchorNode.attrs.p;
    const sourceBody = sourceCopy?.kids.find(child => child.name === "fragment");
    if (source?.source.attrs.xyz !== undefined && (moved.x || moved.y)) {
      if (anchorNode?.attrs.xyz) attributes.xyz = anchorNode.attrs.xyz; else delete attributes.xyz;
    }
    // Only the frame is about all its atoms, and fits while they made one shift (to 0.01 pt).
    if (group.atomIds!.map(id => moves.get(id) ?? moved).some(by => Math.hypot(by.x - moved.x, by.y - moved.y) > 0.01)) delete sourceBody?.attrs.BoundingBox;
    const body = element("fragment", { ...sourceBody?.attrs, id: nextId() }, [...nodes.map(([node]) => node), ...bodyBonds,
      ...(sourceBody?.kids.filter(child => child.name !== "n" && child.name !== "b") ?? [])]);
    // Read from the source itself, not the clone, so a warning names the id the source file uses
    // (the clone's ids are freshly generated and appear in neither file).
    const sourcePoints = source?.source.kids.find(child => child.name === "fragment")?.kids
      .filter(child => child.name === "n" && isCdxmlConnectionPoint(child.attrs)) ?? [];
    const declared = connectionPointDeclarations(sourcePoints, anchorId !== undefined, group.label, (point, reason) => warnings.push({
      code: "cdxml.connection_point_declaration_not_written", sourceObjectId: point.attrs.id,
      message: `Connection point node ${point.attrs.id ?? "<unnamed>"} declares an atom ` +
        `(${["Element", "Isotope", "Charge", "Radical"].filter(key => point.attrs[key] !== undefined).map(key => `${key}="${point.attrs[key]}"`).join(", ")}), ` +
        `which was not written: ${reason} The source data remain in the native document.`
    }));
    if (anchorId) {
      const connectionId = nextId(), connectionBondId = nextId();
      body.kids.push(element("n", { id: connectionId, ...declared, NodeType: "ExternalConnectionPoint" }),
        element("b", { id: connectionBondId, B: connectionId, E: displayIds.get(anchorId)!, Order: "1" }));
      // Inside the group this bond stands for the one that leaves it. It cannot stand for two.
      const outer = crossingBonds.map(bond => bondIds.get(cdxmlBondKey(bond))), order = anchorNode?.attrs.BondOrdering?.split(" ");
      if (order && order.filter(id => outer.includes(id)).length > 1) {
        delete anchorNode!.attrs.BondOrdering;
        warnOrder([...written].find(([, id]) => id === anchorNode!.attrs.id)?.[0], anchorId, false);
      } else if (order) anchorNode!.attrs.BondOrdering = order.map(bondId => outer.includes(bondId) ? connectionBondId : bondId).join(" ");
    }
    const wrapper = sourceCopy ?? element("n", attributes);
    wrapper.attrs = attributes;
    wrapper.kids = sourceCopy
      ? sourceCopy.kids.map(child => child.name === "fragment" ? body : child)
      : [body];
    if (abbreviationLabel(wrapper) !== group.label) mergeLabel(wrapper, group.label, reason => warnings.push({
      code: "cdxml.atom_snapshot_attribute_not_written", sourceObjectId: source?.source.attrs.id,
      message: `Source atom node ${source?.source.attrs.id ?? wrapperId}: ${reason}`
    }));
    const removed = new Set([...nodes.map(([node]) => node), ...bodyBonds]);
    fragment.kids = fragment.kids.filter(node => !removed.has(node));
    for (const bond of fragment.kids.filter(node => node.name === "b")) {
      if (ids.has(bond.attrs.B)) bond.attrs.B = wrapperId;
      if (ids.has(bond.attrs.E)) bond.attrs.E = wrapperId;
    }
    fragment.kids.push(wrapper);
    nodes.forEach(([node]) => nodeMembers.delete(node));
    nodeMembers.set(wrapper, members);
    members.forEach(id => displayIds.set(id, wrapperId));
  }
  // Scheme NaOH has explicit ion-pair semantics that a text-only node cannot carry. Apply this
  // after source restoration too: an imported sodium atom may still have an old node snapshot.
  for (const atom of molecule.atoms) {
    if (atom.schemeAbbreviation !== "NaOH" || atom.element.trim() !== "NaOH" || atom.labelLiteral) continue;
    const findNode = (node: CdxElement): CdxElement | undefined =>
      node.name === "n" && node.attrs.id === atomIds.get(atom.id) ? node
        : node.kids.map(findNode).find(child => child !== undefined);
    const node = findNode(fragment);
    if (!node || atom.formalCharge !== 0 || atom.isotope !== undefined || atom.markRadicals ||
        molecule.bonds.some(bond => bond.fromAtomId === atom.id || bond.toAtomId === atom.id)) {
      warnings.push({ code: "cdxml.scheme_abbreviation_not_expanded", sourceObjectId: molecule.id, atomIds: [atom.id],
        message: `Scheme abbreviation NaOH on atom ${atom.id} in molecule ${molecule.id} cannot be written as its ion pair with its current annotations or bonds. The visible CDXML may re-import as a placeholder and lose its chemistry.` });
      continue;
    }
    const definition = schemeSodiumHydroxideAbbreviation;
    const bondLength = ChemDraftSyntheticStylePreset.drawing.bondLengthPx;
    const body = element("fragment", { id: nextId() }, definition.atoms.map(part => element("n", {
      id: nextId(), Element: String(atomicNumberForElementSymbol(part.element)),
      Charge: String(part.charge ?? 0), NumHydrogens: String(part.hydrogens),
      p: formatPoint({ x: atom.x + part.x * bondLength, y: atom.y + part.y * bondLength })
    })));
    const { id, p, color } = node.attrs;
    node.attrs = { id, p, NodeType: "Nickname", ...(color ? { color } : {}) };
    node.kids = [element("t", {}, [element("s", {}, [], definition.label)]), body];
    node.text = "";
    restoredAtoms.add(atom.id);
  }
  return restoredAtoms;
}
