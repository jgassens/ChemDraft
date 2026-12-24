import { describe, expect, it } from "vitest";
import type { DocumentObject, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { chargedByMark, signLabelGlyphInkGap } from "./chargeSignLabelGlyphInk.fixture";
import { electronMarkInkRadius, electronMarkOwnLeadMarginPx, electronMarkPlacementPointForAtom, electronMarkPlacementReachPx, lonePairDragDirection, lonePairPlacementPlanForAtom, moleculeLayoutLabelBoxes, nativeChargePlacementPointForAtom, nativeRadicalPlacementPointForAtom, transformPointForObject } from "./index";

describe("lone-pair drag direction", () => {
  const atom = { x: 210, y: 175 };
  const pointer = (degrees: number) => ({ x: atom.x + 40 * Math.cos(degrees * Math.PI / 180),
    y: atom.y + 40 * Math.sin(degrees * Math.PI / 180) });
  it.each([[100, 105], [-100, -105], [179, 180], [-179, -180], [0, 0], [7, 0], [8, 15]])(
    "snaps %s° to %s° about the atom", (degrees, snapped) => {
    expect(lonePairDragDirection(atom, pointer(degrees))).toBeCloseTo(snapped * Math.PI / 180, 10);
  });
  it.each([100, -100, 7])("retains the free %s° angle with Alt", degrees => {
    expect(lonePairDragDirection(atom, pointer(degrees), true)).toBeCloseTo(degrees * Math.PI / 180, 10);
  });
  it("has no direction at the center or for non-finite coordinates", () => {
    expect(lonePairDragDirection(atom, atom)).toBeUndefined();
    expect(lonePairDragDirection(atom, { x: NaN, y: 1 })).toBeUndefined();
    expect(lonePairDragDirection({ x: Infinity, y: 1 }, pointer(100))).toBeUndefined();
  });
});
describe("repeated radical placement", () => {
  it.each([
    { name: "bonded repro", element: "C", neighbors: [[189, 181], [189, 219]] },
    { name: "unbonded atom", element: "C", neighbors: [] },
    { name: "terminal atom", element: "C", neighbors: [[178, 200]] },
    { name: "three bonds", element: "C", neighbors: [[178, 200], [211, 181], [211, 219]] },
    { name: "labeled heteroatom", element: "N", neighbors: [[189, 181], [189, 219]] }
  ])("keeps two and three dots clear on a $name and preserves its first placement", ({ name, element, neighbors }) => {
    const molecule: MoleculeObject = { id: "molecule", type: "molecule", x: 178, y: 181, width: 33, height: 38,
      rotation: 0, style: {}, structureFormat: "smiles", structure: "", atoms: [
        { id: "atom", element, formalCharge: 0, x: 200, y: 200 },
        ...neighbors.map(([x, y], index) => ({ id: `neighbor_${index}`, element: "C", formalCharge: 0, x, y }))
      ], bonds: neighbors.map((_, index) => ({ id: `bond_${index}`, fromAtomId: "atom", toAtomId: `neighbor_${index}`, order: "single" })),
      superatoms: [], rGroups: [] };
    const objects: DocumentObject[] = [molecule];
    const first = nativeRadicalPlacementPointForAtom(molecule, "atom", objects, 792, 612)!;
    const charge = nativeChargePlacementPointForAtom(molecule, "atom", objects, 792, 612)!;
    if (name === "three bonds") {
      // Bonds 120° apart leave the tool's slot as near a neighbour as the atom (22.0 / 22.0). A charge
      // moves in until it leads its own atom by the margin (chargeMarkClearLead.test.ts); a radical
      // dot's first placement keeps the slot.
      const distances = (point: { x: number; y: number }) => {
        const own = Math.hypot(point.x - 200, point.y - 200);
        return { own, lead: Math.min(...neighbors.map(([x, y]) => Math.hypot(point.x - x, point.y - y))) - own };
      };
      expect(Math.abs(distances(first).lead)).toBeLessThan(0.1);
      expect(distances(charge).lead).toBeGreaterThanOrEqual(electronMarkOwnLeadMarginPx(molecule, "atom"));
    } else if (name === "labeled heteroatom") {
      // Charged, the nitrogen draws "NH2" running right, into the open slot: a sign there (the radical
      // dot's spot, 22 px out) would put its ink within 1 px of the "2" (0.8 px, by its glyph ink). The charge
      // moves clear of the label; the radical dot's first placement keeps the slot.
      const reach = electronMarkInkRadius({ id: "sign", markKind: "charge", charge: 1, x: 0, y: 0, width: 18, height: 18 });
      const drawn = chargedByMark(molecule, "atom", 1);
      expect(signLabelGlyphInkGap([drawn], first, reach)).toBeLessThan(1);
      expect(signLabelGlyphInkGap([drawn], charge, reach)).toBeGreaterThanOrEqual(1);
      expect(charge).not.toEqual(first);
    } else {
      expect(first).toEqual(charge);
    }
    // The charge-tool oracle in the desktop suite freezes HEAD's first-dot arithmetic.
    const centers = [first];
    for (let index = 0; index < 3; index++) {
      const point = index === 0 ? first : nativeRadicalPlacementPointForAtom(molecule, "atom", objects, 792, 612)!;
      if (index > 0) centers.push(point);
      objects.push({ id: `dot_${index}`, type: "electron-mark", markKind: "radical-dot",
        x: point.x - 9, y: point.y - 9, width: 18, height: 18, rotation: 0, style: {},
        anchor: { kind: "atom", objectId: molecule.id, atomId: "atom" } });
    }
    for (let index = 1; index < centers.length; index++) for (const earlier of centers.slice(0, index)) {
      const point = centers[index];
      expect(Math.hypot(point.x - earlier.x, point.y - earlier.y), `dot ${index + 1} centre distance`).toBeGreaterThanOrEqual(4.2);
      expect(Math.abs(point.x - earlier.x) >= 18 || Math.abs(point.y - earlier.y) >= 18,
        `dot ${index + 1} frame must not overlap`).toBe(true);
    }
  });

  it.each([0, 65])("searches an outer ring when every first-ring frame is occupied (rotation %s)", rotation => {
    const molecule: MoleculeObject = { id: "molecule", type: "molecule", x: 200, y: 200, width: 0, height: 0,
      rotation, style: {}, structureFormat: "smiles", structure: "", atoms: [
        { id: "atom", element: "C", formalCharge: 0, x: 200, y: 200 }
      ], bonds: [], superatoms: [], rGroups: [] };
    const marks: ElectronMarkObject[] = Array.from({ length: 16 }, (_, index) => {
      const angle = -Math.PI + index * Math.PI / 8;
      const center = transformPointForObject(molecule, { x: 200 + 24.3 * Math.cos(angle), y: 200 + 24.3 * Math.sin(angle) });
      return { id: `dot_${index}`, type: "electron-mark", markKind: "radical-dot", x: center.x - 9, y: center.y - 9,
        width: 18, height: 18, rotation: 0, style: {}, anchor: { kind: "atom", objectId: molecule.id, atomId: "atom" } };
    });
    const point = nativeRadicalPlacementPointForAtom(molecule, "atom", [molecule, ...marks], 792, 612)!;
    expect(point).toBeDefined();
    expect(Math.hypot(point.x - 200, point.y - 200)).toBeGreaterThan(24.3 + 1e-8);
    for (const mark of marks) {
      expect(Math.abs(point.x - mark.x - 9) >= 20 || Math.abs(point.y - mark.y - 9) >= 20).toBe(true);
    }
  });

  it.each([0, 65])("clears final clamped frames at a page corner (rotation %s)", rotation => {
    const molecule: MoleculeObject = { id: "molecule", type: "molecule", x: 9, y: 9, width: 0, height: 0,
      rotation, style: {}, structureFormat: "smiles", structure: "", atoms: [
        { id: "atom", element: "N", formalCharge: 0, x: 9, y: 9 }
      ], bonds: [], superatoms: [], rGroups: [] };
    const objects: DocumentObject[] = [molecule];
    for (let index = 0; index < 3; index++) {
      const point = nativeRadicalPlacementPointForAtom(molecule, "atom", objects, 792, 612)!;
      expect(point).toBeDefined();
      const center = { x: Math.max(9, Math.min(point.x, 783)), y: Math.max(9, Math.min(point.y, 603)) };
      for (const object of objects) if (object.type === "electron-mark") {
        expect(Math.abs(center.x - object.x - 9) >= 20 || Math.abs(center.y - object.y - 9) >= 20).toBe(true);
      }
      objects.push({ id: `dot_${index}`, type: "electron-mark", markKind: "radical-dot",
        x: center.x - 9, y: center.y - 9, width: 18, height: 18, rotation: 0, style: {},
        anchor: { kind: "atom", objectId: molecule.id, atomId: "atom" } });
    }
  });

  it.each([0, 65])("uses the charge tool's existing open-angle search at rotation %s", rotation => {
    const molecule: MoleculeObject = { id: "molecule", type: "molecule", x: 200, y: 200, width: 0, height: 0,
      rotation, style: {}, structureFormat: "smiles", structure: "", atoms: [
        { id: "atom", element: "C", formalCharge: 0, x: 200, y: 200 }
      ], bonds: [], superatoms: [], rGroups: [] };
    const first = nativeRadicalPlacementPointForAtom(molecule, "atom", [molecule], 792, 612)!;
    expect(first).toEqual(nativeChargePlacementPointForAtom(molecule, "atom", [molecule], 792, 612));
    const mark: ElectronMarkObject = { id: "first", type: "electron-mark", markKind: "radical-dot",
      x: first.x - 9, y: first.y - 9, width: 18, height: 18, rotation: 0, style: {},
      anchor: { kind: "atom", objectId: molecule.id, atomId: "atom" } };
    const second = nativeRadicalPlacementPointForAtom(molecule, "atom", [molecule, mark], 792, 612)!;
    const existingSearch = electronMarkPlacementPointForAtom(molecule, "atom", [molecule, {
      ...mark, markKind: "charge"
    }],
      792, 612, { avoidLabelOverlap: false })!;
    expect(second).toEqual(transformPointForObject(molecule, existingSearch));
    expect(Math.abs(second.x - first.x) >= 18 || Math.abs(second.y - first.y) >= 18).toBe(true);
  });
});

describe.each(["growth slot", "open angle"])("electron-mark placement via %s", route => {
  it.each([0, 37])("clears updated H labels with an authored size and rotation %s", rotation => {
    for (const element of ["N", "O"]) for (const fontSize of [15, 36]) for (const size of [18, 48]) {
      const molecule: MoleculeObject = {
        id: "molecule", type: "molecule", x: 160, y: 200, width: 40, height: 0, rotation: 0,
        style: { atomLabelFontSizePx: fontSize }, structureFormat: "smiles", structure: "",
        atoms: [
          { id: "target", element, formalCharge: 1, x: 200, y: 200 },
          { id: "neighbor", element: "C", formalCharge: 0, x: 160, y: 200 }
        ],
        bonds: [{ id: "bond", fromAtomId: "neighbor", toAtomId: "target", order: "single" }],
        superatoms: [], rGroups: []
      };
      const point = electronMarkPlacementPointForAtom(molecule, "target", [molecule], 792, 612, {
        growthPoint: route === "growth slot" ? { x: 222, y: 200 } : undefined,
        mark: { width: size, height: size, rotation }
      });
      expect(point).toBeDefined();
      const label = moleculeLayoutLabelBoxes(molecule).find(label => label.atom === 0)!;
      const radians = rotation * Math.PI / 180;
      const half = size * (Math.abs(Math.cos(radians)) + Math.abs(Math.sin(radians))) / 2;
      expect(point!.x - half < label.x + label.width && point!.x + half > label.x &&
        point!.y - half < label.y + label.height && point!.y + half > label.y).toBe(false);
    }
  });
});

function oxygen(bondAngles: number[], element = "O", fontSize = 15): MoleculeObject {
  return {
    id: "molecule", type: "molecule", x: 150, y: 150, width: 100, height: 100, rotation: 0,
    style: { atomLabelFontSizePx: fontSize }, structureFormat: "smiles", structure: "",
    atoms: [{ id: "oxygen", element, formalCharge: 0, x: 200, y: 200 },
      ...bondAngles.map((angle, index) => ({ id: `neighbor-${index}`, element: "C", formalCharge: 0,
        x: 200 + 22 * Math.cos(angle), y: 200 + 22 * Math.sin(angle) }))],
    bonds: bondAngles.map((_, index) => ({ id: `bond-${index}`, fromAtomId: "oxygen",
      toAtomId: `neighbor-${index}`, order: bondAngles.length === 1 ? "double" : "single" })),
    superatoms: [], rGroups: []
  };
}

function anchoredMark(angle: number, markKind: ElectronMarkObject["markKind"] = "lone-pair"): ElectronMarkObject {
  return { id: `mark-${angle}`, type: "electron-mark", markKind, charge: markKind === "charge" ? 1 : undefined,
    x: 200 + 35 * Math.cos(angle) - 9, y: 200 + 35 * Math.sin(angle) - 9,
    width: 18, height: 18, rotation: 0, style: {},
    anchor: { kind: "atom", objectId: "molecule", atomId: "oxygen" } };
}

function expectDirection(plan: ReturnType<typeof lonePairPlacementPlanForAtom>, angle: number,
  atom = { x: 200, y: 200 }) {
  expect(plan).toBeDefined();
  const dx = plan!.center.x - atom.x, dy = plan!.center.y - atom.y;
  const radius = Math.hypot(dx, dy);
  expect(dx / radius).toBeCloseTo(Math.cos(angle), 10);
  expect(dy / radius).toBeCloseTo(Math.sin(angle), 10);
  const rotation = plan!.rotation * Math.PI / 180;
  expect(Math.cos(rotation) * dx / radius + Math.sin(rotation) * dy / radius).toBeCloseTo(0, 10);
  expect(plan!.rotation).toBeGreaterThanOrEqual(0);
  expect(plan!.rotation).toBeLessThan(360);
}

describe("lone-pair placement plans", () => {
  it.each([0, 90, 45, 180])("places a page-right pair on an off-center atom and clears its label at %s°", rotation => {
    const molecule = oxygen([], "OH", 72);
    molecule.atoms[0].y = 150;
    const rotated = { ...molecule, rotation };
    const atom = transformPointForObject(rotated, molecule.atoms[0]);
    const plan = lonePairPlacementPlanForAtom(rotated, "oxygen", [rotated], 792, 612, 0);
    expectDirection(plan, 0, atom);

    // A common rotation of the mark and label preserves the required clearance.
    const local = lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 792, 612, -rotation * Math.PI / 180)!;
    const expected = transformPointForObject(rotated, local.center);
    expect(plan!.center.x).toBeCloseTo(expected.x, 10);
    expect(plan!.center.y).toBeCloseTo(expected.y, 10);
    expect(plan!.center.x - atom.x).toBeGreaterThan(24.3);
  });

  it.each([0, 90, 45, 180])("finds gaps between a rotated bond and a page-space mark at %s°", rotation => {
    const molecule = { ...oxygen([Math.PI]), rotation };
    for (const atom of molecule.atoms) atom.y -= 50;
    const atom = transformPointForObject(molecule, molecule.atoms[0]);
    const turn = rotation * Math.PI / 180;
    const first = lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 792, 612);
    expectDirection(first, turn, atom);

    const occupied = turn - Math.PI / 2;
    const mark = { ...anchoredMark(occupied, "radical-dot"),
      x: atom.x + 35 * Math.cos(occupied) - 9, y: atom.y + 35 * Math.sin(occupied) - 9 };
    const second = lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule, mark], 792, 612);
    expectDirection(second, turn + Math.PI / 4, atom);
  });

  it("checks the page edge after rotation", () => {
    const molecule = { ...oxygen([Math.PI / 2]), rotation: 90 };
    for (const atom of molecule.atoms) atom.y -= 50;
    expect(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 271, 612, 0)).toBeUndefined();
    expectDirection(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 271, 612, Math.PI),
      Math.PI, { x: 250, y: 200 });
  });

  it.each([0, Math.PI / 7, -Math.PI / 2])("places the first ketone pair opposite its bond after rotation %s", turn => {
    const molecule = oxygen([Math.PI + turn]);
    const plan = lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 792, 612);
    expectDirection(plan, turn);
    expect(plan!.rotation).toBeCloseTo(((turn * 180 / Math.PI + 90) % 360 + 360) % 360, 10);
  });

  it("places the second ketone pair in a remaining gap, breaking equal-gap ties by smallest positive bisector", () => {
    const molecule = oxygen([Math.PI]);
    const first = lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 792, 612)!;
    const existing = { ...anchoredMark(0), x: first.center.x - 9, y: first.center.y - 9, rotation: first.rotation };
    expectDirection(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule, existing], 792, 612), Math.PI / 2);
  });

  it("fills the largest gaps on a two-bond ether oxygen", () => {
    const molecule = oxygen([-Math.PI / 4, Math.PI / 4]);
    expectDirection(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 792, 612), Math.PI);
    expectDirection(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule, anchoredMark(Math.PI)], 792, 612), 5 * Math.PI / 8);
  });

  it("counts both radical and charge marks, ignoring anchors on other atoms or molecules", () => {
    const molecule = oxygen([Math.PI]);
    const unrelated = { ...anchoredMark(-Math.PI / 2), anchor: { kind: "atom" as const, objectId: "other", atomId: "oxygen" } };
    const otherAtom = { ...anchoredMark(-Math.PI / 2), anchor: { kind: "atom" as const, objectId: "molecule", atomId: "neighbor-0" } };
    const objects = [molecule, anchoredMark(0, "charge"), anchoredMark(Math.PI / 2, "radical-dot"), unrelated, otherAtom];
    expectDirection(lonePairPlacementPlanForAtom(molecule, "oxygen", objects, 792, 612), -Math.PI / 2);
    expect(lonePairPlacementPlanForAtom(molecule, "oxygen", [...objects].reverse(), 792, 612))
      .toEqual(lonePairPlacementPlanForAtom(molecule, "oxygen", objects, 792, 612));
  });

  it("defaults an unbonded, unmarked atom to page-up and places the next pair opposite it", () => {
    const molecule = oxygen([]);
    expectDirection(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 792, 612), -Math.PI / 2);
    expectDirection(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule, anchoredMark(-Math.PI / 2)], 792, 612), Math.PI / 2);
  });

  it.each([0, Math.PI / 6, Math.PI, -7 * Math.PI / 2])("honors explicit direction %s with tangent rotation and asymmetric OH label clearance", direction => {
    const molecule = oxygen([], "OH", 48);
    const plan = lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule, anchoredMark(direction)], 792, 612, direction)!;
    expectDirection(plan, direction);
    const label = moleculeLayoutLabelBoxes(molecule).find(label => label.atom === 0)!;
    const radians = plan.rotation * Math.PI / 180;
    const half = 9 * (Math.abs(Math.cos(radians)) + Math.abs(Math.sin(radians)));
    expect(plan.center.x - half < label.x + label.width && plan.center.x + half > label.x &&
      plan.center.y - half < label.y + label.height && plan.center.y + half > label.y).toBe(false);
    expect(Math.hypot(plan.center.x - 200, plan.center.y - 200)).toBeGreaterThan(24.3);
  });

  it("clears enlarged labels during gap search as well as explicit placement", () => {
    const molecule = oxygen([Math.PI], "O", 48);
    const plan = lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 792, 612)!;
    expectDirection(plan, 0);
    const label = moleculeLayoutLabelBoxes(molecule)[0];
    expect(plan.center.x - 9).toBeGreaterThan(label.x + label.width);
  });

  it("tries the next-largest gap when the largest bisector cannot clear the label inside the page", () => {
    const molecule = oxygen([3 * Math.PI / 4, 5 * Math.PI / 4], "O", 48);
    expectDirection(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 210, 612), Math.PI);
    // The same off-page ray is refused when the user explicitly chooses it.
    expect(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 210, 612, 0)).toBeUndefined();
  });

  it("preserves smallest-positive-bisector tie order when falling back at a page edge", () => {
    const molecule = oxygen([0, 2 * Math.PI / 3, 4 * Math.PI / 3]);
    expectDirection(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 210, 612), Math.PI);
  });

  it("refuses automatic placement when none of the gap bisectors fits inside the page", () => {
    const molecule = oxygen([-Math.PI / 4, Math.PI / 4]);
    expect(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 200, 200)).toBeUndefined();
  });

  it("refuses a missing atom, non-finite direction or a ray that cannot clear the label inside the page", () => {
    const molecule = oxygen([]);
    expect(lonePairPlacementPlanForAtom(molecule, "missing", [molecule], 792, 612)).toBeUndefined();
    expect(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 792, 612, NaN)).toBeUndefined();
    expect(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 792, 612, Infinity)).toBeUndefined();
    molecule.atoms[0].x = 5;
    expect(lonePairPlacementPlanForAtom(molecule, "oxygen", [molecule], 792, 612, Math.PI)).toBeUndefined();
  });
});


