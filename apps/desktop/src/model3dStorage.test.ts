import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MODEL3D_KEY, applyPatches, attachModel3d, buildModel3dRecord, createDocumentHistory, applyPatchWithHistory,
  model3dDrawingCenter, model3dDrawingTurn, model3dGraphSignature, readModel3d, redo, removeModel3d, serializeDocument, snapshotChemicalIdentity,
  undo, withoutModel3d,
  type ChemDraftDocument, type ElectronMarkObject, type Model3dAtom, type Model3dBond, type Model3dDrawingTurn, type Model3dQuaternion,
  type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { flatDrawingKey, isTilted, moleculeBeforeTilt, normalizeNativeMoleculeGeometry, withFlatDrawingOfTilt } from "@chemdraft/document-workflow-core";
import { layoutStoredModel3d, modelInput, transformPointForObject } from "@chemdraft/layout-engine";
import { layoutModel3D } from "@chemdraft/layout-engine/model3d";
import { storedModelDocuments, storedModelFor, storedModelMolecule } from "../../../packages/chem-core/src/__fixtures__/model3d/storedModelDocument";
import { signatureMolecule } from "../../../packages/chem-core/src/__fixtures__/model3d/signatureCases";
import { canonicalVisibleCdxml, exportDocumentToCdx } from "@chemdraft/cdx-compat";
import { alkene, enamide, phenylene } from "../../../packages/cdx-compat/src/testSupport/hiddenGroupDrawings";

import {
  applyFreeformSingleBondToolAtPoint, applyMoleculeBaseStylePatch, applyNativeAtomElementTarget,
  applyNativeMoleculePartDeleteTarget, applyToolbarColorToSelection, cleanUpNativeMolecules2d,
  conformerGraphSignature, copyAsMolfile, copyAsSmiles, createNativeSavePayload, createPhase4Document, createSelectionClipboardPayload,
  deleteDocumentSelection, duplicateSelectedDocumentObjects, exportPhase4Cdxml, exportPhase4Pdf, exportPhase4Svg,
  flipDocumentObjectsAroundPoint, groupSelectedDocumentObjects, moveDocumentObjects, normalizeCommittedDocument, openNativeDocument,
  parseSelectionClipboardPayload, pasteSelectionClipboardPayload, rotateDocumentObjectsAroundPoint,
  rotateNativeMoleculeObjectAroundPoint, rotateSelectedDocumentObjects90,
  scaleDocumentObjectsAroundPoint, serializeSelectionClipboardPayload, showFlatDrawing, tiltNativeMoleculeObjectsProjectedPlane,
  ungroupSelectedDocumentObjects
} from "./documentWorkflow";
import { createDocumentSessionSource } from "./documentSession";
import { doubleBondStereoState as desktopDoubleBondStereoState } from "./interaction/doubleBondStereo";
import { quatMultiply } from "./interaction/rotation3d";
import { storedModel3dView } from "./model3d/view";
import * as chemCore from "@chemdraft/chem-core";
import { exportStructureListSdf } from "./structureListExport";

// The shared fixture: a wedged stereocenter, a drawn double bond and a group label, so every part
// of the signature is in use.
const { atoms, bonds } = storedModelMolecule;

function plainMolecule(id = "mol", dx = 0): MoleculeObject {
  return { ...storedModelMolecule, id, x: storedModelMolecule.x + dx,
    atoms: atoms.map(atom => ({ ...atom, x: atom.x + dx })), bonds: bonds.map(bond => ({ ...bond })) };
}

const modelFor = (molecule: MoleculeObject): Model3dRecordV1 => storedModelFor(molecule);

function withSelection(document: ChemDraftDocument, ids: string[]): ChemDraftDocument {
  return applyPatches(document, [{ op: "setSelection", pageId: document.pages[0]!.id, objectIds: ids }]);
}

function documentWithModel(extra: MoleculeObject[] = []): { plain: ChemDraftDocument; document: ChemDraftDocument; model: Model3dRecordV1 } {
  const base = createPhase4Document("Model fixture");
  const molecule = plainMolecule();
  const plain = withSelection(applyPatches(base, [molecule, ...extra].map(object =>
    ({ op: "addObject" as const, pageId: base.pages[0]!.id, object }))), [molecule.id]);
  const model = modelFor(molecule);
  return { plain, document: attachModel3d(plain, molecule.id, model), model };
}

const molecules = (document: ChemDraftDocument) => document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
const moleculeOf = (document: ChemDraftDocument, id = "mol") => molecules(document).find(object => object.id === id)!;
const recordOf = (molecule: MoleculeObject) => molecule.compatibility?.unknown[MODEL3D_KEY];
const statusOf = (molecule: MoleculeObject) => readModel3d(molecule).status;

function modelDescribing(molecule: MoleculeObject): Model3dRecordV1 {
  const ids = molecule.atoms.map(atom => atom.id);
  return buildModel3dRecord({
    molecule,
    atoms: molecule.atoms.map(atom => ({ element: /^[A-Z][a-z]?$|^D$|^T$/.test(atom.element) ? atom.element : "C", id: atom.id,
      ...(atom.formalCharge ? { formalCharge: atom.formalCharge } : {}) })),
    bonds: molecule.bonds.map(bond => [ids.indexOf(bond.fromAtomId), ids.indexOf(bond.toAtomId), bond.order] as Model3dBond),
    coords3d: molecule.atoms.flatMap((_atom, index) => [index * 1.37, (index % 2) * 1.1, (index % 3) * 0.73]),
    view: { rotation: { w: 0.8, x: 0.2, y: 0.3, z: 0.1 }, unitsPerAngstrom: 18, offset: { x: 12, y: 30 } },
    show: "both", updatedAt: "2026-12-26T00:00:00.000Z"
  });
}

function tilt(molecule: MoleculeObject, axis: "x" | "y", degrees: number): MoleculeObject {
  const middle = model3dDrawingCenter(molecule), angle = degrees * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return withFlatDrawingOfTilt(molecule, normalizeNativeMoleculeGeometry({
    ...molecule,
    transform: { scaleX: 1, scaleY: 1, rotationDegrees: 0, ...molecule.transform,
      tiltXDegrees: axis === "x" ? degrees : 0, tiltYDegrees: axis === "y" ? degrees : 0 },
    atoms: molecule.atoms.map(atom => {
      const distance = (axis === "x" ? atom.y - middle.y : atom.x - middle.x);
      return { ...atom, ...(axis === "x" ? { y: middle.y + distance * cos } : { x: middle.x + distance * cos }), z: distance * sin };
    })
  }));
}

function untilt(molecule: MoleculeObject): MoleculeObject {
  const flat = moleculeBeforeTilt(molecule);
  return withFlatDrawingOfTilt(molecule, { ...flat, atoms: flat.atoms.map(atom => ({ ...atom, z: 0 })) });
}

function oneMoleculeDocument(molecule: MoleculeObject, extra: ElectronMarkObject[] = []): ChemDraftDocument {
  const empty = createPhase4Document("Tilted model");
  return applyPatches(empty, [{ op: "addObject", pageId: empty.pages[0]!.id, object: molecule },
    ...extra.map(object => ({ op: "addObject" as const, pageId: empty.pages[0]!.id, object }))]);
}

function expectSameModelPicture(before: MoleculeObject, after: MoleculeObject) {
  const a = readModel3d(before), b = readModel3d(after);
  expect(b.status).toBe("current");
  if (a.status !== "current" || b.status !== "current") throw new Error("the test models are not current");
  expect(layoutStoredModel3d(after, b.model)).toEqual(layoutStoredModel3d(before, a.model));
}

