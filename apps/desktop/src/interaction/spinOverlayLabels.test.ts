// The Spin 3D overlay's labels for a frame (`spinOverlayLabelLayouts`) are the labels the page draws once the
// molecule is flattened at that angle: the text, the side it reads from, the characters on the atom, the place and
// the layout, a charge sign kept clear of the bonds included. The page is the reference here, through the real
// flatten (`flattenNativeMolecule3d`) and the page's own plan (`planMoleculeAtomLabels`), never a copy of the
// overlay's steps. The benchmark times a frame's labels on a ~440-atom peptide against two earlier overlays; it
// runs only with CHEMDRAFT_SPIN_LABEL_BENCH=1, since its assertion is a timing.

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  ChemDraftSyntheticStylePreset, createEmptyDocument, DocumentStylePreset, type MoleculeAtom, type MoleculeObject, type NativeDrawingStyle,
  nativeDrawingStyleFromObjectStyle, NativeStylePresets, stylePresetToObjectStyle
} from "@chemdraft/chem-core";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import { createSmilesMolecule, pastedStructureDepictionFromMolfile } from "@chemdraft/document-workflow-core";
import {
  atomLabelAnchorOffset, atomLabelBondDirections, atomLabelLayout, atomLabelLayoutsClearOfNeighbourLabels, atomLabelRunAdvance, atomLabelRunClipShapes,
  nativeElementFromAtomLabel, nonElementAtomLabelPlacement, type PageSvgFragment, planMoleculeAtomLabels,
  planPageSvgRender, preparedMoleculeAtomLabelPreparationsForTesting, recordedLabelBondSide
} from "@chemdraft/layout-engine";
import { boxStrokeGap, bondEndsFastPathWorkForTesting, plannedBondStrokes } from "@chemdraft/layout-engine/testing";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { flattenNativeMolecule3d } from "../documentWorkflow";
import { inChainGroupFiles } from "../../../../packages/cdx-compat/src/labelEnds.testkit";
import { hydrogenBondPairsCdxml } from "../hydrogenBondPairs.fixture";
import { projectedDoubleBondSides } from "./projectedDoubleBondSides";
import { type Quaternion, quatFromAxisAngle, quatMultiply, quatNormalize, quatToViewMatrix, type Vec3 } from "./rotation3d";
import { bondDepthWeights, overlayScale, projectSpin, spinFrameMolecule, spinJoinedBondFragments, type SpinProjection } from "./spinOverlay";
import { type SpinOverlayLabel, type SpinOverlayLabelSource, spinOverlayLabelLayouts } from "./spinOverlayLabels";

// A file whose tests are all synchronous never returns to Node's event loop, so its worker cannot take the main
// process's answer, and after 60 s without a pause vitest gives up ("Timeout calling onTaskUpdate"), as on slow CI.
afterEach(async () => {
  await new Promise<void>(resolve => setImmediate(resolve));
});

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

/** The source molecule with its atoms where a frame projects them, each double bond's second line on the side the
 * flatten keeps (`projectedDoubleBondSides`): the page's drawing before a depth cue. */
const projectedMolecule = (state: Session, projection: SpinProjection): MoleculeObject => {
  const turned = {
    ...state.sourceMolecule,
    atoms: state.atoms.map((atom, index) => ({ ...atom, x: projection.atoms[index]!.sx, y: projection.atoms[index]!.sy }))
  };
  return { ...turned, bonds: projectedDoubleBondSides(turned, state.sourceMolecule) };
};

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

