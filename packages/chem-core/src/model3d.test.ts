import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ChemDraftDocumentSchema as Released111DocumentSchema } from "./__fixtures__/v1.1.1/schemas";
import { signatureCases, signatureMolecule } from "./__fixtures__/model3d/signatureCases";
import { createEmptyDocument, readSerializedDocument, serializeDocument } from "./document";
import { applyPatch } from "./patches";
import { conformerGraphSignature, doubleBondStereoState, legacyConformerGraphSignature } from "./conformerSignature";
import {
  MODEL3D_KEY, MODEL3D_MAX_ATOMS, attachModel3d, buildModel3dRecord, defaultModel3dSettings, model3dDrawingCenter, model3dDrawingTurn, model3dGraphSignature,
  parseModel3dRecord, readModel3d, removeModel3d, renameModel3dAtoms, withModel3d, withoutModel3d,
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

  // Never run: tsc fails here if a read record can be changed.
  it("is read-only by type, all the way down", () => {
    const change = (read: ReturnType<typeof readModel3d>) => {
      if (read.status !== "current") return;
      // @ts-expect-error the record
      read.model.show = "2d";
      // @ts-expect-error a number in a list
      read.model.coords3d[0] = 1;
      // @ts-expect-error a list
      read.model.atoms.push({ element: "H", parent: 0 });
      // @ts-expect-error an atom
      read.model.atoms[0]!.element = "N";
      // @ts-expect-error a bond
      read.model.bonds[0]![2] = "double";
      // @ts-expect-error deep in the view
      read.model.view.offset.x = 1;
      // What is read can still be stored again.
      return withModel3d(methanol, { ...read.model, show: "3d" });
    };
    expect(change).toBeTypeOf("function");
  });

  it("renames the drawn atoms of a record and leaves a damaged one as it is", () => {
    const model = methanolModel();
    const renamed = renameModel3dAtoms(model, id => `new_${id}`) as Model3dRecordV1;
    expect(renamed).toEqual({ ...model, graphSignature: `${model.graphSignature}|renamed`,
      atoms: [{ element: "C", id: "new_c" }, { element: "O", id: "new_o" }, ...model.atoms.slice(2)] });
    expect(model).toEqual(methanolModel());
    for (const damaged of [undefined, null, "text", { ...model, atoms: [null] }, { ...model, show: "4d" }]) {
      expect(renameModel3dAtoms(damaged, id => `new_${id}`)).toBe(damaged);
    }
  });

  it("leaves a renamed record outdated even for the very drawing it was made from, however often renamed", () => {
    const once = renameModel3dAtoms(methanolModel(), id => id) as Model3dRecordV1;
    const twice = renameModel3dAtoms(once, id => id) as Model3dRecordV1;
    expect(twice).toEqual(once);
    expect(readModel3d(withModel3d(methanol, twice))).toEqual({
      status: "outdated", model: twice, reason: "The molecule was joined with another since the 3D model was made." });
  });

  it("names a lost atom shortly, so that even the longest ids stay readable", () => {
    const model = methanolModel(), long = "x".repeat(1000);
    const raw = { ...model, atoms: [{ element: "C", id: long }, { element: "O", id: `${long.slice(1)}y` }, ...model.atoms.slice(2)] };
    const renamed = renameModel3dAtoms(raw, () => undefined) as Model3dRecordV1;
    expect(parseModel3dRecord(renamed).ok).toBe(true);
    expect(renamed.atoms.slice(0, 2).map(atom => atom.id)).toEqual(["\u0000lost0", "\u0000lost1"]);
  });

  it("gives the middle of the drawing from atom positions only", () => {
    expect(model3dDrawingCenter(methanol)).toEqual({ x: 111, y: 100 });
    expect(model3dDrawingCenter({ ...methanol, atoms: [] })).toEqual({ x: 0, y: 0 });
  });
});