function paintedModelAtoms(molecule: MoleculeObject) {
  const record = recordOf(molecule) as Model3dRecordV1;
  return layoutStoredModel3d(molecule, record)!.atoms.map(({ x, y, depth, scale, radius }) => ({ x, y, depth, scale, radius }));
}

function expectSamePaintedModel(before: MoleculeObject, after: MoleculeObject, label: string) {
  const expected = paintedModelAtoms(before), actual = paintedModelAtoms(after);
  expect(actual.length, label).toBe(expected.length);
  for (const [index, atom] of actual.entries()) for (const key of ["x", "y", "depth", "scale", "radius"] as const) {
    expect(atom[key], `${label}, atom ${index}, ${key}`).toBeCloseTo(expected[index]![key], 6);
  }
}

function expectModelOnDrawing(molecule: MoleculeObject) {
  const read = readModel3d(molecule);
  if (read.status !== "current") throw new Error("the test model is not current");
  const view = storedModel3dView(molecule, read.model), middle = model3dDrawingCenter(molecule);
  const center = transformPointForObject(molecule, { x: middle.x + view.offset.x, y: middle.y + view.offset.y });
  const half = -molecule.rotation * Math.PI / 360;
  const rotation = quatMultiply({ w: Math.cos(half), x: 0, y: 0, z: Math.sin(half) }, view.rotation);
  const expected = layoutModel3D(modelInput(molecule, read.model,
    { rotation, center, unitsPerAngstrom: view.unitsPerAngstrom }, { color: "#ffffff", dark: false }));
  const actual = layoutStoredModel3d(molecule, read.model);
  expect(actual?.atoms).toEqual(expected.atoms);
  expect(actual?.bounds).toEqual(expected.bounds);
}

describe("the moved signature code", () => {
  it("is the same function under its old names", () => {
    expect(conformerGraphSignature(plainMolecule())).toBe(chemCore.conformerGraphSignature(plainMolecule()));
    const tilted = tilt(plainMolecule(), "x", 60);
    expect(conformerGraphSignature(tilted)).toBe(chemCore.conformerGraphSignature(moleculeBeforeTilt(tilted)));
    expect(desktopDoubleBondStereoState).toBe(chemCore.doubleBondStereoState);
  });
});

describe("the record is saved and opened in every form the app writes", () => {
  it("is returned equal by the envelope save, JSON and the session autosave", () => {
    const { document, model } = documentWithModel();
    const forms = {
      envelope: createNativeSavePayload(document).contents,
      json: serializeDocument(document),
      session: createDocumentSessionSource(document).contents
    };
    for (const [form, contents] of Object.entries(forms)) {
      const opened = openNativeDocument(contents);
      expect(opened.warnings, form).toEqual([]);
      expect(opened.conflict, form).toBeUndefined();
      const molecule = moleculeOf(opened.document!);
      expect(recordOf(molecule), form).toEqual(model);
      expect(readModel3d(molecule), form).toEqual({ status: "current", model });
      // Saving again writes the same bytes: nothing is rewritten on open.
      if (form === "json") expect(serializeDocument(opened.document!)).toBe(contents);
    }
  });

  it("passes the app's commit normalization unchanged, as opened and as edited", () => {
    const { document, model } = documentWithModel();
    const opened = openNativeDocument(createNativeSavePayload(document).contents).document!;
    for (const committed of [normalizeCommittedDocument(document), normalizeCommittedDocument(opened, { preserveElectronMarks: true })]) {
      expect(readModel3d(moleculeOf(committed))).toEqual({ status: "current", model });
    }
  });

  it("writes no version header: the record is no new feature", () => {
    const { document } = documentWithModel();
    const saved = JSON.parse(serializeDocument(document));
    expect(saved).not.toHaveProperty("formatVersion");
    expect(saved).not.toHaveProperty("minAppVersion");
  });
});

describe("copies have their own, current model", () => {
  it("copy and paste, into this and another document, keeps a current model on the copy", () => {
    const { document, model } = documentWithModel();
    const payload = createSelectionClipboardPayload(document)!;
    const text = serializeSelectionClipboardPayload(payload);
    const parsed = parseSelectionClipboardPayload(text)!;
    for (const target of [document, createPhase4Document("Other")]) {
      const pasted = pasteSelectionClipboardPayload(target, parsed, { x: 300, y: 300 });
      const copy = molecules(pasted).find(object => object.id !== "mol")!;
      expect(copy.id).not.toBe("mol");
      expect(recordOf(copy)).toEqual(model);
      expect(statusOf(copy)).toBe("current");
      // Atom ids stay molecule-local on the way, so the record's ids need no rewriting.
      expect(copy.atoms.map(atom => atom.id)).toEqual(atoms.map(atom => atom.id));
    }
  });

  it("cut removes the original and the paste brings the model back", () => {
    const { document, model } = documentWithModel();
    const payload = createSelectionClipboardPayload(document)!;
    const cut = deleteDocumentSelection(document, { wholeObjectIds: ["mol"], partTargets: [] }).document;
    expect(molecules(cut)).toHaveLength(0);
    const pasted = pasteSelectionClipboardPayload(cut, parseSelectionClipboardPayload(serializeSelectionClipboardPayload(payload))!, { x: 150, y: 90 });
    expect(readModel3d(molecules(pasted)[0]!)).toEqual({ status: "current", model });
  });

  it("Duplicate gives the copy the model, current, and leaves the original's alone", () => {
    const { document, model } = documentWithModel();
    const duplicated = duplicateSelectedDocumentObjects(document);
    expect(molecules(duplicated)).toHaveLength(2);
    for (const molecule of molecules(duplicated)) expect(readModel3d(molecule)).toEqual({ status: "current", model });
  });

  it("a copied part of the molecule is no longer the molecule the model was made for", () => {
    const { document } = documentWithModel();
    const payload = createSelectionClipboardPayload(withSelection(document, []), [
      { objectId: "mol", atomIds: ["c1", "f", "cl", "c2"], bondIds: ["b1", "b2", "b3"] }
    ]);
    expect(payload).toBeDefined();
    const pasted = pasteSelectionClipboardPayload(createPhase4Document("Other"), payload!, { x: 100, y: 100 });
    expect(molecules(pasted)).toHaveLength(1);
    for (const molecule of molecules(pasted)) {
      expect(molecule.atoms).toHaveLength(4);
      expect(statusOf(molecule)).not.toBe("current");
    }
  });
});

