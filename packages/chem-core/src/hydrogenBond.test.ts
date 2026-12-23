import { describe, expect, it } from "vitest";
import { chemicalBonds, chemicalMolecule, isDativeBond, isHydrogenBond } from "./bondGraph";
import { bondToFileForm, documentToFileForm, objectToFileForm } from "./bondFileForm";
import {
  dashedSecondLineWriterWarning, dashedSingleWriterWarning, isDashedSingleBond, isDisplayOnlyBondStyleWriterWarning,
  keepDashedSecondLineStyles, keepDisplayOnlyBondStyles, warningsBesideDashedSecondLine
} from "./dashedSecondLineBond";
import { createEmptyDocument, parseDocument, readDocument, readSerializedDocument, serializeDocument, validateDocument } from "./document";
import { minimumAppVersionForDocument, NativeDocumentFeatureVersions } from "./documentFeatures";
import { molfileWritableBonds, moleculeToMolfileV2000, moleculeToMolfileV3000 } from "./molfile";
import { applyPatch } from "./patches";
import { isRepeatUnitBoundaryBond, resolveRepeatUnitAtomMembership } from "./repeatUnitMembership";
import { MoleculeBondSchema, type BracketObject, type ChemDraftDocument, type MoleculeBond, type MoleculeObject } from "./schemas";

const molecule = (bonds: unknown[], atoms?: unknown[]): MoleculeObject => ({
  id: "m", type: "molecule", x: 0, y: 0, width: 80, height: 40, rotation: 0, style: {},
  structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
  atoms: (atoms ?? [
    { id: "c1", element: "C", x: 0, y: 0, formalCharge: 0 },
    { id: "o", element: "O", x: 20, y: 0, formalCharge: 0 },
    { id: "n", element: "N", x: 45, y: 0, formalCharge: 0 },
    { id: "c2", element: "C", x: 65, y: 0, formalCharge: 0 }
  ]) as MoleculeObject["atoms"],
  bonds: bonds as MoleculeBond[]
});
const chain = (middle: Record<string, unknown>) => [
  { id: "b1", fromAtomId: "c1", toAtomId: "o", order: "single" },
  { id: "x", fromAtomId: "o", toAtomId: "n", ...middle },
  { id: "b2", fromAtomId: "n", toAtomId: "c2", order: "single" }
];
function documentWith(bonds: unknown[], atoms?: unknown[]): ChemDraftDocument {
  const document = createEmptyDocument({ now: "2026-12-22T00:00:00.000Z" });
  return parseDocument({ ...document, pages: [{ ...document.pages[0], objects: [molecule(bonds, atoms)] }] });
}
const moleculeOf = (document: ChemDraftDocument) => document.pages[0]!.objects[0] as MoleculeObject;
const bond = (document: ChemDraftDocument, id = "x") => moleculeOf(document).bonds.find(entry => entry.id === id)!;
const F = "pages.*.objects.*[type=molecule].bonds.*.display.";
/** A file as a released version writes it back: the 1.2.6 header with the bond as that version left it. */
const releasedFile = (middle: Record<string, unknown>, ignorable = [`${F}interaction`]) => ({
  ...JSON.parse(serializeDocument(documentWith(chain({ order: "single" })))),
  formatVersion: "1.2.0", minAppVersion: "1.2.6", ignorableFields: ignorable,
  pages: [{ ...JSON.parse(serializeDocument(documentWith(chain({ order: "single" })))).pages[0],
    objects: [molecule(chain(middle))] }]
});

