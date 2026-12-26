// What a tilted picture reads as, with the real readers, against RDKit's own reading of the exported file. The rule: a
// tilt is never refused, a picture that reads as another molecule is marked, and one that reads the same is not.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { isTilted, liveStereoPerceptionMolfile, moleculeBeforeTilt, readTiltedPicture, smilesMolfile, stereoPerceptionMolfile, withoutFlatDrawing, type TiltedPictureReaders } from "@chemdraft/document-workflow-core";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import * as ocl from "@chemdraft/ocl-adapter";
import { computeDrawnStereoReading } from "@chemdraft/rdkit-adapter/identifiers";
import { installRealRdkitModuleLoader } from "@chemdraft/rdkit-adapter/testing";
import { STEREO_ENGINE_LOADING, commitChemistryRefusals, loadCommitStereoEngine, type CommitStereoEngine } from "./commitChemistryGuard";
import { contradictingMarkDrawings, markMolecule, ringAlcohol, type MarkDrawing } from "../../../packages/chem-core/src/readerStereoMarks.fixture";
import { applySingleBondToolAtNativeAtom, committedElectronMarkAtoms, copyAsSmiles, createPhase4Document, flipSelectedDocumentObjects, nativeMoleculeCenter, normalizeCommittedDocument, scaleDocumentObjectsAroundPoint } from "./documentWorkflow";
import { DOUBLE, DRAWINGS, HASH, SYMBOLS, WEDGE, cdxmlPage, drawing, line, moleculeOf, node, opened, pictureSmiles, tiltedPart, tiltedTo, type DrawingName } from "./testSupport/tiltDrawings";
import { stereoReadoutLabel } from "./stereoReadout";
import { loadTiltedPictureReaders, readDrawnStereoOffThread } from "./tiltedPictureReaders";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
let engine: CommitStereoEngine;
let readers: TiltedPictureReaders;
beforeAll(async () => {
  installRealRdkitModuleLoader();
  engine = (await loadCommitStereoEngine())!;
  readers = await loadTiltedPictureReaders();
  expect(Object.keys(readers).sort()).toEqual(["openChemLib", "rdkit"]);
});
afterAll(() => resetRdkitForTesting());
// The readers settle in microtasks, so the worker needs a real turn of the event loop to answer the runner.
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
afterEach(tick);

const norm = normalizeCommittedDocument;
/** The commit of a tilt, with every engine and with none: nothing may refuse it. */
function committed(before: ChemDraftDocument, tilted: ChemDraftDocument, label: string): ChemDraftDocument {
  for (const stereoEngine of [engine, STEREO_ENGINE_LOADING]) {
    expect(commitChemistryRefusals({ before, next: tilted, after: norm(tilted), normalize: norm, markAtoms: committedElectronMarkAtoms,
      operation: "rotate", stereoEngine }), label).toEqual([]);
  }
  return norm(tilted);
}
const marksOf = async (document: ChemDraftDocument, which = readers) => (await readTiltedPicture(moleculeOf(document), which)).marks;
const rdkitMarks = (document: ChemDraftDocument) => marksOf(document, { rdkit: readers.rdkit! });

const DIFFER = "Tilted: programs read this picture differently here.";
const shows = (now: string, meant: string) => `Tilted: the picture now shows ${now} here. The molecule is ${meant}.`;

/** Lowercase: the hand of a center that depends on the other centers. */
const LOST_S = "Tilted: the picture no longer shows R or S here. The molecule is s.";