describe("the charge halo setting", () => {
  const settingsOf = (record: Model3dRecordV1) => ({ ...record.settings });
  const without = (record: Model3dRecordV1): Model3dRecordV1 => {
    const { chargeHalo: _dropped, ...rest } = record.settings;
    return { ...record, settings: rest };
  };

  it("is missing from a model built as today's version builds one, which reads as before", () => {
    const built = methanolModel();
    expect(Object.hasOwn(built.settings, "chargeHalo")).toBe(false);
    expect(settingsOf(built)).toEqual(defaultModel3dSettings);
    // Exactly the record that the version before stored: the same keys, no more.
    expect(Object.keys(built.settings).sort()).toEqual(["atomLabels", "background", "depthFade", "hydrogens", "look", "perspective", "style"]);
    const molecule = withModel3d(methanol, built);
    expect(readModel3d(molecule)).toEqual({ status: "current", model: built });
    expect(status(withModel3d(methanol, without(built)))).toBe("current");
  });

  it("keeps on and off as they are stored, through save and open", () => {
    for (const chargeHalo of ["on", "off"] as const) {
      const record = buildModel3dRecord({ molecule: methanol, atoms: methanolAtoms, bonds: methanolBonds, coords3d: methanolCoords,
        view, settings: { chargeHalo }, updatedAt: "2026-12-25T00:00:00.000Z" });
      expect(record.settings.chargeHalo).toBe(chargeHalo);
      const saved = serializeDocument(attachModel3d(documentWith(methanol), "mol", record));
      const opened = readSerializedDocument(saved).document.pages[0]!.objects[0] as MoleculeObject;
      expect(readModel3d(opened)).toEqual({ status: "current", model: record });
      expect(parseModel3dRecord(record)).toMatchObject({ ok: true });
    }
  });

  it("refuses any other value, and a record that builds with one", () => {
    const good = methanolModel();
    for (const chargeHalo of ["auto", "ON", "", true, 1, null, {}]) {
      const raw = { ...good, settings: { ...good.settings, chargeHalo } };
      const parsed = parseModel3dRecord(raw);
      expect(parsed.ok, String(chargeHalo)).toBe(false);
      expect(!parsed.ok && parsed.reason).toMatch(/charge halo/);
    }
    expect(() => buildModel3dRecord({ molecule: methanol, atoms: methanolAtoms, bonds: methanolBonds, coords3d: methanolCoords,
      view, settings: { chargeHalo: "some" as never } })).toThrow(/charge halo/);
  });

  it("is skipped, not refused, by a reader that does not know it (checkSettings keeps the entry and checks only its own)", () => {
    // Today's reader accepts a record with an entry it does not name; this reader is that one with one more check.
    const later = { ...methanolModel(), settings: { ...methanolModel().settings, chargeHalo: "off", tint: "blue" } };
    expect(parseModel3dRecord(later).ok).toBe(true);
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
    ["charge halo", { ...good, settings: { ...good.settings, chargeHalo: "auto" } }],
    ["charge halo as a flag", { ...good, settings: { ...good.settings, chargeHalo: true } }],
    ["charge halo null", { ...good, settings: { ...good.settings, chargeHalo: null } }],
    ["zero rotation", { ...good, view: { ...good.view, rotation: { w: 0, x: 0, y: 0, z: 0 } } }],
    ["rotation missing w", { ...good, view: { ...good.view, rotation: { x: 0, y: 0, z: 1 } } }],
    ["negative scale", { ...good, view: { ...good.view, unitsPerAngstrom: -2 } }],
    ["no offset", { ...good, view: { ...good.view, offset: { x: 1 } } }],
    ["engine without name", { ...good, engine: { version: "1" } }],
    ["engine version number", { ...good, engine: { name: "x", version: 1 } }],
    ["no date", { ...good, updatedAt: "yesterday" }],
    ["a date without a time", { ...good, updatedAt: "2026-12-25" }],
    ["a date in words", { ...good, updatedAt: "December 25, 2026 08:00" }],
    ["a day the month does not have", { ...good, updatedAt: "2026-02-30T08:00:00Z" }],
    ["empty signature", { ...good, graphSignature: "" }],
    ["no drawnAt", { ...good, view: { rotation: good.view.rotation, unitsPerAngstrom: 1, offset: good.view.offset } }],
    ["short drawnAt", { ...good, view: { ...good.view, drawnAt: good.view.drawnAt.slice(1) } }],
    ["long drawnAt", { ...good, view: { ...good.view, drawnAt: [...good.view.drawnAt, 0, 0] } }],
    ["drawnAt not finite", { ...good, view: { ...good.view, drawnAt: [null, ...good.view.drawnAt.slice(1)] } }]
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

  it("is outdated for a drawing with a bond of unknown order, even under a matching signature", () => {
    const unknown = bond(base, "b6", { order: "unknown" });
    const read = readModel3d(withModel3d(unknown, { ...model, graphSignature: model3dGraphSignature(unknown) }));
    expect(read.status).toBe("outdated");
    expect(read.status === "outdated" && read.reason).toMatch(/unknown order/);
  });

  it("never current on a different molecule with the same record", () => {
    expect(status(withModel3d(methanol, model))).toBe("outdated");
    expect(status(withModel3d(drawn, methanolModel()))).toBe("outdated");
  });
});

// ── What a record must be to be stored or believed ──────────────────────────

/** A record for `molecule` whose atoms and bonds are exactly the drawing's, changed by `edit`. */
function recordOfDrawing(molecule: MoleculeObject, elements: Record<string, string> = {}) {
  const atoms: Model3dAtom[] = molecule.atoms.map(atom => ({
    element: elements[atom.id] ?? atom.element, id: atom.id, ...(atom.formalCharge ? { formalCharge: atom.formalCharge } : {}) }));
  const index = (id: string) => molecule.atoms.findIndex(atom => atom.id === id);
  const bonds = molecule.bonds.filter(bond => bond.order !== "hydrogen").map(bond =>
    [index(bond.fromAtomId), index(bond.toAtomId), bond.order] as Model3dBond);
  return { molecule, atoms, bonds, coords3d: new Array(atoms.length * 3).fill(0), view };
}

describe("a record must describe the drawing", () => {
  // Cl-C(=O)-O(-) with a ring bond, a dative bond and a methoxy label.
  const molecule = signatureMolecule([
    { id: "c1", element: "C", x: 0, y: 0 }, { id: "cl", element: "Cl", x: -20, y: 10 }, { id: "o1", element: "O", x: 0, y: -22 },
    { id: "o2", element: "O", x: 20, y: 10, formalCharge: -1 }, { id: "me", element: "OMe", x: -20, y: -40 },
    { id: "d", element: "D", x: 40, y: 10 }
  ], [
    { id: "b1", fromAtomId: "c1", toAtomId: "cl" }, { id: "b2", fromAtomId: "c1", toAtomId: "o1", order: "double" },
    { id: "b3", fromAtomId: "c1", toAtomId: "o2" }, { id: "b4", fromAtomId: "o1", toAtomId: "me", order: "aromatic" },
    { id: "b5", fromAtomId: "me", toAtomId: "d", display: { bondStyle: "dashed" } }
  ]);
  const good = recordOfDrawing(molecule, { me: "C" });
  const record = buildModel3dRecord(good);
  const atomAt = (index: number, change: object) => good.atoms.map((atom, i) => i === index ? { ...atom, ...change } as Model3dAtom : atom);
  const bondAt = (index: number, order: Model3dBond[2]) => good.bonds.map((bond, i) => i === index ? [bond[0], bond[1], order] as Model3dBond : bond);
  const damaged: [string, Partial<Pick<typeof good, "atoms" | "bonds">>][] = [
    ["one sodium atom and no bonds", { atoms: [{ element: "Na", id: "c1" }], bonds: [] }],
    ["a drawn atom missing", { atoms: good.atoms.slice(0, 5), bonds: good.bonds.slice(0, 4) }],
    ["a drawn atom only as a parent's child", { atoms: atomAt(5, { id: undefined, parent: 4 }) }],
    ["an atom the drawing lacks", { atoms: [...good.atoms, { element: "C", id: "ghost" }] }],
    ["another element", { atoms: atomAt(1, { element: "Br" }) }],
    ["a lost charge", { atoms: atomAt(3, { formalCharge: 0 }) }],
    ["an added charge", { atoms: atomAt(0, { formalCharge: 1 }) }],
    ["a bond missing", { bonds: good.bonds.slice(1) }],
    ["a bond moved to other atoms", { bonds: [[1, 2, "single"], ...good.bonds.slice(1)] }],
    ["a double bond stored single", { bonds: bondAt(1, "single") }],
    ["a single bond stored double", { bonds: bondAt(0, "double") }],
    ["a single bond stored aromatic", { bonds: bondAt(0, "aromatic") }],
    ["a single bond stored dative", { bonds: bondAt(0, "dative") }],
    ["an aromatic bond stored triple", { bonds: bondAt(3, "triple") }],
    ["a dative bond stored double", { bonds: bondAt(4, "double") }],
    ["a drawn bond stored as a hydrogen bond", { bonds: bondAt(0, "hydrogen") }],
    ["a bond the drawing does not have", { bonds: [...good.bonds, [1, 2, "single"]] }]
  ];
  it.each(damaged)("refuses and disbelieves %s", (_name, change) => {
    expect(() => buildModel3dRecord({ ...good, ...change })).toThrow(RangeError);
    const atoms = change.atoms ?? good.atoms, bonds = change.bonds ?? good.bonds;
    const drawnAt = atoms.flatMap(atom => atom.id === undefined ? [] : [0, 0]);
    // Signed for this very drawing, so nothing but the description check can tell.
    const read = readModel3d(withModel3d(molecule, { ...record, atoms, bonds, coords3d: new Array(atoms.length * 3).fill(0),
      view: { ...record.view, drawnAt } }));
    expect(read.status).toBe("unreadable");
    expect(read.status === "unreadable" && read.reason).toMatch(/damaged/);
  });

  const accepted: [string, Partial<Pick<typeof good, "atoms" | "bonds">>][] = [
    ["the drawing as it is", {}],
    ["D written as H or T", { atoms: atomAt(5, { element: "H" }) }],
    ["any element for a label", { atoms: atomAt(4, { element: "N", formalCharge: 1 }) }],
    ["an aromatic bond written single", { bonds: bondAt(3, "single") }],
    ["an aromatic bond written double", { bonds: bondAt(3, "double") }],
    ["a dative bond written dative", { bonds: bondAt(4, "dative") }],
    ["a hydrogen bond of the model's own", { bonds: [...good.bonds, [1, 2, "hydrogen"]] }]
  ];
  it.each(accepted)("accepts %s", (_name, change) => {
    const model = buildModel3dRecord({ ...good, ...change });
    expect(readModel3d(withModel3d(molecule, model)).status).toBe("current");
  });

  it("tells a typed group label from the element it spells", () => {
    const pair = (atom: object, bonded: boolean) => signatureMolecule(
      [{ id: "c", element: "C", x: 0, y: 0 }, { id: "x", element: "Ac", x: 20, y: 0, ...atom }],
      bonded ? [{ id: "b", fromAtomId: "c", toAtomId: "x" }] : []);
    const asCarbon = (drawing: MoleculeObject) => () => buildModel3dRecord(recordOfDrawing(drawing, { x: "C" }));
    expect(asCarbon(pair({ labelLiteral: true }, true))).not.toThrow(); // acetyl
    expect(asCarbon(pair({ labelLiteral: true, labelAsGroup: true, formalCharge: 0 }, false))).not.toThrow();
    expect(asCarbon(pair({ labelLiteral: true }, false))).toThrow(/element or charge/); // actinium
    expect(asCarbon(pair({}, true))).toThrow(/element or charge/);
  });
});

describe("storing never changes the drawing", () => {
  // A count stated on an aromatic bond outside a ring, as an opened file can hold it (adding drops it).
  const hinted = signatureMolecule(
    [{ id: "a", element: "C", x: 0, y: 0, hydrogenCount: 2 }, { id: "b", element: "C", x: 20, y: 0 }],
    [{ id: "ab", fromAtomId: "a", toAtomId: "b", order: "aromatic" }]);
  const drawing = (document: ChemDraftDocument) => {
    const { atoms, bonds } = document.pages[0]!.objects[0] as MoleculeObject;
    return { atoms, bonds };
  };
  const count = (document: ChemDraftDocument) => drawing(document).atoms[0]!.hydrogenCount;

  it("attach and remove leave atoms, bonds and a stated hydrogen count alone", () => {
    const document = documentWith(hinted);
    const attached = attachModel3d(document, "mol", buildModel3dRecord(recordOfDrawing(hinted)));
    expect(count(attached)).toBe(2);
    expect(drawing(attached)).toEqual(drawing(document));
    expect(readModel3d(attached.pages[0]!.objects[0] as MoleculeObject).status).toBe("current");
    const removed = removeModel3d(attached, "mol");
    expect(drawing(removed)).toEqual(drawing(document));
  });

  it.each([
    ["a color", { style: { atomColor: "#ff0000" } }],
    ["compatibility", { compatibility: { warnings: [], unknown: { note: 1 } } }],
    ["the structure text", { structure: "CC" }],
    ["a move", { x: 40, y: 3 }]
  ])("a change of %s keeps the count", (_name, changes) => {
    expect(count(applyPatch(documentWith(hinted), { op: "updateObject", objectId: "mol", changes }))).toBe(2);
  });

  it.each(["atoms", "bonds"] as const)("a change of %s still drops it", key => {
    const changed = applyPatch(documentWith(hinted), { op: "updateObject", objectId: "mol", changes: { [key]: hinted[key] } });
    expect(count(changed)).toBeUndefined();
  });

  it("writes nothing when another object with the id comes first", () => {
    const molecule = { ...methanol, id: "x" };
    const plus = { id: "x", type: "plus", x: 0, y: 0, width: 10, height: 10, rotation: 0, style: {} } as const;
    const base = createEmptyDocument({ now: "2026-12-25T00:00:00.000Z" });
    const page = base.pages[0]!;
    const twoPages = (first: object, second: object) => ({ ...base,
      pages: [{ ...page, objects: [first] }, { ...page, id: "page_2", objects: [second] }] }) as ChemDraftDocument;
    const hidden = twoPages(plus, molecule);
    expect(attachModel3d(hidden, "x", methanolModel(molecule))).toBe(hidden);
    const stored = twoPages(plus, withModel3d(molecule, methanolModel(molecule)));
    expect(removeModel3d(stored, "x")).toBe(stored);
    const found = attachModel3d(twoPages(molecule, plus), "x", methanolModel(molecule));
    expect(readModel3d(found.pages[0]!.objects[0] as MoleculeObject).status).toBe("current");
    expect(found.pages[1]!.objects[0]).toEqual(plus);
  });
});

describe("the model's own part of the signature", () => {
  it("treats compatibility without an unknown bag as having no flat drawing", () => {
    const inMemory = { ...methanol, compatibility: { warnings: [] } } as unknown as MoleculeObject;
    expect(model3dGraphSignature(inMemory)).toBe(model3dGraphSignature(methanol));
  });

  const own = (molecule: MoleculeObject) => model3dGraphSignature(molecule).slice(conformerGraphSignature(molecule).length);
  const atoms = ["a", "b>c", "a>b", "c"].map((id, i) => ({ id, element: "C", x: i * 20, y: 0 }));
  const bonded = (fromAtomId: string, toAtomId: string) => signatureMolecule(atoms, [{ id: "bond", fromAtomId, toAtomId }]);

  it("tells apart structures the joined text cannot", () => {
    const first = bonded("a", "b>c"), second = bonded("a>b", "c");
    expect(conformerGraphSignature(first)).toBe(conformerGraphSignature(second));
    expect(model3dGraphSignature(first)).not.toBe(model3dGraphSignature(second));
  });

  const grouped = signatureMolecule(
    [{ id: "c", element: "C", x: 0, y: 0 }, { id: "o", element: "OMe", x: 20, y: 0 }], [{ id: "b", fromAtomId: "c", toAtomId: "o" }],
    { superatoms: [{ label: "OMe", atomIds: ["o"], attachmentPoints: [{ kind: "atom", objectId: "mol", atomId: "o" }], warnings: [] }] });
  const withPoint = (point: object) => ({ ...grouped, superatoms: [{ ...grouped.superatoms[0]!, attachmentPoints: [point] }] }) as MoleculeObject;

  it("holds the attachment points, but not the object's own id or a page position", () => {
    expect(own(withPoint({ kind: "atom", objectId: "mol", atomId: "c" }))).not.toBe(own(grouped));
    expect(own(withPoint({ kind: "atom", objectId: "copy", atomId: "o", point: { x: 9, y: 9 } }))).toBe(own(grouped));
  });

  it("holds the bond an attachment point is on", () => {
    const onBond = (bondId?: string) => own(withPoint({ kind: "bond", objectId: "mol", bondId }));
    expect(onBond("b")).not.toBe(onBond("other"));
    expect(onBond("b")).not.toBe(onBond());
  });

  it("holds whether a closed CDXML group is mirrored, and which", () => {
    const closed = (change: object) => ({ ...methanol, compatibility: { warnings: [], unknown: { cdxmlAbbreviations: [
      { atomIds: ["o"], expanded: false, source: { name: "n", attrs: {}, kids: [{ name: "fragment" }] }, ...change }] } } });
    expect(own(closed({ mirrored: true }))).not.toBe(own(closed({})));
    expect(own(closed({ atomIds: ["c"] }))).not.toBe(own(closed({})));
    expect(own(closed({ superatomIndex: 0 }))).not.toBe(own(closed({})));
    // Positions kept with the record are not part of it.
    expect(own(closed({ outside: { at: [1, 2] } }))).toBe(own(closed({})));
  });
});

describe("how the drawing has turned since the model was stored", () => {
  const molecule = signatureMolecule(
    [{ id: "a", element: "C", x: 100, y: 100 }, { id: "b", element: "C", x: 130, y: 100 }, { id: "c", element: "C", x: 130, y: 60 }],
    [{ id: "ab", fromAtomId: "a", toAtomId: "b" }, { id: "bc", fromAtomId: "b", toAtomId: "c" }]);
  const model = buildModel3dRecord(recordOfDrawing(molecule));
  const mapped = (map: (x: number, y: number) => [number, number]) => withAtoms(molecule, atom => {
    const [x, y] = map(atom.x, atom.y);
    return { x, y };
  });
  const expectTurn = (now: MoleculeObject, [w, x, y, z]: number[], scale: number) => {
    const turn = model3dDrawingTurn(model, now);
    [turn.rotation.w, turn.rotation.x, turn.rotation.y, turn.rotation.z].forEach((value, i) => expect(value).toBeCloseTo([w, x, y, z][i]!, 3));
    expect(turn.scale).toBeCloseTo(scale, 3);
  };
  const half = Math.SQRT1_2;

  it("stores where the drawn atoms stood, from the middle of the drawing", () => {
    expect(model.view.drawnAt).toEqual([-20, 13.33, 10, 13.33, 10, -26.67]);
  });

  it("is exactly nothing for an unmoved or only moved drawing", () => {
    for (const now of [molecule, mapped((x, y) => [x + 0.123456, y - 7001.7])]) {
      expect(model3dDrawingTurn(model, now)).toEqual({ rotation: { w: 1, x: 0, y: 0, z: 0 }, scale: 1 });
    }
  });

  it("turns about the viewing axis", () => {
    // A quarter turn clockwise on the page (y down) is a negative turn in the model frame.
    expectTurn(mapped((x, y) => [-y, x]), [half, 0, 0, -half], 1);
    expectTurn(mapped((x, y) => [y * 2, -x * 2]), [half, 0, 0, half], 2);
  });

  it("flips by a half turn about an axis in the page", () => {
    expectTurn(mapped((x, y) => [-x, y]), [0, 0, 1, 0], 1);
    expectTurn(mapped((x, y) => [x, -y]), [0, 1, 0, 0], 1);
  });

  it("gives one factor for an unequal stretch", () => {
    const turn = model3dDrawingTurn(model, mapped((x, y) => [x * 1.5, y * 0.8]));
    expect(turn.scale).toBeGreaterThan(0.8);
    expect(turn.scale).toBeLessThan(1.5);
    expect(turn.rotation.w).toBeGreaterThan(0.95);
  });

  it("fits each remaining atom to its own stored place after a drawn atom was deleted", () => {
    const rest = mapped((x, y) => [-y, x]);
    expectTurn({ ...rest, atoms: rest.atoms.slice(1) }, [half, 0, 0, -half], 1);
  });

  it("notices a turn that moves atoms by less than a page unit", () => {
    const angle = 2 * Math.PI / 180;
    const now = mapped((x, y) => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)]);
    expectTurn(now, [Math.cos(angle / 2), 0, 0, -Math.sin(angle / 2)], 1);
  });

  const drawing = (points: [number, number][]) => signatureMolecule(
    points.map(([x, y], i) => ({ id: `p${i}`, element: "C", x, y })), []);

  // Turned, a line fits a flip as well as a turn but for rounding noise, which differs with the angle.
  it.each([
    ["two atoms", [[100, 100], [130, 117]]],
    ["collinear atoms", [[100, 100], [120, 110], [150, 125]]]
  ] as [string, [number, number][]][])("turns, never flips, %s", (_name, points) => {
    const line = drawing(points);
    const stored = buildModel3dRecord(recordOfDrawing(line));
    for (let degrees = 7; degrees < 180; degrees += 7) {
      const angle = degrees * Math.PI / 180;
      const turn = model3dDrawingTurn(stored, withAtoms(line, atom => ({
        x: atom.x * Math.cos(angle) - atom.y * Math.sin(angle), y: atom.x * Math.sin(angle) + atom.y * Math.cos(angle) })));
      expect([turn.rotation.x, turn.rotation.y], `${degrees} degrees`).toEqual([0, 0]);
      expect(turn.rotation.w, `${degrees} degrees`).toBeCloseTo(Math.cos(angle / 2), 3);
    }
  });

  it("flips for an atom dragged across the line of the other two, not for one nudged across a near line", () => {
    const bent = (height: number) => drawing([[70, 100], [100, 100 - height], [130, 100]]);
    const turn = (height: number) => model3dDrawingTurn(buildModel3dRecord(recordOfDrawing(bent(height))), bent(-height)).rotation;
    expect(turn(0.2)).toEqual({ w: 1, x: 0, y: 0, z: 0 });
    expect(turn(20).w).toBeCloseTo(0, 3);
    expect(turn(20).x).toBeCloseTo(1, 3);
  });

  it("gives nothing for a fit without meaning", () => {
    // Four corners of a square, then opposite corners together: no turn and no flip matches at all.
    const square = drawing([[120, 100], [100, 80], [80, 100], [100, 120]]);
    const folded = drawing([[110, 100], [90, 100], [110, 100], [90, 100]]);
    expect(model3dDrawingTurn(buildModel3dRecord(recordOfDrawing(square)), folded))
      .toEqual({ rotation: { w: 1, x: 0, y: 0, z: 0 }, scale: 1 });
  });

  it("gives nothing when there is nothing to fit", () => {
    const none = { rotation: { w: 1, x: 0, y: 0, z: 0 }, scale: 1 };
    expect(model3dDrawingTurn(model, { ...methanol, atoms: [] })).toEqual(none);
    expect(model3dDrawingTurn(model, { ...molecule, atoms: molecule.atoms.slice(0, 1).map(atom => ({ ...atom, x: 9 })) })).toEqual(none);
    expect(model3dDrawingTurn(model, mapped(() => [5, 5]))).toEqual(none);
  });
});