/** `hashOf` of each simple giver's drawing, as recorded before the change that these tests guard. */
const recordedLabelHashes: Record<string, string> = {
  "pair 1": "5cfa0b4b9db2c4bc", "pair 2": "cd42038bf95e5bc2", "pair 3": "1f52d52a26a4e418", "pair 4": "0682d24b1392f6cc", "pair 5": "e751d691a00d2a81",
  "pair 6": "1c19707965f270e0", pyrrole: "fb4e0323283bc605", indole: "ba5700c02c22cccc", imidazole: "b30a190643d786b4", piperidine: "e666450d28e7b247",
  pyrrolidinium: "d9a47299ff3ecdac", imidazolium: "bc5bbeebd731975b"
};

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
  it("moves NH2 right of its 160-degree bond to a 24 px F, as the page does", () => {
    const angle = 160 * Math.PI / 180;
    const molecule: MoleculeObject = {
      id: "nh2-f", type: "molecule", x: 260, y: 260, width: 80, height: 80, rotation: 0,
      style: { ...stylePresetToObjectStyle(ChemDraftSyntheticStylePreset), atomLabelFontSizes: { f: 24 } },
      atoms: [
        { id: "n", element: "N", formalCharge: 0, x: 300, y: 300 },
        { id: "f", element: "F", formalCharge: 0, x: 300 + 22 * Math.cos(angle), y: 300 + 22 * Math.sin(angle) }
      ],
      bonds: [{ id: "nf", fromAtomId: "n", toAtomId: "f", order: "single" }],
      structure: "", structureFormat: "smiles", superatoms: [], rGroups: []
    };
    const state = session(molecule, 0);
    const projection = projectSpin(state.coords3d, state.bondPairs, { w: 1, x: 0, y: 0, z: 0 }, state.placement);
    const spin = spinOverlayLabelLayouts(state, projection, state.drawingStyle).find((entry) => entry.atom.index === 0)!;
    const page = planMoleculeAtomLabels(projectedMolecule(state, projection)).find((plan) => plan.atom.id === "n")!;
    expect(page.label).toBe("NH2");
    expect(page.labelAnchor).toEqual({ side: "start", length: 1 });
    expect(spin.label).toBe(page.label);
    expect(spin.labelAnchor).toEqual(page.labelAnchor);
  });

  it("prepares once across fresh state copies, and rebuilds when a label input changes", () => {
    const state = session("CCO");
    const projection = projectSpin(state.coords3d, state.bondPairs, frames(1)[0]!, state.placement);
    const before = preparedMoleculeAtomLabelPreparationsForTesting();
    for (const quat of frames(4)) {
      const frame = projectSpin(state.coords3d, state.bondPairs, quat, state.placement);
      spinOverlayLabelLayouts({ ...state }, frame, state.drawingStyle);
    }
    expect(preparedMoleculeAtomLabelPreparationsForTesting()).toBe(before + 1);

    const rebuild = (run: () => void) => {
      spinOverlayLabelLayouts({ ...state }, projection, state.drawingStyle);
      const prepared = preparedMoleculeAtomLabelPreparationsForTesting();
      run();
      expect(preparedMoleculeAtomLabelPreparationsForTesting()).toBe(prepared + 1);
    };
    rebuild(() => spinOverlayLabelLayouts({
      ...state,
      sourceMolecule: { ...state.sourceMolecule, atoms: state.atoms.map((atom, index) => index === 2 ? { ...atom, formalCharge: -1 } : atom) }
    }, projection, state.drawingStyle));
    rebuild(() => spinOverlayLabelLayouts({ ...state }, projection,
      { ...state.drawingStyle, atomLabelColor: "#123456" }));
    rebuild(() => spinOverlayLabelLayouts({
      ...state,
      atomLabelStyles: state.atomLabelStyles.map((style) => style
        ? { ...style, atomLabelFontFamily: "Courier New", atomLabelFontSizePx: style.atomLabelFontSizePx + 1 } : style)
    }, projection, { ...state.drawingStyle, atomLabelFontFamily: "Courier New", atomLabelFontSizePx: state.drawingStyle.atomLabelFontSizePx + 1 }));
    const atomLabels = [...state.atomLabels];
    atomLabels[2] = undefined;
    rebuild(() => {
      const labels = spinOverlayLabelLayouts({ ...state, atomLabels }, projection, state.drawingStyle);
      expect(labels.some((label) => label.atom.index === 2)).toBe(false);
    });
  });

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

  it.each([
    ["NMe3", 1, "3", "+"], ["CO2", -1, "2", "-"]
  ] as const)("lays out charged %s with the same lowered count and raised sign as the page", (element, formalCharge, count, sign) => {
    const state = session(relabelled({ element, formalCharge, labelLiteral: true }));
    for (const quat of frames(6)) {
      const projection = projectSpin(state.coords3d, state.bondPairs, quat, state.placement);
      const labels = spinOverlayLabelLayouts(state, projection, state.drawingStyle);
      expect(painted(labels)).toEqual(drawn(projectedMolecule(state, projection)));
      const group = labels.find((entry) => entry.atom.index === 1)!;
      expect(group.layout.runs.at(-1)).toMatchObject({ text: sign, script: "superscript" });
      expect(group.layout.runs.filter((run) => run.text === count).every((run) => run.script === "subscript")).toBe(true);
    }
  });

  it.each([
    { name: "pyrrole", smiles: "c1cc[nH]c1", label: "NH" }, { name: "piperidinium", smiles: "C1CC[NH2+]CC1", label: "NH2+" }
  ])("writes a turning $name's hydrogens on the side the page writes them, on a line of their own too", ({ smiles, label }) => {
    // Turned in the page the ring points each way, so the hydrogens take every place in turn (`hydrogenSideAnchor`);
    // the ripple's depth turns it about a tilted axis too.
    for (const axis of [[0, 0, 1], [0.3, 1, 0.2]] as Vec3[]) {
      const state = session(smiles);
      const places = new Set<string>();
      for (const quat of fullTurn(axis)) {
        const projection = projectSpin(state.coords3d, state.bondPairs, quat, state.placement);
        const labels = spinOverlayLabelLayouts(state, projection, state.drawingStyle);
        expect(painted(labels)).toEqual(drawn(projectedMolecule(state, projection)));
        expect(labels.map((entry) => entry.label)).toEqual([label]);
        places.add(labels[0]!.labelAnchor?.hydrogens ?? "right");
      }
      if (axis[2] === 1) expect([...places].sort()).toEqual(["above", "below", "left", "right"]);
    }
  });

  it.each([["as its file has it", 0, "172.1"], ["with a charge", 1, "172.1"], ["with a charge, its text off its atom", 1, "162"]])("turns and stacks an opened in-chain CONH as the page does, %s", (_name, formalCharge, textX) => {
    const opened = structuredClone(openChemDraftPayload(inChainGroupFiles.CONH!.replace('p="172.1 ', `p="${textX} `)).document!.pages[0]!.objects
      .find((object): object is MoleculeObject => object.type === "molecule")!);
    opened.atoms.find((atom) => atom.labelLiteral)!.formalCharge = formalCharge;
    const charge = formalCharge ? "+" : "";
    const state = session(opened);
    const seen = new Set<string>();
    for (const quat of fullTurn([0, 0, 1])) {
      const projection = projectSpin(state.coords3d, state.bondPairs, quat, state.placement);
      const labels = spinOverlayLabelLayouts(state, projection, state.drawingStyle);
      expect(painted(labels)).toEqual(drawn(projectedMolecule(state, projection)));
      const group = labels.find(({ labelAnchor, label }) => labelAnchor?.stacked || label.length === 4 + charge.length)!;
      seen.add(group.labelAnchor?.stacked ? `${group.label.slice(0, 2)}/${group.label.slice(2)}` : group.label);
    }
    expect([...seen].sort()).toEqual(["CO/NH", "CONH", "HN/OC", "HNOC"].map((text) => `${text}${charge}`));
  });

  it("writes a turning pyrrole's typed NH and HN as its keyed NH, on the side the page writes them", () => {
    const keyed = pasted("c1cc[nH]c1"), typedOf = (element: string): MoleculeObject => ({ ...keyed, atoms: keyed.atoms.map((atom) =>
      atom.element === "N" ? { id: atom.id, element, x: atom.x, y: atom.y, formalCharge: 0, labelLiteral: true } : atom) });
    const own = session(keyed), places = new Set<string>();
    for (const text of ["NH", "HN"]) {
      const state = session(typedOf(text));
      for (const quat of [...fullTurn([0, 0, 1]), ...fullTurn([0.3, 1, 0.2])]) {
        const projection = projectSpin(state.coords3d, state.bondPairs, quat, state.placement);
        const labels = painted(spinOverlayLabelLayouts(state, projection, state.drawingStyle));
        expect(labels).toEqual(drawn(projectedMolecule(state, projection)));
        expect(labels).toEqual(painted(spinOverlayLabelLayouts(own, projection, own.drawingStyle)));
        places.add(labels[0]!.labelAnchor?.hydrogens ?? "right");
      }
    }
    expect([...places].sort()).toEqual(["above", "below", "left", "right"]);
  });

  it.each([
    { name: "pyridinium", smiles: "c1cc[nH+]cc1" }, { name: "an iminium", smiles: "C[NH+]=CC" }, { name: "a ring N-15", smiles: "[15NH]1CCCC1" }
  ])("lays out a turning $name's hydrogens as the page lays out the projected drawing, the second line of a double bond too", ({ smiles }) => {
    // The side a double bond's second line is drawn on (the ring's interior, or centered) is found from the projected
    // atoms, as the page finds it in the flattened drawing, and the isotope's mass number stays before its element.
    const state = session(smiles);
    const places = new Set<string>();
    for (const quat of frames(48)) {
      const projection = projectSpin(state.coords3d, state.bondPairs, quat, state.placement);
      const labels = spinOverlayLabelLayouts(state, projection, state.drawingStyle);
      expect(painted(labels)).toEqual(drawn(projectedMolecule(state, projection)));
      for (const entry of labels) places.add(entry.labelAnchor?.hydrogens ?? (entry.labelAnchor ? "right" : "centered"));
    }
    // Turning moves the hydrogens: more than one place is taken.
    expect(places.size).toBeGreaterThan(1);
  });

  /** The ink of the hydrogens (an H and its count) of one painted label, letter by letter, on the frame's page. */
  const hydrogenInk = ({ atom, anchorOffset, layout, labelStyle }: SpinOverlayLabel) => layout.runs.flatMap((run) => {
    if (run.script === "superscript") return [];
    const advance = atomLabelRunAdvance(run, labelStyle);
    let x = run.textAnchor === "middle" ? run.x - advance / 2 : run.textAnchor === "end" ? run.x - advance : run.x;
    return [...run.text].flatMap((text) => {
      const glyph = { ...run, text, x, textAnchor: "start" as const };
      x += atomLabelRunAdvance(glyph, labelStyle);
      return text === "H" || run.script === "subscript"
        ? (atomLabelRunClipShapes([glyph], labelStyle) ?? []).map(({ box }) => ({ ...box, x: box.x + atom.sx + anchorOffset.x, y: box.y + atom.sy + anchorOffset.y })) : [];
    });
  });
  /** What the H of `label` meets in a frame: the lines of the projected bonds not its atom's own, and the letters of the other labels, `within` px
   * counting as a meeting. Measured from the page's own strokes and the painted letters, never from the planner's reading. */
  const collisions = (state: Session, projection: SpinProjection, labels: readonly SpinOverlayLabel[], label: SpinOverlayLabel, within: number) => {
    const ink = hydrogenInk(label), atomId = state.atoms[label.atom.index]!.id;
    const own = new Set(state.sourceMolecule.bonds.filter((bond) => bond.fromAtomId === atomId || bond.toAtomId === atomId).map((bond) => bond.id));
    const lines = plannedBondStrokes(projectedMolecule(state, projection)).filter((line) => !own.has(line.bondId) && ink.some((box) => boxStrokeGap(box, line) <= within)).length;
    const letters = labels.filter((other) => other !== label).flatMap((other) => (atomLabelRunClipShapes(other.layout.runs, other.labelStyle) ?? [])
      .map(({ box }) => ({ ...box, x: box.x + other.atom.sx + other.anchorOffset.x, y: box.y + other.atom.sy + other.anchorOffset.y })))
      .filter((box) => ink.some((letter) => letter.x < box.x + box.width + within && letter.x + letter.width > box.x - within
        && letter.y < box.y + box.height + within && letter.y + letter.height > box.y - within)).length;
    return { lines, letters };
  };
  /** The state with every label centered by its style: the layout main draws, which a label is moved from only where that is no worse. */
  const centeredState = (state: Session): Session => ({ ...state,
    atomLabelStyles: state.atomLabelStyles.map((style) => style && { ...style, atomLabelAlignment: "center" as const }),
    drawingStyle: { ...state.drawingStyle, atomLabelAlignment: "center" as const } });

  it.each([
    { name: "a protonated tropinone", smiles: "C[NH+]1C2CCC1CC(=O)C2" },
    { name: "a protonated quinuclidine", smiles: "C1C[NH+]2CCC1CC2" },
    { name: "a 7-azanorbornane", smiles: "C1CC2CCC1N2" },
    { name: "a 7-oxa neighbor of an azanorbornane's N", smiles: "O1CC2CCC1N2" }
  ])("keeps a turning $name's H off the lines of the cage bonds and the letters beside it as the page does, and no worse than the centered label", ({ smiles }) => {
    // A bridgehead N stands among the bonds of its cage, so which place its hydrogens take depends on the lines near it as well as on
    // its own bonds (`hydrogenSideAnchor` reads the other bonds and labels near the atom). The overlay reads them from the same
    // resolution of the projected atoms the page reads, so the two agree in every frame, a turn in the page and about a tilted axis.
    // And agreeing is not enough: both could put the H on a cage bond. Measured from the page's strokes and the painted letters, the H
    // meets no more lines and letters than the centered label's (main's) does in any frame; the first rule met them at most of the turns.
    for (const axis of [[0, 0, 1], [0.3, 1, 0.2]] as Vec3[]) {
      const state = session(smiles), main = centeredState(state);
      const places = new Set<string>();
      let measured = 0, centeredOnLines = 0, onLines = 0;
      for (const quat of fullTurn(axis)) {
        const projection = projectSpin(state.coords3d, state.bondPairs, quat, state.placement);
        const labels = spinOverlayLabelLayouts(state, projection, state.drawingStyle);
        const was = spinOverlayLabelLayouts(main, projection, main.drawingStyle);
        expect(painted(labels)).toEqual(drawn(projectedMolecule(state, projection)));
        for (const entry of labels) places.add(entry.labelAnchor?.hydrogens ?? (entry.labelAnchor ? "right" : "centered"));
        labels.forEach((entry, index) => {
          if (!/H/u.test(entry.label)) return;
          const [here, centered] = [collisions(state, projection, labels, entry, 0.1), collisions(state, projection, was, was[index]!, 0.13)];
          const at = `${smiles}, axis ${axis}, ${entry.label}`;
          expect(here.lines, at).toBeLessThanOrEqual(centered.lines);
          expect(here.letters, at).toBeLessThanOrEqual(centered.letters);
          measured++; onLines += here.lines > 0 ? 1 : 0; centeredOnLines += centered.lines > 0 ? 1 : 0;
        });
      }
      expect(measured, `${smiles}, axis ${axis}`).toBeGreaterThan(40);
      expect(onLines, `${smiles}, axis ${axis}`).toBeLessThanOrEqual(centeredOnLines);
      // The centered label is kept where no place is clear of the cage, and the H still moves where one is.
      expect(places.size, `${smiles}, axis ${axis}`).toBeGreaterThan(0);
    }
  });

  describe("a simple giver's drawing", () => {
    const isMolecule = (object: { type: string }): object is MoleculeObject => object.type === "molecule";
    /** The six hydrogen-bonded pairs of `hydrogenBondPairs.fixture.ts` (a pyrrole and a methanol giving to an acetone, three of each). */
    const pairs = (): MoleculeObject[] => openChemDraftPayload(hydrogenBondPairsCdxml).document!.pages[0]!.objects.filter(isMolecule);
    const placeOf = (anchor: SpinOverlayLabel["labelAnchor"]) => anchor ? anchor.hydrogens ?? "right" : "centered";

    it("is labeled in the overlay as on the flattened page, 263 degrees about a tilted axis included, where depth cues are not read", () => {
      // The first pair, a pyrrole's N-H giving to an acetone's O. The page carries a depth cue on every bond once it is committed
      // and the overlay's frame does not, and a cue changes the width of a line the H is judged against: at 263 degrees about
      // [0.3, 1, 0.2] the overlay wrote its H left and the page right. Both read the style's plain width now.
      const state = session(pairs()[0]!, 0);
      const axis = [0.3, 1, 0.2] as Vec3;
      let compared = 0;
      for (let degrees = 0; degrees < 360; degrees++) {
        const quat = quatFromAxisAngle(axis, degrees * Math.PI / 180);
        const flattened = flattenNativeMolecule3d(state.sourceMolecule, state.coords3d, quatToViewMatrix(quat), { placement: state.placement });
        // A turn that would change a stored double bond's geometry is refused by the flatten: there is no page to compare with.
        if (flattened.status !== "committed") continue;
        const labels = spinOverlayLabelLayouts(state, projectSpin(state.coords3d, state.bondPairs, quat, state.placement), state.drawingStyle);
        const page = planMoleculeAtomLabels(flattened.molecule!);
        expect(labels.map(({ label, labelAnchor }) => `${label} ${placeOf(labelAnchor)}`), `${degrees} degrees`)
          .toEqual(page.map(({ label, labelAnchor }) => `${label} ${placeOf(labelAnchor)}`));
        compared++;
        if (degrees === 263) expect(labels.map(({ labelAnchor }) => placeOf(labelAnchor)), "the example").toEqual(["left", "centered"]);
      }
      expect(compared).toBeGreaterThan(300);
    });

    /** Every label of a drawing at every preset's style and every 15 degrees, as one text: the label, where its hydrogens stand, and where it is. */
    const signature = (molecule: MoleculeObject): string => NativeStylePresets.flatMap((preset) => Array.from({ length: 24 }, (_, step) => {
      const [turn, cx, cy] = [step * 15 * Math.PI / 180, molecule.atoms.reduce((sum, atom) => sum + atom.x, 0) / molecule.atoms.length,
        molecule.atoms.reduce((sum, atom) => sum + atom.y, 0) / molecule.atoms.length];
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      const turned: MoleculeObject = { ...molecule, style: { ...molecule.style, ...stylePresetToObjectStyle(preset) },
        atoms: molecule.atoms.map((atom) => ({ ...atom, x: cx + (atom.x - cx) * cos + (atom.y - cy) * sin, y: cy - (atom.x - cx) * sin + (atom.y - cy) * cos })) };
      return `${preset.id} ${step * 15} ` + planMoleculeAtomLabels(turned).map(({ atom, label, labelAnchor, anchor }) =>
        `${atom.id}:${label}:${JSON.stringify(labelAnchor ?? null)}:${anchor.x.toFixed(3)},${anchor.y.toFixed(3)}`).join("|");
    })).join("\n");
    const hashOf = (molecule: MoleculeObject) => createHash("sha256").update(signature(molecule)).digest("hex").slice(0, 16);

    it("keeps the labels of its six hydrogen-bonded pairs and six ring N-H drawings as they were, in every preset, every 15 degrees", () => {
      // Recorded from the drawing before the hydrogen sides took foreign ink, several acceptors, bare donors and visibility into account:
      // each of these is a drawing whose label was right as it stood (an N-H or O-H to one acceptor, a ring NH on two bonds), so none moves.
      const drawings: [string, MoleculeObject][] = [
        ...pairs().map((molecule, index): [string, MoleculeObject] => [`pair ${index + 1}`, molecule]),
        ...["pyrrole:c1cc[nH]c1", "indole:c1ccc2[nH]ccc2c1", "imidazole:c1cnc[nH]1", "piperidine:C1CCNCC1", "pyrrolidinium:C1CC[NH2+]C1", "imidazolium:c1c[nH]c[nH+]1"]
          .map((entry): [string, MoleculeObject] => [entry.split(":")[0]!, pasted(entry.split(":")[1]!)])
      ];
      const hashes = Object.fromEntries(drawings.map(([name, molecule]) => [name, hashOf(molecule)]));
      expect(hashes).toEqual(recordedLabelHashes);
    });
  });

  describe("beside a double bond whose recorded side the turn changes", () => {
    type Side = "left" | "right" | "center" | undefined;
    const length = DocumentStylePreset.drawing.bondLengthPx;
    /** A document-style molecule: its atoms, and each bond by its atoms' places, "=" a double bond recorded on `side`. */
    function drawnFlat(atoms: Array<Partial<MoleculeAtom> & { element: string; x: number; y: number }>, bonds: Array<[number, number, "="?]>, side: Side): MoleculeObject {
      return {
        id: "m", type: "molecule", x: 200, y: 200, width: 200, height: 200, rotation: 0,
        style: { ...stylePresetToObjectStyle(DocumentStylePreset), source: "chemdraft-native-drawing" },
        atoms: atoms.map((atom, index) => ({ id: `a${index}`, formalCharge: 0, ...atom })),
        bonds: bonds.map(([from, to, double], index) => ({ id: `b${index}`, fromAtomId: `a${from}`, toAtomId: `a${to}`,
          order: double ? "double" : "single", ...(double && side ? { display: { doubleBondSide: side } } : {}) })),
        structure: "", structureFormat: "smiles", superatoms: [], rGroups: []
      } as unknown as MoleculeObject;
    }
    /** A regular ring of `elements`, the first at the right, the next ones counterclockwise on the page. */
    const ring = (elements: Array<Partial<MoleculeAtom> & { element: string }>, doubles: number[], side: Side) => {
      const radius = length / 2 / Math.sin(Math.PI / elements.length);
      return drawnFlat(elements.map((atom, index) => {
        const angle = 2 * Math.PI * index / elements.length;
        return { ...atom, x: 300 + radius * Math.cos(angle), y: 300 - radius * Math.sin(angle) };
      }), elements.map((_, index): [number, number, "="?] => {
        const next = (index + 1) % elements.length;
        return doubles.includes(index) ? [index, next, "="] : [index, next];
      }), side);
    };
    const C = { element: "C" }, NHPlus = { element: "N", formalCharge: 1 };
    const away = (degrees: number) => ({ x: 300 + length * Math.cos(degrees * Math.PI / 180), y: 300 - length * Math.sin(degrees * Math.PI / 180) });
    const pyridinium = (side: Side) => ring([NHPlus, C, C, C, C, C], [0, 2, 4], side);
    const molecules: Array<[string, (side: Side) => MoleculeObject]> = [
      ["a pyridinium", pyridinium],
      ["an imidazolium", (side) => ring([NHPlus, C, { element: "N" }, C, C], [0, 3], side)],
      // Ethene with a shown CH, its double bond at 65 degrees and its single bond at 185.
      ["an open-chain CH=C", (side) => drawnFlat([{ ...C, x: 300, y: 300, labelVisible: true }, { ...C, ...away(65) }, { ...C, ...away(185) }],
        [[0, 1, "="], [0, 2]], side)]
    ];
    /** Turned `tilt` degrees about the page's horizontal, then `turn` degrees counterclockwise in the page. */
    const turned = (tilt: number, turn: number) => quatNormalize(quatMultiply(
      quatFromAxisAngle([0, 0, 1], turn * Math.PI / 180), quatFromAxisAngle([1, 0, 0], tilt * Math.PI / 180)));
    const placeOf = (anchor: SpinOverlayLabel["labelAnchor"]) => anchor ? anchor.hydrogens ?? "right" : "centered";
    const lines = (fragment: PageSvgFragment): Record<string, unknown>[] => fragment.kind !== "element" ? []
      : fragment.tag === "line" && String(fragment.attrs.class).startsWith("native-bond-line") ? [fragment.attrs] : fragment.children.flatMap(lines);
    const ends = (drawnLines: Record<string, unknown>[]) => drawnLines
      .map((line) => [line["data-bond-id"], ...["x1", "y1", "x2", "y2"].map((key) => Number(line[key]).toFixed(5))].join(" ")).sort();

    /** One frame of `state`: the live labels, the live bonds as they are cut for them, and the page it flattens to. */
    function frame(state: Session, quat: Quaternion) {
      const projection = projectSpin(state.coords3d, state.bondPairs, quat, state.placement);
      const labels = spinOverlayLabelLayouts(state, projection, state.drawingStyle);
      const cut = spinJoinedBondFragments(state.sourceMolecule, projection, bondDepthWeights(state.coords3d, state.bondPairs, quatToViewMatrix(quat)));
      const flattened = flattenNativeMolecule3d(state.sourceMolecule, state.coords3d, quatToViewMatrix(quat), { placement: state.placement });
      expect(flattened.status, flattened.refusalReasons.join(" ")).toBe("committed");
      const molecule = flattened.molecule!, page = { ...createEmptyDocument().pages[0]!, objects: [molecule] };
      // A charge sign keeps clear of its bonds at the width they are drawn, which on a tilted page the depth cue sets and
      // the overlay does not read: the page's bonds are compared as they are cut for its labels before that cue.
      const uncued = { ...molecule, bonds: molecule.bonds.map((bond) => ({ ...bond, display: { ...bond.display, depthWeight: undefined } })) };
      const atomLabelPlans = new Map([[molecule.id, planMoleculeAtomLabels(uncued)]]);
      return { labels, cut: ends(cut.flatMap(lines)), page: planMoleculeAtomLabels(molecule),
        pageLines: ends(planPageSvgRender(page, { atomLabelPlans }).fragments.flatMap(lines)),
        asDrawn: ends(planPageSvgRender(page).fragments.flatMap(lines)) };
    }

    it.each(molecules)("%s turned right over: the live label, the live bonds' cut and the flattened page agree, whatever side was recorded", (_name, make) => {
      const places = new Set<string>();
      for (const side of ["left", "right", "center", undefined] as const) {
        const state = session(make(side), 0);
        // The two faces at every 5 degrees in the page, and between them a step of 15 degrees.
        const views = [0, 180].flatMap((tilt) => Array.from({ length: 72 }, (_, step) => [tilt, step * 5 + 4] as const))
          .concat(Array.from({ length: 24 }, (_, step) => step * 15 + 2.3).flatMap((tilt) => [4, 29, 94, 151, 209, 276, 334].map((turn) => [tilt, turn] as const)));
        for (const [tilt, turn] of views) {
          const { labels, cut, page, pageLines, asDrawn } = frame(state, turned(tilt, turn));
          const at = `${side} recorded, tilted ${tilt}, turned ${turn}`;
          expect(labels.map(({ label, labelAnchor }) => `${label} ${placeOf(labelAnchor)}`), at)
            .toEqual(page.map(({ label, labelAnchor }) => `${label} ${placeOf(labelAnchor)}`));
          expect(cut, at).toEqual(pageLines);
          if (tilt % 180 === 0) expect(cut, at).toEqual(asDrawn);
          for (const { labelAnchor } of labels) places.add(placeOf(labelAnchor));
        }
      }
      expect(places.size).toBeGreaterThan(2);
    });

    it("the example: a pyridinium's inward double bond, recorded on the right, turned over and 29 degrees on, has its H at the right in both", () => {
      const { labels, page } = frame(session(pyridinium("right"), 0), turned(180, 29));
      expect(placeOf(page.find(({ label }) => label === "NH+")!.labelAnchor)).toBe("right");
      expect(placeOf(labels.find(({ label }) => label === "NH+")!.labelAnchor)).toBe("right");
    });

    it("the open chain faces the viewer: its live CH is the flattened one from the first frame", () => {
      for (const side of ["left", "right", undefined] as const) {
        const { labels, page } = frame(session(molecules[2]![1](side), 0), turned(0, 0));
        expect(labels.map(({ labelAnchor }) => placeOf(labelAnchor)), `${side}`).toEqual(page.map(({ labelAnchor }) => placeOf(labelAnchor)));
      }
    });

    it("a frame's labels and bonds share one set of sides, a side of an earlier frame is not kept, and no frame searches for rings", () => {
      const state = session(pyridinium("right"), 0);
      const sideAt = (tilt: number) => {
        const projection = projectSpin(state.coords3d, state.bondPairs, turned(tilt, 29), state.placement);
        const { bonds } = spinFrameMolecule(state.sourceMolecule, projection);
        spinOverlayLabelLayouts(state, projection, state.drawingStyle);
        spinJoinedBondFragments(state.sourceMolecule, projection, []);
        expect(spinFrameMolecule(state.sourceMolecule, projection).bonds).toBe(bonds);
        return bonds[0]!.display?.doubleBondSide;
      };
      // Recorded on the right, the inside of the ring as it is drawn; turned over, the inside is on the bond's left.
      expect(sideAt(180)).toBe("left");
      const { ringSearches } = bondEndsFastPathWorkForTesting();
      expect([20, 200, 20, 340, 160].map(sideAt)).toEqual(["right", "left", "right", "right", "left"]);
      expect(bondEndsFastPathWorkForTesting().ringSearches).toBe(ringSearches);
      expect(ringSearches).toBeGreaterThan(0);
    });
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

  it.each([
    { name: "peptide", smiles: peptideSmiles },
    { name: "charged peptide", smiles: chargedPeptideSmiles }
  ])("cuts J2b's added cost with a fresh state copy each frame by at least 60 percent: $name", ({ name, smiles }) => {
    const state = session(smiles);
    const labelled = state.atomLabels.filter(Boolean).length;
    const old = time(state, (projection) => oldStyleLabels(state, projection));
    const round9 = time(state, (projection) => round9Labels(state, projection));
    const current = time(state, (projection) => spinOverlayLabelLayouts({ ...state }, projection, state.drawingStyle));
    const cut = 1 - (current - old) / (round9 - old);
    console.log(`[spin-label-bench] fresh state ${name}: ${state.atoms.length} atoms, ${labelled} labels; ms/frame (median of 93): `
      + `old-style ${old.toFixed(3)}, round 9 ${round9.toFixed(3)}, new ${current.toFixed(3)}; `
      + `J2b added cost cut ${(cut * 100).toFixed(1)}%`);
    expect(cut).toBeGreaterThanOrEqual(0.6);
  }, 120_000);
});
