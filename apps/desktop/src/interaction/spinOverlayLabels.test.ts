// The Spin 3D overlay's labels for a frame (`spinOverlayLabelLayouts`) are the labels the page draws once the
// molecule is flattened at that angle: the text, the side it reads from, the characters on the atom, the place and
// the layout, a charge sign kept clear of the bonds included. The page is the reference here, through the real
// flatten (`flattenNativeMolecule3d`) and the page's own plan (`planMoleculeAtomLabels`), never a copy of the
// overlay's steps. The benchmark times a frame's labels on a ~440-atom peptide against two earlier overlays; it
// runs only with CHEMDRAFT_SPIN_LABEL_BENCH=1, since its assertion is a timing.

import { describe, expect, it } from "vitest";
import { createEmptyDocument, type MoleculeObject, type NativeDrawingStyle, nativeDrawingStyleFromObjectStyle } from "@chemdraft/chem-core";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import { createSmilesMolecule, pastedStructureDepictionFromMolfile } from "@chemdraft/document-workflow-core";
import {
  atomLabelAnchorOffset, atomLabelBondDirections, atomLabelLayout, atomLabelLayoutsClearOfNeighbourLabels, atomLabelRunClipShapes,
  nativeElementFromAtomLabel, nonElementAtomLabelPlacement, type PageSvgFragment, planMoleculeAtomLabels,
  planPageSvgRender, recordedLabelBondSide
} from "@chemdraft/layout-engine";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { flattenNativeMolecule3d } from "../documentWorkflow";
import { type Quaternion, quatFromAxisAngle, quatMultiply, quatNormalize, quatToViewMatrix, type Vec3 } from "./rotation3d";
import { overlayScale, projectSpin, spinJoinedBondFragments, type SpinProjection } from "./spinOverlay";
import { type SpinOverlayLabel, type SpinOverlayLabelSource, spinOverlayLabelLayouts } from "./spinOverlayLabels";

const triad = "N[C@@H](CO)C(=O)N[C@@H](CCCCN)C(=O)N[C@@H](CC(=O)O)C(=O)";
const peptideSmiles = `${triad.repeat(19)}O`;
// The same peptide with charged side chains and termini: every lysine an ammonium, every aspartate a carboxylate.
const chargedTriad = "N[C@@H](CO)C(=O)N[C@@H](CCCC[NH3+])C(=O)N[C@@H](CC(=O)[O-])C(=O)";
const chargedPeptideSmiles = `[NH3+]${chargedTriad.slice(1)}${chargedTriad.repeat(18)}[O-]`;
const nitrobenzeneSmiles = "c1ccc(cc1)[N+](=O)[O-]";

interface Session extends SpinOverlayLabelSource {
  bondPairs: [number, number][];
  coords3d: Float64Array;
  placement: { centerX: number; centerY: number; scale: number };
  drawingStyle: NativeDrawingStyle;
}

/** The molecule pasted from SMILES. */
const pasted = (smiles: string): MoleculeObject => createSmilesMolecule(createEmptyDocument(), { x: 300, y: 300 },
  pastedStructureDepictionFromMolfile(depictSmiles2D(smiles).molfile), smiles);

/** A spin session over the molecule (or its SMILES, pasted) as `spinPlacementFor` opens one. Its 3D coordinates are
 * the drawing's lifted off the page by a deterministic ripple: enough depth for turns to change the picture
 * (`ripple` 0: the flat drawing, whose bonds keep their length as it turns in the page). */
function session(source: string | MoleculeObject, ripple = 0.8): Session {
  const molecule = typeof source === "string" ? pasted(source) : source;
  const atomIndex = new Map(molecule.atoms.map((atom, index) => [atom.id, index] as const));
  const bondPairs: [number, number][] = molecule.bonds.flatMap((bond) => {
    const from = atomIndex.get(bond.fromAtomId);
    const to = atomIndex.get(bond.toAtomId);
    return from === undefined || to === undefined ? [] : [[from, to] as [number, number]];
  });
  const plans = new Map(planMoleculeAtomLabels(molecule).map((plan) => [plan.atom.id, plan]));
  const coords3d = new Float64Array(molecule.atoms.length * 3);
  molecule.atoms.forEach((atom, index) => {
    coords3d[index * 3] = atom.x / 20;
    coords3d[index * 3 + 1] = -atom.y / 20;
    coords3d[index * 3 + 2] = Math.sin(index * 0.7) * ripple;
  });
  const points = molecule.atoms.map((atom) => ({ x: atom.x, y: atom.y }));
  const centerX = points.reduce((sum, point) => sum + point.x, 0) / points.length;
  const centerY = points.reduce((sum, point) => sum + point.y, 0) / points.length;
  return {
    sourceMolecule: molecule,
    bondPairs,
    atomLabels: molecule.atoms.map((atom) => plans.get(atom.id)?.label),
    atomLabelStyles: molecule.atoms.map((atom) => plans.get(atom.id)?.drawingStyle),
    atoms: molecule.atoms,
    coords3d,
    placement: { centerX, centerY, scale: overlayScale(points, coords3d, bondPairs) },
    drawingStyle: nativeDrawingStyleFromObjectStyle(molecule.style)
  };
}

