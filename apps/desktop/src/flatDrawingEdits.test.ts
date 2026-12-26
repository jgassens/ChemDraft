// An edit of a tilted molecule is an edit of the drawing it was tilted from: the same edit on both gives the same molecule.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { applyPatch, chemicalBonds, serializeDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { isTilted, moleculeBeforeTilt, moleculeSmiles } from "@chemdraft/document-workflow-core";
import { resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { installRealRdkitModuleLoader } from "@chemdraft/rdkit-adapter/testing";
import * as w from "./documentWorkflow";
import { DOUBLE, DRAWINGS, HASH, cdxmlPage, line, moleculeOf, moleculesOf, node, opened, tiltedTo } from "./testSupport/tiltDrawings";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeAll(() => installRealRdkitModuleLoader());
afterAll(() => resetRdkitForTesting());
afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)));

type Edit = (document: ChemDraftDocument) => ChemDraftDocument;
const norm = w.normalizeCommittedDocument;
const meanings = async (document: ChemDraftDocument) =>
  (await Promise.all(moleculesOf(document).map((molecule) => moleculeSmiles(molecule, 0, [], computeStructureIdentifiers)))).sort();
const atomAt = (document: ChemDraftDocument, index: number, which = 0) => {
  const { id: objectId, atoms } = moleculesOf(document)[which]!;
  return { kind: "atom" as const, objectId, atomId: atoms[index]!.id, distanceToPointer: 0 };
};
const bondAt = (document: ChemDraftDocument, index: number) => {
  const { id: objectId, bonds } = moleculeOf(document), { id: bondId, fromAtomId, toAtomId } = bonds[index]!;
  return { kind: "bond" as const, objectId, bondId, fromAtomId, toAtomId, distanceToPointer: 0 };
};
const written = (document: ChemDraftDocument, changes: Partial<MoleculeObject>) => applyPatch(document, { op: "updateObject", objectId: moleculeOf(document).id, changes });
const withAtom = (index: number, change: Partial<MoleculeAtom>): Edit => (d) =>
  written(d, { atoms: moleculeOf(d).atoms.map((atom, at) => at === index ? { ...atom, ...change } : atom) });
/** A bond drawn from an atom of one molecule, or of the same, to another atom. */
const bonded = (from: number, fromAtom: number, to: number, toAtom: number): Edit => (d) =>
  w.applyFreeformSingleBondToolAtPoint(d, moleculesOf(d)[from]!.id, atomAt(d, fromAtom, from).atomId, moleculesOf(d)[to]!.atoms[toAtom]!, { forceCustomLength: true });

/** A chain drawn from atom 5 of the first molecule that ends on atom 0 of the second, which is moved there first. */
const chained: Edit = (d) => {
  const start = moleculeOf(d).atoms[5]!, drawChain: Edit = (document) => w.applyNativeChainTool(document, start, { x: start.x, y: start.y + 75 }, atomAt(document, 5));
  const end = moleculeOf(drawChain(w.moveDocumentObjects(d, [moleculesOf(d)[1]!.id], 100, 300))).atoms.at(-1)!, { id, atoms } = moleculesOf(d)[1]!;
  return drawChain(w.moveDocumentObjects(d, [id], end.x - atoms[0]!.x, end.y - atoms[0]!.y));
};

/** A drawing moved aside, on ids of its own. */
const aside = (body: string, dx: number, dy: number) => body.replace(/ p="(\S+) (\S+)"/g, (_all, x: string, y: string) => ` p="${Number(x) + dx} ${Number(y) + dy}"`)
  .replace(/ (id|B|E)="(\d+)"/g, (_all, key: string, value: string) => ` ${key}="${Number(value) + 100}"`);
/** The wedged center with a chain on its methyl. */
const CHAIN = DRAWINGS.wedge + node(7, 70, 108) + node(8, 56, 100) + line(13, 6, 7) + line(14, 7, 8);
/** An E double bond (atoms 1 and 2) and, beyond a CH2, a hashed center (atom 4). */
const ALKENE = node(3, 72, 100) + node(4, 86, 108) + node(5, 100, 100) + node(6, 114, 108) + node(7, 128, 100) + node(8, 128, 84, 9) + node(9, 142, 108) +
  line(10, 3, 4) + line(11, 4, 5, DOUBLE) + line(12, 5, 6) + line(13, 6, 7) + line(14, 7, 8, HASH) + line(15, 7, 9);
const TILTS = [[40, 0], [90, 0], [0, 120]] as const;