describe("mixed charge and radical placement", () => {
  it.each([0, 65])("clears the existing mark in both creation orders at rotation %s", rotation => {
    for (const firstKind of ["charge", "radical-dot"] as const) {
      for (const coordinate of [9, 200]) for (const size of [18, 48]) {
        const molecule: MoleculeObject = { id: "molecule", type: "molecule",
          x: coordinate, y: coordinate, width: 0, height: 0, rotation, style: {},
          structureFormat: "smiles", structure: "", atoms: [
            { id: "nitrogen", element: "N", formalCharge: 1, x: coordinate, y: coordinate }
          ], bonds: [], superatoms: [], rGroups: [] };
        const firstPoint = nativeChargePlacementPointForAtom(molecule, "nitrogen", [molecule], 792, 612)!;
        const half = size / 2;
        const first: ElectronMarkObject = { id: "existing", type: "electron-mark", markKind: firstKind,
          ...(firstKind === "charge" ? { charge: 1 } : {}),
          x: Math.max(half, Math.min(firstPoint.x, 792 - half)) - half,
          y: Math.max(half, Math.min(firstPoint.y, 612 - half)) - half,
          width: size, height: size, rotation: 37, style: {},
          anchor: { kind: "atom", objectId: molecule.id, atomId: "nitrogen" } };
        const objects = [molecule, first];
        const before = JSON.stringify(objects);
        const place = firstKind === "charge" ? nativeRadicalPlacementPointForAtom : nativeChargePlacementPointForAtom;
        const next = place(molecule, "nitrogen", objects, 792, 612)!;
        expect(next).toBeDefined();
        const center = { x: Math.max(9, Math.min(next.x, 783)), y: Math.max(9, Math.min(next.y, 603)) };
        const rotatedHalf = half * (Math.abs(Math.cos(37 * Math.PI / 180)) + Math.abs(Math.sin(37 * Math.PI / 180)));
        const clearOfFirst = (at: { x: number; y: number }) => Math.abs(at.x - first.x - half) >= 9 + rotatedHalf + 2 - 1e-8 ||
          Math.abs(at.y - first.y - half) >= 9 + rotatedHalf + 2 - 1e-8;
        const context = `${firstKind} first, size ${size}, coordinate ${coordinate}`;
        let clearSpotInReach = true;
        if (firstKind === "radical-dot") {
          // The charge stays where commit normalization still gives it to the nitrogen, and clears the dot
          // wherever a spot on the page within that reach does (in the corner none does: it overlaps least).
          const reach = electronMarkPlacementReachPx(molecule);
          expect(Math.hypot(center.x - coordinate, center.y - coordinate), context).toBeLessThanOrEqual(reach);
          clearSpotInReach = false;
          for (let dx = -reach; dx <= reach && !clearSpotInReach; dx += 0.5) for (let dy = -reach; dy <= reach; dy += 0.5) {
            const at = { x: coordinate + dx, y: coordinate + dy };
            if (Math.hypot(dx, dy) > reach || at.x < 9 || at.y < 9 || !clearOfFirst(at)) continue;
            clearSpotInReach = true;
            break;
          }
          // Away from the corner there always is one.
          if (coordinate !== 9) expect(clearSpotInReach, context).toBe(true);
        }
        if (clearSpotInReach) expect(clearOfFirst(center), context).toBe(true);
        expect(JSON.stringify(objects)).toBe(before);
      }
    }
  });
});

