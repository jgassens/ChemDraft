import { bracketPairs, bracketPairSemantics, resolveRepeatUnitAtomMembership, type BracketObject, type DocumentObject,
  type DocumentPage, type MoleculeObject } from "@chemdraft/chem-core";
import { visibleBracketGroup } from "@chemdraft/cdx-compat";
import { transformPointForObject } from "@chemdraft/layout-engine";
import { RequestWriteError } from "@chemdraft/plugin-host";
import { stableRecord, withoutGeometry } from "./storedChemistry";
import type { RepeatUnitChange } from "../../assistant/AssistantToolContext";

export type { RepeatUnitChange };

function repeatUnits(page: DocumentPage) {
  const units = new Map<string, { identity: string; bracketId: string; generic: boolean; unresolved?: string; molecules: string[] }>();
  const objects = new Map(page.objects.map(object => [object.id, object]));
  for (const [id, pair] of bracketPairs(page.objects)) {
    const semantics = bracketPairSemantics(pair);
    const { usage, label, count, closing, cdxmlRepeatPattern } = semantics;
    const generic = usage === "generic";
    const resolved = resolveRepeatUnitAtomMembership(pair, page.objects, { atomPosition: transformPointForObject });
    const members = resolved.members.map(({ molecule, atomIds }) => [molecule.id, [...atomIds].sort()] as const)
      .sort(([a], [b]) => a.localeCompare(b));
    const storedMembers = generic ? [] : resolved.structureOnlyMembers
      .map(molecule => [molecule.id, stableRecord(withoutGeometry(molecule))] as const)
      .sort(([a], [b]) => a.localeCompare(b));
    const brackets = [...pair].sort((a, b) => Number(a.side === "close") - Number(b.side === "close"))
      .map(({ side, bracketKind, bracketUsage, repeatUnit, repeatCount, label, crossingBondIds }) =>
        ({ side, bracketKind, bracketUsage, repeatUnit, repeatCount, label, crossingBondIds }));
    const visible = visibleBracketGroup(pair, semantics, resolved, objects);
    const visibleMembers = [...new Set(visible.members.map(member => JSON.stringify(member)))].sort();
    units.set(id, {
      identity: JSON.stringify([
        usage, label, count, members, storedMembers, brackets,
        // MOL resolution and visible CDXML can read different retained group records.
        resolved.connectivity, cdxmlRepeatPattern,
        visible.usage, visible.usageConflict, visible.caseOnlyGlyphUsages, visible.sruLabel, visible.repeatCount, visibleMembers
      ]),
      bracketId: closing.id, generic, unresolved: resolved.reason,
      molecules: [...new Set([...resolved.members.map(({ molecule }) => molecule.id), ...resolved.structureOnlyMembers.map(({ id }) => id),
        ...pair.flatMap(bracket => bracket.containedObjectIds).filter(member => objects.get(member)?.type === "molecule")])]
    });
  }
  return units;
}

/** Why the unit's atoms can't be told. An empty atom set is known, and stored repeat-unit members are compared. */
const unknownReason = (unit: { unresolved?: string } | undefined) =>
  unit?.unresolved === "its atom membership is empty" ? undefined : unit?.unresolved;

/** Every repeat unit whose chemistry or membership differs between the two pages, in pair order. The request-bound
 * path's rule: a unit that can't be worked out refuses every write that touches a molecule or bracket on its page. */
export function repeatUnitChanges(before: DocumentPage, after: DocumentPage): RepeatUnitChange[] {
  return changedUnits(before, after, false);
}

/** The tool sessions' rule, for pages that hold a stray or unfinished bracket pair: a unit that could not be worked
 * out before the write and still cannot is refused only when the write changed the pair's brackets, or a molecule
 * that lies in or touches the area between them. Everything else is as `repeatUnitChanges`. */
export function toolSessionRepeatUnitChanges(before: DocumentPage, after: DocumentPage): RepeatUnitChange[] {
  return changedUnits(before, after, true);
}

