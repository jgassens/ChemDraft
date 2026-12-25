// The native SMILES writer and its bond-order resolution.
// Moved verbatim from apps/desktop/src/documentWorkflow.ts; see this package's README.

import type { MoleculeAtom, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import { atomStatedHydrogenCount, chemicalBonds, rGroupNumberFromLabel } from "@chemdraft/chem-core";
import { atomImplicitHydrogenCount, hydrogenCountElement, nativeAtomOpenValenceCount, nativeBondOrderResolution } from "@chemdraft/layout-engine";
import {
  expandNativeLabelGroups,
  nativeElementFromAtomLabel,
  nativeElementLabelPlaceholders,
  nativeExpandableLabelGroups,
  nativeSingleHeavyElementLabelValence
} from "./atoms";
import { isBondedGenericAtomLabel, isGenericAtomLabel } from "@chemdraft/template-library";
import { nativeAnalysisMolfile } from "./molfileInterop";
import {
  atomPairKey,
  findSingleCycleAtomIds,
  isForestGraph,
  longestNativePath,
  nativeAdjacency,
  nativeBondByAtomPair,
  nativeComponents,
  subtreeSize
} from "./graph";

/**
 * Labels whose native atoms have to become dummy `[*]` atoms in SMILES: everything that is not an
 * element, a spelled one-heavy-atom label ("NH2") or a group whose bonds fill its free valence
 * (those are written out as real atoms). A flagged group ("OMe" on a ring carbon) is listed here.
 */
export function nativeMoleculeUnspellableLabels(molecule: MoleculeObject): string[] {
  const expandable = nativeExpandableLabelGroups(molecule.atoms, molecule.bonds);
  // An element symbol standing for a group (a bonded "Ar", aryl) is a placeholder too.
  const placeholders = nativeElementLabelPlaceholders(molecule.atoms, molecule.bonds);
  return [...new Set(molecule.atoms
    .filter((atom) => placeholders.has(atom.id) || (
      atom.element !== "D" && atom.element !== "T" &&
      nativeElementFromAtomLabel(atom.element) === undefined &&
      nativeSingleHeavyElementLabelValence(atom.element) === undefined &&
      !expandable.has(atom.id)
    ))
    .map((atom) => atom.element))];
}

/** What a label of only spaces is called where labels are named. */
export const BLANK_LABEL_NAME = "(blank label)";

/**
 * The labels of a molecule that the analysis engine is sent as a placeholder for a group it cannot read as atoms ("SO2NH"
 * between two atoms, a typed "Foo", an "NH" the writer cannot spell on an aromatic ring, "NH15"), each once. A formula,
 * mass, m/z, isotope pattern or atom count of such a molecule would leave the group out and still read as the whole
 * molecule, so the analysis gives none (AGENTS.md section 8). Decided by the step that writes the file for the engine
 * (`nativeAnalysisMolfile`): every atom it writes as a placeholder is listed, except a variable group drawn on purpose
 * (R, R1, X, Ar, A, Q, M, Nu, E, LG, PG, ?, *: `isGenericAtomLabel`), which keeps its numbers, with the placeholder shown.
 * A drawing the engine is not sent (an unknown bond order refuses it) lists nothing.
 */
export function nativeUncountedGroupLabels(molecule: MoleculeObject): string[] {
  return [...new Set(unreadPlaceholders(molecule).map(({ label }) => label.trim() === "" ? BLANK_LABEL_NAME : label))];
}

/**
 * The atoms behind `nativeUncountedGroupLabels`, by index in the file written for the engine (every drawn atom keeps its
 * index; the atoms a group label expands to follow them), in ascending order. The engine reads from them which of the
 * drawing's components hold an unread group, so that a component with only a variable group on purpose keeps its formula.
 */
export function nativeUncountedGroupAtomIndices(molecule: MoleculeObject): number[] {
  const unread = unreadPlaceholders(molecule);
  if (unread.length === 0) return [];
  const ids = new Set(unread.map(({ atomId }) => atomId));
  return nativeAnalysisMolfile(molecule).expanded.atoms.flatMap((atom, index) => ids.has(atom.id) ? [index] : []);
}

/** The atoms the writer for the engine writes as a placeholder and that are not a variable group drawn on purpose. */
function unreadPlaceholders(molecule: MoleculeObject): { atomId: string; label: string }[] {
  if (molecule.atoms.length === 0) return [];
  try {
    return nativeAnalysisMolfile(molecule).placeholders
      // A drawn prime (R′, R″) is the same label as R' and R''.
      .filter(({ label }) => !isGenericAtomLabel(label.replace(/\u2032/g, "'").replace(/\u2033/g, "''")) && !isBondedGenericAtomLabel(label));
  } catch {
    return [];
  }
}

/**
 * Bond orders a SMILES string can carry are single, double and triple. Two drawn orders cannot be
 * written as they are: `aromatic` (a molfile type-4 bond) and `unknown`. Aromatic bonds are
 * kekulized by `nativeBondOrderResolution` — the same resolution the formula, the drawn label and the
 * valence check count on — so every writer and the bracket-atom hydrogen count below see ordinary
 * orders; an aromatic bond outside a ring, or a ring system with no such pattern, is written
 * single and reported. `unknown` is refused with an error naming the bonds: neither a single
 * bond nor "~" preserves the intended order (OpenChemLib reads "~" as an any-bond with no
 * hydrogens). Aromatic warnings go to `warningsOut` when the caller can surface them.
 */
export function nativeSmilesWritableBonds(
  atoms: readonly MoleculeAtom[],
  bonds: readonly MoleculeBond[],
  warningsOut?: string[]
): MoleculeBond[] {
  const { bonds: kekulized, warnings } = nativeSmilesBondOrderResolution(atoms, bonds);
  warningsOut?.push(...warnings.unknown, ...warnings.aromatic);
  return kekulized;
}

/**
 * Unknown-order bonds are refused on every route, including callers using the engine's molfile
 * route (V2000 cannot preserve them either). Aromatic warnings apply only to the native writer;
 * RDKit reads the molfile's type-4 bonds and resolves them itself. The `unknown` warning group
 * stays empty, preserving the return shape for existing callers.
 */
export function nativeSmilesBondOrderResolution(
  atoms: readonly MoleculeAtom[],
  bonds: readonly MoleculeBond[]
): { bonds: MoleculeBond[]; warnings: { unknown: string[]; aromatic: string[] } } {
  const warnings = { unknown: [] as string[], aromatic: [] as string[] };
  const resolution = nativeBondOrderResolution(atoms, bonds);
  // Aromatic resolution preserves non-aromatic input orders, including imported unknown bonds.
  const refused = unknownSmilesBondOrderRefusal(resolution.bonds);
  if (refused) throw new Error(refused);
  if (resolution.nonRingAromaticBondCount > 0) {
    const count = resolution.nonRingAromaticBondCount;
    warnings.aromatic.push(
      `${count} aromatic bond${count === 1 ? "" : "s"} outside any aromatic ring written to SMILES as single.`
    );
  }
  if (resolution.unresolvedAromaticBondCount > 0) {
    const count = resolution.unresolvedAromaticBondCount;
    warnings.aromatic.push(
      `${count} aromatic bond${count === 1 ? "" : "s"} could not be resolved into alternating single and double bonds; written to SMILES as single.`
    );
  }
  // Worded by the resolver's own split: a unique placement was inferred (the source stated no H,
  // but only one closed-shell reading fits); only a tie, a declined five-ring N–H or a bounded
  // search fallback is a guess.
  const guessed = [...resolution.guessedHydrogenAtomIds].sort();
  const inferred = [...resolution.inferredHydrogenAtomIds]
    .filter((id) => !resolution.guessedHydrogenAtomIds.has(id))
    .sort();
  if (inferred.length > 0) {
    warnings.aromatic.push(
      `${hydrogenCountsAt(inferred)} inferred (not stated in the source; the only closed-shell reading) and written to SMILES.`
    );
  }
  if (guessed.length > 0) {
    warnings.aromatic.push(
      `${hydrogenCountsAt(guessed)} guessed using a closed-shell reading and written to SMILES.`
    );
  }
  return {
    bonds: [...resolution.bonds],
    warnings
  };
}

function hydrogenCountsAt(ids: readonly string[]): string {
  return ids.length === 1
    ? `Hydrogen count at aromatic atom ${ids[0]} was`
    : `Hydrogen counts at aromatic atoms ${ids.join(", ")} were`;
}

function unknownSmilesBondOrderRefusal(bonds: readonly MoleculeBond[]): string | undefined {
  const unknownBondIds = bonds.filter((bond) => bond.order === "unknown").map((bond) => bond.id);
  if (unknownBondIds.length === 0) return undefined;
  return `Cannot write SMILES: bond${unknownBondIds.length === 1 ? "" : "s"} ${unknownBondIds.join(", ")} ${unknownBondIds.length === 1 ? "has" : "have"} an unknown bond order.`;
}

/**
 * Refresh-time variant: an unknown order makes stored SMILES unavailable without blocking edits.
 * Callers must clear stale SMILES on refusal; export keeps using the throwing writer below.
 */
export function tryNativeSingleBondGraphSmiles(
  atoms: readonly MoleculeAtom[],
  bonds: readonly MoleculeBond[],
  warningsOut?: string[]
): { smiles: string } | { refused: string } {
  const refused = unknownSmilesBondOrderRefusal(bonds);
  return refused ? { refused } : { smiles: nativeSingleBondGraphSmiles(atoms, bonds, warningsOut) };
}

/**
 * SMILES for a native graph. A group label whose bonds fill its free valence ("OMe", "NMe2") is
 * written as the atoms it stands for, so the string says what the drawing means; any other label
 * that is not one atom is a warned dummy `[*]` (see `nativeAtomSmiles`).
 */
export function nativeSingleBondGraphSmiles(
  drawnAtoms: readonly MoleculeAtom[],
  drawnBonds: readonly MoleculeBond[],
  warningsOut?: string[],
  atomOrderOut?: string[]
): string {
  const markedIds = atomOrderOut === undefined ? undefined : [] as string[];
  const smiles = nativeGraphSmiles(drawnAtoms, drawnBonds, warningsOut, markedIds);
  // Temporary markers follow the exact same graph traversal as the atom tokens. Strip them
  // before returning SMILES; this records output order without adding atom maps to the export.
  return atomOrderOut === undefined ? smiles : smiles.replace(/\u0000(\d+)\u0000/g, (_marker, index: string) => {
    atomOrderOut.push(markedIds![Number(index)]!);
    return "";
  });
}

function nativeGraphSmiles(
  drawnAtoms: readonly MoleculeAtom[],
  drawnBonds: readonly MoleculeBond[],
  warningsOut: string[] | undefined,
  markedIds: string[] | undefined
): string {
  if (drawnAtoms.length === 0) {
    return "";
  }
  // A hydrogen bond is no chemical bond: written in, it would join two molecules with a single bond.
  const { atoms, bonds: inputBonds } = expandNativeLabelGroups(drawnAtoms, chemicalBonds(drawnBonds));
  const bonds = nativeSmilesWritableBonds(atoms, inputBonds, warningsOut);
  const smilesByAtomId = nativeAtomSmilesById(atoms, bonds, inputBonds);
  if (markedIds) {
    for (const [id, token] of smilesByAtomId) {
      smilesByAtomId.set(id, `\u0000${markedIds.length}\u0000${token}`);
      markedIds.push(id);
    }
  }
  const adjacency = nativeAdjacency(atoms, bonds);
  const bondByAtomPair = nativeBondByAtomPair(bonds);
  const components = nativeComponents(atoms, adjacency);
  const singleCycleSmiles = renderSingleCycleWithBranchesSmiles(atoms, bonds, components, adjacency, smilesByAtomId, bondByAtomPair);
  if (singleCycleSmiles) {
    return singleCycleSmiles;
  }
  if (!isForestGraph(atoms, bonds, components)) {
    // Any graph the single-cycle renderer can't linearize — fused/bridged/spiro polycyclics
    // (naphthalene, decalin, steroids, …) or multiple components where at least one has a
    // ring — goes through the general DFS spanning-tree writer. The former fallback here
    // concatenated bare atom symbols, which SMILES reads as a bonded chain, silently turning
    // every multi-ring molecule into an acyclic one (10-carbon naphthalene → "CCCCCCCCCC").
    return nativeGeneralGraphSmiles(components, adjacency, smilesByAtomId, bondByAtomPair);
  }

  return components.map((componentIds) => {
    if (componentIds.length === 1) {
      return smilesByAtomId.get(componentIds[0]) ?? "C";
    }

    const componentAtoms = atoms.filter((atom) => componentIds.includes(atom.id));
    const mainPath = longestNativePath(componentAtoms, adjacency);
    return renderNativePath(mainPath, adjacency, smilesByAtomId, bondByAtomPair);
  }).join(".");
}

/**
 * General SMILES writer for arbitrary connected graphs. It builds a depth-first spanning tree
 * and turns each non-tree ("back") edge into a ring-closure digit, so it linearizes any ring
 * system — fused, bridged, or spiro — that the single-cycle renderer above cannot. Bond orders
 * come from `bondOrderSymbol` and atom tokens from the precomputed `smilesByAtomId` map (see
 * `nativeAtomSmilesById`); it is a pure graph→string function with no OpenChemLib dependency,
 * keeping OCL worker-only.
 */
function nativeGeneralGraphSmiles(
  components: readonly (readonly string[])[],
  adjacency: ReadonlyMap<string, readonly string[]>,
  smilesByAtomId: ReadonlyMap<string, string>,
  bondByAtomPair: ReadonlyMap<string, MoleculeBond>
): string {
  return components
    .map((componentIds) => renderConnectedGraphSmiles(componentIds, adjacency, smilesByAtomId, bondByAtomPair))
    .join(".");
}

function renderConnectedGraphSmiles(
  componentIds: readonly string[],
  adjacency: ReadonlyMap<string, readonly string[]>,
  smilesByAtomId: ReadonlyMap<string, string>,
  bondByAtomPair: ReadonlyMap<string, MoleculeBond>
): string {
  if (componentIds.length <= 1) {
    return smilesByAtomId.get(componentIds[0]) ?? "C";
  }

  const rootAtomId = [...componentIds].sort()[0];

  // Phase 1 — carve a spanning tree out of the component. Every undirected edge (keyed by
  // atomPairKey) is classified exactly once: an edge into an unvisited atom is a tree edge,
  // an edge into an already-visited atom is a back edge and becomes a ring closure.
  const visited = new Set<string>();
  const classifiedEdges = new Set<string>();
  const ringClosureEdgeKeys = new Set<string>();
  const treeChildren = new Map<string, string[]>();

  const buildSpanningTree = (atomId: string): void => {
    visited.add(atomId);
    const children: string[] = [];
    (adjacency.get(atomId) ?? []).forEach((neighborId) => {
      const edgeKey = atomPairKey(atomId, neighborId);
      if (classifiedEdges.has(edgeKey)) {
        return;
      }
      classifiedEdges.add(edgeKey);
      if (visited.has(neighborId)) {
        ringClosureEdgeKeys.add(edgeKey);
      } else {
        children.push(neighborId);
        buildSpanningTree(neighborId);
      }
    });
    treeChildren.set(atomId, children);
  };
  buildSpanningTree(rootAtomId);

  // Phase 2 — emit in the same pre-order the tree was built. A ring-closure digit is allocated
  // the first time an atom touches a closure edge (the opening end, always emitted before its
  // partner) and released when the partner closes it, so digits stay small and get reused.
  const openRingDigits = new Map<string, number>();
  const freedRingDigits: number[] = [];
  let nextRingDigit = 1;

  const acquireRingDigit = (): number => {
    if (freedRingDigits.length > 0) {
      freedRingDigits.sort((left, right) => left - right);
      return freedRingDigits.shift() as number;
    }
    const digit = nextRingDigit;
    nextRingDigit += 1;
    return digit;
  };

  const emitAtom = (atomId: string): string => {
    const ringClosures = (adjacency.get(atomId) ?? [])
      .map((neighborId) => atomPairKey(atomId, neighborId))
      .filter((edgeKey) => ringClosureEdgeKeys.has(edgeKey))
      .map((edgeKey) => {
        const openDigit = openRingDigits.get(edgeKey);
        if (openDigit !== undefined) {
          openRingDigits.delete(edgeKey);
          freedRingDigits.push(openDigit);
          return ringClosureDigitToken(openDigit);
        }
        const digit = acquireRingDigit();
        openRingDigits.set(edgeKey, digit);
        // The ring bond order is written once, at the opening end (SMILES allows it at either).
        return `${bondOrderSymbol(bondByAtomPair.get(edgeKey)?.order)}${ringClosureDigitToken(digit)}`;
      })
      .join("");

    const renderedChildren = (treeChildren.get(atomId) ?? []).map((childId) =>
      `${bondOrderSymbol(bondByAtomPair.get(atomPairKey(atomId, childId))?.order)}${emitAtom(childId)}`
    );
    const branches = renderedChildren.slice(0, -1).map((child) => `(${child})`).join("");
    const continuation = renderedChildren.length > 0 ? renderedChildren[renderedChildren.length - 1] : "";

    return `${smilesByAtomId.get(atomId) ?? "C"}${ringClosures}${branches}${continuation}`;
  };

  return emitAtom(rootAtomId);
}

function ringClosureDigitToken(digit: number): string {
  return digit < 10 ? String(digit) : `%${String(digit).padStart(2, "0")}`;
}

function renderSingleCycleWithBranchesSmiles(
  atoms: readonly MoleculeAtom[],
  bonds: readonly MoleculeBond[],
  components: readonly (readonly string[])[],
  adjacency: ReadonlyMap<string, readonly string[]>,
  smilesByAtomId: ReadonlyMap<string, string>,
  bondByAtomPair: ReadonlyMap<string, MoleculeBond>
): string | undefined {
  if (components.length !== 1 || atoms.length < 3 || bonds.length !== atoms.length) {
    return undefined;
  }

  const cycleAtomIds = findSingleCycleAtomIds(atoms, adjacency);
  if (!cycleAtomIds || cycleAtomIds.length < 3) {
    return undefined;
  }

  const cycleAtomIdSet = new Set(cycleAtomIds);
  const cycleAdjacency = new Map(cycleAtomIds.map((atomId) => [
    atomId,
    (adjacency.get(atomId) ?? []).filter((neighborId) => cycleAtomIdSet.has(neighborId)).sort()
  ]));
  if ([...cycleAdjacency.values()].some((neighbors) => neighbors.length !== 2)) {
    return undefined;
  }

  const startAtomId = [...cycleAtomIds].sort()[0];
  const firstNeighborId = cycleAdjacency.get(startAtomId)?.[0];
  if (!firstNeighborId) {
    return undefined;
  }

  const cyclePath = [startAtomId];
  let previousAtomId = startAtomId;
  let currentAtomId = firstNeighborId;
  while (currentAtomId !== startAtomId) {
    cyclePath.push(currentAtomId);
    const nextAtomId = (cycleAdjacency.get(currentAtomId) ?? []).find((neighborId) => neighborId !== previousAtomId);
    if (!nextAtomId || cyclePath.length > cycleAtomIds.length) {
      return undefined;
    }

    previousAtomId = currentAtomId;
    currentAtomId = nextAtomId;
  }

  if (cyclePath.length !== cycleAtomIds.length) {
    return undefined;
  }

  return cyclePath.map((atomId, index) => {
    const symbol = smilesByAtomId.get(atomId) ?? "C";
    const previousAtomId = cyclePath[index - 1];
    const bondPrefix = previousAtomId ? bondOrderSymbol(bondByAtomPair.get(atomPairKey(previousAtomId, atomId))?.order) : "";
    // The closure bond (last atom back to the first) is not a chain bond, so its order has to
    // ride on the ring digit. SMILES lets it sit at either end; write it once, at the opening
    // end, as the general DFS writer does. A bare "1" silently downgraded a double closure to
    // single, turning drawn benzene into cyclohexa-1,3-diene ("C1C=CC=CC1").
    const ringClosure = index === 0
      ? `${bondOrderSymbol(bondByAtomPair.get(atomPairKey(atomId, cyclePath[cyclePath.length - 1]))?.order)}1`
      : index === cyclePath.length - 1 ? "1" : "";
    const cycleNeighbors = new Set(cycleAdjacency.get(atomId) ?? []);
    const branches = (adjacency.get(atomId) ?? [])
      .filter((neighborId) => !cycleNeighbors.has(neighborId))
      .sort((left, right) =>
        subtreeSize(right, atomId, adjacency) - subtreeSize(left, atomId, adjacency) || left.localeCompare(right)
      )
      .map((branchId) => `(${renderNativeBranch(branchId, atomId, adjacency, smilesByAtomId, bondByAtomPair)})`)
      .join("");
    return `${bondPrefix}${symbol}${ringClosure}${branches}`;
  }).join("");
}

function renderNativePath(
  path: readonly string[],
  adjacency: ReadonlyMap<string, readonly string[]>,
  smilesByAtomId: ReadonlyMap<string, string>,
  bondByAtomPair: ReadonlyMap<string, MoleculeBond>
): string {
  return path.map((atomId, index) => {
    const previousAtomId = path[index - 1];
    const nextAtomId = path[index + 1];
    const bondPrefix = previousAtomId ? bondOrderSymbol(bondByAtomPair.get(atomPairKey(previousAtomId, atomId))?.order) : "";
    const branches = (adjacency.get(atomId) ?? [])
      .filter((neighborId) => neighborId !== previousAtomId && neighborId !== nextAtomId)
      .sort((left, right) =>
        subtreeSize(right, atomId, adjacency) - subtreeSize(left, atomId, adjacency) || left.localeCompare(right)
      );
    return `${bondPrefix}${smilesByAtomId.get(atomId) ?? "C"}${branches.map((branchId) =>
      `(${renderNativeBranch(branchId, atomId, adjacency, smilesByAtomId, bondByAtomPair)})`
    ).join("")}`;
  }).join("");
}

function renderNativeBranch(
  atomId: string,
  parentAtomId: string,
  adjacency: ReadonlyMap<string, readonly string[]>,
  smilesByAtomId: ReadonlyMap<string, string>,
  bondByAtomPair: ReadonlyMap<string, MoleculeBond>
): string {
  const bondPrefix = bondOrderSymbol(bondByAtomPair.get(atomPairKey(parentAtomId, atomId))?.order);
  const branches = (adjacency.get(atomId) ?? [])
    .filter((neighborId) => neighborId !== parentAtomId)
    .sort((left, right) =>
      subtreeSize(right, atomId, adjacency) - subtreeSize(left, atomId, adjacency) || left.localeCompare(right)
    );
  return `${bondPrefix}${smilesByAtomId.get(atomId) ?? "C"}${branches.map((branchId) =>
    `(${renderNativeBranch(branchId, atomId, adjacency, smilesByAtomId, bondByAtomPair)})`
  ).join("")}`;
}

/**
 * Only single, double and triple ever reach the writers: `nativeSmilesWritableBonds` kekulizes
 * aromatic bonds, warns about unresolved aromatic orders and refuses unknown orders, so the two
 * orders this function cannot spell never arrive here silently.
 */
function bondOrderSymbol(order: MoleculeBond["order"] | undefined): string {
  if (order === "double") {
    return "=";
  }
  if (order === "triple") {
    return "#";
  }

  return "";
}

/**
 * The SMILES "organic subset" — the only elements that may appear UNBRACKETED. Anything else
 * (Zn, Li, Si, …) written bare is either invalid SMILES or, worse, valid-but-wrong: a literal
 * typed "C" emitted bare reparses as methane, a typed "N" as ammonia.
 */
const smilesOrganicSubset = new Set(["B", "C", "N", "O", "P", "S", "F", "Cl", "Br", "I"]);

/**
 * One atom's SMILES token. Neutral organic-subset drawn atoms stay bare (ethanol stays "CCO");
 * everything that bare emission would misrepresent is bracketed:
 * - charged atoms: `[NH3+]`, `[Zn+2]` (brackets already carry the charge; parsers add no implicit H);
 * - literal (text-typed) atoms: `[C]`, `[N]` — a bracket atom gets NO implicit hydrogens, which is
 *   exactly the literal contract: the label means what it says (verified against OpenChemLib:
 *   `[C]` reparses to C, bare `C` to CH4);
 * - hydrogen: `[H]`;
 * - non-subset elements: `[Zn]`, `[Li]`, `[SiH2]` — bracketed, with the skeletal implicit
 *   hydrogens SPELLED (bracket atoms get none from the parser), so a drawn silane carbon analog
 *   keeps its hydrogens. The count is the same derivation the formula and the drawn label use.
 *
 * `implicitHydrogens` matters for every non-literal element atom written in brackets;
 * `nativeAtomSmilesById` computes it.
 */
/**
 * A bracket atom's charge in SMILES order — sign then magnitude (`[Zn+2]`). The DISPLAY
 * convention is the reverse ("2+", `atomChargeLabelSuffix`); writing that into SMILES makes
 * the string invalid, and the mistake only became reachable when charge marks learned to
 * stack past ±1.
 */
function smilesChargeSuffix(charge: number): string {
  if (charge === 0) {
    return "";
  }
  const sign = charge > 0 ? "+" : "-";
  const magnitude = Math.abs(charge);
  return magnitude === 1 ? sign : `${sign}${magnitude}`;
}

function nativeAtomSmiles(atom: MoleculeAtom | undefined, implicitHydrogens = 0, statedHydrogens?: number): string {
  if (!atom) {
    return "C";
  }

  const rgroup = rGroupNumberFromLabel(atom.element);
  if (rgroup !== undefined) return `[*${smilesChargeSuffix(atom.formalCharge)}:${rgroup}]`;

  if (atom.element === "D" || atom.element === "T") {
    const count = statedHydrogens ?? implicitHydrogens;
    const hydrogens = count > 0 ? `H${count === 1 ? "" : count}` : "";
    return `[${atom.element === "D" ? 2 : 3}H${hydrogens}${smilesChargeSuffix(atom.formalCharge)}]`;
  }

  const element = nativeElementFromAtomLabel(atom.element);
  if (!element) {
    // Condensed labels store the whole group in the atom's element string ("CH3", "CO2H", "Ph").
    // A single SMILES atom can spell only labels that reduce to ONE heavy element plus its
    // hydrogens ("CH3" → "[CH3]", "NH2" → "[NH2]") — exactly what the label says. Anything else
    // (multi-heavy "CO2H", abbreviations like "Ph") has no single-atom spelling: emit a dummy
    // atom so the SMILES stays parseable, and let the Copy As path warn that the label exported
    // as [*] rather than silently writing "CH3" (which a SMILES parser reads as C + garbage).
    const spelled = nativeSingleHeavyElementLabelValence(atom.element);
    if (!spelled) {
      return `[*${smilesChargeSuffix(atom.formalCharge)}]`;
    }
    const hydrogens = spelled.hydrogens > 0 ? `H${spelled.hydrogens === 1 ? "" : spelled.hydrogens}` : "";
    return `[${spelled.element}${hydrogens}${smilesChargeSuffix(atom.formalCharge)}]`;
  }

  // A count the atom states for itself is written as stated, in brackets, as the spelled label that
  // names it is ("OH" → [OH]); zero is a bracket atom with no H, as a typed literal O ([O]).
  if (statedHydrogens !== undefined || atom.isotope !== undefined || atom.formalCharge !== 0 || (atom.markRadicals ?? 0) > 0) {
    const count = statedHydrogens ?? implicitHydrogens;
    const hydrogens = count > 0 ? `H${count === 1 ? "" : count}` : "";
    return `[${atom.isotope ?? ""}${element}${hydrogens}${smilesChargeSuffix(atom.formalCharge)}]`;
  }

  if (element === "H") {
    // A hydrogen atom spells the hydrogens its label draws: none, so a lone H is [H] (a radical,
    // as RDKit reads the molfile's zero-valence lone H) and a bonded one [H].
    const hydrogens = implicitHydrogens > 0 ? `H${implicitHydrogens === 1 ? "" : implicitHydrogens}` : "";
    return `[H${hydrogens}]`;
  }

  if (atom.labelLiteral === true) {
    return `[${element}]`;
  }

  if (!smilesOrganicSubset.has(element)) {
    const hydrogens = implicitHydrogens > 0 ? `H${implicitHydrogens === 1 ? "" : implicitHydrogens}` : "";
    return `[${element}${hydrogens}]`;
  }

  return element;
}

/**
 * Per-atom SMILES tokens for the graph writers above, precomputed in one pass: the bracketed
 * charged/non-subset form must spell the atom's implicit hydrogens, and that count depends on the
 * whole bond set (`nativeBondOrderResolution`), not on the atom alone. `sourceBonds` are the bonds as
 * drawn, before aromatic bonds were kekulized: whether an atom states its own hydrogen count
 * (`atomStatedHydrogenCount`) depends on whether it has an aromatic bond.
 */
function nativeAtomSmilesById(
  atoms: readonly MoleculeAtom[],
  bonds: readonly MoleculeBond[],
  sourceBonds: readonly MoleculeBond[] = bonds
): Map<string, string> {
  const resolution = nativeBondOrderResolution(atoms, bonds);
  const placeholders = nativeElementLabelPlaceholders(atoms, bonds);
  // A stated count is written only where it says something the bare atom does not: one that agrees
  // with the derived count writes exactly as the same atom without it.
  let sourceResolution: ReturnType<typeof nativeBondOrderResolution> | undefined;
  const writtenStatedCount = (atom: MoleculeAtom): number | undefined => {
    const stated = atomStatedHydrogenCount(atom, sourceBonds);
    if (stated === undefined) return undefined;
    sourceResolution ??= nativeBondOrderResolution(atoms, sourceBonds);
    return stated === atomImplicitHydrogenCount(atom, sourceBonds, atoms, sourceResolution) ? undefined : stated;
  };
  return new Map(atoms.map((atom) => {
    if (placeholders.has(atom.id)) {
      // A bonded "Ar" is aryl, not argon: the warned dummy atom any unspellable label gets.
      return [atom.id, `[*${smilesChargeSuffix(atom.formalCharge)}]`] as const;
    }
    // The element the count is derived from: H for a D or T atom (`hydrogenCountElement`). An H, D
    // or T atom spells the hydrogens its label draws, which is none (a lone one is a radical, [H],
    // [2H], as RDKit reads it from the molfile; a bonded one is spent).
    const element = hydrogenCountElement(atom);
    const needsSpelledHydrogens = element !== undefined &&
      atom.labelLiteral !== true &&
      (element === "H" || atom.isotope !== undefined || atom.formalCharge !== 0 ||
        (atom.markRadicals ?? 0) > 0 || !smilesOrganicSubset.has(element));
    // This count is the valence arithmetic alone, without the hydrogen a dative bond to a metal takes
    // (`dativeDeprotonationCount`). A plain N or S there is organic-subset and written bare, and the
    // dative bond is written as a single bond, so a parser gives it no hydrogen. A donor that needs
    // brackets (Se, or an isotope-labelled N or S) keeps the hydrogen here that the label and the
    // formula leave out: known, and not decided here.
    // A hydrogen atom spells the hydrogens its label draws (layout-engine's `atomImplicitHydrogenCount`),
    // which is none: its valence is not left for hydrogens, a lone one being a radical.
    const implicitHydrogens = !needsSpelledHydrogens
      ? 0
      : element === "H"
        ? atomImplicitHydrogenCount(atom, sourceBonds, atoms, sourceResolution ??= nativeBondOrderResolution(atoms, sourceBonds)) ?? 0
        : nativeAtomOpenValenceCount(
          atom,
          resolution,
          element,
          resolution.bondOrderUsage.get(atom.id) ?? 0,
          atom.formalCharge,
          atom.markRadicals ?? 0
        );
    return [atom.id, nativeAtomSmiles(atom, implicitHydrogens, writtenStatedCount(atom))] as const;
  }));
}
