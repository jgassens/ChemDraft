import {
  chemicalBonds, isDativeBond, isEngineDocument, molfileWritableBonds, moleculeToMolfileV2000, storedSourceWithoutHydrogenBonds,
  type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import {
  expandNativeMoleculeLabelGroups, nativeLabelBondSide, nativeSingleHeavyElementLabelValence, storedSourceDescribesDrawing,
  tryNativeSingleBondGraphSmiles
} from "@chemdraft/document-workflow-core";
import { nativeBondOrderResolution, nativeBondOrderValue, nativeElementFromAtomLabel } from "@chemdraft/layout-engine";
import {
  createStructureSourceFingerprint,
  type PluginSelectedMolecule,
  type PluginSelectionSnapshot
} from "@chemdraft/plugin-api";
import { pinSelectionPages, resolveObjectOnPage, type RequestSnapshotBudget } from "@chemdraft/plugin-host";
import { toSelectionItemsMulti, type NativeMoleculePartSelection } from "../selection/selectionPolicy";
import { handedDrawingFromMolfile, type HandedDrawing } from "./reportStructureGeometry";

export function pluginSelectionObjectIds(document: ChemDraftDocument, parts: readonly NativeMoleculePartSelection[]): string[] {
  return [...new Set([...document.selection.objectIds, ...liveSelectedAtoms(document, parts).keys()])];
}

function liveSelectedAtoms(document: ChemDraftDocument, parts: readonly NativeMoleculePartSelection[],
  selectionPages?: ReadonlyMap<string, string>): Map<string, string[]> {
  const atomIdsByObject = new Map<string, Set<string>>();
  for (const item of toSelectionItemsMulti([], parts)) {
    if (item.kind !== "atom") continue;
    const ids = atomIdsByObject.get(item.objectId) ?? new Set<string>();
    ids.add(item.atomId);
    atomIdsByObject.set(item.objectId, ids);
  }
  const pages = selectionPages ?? new Map([...pinSelectionPages(document, [...atomIdsByObject.keys()],
    document.selection.pageId ?? document.pages[0]?.id).pages].map(([id, pin]) => [id, pin.pageId]));
  const selected = new Map<string, string[]>();
  for (const [objectId, ids] of atomIdsByObject) {
    const pageId = pages.get(objectId);
    const object = pageId === undefined ? undefined : resolveObjectOnPage(document, pageId, objectId)?.object;
    if (object?.type !== "molecule") continue;
    const live = [...ids].filter(id => object.atoms?.some(atom => atom.id === id));
    if (live.length) selected.set(objectId, live);
  }
  return selected;
}

type PluginFacingStructure = Required<Pick<PluginSelectedMolecule, "structureFormat" | "structure" | "connectionPoints">>;

function connectionPointsFor(molecule: MoleculeObject): PluginFacingStructure["connectionPoints"] {
  const drawnPoints = molecule.atoms.filter(atom => atom.element === "X");
  if (drawnPoints.length === 0) return [];

  // Label expansion keeps drawn atom ids and indices, and the molfile writer uses that order.
  const atomIndices = new Map(molecule.atoms.map((atom, index) => [atom.id, index + 1]));
  const bondsByPoint = new Map(drawnPoints.map(atom => [atom.id, [] as MoleculeBond[]]));
  // The molfile handed over leaves hydrogen bonds out, so they never count as a point's bond.
  for (const bond of chemicalBonds(molecule.bonds)) {
    if (!atomIndices.has(bond.fromAtomId) || !atomIndices.has(bond.toAtomId)) continue;
    bondsByPoint.get(bond.fromAtomId)?.push(bond);
    bondsByPoint.get(bond.toAtomId)?.push(bond);
  }

  return drawnPoints.map(({ id }) => {
    const atom = atomIndices.get(id)!;
    const incident = bondsByPoint.get(id)!;
    if (incident.length !== 1) return { atom, anchor: 0, bondOrder: 0 };

    const bond = incident[0]!;
    const anchor = atomIndices.get(bond.fromAtomId === id ? bond.toAtomId : bond.fromAtomId)!;
    // Preserve the drawn order here even when V2000 encodes an approximation.
    const bondOrder = bond.order === "unknown" || isDativeBond(bond) ? 0
      : bond.order === "aromatic" ? 1.5 : nativeBondOrderValue[bond.order];
    return { atom, anchor, bondOrder };
  });
}

/** What a plugin read says when dashed (dative) bonds went into the V2000 molfile as plain single bonds. */
export const PLUGIN_DATIVE_BONDS_FLATTENED_WARNING = "Dashed (dative) bonds were passed to the plugin as plain single bonds.";

/** The start of the molfile writer's own message about that loss (packages/chem-core molfile.ts). */
const MOLFILE_DATIVE_LOSS_PREFIX = "V2000 has no coordination bond type:";

/**
 * The writer's warnings as a plugin read reports them. The writer's message tells the user to export
 * V3000, but a plugin read exports nothing, so that one message becomes the sentence above, in the
 * same position. It is decided from the molecule (a dative bond was handed over) together with the
 * writer's known message start; if the writer's wording ever changes, the sentence is still added
 * (never missing) and the old message passes through, which the tests catch. When the writer failed
 * and the stored structure is handed instead (`handed` false), neither is given: no bond was flattened.
 */
function pluginReadWarnings(written: readonly string[], dativeBonds: number, handed = true): string[] {
  if (dativeBonds === 0) return [...written];
  const out: string[] = [];
  let replaced = !handed;
  for (const message of written) {
    if (!message.startsWith(MOLFILE_DATIVE_LOSS_PREFIX)) { out.push(message); continue; }
    if (!replaced) out.push(PLUGIN_DATIVE_BONDS_FLATTENED_WARNING);
    replaced = true;
  }
  if (!replaced) out.push(PLUGIN_DATIVE_BONDS_FLATTENED_WARNING);
  return out;
}

/**
 * The structure a plugin should analyze for `molecule`.
 *
 * A native drawing (and any molecule the editor has parsed into an atom/bond graph) is the source
 * of truth in its `atoms`/`bonds`. The object's own `structure` string is a hand-rolled SMILES that
 * is *lossy* for anything the writer can't linearize — fused/polycyclic ring systems collapse to a
 * bare atom concatenation (e.g. naphthalene → `CCCCCCCCCC`, which OCL reads as decane). Handing the
 * plugin that string makes it predict the wrong molecule entirely.
 *
 * So whenever a live graph exists we serialize it to a lossless V2000 molfile — a plain connection
 * table (no OCL, no aromaticity/ring perception on our side; the plugin's OCL does that) — and let the
 * plugin parse it. When there is no graph or it cannot be represented in V2000, fall back to the
 * object's existing structure string without assigning molfile indices.
 */
export function pluginFacingStructure(
  molecule: MoleculeObject,
  warnings: string[] = []
): PluginFacingStructure {
  if (molecule.atoms && molecule.atoms.length > 0) {
    // The writer's warnings are collected apart so the one about dative bonds can be reworded for a
    // plugin read; every other warning is appended unchanged and in order.
    const written: string[] = [];
    let dativeBondsHanded = 0;
    try {
      // A valid group label ("OMe", "Ph") is handed over as the atoms it stands for, appended after
      // the drawn atoms, so the plugin predicts for the molecule the drawing means.
      const { molecule: expanded, placeholderAtoms } = expandNativeMoleculeLabelGroups(molecule);
      dativeBondsHanded = molfileWritableBonds(expanded).filter(isDativeBond).length;
      const contents = moleculeToMolfileV2000(expanded, {
        fromDocFrame: true,
        warnings: written,
        abbreviations: "rgroup",
        kekuleBondOrders: nativeBondOrderResolution(expanded.atoms, expanded.bonds).kekuleOrders,
        spellLabel: nativeSingleHeavyElementLabelValence,
        placeholderAtoms
      }).contents;
      warnings.push(...pluginReadWarnings(written, dativeBondsHanded));
      return {
        structureFormat: "molfile-v2000",
        // Native atoms live in the document (y-down) frame; molfiles are y-up. A condensed label
        // naming one heavy atom ("OH", "NH2") is spelled as that atom with exactly its hydrogens,
        // through the valence field, which OpenChemLib honours. Any label still left — a
        // placeholder, unrecognized text, a flagged group — is handed over as an R-group
        // pseudo-atom, not the export dummy "*": the plugin's OpenChemLib reads "*" as a carbon
        // and would predict for a molecule the user did not draw, with nothing to tell it
        // otherwise. An R-group is honestly "a group this file does not spell" (AGENTS.md §12 UI:
        // no fake chemistry).
        structure: contents,
        connectionPoints: connectionPointsFor(molecule)
      };
    } catch (error) {
      warnings.push(...pluginReadWarnings(written, dativeBondsHanded, false));
      warnings.push(`Molecule ${molecule.id} could not be written from its graph: ${String(error)}; using its stored structure.`);
      // >999 atoms/bonds or other writer limit: fall back to whatever the object already carries
      // rather than dropping the molecule from the selection.
    }
  }
  // A stored text beside a hydrogen bond may read the bond as a real one: a plugin then gets the drawing's own SMILES, or nothing.
  if (molecule.atoms?.length && !storedSourceDescribesDrawing(molecule)) {
    const written = tryNativeSingleBondGraphSmiles(molecule.atoms, molecule.bonds);
    warnings.push(`The stored structure of molecule ${molecule.id} does not match its drawing and was not used` +
      ("smiles" in written ? "." : `. ${written.refused}`));
    return { structureFormat: "smiles", structure: "smiles" in written ? written.smiles : "", connectionPoints: [] };
  }
  // A stored molfile may still hold hydrogen bond records (type 10), which no plugin reads.
  const { structureFormat, structure } = storedSourceWithoutHydrogenBonds(molecule);
  return { structureFormat, structure, connectionPoints: [] };
}

/**
 * The drawing `molecule` was handed to a plugin as, when `structure` is the molfile
 * {@link pluginFacingStructure} writes for it now: the expanded atoms in handed order with their
 * page positions (y down) and the written bonds with their dative flags. Undefined when it is not
 * (the molecule changed, or the plugin got a stored structure string instead). Run only when a
 * plugin's report needs the drawing back (reportStructureGeometry.ts), never per selection change.
 */
export function pluginHandedDrawing(molecule: MoleculeObject, structure: string): HandedDrawing | undefined {
  const facing = pluginFacingStructure(molecule, []);
  if (facing.structureFormat !== "molfile-v2000" || facing.structure !== structure) return undefined;
  const { molecule: expanded } = expandNativeMoleculeLabelGroups(molecule);
  const index = new Map(expanded.atoms.map((atom, position) => [atom.id, position]));
  return handedDrawingFromMolfile(
    structure,
    expanded.atoms.map(({ id, x, y }) => ({ id, x, y })),
    molfileWritableBonds(expanded).map(bond => ({
      from: index.get(bond.fromAtomId)!, to: index.get(bond.toAtomId)!, dative: isDativeBond(bond)
    }))
  );
}

/** Signed orientation, with a relative tolerance for roundoff at collinear points after rotation. */
function orientation(a: MoleculeAtom, b: MoleculeAtom, c: MoleculeAtom): number {
  const bx = b.x - a.x;
  const by = b.y - a.y;
  const cx = c.x - a.x;
  const cy = c.y - a.y;
  const cross = bx * cy - by * cx;
  return Math.abs(cross) <= 1e-10 * Math.hypot(bx, by) * Math.hypot(cx, cy) ? 0 : Math.sign(cross);
}

/**
 * Conservative local stereo geometry, not CIP assignments. Orientation signs retain the geometry
 * that a plugin's molfile reader uses without retaining positions, angles or bond lengths. This
 * avoids loading a chemistry engine during render. Work runs only on cache misses for owned graphs.
 */
function moleculeStereoGeometry(molecule: MoleculeObject): Array<[string, number[]]> {
  return moleculeStereoEntries(molecule).map(({ id, signs }) => [id, signs]);
}

/** One entry of {@link moleculeStereoGeometry}: a double bond's sides, or the handedness around a wedge's atom. */
interface StereoEntry {
  readonly kind: "bond" | "center";
  readonly id: string;
  readonly signs: number[];
}

function moleculeStereoEntries(molecule: MoleculeObject): StereoEntry[] {
  const stereoBonds = molecule.bonds.filter(bond =>
    (bond.order === "double" && bond.stereo !== "either") ||
    bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed"
  );
  if (stereoBonds.length === 0) return [];

  const atoms = new Map(molecule.atoms.map(atom => [atom.id, atom]));
  const neighbors = new Map(molecule.atoms.map(atom => [atom.id, [] as MoleculeAtom[]]));
  for (const bond of chemicalBonds(molecule.bonds)) {
    const from = atoms.get(bond.fromAtomId);
    const to = atoms.get(bond.toAtomId);
    if (from && to) {
      neighbors.get(from.id)!.push(to);
      neighbors.get(to.id)!.push(from);
    }
  }

  const signature: StereoEntry[] = [];
  const centers = new Set<string>();
  for (const bond of stereoBonds) {
    const from = atoms.get(bond.fromAtomId);
    const to = atoms.get(bond.toAtomId);
    if (!from || !to) continue;

    if (bond.order === "double" && bond.stereo !== "either") {
      const left = neighbors.get(from.id)!.filter(atom => atom.id !== to.id);
      const right = neighbors.get(to.id)!.filter(atom => atom.id !== from.id);
      if (left.length && right.length) {
        const sides = [...left, ...right].map(atom => orientation(from, to, atom));
        // Relative sides encode E/Z; reversing every side together preserves the signature.
        const reference = sides.find(side => side !== 0) ?? 1;
        signature.push({ kind: "bond", id: bond.id, signs: sides.map(side => side * reference) });
      }
    }

    const style = bond.display?.bondStyle;
    if ((style === "wedge" || style === "hashed") && !centers.has(from.id)) {
      centers.add(from.id); // The molfile puts the narrow (stereocentre) end first.
      const ligands = neighbors.get(from.id)!;
      if (ligands.length < 3 || ligands.length > 4) continue;
      const points = [from, ...ligands];
      const signs: number[] = [];
      // Include triangles through the centre (implicit H) and through three ligands (four
      // explicit substituents). Their handedness can change with fixed wedge/hash flags.
      // At most five points keeps this bounded even for malformed, high-degree graphs.
      for (let i = 0; i < points.length - 2; i++) {
        for (let j = i + 1; j < points.length - 1; j++) {
          for (let k = j + 1; k < points.length; k++) {
            signs.push(orientation(points[i]!, points[j]!, points[k]!));
          }
        }
      }
      signature.push({ kind: "center", id: from.id, signs });
    }
  }
  return signature;
}

/**
 * A rigid-motion-invariant key for the live graph that supplies the plugin's structure, including edits
 * the stored structure may not reflect (for example, isotopes). Moving a molecule must not stale a report,
 * while changes to its chemistry, atoms, bonds, superatoms, or R-groups must.
 */
function moleculeGraphKey(molecule: MoleculeObject): string {
  return JSON.stringify({
    chemistry: molecule.chemistry,
    atoms: molecule.atoms.map(({ x: _x, y: _y, z: _z, labelOffset: _labelOffset, ...atom }) => atom),
    bonds: molecule.bonds,
    stereoGeometry: moleculeStereoGeometry(molecule),
    superatoms: molecule.superatoms,
    rGroups: molecule.rGroups
  });
}

/**
 * Whether two molecule objects draw the same chemistry, so that a spectrum predicted from one is the
 * other's too. Moving, turning and restyling keep it; so does mirroring a drawing that has no stereo
 * of its own, or that is mirrored with every wedge and hash swapped. It reads what the fingerprint's
 * graph key reads, less what only changes the picture, and says "not the same" when in doubt: a
 * refusal costs a click, a wrong acceptance costs a wrong spectrum. The fingerprint is unaffected.
 */
export function sameChemistry(a: MoleculeObject, b: MoleculeObject): boolean {
  if (a === b) return true;
  // Without a drawn graph there is only the stored text, which the fingerprint compares already.
  if (!a.atoms?.length || !b.atoms?.length) return false;
  return chemistryKey(a) === chemistryKey(b) && sameStoredChemistry(a, b) && sameStereo(a, b);
}

/**
 * The stored record also holds what no plugin is handed and a flip or restyle rewrites: the R and S
 * labels and warnings (judged here from the drawing) and masses (which follow from the formula). A
 * molecule without a record states nothing to differ from; a restyle gives it one.
 */
function sameStoredChemistry(a: MoleculeObject, b: MoleculeObject): boolean {
  if (!a.chemistry || !b.chemistry) return true;
  const stated = ({ formula, atomCount, bondCount, totalCharge, radicalCount, isotopeLabels }: NonNullable<MoleculeObject["chemistry"]>) =>
    JSON.stringify([formula, atomCount, bondCount, totalCharge, radicalCount, isotopeLabels]);
  return stated(a.chemistry) === stated(b.chemistry);
}

const isWedgeOrHash = (bond: MoleculeBond) => bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed";

/** JSON with every object's keys sorted, so an edit that only rebuilds a record compares equal. */
function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)))
    : entry);
}

