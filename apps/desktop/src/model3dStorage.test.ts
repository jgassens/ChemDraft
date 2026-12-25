import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MODEL3D_KEY, applyPatches, attachModel3d, createDocumentHistory, applyPatchWithHistory,
  readModel3d, redo, serializeDocument, snapshotChemicalIdentity, undo, withoutModel3d,
  type ChemDraftDocument, type Model3dRecordV1, type MoleculeObject
} from "@chemdraft/chem-core";
import { storedModelFor, storedModelMolecule } from "../../../packages/chem-core/src/__fixtures__/model3d/storedModelDocument";
import { canonicalVisibleCdxml, exportDocumentToCdx } from "@chemdraft/cdx-compat";

import {
  applyFreeformSingleBondToolAtPoint, applyMoleculeBaseStylePatch, applyNativeAtomElementTarget,
  applyNativeMoleculePartDeleteTarget, applyToolbarColorToSelection, cleanUpNativeMolecules2d,
  conformerGraphSignature, copyAsMolfile, copyAsSmiles, createNativeSavePayload, createPhase4Document, createSelectionClipboardPayload,
  deleteClipboardSelection, duplicateSelectedDocumentObjects, exportPhase4Cdxml, exportPhase4Pdf, exportPhase4Svg,
  flipDocumentObjectsAroundPoint, groupSelectedDocumentObjects, moveDocumentObjects, normalizeCommittedDocument, openNativeDocument,
  parseSelectionClipboardPayload, pasteSelectionClipboardPayload, rotateDocumentObjectsAroundPoint,
  scaleDocumentObjectsAroundPoint, serializeSelectionClipboardPayload, ungroupSelectedDocumentObjects
} from "./documentWorkflow";
import { createDocumentSessionSource } from "./documentSession";
import { doubleBondStereoState as desktopDoubleBondStereoState } from "./interaction/doubleBondStereo";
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

describe("the moved signature code", () => {
  it("is the same function under its old names", () => {
    expect(conformerGraphSignature).toBe(chemCore.conformerGraphSignature);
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
    const cut = deleteClipboardSelection(document, payload, ["mol"]);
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

describe("never current on a molecule it was not made for", () => {
  it("joining two molecules outdates the host's model and drops the absorbed one's", () => {
    const other = plainMolecule("other", 300);
    const { document, model } = documentWithModel([other]);
    const withBoth = attachModel3d(document, "other", modelFor(other));
    const joined = applyFreeformSingleBondToolAtPoint(withBoth, "mol", "c1", { x: 400, y: 100 });
    const remaining = molecules(joined);
    expect(remaining).toHaveLength(1);
    expect(recordOf(remaining[0]!)).toEqual(model);
    expect(statusOf(remaining[0]!)).toBe("outdated");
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
});

describe("exports for other programs are byte for byte the same with and without the record", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("CDXML, CDX, MOL and SVG/PDF", async () => {
    const { plain, document } = documentWithModel();
    // CDXML always carries ChemDraft's own embedded copy and its hash; everything else is the same bytes.
    const ownCopy = (contents: string) => contents.replace(/<objecttag Name="org\.chemdraft\/native-(?:payload-hash|document)"[^>]*\/>/g, "");
    const cdxml = [exportPhase4Cdxml(document).contents, exportPhase4Cdxml(plain).contents];
    expect(cdxml[0]).not.toBe(cdxml[1]);
    expect(ownCopy(cdxml[0]!)).toBe(ownCopy(cdxml[1]!));
    expect(canonicalVisibleCdxml(cdxml[0]!)).toBe(canonicalVisibleCdxml(cdxml[1]!));
    expect(Buffer.from(exportDocumentToCdx(document).bytes).equals(Buffer.from(exportDocumentToCdx(plain).bytes))).toBe(true);
    expect(copyAsMolfile(document, "v2000")).toBe(copyAsMolfile(plain, "v2000"));
    expect(copyAsMolfile(document, "v3000")).toBe(copyAsMolfile(plain, "v3000"));
    expect((await exportStructureListSdf(document)).contents).toBe((await exportStructureListSdf(plain)).contents);
    const smiles = [await copyAsSmiles(document), await copyAsSmiles(plain)];
    expect(smiles[0]).toBeTruthy();
    expect(smiles[0]).toBe(smiles[1]);
    expect((await exportPhase4Svg(document)).contents).toBe((await exportPhase4Svg(plain)).contents);
    const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true });
    for (const key of ["window", "document", "Node", "Element", "SVGElement", "HTMLElement", "XMLSerializer", "DOMParser", "navigator"] as const) {
      vi.stubGlobal(key, key === "window" ? dom.window : dom.window[key]);
    }
    vi.stubGlobal("getComputedStyle", dom.window.getComputedStyle.bind(dom.window));
    Object.defineProperty(dom.window.SVGElement.prototype, "getBBox", { configurable: true, value: () => ({ x: 0, y: 0, width: 80, height: 16 }) });
    Object.defineProperty(dom.window.HTMLCanvasElement.prototype, "getContext", { configurable: true, value: () => null });
    const pdf = async (value: ChemDraftDocument) => Buffer.from((await exportPhase4Pdf(value, { compress: false })).bytes).toString("latin1")
      .replace(/\/CreationDate \([^)]*\)/g, "").replace(/\/ModDate \([^)]*\)/g, "").replace(/\/ID \[[^\]]*\]/g, "");
    expect(await pdf(document)).toBe(await pdf(plain));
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
