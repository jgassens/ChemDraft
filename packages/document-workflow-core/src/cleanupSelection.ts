import { applyPatches, chemicalBonds, nativeDrawingStyleFromObjectStyle, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { atomPairOverlaps, distance, evaluateLayoutContacts, reconcileRingDoubleBondSides, reflectPointAcrossLine, transformPointForObject } from "@chemdraft/layout-engine";
import { moleculeGeometryFromAtoms, stereoPerceptionMolfile, type PastedStructureDepiction } from "./molecule";
import { phase4Timestamp } from "./shared";

export interface CleanupMoleculeSelection {
  atomIds: readonly string[];
  bondIds: readonly string[];
}

export interface ConstrainedCleanupEngines {
  relayout(molfile: string, options: { fixedAtomIndices: readonly number[] }): PastedStructureDepiction;
  /** `everyCenter`: both molfiles hold the same atoms in the same order, so compare the stereo of each one too. */
  assertIdentity(before: string, after: string, options?: { everyCenter?: boolean }): void;
}

/**
 * The one answer to which atoms a selection of atoms and bonds covers, read by the highlight, the frame, drag,
 * rotate, flip, nudge and Copy (Clean Up is the one exception, `selectionCoveredAtomIdsForCleanUp`). The selected
 * atoms; and both ends of a selected bond that has neither end selected. A selected bond with one end selected adds nothing, so a ligand selected with its bond to a metal
 * does not take the metal with it. Atoms come back in the molecule's own order.
 */
export function selectionCoveredAtomIds(molecule: MoleculeObject, selection: CleanupMoleculeSelection): Set<string> {
  const selected = new Set(selection.atomIds);
  const covered = new Set(selected);
  const bonds = new Set(selection.bondIds);
  for (const bond of molecule.bonds) {
    if (bonds.has(bond.id) && !selected.has(bond.fromAtomId) && !selected.has(bond.toAtomId)) {
      covered.add(bond.fromAtomId);
      covered.add(bond.toAtomId);
    }
  }
  return new Set(molecule.atoms.filter(atom => covered.has(atom.id)).map(atom => atom.id));
}

/**
 * Clean Up's exception to `selectionCoveredAtomIds`: every selected bond covers both its ends, also the far end of a
 * bond whose other end is selected (a box selection's crossing bonds). Clean Up only moves what it covers, so under
 * the one rule it would have fewer atoms free to move and would refuse cases it handles; it keeps the old rule.
 */
export function selectionCoveredAtomIdsForCleanUp(molecule: MoleculeObject, selection: CleanupMoleculeSelection): Set<string> {
  const covered = new Set(selection.atomIds);
  const bonds = new Set(selection.bondIds);
  for (const bond of molecule.bonds) {
    if (bonds.has(bond.id)) {
      covered.add(bond.fromAtomId);
      covered.add(bond.toAtomId);
    }
  }
  return new Set(molecule.atoms.filter(atom => covered.has(atom.id)).map(atom => atom.id));
}

/** The atoms Clean Up Selection lays out. */
export const cleanupSelectionAtomIds = selectionCoveredAtomIdsForCleanUp;

/** Lay out only selected connected parts. Unselected atoms and bond topology are retained.
 * Isolated selected atoms are deliberately no-ops. Full selections use the caller's existing
 * whole-molecule path. Wedges are retained and any stereo change refuses the operation,
 * including changes at fixed centers with a moving ligand or across an alkene.
 * The layout engine may answer with a mirror image, so the side of each part (and of each ring or
 * group that hangs on one bond) is chosen by how little it moves the atoms from where they were drawn.
 * Engines are injected so the same pure operation is available to desktop and headless callers.
 */
export function cleanUpMoleculeSelection2d(
  molecule: MoleculeObject, selection: CleanupMoleculeSelection, engines: ConstrainedCleanupEngines
): MoleculeObject {
  const selected = cleanupSelectionAtomIds(molecule, selection);
  if (!selected.size || selected.size === molecule.atoms.length) return molecule;
  const index = new Map(molecule.atoms.map((atom, i) => [atom.id, i]));
  // Hydrogen-bonded pieces are laid out as separate pieces; the hydrogen bond follows its atoms.
  const edges = chemicalBonds(molecule.bonds).map(bond => [index.get(bond.fromAtomId)!, index.get(bond.toAtomId)!] as const);
  const adjacency = molecule.atoms.map(() => [] as number[]);
  for (const [a, b] of edges) { adjacency[a]!.push(b); adjacency[b]!.push(a); }
  // The permitted single-atom no-op also applies to isolated atoms in a disjoint selection.
  const movable = new Set(molecule.atoms.flatMap((atom, i) => selected.has(atom.id) &&
    adjacency[i]!.some(j => selected.has(molecule.atoms[j]!.id)) ? [i] : []));
  if (!movable.size) return molecule;

  const source = stereoPerceptionMolfile(molecule);
  const screen = (layout: PastedStructureDepiction) => {
    if (layout.atoms.length !== molecule.atoms.length || layout.atoms.some(atom =>
      !Number.isFinite(atom.x) || !Number.isFinite(atom.y))) throw new Error(INCOMPLETE_LAYOUT);
    return layout.atoms.map(atom => ({ x: atom.x, y: -atom.y }));
  };
  const returned = screen(engines.relayout(source, {
    fixedAtomIndices: molecule.atoms.flatMap((_, i) => movable.has(i) ? [] : [i])
  }));
  // The unconstrained template is mirror-independent: fetch it once, only if a check needs it.
  let idealBoundary: Point[] | undefined;
  const ideal = () => (idealBoundary ??= screen(engines.relayout(source, { fixedAtomIndices: [] })));
  // A refusal that another image of the same layout might pass: geometry or stereo, never an
  // incomplete engine result or an unexpected failure.
  const retryable = (error: unknown) => error instanceof Error &&
    error.message.startsWith("Clean Up Selection") && error.message !== INCOMPLETE_LAYOUT;

  // Two mirror forms in one object could trade places while the object as a whole still reads the same,
  // so each separate molecule that has re-laid atoms must keep its own identity too.
  const molecules = connectedSets(adjacency, () => true);
  const moleculeMolfiles = (object: MoleculeObject) => molecules.length < 2 ? [] :
    molecules.filter(atoms => atoms.some(i => movable.has(i))).map(atoms => {
      const members = new Set(atoms);
      return stereoPerceptionMolfile({ ...object, atoms: atoms.map(i => object.atoms[i]!),
        bonds: chemicalBonds(object.bonds).filter((_, k) => members.has(edges[k]![0])) });
    });
  const drawnMolfiles = moleculeMolfiles(molecule);
  const assertIdentity = (result: MoleculeObject) => {
    // The native records, not the engine's rebuilt graph, are the chemistry source of truth.
    engines.assertIdentity(source, stereoPerceptionMolfile(result), { everyCenter: true });
    moleculeMolfiles(result).forEach((after, k) => engines.assertIdentity(drawnMolfiles[k]!, after));
  };

  // The engine cannot tell a layout from its mirror image, nor a ring from the same ring turned over on the bond
  // that holds it, but the user sees the picture jump to the other side. So each part may take either image, each
  // group may turn over where it hangs, and the nearest combination found that passes every check wins.
  const place = (generated: readonly Point[]): Layout =>
    ({ generated, points: placeSelectedFragments(molecule, movable, adjacency, edges, generated) });
  const own = place(returned), mirror = place(returned.map(({ x, y }) => ({ x: -x, y })));
  // Parts that share a fixed atom were fitted to each other there, so they take their image together.
  const parts = connectedSets(adjacency, (a, b) => movable.has(a) || movable.has(b)).filter(part => part.some(i => movable.has(i)));
  // How far a re-laid atom lands from its drawn place. A benzene ring turned over in place is the same
  // picture, so the drawn place of another re-laid atom that looks the same counts too, for half a bond.
  const halfBond = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx / 2, looks = atomLooks(molecule);
  const strayed = (i: number, point: Point) => Math.min(...[...movable].filter(j => looks[j] === looks[i])
    .map(j => distance(point, molecule.atoms[j]!) ** 2 + (i === j ? 0 : halfBond ** 2)));
  // A part left exactly as the engine laid it counts half, so the engine's layout stays unless another is clearly nearer.
  const movement = ({ points }: Layout) => parts.reduce((sum, part) => sum + (part.every(i => points[i] === own.points[i]) ? 0.5 : 1) *
    part.reduce((squares, i) => squares + (movable.has(i) ? strayed(i, points[i]!) : 0), 0), 0);
  const ranked = (layout: Layout) => ({ ...layout, moves: movement(layout) });
  const changes = [...parts.map(part => (layout: Layout): Layout => ({ generated: replaced(layout.generated, part, i => mirror.generated[i]!),
    points: replaced(layout.points, part, i => mirror.points[i]!) })), ...turnableGroups(adjacency, movable).map(turnOver)];
  // Changes can lead to the same coordinates (a straight group turned over): copies must not use up the tries.
  const distinct = <T extends Layout>(all: readonly T[]) => all.filter((layout, k) => all.findIndex(other =>
    [...movable].every(i => distance(other.points[i]!, layout.points[i]!) < 0.01)) === k);
  // Every change is tried on top of the nearest combinations so far. Keeping 14 leaves room for the two below.
  // With many parts and groups the search is not complete: a nearer combination may be missed.
  let layouts = [ranked(own)];
  for (const change of changes) {
    layouts = distinct(layouts.flatMap(layout => [layout, ranked(change(layout))]).sort((a, b) => a.moves - b.moves)).slice(0, 14);
  }
  // At most 16 tries. The engine's own layout and its plain mirror image are always among them, last if not earlier,
  // so nothing is refused that the engine's plain answer could have solved.
  let firstRefusal: unknown;
  for (const { generated, points } of distinct([...layouts, own, mirror])) {
    try {
      return finishSelectionCleanup(molecule, movable, adjacency, edges, generated, [...points], assertIdentity, ideal);
    } catch (error) {
      if (!retryable(error)) throw error;
      firstRefusal ??= error;
    }
  }
  throw firstRefusal;
}

const INCOMPLETE_LAYOUT = "Clean Up Selection refused: the layout engine returned incomplete coordinates.";

type Point = { x: number; y: number };
/** The engine's coordinates, and the same fitted onto the drawing. */
type Layout = { generated: readonly Point[]; points: readonly Point[] };
/** Re-laid atoms that hang on the rest of the molecule at one joint, by the bonds from it to `roots`. */
type Group = { joint: number; roots: readonly number[]; atoms: readonly number[] };

/** What each atom looks like on the page: its label, charge, isotope and marks, and the orders of its bonds. */
function atomLooks({ atoms, bonds }: MoleculeObject): string[] {
  const orders = new Map(atoms.map(atom => [atom.id, [] as string[]]));
  for (const { fromAtomId, toAtomId, order } of bonds) for (const id of [fromAtomId, toAtomId]) orders.get(id)!.push(order);
  return atoms.map(atom => JSON.stringify([atom.element, atom.formalCharge, atom.isotope, atom.markCharge, atom.markRadicals, atom.labelVisible,
    atom.labelLiteral, atom.labelAsGroup, atom.schemeAbbreviation, atom.hydrogenCount, orders.get(atom.id)!.sort()]));
}

/** The atoms reachable from each other through the bonds that `joins` accepts. */
function connectedSets(adjacency: readonly (readonly number[])[], joins: (a: number, b: number) => boolean): number[][] {
  const remaining = new Set(adjacency.keys()), sets: number[][] = [];
  for (const start of remaining) {
    const members = [start];
    remaining.delete(start);
    for (const atom of members) for (const next of adjacency[atom]!) if (joins(atom, next) && remaining.delete(next)) members.push(next);
    sets.push(members);
  }
  return sets;
}

/** The groups that may turn over where they hang: by one bond from a fixed atom, by one bond into a ring, or at
 * a spiro atom. A chain keeps the engine's zigzag. Largest first, so a group turns before the groups it carries. */
function turnableGroups(adjacency: readonly (readonly number[])[], movable: ReadonlySet<number>): Group[] {
  const around = (joint: number): Group[] => connectedSets(adjacency, (a, b) => a !== joint && b !== joint)
    .map(atoms => ({ joint, atoms, roots: adjacency[joint]!.filter(i => atoms.includes(i)) }));
  return [...adjacency.keys()].flatMap(around).filter(({ joint, roots, atoms }) => atoms.every(i => movable.has(i)) &&
    (roots.length === 2 ? adjacency[joint]!.length === 4
      : roots.length === 1 && (!movable.has(joint) || around(roots[0]!).some(group => group.roots.length > 1))))
    .sort((a, b) => b.atoms.length - a.atoms.length);
}

/** A group mirrored on the line from its joint to the middle of its roots. The engine's coordinates, which the
 * angle checks read, turn with the fitted ones. */
const turnOver = ({ joint, roots, atoms }: Group) => (layout: Layout): Layout => {
  const over = (points: readonly Point[]) => {
    const end = { x: roots.reduce((sum, i) => sum + points[i]!.x, 0) / roots.length, y: roots.reduce((sum, i) => sum + points[i]!.y, 0) / roots.length };
    return replaced(points, atoms, i => reflectPointAcrossLine(points[i]!, points[joint]!, end));
  };
  return { generated: over(layout.generated), points: over(layout.points) };
};

function replaced(points: readonly Point[], atoms: readonly number[], at: (atom: number) => Point): Point[] {
  const next = [...points];
  for (const i of atoms) next[i] = at(i);
  return next;
}

/** Fit each connected selected fragment, scaled to the standard bond length, onto the drawing. */
function placeSelectedFragments(
  molecule: MoleculeObject, movable: ReadonlySet<number>, adjacency: readonly (readonly number[])[],
  edges: readonly (readonly [number, number])[], generated: readonly Point[]
): Point[] {
  const target = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx;
  const points = molecule.atoms.map(atom => ({ x: atom.x, y: atom.y }));
  const remaining = new Set(movable);
  const placed = new Set<number>();

  while (remaining.size) {
    const start = remaining.values().next().value!;
    const members = [start];
    remaining.delete(start);
    for (let k = 0; k < members.length; k++) {
      for (const next of adjacency[members[k]!]!) {
        if (remaining.delete(next)) members.push(next);
      }
    }
    const memberSet = new Set(members);
    const anchors = [...new Set(members.flatMap(i => adjacency[i]!.filter(j => !movable.has(j))))];
    const internal = edges.filter(([a, b]) => memberSet.has(a) && memberSet.has(b));
    const lengths = internal.map(([a, b]) => Math.hypot(generated[a]!.x - generated[b]!.x,
      generated[a]!.y - generated[b]!.y)).filter(length => length > 1e-8).sort((a, b) => a - b);
    if (!lengths.length) throw new Error("Clean Up Selection refused: the selected bonds have no usable layout.");
    const scale = target / lengths[Math.floor(lengths.length / 2)]!;
    const centre = (indices: readonly number[], coords: readonly Point[]) => ({
      x: indices.reduce((sum, i) => sum + coords[i]!.x, 0) / indices.length,
      y: indices.reduce((sum, i) => sum + coords[i]!.y, 0) / indices.length
    });
    const origin = centre(anchors.length ? anchors : members, generated);
    const destination = centre(anchors.length ? anchors : members, molecule.atoms);
    // A single attachment uses the fixed anchor's other neighbours as orientation references.
    // Already fitted fragments share that reference too: independently fitting two fragments
    // against their old positions would distort the angle between them at their fixed centre.
    // A metal with no fixed neighbours instead retains the drawn metal-to-donor direction.
    const references = anchors.length === 1
      ? adjacency[anchors[0]!]!.filter(i => !movable.has(i) || placed.has(i)) : anchors;
    const orientation = references.length ? references : members;
    let dot = 0, cross = 0;
    for (const i of orientation) {
      const ex = generated[i]!.x - origin.x, ey = generated[i]!.y - origin.y;
      const dx = points[i]!.x - destination.x, dy = points[i]!.y - destination.y;
      dot += ex * dx + ey * dy;
      cross += ex * dy - ey * dx;
    }
    const angle = Math.atan2(cross, dot), cos = Math.cos(angle), sin = Math.sin(angle);
    for (const i of members) {
      const x = (generated[i]!.x - origin.x) * scale, y = (generated[i]!.y - origin.y) * scale;
      points[i] = { x: destination.x + cos * x - sin * y, y: destination.y + sin * x + cos * y };
    }
    if (anchors.length === 1) {
      const anchor = anchors[0]!, root = members.find(i => adjacency[i]!.includes(anchor))!;
      // Translate the clean fragment to exactly one standard attachment length, preserving
      // all its internal angles and lengths (the engine may use a different metal bond length).
      const dx = points[root]!.x - points[anchor]!.x, dy = points[root]!.y - points[anchor]!.y;
      const length = Math.hypot(dx, dy);
      if (length > 1e-8) {
        const tx = dx * (target / length - 1), ty = dy * (target / length - 1);
        for (const i of members) points[i] = { x: points[i]!.x + tx, y: points[i]!.y + ty };
      }
    }
    for (const i of members) placed.add(i);
  }
  return points;
}

/** Project, check and commit one placed candidate. Refuses rather than relaxing any fixed atom. */
function finishSelectionCleanup(
  molecule: MoleculeObject, movable: ReadonlySet<number>, adjacency: readonly (readonly number[])[],
  edges: readonly (readonly [number, number])[], generated: readonly Point[], points: Point[],
  assertIdentity: (result: MoleculeObject) => void, ideal: () => readonly Point[]
): MoleculeObject {
  const target = nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx;
  // Several fixed attachments may not admit an ideal template. Project affected bond lengths
  // onto the fixed boundary without ever writing to a fixed point. Refuse incompatible anchors
  // instead of relaxing them, stretching attachment bonds, or changing the rest of the molecule.
  const affected = edges.filter(([a, b]) => movable.has(a) || movable.has(b));
  for (let pass = 0; pass < 400; pass++) {
    let maxError = 0;
    for (const [a, b] of affected) {
      const dx = points[b]!.x - points[a]!.x, dy = points[b]!.y - points[a]!.y;
      const length = Math.hypot(dx, dy);
      maxError = Math.max(maxError, Math.abs(length - target) / target);
      if (length < 1e-8) continue;
      const weight = movable.has(a) && movable.has(b) ? 0.5 : 1;
      const correction = (length - target) / length * weight;
      if (movable.has(a)) points[a] = { x: points[a]!.x + dx * correction, y: points[a]!.y + dy * correction };
      if (movable.has(b)) points[b] = { x: points[b]!.x - dx * correction, y: points[b]!.y - dy * correction };
    }
    if (maxError < 0.0001) break;
  }
  if (affected.some(([a, b]) => Math.abs(Math.hypot(points[b]!.x - points[a]!.x,
    points[b]!.y - points[a]!.y) / target - 1) > 0.01)) {
    throw new Error("Clean Up Selection refused: standard bond lengths cannot be reached while keeping the unselected atoms fixed.");
  }
  // Length projection alone could straighten a zigzag to span incompatible fixed ends.
  // Keep the inventor's chemical/ring angles (within five degrees) rather than calling that
  // a tidy layout. The engine owns the angle choice; this does not re-decide hybridisation.
  const angleAt = (coords: readonly Point[], centre: number, a: number, b: number) => {
    const ax = coords[a]!.x - coords[centre]!.x, ay = coords[a]!.y - coords[centre]!.y;
    const bx = coords[b]!.x - coords[centre]!.x, by = coords[b]!.y - coords[centre]!.y;
    return Math.atan2(Math.abs(ax * by - ay * bx), ax * bx + ay * by);
  };
  for (let i = 0; i < adjacency.length; i++) {
    const neighbours = adjacency[i]!;
    // High-coordinate fixed centres retain their established coordination drawing. For the
    // ordinary fixed boundary, every angle touched by a moving ligand must match the inventor
    // within one degree; angles between two fixed neighbours are outside the cleanup scope.
    if (!movable.has(i) && neighbours.length > 4) continue;
    for (let a = 0; a < neighbours.length; a++) {
      for (let b = a + 1; b < neighbours.length; b++) {
        if (!movable.has(i) && !movable.has(neighbours[a]!) && !movable.has(neighbours[b]!)) continue;
        // The marked inventor may preserve an already distorted angle between fixed atoms.
        // Judge the fixed centre against an unconstrained template, never that distortion.
        const tolerance = movable.has(i) ? Math.PI / 36 : Math.PI / 180;
        if (Math.abs(angleAt(points, i, neighbours[a]!, neighbours[b]!) -
          angleAt(movable.has(i) ? generated : ideal(), i, neighbours[a]!, neighbours[b]!)) > tolerance) {
          throw new Error("Clean Up Selection refused: standard bond angles cannot be reached while keeping the unselected atoms fixed. Select the attached group too, then try again.");
        }
      }
    }
  }
  const atoms = molecule.atoms.map((atom, i) => movable.has(i) ? { ...atom, ...points[i] } : atom);
  if (atoms.every((atom, i) => atom.x === molecule.atoms[i]!.x && atom.y === molecule.atoms[i]!.y)) return molecule;
  const layoutBonds = edges.map(([from, to]) => ({ from, to }));
  const { overlappingAtoms } = evaluateLayoutContacts(atoms, layoutBonds, target);
  if (overlappingAtoms.length) {
    const before = evaluateLayoutContacts(molecule.atoms, layoutBonds, target);
    const existingPairs = new Set(before.overlappingAtoms.map(pair => pair.join(",")));
    if (overlappingAtoms.some(pair => !existingPairs.has(pair.join(",")))) {
      throw new Error("Clean Up Selection: the fitted layout would create overlapping atoms.");
    }
  }
  // Rotation uses the stored frame's centre as its SVG pivot. Keep that frame for a rotated
  // partial edit so unchanged native coordinates also keep their exact rendered positions.
  const result = { ...molecule, atoms, ...(molecule.rotation === 0 ? moleculeGeometryFromAtoms(atoms) : {}) };
  result.bonds = reconcileRingDoubleBondSides(molecule, result);
  assertIdentity(result);
  return result;
}

/** Prepare every partial target before applying any patch; callers commit once with one label. */
export function cleanUpMoleculeSelections2d(
  document: ChemDraftDocument, selections: readonly (CleanupMoleculeSelection & { objectId: string })[],
  engines: ConstrainedCleanupEngines, options: { deferPageOverlapCheck?: boolean } = {}
): ChemDraftDocument {
  const movedAtoms = new Map<string, Map<string, { x: number; y: number }>>();
  const patches = selections.flatMap(selection => {
    const molecule = document.pages.flatMap(page => page.objects).find(object => object.id === selection.objectId);
    if (molecule?.type !== "molecule") return [];
    const cleaned = cleanUpMoleculeSelection2d(molecule, selection, engines);
    if (cleaned !== molecule) {
      const offsets = new Map<string, { x: number; y: number }>();
      for (let i = 0; i < molecule.atoms.length; i++) {
        const before = molecule.atoms[i]!, after = cleaned.atoms[i]!;
        if (before.x !== after.x || before.y !== after.y) {
          offsets.set(before.id, { x: after.x - before.x, y: after.y - before.y });
        }
      }
      const transform = molecule.transform;
      const transformed = molecule.rotation !== 0 || (transform !== undefined && (
        transform.scaleX !== 1 || transform.scaleY !== 1 || transform.rotationDegrees !== 0 ||
        (transform.tiltXDegrees ?? 0) !== 0 || (transform.tiltYDegrees ?? 0) !== 0));
      // Released documents associate marks in native coordinates. Moving a marked atom in a
      // transformed frame cannot safely preserve that convention, so refuse before any patch.
      // An unresolved sign belongs to no atom, so its anchor is no reason to refuse or to move it.
      if (transformed && document.pages.some(page => page.objects.some(object =>
        object.type === "electron-mark" && object.atomAssociation !== "unresolved" && object.anchor.kind === "atom" &&
        object.anchor.objectId === molecule.id && object.anchor.atomId !== undefined &&
        offsets.has(object.anchor.atomId)))) {
        throw new Error("Clean Up Selection: can't move atoms with electron marks in a rotated or transformed structure yet. Clean up the whole structure, or remove the transform first.");
      }
      movedAtoms.set(molecule.id, offsets);
    }
    return cleaned === molecule ? [] : [{ op: "updateObject" as const, objectId: molecule.id, changes: cleaned }];
  });
  // Marks render from their own stored frame. Carry every atom-anchored mark by its atom's
  // native offset before the caller reconciles charges/radicals during commit normalization.
  const markPatches = document.pages.flatMap(page => page.objects.flatMap(object => {
    if (object.type !== "electron-mark" || object.atomAssociation === "unresolved" || object.anchor.kind !== "atom" ||
      !object.anchor.objectId || !object.anchor.atomId) return [];
    const offset = movedAtoms.get(object.anchor.objectId)?.get(object.anchor.atomId);
    return offset ? [{ op: "updateObject" as const, objectId: object.id,
      changes: { x: object.x + offset.x, y: object.y + offset.y } }] : [];
  }));
  if (!patches.length) return document;
  const candidate = applyPatches(document, [...patches, ...markPatches], { now: phase4Timestamp });
  if (!options.deferPageOverlapCheck) assertNoNewCleanupMoleculeOverlaps(document, candidate);
  return candidate;
}

/** Compare rendered atom positions once all molecules in the cleanup have been laid out. */
export function assertNoNewCleanupMoleculeOverlaps(
  original: ChemDraftDocument, candidate: ChemDraftDocument, commandLabel = "Clean Up Selection"
): void {
  for (const page of original.pages) {
    const finalPage = candidate.pages.find(other => other.id === page.id);
    if (!finalPage || finalPage === page) continue;
    // Cleanup updates objects in place, so the page position identifies each occurrence.
    const molecules = page.objects.flatMap((molecule, index) => {
      if (molecule.type !== "molecule") return [];
      const next = finalPage.objects[index];
      const cleaned = next?.type === "molecule" && next.id === molecule.id ? next : molecule;
      return [{ molecule, cleaned }];
    });
    if (molecules.length < 2) continue;
    checkOverlapsBetweenMolecules(molecules, commandLabel);
  }
}

function checkOverlapsBetweenMolecules(
  molecules: { molecule: MoleculeObject; cleaned: MoleculeObject }[], commandLabel: string
): void {
  const pageAtoms = molecules.map(({ molecule, cleaned }) => {
    const before = molecule.atoms.map(atom => transformPointForObject(molecule, atom));
    const after = cleaned !== molecule ? cleaned.atoms.map(atom => transformPointForObject(cleaned, atom)) : before;
    return { molecule, before, after };
  });
  for (const entry of pageAtoms) {
    if (entry.after === entry.before) continue;
    const { bondLengthPx } = nativeDrawingStyleFromObjectStyle(entry.molecule.style);
    for (const [i, after] of entry.after.entries()) {
      const before = entry.before[i]!;
      if (after.x === before.x && after.y === before.y) continue;
      for (const other of pageAtoms) {
        if (other === entry) continue;
        const introducedOverlap = other.after.some((otherAfter, j) => {
          const otherBefore = other.before[j]!;
          return atomPairOverlaps(distance(after, otherAfter), bondLengthPx) &&
            !atomPairOverlaps(distance(before, otherBefore), bondLengthPx);
        });
        if (introducedOverlap) throw new Error(`${commandLabel}: the fitted layout would create overlapping atoms.`);
      }
    }
  }
}
