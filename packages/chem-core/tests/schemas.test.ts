import { describe, expect, it } from "vitest";
import { createEmptyDocument, parseDocument, readSerializedDocument, serializeDocument } from "../src/document";
import { ElectronMarkObjectSchema, MoleculeAtomSchema, type DocumentObject } from "../src/schemas";

// Opening records now store true-only flags instead of numeric uncovered amounts.
const frame = { x: 96, y: 86, width: 8, height: 8, rotation: 0, style: {} };

function openingDocument() {
  const molecule = {
    id: "m", type: "molecule", x: 100, y: 100, width: 0, height: 0, rotation: 0, style: {},
    structureFormat: "unknown", structure: "", atoms: [{
      id: "n", element: "N", x: 100, y: 100, formalCharge: 1, markCharge: 1,
      markShareUncovered: { charge: true, radicals: true }
    }], bonds: [], superatoms: [], rGroups: []
  };
  const mark = {
    id: "sign", type: "electron-mark", markKind: "charge", charge: 1, ...frame,
    anchor: { kind: "point", point: { x: 100, y: 90 } }, atomAssociation: "unresolved"
  };
  const empty = createEmptyDocument({ pageId: "p", now: "2026-12-30T00:00:00.000Z" });
  return parseDocument({ ...empty, pages: [{ ...empty.pages[0]!, objects: [molecule, mark] }] });
}

describe("opening electron-mark records", () => {
  it("accepts explicit and unresolved associations and rejects other values", () => {
    const base = {
      id: "sign", type: "electron-mark", markKind: "charge", charge: 1, ...frame,
      anchor: { kind: "point", point: { x: 100, y: 90 } }
    };
    expect(ElectronMarkObjectSchema.parse({ ...base, atomAssociation: "explicit" }).atomAssociation).toBe("explicit");
    expect(ElectronMarkObjectSchema.parse({ ...base, atomAssociation: "unresolved" }).atomAssociation).toBe("unresolved");
    expect(ElectronMarkObjectSchema.safeParse({ ...base, atomAssociation: "nearest" }).success).toBe(false);
  });

  it("keeps anchor validation independent of the association enum; opening apply writes the point anchor", () => {
    const parsed = ElectronMarkObjectSchema.parse({
      id: "sign", type: "electron-mark", markKind: "charge", charge: 1, ...frame,
      anchor: { kind: "atom", objectId: "m", atomId: "n" }, atomAssociation: "unresolved"
    });
    expect(parsed.anchor).toEqual({ kind: "atom", objectId: "m", atomId: "n" });
  });

  it("accepts true charge and radical flags only, in a strict object", () => {
    const atom = { id: "n", element: "N", x: 100, y: 100, formalCharge: 1 };
    expect(MoleculeAtomSchema.parse({ ...atom, markShareUncovered: {} }).markShareUncovered).toEqual({});
    expect(MoleculeAtomSchema.parse({ ...atom, markShareUncovered: { charge: true, radicals: true } }).markShareUncovered)
      .toEqual({ charge: true, radicals: true });
    for (const markShareUncovered of [
      null, [], { charge: 1 }, { charge: 0 }, { charge: false }, { charge: "true" },
      { radicals: 1 }, { radicals: 0 }, { radicals: false }, { extra: true }
    ]) {
      expect(MoleculeAtomSchema.safeParse({ ...atom, markShareUncovered }).success).toBe(false);
    }
  });

  it("serializes and parses both opening records exactly, and retains the explicit association behavior", () => {
    const document = openingDocument();
    const contents = serializeDocument(document);
    const saved = JSON.parse(contents);
    expect(saved).toMatchObject({ formatVersion: "1.2.0", minAppVersion: "1.2.7" });
    expect(saved).not.toHaveProperty("ignorableFields");
    const read = readSerializedDocument(contents);
    expect(read.warnings).toEqual([]);
    expect(read.document).toEqual(saved);
    expect(serializeDocument(read.document)).toBe(contents);

    const objects = document.pages[0]!.objects as DocumentObject[];
    const explicit = {
      ...objects[1]!, atomAssociation: "explicit" as const,
      anchor: { kind: "atom" as const, objectId: "m", atomId: "n" }
    };
    const withExplicit = { ...document, pages: [{ ...document.pages[0]!, objects: [objects[0]!, explicit] }] };
    expect(readSerializedDocument(serializeDocument(withExplicit)).document.pages[0]!.objects[1]).toEqual(explicit);
  });
});
