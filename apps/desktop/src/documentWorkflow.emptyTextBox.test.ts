// The document functions behind an empty text box removing itself (emptyTextBox.dom.test.tsx):
// - removeDocumentObjectKeepingGroup: the removal of one object by id that leaves the rest of its group standing;
// - withPendingTextBox: the document as the canvas shows it with a new box nothing is typed in, which is not in it;
// - nativeTextObjectHasReactionAttachment: a reaction's conditions text, which is never removed for being empty.
import { describe, expect, it } from "vitest";
import {
  applyPatches, type ChemDraftDocument, type DocumentObject, type GroupObject, type TextObject
} from "@chemdraft/chem-core";
import { phase4Timestamp } from "@chemdraft/document-workflow-core";
import {
  createPhase4Document, deleteSelectedDocumentObjects, getSelectedTextObject, groupSelectedDocumentObjects,
  insertNativeTextObject, isNewNativeTextBox, nativeTextObjectHasReactionAttachment, removeDocumentObjectKeepingGroup,
  selectDocumentObjects, withPendingTextBox
} from "./documentWorkflow";

function ids(document: ChemDraftDocument) {
  return document.pages[0].objects.map(object => object.id);
}

function texts(document: ChemDraftDocument, ...words: string[]): string[] {
  return words.map(word => {
    const box = document.pages[0].objects.find(object => object.type === "text" && object.text === word);
    if (!box) throw new Error(`No box ${word}`);
    return box.id;
  });
}

function groups(document: ChemDraftDocument): GroupObject[] {
  return document.pages[0].objects.filter((object): object is GroupObject => object.type === "group");
}

function grouped(document: ChemDraftDocument, memberIds: string[]): ChemDraftDocument {
  return groupSelectedDocumentObjects(selectDocumentObjects(document, document.pages[0].id, memberIds));
}

function boxes(...words: string[]): ChemDraftDocument {
  let document = createPhase4Document("Group repair");
  words.forEach((word, index) => { document = insertNativeTextObject(document, { x: 100, y: 100 + index * 80 }, word); });
  return document;
}

describe("removeDocumentObjectKeepingGroup", () => {
  it("removes a grouped box without its group: deleteSelectedDocumentObjects would take them all", () => {
    let document = boxes("Note", "Other");
    const [note, other] = texts(document, "Note", "Other");
    document = grouped(document, [note!, other!]);
    expect(ids(deleteSelectedDocumentObjects(selectDocumentObjects(document, document.pages[0].id, [note!])))).toEqual([]);

    const otherBox = document.pages[0].objects.find(object => object.id === other);
    const result = removeDocumentObjectKeepingGroup(document, note!);
    // The last member stays where it was, and the group of one is dissolved.
    expect(ids(result)).toEqual([other]);
    expect(result.pages[0].objects[0]).toEqual(otherBox);
    expect(result.selection.objectIds).not.toContain(note);
  });

  it("keeps a group that still has two members, minus the removed one", () => {
    let document = boxes("A", "B", "C");
    const [a, b, c] = texts(document, "A", "B", "C");
    document = grouped(document, [a!, b!, c!]);
    const group = groups(document)[0]!;
    const result = removeDocumentObjectKeepingGroup(document, b!);
    expect(groups(result).map(entry => [entry.id, entry.childObjectIds])).toEqual([[group.id, [a, c]]]);
    expect(ids(result).sort()).toEqual([a, c, group.id].sort());
  });

  it("nested: a group left with one member is dissolved and its last member takes its place in the outer group", () => {
    let document = boxes("A", "B", "C");
    const [a, b, c] = texts(document, "A", "B", "C");
    document = grouped(document, [a!, b!]);
    const inner = groups(document)[0]!;
    // Grouping flattens, so the outer group is written as the patch engine takes it.
    const outer: GroupObject = { ...inner, id: "group_outer", childObjectIds: [inner.id, c!] };
    document = applyPatches(document, [{ op: "addObject", pageId: document.pages[0].id, object: outer }], { now: phase4Timestamp });

    const result = removeDocumentObjectKeepingGroup(document, a!);
    expect(groups(result).map(entry => [entry.id, entry.childObjectIds])).toEqual([[outer.id, [b, c]]]);
    expect(ids(result).sort()).toEqual([b, c, outer.id].sort());
  });

  it("an object that is in no group is removed alone, and a missing id changes nothing", () => {
    const document = boxes("A", "B");
    const [a, b] = texts(document, "A", "B");
    expect(ids(removeDocumentObjectKeepingGroup(document, a!))).toEqual([b]);
    expect(removeDocumentObjectKeepingGroup(document, "missing")).toBe(document);
  });
});

