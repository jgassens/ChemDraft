import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { createSmilesMolecule, stereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import * as ocl from "@chemdraft/ocl-adapter";
import { buildObjectCanvasMenu } from "./canvasContextMenuModel";
import { popupNativeCanvasMenu } from "./nativeCanvasContextMenu";
import {
  loadStereoEngine, resetStereoEngineForTests, resolveStereoReadout, stereoReadoutLabel, stereoReadoutMolfile,
  stereoReadoutRequest, stereoReadoutTargetFromPart, type StereoEngine
} from "./stereoReadout";

const tauriInvoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauriInvoke }));

const engine: StereoEngine = ocl;

function molecule(smiles: string): MoleculeObject {
  return createSmilesMolecule(createEmptyDocument(), { x: 300, y: 250 }, ocl.depictSmiles2D(smiles), smiles);
}
const mirrored = (source: MoleculeObject): MoleculeObject =>
  ({ ...source, atoms: source.atoms.map(atom => ({ ...atom, x: 600 - atom.x })) });
const doubleBond = (source: MoleculeObject) => source.bonds.find(bond => bond.order === "double")!;

// Expected descriptors were checked with `pnpm -s chemdraft stereo --smiles ...` (2026-11-24):
// [C@H] ibuprofen → atom 10 S, [C@@H] → R, unwedged → unspecified; C/C=C/C → E, C/C=C\C → Z.
const S_IBUPROFEN = "CC(C)Cc1ccc(cc1)[C@H](C)C(=O)O";
const R_IBUPROFEN = "CC(C)Cc1ccc(cc1)[C@@H](C)C(=O)O";
const STEREOCENTRE_INDEX = 10;