/** A paced drag: `count` frames, each turned a little further about a tilted axis. */
function frames(count: number): Quaternion[] {
  const step = quatFromAxisAngle([0.3, 1, 0.2], 0.09);
  const quats: Quaternion[] = [quatNormalize(quatFromAxisAngle([1, 0, 0], 0.25))];
  while (quats.length < count) quats.push(quatNormalize(quatMultiply(step, quats[quats.length - 1]!)));
  return quats;
}

/** Benchmark baseline: round 9's overlay labels, as `Spin3dOverlayView` computed them: every bond read for every label, then the
 * neighbour pass over every label. */
function round9Labels(state: Session, projection: SpinProjection) {
  const projectedByIndex = new Map(projection.atoms.map((atom) => [atom.index, atom]));
  const projectedAtomById = new Map(state.atoms.flatMap((source, index) => {
    const projected = projectedByIndex.get(index);
    return projected ? [[source.id, { x: projected.sx, y: projected.sy }] as const] : [];
  }));
  const heavyNeighbourIndices: number[][] = state.atoms.map(() => []);
  state.bondPairs.forEach(([from, to]) => {
    if (nativeElementFromAtomLabel(state.atoms[to]?.element ?? "") !== "H") heavyNeighbourIndices[from]?.push(to);
    if (nativeElementFromAtomLabel(state.atoms[from]?.element ?? "") !== "H") heavyNeighbourIndices[to]?.push(from);
  });
  const laidOut = projection.atoms.flatMap((atom) => {
    const drawnLabel = state.atomLabels[atom.index];
    if (!drawnLabel) return [];
    const labelStyle = state.atomLabelStyles[atom.index] ?? state.drawingStyle;
    const groupAtom = state.atoms[atom.index];
    const placement = groupAtom
      ? nonElementAtomLabelPlacement(
          { ...groupAtom, x: atom.sx, y: atom.sy },
          (heavyNeighbourIndices[atom.index] ?? []).flatMap((index) => {
            const neighbour = projectedByIndex.get(index);
            return neighbour ? [{ x: neighbour.sx, y: neighbour.sy }] : [];
          }),
          labelStyle,
          recordedLabelBondSide(groupAtom, heavyNeighbourIndices[atom.index]?.map((index) => state.atoms[index]?.id).filter((id): id is string => id !== undefined) ?? [])
        )
      : undefined;
    const label = placement?.label ?? drawnLabel;
    const bondDirections = groupAtom
      ? atomLabelBondDirections({ id: groupAtom.id, x: atom.sx, y: atom.sy, labelOffset: groupAtom.labelOffset },
        state.sourceMolecule.bonds, projectedAtomById, labelStyle, { molecule: state.sourceMolecule })
      : undefined;
    const layout = atomLabelLayout(label, labelStyle, placement?.anchor, bondDirections);
    const anchorOffset = groupAtom ? atomLabelAnchorOffset(groupAtom, label, labelStyle, layout) : { x: 0, y: 0 };
    return [{ atom, label, labelStyle, labelAnchor: placement?.anchor, bondDirections, layout, anchorOffset }];
  });
  const clear = atomLabelLayoutsClearOfNeighbourLabels(laidOut.map((entry) => ({
    anchor: { x: entry.atom.sx + entry.anchorOffset.x, y: entry.atom.sy + entry.anchorOffset.y },
    label: entry.label,
    drawingStyle: entry.labelStyle,
    labelAnchor: entry.labelAnchor,
    bondDirections: entry.bondDirections,
    layout: entry.layout
  })));
  return laidOut.map((entry, index) => ({ ...entry, layout: clear[index]! }));
}

