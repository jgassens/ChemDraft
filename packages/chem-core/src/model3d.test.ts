import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ChemDraftDocumentSchema as Released111DocumentSchema } from "./__fixtures__/v1.1.1/schemas";
import { signatureCases, signatureMolecule } from "./__fixtures__/model3d/signatureCases";
import { createEmptyDocument, readSerializedDocument, serializeDocument } from "./document";
import { conformerGraphSignature, doubleBondStereoState, legacyConformerGraphSignature } from "./conformerSignature";
import {
  MODEL3D_KEY, MODEL3D_MAX_ATOMS, attachModel3d, buildModel3dRecord, model3dDrawingCenter, model3dGraphSignature,
  parseModel3dRecord, readModel3d, removeModel3d, withModel3d, withoutModel3d,
  type Model3dAtom, type Model3dBond, type Model3dRecordV1
} from "./model3d";
import type { ChemDraftDocument, MoleculeObject } from "./schemas";
import * as chemCore from "./index";

const golden = JSON.parse(readFileSync(new URL("./__fixtures__/model3d/conformerSignatures.json", import.meta.url), "utf8")) as
  { name: string; signature: string; legacy: string; doubleStereo: [string, unknown][] }[];

// Methanol drawn as C–O with an added H on each: the drawn atoms plus four hydrogens by parent.
export const methanol = signatureMolecule(
  [{ id: "c", element: "C", x: 100, y: 100 }, { id: "o", element: "O", x: 122, y: 100 }],
  [{ id: "b", fromAtomId: "c", toAtomId: "o" }]);
const methanolAtoms: Model3dAtom[] = [
  { element: "C", id: "c" }, { element: "O", id: "o" },
  { element: "H", parent: 0 }, { element: "H", parent: 0 }, { element: "H", parent: 0 }, { element: "H", parent: 1 }];
const methanolBonds: Model3dBond[] = [[0, 1, "single"], [0, 2, "single"], [0, 3, "single"], [0, 4, "single"], [1, 5, "single"]];
const methanolCoords = [0, 0, 0, 1.42, 0, 0, -0.36, 1.027, 0, -0.36, -0.513, 0.889, -0.36, -0.513, -0.889, 1.74, -0.9, 0.000004];
const view = { rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 15, offset: { x: 40, y: 0 } };

export function methanolModel(molecule: MoleculeObject = methanol): Model3dRecordV1 {
  return buildModel3dRecord({
    molecule, atoms: methanolAtoms, bonds: methanolBonds, coords3d: methanolCoords, view,
    engine: { name: "test-engine", version: "1", forceField: "MMFF94" }, updatedAt: "2026-12-25T00:00:00.000Z"
  });
}

function documentWith(molecule: MoleculeObject): ChemDraftDocument {
  const document = createEmptyDocument({ now: "2026-12-25T00:00:00.000Z" });
  document.pages[0]!.objects.push(molecule);
  return document;
}

const status = (molecule: MoleculeObject) => readModel3d(molecule).status;
const withAtoms = (molecule: MoleculeObject, change: (atom: MoleculeObject["atoms"][number]) => object) =>
  ({ ...molecule, atoms: molecule.atoms.map(atom => ({ ...atom, ...change(atom) })) }) as MoleculeObject;

describe("conformerGraphSignature moved to chem-core", () => {
  it.each(signatureCases.map(entry => [entry.name, entry] as const))("returns the saved bytes for %s", (name, entry) => {
    const expected = golden.find(row => row.name === name)!;
    expect(conformerGraphSignature(entry.molecule)).toBe(expected.signature);
    expect(legacyConformerGraphSignature(entry.molecule)).toBe(expected.legacy);
    expect([...doubleBondStereoState(entry.molecule)]).toEqual(expected.doubleStereo);
  });

  it("is exported from the package index", () => {
    expect(chemCore.conformerGraphSignature).toBe(conformerGraphSignature);
    expect(chemCore.readModel3d).toBe(readModel3d);
  });
});