const expectSameEdit = async (flat: ChemDraftDocument, tilted: ChemDraftDocument, edit: Edit) => {
  const onFlat = edit(flat), onTilted = edit(tilted);
  expect(onFlat).not.toBe(flat);
  expect(onTilted).not.toBe(tilted);
  const want = await meanings(norm(onFlat)), after = norm(onTilted);
  expect(await meanings(after)).toEqual(want);
  // The record stays, on every molecule when every one was tilted, and on the joined one when any was.
  expect(moleculesOf(after).some(isTilted)).toBe(moleculesOf(tilted).some(isTilted));
  if (moleculesOf(tilted).every(isTilted)) expect(moleculesOf(after).every(isTilted)).toBe(true);
  const { document, warnings } = w.openNativeDocument(serializeDocument(after));
  expect(warnings).toEqual([]);
  expect(await meanings(document!)).toEqual(want);
  return { want, after };
};

describe.each(TILTS)("a molecule tilted to X %s Y %s", (x, y) => {
  it.each<[string, string, Edit]>([
    ["an element", CHAIN, (d) => w.applyNativeAtomElementTarget(d, atomAt(d, 2), "Br")],
    ["a label", CHAIN, (d) => w.applyNativeAtomElementTarget(d, atomAt(d, 2), "OMe", { literal: true })],
    ["a charge", CHAIN, (d) => w.applyChargeToolAtNativeAtom(d, { kind: "charge", charge: 1 }, atomAt(d, 5))],
    ["an isotope", CHAIN, withAtom(3, { isotope: 13 })],
    ["a bond order", CHAIN, (d) => w.applyNativeMoleculeBondOrderValueTarget(d, bondAt(d, 4), "double")],
    ["an E double bond made single", ALKENE, (d) => w.applyNativeMoleculeBondOrderValueTarget(d, bondAt(d, 1), "single")],
    ["a hash for the wedge", CHAIN, (d) => w.applyNativeBondDisplayStyleTarget(d, bondAt(d, 2), "hashed")],
    ["a wedge at another bond of the center", ALKENE, (d) => w.applyNativeBondDisplayStyleTarget(d, bondAt(d, 5), "wedge")],
    ["a typed group that takes a bond", CHAIN, (d) => w.commitNativeAtomLabelTarget(d, atomAt(d, 4), "Ph", { literal: true }).document],
    ["the bond tool", CHAIN, (d) => w.applySingleBondToolAtNativeAtom(d, atomAt(d, 5))],
    ["the bond tool at a double bond", ALKENE, (d) => w.applySingleBondToolAtNativeAtom(d, atomAt(d, 2))],
    ["the chain tool", ALKENE, (d) => w.applyNativeChainTool(d, moleculeOf(d).atoms[3]!, { x: moleculeOf(d).atoms[3]!.x, y: moleculeOf(d).atoms[3]!.y + 70 }, atomAt(d, 3))],
    ["a ring on an atom", ALKENE, (d) => w.applyNativeRingAttachAtAtomTarget(d, atomAt(d, 2), "cyclopentane")],
    ["a ring fused to a bond", CHAIN, (d) => w.applyNativeRingFuseAtBondTarget(d, bondAt(d, 4), "cyclohexane")],
    ["a template on an atom", CHAIN, (d) => w.applyNativeTemplateToolAtTarget(d, atomAt(d, 5), { x: moleculeOf(d).atoms[5]!.x - 20, y: moleculeOf(d).atoms[5]!.y }, "benzene")],
    ["an atom deleted", CHAIN, (d) => w.applyNativeMoleculeDeleteTarget(d, atomAt(d, 5))],
    ["a bond deleted", ALKENE, (d) => w.applyNativeMoleculeDeleteTarget(d, bondAt(d, 3))],
    ["a bond between two of its atoms", CHAIN, bonded(0, 1, 0, 5)],
    ["a plugin's write of atoms and bonds", CHAIN, (d) => {
      const { atoms, bonds } = moleculeOf(d), end = atoms[5]!;
      return written(d, { atoms: [...atoms.map((atom, index) => index === 2 ? { ...atom, element: "Br" } : atom), { ...end, id: "new", element: "O", x: end.x - 14, y: end.y + 8 }],
        bonds: [...bonds, { id: "newBond", fromAtomId: end.id, toAtomId: "new", order: "single" }] });
    }]
  ])("%s: the molecule is that of the same edit before the tilt", async (_name, body, edit) => {
    const flat = opened(cdxmlPage(body));
    await expectSameEdit(flat, norm(tiltedTo(flat, x, y)), edit);
  });

  it.each([[[]], [[0]], [[1]], [[0, 1]]])("a bond to another molecule, with %j of the two tilted, drawn from either", async (which: number[]) => {
    const flat = opened(cdxmlPage(CHAIN, aside(ALKENE, 130, 70)));
    let tilted = flat;
    for (const index of which) tilted = norm(tiltedTo(tilted, x, y, index));
    for (const edit of [bonded(0, 5, 1, 0), bonded(1, 0, 0, 5), bonded(0, 5, 1, 3), bonded(1, 3, 0, 5), chained]) {
      const { want, after } = await expectSameEdit(flat, tilted, edit);
      expect(moleculesOf(after)).toHaveLength(1);
      expect(want.join()).toMatch(/@.*[/\\]|[/\\].*@/);
      expect(isTilted(moleculeOf(after))).toBe(which.length > 0);
    }
  });

  it("a pasted copy of a tilted molecule, bonded to it", async () => {
    const paste: Edit = (d) => norm(w.pasteSelectionClipboardPayload(d,
      w.parseSelectionClipboardPayload(w.serializeSelectionClipboardPayload(w.createSelectionClipboardPayload({ ...d, selection: { ...d.selection, objectIds: [moleculeOf(d).id] } })!))!,
      { x: 250, y: 160 }));
    const flat = opened(cdxmlPage(CHAIN));
    await expectSameEdit(paste(flat), paste(norm(tiltedTo(flat, x, y))), bonded(0, 5, 1, 5));
  });
});