/** Benchmark baseline, before J2b: each label laid out with no bonds read and no neighbour pass. */
function oldStyleLabels(state: Session, projection: SpinProjection) {
  const projectedByIndex = new Map(projection.atoms.map((atom) => [atom.index, atom]));
  const heavyNeighbourIndices: number[][] = state.atoms.map(() => []);
  state.bondPairs.forEach(([from, to]) => {
    if (nativeElementFromAtomLabel(state.atoms[to]?.element ?? "") !== "H") heavyNeighbourIndices[from]?.push(to);
    if (nativeElementFromAtomLabel(state.atoms[from]?.element ?? "") !== "H") heavyNeighbourIndices[to]?.push(from);
  });
  return projection.atoms.flatMap((atom) => {
    const drawnLabel = state.atomLabels[atom.index];
    if (!drawnLabel) return [];
    const labelStyle = state.atomLabelStyles[atom.index] ?? state.drawingStyle;
    const groupAtom = state.atoms[atom.index];
    const placement = groupAtom
      ? nonElementAtomLabelPlacement(
          { ...groupAtom, x: atom.sx, y: atom.sy },
          (heavyNeighbourIndices[atom.index] ?? []).flatMap((index) => {
            const neighbour = projectedByIndex.get(index);
            return neighbour ? [{ x: neighbour.sx, y: neighbour.sy }] : [];
          }),
          labelStyle,
          recordedLabelBondSide(groupAtom, heavyNeighbourIndices[atom.index]?.map((index) => state.atoms[index]?.id).filter((id): id is string => id !== undefined) ?? [])
        )
      : undefined;
    const label = placement?.label ?? drawnLabel;
    const layout = atomLabelLayout(label, labelStyle, placement?.anchor);
    const anchorOffset = groupAtom ? atomLabelAnchorOffset(groupAtom, label, labelStyle, layout) : { x: 0, y: 0 };
    return [{ atom, label, layout, anchorOffset }];
  });
}

/** What a frame paints of each label: its atom, text, the characters on the atom, its place, and its layout. */
const painted = (labels: readonly SpinOverlayLabel[]) => labels.map(({ atom, label, labelAnchor, anchorOffset, layout }) =>
  ({ index: atom.index, label, labelAnchor, x: atom.sx + anchorOffset.x, y: atom.sy + anchorOffset.y, layout }));

/** The same of the labels the page draws for a molecule. */
const drawn = (molecule: MoleculeObject) => planMoleculeAtomLabels(molecule).map(({ atom, label, labelAnchor, anchor, layout }) =>
  ({ index: molecule.atoms.findIndex(({ id }) => id === atom.id), label, labelAnchor, x: anchor.x, y: anchor.y, layout }));

/** The source molecule with its atoms where a frame projects them: the page's drawing before a depth cue. */
const projectedMolecule = (state: Session, projection: SpinProjection): MoleculeObject => ({
  ...state.sourceMolecule,
  atoms: state.atoms.map((atom, index) => ({ ...atom, x: projection.atoms[index]!.sx, y: projection.atoms[index]!.sy }))
});

/** A full turn in 7.5 degree steps, begun off the drawing so that no step sets a bond exactly upright. */
const fullTurn = (axis: Vec3): Quaternion[] => Array.from({ length: 48 }, (_, step) =>
  quatFromAxisAngle(axis, (2.3 + step * 7.5) * Math.PI / 180));

/** An ethyl whose third node is `node`, opened from a file that states where the label's symbol is drawn. */
function imported(node: string, symbol: string): MoleculeObject {
  const opened = openChemDraftPayload(`<CDXML><page id="1" BoundingBox="0 0 612 792"><fragment id="10">
    <n id="11" p="200 200"/><n id="12" p="212.5 192.8"/>
    <n id="13" p="225 200" ${node}><t id="14" p="221.1 203.9" LabelAlignment="Left"><s font="3" size="10" face="96">${symbol}</s></t></n>
    <b id="15" B="11" E="12"/><b id="16" B="12" E="13"/>
  </fragment></page></CDXML>`).document!;
  const molecule = opened.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  expect(molecule.atoms[2]!.labelOffset).toBeDefined();
  return molecule;
}