/** The graph and its records without positions and looks. Which of wedge or hash is left to {@link sameStereo}. */
function chemistryKey(molecule: MoleculeObject): string {
  const bondsByAtom = new Map(molecule.atoms.map(atom => [atom.id, [] as MoleculeBond[]]));
  for (const bond of molecule.bonds) {
    bondsByAtom.get(bond.fromAtomId)?.push(bond);
    bondsByAtom.get(bond.toAtomId)?.push(bond);
  }
  return sortedJson({
    atoms: molecule.atoms.map(atom => {
      const {
        x: _x, y: _y, z: _z, labelOffset: _offset, labelVisible: _visible, warningSuppressed: _suppressed,
        cdxmlSourceId: _source, labelBondSide: _side, ...kept
      } = atom;
      // A typed label such as "SCN" reads by the side its bond is on: the recorded side, else the drawn one.
      const side = nativeElementFromAtomLabel(atom.element) ? undefined
        : nativeLabelBondSide(atom, bondsByAtom.get(atom.id)!, molecule.atoms);
      return { ...kept, side };
    }),
    bonds: molecule.bonds.map(({ cdxmlSourceId: _source, display, ...bond }) => {
      const {
        doubleBondSide: _side, doubleBondSideSource: _sideSource, depthWeight: _depth, dativeArrow: _arrow, bondStyle, ...rest
      } = display ?? {};
      const style = bondStyle === "bold" || bondStyle === "dashed-second-line" || bondStyle === "dashed-single" ? undefined
        : bondStyle === "wedge" || bondStyle === "hashed" ? "wedge or hash" : bondStyle;
      return { ...bond, display: { ...rest, bondStyle: style } };
    }),
    superatoms: molecule.superatoms,
    rGroups: molecule.rGroups
  });
}

