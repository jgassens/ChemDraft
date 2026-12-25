import { describe, expect, it } from "vitest";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import {
  ChemDraftSyntheticStylePreset,
  stylePresetToObjectStyle,
  type ChemDraftDocument,
  type MoleculeAtom,
  type MoleculeObject,
  type Point
} from "@chemdraft/chem-core";
import { atomLabelAtPoint, atomLabelRunClipShapes, nativeAtomLabelPressBoxes, planMoleculeAtomLabels } from "@chemdraft/layout-engine";
import { inChainGroupFiles } from "../../../../packages/cdx-compat/src/labelEnds.testkit";
import {
  createPhase4Document,
  flipSelectedDocumentObjects,
  normalizeCommittedDocument,
  rotateSelectedDocumentObjects90,
  selectDocumentObjects
} from "../documentWorkflow";
import { hitTestDocument, hitToleranceForScale, resolveSelectionHit } from "./hitTest";

const style = stylePresetToObjectStyle(ChemDraftSyntheticStylePreset);

function labeledMolecule(element: string, formalCharge = 0, extra: Partial<MoleculeAtom> = {}): MoleculeObject {
  return {
    id: `molecule-${element}`,
    type: "molecule",
    x: 240,
    y: 250,
    width: 120,
    height: 100,
    rotation: 0,
    structure: "",
    structureFormat: "smiles",
    superatoms: [],
    rGroups: [],
    style,
    atoms: [
      { id: "label", element, formalCharge, x: 300, y: 300, labelLiteral: true, ...extra },
      { id: "neighbor", element: "C", formalCharge: 0, x: 278, y: 300 }
    ],
    bonds: [{ id: "bond", fromAtomId: "neighbor", toAtomId: "label", order: "single" }]
  };
}

function documentWith(objects: readonly MoleculeObject[]): ChemDraftDocument {
  const document = createPhase4Document("Label letters");
  return { ...document, pages: [{ ...document.pages[0]!, objects: [...objects] }] };
}

function isolated(molecule: MoleculeObject): MoleculeObject {
  return { ...molecule, atoms: molecule.atoms.slice(0, 1), bonds: [] };
}

function glyphInk(molecule: MoleculeObject) {
  return planMoleculeAtomLabels(molecule).flatMap((plan) => plan.layout.runs.flatMap((run) => {
    const shapes = atomLabelRunClipShapes([run], plan.drawingStyle)!;
    expect(shapes).toHaveLength([...run.text].length);
    return shapes.map(({ box }, index) => ({
      atomId: plan.atom.id,
      text: [...run.text][index]!,
      x: plan.anchor.x + box.x,
      y: plan.anchor.y + box.y,
      width: box.width,
      height: box.height
    }));
  }));
}

function selected(document: ChemDraftDocument): ChemDraftDocument {
  const molecule = document.pages[0]!.objects[0]!;
  return selectDocumentObjects(document, document.pages[0]!.id, [molecule.id]);
}

function openConh(): ChemDraftDocument {
  const opened = openChemDraftPayload(inChainGroupFiles.CONH!).document;
  if (!opened) throw new Error("Expected the in-chain CONH fixture to open");
  return normalizeCommittedDocument(opened, { preserveElectronMarks: true });
}

function turn(document: ChemDraftDocument, times: number): ChemDraftDocument {
  let current = document;
  for (let index = 0; index < times; index += 1) {
    current = normalizeCommittedDocument(rotateSelectedDocumentObjects90(selected(current)));
  }
  return current;
}

const conh = openConh();
const reversedConh = normalizeCommittedDocument(flipSelectedDocumentObjects(selected(conh), "horizontal"));
const cases = [
  ["OH", documentWith([labeledMolecule("OH")])],
  ["NH2", documentWith([labeledMolecule("NH2")])],
  ["NH3", documentWith([labeledMolecule("NH3")])],
  ["NMe3", documentWith([labeledMolecule("NMe3")])],
  ["NMe3 +1", documentWith([labeledMolecule("NMe3", 1)])],
  ["CO2 -1", documentWith([labeledMolecule("CO2", -1)])],
  ["SO4 -2", documentWith([labeledMolecule("SO4", -2)])],
  ["PPh3", documentWith([labeledMolecule("PPh3")])],
  ["13CH3", documentWith([isolated(labeledMolecule("C", 0, { isotope: 13, labelLiteral: false }))])],
  ["imported CONH", conh],
  ["imported HNOC", reversedConh],
  ["imported stacked CO/NH", turn(conh, 1)],
  ["imported stacked HN/OC", turn(conh, 3)]
] as const;

function labelAtom(document: ChemDraftDocument): { molecule: MoleculeObject; atomId: string } {
  const molecule = document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  const atom = molecule.atoms.find((candidate) => candidate.labelLiteral || candidate.isotope !== undefined || candidate.element === "OH" || candidate.element === "NH2" || candidate.element === "NH3");
  if (!atom) throw new Error("Expected a labeled atom");
  return { molecule, atomId: atom.id };
}

function glyphPoints(box: { x: number; y: number; width: number; height: number }): Point[] {
  return [0.02, 0.26, 0.5, 0.74, 0.98].flatMap((across) =>
    [0.02, 0.26, 0.5, 0.74, 0.98].map((down) => ({
      x: box.x + box.width * across,
      y: box.y + box.height * down
    }))
  );
}