describe("a center tilted about one axis", () => {
  // Measured on the exported file: the hand is kept, lost, or the opposite one.
  const ROWS: [DrawingName, "X" | "Y", Record<"same" | "lost" | "opposite", number[]>][] = [
    ["wedge", "X", { same: [30, 60, 75, 80, 85, 88], lost: [89.6, 90], opposite: [91, 95, 120, 180] }],
    ["wedge", "Y", { same: [30, 60, 75, 80, 85, 87, 89], lost: [90], opposite: [91, 95, 120, 180] }],
    ["hash", "X", { same: [30, 60, 75, 80, 85, 88], lost: [89.6, 90], opposite: [91, 95, 120, 180] }],
    ["hash", "Y", { same: [30, 60, 75, 80, 85, 87, 89], lost: [90], opposite: [91, 95, 120, 180] }],
    ["turned", "X", { same: [30, 60, 75, 80, 85, 88], lost: [90], opposite: [89.6, 91, 95, 120, 180] }],
    ["turned", "Y", { same: [30, 60, 75, 80, 85, 88], lost: [89.6, 90], opposite: [91, 95, 120, 180] }],
    ["no stereo", "X", { same: [30, 60, 89.6, 90, 91, 120, 180], lost: [], opposite: [] }],
    ["no stereo", "Y", { same: [30, 60, 89.6, 90, 91, 120, 180], lost: [], opposite: [] }]
  ];
  it.each(ROWS)("%s, %s: marked exactly where the picture reads differently", async (name, axis, expected) => {
    const flat = drawing(name), start = await pictureSmiles(flat);
    const mirrored = start.includes("@@") ? start.replace("@@", "@") : start.replace("@", "@@"), plain = start.replace(/\[C@+H\]/, "C");
    for (const [reads, angles] of Object.entries(expected)) for (const angle of angles) {
      const label = `${name} ${axis} ${angle}`;
      const tilted = committed(flat, tiltedTo(flat, axis === "X" ? angle : 0, axis === "Y" ? angle : 0), label);
      expect(await pictureSmiles(tilted), label).toBe({ same: start, lost: plain, opposite: mirrored }[reads]);
      expect((await rdkitMarks(tilted)).length, label).toBe(reads === "same" ? 0 : 1);
      const marks = await marksOf(tilted);
      if (name === "no stereo") expect(marks, label).toEqual([]);
      else if (reads === "same") expect(marks.every(({ message }) => message === DIFFER), label).toBe(true);
      else expect(marks, label).toMatchObject([{ atomId: moleculeOf(flat).atoms[0]!.id, meant: expect.stringMatching(/^[RS]$/) as string }]);
    }
  });

  it("says which hand the picture shows, and which one the molecule has", async () => {
    const flat = drawing("wedge");
    const messages = async (x: number, y: number) => (await marksOf(norm(tiltedTo(flat, x, y)))).map(({ message }) => message);
    expect(await messages(60, 0)).toEqual([]);
    expect(await messages(120, 0)).toEqual([shows("R", "S")]);
    // Exactly edge-on OpenChemLib still finds a hand and RDKit none.
    expect(await messages(90, 0)).toEqual([DIFFER]);
  });
});