/** Both molecules have the same {@link chemistryKey}: the same atoms and bonds in the same order. */
function sameStereo(a: MoleculeObject, b: MoleculeObject): boolean {
  const before = moleculeStereoEntries(a);
  const after = moleculeStereoEntries(b);
  if (before.length !== after.length) return false;
  const judged = new Set<string>();
  // Set where the local signs cannot prove the stereo, so that only a drawing that was not mirrored is taken.
  let needsSameHand = hasStereogenicCumulene(a);
  for (const [index, entry] of before.entries()) {
    const other = after[index]!;
    if (entry.kind !== other.kind || entry.id !== other.id || entry.signs.length !== other.signs.length) return false;
    const signsEqual = entry.signs.every((sign, i) => sign === other.signs[i]);
    if (entry.kind === "bond") {
      // E and Z are relative sides, which a mirror image keeps.
      if (!signsEqual) return false;
      continue;
    }
    const wedges = a.bonds.flatMap((bond, i) => (bond.fromAtomId === entry.id && isWedgeOrHash(bond) ? [i] : []));
    for (const i of wedges) judged.add(a.bonds[i]!.id);
    const sameStyle = (i: number) => a.bonds[i]!.display!.bondStyle === b.bonds[i]!.display!.bondStyle;
    if (signsEqual && wedges.every(sameStyle)) continue;
    // A mirror image with every wedge and hash at this atom swapped is the same arrangement in space.
    const mirrored = isTetrahedral(a, entry.id) && entry.signs.some(sign => sign !== 0) &&
      entry.signs.every((sign, i) => sign === -other.signs[i]!) && !wedges.some(sameStyle);
    if (!mirrored) return false;
  }
  // A wedge that no entry covers (its atom has fewer than three neighbors, or more than four).
  for (const [i, bond] of a.bonds.entries()) {
    if (!isWedgeOrHash(bond) || judged.has(bond.id)) continue;
    if (bond.display!.bondStyle !== b.bonds[i]!.display?.bondStyle) return false;
    needsSameHand = true;
  }
  return !needsSameHand || isUnmirrored(a.atoms, b.atoms);
}