describe("bond helpers", () => {
  it("tell a hydrogen bond from every other bond, and leave dative bonds as they are", () => {
    expect(isHydrogenBond({ order: "hydrogen" })).toBe(true);
    for (const order of ["single", "double", "triple", "aromatic", "unknown"] as const) expect(isHydrogenBond({ order })).toBe(false);
    const dative = { id: "d", fromAtomId: "a", toAtomId: "b", order: "single" as const, display: { bondStyle: "dashed" as const } };
    expect(isDativeBond(dative)).toBe(true);
    expect(isDativeBond({ ...dative, display: { bondStyle: "dashed", dativeArrow: true } })).toBe(true);
    expect(isDativeBond({ ...dative, display: { bondStyle: "dashed-single" } })).toBe(false);
    expect(isDativeBond({ ...dative, order: "hydrogen", display: undefined })).toBe(false);
  });

  it("return the same array and molecule when there is no hydrogen bond, and never change their input", () => {
    const plain = molecule(chain({ order: "single" }));
    expect(chemicalBonds(plain.bonds)).toBe(plain.bonds);
    expect(chemicalMolecule(plain)).toBe(plain);
    const bonded = molecule(chain({ order: "hydrogen" }));
    const before = structuredClone(bonded);
    expect(chemicalBonds(bonded.bonds).map(entry => entry.id)).toEqual(["b1", "b2"]);
    expect(chemicalMolecule(bonded).bonds.map(entry => entry.id)).toEqual(["b1", "b2"]);
    expect(chemicalMolecule(bonded).atoms).toBe(bonded.atoms);
    expect(bonded).toEqual(before);
  });
});

describe("reading the three bonds (MoleculeBondSchema)", () => {
  const parse = (shape: Record<string, unknown>) => MoleculeBondSchema.parse({ id: "x", fromAtomId: "o", toAtomId: "n", ...shape });

  it("turns the file form of a hydrogen bond into order hydrogen, keeping unrelated display fields", () => {
    expect(parse({ order: "single", display: { bondStyle: "dashed", interaction: "hydrogen", depthWeight: 0.5,
      doubleBondSide: "left", doubleBondSideSource: "user", dativeArrow: true } }))
      .toEqual({ id: "x", fromAtomId: "o", toAtomId: "n", order: "hydrogen", display: { depthWeight: 0.5 } });
    expect(parse({ order: "single", display: { bondStyle: "dashed", interaction: "hydrogen" } }))
      .toEqual({ id: "x", fromAtomId: "o", toAtomId: "n", order: "hydrogen" });
  });

  it("accepts order hydrogen itself and drops any style a released version wrote back onto it", () => {
    expect(parse({ order: "hydrogen" })).toEqual({ id: "x", fromAtomId: "o", toAtomId: "n", order: "hydrogen" });
    for (const bondStyle of ["bold", "dashed", "hashed", "dashed-single", "dashed-second-line"]) {
      expect(parse({ order: "hydrogen", display: { bondStyle } })).toEqual({ id: "x", fromAtomId: "o", toAtomId: "n", order: "hydrogen" });
    }
  });

  it.each([
    ["a wedge", { order: "single", display: { bondStyle: "wedge", interaction: "hydrogen", dativeArrow: true } }, { order: "single", display: { bondStyle: "wedge" } }],
    ["a plain single", { order: "single", display: { interaction: "hydrogen" } }, { order: "single" }],
    ["a plain single with an arrow setting", { order: "single", display: { dativeArrow: true } }, { order: "single" }],
    ["a double", { order: "double", display: { bondStyle: "dashed", interaction: "hydrogen", dativeArrow: true } }, { order: "double", display: { bondStyle: "dashed" } }],
    ["a bold single", { order: "single", display: { bondStyle: "bold", dativeArrow: true } }, { order: "single", display: { bondStyle: "bold" } }],
    ["a dashed single bond", { order: "single", display: { bondStyle: "dashed-single", dativeArrow: true, interaction: "hydrogen" } }, { order: "single", display: { bondStyle: "dashed-single" } }]
  ])("drops a leftover note or arrow setting on %s, never rejecting it and never making it dative", (_name, input, expected) => {
    const read = parse(input);
    expect(read).toEqual({ id: "x", fromAtomId: "o", toAtomId: "n", ...expected });
    expect(isDativeBond(read)).toBe(false);
  });

  it("keeps the arrow setting on a dative bond", () => {
    expect(parse({ order: "single", display: { bondStyle: "dashed", dativeArrow: true } }).display).toEqual({ bondStyle: "dashed", dativeArrow: true });
  });

  it.each(["double", "triple", "aromatic", "unknown"])("drops dashed-single from a %s bond, keeping the bond", (order) => {
    expect(parse({ order, display: { bondStyle: "dashed-single" } })).toEqual({ id: "x", fromAtomId: "o", toAtomId: "n", order });
    expect(parse({ order, display: { bondStyle: "dashed-single", doubleBondSide: "left" } }).display).toEqual({ doubleBondSide: "left" });
  });

  it("keeps dashed-single on a single bond, where it is no dative bond", () => {
    const read = parse({ order: "single", display: { bondStyle: "dashed-single" } });
    expect(read.display).toEqual({ bondStyle: "dashed-single" });
    expect(isDativeBond(read)).toBe(false);
    expect(isDashedSingleBond(read)).toBe(true);
  });

  it("keeps an empty display it did not empty itself, so a forward read can restore into it", () => {
    expect(parse({ order: "single", display: {} })).toEqual({ id: "x", fromAtomId: "o", toAtomId: "n", order: "single", display: {} });
  });

  it("is applied the same by validateDocument, parseDocument, applyPatch and the file reader", () => {
    const fileForm = chain({ order: "single", display: { bondStyle: "dashed", interaction: "hydrogen" } });
    const validated = validateDocument({ ...documentWith([]), pages: [{ ...documentWith([]).pages[0], objects: [molecule(fileForm)] }] });
    if (!validated.ok) throw new Error(JSON.stringify(validated.issues));
    expect(bond(validated.document).order).toBe("hydrogen");
    expect(bond(documentWith(fileForm)).order).toBe("hydrogen");
    const patched = applyPatch(documentWith(chain({ order: "single" })), { op: "updateObject", objectId: "m", changes: { bonds: fileForm } as never });
    expect(bond(patched)).toEqual({ id: "x", fromAtomId: "o", toAtomId: "n", order: "hydrogen" });
  });
});