describe("the drawings that an earlier rule missed", () => {
  const cases: [string, DrawingName, (flat: ChemDraftDocument) => ChemDraftDocument, boolean, string[]][] = [
    ["E-but-2-ene, Y 90: RDKit reads Z", "E-but-2-ene", (flat) => tiltedTo(flat, 0, 90), true, [DIFFER]],
    ["E-but-2-ene, X 90: a line", "E-but-2-ene", (flat) => tiltedTo(flat, 90, 0), true,
      ["Tilted: the picture no longer shows this double bond as E or Z. The molecule is E."]],
    ["trans-1,4-dimethylcyclohexane, Y 120: both hands turn over, the same molecule", "trans-1,4-dimethylcyclohexane", (flat) => tiltedTo(flat, 0, 120), false, []],
    ["trans-1,4-dimethylcyclohexane, X 90", "trans-1,4-dimethylcyclohexane", (flat) => tiltedTo(flat, 90, 0), true, [DIFFER, DIFFER]],
    ["cis-1,4-dimethylcyclohexane, X 90", "cis-1,4-dimethylcyclohexane", (flat) => tiltedTo(flat, 90, 0), true, [LOST_S, LOST_S]],
    ["four bonds, the carbon and Cl tilted by X 90: two atoms on one spot", "four bonds", (flat) => tiltedPart(flat, [0, 2], 90, 0), true, [DIFFER]],
    ["turned, the carbon and CH3 tilted by X 30 Y 60", "turned", (flat) => tiltedPart(flat, [0, 3], 30, 60), false, []],
    ["four-substituent alkene, one part tilted by X 40 Y 45", "four-substituent alkene", (flat) => tiltedPart(flat, [0, 1, 4], 40, 45), false, []]
  ];
  it.each(cases)("%s", async (label, name, tilt, differs, messages) => {
    const flat = drawing(name), tilted = committed(flat, tilt(flat), label);
    expect(await pictureSmiles(tilted) !== await pictureSmiles(flat)).toBe(differs);
    expect((await marksOf(tilted)).map(({ message }) => message)).toEqual(messages);
  });

  it("an allene, whose hand RDKit never reads: OpenChemLib finds it past the edge, the two atoms on one spot at the edge", async () => {
    const flat = drawing("allene");
    for (const [x, messages] of [[60, []], [89.6, [DIFFER]], [90, [DIFFER]], [120, [DIFFER]]] as [number, string[]][]) {
      const tilted = committed(flat, tiltedTo(flat, x, 0), `allene X ${x}`), marks = await marksOf(tilted);
      expect(marks.map(({ message }) => message), `${x}`).toEqual(messages);
      if (marks.length) expect(marks[0], `${x}`).toMatchObject({ atomId: moleculeOf(flat).atoms[2]!.id });
      expect(await pictureSmiles(tilted), `${x}`).toBe(await pictureSmiles(flat));
    }
  });

  it("a part tilt can turn trans into cis: both ring centers are looked at, though neither has a letter of its own", async () => {
    const flat = drawing("trans-1,4-dimethylcyclohexane"), start = await pictureSmiles(flat);
    let found = 0;
    for (let first = 0; first < 6; first++) for (const angle of [70, 80, 85]) for (const [x, y] of [[angle, 0], [0, angle]] as const) {
      const tilted = norm(tiltedPart(flat, [first, (first + 1) % 6, (first + 2) % 6], x, y)), differs = await pictureSmiles(tilted) !== start;
      found += Number(differs);
      expect((await rdkitMarks(tilted)).length > 0, `${first} X${x} Y${y}`).toBe(differs);
    }
    expect(found).toBeGreaterThan(3);
  });

  it("a resize of a tilted molecule, and a tilt back", async () => {
    const flat = drawing("wedge");
    const half = (document: ChemDraftDocument) => scaleDocumentObjectsAroundPoint(document, [moleculeOf(document).id], nativeMoleculeCenter(moleculeOf(document)), 0.5, 0.5);
    let document = committed(flat, tiltedTo(flat, 79, 0), "X 79");
    document = committed(document, half(document), "half the size");
    document = committed(document, tiltedTo(document, 78, 0), "X 78");
    expect(await marksOf(document)).toEqual([]);
    const over = committed(flat, tiltedTo(flat, 0, 120), "Y 120");
    expect(await marksOf(over)).toHaveLength(1);
    const back = committed(over, tiltedTo(over, 0, 0), "back");
    expect(isTilted(moleculeOf(back))).toBe(false);
    expect(await marksOf(back)).toEqual([]);
  });

  it("a flip of a tilted molecule means the mirror image, and its picture shows it", async () => {
    const flat = drawing("wedge"), tilted = norm(tiltedTo(flat, 60, 0));
    const flipped = norm(flipSelectedDocumentObjects({ ...tilted, selection: { ...tilted.selection, objectIds: [moleculeOf(tilted).id] } }, "horizontal"));
    expect(await marksOf(flipped)).toEqual([]);
    expect(await pictureSmiles(flipped)).not.toBe(await pictureSmiles(flat));
  });
});

it("the identity worker gives the same reading as the engine on this thread", async () => {
  const molfile = smilesMolfile({ molecule: moleculeOf(drawing("wedge")), expansions: [], placeholderAtoms: new Map() } as unknown as Parameters<typeof smilesMolfile>[0]);
  for (const letters of [false, true]) {
    const reading = await computeDrawnStereoReading(molfile, { letters });
    expect(reading?.centers).toHaveLength(1);
    expect(await readDrawnStereoOffThread(molfile, { letters })).toEqual(reading);
  }
}, 30_000);

// ---- random drawings -------------------------------------------------------------------------------------------