function changedUnits(before: DocumentPage, after: DocumentPage, toolSession: boolean): RepeatUnitChange[] {
  if (!before.objects.some(object => object.type === "bracket") && !after.objects.some(object => object.type === "bracket")) return [];
  // Visible CDXML membership can also reference imported non-molecular objects.
  const relevant = (page: DocumentPage) => {
    const importedIds = new Set<string>();
    for (const object of page.objects) {
      if (object.type !== "bracket") continue;
      const records = object.compatibility?.unknown.cdxmlBracketMembers;
      if (Array.isArray(records)) for (const record of records) {
        if (typeof record?.objectId === "string") importedIds.add(record.objectId);
      }
    }
    return page.objects.filter(object => object.type === "bracket" || object.type === "molecule" || importedIds.has(object.id));
  };
  const original = relevant(before), proposed = relevant(after);
  if (original.length === proposed.length && original.every((object, i) => object === proposed[i])) return [];
  const previous = repeatUnits(before), next = repeatUnits(after);
  const pairs = [bracketPairs(before.objects), bracketPairs(after.objects)];
  const bracketIds = (id: string) => [...new Set((pairs[0]!.get(id) ?? pairs[1]!.get(id) ?? [])
    .slice().sort((a, b) => Number(a.side === "close") - Number(b.side === "close")).map(bracket => bracket.id))];
  const structure = (id: string) => {
    const pairIds = new Set([id]), moleculeIds = new Set(previous.get(id)?.molecules);
    for (let grew = true; grew;) {
      grew = false;
      for (const [other, unit] of previous) {
        if (pairIds.has(other) || !unit.molecules.some(molecule => moleculeIds.has(molecule))) continue;
        pairIds.add(other);
        unit.molecules.forEach(molecule => moleculeIds.add(molecule));
        grew = true;
      }
    }
    return { bracketIds: [...new Set([...pairIds].flatMap(bracketIds))], moleculeIds: [...moleculeIds] };
  };
  const changes: RepeatUnitChange[] = [];
  for (const id of new Set([...previous.keys(), ...next.keys()])) {
    const a = previous.get(id), b = next.get(id);
    if ((!a && b?.generic) || (!b && a?.generic)) continue;
    const unresolved = unknownReason(a) ?? unknownReason(b);
    const change = (message: string) => changes.push({ pairId: id, bracketIds: bracketIds(id), message,
      ...(unresolved !== undefined && { unresolved }), structure: structure(id) });
    if (a?.identity !== b?.identity) {
      const bracketId = a?.bracketId ?? b?.bracketId;
      change(`The write would change the chemistry or membership of repeat unit "${id}" (bracket "${bracketId}").`);
      continue;
    }
    const refused = toolSession
      ? (unknownReason(a) === undefined) !== (unknownReason(b) === undefined) ||
        unresolved !== undefined && writeReachesPair(before, after, id)
      : a?.unresolved !== b?.unresolved || unresolved !== undefined;
    if (refused) change(`Cannot verify repeat unit "${id}" because ${unresolved ?? a?.unresolved ?? b?.unresolved}.`);
  }
  return changes;
}

type Bounds = { left: number; top: number; right: number; bottom: number };
const boundsOf = (points: readonly { x: number; y: number }[]): Bounds => ({
  left: Math.min(...points.map(point => point.x)), top: Math.min(...points.map(point => point.y)),
  right: Math.max(...points.map(point => point.x)), bottom: Math.max(...points.map(point => point.y))
});
const frameCorners = ({ x, y, width, height, rotation }: BracketObject | MoleculeObject) => {
  const cos = Math.cos(rotation * Math.PI / 180), sin = Math.sin(rotation * Math.PI / 180);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([h, v]) => ({
    x: x + width / 2 + h! * width / 2 * cos - v! * height / 2 * sin,
    y: y + height / 2 + h! * width / 2 * sin + v! * height / 2 * cos
  }));
};

/** Whether the write changed one of the pair's brackets, or a molecule that lies in or touches the area they span,
 * where it stood or where it ends. */
function writeReachesPair(before: DocumentPage, after: DocumentPage, pairId: string): boolean {
  return [[before, after], [after, before]].some(([page, other]) => {
    const pair = bracketPairs(page!.objects).get(pairId);
    if (!pair) return false;
    const counterparts = new Map(other!.objects.map(object => [object.id, object]));
    const changed = (object: DocumentObject) => {
      const counterpart = counterparts.get(object.id);
      return object !== counterpart && stableRecord(object) !== stableRecord(counterpart);
    };
    if (pair.some(changed)) return true;
    const area = boundsOf(pair.flatMap(frameCorners));
    const named = resolveRepeatUnitAtomMembership(pair, page!.objects, { atomPosition: transformPointForObject }).referencedObjectIds;
    return page!.objects.some(object => {
      if (object.type !== "molecule" || !changed(object)) return false;
      if (named.has(object.id)) return true;
      const box = boundsOf(object.atoms.length ? object.atoms.map(atom => transformPointForObject(object, atom)) : frameCorners(object));
      return box.left <= area.right && box.right >= area.left && box.top <= area.bottom && box.bottom >= area.top;
    });
  });
}

/** Membership belongs to the page. Moving an unreferenced bracket or a molecule can change
 * just one enclosed atom while every cached formula and the finite graph remain identical. */
export function assertRepeatUnitIdentity(before: DocumentPage, after: DocumentPage): void {
  const [change] = repeatUnitChanges(before, after);
  if (change) throw new RequestWriteError("chemistry", change.message);
}