describe("3D model record", () => {
  it("builds a rounded, signed record and reads it back as current", () => {
    const model = methanolModel();
    expect(model.kind).toBe(MODEL3D_KEY);
    expect(model.coords3d[17]).toBe(0);
    expect(model.coords3d.every(value => Math.round(value * 1e4) / 1e4 === value)).toBe(true);
    expect(model.graphSignature).toBe(model3dGraphSignature(methanol));
    expect(model.graphSignature.startsWith(conformerGraphSignature(methanol))).toBe(true);
    const molecule = withModel3d(methanol, model);
    expect(readModel3d(molecule)).toEqual({ status: "current", model });
    expect(readModel3d(methanol)).toEqual({ status: "none" });
    expect(withoutModel3d(molecule).compatibility?.unknown).toEqual({});
    expect(withoutModel3d(methanol)).toBe(methanol);
  });

  it("merges with, and never clobbers, other compatibility data", () => {
    const molecule = { ...methanol, compatibility: { sourceFormat: "cdxml", warnings: [], unknown: { keep: { me: 1 } } } };
    const next = withModel3d(molecule, methanolModel());
    expect(next.compatibility.sourceFormat).toBe("cdxml");
    expect(next.compatibility.unknown.keep).toEqual({ me: 1 });
    expect(withoutModel3d(next).compatibility).toEqual(molecule.compatibility);
  });

  it("attaches and removes through one patch each and survives save and open unchanged", () => {
    const document = attachModel3d(documentWith(methanol), "mol", methanolModel());
    const saved = serializeDocument(document);
    const opened = readSerializedDocument(saved);
    expect(opened.warnings).toEqual([]);
    expect(opened.formatVersion).toBeUndefined();
    expect(opened.minAppVersion).toBe("1.1.1");
    const molecule = opened.document.pages[0]!.objects[0] as MoleculeObject;
    expect(readModel3d(molecule)).toEqual({ status: "current", model: methanolModel() });
    expect(serializeDocument(opened.document)).toBe(saved);
    // The released 1.1.1 schema accepts it: the record is open metadata, not a field.
    expect(Released111DocumentSchema.safeParse(JSON.parse(saved)).success).toBe(true);
    const removed = removeModel3d(opened.document, "mol");
    expect(readModel3d(removed.pages[0]!.objects[0] as MoleculeObject).status).toBe("none");
    expect(removeModel3d(removed, "mol")).toBe(removed);
    expect(attachModel3d(document, "missing", methanolModel())).toBe(document);
  });

  it("keeps keys a later version adds", () => {
    const later = { ...methanolModel(), surface: { kind: "vdw" } };
    const molecule = withModel3d(methanol, later);
    const read = readModel3d(molecule);
    expect(read.status).toBe("current");
    expect(read.status === "current" && read.model.surface).toEqual({ kind: "vdw" });
    const opened = readSerializedDocument(serializeDocument(documentWith(molecule))).document.pages[0]!.objects[0] as MoleculeObject;
    expect((opened.compatibility!.unknown[MODEL3D_KEY] as Model3dRecordV1).surface).toEqual({ kind: "vdw" });
    const rebuilt = buildModel3dRecord({ molecule: methanol, atoms: methanolAtoms, bonds: methanolBonds, coords3d: methanolCoords,
      view, extra: { surface: { kind: "vdw" }, kind: "forged" } });
    expect(rebuilt.surface).toEqual({ kind: "vdw" });
    expect(rebuilt.kind).toBe(MODEL3D_KEY);
  });

  it("refuses to build what it could not read back", () => {
    const build = (patch: Partial<Parameters<typeof buildModel3dRecord>[0]>) => () => buildModel3dRecord({
      molecule: methanol, atoms: methanolAtoms, bonds: methanolBonds, coords3d: methanolCoords, view, ...patch });
    expect(build({ coords3d: [1, 2] })).toThrow(/three numbers per atom/);
    expect(build({ view: { ...view, unitsPerAngstrom: 0 } })).toThrow(/unitsPerAngstrom/);
    expect(build({ atoms: [{ element: "C", id: "nope" }, ...methanolAtoms.slice(1)] })).toThrow(/does not have/);
    expect(build({ molecule: { ...methanol, bonds: [{ ...methanol.bonds[0]!, order: "unknown" }] } })).toThrow(/unknown order/);
  });

  it("gives the middle of the drawing from atom positions only", () => {
    expect(model3dDrawingCenter(methanol)).toEqual({ x: 111, y: 100 });
    expect(model3dDrawingCenter({ atoms: [] })).toEqual({ x: 0, y: 0 });
  });
});

