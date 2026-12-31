import { describe, expect, it } from "vitest";
import { ChemDraftDocumentSchema as Released111DocumentSchema } from "../src/__fixtures__/v1.1.1/schemas";
import { createEmptyDocument, parseDocument, readDocument, serializeDocument } from "../src/document";
import {
  minimumAppVersionForDocument,
  NativeDocumentFeatureVersions,
  NativeDocumentReaderVersion,
  nativeSchemaInventory
} from "../src/documentFeatures";
import { compareNativeVersions } from "../src/nativeCompatibilityState";
import { ChemDraftDocumentSchema } from "../src/schemas";

// The old numeric share fixtures became true-only flags, whose literal values need feature entries too.
const association = 'value:pages.*.objects.*[type=electron-mark].atomAssociation="unresolved"';
const share = "field:pages.*.objects.*[type=molecule].atoms.*.markShareUncovered";
const shareValue = share.replace(/^field:/, "value:");

function documentWith(objects: unknown[]) {
  const empty = createEmptyDocument({ pageId: "p", now: "2026-12-30T00:00:00.000Z" });
  return parseDocument({ ...empty, pages: [{ ...empty.pages[0]!, objects }] });
}

const molecule = (markShareUncovered: unknown) => ({
  id: "m", type: "molecule", x: 100, y: 100, width: 0, height: 0, rotation: 0, style: {},
  structureFormat: "unknown", structure: "", atoms: [{
    id: "n", element: "N", x: 100, y: 100, formalCharge: 1, markShareUncovered
  }], bonds: [], superatoms: [], rGroups: []
});
const mark = {
  id: "sign", type: "electron-mark", markKind: "charge", charge: 1,
  x: 96, y: 86, width: 8, height: 8, rotation: 0, style: {},
  anchor: { kind: "point", point: { x: 100, y: 90 } }, atomAssociation: "unresolved"
};

describe("1.2.7 opening electron-mark features", () => {
  it("registers unresolved ownership and every uncovered-share field as non-ignorable chemistry records", () => {
    for (const token of [
      association, share, `${share}.charge`, `${shareValue}.charge=true`, `${share}.radicals`, `${shareValue}.radicals=true`
    ]) {
      expect(NativeDocumentFeatureVersions[token], token).toEqual({ introducedIn: "1.2.7", kind: "feature", ignorable: false });
    }
  });

  it.each([
    ["unresolved", [mark]],
    ["uncovered charge", [molecule({ charge: true })]],
    ["uncovered radicals", [molecule({ radicals: true })]],
    ["an empty share record", [molecule({})]]
  ])("raises the minimum reader to 1.2.7 for %s", (_name, objects) => {
    const document = documentWith(objects);
    expect(minimumAppVersionForDocument(document)).toBe("1.2.7");
    const saved = JSON.parse(serializeDocument(document));
    expect(saved).toMatchObject({ formatVersion: "1.2.0", minAppVersion: "1.2.7" });
    expect(saved).not.toHaveProperty("ignorableFields");
    expect(readDocument(saved).document).toEqual(saved);
    expect(Released111DocumentSchema.safeParse(saved).success).toBe(false);
  });

  it.each([
    ["unresolved", [mark], [{ ...mark, atomAssociation: undefined }]],
    ["markShareUncovered", [molecule({ charge: true })], [molecule(undefined)]]
  ])("proves the previous reader refuses %s, with a readable control", (_name, objects, controlObjects) => {
    const control = JSON.parse(serializeDocument(documentWith(controlObjects)));
    expect(Released111DocumentSchema.safeParse(control).success).toBe(true);
    const saved = JSON.parse(serializeDocument(documentWith(objects)));
    expect(Released111DocumentSchema.safeParse(saved).success).toBe(false);
  });

  it("a 1.2.6-shaped reader (reader version 1.2.6) sees every new value as newer than it and not ignorable", () => {
    const reader126 = "1.2.6";
    expect(NativeDocumentReaderVersion).toBe("1.2.7");
    expect(compareNativeVersions(NativeDocumentReaderVersion, reader126)).toBeGreaterThan(0);
    for (const objects of [[mark], [molecule({ charge: true })], [molecule({ radicals: true })]]) {
      const saved = JSON.parse(serializeDocument(documentWith(objects)));
      // The file asks for a newer reader than 1.2.6 and declares nothing it may drop.
      expect(compareNativeVersions(saved.minAppVersion, reader126)).toBeGreaterThan(0);
      expect(saved.ignorableFields ?? []).toEqual([]);
      for (const [token, feature] of Object.entries(NativeDocumentFeatureVersions)) {
        if (feature.introducedIn !== "1.2.7" || !/atomAssociation="unresolved"|markShareUncovered/.test(token)) continue;
        expect(compareNativeVersions(feature.introducedIn, reader126), token).toBeGreaterThan(0);
        expect(feature.ignorable, token).toBe(false);
      }
    }
  });

  it("keeps the feature inventory exact against the released schema", () => {
    const released = nativeSchemaInventory(Released111DocumentSchema);
    const additions = [...nativeSchemaInventory(ChemDraftDocumentSchema)].filter(token => !released.has(token)).sort();
    expect(additions).toEqual(Object.entries(NativeDocumentFeatureVersions)
      .filter(([, feature]) => feature.schemaTracked !== false).map(([token]) => token).sort());
  });

  it.each([
    "pages.*.objects.*[type=electron-mark].atomAssociation",
    "pages.*.objects.*[type=molecule].atoms.*.markShareUncovered",
    "pages.*.objects.*[type=molecule].atoms.*.markShareUncovered.charge",
    "pages.*.objects.*[type=molecule].atoms.*.markShareUncovered.radicals"
  ])("refuses to declare the opening record ignorable: %s", pattern => {
    expect(() => readDocument({ ...createEmptyDocument(), formatVersion: "1.3.0", ignorableFields: [pattern] }))
      .toThrow(/known field .* cannot be declared ignorable/);
  });
});
