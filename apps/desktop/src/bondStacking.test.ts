import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { applyPatch, nativeDrawingStyleFromObjectStyle, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import {
  applyNativeChainTool,
  applySingleBondToolAtPoint,
  createPhase4Document,
  getSelectedMolecule,
  insertSmilesMolecule,
  nativeChainOverlapRefusal,
  nativeFreeformSingleBondToolAtPoint,
  nativeSingleBondHotkeyAtAtomTarget,
  normalizeCommittedDocument,
  previewNativeMoleculeFreeformBondGrowth
} from "./documentWorkflow";
import { NativeFreeformBondPreview } from "./documentWindow/canvas/nativeBondPreviews";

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
  /** C-O with an N `length` away at `tilt`, joined to the O by a hydrogen bond or by a plain one. */
  const joined = (order: "hydrogen" | "single", tilt: number, length: number) => {
    const d = drawing("COCN", [polar(origin, tilt + 120, 22), origin, polar(origin, tilt, length + 200), polar(origin, tilt, length)]);
    const [c, o, , n] = d.atoms;
    const bonds: MoleculeBond[] = [{ id: "co", fromAtomId: c!.id, toAtomId: o!.id, order: "single" },
      { id: "x", fromAtomId: o!.id, toAtomId: n!.id, order }];
    const molecule = { ...d.molecule, atoms: [c!, o!, n!], bonds };
    return { ...d, molecule, atoms: molecule.atoms };
  };

  it("goes exactly where the same drag goes beside a plain bond of that length, short or long, snapped or not", () => {
    const wrong: string[] = [];
    let edits = 0, drawn = 0;
    for (const tilt of [0, 7, 23]) for (const length of [22, 1.4 * 22, 1.6 * 22, 2.2 * 22]) {
      const hydrogen = joined("hydrogen", tilt, length), plain = joined("single", tilt, length);
      for (let aim = -180; aim < 180; aim += 4) for (const reach of [10, 22, 30, 1.6 * 22, 60]) {
        for (const options of [{ placementAltKey: false }, { placementAltKey: true }, { placementAltKey: false, forceCustomLength: true }]) {
          for (const from of [1, 2]) {
            const point = polar(plain.atoms[from]!, tilt + aim + (from === 2 ? 180 : 0), reach);
            const want = growth(plain, from, point, options);
            const goes = (preview: typeof want) => JSON.stringify([preview?.existingBond, preview?.targetAtomId, preview?.newAtomPoint, preview?.customLength]);
            if (goes(growth(hydrogen, from, point, options)) !== goes(want)) wrong.push(`${length} at ${tilt}, aim ${aim}, reach ${reach}, from ${from}, ${JSON.stringify(options)}`);
            if (want?.existingBond?.bondId === "x") edits += 1;
            else drawn += 1;
          }
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(edits).toBeGreaterThan(1000);
    expect(drawn).toBeGreaterThan(1000);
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