describe("damaged records are unreadable, never trusted, never thrown", () => {
  const good = methanolModel();
  const variants: [string, unknown][] = [
    ["not an object", "text"],
    ["null", null],
    ["array", []],
    ["wrong kind", { ...good, kind: "chemdraft.model3d.v2" }],
    ["no signature", { ...good, graphSignature: 5 }],
    ["no atoms", { ...good, atoms: [] }],
    ["atoms not an array", { ...good, atoms: { 0: good.atoms[0] } }],
    ["too many atoms", { ...good, atoms: new Array(MODEL3D_MAX_ATOMS + 1).fill({ element: "C", id: "x" }) }],
    ["bad element", { ...good, atoms: [{ element: "OMe", id: "c" }, ...good.atoms.slice(1)] }],
    ["fractional charge", { ...good, atoms: [{ element: "C", id: "c", formalCharge: 0.5 }, ...good.atoms.slice(1)] }],
    ["id and parent", { ...good, atoms: [{ element: "C", id: "c", parent: 1 }, ...good.atoms.slice(1)] }],
    ["neither id nor parent", { ...good, atoms: [{ element: "C" }, ...good.atoms.slice(1)] }],
    ["drawn atom twice", { ...good, atoms: [good.atoms[0], { element: "O", id: "c" }, ...good.atoms.slice(2)] }],
    ["parent out of range", { ...good, atoms: [...good.atoms.slice(0, 5), { element: "H", parent: 6 }] }],
    ["own parent", { ...good, atoms: [...good.atoms.slice(0, 5), { element: "H", parent: 5 }] }],
    ["parent cycle", { ...good, atoms: [...good.atoms.slice(0, 4), { element: "H", parent: 5 }, { element: "H", parent: 4 }] }],
    ["negative parent", { ...good, atoms: [...good.atoms.slice(0, 5), { element: "H", parent: -1 }] }],
    ["bond tuple", { ...good, bonds: [[0, 1]] }],
    ["bond range", { ...good, bonds: [[0, 6, "single"]] }],
    ["bond fraction", { ...good, bonds: [[0, 1.5, "single"]] }],
    ["self bond", { ...good, bonds: [[1, 1, "single"]] }],
    ["duplicate bond", { ...good, bonds: [[0, 1, "single"], [1, 0, "double"]] }],
    ["bond order", { ...good, bonds: [[0, 1, "quadruple"]] }],
    ["too many bonds", { ...good, bonds: new Array(40_001).fill([0, 1, "single"]) }],
    ["short coords", { ...good, coords3d: good.coords3d.slice(1) }],
    ["string coord", { ...good, coords3d: ["0", ...good.coords3d.slice(1)] }],
    ["null coord (NaN in JSON)", { ...good, coords3d: [null, ...good.coords3d.slice(1)] }],
    ["infinite coord", { ...good, coords3d: [Infinity, ...good.coords3d.slice(1)] }],
    ["show", { ...good, show: "4d" }],
    ["no settings", { ...good, settings: undefined }],
    ["unknown style", { ...good, settings: { ...good.settings, style: "ribbon" } }],
    ["unknown look", { ...good, settings: { ...good.settings, look: "metallic" } }],
    ["hydrogens", { ...good, settings: { ...good.settings, hydrogens: "some" } }],
    ["atom labels", { ...good, settings: { ...good.settings, atomLabels: "carbon" } }],
    ["depth fade above 1", { ...good, settings: { ...good.settings, depthFade: 1.5 } }],
    ["perspective NaN", { ...good, settings: { ...good.settings, perspective: Number.NaN } }],
    ["background", { ...good, settings: { ...good.settings, background: "white" } }],
    ["zero rotation", { ...good, view: { ...good.view, rotation: { w: 0, x: 0, y: 0, z: 0 } } }],
    ["rotation missing w", { ...good, view: { ...good.view, rotation: { x: 0, y: 0, z: 1 } } }],
    ["negative scale", { ...good, view: { ...good.view, unitsPerAngstrom: -2 } }],
    ["no offset", { ...good, view: { ...good.view, offset: { x: 1 } } }],
    ["engine without name", { ...good, engine: { version: "1" } }],
    ["engine version number", { ...good, engine: { name: "x", version: 1 } }],
    ["no date", { ...good, updatedAt: "yesterday" }]
  ];

  it.each(variants)("%s", (_name, raw) => {
    const molecule = { ...methanol, compatibility: { warnings: [], unknown: { [MODEL3D_KEY]: raw } } };
    let read!: ReturnType<typeof readModel3d>;
    expect(() => { read = readModel3d(molecule); }).not.toThrow();
    expect(read.status).toBe("unreadable");
    expect(read.status === "unreadable" && read.reason.length).toBeGreaterThan(10);
    expect(parseModel3dRecord(raw).ok).toBe(false);
  });

  it("survives a record that throws when read", () => {
    const hostile = new Proxy({}, { get() { throw new Error("boom"); } });
    expect(parseModel3dRecord(hostile)).toEqual({ ok: false, reason: "boom" });
  });

  it("keeps a quaternion of any nonzero length", () => {
    expect(parseModel3dRecord({ ...good, view: { ...good.view, rotation: { w: 0, x: 0, y: 2, z: 0 } } }).ok).toBe(true);
    expect(parseModel3dRecord({ ...good, view: { ...good.view, rotation: { w: 1e308, x: 1e308, y: 0, z: 0 } } }).ok).toBe(true);
    expect(parseModel3dRecord({ ...good, view: { ...good.view, rotation: { w: 1e-12, x: 0, y: 0, z: 0 } } }).ok).toBe(false);
  });
});