describe.each(cases)("Select hit resolution on %s", (_name, document) => {
  it("resolves 25 points across every drawn letter, number, and sign to the same atom at every zoom", () => {
    const { molecule, atomId } = labelAtom(document);
    const glyphs = glyphInk(molecule).filter((glyph) => glyph.atomId === atomId);
    expect(glyphs.length).toBeGreaterThan(0);
    const before = structuredClone(molecule);

    for (const scale of [0.5, 1, 3]) {
      for (const glyph of glyphs) {
        const points = glyphPoints(glyph);
        expect(points).toHaveLength(25);
        for (const [index, point] of points.entries()) {
          const message = `${_name}, ${glyph.text}, point ${index}, zoom ${scale}`;
          const hit = hitTestDocument(document, point, undefined, hitToleranceForScale(scale));
          expect(hit, message).toMatchObject({ kind: "atom", objectId: molecule.id, atomId });
          expect(resolveSelectionHit(document, point, {
            tolerance: hitToleranceForScale(scale), includeRings: false
          }), message).toEqual(hit);
        }
      }
    }
    expect(molecule).toEqual(before);
  });
});

describe("Select label targets beside bonds and other labels", () => {
  it("keeps a visible C-NH2 bond and blank outside the label off the atom", () => {
    const molecule = labeledMolecule("NH2");
    const document = documentWith([molecule]);
    const bond = molecule.bonds[0]!;
    const carbon = molecule.atoms.find((atom) => atom.id === "neighbor")!;
    const nitrogen = molecule.atoms.find((atom) => atom.id === "label")!;
    const middle = { x: (carbon.x + nitrogen.x) / 2, y: (carbon.y + nitrogen.y) / 2 };
    expect(atomLabelAtPoint(nativeAtomLabelPressBoxes(molecule), middle)?.drawn).not.toBe(true);
    expect(hitTestDocument(document, middle)).toMatchObject({ kind: "bond", bondId: bond.id });

    const label = nativeAtomLabelPressBoxes(molecule).labels.find((candidate) => candidate.atomId === nitrogen.id)!;
    const right = Math.max(...label.letters.map((box) => box.x + box.width));
    const outside = { x: right + 2, y: nitrogen.y };
    expect(hitTestDocument(document, outside)).toBeUndefined();
  });

  it("keeps the visible upper stroke of 13CH2=NH clickable beside the isotope", () => {
    const molecule: MoleculeObject = {
      ...labeledMolecule("C"),
      atoms: [
        { id: "carbon", element: "C", formalCharge: 0, isotope: 13, x: 300, y: 300 },
        { id: "nitrogen", element: "N", formalCharge: 0, x: 322, y: 300 }
      ],
      bonds: [{ id: "double", fromAtomId: "carbon", toAtomId: "nitrogen", order: "double" }]
    };
    expect(hitTestDocument(documentWith([molecule]), { x: 311.3, y: 297.6 })).toMatchObject({
      kind: "bond", objectId: molecule.id, bondId: "double"
    });
  });

  it("puts NH2 ink ahead of another molecule's empty bond tolerance, but not its drawn line", () => {
    const labeled = labeledMolecule("NH2");
    const upright = (id: string, x: number): MoleculeObject => ({
      ...labeledMolecule("C"),
      id,
      atoms: [
        { id: `${id}-top`, element: "C", formalCharge: 0, x, y: 280 },
        { id: `${id}-bottom`, element: "C", formalCharge: 0, x, y: 320 }
      ],
      bonds: [{ id: `${id}-bond`, fromAtomId: `${id}-top`, toAtomId: `${id}-bottom`, order: "single" }]
    });
    const point = { x: 313, y: 305 };
    expect(hitTestDocument(documentWith([labeled, upright("nearby", 320)]), point, undefined, hitToleranceForScale(1))).toMatchObject({
      kind: "atom", objectId: labeled.id, atomId: "label"
    });
    expect(hitTestDocument(documentWith([labeled, upright("through", 313)]), point, undefined, hitToleranceForScale(1))).toMatchObject({
      kind: "bond", objectId: "through", bondId: "through-bond"
    });
  });

  it("keeps a neighboring atom's round target ahead of a wide label", () => {
    const wide = labeledMolecule("NMe3");
    const glyph = glyphInk(wide).filter((candidate) => candidate.atomId === "label").at(-1)!;
    const point = { x: glyph.x + glyph.width / 2, y: glyph.y + glyph.height / 2 };
    const other: MoleculeObject = {
      ...labeledMolecule("C"),
      id: "other",
      atoms: [
        { id: "other-near", element: "C", formalCharge: 0, ...point },
        { id: "other-far", element: "C", formalCharge: 0, x: point.x, y: point.y + 22 }
      ],
      bonds: [{ id: "other-bond", fromAtomId: "other-near", toAtomId: "other-far", order: "single" }]
    };
    expect(hitTestDocument(documentWith([wide, other]), point)).toMatchObject({
      kind: "atom", objectId: other.id, atomId: "other-near"
    });
  });

  it("uses the nearer of overlapping labels, then the top molecule at an exact tie", () => {
    const lower = labeledMolecule("NH3");
    const upper = { ...lower, id: "upper" };
    const glyph = glyphInk(lower).filter((candidate) => candidate.atomId === "label").at(-1)!;
    const point = { x: glyph.x + glyph.width / 2, y: glyph.y + glyph.height / 2 };
    expect(hitTestDocument(documentWith([lower, upper]), point)).toMatchObject({
      kind: "atom", objectId: upper.id, atomId: "label"
    });

    const nearer = {
      ...upper,
      id: "nearer",
      atoms: upper.atoms.map((atom) => ({ ...atom, x: atom.x + 1 }))
    };
    const hit = hitTestDocument(documentWith([lower, nearer]), point);
    expect(hit?.kind).toBe("atom");
    expect(hit?.objectId).toBe(Math.abs(point.x - 301) < Math.abs(point.x - 300) ? nearer.id : lower.id);
  });
});