describe("what is stored is the record's own", () => {
  it("shares no memory with the caller", () => {
    const extra = { surface: { kind: "vdw" } };
    const built = buildModel3dRecord({ ...recordOfDrawing(methanol), extra });
    extra.surface.kind = "changed";
    expect(built.surface).toEqual({ kind: "vdw" });
    const model = methanolModel();
    const document = attachModel3d(documentWith(methanol), "mol", model);
    model.coords3d[0] = 99;
    model.view.offset.x = 99;
    expect(readModel3d(document.pages[0]!.objects[0] as MoleculeObject)).toEqual({ status: "current", model: methanolModel() });
  });

  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  it.each([
    ["a BigInt", { extra: { n: 1n } }],
    ["a function", { extra: { f: () => 1 } }],
    ["a cycle", { extra: { cycle } }],
    ["a BigInt coordinate", { coords3d: [1n, 0, 0, 0, 0, 0] as unknown as number[] }],
    ["a BigInt setting", { settings: { style: 1n } as never }],
    ["a function in the engine", { engine: { name: "x", run: () => 1 } as never }],
    ["a Map", { extra: { map: new Map([["a", 1]]) } }],
    ["a Set", { extra: { list: [new Set([1])] } }],
    ["an undefined array entry", { extra: { list: [1, undefined] } }],
    ["a RegExp", { extra: { pattern: /a/ } }],
    ["a WeakMap", { extra: { map: new WeakMap() } }],
    ["a typed array", { extra: { values: new Float32Array([1]) } }],
    ["a Date", { extra: { at: new Date(0) } }],
    ["a boxed number", { extra: { n: Object(1) } }],
    ["a symbol", { extra: { s: Symbol("s") } }],
    ["an endless number", { extra: { n: Infinity } }],
    ["an object with its own toJSON", { extra: { o: { toJSON: () => 1 } } }],
    ["a hole in an array", { extra: { list: new Array(2) } }]
  ])("the builder refuses %s with a RangeError", (_name, change) => {
    expect(() => buildModel3dRecord({ ...recordOfDrawing(methanol), ...change })).toThrow(RangeError);
  });

  it("stores every plain value, a null prototype included", () => {
    const extra = { a: null, b: true, c: "text", d: -1.5, e: [{ f: 0 }], g: Object.assign(Object.create(null), { h: 1 }) };
    expect(buildModel3dRecord({ ...recordOfDrawing(methanol), extra })).toMatchObject({ ...extra, g: { h: 1 } });
  });

  it("stores a key left undefined, which JSON loses nothing by dropping", () => {
    expect(buildModel3dRecord({ ...recordOfDrawing(methanol), extra: { later: undefined } })).not.toHaveProperty("later");
  });

  it("quotes at most 80 characters of a stored value", () => {
    const good = methanolModel(), long = "x".repeat(5000);
    for (const raw of [{ ...good, kind: long }, { ...good, show: long }, { ...good, show: [long] },
      { ...good, settings: { ...good.settings, style: long } }, { ...good, bonds: [[0, 1, long]] },
      { ...good, atoms: [{ element: "C", id: long.slice(0, 900) }, { element: "C", id: long.slice(0, 900) }] }]) {
      const read = parseModel3dRecord(raw);
      expect(!read.ok && read.reason.length).toBeLessThan(160);
    }
    expect(() => buildModel3dRecord({ ...recordOfDrawing(methanol), atoms: [{ element: "C", id: long }] , bonds: [], coords3d: [0, 0, 0] }))
      .toThrow(/^.{0,200}$/);
  });

  it("never throws when reaching into the metadata does", () => {
    const boom = () => { throw new Error("boom"); };
    const getter = Object.defineProperty({ ...methanol }, "compatibility", { get: boom });
    const proxy = { ...methanol, compatibility: { warnings: [], unknown: new Proxy({}, { getOwnPropertyDescriptor: boom }) } };
    for (const molecule of [getter, proxy]) expect(readModel3d(molecule).status).toBe("unreadable");
  });
});
