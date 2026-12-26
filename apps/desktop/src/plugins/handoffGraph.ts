import { chemicalBonds, atomicNumberForElementSymbol, isDativeBond, moleculeToMolfileV2000, rGroupNumberFromLabel, type ChemDraftDocument,
  type DocumentPage, type MoleculeObject } from "@chemdraft/chem-core";
import { parseMolfileGraph } from "@chemdraft/clipboard-adapter";
import { expandNativeMoleculeLabelGroups, moleculeBeforeTilt, nativeSingleHeavyElementLabelValence } from "@chemdraft/document-workflow-core";
import { inverseTransformPointForObject, nativeBondOrderResolution, nativeEnhancedStereoAtomIndicators, planNativeNewBondForAtom,
  transformPointForObject } from "@chemdraft/layout-engine";
import type { PluginHandoffGraphRequest, PluginHandoffGraphResult, PluginSuggestConnectionPointsRequest,
  PluginSuggestConnectionPointsResult } from "@chemdraft/plugin-api";
import type { HandoffGraphWork } from "../chemistry3d/handoffAudit";
import { runHandoffGraphInConformerWorker } from "../chemistry3d/client";
import { atomMapNumbers } from "./requestWrites/storedStereo";

function selectedMolecule(document: ChemDraftDocument, objectId: string): { molecule: MoleculeObject; page: DocumentPage } {
  if (!document.selection.objectIds.includes(objectId)) throw new Error(`Molecule "${objectId}" is not selected.`);
  const locations = document.pages.flatMap(page => {
    if (document.selection.pageId && document.selection.pageId !== page.id) return [];
    const object = page.objects.find(object => object.id === objectId);
    return object ? [{ object, page }] : [];
  });
  const [location] = locations;
  if (locations.length !== 1 || location?.object.type !== "molecule") {
    throw new Error(`Select one molecule with ID "${objectId}" on its page to read its drawn graph.`);
  }
  return { molecule: location.object, page: location.page };
}

export function reactionMembership(page: DocumentPage, objectId: string): PluginHandoffGraphResult["reactionMembership"] {
  const attributes = ["ReactionStepAtomMap", "ReactionStepAtomMapManual", "ReactionStepAtomMapAuto"] as const;
  return page.objects.flatMap(object => {
    if (object.type !== "reaction") return [];
    const roles = object.components.filter(component => component.objectId === objectId);
    if (!roles.length) return [];
    const source = object.compatibility?.unknown.cdxmlStepAttributes;
    const raw = source && typeof source === "object" ? source as Record<string, unknown> : {};
    const atomMaps = attributes.flatMap(attribute => {
      const value = raw[attribute];
      return typeof value === "string" && value.trim() ? [{ attribute, value }] : [];
    });
    return roles.map(({ role }) => ({ reactionId: object.id, role, mappingState: object.mappingState, atomMaps }));
  });
}

