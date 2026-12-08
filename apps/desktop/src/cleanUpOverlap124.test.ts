// Clean Up 2D after a Spin 3D flatten (1.2.4). The polygon-and-tree layout used to place each
// chain atom around its incoming bond as the OLD drawing had it, while putting it in the NEW
// layout. After a flatten the drawn bonds point anywhere, so a child could fold back onto the
// ring: aspirin's acetyl landed on the ring (3-8 px), R-ibuprofen's carboxyl carbon on a ring
// carbon. Even in a consistent frame, two ortho chains could pick zigzags that meet on one
// lattice point. These tests flatten the way the Spin 3D command does (`flattenSpunMolecule`
// with the app's perceivers), run Clean Up as MainWindow does (with the stereo guard), and
// check the geometry (atoms, bonds and the rendered atom labels) and what the app writes for the
// molecule.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { nativeDrawingStyleFromObjectStyle, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { insertSmilesMolecule, moleculeSmiles, nativeSingleBondGraphMetadata, pastedStructureDepictionFromMolfile, stereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import { ATOM_OVERLAP_DISTANCE_IN_BOND_LENGTHS, evaluateLayoutGeometry, evaluateLayoutQuality, moleculeLayoutLabelBoxes } from "@chemdraft/layout-engine";
import * as ocl from "@chemdraft/ocl-adapter";
import { generateSmiles2DMolfile, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { installRealRdkitModuleLoader } from "@chemdraft/rdkit-adapter/testing";
import * as w from "./documentWorkflow";
import { PRESERVE_CHEMISTRY, policyChemistryRefusals } from "./commitChemistryGuard";
import { cleanUpSkipStatus, loadCleanUpStereoReader, type CleanUpSkip, type CleanUpStereoReader } from "./cleanUpStereoGuard";
import { quatFromAxisAngle, quatToViewMatrix } from "./interaction/rotation3d";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
let reader: CleanUpStereoReader;
beforeAll(async () => { installRealRdkitModuleLoader(); await ocl.ensureOclResources(); reader = (await loadCleanUpStereoReader())!; });
afterAll(() => resetRdkitForTesting());

const ASPIRIN_CARBOXYLATE = "CC(=O)Oc1ccccc1C(=O)[O-]";
const ASPIRIN = "CC(=O)Oc1ccccc1C(=O)O";
const R_IBUPROFEN = "[C@H](C)(C(=O)O)c1ccc(CC(C)C)cc1";
const VIEWS = 12;

const moleculesOf = (d: ChemDraftDocument) => d.pages[0]!.objects.filter((o): o is MoleculeObject => o.type === "molecule");
const byId = (d: ChemDraftDocument, id: string) => moleculesOf(d).find(m => m.id === id)!;

/** The desktop SMILES paste, optionally into an existing document. */
async function drawn(smiles: string, into = w.createPhase4Document("t"), at = { x: 300, y: 300 }) {
  const depiction = pastedStructureDepictionFromMolfile(await generateSmiles2DMolfile(smiles));
  const d = w.normalizeCommittedDocument(insertSmilesMolecule(into, at, depiction, smiles, w.SMILES_PASTE_OPTIONS));
  return { d, m: moleculesOf(d).at(-1)! };
}
/** MainWindow `prepareDocumentCommit` + `commitChemistryRefusal`. */
function committed(before: ChemDraftDocument, next: ChemDraftDocument): ChemDraftDocument {
  const after = w.normalizeCommittedDocument(w.carryElectronMarksWithMovedAtoms(before, next, PRESERVE_CHEMISTRY));
  expect(policyChemistryRefusals(PRESERVE_CHEMISTRY, { before, next, after, normalize: w.committedNormalForm, markAtoms: w.committedElectronMarkAtoms })).toEqual([]);
  return after;
}
/** What Copy As SMILES writes (RDKit isomeric canonical SMILES of the drawn graph) and the formula. */
async function written(m: MoleculeObject): Promise<string> {
  return `${await moleculeSmiles(m, 0, [] as never, computeStructureIdentifiers)} ${nativeSingleBondGraphMetadata(m.atoms, m.bonds).formula}`;
}
/** Clean Up 2D with the stereo guard, as MainWindow runs it. */
async function guardedCleanUp(d: ChemDraftDocument, id: string | readonly string[]) {
  const skipped: CleanUpSkip[] = [];
  return { document: await w.cleanUpNativeMolecules2dGuarded(d, typeof id === "string" ? [id] : id, { stereoReader: reader, skipped }), skipped };
}
/** The status line MainWindow shows after a Clean Up of `ids` drawn as in `drawn` (its `cleanedStatus`). */
function shownStatus(drawn: ChemDraftDocument, after: ChemDraftDocument, ids: readonly string[], changed: boolean, skipped: readonly CleanUpSkip[]): string {
  const skip = cleanUpSkipStatus(skipped, ids.map(id => byId(drawn, id)));
  return skip && !changed ? skip : w.cleanUpStructureStatus(after, ids, changed, skip ? [skip] : []);
}
function geometry(m: MoleculeObject) {
  const index = new Map(m.atoms.map((atom, i) => [atom.id, i]));
  const bonds = m.bonds.map(b => ({ from: index.get(b.fromAtomId)!, to: index.get(b.toAtomId)! }));
  const bonded = new Set(bonds.map(b => `${Math.min(b.from, b.to)},${Math.max(b.from, b.to)}`));
  let nearest = Infinity;
  for (let i = 0; i < m.atoms.length; i++) for (let j = i + 1; j < m.atoms.length; j++) {
    if (!bonded.has(`${i},${j}`)) nearest = Math.min(nearest, Math.hypot(m.atoms[i]!.x - m.atoms[j]!.x, m.atoms[i]!.y - m.atoms[j]!.y));
  }
  const bondLength = nativeDrawingStyleFromObjectStyle(m.style).bondLengthPx;
  // The atom labels as the canvas draws them (the layout engine's label geometry).
  const labels = evaluateLayoutQuality(m.atoms, bonds, bondLength, undefined, undefined, moleculeLayoutLabelBoxes(m));
  return { nearest, bondLength, crossings: evaluateLayoutGeometry(m.atoms, bonds, bondLength).crossings.length,
    labelCollisions: [...labels.labelLabelOverlaps.map(([a, b]) => `label ${m.atoms[a]!.id}/${m.atoms[b]!.id}`),
      ...labels.labelBondOverlaps.map(([a, b]) => `label ${m.atoms[a]!.id} on bond ${m.bonds[b]!.id}`)] };
}
/** The threshold: two non-bonded atoms closer than half a bond length read as one point. It is
 *  the layout engine's own contact distance; an ideal hexagonal layout keeps them a full bond apart.
 *  No atom label may touch another label or a bond it does not belong to. */
function expectNoOverlaps(m: MoleculeObject, label: string) {
  const { nearest, bondLength, crossings, labelCollisions } = geometry(m);
  expect(nearest, `${label}: nearest non-bonded pair ${nearest.toFixed(1)} px`).toBeGreaterThanOrEqual(ATOM_OVERLAP_DISTANCE_IN_BOND_LENGTHS * bondLength);
  expect(crossings, `${label}: crossing bonds`).toBe(0);
  expect(labelCollisions, `${label}: label collisions`).toEqual([]);
}
/** Spin 3D flatten as the command commits it, from a fixed-seed conformer and view `k`. */
async function flattenedViews(smiles: string) {
  const { d, m } = await drawn(smiles);
  const conformer = await ocl.oclConformerGenerator.generate3DConformer({ molfile: stereoPerceptionMolfile(m) }, { seed: 42, optimize: "auto" });
  const views: { k: number; flat: ChemDraftDocument }[] = [];
  for (let k = 0; k < VIEWS; k++) {
    const axis = [1, 2, 3].map(v => v / Math.sqrt(14)) as [number, number, number];
    const outcome = w.flattenSpunMolecule(d, m.id, conformer.mapping.coords3dByOriginalAtom, quatToViewMatrix(quatFromAxisAngle(axis, 0.3 + k * 0.5)), {
      perceiveStereo: ocl.perceiveStereoCentersFromMolfile, perceiveDoubleBondStereo: ocl.perceiveDoubleBondStereoFromMolfile
    });
    if (outcome.status === "committed") views.push({ k, flat: committed(d, outcome.document) });
  }
  return { d, m, views };
}

describe("Clean Up 2D after a Spin 3D flatten leaves no overlapping atoms", () => {
  for (const smiles of [ASPIRIN_CARBOXYLATE, ASPIRIN]) {
    it(`${smiles}: every flattened view cleans to a layout without contacts or crossings, chemistry unchanged`, async () => {
      const { m, views } = await flattenedViews(smiles);
      const before = await written(m);
      expect(views.length).toBeGreaterThanOrEqual(8);
      for (const { k, flat } of views) {
        expect(await written(byId(flat, m.id)), `view ${k} flatten`).toBe(before);
        const { document, skipped } = await guardedCleanUp(flat, m.id);
        expect(skipped, `view ${k}`).toEqual([]);
        expect(document, `view ${k} was cleaned`).not.toBe(flat);
        const after = byId(committed(flat, document), m.id);
        expectNoOverlaps(after, `${smiles} view ${k}`);
        expect(await written(after), `view ${k}`).toBe(before);
      }
    }, 120000);
  }

  it("R-ibuprofen: Clean Up never puts two atoms on one point, and never changes its stereo", async () => {
    const { m, views } = await flattenedViews(R_IBUPROFEN);
    const before = await written(m);
    expect(before).toContain("@");
    expect(views.length).toBeGreaterThanOrEqual(8);
    for (const { k, flat } of views) {
      // The layout itself, before the stereo guard decides whether to keep it.
      expectNoOverlaps(byId(w.cleanUpNativeMolecules2d(flat, [m.id]), m.id), `view ${k} layout`);
      const { document, skipped } = await guardedCleanUp(flat, m.id);
      if (skipped.length) {
        expect(skipped, `view ${k}`).toEqual([{ objectId: m.id, reason: "changed", detail: expect.stringMatching(/^it would /) }]);
        expect(document).toBe(flat);
      } else {
        expectNoOverlaps(byId(document, m.id), `view ${k}`);
      }
      expect(await written(byId(committed(flat, document), m.id)), `view ${k}`).toBe(before);
    }
    // The pasted drawing too.
    const pasted = await drawn(R_IBUPROFEN);
    expectNoOverlaps(byId(w.cleanUpNativeMolecules2d(pasted.d, [pasted.m.id]), pasted.m.id), "pasted");
  }, 120000);
});

// Crowded ortho groups. Two isopropyls or two wedged 1-hydroxyethyls fit on the hexagonal
// lattice once the branches are reflected the right way. Two tert-butyls do not: a methyl of each
// must point at the same lattice point, whichever way they turn. That layout is worse than the
// drawing, so Clean Up keeps the drawing and says why, instead of committing atoms on top of
// each other.
describe("crowded ortho groups never come out overlapping", () => {
  for (const smiles of ["CC(C)c1ccccc1C(C)C", "C[C@H](O)c1ccccc1[C@@H](C)O", "CC(C)(C)c1ccccc1C(C)(C)C"]) {
    it(`${smiles}: pasted, nudged and flattened drawings clean without contacts or are kept`, async () => {
      const { d, m, views } = await flattenedViews(smiles);
      const before = await written(m);
      for (const [label, drawing] of [["pasted", d], ["nudged", scuffed(d, m.id)], ...views.map(v => [`view ${v.k}`, v.flat] as const)] as const) {
        const unguarded = w.cleanUpNativeMolecules2d(drawing, [m.id]);
        if (unguarded !== drawing) expectNoOverlaps(byId(unguarded, m.id), `${smiles} ${label} unguarded`);
        const { document } = await guardedCleanUp(drawing, m.id);
        if (document !== drawing) expectNoOverlaps(byId(document, m.id), `${smiles} ${label}`);
        expect(await written(byId(committed(drawing, document), m.id)), `${smiles} ${label}`).toBe(before);
      }
    }, 120000);
  }

  const CONTACTS = "tidying it would have put atoms on top of each other or on bonds";
  const KEPT_DI_TERT_BUTYL = `Clean Up left C14H22 unchanged: ${CONTACTS}.`;

  it("keeps nudged 1,2-di-tert-butylbenzene as drawn and says why", async () => {
    const { d: pasted, m } = await drawn("CC(C)(C)c1ccccc1C(C)(C)C");
    const d = scuffed(pasted, m.id);
    const { document, skipped } = await guardedCleanUp(d, m.id);
    // The refusal is recorded while laying out; the status does not run the layout again.
    expect(skipped).toEqual([{ objectId: m.id, reason: "layout", detail: CONTACTS }]);
    expect(document).toBe(d);
    expect(shownStatus(d, document, [m.id], false, skipped)).toBe(KEPT_DI_TERT_BUTYL);
    // An ordinary molecule that is already clean still says so.
    const benzoic = await drawn("OC(=O)c1ccccc1");
    const tidy = w.cleanUpNativeMolecules2d(benzoic.d, [benzoic.m.id]);
    expect(w.cleanUpStructureStatus(tidy, [benzoic.m.id], false)).toBe("Selected structure already clean");
  }, 60000);

  it("names the structure it kept even when another selected structure is cleaned", async () => {
    // Before 1.2.4's fix the refusal was found only by re-running the layout for the status, and
    // only when nothing changed: with ethanol cleaned the status said just "Cleaned up selected
    // structures", and the di-tert-butylbenzene left as drawn went unmentioned.
    const tBu = await drawn("CC(C)(C)c1ccccc1C(C)(C)C");
    const ethanol = await drawn("CCO", tBu.d, { x: 600, y: 300 });
    const d = scuffed(scuffed(ethanol.d, tBu.m.id), ethanol.m.id);
    const ids = [tBu.m.id, ethanol.m.id];
    const { document, skipped } = await guardedCleanUp(d, ids);
    expect(byId(document, tBu.m.id).atoms).toEqual(byId(d, tBu.m.id).atoms);
    expect(byId(document, ethanol.m.id).atoms).not.toEqual(byId(d, ethanol.m.id).atoms);
    expect(skipped).toEqual([{ objectId: tBu.m.id, reason: "layout", detail: CONTACTS }]);
    expect(shownStatus(d, document, ids, true, skipped)).toBe(`Cleaned up selected structures — ${KEPT_DI_TERT_BUTYL}`);
  }, 60000);
});

// Clean Up judges a layout by its rendered atom labels too. 2-(2-hydroxypropan-2-yl)benzoic acid,
// pasted and cleaned with no spin and no nudge: the 1.2.4 reflection search, scoring atoms and
// bonds only, turned the carbinol OH (a3) and the acid OH (a12) into each other, a layout the
// 1.2.3 Clean Up never made.
describe("Clean Up keeps atom labels apart", () => {
  it("CC(C)(O)c1ccccc1C(=O)O cleans with no label collisions and its chemistry unchanged", async () => {
    const { d, m } = await drawn("CC(C)(O)c1ccccc1C(=O)O");
    expect(geometry(m).labelCollisions).toEqual([]);
    const { document, skipped } = await guardedCleanUp(d, m.id);
    expect(skipped).toEqual([]);
    expect(document).not.toBe(d);
    const after = byId(committed(d, document), m.id);
    expectNoOverlaps(after, "cleaned");
    expect(await written(after)).toBe(await written(m));
  }, 60000);
});

// A chain drawn as a straight line gives the layout no turn to copy. 1.2.4 first took the same
// turn at every atom, curling 120 carbons into rings of contacts; the reflection search then spent
// about 4.4 s rescanning every atom and bond pair per trial before refusing, and the status ran it
// all again. The 1.2.3 Clean Up laid the same chain out contact-free in a few milliseconds.
describe("a straight 120-carbon chain", () => {
  it("lays out as a contact-free zigzag well under a second, and its status does not redo the layout", async () => {
    const pasted = await drawn("C".repeat(120));
    const d = { ...pasted.d, pages: pasted.d.pages.map(page => ({ ...page, objects: page.objects.map(o => o.type === "molecule" && o.id === pasted.m.id
      ? { ...o, atoms: o.atoms.map((a, i) => ({ ...a, x: 100 + 26 * i, y: 300 })) } : o) })) };
    const m = byId(d, pasted.m.id);
    const started = performance.now();
    const { document, skipped } = await guardedCleanUp(d, m.id);
    const elapsed = performance.now() - started;
    expect(skipped).toEqual([]);
    expect(document).not.toBe(d);
    // Generous: about 20 ms on an M-series laptop.
    expect(elapsed, `${elapsed.toFixed(0)} ms`).toBeLessThan(1000);
    console.info(`Clean Up of a straight 120-carbon chain: ${elapsed.toFixed(0)} ms.`);
    const after = byId(committed(d, document), m.id);
    expectNoOverlaps(after, "chain");
    const position = new Map(after.atoms.map(a => [a.id, a]));
    for (let i = 1; i < m.atoms.length - 1; i++) {
      const [p, q, r] = [m.atoms[i - 1]!, m.atoms[i]!, m.atoms[i + 1]!].map(a => position.get(a.id)!);
      const angle = Math.abs(Math.atan2(p!.y - q!.y, p!.x - q!.x) - Math.atan2(r!.y - q!.y, r!.x - q!.x)) * 180 / Math.PI;
      // Committed coordinates are rounded to 0.001 px.
      expect(Math.min(angle, 360 - angle), `bond angle at ${q!.id}`).toBeCloseTo(120, 1);
    }
    const statusStarted = performance.now();
    expect(shownStatus(d, document, [m.id], true, skipped)).toBe("Cleaned up selected structure");
    expect(performance.now() - statusStarted).toBeLessThan(250);
  }, 60000);
});

// The untangling search has a size limit. A chain whose first layout curls its end onto itself
// needs that search; under the limit Clean Up untangles and cleans it, and one atom over the limit
// it keeps the drawing and says the limit is why, instead of blaming contacts alone.
describe("the untangling size limit", () => {
  /** A straight chain of `n` carbons whose last six bonds turn the same way (a curled end); bond
   *  `doubleBond`, when given, is a double bond. */
  async function curledChain(n: number, doubleBond?: number) {
    const pasted = await drawn("CC");
    const template = pasted.m;
    let x = 100, y = 300, angle = 0;
    const atoms = Array.from({ length: n }, (_, i) => {
      const atom = { ...template.atoms[0]!, id: `c${i}`, x, y };
      if (i >= n - 6) angle += Math.PI / 3;
      x += 26 * Math.cos(angle); y += 26 * Math.sin(angle);
      return atom;
    });
    const bonds = Array.from({ length: n - 1 }, (_, i) => ({ ...template.bonds[0]!, id: `b${i}`, fromAtomId: `c${i}`, toAtomId: `c${i + 1}`,
      ...(i === doubleBond ? { order: "double" as const } : {}) }));
    const d = { ...pasted.d, pages: pasted.d.pages.map(page => ({ ...page, objects: page.objects.map(o => o.type === "molecule" && o.id === template.id
      ? { ...o, atoms, bonds } : o) })) };
    return { d, id: template.id };
  }

  it("cleans a 400-atom chain with a curled end, and keeps a 401-atom one naming the limit", async () => {
    const under = await curledChain(400);
    const cleaned = await guardedCleanUp(under.d, under.id);
    expect(cleaned.skipped).toEqual([]);
    expect(cleaned.document).not.toBe(under.d);
    expect(geometry(byId(cleaned.document, under.id)).nearest).toBeGreaterThanOrEqual(ATOM_OVERLAP_DISTANCE_IN_BOND_LENGTHS * geometry(byId(cleaned.document, under.id)).bondLength);

    const over = await curledChain(401);
    const kept = await guardedCleanUp(over.d, over.id);
    expect(kept.document).toBe(over.d);
    const detail = "it has more than 400 atoms in one piece, too many for Clean Up to untangle, and tidying it would have put atoms on top of each other or on bonds";
    expect(kept.skipped).toEqual([{ objectId: over.id, reason: "layout", detail }]);
    expect(shownStatus(over.d, kept.document, [over.id], false, kept.skipped)).toBe(`Clean Up left C401H804 unchanged: ${detail}.`);
  }, 60000);

  it("reads the stereo of a 400-atom chain whose export carries a double bond, and keeps it when E/Z would appear", async () => {
    // Clean Up checks every proposed layout before committing it. Here the structure has a
    // double bond drawn in the straight part of the chain, which the zigzag layout would give an E/Z.
    const chain = await curledChain(400, 199);
    const read: MoleculeObject[] = [];
    const counted: CleanUpStereoReader = molecule => { read.push(molecule); return reader(molecule); };
    const skipped: CleanUpSkip[] = [];
    const started = performance.now();
    const document = await w.cleanUpNativeMolecules2dGuarded(chain.d, [chain.id], { stereoReader: counted, skipped });
    const elapsed = performance.now() - started;
    expect(read).toHaveLength(2);
    const detail = "it would give its C200=C201 double bond an E/Z geometry it is not drawn with";
    expect(skipped).toEqual([{ objectId: chain.id, reason: "changed", detail }]);
    expect(document).toBe(chain.d);
    // Generous: about 0.3 s on an M-series laptop, the layout's own time plus tens of milliseconds of reading.
    expect(elapsed, `${elapsed.toFixed(0)} ms`).toBeLessThan(5000);
    console.info(`Clean Up of a 400-atom chain with a double bond, read before and after: ${elapsed.toFixed(0)} ms.`);
  }, 60000);
});

// Ordinary molecules (one ring at most, so the polygon-and-tree route), pasted and nudged by up
// to 3 px so there is something to clean. Before the fix, 4 of these 20 (benzoic acid,
// acetophenone, paracetamol, ibuprofen) already came out with overlapping atoms, and chains kept
// the nudge in their angles (old incoming bond +/- 120 degrees). Now every one comes out with
// ideal bond lengths and no contacts; the six whose layout was already ideal before the fix are
// pinned to exactly the coordinates it produced then.
const ORDINARY = ["CCO", "CCCCCC", "OC(=O)c1ccccc1", "OC1CCCCC1", "Cc1ccccc1", "CC(=O)c1ccccc1", "Nc1ccccc1", "c1ccncc1",
  "CCCC(=O)O", "CC(C)CO", "OCC(O)CO", "CCN(CC)CC", "CC(C)(C)c1ccc(O)cc1", "OC(=O)CCC(=O)O", "CC(=O)Nc1ccc(O)cc1",
  "COc1ccccc1O", "C=CC(=O)OCC", "ClCCCl", "CC(C)Cc1ccc(cc1)C(C)C(=O)O", "Cn1ccnc1"];
const UNCHANGED: Record<string, string> = {
  "CCO": "[[\"a0\",280.6,300.3],[\"a1\",301.5,293.3],[\"a2\",317.9,307.9]]",
  "OC1CCCCC1": "[[\"a0\",317.9,264.8],[\"a1\",310.1,285.3],[\"a2\",323.9,302.4],[\"a3\",316,323],[\"a4\",294.3,326.4],[\"a5\",280.4,309.3],[\"a6\",288.3,288.8]]",
  "Cc1ccccc1": "[[\"a0\",317.9,264.8],[\"a1\",310.1,285.3],[\"a2\",323.9,302.4],[\"a3\",316,323],[\"a4\",294.3,326.4],[\"a5\",280.4,309.3],[\"a6\",288.3,288.8]]",
  "Nc1ccccc1": "[[\"a0\",317.9,264.8],[\"a1\",310.1,285.3],[\"a2\",323.9,302.4],[\"a3\",316,323],[\"a4\",294.3,326.4],[\"a5\",280.4,309.3],[\"a6\",288.3,288.8]]",
  "c1ccncc1": "[[\"a0\",321.4,296.7],[\"a1\",313.4,317.2],[\"a2\",291.7,320.5],[\"a3\",277.9,303.3],[\"a4\",285.9,282.8],[\"a5\",307.7,279.5]]",
  "Cn1ccnc1": "[[\"a0\",271.7,300.2],[\"a1\",293.7,300.1],[\"a2\",306.6,282.2],[\"a3\",327.5,288.9],[\"a4\",327.7,310.9],[\"a5\",306.8,317.8]]",
};

function scuffed(d: ChemDraftDocument, id: string): ChemDraftDocument {
  return {
    ...d,
    pages: d.pages.map(page => ({
      ...page,
      objects: page.objects.map(o => o.type === "molecule" && o.id === id
        ? { ...o, atoms: o.atoms.map((a, i) => ({ ...a, x: a.x + ((i * 7) % 5) - 2, y: a.y + ((i * 11) % 7) - 3 })) }
        : o)
    }))
  };
}
const coordinates = (m: MoleculeObject) => JSON.stringify(m.atoms.map(a => [a.id, Math.round(a.x * 10) / 10, Math.round(a.y * 10) / 10]));

describe("ordinary molecules still clean up", () => {
  it("20 ordinary molecules: ideal bond lengths, no contacts, chemistry unchanged; already-ideal layouts unchanged", async () => {
    expect(ORDINARY).toHaveLength(20);
    const printed: Record<string, string> = {};
    const results: { smiles: string; before: MoleculeObject; after: MoleculeObject; skipped: unknown[] }[] = [];
    for (const smiles of ORDINARY) {
      const pasted = await drawn(smiles);
      const d = scuffed(pasted.d, pasted.m.id);
      const { document, skipped } = await guardedCleanUp(d, pasted.m.id);
      const after = byId(committed(d, document), pasted.m.id);
      printed[smiles] = coordinates(after);
      results.push({ smiles, before: pasted.m, after, skipped });
    }
    for (const { smiles, before, after, skipped } of results) {
      expect(skipped, smiles).toEqual([]);
      expectNoOverlaps(after, smiles);
      expect(await written(after), smiles).toBe(await written(before));
      const lengths = after.bonds.map(b => {
        const from = after.atoms.find(a => a.id === b.fromAtomId)!, to = after.atoms.find(a => a.id === b.toAtomId)!;
        return Math.hypot(from.x - to.x, from.y - to.y);
      });
      const target = nativeDrawingStyleFromObjectStyle(after.style).bondLengthPx;
      for (const length of lengths) expect(Math.abs(length - target), `${smiles} bond length ${length}`).toBeLessThan(0.5);
      if (smiles in UNCHANGED) expect(printed[smiles], smiles).toBe(UNCHANGED[smiles]);
    }
  }, 120000);
});