describe("moving and styling never rewrite or lose the record", () => {
  const center = { x: 140, y: 100 };
  const cases: [string, (document: ChemDraftDocument) => ChemDraftDocument, "current" | "outdated"][] = [
    ["move", document => moveDocumentObjects(document, ["mol"], 37, -12), "current"],
    ["scale", document => scaleDocumentObjectsAroundPoint(document, ["mol"], center, 1.6, 1.6), "current"],
    ["stretch", document => scaleDocumentObjectsAroundPoint(document, ["mol"], center, 1.8, 0.7), "current"],
    ["turn", document => rotateDocumentObjectsAroundPoint(document, ["mol"], center, 73), "current"],
    ["turn half way", document => rotateDocumentObjectsAroundPoint(document, ["mol"], center, 180), "current"],
    // A flip draws the mirror image: the wedged center is the other enantiomer.
    ["flip horizontal", document => flipDocumentObjectsAroundPoint(document, ["mol"], center, "horizontal"), "outdated"],
    ["flip vertical", document => flipDocumentObjectsAroundPoint(document, ["mol"], center, "vertical"), "outdated"],
    // Two flips are a half turn: the same molecule again.
    ["flip both ways", document => flipDocumentObjectsAroundPoint(flipDocumentObjectsAroundPoint(document, ["mol"], center, "horizontal"),
      ["mol"], center, "vertical"), "current"],
    ["flip twice", document => flipDocumentObjectsAroundPoint(flipDocumentObjectsAroundPoint(document, ["mol"], center, "horizontal"),
      ["mol"], center, "horizontal"), "current"],
    ["base style", document => applyMoleculeBaseStylePatch(document, ["mol"], { bondStrokeWidthPx: 2.5, bondColor: "#123456" }), "current"],
    ["color", document => applyToolbarColorToSelection(document, "#cc0000", { objectIds: ["mol"] }).document, "current"],
    ["group and ungroup", document => {
      const grouped = groupSelectedDocumentObjects(withSelection(document, ["mol", "other"]));
      const group = grouped.pages[0]!.objects.find(object => object.type === "group")!;
      expect(statusOf(moleculeOf(grouped))).toBe("current");
      return ungroupSelectedDocumentObjects(withSelection(grouped, [group.id]));
    }, "current"]
  ];
  it.each(cases)("%s", (_name, edit, expected) => {
    const other = plainMolecule("other", 300);
    const { document, model } = documentWithModel([other]);
    const edited = edit(document);
    const molecule = moleculeOf(edited);
    expect(recordOf(molecule)).toEqual(model);
    expect(statusOf(molecule)).toBe(expected);
    if (expected === "outdated") expect(conformerGraphSignature(molecule)).not.toBe(model.graphSignature.split("|model3d:")[0]);
  });

  it("flipping a drawing without wedges keeps the same molecule", () => {
    const { plain } = documentWithModel();
    const unwedged = { ...moleculeOf(plain), bonds: bonds.map(bond => ({ ...bond, display: undefined })) };
    const document = attachModel3d(applyPatches(plain, [{ op: "updateObject", objectId: "mol", changes: { bonds: unwedged.bonds } }]),
      "mol", modelFor(unwedged));
    for (const axis of ["horizontal", "vertical"] as const) {
      expect(statusOf(moleculeOf(flipDocumentObjectsAroundPoint(document, ["mol"], { x: 140, y: 100 }, axis)))).toBe("current");
    }
  });

  it("Clean Up that keeps the molecule never rewrites the record and keeps it current", () => {
    const { document, model } = documentWithModel();
    const cleaned = cleanUpNativeMolecules2d(document, ["mol"]);
    expect(cleaned).not.toBe(document);
    const molecule = moleculeOf(cleaned);
    expect(molecule.atoms.map(atom => [atom.x, atom.y])).not.toEqual(atoms.map(atom => [atom.x, atom.y]));
    expect(recordOf(molecule)).toEqual(model);
    expect(statusOf(molecule)).toBe("current");
  });
});

describe("a group tilt of molecules with their own rotations", () => {
  const drawing = (id: string, cx: number, cy: number, rotation: number) => normalizeNativeMoleculeGeometry(signatureMolecule([
    { id: "a", element: "C", x: cx - 60, y: cy - 60 }, { id: "b", element: "C", x: cx + 60, y: cy - 60 },
    { id: "c", element: "C", x: cx + 60, y: cy + 60 }, { id: "d", element: "C", x: cx - 60, y: cy + 60 }
  ], [{ id: "ab", fromAtomId: "a", toAtomId: "b" }, { id: "bc", fromAtomId: "b", toAtomId: "c" },
    { id: "cd", fromAtomId: "c", toAtomId: "d" }], { id, rotation }));
  const shownMiddle = (molecule: MoleculeObject) => transformPointForObject(molecule, {
    x: molecule.atoms.reduce((sum, atom) => sum + atom.x, 0) / molecule.atoms.length,
    y: molecule.atoms.reduce((sum, atom) => sum + atom.y, 0) / molecule.atoms.length
  });

  it.each([false, true])("keeps every painted middle on its main-branch path, models present: %s", withModels => {
    for (const axis of ["x", "y"] as const) for (const rotation of [0, 37, 90, 180]) {
      const objects = [drawing("mol", 160, 100, rotation), drawing("other", 400, 380, rotation)];
      const empty = createPhase4Document("Group tilt");
      let document = applyPatches(empty, objects.map(object =>
        ({ op: "addObject" as const, pageId: empty.pages[0]!.id, object })));
      if (withModels) for (const object of objects) document = attachModel3d(document, object.id, modelDescribing(object));
      const before = new Map(objects.map(object => [object.id, object]));
      const groupCenter = { x: 310, y: 300 }, label = `${axis}, rotation ${rotation}, models ${withModels}`;
      const result = tiltNativeMoleculeObjectsProjectedPlane(document, objects.map(({ id }) => id), groupCenter, 0,
        axis === "x" ? Math.PI / 3 : 0, axis === "y" ? { tiltYRad: Math.PI / 3 } : {});
      expect(result.changed, label).toBe(true);
      for (const after of molecules(result.document)) {
        const original = before.get(after.id)!;
        const expected = {
          x: axis === "y" ? groupCenter.x + (original.atoms.reduce((sum, atom) => sum + atom.x, 0) / 4 - groupCenter.x) / 2
            : original.atoms.reduce((sum, atom) => sum + atom.x, 0) / 4,
          y: axis === "x" ? groupCenter.y + (original.atoms.reduce((sum, atom) => sum + atom.y, 0) / 4 - groupCenter.y) / 2
            : original.atoms.reduce((sum, atom) => sum + atom.y, 0) / 4
        };
        const shown = shownMiddle(after);
        expect(shown.x, label).toBeCloseTo(expected.x, 2);
        expect(shown.y, label).toBeCloseTo(expected.y, 2);
        expect(after.width, label).toBeLessThanOrEqual(original.width + 0.002);
        expect(after.height, label).toBeLessThanOrEqual(original.height + 0.002);
        if (withModels) expect(statusOf(after), label).toBe("current");
      }
    }
  });
});