/** A dimethylamine nitrogen coordinated to an iron: its dashed bond costs it no hydrogen, so it reads "NH". */
function coordinatedAmine(): MoleculeObject {
  const molecule = pasted("CN([Fe])C");
  return { ...molecule, bonds: molecule.bonds.map((bond) =>
    [bond.fromAtomId, bond.toAtomId].some((id) => molecule.atoms.find((atom) => atom.id === id)!.element === "Fe")
      ? { ...bond, display: { ...bond.display, bondStyle: "dashed" as const } } : bond) };
}

/** Ethanol, its OH hydrogen-bonded to an ammonia (or, `amine` true, ethylamine to a water) at a bond's length. */
function hydrogenBonded(amine = false): MoleculeObject {
  const molecule = pasted(amine ? "CCNO" : "CCON");
  const elementOf = (id: string) => molecule.atoms.find((atom) => atom.id === id)!.element;
  return { ...molecule, bonds: molecule.bonds.map((bond) =>
    elementOf(bond.fromAtomId) !== "C" && elementOf(bond.toAtomId) !== "C" ? { ...bond, order: "hydrogen" as const } : bond) };
}

/** The coordinated amine with its dative bond drawn as an arrow, to the iron or (`reversed`) from it. */
function arrowAmine(reversed = false): MoleculeObject {
  const molecule = coordinatedAmine();
  const iron = molecule.atoms.find((atom) => atom.element === "Fe")!.id;
  return { ...molecule, bonds: molecule.bonds.map((bond) => {
    if (bond.display?.bondStyle !== "dashed") return bond;
    const nitrogen = bond.fromAtomId === iron ? bond.toAtomId : bond.fromAtomId;
    return { ...bond, display: { ...bond.display, dativeArrow: true },
      fromAtomId: reversed ? iron : nitrogen, toAtomId: reversed ? nitrogen : iron };
  }) };
}

/** Pasted ethane with its second carbon relabelled. */
function relabelled(atom: Partial<MoleculeObject["atoms"][number]>): MoleculeObject {
  const molecule = pasted("CC");
  return { ...molecule, atoms: molecule.atoms.map((source, index) => index === 1 ? { ...source, ...atom } : source) };
}

const turnedLabels: { name: string; molecule: () => MoleculeObject; reads: string[] }[] = [
  { name: "an ethanol OH", molecule: () => pasted("CCO"), reads: ["HO", "OH"] },
  { name: "an amine NH2", molecule: () => pasted("CCN"), reads: ["H2N", "NH2"] },
  { name: "an ammonium NH3+", molecule: () => pasted("CC[NH3+]"), reads: ["H3N+", "NH3+"] },
  { name: "an imported OH, its O on the origin", molecule: () => imported('Element="8" NumHydrogens="1"', "OH"), reads: ["HO", "OH"] },
  { name: "an imported NH2, its N on the origin", molecule: () => imported('Element="7" NumHydrogens="2"', "NH2"), reads: ["H2N", "NH2"] },
  { name: "a coordinated NH", molecule: coordinatedAmine, reads: ["Fe", "NH"] },
  { name: "an NH with an arrow to its metal", molecule: () => arrowAmine(), reads: ["Fe", "NH"] },
  { name: "an NH with an arrow from its metal", molecule: () => arrowAmine(true), reads: ["Fe", "NH"] },
  { name: "an OH hydrogen-bonded to an NH3", molecule: () => hydrogenBonded(), reads: ["H3N", "NH3", "OH"] },
  { name: "an NH2 hydrogen-bonded to a water", molecule: () => hydrogenBonded(true), reads: ["H2O", "NH2", "OH2"] },
  { name: "a stated hydrogen count", molecule: () => relabelled({ element: "O", hydrogenCount: 2 }), reads: ["H2O", "OH2"] },
  { name: "an isotope", molecule: () => relabelled({ element: "O", isotope: 18 }), reads: ["18OH"] },
  { name: "a typed OH", molecule: () => relabelled({ element: "OH", labelLiteral: true }), reads: ["OH"] },
  { name: "a typed ammonium", molecule: () => relabelled({ element: "NH3", formalCharge: 1, labelLiteral: true }), reads: ["H3N+", "NH3+"] },
  { name: "a CO2Et group", molecule: () => relabelled({ element: "CO2Et", labelLiteral: true }), reads: ["CO2Et", "EtO2C"] },
  { name: "a bare O-", molecule: () => relabelled({ element: "O", formalCharge: -1 }), reads: ["O-"] }
];