/**
 * Whether swapping wedges under a mirror describes the same atom: not for a flat (aromatic or double
 * bonded) one, where a wedge can describe the twist of a larger system. S, P, Se and As stay
 * tetrahedral with double bonds.
 */
function isTetrahedral(molecule: MoleculeObject, atomId: string): boolean {
  const element = molecule.atoms.find(atom => atom.id === atomId)?.element;
  const doubleAllowed = element === "S" || element === "P" || element === "Se" || element === "As";
  return chemicalBonds(molecule.bonds).every(bond => (bond.fromAtomId !== atomId && bond.toAtomId !== atomId) ||
    (bond.order !== "aromatic" && bond.order !== "unknown" && (bond.order !== "double" || doubleAllowed)));
}

/**
 * Cumulated double bonds with something on both ends (an allene, a butatriene). Their stereo lies
 * between the two ends, which the per-bond and per-atom signs do not compare.
 */
function hasStereogenicCumulene(molecule: MoleculeObject): boolean {
  const bonds = chemicalBonds(molecule.bonds);
  const doubles = new Map<string, string[]>();
  for (const { order, fromAtomId, toAtomId } of bonds) {
    if (order !== "double") continue;
    doubles.set(fromAtomId, [...doubles.get(fromAtomId) ?? [], toAtomId]);
    doubles.set(toAtomId, [...doubles.get(toAtomId) ?? [], fromAtomId]);
  }
  const substituted = new Set(bonds.filter(bond => bond.order !== "double").flatMap(bond => [bond.fromAtomId, bond.toAtomId]));
  const seen = new Set<string>();
  for (const start of doubles.keys()) {
    if (seen.has(start)) continue;
    const chain = [start];
    seen.add(start);
    for (let i = 0; i < chain.length; i++) {
      for (const next of doubles.get(chain[i]!)!) {
        if (!seen.has(next)) { seen.add(next); chain.push(next); }
      }
    }
    if (chain.length > 2 && chain.filter(id => doubles.get(id)!.length === 1 && substituted.has(id)).length > 1) return true;
  }
  return false;
}