describe("writing a hydrogen bond (the native serializer)", () => {
  const hydrogen = () => documentWith(chain({ order: "hydrogen", display: { depthWeight: 0.25 } }));

  it("never writes order hydrogen: the file holds the dative form with the note", () => {
    const contents = serializeDocument(hydrogen());
    expect(contents).not.toContain('"hydrogen",');
    expect(contents).not.toMatch(/"order": "hydrogen"/);
    const saved = JSON.parse(contents);
    expect(saved.pages[0].objects[0].bonds[1]).toEqual({ id: "x", fromAtomId: "o", toAtomId: "n", order: "single",
      display: { depthWeight: 0.25, bondStyle: "dashed", interaction: "hydrogen" } });
  });

  it("writes the header from what is written: 1.2.6 and the note declared ignorable, never the order", () => {
    const saved = JSON.parse(serializeDocument(hydrogen()));
    expect(saved).toMatchObject({ formatVersion: "1.2.0", minAppVersion: "1.2.6", ignorableFields: [`${F}interaction`] });
    expect(minimumAppVersionForDocument(hydrogen())).toBe("1.2.6");
    const arrow = JSON.parse(serializeDocument(documentWith(chain({ order: "single", display: { bondStyle: "dashed", dativeArrow: true } })))) ;
    expect(arrow).toMatchObject({ minAppVersion: "1.2.6", ignorableFields: [`${F}dativeArrow`] });
    const plain = JSON.parse(serializeDocument(documentWith(chain({ order: "single" }))));
    expect(plain).not.toHaveProperty("minAppVersion");
    expect(plain).not.toHaveProperty("ignorableFields");
  });

  it("leaves the live document untouched and reads back exactly", () => {
    const document = hydrogen();
    const before = structuredClone(document);
    const bonds = moleculeOf(document).bonds;
    const contents = serializeDocument(document);
    expect(document).toEqual(before);
    expect(moleculeOf(document).bonds).toBe(bonds);
    const read = readSerializedDocument(contents);
    expect(read.warnings).toEqual([]);
    expect(read.document.pages).toEqual(document.pages);
    expect(serializeDocument(read.document)).toBe(contents);
  });

  it("drops the header again once the hydrogen bond is erased", () => {
    const read = readSerializedDocument(serializeDocument(hydrogen())).document;
    const erased = applyPatch(read, { op: "updateObject", objectId: "m", changes: { bonds: moleculeOf(read).bonds.filter(entry => entry.id !== "x") } as never });
    const saved = JSON.parse(serializeDocument(erased));
    expect(saved).not.toHaveProperty("minAppVersion");
    expect(saved).not.toHaveProperty("ignorableFields");
  });

  it("translates without copying a document, an object or a bond that holds no hydrogen bond", () => {
    const plain = documentWith(chain({ order: "single", display: { bondStyle: "dashed" } }));
    expect(documentToFileForm(plain)).toBe(plain);
    expect(objectToFileForm(moleculeOf(plain))).toBe(moleculeOf(plain));
    expect(bondToFileForm(bond(plain))).toBe(bond(plain));
    const bonded = hydrogen();
    const fileForm = documentToFileForm(bonded);
    expect(fileForm).not.toBe(bonded);
    expect(moleculeOf(fileForm).bonds[0]).toBe(moleculeOf(bonded).bonds[0]);
    expect(objectToFileForm(moleculeOf(bonded)).bonds[1]).toEqual(bond(fileForm));
    expect(bond(bonded).order).toBe("hydrogen");
  });

  it("keeps future file data beside a hydrogen bond", () => {
    const raw = JSON.parse(serializeDocument(hydrogen()));
    raw.minAppVersion = "1.3.0";
    raw.ignorableFields = [`${F}interaction`, "pages.*.objects.*[type=molecule].atoms.*.visualDecoration"];
    raw.pages[0].objects[0].atoms[0].visualDecoration = { glow: 1 };
    const read = readDocument(raw);
    expect(bond(read.document).order).toBe("hydrogen");
    const saved = JSON.parse(serializeDocument(read.document));
    expect(saved.pages[0].objects[0].atoms[0].visualDecoration).toEqual({ glow: 1 });
    expect(saved.pages[0].objects[0].bonds[1].display).toEqual({ depthWeight: 0.25, bondStyle: "dashed", interaction: "hydrogen" });
    expect(saved.ignorableFields).toEqual(["pages.*.objects.*[type=molecule].atoms.*.visualDecoration", `${F}interaction`]);
  });
});