describe("withPendingTextBox", () => {
  /** A new box as the Text tool places it, taken out of the document it was placed in. */
  function newBox(document: ChemDraftDocument): TextObject {
    return getSelectedTextObject(insertNativeTextObject(document, { x: 300, y: 300 }, "Text"))!;
  }

  it("shows the box on the first page, selected, and leaves the document it was given as it was", () => {
    const document = selectDocumentObjects(boxes("Note"), boxes("Note").pages[0].id, []);
    const frozen = structuredClone(document);
    const box = newBox(document);
    const shown = withPendingTextBox(document, box);
    expect(shown.pages[0].objects.map(object => object.id)).toEqual([...ids(document), box.id]);
    expect(shown.pages[0].objects.at(-1)).toEqual(box);
    expect(shown.selection).toEqual({ pageId: document.pages[0].id, objectIds: [box.id] });
    expect(document).toEqual(frozen);
  });

  it("keeps the box new (H3), as a box the Text tool inserts is", () => {
    const document = createPhase4Document("New box");
    const box = newBox(document);
    expect(isNewNativeTextBox(box)).toBe(true);
    const shown = withPendingTextBox(document, box).pages[0].objects.find(object => object.id === box.id) as TextObject;
    expect(isNewNativeTextBox(shown)).toBe(true);
    const pasted: TextObject = { ...box };
    expect(isNewNativeTextBox(pasted)).toBe(false);
  });

  it("is the document itself when an object of the box's id is already in it", () => {
    const document = createPhase4Document("Taken id");
    const box = newBox(document);
    const taken = insertNativeTextObject(document, { x: 100, y: 100 }, "Plugin");
    expect(getSelectedTextObject(taken)!.id).toBe(box.id);
    expect(withPendingTextBox(taken, box)).toBe(taken);
  });
});

describe("nativeTextObjectHasReactionAttachment", () => {
  function reaction(id: string, conditions: string[]): DocumentObject {
    return { id, type: "reaction", x: 0, y: 0, width: 10, height: 10, rotation: 0, style: {}, components: [],
      conditionsTextObjectIds: conditions, mappingState: "unknown" };
  }

  it("is true for a text a reaction names as its conditions only (CDXML), on the first page or any other", () => {
    let document = boxes("Conditions", "Free");
    const [conditions, free] = texts(document, "Conditions", "Free");
    const first = document.pages[0];
    document = applyPatches(document, [{ op: "addObject", pageId: first.id, object: reaction("rxn_1", [conditions!]) }],
      { now: phase4Timestamp });
    const conditionsBox = document.pages[0].objects.find(object => object.id === conditions) as TextObject;
    const freeBox = document.pages[0].objects.find(object => object.id === free) as TextObject;
    expect(conditionsBox.arrowAttachment).toBeUndefined();
    expect(nativeTextObjectHasReactionAttachment(document, conditionsBox)).toBe(true);
    expect(nativeTextObjectHasReactionAttachment(document, freeBox)).toBe(false);

    // The same pair on a second page only: the text's own page is read.
    const second = { ...first, id: "page_002", objects: [conditionsBox, reaction("rxn_2", [conditionsBox.id])] };
    const twoPages: ChemDraftDocument = { ...document, pages: [{ ...first, objects: [] }, second] };
    expect(nativeTextObjectHasReactionAttachment(twoPages, conditionsBox)).toBe(true);
  });
});