/** Whether `after` is `before` moved, turned or evenly scaled, never mirrored or reshaped. Same atoms, same order. */
function isUnmirrored(before: readonly MoleculeAtom[], after: readonly MoleculeAtom[]): boolean {
  const centroid = (atoms: readonly MoleculeAtom[]) => ({
    x: atoms.reduce((sum, atom) => sum + atom.x, 0) / atoms.length,
    y: atoms.reduce((sum, atom) => sum + atom.y, 0) / atoms.length
  });
  const from = centroid(before);
  const to = centroid(after);
  const pairs = before.map((atom, i) => ({
    ax: atom.x - from.x, ay: atom.y - from.y, bx: after[i]!.x - to.x, by: after[i]!.y - to.y
  }));
  const size = pairs.reduce((sum, p) => sum + p.ax * p.ax + p.ay * p.ay, 0);
  if (size === 0) return false;
  // The best turn and scale (cos, sin) taking one drawing onto the other.
  const cos = pairs.reduce((sum, p) => sum + p.ax * p.bx + p.ay * p.by, 0) / size;
  const sin = pairs.reduce((sum, p) => sum + p.ax * p.by - p.ay * p.bx, 0) / size;
  const tolerance = 1e-6 * Math.sqrt(size / pairs.length);
  return (cos !== 0 || sin !== 0) && pairs.every(p =>
    Math.hypot(p.bx - (cos * p.ax - sin * p.ay), p.by - (sin * p.ax + cos * p.ay)) <= tolerance);
}