describe("files a released version (1.2.5) wrote back", () => {
  it.each([
    ["an untouched hydrogen bond", { order: "single", display: { bondStyle: "dashed", interaction: "hydrogen" } }, { order: "hydrogen" }],
    ["a hydrogen bond it restyled as a wedge", { order: "single", display: { bondStyle: "wedge", interaction: "hydrogen" } }, { order: "single", display: { bondStyle: "wedge" } }],
    ["a hydrogen bond it made plain single", { order: "single", display: { interaction: "hydrogen" } }, { order: "single" }],
    ["a hydrogen bond it made double", { order: "double", display: { interaction: "hydrogen" } }, { order: "double" }],
    ["an arrow it restyled as a wedge", { order: "single", display: { bondStyle: "wedge", dativeArrow: true } }, { order: "single", display: { bondStyle: "wedge" } }],
    ["an untouched arrow", { order: "single", display: { bondStyle: "dashed", dativeArrow: true } }, { order: "single", display: { bondStyle: "dashed", dativeArrow: true } }],
    ["a dashed single bond it made double", { order: "double", display: { bondStyle: "dashed-single" } }, { order: "double" }],
    ["a dashed single bond it made triple", { order: "triple", display: { bondStyle: "dashed-single", doubleBondSide: "left" } }, { order: "triple", display: { doubleBondSide: "left" } }],
    ["order hydrogen it restyled bold", { order: "hydrogen", display: { bondStyle: "bold" } }, { order: "hydrogen" }]
  ])("opens %s, dropping what no longer fits and never refusing", (_name, middle, expected) => {
    const read = readDocument(releasedFile(middle, [`${F}interaction`, `${F}dativeArrow`]));
    expect(bond(read.document)).toEqual({ id: "x", fromAtomId: "o", toAtomId: "n", ...expected });
    const resaved = JSON.parse(serializeDocument(read.document));
    expect(JSON.stringify(resaved)).not.toMatch(/"order":"hydrogen"/);
    expect(resaved.ignorableFields ?? []).toEqual(
      expected.order === "hydrogen" ? [`${F}interaction`] : (expected as { display?: { dativeArrow?: true } }).display?.dativeArrow ? [`${F}dativeArrow`] : []);
  });
});