describe("a lone pair beside the H of an N-H", () => {
  // The N's H is written beside it, so a pair that must clear that label pushes out along its ray. A pair past
  // `electronMarkPlacementReachPx` is no longer taken for the N's by the commit normalization, which can drop it onto
  // another atom or leave it loose; where a ray needs that, the pair first tries the directions turned from it in equal
  // steps, inside the same gap, at the usual radius.
  const degrees = (radians: number) => radians * 180 / Math.PI;
  const turns = Array.from({ length: 12 }, (_, index) => index * 30);

  /** The N of a ring of `size` atoms (a pyrrole when 5, a piperidine when 6), turned `turn` degrees: it points `turn` from the ring's center. */
  function ringN(size: 5 | 6, turn: number): MoleculeObject {
    const radius = 22 / (2 * Math.sin(Math.PI / size));
    const center = { x: 300, y: 300 };
    const atoms = Array.from({ length: size }, (_, index) => {
      const angle = (turn + index * 360 / size) * Math.PI / 180;
      return { id: index === 0 ? "n" : `c${index}`, element: index === 0 ? "N" : "C", formalCharge: 0,
        x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) };
    });
    const bonds = atoms.map((atom, index) => ({ id: `b${index}`, fromAtomId: atom.id, toAtomId: atoms[(index + 1) % size]!.id,
      order: size === 5 && index % 2 === 1 ? "double" as const : "single" as const }));
    return { id: "molecule", type: "molecule", x: 250, y: 250, width: 100, height: 100, rotation: 0, style: {},
      structureFormat: "smiles", structure: "", atoms, bonds, superatoms: [], rGroups: [] };
  }

  /** A diethylamine's N with its two ethyl groups folded into a zigzag, `turn` degrees about the N. */
  function diethylamine(turn: number): MoleculeObject {
    const at = (from: { x: number; y: number }, angle: number) => ({ x: from.x + 22 * Math.cos(angle * Math.PI / 180), y: from.y + 22 * Math.sin(angle * Math.PI / 180) });
    const n = { x: 300, y: 300 }, first = at(n, turn + 54.75), second = at(n, turn - 54.75);
    const atoms = [{ id: "n", element: "N", formalCharge: 0, ...n },
      { id: "c1", element: "C", formalCharge: 0, ...first }, { id: "c2", element: "C", formalCharge: 0, ...at(first, turn - 5.25) },
      { id: "c3", element: "C", formalCharge: 0, ...second }, { id: "c4", element: "C", formalCharge: 0, ...at(second, turn + 5.25) }];
    const bonds = [["n", "c1"], ["c1", "c2"], ["n", "c3"], ["c3", "c4"]].map(([from, to], index) =>
      ({ id: `b${index}`, fromAtomId: from!, toAtomId: to!, order: "single" as const }));
    return { id: "molecule", type: "molecule", x: 250, y: 250, width: 100, height: 100, rotation: 0, style: {},
      structureFormat: "smiles", structure: "", atoms, bonds, superatoms: [], rGroups: [] };
  }

  const cases: [string, (turn: number) => MoleculeObject, (turn: number) => number][] = [
    ["pyrrole", turn => ringN(5, turn), turn => turn],
    ["piperidine", turn => ringN(6, turn), turn => turn],
    ["diethylamine", diethylamine, turn => turn + 180]
  ];

  it.each(cases)("puts the first pair of a %s's N within the distance the N keeps it, at every 30 degrees", (_name, build, _away) => {
    for (const turn of turns) {
      const molecule = build(turn);
      const atom = molecule.atoms[0]!;
      const reach = electronMarkPlacementReachPx(molecule);
      const plan = lonePairPlacementPlanForAtom(molecule, "n", [molecule], 792, 612)!;
      expect(plan, `${turn}`).toBeDefined();
      expect(Math.hypot(plan.center.x - atom.x, plan.center.y - atom.y), `${turn}`).toBeLessThanOrEqual(reach + 1e-9);
      // Clear of its label, as a pair pushed out along its ray is.
      const half = 9 * (Math.abs(Math.cos(plan.rotation * Math.PI / 180)) + Math.abs(Math.sin(plan.rotation * Math.PI / 180)));
      for (const label of moleculeLayoutLabelBoxes(molecule)) {
        expect(plan.center.x - half < label.x + label.width && plan.center.x + half > label.x &&
          plan.center.y - half < label.y + label.height && plan.center.y + half > label.y, `${turn}`).toBe(false);
      }
    }
  });

  it.each(cases)("leaves a %s's pair where it was where its ray stays within that distance, and turns it in 5 degree steps where not", (_name, build, away) => {
    let kept = 0, turned = 0;
    for (const turn of turns) {
      const molecule = build(turn);
      const atom = molecule.atoms[0]!;
      const reach = electronMarkPlacementReachPx(molecule);
      const wanted = away(turn) * Math.PI / 180;
      // The pair the user asks for along the ray the gap's bisector gives: never turned, as far out as the label needs.
      const asked = lonePairPlacementPlanForAtom(molecule, "n", [molecule], 792, 612, wanted)!;
      const plan = lonePairPlacementPlanForAtom(molecule, "n", [molecule], 792, 612)!;
      expectDirection(asked, wanted, atom);
      if (Math.hypot(asked.center.x - atom.x, asked.center.y - atom.y) <= reach + 1e-9) {
        expect(plan, `${turn}`).toEqual(asked);
        kept += 1;
        continue;
      }
      const step = degrees(Math.atan2(plan.center.y - atom.y, plan.center.x - atom.x) - wanted);
      const steps = Math.round(step / 5);
      expect(Math.abs(steps), `${turn}`).toBeGreaterThan(0);
      expect(Math.abs(step - steps * 5) % 360 < 1e-6 || Math.abs(Math.abs(step - steps * 5) - 360) < 1e-6, `${turn}: ${step}`).toBe(true);
      turned += 1;
    }
    expect(kept + turned).toBe(12);
    expect(turned, "some turns need it").toBeGreaterThan(0);
  });

  it.each(cases)("keeps the pairs of a %s's N clear of the pairs already there, as it turns them", (_name, build) => {
    for (const turn of turns) {
      const molecule = build(turn);
      const marks: ElectronMarkObject[] = [];
      for (let count = 0; count < 3; count++) {
        const plan = lonePairPlacementPlanForAtom(molecule, "n", [molecule, ...marks], 792, 612);
        if (!plan) break;
        const mark: ElectronMarkObject = { id: `pair-${count}`, type: "electron-mark", markKind: "lone-pair", x: plan.center.x - 9, y: plan.center.y - 9,
          width: 18, height: 18, rotation: plan.rotation, style: {}, anchor: { kind: "atom", objectId: "molecule", atomId: "n" } };
        for (const earlier of marks) {
          expect(Math.hypot(plan.center.x - (earlier.x + 9), plan.center.y - (earlier.y + 9)), `${turn}: pair ${count + 1} beside pair ${earlier.id}`)
            .toBeGreaterThanOrEqual(electronMarkInkRadius(earlier) + electronMarkInkRadius(mark));
        }
        marks.push(mark);
      }
      expect(marks.length, `${turn}`).toBeGreaterThanOrEqual(2);
    }
  });
});