describe("a stored model beside a tilted drawing", () => {
  const butene = (z = false) => signatureMolecule([
    { id: "a0", element: "C", x: 100, y: 130 }, { id: "a1", element: "C", x: 130, y: 100 },
    { id: "a2", element: "C", x: 160, y: 100 }, { id: "a3", element: "C", x: 190, y: z ? 130 : 70 }
  ], [{ id: "b0", fromAtomId: "a0", toAtomId: "a1" }, { id: "b1", fromAtomId: "a1", toAtomId: "a2", order: "double" },
    { id: "b2", fromAtomId: "a2", toAtomId: "a3" }]);
  const chargedLabel = signatureMolecule([
    { id: "n", element: "NH3", x: 100, y: 100, formalCharge: 1, labelLiteral: true },
    { id: "o", element: "OMe", x: 130, y: 120 }
  ], [{ id: "b", fromAtomId: "n", toAtomId: "o" }]);
  const fragments = signatureMolecule([
    { id: "a", element: "C", x: 100, y: 100 }, { id: "b", element: "O", x: 124, y: 110 },
    { id: "c", element: "C", x: 300, y: 160 }, { id: "d", element: "N", x: 324, y: 150 }
  ], [{ id: "ab", fromAtomId: "a", toAtomId: "b" }, { id: "cd", fromAtomId: "c", toAtomId: "d" }]);
  const fixtures = () => [
    ["E-but-2-ene", butene()], ["wedged center with object rotation", { ...plainMolecule(), rotation: 37 }],
    ["label and charge", chargedLabel], ["two fragments", fragments]
  ] as const;

  it("stays current and on its drawing through X and Y tilts and back", () => {
    for (const [name, drawing] of fixtures()) {
      const model = modelDescribing(drawing), stored = { ...drawing, compatibility: { warnings: [], unknown: { [MODEL3D_KEY]: model } } };
      const before = moleculeOf(oneMoleculeDocument(stored));
      expect(model3dGraphSignature(before)).toBe(model.graphSignature);
      for (const axis of ["x", "y"] as const) for (const degrees of [20, 60, 88, 120, 180]) {
        const label = `${name}, ${axis} ${degrees}`;
        const tilted = tilt(stored, axis, degrees);
        expect(isTilted(tilted), label).toBe(true);
        expect(statusOf(tilted), label).toBe("current");
        expect(model3dDrawingTurn(model, tilted), label).toEqual({ rotation: { w: 1, x: 0, y: 0, z: 0 }, scale: 1 });
        expectModelOnDrawing(tilted);
        const back = untilt(tilted);
        expect(isTilted(back), label).toBe(false);
        expect(statusOf(back), label).toBe("current");
        expectModelOnDrawing(back);
      }
    }
  });

  it("does not let a squeezed Z picture pass for the stored E model", () => {
    const stored = { ...butene(), compatibility: { warnings: [], unknown: { [MODEL3D_KEY]: modelDescribing(butene()) } } };
    for (const axis of ["x", "y"] as const) for (const degrees of [20, 60, 88, 120, 180]) {
      expect(statusOf(tilt(stored, axis, degrees))).toBe("current");
      const changed = tilt({ ...butene(true), compatibility: stored.compatibility }, axis, degrees);
      expect(statusOf(changed), `${axis} ${degrees}`).toBe("outdated");
    }
  });

  it("carries the model with a move, page turn, flip and resize exactly as untilting it does", () => {
    const center = { x: 145, y: 100 };
    const edits: [string, (document: ChemDraftDocument) => ChemDraftDocument][] = [
      ["move", document => moveDocumentObjects(document, ["mol"], 37, -12)],
      ["turn", document => rotateDocumentObjectsAroundPoint(document, ["mol"], center, 73)],
      ["flip", document => flipDocumentObjectsAroundPoint(document, ["mol"], center, "horizontal")],
      ["resize", document => scaleDocumentObjectsAroundPoint(document, ["mol"], center, 1.6, 1.6)]
    ];
    for (const [name, edit] of edits) {
      const drawing = normalizeNativeMoleculeGeometry({ ...butene(), id: "mol", rotation: 25 });
      const stored = { ...drawing, compatibility: { warnings: [], unknown: { [MODEL3D_KEY]: modelDescribing(drawing) } } };
      const flat = moleculeOf(edit(oneMoleculeDocument(stored)));
      const tilted = moleculeOf(edit(oneMoleculeDocument(tilt(stored, "x", 60))));
      expect(statusOf(tilted), name).toBe(statusOf(flat));
      expect(recordOf(tilted), name).toEqual(recordOf(flat));
      expectSameModelPicture(flat, tilted);
    }
  });

  it("keeps the model through editing, showing the flat drawing, copy, save and reopen", () => {
    const drawing = { ...plainMolecule(), rotation: 37 };
    const model = modelDescribing(drawing);
    const stored = { ...drawing, compatibility: { warnings: [], unknown: { [MODEL3D_KEY]: model } } };
    const tilted = tilt(stored, "y", 60), document = oneMoleculeDocument(tilted);
    const deleted = applyNativeMoleculePartDeleteTarget(document, { objectId: "mol", kind: "atom", atomId: "c3" });
    expect(statusOf(moleculeOf(deleted))).toBe(statusOf(moleculeOf(applyNativeMoleculePartDeleteTarget(
      oneMoleculeDocument(stored), { objectId: "mol", kind: "atom", atomId: "c3" }))));

    const shown = moleculeOf(showFlatDrawing(document, "mol"));
    expect(isTilted(shown)).toBe(false);
    expect(statusOf(shown)).toBe("current");
    expectModelOnDrawing(shown);
    const cleaned = moleculeOf(cleanUpNativeMolecules2d(document, ["mol"]));
    expect(statusOf(cleaned)).toBe("current");

    const payload = createSelectionClipboardPayload(withSelection(document, ["mol"]))!;
    const pasted = pasteSelectionClipboardPayload(createPhase4Document("Other"), parseSelectionClipboardPayload(
      serializeSelectionClipboardPayload(payload))!, { x: 300, y: 300 });
    expect(statusOf(molecules(pasted)[0]!)).toBe("current");
    const opened = openNativeDocument(createNativeSavePayload(document).contents).document!;
    expect(readModel3d(moleculeOf(opened))).toEqual({ status: "current", model });
    expect(isTilted(moleculeOf(opened))).toBe(true);
  });

  it("keeps a label and a separate charge mark with the model through tilt and reopen", () => {
    const drawing = signatureMolecule([{ id: "c", element: "C", x: 100, y: 100 }, { id: "o", element: "OMe", x: 130, y: 100 }],
      [{ id: "b", fromAtomId: "c", toAtomId: "o" }]);
    const mark: ElectronMarkObject = { id: "charge", type: "electron-mark", markKind: "charge", charge: 1,
      chargeStyle: "circled", x: 80, y: 92, width: 16, height: 16, rotation: 0, style: {}, atomAssociation: "explicit",
      anchor: { kind: "atom", objectId: drawing.id, atomId: "c" } };
    const flat = normalizeCommittedDocument(oneMoleculeDocument(drawing, [mark])), charged = moleculeOf(flat), model = modelDescribing(charged);
    const stored = { ...charged, compatibility: { ...charged.compatibility, warnings: charged.compatibility?.warnings ?? [],
      unknown: { ...charged.compatibility?.unknown, [MODEL3D_KEY]: model } } };
    const tilted = tilt(stored, "y", 88), ownerId = stored.atoms.find(atom => atom.markCharge)?.id ?? "c";
    const before = stored.atoms.find(atom => atom.id === ownerId)!, after = tilted.atoms.find(atom => atom.id === ownerId)!;
    const marks = flat.pages[0]!.objects.filter((object): object is ElectronMarkObject => object.type === "electron-mark")
      .map(mark => ({ ...mark, x: mark.x + after.x - before.x, y: mark.y + after.y - before.y }));
    const document = oneMoleculeDocument(tilted, marks), settled = normalizeCommittedDocument(document);
    expect(moleculeOf(settled).compatibility?.unknown[flatDrawingKey]).toBeDefined();
    const result = openNativeDocument(createNativeSavePayload(settled).contents);
    expect(result.warnings.filter(warning => warning.code === "document.flat_drawing_dropped")).toEqual([]);
    const opened = result.document!;
    expect(moleculeOf(opened).compatibility?.unknown[flatDrawingKey]).toBeDefined();
    expect(readModel3d(moleculeOf(opened))).toEqual({ status: "current", model });
    expect(opened.pages[0]!.objects.some(object => object.type === "electron-mark" && object.id === "charge")).toBe(true);
  });

  it.each([true, false])("joins one tilted and one model-bearing molecule, model on host: %s", modelOnHost => {
    const tilted = tilt(plainMolecule("tilted", 300), "y", 60);
    const bearing = plainMolecule("bearing"), model = modelDescribing(bearing);
    const plain = oneMoleculeDocument(modelOnHost ? bearing : tilted, []);
    const both = applyPatches(plain, [{ op: "addObject", pageId: plain.pages[0]!.id, object: modelOnHost ? tilted : bearing }]);
    const document = attachModel3d(both, "bearing", model);
    const hostId = modelOnHost ? "bearing" : "tilted", absorbedId = modelOnHost ? "tilted" : "bearing";
    const from = moleculeOf(document, hostId).atoms[0]!, to = moleculeOf(document, absorbedId).atoms[0]!;
    const joined = applyFreeformSingleBondToolAtPoint(document, hostId, from.id, to);
    const molecule = moleculeOf(joined, hostId);
    expect(molecule.atoms).toHaveLength(atoms.length * 2);
    expect(molecule.compatibility?.unknown[flatDrawingKey]).toBeDefined();
    expect(moleculeBeforeTilt(molecule).atoms).toHaveLength(atoms.length * 2);
    expect(recordOf(molecule)).toBeDefined();
    expect(statusOf(molecule)).toBe("outdated");
    const opened = openNativeDocument(createNativeSavePayload(normalizeCommittedDocument(joined)).contents).document!;
    expect(statusOf(moleculeOf(opened, hostId))).toBe("outdated");
    expect(moleculeOf(opened, hostId).compatibility?.unknown[flatDrawingKey]).toBeDefined();
  });
});

