import { describe, expect, it } from "vitest";
import { applyPatch, createEmptyDocument, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { assertPreviewReferences, assertRequestReferences } from "./requestReferences";

/** A molecule whose group lists the living atom "a", a dead one, and the marker an edit leaves for an atom lost. */
const molecule = (members: string[]): MoleculeObject => ({
  id: "m", type: "molecule", x: 0, y: 0, width: 100, height: 100, rotation: 0, style: {}, structure: "", structureFormat: "unknown",
  atoms: [{ id: "a", element: "C", x: 10, y: 10, formalCharge: 0 }, { id: "b", element: "O", x: 30, y: 10, formalCharge: 0 }],
  bonds: [{ id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" }],
  superatoms: [{ label: "OMe", atomIds: members, attachmentPoints: [], warnings: [] }], rGroups: [],
  compatibility: { warnings: [], unknown: {} }
});
const documentWith = (object: MoleculeObject): ChemDraftDocument => {
  const empty = createEmptyDocument();
  return applyPatch(empty, { op: "addObject", pageId: empty.pages[0]!.id, object });
};

describe("a group's member that is no living atom is stale, and does not stop a plugin's write", () => {
  it.each([["a dead atom", ["a", "ghost"]], ["the marker of an atom lost before", ["a", "gone"]], ["both", ["a", "ghost", "gone", "gone_"]]])(
    "%s in a group of the molecule the request writes to", (_name, members) => {
      const before = documentWith(molecule(members));
      const after = applyPatch(before, { op: "updateObject", objectId: "m", changes: { x: 5 } });
      expect(() => assertRequestReferences(before, after, new Set(["m"]), [], () => undefined)).not.toThrow();
      expect(() => assertPreviewReferences(before.pages[0]!.objects, after.pages[0]!.objects, new Set(["m"]))).not.toThrow();
    });

  it("a request that inserts the molecule with such a group is not refused either", () => {
    const empty = createEmptyDocument();
    const after = documentWith(molecule(["a", "ghost"]));
    expect(() => assertRequestReferences(empty, after, new Set(), ["m"], () => undefined)).not.toThrow();
  });

  it("a bond to an atom the molecule does not have is still refused", () => {
    const before = documentWith(molecule(["a"]));
    const broken: MoleculeObject = { ...molecule(["a"]), bonds: [{ id: "ab", fromAtomId: "a", toAtomId: "nowhere", order: "single" }] };
    const after = { ...before, pages: [{ ...before.pages[0]!, objects: [broken] }] } as ChemDraftDocument;
    expect(() => assertRequestReferences(before, after, new Set(["m"]), [], () => undefined)).toThrow(/Invalid native reference "ab"/);
  });
});
