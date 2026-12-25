// Element case folding on the desktop's relabel paths: the inline label editor and hotkeys
// (applyNativeAtomElementTarget) and reopening a saved file. Text converts to an atom only when an
// element symbol has exact capitalization. "NH" used to become nihonium and "CO" cobalt; the
// folding rule itself is tested in layout-engine.

import { describe, expect, it } from "vitest";
import { applyPatches, applyPatchWithHistory, createDocumentHistory, undo, type ChemDraftDocument, type MoleculeObject, type TextObject } from "@chemdraft/chem-core";
import { planMoleculeAtomLabels } from "@chemdraft/layout-engine";

import { atomLabelEditOpeningText } from "./documentWindow/atomLabelEditSession";
import {
  applyNativeAtomElementTarget,
  commitNativeAtomLabelTarget,
  convertNativeTextObjectToAtom,
  createNativeSavePayload,
  createPhase4Document,
  getSelectedMolecule,
  insertNativeSingleBondMolecule,
  insertNativeTextObject,
  insertNativeTemplateMolecule,
  openNativeDocument
} from "./documentWorkflow";

function selectedMolecule(document: ChemDraftDocument): MoleculeObject {
  const molecule = getSelectedMolecule(document);
  if (!molecule) throw new Error("Expected a selected molecule.");
  return molecule;
}

function relabel(document: ChemDraftDocument, atomId: string, label: string, options: { literal?: boolean } = {}): ChemDraftDocument {
  const molecule = selectedMolecule(document);
  return applyNativeAtomElementTarget(document, { objectId: molecule.id, kind: "atom", atomId, distanceToPointer: 0 }, label, options);
}

describe("relabel paths", () => {
  it("stores a typed NH on a ring nitrogen as NH, never nihonium", () => {
    const ring = insertNativeTemplateMolecule(createPhase4Document("NH Ring"), { x: 300, y: 300 }, "cyclopentane");
    const ringAtomId = selectedMolecule(ring).atoms[0]!.id;
    const molecule = selectedMolecule(relabel(ring, ringAtomId, "NH", { literal: true }));
    expect(molecule.atoms[0]!.element).toBe("NH");
    // Pyrrolidine: four CH2 and an N–H.
    expect(molecule.chemistry?.formula).toBe("C4H9N");
    // Lower case is ambiguous (nihonium or N–H), so it is not folded to an element at all: it stays
    // the text typed and counts nothing, rather than silently becoming either one.
    const lower = selectedMolecule(relabel(ring, ringAtomId, "nh", { literal: true }));
    expect(lower.atoms[0]!.element).toBe("nh");
    expect(lower.chemistry?.formula).toBe("C4H8");
  });

  it("stores CO and CN as typed, not cobalt and copernicium, while Co and cl still fold", () => {
    const ethane = insertNativeSingleBondMolecule(createPhase4Document("Two Letters"), { x: 300, y: 300 });
    expect(selectedMolecule(relabel(ethane, "atom_002", "CO", { literal: true })).atoms[1]!.element).toBe("CO");
    expect(selectedMolecule(relabel(ethane, "atom_002", "CN", { literal: true })).atoms[1]!.element).toBe("CN");
    expect(selectedMolecule(relabel(ethane, "atom_002", "Co")).atoms[1]!.element).toBe("Co");
    expect(selectedMolecule(relabel(ethane, "atom_002", "cl")).atoms[1]!.element).toBe("Cl");
  });

  it("returns to the earlier chemistry when NH is relabelled back to N", () => {
    const ring = insertNativeTemplateMolecule(createPhase4Document("NH Back"), { x: 300, y: 300 }, "cyclopentane");
    const ringAtomId = selectedMolecule(ring).atoms[0]!.id;
    const nitrogen = relabel(ring, ringAtomId, "N");
    const typed = relabel(nitrogen, ringAtomId, "NH", { literal: true });
    const back = selectedMolecule(relabel(typed, ringAtomId, "N"));
    expect(back.chemistry).toEqual(selectedMolecule(nitrogen).chemistry);
  });
});