describe("a join keeps the stored model painted in place", () => {
  const stored = (molecule: MoleculeObject) => ({ ...molecule,
    compatibility: { warnings: [], unknown: { [MODEL3D_KEY]: modelDescribing(molecule) } } });
  const withoutUnknown = (molecule: MoleculeObject) => ({ ...molecule,
    compatibility: { warnings: [] } }) as unknown as MoleculeObject;
  const pivot = (molecule: MoleculeObject) => ({ x: molecule.x + molecule.width / 2, y: molecule.y + molecule.height / 2 });
  const edits: Record<string, (document: ChemDraftDocument, id: string) => ChemDraftDocument> = {
    none: document => document,
    resize: (document, id) => scaleDocumentObjectsAroundPoint(document, [id], pivot(moleculeOf(document, id)), 1.7, 1.7),
    flip: (document, id) => flipDocumentObjectsAroundPoint(document, [id], pivot(moleculeOf(document, id)), "horizontal"),
    turn: (document, id) => rotateNativeMoleculeObjectAroundPoint(document, id, pivot(moleculeOf(document, id)), 23)
  };

  it.each(["host", "absorbed"] as const)("keeps the %s model through every rotation, tilt and later edit", owner => {
    for (const rotation of [0, 37, 90, 180]) for (const tilted of ["none", "model", "partner"] as const) for (const [name, edit] of Object.entries(edits)) {
      const modelOnHost = owner === "host", modelId = modelOnHost ? "host" : "other", partnerId = modelOnHost ? "other" : "host";
      const host = normalizeNativeMoleculeGeometry({ ...plainMolecule("host"), rotation });
      const other = normalizeNativeMoleculeGeometry({ ...plainMolecule("other", 300), rotation });
      const empty = createPhase4Document("Painted join");
      let document = applyPatches(empty, [host, other].map(object => ({ op: "addObject" as const, pageId: empty.pages[0]!.id,
        object: (object.id === modelId ? stored : withoutUnknown)(object) })));
      // Either the molecule with the model is tilted, or only its partner is.
      const tiltedId = tilted === "model" ? modelId : partnerId;
      if (tilted !== "none") document = applyPatches(document, [{ op: "updateObject", objectId: tiltedId,
        changes: tilt(moleculeOf(document, tiltedId), "x", 60) }]);
      document = edit(document, modelId);
      const before = moleculeOf(document, modelId), target = moleculeOf(document, "other").atoms[0]!;
      const joined = normalizeCommittedDocument(applyFreeformSingleBondToolAtPoint(document, "host",
        moleculeOf(document, "host").atoms[0]!.id, target));
      const label = `${owner}, rotation ${rotation}, tilted ${tilted}, ${name}`;
      expect(molecules(joined), label).toHaveLength(1);
      const joinedModel = moleculeOf(joined, "host");
      expect((recordOf(joinedModel) as Model3dRecordV1).view, label).toEqual((recordOf(before) as Model3dRecordV1).view);
      // A join always makes the model out of date: it is never painted until a new one is made.
      expect(statusOf(joinedModel), label).toBe("outdated");
      const atomIds = (modelOnHost ? joinedModel.atoms.slice(atoms.length) : joinedModel.atoms.slice(0, atoms.length)).map(({ id }) => id);
      const deleted = applyNativeMoleculePartDeleteTarget(joined, { objectId: "host", kind: "parts", atomIds, bondIds: [] });
      expectSamePaintedModel(before, moleculeOf(deleted, "host"), `${label}, joined atoms deleted`);
    }
  });

  it("detects a wrong view in memory", () => {
    const before = stored(plainMolecule()), record = recordOf(before) as Model3dRecordV1;
    const wrong = { ...before, compatibility: { warnings: [], unknown: { [MODEL3D_KEY]: { ...record,
      view: { ...record.view, offset: { ...record.view.offset, x: record.view.offset.x + 5 } } } } } };
    expect(paintedModelAtoms(wrong)).not.toEqual(paintedModelAtoms(before));
  });
});