function retainedAtomMaps(molecule: MoleculeObject): PluginHandoffGraphResult["sourceAtomMaps"] {
  if (!molecule.structureFormat.startsWith("molfile-") || !molecule.structure.trim()) return [];
  const source = molecule.structure;
  // Read the source only for metadata the native atom schema does not carry.
  // A CTAB query cannot be reduced to a single finite graph for the handoff.
  if (/^M  ALS\b/m.test(source) || /^M  V30\s+\d+\s+(?:NOT\s+)?\[/m.test(source)) {
    throw new Error(`Molecule "${molecule.id}" contains a retained atom list or query group.`);
  }
  const graph = parseMolfileGraph(source);
  return atomMapNumbers(source, graph).flatMap((map, i) => Number.isSafeInteger(map) && map > 0 ? [{ atom: i + 1, map }] : []);
}

const ATOM_STEREO_RECORDS = ["cdxmlAtomStereochemistryByAtomId", "atomStereochemistryByAtomId", "stereochemistryByAtomId"] as const;

/** A CIP assignment read from a stored record: "R"/"S", or the record object's `assignment`. "U"/"N" assert nothing. */
function recordedAssignment(value: unknown): "R" | "S" | "none" | undefined {
  const raw = typeof value === "string" ? value : value && typeof value === "object" && "assignment" in value
    ? (value as { assignment: unknown }).assignment : undefined;
  if (typeof raw !== "string") return undefined;
  const label = raw.trim().replace(/^\((.*)\)$/, "$1").toUpperCase();
  return label === "R" || label === "S" ? label : label === "U" || label === "N" || label === "" ? "none" : undefined;
}

/** Retained CDXML abbreviation source nodes are replaced by template expansion, so a stereo attribute in them is lost. */
function retainedAbbreviationStereo(nodes: unknown): string | undefined {
  if (!Array.isArray(nodes)) return undefined;
  const pending: unknown[] = [...nodes];
  while (pending.length) {
    const record = pending.pop();
    if (!record || typeof record !== "object") continue;
    for (const [key, value] of Object.entries(record)) {
      if (typeof value === "string") {
        const text = value.trim().toUpperCase();
        if ((key === "AS" && /^[RS]$/.test(text)) || (key === "BS" && /^[EZ]$/.test(text)) ||
            (key === "EnhancedStereoType" && !["", "UNSPECIFIED", "NONE", "ABSOLUTE"].includes(text))) {
          return `${key}="${value}"`;
        }
      } else if (value && typeof value === "object") pending.push(value);
    }
  }
  return undefined;
}

/** Enhanced stereo groups other than ABS. The graph's cw/ccw parities state the drawn configuration
 * as absolute, so an OR/AND (REL/RAC) group, which says the drawing is one of a set, cannot be carried. */
function enhancedStereoGroups(molecule: MoleculeObject): string[] {
  const groups = nativeEnhancedStereoAtomIndicators(molecule).filter(({ label }) => label !== "ABS")
    .map(({ atomId, label }) => `${label} at atom "${atomId}"`);
  const { structure, structureFormat } = molecule;
  if (structureFormat === "molfile-v3000") {
    groups.push(...[...structure.matchAll(/^M {2}V30\s+MDLV30\/(STE(?:REL|RAC)\d*)/gm)].map(([, group]) => `retained V3000 collection ${group}`));
  } else if (structureFormat === "smiles") {
    const extension = structure.split("|", 3)[1];
    groups.push(...[...(extension ?? "").matchAll(/(?:^|,)([&o]\d+):\d/g)].map(([, group]) => `retained CXSMILES group ${group}`));
  }
  return groups;
}

/**
 * Read the stereo the SOURCE asserts before the native writer serializes the drawing (AGENTS.md §7):
 * that writer derives stereo from wedges and coordinates only, so a recorded R/S, an enhanced stereo
 * group, or an allene axis is gone from its molfile and cannot be checked against it afterwards.
 * Refuses what the handoff graph has no field for; returns the tetrahedral R/S assertions the RDKit
 * audit must find unchanged in the written graph.
 */
function sourceStereoAssertions(molecule: MoleculeObject, atomIndex: ReadonlyMap<string, number>,
  fail: (reason: string) => Error): NonNullable<HandoffGraphWork["assertedStereocenters"]> {
  const groups = enhancedStereoGroups(molecule);
  if (groups.length) {
    throw fail(`its enhanced stereo groups (${groups.join(", ")}) cannot be represented in the handoff graph, which carries only absolute atom and bond stereo.`);
  }
  const retained = retainedAbbreviationStereo(molecule.compatibility?.unknown.cdxmlAbbreviations);
  if (retained) throw fail(`a retained CDXML abbreviation source carries the stereo attribute ${retained}, which label expansion cannot keep.`);
  const assertions = new Map<string, "R" | "S">();
  const assert = (atomId: string, assignment: "R" | "S", source: string) => {
    const previous = assertions.get(atomId);
    if (previous && previous !== assignment) throw fail(`atom "${atomId}" has conflicting stored stereo assignments ${previous} and ${assignment} (${source}).`);
    assertions.set(atomId, assignment);
  };
  const drawnAtomIds = new Set(molecule.atoms.map(({ id }) => id));
  for (const key of ATOM_STEREO_RECORDS) {
    const record = molecule.compatibility?.unknown[key];
    if (!record || typeof record !== "object") continue;
    for (const [atomId, value] of Object.entries(record)) {
      const assignment = recordedAssignment(value);
      if (assignment === undefined) throw fail(`atom "${atomId}" has a stored stereo record (${key}) the handoff cannot read.`);
      if (assignment !== "none" && drawnAtomIds.has(atomId)) assert(atomId, assignment, key);
    }
  }
  // CDXML import also lists each AS assignment as "<atomId>:<R|S>"; analysis labels ("atom 3 (R)") are derived, not asserted.
  for (const entry of molecule.chemistry?.stereochemistry ?? []) {
    const match = /^(.+):([RS])$/i.exec(entry.trim());
    if (match && drawnAtomIds.has(match[1]!)) assert(match[1]!, match[2]!.toUpperCase() as "R" | "S", "stored stereochemistry");
  }
  const doubleBonds = new Map<string, number>();
  for (const bond of molecule.bonds) {
    if (bond.order !== "double") continue;
    for (const id of [bond.fromAtomId, bond.toAtomId]) doubleBonds.set(id, (doubleBonds.get(id) ?? 0) + 1);
  }
  return [...assertions].map(([atomId, assignment]) => {
    if ((doubleBonds.get(atomId) ?? 0) >= 2) {
      throw fail(`atom "${atomId}" carries a stored ${assignment} assignment on an allene axis (cumulated double bonds). The handoff graph has no field for axial stereo.`);
    }
    const atom = atomIndex.get(atomId);
    if (atom === undefined) throw fail(`atom "${atomId}" carries a stored ${assignment} assignment but is not in the expanded graph.`);
    return { atom, atomId, assignment };
  });
}

export function prepareHandoffGraph(request: PluginHandoffGraphRequest, document: ChemDraftDocument): HandoffGraphWork {
  const { molecule: drawn, page } = selectedMolecule(document, request.objectId);
  // The atoms and coordinates handed over are those of the drawing the molecule means.
  const molecule = moleculeBeforeTilt(drawn);
  const fail = (reason: string) => new Error(`Handoff graph for molecule "${molecule.id}": ${reason}`);
  if (!molecule.atoms.length) throw fail("there is no live drawn graph. The stored structure cannot be used as a fallback.");
  if (molecule.rGroups.length) throw fail(`R-group "${molecule.rGroups[0]!.label}" cannot be represented as a molecule.`);
  const { molecule: expanded, expansions, placeholderAtoms } = expandNativeMoleculeLabelGroups(molecule);
  const atomIndex = new Map(expanded.atoms.map((atom, i) => [atom.id, i]));
  if (atomIndex.size !== expanded.atoms.length) throw fail("the drawn graph has duplicate atom IDs.");
  const assertedStereocenters = sourceStereoAssertions(molecule, atomIndex, fail);
  const drawnLabels = new Map(molecule.atoms.map(atom => [atom.id, atom.element]));
  const expandedLabels = [...expansions.map(({ atomId, label }) => ({ atomId, label }))];
  for (const { label, atomIds } of molecule.superatoms) {
    if (!atomIds?.length || atomIds.some(id => !atomIndex.has(id))) throw fail(`superatom "${label}" has no complete expansion in the drawn graph.`);
    expandedLabels.push({ atomId: atomIds[0]!, label });
  }
  const atoms = expanded.atoms.map(atom => {
    const drawnLabel = drawnLabels.get(atom.id);
    const isConnectionPoint = drawnLabel === "X";
    if (rGroupNumberFromLabel(atom.element) !== undefined) throw fail(`R-group "${atom.element}" cannot be represented as a molecule.`);
    if (!isConnectionPoint && atom.element === "*") throw fail(`dummy atom "${drawnLabel ?? atom.element}" at "${atom.id}" is not a drawn X connection point.`);
    const element = atom.element === "D" || atom.element === "T" ? "H" : atom.element;
    const literal = nativeSingleHeavyElementLabelValence(atom.element);
    const spelled = atomicNumberForElementSymbol(element) === undefined ? literal : undefined;
    const statedHydrogens = spelled?.hydrogens ?? atom.hydrogenCount ?? (atom.labelLiteral && !isConnectionPoint ? 0 : undefined);
    return { atomId: atom.id, drawnLabel, isConnectionPoint, element: isConnectionPoint ? "*" : spelled?.element ?? element,
      charge: atom.formalCharge, radical: atom.markRadicals, isotope: atom.element === "D" ? 2 : atom.element === "T" ? 3 : atom.isotope,
      statedHydrogens };
  });
  const bonds = chemicalBonds(expanded.bonds).map(bond => {
    const a = atomIndex.get(bond.fromAtomId), b = atomIndex.get(bond.toAtomId);
    if (a === undefined || b === undefined || a === b) throw fail(`bond "${bond.id}" has missing or identical endpoints.`);
    if (isDativeBond(bond)) throw fail(`coordination bond "${bond.id}" cannot be represented in the handoff graph.`);
    const drawnStyle = bond.display?.bondStyle;
    const style = drawnStyle === "wedge" || drawnStyle === "hashed" || drawnStyle === "wavy" ? drawnStyle : undefined;
    if (style && bond.order !== "single") throw fail(`bond "${bond.id}" has a ${style} stereo flag on order "${bond.order}".`);
    return { id: bond.id, a, b, order: bond.order, either: bond.stereo === "either", style };
  });
  const forWriter = { ...expanded, atoms: expanded.atoms.map((atom, i) =>
    atoms[i]!.isConnectionPoint ? { ...atom, element: "*" } : atom) };
  let written: ReturnType<typeof moleculeToMolfileV2000>;
  try {
    written = moleculeToMolfileV2000(forWriter, {
      document: { ...document, pages: [page] }, fromDocFrame: true, coordinateScale: 1, unknownBondOrders: "refuse",
      abbreviations: "dummy", placeholderAtoms, spellLabel: nativeSingleHeavyElementLabelValence,
      kekuleBondOrders: nativeBondOrderResolution(expanded.atoms, expanded.bonds).kekuleOrders
    });
  } catch (error) {
    throw fail(`${error instanceof Error ? error.message : String(error)} The stored structure cannot be used as a fallback.`);
  }
  // Type 4 preserves aromatic order for RDKit to perceive. Dashed on a multiple bond
  // warns only about its appearance. Every other writer warning indicates a loss.
  const losses = written.warnings.filter(warning =>
    !warning.endsWith("preserved as type 4 (aromatic).") && !warning.endsWith("dashed style not preserved."));
  if (losses.length) throw fail(losses.join(" "));
  return { molfile: written.contents, objectId: molecule.id, pageId: page.id, atoms, bonds, expandedLabels,
    reactionMembership: reactionMembership(page, molecule.id), sourceAtomMaps: retainedAtomMaps(molecule),
    serializerWarnings: written.warnings, ...(assertedStereocenters.length ? { assertedStereocenters } : {}) };
}

export function handoffGraphForPlugin(request: PluginHandoffGraphRequest, document: ChemDraftDocument,
  signal: AbortSignal): Promise<PluginHandoffGraphResult> {
  return runHandoffGraphInConformerWorker(prepareHandoffGraph(request, document), signal);
}

export function suggestConnectionPointsForPlugin(request: PluginSuggestConnectionPointsRequest,
  document: ChemDraftDocument): PluginSuggestConnectionPointsResult {
  const { molecule, page } = selectedMolecule(document, request.objectId);
  return { points: planConnectionPoints(molecule, page, request.anchors) };
}

export function planConnectionPoints(molecule: MoleculeObject, page: DocumentPage,
  anchors: readonly string[]): PluginSuggestConnectionPointsResult["points"] {
  const pageBounds = { x: 0, y: 0, width: page.width, height: page.height };
  // Plan where the user sees the molecule: a rotated molecule is drawn turned about its frame
  // centre. The edit keeps that centre (normalizeNativeMoleculeGeometry preserves it for a rotated
  // molecule), so mapping each displayed endpoint back to the stored frame keeps it where planned.
  // Both transforms are the identity for an unrotated molecule.
  // Reserve each suggested endpoint while planning the next one in this same patch.
  const atoms = molecule.atoms.map(atom => ({ ...atom, ...transformPointForObject(molecule, atom) }));
  return anchors.map((anchorAtomId, index) => {
    const anchor = molecule.atoms.find(atom => atom.id === anchorAtomId);
    if (!anchor) throw new Error(`Molecule "${molecule.id}" has no drawn anchor atom "${anchorAtomId}".`);
    const plan = planNativeNewBondForAtom({ ...molecule, rotation: 0, atoms }, anchorAtomId, pageBounds);
    if (!plan) throw new Error(`No open bond position on the page for "${anchor.element}" atom "${anchorAtomId}".`);
    const reservedId = uniqueReservedId(atoms, index);
    atoms.push({ id: reservedId, element: "X", formalCharge: 0, ...plan.newAtomPoint });
    const { x, y } = inverseTransformPointForObject(molecule, plan.newAtomPoint);
    return { anchorAtomId, x, y };
  });
}

function uniqueReservedId(atoms: MoleculeObject["atoms"], index: number): string {
  let id = `handoff-point-${index}`;
  while (atoms.some(atom => atom.id === id)) id = `_${id}`;
  return id;
}