describe("a lone pair beside the H of an N-H, past its first gap and among other molecules", () => {
  // The pair of an N whose label draws an H stands at the usual radius where that is clear, and as far out as its label needs only where
  // nothing is. The first gap's turned directions are not the only place: the other gaps and then every direction are searched, and the
  // spots taken clear the same ink the other mark tools clear: the molecule's own, every other molecule's, and the marks.
  const at = (from: { x: number; y: number }, degrees: number, length: number) =>
    ({ x: from.x + length * Math.cos(degrees * Math.PI / 180), y: from.y + length * Math.sin(degrees * Math.PI / 180) });
  type Place = { x: number; y: number };
  function molecule(id: string, atoms: [string, string, Place][], bonds: [string, string, MoleculeObject["bonds"][number]["order"]][]): MoleculeObject {
    return { id, type: "molecule", x: 200, y: 200, width: 200, height: 200, rotation: 0, style: {}, structureFormat: "smiles", structure: "",
      atoms: atoms.map(([atomId, element, place]) => ({ id: atomId, element, formalCharge: 0, x: place.x, y: place.y })),
      bonds: bonds.map(([from, to, order], index) => ({ id: `${id}-b${index}`, fromAtomId: from, toAtomId: to, order })), superatoms: [], rGroups: [] };
  }
  /** The distance from `point` to the rectangle, and to the segment. */
  const toBox = (point: Place, box: { x: number; y: number; width: number; height: number }) =>
    Math.hypot(Math.max(box.x - point.x, 0, point.x - box.x - box.width), Math.max(box.y - point.y, 0, point.y - box.y - box.height));
  const toSegment = (point: Place, from: Place, to: Place) => {
    const dx = to.x - from.x, dy = to.y - from.y;
    const along = Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(point.x - from.x - along * dx, point.y - from.y - along * dy);
  };
  const inkOf = (plan: { rotation: number }) => electronMarkInkRadius({ id: "pair", type: "electron-mark", markKind: "lone-pair", x: 0, y: 0,
    width: 18, height: 18, rotation: plan.rotation, style: {}, anchor: { kind: "free" } } as unknown as ElectronMarkObject);
  /** How near the ink of a pair at `center` comes to the labels and bonds of `other`, less its own radius: negative where they meet. */
  const clearance = (plan: { center: Place; rotation: number }, other: MoleculeObject) => Math.min(
    ...moleculeLayoutLabelBoxes(other).map(box => toBox(plan.center, box)),
    ...other.bonds.filter(bond => bond.order !== "hydrogen").map(bond => toSegment(plan.center,
      other.atoms.find(atom => atom.id === bond.fromAtomId)!, other.atoms.find(atom => atom.id === bond.toAtomId)!))) - inkOf(plan);

  /** A uracil turned `turn` degrees, the N-H of `ring` ("n1" or "n3") giving to the O of a formaldehyde `out` bond lengths straight out of it. */
  function uracil(turn: number, ring: "n1" | "n3", out: number): MoleculeObject {
    const center = { x: 300, y: 300 }, angles = [-30, 30, 90, 150, 210, 270].map(angle => angle + turn);
    const names = ["n1", "c2", "n3", "c4", "c5", "c6"], places = angles.map(angle => at(center, angle, 22));
    const outward = angles[ring === "n1" ? 0 : 2]!, from = places[ring === "n1" ? 0 : 2]!, oxygen = at(from, outward, out * 22);
    return molecule("molecule", [
      ...names.map((name, index): [string, string, Place] => [name, index === 0 || index === 2 ? "N" : "C", places[index]!]),
      ["o2", "O", at(places[1]!, angles[1]!, 22)], ["o4", "O", at(places[3]!, angles[3]!, 22)],
      ["of", "O", oxygen], ["cf", "C", at(oxygen, outward, 22)]
    ], [
      ...names.map((name, index): [string, string, "single" | "double"] => [name, names[(index + 1) % 6]!, index === 4 ? "double" : "single"]),
      ["c2", "o2", "double"], ["c4", "o4", "double"], ["of", "cf", "double"], [ring, "of", "hydrogen"]]);
  }

  it.each([2, 1.5])("keeps a uracil's N-H pair within the distance the N keeps it where the O it gives to is %s bond lengths straight out, at every 30 degrees", out => {
    let needed = 0, checked = 0;
    for (let turn = 0; turn < 360; turn += 30) for (const ring of ["n1", "n3"] as const) {
      const m = uracil(turn, ring, out), atom = m.atoms.find(({ id }) => id === ring)!, reach = electronMarkPlacementReachPx(m);
      const name = `${turn} ${ring}`;
      const plan = lonePairPlacementPlanForAtom(m, ring, [m], 792, 612)!;
      expect(plan, name).toBeDefined();
      expect(Math.hypot(plan.center.x - atom.x, plan.center.y - atom.y), name).toBeLessThanOrEqual(reach + 1e-9);
      // The first gap's own place, the one straight out where the H and the hydrogen bond stand, is as far out as its label needs.
      const outward = (ring === "n1" ? -30 : 90) + turn;
      const asked = lonePairPlacementPlanForAtom(m, ring, [m], 792, 612, outward * Math.PI / 180)!;
      if (Math.hypot(asked.center.x - atom.x, asked.center.y - atom.y) > reach + 1e-9) needed += 1;
      // Clear of every label and of every line of the molecule's own, the hydrogen bond's included.
      for (const box of moleculeLayoutLabelBoxes(m)) expect(toBox(plan.center, box) - inkOf(plan), `${name}: label of atom ${box.atom}`).toBeGreaterThanOrEqual(-1e-6);
      for (const bond of m.bonds) {
        const [from, to] = [bond.fromAtomId, bond.toAtomId].map(id => m.atoms.find(candidate => candidate.id === id)!);
        expect(toSegment(plan.center, from!, to!) - inkOf(plan), `${name}: ${bond.order} bond ${bond.id}`).toBeGreaterThanOrEqual(-1e-6);
      }
      checked += 1;
    }
    expect(checked).toBe(24);
    expect(needed, "some turns leave the first gap without a place within reach").toBeGreaterThan(2);
  });

  it("puts no part of a pyrrole's pair on the O and bonds of an acetone beside it, the O 22 or 28 px out at every 15 degrees", () => {
    let checked = 0;
    for (const reach of [22, 28]) for (let degrees = 0; degrees < 360; degrees += 15) {
      const radius = 22 / (2 * Math.sin(Math.PI / 5)), center = { x: 300, y: 300 };
      const ring = Array.from({ length: 5 }, (_, index) => at(center, -90 + index * 72, radius));
      const pyrrole = molecule("molecule", ring.map((place, index): [string, string, Place] => [index === 0 ? "n" : `c${index}`, index === 0 ? "N" : "C", place]),
        ring.map((_, index): [string, string, "single" | "double"] => [index === 0 ? "n" : `c${index}`, index === 4 ? "n" : `c${index + 1}`, index % 2 === 1 ? "double" : "single"]));
      const nitrogen = pyrrole.atoms[0]!, oxygen = at(nitrogen, degrees, reach), carbon = at(oxygen, degrees + 20, 22);
      if (ring.some(place => Math.hypot(place.x - oxygen.x, place.y - oxygen.y) < 14)) continue;
      const acetone = molecule("acetone", [["o", "O", oxygen], ["c", "C", carbon], ["m1", "C", at(carbon, degrees + 80, 22)], ["m2", "C", at(carbon, degrees - 40, 22)]],
        [["o", "c", "double"], ["c", "m1", "single"], ["c", "m2", "single"]]);
      const name = `${reach} px at ${degrees}`;
      const plan = lonePairPlacementPlanForAtom(pyrrole, "n", [pyrrole, acetone], 792, 612)!;
      expect(plan, name).toBeDefined();
      expect(clearance(plan, acetone), name).toBeGreaterThanOrEqual(-1e-6);
      expect(Math.hypot(plan.center.x - nitrogen.x, plan.center.y - nitrogen.y), name).toBeLessThanOrEqual(electronMarkPlacementReachPx(pyrrole) + 1e-9);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(20);
  });

  it("keeps a pyrrole pointing up off the O of an acetone 22 px to its right and 12 px above its N", () => {
    const radius = 22 / (2 * Math.sin(Math.PI / 5)), center = { x: 300, y: 300 };
    const ring = Array.from({ length: 5 }, (_, index) => at(center, -90 + index * 72, radius));
    const pyrrole = molecule("molecule", ring.map((place, index): [string, string, Place] => [index === 0 ? "n" : `c${index}`, index === 0 ? "N" : "C", place]),
      ring.map((_, index): [string, string, "single" | "double"] => [index === 0 ? "n" : `c${index}`, index === 4 ? "n" : `c${index + 1}`, index % 2 === 1 ? "double" : "single"]));
    const nitrogen = pyrrole.atoms[0]!, oxygen = { x: nitrogen.x + 22, y: nitrogen.y - 12 }, carbon = at(oxygen, 0, 22);
    const acetone = molecule("acetone", [["o", "O", oxygen], ["c", "C", carbon], ["m1", "C", at(carbon, 60, 22)], ["m2", "C", at(carbon, -60, 22)]],
      [["o", "c", "double"], ["c", "m1", "single"], ["c", "m2", "single"]]);
    const plan = lonePairPlacementPlanForAtom(pyrrole, "n", [pyrrole, acetone], 792, 612)!;
    // Its ink is at least its own radius from the O's letter, and about as far from the O as the N is.
    expect(clearance(plan, acetone)).toBeGreaterThanOrEqual(-1e-6);
    expect(Math.hypot(plan.center.x - oxygen.x, plan.center.y - oxygen.y)).toBeGreaterThan(20);
    // An acetone 300 px away is no obstacle: the pair stands where it does with the pyrrole alone.
    const far = { ...acetone, atoms: acetone.atoms.map(atom => ({ ...atom, x: atom.x + 300 })) };
    expect(lonePairPlacementPlanForAtom(pyrrole, "n", [pyrrole, far], 792, 612)).toEqual(lonePairPlacementPlanForAtom(pyrrole, "n", [pyrrole], 792, 612));
  });
});