describe("never current on a molecule it was not made for", () => {
  // Two different models: the second is stored with another style.
  const join = (hostHas: boolean, absorbedHas: boolean) => {
    const other = plainMolecule("other", 300);
    const { plain, model } = documentWithModel([other]);
    // Shown beside its drawing: a drawing shown as its model alone is not there for a bond to join.
    const second = { ...modelFor(other), show: "both" as const };
    let document = hostHas ? attachModel3d(plain, "mol", model) : plain;
    if (absorbedHas) document = attachModel3d(document, "other", second);
    const joined = applyFreeformSingleBondToolAtPoint(document, "mol", "c1", { x: 400, y: 100 });
    expect(molecules(joined)).toHaveLength(1);
    expect(moleculeOf(joined).atoms).toHaveLength(atoms.length * 2);
    return { document, joined, model, second };
  };

  it.each([
    ["only the host has", true, false],
    ["only the absorbed molecule has", false, true],
    ["both have", true, true]
  ])("joining keeps a model that %s, outdated, and undo brings both molecules' back", (_name, hostHas, absorbedHas) => {
    const { document, joined, model, second } = join(hostHas, absorbedHas);
    // The absorbed molecule's atoms follow the host's, on new ids.
    const newIds = new Map(atoms.map((atom, index) => [atom.id, moleculeOf(joined).atoms[atoms.length + index]!.id]));
    const carried = { ...second, graphSignature: `${second.graphSignature}|renamed`,
      atoms: second.atoms.map(atom => atom.id === undefined ? atom : { ...atom, id: newIds.get(atom.id)! }) };
    // The host's own wins when both have one.
    expect(recordOf(moleculeOf(joined))).toEqual(hostHas ? model : carried);
    expect(statusOf(moleculeOf(joined))).toBe("outdated");
    let history = undo({ past: [document], present: joined, future: [] });
    for (const [id, has, stored] of [["mol", hostHas, model], ["other", absorbedHas, second]] as const) {
      expect(recordOf(moleculeOf(history.present, id))).toEqual(has ? stored : undefined);
      expect(statusOf(moleculeOf(history.present, id))).toBe(has ? "current" : "none");
    }
    history = redo(history);
    expect(recordOf(moleculeOf(history.present))).toEqual(hostHas ? model : carried);
  });

  // Both molecules start with the same atom ids, so ids left as they were would name the host's atoms.
  const joinToTurnedHost = (hostId: "mol" | "other", change: (document: ChemDraftDocument, absorbedId: string) => ChemDraftDocument) => {
    const absorbedId = hostId === "mol" ? "other" : "mol";
    const { plain } = documentWithModel([plainMolecule("other", 300)]);
    const [from, to] = [hostId, absorbedId].map(id => moleculeOf(plain, id).atoms[0]!);
    // Turned about the atom the bond is drawn from, so the two ends of the bond stay put.
    const document = change(rotateDocumentObjectsAroundPoint(plain, [hostId], from!, 180 / Math.PI), absorbedId);
    const joined = applyFreeformSingleBondToolAtPoint(document, hostId, from!.id, to!);
    expect(molecules(joined)).toHaveLength(1);
    return { absorbedId, document, joined };
  };
  const drawnIds = (model: Model3dRecordV1) => model.atoms.flatMap(atom => atom.id === undefined ? [] : [atom.id]);

  it.each(["mol", "other"] as const)("a model kept in a join follows its own atoms, into host %s drawn turned", hostId => {
    const { absorbedId, document, joined } = joinToTurnedHost(hostId, (turned, id) =>
      attachModel3d(turned, id, modelFor(moleculeOf(turned, id))));
    const before = moleculeOf(document, absorbedId), stored = recordOf(before) as Model3dRecordV1;
    const molecule = moleculeOf(joined, hostId), kept = recordOf(molecule) as Model3dRecordV1;
    const places = (from: MoleculeObject, model: Model3dRecordV1) => drawnIds(model).map(id => {
      const atom = from.atoms.find(candidate => candidate.id === id)!;
      return [atom.element, atom.x, atom.y];
    });
    expect(places(molecule, kept)).toEqual(places(before, stored));
    expect(kept.graphSignature).toBe(`${stored.graphSignature}|renamed`);
    expect(statusOf(molecule)).toBe("outdated");

    let history = undo({ past: [document], present: joined, future: [] });
    expect(readModel3d(moleculeOf(history.present, absorbedId))).toEqual({ status: "current", model: stored });
    history = redo(history);
    expect(recordOf(moleculeOf(history.present, hostId))).toEqual(kept);
  });

  it("a record atom the absorbed molecule no longer has does not name a host atom", () => {
    const { joined } = joinToTurnedHost("mol", (turned, id) => applyNativeMoleculePartDeleteTarget(
      attachModel3d(turned, id, modelFor(moleculeOf(turned, id))), { objectId: id, kind: "atom", atomId: "o" }));
    const molecule = moleculeOf(joined), kept = recordOf(molecule) as Model3dRecordV1;
    const present = new Set(molecule.atoms.map(atom => atom.id));
    expect(drawnIds(kept).filter(id => !present.has(id))).toEqual([expect.stringMatching(/^\u0000lost\d+$/)]);
  });

  const reason = "The molecule was joined with another since the 3D model was made.";
  const deleteAtoms = (document: ChemDraftDocument, ids: string[]) => ids.reduce((next, atomId) =>
    applyNativeMoleculePartDeleteTarget(next, { objectId: "mol", kind: "atom", atomId }), document);
  const expectOutdated = (document: ChemDraftDocument) => {
    for (const read of [document, openNativeDocument(createNativeSavePayload(document).contents).document!]) {
      expect(readModel3d(moleculeOf(read))).toMatchObject({ status: "outdated", reason });
    }
  };

  it("a model kept in a join stays outdated after the host's atoms return to what it was made from", () => {
    // Both have the same atom ids, so what is left spells the absorbed molecule's old signature.
    const { document, joined } = join(false, true);
    const hostIds = new Set(atoms.map(atom => atom.id));
    const added = moleculeOf(joined).atoms.filter(atom => !hostIds.has(atom.id)).map(atom => atom.id);
    const left = deleteAtoms(joined, added);
    expect(moleculeOf(left).atoms.map(atom => atom.id)).toEqual(moleculeOf(document).atoms.map(atom => atom.id));
    expect(conformerGraphSignature(moleculeOf(left))).toBe(conformerGraphSignature(moleculeOf(document, "other")));
    expectOutdated(left);
    const history = undo({ past: [joined], present: left, future: [] });
    expectOutdated(history.present);
    expectOutdated(redo(history).present);
  });

  it("a second join of the same record keeps it outdated and on its own atoms", () => {
    const { joined } = join(false, true);
    const third = plainMolecule("third", 700);
    const wider = applyPatches(joined, [{ op: "addObject", pageId: joined.pages[0]!.id, object: third }]);
    const again = applyFreeformSingleBondToolAtPoint(wider, "third", "c1", { x: atoms[0]!.x, y: atoms[0]!.y });
    expect(molecules(again)).toHaveLength(1);
    const molecule = molecules(again)[0]!, kept = recordOf(molecule) as Model3dRecordV1;
    const before = recordOf(moleculeOf(joined)) as Model3dRecordV1;
    expect(molecule.id).toBe("third");
    expect(kept.graphSignature).toBe(before.graphSignature);
    const places = (from: MoleculeObject, model: Model3dRecordV1) => drawnIds(model).map(id => {
      const atom = from.atoms.find(candidate => candidate.id === id)!;
      return [atom.element, atom.x, atom.y];
    });
    expect(places(molecule, kept)).toEqual(places(moleculeOf(joined), before));
    expect(readModel3d(molecule)).toMatchObject({ status: "outdated", reason });
  });

  it.each([
    ["text", "not a record"],
    ["null", null],
    ["atoms that are not objects", { kind: MODEL3D_KEY, atoms: [null], bonds: "none" }],
    ["a later setting", { ...storedModelFor(), settings: { style: "ribbon" } }]
  ])("a damaged record (%s) is carried over untouched and does not stop a join", (_name, damaged) => {
    const { document, joined } = joinToTurnedHost("mol", (turned, id) => applyPatches(turned,
      [{ op: "updateObject", objectId: id, changes: { compatibility: { warnings: [], unknown: { [MODEL3D_KEY]: damaged } } } }]));
    expect(recordOf(moleculeOf(joined))).toEqual(damaged);
    expect(statusOf(moleculeOf(joined))).toBe("unreadable");
    expect(recordOf(moleculeOf(undo({ past: [document], present: joined, future: [] }).present, "other"))).toEqual(damaged);
  });

  it("deleting atoms so that the molecule splits leaves no current model on any piece", () => {
    const { document } = documentWithModel();
    const split = applyNativeMoleculePartDeleteTarget(document, { objectId: "mol", kind: "atom", atomId: "c3" });
    // The two pieces stay in one object; the record is kept and says outdated.
    expect(molecules(split)).toHaveLength(1);
    expect(moleculeOf(split).atoms).toHaveLength(6);
    for (const molecule of molecules(split)) expect(statusOf(molecule)).toBe("outdated");
  });

  it("relabeling a group (what OMe stands for) outdates it", () => {
    const { document } = documentWithModel();
    for (const label of ["O", "OEt", "OH"]) {
      const relabeled = applyNativeAtomElementTarget(document, { objectId: "mol", kind: "atom", atomId: "o" } as never, label);
      expect(statusOf(moleculeOf(relabeled)), label).toBe("outdated");
    }
  });
});