describe("stereo readout from the existing OCL perceiver", () => {
  it("reads R/S from a drawn wedge, and the opposite from its mirror image", () => {
    const s = molecule(S_IBUPROFEN);
    const centre = s.atoms[STEREOCENTRE_INDEX]!;
    expect(centre.element).toBe("C");
    expect(s.bonds.some(bond => (bond.fromAtomId === centre.id || bond.toAtomId === centre.id) &&
      (bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed"))).toBe(true);
    expect(stereoReadoutLabel({ molecule: s, atomId: centre.id }, engine)).toBe("Stereocenter: S");
    expect(stereoReadoutLabel({ molecule: mirrored(s), atomId: centre.id }, engine)).toBe("Stereocenter: R");
    const r = molecule(R_IBUPROFEN);
    expect(stereoReadoutLabel({ molecule: r, atomId: r.atoms[STEREOCENTRE_INDEX]!.id }, engine)).toBe("Stereocenter: R");
  });

  it("shows nothing for a non-stereogenic atom or an undrawn stereocentre", () => {
    const s = molecule(S_IBUPROFEN);
    expect(stereoReadoutLabel({ molecule: s, atomId: s.atoms[0]!.id }, engine)).toBeUndefined();
    const racemic = molecule("CC(C)Cc1ccc(cc1)C(C)C(=O)O");
    expect(engine.perceiveStereoCentersFromMolfile).toBeDefined();
    expect(stereoReadoutLabel({ molecule: racemic, atomId: racemic.atoms[STEREOCENTRE_INDEX]!.id }, engine)).toBeUndefined();
    expect(stereoReadoutLabel({ molecule: s, atomId: "missing" }, engine)).toBeUndefined();
  });

  it("reads E/Z on a defined double bond and nothing on an unspecified or non-double bond", () => {
    const e = molecule("C/C=C/C"), z = molecule("C/C=C\\C");
    expect(stereoReadoutLabel({ molecule: e, bondId: doubleBond(e).id }, engine)).toBe("Double bond: E");
    expect(stereoReadoutLabel({ molecule: z, bondId: doubleBond(z).id }, engine)).toBe("Double bond: Z");
    const either = { ...e, bonds: e.bonds.map(bond => bond.order === "double" ? { ...bond, stereo: "either" as const } : bond) };
    expect(stereoReadoutLabel({ molecule: either, bondId: doubleBond(either).id }, engine)).toBeUndefined();
    const terminal = molecule("C=CC");
    expect(stereoReadoutLabel({ molecule: terminal, bondId: doubleBond(terminal).id }, engine)).toBeUndefined();
    expect(stereoReadoutLabel({ molecule: e, bondId: e.bonds.find(bond => bond.order === "single")!.id }, engine)).toBeUndefined();
  });

  it("shows nothing when the engine throws, and never recomputes CIP itself", () => {
    const s = molecule(S_IBUPROFEN);
    const failing: StereoEngine = {
      perceiveStereoCentersFromMolfile: () => { throw new Error("engine down"); },
      perceiveDoubleBondStereoFromMolfile: () => { throw new Error("engine down"); }
    };
    expect(stereoReadoutLabel({ molecule: s, atomId: s.atoms[STEREOCENTRE_INDEX]!.id }, failing)).toBeUndefined();
    const fixed: StereoEngine = {
      perceiveStereoCentersFromMolfile: vi.fn(() => s.atoms.map(() => ({ isStereoCenter: true, descriptor: "R" as const }))),
      perceiveDoubleBondStereoFromMolfile: vi.fn(() => [])
    };
    // Whatever the engine says is what the row says: the label is the engine's descriptor.
    expect(stereoReadoutLabel({ molecule: s, atomId: s.atoms[STEREOCENTRE_INDEX]!.id }, fixed)).toBe("Stereocenter: R");
    expect(fixed.perceiveStereoCentersFromMolfile).toHaveBeenCalledOnce();
  });
});

/** Collapses the atoms after `keepIndex` in `removeFrom..` into one labelled atom at `keepIndex`,
 * the way a drawn abbreviation stands in for a group. */
function abbreviate(source: MoleculeObject, keepIndex: number, removeFrom: number, label: string): MoleculeObject {
  const kept = source.atoms[keepIndex]!.id;
  const removed = new Set(source.atoms.slice(removeFrom).map(atom => atom.id));
  return {
    ...source,
    atoms: source.atoms.filter(atom => !removed.has(atom.id)).map(atom => atom.id === kept ? { ...atom, element: label, labelLiteral: true } : atom),
    bonds: source.bonds.filter(bond => !removed.has(bond.fromAtomId) && !removed.has(bond.toAtomId))
  };
}
const relabel = (source: MoleculeObject, index: number, label: string): MoleculeObject =>
  ({ ...source, atoms: source.atoms.map((atom, i) => i === index ? { ...atom, element: label } : atom) });

// (S)-1-phenylethylamine: atom 1 is the centre (N > Ph > CH3 > H); atom 3 is the ipso carbon.
const S_PHENYLETHYLAMINE = "N[C@@H](C)c1ccccc1";

describe("typed labels are read through their expansion, or decline (AGENTS.md §8)", () => {
  it.each([
    ["C/C=C/OC", "C/C=C\\OC", 3, 4, "OMe"],
    ["Cl/C=C(/C)CC", "Cl/C=C(\\C)CC", 4, 5, "Et"]
  ])("matches expanded double bond groups in both geometries", (first, second, keep, remove, label) => {
    const results = [first, second].map(smiles => {
      const expanded = molecule(smiles);
      const typed = abbreviate(expanded, keep, remove, label);
      const expected = stereoReadoutLabel({ molecule: expanded, bondId: doubleBond(expanded).id }, engine);
      expect(expected).toMatch(/^Double bond: [EZ]$/);
      expect(stereoReadoutLabel({ molecule: typed, bondId: doubleBond(typed).id }, engine)).toBe(expected);
      return expected;
    });
    expect(results[0]).not.toBe(results[1]);
  });

  it.each([
    ["Pr", "O[C@H](C)CCC"],
    ["Ac", "Cl[C@H](C)C(=O)C"],
    ["Ts", "Br[C@H](C)S(=O)(=O)c1ccc(C)cc1"]
  ])("uses the expanded priority for %s instead of the old element reading", (label, smiles) => {
    let expanded = molecule(smiles);
    const keep = 3;
    if (label === "Ts") {
      const centre = expanded.atoms[1]!.id, sulfur = expanded.atoms[keep]!.id;
      expanded = { ...expanded, bonds: expanded.bonds.map(bond => ({ ...bond, display:
        bond.fromAtomId === centre && bond.toAtomId === sulfur ? { bondStyle: "wedge" as const } : undefined })) };
    }
    const typed = abbreviate(expanded, keep, keep + 1, label);
    const atomId = expanded.atoms[1]!.id;
    const expected = stereoReadoutLabel({ molecule: expanded, atomId }, engine);
    expect(expected).toMatch(/^Stereocenter: [RS]$/);
    expect(stereoReadoutLabel({ molecule: typed, atomId }, engine)).toBe(expected);
    const old = engine.perceiveStereoCentersFromMolfile(stereoPerceptionMolfile(typed))[1];
    expect(old?.descriptor).toBe(expected === "Stereocenter: R" ? "S" : "R");
  });

  it("keeps a decided centre beside an unrelated group with an undecided centre", () => {
    const expanded = molecule("N[C@@H](C)CCC(C)CC");
    const typed = abbreviate(expanded, 5, 6, "CHMeEt");
    const atomId = expanded.atoms[1]!.id;
    const expected = stereoReadoutLabel({ molecule: expanded, atomId }, engine);
    expect(expected).toMatch(/^Stereocenter: [RS]$/);
    expect(stereoReadoutLabel({ molecule: typed, atomId }, engine)).toBe(expected);
  });
  /** `source` with a wedge starting at atom `from`, pointing to atom `to`, and no other on that bond. */
  const wedged = (source: MoleculeObject, from: number, to: number): MoleculeObject => {
    const fromAtomId = source.atoms[from]!.id, toAtomId = source.atoms[to]!.id;
    return { ...source, bonds: source.bonds.map(bond =>
      [bond.fromAtomId, bond.toAtomId].includes(fromAtomId) && [bond.fromAtomId, bond.toAtomId].includes(toAtomId)
        ? { ...bond, fromAtomId, toAtomId, display: { bondStyle: "wedge" as const } } : bond) };
  };
  /** The raw engine's letter for drawn atom `index`, read from the molfile the readout uses. */
  const rawCentre = (source: MoleculeObject, index: number) =>
    engine.perceiveStereoCentersFromMolfile(stereoReadoutMolfile(source)!)[index]?.descriptor;
  const rawDoubles = (source: MoleculeObject) =>
    engine.perceiveDoubleBondStereoFromMolfile(stereoReadoutMolfile(source)!).map(entry => entry.descriptor);

  it.each(["CMeEt", "CEtMe"])("declines generated geometry on a double bond end labelled %s", label => {
    const drawn = abbreviate(molecule("F/C=C(/C)CC"), 2, 3, label);
    expect(stereoReadoutMolfile(drawn)).toBeDefined();
    expect(rawDoubles(drawn)).toEqual([expect.stringMatching(/^[EZ]$/)]);
    expect(stereoReadoutLabel({ molecule: drawn, bondId: doubleBond(drawn).id }, engine)).toBeUndefined();
  });

  it.each(["CHMeEt", "CHEtMe"])("declines generated geometry on a centre labelled %s", label => {
    const drawn = wedged(abbreviate(molecule("F[C@H](C)CC"), 1, 2, label), 1, 0);
    expect(stereoReadoutMolfile(drawn)).toBeDefined();
    expect(rawCentre(drawn, 1)).toMatch(/^[RS]$/);
    expect(stereoReadoutLabel({ molecule: drawn, atomId: drawn.atoms[1]!.id }, engine)).toBeUndefined();
  });

  // Two arms that differ only in E/Z, one of them drawn and one made up by the label's expansion.
  const TWO_ARMS = "F[C@H](/C=C(/C)CC)C=C(C)CC";

  it("shows no letter for a centre or double bond ranked against a label's made-up double bond", () => {
    const drawn = ["CMeEt", "CEtMe"].map(label => abbreviate(molecule(TWO_ARMS), 8, 9, label));
    // The raw engine letters the remote centre for at least one spelling of the same group.
    expect(drawn.map(source => rawCentre(source, 1))).toContainEqual(expect.stringMatching(/^[RS]$/));
    for (const source of drawn) {
      expect(stereoReadoutLabel({ molecule: source, atomId: source.atoms[1]!.id }, engine)).toBeUndefined();
      for (const bond of source.bonds.filter(candidate => candidate.order === "double")) {
        expect(stereoReadoutLabel({ molecule: source, bondId: bond.id }, engine)).toBeUndefined();
      }
    }
  });

  it("declines a remote centre when a label with a stereocentre of its own is wedged", () => {
    const drawn = wedged(abbreviate(molecule("N[C@@H](C)CCC(C)CC"), 5, 6, "CHMeEt"), 5, 4);
    expect(rawCentre(drawn, 1)).toMatch(/^[RS]$/);
    expect(rawCentre(drawn, 5)).toMatch(/^[RS]$/);
    expect(stereoReadoutLabel({ molecule: drawn, atomId: drawn.atoms[1]!.id }, engine)).toBeUndefined();
  });

  it("keeps the letters of a separate piece beside a declined one", () => {
    // Atoms 0-5 are their own piece; the two-arm molecule starts at atom 6.
    const drawn = abbreviate(molecule(`C/C=C/[C@H](N)O.${TWO_ARMS}`), 14, 15, "CMeEt");
    const piece = molecule("C/C=C/[C@H](N)O");
    const centre = stereoReadoutLabel({ molecule: piece, atomId: piece.atoms[3]!.id }, engine);
    expect(centre).toMatch(/^Stereocenter: [RS]$/);
    expect(stereoReadoutLabel({ molecule: drawn, atomId: drawn.atoms[7]!.id }, engine)).toBeUndefined();
    expect(stereoReadoutLabel({ molecule: drawn, atomId: drawn.atoms[3]!.id }, engine)).toBe(centre);
    expect(stereoReadoutLabel({ molecule: drawn, bondId: doubleBond(drawn).id }, engine)).toBe("Double bond: E");
  });

  it("rejects oversized drawn molecules before expanding labels", () => {
    const source = molecule("CC");
    const oversized = { ...source, atoms: Array.from({ length: 1000 }, (_, i) => ({ ...source.atoms[0]!, id: `a${i}`, element: "Pr" })) };
    expect(stereoReadoutMolfile(oversized)).toBeUndefined();
    const tooManyBonds = { ...source, bonds: Array.from({ length: 1000 }, (_, i) => ({ ...source.bonds[0]!, id: `b${i}` })) };
    expect(stereoReadoutMolfile(tooManyBonds)).toBeUndefined();
  });
  it.each([
    ["Pr", "CCC"], ["Ac", "C(=O)C"], ["Ts", "S(=O)(=O)c1ccc(C)cc1"],
    ["OMe", "OC"], ["CO2Et", "C(=O)OCC"], ["NHBoc", "NC(=O)OC(C)(C)C"]
  ])("matches drawn-out %s in both directions", (label, group) => {
    for (const chirality of ["@", "@@"]) {
      const expanded = molecule(`N[C${chirality}H](C)${group}`);
      const abbreviated = abbreviate(expanded, 3, 4, label);
      const atomId = expanded.atoms[1]!.id;
      const expected = stereoReadoutLabel({ molecule: expanded, atomId }, engine);
      expect(expected).toMatch(/^Stereocenter: [RS]$/);
      expect(stereoReadoutLabel({ molecule: abbreviated, atomId }, engine)).toBe(expected);
    }
  });

  it("reads a centre next to Ph using its expanded structure", () => {
    const expanded = molecule(S_PHENYLETHYLAMINE);
    const centreId = expanded.atoms[1]!.id;
    expect(stereoReadoutLabel({ molecule: expanded, atomId: centreId }, engine)).toBe("Stereocenter: S");
    const ph = abbreviate(expanded, 3, 4, "Ph");
    expect(ph.atoms.map(atom => atom.element)).toEqual(["N", "C", "C", "Ph"]);
    // The perceiver alone would answer R here: the "Ph" placeholder does not rank as phenyl.
    expect(engine.perceiveStereoCentersFromMolfile(stereoPerceptionMolfile(ph))[1]).toEqual({ isStereoCenter: true, descriptor: "R" });
    expect(stereoReadoutLabel({ molecule: ph, atomId: centreId }, engine)).toBe("Stereocenter: S");
  });

  it.each(["R1", "R", "*", "unknownword"])("declines every atom and bond in a molecule holding a %s label", label => {
    // The label sits on a methyl far from the centre, and still nothing is shown for the molecule.
    const s = relabel(molecule(S_IBUPROFEN), 0, label);
    expect(stereoReadoutMolfile(s)).toBeUndefined();
    expect(stereoReadoutLabel({ molecule: s, atomId: s.atoms[STEREOCENTRE_INDEX]!.id }, engine)).toBeUndefined();
    const e = relabel(molecule("C/C=C/CC"), 4, label);
    expect(stereoReadoutLabel({ molecule: e, bondId: doubleBond(e).id }, engine)).toBeUndefined();
  });

  it("still reads R/S and E/Z in plain molecules, including D and T isotope symbols", () => {
    const s = molecule(S_IBUPROFEN);
    expect(stereoReadoutMolfile(s)).toBe(stereoPerceptionMolfile(s));
    expect(stereoReadoutLabel({ molecule: s, atomId: s.atoms[STEREOCENTRE_INDEX]!.id }, engine)).toBe("Stereocenter: S");
    // A drawn "D" or "T" atom is written as that symbol, which is hydrogen, not a placeholder.
    for (const isotope of ["D", "T"]) {
      const labelled = relabel(molecule("C/C=C/CC"), 4, isotope);
      expect(stereoReadoutMolfile(labelled)?.split("\n")[8]?.slice(31, 34).trim()).toBe(isotope);
      expect(stereoReadoutLabel({ molecule: labelled, bondId: doubleBond(labelled).id }, engine)).toBe("Double bond: E");
    }
  });

  it("keeps an unbonded typed Pr as an element", () => {
    const source = molecule("[Pr]");
    const lone = { ...source, atoms: source.atoms.map(atom => ({ ...atom, labelLiteral: true })) };
    expect(stereoReadoutMolfile(lone)?.split("\n")[4]?.slice(31, 34).trim()).toBe("Pr");
    expect(stereoReadoutLabel({ molecule: lone, atomId: lone.atoms[0]!.id }, engine)).toBeUndefined();
  });

  it("keeps the index mapping across a disconnected second component", () => {
    // Two ibuprofen components in one molecule object, S then R; the second centre is atom 15 + 10.
    const two = molecule(`${S_IBUPROFEN}.${R_IBUPROFEN}`);
    expect(two.atoms).toHaveLength(30);
    expect(stereoReadoutLabel({ molecule: two, atomId: two.atoms[STEREOCENTRE_INDEX]!.id }, engine)).toBe("Stereocenter: S");
    expect(stereoReadoutLabel({ molecule: two, atomId: two.atoms[15 + STEREOCENTRE_INDEX]!.id }, engine)).toBe("Stereocenter: R");
    expect(stereoReadoutLabel({ molecule: two, atomId: two.atoms[15]!.id }, engine)).toBeUndefined();
    // An unreadable label in either component declines the whole molecule object.
    const labelled = relabel(two, 15, "R");
    expect(stereoReadoutLabel({ molecule: labelled, atomId: labelled.atoms[STEREOCENTRE_INDEX]!.id }, engine)).toBeUndefined();
    // A Ph in a different molecule object leaves this one alone.
    const other = abbreviate(molecule(S_PHENYLETHYLAMINE), 3, 4, "Ph");
    expect(stereoReadoutLabel({ molecule: other, atomId: other.atoms[1]!.id }, engine)).toBe("Stereocenter: S");
    expect(stereoReadoutLabel({ molecule: two, atomId: two.atoms[15 + STEREOCENTRE_INDEX]!.id }, engine)).toBe("Stereocenter: R");
  });

  it("reports ring E/Z exactly as the engine does, and nothing where it reports none", () => {
    // Expected values checked against perceiveDoubleBondStereoFromMolfile (2026-11-24).
    for (const [smiles, expected] of [
      ["C1=C\\CCCCCC/1", "Double bond: Z"], // cis-cyclooctene
      ["C1=C/CCCCCC/1", "Double bond: E"], // trans-cyclooctene
      ["C1=CCCCC1", undefined] // cyclohexene: the engine assigns no E/Z
    ] as const) {
      const ring = molecule(smiles);
      const bond = doubleBond(ring);
      const index = (id: string) => ring.atoms.findIndex(atom => atom.id === id);
      const reported = engine.perceiveDoubleBondStereoFromMolfile(stereoPerceptionMolfile(ring)).find(entry =>
        [entry.from, entry.to].sort().join() === [index(bond.fromAtomId), index(bond.toAtomId)].sort().join());
      const engineLabel = reported?.descriptor === "E" || reported?.descriptor === "Z" ? `Double bond: ${reported.descriptor}` : undefined;
      expect(stereoReadoutLabel({ molecule: ring, bondId: bond.id }, engine), smiles).toBe(engineLabel);
      expect(engineLabel, smiles).toBe(expected);
    }
  });
});

describe("lazy engine loading", () => {
  afterEach(() => resetStereoEngineForTests());

  it("loads the engine once and resolves the label", async () => {
    const s = molecule(S_IBUPROFEN);
    const importer = vi.fn(async () => engine);
    const load = () => loadStereoEngine(importer);
    const request = stereoReadoutRequest(s, { kind: "atom", atomId: s.atoms[STEREOCENTRE_INDEX]!.id }, load)!;
    expect(await request()).toBe("Stereocenter: S");
    expect(await request()).toBe("Stereocenter: S");
    expect(importer).toHaveBeenCalledOnce();
  });

  it("resolves undefined when the engine is unavailable, and retries the load next time", async () => {
    const s = molecule(S_IBUPROFEN);
    const target = { molecule: s, atomId: s.atoms[STEREOCENTRE_INDEX]!.id };
    const importer = vi.fn().mockRejectedValueOnce(new Error("chunk failed")).mockResolvedValue(engine);
    await expect(resolveStereoReadout(target, () => loadStereoEngine(importer))).resolves.toBeUndefined();
    await expect(resolveStereoReadout(target, () => loadStereoEngine(importer))).resolves.toBe("Stereocenter: S");
    expect(importer).toHaveBeenCalledTimes(2);
  });

  it("the default loader imports the real adapter", async () => {
    const loaded = await loadStereoEngine();
    expect(loaded.perceiveStereoCentersFromMolfile).toBe(ocl.perceiveStereoCentersFromMolfile);
  });

  it("only atoms and bonds carry a readout target", () => {
    const s = molecule(S_IBUPROFEN);
    expect(stereoReadoutTargetFromPart(s, { kind: "ring" })).toBeUndefined();
    expect(stereoReadoutTargetFromPart(undefined, { kind: "atom", atomId: "a" })).toBeUndefined();
    expect(stereoReadoutRequest(s, { kind: "parts" })).toBeUndefined();
    expect(stereoReadoutTargetFromPart(s, { kind: "bond", bondId: "b" })).toEqual({ molecule: s, bondId: "b" });
  });
});

// One Tauri command serves both macOS and Windows (canvas_context_menu.rs has no platform branch).
describe("native canvas menu path (macOS and Windows)", () => {
  afterEach(() => { tauriInvoke.mockReset(); vi.useRealTimers(); });
  const items = buildObjectCanvasMenu({ objectIndex: 0, objectCount: 1, targetKind: "atom" });

  it("puts the readout first as a disabled, unroutable item", async () => {
    tauriInvoke.mockResolvedValue("canvas-context:any:0");
    const result = await popupNativeCanvasMenu(items, { x: 1, y: 2 }, { loadStereoReadout: async () => "Stereocenter: R" });
    const [, args] = tauriInvoke.mock.calls[0]!;
    const sent = (args as { items: Array<Record<string, unknown>> }).items;
    expect(sent[0]).toMatchObject({ kind: "item", label: "Stereocenter: R", enabled: false });
    expect(sent[1]).toEqual({ kind: "separator" });
    expect(sent[2]).toMatchObject({ label: "Cut" });
    // Selecting the readout row (were the OS to report it) invokes nothing.
    const invoke = vi.fn();
    expect(result!.select(invoke)).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("omits the row when the readout is undefined or rejects", async () => {
    tauriInvoke.mockResolvedValue(null);
    await popupNativeCanvasMenu(items, { x: 1, y: 2 }, { loadStereoReadout: async () => undefined });
    await popupNativeCanvasMenu(items, { x: 1, y: 2 }, { loadStereoReadout: () => Promise.reject(new Error("x")) });
    for (const [, args] of tauriInvoke.mock.calls) {
      expect((args as { items: Array<{ label?: string }> }).items[0]!.label).toBe("Cut");
    }
  });

  it("opens without the row rather than waiting on a slow engine load", async () => {
    vi.useFakeTimers();
    tauriInvoke.mockResolvedValue(null);
    const pending = popupNativeCanvasMenu(items, { x: 1, y: 2 }, {
      loadStereoReadout: () => new Promise(() => {}), stereoReadoutBudgetMs: 50
    });
    await vi.advanceTimersByTimeAsync(50);
    await pending;
    expect((tauriInvoke.mock.calls[0]![1] as { items: Array<{ label?: string }> }).items[0]!.label).toBe("Cut");
  });
});
