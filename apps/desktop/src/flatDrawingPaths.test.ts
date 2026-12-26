// The drawing from before the first tilt, through everything that moves, copies, joins, cuts or edits a tilted molecule.
//
// Each row starts from one tilted so far over that its picture reads as the mirror image, so a path that loses the
// drawing, or forgets to mirror it, changes what the molecule means.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { applyPatch, serializeDocument, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import {
  FLAT_DRAWING_DROPPED_CODE, applyDocumentStyle, applyMoleculeTargetBondLength, flatDrawingKey, isTilted, moleculeBeforeTilt, moleculeSmiles,
  readTiltedPicture
} from "@chemdraft/document-workflow-core";
import * as oclReaders from "@chemdraft/ocl-adapter";
import { assertConstrainedLayoutIdentity, perceiveDoubleBondStereoFromMolfile, perceiveStereoCentersFromMolfile, relayoutMolfile2D } from "@chemdraft/ocl-adapter";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { computeDrawnStereoReading, computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { installRealRdkitModuleLoader } from "@chemdraft/rdkit-adapter/testing";
import { loadCleanUpStereoReader, type CleanUpSkip, type CleanUpStereoReader } from "./cleanUpStereoGuard";
import {
  PRESERVE_CHEMISTRY, flipChemistry, loadCommitStereoEngine, policyChemistryRefusals, tiltChemistry, tiltedPictureChanges, type CommitChemistryPolicy,
  type CommitStereoEngine
} from "./commitChemistryGuard";
import { createDocumentFileSave } from "./documentFileFormats";
import * as w from "./documentWorkflow";
import { Spin3dStereoReference } from "./interaction/spin3dStereo";
import { serializeEngine3dMolfile } from "./engine3dSidecar";
import { DOUBLE, DRAWINGS, HASH, WEDGE, cdxmlPage, drawing, line, moleculeOf, moleculesOf, node, opened, pictureSmiles, tiltedPart, tiltedTo } from "./testSupport/tiltDrawings";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
let engine: CommitStereoEngine, reader: CleanUpStereoReader;
beforeAll(async () => {
  installRealRdkitModuleLoader();
  engine = (await loadCommitStereoEngine())!;
  reader = (await loadCleanUpStereoReader())!;
  expect([engine, reader]).not.toContain(undefined);
});
afterAll(() => resetRdkitForTesting());
afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)));

type Change = (document: ChemDraftDocument) => ChemDraftDocument | Promise<ChemDraftDocument>;
const norm = w.normalizeCommittedDocument;
/** MainWindow's commit of an operation: marks go with their atoms, then normalization. */
const commit = (before: ChemDraftDocument, next: ChemDraftDocument) => norm(w.carryElectronMarksWithMovedAtoms(before, next, PRESERVE_CHEMISTRY));
/** What the molecule means: the SMILES Copy As writes. */
const meaning = (molecule: MoleculeObject) => moleculeSmiles(molecule, 0, [], computeStructureIdentifiers);
const selected = (document: ChemDraftDocument, ...ids: string[]): ChemDraftDocument =>
  ({ ...document, selection: { ...document.selection, objectIds: ids.length ? ids : [moleculeOf(document).id] } });
const parts = (document: ChemDraftDocument, ...atomIndices: number[]) => {
  const { id, atoms, bonds } = moleculeOf(document), atomIds = atomIndices.map((index) => atoms[index]!.id);
  return { objectId: id, kind: "parts" as const, atomIds, bondIds: bonds.filter((bond) => atomIds.includes(bond.fromAtomId) && atomIds.includes(bond.toAtomId)).map((bond) => bond.id) };
};
const centerOf = (document: ChemDraftDocument) => w.nativeMoleculeCenter(moleculeOf(document));
/** What the commit funnel would say of the step from `before` to `next` under `policy`. */
const refusals = (before: ChemDraftDocument, next: ChemDraftDocument, policy: CommitChemistryPolicy = PRESERVE_CHEMISTRY) =>
  policyChemistryRefusals(policy, { before, next, after: commit(before, next), normalize: w.committedNormalForm,
    markAtoms: w.committedElectronMarkAtoms, stereoEngine: engine });

const FLAT = "C[C@H](F)Cl", MIRROR = "C[C@@H](F)Cl";
/** Drawn FLAT (a wedge), tilted by Y 120: the picture reads MIRROR. */
const overturned = () => norm(tiltedTo(drawing("wedge"), 0, 120));

it("the drawing these tests start from", async () => {
  const flat = drawing("wedge"), start = overturned();
  const [drawn, shown] = [await pictureSmiles(flat), await pictureSmiles(start)];
  expect([drawn, shown].sort()).toEqual([MIRROR, FLAT].sort());
  expect(await meaning(moleculeOf(flat))).toBe(drawn);
  expect(await meaning(moleculeOf(start))).toBe(drawn);
  expect(isTilted(moleculeOf(start))).toBe(true);
});