describe("undo and redo", () => {
  it("restore the record and its status exactly", () => {
    const { document, model } = documentWithModel();
    let history = createDocumentHistory(document);
    history = applyPatchWithHistory(history, { op: "updateObject", objectId: "mol",
      changes: { atoms: moleculeOf(document).atoms.map(atom => atom.id === "cl" ? { ...atom, element: "Br" } : atom) } });
    expect(statusOf(moleculeOf(history.present))).toBe("outdated");
    history = undo(history);
    expect(readModel3d(moleculeOf(history.present))).toEqual({ status: "current", model });
    history = redo(history);
    expect(statusOf(moleculeOf(history.present))).toBe("outdated");
    expect(recordOf(moleculeOf(history.present))).toEqual(model);
  });

  it("of attaching and removing a model", () => {
    const { plain, document, model } = documentWithModel();
    const removed = removeModel3d(document, "mol");
    let history = { past: [plain, document], present: removed, future: [] as ChemDraftDocument[] };
    expect(statusOf(moleculeOf(history.present))).toBe("none");
    history = undo(history);
    expect(readModel3d(moleculeOf(history.present))).toEqual({ status: "current", model });
    history = undo(history);
    expect(statusOf(moleculeOf(history.present))).toBe("none");
    expect(moleculeOf(history.present)).toEqual(moleculeOf(plain));
    history = redo(history);
    expect(readModel3d(moleculeOf(history.present))).toEqual({ status: "current", model });
    history = redo(history);
    expect(statusOf(moleculeOf(history.present))).toBe("none");
  });
});

describe("exports for other programs are byte for byte the same with and without the record", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("CDXML, CDX, MOL and SMILES, and SVG/PDF while only the drawing is shown", async () => {
    const { plain, document, model } = documentWithModel();
    // CDXML always carries ChemDraft's own embedded copy and its hash; everything else is the same bytes.
    const ownCopy = (contents: string) => contents.replace(/<objecttag Name="org\.chemdraft\/native-(?:payload-hash|document)"[^>]*\/>/g, "");
    const cdxml = [exportPhase4Cdxml(document).contents, exportPhase4Cdxml(plain).contents];
    expect(cdxml[0]).not.toBe(cdxml[1]);
    expect(ownCopy(cdxml[0]!)).toBe(ownCopy(cdxml[1]!));
    expect(canonicalVisibleCdxml(cdxml[0]!)).toBe(canonicalVisibleCdxml(cdxml[1]!));
    expect(Buffer.from(exportDocumentToCdx(document).bytes).equals(Buffer.from(exportDocumentToCdx(plain).bytes))).toBe(true);
    for (const version of ["v2000", "v3000"] as const) {
      const molfile = copyAsMolfile(plain, version);
      expect(molfile).toContain(version.toUpperCase());
      expect(copyAsMolfile(document, version)).toBe(molfile);
    }
    const sdf = (await exportStructureListSdf(plain)).contents;
    expect(sdf).toContain("$$$$");
    expect((await exportStructureListSdf(document)).contents).toBe(sdf);
    const smiles = [await copyAsSmiles(document), await copyAsSmiles(plain)];
    expect(smiles[0]).toBeTruthy();
    expect(smiles[0]).toBe(smiles[1]);
    const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true });
    for (const key of ["window", "document", "Node", "Element", "SVGElement", "HTMLElement", "XMLSerializer", "DOMParser", "navigator"] as const) {
      vi.stubGlobal(key, key === "window" ? dom.window : dom.window[key]);
    }
    vi.stubGlobal("getComputedStyle", dom.window.getComputedStyle.bind(dom.window));
    Object.defineProperty(dom.window.SVGElement.prototype, "getBBox", { configurable: true, value: () => ({ x: 0, y: 0, width: 80, height: 16 }) });
    Object.defineProperty(dom.window.HTMLCanvasElement.prototype, "getContext", { configurable: true, value: () => null });
    const pdf = async (value: ChemDraftDocument) => Buffer.from((await exportPhase4Pdf(value, { compress: false })).bytes).toString("latin1")
      .replace(/\/CreationDate \([^)]*\)/g, "").replace(/\/ModDate \([^)]*\)/g, "").replace(/\/ID \[[^\]]*\]/g, "");
    // The SVG, and the PDF made from it, draw what the page shows.
    const plainSvg = (await exportPhase4Svg(plain)).contents, plainPdf = await pdf(plain);
    for (const show of ["2d", "3d", "both"] as const) {
      const shown = attachModel3d(plain, "mol", { ...model, show });
      const svg = (await exportPhase4Svg(shown)).contents;
      if (show === "2d") {
        expect(svg).toBe(plainSvg);
        expect(await pdf(shown)).toBe(plainPdf);
      } else {
        expect(svg).toContain('data-model3d-style="stick"');
        expect(await pdf(shown)).not.toBe(plainPdf);
      }
    }
  }, 30_000);

  it("the saved .chemdraft envelope differs only in ChemDraft's own embedded copy", () => {
    const { plain, document } = documentWithModel();
    const ownCopy = (contents: string) => contents.replace(/<objecttag Name="org\.chemdraft\/native-(?:payload-hash|document)"[^>]*\/>/g, "");
    const saved = [createNativeSavePayload(document), createNativeSavePayload(plain)];
    expect(ownCopy(saved[0]!.contents)).toBe(ownCopy(saved[1]!.contents));
    expect(saved[0]!.warnings).toEqual(saved[1]!.warnings);
  });
});

describe("chemistry is unchanged by the record", () => {
  it("formula, identity and stereo snapshots match", () => {
    const { plain, document } = documentWithModel();
    const identity = (value: ChemDraftDocument) => snapshotChemicalIdentity(moleculeOf(value));
    expect(identity(document)).toEqual(identity(plain));
    const { compatibility, ...rest } = withoutModel3d(moleculeOf(document));
    expect(compatibility).toEqual({ warnings: [], unknown: {} });
    expect(rest).toEqual(moleculeOf(plain));
  });
});

describe("the committed files of released versions are what the app's writer makes today", () => {
  const released = (path: string) => readFileSync(
    new URL(`../../../packages/chem-core/src/__fixtures__/model3d/released/${path}`, import.meta.url), "utf8");

  it("this branch's envelope and JSON", () => {
    const { withModel } = storedModelDocuments();
    expect(released("branch/with.chemdraft")).toBe(createNativeSavePayload(withModel).contents);
    expect(released("branch/with.json")).toBe(serializeDocument(withModel));
  });

  it.each(["v1.2.5", "v1.2.0", "v1.1.1"])("%s's saves, saved again here", tag => {
    for (const form of ["json", "chemdraft"] as const) {
      const write = (contents: string) => {
        const document = openNativeDocument(contents).document!;
        return form === "json" ? serializeDocument(document) : createNativeSavePayload(document).contents;
      };
      expect(write(released(`${tag}/resaved.${form}`)), form).toBe(write(released(`branch/with.${form}`)));
    }
  });
});

describe("a flip of a drawing with a closed CDXML group outdates the model", () => {
  // Every atom and bond of the drawing, a label standing as a carbon.
  const describing = (molecule: MoleculeObject) => {
    const ids = molecule.atoms.map(atom => atom.id);
    return buildModel3dRecord({
      molecule,
      atoms: molecule.atoms.map(atom => ({ element: /^(C|F|Cl|Br)$/.test(atom.element) ? atom.element : "C", id: atom.id,
        ...(atom.formalCharge ? { formalCharge: atom.formalCharge } : {}) })),
      bonds: molecule.bonds.map(bond => [ids.indexOf(bond.fromAtomId), ids.indexOf(bond.toAtomId), bond.order] as Model3dBond),
      coords3d: new Array(ids.length * 3).fill(0),
      view: { rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 15, offset: { x: 0, y: 0 } }
    });
  };

  it.each([["alkene", alkene], ["phenylene", phenylene], ["two groups", enamide]])("%s", (_name, source) => {
    const opened = openNativeDocument(source).document!;
    const id = molecules(opened)[0]!.id;
    const document = attachModel3d(opened, id, describing(molecules(opened)[0]!));
    const flip = (from: ChemDraftDocument) => flipDocumentObjectsAroundPoint(from, [id], { x: 200, y: 180 }, "horizontal");
    const flipped = molecules(flip(document))[0]!;
    // Nothing else in the drawing says the group was mirrored.
    expect(conformerGraphSignature(flipped)).toBe(conformerGraphSignature(molecules(document)[0]!));
    expect(statusOf(flipped)).toBe("outdated");
    expect(statusOf(molecules(flip(flip(document)))[0]!)).toBe("current");
  });
});

