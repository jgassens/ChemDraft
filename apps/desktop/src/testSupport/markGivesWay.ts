import { expect } from "vitest";
import type { ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { electronMarkMeetsLabelInk, transformPointForObject } from "@chemdraft/layout-engine";
import { nativeChargeMarkCenter } from "../documentWorkflow";

type Point = { x: number; y: number };

/**
 * Owner decision 2026-12-23 (amends the ruling of 2026-11-21 that marks move rigidly with their atom): a
 * mark may slide around its atom to a free spot when a letter would land on it. It keeps its atom and its
 * distance, and moves only then. The tests that held an exactly rigid offset keep holding it wherever the
 * rigid place is clear of every letter; the ones whose rigid place lands on a letter use this instead.
 */

/** `mark` with its centre at `center` (page coordinates), its size and angle as they are. */
export const markCenteredAt = (mark: ElectronMarkObject, center: Point): ElectronMarkObject =>
  ({ ...mark, x: center.x - mark.width / 2, y: center.y - mark.height / 2 });

/** Whether the mark's drawn ink, centred at `center`, comes within the clearance of a letter `molecule` draws. */
export const meetsLetter = (molecule: MoleculeObject, mark: ElectronMarkObject, center: Point) =>
  electronMarkMeetsLabelInk(molecule, markCenteredAt(mark, center));

/** The page point of one atom of `molecule`, in the frame it is drawn in. */
export const drawnAtomPoint = (molecule: MoleculeObject, atomId: string): Point =>
  transformPointForObject(molecule, molecule.atoms.find(atom => atom.id === atomId)!);

/**
 * The mark's offset from `atomId` after an edit where its RIGID place (`rigidOffset` from the atom) lands on a
 * letter: the rigid place really meets a letter, so the mark gave way. It sits at the same distance from its
 * atom, turned off that place, and its ink is clear of every letter. Returns the offset it ended at.
 */
export function expectMarkGaveWayToLetter(
  molecule: MoleculeObject, markAfter: ElectronMarkObject, atomId: string, rigidOffset: Point
): Point {
  const atom = drawnAtomPoint(molecule, atomId);
  const rigid = { x: atom.x + rigidOffset.x, y: atom.y + rigidOffset.y };
  expect(meetsLetter(molecule, markAfter, rigid), "the rigid place lands on a letter, so the mark has to give way (owner decision 2026-12-23)").toBe(true);
  const center = nativeChargeMarkCenter(markAfter);
  const offset = { x: center.x - atom.x, y: center.y - atom.y };
  expect(Math.hypot(offset.x, offset.y), "the mark keeps its distance from its atom").toBeCloseTo(Math.hypot(rigidOffset.x, rigidOffset.y), 3);
  expect(Math.hypot(offset.x - rigidOffset.x, offset.y - rigidOffset.y), "the mark moved off the rigid place").toBeGreaterThan(1);
  expect(meetsLetter(molecule, markAfter, center), "the mark's ink is clear of every letter").toBe(false);
  return offset;
}
