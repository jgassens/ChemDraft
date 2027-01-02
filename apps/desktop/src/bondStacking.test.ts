import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { STORED_MODEL_HIT_SCREEN_PX } from "@chemdraft/document-workflow-core";
import { applyPatch, applyPatches, nativeDrawingStyleFromObjectStyle, parseDocument, serializeDocument, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { atomLabelAtPoint, distanceToSegment, nativeAtomLabelPressBoxes, transformPointForObject } from "@chemdraft/layout-engine";
import { plannedBondStrokes } from "@chemdraft/layout-engine/testing";
import { nativeMoleculeCanvasHoverTarget } from "./interaction/hitTest";
import {
  applyNativeChainTool,
  applySingleBondToolAtPoint,
  copyAsMolfile,
  createPhase4Document,
  exportPhase4Cdxml,
  getSelectedMolecule,
  insertSmilesMolecule,
  nativeChainOverlapRefusal,
  nativeNoFreeSpaceForBond,
  nativeNoFreeSpaceForChain,
  nativeSingleBondToolAtPoint,
  nativeAtomSproutHotkeyTarget,
  nativeCarbonylHotkeyAtAtomTarget,
  nativeFreeformSingleBondToolAtPoint,
  nativeLabelPressTarget,
  nativeSingleBondHotkeyAtAtomTarget,
  nativeSingleBondPlacementDrag,
  normalizeCommittedDocument,
  previewNativeMoleculeBondGrowth,
  previewNativeMoleculeFreeformBondGrowth,
  refreshNativeSingleBondGraph
} from "./documentWorkflow";
import { NativeFreeformBondPreview } from "./documentWindow/canvas/nativeBondPreviews";
import { nativeFragmentSproutTarget } from "./sproutHotkeys";
import { centerOf, letterInk, onInk } from "./testSupport/letterInk";

// A file that never pauses for 60 seconds can fail reporting on slow machines.
afterEach(async () => {
  await new Promise<void>(resolve => setImmediate(resolve));
});

const polar = (origin: { x: number; y: number }, degrees: number, length: number) => ({
  x: origin.x + Math.cos(degrees * Math.PI / 180) * length,
  y: origin.y + Math.sin(degrees * Math.PI / 180) * length
});

/** A drawing of `smiles` with its atoms (in SMILES order) moved to `points`. */
function drawing(smiles: string, points: Array<{ x: number; y: number }>) {
  const inserted = insertSmilesMolecule(createPhase4Document("bond stacking"), { x: 300, y: 300 }, depictSmiles2D(smiles), smiles);
  const initial = getSelectedMolecule(inserted)!;
  const document = normalizeCommittedDocument(applyPatch(inserted, {
    op: "updateObject", objectId: initial.id,
    changes: { atoms: initial.atoms.map((atom, index) => ({ ...atom, ...points[index]! })) }
  }));
  const molecule = getSelectedMolecule(document)!;
  return { document, molecule, page: document.pages[0]!, atoms: molecule.atoms, bondLength: nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx };
}

/** Six carbons bent as a ring with the bond between the last and the first missing. */
const openRing = (turn: number, center = { x: 300, y: 300 }) =>
  drawing("CCCCCC", Array.from({ length: 6 }, (_, index) => polar(center, turn + index * 60, 22)));

/** The two closest atoms of `atoms`, in bond lengths; atoms `apart` or more places from each other in the list count. */
const closest = (atoms: ReadonlyArray<{ x: number; y: number }>, apart = 1) => Math.min(...atoms.flatMap((atom, index) =>
  atoms.slice(index + apart).map(other => Math.hypot(atom.x - other.x, atom.y - other.y)))) / 22;

const growth = (d: ReturnType<typeof drawing>, from: number, point: { x: number; y: number }, options = {}) =>
  previewNativeMoleculeFreeformBondGrowth(d.molecule, d.atoms[from]!.id, point, d.page.width, d.page.height,
    { placementAltKey: false, ...options });

describe("a freeform bond drag along an existing bond", () => {
  const ethane = () => drawing("CC", [{ x: 300, y: 300 }, { x: 322, y: 300 }]);

  it("resolves the bond once, in the preview, and the release adds no atom", () => {
    const d = ethane();
    const bond = d.molecule.bonds[0]!;
    const preview = growth(d, 0, d.atoms[1]!)!;
    expect(preview).toMatchObject({
      atomId: d.atoms[0]!.id,
      targetAtomId: d.atoms[1]!.id,
      newAtomPoint: { x: 322, y: 300 },
      existingBond: { objectId: d.molecule.id, kind: "bond", bondId: bond.id, fromAtomId: bond.fromAtomId, toAtomId: bond.toAtomId }
    });
    // Planning again at release (the legacy path) draws nothing: the caller edits the resolved bond.
    const release = nativeFreeformSingleBondToolAtPoint(d.document, d.molecule.id, d.atoms[0]!.id, d.atoms[1]!, { placementAltKey: false });
    expect(release.document).toBe(d.document);
  });

  it("draws no endpoint dot for an existing bond, and says nothing else about it", () => {
    const d = ethane();
    const render = (editsExistingBond: boolean) => renderToStaticMarkup(createElement(NativeFreeformBondPreview, {
      atom: d.atoms[0]!, targetAtom: d.atoms[1]!, newAtomPoint: d.atoms[1]!, object: d.molecule, editsExistingBond
    }));
    expect(render(true)).toContain("native-freeform-target-atom");
    expect(render(true)).not.toContain("native-freeform-endpoint");
    expect(render(false)).toContain("native-freeform-endpoint");
  });

  it("adds an atom for a drag one 15-degree step from the bond (guard)", () => {
    const d = ethane();
    const preview = growth(d, 0, polar(d.atoms[0]!, 15, 22))!;
    expect(preview.existingBond).toBeUndefined();
    expect(preview.targetAtomId).toBeUndefined();
    const after = getSelectedMolecule(nativeFreeformSingleBondToolAtPoint(
      d.document, d.molecule.id, d.atoms[0]!.id, polar(d.atoms[0]!, 15, 22), { placementAltKey: false }).document)!;
    expect(after.atoms).toHaveLength(3);
    expect(after.bonds).toHaveLength(2);
  });

  it("judges a long custom drag by its unclamped endpoint: cut back onto the neighbor, it is no edit and adds no atom", () => {
    const edge = createPhase4Document("edge").pages[0]!.width;
    const d = drawing("CC", [{ x: edge - 22, y: 300 }, { x: edge, y: 300 }]);
    const point = { x: edge + 60, y: 300 };
    expect(growth(d, 0, point, { forceCustomLength: true, placementAltKey: undefined })).toBeUndefined();
    const release = nativeFreeformSingleBondToolAtPoint(d.document, d.molecule.id, d.atoms[0]!.id, point,
      { forceCustomLength: true });
    expect(getSelectedMolecule(release.document)!.atoms).toHaveLength(2);
  });

  it("goes to an unbonded atom beside the neighbor only when dropped on that atom", () => {
    const d = drawing("CCC", [{ x: 300, y: 300 }, { x: 322, y: 300 }, { x: 332, y: 300 }]);
    expect(growth(d, 0, d.atoms[1]!)?.existingBond?.bondId).toBe(d.molecule.bonds[0]!.id);
    const toOther = growth(d, 0, d.atoms[2]!)!;
    expect(toOther.targetAtomId).toBe(d.atoms[2]!.id);
    expect(toOther.existingBond).toBeUndefined();
  });
});

describe("a freeform bond drag along two bonds on one line", () => {
  it("the preview runs to the atom of the bond the release edits: up to the nearer atom its bond, beyond it the longer one", () => {
    const origin = { x: 300, y: 300 };
    const d = drawing("NCO", [origin, polar(origin, 17, 14.7), polar(origin, 17, 44)]);
    const [n, h, o] = d.atoms;
    const bonds: MoleculeBond[] = [{ id: "near", fromAtomId: n!.id, toAtomId: h!.id, order: "single" },
      { id: "far", fromAtomId: o!.id, toAtomId: n!.id, order: "hydrogen" }];
    for (const order of [bonds, [...bonds].reverse()]) for (const [reach, bondId, target] of [[8, "near", h!], [18, "near", h!], [26, "far", o!], [66, "far", o!]] as const) {
      const preview = growth({ ...d, molecule: { ...d.molecule, bonds: order } }, 0, polar(origin, 17, reach));
      expect(preview, `${order[0]!.id} first, ${reach}`).toMatchObject({ existingBond: { bondId }, targetAtomId: target.id, newAtomPoint: { x: target.x, y: target.y } });
    }
  });
});

describe("a freeform bond drag beside a hydrogen bond", () => {
  const origin = { x: 300, y: 300 };
  type Near = readonly [from: 1 | 2, degrees: number, reach: number];
  /**
   * Six carbons, none drawn with a label, since a bond let go on a letter ends on that atom, whichever way it went: two
   * `length` apart at `tilt`, joined by a hydrogen bond or by a plain one, each with a carbon of its own, and a stray
   * carbon `near` the line, seen from either of the two, bonded only to a carbon of its own.
   */
  const joined = (order: "hydrogen" | "single", tilt: number, length: number, near?: Near) => {
    const partner = polar(origin, tilt, length);
    const beside = near ? polar(near[0] === 1 ? origin : partner, tilt + near[1] + (near[0] === 2 ? 180 : 0), near[2] * 22) : polar(origin, tilt, length + 200);
    const away = near ? polar(beside, tilt + near[1] + (near[0] === 2 ? 180 : 0), 22) : beside;
    const d = drawing("CCCCCC", [polar(origin, tilt + 120, 22), origin, beside, partner, polar(partner, tilt - 60, 22), away]);
    const [lead, left, stray, right, tip, stub] = d.atoms;
    const bonds: MoleculeBond[] = [{ id: "co", fromAtomId: lead!.id, toAtomId: left!.id, order: "single" },
      { id: "x", fromAtomId: left!.id, toAtomId: right!.id, order },
      { id: "nm", fromAtomId: right!.id, toAtomId: tip!.id, order: "single" },
      ...(near ? [{ id: "xy", fromAtomId: stray!.id, toAtomId: stub!.id, order: "single" } as const] : [])];
    const molecule = { ...d.molecule, atoms: near ? [lead!, left!, right!, stray!, tip!, stub!] : [lead!, left!, right!, tip!], bonds };
    return { ...d, molecule, atoms: molecule.atoms };
  };

  it("goes exactly where the same drag goes beside a plain bond of that length, short or long, snapped or not", () => {
    const wrong: string[] = [];
    let edits = 0, drawn = 0, connected = 0;
    const beside: Array<Near | undefined> = [undefined, [1, 9, 1.18], [1, -14, 1], [1, 20, 1], [2, 13, 1], [2, -18, 1.1]];
    for (const tilt of [0, 7, 23]) for (const length of [22, 1.4 * 22, 1.6 * 22, 2.2 * 22]) for (const near of beside) {
      const hydrogen = joined("hydrogen", tilt, length, near), plain = joined("single", tilt, length, near);
      // The atom beside the line only matters to a drag that goes roughly its way.
      const [first, last, step] = near ? [-40, 40, 2.5] : [-180, 179, 4];
      for (let aim = first!; aim <= last!; aim += step!) for (const reach of [10, 22, 30, 1.6 * 22, 60]) {
        for (const options of [{ placementAltKey: false }, { placementAltKey: true }, { placementAltKey: false, forceCustomLength: true }]) {
          for (const from of [1, 2]) {
            const point = polar(plain.atoms[from]!, tilt + aim + (from === 2 ? 180 : 0), reach);
            const want = growth(plain, from, point, options);
            const goes = (preview: typeof want) => JSON.stringify([preview?.existingBond, preview?.targetAtomId, preview?.newAtomPoint, preview?.customLength]);
            if (goes(growth(hydrogen, from, point, options)) !== goes(want)) wrong.push(`${length} at ${tilt}, atom ${near}, aim ${aim}, reach ${reach}, from ${from}, ${JSON.stringify(options)}`);
            if (want?.existingBond?.bondId === "x") edits += 1;
            else if (near && want?.targetAtomId === plain.atoms[3]!.id) connected += 1;
            else drawn += 1;
          }
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(edits).toBeGreaterThan(1000);
    expect(drawn).toBeGreaterThan(1000);
    expect(connected).toBeGreaterThan(1000);
  });

  it("a careless drag connects to an unbonded atom beside the hydrogen bond, never to one at or behind the partner", () => {
    const target = (length: number, near: Near, aim: number, reach = 0.6) => {
      const d = joined("hydrogen", 0, length, near), plan = growth(d, near[0], polar(d.atoms[near[0]]!, aim + (near[0] === 2 ? 180 : 0), reach * 22));
      return plan?.existingBond?.bondId ?? (plan?.targetAtomId === d.atoms[3]!.id ? "atom" : plan?.targetAtomId ?? "new");
    };
    for (const length of [22, 1.4 * 22, 2.2 * 22]) for (const from of [1, 2] as const) for (const side of [1, -1]) {
      const name = `${length} from ${from}, side ${side}`;
      // Aimed 24 degrees off, the drag snaps to 30, whose end is 26% of a bond length from the atom at 15.
      expect(target(length, [from, side * 15, 1], side * 24), name).toBe("atom");
    }
    for (const from of [1, 2] as const) for (const side of [1, -1]) for (const length of [0.7 * 22, 22]) {
      // At 10 degrees off the hand's end is on an atom at 0 or 2, the snapped end at 15 is not, and the partner is in front.
      for (const degrees of [0, 2]) for (const reach of [1.02, 1.08]) {
        expect(target(length, [from, side * degrees, reach], side * 10), `${length} from ${from}, atom at ${side * degrees}, ${reach}`).toBe("new");
      }
    }
  });

  it("a drag that stops one bond length along a long hydrogen bond edits it; only a free angle draws there, as on a plain bond", () => {
    for (const order of ["hydrogen", "single"] as const) {
      const d = joined(order, 7, 1.7 * 22), stop = polar(origin, 7, 22);
      expect(growth(d, 1, stop), order).toMatchObject({ existingBond: { bondId: "x" }, targetAtomId: d.atoms[2]!.id });
      const free = growth(d, 1, stop, { placementAltKey: true })!;
      expect(free.existingBond, order).toBeUndefined();
      expect(Math.hypot(free.newAtomPoint.x - stop.x, free.newAtomPoint.y - stop.y), order).toBeLessThan(1e-9);
    }
  });

  it("a drag let go on the letters at the other end edits the hydrogen bond, where the bare line's end beside it does not", () => {
    // CH3-OH...NH2-CH3, level, each methyl 120 degrees off the line. Unlike `joined`, this keeps its labels: they are the point.
    const partner = polar(origin, 0, 1.4 * 22);
    const d = drawing("CONC", [polar(origin, 120, 22), origin, partner, polar(partner, -60, 22)]);
    const [lead, o, n, tip] = d.atoms;
    const bonds: MoleculeBond[] = [{ id: "co", fromAtomId: lead!.id, toAtomId: o!.id, order: "single" },
      { id: "x", fromAtomId: o!.id, toAtomId: n!.id, order: "hydrogen" },
      { id: "nm", fromAtomId: n!.id, toAtomId: tip!.id, order: "single" }];
    const molecule = { ...d.molecule, bonds };
    const boxes = nativeAtomLabelPressBoxes(molecule), ink = letterInk(molecule);
    const lettersOf = (atomId: string) => boxes.labels.find(label => label.atomId === atomId)!.letters;
    // The last letter of each label, the H of "OH" (its run is centered on the O) and the 2 of "NH2", a hair inside the
    // bottom right corner of its box. Straight along the line the planner edits the bond anyway, so this is off it.
    for (const { from, end } of [{ from: 2, end: o! }, { from: 1, end: n! }]) {
      const last = lettersOf(end.id).at(-1)!, letter = { x: last.x + last.width - 1, y: last.y + last.height - 1 };
      const reach = Math.hypot(letter.x - end.x, letter.y - end.y), name = `to the ${end.element}`;
      expect(atomLabelAtPoint(boxes, letter), name).toMatchObject({ atomId: end.id, drawn: true });
      // A hair inside the corner of the press box, which is a little larger than the ink: within a pixel of the glyph's own box.
      expect(onInk(ink, letter, 1), `${name}: the point is on a letter by the label plan's ink boxes`).toBe(true);
      expect(reach, name).toBeGreaterThanOrEqual(9);
      expect(growth({ ...d, molecule }, from, letter), name).toMatchObject({ existingBond: { bondId: "x" }, targetAtomId: end.id });
      // The same distance from the atom, on the side of the line its methyl is not on (up from the O, down from the N): a fixed point,
      // picked by no search, and blank paper by the label plans' own ink boxes. The drag goes its own way.
      const bare = polar(end, end === o ? -90 : 90, reach);
      expect(onInk(ink, bare, 1), `${name}: the fixed point is blank paper`).toBe(false);
      expect(atomLabelAtPoint(boxes, bare), name).toBeUndefined();
      expect(growth({ ...d, molecule }, from, bare)?.existingBond, name).toBeUndefined();
    }
  });
});

describe("a freeform bond drag between two molecules", () => {
  it("sweep: the preview shows what the release does, joins and closes by atom, and hides no atom", () => {
    let seed = 3;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const wrong: string[] = [], did: Record<string, number> = { nothing: 0, edited: 0, closed: 0, joined: 0, grown: 0 };
    for (let trial = 0; trial < 1_200; trial += 1) {
      // A pentane folded up around its first atom, and an ethanol among it; every third pair squeezed against the page edge.
      const atEdge = trial % 3 === 0, source = { x: atEdge ? 14 : 300, y: 300 };
      const about = () => {
        const at = polar(source, random() * 360, (0.4 + random() * 1.2) * 22);
        return { x: Math.max(random() * 3, at.x), y: at.y };
      };
      const host = drawing(trial % 5 === 0 ? "C#CCCC" : "CCCCC", [source, about(), about(), about(), about()]);
      const other = { ...drawing("CCO", [about(), about(), about()]).molecule, id: "other" };
      const document = normalizeCommittedDocument(applyPatch(host.document, { op: "addObject", pageId: host.page.id, object: other }));
      const [first, second] = document.pages[0]!.objects as MoleculeObject[];
      const aimed = polar(source, atEdge ? 120 + random() * 120 : random() * 360, (0.3 + random() * 1.5) * 22);
      const point = { x: Math.max(0, aimed.x), y: aimed.y };
      const options = { placementAltKey: random() < 0.5 };
      const sourceId = first!.atoms[0]!.id;
      const shown = previewNativeMoleculeFreeformBondGrowth(first!, sourceId, point, host.page.width, host.page.height, options, document.pages[0]!.objects);
      const release = nativeFreeformSingleBondToolAtPoint(document, first!.id, sourceId, point, options).document;
      const [left, ...rest] = release.pages[0]!.objects as MoleculeObject[];
      const bond = left!.bonds.at(-1)!;
      const end = left!.atoms.find(atom => atom.id === bond.toAtomId)!;
      const added = left!.atoms.length - first!.atoms.length;
      const ok = shown === undefined || shown.existingBond ? release === document
        : end.x === shown.newAtomPoint.x && end.y === shown.newAtomPoint.y && bond.fromAtomId === sourceId &&
          (shown.otherMoleculeTarget
            ? rest.length === 0 && added === 3 && shown.targetAtomId === undefined && shown.otherMoleculeTarget.moleculeId === second!.id &&
              left!.atoms.indexOf(end) - 5 === second!.atoms.findIndex(atom => atom.id === shown.otherMoleculeTarget!.atomId)
            : rest.length === 1 && (shown.targetAtomId ? added === 0 && end.id === shown.targetAtomId
              : added === 1 && [...first!.atoms, ...second!.atoms].every(atom => Math.hypot(atom.x - end.x, atom.y - end.y) > 0.2 * 22)));
      if (!ok) wrong.push(`${trial}: ${JSON.stringify(shown)}`);
      did[!shown ? "nothing" : shown.existingBond ? "edited" : shown.otherMoleculeTarget ? "joined" : shown.targetAtomId ? "closed" : "grown"]! += 1;
    }
    expect(wrong).toEqual([]);
    for (const [name, count] of Object.entries(did)) expect(count, name).toBeGreaterThan(5);
  });
});

describe("an unbonded atom by a hydrogen bond, or none", () => {
  const L = 22;
  const origin = { x: 300, y: 300 };
  const release = (d: ReturnType<typeof drawing>, molecule: MoleculeObject, from: number, point: { x: number; y: number }, options: Parameters<typeof nativeFreeformSingleBondToolAtPoint>[4]) => {
    const document = applyPatch(d.document, { op: "updateObject", objectId: molecule.id, changes: molecule });
    return getSelectedMolecule(nativeFreeformSingleBondToolAtPoint(document, molecule.id, molecule.atoms[from]!.id, point, options).document)!;
  };
  const goes = (preview: ReturnType<typeof growth>) =>
    JSON.stringify([preview?.existingBond, preview?.targetAtomId, preview?.newAtomPoint, preview?.customLength]);

  it("N-H...O with the hydrogen bond from the N, dragged from the O: to the H near it, elsewhere the hydrogen bond, as beside a plain bond", () => {
    // Carbons stand for the N, the H and the O: a carbon draws no letter, so the aim of the drag is the atom alone. With a hydrogen
    // bond the N draws H2N (the H turns to its acceptor) and with a plain bond HN, so with labels the two would differ by their
    // letters, not by the bond; the labeled molecule has its own short check below.
    for (const tilt of [0, 17]) {
      const d = drawing("CCC", [origin, polar(origin, tilt, L / 1.5), polar(origin, tilt, 2 * L)]);
      const [n, h, o] = d.atoms;
      const withBond = (order: MoleculeBond["order"]): MoleculeObject => ({ ...d.molecule, bonds: [
        { id: "nh", fromAtomId: n!.id, toAtomId: h!.id, order: "single" }, { id: "x", fromAtomId: n!.id, toAtomId: o!.id, order }] });
      const hydrogen = withBond("hydrogen"), plain = withBond("single");
      for (const options of [{ placementAltKey: false }, { placementAltKey: true }, { placementAltKey: false, forceCustomLength: true }]) {
        const did = { closed: 0, edited: 0 };
        for (let reach = 5; reach <= 3 * L; reach += 1) {
          const point = polar(o!, tilt + 180, reach), name = `${tilt} at ${reach} ${JSON.stringify(options)}`;
          const shown = growth({ ...d, molecule: hydrogen }, 2, point, options)!;
          expect(goes(shown), name).toBe(goes(growth({ ...d, molecule: plain }, 2, point, options)));
          // With Option held the aim is the user's own: beside a plain bond too, only its end counts.
          if (options.placementAltKey && shown.existingBond === undefined && shown.targetAtomId === undefined) continue;
          const toH = Math.hypot(point.x - h!.x, point.y - h!.y), toN = Math.hypot(point.x - n!.x, point.y - n!.y);
          const nearH = toH <= 8 && toH < toN;
          expect([shown.targetAtomId, shown.existingBond?.bondId], name).toEqual(nearH ? [h!.id, undefined] : [n!.id, "x"]);
          did[nearH ? "closed" : "edited"] += 1;
          if (!nearH) continue;
          const after = release(d, hydrogen, 2, point, options);
          expect(after.atoms.map(({ id }) => id), name).toEqual(d.atoms.map(({ id }) => id));
          expect(after.bonds, name).toEqual([...hydrogen.bonds, expect.objectContaining({ fromAtomId: o!.id, toAtomId: h!.id, order: "single" })]);
        }
        expect(Math.min(did.closed, did.edited), JSON.stringify(options)).toBeGreaterThan(options.placementAltKey ? 4 : 14);
      }
    }
  });

  it("N-H...O with its letters: a release on a letter reaches the atom, one on blank paper does not", () => {
    // The H of the first test is a carbon drawn off to the side here, so the letters of the N and the O are the only thing at the
    // N and the O: with the hydrogen bond the N draws its H toward the O, wherever the layout puts them.
    for (const tilt of [0, 17, -40]) {
      const d = drawing("NCO", [origin, polar(origin, tilt + 120, L), polar(origin, tilt, 2 * L)]);
      const [n, c, o] = d.atoms;
      const molecule: MoleculeObject = { ...d.molecule, bonds: [
        { id: "nc", fromAtomId: n!.id, toAtomId: c!.id, order: "single" }, { id: "x", fromAtomId: n!.id, toAtomId: o!.id, order: "hydrogen" }] };
      const boxes = nativeAtomLabelPressBoxes(molecule), ink = letterInk(molecule);
      const lettersOf = (atomId: string) => boxes.labels.find(label => label.atomId === atomId)!.letters;
      // Dragged from the C to the O, and from the O to the N.
      for (const { from, end, partner } of [{ from: 1, end: o!, partner: n! }, { from: 2, end: n!, partner: o! }]) {
        const name = `${tilt} ${end.element}`, last = lettersOf(end.id).at(-1)!;
        // The middle of the label's last letter, drawn where the layout puts it: the release reaches the atom.
        const letter = { x: last.x + last.width / 2, y: last.y + last.height / 2 };
        expect(atomLabelAtPoint(boxes, letter), name).toMatchObject({ atomId: end.id, drawn: true });
        expect(growth({ ...d, molecule }, from, letter, { placementAltKey: true })?.targetAtomId, name).toBe(end.id);
        // Blank paper: 14 px beyond the atom on the side away from that letter, off the label's box: no atom is reached.
        const away = Math.atan2(end.y - letter.y, end.x - letter.x);
        const blank = polar(letter, away * 180 / Math.PI, Math.hypot(letter.x - end.x, letter.y - end.y) + 14);
        expect(onInk(ink, blank, 1), `${name}: the blank point is off every letter`).toBe(false);
        expect(atomLabelAtPoint(boxes, blank), name).toBeUndefined();
        expect(growth({ ...d, molecule }, from, blank, { placementAltKey: true })?.targetAtomId, name).toBeUndefined();
        // The H itself: this end's H glyph, which the layout turned to the partner, is a letter the release reaches the atom by, and the
        // paper 12 px beside it, off the line to the partner and off every box of the label plans, is blank. The H is found in the
        // label plans, not by the press boxes the release is judged by.
        const hydrogen = ink.find(box => box.atomId === end.id && box.text === "H");
        expect(hydrogen, `${name}: it draws an H`).toBeDefined();
        const onH = centerOf(hydrogen!);
        expect(atomLabelAtPoint(boxes, onH), name).toMatchObject({ atomId: end.id, drawn: true });
        expect(growth({ ...d, molecule }, from, onH, { placementAltKey: true })?.targetAtomId, `${name}: a release on the H`).toBe(end.id);
        const outward = Math.atan2(onH.y - end.y, onH.x - end.x);
        for (const side of [-1, 1]) {
          const beside = polar(onH, outward * 180 / Math.PI + side * 90, 12);
          expect(onInk(ink, beside, 1), `${name} ${side}: beside the H is off every letter`).toBe(false);
          expect(atomLabelAtPoint(boxes, beside), `${name} ${side}`).toBeUndefined();
          expect(growth({ ...d, molecule }, from, beside, { placementAltKey: true })?.targetAtomId, `${name} ${side}: a release beside the H`).toBeUndefined();
        }
      }
    }
  });

  it("a hydrogen bond longer than 1.4 bond lengths is edited by a drag of any reach along it, from either end", () => {
    for (const tilt of [0, 7, 23]) for (const length of [1.45 * L, 2 * L, 3 * L]) {
      const d = drawing("COCN", [polar(origin, tilt + 120, L), origin, polar(origin, tilt, 300), polar(origin, tilt, length)]);
      const [c, o, , n] = d.atoms;
      const molecule: MoleculeObject = { ...d.molecule, atoms: [c!, o!, n!], bonds: [
        { id: "co", fromAtomId: c!.id, toAtomId: o!.id, order: "single" }, { id: "x", fromAtomId: o!.id, toAtomId: n!.id, order: "hydrogen" }] };
      for (const [from, turn] of [[1, 0], [2, 180]] as const) for (let reach = 5; reach <= 1.5 * length; reach += 2) for (const error of [-5, 0, 5]) {
        const partner = molecule.atoms[3 - from]!;
        expect(growth({ ...d, molecule, atoms: molecule.atoms }, from, polar(molecule.atoms[from]!, tilt + turn + error, reach)),
          `${length} at ${tilt} from ${from}, ${reach}, ${error} off`).toMatchObject({ existingBond: { bondId: "x" }, targetAtomId: partner.id });
      }
    }
  });

  describe("a press of the bond tool on the drawn H of a giver", () => {
    /** The points over the ink boxes of an atom's H and its count ("H2"), from the label's plan: a grid of 5 by 5 in each letter's box. */
    const hydrogenPoints = (molecule: MoleculeObject, atomId: string) => letterInk(molecule)
      .filter(box => box.atomId === atomId && (box.text === "H" || box.script === "subscript"))
      .flatMap(box => Array.from({ length: 25 }, (_, step) => ({ x: box.x + box.width * (0.1 + 0.2 * (step % 5)),
        y: box.y + box.height * (0.1 + 0.2 * Math.floor(step / 5)) })));
    /**
     * Two acetamides facing each other, level: each unit's O above or below its N, the two hydrogen bonds between the units side by side
     * and `stretch` bond lengths long, the whole turned `degrees` about its middle. Atoms in the order of "CC(=O)N.CC(=O)N".
     */
    const dimer = (stretch: number, degrees: number) => {
      const reach = L * Math.cos(Math.PI / 6), rise = L * Math.sin(Math.PI / 3), run = stretch * L;
      const [top, bottom] = [300 - rise, 300 + rise];
      const flat = [[300 - reach - L, 300], [300 - reach, 300], [300, top], [300, bottom],
        [300 + run + reach + L, 300], [300 + run + reach, 300], [300 + run, bottom], [300 + run, top]] as const;
      const [cx, cos, sin] = [300 + run / 2, Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
      const d = drawing("CC(=O)N.CC(=O)N", flat.map(([x, y]) => ({ x: cx + (x - cx) * cos + (y - 300) * sin, y: 300 - (x - cx) * sin + (y - 300) * cos })));
      const [, , o1, n1, , , o2, n2] = d.atoms;
      const molecule: MoleculeObject = { ...d.molecule, bonds: [...d.molecule.bonds,
        { id: "x1", fromAtomId: n1!.id, toAtomId: o2!.id, order: "hydrogen" }, { id: "x2", fromAtomId: n2!.id, toAtomId: o1!.id, order: "hydrogen" }] };
      const document = normalizeCommittedDocument(applyPatch(d.document, { op: "updateObject", objectId: molecule.id, changes: molecule }));
      return { document, molecule: getSelectedMolecule(document)!, donors: [n1!.id, n2!.id], bonds: ["x1", "x2"] };
    };
    /** What the bond tool presses at `point`, as the canvas resolves it: the hover's target, then the drawn letter under it. */
    const pressed = (document: ReturnType<typeof dimer>["document"], point: { x: number; y: number }) => {
      const target = nativeMoleculeCanvasHoverTarget(document, point);
      return nativeLabelPressTarget(document.pages[0]!, point, target, STORED_MODEL_HIT_SCREEN_PX) ?? (target?.kind === "bond" ? target : undefined);
    };
    const middleOf = (molecule: MoleculeObject, bondId: string) => {
      const bond = molecule.bonds.find(({ id }) => id === bondId)!;
      const [from, to] = [bond.fromAtomId, bond.toAtomId].map(id => molecule.atoms.find(atom => atom.id === id)!);
      return { x: (from!.x + to!.x) / 2, y: (from!.y + to!.y) / 2 };
    };

    it("reaches its N, not the hydrogen bond, wherever the H stands on the bond's middle: an acetamide dimer, level, 1.5 bond lengths, turned by every degree", () => {
      // The H of an NH2 turns to its acceptor and stands on the line, with its count behind it, so at some turns the atoms' middle lies on
      // a letter of "H2". The rule that the middle of a bond between two labels stays the bond's is for a bond whose middle can be seen.
      let onMiddle = 0, onLetters = 0;
      for (let degrees = 0; degrees < 360; degrees++) {
        const { document, molecule, donors, bonds } = dimer(1.5, degrees);
        const boxes = nativeAtomLabelPressBoxes(molecule);
        donors.forEach((donor, index) => {
          for (const letter of hydrogenPoints(molecule, donor)) {
            // Beyond the atom's round target: a press on the letter, which only a drawn letter's box holds.
            const atom = molecule.atoms.find(({ id }) => id === donor)!;
            if (Math.hypot(letter.x - atom.x, letter.y - atom.y) <= 8) continue;
            if (atomLabelAtPoint(boxes, letter)?.atomId !== donor || !atomLabelAtPoint(boxes, letter)?.drawn) continue;
            onLetters++;
            const middle = middleOf(molecule, bonds[index]!);
            if (Math.hypot(letter.x - middle.x, letter.y - middle.y) <= 3) onMiddle++;
            expect(pressed(document, letter), `${degrees}: a press on the H of ${donor}`).toMatchObject({ kind: "atom", atomId: donor });
          }
        });
      }
      expect(onLetters).toBeGreaterThan(5000);
      // The setup is met: at some turns the H's letter does stand on the middle of its hydrogen bond.
      expect(onMiddle).toBeGreaterThan(5);
    });

    it("still changes the hydrogen bond on its dashes, wherever no letter is", () => {
      let dashes = 0;
      for (let degrees = 0; degrees < 360; degrees += 3) {
        const { document, molecule, bonds } = dimer(1.5, degrees);
        const boxes = nativeAtomLabelPressBoxes(molecule);
        for (const id of bonds) {
          const line = plannedBondStrokes(molecule).find(stroke => stroke.bondId === id)!;
          const middle = { x: (line.x1 + line.x2) / 2, y: (line.y1 + line.y2) / 2 };
          // The middle of the line that shows, between the two labels and off every letter.
          if (Math.hypot(line.x2 - line.x1, line.y2 - line.y1) < 4 || atomLabelAtPoint(boxes, middle)?.drawn) continue;
          dashes++;
          expect(pressed(document, middle), `${degrees}: a press on the dashes of ${id}`).toMatchObject({ kind: "bond", bondId: id });
        }
      }
      expect(dashes).toBeGreaterThan(100);
    });
  });

  describe("a six-membered ring closed early, up to 11 degrees off", () => {
    const errors = [0, 3, -3, 6, -6, 9, -9, 11, -11];
    /** The open ring and an N-methyl whose N is hydrogen-bonded to ring atom `holder`, `turn` off straight outward; without `holder`, to nothing. */
    const heldRing = (tilt: number, holder?: number, turn = 0) => {
      const ring = Array.from({ length: 6 }, (_, index) => polar(origin, tilt + index * 60, L));
      const n = polar(ring[holder ?? 0]!, tilt + (holder ?? 0) * 60 + turn, 1.4 * L);
      const d = drawing("CCCCCCCNC", [...ring, polar(n, tilt + 180, 200), n, polar(n, tilt + (holder ?? 0) * 60 + turn, L)]);
      const atoms = d.atoms.filter((_, index) => index !== 6), ids = new Set(atoms.map(({ id }) => id));
      const bonds = d.molecule.bonds.filter(bond => ids.has(bond.fromAtomId) && ids.has(bond.toAtomId));
      return { d, molecule: { ...d.molecule, atoms, bonds: holder === undefined ? bonds
        : [...bonds, { id: "hb", fromAtomId: atoms[6]!.id, toAtomId: atoms[holder]!.id, order: "hydrogen" as const }] } };
    };

    it("where a ring atom holds a hydrogen bond to another molecule: one bond closes it and the hydrogen bond stays", () => {
      for (const tilt of [0, 11, 20, 33]) for (const holder of [0, 2, 5]) for (const turn of [0, 30, -30]) {
        const { d, molecule } = heldRing(tilt, holder, turn);
        for (const from of [0, 5]) for (const reach of [0.4, 0.6, 0.8]) for (const error of errors) {
          const source = molecule.atoms[from]!, end = molecule.atoms[5 - from]!, name = `turned ${tilt}, held at ${holder} by ${turn}, from ${from} at ${reach}, ${error} off`;
          const point = polar(source, Math.atan2(end.y - source.y, end.x - source.x) * 180 / Math.PI + error, reach * L);
          expect(growth({ ...d, molecule, atoms: molecule.atoms }, from, point), name).toMatchObject({ targetAtomId: end.id, newAtomPoint: { x: end.x, y: end.y }, existingBond: undefined });
          if (reach !== 0.6) continue;
          const after = release(d, molecule, from, point, { placementAltKey: false });
          expect(after.atoms, name).toHaveLength(8);
          expect(after.bonds, name).toEqual([...molecule.bonds, expect.objectContaining({ fromAtomId: source.id, toAtomId: end.id, order: "single" })]);
        }
      }
    });

    it("where a hydrogen bond joins the two ends: the drag is that bond's, and draws no atom beside it", () => {
      const wrong: string[] = [];
      for (const tilt of [0, 7, 11, 20, 33]) {
        const { d, molecule: open } = heldRing(tilt);
        const molecule: MoleculeObject = { ...open, bonds: [...open.bonds, { id: "x", fromAtomId: open.atoms[5]!.id, toAtomId: open.atoms[0]!.id, order: "hydrogen" }] };
        for (const from of [0, 5]) for (const reach of [0.4, 0.6, 0.8]) for (const error of errors) {
          const source = molecule.atoms[from]!, end = molecule.atoms[5 - from]!;
          const plan = growth({ ...d, molecule, atoms: molecule.atoms }, from, polar(source, Math.atan2(end.y - source.y, end.x - source.x) * 180 / Math.PI + error, reach * L));
          if (plan?.existingBond?.bondId !== "x" || plan.targetAtomId !== end.id) wrong.push(`turned ${tilt}, from ${from} at ${reach}, ${error} off: ${plan?.targetAtomId ?? "new atom"}`);
        }
      }
      expect(wrong).toEqual([]);
    });
  });

  it("off an sp end whose straight direction a hydrogen bond takes, a drag goes where it goes off an sp3 one", () => {
    const wrong: string[] = [];
    let connected = 0;
    for (const off of [-8, -4, 0, 4, 8]) for (let at = -150; at <= 150; at += 15) {
      if (Math.abs(at - off) < 12) continue;
      const d = drawing("CNOC", [polar(origin, 180, L), origin, polar(origin, off, 1.4 * L), polar(origin, at, L)]);
      const [c, n, o, x] = d.atoms;
      const withBond = (order: MoleculeBond["order"]): MoleculeObject => ({ ...d.molecule, bonds: [
        { id: "cn", fromAtomId: c!.id, toAtomId: n!.id, order }, { id: "hb", fromAtomId: n!.id, toAtomId: o!.id, order: "hydrogen" }] });
      for (let aim = -165; aim <= 165; aim += 0.7) {
        const point = polar(origin, aim, 0.6 * L);
        const [sp, sp3] = (["triple", "single"] as const).map(order => growth({ ...d, molecule: withBond(order) }, 1, point));
        if (goes(sp) !== goes(sp3)) wrong.push(`partner at ${off}, atom at ${at}, aim ${aim.toFixed(1)}: ${goes(sp)} against ${goes(sp3)}`);
        if (sp?.targetAtomId === x!.id) connected += 1;
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(connected).toBeGreaterThan(500);
  }, 60_000);
});

describe("joining two molecules that hold hydrogen bonds, dashed single bonds and arrows", () => {
  const kinds: Array<Pick<MoleculeBond, "order" | "display">> = [
    { order: "hydrogen" }, { order: "single", display: { bondStyle: "dashed-single" } }, { order: "single", display: { bondStyle: "dashed", dativeArrow: true } }
  ];
  const chemistryOf = ({ structure, structureFormat, chemistry }: MoleculeObject) => ({ structure, structureFormat, chemistry });

  it("sweep: the release makes what the preview shows, and every other bond comes through with its kind and direction", () => {
    let seed = 11;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const did = { joined: 0, closed: 0, grown: 0, edited: 0 };
    for (let trial = 0; trial < 900; trial += 1) {
      const source = { x: 300, y: 300 };
      const about = () => polar(source, random() * 360, (0.4 + random() * 1.2) * 22);
      /** `smiles` with its second bond one of the three, turned around at random, and stored as the canvas stores it. */
      const special = (smiles: string, points: Array<{ x: number; y: number }>, id: string): MoleculeObject => {
        const drawn = drawing(smiles, points).molecule;
        const bonds = drawn.bonds.map((bond, index): MoleculeBond => index !== 1 ? bond : { id: bond.id, ...kinds[Math.floor(random() * 3)]!,
          ...(random() < 0.5 ? { fromAtomId: bond.fromAtomId, toAtomId: bond.toAtomId } : { fromAtomId: bond.toAtomId, toAtomId: bond.fromAtomId }) });
        return { ...refreshNativeSingleBondGraph(drawn, drawn.atoms, bonds), id };
      };
      const first = special("CNON", [source, about(), about(), about()], "host"), second = special("CNCO", [about(), about(), about(), about()], "other");
      const empty = createPhase4Document("two molecules"), pageId = empty.pages[0]!.id;
      const document = applyPatches(empty, [first, second].map(object => ({ op: "addObject" as const, pageId, object })));
      const page = document.pages[0]!;
      const from = Math.floor(random() * 3), sourceId = first.atoms[from]!.id;
      const point = polar(first.atoms[from]!, random() * 360, (0.3 + random() * 1.5) * 22);
      const options = { placementAltKey: random() < 0.5 }, name = `trial ${trial}`;
      const shown = previewNativeMoleculeFreeformBondGrowth(first, sourceId, point, page.width, page.height, options, page.objects);
      const { document: after } = nativeFreeformSingleBondToolAtPoint(document, first.id, sourceId, point, options);
      if (!shown) continue;
      did[shown.existingBond ? "edited" : shown.otherMoleculeTarget ? "joined" : shown.targetAtomId ? "closed" : "grown"] += 1;
      // The window edits the bond the preview names and never releases there.
      if (shown.existingBond) continue;
      const [left, ...rest] = after.pages[0]!.objects as MoleculeObject[];
      const olds = shown.otherMoleculeTarget ? [first, second] : [first];
      expect(rest, name).toEqual(shown.otherMoleculeTarget ? [] : [second]);
      // The new bond, last in the list, from the source to where the preview ended.
      const ends = (molecule: MoleculeObject, bond: MoleculeBond) => [bond.fromAtomId, bond.toAtomId].map(id => {
        const { element, x, y } = molecule.atoms.find(atom => atom.id === id)!;
        return { element, x, y };
      });
      expect(ends(left!, left!.bonds.at(-1)!), name).toMatchObject([{ x: first.atoms[from]!.x, y: first.atoms[from]!.y }, shown.newAtomPoint]);
      const drawn = (molecule: MoleculeObject, bonds: MoleculeBond[]) => bonds.map(bond => ({ order: bond.order, display: bond.display, ends: ends(molecule, bond) }));
      expect(drawn(left!, left!.bonds.slice(0, -1)), name).toEqual(olds.flatMap(old => drawn(old, old.bonds)));
      // The stored text and formula are those of the drawing, and of the drawing chemistry reads.
      expect(chemistryOf(left!), name).toEqual(chemistryOf(refreshNativeSingleBondGraph(left!, left!.atoms, left!.bonds)));
      const read = left!.bonds.filter(bond => bond.order !== "hydrogen").map(bond => bond.display?.bondStyle === "dashed-single" ? { ...bond, display: undefined } : bond);
      expect(chemistryOf(left!), name).toEqual(chemistryOf(refreshNativeSingleBondGraph(left!, left!.atoms, read)));
    }
    for (const [name, count] of Object.entries(did)) expect(count, name).toBeGreaterThan(30);
  });

  describe("by a drag from either molecule or from empty page", () => {
    const at = (x: number, y: number) => ({ x: 300 + x, y: 300 + y });
    /** The three drags onto atom `onto` of `first` from straight below: it to a methanol, that methanol to it, and a bond begun on empty page. */
    const drags = (first: MoleculeObject, onto: number, options: Parameters<typeof nativeSingleBondPlacementDrag>[5] = {}) => {
      const target = first.atoms[onto]!, carbon = { x: target.x, y: target.y + 22 };
      const other = { ...drawing("CO", [carbon, { x: carbon.x, y: carbon.y + 22 }]).molecule, id: "methanol" };
      const empty = createPhase4Document("stored text"), pageId = empty.pages[0]!.id;
      const page = (objects: MoleculeObject[]) => applyPatches(empty, objects.map(object => ({ op: "addObject" as const, pageId, object })));
      const refusals: Array<string | undefined> = [];
      const freeform = (objects: MoleculeObject[], from: string, to: { x: number; y: number }) => {
        let refusal: string | undefined;
        const { document } = nativeFreeformSingleBondToolAtPoint(page(objects), objects[0]!.id, from, to, { ...options, placementAltKey: false, onRefusal: reason => { refusal = reason; } });
        refusals.push(refusal);
        return document;
      };
      const start = page([first]), pressed = applySingleBondToolAtPoint(start, carbon);
      const placed = nativeSingleBondPlacementDrag(pressed, (pressed.pages[0]!.objects.at(-1) as MoleculeObject).id, carbon, target, false, { ...options, startDocument: start });
      expect(placed.target).toEqual({ moleculeId: first.id, atomId: target.id });
      const documents = [freeform([first, other], target.id, carbon), freeform([other, first], other.atoms[0]!.id, target), placed.document];
      return { molecules: documents.map(document => document.pages[0]!.objects as MoleculeObject[]), refusals: [...refusals, placed.refusal] };
    };
    const built = (atoms: Array<[id: string, element: string, x: number, y: number]>, bonds: MoleculeBond[]) => {
      const { molecule } = drawing("C", [at(0, 0)]);
      const placed = atoms.map(([id, element, x, y]) => ({ id, element, ...at(x, y), formalCharge: 0 }));
      return { ...refreshNativeSingleBondGraph(molecule, placed, bonds), id: "held" };
    };

    it("a stored text that read the hydrogen bond as a real one never survives the join", () => {
      // 2-Aminoethenol with the ring text release 1.2.5 could store for its O...N hydrogen bond.
      const sound = built([["a", "O", 0, 0], ["b", "N", 34, 0], ["c", "C", 6, -21], ["d", "C", 28, -21]], [
        { id: "ac", fromAtomId: "a", toAtomId: "c", order: "single" }, { id: "cd", fromAtomId: "c", toAtomId: "d", order: "double" },
        { id: "db", fromAtomId: "d", toAtomId: "b", order: "single" }, { id: "x", fromAtomId: "a", toAtomId: "b", order: "hydrogen" }]);
      const wrong = drags({ ...sound, structure: "C1=CON1" }, 1), right = drags(sound, 1);
      expect(right.refusals).toEqual([undefined, undefined, undefined]);
      expect(wrong.molecules).toEqual(right.molecules);
      expect(right.molecules.map(([molecule]) => [molecule!.chemistry?.formula, molecule!.bonds.filter(bond => bond.order === "hydrogen").length]))
        .toEqual([["C3H7NO2", 1], ["C3H7NO2", 1], ["C3H7NO", 1]]);
    });

    it("the double bond of unknown geometry stores the text it stores without the hydrogen bond, and beside an arrow answers as beside an old dashed bond", () => {
      const pair = (elements: [string, string], bond: Pick<MoleculeBond, "order" | "display"> | undefined) => built(
        [["a", "C", 0, 0], ["b", elements[0], 0, -22], ["c", elements[1], 30, -22], ["d", "C", 30, -44]], [
          { id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" }, { id: "cd", fromAtomId: "c", toAtomId: "d", order: "single" },
          ...(bond ? [{ id: "x", fromAtomId: "b", toAtomId: "c", ...bond }] : [])]);
      const either = (molecule: MoleculeObject) => {
        const { molecules, refusals } = drags(molecule, 0, { bondOrder: "double", bondStereo: "either" });
        return { refusals, texts: molecules.map(objects => objects.map(({ structure, structureFormat, chemistry }) => ({ structure, structureFormat, chemistry }))) };
      };
      const held = either(pair(["O", "N"], { order: "hydrogen" }));
      expect(held).toEqual(either(pair(["O", "N"], undefined)));
      expect(held.refusals).toEqual([undefined, undefined, undefined]);
      expect(held.texts.map(([first]) => first!.structureFormat)).toEqual(["molfile-v2000", "molfile-v2000", "molfile-v2000"]);
      const dashed = { bondStyle: "dashed" } as const;
      // The V2000 refusal names an arrow "dative bond" and an old dashed one "dative (dashed) bond"; all else is alike.
      // Iron, not zinc: a dative bond to zinc is left out of the stored text on purpose (`withoutZincDativeBonds`), so nothing is refused beside it.
      const arrow = either(pair(["N", "Fe"], { order: "single", display: { ...dashed, dativeArrow: true } }));
      const old = either(pair(["N", "Fe"], { order: "single", display: dashed }));
      expect(arrow.texts).toEqual(old.texts);
      expect(arrow.refusals.map(text => text?.replace("1 dative bond", "1 dative (dashed) bond"))).toEqual(old.refusals);
      expect(arrow.refusals[0]).toContain("1 dative bond written as plain single");
    });

    describe("beside zinc, an arrow and an old dashed bond to it", () => {
      const dashed = { bondStyle: "dashed" } as const;
      const variants = [["an arrow", { ...dashed, dativeArrow: true }], ["an old dashed bond", dashed]] as const;
      // A methane-like chain C-N→Zn-C, its N→Zn bond as given.
      const nitrogenToZinc = (display: NonNullable<MoleculeBond["display"]>) => built(
        [["a", "C", 0, 0], ["b", "N", 0, -22], ["c", "Zn", 30, -22], ["d", "C", 30, -44]], [
          { id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" }, { id: "cd", fromAtomId: "c", toAtomId: "d", order: "single" },
          { id: "x", fromAtomId: "b", toAtomId: "c", order: "single", display }]);
      /** The bond between the nitrogen and the zinc of `molecule`, by what it joins, with how it is drawn. */
      const bondOf = (molecule: MoleculeObject) => {
        const element = (id: string) => molecule.atoms.find(atom => atom.id === id)!.element;
        const found = molecule.bonds.filter(bond => [element(bond.fromAtomId), element(bond.toAtomId)].sort().join() === "N,Zn");
        expect(found).toHaveLength(1);
        const bond = found[0]!;
        return { ends: [element(bond.fromAtomId), element(bond.toAtomId)], order: bond.order, display: bond.display };
      };
      const documentOf = (objects: MoleculeObject[]) => {
        const empty = createPhase4Document("zinc"), pageId = empty.pages[0]!.id;
        return applyPatches(empty, objects.map(object => ({ op: "addObject" as const, pageId, object })));
      };
      /** The V2000 or V3000 text's atoms' elements and its bonds as [type, from element, to element], read here. */
      const v2000 = (text: string) => {
        const lines = text.split(/\r?\n/), [atoms, bonds] = [Number(lines[3]!.slice(0, 3)), Number(lines[3]!.slice(3, 6))];
        const elements = lines.slice(4, 4 + atoms).map(line => line.slice(31, 34).trim());
        return lines.slice(4 + atoms, 4 + atoms + bonds).map(line => {
          const [from, to, type] = [Number(line.slice(0, 3)), Number(line.slice(3, 6)), Number(line.slice(6, 9))];
          return { type, ends: [elements[from - 1]!, elements[to - 1]!] };
        });
      };
      const v3000 = (text: string) => {
        const rows = text.split(/\r?\n/).map(line => line.trim().split(/\s+/));
        const elements = rows.filter(row => row[0] === "M" && row[1] === "V30" && /^\d+$/.test(row[2]!) && /^[A-Z][a-z]?$/.test(row[3] ?? "")).map(row => row[3]!);
        const bonds = rows.filter(row => row[0] === "M" && row[1] === "V30" && /^\d+$/.test(row[2]!) && /^\d+$/.test(row[3] ?? "") && /^\d+$/.test(row[4] ?? "") && /^\d+$/.test(row[5] ?? ""));
        return bonds.map(row => ({ type: Number(row[3]), ends: [elements[Number(row[4]) - 1]!, elements[Number(row[5]) - 1]!] }));
      };
      const toZinc = (ends: readonly string[]) => ends.includes("N") && ends.includes("Zn");

      it.each(variants)("%s: nothing is refused, the double bond is open, the bond stays as drawn and the stored V2000 text has no line for it", (_, display) => {
        const molecule = nitrogenToZinc(display);
        const drawn = bondOf(molecule);
        expect(drawn).toEqual({ ends: ["N", "Zn"], order: "single", display });
        const { molecules, refusals } = drags(molecule, 0, { bondOrder: "double", bondStereo: "either" });
        expect(refusals).toEqual([undefined, undefined, undefined]);
        for (const objects of molecules) {
          const joined = objects.find(object => object.atoms.some(atom => atom.element === "Zn"))!;
          // The new double bond is open: drawn as of unknown geometry.
          expect(joined.bonds.filter(bond => bond.order === "double").map(bond => bond.stereo)).toEqual(["either"]);
          expect(bondOf(joined)).toEqual(drawn);
          expect(joined.structureFormat).toBe("molfile-v2000");
          const stored = v2000(joined.structure!);
          expect(stored.filter(bond => toZinc(bond.ends)), "a line for the bond to zinc").toEqual([]);
          // Every other bond of the drawing is there.
          expect(stored).toHaveLength(joined.bonds.length - 1);
        }
      });

      it("an arrow: no way out takes the stored text for the drawing, and V2000 says what it wrote plain", () => {
        const molecule = nitrogenToZinc({ ...dashed, dativeArrow: true });
        const { molecules } = drags(molecule, 0, { bondOrder: "double", bondStereo: "either" });
        for (const objects of molecules) {
          const document = documentOf(objects);
          const joined = objects.find(object => object.atoms.some(atom => atom.element === "Zn"))!;
          // MOL V3000: the bond is there as type 9, from the nitrogen to the zinc.
          const warnings3000: string[] = [];
          const bonds3000 = v3000(copyAsMolfile(document, "v3000", warnings3000)!);
          expect(bonds3000.filter(bond => toZinc(bond.ends))).toEqual([{ type: 9, ends: ["N", "Zn"] }]);
          // CDXML: written as a dative bond.
          expect(exportPhase4Cdxml(document).contents).toContain('Order="dative"');
          // Saved and read again: the same bonds.
          const reread = parseDocument(JSON.parse(serializeDocument(document))).pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
          expect(reread.map(object => object.bonds)).toEqual(objects.map(object => object.bonds));
          expect(bondOf(reread.find(object => object.id === joined.id)!)).toEqual(bondOf(joined));
          // MOL V2000 has no dative bond: written as a plain single one, and said so.
          const warnings2000: string[] = [];
          const bonds2000 = v2000(copyAsMolfile(document, "v2000", warnings2000)!);
          expect(bonds2000.filter(bond => toZinc(bond.ends))).toEqual([{ type: 1, ends: expect.arrayContaining(["N", "Zn"]) }]);
          expect(warnings2000.some(warning => warning.includes("1 dative bond written as plain single")), warnings2000.join("; ")).toBe(true);
        }
      });
    });
  });
});

describe("a freeform bond drag in a crowded molecule", () => {
  const center = { x: 300, y: 300 };
  const gap = (left: { x: number; y: number }, right: { x: number; y: number }) => Math.hypot(left.x - right.x, left.y - right.y);
  const angle = (from: { x: number; y: number }, to: { x: number; y: number }) => Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
  const turned = (points: ReadonlyArray<{ x: number; y: number }>, turn: number) =>
    points.map(point => polar(center, angle(center, point) + turn, gap(center, point)));
  const depicted = (smiles: string) =>
    getSelectedMolecule(insertSmilesMolecule(createPhase4Document("crowded"), center, depictSmiles2D(smiles), smiles))!.atoms;
  const neighborsOf = (d: ReturnType<typeof drawing>, from: number) => d.molecule.bonds.flatMap(({ fromAtomId, toAtomId }) => {
    const id = d.atoms[from]!.id;
    return fromAtomId === id ? [toAtomId] : toAtomId === id ? [fromAtomId] : [];
  });
  /** Midway between two bonds of atom `from`, in the gap with the fewest atoms about its end: not the inside of a ring. */
  const outward = (d: ReturnType<typeof drawing>, from: number) => {
    const source = d.atoms[from]!;
    const bonds = neighborsOf(d, from).map(id => angle(source, d.atoms.find(atom => atom.id === id)!)).sort((left, right) => left - right);
    const around = (degrees: number) => d.atoms.filter(atom => gap(atom, polar(source, degrees, 22)) < 1.1 * 22).length;
    return bonds.map((degrees, index) => (degrees + (bonds[index + 1] ?? bonds[0]! + 360)) / 2)
      .sort((left, right) => around(left) - around(right))[0]!;
  };
  /** The drag draws a new bond, within the snap's half step of where it was aimed. */
  const expectNewBond = (d: ReturnType<typeof drawing>, from: number, aim: number, name: string) => {
    for (const reach of [0.4, 0.6, 0.8, 1]) for (const placementAltKey of [false, true]) {
      const plan = growth(d, from, polar(d.atoms[from]!, aim, reach * 22), { placementAltKey })!;
      const label = `${name} from ${from} at ${reach}, option ${placementAltKey}`;
      expect(plan, label).toBeDefined();
      expect([plan.targetAtomId, plan.existingBond, plan.otherMoleculeTarget], label).toEqual([undefined, undefined, undefined]);
      expect(gap(plan.newAtomPoint, polar(d.atoms[from]!, aim, 22)) / 22, label).toBeLessThan(0.131);
    }
  };

  it.each([
    ["benzene", "c1ccccc1", 0], ["naphthalene", "c1ccc2ccccc2c1", 2], ["phenanthrene", "c1ccc2c(c1)ccc1ccccc12", 4]
  ] as const)("straight outward from every carbon of %s, between two rings too, is a new bond", (name, smiles, fused) => {
    const points = depicted(smiles);
    for (let turn = 0; turn <= 45; turn += 2.5) {
      const d = drawing(smiles, turned(points, turn));
      expect(d.atoms.filter((_, from) => neighborsOf(d, from).length === 3)).toHaveLength(fused);
      for (let from = 0; from < d.atoms.length; from += 1) expectNewBond(d, from, outward(d, from), `${name} turned ${turn}`);
    }
  });

  it("from either end of a zigzag chain, in both 120-degree directions, is a new bond", () => {
    const step = 22 * Math.cos(Math.PI / 6);
    const points = Array.from({ length: 6 }, (_, index) => ({ x: 300 + index * step, y: 300 - (index % 2) * 11 }));
    for (let turn = 0; turn <= 45; turn += 2.5) {
      const d = drawing("CCCCCC", turned(points, turn));
      for (const [from, next] of [[0, 1], [5, 4]] as const) for (const side of [120, -120]) {
        expectNewBond(d, from, angle(d.atoms[from]!, d.atoms[next]!) + side, `zigzag turned ${turn}, ${side}`);
      }
    }
  });

  it("sweep: no drag draws a second bond between two atoms", () => {
    let seed = 13;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const twice: string[] = [], did = { edited: 0, closed: 0, grown: 0 };
    for (const smiles of ["c1ccccc1", "c1ccc2ccccc2c1", "C1CC2CCC1C2", "CCCCCC"]) {
      const points = depicted(smiles);
      for (let trial = 0; trial < 400; trial += 1) {
        const d = drawing(smiles, turned(points, random() * 360));
        const from = Math.floor(random() * d.atoms.length), source = d.atoms[from]!;
        const point = polar(source, random() * 360, (0.25 + random() * 1.75) * 22), options = { placementAltKey: random() < 0.5 };
        const plan = growth(d, from, point, options);
        if (!plan) continue;
        const bonded = plan.targetAtomId !== undefined && neighborsOf(d, from).includes(plan.targetAtomId);
        const release = nativeFreeformSingleBondToolAtPoint(d.document, d.molecule.id, source.id, point, options).document;
        const pairs = getSelectedMolecule(release)!.bonds.map(bond => [bond.fromAtomId, bond.toAtomId].sort().join());
        // A drag onto a bonded atom names the bond there is, for the caller to edit, and draws nothing.
        if (new Set(pairs).size !== pairs.length || bonded !== (plan.existingBond !== undefined) || (bonded && release !== d.document)) {
          twice.push(`${smiles} ${trial}`);
        }
        did[bonded ? "edited" : plan.targetAtomId ? "closed" : "grown"] += 1;
      }
    }
    expect(twice).toEqual([]);
    for (const [name, count] of Object.entries(did)) expect(count, name).toBeGreaterThan(50);
  });
});

describe("the chain tool near existing bonds and atoms", () => {
  const origin = { x: 300, y: 300 };
  const anchored = (d: ReturnType<typeof drawing>, drag: { x: number; y: number } | undefined, options = {}, from = 0) => {
    const reasons: string[] = [];
    const source = d.atoms[from]!;
    const result = applyNativeChainTool(d.document, source, drag, { objectId: d.molecule.id, atomId: source.id },
      { onRefusal: reason => reasons.push(reason), ...options });
    const added = getSelectedMolecule(result)!.atoms.slice(d.atoms.length);
    return { result, reasons, added };
  };
  const direction = (from: { x: number; y: number }, to: { x: number; y: number }) =>
    Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
  /** The neighbor sits where a chain's first segment lands: 30 degrees to one side of a horizontal axis. */
  const crowded = () => drawing("CC", [origin, polar(origin, -30, 22)]);
  /** A five-carbon zigzag along `turn`, its even atoms on the axis. */
  const step = 22 * Math.cos(Math.PI / 6);
  const pentane = (turn = 0) => drawing("CCCCC", Array.from({ length: 5 }, (_, index) =>
    index % 2 === 0 ? polar(origin, turn, index * step) : polar(polar(origin, turn, (index - 1) * step), turn - 30, 22)));

  it("words the refusal for a bond and for an atom", () => {
    expect(nativeChainOverlapRefusal).toBe("The chain would lie on an existing bond or atom. Drag it in another direction.");
  });

  it("refuses a click whose segment lies on the bond: nothing changes and it says so", () => {
    const d = crowded();
    const { result, reasons } = anchored(d, undefined);
    expect(result).toBe(d.document);
    expect(reasons).toEqual([nativeChainOverlapRefusal]);
  });

  it.each([["a snapped", false], ["a free-angle", true]])("starts %s drag whose first segment lies on the bond to the other side", (_name, alt) => {
    const d = crowded();
    const { result, reasons, added } = anchored(d, polar(origin, 0, 60), { placementAltKey: alt });
    expect(reasons).toEqual([]);
    expect(added).toHaveLength(3);
    expect(direction(origin, added[0]!)).toBeCloseTo(30, 6);
    expect(added[1]).toMatchObject({ x: expect.closeTo(300 + 2 * step, 6), y: expect.closeTo(300, 6) });
    expect(getSelectedMolecule(result)!.bonds[0]!.order).toBe("single");
  });

  it("a click beside the bond, about 4 px from the neighbor, draws there; a drag aimed there starts to the other side", () => {
    const d = drawing("CC", [origin, polar(origin, -23, 25)]);
    const clicked = anchored(d, undefined);
    expect(clicked.reasons).toEqual([]);
    expect(clicked.added).toHaveLength(1);
    expect(clicked.added[0]).toMatchObject({ x: expect.closeTo(polar(origin, -30, 22).x, 6), y: expect.closeTo(polar(origin, -30, 22).y, 6) });
    const dragged = anchored(d, polar(origin, 0, 60), { placementAltKey: false });
    expect(dragged.reasons).toEqual([]);
    expect(direction(origin, dragged.added[0]!)).toBeCloseTo(30, 6);
  });

  it("counts a first segment within 11.5 degrees of a bond of any length as lying on it", () => {
    // The first segment leaves at -30 degrees; its end is far from the atom of a bond this long.
    for (const [degrees, first] of [[-19, 30], [-18, -30]] as const) {
      const { added } = anchored(drawing("CC", [origin, polar(origin, degrees, 44)]), polar(origin, 0, 60), { placementAltKey: false });
      expect(direction(origin, added[0]!), `bond at ${degrees}`).toBeCloseTo(first, 6);
    }
  });

  it("draws nothing where both sides collide: back over its own zigzag, and never a shorter chain", () => {
    const d = pentane();
    for (const reach of [2, 3, 4, 6]) for (const alt of [false, true]) {
      const { result, reasons } = anchored(d, polar(d.atoms[4]!, 180, reach * step), { placementAltKey: alt }, 4);
      expect(result, `${reach} segments`).toBe(d.document);
      expect(reasons).toEqual([nativeChainOverlapRefusal]);
    }
    // One segment fits beside the zigzag, on the side its own bond is not.
    expect(anchored(d, polar(d.atoms[4]!, 180, step), { placementAltKey: false }, 4).added).toHaveLength(1);
  });

  it("does not take the other side where the page edge would cut the chain shorter", () => {
    // Down the page and a little to the left: the first of three segments lies on the bond, and the third
    // of the other side's falls off the left edge.
    const at = { x: 14, y: 300 };
    const d = drawing("CC", [at, polar(at, 65, 22)]);
    expect(anchored(drawing("CC", [at, polar(at, -90, 22)]), polar(at, 95, 60), { placementAltKey: true }).added).toHaveLength(3);
    const { result, reasons } = anchored(d, polar(at, 95, 60), { placementAltKey: true });
    expect(result).toBe(d.document);
    expect(reasons).toEqual([nativeChainOverlapRefusal]);
  });

  it("checks a flexible chain along its whole path and refuses it, for it has no other side", () => {
    const path = [origin, polar(origin, 0, 60), { x: 360, y: 360 }, { x: 300, y: 360 }];
    const flexible = (d: ReturnType<typeof drawing>, points = path) => anchored(d, points.at(-1), { pathPoints: points, placementAltKey: false });
    const neighbor = polar(origin, 150, 22);
    const free = flexible(drawing("CC", [origin, neighbor]));
    expect(free.reasons).toEqual([]);
    expect(free.added.length).toBeGreaterThan(5);
    // The same path once its sixth atom would land 4 px from an atom of the molecule, and once 5 px from it.
    for (const [miss, refused] of [[4, true], [5, false]] as const) {
      const d = drawing("CCC", [origin, neighbor, polar(free.added[5]!, 70, miss)]);
      const { result, reasons } = flexible(d);
      expect(reasons, `${miss} px`).toEqual(refused ? [nativeChainOverlapRefusal] : []);
      expect(result === d.document, `${miss} px`).toBe(refused);
    }
    // A path along the bond: the first segment lies on it.
    const along = flexible(crowded());
    expect(along.reasons).toEqual([nativeChainOverlapRefusal]);
  });

  it("refuses a click that would put its atom on one the source is not bonded to", () => {
    // The click's segment leaves at -30 degrees, onto the other end of the open ring.
    const d = openRing(90);
    const { result, reasons } = anchored(d, undefined);
    expect(result).toBe(d.document);
    expect(reasons).toEqual([nativeChainOverlapRefusal]);
    expect(anchored(openRing(30), undefined).added).toHaveLength(1);
  });

  describe("a flexible chain whose path comes back on itself", () => {
    const L = 22;
    type Points = Array<{ x: number; y: number }>;
    /** The chain off an atom (its own bond goes to `end`) and the one begun on empty page; the drag shows what it leaves. */
    const draw = (path: Points, end = polar(path[0]!, 180, L)) => [true, false].map(onAtom => {
      // Begun on empty page, the other molecule is a short bond far from the chain: a bond from the press point to (700, 500)
      // would make it a press on an atom, and a page-wide bond would lie across the chain.
      const d = onAtom ? drawing("CC", [path[0]!, end]) : drawing("CC", [{ x: 700, y: 500 }, { x: 700 + L, y: 500 }]);
      const [shown, left] = [true, false].map(preview => {
        const options = { pathPoints: path, placementAltKey: false, preview };
        const result = onAtom ? anchored(d, path.at(-1), options)
          : { result: applyNativeChainTool(d.document, path[0]!, path.at(-1), undefined, options), reasons: [] };
        const molecule = result.result === d.document ? undefined : getSelectedMolecule(result.result)!;
        return { reasons: result.reasons, chain: (molecule?.atoms ?? []).slice(onAtom ? 2 : 0).map(({ x, y }) => ({ x, y })) };
      });
      expect(shown).toEqual(left);
      return { reasons: left!.reasons, chain: onAtom ? [path[0]!, ...left!.chain] : left!.chain };
    });
    const line = (from: number, to: number): Points => Array.from({ length: Math.abs(to - from) + 1 }, (_, index) =>
      ({ x: 300 + from + Math.sign(to - from) * index, y: 300 }));

    it("goes on from the atom it came back to", () => {
      // The third atom would lie 0.07 px from the first.
      for (const { reasons, chain } of draw([origin, { x: 338, y: 300 }, { x: 328, y: 283 }])) {
        expect(reasons).toEqual([]);
        expect(chain).toHaveLength(2);
        expect(chain[1]).toMatchObject({ x: expect.closeTo(300 + step, 6), y: expect.closeTo(289, 6) });
      }
    });

    it("loses only its end when the pointer backs up, and grows again when it goes on", () => {
      const out = line(0, 6 * step);
      for (const { chain } of draw(out)) expect(chain).toHaveLength(7);
      for (const { reasons, chain } of draw([...out, ...line(6 * step, 4 * step)])) {
        expect(reasons).toEqual([]);
        expect(chain).toEqual(draw(line(0, 4 * step))[1]!.chain);
      }
      for (const { chain } of draw([...out, ...line(6 * step, 4 * step), ...line(4 * step, 9 * step)])) {
        expect(chain).toHaveLength(10);
        expect(closest(chain)).toBeCloseTo(1, 6);
      }
    });

    it("stops one atom short of its start when it comes round in a loop", () => {
      const round = Array.from({ length: 73 }, (_, index) => polar({ x: 300, y: 360 }, -90 + index * 5, 60));
      let stopped = 0;
      for (let radius = 40; radius <= 80; radius += 1) {
        const loop = round.map(point => ({ x: 300 + (point.x - 300) * radius / 60, y: 300 + (point.y - 300) * radius / 60 }));
        // The bond the chain grows off points away from the loop.
        for (const { chain } of draw(loop, polar(loop[0]!, -90, L))) {
          expect(chain.length, `${radius}`).toBeGreaterThan(2 * Math.PI * radius / step - 3);
          expect(closest(chain, 2), `${radius}`).toBeGreaterThan(0.2);
          if (closest([chain[0]!, chain.at(-1)!]) < 1.2) stopped += 1;
        }
      }
      expect(stopped).toBeGreaterThan(0);
    });

    /** `corners` walked in straight lines with a pointer sample every `pitch` px, or only at the corners. */
    const walk = (corners: Points, pitch?: number): Points => corners.flatMap((corner, index) => {
      const from = corners[index - 1];
      const count = from && pitch ? Math.ceil(Math.hypot(corner.x - from.x, corner.y - from.y) / pitch) : 1;
      return Array.from({ length: count }, (_, at) => from
        ? { x: from.x + (corner.x - from.x) * (at + 1) / count, y: from.y + (corner.y - from.y) * (at + 1) / count } : corner);
    });

    it.each([
      ["triangle", -120, (size: number, side: number): Points => [origin, polar(origin, 0, size), polar(origin, 60 * side, size), origin]],
      ["square", -120, (size: number, side: number): Points => [origin, polar(origin, 0, size), polar(polar(origin, 0, size), 90 * side, size), polar(origin, 90 * side, size), origin]],
      ["circle", -90, (size: number, side: number): Points => Array.from({ length: 49 }, (_, index) => polar(polar(origin, 90 * side, size / 2), (index * 7.5 - 90) * side, size / 2))],
      ["figure eight", 135, (size: number, side: number): Points => Array.from({ length: 97 }, (_, index) =>
        ({ x: 300 + size * (1 - Math.cos(index * Math.PI / 48)), y: 300 + side * size / 2 * Math.sin(index * Math.PI / 24) }))]
    ] as const)("keeps the chain that comes round in a %s, one atom short of the ring", (_name, away, shape) => {
      for (const side of [1, -1]) for (let size = 48; size <= 140; size += 2) for (const pitch of [undefined, 3]) {
        const corners = shape(size, side), path = walk(corners, pitch);
        const steps = corners.slice(1).reduce((sum, corner, index) => sum + Math.hypot(corner.x - corners[index]!.x, corner.y - corners[index]!.y), 0) / step;
        for (const { reasons, chain } of draw(path, polar(origin, side * away, L))) {
          const name = `${size} side ${side} every ${pitch}`;
          expect(reasons, name).toEqual([]);
          expect(closest(chain, 2), name).toBeGreaterThan(0.2);
          // Only a sharp corner, where the chain folds back on itself, costs it atoms.
          expect(chain.length, name).toBeGreaterThan(steps / 2);
          if (chain.length > steps - 1) continue;
          const last = chain.at(-1)!;
          expect(Math.min(...chain.slice(0, -4).map(atom => Math.hypot(atom.x - last.x, atom.y - last.y))) / L, name).toBeLessThan(1.5);
        }
      }
    });

    it("takes atoms off the end when the pointer backs up beside its way out, and all of them back at the start", () => {
      const out = 8 * step;
      for (const side of [-3, 0, 3]) for (const pitch of [undefined, 3]) for (const back of [2, 4, 6, 8]) {
        const path = walk([origin, { x: 300 + out, y: 300 }, { x: 300 + out, y: 300 + side }, { x: 300 + out - back * step, y: 300 + side }], pitch);
        for (const { chain } of draw(path)) expect(Math.max(1, chain.length), `${back} back, ${side} px beside, every ${pitch}`).toBe(9 - back);
      }
      // Half a bond length beside, to the side where the chains meet.
      const beside = walk([origin, { x: 300 + out, y: 300 }, { x: 300 + out, y: 289 }, { x: 300 + 2 * step, y: 289 }], 3);
      for (const { chain } of draw(beside)) expect(chain).toHaveLength(2);
    });

    it("sweep: no two atoms of it lie within 20% of a bond length of each other, on any path", () => {
      let seed = 7, shorter = 0;
      const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (let trial = 0; trial < 400; trial += 1) {
        const path: Points = [{ x: 400, y: 400 }];
        let heading = random() * 360, length = 0;
        for (let leg = 0; leg < 12; leg += 1) {
          heading += (random() - 0.5) * 360;
          const reach = 10 + random() * 40;
          for (let at = 2; at <= reach; at += 2) path.push(polar(path.at(-1)!, heading, 2));
          length += Math.floor(reach / 2) * 2;
        }
        const [, { chain }] = draw(path) as [unknown, { chain: Points }];
        if (chain.length < Math.round(length / step) + 1) shorter += 1;
        if (chain.length === 0) continue;
        expect(closest(chain, 2), `trial ${trial}`).toBeGreaterThan(0.2);
        for (let index = 1; index < chain.length; index += 1) expect(closest(chain.slice(index - 1, index + 1))).toBeCloseTo(1, 6);
      }
      expect(shorter).toBeGreaterThan(50);
    });
  });

  it("sweep: no chain puts an atom within 20% of an atom of its molecule, and none is drawn shorter", () => {
    let drawn = 0, refused = 0;
    const wrong: string[] = [];
    for (const turn of [0, 7, 23]) {
      const d = pentane(turn);
      for (let from = 0; from < 5; from += 1) for (let axis = 0; axis < 360; axis += 5) for (const segments of [1, 2, 5]) for (const alt of [false, true]) {
        const adjusted: string[] = [];
        const { result, reasons, added } = anchored(d, polar(d.atoms[from]!, axis, segments * step), { placementAltKey: alt, preview: true, onAdjusted: (reason: string) => adjusted.push(reason) }, from);
        const name = `turn ${turn} from ${from} axis ${axis} segments ${segments} alt ${alt}`;
        if (reasons.length > 0) {
          refused += 1;
          if (result !== d.document) wrong.push(`${name}: refused, yet changed`);
          continue;
        }
        drawn += 1;
        // Only the one atom that would lie on a bond of the molecule is left out, and the note says so.
        if (added.length !== segments && !(adjusted.length === 1 && added.length === segments - 1)) wrong.push(`${name}: ${added.length} atoms`);
        if (added.some(atom => d.atoms.some(old => Math.hypot(atom.x - old.x, atom.y - old.y) <= 0.2 * 22))) wrong.push(`${name}: on an atom`);
      }
    }
    expect(wrong).toEqual([]);
    expect(refused).toBeGreaterThan(50);
    expect(drawn).toBeGreaterThan(refused * 5);
  });

  it("goes beside a hydrogen-bonded atom where it goes beside one held by a plain bond: a click, a drag and a flexible drag", () => {
    const wrong: string[] = [];
    let refused = 0, drawn = 0, crossing = 0; // a middle atom on the dashes no longer stops the chain: only the last is judged
    const toSegment = (point: { x: number; y: number }, from: { x: number; y: number }, to: { x: number; y: number }) => {
      const along = Math.max(0, Math.min(1, ((point.x - from.x) * (to.x - from.x) + (point.y - from.y) * (to.y - from.y)) / ((to.x - from.x) ** 2 + (to.y - from.y) ** 2)));
      return Math.hypot(point.x - from.x - along * (to.x - from.x), point.y - from.y - along * (to.y - from.y));
    };
    for (let turn = 0; turn < 360; turn += 5) for (const length of [1, 1.2, 1.6, 2]) {
      const d = drawing("COCN", [polar(origin, turn + 120, 22), origin, polar(origin, turn, 300), polar(origin, turn, length * 22)]);
      const [c, o, , n] = d.atoms;
      const held = (order: MoleculeBond["order"]) => {
        const molecule: MoleculeObject = { ...d.molecule, atoms: [c!, o!, n!], bonds: [
          { id: "co", fromAtomId: c!.id, toAtomId: o!.id, order: "single" }, { id: "x", fromAtomId: o!.id, toAtomId: n!.id, order }] };
        return { ...d, molecule, atoms: molecule.atoms, document: applyPatch(d.document, { op: "updateObject", objectId: molecule.id, changes: molecule }) };
      };
      const path = [origin, polar(origin, 0, 40), { x: 340, y: 340 }];
      for (const [name, drag, options] of [["click", undefined, {}], ["drag", polar(origin, 0, 60), { placementAltKey: false }],
        ["free", polar(origin, 8, 60), { placementAltKey: true }], ["flexible", path.at(-1), { pathPoints: path, placementAltKey: false }]] as const) {
        const [got, want] = (["hydrogen", "single"] as const).map(order => {
          const from = held(order), { result, reasons, added } = anchored(from, drag, options, 1);
          if (reasons.length > 0) expect(result).toBe(from.document);
          else expect(getSelectedMolecule(result)!.bonds.slice(0, 2)).toEqual(from.molecule.bonds);
          return { reasons, added: added.map(({ x, y }) => ({ x, y })) };
        });
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          // The one difference there is: an atom of the chain that lies on the line of the bond between the two atoms (and
          // more than 20% of a bond length from both, which both refuse alike). A plain bond is part of the structure and
          // would hide the chain's atom, so there the chain stops short or is refused; a hydrogen bond is no part of it
          // (`nativeAtomCoverNear` leaves it out), so the chain is drawn as it was before that rule, its atom on the dashes.
          // Anything else is a difference in how a hydrogen bond is treated.
          const [from, to] = [o!, n!];
          const onTheBond = got!.reasons.length === 0 && got!.added.some(atom => toSegment(atom, from, to) <= 0.2 * 22);
          const stoppedShort = want!.reasons.length > 0 ? want!.added.length === 0
            : want!.added.length < got!.added.length && JSON.stringify(want!.added) === JSON.stringify(got!.added.slice(0, want!.added.length));
          if (onTheBond && stoppedShort) crossing += 1;
          else wrong.push(`${name}, atom at ${turn}, ${length}`);
        }
        if (got!.reasons.length > 0) refused += 1;
        else drawn += 1;
      }
    }
    expect(wrong).toEqual([]);
    expect(refused).toBeGreaterThan(20);
    expect(drawn).toBeGreaterThan(500);
  });

  it("still draws a chain in another direction on its usual side (guard)", () => {
    const d = crowded();
    const { result, reasons, added } = anchored(d, polar(origin, 180, 60), { placementAltKey: false });
    expect(reasons).toEqual([]);
    expect(direction(origin, added[0]!)).toBeCloseTo(150, 6);
    expect(getSelectedMolecule(result)!.bonds[0]!.order).toBe("single");
  });
});

describe("other growth near existing atoms (guards)", () => {
  it("connects to a non-neighbor atom in custom-length mode", () => {
    const inserted = insertSmilesMolecule(createPhase4Document("ring closure"), { x: 300, y: 300 },
      depictSmiles2D("CCC"), "CCC");
    const molecule = getSelectedMolecule(inserted)!;
    const after = getSelectedMolecule(nativeFreeformSingleBondToolAtPoint(
      inserted, molecule.id, molecule.atoms[0]!.id, molecule.atoms[2]!, { forceCustomLength: true }
    ).document)!;

    expect(after.atoms).toEqual(molecule.atoms);
    expect(after.bonds).toHaveLength(molecule.bonds.length + 1);
    expect(after.structure).toBe("C1CC1");
  });

  const atomTarget = (d: ReturnType<typeof drawing>, from: number) =>
    ({ objectId: d.molecule.id, kind: "atom" as const, atomId: d.atoms[from]!.id, distanceToPointer: 0 });

  it("the carbonyl key puts its oxygen in the open where the growth arrow closes a ring", () => {
    const d = openRing(30);
    const arrow = previewNativeMoleculeBondGrowth(d.molecule, polar(d.atoms[0]!, -90, 3), d.page.width, d.page.height)!;
    expect(arrow.targetAtomId).toBe(d.atoms[5]!.id);
    const after = getSelectedMolecule(nativeCarbonylHotkeyAtAtomTarget(d.document, atomTarget(d, 0), arrow).document)!;
    expect(after.atoms).toHaveLength(7);
    expect(after.atoms[6]!.element).toBe("O");
    expect(after.bonds.at(-1)).toMatchObject({ fromAtomId: d.atoms[0]!.id, toAtomId: after.atoms[6]!.id, order: "double" });
    expect(closest(after.atoms)).toBeGreaterThan(0.99);
  });

  it("the alkyne key draws nothing where its second carbon would lie on an atom", () => {
    const source = { x: 300, y: 300 };
    const alkyne = (far: { x: number; y: number }) => {
      const d = drawing("CCC", [source, polar(source, 0, 22), far]);
      return { d, result: nativeFragmentSproutTarget(d.document, atomTarget(d, 0), "alkyne") };
    };
    expect(getSelectedMolecule(alkyne(polar(source, 30, 44)).result.document)!.atoms).toHaveLength(5);
    const { d, result } = alkyne(polar(source, -120, 44));
    expect(result).toEqual({ document: d.document, refusal: "sprout-no-free-direction" });
  });

  it("the cyclic-bond key draws nothing where the page edge cuts its bond back onto the atom", () => {
    const at = (x: number) => {
      const source = { x, y: 300 }, neighbor = polar(source, -60, 22);
      const d = drawing("CCC", [source, neighbor, polar(neighbor, -120, 22)]);
      return { d, result: nativeAtomSproutHotkeyTarget(d.document, atomTarget(d, 0), "cyclic") };
    };
    expect(getSelectedMolecule(at(40).result.document)!.atoms[3]).toMatchObject({ x: expect.closeTo(18, 6), y: expect.closeTo(300, 6) });
    const { d, result } = at(2);
    expect(result).toEqual({ document: d.document, refusal: "sprout-no-free-direction" });
  });

  it("every growth key and click answers beside a hydrogen-bonded atom as beside an unbonded one there, and hides no atom", () => {
    const L = 22, source = { x: 300, y: 300 };
    const wrong: string[] = [];
    let refused = 0, grown = 0;
    for (const smiles of ["CCCO", "C#CCO"]) for (let turn = 0; turn < 360; turn += 5) for (const length of [0.9, 1, 1.1, 1.3]) {
      // The first carbon with its neighbor to the left, and an oxygen `length` bond lengths away.
      const neighbor = polar(source, 180, L);
      const d = drawing(smiles, [source, neighbor, polar(neighbor, smiles === "CCCO" ? 120 : 180, L), polar(source, turn, length * L)]);
      const place = (extra: MoleculeBond[]) => {
        const bonds = [...d.molecule.bonds.slice(0, 2), ...extra];
        return applyPatch(d.document, { op: "updateObject", objectId: d.molecule.id, changes: refreshNativeSingleBondGraph(d.molecule, d.atoms, bonds) });
      };
      const alone = place([]), held = place([{ id: "hb", fromAtomId: d.atoms[0]!.id, toAtomId: d.atoms[3]!.id, order: "hydrogen" }]);
      const target = atomTarget(d, 0);
      const arrow = (document: typeof alone) => previewNativeMoleculeBondGrowth(getSelectedMolecule(document)!, polar(source, turn, 3), d.page.width, d.page.height);
      const keys: Record<string, (document: typeof alone) => { document: typeof alone; refusal?: string }> = {
        click: document => ({ document: applySingleBondToolAtPoint(document, d.atoms[0]!) }),
        single: document => nativeSingleBondHotkeyAtAtomTarget(document, target),
        carbonyl: document => nativeCarbonylHotkeyAtAtomTarget(document, target),
        "single along the arrow": document => nativeSingleBondHotkeyAtAtomTarget(document, target, arrow(document)),
        "carbonyl along the arrow": document => nativeCarbonylHotkeyAtAtomTarget(document, target, arrow(document)),
        alkyne: document => nativeFragmentSproutTarget(document, target, "alkyne"),
        ...Object.fromEntries((["wedge", "methylidene", "gemDimethyl", "cyclic"] as const).map(kind =>
          [kind, (document: typeof alone) => nativeAtomSproutHotkeyTarget(document, target, kind)]))
      };
      for (const [key, press] of Object.entries(keys)) {
        const [want, got] = [alone, held].map(document => {
          const { document: after, refusal } = press(document);
          const molecule = getSelectedMolecule(after)!;
          return { changed: after !== document, refusal, atoms: molecule.atoms.map(({ element, x, y }) => ({ element, x, y })),
            bonds: molecule.bonds.filter(bond => bond.order !== "hydrogen").map(bond => [bond.fromAtomId, bond.toAtomId, bond.order]),
            structure: molecule.structure, formula: molecule.chemistry?.formula };
        });
        const name = `${smiles}, oxygen at ${turn}, ${length}, key ${key}`;
        if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${name}: ${JSON.stringify(got)} against ${JSON.stringify(want)}`);
        if (got!.atoms.slice(4).some((atom, index) => got!.atoms.slice(0, 4 + index).some(old => Math.hypot(atom.x - old.x, atom.y - old.y) < 0.2 * L))) wrong.push(`${name}: an atom on another`);
        if (got!.changed) grown += 1;
        else refused += 1;
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(refused).toBeGreaterThan(5);
    expect(grown).toBeGreaterThan(1_000);
  });

  it("keeps click growth and the single-bond hotkey from stacking on a neighbor", () => {
    const d = drawing("CC", [{ x: 300, y: 300 }, { x: 340, y: 300 }]);
    for (const after of [
      applySingleBondToolAtPoint(d.document, d.atoms[1]!),
      nativeSingleBondHotkeyAtAtomTarget(d.document, {
        objectId: d.molecule.id, kind: "atom", atomId: d.atoms[0]!.id, distanceToPointer: 0
      }).document
    ]) {
      const molecule: MoleculeObject = getSelectedMolecule(after)!;
      expect(molecule.atoms).toHaveLength(3);
      expect(molecule.atoms.some((atom, index) => molecule.atoms.slice(0, index).some(other =>
        Math.hypot(atom.x - other.x, atom.y - other.y) < 0.01))).toBe(false);
    }
  });
});

describe("chains and bonds beside the atoms and bonds of other molecules", () => {
  const L = 22;
  const hiddenWithin = L * 0.2;
  type Pt = { x: number; y: number };
  const molecules = (document: ReturnType<typeof createPhase4Document>) =>
    document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
  /** `document` with `smiles` drawn on it, its atoms at `points`; the new molecule is selected. */
  const drawnOn = (document: ReturnType<typeof createPhase4Document>, smiles: string, points: Pt[]) => {
    const inserted = insertSmilesMolecule(document, { x: 300, y: 300 }, depictSmiles2D(smiles), smiles);
    const initial = getSelectedMolecule(inserted)!;
    return normalizeCommittedDocument(applyPatch(inserted, {
      op: "updateObject", objectId: initial.id,
      changes: { atoms: initial.atoms.map((atom, index) => ({ ...atom, ...points[index]! })) }
    }));
  };
  const ethane = (from: Pt, to: Pt, onto = createPhase4Document("beside")) => drawnOn(onto, "CC", [from, to]);
  const empty = () => createPhase4Document("beside");
  const atomsOf = (document: ReturnType<typeof createPhase4Document>) => molecules(document).flatMap(molecule => molecule.atoms.map(({ x, y }) => ({ x, y })));
  /** The atoms of the new chain, in a press at `press` dragged to `drag`, on `document`. */
  const free = (document: ReturnType<typeof createPhase4Document>, press: Pt, drag?: Pt, options = {}) => {
    const notes: string[] = [];
    const result = applyNativeChainTool(document, press, drag, undefined, { onAdjusted: reason => notes.push(reason), ...options });
    return { result, notes, changed: result !== document };
  };
  /** An atom of the page on another, or on a bond it is not part of. */
  const hidden = (document: ReturnType<typeof createPhase4Document>): string[] => {
    const all = molecules(document).flatMap(molecule => molecule.atoms.map(atom => ({ molecule, atom })));
    const found: string[] = [];
    all.forEach(({ molecule, atom }, index) => {
      for (const other of all.slice(index + 1)) {
        if (Math.hypot(atom.x - other.atom.x, atom.y - other.atom.y) <= hiddenWithin) found.push(`${molecule.id}/${atom.id} on ${other.molecule.id}/${other.atom.id}`);
      }
    });
    return found;
  };
  const onBond = (document: ReturnType<typeof createPhase4Document>, atom: Pt) => molecules(document).some(molecule => molecule.bonds.some(bond => {
    const [from, to] = [bond.fromAtomId, bond.toAtomId].map(id => molecule.atoms.find(candidate => candidate.id === id)!);
    return from !== undefined && to !== undefined && from !== atom && to !== atom && distanceToSegment(atom, from, to) <= hiddenWithin;
  }));

  it("point 1: the mirrored side of an anchored chain never lies on the chain's own molecule", () => {
    const own = ethane({ x: 200, y: 300 }, { x: 219.05, y: 311 });
    const document = ethane({ x: 219.05, y: 289 }, { x: 219.05, y: 267 }, own);
    const ownId = molecules(document)[0]!.id;
    const source = molecules(document)[0]!.atoms[0]!;
    for (const alt of [false, true]) {
      const result = applyNativeChainTool(document, source, { x: 276.21, y: 300 }, { objectId: ownId, atomId: source.id }, { placementAltKey: alt });
      const grown = molecules(result).find(molecule => molecule.id === ownId)!;
      for (const atom of grown.atoms.slice(2)) {
        for (const old of grown.atoms.slice(0, 2)) expect(Math.hypot(atom.x - old.x, atom.y - old.y), `alt ${alt}`).toBeGreaterThan(hiddenWithin);
      }
    }
  });

  it("point 2: a chain ending where a turned molecule is stored joins nothing and moves nothing", () => {
    const turned = applyPatch(ethane({ x: 276.21, y: 300 }, { x: 298.21, y: 300 }), {
      op: "updateObject", objectId: molecules(ethane({ x: 276.21, y: 300 }, { x: 298.21, y: 300 }))[0]!.id, changes: { rotation: 90 }
    });
    const before = molecules(turned)[0]!;
    const press = { x: 200, y: 300 };
    const { result, changed } = free(turned, press, { x: 276.21, y: 300 });
    expect(changed).toBe(true);
    expect(molecules(result)).toHaveLength(2);
    expect(molecules(result).find(molecule => molecule.id === before.id)).toEqual(before);
    expect(molecules(result).find(molecule => molecule.id !== before.id)!.atoms).toHaveLength(5);
  });

  it("point 2: every drag past a turned molecule leaves it as it is, and no atom lies on where it is seen", () => {
    const base = ethane({ x: 276.21, y: 300 }, { x: 298.21, y: 300 });
    const id = molecules(base)[0]!.id;
    const turned = applyPatch(base, { op: "updateObject", objectId: id, changes: { rotation: 90 } });
    const before = molecules(turned)[0]!;
    // Seen: the ethane stood on end about its middle.
    const seen = [{ x: 287.21, y: 289 }, { x: 287.21, y: 311 }];
    for (let degrees = -60; degrees <= 60; degrees += 5) for (const length of [60, 76.21, 90, 100]) {
      const press = { x: 200, y: 300 };
      const end = polar(press, degrees, length);
      const { result } = free(turned, press, end);
      expect(molecules(result).find(molecule => molecule.id === id), `${degrees}, ${length}`).toEqual(before);
      for (const atom of molecules(result).filter(molecule => molecule.id !== id).flatMap(molecule => molecule.atoms)) {
        for (const eye of seen) expect(Math.hypot(atom.x - eye.x, atom.y - eye.y), `${degrees}, ${length}`).toBeGreaterThan(hiddenWithin);
      }
    }
  });

  /** Two ethanes on one line, each turned by its stored rotation: what a file can hold, though no rotate command does. */
  const turnedPair = (sourceRotation: number, targetRotation: number) => {
    const both = ethane({ x: 298.21, y: 300 }, { x: 320.21, y: 300 }, ethane({ x: 200, y: 300 }, { x: 222, y: 300 }));
    const [source, target] = molecules(both);
    const document = applyPatch(applyPatch(both, { op: "updateObject", objectId: source!.id, changes: { rotation: sourceRotation } }),
      { op: "updateObject", objectId: target!.id, changes: { rotation: targetRotation } });
    return { document, source: source!, anchor: source!.atoms[1]! };
  };
  /** Where each atom is seen, molecule by molecule and atom by atom in order. */
  const seenAtoms = (document: ReturnType<typeof createPhase4Document>) =>
    molecules(document).flatMap(molecule => molecule.atoms.map(atom => transformPointForObject(molecule, atom)));
  const expectStayed = (result: ReturnType<typeof createPhase4Document>, before: ReturnType<typeof createPhase4Document>, label: string) => {
    const after = seenAtoms(result);
    for (const atom of seenAtoms(before)) {
      expect(Math.min(...after.map(other => Math.hypot(other.x - atom.x, other.y - atom.y))), label).toBeLessThan(1e-6);
    }
  };

  it("a bond joining two molecules leaves every atom where it is seen, whichever of them holds a rotation", () => {
    for (const [sourceRotation, targetRotation] of [[90, 0], [37, 0], [0, 90], [37, 90]] as const) {
      const { document, source, anchor } = turnedPair(sourceRotation, targetRotation);
      const release = nativeFreeformSingleBondToolAtPoint(document, source.id, anchor.id, { x: 298.21, y: 300 }, { placementAltKey: false }).document;
      expect(molecules(release), `${sourceRotation}, ${targetRotation}`).toHaveLength(1);
      expectStayed(release, document, `${sourceRotation}, ${targetRotation}`);
    }
  });

  it("a chain from a turned molecule joins no other molecule, whose atoms stay where they are", () => {
    for (const rotation of [90, 37]) {
      const { document, source, anchor } = turnedPair(rotation, 0);
      const target = molecules(document)[1]!;
      const result = applyNativeChainTool(document, anchor, { x: 298.21, y: 300 }, { objectId: source.id, atomId: anchor.id });
      expect(result, `${rotation}`).not.toBe(document);
      expect(molecules(result), `${rotation}`).toHaveLength(2);
      expect(molecules(result)[1], `${rotation}`).toEqual(target);
    }
  });

  it("a bond begun on empty page joins no turned molecule, which stays as it is", () => {
    const { document } = turnedPair(0, 90);
    const target = molecules(document)[1]!;
    const press = { x: 298.21, y: 250 };
    const placed = applySingleBondToolAtPoint({ ...document, selection: { ...document.selection, objectIds: [] } }, press);
    const drag = nativeSingleBondPlacementDrag(placed, getSelectedMolecule(placed)!.id, press, target.atoms[0]!, false, { startDocument: document });
    expect(drag.target).toBeUndefined();
    expect(molecules(drag.document).find(molecule => molecule.id === target.id)).toEqual(target);
  });

  it("point 3: a bond tool click on an atom takes the next free direction beside another molecule's atom", () => {
    const first = ethane({ x: 178, y: 300 }, { x: 200, y: 300 });
    const document = ethane({ x: 211, y: 280.95 }, { x: 233, y: 280.95 }, first);
    // The first ethane is the one to grow: select it.
    const selected = { ...document, selection: { ...document.selection, objectIds: [molecules(document)[0]!.id] } };
    const result = applySingleBondToolAtPoint(selected, { x: 200, y: 300 });
    const grown = molecules(result)[0]!;
    expect(grown.atoms).toHaveLength(3);
    expect(hidden(result)).toEqual([]);
    expect(grown.atoms[2]).toMatchObject({ x: expect.closeTo(211, 1), y: expect.closeTo(319.05, 1) });
  });

  it("point 4: a bond clicked at the page edge has both ends on the page, mirrored or not", () => {
    const document = ethane({ x: 190.47, y: 11 }, { x: 190.47, y: 33 });
    const { width, height } = document.pages[0]!;
    for (const point of [{ x: 200, y: 2 }, { x: 200, y: 0 }, { x: 191, y: 4 }, { x: 205, y: height - 2 }]) {
      for (const selected of [true, false]) {
        const start = selected ? document : { ...document, selection: { ...document.selection, objectIds: [] } };
        const added = molecules(applySingleBondToolAtPoint(start, point)).slice(1).flatMap(molecule => molecule.atoms);
        for (const atom of added) {
          expect(atom.y, `${point.y}`).toBeGreaterThanOrEqual(0);
          expect(atom.y, `${point.y}`).toBeLessThanOrEqual(height);
          expect(atom.x).toBeGreaterThanOrEqual(0);
          expect(atom.x).toBeLessThanOrEqual(width);
        }
      }
    }
  });

  it("point 5: a chain press with both click directions taken draws nothing and says so, and the drag draws the chain", () => {
    const document = ethane({ x: 219, y: 289 }, { x: 219, y: 311 });
    const press = { x: 200, y: 300 };
    const refusals: string[] = [];
    const click = applyNativeChainTool(document, press, undefined, undefined, { onRefusal: reason => refusals.push(reason) });
    expect(click).toBe(document);
    expect(refusals).toEqual([nativeNoFreeSpaceForChain]);
    const away = { x: 100, y: 300 };
    const want = atomsOf(free(empty(), press, away).result);
    const got = atomsOf(free(document, press, away).result).slice(2);
    expect(got).toEqual(want);
  });

  it("point 5: a drag that lies on an atom on both sides draws nothing, flexible or not, and says so", () => {
    const document = ethane({ x: 219, y: 289 }, { x: 219, y: 311 });
    const press = { x: 200, y: 300 };
    const path = Array.from({ length: 8 }, (_, index) => ({ x: 200 + (index + 1) * 12.5, y: 300 }));
    for (const options of [{}, { pathPoints: [press, ...path] }]) {
      const refusals: string[] = [];
      const result = applyNativeChainTool(document, press, { x: 300, y: 300 }, undefined, { ...options, onRefusal: reason => refusals.push(reason) });
      expect(result).toBe(document);
      expect(refusals).toEqual([nativeNoFreeSpaceForChain]);
    }
  });

  it("point 5: a bond clicked where every direction is taken draws nothing and says so", () => {
    const document = drawnOn(empty(), `C${"C".repeat(23)}`, Array.from({ length: 24 }, (_, index) => polar({ x: 300, y: 300 }, index * 15, L / 2)));
    const refusals: string[] = [];
    const gestureDocument = { ...document, selection: { ...document.selection, objectIds: [] } };
    const result = applySingleBondToolAtPoint(gestureDocument, { x: 300, y: 300 }, { onRefusal: reason => refusals.push(reason) });
    expect(atomsOf(result)).toHaveLength(24);
    expect(result).toBe(gestureDocument);
    expect(refusals).toEqual([nativeNoFreeSpaceForBond]);
  });

  it("a last atom on a bond is dropped, and the note says why", () => {
    // A long bond across the chain's last atom.
    const bare = free(empty(), { x: 300, y: 450 }, { x: 300, y: 450 - 4 * 22 * Math.cos(Math.PI / 6) });
    const chain = atomsOf(bare.result);
    expect(chain).toHaveLength(5);
    const last = chain[4]!;
    const document = ethane({ x: last.x - 200, y: last.y }, { x: last.x + 200, y: last.y });
    const { result, notes } = free(document, { x: 300, y: 450 }, { x: 300, y: 450 - 4 * 22 * Math.cos(Math.PI / 6) });
    const added = molecules(result)[1]!.atoms;
    expect(added).toHaveLength(4);
    expect(added.some(atom => onBond(result, atom))).toBe(false);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/last atom/);
  });

  // Today's code drops the planned last atom once, without checking the atom that replaces it.
  it.fails("checks the new last atom against bonds when the planned last atom is left out", () => {
    const press = { x: 300, y: 450 }, drag = { x: 300, y: 450 - 4 * L * Math.cos(Math.PI / 6) };
    const chain = atomsOf(free(empty(), press, drag).result);
    expect(chain).toHaveLength(5);
    const previous = chain[3]!, last = chain[4]!, step = { x: last.x - previous.x, y: last.y - previous.y };
    // One bond crosses both of the chain's last two planned atoms, but its own atoms are well clear of them.
    const document = ethane(
      { x: previous.x - 2 * step.x, y: previous.y - 2 * step.y },
      { x: last.x + 2 * step.x, y: last.y + 2 * step.y }
    );
    const { result } = free(document, press, drag);
    const added = molecules(result)[1]!.atoms;
    expect(added.length).toBeGreaterThan(0);
    expect(added.filter(atom => onBond(result, atom))).toEqual([]);
  });

  // Today's code keeps the first, adjusted side when the clean mirrored side has the same atom count.
  it.fails("prefers the clean mirrored side when the page edge makes both sides the same length", () => {
    const press = { x: 300, y: empty().pages[0]!.height - 18 };
    const drag = polar(press, 10, 3 * L * Math.cos(Math.PI / 6));
    const chain = atomsOf(free(empty(), press, drag).result);
    expect(chain).toHaveLength(4);
    const last = chain[3]!;
    // The short bond cuts the first side back to three atoms; the bottom edge cuts the clean mirrored side to three too.
    const document = ethane({ x: last.x - L / 2, y: last.y }, { x: last.x + L / 2, y: last.y });
    const { result } = free(document, press, drag);
    const added = molecules(result)[1]!.atoms;
    const clean = [press, polar(press, 40, L)];
    clean.push(polar(clean[1]!, -20, L));
    expect(added).toHaveLength(clean.length);
    added.forEach((atom, index) => {
      expect(atom.x).toBeCloseTo(clean[index]!.x, 6);
      expect(atom.y).toBeCloseTo(clean[index]!.y, 6);
    });
  });

  it("a middle atom may cross a bond: the zigzag stays, and the note is silent", () => {
    const bare = free(empty(), { x: 300, y: 450 }, { x: 300, y: 450 - 6 * 22 * Math.cos(Math.PI / 6) });
    const middle = atomsOf(bare.result)[3]!;
    const document = ethane({ x: middle.x - 200, y: middle.y }, { x: middle.x + 200, y: middle.y });
    const { result, notes } = free(document, { x: 300, y: 450 }, { x: 300, y: 450 - 6 * 22 * Math.cos(Math.PI / 6) });
    expect(molecules(result)[1]!.atoms).toHaveLength(7);
    expect(notes).toEqual([]);
  });

  it("sweep: 200 random chain gestures on a page with 35 ethanes are never refused, never shorter than one atom, and hide no atom", () => {
    let seed = 20261225;
    const random = () => {
      seed = seed + 0x6D2B79F5 | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
    let document = empty();
    const { width, height } = document.pages[0]!;
    const placed: Pt[] = [];
    while (placed.length < 70) {
      const from = { x: 40 + random() * (width - 80), y: 40 + random() * (height - 80) };
      const to = polar(from, random() * 360, L);
      if ([from, to].some(point => point.x < 20 || point.y < 20 || point.x > width - 20 || point.y > height - 20)) continue;
      if (placed.some(other => Math.hypot(other.x - from.x, other.y - from.y) < 3 * L || Math.hypot(other.x - to.x, other.y - to.y) < 3 * L)) continue;
      placed.push(from, to);
      document = ethane(from, to, document);
    }
    expect(molecules(document)).toHaveLength(35);
    const total = (page: typeof document) => atomsOf(page).length;
    const trouble: string[] = [];
    let touched = 0, farShort = 0, gestures = 0;
    for (let index = 0; gestures < 200 && index < 2000; index += 1) {
      const press = { x: 30 + random() * (width - 60), y: 30 + random() * (height - 60) };
      const drag = polar(press, random() * 360, 20 + random() * 160);
      // A press near an atom or a bond grows from it, or lies on it, which is not what is measured here.
      if (placed.some(atom => Math.hypot(atom.x - press.x, atom.y - press.y) < 12)) continue;
      if (molecules(document).some(molecule => distanceToSegment(press, molecule.atoms[0]!, molecule.atoms[1]!) < 10)) continue;
      gestures += 1;
      const bare = free(empty(), press, drag);
      if (!bare.changed) continue;
      const wanted = total(bare.result);
      const { result, changed, notes } = free(document, press, drag);
      const name = `gesture ${index}: ${JSON.stringify(press)} to ${JSON.stringify(drag)}`;
      if (!changed) { trouble.push(`${name}: refused`); continue; }
      // A chain that ends on an atom of another molecule joins it: that atom is one of the chain's.
      const drawn = total(result) - total(document) + (molecules(result).length < molecules(document).length + 1 ? 1 : 0);
      if (drawn < wanted - 1) farShort += 1;
      if (drawn < wanted) { touched += 1; if (notes.length === 0) trouble.push(`${name}: shortened without a note`); }
      if (hidden(result).length > 0) trouble.push(`${name}: ${hidden(result).join(", ")}`);
    }
    expect(trouble).toEqual([]);
    // The page is crowded enough that the rule is used.
    expect(touched).toBeGreaterThan(0);
    // An atom in the middle of the chain, on both of its sides, stops it before that atom, and the note says so: about
    // 1 gesture in 100 on this page (27 of 3000 gestures measured). Any other is at most the one atom dropped.
    expect(farShort).toBeLessThanOrEqual(4);
  });

  it("sweep: no atom lies within 20% of a bond length of another in any result, and every refusal is told", () => {
    let seed = 20261226;
    const random = () => {
      seed = seed + 0x6D2B79F5 | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
    // A crowded page: 110 ethanes, no two atoms nearer than 60% of a bond length, so that the page itself hides none.
    let document = empty();
    const { width, height } = document.pages[0]!;
    const placed: Pt[] = [];
    for (let tries = 0; placed.length < 220 && tries < 20000; tries += 1) {
      const from = { x: 20 + random() * (width - 40), y: 20 + random() * (height - 40) };
      const to = polar(from, random() * 360, L);
      if ([from, to].some(point => point.x < 12 || point.y < 12 || point.x > width - 12 || point.y > height - 12)) continue;
      if (placed.some(other => Math.hypot(other.x - from.x, other.y - from.y) < 0.6 * L || Math.hypot(other.x - to.x, other.y - to.y) < 0.6 * L)) continue;
      placed.push(from, to);
      document = ethane(from, to, document);
    }
    expect(placed.length).toBeGreaterThanOrEqual(160);
    expect(hidden(document)).toEqual([]);
    const trouble: string[] = [];
    let drawn = 0, refused = 0, cut = 0;
    for (let index = 0; index < 600; index += 1) {
      const press = { x: 20 + random() * (width - 40), y: 20 + random() * (height - 40) };
      const toward = polar(press, random() * 360, 15 + random() * 150);
      const walk = Array.from({ length: 9 }, (_, step) => polar(press, step * 40 + random() * 80, (step + 1) * 14));
      const kind = Math.floor(random() * 6);
      const name = `gesture ${index} (${kind}): ${JSON.stringify(press)} to ${JSON.stringify(toward)}`;
      const notes: string[] = [], refusals: string[] = [];
      const options = { onAdjusted: (reason: string) => notes.push(reason), onRefusal: (reason: string) => refusals.push(reason) };
      const atoms = molecules(document).flatMap(molecule => molecule.atoms.map(atom => ({ molecule, atom })));
      const anchor = atoms[Math.floor(random() * atoms.length)]!;
      const anchored = { objectId: anchor.molecule.id, atomId: anchor.atom.id };
      let result: typeof document;
      let before = document;
      let bondRefusal: string | undefined;
      if (kind === 0) result = applyNativeChainTool(document, press, undefined, undefined, options);
      else if (kind === 1) result = applyNativeChainTool(document, press, toward, undefined, options);
      else if (kind === 2) result = applyNativeChainTool(document, press, walk.at(-1), undefined, { ...options, pathPoints: [press, ...walk] });
      else if (kind === 3) result = applyNativeChainTool(document, anchor.atom, toward, anchored, options);
      else if (kind === 4) {
        before = { ...document, selection: { ...document.selection, objectIds: [] } };
        const bond = nativeSingleBondToolAtPoint(before, press, { onRefusal: reason => refusals.push(reason) });
        result = bond.document;
        bondRefusal = bond.refusal;
      } else {
        const bond = nativeSingleBondToolAtPoint(document, anchor.atom, { onRefusal: reason => refusals.push(reason) }, anchored);
        result = bond.document;
        bondRefusal = bond.refusal;
      }
      if (hidden(result).length > 0) trouble.push(`${name}: ${hidden(result).join(", ")}`);
      if (result === before) {
        refused += 1;
        // Nothing drawn is always said.
        if (refusals.length === 0 && bondRefusal === undefined && !(kind === 3 && notes.length > 0)) trouble.push(`${name}: refused without a word`);
      } else {
        drawn += 1;
        if (notes.length > 0) cut += 1;
      }
    }
    expect(trouble).toEqual([]);
    // The page is crowded enough that every part of the rule is used.
    expect(drawn).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(0);
    expect(cut).toBeGreaterThan(0);
  });
});
