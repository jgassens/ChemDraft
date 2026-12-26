// A plugin or an assistant that writes to a tilted molecule. Moving its atoms is what a drag on the canvas is: the
// molecule stays what was drawn before the tilt. A write that edits the chemistry edits that drawing too, and is
// checked as on a flat molecule.
import { describe, expect, it } from "vitest";
import { applyPatch, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { flatDrawingKey, isTilted, moleculeBeforeTilt } from "@chemdraft/document-workflow-core";
import { ProposedDocumentPatchSchema, type NormalizedProposedDocumentPatch } from "@chemdraft/plugin-api";
import { normalizeCommittedDocument } from "../documentWorkflow";
import { drawing, moleculeOf, tiltedTo } from "../testSupport/tiltDrawings";
import { refreshPluginPatchChemistry } from "./applyPluginDocumentPatch";
import { verifyNormalizedWrite } from "./requestWrites/normalizedWrite";
import { desktopWriteInspectionContext, inspectMolecule } from "./requestWrites/structureIdentity";

const start = normalizeCommittedDocument(tiltedTo(drawing("wedge"), 0, 120));
const { id, atoms, compatibility } = moleculeOf(start);
const written = (changes: Partial<MoleculeObject>): ChemDraftDocument => applyPatch(start, { op: "updateObject", objectId: id, changes });
const request = (changes: Partial<MoleculeObject>) => verifyNormalizedWrite(desktopWriteInspectionContext(), start, written(changes), new Set([id]));
/** An ordinary command's write: undefined when nothing needed a check. */
const command = async (changes: Partial<MoleculeObject>) => {
  const patch = ProposedDocumentPatchSchema.parse({ reason: "Edit", patch: { op: "updateObject", objectId: id, changes } }) as NormalizedProposedDocumentPatch;
  const draft = applyPatch(start, patch.patch);
  return normalizeCommittedDocument(await refreshPluginPatchChemistry(start, draft, patch, [id]) ?? draft);
};
const flatPlaces = (molecule: MoleculeObject) => {
  const flat = moleculeBeforeTilt(molecule).atoms;
  return flat.map(({ x, y }) => [Number((x - flat[0]!.x).toFixed(3)), Number((y - flat[0]!.y).toFixed(3))]);
};
const recordWith = (change: (record: { atoms: Record<string, [number, number]>; seen: string }) => object) => ({ compatibility: { ...compatibility!,
  unknown: { ...compatibility!.unknown, [flatDrawingKey]: change(compatibility!.unknown[flatDrawingKey] as never) } } });

describe.each([["a request", request], ["a command", command]] as const)("%s", (_name, write) => {
  it.each<[string, Partial<MoleculeObject>]>([
    ["moves the molecule", { atoms: atoms.map((atom) => ({ ...atom, x: atom.x + 40, y: atom.y - 25 })) }],
    ["moves one atom", { atoms: atoms.map((atom, index) => index === 3 ? { ...atom, x: atom.x - 5 } : atom) }],
    ["colors it", { style: { ...moleculeOf(start).style, bondColor: "#123456" } }]
  ])("%s: it stays what was drawn", async (_what, changes) => {
    const after = moleculeOf(await write(changes));
    expect(isTilted(after)).toBe(true);
    expect(flatPlaces(after)).toEqual(flatPlaces(moleculeOf(start)));
  }, 30_000);

  it("cannot turn the molecule into its mirror image through the stored drawing", async () => {
    await expect(write(recordWith((record) => ({ ...record, atoms: Object.fromEntries(Object.entries(record.atoms).map(([atom, [x, y]]) => [atom, [-x, y]])) }))))
      .rejects.toThrow();
  }, 30_000);
});

// At X 20 the picture still reads as meant, so a write that moves atoms is checked as one on a flat molecule is.
describe.each([["a request", /would change the chemistry/], ["a command", /how the tilted molecule reads|would read/]] as const)("%s", (name, message) => {
  const near = normalizeCommittedDocument(tiltedTo(drawing("wedge"), 20, 0));
  const molecule = moleculeOf(near);
  const mirrored: Partial<MoleculeObject> = { atoms: molecule.atoms.map((atom) => ({ ...atom, x: 200 - atom.x })) };
  const write = async () => {
    if (name === "a request") {
      const next = applyPatch(near, { op: "updateObject", objectId: molecule.id, changes: mirrored });
      return verifyNormalizedWrite(desktopWriteInspectionContext(), near, next, new Set([molecule.id]));
    }
    const patch = ProposedDocumentPatchSchema.parse({ reason: "Edit", patch: { op: "updateObject", objectId: molecule.id, changes: mirrored } }) as NormalizedProposedDocumentPatch;
    return refreshPluginPatchChemistry(near, applyPatch(near, patch.patch), patch, [molecule.id]);
  };

  it("cannot mirror the picture of a molecule that reads as meant", async () => {
    await expect(write()).rejects.toThrow(message);
  }, 30_000);
});

// Cl made Br and one more carbon on the methyl. The stored text a plugin reads back is the drawing's, not the picture's.
it.each([["a request"], ["a command"]])("%s that edits the chemistry edits what was drawn before the tilt", async (name) => {
  const grown = ({ atoms, bonds }: MoleculeObject): Partial<MoleculeObject> => ({
    atoms: [...atoms.map((atom) => atom.element === "Cl" ? { ...atom, element: "Br" } : atom), { ...atoms[3]!, id: "new", x: atoms[3]!.x + (atoms[3]!.x - atoms[0]!.x), y: atoms[3]!.y + 8 }],
    bonds: [...bonds, { id: "newBond", fromAtomId: atoms[3]!.id, toAtomId: "new", order: "single" }]
  });
  const context = desktopWriteInspectionContext(), identity = async (molecule: MoleculeObject) => (await inspectMolecule(context, molecule)).identitySmiles;
  const write = async (document: ChemDraftDocument, expected?: string) => {
    const patch = ProposedDocumentPatchSchema.parse({ reason: "Edit", patch: { op: "updateObject", objectId: id, changes: grown(moleculeOf(document)) } }) as NormalizedProposedDocumentPatch;
    const draft = applyPatch(document, patch.patch);
    return moleculeOf(name === "a request" ? await verifyNormalizedWrite(context, document, draft, new Set([id]), new Map([[id, expected!]]))
      : normalizeCommittedDocument(await refreshPluginPatchChemistry(document, draft, patch, [id]) ?? draft));
  };
  const flat = drawing("wedge");
  const expected = await identity({ ...moleculeOf(flat), ...grown(moleculeOf(flat)) });
  const [onFlat, onTilted] = [await write(flat, expected), await write(start, expected)];
  expect(isTilted(onTilted)).toBe(true);
  expect(expected).toMatch(/@/);
  expect([await identity(onFlat), await identity(onTilted)]).toEqual([expected, expected]);
  expect(onTilted.chemistry!.stereochemistry).toEqual(onFlat.chemistry!.stereochemistry);
  expect(flatPlaces(onTilted).slice(0, 4)).toEqual(flatPlaces(moleculeOf(start)));
}, 30_000);

// Every atom written back on a new id leaves nothing of the flat drawing to keep, and the picture would be what is meant.
// The request path refuses it earlier, in words of its own.
it.each([["a request", request, /there would change its atom count or charges/], ["a command", command, /^Plugin write refused: the drawing from before the tilt would be lost\.$/]] as const)(
  "%s cannot write the same atoms on new ids", async (_name, write, message) => {
  const renamed = (atom: string) => `${atom}-again`, { bonds } = moleculeOf(start);
  await expect(write({ atoms: atoms.map((atom) => ({ ...atom, id: renamed(atom.id) })),
    bonds: bonds.map((bond) => ({ ...bond, fromAtomId: renamed(bond.fromAtomId), toAtomId: renamed(bond.toAtomId) })) })).rejects.toThrow(message);
}, 30_000);

it.each([["a request"], ["a command"]])("%s with a bond to a missing atom is refused as on a flat molecule", async (name) => {
  const context = desktopWriteInspectionContext();
  const refusal = async (document: ChemDraftDocument) => {
    const { atoms, bonds } = moleculeOf(document);
    const patch = ProposedDocumentPatchSchema.parse({ reason: "Edit", patch: { op: "updateObject", objectId: id,
      changes: { bonds: [...bonds, { id: "dangling", fromAtomId: atoms[3]!.id, toAtomId: "gone", order: "single" }] } } }) as NormalizedProposedDocumentPatch;
    try {
      const draft = applyPatch(document, patch.patch);
      await (name === "a request" ? verifyNormalizedWrite(context, document, draft, new Set([id])) : refreshPluginPatchChemistry(document, draft, patch, [id]));
    } catch (error) {
      return { type: (error as Error).constructor.name, message: (error as Error).message };
    }
    return undefined;
  };
  const onFlat = await refusal(drawing("wedge"));
  expect(onFlat).toBeDefined();
  expect(await refusal(start)).toEqual(onFlat);
}, 30_000);

// At Y 90 every atom stands on one line, which a reader reads differently once it is turned: the picture check must not ask.
it.each([["a request"], ["a command"]])("%s turns a molecule tilted to exactly 90 degrees", async (name) => {
  const edgeOn = normalizeCommittedDocument(tiltedTo(drawing("wedge"), 0, 90)), molecule = moleculeOf(edgeOn);
  const [pivot] = molecule.atoms;
  const turned = { atoms: molecule.atoms.map((atom) => ({ ...atom, x: pivot!.x - (atom.y - pivot!.y), y: pivot!.y + (atom.x - pivot!.x) })) };
  const patch = ProposedDocumentPatchSchema.parse({ reason: "Turn", patch: { op: "updateObject", objectId: molecule.id, changes: turned } }) as NormalizedProposedDocumentPatch;
  const draft = applyPatch(edgeOn, patch.patch);
  await (name === "a request" ? verifyNormalizedWrite(desktopWriteInspectionContext(), edgeOn, draft, new Set([molecule.id]))
    : refreshPluginPatchChemistry(edgeOn, draft, patch, [molecule.id]));
}, 30_000);
