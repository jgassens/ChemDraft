// When the readers of a tilted picture are asked, what the status line says, and where the badges stand.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { OpenChemLibStereoReader, TiltedPictureMark } from "@chemdraft/document-workflow-core";
import * as openChemLib from "@chemdraft/ocl-adapter";
import { atomProblemBadgeKeepOutPx, moleculeLayoutLabelBoxes, nativeAtomHitRadiusPx } from "@chemdraft/layout-engine";
import { normalizeCommittedDocument, showFlatDrawing } from "./documentWorkflow";
import { tiltBadgeCentres } from "./problemBadgePlacement";
import { drawing, moleculeOf, tiltedTo, wedgeOnChain, type DrawingName } from "./testSupport/tiltDrawings";
import { missingReaderNote, pictureIsMoleculeStatus, TiltMarks, tiltStatusText } from "./tiltMarks";

const tilted = (name: DrawingName, x: number, y: number): MoleculeObject => moleculeOf(normalizeCommittedDocument(tiltedTo(drawing(name), x, y)));
const engine = openChemLib as OpenChemLibStereoReader;
const setup = (options: Partial<ConstructorParameters<typeof TiltMarks>[0]> = {}) => {
  const loadOpenChemLib = vi.fn(async () => engine), readRdkit = vi.fn(async () => undefined);
  return { loadOpenChemLib, readRdkit, marks: new TiltMarks({ busy: () => false, delayMs: 5, loadOpenChemLib, readRdkit, ...options }) };
};
const settled = (marks: TiltMarks, molecule: MoleculeObject) => vi.waitFor(() => expect(marks.reading(molecule)?.settled).toBe(true), { timeout: 20_000 });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("TiltMarks", () => {
  it("loads no engine for a flat molecule, and none for a tilted one without stereochemistry", async () => {
    const { marks, loadOpenChemLib, readRdkit } = setup(), flat = moleculeOf(drawing("wedge")), plain = tilted("no stereo", 0, 120);
    marks.watch([flat, plain]);
    await settled(marks, plain);
    expect(marks.reading(flat)).toMatchObject({ marks: [], settled: true });
    expect(loadOpenChemLib).not.toHaveBeenCalled();
    expect(readRdkit).not.toHaveBeenCalled();
  });

  it("asks nobody while a gesture holds the drawing", async () => {
    let busy = true;
    const { marks, loadOpenChemLib } = setup({ busy: () => busy }), molecule = tilted("wedge", 0, 120);
    marks.watch([molecule]);
    await pause(60);
    expect(loadOpenChemLib).not.toHaveBeenCalled();
    busy = false;
    await settled(marks, molecule);
    expect(marks.marksOf(molecule)).toHaveLength(1);
  });

  it("asks OpenChemLib about a drawing once, though both passes use its answer", async () => {
    const assertConstrainedLayoutIdentity = vi.fn(engine.assertConstrainedLayoutIdentity!);
    const { marks } = setup({ loadOpenChemLib: async () => ({ ...engine, assertConstrainedLayoutIdentity }) }), molecule = tilted("wedge", 0, 120);
    marks.watch([molecule]);
    await settled(marks, molecule);
    expect(assertConstrainedLayoutIdentity).toHaveBeenCalledOnce();
    expect(marks.reading(molecule)).toMatchObject({ readers: 1 });
    expect(marks.marksOf(molecule)).toBe(marks.marksOf(molecule));
  });

  it("a drawing that is gone gets no answer, and a new one is not kept waiting for it", async () => {
    let answer = () => {};
    const { marks } = setup({ readRdkit: () => new Promise((resolve) => { answer = () => resolve(undefined); }) });
    const older = tilted("wedge", 0, 120), newer = tilted("wedge", 0, 130);
    marks.watch([older]);
    await vi.waitFor(() => expect(marks.startingRdkit(older)).toBe(true));
    await pause(20);
    marks.watch([newer]);
    await vi.waitFor(() => expect(marks.marksOf(newer)).toHaveLength(1));
    answer();
    await pause(30);
    expect(marks.reading(older)).toMatchObject({ settled: false });
    marks.dispose();
  });

  it("a failed engine is a reader that did not answer, never an endless wait", async () => {
    const { marks } = setup({ loadOpenChemLib: async () => { throw new Error("no engine"); }, readRdkit: async () => { throw new Error("no worker"); } });
    const molecule = tilted("wedge", 0, 120);
    marks.watch([molecule]);
    await settled(marks, molecule);
    expect(missingReaderNote(marks.reading(molecule))).toBe("ChemDraft could not check how the picture reads.");
  });

  it("500 atoms: watching costs nothing, and the first marks do not wait for RDKit", async () => {
    const molecule = moleculeOf(normalizeCommittedDocument(tiltedTo(wedgeOnChain(), 0, 120)));
    expect(molecule.atoms).toHaveLength(500);
    const { marks } = setup({ readRdkit: () => new Promise(() => {}) });
    const start = performance.now();
    marks.watch([molecule]);
    expect(performance.now() - start).toBeLessThan(50);
    await vi.waitFor(() => expect(marks.marksOf(molecule)).toHaveLength(1), { timeout: 20_000 });
    expect(marks.reading(molecule)?.settled).toBe(false);
    marks.dispose();
  }, 40_000);
});