it("an edit adds to the drawing and leaves the rest of it, also when another tilt follows", async () => {
  const flat = opened(cdxmlPage(CHAIN)), tilted = norm(tiltedTo(flat, 0, 120));
  const edited = norm(w.applySingleBondToolAtNativeAtom(tilted, atomAt(tilted, 5)));
  const shape = (molecule: MoleculeObject, count: number) => molecule.atoms.slice(0, count).map(({ x, y }) => [x - molecule.atoms[0]!.x, y - molecule.atoms[0]!.y]);
  shape(moleculeBeforeTilt(moleculeOf(edited)), 6).forEach(([dx, dy], index) => {
    expect(dx).toBeCloseTo(shape(moleculeOf(flat), 6)[index]![0]!, 6);
    expect(dy).toBeCloseTo(shape(moleculeOf(flat), 6)[index]![1]!, 6);
  });
  const again = norm(tiltedTo(edited, 30, 40));
  expect(moleculeBeforeTilt(moleculeOf(again)).atoms).toHaveLength(7);
  expect(await meanings(again)).toEqual(await meanings(edited));
});

// ---- 300 random edits ------------------------------------------------------------------------------------------

function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Whether the edit gave the narrow end of a wedge or hash one more bond. Which hand that is depends on the gap the bond is drawn in. */
const addsToCenter = (before: ChemDraftDocument, after: ChemDraftDocument): boolean => {
  const atOf = (document: ChemDraftDocument) => moleculesOf(document).flatMap(({ atoms, bonds }) => atoms.map((atom) => ({
    at: `${atom.x},${atom.y}`, count: chemicalBonds(bonds).filter((bond) => bond.fromAtomId === atom.id || bond.toAtomId === atom.id).length,
    marked: bonds.some((bond) => bond.fromAtomId === atom.id && /wedge|hashed/.test(bond.display?.bondStyle ?? "")) })));
  const old = new Map(atOf(before).map(({ at, count }) => [at, count]));
  return atOf(after).some(({ at, count, marked }) => marked && count > (old.get(at) ?? count));
};
/** Whether a double bond of this flat drawing has two ligands on one side, where a drawing says no E or Z. */
const crowdsDoubleBond = (document: ChemDraftDocument): boolean => moleculesOf(document).some((molecule) => {
  const { atoms, bonds } = moleculeBeforeTilt(molecule), at = new Map(atoms.map((atom) => [atom.id, atom]));
  return bonds.filter(({ order }) => order === "double").some(({ id, fromAtomId, toAtomId }) => [[fromAtomId, toAtomId], [toAtomId, fromAtomId]].some(([near, far]) => {
    const [a, b] = [at.get(near!)!, at.get(far!)!];
    const sides = bonds.filter((bond) => bond.id !== id && (bond.fromAtomId === near || bond.toAtomId === near)).map((bond) => {
      const { x, y } = at.get(bond.fromAtomId === near ? bond.toAtomId : bond.fromAtomId)!;
      return Math.sign((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x));
    });
    return sides.length === 2 && sides[0] === sides[1];
  }));
});