/** Molecules with centers, rings of them and double bonds, and some with neither. Each hand and side is drawn at random. */
const SMILES = `N[C@@H](C)C(=O)O;N[C@@H]([C@H](O)C)C(=O)O;OC(=O)[C@@H]1CCCN1;OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O;CC(C)[C@@H]1CC[C@@H](C)C[C@H]1O
CC(=C)[C@@H]1CCC(C)=CC1;CC1(C)[C@@H]2CC[C@@]1(C)C(=O)C2;CC(C)=CCC/C(C)=C/CO;C[C@]12CC[C@H]3[C@@H](CCC4=CC(=O)CC[C@]34C)[C@@H]1CC[C@@H]2O;CC(C)Cc1ccc(cc1)[C@@H](C)C(=O)O
CC1(C)S[C@@H]2[C@H](NC(=O)Cc3ccccc3)C(=O)N2[C@H]1C(=O)O;CN[C@@H](C)[C@H](O)c1ccccc1;Fc1ccc(cc1)[C@@H]1CCNC[C@H]1COc1ccc2OCOc2c1;C/C=C/C;C(=C/c1ccccc1)\\c1ccccc1;F/C=C/F
F/C(Cl)=C(Br)/I;C/C=C/C=C/C(=O)O;CCCC/C=C\\CCCC(=O)O;C[C@H]1CC[C@@H](C)CC1;C[C@H]1CCC[C@H]1C;C1CC[C@H]2CCCC[C@@H]2C1;C[C@H]1C[C@@H](C)C1;O[C@H](C(=O)O)[C@@H](O)C(=O)O
C[C@H](Br)[C@@H](C)Br;C[S@](=O)c1ccccc1;C/C(=N\\O)c1ccccc1;c1ccccc1/N=N/c1ccccc1;C[C@@](F)(Cl)Br;C[C@H](F)Cl;CC[C@H](C)[C@H](C)CC;C[C@@H]1O[C@@H]1C;O=C1O[C@H](C)[C@@H]1C
C[C@@H](O)[C@H](N)C(=O)N[C@@H](C)C(=O)O;C/C=C/[C@H](C)O;Cl/C=C/[C@@H]1CC[C@H](C)CC1;C[C@H]1C=C[C@@H](C)CC1;C1C[C@H]2CC[C@@H]1C2;C[C@]1(O)CC[C@H](C(C)C)CC1`.split(/[;\n]/);
const PLAIN = "Cc1ccccc1;C1CCCCC1;CC(=O)Oc1ccccc1C(=O)O;CC(C)=C(C)C;C1CCC=CC1;CC=C=CC".split(";");

/** A seeded generator, so that a failure names a drawing that can be made again. */
function randomFrom(seed: number) {
  let state = seed;
  const next = () => {
    state = state + 0x6d2b79f5 | 0;
    let value = Math.imul(state ^ state >>> 15, 1 | state);
    value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value;
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
  return { next, between: (low: number, high: number) => low + (high - low) * next(), one: <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]! };
}
type Random = ReturnType<typeof randomFrom>;

