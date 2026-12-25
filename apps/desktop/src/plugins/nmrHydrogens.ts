import type { PluginLinkedFigureSpectrum } from "@chemdraft/plugin-api";

import type { HostLinkedFigureStructure } from "./types";

/**
 * The hydrogens on an O, N, S or P atom that a ¹H report states with certainty, so that the structure
 * can write OH, NH or NH₂ there. Never a guess:
 *
 * - only for ¹H, whose peaks name their host atoms and whose height is the number of equivalent protons;
 * - only where exactly one peak names the atom, and names only it, so that the count is the peak's own;
 * - never from a peak of an H–D multiplet (the plugin splits its height among lines);
 * - never where the structure draws a hydrogen atom bonded to it, which is then already on the page.
 *
 * What a ¹³C, ¹⁹F or ³¹P report says is not about hydrogens, so those get none here. The O, N, S and P limit
 * is this report-only rule's own: a peak's host atoms are trusted there, and only there. A panel that can read
 * the hydrogens off the document's own molecule passes them in instead (`LinkedFigureView`'s
 * `hydrogenCounts`), for every atom whose letters are drawn.
 */
export function certainHydrogenCounts(
  spectrum: Pick<PluginLinkedFigureSpectrum, "nucleus" | "peaks">, structure: HostLinkedFigureStructure | undefined
): Map<number, number> {
  const counts = new Map<number, number>();
  if (!structure || spectrum.nucleus !== "1H") return counts;
  const wanted = new Set(structure.atoms.filter((atom) => atom.element === "O" || atom.element === "N" || atom.element === "S" || atom.element === "P").map((atom) => atom.index));
  if (wanted.size === 0) return counts;
  const hydrogenAtoms = new Set(structure.atoms.filter((atom) => atom.element === "H").map((atom) => atom.index));
  const bondedHydrogen = new Set<number>();
  for (const bond of structure.bonds) {
    if (hydrogenAtoms.has(bond.from)) bondedHydrogen.add(bond.to);
    if (hydrogenAtoms.has(bond.to)) bondedHydrogen.add(bond.from);
  }
  const named = new Map<number, { count: number; alone: boolean; whole: boolean; height: number }>();
  for (const peak of spectrum.peaks) {
    for (const atom of new Set(peak.atomIndices)) {
      if (!wanted.has(atom)) continue;
      const entry = named.get(atom) ?? { count: 0, alone: true, whole: true, height: peak.intensity };
      entry.count += 1;
      if (peak.atomIndices.length !== 1) entry.alone = false;
      if (/-line-\d+$/.test(peak.id)) entry.whole = false;
      entry.height = peak.intensity;
      named.set(atom, entry);
    }
  }
  for (const [atom, entry] of named) {
    if (entry.count === 1 && entry.alone && entry.whole && Number.isInteger(entry.height) && entry.height >= 1 && entry.height <= 3 && !bondedHydrogen.has(atom)) {
      counts.set(atom, entry.height);
    }
  }
  return counts;
}