describe("the feature registry", () => {
  it("registers the two new values as chemistry and the two settings as ignorable file notes", () => {
    const bondPath = "pages.*.objects.*[type=molecule].bonds.*";
    expect(NativeDocumentFeatureVersions[`value:${bondPath}.order="hydrogen"`]).toEqual({ introducedIn: "1.2.6", kind: "feature", ignorable: false });
    expect(NativeDocumentFeatureVersions[`value:${bondPath}.display.bondStyle="dashed-single"`]).toEqual({ introducedIn: "1.2.6", kind: "feature", ignorable: false });
    for (const token of [`field:${bondPath}.display.dativeArrow`, `value:${bondPath}.display.dativeArrow=true`,
      `field:${bondPath}.display.interaction`, `value:${bondPath}.display.interaction="hydrogen"`]) {
      expect(NativeDocumentFeatureVersions[token]).toEqual({ introducedIn: "1.2.6", kind: "feature", ignorable: true });
    }
  });

  it("raises the version for a dashed single bond without declaring it ignorable", () => {
    const saved = JSON.parse(serializeDocument(documentWith(chain({ order: "single", display: { bondStyle: "dashed-single" } }))));
    expect(saved.minAppVersion).toBe("1.2.6");
    expect(saved).not.toHaveProperty("ignorableFields");
  });
});

describe("display-only styles: a dashed single bond", () => {
  const styled = molecule(chain({ order: "single", display: { bondStyle: "dashed-single" } }));
  const plain = molecule(chain({ order: "single" }));

  it.each([["V2000", moleculeToMolfileV2000], ["V3000", moleculeToMolfileV3000]] as const)(
    "is written to %s as bond type 1 with its own one warning", (_format, write) => {
      const written = write(styled, { kekuleBondOrders: new Map() });
      expect(written.contents).toBe(write(plain, { kekuleBondOrders: new Map() }).contents);
      expect(written.warnings).toEqual([dashedSingleWriterWarning()]);
      expect(dashedSingleWriterWarning()).toBe("A dashed single bond has no molfile form; written as bond type 1 (single), dashed style not preserved.");
      expect(write(styled, { kekuleBondOrders: new Map(), messageFormat: "SMILES" }).warnings)
        .toEqual(["A dashed single bond has no SMILES form; written to SMILES as single, dashed style not preserved."]);
    });

  it("lets its warning through only where such a bond is held, through the names J20 callers use", () => {
    expect(isDisplayOnlyBondStyleWriterWarning(dashedSingleWriterWarning(), styled.bonds)).toBe(true);
    expect(isDisplayOnlyBondStyleWriterWarning(dashedSingleWriterWarning("SMILES"), styled.bonds)).toBe(true);
    expect(isDisplayOnlyBondStyleWriterWarning(dashedSingleWriterWarning(), plain.bonds)).toBe(false);
    expect(isDisplayOnlyBondStyleWriterWarning(dashedSecondLineWriterWarning(), styled.bonds)).toBe(false);
    expect(warningsBesideDashedSecondLine([dashedSingleWriterWarning(), "other"], styled.bonds)).toEqual(["other"]);
    expect(warningsBesideDashedSecondLine([dashedSingleWriterWarning()], plain.bonds)).toEqual([dashedSingleWriterWarning()]);
  });

  it("keeps its style on a plugin rewrite while the bond stays single, through the names J20 callers use", () => {
    const resubmitted = plain.bonds;
    expect(keepDisplayOnlyBondStyles(styled.bonds, resubmitted)).toEqual(styled.bonds);
    expect(keepDashedSecondLineStyles(styled.bonds, resubmitted)).toEqual(styled.bonds);
    const madeDouble = resubmitted.map(entry => entry.id === "x" ? { ...entry, order: "double" as const } : entry);
    expect(keepDisplayOnlyBondStyles(styled.bonds, madeDouble)).toBe(madeDouble);
    const restyled = resubmitted.map(entry => entry.id === "x" ? { ...entry, display: { bondStyle: "bold" as const } } : entry);
    expect(keepDisplayOnlyBondStyles(styled.bonds, restyled)).toBe(restyled);
  });
});