describe("Spin 3D overlay labels", () => {
  describe.each(turnedLabels)("$name", ({ name, molecule, reads }) => {
    it.each([
      { turn: "in the page", axis: [0, 0, 1] as Vec3 },
      { turn: "about the upright axis", axis: [0, 1, 0] as Vec3 },
      { turn: "about a tilted axis", axis: [0.3, 1, 0.2] as Vec3 }
    ])("is the label the page draws after release, over a full turn $turn", ({ axis }) => {
      const state = session(molecule());
      const seen = new Set<string>();
      for (const quat of fullTurn(axis)) {
        const projection = projectSpin(state.coords3d, state.bondPairs, quat, state.placement);
        const labels = painted(spinOverlayLabelLayouts(state, projection, state.drawingStyle));
        const flattened = flattenNativeMolecule3d(state.sourceMolecule, state.coords3d, quatToViewMatrix(quat), { placement: state.placement });
        expect(flattened.status, flattened.refusalReasons.join(" ")).toBe("committed");
        const page = drawn(flattened.molecule!);
        expect(labels.map(({ index, label, labelAnchor }) => ({ index, label, side: labelAnchor?.side, length: labelAnchor?.length })))
          .toEqual(page.map(({ index, label, labelAnchor }) => ({ index, label, side: labelAnchor?.side, length: labelAnchor?.length })));
        labels.forEach((label, index) => {
          expect(label.x).toBeCloseTo(page[index]!.x, 6);
          expect(label.y).toBeCloseTo(page[index]!.y, 6);
          seen.add(label.label);
        });
      }
      expect([...seen].sort()).toEqual(reads);
    });

    // "18OH" is left out: its mass number reaches past the end of a pasted bond, on the page as here. So does the 2
    // of an NH2 between two bonds.
    it.skipIf(reads[0] === "18OH" || name === "an NH2 hydrogen-bonded to a water")("has no bond drawn through its letters", () => {
      const state = session(molecule(), 0);
      for (const quat of fullTurn([0, 0, 1])) {
        const projection = projectSpin(state.coords3d, state.bondPairs, quat, state.placement);
        const lines = spinJoinedBondFragments(state.sourceMolecule, projection, []).flatMap(({ children }) => children)
          .flatMap((child) => child.kind === "element" && child.tag === "line" ? [child.attrs] : []);
        expect(lines).toHaveLength(state.sourceMolecule.bonds.length);
        for (const { label, labelStyle, layout, atom, anchorOffset } of spinOverlayLabelLayouts(state, projection, state.drawingStyle)) {
          const glyphs = atomLabelRunClipShapes(layout.runs, labelStyle)!;
          for (const line of lines) {
            // Within the oval in a glyph's ink box: a bond may end inside the empty corner a round O leaves.
            for (let step = 0; step <= 100; step++) {
              const x = Number(line.x1) + (Number(line.x2) - Number(line.x1)) * step / 100 - atom.sx - anchorOffset.x;
              const y = Number(line.y1) + (Number(line.y2) - Number(line.y1)) * step / 100 - atom.sy - anchorOffset.y;
              const crossed = glyphs.some(({ box }) =>
                Math.hypot((x - box.x) / box.width - 0.5, (y - box.y) / box.height - 0.5) < 0.5);
              expect(crossed, `${label} is crossed at ${x}, ${y}`).toBe(false);
            }
          }
        }
      }
    });
  });

  it.each([
    { name: "an OH and an NH3", amine: false }, { name: "an NH2 and a water", amine: true }
  ])("draws the hydrogen bond between $name, and every bond beside it, just where the page draws them", ({ amine }) => {
    const state = session(hydrogenBonded(amine));
    const lines = (fragment: PageSvgFragment): Record<string, unknown>[] => fragment.kind !== "element" ? []
      : fragment.tag === "line" && String(fragment.attrs.class).startsWith("native-bond-line")
        ? [Object.fromEntries(["data-bond-id", "x1", "y1", "x2", "y2", "stroke-dasharray"].map((key) => [key, fragment.attrs[key]]))]
        : fragment.children.flatMap(lines);
    const byId = (drawnLines: Record<string, unknown>[]) => new Map(drawnLines.map((line) => [line["data-bond-id"], line]));
    const hydrogenBond = state.sourceMolecule.bonds.find((bond) => bond.order === "hydrogen")!;
    for (const quat of frames(24)) {
      const projection = projectSpin(state.coords3d, state.bondPairs, quat, state.placement);
      const overlay = byId(spinJoinedBondFragments(state.sourceMolecule, projection, []).flatMap(lines));
      const page = { ...createEmptyDocument().pages[0]!, objects: [projectedMolecule(state, projection)] };
      expect(overlay).toEqual(byId(planPageSvgRender(page).fragments.flatMap(lines)));
      expect(overlay.size).toBe(state.sourceMolecule.bonds.length);
      expect(overlay.get(hydrogenBond.id)!["stroke-dasharray"]).toBeDefined();
    }
  });

  it.each([
    { name: "charged nitrobenzene", smiles: nitrobenzeneSmiles },
    { name: "the benchmark peptide", smiles: peptideSmiles },
    { name: "the charged peptide", smiles: chargedPeptideSmiles }
  ])("lay out every frame exactly as the page lays out the projected drawing: $name", ({ smiles }) => {
    const state = session(smiles);
    let signLabels = 0;
    for (const quat of frames(24)) {
      const projection = projectSpin(state.coords3d, state.bondPairs, quat, state.placement);
      const labels = spinOverlayLabelLayouts(state, projection, state.drawingStyle);
      expect(painted(labels)).toEqual(drawn(projectedMolecule(state, projection)));
      // Only a charged label reads bonds.
      for (const entry of labels) {
        if (entry.bondDirections) signLabels++;
        else expect(entry.label).not.toMatch(/[+\-−]$/u);
      }
    }
    if (smiles !== peptideSmiles) expect(signLabels).toBeGreaterThan(0);
  });

  it("moves a nitro group's signs off its bonds in some frame, so the equality above compares moved signs", () => {
    const state = session(nitrobenzeneSmiles);
    const moved = frames(24).some((quat) => {
      const projection = projectSpin(state.coords3d, state.bondPairs, quat, state.placement);
      return spinOverlayLabelLayouts(state, projection, state.drawingStyle).some((entry) => {
        const ordinary = atomLabelLayout(entry.label, entry.labelStyle, entry.labelAnchor);
        return JSON.stringify(ordinary.runs) !== JSON.stringify(entry.layout.runs);
      });
    });
    expect(moved).toBe(true);
  });
});