describe("the status line", () => {
  const molecule = {} as MoleculeObject;
  const known = (count: number, starting = false) => ({ marksOf: () => Array.from({ length: count }, () => ({}) as TiltedPictureMark), startingRdkit: () => starting, reading: () => undefined });
  it("counts the places, with a singular", () => {
    const said = { base: "3D rotate applied", kind: "tilted" as const, molecules: [molecule] };
    expect(tiltStatusText(said, known(0))).toBe("3D rotate applied");
    expect(tiltStatusText(said, known(0, true))).toBe("3D rotate applied. Checking how the picture reads…");
    expect(tiltStatusText(said, known(1, true))).toBe("3D rotate applied. The picture now reads differently at 1 place; click a (!).");
    expect(tiltStatusText(said, known(2))).toBe("3D rotate applied. The picture now reads differently at 2 places; click a (!).");
    expect(tiltStatusText({ ...said, base: "Saved a.chemdraft", kind: "saved" }, known(0, true))).toBe("Saved a.chemdraft");
  });

  it("says nothing on Save of a molecule whose depth came from a file: the file holds it, and other programs read it", () => {
    const flat = moleculeOf(drawing("wedge")), deep = { ...flat, atoms: flat.atoms.map((atom, index) => ({ ...atom, z: index })) };
    const said = { base: "Saved a.chemdraft", kind: "saved" as const };
    expect(tiltStatusText({ ...said, molecules: [deep] }, known(1))).toBe("Saved a.chemdraft");
    expect(tiltStatusText({ ...said, molecules: [flat] }, known(1))).toContain("Other programs may read R/S or E/Z differently at 1 place");
  });

  it("tells an edit of the molecule from the flat drawing shown again", () => {
    const before = normalizeCommittedDocument(tiltedTo(drawing("wedge"), 0, 120)), { id, atoms } = moleculeOf(before);
    const marksOf = (object: MoleculeObject): TiltedPictureMark[] => object === moleculeOf(before) ? [{ atomId: atoms[0]!.id, meant: "S", now: "R", message: "" }] : [];
    const edited = normalizeCommittedDocument({ ...before, pages: before.pages.map((page) => ({ ...page, objects: page.objects.map((object) => object.id === id
      ? { ...object, atoms: atoms.map((atom, index) => index === 1 ? { ...atom, element: "I" } : atom) } as MoleculeObject : object) })) });
    expect(pictureIsMoleculeStatus(before, edited, marksOf)).toBe("The picture is now the molecule: 1 center changed.");
    expect(pictureIsMoleculeStatus(before, normalizeCommittedDocument(showFlatDrawing(before, id)), marksOf)).toBeUndefined();
    expect(pictureIsMoleculeStatus(before, before, marksOf)).toBeUndefined();
    expect(pictureIsMoleculeStatus(before, { ...before, pages: before.pages.map((page) => ({ ...page, objects: [] })) }, marksOf)).toBeUndefined();
  });
});

describe("the badges", () => {
  afterEach(() => vi.restoreAllMocks());
  it.each(["E-but-2-ene", "Z-but-2-ene"] as const)("%s seen end-on: the badge of its double bond is on no atom", (name) => {
    for (const [x, y] of [[0, 90], [90, 0]] as const) {
      const molecule = tilted(name, x, y), bond = molecule.bonds.find(({ order }) => order === "double")!;
      for (const zoom of [0.25, 1, 4]) {
        const [centre] = tiltBadgeCentres(molecule, [{ bondId: bond.id, now: "", message: "" }], { zoom }).values();
        for (const atom of molecule.atoms) {
          expect(Math.hypot(centre!.x - atom.x, centre!.y - atom.y)).toBeGreaterThanOrEqual(atomProblemBadgeKeepOutPx(zoom) + nativeAtomHitRadiusPx - 1e-6);
        }
      }
    }
  });
  it.each<[DrawingName, number, number]>([["wedge", 90, 0], ["wedge", 0, 90], ["four bonds", 90, 0], ["four bonds", 0, 90], ["T-shape", 0, 90],
    ["four-substituent alkene", 90, 0], ["four-substituent alkene", 0, 90], ["E-but-2-ene", 0, 90], ["cis-1,4-dimethylcyclohexane", 90, 0]
  ])("%s at X %s Y %s: on no letter, on no sign and on no other badge, at every zoom", (name, x, y) => {
    const molecule = tilted(name, x, y), [first] = molecule.atoms;
    const marks = [...molecule.atoms.map(({ id }) => ({ atomId: id })), ...molecule.bonds.filter(({ order }) => order === "double").map(({ id }) => ({ bondId: id }))]
      .map((place) => ({ ...place, now: "", message: "" }));
    const sign = { x: first!.x + 4, y: first!.y - 12, width: 8, height: 8, rotation: 0 };
    for (const zoom of [0.25, 1, 4]) {
      const centres = [...tiltBadgeCentres(molecule, marks, { electronMarks: [sign], zoom }).values()], keepOut = atomProblemBadgeKeepOutPx(zoom);
      expect(centres).toHaveLength(marks.length);
      centres.forEach((centre, index) => {
        for (const box of moleculeLayoutLabelBoxes(molecule)) {
          expect(Math.hypot(Math.max(box.x - centre.x, 0, centre.x - box.x - box.width), Math.max(box.y - centre.y, 0, centre.y - box.y - box.height))).toBeGreaterThanOrEqual(keepOut - 1e-6);
        }
        expect(Math.hypot(centre.x - sign.x - 4, centre.y - sign.y - 4)).toBeGreaterThanOrEqual(keepOut + 4);
        for (const other of centres.slice(index + 1)) expect(Math.hypot(centre.x - other.x, centre.y - other.y)).toBeGreaterThan(12);
      });
    }
  });
});