/** RDKit's layout of the molecule, wedges and all, at a random size and turn. */
async function randomDrawing(random: Random): Promise<{ smiles: string; stereo: boolean; document: ChemDraftDocument }> {
  const stereo = random.next() < 0.88;
  const smiles = random.one(stereo ? SMILES : PLAIN).replace(/@+/g, () => random.one(["@", "@@"])).replace(/^([^/\\]*)[/\\]/, (_all, before: string) => `${before}${random.one(["/", "\\"])}`);
  const molecule = (await ensureRdkit()).get_mol(smiles)!;
  const lines = molecule.get_molblock!().split("\n");
  molecule.delete();
  const count = Number(lines[3]!.slice(0, 3)), bonds = lines.slice(4 + count, 4 + count + Number(lines[3]!.slice(3, 6)));
  const size = random.one([14.4, 16.5, 20, 30]) / 1.5, turn = random.between(0, 2 * Math.PI), [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const nodes = lines.slice(4, 4 + count).map((text, index) => {
    const [x, y] = [Number(text.slice(0, 10)), Number(text.slice(10, 20))], element = Number(Object.entries(SYMBOLS).find(([, symbol]) => symbol === text.slice(31, 34).trim())![0]);
    return node(100 + index, 270 + (x * cos - y * sin) * size, 300 - (x * sin + y * cos) * size, element);
  });
  const lined = bonds.map((text, index) => {
    const [from, to, order, mark] = [0, 3, 6, 9].map((at) => Number(text.slice(at, at + 3)));
    return line(1000 + index, 99 + from!, 99 + to!, `${order === 1 ? "" : `Order="${order}"`} ${mark === 1 ? WEDGE : mark === 6 ? HASH : ""}`);
  });
  return { smiles, stereo, document: opened(cdxmlPage(nodes.join("") + lined.join(""))) };
}

/** Any angle, an ordinary one, or one within 6 degrees of edge-on. */
function randomAngles(random: Random, kind: "any" | "ordinary" | "edge-on"): [number, number] {
  if (kind === "ordinary") return [random.between(-75, 75), random.between(-75, 75)];
  const first = kind === "any" ? random.between(-180, 180) : random.one([90, -90]) + random.between(-6, 6);
  const second = random.one([0, kind === "any" ? random.between(-180, 180) : random.between(-30, 30)]);
  return random.next() < 0.5 ? [first, second] : [second, first];
}

/** One to eight atoms that hang together. */
function randomPart(random: Random, document: ChemDraftDocument): number[] {
  const { atoms, bonds } = moleculeOf(document), index = new Map(atoms.map(({ id }, at) => [id, at]));
  const part = new Set([Math.floor(random.next() * atoms.length)]), wanted = 1 + Math.floor(random.next() * Math.min(atoms.length - 1, 8));
  while (part.size < wanted) {
    const beside = bonds.flatMap(({ fromAtomId, toAtomId }) => {
      const [from, to] = [index.get(fromAtomId)!, index.get(toAtomId)!];
      return part.has(from) === part.has(to) ? [] : [part.has(from) ? to : from];
    });
    if (beside.length === 0) break;
    part.add(random.one(beside));
  }
  return [...part].sort((a, b) => a - b);
}

it("100 random drawings, tilted whole and in part: no misread picture without a mark, no mark on one that reads the same", async () => {
  const random = randomFrom(20261225);
  const silent: string[] = [], needless: string[] = [], counts = { tilts: 0, misread: 0, marked: 0, secondReaderOnly: 0 };
  for (let index = 0; index < 100; index++) {
    await tick();
    const { smiles, stereo, document } = await randomDrawing(random), start = await pictureSmiles(document);
    for (const [kind, whole] of [["any", true], ["edge-on", true], ["any", false], ["ordinary", false], ["edge-on", false]] as const) {
      const [x, y] = randomAngles(random, kind), part = whole ? undefined : randomPart(random, document);
      const tilted = part ? tiltedPart(document, part, x, y) : tiltedTo(document, x, y);
      if (tilted === document) continue;
      const label = `drawing ${index} ${smiles}, ${part ? `atoms ${part.join(",")}` : "whole"}, X ${x.toFixed(3)} Y ${y.toFixed(3)}`;
      const result = committed(document, tilted, label);
      const misread = await pictureSmiles(result) !== start, marks = await marksOf(result), byRdkit = await rdkitMarks(result);
      counts.tilts++;
      counts.misread += Number(misread);
      counts.marked += Number(marks.length > 0);
      if (!stereo) expect(marks, label).toEqual([]);
      if (misread && marks.length === 0) silent.push(label);
      if (!misread && byRdkit.length > 0) needless.push(label);
      if (!misread && marks.length > 0) {
        // OpenChemLib alone: the mark claims no more than that programs differ.
        counts.secondReaderOnly++;
        expect(new Set(marks.map(({ message }) => message)), label).toEqual(new Set([DIFFER]));
      }
      // The molecule still is what was drawn.
      expect(moleculeBeforeTilt(moleculeOf(result)).atoms.map(({ element }) => element), label).toEqual(moleculeOf(document).atoms.map(({ element }) => element));
    }
  }
  expect({ silent, needless }).toEqual({ silent: [], needless: [] });
  // The run is worth something only while it holds many misread pictures.
  expect(counts.tilts).toBeGreaterThan(400);
  expect(counts.misread).toBeGreaterThan(60);
  expect(counts.secondReaderOnly).toBeLessThan(counts.tilts / 50);
}, 60_000);

it("every drawing used here opens as one molecule", () => {
  for (const name of Object.keys(DRAWINGS) as DrawingName[]) expect(drawing(name).pages[0]!.objects.filter(({ type }) => type === "molecule"), name).toHaveLength(1);
});

// The flat drawing and the picture are read through the same rule for contradicting marks (chem-core/readerStereoMarks.ts),
// which is inside the readers: what the molecule means stays the flat drawing's, and only a tilt can bring a (!).
describe("a tilted center with a wedge and a hashed H", () => {
  const named = (name: string): MarkDrawing => contradictingMarkDrawings.find((drawn) => drawn.name === name)!;
  it.each([
    ["a cyclohexanol", named("cyclohexanol, H opposite the OH")],
    ["a cyclohexanol, the OH inward", ringAlcohol(6, true)],
    ["a norbornane, both bridgeheads", named("norbornanone bridgeheads")]
  ] as const)("%s keeps its letter and SMILES at every angle, unmarked at 10 degrees", async (_name, drawn) => {
    const empty = createPhase4Document("Marks");
    const flat = norm({ ...empty, pages: [{ ...empty.pages[0]!, objects: [markMolecule(drawn)] }] });
    const centers = Object.keys(drawn.letters).map((atom) => `a${atom}`);
    const reading = async (document: ChemDraftDocument) => ({
      letters: centers.map((atomId) => stereoReadoutLabel({ molecule: moleculeOf(document), atomId }, ocl)),
      smiles: await copyAsSmiles(document)
    });
    const meant = await reading(flat);
    expect(meant.letters).toEqual(Object.values(drawn.letters).map((letter) => `Stereocenter: ${letter}`));
    for (const angle of [10, 40, 80, 120]) for (const [x, y] of [[angle, 0], [0, angle], [angle, angle]] as const) {
      const label = `X ${x} Y ${y}`;
      const tilted = committed(flat, tiltedTo(flat, x, y), label);
      expect(isTilted(moleculeOf(tilted)), label).toBe(true);
      expect(await reading(tilted), label).toEqual(meant);
      const marks = await marksOf(tilted);
      if (angle === 10) expect(marks, label).toEqual([]);
      // A center is marked exactly where its picture, read through the same rule, has another letter: only the tilt does that.
      const picture = moleculeOf(tilted), atoms = picture.atoms.map((atom) => atom.id);
      const shown = ocl.perceiveStereoCentersFromMolfile(liveStereoPerceptionMolfile(picture).molfile);
      for (const [index, id] of centers.entries()) {
        expect(marks.some((mark) => "atomId" in mark && mark.atomId === id), `${label} ${id}`)
          .toBe(`Stereocenter: ${shown[atoms.indexOf(id)]!.descriptor}` !== meant.letters[index]);
      }
    }
  }, 60_000);
});

// Within about 7 degrees of edge-on the flat drawing cannot take the picture's offset: a new bond on a =CH2 must still
// not be drawn straight, or the double bond loses the E or Z the picture shows.
describe("a ligand added to a =CH2 of a molecule tilted almost edge-on", () => {
  const propene = () => opened(cdxmlPage(node(3, 86, 108) + node(4, 100, 100) + node(5, 114, 108) + line(10, 3, 4, DOUBLE) + line(11, 4, 5)));
  const sides = async (molecule: MoleculeObject) => (await computeDrawnStereoReading(stereoPerceptionMolfile(molecule)))!.doubleBonds.map(([, , side]) => side);
  const atomTarget = (document: ChemDraftDocument, index: number) =>
    ({ objectId: moleculeOf(document).id, atomId: moleculeOf(document).atoms[index]!.id, kind: "atom", distanceToPointer: 0 }) as const;
  it.each([84, 88, 96])("propene at Y %d plus the bond tool is the E the picture shows", async (angle) => {
    const flat = propene(), tilted = norm(tiltedTo(flat, 0, angle));
    const edited = norm(applySingleBondToolAtNativeAtom(tilted, atomTarget(tilted, 0)));
    const e = await sides(moleculeOf(norm(applySingleBondToolAtNativeAtom(flat, atomTarget(flat, 0)))));
    expect(e).toEqual(["trans"]);
    const molecule = moleculeOf(edited), picture = withoutFlatDrawing(molecule);
    expect(await sides({ ...picture, atoms: picture.atoms.map(({ z: _z, ...atom }) => atom) })).toEqual(e);
    expect(await sides(moleculeBeforeTilt(molecule))).toEqual(e);
  });

  it.each([84, 88, 96])("a chain extended at Y %d keeps E or Z when the bond before it is made double", async (angle) => {
    const tilted = norm(tiltedTo(propene(), 0, angle));
    const longer = norm(applySingleBondToolAtNativeAtom(tilted, atomTarget(tilted, 2)));
    const molecule = moleculeBeforeTilt(moleculeOf(longer)), middle = molecule.bonds[1]!;
    const bonds = molecule.bonds.map((bond) => ({ ...bond, order: bond.id === middle.id ? "double" as const : "single" as const }));
    expect(await sides({ ...molecule, bonds })).toHaveLength(1);
  });
});