describe("an operation that keeps the chemistry", () => {
  const rows: [string, Change, "same" | "mirror image"][] = [
    ["move", (d) => w.moveDocumentObjects(d, [moleculeOf(d).id], 40, 25), "same"],
    ["move of a part, or a drag of one atom", (d) => w.moveNativeMoleculeParts(d, parts(d, 3), { x: -6, y: 3 }), "same"],
    ["turn in the page", (d) => w.rotateNativeMoleculeObjectAroundPoint(d, moleculeOf(d).id, centerOf(d), 35), "same"],
    ["turn of a part", (d) => w.rotateNativeMoleculeParts(d, parts(d, 0, 1), 20), "same"],
    ["resize", (d) => w.scaleDocumentObjectsAroundPoint(d, [moleculeOf(d).id], centerOf(d), 0.5, 0.5), "same"],
    ["stretch", (d) => w.scaleDocumentObjectsAroundPoint(d, [moleculeOf(d).id], centerOf(d), 1.6, 0.6), "same"],
    ["resize of a part", (d) => w.resizeNativeMoleculeParts(d, parts(d, 0, 1), { x: 1.5, y: 1.5 }), "same"],
    ["Flip Horizontal", (d) => w.flipSelectedDocumentObjects(selected(d), "horizontal"), "mirror image"],
    ["Flip Vertical", (d) => w.flipSelectedDocumentObjects(selected(d), "vertical"), "mirror image"],
    ["Flip twice", (d) => w.flipSelectedDocumentObjects(selected(w.flipSelectedDocumentObjects(selected(d), "vertical")), "horizontal"), "same"],
    ["a second tilt", (d) => tiltedTo(d, 40, 100), "same"],
    ["a tilt of a part", (d) => tiltedPart(d, [0, 1], 30, 20), "same"],
    ["a new bond length", (d) => applyMoleculeTargetBondLength(d, [moleculeOf(d).id], 40), "same"],
    ["the bond length of one bond", (d) => w.applyMoleculeTargetBondLengthToBonds(d, [{ objectId: moleculeOf(d).id, bondId: moleculeOf(d).bonds[0]!.id }], 40), "same"],
    ["the document style", (d) => applyDocumentStyle(d), "same"],
    ["another page size", (d) => w.setDocumentPageSize(d, "a4"), "same"],
    ["a turned page", (d) => w.setDocumentPageOrientation(d, "landscape"), "same"],
    ["everything on the page moved", (d) => w.translateDocumentPage(d, d.pages[0]!.id, 30, 20), "same"]
  ];
  // The picture of this start is misread at its one center, which carries the (!): nothing done there is refused.
  it.each(rows)("%s: the drawing stays the molecule's, and nothing is refused", async (name, change, means) => {
    const start = overturned(), flat = await pictureSmiles(drawing("wedge"));
    const next = await change(start), after = commit(start, next), molecule = moleculeOf(after);
    expect(after).not.toBe(start);
    expect(refusals(start, next, name.startsWith("Flip") ? flipChemistry() : PRESERVE_CHEMISTRY)).toEqual([]);
    expect(isTilted(molecule)).toBe(true);
    expect(await meaning(molecule)).toBe(means === "same" ? flat : flat === FLAT ? MIRROR : FLAT);
    // Also after it was saved and opened, which asks whether the picture is the one last seen.
    const reopened = w.openNativeDocument(serializeDocument(after));
    expect(reopened.warnings.map(({ code }) => code)).not.toContain(FLAT_DRAWING_DROPPED_CODE);
    expect(await meaning(moleculeOf(reopened.document!))).toBe(await meaning(molecule));
  });

  it("Align and Distribute of several molecules", async () => {
    const [first, ...others] = [0, 60, 150].map((dx) => DRAWINGS.wedge.replace(/ p="(\S+) (\S+)"/g, (_all, x: string, y: string) => ` p="${Number(x) + dx} ${Number(y) + dx / 2}"`));
    let document = opened(cdxmlPage(first!, ...others));
    const flat = await meaning(moleculesOf(document)[0]!);
    for (const which of [0, 1, 2]) document = norm(tiltedTo(document, 0, 120, which));
    const all = selected(document, ...moleculesOf(document).map(({ id }) => id));
    for (const after of [w.alignSelectedDocumentObjects(all, "left"), w.distributeSelectedDocumentObjects(all, "horizontal")]) {
      expect(after).not.toBe(all);
      for (const molecule of moleculesOf(norm(after))) {
        expect(isTilted(molecule)).toBe(true);
        expect(await meaning(molecule)).toBe(flat);
      }
    }
  });

  it("several molecules tilted together each keep their own drawing", async () => {
    const start = opened(cdxmlPage(DRAWINGS.wedge, DRAWINGS.hash.replace(/ p="(\S+) /g, (_all, x: string) => ` p="${Number(x) + 80} `)));
    const ids = moleculesOf(start).map(({ id }) => id), means = await Promise.all(moleculesOf(start).map(meaning));
    const tilted = norm(w.tiltNativeMoleculeObjectsProjectedPlane(start, ids, { x: 180, y: 140 }, 0, 0, { tiltYRad: 2 * Math.PI / 3 }).document);
    expect(moleculesOf(tilted).every(isTilted)).toBe(true);
    expect(await Promise.all(moleculesOf(tilted).map(meaning))).toEqual(means);
    expect(new Set(means).size).toBe(2);
  });

  it("a tilt back, also after a turn in the page, ends on the flat drawing, turned with the picture", () => {
    const flat = drawing("wedge");
    const turned = commit(flat, w.rotateNativeMoleculeObjectAroundPoint(flat, moleculeOf(flat).id, centerOf(flat), 35));
    let document = norm(tiltedTo(flat, 0, 70));
    document = commit(document, w.rotateNativeMoleculeObjectAroundPoint(document, moleculeOf(document).id, centerOf(document), 35));
    const rebuilt = moleculeBeforeTilt(moleculeOf(document));
    const shape = ({ atoms }: MoleculeObject) => atoms.map(({ x, y }) => [x - atoms[0]!.x, y - atoms[0]!.y]);
    shape(rebuilt).forEach(([x, y], index) => {
      expect(x).toBeCloseTo(shape(moleculeOf(turned))[index]![0]!, 2);
      expect(y).toBeCloseTo(shape(moleculeOf(turned))[index]![1]!, 2);
    });
    const back = moleculeOf(norm(tiltedTo(norm(tiltedTo(flat, 0, 120)), 0, 0)));
    expect(isTilted(back)).toBe(false);
    expect(back.atoms.map(({ x, y }) => [x, y])).toEqual(moleculeOf(flat).atoms.map(({ x, y }) => [x, y]));
  });
});

// ---- the picture of a tilted molecule, moved other than by a tilt ----------------------------------------------

describe("a picture that reads as meant may not be moved into another reading", () => {
  /** The methyl of E-but-2-ene dragged across the line of its double bond. */
  const across = (document: ChemDraftDocument) => w.moveNativeMoleculeParts(document, parts(document, 0), { x: 14, y: -22 });
  const mirroredAtoms = (document: ChemDraftDocument) => applyPatch(document, { op: "updateObject", objectId: moleculeOf(document).id,
    changes: { atoms: moleculeOf(document).atoms.map((atom) => ({ ...atom, x: 200 - atom.x })) } });

  it("is checked as a flat molecule is: a part drag across a double bond is refused with the same message", () => {
    const flat = drawing("E-but-2-ene"), tilted = norm(tiltedTo(flat, 20, 0));
    const [onFlat, onTilted] = [refusals(flat, across(flat)), refusals(tilted, across(tilted))];
    expect(onFlat).toEqual([expect.stringMatching(/^Cannot complete this edit without changing the chemistry of molecule .* would read Z instead of E\./)]);
    expect(onTilted).toEqual(onFlat);
  });

  it("is checked too when the atoms are mirrored", () => {
    const tilted = norm(tiltedTo(drawing("wedge"), 20, 0));
    expect(refusals(tilted, mirroredAtoms(tilted))).toEqual([expect.stringContaining("would read as stereocentre")]);
  });

  it("is checked against the marks the canvas shows: a marked place may change", () => {
    const tilted = norm(tiltedTo(drawing("wedge"), 20, 0)), [center] = moleculeOf(tilted).atoms;
    const next = mirroredAtoms(tilted);
    expect(policyChemistryRefusals(PRESERVE_CHEMISTRY, { before: tilted, next, after: commit(tilted, next), normalize: w.committedNormalForm,
      markAtoms: w.committedElectronMarkAtoms, stereoEngine: engine,
      marksShown: () => [{ atomId: center!.id, now: "readers differ", message: "" }] })).toEqual([]);
  });

  it("a tilt is never refused, also one that only the caller knows to be a tilt: a half turn of atoms that have been tilted", () => {
    const flat = drawing("E-but-2-ene");
    const once = norm(tiltedPart(flat, [0, 1, 2, 3], 180, 0)), twice = tiltedPart(once, [0, 1], 180, 0);
    // No depth and no angle tells this tilt from a mirror of a part.
    const depths = (document: ChemDraftDocument) => moleculeOf(document).atoms.map(({ z }) => z! + 0);
    expect(depths(twice)).toEqual(depths(once));
    expect(refusals(once, twice)).not.toEqual([]);
    expect(refusals(once, twice, tiltChemistry())).toEqual([]);
  });
});

describe("back at tilt 0 and 0 the drawing has done its work", () => {
  const xy = (molecule: MoleculeObject) => molecule.atoms.map(({ x, y }) => [x, y]);
  const expectEnded = async (document: ChemDraftDocument, meant: string) => {
    const molecule = moleculeOf(document);
    expect(isTilted(molecule)).toBe(false);
    expect(molecule.compatibility?.unknown).not.toHaveProperty(flatDrawingKey);
    expect(await pictureSmiles(document)).toBe(meant);
  };

  it("after a part was moved, when the picture reads as meant", async () => {
    const tilted = norm(tiltedTo(drawing("wedge"), 20, 0));
    const moved = commit(tilted, w.moveNativeMoleculeParts(tilted, parts(tilted, 3), { x: -5, y: 0 }));
    expect(isTilted(moleculeOf(moved))).toBe(true);
    const back = norm(tiltedTo(moved, 0, 0));
    await expectEnded(back, await pictureSmiles(drawing("wedge")));
    expect(xy(moleculeOf(back))[3]).not.toEqual(xy(moleculeOf(drawing("wedge")))[3]);
  });

  it("but not while the picture reads as something else", () => {
    const tilted = norm(tiltedTo(drawing("E-but-2-ene"), 0, 20));
    const moved = commit(tilted, w.moveNativeMoleculeParts(tilted, parts(tilted, 0), { x: 0, y: -22 }));
    expect(isTilted(moleculeOf(norm(tiltedTo(moved, 0, 0))))).toBe(true);
  });

  it.each([["horizontal", 0, 60], ["vertical", 60, 0], ["horizontal", 30, 50], ["vertical", 30, 50]] as const)(
    "after Flip %s from X %s Y %s, which turns the stored tilt with the picture", async (axis, x, y) => {
      const flat = drawing("wedge"), tilted = norm(tiltedTo(flat, x, y));
      const flipped = commit(tilted, w.flipSelectedDocumentObjects(selected(tilted), axis));
      const back = norm(tiltedTo(flipped, 0, 0));
      expect(moleculeOf(back).atoms.every(({ z }) => Math.abs(z ?? 0) < 0.01)).toBe(true);
      await expectEnded(back, await pictureSmiles(commit(flat, w.flipSelectedDocumentObjects(selected(flat), axis))));
    });

  it("for a molecule whose depth came from a file, which keeps that depth", async () => {
    const flat = drawing("wedge");
    const deep = norm(applyPatch(flat, { op: "updateObject", objectId: moleculeOf(flat).id,
      changes: { atoms: moleculeOf(flat).atoms.map((atom, index) => ({ ...atom, z: index })) } }));
    const tilted = norm(tiltedTo(deep, 30, 0));
    expect(isTilted(moleculeOf(tilted))).toBe(true);
    const back = moleculeOf(norm(tiltedTo(tilted, 0, 0)));
    expect(isTilted(back)).toBe(false);
    back.atoms.forEach(({ z }, index) => expect(z).toBeCloseTo(index, 1));
  });
});

// ---- copies, parts and joins -----------------------------------------------------------------------------------

/** The wedged center with a chain of three on its methyl, so that a part can go and leave the center whole. */
const chain = () => opened(cdxmlPage(DRAWINGS.wedge + node(7, 70, 108) + node(8, 56, 100) + line(13, 6, 7) + line(14, 7, 8)));
const tiltedChain = () => norm(tiltedTo(chain(), 0, 120));

describe("copies and parts", () => {
  const pasted = (document: ChemDraftDocument, payload: ReturnType<typeof w.createSelectionClipboardPayload>) => moleculesOf(norm(w.pasteSelectionClipboardPayload(document,
    w.parseSelectionClipboardPayload(w.serializeSelectionClipboardPayload(payload!))!, { x: 400, y: 300 }))).at(-1)!;

  it("Duplicate, Copy and Paste make a molecule with the same drawing", async () => {
    const start = selected(overturned()), flat = await meaning(moleculeOf(start));
    for (const copy of [moleculesOf(norm(w.duplicateSelectedDocumentObjects(start))).at(-1)!, pasted(start, w.createSelectionClipboardPayload(start))]) {
      expect(copy.id).not.toBe(moleculeOf(start).id);
      expect(isTilted(copy)).toBe(true);
      expect(await meaning(copy)).toBe(flat);
    }
  });

  it("a copy from a release that does not know the drawing, and flipped the molecule there, is read as it is drawn", async () => {
    const start = selected(overturned()), payload = w.createSelectionClipboardPayload(start)!;
    const flipped = { ...payload, objects: payload.objects.map((object) => object.type === "molecule"
      ? { ...object, atoms: object.atoms.map((atom) => ({ ...atom, x: 200 - atom.x })) } : object) };
    const copy = pasted(start, flipped);
    expect(isTilted(copy)).toBe(false);
    // Overturned and flipped, the picture shows the hand that was drawn.
    expect(await meaning(copy)).toBe(await pictureSmiles(drawing("wedge")));
    expect(isTilted(pasted(start, payload))).toBe(true);
  });

  it("a copied part takes its part of the drawing", async () => {
    const start = tiltedChain(), { objectId, atomIds, bondIds } = parts(start, 0, 1, 2, 3);
    const copy = pasted(start, w.createSelectionClipboardPayload({ ...start, selection: { ...start.selection, objectIds: [] } }, [{ objectId, atomIds, bondIds }]));
    expect(copy.atoms).toHaveLength(4);
    expect(isTilted(copy)).toBe(true);
    expect(await meaning(copy)).toBe(await pictureSmiles(drawing("wedge")));
  });

  it("what is left after a deletion keeps its part of the drawing: an atom, a chain, and a bond whose loss splits the molecule", async () => {
    const start = tiltedChain(), molecule = moleculeOf(start), flat = chain();
    const cuts: ((document: ChemDraftDocument) => ChemDraftDocument)[] = [
      (d) => w.applyNativeMoleculePartDeleteTarget(d, parts(d, 5)), (d) => w.applyNativeMoleculePartDeleteTarget(d, parts(d, 4, 5)),
      (d) => w.applyNativeMoleculePartDeleteTarget(d, { objectId: molecule.id, kind: "parts", atomIds: [], bondIds: [moleculeOf(d).bonds[4]!.id] }),
      (d) => w.applyNativeMoleculeDeleteTarget(d, { objectId: molecule.id, kind: "atom", atomId: molecule.atoms[5]!.id } as never),
      (d) => w.applyNativeMoleculeDeleteTarget(d, { objectId: molecule.id, kind: "bond", bondId: molecule.bonds[4]!.id } as never)
    ];
    for (const [index, cut] of cuts.entries()) {
      const after = moleculeOf(norm(cut(start)));
      expect(after.bonds.length, `${index}`).toBeLessThan(molecule.bonds.length);
      expect(isTilted(after), `${index}`).toBe(true);
      expect(await meaning(after), `${index}`).toBe(await meaning(moleculeOf(norm(cut(flat)))));
      expect(await meaning(after), `${index}`).toContain("@");
    }
  });
});

describe("two molecules joined", () => {
  const beside = (body: string) => body.replace(/ p="(\S+) (\S+)"/g, (_all, x: string, y: string) => ` p="${Number(x) + 60} ${y}"`);
  const pair = () => opened(cdxmlPage(DRAWINGS.wedge, beside(node(3, 100, 100, 8) + node(4, 114, 108) + line(10, 3, 4))));
  const joinTo = (document: ChemDraftDocument, atomIndex: number, bondStyle?: "hydrogen") => {
    const [host, other] = moleculesOf(document), oxygen = other!.atoms[0]!;
    const joined = norm(w.applyFreeformSingleBondToolAtPoint(document, host!.id, host!.atoms[atomIndex]!.id, { x: oxygen.x, y: oxygen.y },
      { forceCustomLength: true, ...(bondStyle ? { bondStyle } : {}) }));
    expect(moleculesOf(joined)).toHaveLength(1);
    return joined;
  };

  it("by a hydrogen bond: both keep their drawing, on their new ids", async () => {
    const start = norm(tiltedTo(pair(), 0, 120)), joined = moleculeOf(joinTo(start, 1, "hydrogen"));
    expect(joined.bonds.at(-1)!.order).toBe("hydrogen");
    expect(isTilted(joined)).toBe(true);
    expect(moleculeBeforeTilt(joined).atoms).toHaveLength(6);
    expect((await meaning(joined)).split(".")).toContain(await pictureSmiles(drawing("wedge")));
  });

  it("by a covalent bond: the center means what was drawn, though the picture shows the other hand", async () => {
    const start = norm(tiltedTo(pair(), 0, 120)), after = joinTo(start, 3), joined = moleculeOf(after);
    expect(isTilted(joined)).toBe(true);
    expect(await meaning(joined)).toBe(await meaning(moleculeOf(joinTo(pair(), 3))));
    expect(await meaning(joined)).not.toBe(await pictureSmiles(after));
  });
});

// ---- edits, and what ends the record (more edits: flatDrawingEdits.test.ts) --------------------------------------

describe("an edit of the chemistry", () => {
  const edit = (document: ChemDraftDocument, change: (molecule: MoleculeObject) => Partial<MoleculeObject>) =>
    applyPatch(document, { op: "updateObject", objectId: moleculeOf(document).id, changes: change(moleculeOf(document)) });

  it("Cl made Br in a molecule tilted Y 120 keeps the hand that was drawn", async () => {
    const start = overturned(), after = norm(edit(start, ({ atoms }) => ({ atoms: atoms.map((atom, index) => index === 2 ? { ...atom, element: "Br" } : atom) })));
    expect(isTilted(moleculeOf(after))).toBe(true);
    // CH3, F, Br rank as CH3, F, Cl did.
    expect(await meaning(moleculeOf(after))).toBe((await meaning(moleculeOf(start))).replace("Cl", "Br"));
  });

  it("Use the other geometry flips the double bond of the drawing too, also where the picture shows the wrong one", async () => {
    const flat = drawing("E-but-2-ene"), other = await pictureSmiles(drawing("Z-but-2-ene"));
    const flip = (document: ChemDraftDocument) => w.applyMoleculeBondStereo(document, [{ objectId: moleculeOf(document).id, bondId: moleculeOf(document).bonds[1]!.id }],
      "flipped", perceiveDoubleBondStereoFromMolfile);
    for (const angle of [60, 88, 120]) {
      const start = norm(tiltedTo(flat, 0, angle)), after = commit(start, flip(start)), molecule = moleculeOf(after);
      expect(isTilted(molecule), `${angle}`).toBe(true);
      expect(await meaning(molecule), `${angle}`).toBe(other);
      expect((await computeStructureIdentifiers(molecule.structure))!.smiles, `${angle}`).toBe(other);
      expect(await meaning(moleculeOf(commit(after, flip(after)))), `${angle}`).toBe(await pictureSmiles(flat));
    }
    const over = norm(tiltedTo(flat, 0, 90));
    expect(await pictureSmiles(over)).toBe(other);
    expect(w.nativeBondStereoAvailability(over, [{ objectId: moleculeOf(over).id, bondId: moleculeOf(over).bonds[1]!.id }], perceiveDoubleBondStereoFromMolfile).descriptor).toBe("E");
    expect(await meaning(moleculeOf(commit(over, flip(over))))).toBe(other);
  });

  it("a save from the structure editor is a new drawing, though it has the same atoms and bonds", async () => {
    const start = selected(norm(tiltedTo(drawing("E-but-2-ene"), 0, 60))), saved = drawing("Z-but-2-ene");
    const { document } = w.applyEditorSaveResultWithLabelWarnings(start, { object: { ...moleculeOf(start), structureFormat: "molfile-v3000",
      structure: w.copyAsMolfile(selected(saved), "v3000")! }, warnings: [] } as unknown as Parameters<typeof w.applyEditorSaveResultWithLabelWarnings>[1]);
    expect(isTilted(moleculeOf(norm(document)))).toBe(false);
    expect(await meaning(moleculeOf(norm(document)))).toBe(await pictureSmiles(saved));
  });

  it("a color does not", () => {
    const start = overturned();
    expect(isTilted(moleculeOf(norm(edit(start, ({ style }) => ({ style: { ...style, stroke: "#ff0000" } })))))).toBe(true);
  });
});

describe("Clean Up and Show the flat drawing start from it, and leave a flat molecule", () => {
  const expectFlatMolecule = async (document: ChemDraftDocument, means: string) => {
    const molecule = moleculeOf(document);
    expect(molecule.compatibility?.unknown ?? {}).not.toHaveProperty(flatDrawingKey);
    expect(molecule.atoms.every(({ z }) => z === undefined)).toBe(true);
    const { tiltXDegrees = 0, tiltYDegrees = 0 } = w.nativeMoleculeTransformState(molecule);
    expect([tiltXDegrees, tiltYDegrees]).toEqual([0, 0]);
    expect(await pictureSmiles(document)).toBe(means);
  };
  const passes = (before: ChemDraftDocument, after: ChemDraftDocument) => expect(policyChemistryRefusals(PRESERVE_CHEMISTRY, { before, next: after, after: norm(after),
    normalize: w.committedNormalForm, markAtoms: w.committedElectronMarkAtoms, stereoEngine: engine })).toEqual([]);
  /** A crooked center, so that Clean Up has something to do. */
  const crooked = () => opened(cdxmlPage(node(3, 100, 100) + node(4, 111, 84, 9) + node(5, 104, 118, 17) + node(6, 80, 103) + line(10, 3, 4) + line(11, 3, 5) + line(12, 3, 6, HASH)));

  it.each<[string, (document: ChemDraftDocument, skipped: CleanUpSkip[]) => Promise<ChemDraftDocument>]>([
    ["Clean Up", (d, skipped) => w.cleanUpNativeMolecules2dGuarded(d, [moleculeOf(d).id], { stereoReader: reader, skipped })],
    ["Clean Up of a selected part", (d, skipped) => w.cleanUpMoleculeSelections2dGuarded(d, [parts(d, 0, 1, 2, 3)], { relayout: relayoutMolfile2D,
      assertIdentity: assertConstrainedLayoutIdentity }, {}, { stereoReader: reader, skipped })],
    ["Clean Up by the layout engine", (d, skipped) => w.prepareGuardedCleanUpEngineRelayout(d, moleculeOf(d).id, relayoutMolfile2D, async () => [], {},
      { stereoReader: reader, skipped })],
    ["3D Cleanup", async (d) => w.applyNativeMoleculeEngineRelayout(d, moleculeOf(d).id, relayoutMolfile2D)],
    ["Show the flat drawing again", async (d) => w.showFlatDrawing(d, moleculeOf(d).id)]
  ])("%s", async (_name, change) => {
    const flat = crooked(), means = await pictureSmiles(flat), start = norm(tiltedTo(flat, 0, 120)), skipped: CleanUpSkip[] = [];
    expect(await pictureSmiles(start)).not.toBe(means);
    const after = await change(start, skipped);
    expect(skipped).toEqual([]);
    passes(start, after);
    await expectFlatMolecule(commit(start, after), means);
  });

  it("a molecule that Clean Up may not change keeps its tilted picture and its drawing", async () => {
    const start = norm(tiltedTo(crooked(), 0, 120)), skipped: CleanUpSkip[] = [];
    expect(await w.cleanUpNativeMolecules2dGuarded(start, [moleculeOf(start).id], { stereoReader: undefined, skipped })).toBe(start);
    expect(skipped).toHaveLength(1);
  });

  it("Show the flat drawing again changes nothing in a molecule that is not tilted", () => {
    const flat = drawing("wedge");
    expect(w.showFlatDrawing(flat, moleculeOf(flat).id)).toBe(flat);
  });

  describe("Spin 3D", () => {
    const FRONT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    /** The wedge drawing in space, its methyl in front of the page or behind it. */
    const coords = (depth: number) => moleculeOf(drawing("wedge")).atoms.flatMap(({ x, y }, index) => [x / 15, -y / 15, index === 3 ? depth : 0]);
    const spun = (depth: number) => {
      const start = overturned();
      return w.flattenSpunMolecule(start, moleculeOf(start).id, coords(depth), FRONT, { perceiveStereo: perceiveStereoCentersFromMolfile });
    };

    it("starts from the drawing: the molfile for the engine and the key of a stored model are those of the molecule before the tilt", async () => {
      const flat = moleculeOf(drawing("wedge")), start = moleculeOf(overturned());
      expect((await computeStructureIdentifiers(serializeEngine3dMolfile(start)))!.smiles).toBe(await meaning(flat));
      expect(w.conformerGraphSignature(start)).toBe(w.conformerGraphSignature(flat));
    });

    it("commits a view with the hand that was drawn, as a new drawing without the record", async () => {
      const { document, status, refusalReasons } = spun(0.8);
      expect(status, refusalReasons.join()).toBe("committed");
      expect(isTilted(moleculeOf(document))).toBe(false);
      expect(await pictureSmiles(norm(document))).toBe(await pictureSmiles(drawing("wedge")));
      passes(overturned(), document);
    });

    it("marks a view that came with the hand of the tilted picture as the hand that was drawn", async () => {
      const { document, status, refusalReasons } = spun(-0.8);
      expect(status, refusalReasons.join()).toBe("committed");
      expect(await pictureSmiles(norm(document))).toBe(await pictureSmiles(drawing("wedge")));
    });
  });
});

describe("charge marks", () => {
  /** The wedged center with a charge drawn beside its methyl. */
  const charged = (document: ChemDraftDocument) => norm(w.applyChargeToolAtNativeAtom(document, { kind: "charge", charge: 1 },
    { kind: "atom", objectId: moleculeOf(document).id, atomId: moleculeOf(document).atoms[3]!.id, distanceToPointer: 0 }));
  const distance = (document: ChemDraftDocument) => {
    const mark = document.pages[0]!.objects.find((object) => object.type === "electron-mark")!, { x, y } = moleculeOf(document).atoms[3]!;
    return Math.hypot(mark.x + mark.width / 2 - x, mark.y + mark.height / 2 - y);
  };

  it("a charge added to a tilted molecule, or taken away, is no reason to forget the drawing", async () => {
    const start = overturned(), added = charged(start), molecule = moleculeOf(added);
    expect(molecule.atoms[3]!.formalCharge).toBe(1);
    expect(isTilted(molecule)).toBe(true);
    expect(await meaning(molecule)).toBe(await meaning(moleculeOf(charged(drawing("wedge")))));
    const mark = added.pages[0]!.objects.find((object) => object.type === "electron-mark")!;
    const removed = moleculeOf(norm(w.deleteSelectedDocumentObjects(added, [mark.id])));
    expect(removed.atoms[3]!.formalCharge).toBe(0);
    expect(isTilted(removed)).toBe(true);
    expect(await meaning(removed)).toBe(await meaning(moleculeOf(start)));
  });

  it("a mark stays beside its atom when the flat drawing is shown again", () => {
    const flat = charged(drawing("wedge")), start = commit(flat, tiltedTo(flat, 0, 60));
    expect(isTilted(moleculeOf(start))).toBe(true);
    expect(moleculeOf(start).atoms[3]!.formalCharge).toBe(1);
    const shown = commit(start, w.showFlatDrawing(start, moleculeOf(start).id));
    expect(isTilted(moleculeOf(shown))).toBe(false);
    expect(moleculeOf(shown).atoms[3]!.formalCharge).toBe(1);
    expect(distance(shown)).toBeLessThan(distance(flat) * 1.5);
  });
});

// The marks sit beside the atoms of the page, which the tilt moved; the stereo reference is read from the flat drawing.
describe("Spin 3D on a tilted molecule with charges and a lone pair", () => {
  const FRONT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  // N+, the center, its methyl (wedge), C, =O and O-.
  const ALANINE = node(3, 72, 100, 7) + node(4, 86, 108) + node(5, 86, 126) + node(6, 100, 100) + node(7, 100, 84, 8) + node(8, 114, 108, 8) +
    line(10, 3, 4) + line(11, 4, 5, WEDGE) + line(12, 4, 6) + line(13, 6, 7, DOUBLE) + line(14, 6, 8);
  const marked = () => ([[0, { kind: "charge", charge: 1 }], [5, { kind: "charge", charge: -1 }], [4, { kind: "lone-pair" }]] as const)
    .reduce((document, [index, tool]) => norm(w.applyChargeToolAtNativeAtom(document, tool,
      { kind: "atom", objectId: moleculeOf(document).id, atomId: moleculeOf(document).atoms[index]!.id, distanceToPointer: 0 })), opened(cdxmlPage(ALANINE)));

  it.each([[0, 10], [0, 40], [0, 120], [60, 0]])("is released at X %s Y %s", async (x, y) => {
    const flat = marked(), start = commit(flat, tiltedTo(flat, x, y)), molecule = moleculeOf(start);
    expect(start.pages[0]!.objects.filter((object) => object.type === "electron-mark")).toHaveLength(3);
    const stereo = new Spin3dStereoReference(await ensureRdkit(), moleculeBeforeTilt(molecule));
    const coords = moleculeOf(flat).atoms.flatMap(({ x: atomX, y: atomY }, index) => [atomX / 15, -atomY / 15, index === 2 ? 0.8 : 0]);
    const { document, status, refusalReasons } = w.flattenSpunMolecule(start, molecule.id, coords, FRONT,
      { perceiveStereo: perceiveStereoCentersFromMolfile, stereoReference: stereo });
    expect(status, refusalReasons.join()).toBe("committed");
    expect(() => w.assertSpin3dDocumentIdentity(start, norm(document), stereo)).not.toThrow();
  });
});

// ---- tilted to exactly 90 degrees, and allenes -----------------------------------------------------------------

describe("a whole turn, resize or Flip of a molecule on one line", () => {
  const rows: [string, (document: ChemDraftDocument) => ChemDraftDocument, CommitChemistryPolicy][] = [
    ["a turn by 90", (d) => w.rotateNativeMoleculeObjectAroundPoint(d, moleculeOf(d).id, centerOf(d), 90), PRESERVE_CHEMISTRY],
    ["a turn by 35", (d) => w.rotateNativeMoleculeObjectAroundPoint(d, moleculeOf(d).id, centerOf(d), 35), PRESERVE_CHEMISTRY],
    ["a resize", (d) => w.scaleDocumentObjectsAroundPoint(d, [moleculeOf(d).id], centerOf(d), 0.5, 0.5), PRESERVE_CHEMISTRY],
    ["Flip Horizontal", (d) => w.flipSelectedDocumentObjects(selected(d), "horizontal"), flipChemistry()],
    ["Flip Vertical", (d) => w.flipSelectedDocumentObjects(selected(d), "vertical"), flipChemistry()]
  ];
  // No (!) is read here: the answer must not wait for one, and a plugin is given none.
  it.each((["wedge", "T-shape", "E-but-2-ene"] as const).flatMap((name) => ([[0, 90], [90, 0], [0, 180], [180, 0]] as const).map(([x, y]) => [name, x, y] as const)))(
    "%s at X %s Y %s is not refused", (name, x, y) => {
      const start = norm(tiltedTo(drawing(name), x, y));
      for (const [what, change, policy] of rows) expect(refusals(start, change(start), policy), what).toEqual([]);
    });

  it("a part moved is still checked", () => {
    const start = norm(tiltedTo(drawing("wedge"), 20, 0)), molecule = moleculeOf(start);
    const [first, second] = [molecule.atoms[1]!, molecule.atoms[2]!];
    const swapped = applyPatch(start, { op: "updateObject", objectId: molecule.id, changes: {
      atoms: molecule.atoms.map((atom) => atom === first ? { ...atom, x: second.x, y: second.y } : atom === second ? { ...atom, x: first.x, y: first.y } : atom) } });
    expect(tiltedPictureChanges(molecule, moleculeOf(swapped), engine)).not.toEqual([]);
  });
});

it.each([[90, 0], [89.6, 0], [0, 89.6]])("an allene that carries the (!) may be nudged at X %s Y %s, as any marked place", async (x, y) => {
  const molecule = moleculeOf(norm(tiltedTo(drawing("allene"), x, y)));
  const { marks } = await readTiltedPicture(molecule, { rdkit: computeDrawnStereoReading, openChemLib: { ...engine, ...oclReaders } });
  expect(marks).not.toEqual([]);
  let checked = 0;
  for (const [index] of molecule.atoms.entries()) {
    const nudged = { ...molecule, atoms: molecule.atoms.map((atom, at) => at === index ? { ...atom, x: atom.x + 1, y: atom.y + 1 } : atom) };
    checked += tiltedPictureChanges(molecule, nudged, engine).length;
    expect(tiltedPictureChanges(molecule, nudged, engine, false, marks), `atom ${index}`).toEqual([]);
  }
  expect(checked).toBeGreaterThan(0);
});

// ---- files -----------------------------------------------------------------------------------------------------

describe("saved and opened", () => {
  const save = (document: ChemDraftDocument, path: string) => {
    const saved = createDocumentFileSave(document, path);
    return "contents" in saved ? saved.contents : saved.bytes;
  };
  it.each(["a.chemdraft", "a.cdxml", "a.cdx"])("%s keeps the drawing", async (path) => {
    const start = overturned(), { document, warnings } = w.openNativeDocument(save(start, path));
    expect(warnings).toEqual([]);
    expect(isTilted(moleculeOf(document!))).toBe(true);
    expect(await meaning(moleculeOf(document!))).toBe(await meaning(moleculeOf(start)));
    expect(moleculeBeforeTilt(moleculeOf(document!))).toEqual(moleculeBeforeTilt(moleculeOf(start)));
  });

  it("a file edited by a release that does not know the drawing, or with a broken one: read as it is drawn, with one warning", async () => {
    const start = overturned(), picture = await pictureSmiles(start);
    const file = (change: (molecule: MoleculeObject) => Partial<MoleculeObject>): string => serializeDocument({ ...start, pages: start.pages.map((page) =>
      ({ ...page, objects: page.objects.map((object) => object.type === "molecule" ? { ...object, ...change(object) } as MoleculeObject : object) })) });
    const stored = (value: unknown) => ({ compatibility }: MoleculeObject) => ({ compatibility: { ...compatibility!, unknown: { ...compatibility!.unknown, [flatDrawingKey]: value } } });
    const files: [string, string][] = [
      ["moved there", file((molecule) => ({ x: molecule.x + 5, atoms: molecule.atoms.map((atom) => ({ ...atom, x: atom.x + 5 })) }))],
      ["text", file(stored("a drawing"))], ["another program's record", file(stored({ v: 1, atoms: {}, graph: "x", seen: "y", more: true }))], ["a later version", file(stored({ v: 9 }))]
    ];
    for (const [name, contents] of files) {
      const { document, warnings } = w.openNativeDocument(contents), molecule = moleculeOf(document!);
      expect(warnings.map(({ code }) => code), name).toEqual([FLAT_DRAWING_DROPPED_CODE]);
      expect(molecule.compatibility?.unknown, name).not.toHaveProperty(flatDrawingKey);
      expect(await meaning(molecule), name).toBe(picture);
    }
  });

  it("a double bond is kept as a center is", async () => {
    const flat = drawing("Z-but-2-ene"), tilted = norm(tiltedTo(flat, 0, 90));
    expect(await pictureSmiles(tilted)).not.toBe(await pictureSmiles(flat));
    expect(await meaning(moleculeOf(w.openNativeDocument(save(tilted, "a.chemdraft")).document!))).toBe(await pictureSmiles(flat));
    expect(DRAWINGS["Z-but-2-ene"]).toContain(DOUBLE);
    expect(DRAWINGS.wedge).toContain(WEDGE);
  });
});
