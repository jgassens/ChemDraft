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

// F8 of the 1.2.7 review: chemistry that relies on the new sign semantics can be saved with no new field at all. The 1.2.6
// reader rebuilds every atom's share from its signs on the next edit (NH3+ neutral, two + on a +1 atom +2), so such a
// drawing asks for the 1.2.7 reader, and a 1.2.6 one warns instead.
describe("a drawing whose charges rest on the 1.2.7 sign rule asks for the 1.2.7 reader", () => {
  const reader126 = "1.2.6";
  const atomWith = (fields: Record<string, unknown>) => ({
    id: "m", type: "molecule", x: 100, y: 100, width: 0, height: 0, rotation: 0, style: {},
    structureFormat: "unknown", structure: "", atoms: [{ id: "n", element: "N", x: 100, y: 100, formalCharge: 0, ...fields }],
    bonds: [], superatoms: [], rGroups: []
  });
  const sign = (id: string, extra: Record<string, unknown> = {}) => ({
    id, type: "electron-mark", markKind: "charge", charge: 1, x: 96, y: 80, width: 8, height: 8, rotation: 0, style: {},
    anchor: { kind: "atom", objectId: "m", atomId: "n" }, atomAssociation: "explicit", ...extra
  });
  const minimumOf = (objects: unknown[]) => minimumAppVersionForDocument(documentWith(objects));

  it.each([
    ["NH3+ with formalCharge and markCharge 1 and no separate sign", [atomWith({ element: "NH3+", formalCharge: 1, markCharge: 1 })]],
    ["an N that saves +1 and shows two explicit + (the excess)", [atomWith({ formalCharge: 1, markCharge: 1 }), sign("a"), sign("b")]],
    ["a neutral N with one explicit + (it saves none)", [atomWith({}), sign("a")]],
    ["an atom that saves an unpaired electron and shows none", [atomWith({ markRadicals: 1 })]],
    ["an atom that shows two dots for one saved electron", [atomWith({ markRadicals: 1 }),
      sign("a", { markKind: "radical-dot", charge: undefined }), sign("b", { markKind: "radical-dot", charge: undefined })]],
    // D1: a + and a - on one atom are two signs, not a net charge of zero.
    ["a neutral atom (markCharge 0) with an explicit + and an explicit - on it", [atomWith({ markCharge: 0 }), sign("a"), sign("b", { charge: -1 })]],
    ["an N that saves +1 and shows two explicit + and one explicit - (net +1)",
      [atomWith({ formalCharge: 1, markCharge: 1 }), sign("a"), sign("b"), sign("c", { charge: -1 })]]
  ])("%s", (_name, objects) => {
    expect(compareNativeVersions(minimumOf(objects), reader126)).toBeGreaterThan(0);
    expect(minimumOf(objects)).toBe(NativeDocumentReaderVersion);
    const saved = JSON.parse(serializeDocument(documentWith(objects)));
    expect(saved.minAppVersion).toBe(NativeDocumentReaderVersion);
  });

  it.each([
    ["a +1 N shown by its one explicit +", [atomWith({ formalCharge: 1, markCharge: 1 }), sign("a")]],
    ["a neutral atom with no sign and no share", [atomWith({})]],
    ["an atom whose electron is shown by its dot", [atomWith({ markRadicals: 1 }), sign("a", { markKind: "radical-dot", charge: undefined })]],
    ["a free explicit sign (it counts toward no atom)", [atomWith({}), sign("a", { anchor: { kind: "point", point: { x: 90, y: 90 } } })]]
  ])("%s keeps the baseline minimum", (_name, objects) => {
    expect(compareNativeVersions(minimumOf(objects), reader126)).toBeLessThanOrEqual(0);
  });
});


describe("G6: legacy lone-pair anchors require the 1.2.7 ownership rule", () => {
  const pair = {
    id: "pair", type: "electron-mark", markKind: "lone-pair",
    x: 96, y: 80, width: 8, height: 8, rotation: 0, style: {},
    anchor: { kind: "atom", objectId: "m", atomId: "n" }
  };
  it("raises the minimum reader even when no charge or radical share differs", () => {
    const document = documentWith([molecule(undefined), pair]);
    expect(minimumAppVersionForDocument(document)).toBe(NativeDocumentReaderVersion);
    const saved = JSON.parse(serializeDocument(document));
    expect(saved.minAppVersion).toBe(NativeDocumentReaderVersion);
    expect(saved.ignorableFields ?? []).toEqual([]);
  });
});