describe("molfile writers and hydrogen bonds", () => {
  const bonded = molecule(chain({ order: "hydrogen" }));
  const erased = molecule(chain({ order: "single" }).filter(entry => entry.id !== "x"));
  const options = { kekuleBondOrders: new Map<string, number>() };

  it.each([["V2000", moleculeToMolfileV2000], ["V3000", moleculeToMolfileV3000]] as const)(
    "%s leaves them out by default, with no warning, exactly as if erased", (_format, write) => {
      expect(write(bonded, options)).toEqual(write(erased, options));
      expect(write(bonded, options).warnings).toEqual([]);
    });

  it("numbers bonds the same way the writers do", () => {
    expect(molfileWritableBonds(bonded).map(entry => entry.id)).toEqual(["b1", "b2"]);
    expect(molfileWritableBonds(bonded, { format: "V3000" }).map(entry => entry.id)).toEqual(["b1", "b2"]);
    expect(molfileWritableBonds(bonded, { format: "V2000", hydrogenBonds: "export" }).map(entry => entry.id)).toEqual(["b1", "b2"]);
    expect(molfileWritableBonds(bonded, { format: "V3000", hydrogenBonds: "export" }).map(entry => entry.id)).toEqual(["b1", "x", "b2"]);
  });

  it("writes V3000 bond type 10 for a file the user exports, with every other line as if erased", () => {
    const exported = moleculeToMolfileV3000(bonded, { ...options, hydrogenBonds: "export" });
    expect(exported.warnings).toEqual([]);
    expect(exported.contents).toContain("M  V30 COUNTS 4 3 0 0 0");
    expect(exported.contents).toContain("M  V30 2 10 2 3");
    const atomLines = (text: string) => text.split("\n").filter(line => /^M {2}V30 \d+ [A-Z]/.test(line) && !/^M {2}V30 \d+ \d+ /.test(line));
    expect(atomLines(exported.contents)).toEqual(atomLines(moleculeToMolfileV3000(erased, options).contents));
  });

  it("leaves them out of a V2000 file the user exports, with one warning naming V3000", () => {
    const exported = moleculeToMolfileV2000(bonded, { ...options, hydrogenBonds: "export" });
    expect(exported.contents).toBe(moleculeToMolfileV2000(erased, options).contents);
    expect(exported.warnings).toEqual(["V2000 has no hydrogen bond type: 1 hydrogen bond left out. Export V3000 to keep it."]);
  });

  it("never lets a hydrogen bond cross a repeat unit or superatom, even in an exported V3000 file", () => {
    const atoms = [0, 1, 2, 3].map(i => ({ id: `a${i}`, element: "C", x: i * 20, y: 0, formalCharge: 0 }))
      .concat([{ id: "w", element: "O", x: 20, y: 40, formalCharge: 0 }]);
    const polymer = molecule([
      { id: "b0", fromAtomId: "a0", toAtomId: "a1", order: "single" }, { id: "hb", fromAtomId: "a1", toAtomId: "w", order: "hydrogen" },
      { id: "b1", fromAtomId: "a1", toAtomId: "a2", order: "single" }, { id: "b2", fromAtomId: "a2", toAtomId: "a3", order: "single" }
    ], atoms);
    const exported = moleculeToMolfileV3000(polymer, { ...options, hydrogenBonds: "export",
      repeatUnitGroups: [{ objectId: "bracket", label: "n", atomIds: ["a1", "a2"] }],
      superatomGroups: [{ label: "Pr", atomIds: ["a1", "a2", "a3"] }] }).contents.replace(/ -\nM {2}V30 /g, " ");
    expect(exported).toContain("M  V30 2 10 2 5");
    expect(exported).toContain("SRU 0 ATOMS=(2 2 3) XBONDS=(2 1 4)");
    expect(exported).toContain("SUP 0 ATOMS=(3 2 3 4) XBONDS=(1 1)");
    expect(isRepeatUnitBoundaryBond(polymer.bonds[1]!, new Set(["a1", "a2"]))).toBe(false);
  });
});