const bench = process.env.CHEMDRAFT_SPIN_LABEL_BENCH === "1";

describe.skipIf(!bench)("Spin 3D overlay label cost per frame (CHEMDRAFT_SPIN_LABEL_BENCH=1)", () => {
  const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  };
  /** Median ms per frame over `count` frames, after warming up on the same frames. */
  const time = (state: Session, run: (projection: SpinProjection) => unknown, count = 31) => {
    const projections = frames(count).map((quat) => projectSpin(state.coords3d, state.bondPairs, quat, state.placement));
    for (let pass = 0; pass < 3; pass++) for (const projection of projections) run(projection);
    const samples: number[] = [];
    for (let pass = 0; pass < 3; pass++) {
      for (const projection of projections) {
        const start = performance.now();
        run(projection);
        samples.push(performance.now() - start);
      }
    }
    return median(samples);
  };

  it.each([
    { name: "peptide", smiles: peptideSmiles },
    { name: "charged peptide", smiles: chargedPeptideSmiles }
  ])("cuts J2b's added cost over the old-style path by at least 60 percent: $name", ({ name, smiles }) => {
    const state = session(smiles);
    const labelled = state.atomLabels.filter(Boolean).length;
    const old = time(state, (projection) => oldStyleLabels(state, projection));
    const round9 = time(state, (projection) => round9Labels(state, projection));
    const current = time(state, (projection) => spinOverlayLabelLayouts(state, projection, state.drawingStyle));
    const cut = 1 - (current - old) / (round9 - old);
    console.log(`[spin-label-bench] ${name}: ${state.atoms.length} atoms, ${labelled} labels; ms/frame (median of 93): `
      + `old-style ${old.toFixed(3)}, round 9 ${round9.toFixed(3)}, new ${current.toFixed(3)}; `
      + `J2b added cost cut ${(cut * 100).toFixed(1)}%`);
    expect(cut).toBeGreaterThanOrEqual(0.6);
  }, 120_000);
});