it("300 random edits of tilted molecules: each molecule is that of the same edit before the tilt", async () => {
  const random = seeded(20261225), below = (count: number) => Math.floor(random() * count), pick = <T,>(list: readonly T[]) => list[below(list.length)]!;
  const { allene: _allene, ...drawn } = DRAWINGS, starts: Record<string, string> = { ...drawn, CHAIN, ALKENE };
  const unexplained: string[] = [], explained: string[] = [];
  let done = 0, stereo = 0;
  while (done < 300) {
    const name = pick(Object.keys(starts)), guest = random() < 0.25 ? pick(["wedge", "hash", "turned", "E-but-2-ene"] as const) : undefined;
    const flat = opened(cdxmlPage(starts[name]!, ...(guest ? [aside(DRAWINGS[guest], 70 + 60 * random(), 80 * random() - 40)] : [])));
    const [x, y] = random() < 0.5 ? pick(TILTS) : [below(360) - 180, below(360) - 180];
    const { atoms, bonds } = moleculeOf(flat), a = below(atoms.length), other = below(atoms.length), b = below(bonds.length), g = below(4), tilts = guest ? 1 + below(3) : 1;
    let tilted = flat;
    if (tilts & 1) tilted = norm(tiltedTo(tilted, x, y));
    if (tilts & 2) tilted = norm(tiltedTo(tilted, y, x, 1));
    const [kind, edit] = pick<[string, Edit]>(guest ? [["join", bonded(0, a, 1, g)], ["join from the other", bonded(1, g, 0, a)]] : [
      ["element", (d) => w.applyNativeAtomElementTarget(d, atomAt(d, a), "N")],
      ["label", (d) => w.applyNativeAtomElementTarget(d, atomAt(d, a), "OMe", { literal: true })],
      ["charge", (d) => w.applyChargeToolAtNativeAtom(d, { kind: "charge", charge: 1 }, atomAt(d, a))],
      ["isotope", withAtom(a, { isotope: 40 })],
      ["order", (d) => w.applyNativeMoleculeBondOrderValueTarget(d, bondAt(d, b), bonds[b]!.order === "double" ? "single" : "double")],
      ["mark", (d) => w.applyNativeBondDisplayStyleTarget(d, bondAt(d, b), bonds[b]!.display?.bondStyle === "wedge" ? "hashed" : "wedge")],
      ["bond tool", (d) => w.applySingleBondToolAtNativeAtom(d, atomAt(d, a))],
      ["chain", (d) => w.applyNativeChainTool(d, moleculeOf(d).atoms[a]!, undefined, atomAt(d, a))],
      ["ring on an atom", (d) => w.applyNativeRingAttachAtAtomTarget(d, atomAt(d, a), "cyclopentane")],
      ["ring on a bond", (d) => w.applyNativeRingFuseAtBondTarget(d, bondAt(d, b), "cyclohexane")],
      ["ring closure", bonded(0, a, 0, other)],
      ["atom deleted", (d) => w.applyNativeMoleculeDeleteTarget(d, atomAt(d, a))],
      ["bond deleted", (d) => w.applyNativeMoleculeDeleteTarget(d, bondAt(d, b))]
    ]);
    const onFlat = edit(flat), onTilted = edit(tilted);
    // A tool aims at what the picture shows: refused in one of the two, or ended on another atom there, it was not the same edit.
    const graph = (document: ChemDraftDocument) => moleculesOf(document).map((molecule) => [molecule.atoms.map(({ id, element }) => id + element),
      molecule.bonds.map(({ fromAtomId, toAtomId, order }) => [[fromAtomId, toAtomId].sort(), order])]);
    if (onFlat === flat || onTilted === tilted || JSON.stringify(graph(onFlat)) !== JSON.stringify(graph(onTilted))) continue;
    done += 1;
    const before = norm(onFlat), after = norm(onTilted), [want, got] = [(await meanings(before)).join(), (await meanings(after)).join()];
    const what = `${name} ${guest ?? ""} X ${x} Y ${y} ${kind} atom ${a} bond ${b} tilted ${tilts}: ${want} against ${got}`;
    if (/[@/\\]/.test(want)) stereo += 1;
    if (tilts & 1) expect(isTilted(moleculeOf(after)), what).toBe(true);
    for (const molecule of moleculesOf(after)) {
      const at = new Map(moleculeBeforeTilt(molecule).atoms.map((atom) => [atom.id, atom]));
      for (const { fromAtomId, toAtomId } of molecule.bonds) {
        expect(Math.hypot(at.get(fromAtomId)!.x - at.get(toAtomId)!.x, at.get(fromAtomId)!.y - at.get(toAtomId)!.y), what).toBeGreaterThan(0.4);
      }
    }
    if (want !== got) (addsToCenter(flat, onFlat) || crowdsDoubleBond(before) ? explained : unexplained).push(what);
  }
  expect(unexplained).toEqual([]);
  expect(stereo).toBeGreaterThan(120);
  // Two reasons, both seen before the tilt too. A fourth ligand on a wedged center makes a new center, whose hand is the one of the gap it
  // is drawn in, and the picture shows other gaps. A ligand drawn on the side of a double bond that is taken says no E or Z.
  expect(explained.length, explained.join("\n")).toBeLessThan(4);
}, 60_000);