describe("dative bonds in V3000", () => {
  const atoms = [{ id: "zn", element: "Zn", x: 0, y: 0, formalCharge: 0 }, { id: "n", element: "N", x: 20, y: 0, formalCharge: 0 }];
  const write = (display: Record<string, unknown>) => moleculeToMolfileV3000(molecule([
    { id: "d", fromAtomId: "zn", toAtomId: "n", order: "single", display }], atoms), { kekuleBondOrders: new Map() }).contents;

  it("writes an arrow in the direction drawn, from donor to acceptor", () => {
    expect(write({ bondStyle: "dashed", dativeArrow: true })).toContain("M  V30 1 9 1 2");
  });

  it("keeps the metal correction for a dative bond drawn without an arrow", () => {
    expect(write({ bondStyle: "dashed" })).toContain("M  V30 1 9 2 1");
  });
});

describe("repeat-unit membership", () => {
  it("never floods across a hydrogen bond from a crossing's inner atom", () => {
    const document = createEmptyDocument();
    const polymer: MoleculeObject = { ...molecule([
      { id: "b0", fromAtomId: "a0", toAtomId: "a1", order: "single" }, { id: "b1", fromAtomId: "a1", toAtomId: "a2", order: "single" },
      { id: "b2", fromAtomId: "a2", toAtomId: "a3", order: "single" }, { id: "hb", fromAtomId: "a1", toAtomId: "w", order: "hydrogen" }
    ], [0, 1, 2, 3].map(i => ({ id: `a${i}`, element: "C", x: i * 20, y: 30, formalCharge: 0 }))
      .concat([{ id: "w", element: "O", x: 20, y: 70, formalCharge: 0 }])), id: "polymer" };
    const open: BracketObject = { id: "open", type: "bracket", bracketKind: "square", x: 10, y: 500, width: 2, height: 60,
      rotation: 0, style: {}, containedObjectIds: [], pairId: "pair", side: "open", repeatUnit: true,
      crossingBondIds: [{ objectId: "polymer", bondId: "b0" }, { objectId: "polymer", bondId: "b2" }] };
    const close: BracketObject = { ...open, id: "close", x: 70, side: "close", label: "n" };
    open.compatibility = { warnings: [], unknown: { cdxmlBracketCrossings: [{ ref: { objectId: "polymer", bondId: "b0" }, innerAtomId: "a1" }] } };
    document.pages[0]!.objects = [polymer, open, close];
    expect(resolveRepeatUnitAtomMembership([open, close], document.pages[0]!.objects)).toMatchObject({
      members: [{ atomIds: ["a1", "a2"] }], unresolved: false
    });
  });
});