// Engine documents own immutable objects: applyPatches shares untouched molecules and replaces
// edited ones through updateObject/mergeObjectChanges; adoptDerivedDocument validates replacements.
// MainWindow admits initial/opened documents through toEngineDocument/admitParsedDocument. Cache
// only that ownership contract, since callers can still mutate non-engine documents in place.
// Weak keys also let discarded molecules and their graph-sized hash inputs be collected.
const sourceFingerprints = new WeakMap<MoleculeObject, {
  documentId: string;
  pageId: string;
  fingerprint: string;
}>();

/** Keep selection snapshots and open-panel staleness checks on precisely the same source key. */
function moleculeSourceFingerprint(
  document: ChemDraftDocument,
  pageId: string,
  molecule: MoleculeObject
): string {
  const cacheable = isEngineDocument(document);
  const cached = cacheable ? sourceFingerprints.get(molecule) : undefined;
  if (cached?.documentId === document.id && cached.pageId === pageId) {
    return cached.fingerprint;
  }
  const fingerprint = createStructureSourceFingerprint({
    documentId: document.id,
    pageId,
    objectId: molecule.id,
    structureFormat: molecule.structureFormat,
    // Match pluginFacingStructure's live-graph preference: stored text can miss isotope, charge,
    // radical and label-side edits. Keep the stored-text key only when there is no live graph.
    structure: molecule.atoms?.length > 0 || molecule.structure === "" ? moleculeGraphKey(molecule) : molecule.structure
  });
  if (cacheable) {
    sourceFingerprints.set(molecule, { documentId: document.id, pageId, fingerprint });
  }
  return fingerprint;
}

