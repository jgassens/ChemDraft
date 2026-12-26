import type { MoleculeObject } from "@chemdraft/chem-core";
import { expandNativeMoleculeLabelGroups, moleculeBeforeTilt } from "@chemdraft/document-workflow-core";
import { renderedDoubleBondSide } from "@chemdraft/layout-engine";
import type { PluginLinkedFigureStructure, PluginPanelReport } from "@chemdraft/plugin-api";

import { mapReportedStructure } from "./reportStructureGeometry";
import { pluginFacingStructure, pluginHandedDrawing } from "./selectionSnapshot";
import type { DocumentBondStyle } from "./types";

interface Point {
  x: number;
  y: number;
}

interface Similarity {
  mirrored: boolean;
}

function centered(points: readonly Point[]): Point[] {
  const x = points.reduce((sum, point) => sum + point.x, 0) / points.length;
  const y = points.reduce((sum, point) => sum + point.y, 0) / points.length;
  return points.map((point) => ({ x: point.x - x, y: point.y - y }));
}

/** Whether the report's coordinates are a uniform turn or reflection of the page's, and which handedness it has. */
function reportedSimilarity(
  drawing: readonly Point[],
  reported: readonly Point[]
): Similarity | undefined {
  if (drawing.length < 2 || drawing.length !== reported.length) return undefined;
  const source = centered(drawing);
  const target = centered(reported);
  const denominator = source.reduce((sum, point) => sum + point.x * point.x + point.y * point.y, 0);
  if (!(denominator > 0)) return undefined;
  const direct = {
    u: source.reduce((sum, point, index) => sum + point.x * target[index]!.x + point.y * target[index]!.y, 0),
    v: source.reduce((sum, point, index) => sum + point.x * target[index]!.y - point.y * target[index]!.x, 0)
  };
  const reflected = {
    u: source.reduce((sum, point, index) => sum + point.x * target[index]!.x - point.y * target[index]!.y, 0),
    v: source.reduce((sum, point, index) => sum + point.x * target[index]!.y + point.y * target[index]!.x, 0)
  };
  const error = (mirrored: boolean): number => {
    const { u, v } = mirrored ? reflected : direct;
    return source.reduce((sum, point, index) => {
      const x = mirrored ? (u * point.x + v * point.y) / denominator : (u * point.x - v * point.y) / denominator;
      const y = mirrored ? (v * point.x - u * point.y) / denominator : (v * point.x + u * point.y) / denominator;
      return sum + (x - target[index]!.x) ** 2 + (y - target[index]!.y) ** 2;
    }, 0);
  };
  const directError = error(false);
  const reflectedError = error(true);
  const mirrored = reflectedError < directError;
  const scale = Math.sqrt(target.reduce((sum, point) => sum + point.x * point.x + point.y * point.y, 0) / target.length);
  const tolerance = 1e-6 * Math.max(1, scale);
  return Math.min(directError, reflectedError) <= tolerance * tolerance * target.length ? { mirrored } : undefined;
}

/** The report's one figure, which is also the figure whose hydrogens the window restores. */
function oneStructure(report: PluginPanelReport): PluginLinkedFigureStructure | undefined {
  const figures = report.sections.flatMap((section) => section.kind === "linkedFigure" ? [section] : []);
  return figures.length === 1 ? figures[0]!.structure : undefined;
}

/**
 * Read display stereo from the molecule the predictor read. A style is returned only after the
 * report's atoms and bonds are mapped to the drawing. A turned or reflected coordinate frame is
 * recognized directly; wedges and hashes stay flat in a fresh layout.
 */
export function documentBondStyles(molecule: MoleculeObject, report: PluginPanelReport): DocumentBondStyle[] | undefined {
  const structure = oneStructure(report);
  if (!structure) return undefined;
  try {
    const facing = pluginFacingStructure(molecule);
    const drawing = pluginHandedDrawing(molecule, facing.structure);
    const mapping = drawing && mapReportedStructure(drawing, structure);
    if (!drawing || !mapping) return undefined;
    const { molecule: expanded } = expandNativeMoleculeLabelGroups(moleculeBeforeTilt(molecule));
    if (expanded.atoms.length !== drawing.atoms.length) return undefined;
    const styled = expanded.bonds.some((bond) =>
      bond.display?.bondStyle === "bold" || bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed" ||
      bond.display?.bondStyle === "wavy" || bond.stereo === "either");
    if (!styled) return undefined;

    const handedToReported = new Map<number, number>();
    for (const [reported, handed] of mapping.handedIndexByReported) handedToReported.set(handed, reported);
    let nextIndex = Math.max(...structure.atoms.map((atom) => atom.index)) + 1;
    for (const handed of mapping.restoredHydrogens) {
      if (!handedToReported.has(handed)) handedToReported.set(handed, nextIndex++);
    }
    const bonded = new Set(structure.bonds.flatMap((bond) => [bond.from, bond.to]));
    const pairs = structure.atoms.flatMap((atom) => bonded.has(atom.index) ? [{
      source: drawing.atoms[mapping.handedIndexByReported.get(atom.index)!]!,
      target: atom
    }] : []);
    const similarity = reportedSimilarity(pairs.map((pair) => pair.source), pairs.map((pair) => pair.target));
    const needsStereoProof = expanded.bonds.some((bond) => bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed");
    if (needsStereoProof && !similarity) return undefined;
    const mirrored = similarity?.mirrored ?? false;

    const out: DocumentBondStyle[] = [];
    for (const bond of expanded.bonds) {
      const bondStyle = bond.display?.bondStyle;
      if (bondStyle !== "bold" && bondStyle !== "wedge" && bondStyle !== "hashed" && bondStyle !== "wavy" && bond.stereo !== "either") continue;
      const from = handedToReported.get(drawing.atoms.findIndex((atom) => atom.id === bond.fromAtomId));
      const to = handedToReported.get(drawing.atoms.findIndex((atom) => atom.id === bond.toAtomId));
      if (from === undefined || to === undefined) return undefined;
      const stereoStyle = bondStyle === "wedge" || bondStyle === "hashed" ? bondStyle : undefined;
      const doubleBondSide = bond.order === "double" ? renderedDoubleBondSide(expanded, bond) : undefined;
      out.push({
        from,
        to,
        ...(bondStyle === "bold" || bondStyle === "wedge" || bondStyle === "hashed" || bondStyle === "wavy" ? {
          bondStyle: mirrored && stereoStyle ? (stereoStyle === "wedge" ? "hashed" : "wedge") : bondStyle
        } : {}),
        ...(bond.stereo === "either" ? { stereo: "either" as const } : {}),
        ...(doubleBondSide ? {
          doubleBondSide: mirrored && doubleBondSide !== "center" ? (doubleBondSide === "left" ? "right" : "left") : doubleBondSide
        } : {})
      });
    }
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}
