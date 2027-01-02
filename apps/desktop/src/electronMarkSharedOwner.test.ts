import { describe, expect, it, vi } from "vitest";
import { createEmptyDocument, type ChemDraftDocument, type DocumentPage, type ElectronMarkObject,
  type MoleculeObject } from "@chemdraft/chem-core";
import { changedElectronMarkAssignments, changedElectronMarkOwners } from "@chemdraft/document-workflow-core";
import { normalizeCommittedDocument } from "./documentWorkflow";
import { assertNormalizedWriteScope, verifyNormalizedWrite } from "./plugins/requestWrites/normalizedWrite";
import type { StructureInspectionContext } from "./plugins/requestWrites/structureIdentity";

// The plugin and assistant write-scope check reads the commit's owner of each electron mark.

function moleculeX(rotation: number, y = 200): MoleculeObject {
  return {
    id: "X", type: "molecule", x: 160, y, width: 80, height: 0, rotation, style: {},
    structureFormat: "smiles", structure: "CO",
    atoms: [
      { id: "c", element: "C", x: 160, y, formalCharge: 0 },
      { id: "o", element: "O", x: 240, y, formalCharge: 0 }
    ],
    bonds: [{ id: "co", fromAtomId: "c", toAtomId: "o", order: "single" }],
    superatoms: [], rGroups: []
  };
}

function ethaneE(): MoleculeObject {
  return {
    id: "E", type: "molecule", x: 600, y: 500, width: 22, height: 0, rotation: 0, style: {},
    structureFormat: "smiles", structure: "CC",
    atoms: [
      { id: "e1", element: "C", x: 600, y: 500, formalCharge: 0 },
      { id: "e2", element: "C", x: 622, y: 500, formalCharge: 0 }
    ],
    bonds: [{ id: "e12", fromAtomId: "e1", toAtomId: "e2", order: "single" }],
    superatoms: [], rGroups: []
  };
}

function chargeMark(id: string, charge: number, anchor: ElectronMarkObject["anchor"],
  center: { x: number; y: number }): ElectronMarkObject {
  return { id, type: "electron-mark", markKind: "charge", charge, anchor,
    x: center.x - 6, y: center.y - 6, width: 12, height: 12, rotation: 0, style: {} };
}

function documentWith(objects: DocumentPage["objects"]): ChemDraftDocument {
  const document = createEmptyDocument();
  const page = document.pages[0]!;
  return { ...document, pages: [{ ...page, objects }] };
}

const page = (document: ChemDraftDocument) => document.pages[0]!;
const object = <T extends DocumentPage["objects"][number]>(document: ChemDraftDocument, id: string) =>
  page(document).objects.find(candidate => candidate.id === id) as T;
const bondAnchor = { kind: "bond" as const, objectId: "X", bondId: "co" };
const toO = { objectId: "X", atomId: "o" };