// Seen as the page shows a model: its stored view, then the drawing's turn since.
describe("the model turns with the drawing, however it is turned", () => {
  type Vector = [number, number, number];
  const multiply = (a: Model3dQuaternion, b: Model3dQuaternion): Model3dQuaternion => ({
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w
  });
  const rotate = (q: Model3dQuaternion, [x, y, z]: Vector): Vector => {
    const length = Math.hypot(q.w, q.x, q.y, q.z);
    const unit = { w: q.w / length, x: q.x / length, y: q.y / length, z: q.z / length };
    const turned = multiply(multiply(unit, { w: 0, x, y, z }), { w: unit.w, x: -unit.x, y: -unit.y, z: -unit.z });
    return [turned.x, turned.y, turned.z];
  };
  /** Page places of the model's drawn atoms. */
  const places = (model: Model3dRecordV1, molecule: MoleculeObject, turn: Model3dDrawingTurn) => {
    const middle = model3dDrawingCenter(molecule);
    const { view } = model;
    const offset = rotate(turn.rotation, [view.offset.x, -view.offset.y, 0]);
    const units = view.unitsPerAngstrom * turn.scale;
    return model.atoms.flatMap((atom, index) => {
      if (atom.id === undefined) return [];
      const at = rotate(multiply(turn.rotation, view.rotation), model.coords3d.slice(index * 3, index * 3 + 3) as Vector);
      return [{ x: middle.x + turn.scale * offset[0] + units * at[0], y: middle.y - (turn.scale * offset[1] + units * at[1]) }];
    });
  };
  /** The affine map of the page that the edit gave the drawn atoms, found from three of them. */
  const editMap = (before: MoleculeObject, after: MoleculeObject) => {
    const [a, b, c] = [before.atoms[0]!, before.atoms[1]!, before.atoms[4]!];
    const [d, e, f] = [after.atoms[0]!, after.atoms[1]!, after.atoms[4]!];
    const det = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    const map = (point: { x: number; y: number }) => {
      const s = ((point.x - a.x) * (c.y - a.y) - (c.x - a.x) * (point.y - a.y)) / det;
      const t = ((b.x - a.x) * (point.y - a.y) - (point.x - a.x) * (b.y - a.y)) / det;
      return { x: d.x + s * (e.x - d.x) + t * (f.x - d.x), y: d.y + s * (e.y - d.y) + t * (f.y - d.y) };
    };
    before.atoms.forEach((atom, index) => {
      expect(Math.hypot(map(atom).x - after.atoms[index]!.x, map(atom).y - after.atoms[index]!.y)).toBeLessThan(0.01);
    });
    return map;
  };

  const center = { x: 190, y: 40 };
  const select = (document: ChemDraftDocument, ids: string[]) => groupSelectedDocumentObjects(withSelection(document, ids));
  const groupId = (document: ChemDraftDocument) => document.pages[0]!.objects.filter(object => object.type === "group").at(-1)!.id;
  const turnBy = (document: ChemDraftDocument, ids: string[], degrees: number) => rotateDocumentObjectsAroundPoint(document, ids, center, degrees);
  const flip = (document: ChemDraftDocument, axis: "horizontal" | "vertical") => flipDocumentObjectsAroundPoint(document, ["mol"], center, axis);
  const edits: [string, (document: ChemDraftDocument) => ChemDraftDocument][] = [
    ["nothing", document => document],
    ["a move", document => moveDocumentObjects(document, ["mol"], 37, -12)],
    ["a single molecule's turn", document => rotateNativeMoleculeObjectAroundPoint(document, "mol", center, 37)],
    ["a quarter turn", document => rotateSelectedDocumentObjects90(withSelection(document, ["mol"]))],
    ["a selection's turn", document => turnBy(document, ["mol", "other"], 111)],
    ["a group's turn", document => { const grouped = select(document, ["mol", "other"]); return turnBy(grouped, [groupId(grouped)], -64); }],
    ["a nested group's turn", document => {
      const inner = select(document, ["mol", "other"]);
      const outer = select(inner, [groupId(inner), "third"]);
      expect(groupId(outer)).not.toBe(groupId(inner));
      return turnBy(outer, [groupId(outer)], 155);
    }],
    ["two turns in a row", document => turnBy(turnBy(document, ["mol"], 50), ["mol"], 70)],
    ["a single molecule's turn, then a selection's", document =>
      turnBy(rotateNativeMoleculeObjectAroundPoint(document, "mol", center, 37), ["mol", "other"], 80)],
    ["a half turn", document => turnBy(document, ["mol"], 180)],
    ["a flip", document => flip(document, "horizontal")],
    ["a flip upside down", document => flip(document, "vertical")],
    ["a flip and a turn", document => turnBy(flip(document, "horizontal"), ["mol"], 33)],
    ["a turn and a flip", document => flip(turnBy(document, ["mol"], 33), "vertical")],
    ["two flips", document => flip(flip(document, "horizontal"), "vertical")],
    ["an even scale", document => scaleDocumentObjectsAroundPoint(document, ["mol"], center, 1.6, 1.6)],
    ["a scale, a turn, a flip and a move", document => moveDocumentObjects(
      flip(turnBy(scaleDocumentObjectsAroundPoint(document, ["mol"], center, 0.7, 0.7), ["mol"], 12), "horizontal"), ["mol"], -30, 45)]
  ];

  it.each(edits)("after %s", (_name, edit) => {
    const { plain } = documentWithModel([plainMolecule("other", 130), plainMolecule("third", 260)]);
    const model = buildModel3dRecord({
      ...storedInput(), view: { rotation: { w: 0.8, x: 0.3, y: -0.4, z: 0.2 }, unitsPerAngstrom: 17, offset: { x: 25, y: 70 } }
    });
    const document = attachModel3d(plain, "mol", model);
    const before = moleculeOf(document), after = moleculeOf(edit(document));
    expect(recordOf(after)).toEqual(model);
    const turn = model3dDrawingTurn(model, after);
    const map = editMap(before, after);
    const stood = places(model, before, model3dDrawingTurn(model, before)).map(map);
    places(model, after, turn).forEach((place, index) => {
      expect(place.x).toBeCloseTo(stood[index]!.x, 1);
      expect(place.y).toBeCloseTo(stood[index]!.y, 1);
    });
  });

  /** The fixture's atoms and bonds with coordinates that are not flat, so a flip shows. */
  function storedInput() {
    const stored = modelFor(plainMolecule());
    return { molecule: plainMolecule(), atoms: stored.atoms as Model3dAtom[], bonds: stored.bonds, coords3d: stored.coords3d };
  }

  it("is exactly nothing for an unmoved drawing, also as opened from a file", () => {
    const { document, model } = documentWithModel();
    const opened = openNativeDocument(createNativeSavePayload(document).contents).document!;
    for (const molecule of [moleculeOf(document), moleculeOf(opened)]) {
      expect(model3dDrawingTurn(model, molecule)).toEqual({ rotation: { w: 1, x: 0, y: 0, z: 0 }, scale: 1 });
    }
  });
});