describe("outdated after a change of the molecule, current again after undoing it", () => {
  // A wedged stereocenter with an explicit H, a trans double bond and a label, so every rule has something to change.
  const drawn = signatureMolecule([
    { id: "c1", element: "C", x: 0, y: 0 }, { id: "f", element: "F", x: 20, y: 0 },
    { id: "cl", element: "Cl", x: -10, y: 17 }, { id: "c2", element: "C", x: -10, y: -17 },
    { id: "c3", element: "C", x: 0, y: -34 }, { id: "c4", element: "C", x: -10, y: -51 },
    { id: "o", element: "OMe", x: 10, y: -68 }, { id: "n", element: "N", x: 30, y: 0, formalCharge: 0 }
  ], [
    { id: "b1", fromAtomId: "c1", toAtomId: "f", display: { bondStyle: "wedge" } },
    { id: "b2", fromAtomId: "c1", toAtomId: "cl" }, { id: "b3", fromAtomId: "c1", toAtomId: "c2" },
    { id: "b4", fromAtomId: "c2", toAtomId: "c3", order: "double" }, { id: "b5", fromAtomId: "c3", toAtomId: "c4" },
    { id: "b6", fromAtomId: "c4", toAtomId: "o" }, { id: "b7", fromAtomId: "f", toAtomId: "n", order: "hydrogen" }
  ]);
  const atoms: Model3dAtom[] = ["c1", "f", "cl", "c2", "c3", "c4", "o"].map(id => ({
    element: id === "o" ? "O" : id.replace(/\d/, "").toUpperCase().replace("CL", "Cl"), id }));
  atoms.push({ element: "C", parent: 6 }, { element: "N", id: "n" });
  const model = buildModel3dRecord({
    molecule: drawn, atoms, bonds: [[0, 1, "single"], [0, 2, "single"], [0, 3, "single"], [3, 4, "double"], [4, 5, "single"],
      [5, 6, "single"], [6, 7, "single"], [1, 8, "hydrogen"]],
    coords3d: new Array(atoms.length * 3).fill(0).map((_, i) => i / 7), view, updatedAt: "2026-12-25T00:00:00.000Z"
  });
  const base = withModel3d(drawn, model);
  const bond = (molecule: MoleculeObject, id: string, change: object) =>
    ({ ...molecule, bonds: molecule.bonds.map(item => item.id === id ? { ...item, ...change } : item) }) as MoleculeObject;
  const atom = (molecule: MoleculeObject, id: string, change: object) =>
    ({ ...molecule, atoms: molecule.atoms.map(item => item.id === id ? { ...item, ...change } : item) }) as MoleculeObject;
  const turn = (molecule: MoleculeObject, angle: number, scaleX = 1, scaleY = 1) => withAtoms(molecule, item => ({
    x: 300 + scaleX * (item.x * Math.cos(angle) - item.y * Math.sin(angle)),
    y: -40 + scaleY * (item.x * Math.sin(angle) + item.y * Math.cos(angle)) }));

  it("is current as drawn", () => expect(status(base)).toBe("current"));

  const changes: [string, (molecule: MoleculeObject) => MoleculeObject][] = [
    ["an element", m => atom(m, "cl", { element: "Br" })],
    ["a label", m => atom(m, "o", { element: "OEt" })],
    ["what a label stands for", m => atom(m, "o", { labelAsGroup: true })],
    ["a scheme abbreviation", m => atom(m, "o", { schemeAbbreviation: "NaOH" })],
    ["a literal label", m => atom(m, "n", { labelLiteral: true })],
    ["a label's bond side", m => atom(m, "o", { labelBondSide: { side: "left", atomId: "c4" } })],
    ["a group expansion", m => ({ ...m, superatoms: [{ label: "OMe", expandedStructure: "CO", attachmentPoints: [], warnings: [] }] })],
    ["a charge", m => atom(m, "n", { formalCharge: 1 })],
    ["a radical", m => atom(m, "c4", { markRadicals: 1 })],
    ["a stated hydrogen count", m => atom(m, "n", { hydrogenCount: 2 })],
    ["an added atom", m => ({ ...m, atoms: [...m.atoms, { id: "x", element: "C", x: 50, y: 50, formalCharge: 0 }] })],
    ["a removed atom", m => ({ ...m, atoms: m.atoms.filter(item => item.id !== "n"), bonds: m.bonds.filter(item => item.id !== "b7") })],
    ["a bond order", m => bond(m, "b5", { order: "double" })],
    ["a new bond", m => ({ ...m, bonds: [...m.bonds, { id: "b8", fromAtomId: "cl", toAtomId: "c2", order: "single" }] })],
    ["a wedge to a hash", m => bond(m, "b1", { display: { bondStyle: "hashed" } })],
    ["a wedge removed", m => bond(m, "b1", { display: undefined })],
    ["an either mark", m => bond(m, "b4", { stereo: "either" })],
    ["the side of a double bond", m => atom(m, "c4", { x: 10, y: -17 })],
    ["a dative bond", m => bond(m, "b5", { display: { bondStyle: "dashed" } })],
    ["a wavy bond", m => bond(m, "b5", { display: { bondStyle: "wavy" } })],
    ["a mirror image", m => withAtoms(m, item => ({ x: -item.x }))],
    ["a bond of unknown order", m => bond(m, "b6", { order: "unknown" })]
  ];
  it.each(changes)("outdated after %s", (_name, change) => {
    const edited = change(base);
    const read = readModel3d(edited);
    expect(read.status).toBe("outdated");
    expect(read.status === "outdated" && read.reason).toMatch(/changed|unknown/);
    // Nothing rewrote the record; the drawing as it was makes it current again.
    expect(edited.compatibility).toBe(base.compatibility);
    expect(status({ ...edited, atoms: base.atoms, bonds: base.bonds, superatoms: base.superatoms })).toBe("current");
  });

  const harmless: [string, (molecule: MoleculeObject) => MoleculeObject][] = [
    ["an isotope", m => atom(m, "cl", { isotope: 37 })],
    ["a color, a font and a meaningless bond style", m => bond({ ...m, style: { atomColor: "#ff0000", fontFamily: "Serif" } }, "b5",
      { display: { bondStyle: "bold" } })],
    ["a dashed-single bond and a depth weight", m => bond(m, "b5", { display: { bondStyle: "dashed-single", depthWeight: 0.4 } })],
    ["a dashed second line", m => bond(m, "b4", { display: { bondStyle: "dashed-second-line" } })],
    ["a hydrogen bond drawn", m => ({ ...m, bonds: [...m.bonds, { id: "hb", fromAtomId: "cl", toAtomId: "n", order: "hydrogen" }] })],
    ["a hydrogen bond erased", m => ({ ...m, bonds: m.bonds.filter(item => item.id !== "b7") })],
    ["moving", m => withAtoms(m, item => ({ x: item.x + 123.5, y: item.y - 40 }))],
    ["turning", m => turn(m, 1.1)],
    ["turning half way", m => turn(m, Math.PI)],
    ["scaling", m => turn(m, 0, 1.7, 1.7)],
    ["stretching", m => turn(m, 0, 2, 0.6)],
    ["a warning suppressed and a label offset", m => atom(m, "o", { warningSuppressed: true, labelOffset: { x: 3, y: 1 } })],
    ["the object frame", m => ({ ...m, x: 77, y: 88, width: 5, height: 6 })]
  ];
  it.each(harmless)("still current after %s", (_name, change) => {
    expect(status(change(base))).toBe("current");
  });

  it("never current on a different molecule with the same record", () => {
    expect(status(withModel3d(methanol, model))).toBe("outdated");
    expect(status(withModel3d(drawn, methanolModel()))).toBe("outdated");
  });
});
