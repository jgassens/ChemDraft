import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { applyPatch, nativeDrawingStyleFromObjectStyle, type MoleculeObject } from "@chemdraft/chem-core";
import {
  applyNativeChainTool,
  applySingleBondToolAtPoint,
  createPhase4Document,
  getSelectedMolecule,
  insertSmilesMolecule,
  nativeChainOverlapRefusal,
  nativeAtomSproutHotkeyTarget,
  nativeCarbonylHotkeyAtAtomTarget,
  nativeFreeformSingleBondToolAtPoint,
  nativeSingleBondHotkeyAtAtomTarget,
  normalizeCommittedDocument,
  previewNativeMoleculeBondGrowth,
  previewNativeMoleculeFreeformBondGrowth
} from "./documentWorkflow";
import { NativeFreeformBondPreview } from "./documentWindow/canvas/nativeBondPreviews";
import { nativeFragmentSproutTarget } from "./sproutHotkeys";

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
      const d = drawing("CC", [path[0]!, onAtom ? end : { x: 700, y: 500 }]);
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
        const { result, reasons, added } = anchored(d, polar(d.atoms[from]!, axis, segments * step), { placementAltKey: alt, preview: true }, from);
        const name = `turn ${turn} from ${from} axis ${axis} segments ${segments} alt ${alt}`;
        if (reasons.length > 0) {
          refused += 1;
          if (result !== d.document) wrong.push(`${name}: refused, yet changed`);
          continue;
        }
        drawn += 1;
        if (added.length !== segments) wrong.push(`${name}: ${added.length} atoms`);
        if (added.some(atom => d.atoms.some(old => Math.hypot(atom.x - old.x, atom.y - old.y) <= 0.2 * 22))) wrong.push(`${name}: on an atom`);
      }
    }
    expect(wrong).toEqual([]);
    expect(refused).toBeGreaterThan(50);
    expect(drawn).toBeGreaterThan(refused * 5);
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