/**
 * Build a selection snapshot from the active document: for each selected molecule, its object /
 * page / document identity, structure, drawn connection points, and a source fingerprint. Molecules
 * follow the document's selection order. Pure and testable — no React, no refs. The host deep-copies
 * and freezes whatever this returns before handing it to a plugin.
 *
 * This stays a thin read over current document state. That kept plugin code untouched when the
 * selection-policy refactor landed (docs/shipped/selection-policy-refactor.md); keep it thin.
 */
export function buildPluginSelectionSnapshot(
  document: ChemDraftDocument,
  warnings: string[] = [],
  budget?: RequestSnapshotBudget,
  parts?: readonly NativeMoleculePartSelection[],
  selectionPages?: ReadonlyMap<string, string>
): PluginSelectionSnapshot {
  const molecules: PluginSelectedMolecule[] = [];
  const selectedAtoms = liveSelectedAtoms(document, parts ?? [], selectionPages);
  const objectIds = [...new Set([...document.selection.objectIds, ...selectedAtoms.keys()])];
  const snapshot = { objectIds, molecules };
  budget?.(snapshot);
  const located = new Map<string, { pageId: string; molecule: MoleculeObject }>();
  for (const page of document.pages) {
    for (const object of page.objects) {
      if (object.type === "molecule" && (selectionPages ? selectionPages.get(object.id) === page.id :
          !located.has(object.id) || page.id === document.selection.pageId)) {
        located.set(object.id, { pageId: page.id, molecule: object });
      }
    }
  }

  for (const objectId of objectIds) {
    const hit = located.get(objectId);
    if (!hit) {
      continue;
    }
    const facing = pluginFacingStructure(hit.molecule, warnings);
    const molecule = {
      objectId,
      documentId: document.id,
      pageId: hit.pageId,
      ...(parts && { selectedAtomIds: selectedAtoms.get(objectId) ?? [] }),
      ...facing,
      // Retain stereo geometry while keeping pure translations and rotations out of the key.
      sourceFingerprint: moleculeSourceFingerprint(document, hit.pageId, hit.molecule)
    };
    budget?.(molecule, molecules.length > 0 ? 1 : 0); // The empty array was charged with the snapshot header.
    molecules.push(molecule);
  }

  return snapshot;
}

/**
 * The molecule a selection snapshot entry names, when `document` still holds it under the same
 * source fingerprint (the key {@link buildPluginSelectionSnapshot} gave it); undefined otherwise.
 */
export function selectedMoleculeSource(
  document: ChemDraftDocument,
  entry: Pick<PluginSelectedMolecule, "documentId" | "pageId" | "objectId" | "sourceFingerprint">
): MoleculeObject | undefined {
  if (entry.pageId === undefined || document.id !== entry.documentId) return undefined;
  const object = resolveObjectOnPage(document, entry.pageId, entry.objectId)?.object;
  if (object?.type !== "molecule") return undefined;
  return moleculeSourceFingerprint(document, entry.pageId, object) === entry.sourceFingerprint ? object : undefined;
}

/**
 * Read the source fingerprint for a specific molecule in the current document (independent of
 * selection), for staleness detection (D-09): a panel report carries the fingerprint it was computed
 * against; if this no longer matches — or the object is gone — the report is stale. Returns undefined
 * when the object no longer exists or is not a molecule.
 */
export function computeObjectFingerprint(document: ChemDraftDocument, objectId: string): string | undefined {
  for (const page of document.pages) {
    for (const object of page.objects) {
      if (object.type === "molecule" && object.id === objectId) {
        return moleculeSourceFingerprint(document, page.id, object);
      }
    }
  }
  return undefined;
}