// 1.2.7 sign rule: a legacy bond or loose mark has no owner, and a commit that still meets one records it unresolved
// and changes no charge. The four cases below once pinned owners given by distance or by a turned molecule's proof.
describe("write scope reads the commit owner of each electron mark", () => {
  const unresolvedAt = (id: string, charge: number, center: { x: number; y: number }) =>
    ({ ...chargeMark(id, charge, { kind: "point", point: center }, center), atomAssociation: "unresolved" as const });

  // Was: the bond mark got O by distance in the raw pass; now it gets no owner and is recorded unresolved.
  it("a: a turned molecule moved with a legacy bond mark: the mark is recorded unresolved and no owner or charge changes", () => {
    const before = documentWith([moleculeX(90), chargeMark("m2", -1, bondAnchor, { x: 240, y: 240 }), ethaneE()]);
    const patched = documentWith([moleculeX(90, 220), chargeMark("m2", -1, bondAnchor, { x: 240, y: 240 }), ethaneE()]);
    const normalized = normalizeCommittedDocument(patched, { before });
    expect(changedElectronMarkAssignments(page(before), page(normalized))).toEqual([]);
    expect(changedElectronMarkOwners(page(before), page(normalized))).toEqual([]);
    expect(object<ElectronMarkObject>(normalized, "m2")).toMatchObject({ atomAssociation: "unresolved", anchor: { kind: "point" } });
    expect(object<MoleculeObject>(normalized, "X").atoms.map(atom => atom.formalCharge)).toEqual([0, 0]);
    // A write never lands a change the commit made to a sign it authored: the recording is refused, not hidden.
    expect(() => assertNormalizedWriteScope(before, patched, normalized, new Set(["X", "m2"])))
      .toThrow('Desktop normalization would change the atom associated with electron mark "m2".');
  });

  // Was: normalization re-anchored the point mark to O; now it records it unresolved, still refused as a change to the mark.
  it("b: a loose point mark beside a moved molecule is recorded unresolved, and the write is refused for changing it", () => {
    const before = documentWith([moleculeX(0), chargeMark("q", 1, { kind: "point" }, { x: 240, y: 240 }), ethaneE()]);
    const patched = documentWith([moleculeX(0, 220), chargeMark("q", 1, { kind: "point" }, { x: 240, y: 240 }), ethaneE()]);
    const normalized = normalizeCommittedDocument(patched, { before });
    expect(changedElectronMarkAssignments(page(before), page(normalized))).toEqual([]);
    expect(changedElectronMarkOwners(page(before), page(normalized))).toEqual([]);
    expect(object<MoleculeObject>(normalized, "X").atoms.map(atom => atom.formalCharge)).toEqual([0, 0]);
    expect(() => assertNormalizedWriteScope(before, patched, normalized, new Set(["X"])))
      .toThrow('Desktop normalization would change the atom associated with electron mark "q".');
  });

  // Was: a bond mark moved into O's radius charged O; now it charges nothing and O keeps its charge.
  it("c: an older bond mark moved into O's radius charges no atom", () => {
    const before = documentWith([moleculeX(0), chargeMark("m3", -1, bondAnchor, { x: 240, y: 240 }), ethaneE()]);
    const patched = documentWith([moleculeX(0), chargeMark("m3", -1, bondAnchor, { x: 240, y: 220 }), ethaneE()]);
    const normalized = normalizeCommittedDocument(patched, { before });
    expect(changedElectronMarkOwners(page(before), page(normalized))).toEqual([]);
    const o = object<MoleculeObject>(normalized, "X").atoms.find(atom => atom.id === "o")!;
    expect(o.formalCharge).toBe(0);
    expect(o.markCharge).toBeUndefined();
    expect(object(normalized, "X")).toEqual(object(before, "X"));
  });

  // Was: the same for a legacy bond mark; an unresolved sign is the case that remains after opening.
  it("d: moving an unresolved sign beside a turned molecule the commit leaves identical needs no structure inspection", async () => {
    const before = documentWith([moleculeX(90), unresolvedAt("m2", -1, { x: 240, y: 240 }), ethaneE()]);
    const patched = documentWith([moleculeX(90), unresolvedAt("m2", -1, { x: 240, y: 220 }), ethaneE()]);
    const normalized = normalizeCommittedDocument(patched, { before });
    expect(changedElectronMarkAssignments(page(before), page(normalized))).toEqual([]);
    expect(object(normalized, "X")).toEqual(object(before, "X"));

    const inspectStructure = vi.fn(async () => { throw new Error("no inspection expected"); });
    const context = { chemistry: { inspectStructure } } as StructureInspectionContext;
    const written = await verifyNormalizedWrite(context, before, patched, new Set(["m2"]));
    expect(inspectStructure).not.toHaveBeenCalled();
    expect(object(written, "X")).toEqual(object(before, "X"));

    expect(assertNormalizedWriteScope(before, patched, normalized, new Set(["m2"]))).toEqual(new Set());
  });
});
