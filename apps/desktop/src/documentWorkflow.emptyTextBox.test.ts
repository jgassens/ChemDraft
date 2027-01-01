// removeDocumentObjectKeepingGroup: the removal of one object by id that leaves the rest of its group standing.
import { describe, expect, it } from "vitest";
import { applyPatches, type ChemDraftDocument, type GroupObject } from "@chemdraft/chem-core";
import { phase4Timestamp } from "@chemdraft/document-workflow-core";
import {
  createPhase4Document, deleteSelectedDocumentObjects, groupSelectedDocumentObjects, insertNativeTextObject,
  removeDocumentObjectKeepingGroup, selectDocumentObjects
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