describe("a typed NH in a ring, drawn as the ring N's own NH", () => {
  it("is stored as typed, literal, with the formula and SMILES of before, wherever its H is drawn, and undo restores the carbon", () => {
    const ring = insertNativeTemplateMolecule(createPhase4Document("Typed NH"), { x: 300, y: 300 }, "cyclopentane");
    const moved: boolean[] = [];
    for (const { id } of selectedMolecule(ring).atoms) {
      const keyed = selectedMolecule(relabel(ring, id, "N"));
      const planIn = (molecule: MoleculeObject) => planMoleculeAtomLabels(molecule).find(({ atom }) => atom.id === id)!;
      for (const text of ["NH", "HN"]) {
        const typed = selectedMolecule(relabel(ring, id, text, { literal: true }));
        const atom = typed.atoms.find((candidate) => candidate.id === id)!;
        expect(atom).toMatchObject({ element: text, labelLiteral: true, formalCharge: 0 });
        expect(typed.chemistry?.formula).toBe("C4H9N");
        // The same structure, with the hydrogen the label states written out as it always was.
        expect(typed.structure).toBe(keyed.structure.replace("N", "[NH]"));
        const [plan, own] = [planIn(typed), planIn(keyed)];
        expect([plan.label, plan.labelAnchor, plan.layout]).toEqual([own.label, own.labelAnchor, own.layout]);
        moved.push(plan.labelAnchor !== undefined);
        // The editor opens on what was typed, not on what is drawn.
        expect(atomLabelEditOpeningText(typed, atom)).toBe(text);
        const history = applyPatchWithHistory(createDocumentHistory(ring), { op: "updateObject", objectId: typed.id, changes: typed });
        expect(selectedMolecule(history.present).atoms.find((candidate) => candidate.id === id)).toEqual(atom);
        expect(undo(history).present.pages).toEqual(ring.pages);
      }
    }
    // At one of the five vertices at least the centered label was clear, and at others its H moved.
    expect(new Set(moved)).toEqual(new Set([true, false]));
  });

  it("reads a retyped label against the stored text, not the drawn order", () => {
    // An "HN" a file states one hydrogen for, drawn "NH": typed again as stored it is no edit, typed "NH" it is that label.
    const ring = insertNativeTemplateMolecule(createPhase4Document("Stated HN"), { x: 300, y: 300 }, "cyclopentane");
    const typed = selectedMolecule(relabel(ring, selectedMolecule(ring).atoms[0]!.id, "HN", { literal: true }));
    const atomId = typed.atoms[0]!.id;
    const stated = applyPatches(ring, [{ op: "updateObject", objectId: typed.id, changes: typed }]);
    const document: ChemDraftDocument = { ...stated, pages: stated.pages.map((page) => ({ ...page, objects: page.objects.map((object) =>
      object.id === typed.id ? { ...typed, atoms: typed.atoms.map((atom) => atom.id === atomId ? { ...atom, hydrogenCount: 1 } : atom) } : object) })) };
    expect(planMoleculeAtomLabels(selectedMolecule(document)).find(({ atom }) => atom.id === atomId)!.label).toBe("NH");
    const commit = (label: string) => commitNativeAtomLabelTarget(document, { objectId: typed.id, kind: "atom", atomId, distanceToPointer: 0 }, label, { literal: true });
    expect(commit("HN").document).toBe(document);
    expect(selectedMolecule(commit("NH").document).atoms[0]).toMatchObject({ element: "NH", labelLiteral: true });
  });
});

describe("text converted to an atom", () => {
  function textConverted(text: string): ChemDraftDocument {
    const withText = insertNativeTextObject(createPhase4Document("Text Atom"), { x: 200, y: 200 }, text);
    const textObject = withText.pages[0]!.objects.find((object): object is TextObject => object.type === "text")!;
    return convertNativeTextObjectToAtom(withText, textObject.id);
  }

  it("leaves NH and CO as text instead of making nihonium and cobalt atoms", () => {
    for (const text of ["NH", "CO", "CN"]) {
      const objects = textConverted(text).pages[0]!.objects;
      expect(objects.some((object) => object.type === "molecule"), text).toBe(false);
      expect(objects.some((object) => object.type === "text"), text).toBe(true);
    }
  });

  it("leaves lowercase element symbols as text", () => {
    for (const text of ["cl", "n"]) {
      const objects = textConverted(text).pages[0]!.objects;
      expect(objects.some((object) => object.type === "molecule"), text).toBe(false);
      expect(objects.some((object) => object.type === "text"), text).toBe(true);
    }
  });

  it("converts element symbols with exact capitalization", () => {
    for (const [text, element] of [["Cl", "Cl"], ["Co", "Co"], ["N", "N"], ["Fe", "Fe"]] as const) {
      const molecule = textConverted(text).pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule");
      expect(molecule?.atoms[0]?.element, text).toBe(element);
    }
  });
});

describe("files saved before the fix", () => {
  it("reopen with the elements they stored: a saved Nh stays Nh and Co stays Co", () => {
    const ethane = insertNativeSingleBondMolecule(createPhase4Document("Old File"), { x: 300, y: 300 });
    const molecule = selectedMolecule(ethane);
    // What the old blind folding wrote for a typed "NH" and "CO".
    const old: ChemDraftDocument = {
      ...ethane,
      pages: ethane.pages.map((page) => ({
        ...page,
        objects: page.objects.map((object) => object.id === molecule.id
          ? { ...molecule, atoms: [{ ...molecule.atoms[0]!, element: "Nh" }, { ...molecule.atoms[1]!, element: "Co" }] }
          : object)
      }))
    };
    const reopened = openNativeDocument(createNativeSavePayload(old).contents).document!;
    const atoms = reopened.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!.atoms;
    expect(atoms.map((atom) => atom.element)).toEqual(["Nh", "Co"]);
  });
});
