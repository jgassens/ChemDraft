// A part of a drawing the page does not show (its molecule stands as its 3D model alone) can't be selected, hovered
// or acted on. Everything that reads a selected or hovered part reads it through here, so that a road nobody thought of
// (another program, Undo, a tab switch, a key in the same tick) can't edit the hidden drawing either.
import type { DocumentObject } from "@chemdraft/chem-core";
import { hiddenDrawingMoleculeIds } from "@chemdraft/document-workflow-core";

type Part = { objectId: string };

/** The part, unless its drawing is hidden. */
export function shownPart<T extends Part>(part: T | undefined, objects: readonly DocumentObject[]): T | undefined {
  return part && hiddenDrawingMoleculeIds(objects).has(part.objectId) ? undefined : part;
}

const lastShown = new WeakMap<readonly Part[], readonly Part[]>();

/** The parts in shown drawings: `parts` itself when all are, and the same array again while the answer is the same. */
export function shownParts<T extends Part>(parts: T[], objects: readonly DocumentObject[]): T[] {
  const hidden = hiddenDrawingMoleculeIds(objects);
  if (!hidden.size || !parts.some(part => hidden.has(part.objectId))) return parts;
  const kept = parts.filter(part => !hidden.has(part.objectId));
  const last = lastShown.get(parts) as T[] | undefined;
  if (last && last.length === kept.length && last.every((part, index) => part === kept[index])) return last;
  lastShown.set(parts, kept);
  return kept;
}

/** A ref that answers only what is shown now, whatever was put in it before the drawing was hidden. */
export function shownRef<T>(initial: T, shown: (value: T) => T): { current: T } {
  let held = initial;
  return {
    get current() { return shown(held); },
    set current(value: T) { held = value; }
  };
}
