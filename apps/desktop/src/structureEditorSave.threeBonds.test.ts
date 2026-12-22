// Finding 8 of the first review: a structure-editor save matched its bonds to the drawn ones by place
// in a list, so a deleted or added atom or bond moved an arrow, a hydrogen bond, an id or a style onto
// another bond. The save now matches a bond by the two atoms it joins, and an atom only where the
// element sequences align one way; what it cannot match it drops, never moves, and says so. Matching
// is now by position and then order (editorSaveAtomMatch.ts, structureEditorSave.matching.test.ts);
// the cases here that cannot be matched give the editor a layout of its own.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPatches, isHydrogenBond, moleculeToMolfileV3000,
  type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import { applyEditorSaveResultWithLabelWarnings, createPhase4Document, refreshNativeSingleBondGraph } from "./documentWorkflow";
import { MemoryStorage } from "./testSupport/memoryStorage";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
afterEach(() => vi.unstubAllGlobals());

const atom = (id: string, element: string, x: number, y = 200): MoleculeAtom => ({ id, element, x, y, formalCharge: 0 });
const bond = (id: string, from: string, to: string, order: MoleculeBond["order"] = "single", display?: MoleculeBond["display"]): MoleculeBond =>
  ({ id, fromAtomId: from, toAtomId: to, order, ...(display ? { display } : {}) });
const arrow = (id: string, from: string, to: string) => bond(id, from, to, "single", { bondStyle: "dashed", dativeArrow: true });

function molecule(atoms: MoleculeAtom[], bonds: MoleculeBond[]): MoleculeObject {
  return refreshNativeSingleBondGraph({
    id: "m", type: "molecule", x: 150, y: 150, width: 180, height: 100, rotation: 0, style: {},
    structure: "", structureFormat: "smiles", atoms, bonds, superatoms: [], rGroups: []
  }, atoms, bonds);
}

function place(object: MoleculeObject): ChemDraftDocument {
  const empty = createPhase4Document("Editor");
  const pageId = empty.pages[0]!.id;
  return applyPatches(empty, [{ op: "addObject", pageId, object }, { op: "setSelection", pageId, objectIds: [object.id] }]);
}

const v3000 = (object: MoleculeObject, options: { fromDocFrame?: boolean; coordinateScale?: number } = {}) => moleculeToMolfileV3000(object,
  { kekuleBondOrders: nativeBondOrderResolution(object.atoms, object.bonds).kekuleOrders, ...options }).contents;

/**
 * Saves `edited` (what the editor hands back, written as the editor writes: no hydrogen bonds, one
 * unit to a bond) over `drawn`. `ownLayout` gives the editor a layout of its own, as Clean Up does.
 */
function save(drawn: MoleculeObject, edited: { atoms: MoleculeAtom[]; bonds: MoleculeBond[] }, options: { ownLayout?: boolean } = {}) {
  const atoms = options.ownLayout
    ? edited.atoms.map(candidate => ({ ...candidate, x: 300 + 0.64 * candidate.x - 0.77 * candidate.y, y: 50 + 0.77 * candidate.x + 0.64 * candidate.y }))
    : edited.atoms;
  const written = { ...drawn, atoms, bonds: edited.bonds.filter(candidate => !isHydrogenBond(candidate)) };
  const structure = v3000(written, { fromDocFrame: true, coordinateScale: 1 / 45 });
  const result = applyEditorSaveResultWithLabelWarnings(place(drawn), { object: { ...drawn, structure, structureFormat: "molfile-v3000" }, warnings: [] });
  const saved = result.document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  const element = (id: string) => saved.atoms.find(candidate => candidate.id === id)?.element;
  return { saved, notices: result.bondNotices, ends: (candidate: MoleculeBond) => [element(candidate.fromAtomId), element(candidate.toAtomId)] };
}
/** The dative bond lines of the written source, by atom numbers alone. */
const typeNine = (object: MoleculeObject) => v3000(object).split("\n")
  .flatMap(line => / 9 (\d+ \d+)$/.exec(line)?.[1] ?? []);

describe("a structure-editor save matches bonds by their atoms", () => {
  const atoms = [atom("c", "C", 160), atom("o", "O", 200), atom("zn", "Zn", 240), atom("n", "N", 280)];

  it("deleting a bond before an arrow leaves the arrow its id, head and direction", () => {
    const drawn = molecule(atoms, [bond("q", "c", "o"), arrow("arr", "zn", "n")]);
    const { saved, notices } = save(drawn, { atoms, bonds: [arrow("arr", "zn", "n")] });
    expect(saved.bonds).toEqual([arrow("arr", "zn", "n")]);
    expect(typeNine(saved)).toEqual(typeNine(drawn));
    expect(notices).toEqual([]);
  });

  it("a bond added before the arrow takes a fresh id, never a previous bond's", () => {
    const drawn = molecule(atoms, [bond("q", "c", "o"), arrow("arr", "zn", "n")]);
    const { saved } = save(drawn, { atoms, bonds: [bond("new", "o", "zn"), arrow("arr", "zn", "n")] });
    expect(saved.bonds.find(candidate => candidate.fromAtomId === "o" && candidate.toAtomId === "zn")?.id).not.toMatch(/^(q|arr)$/);
    expect(saved.bonds.find(candidate => candidate.id === "arr")).toEqual(arrow("arr", "zn", "n"));
    expect(saved.bonds.some(candidate => candidate.id === "q")).toBe(false);
  });

  it("an unchanged dashed single bond stays dashed; made double in the editor, it loses the style", () => {
    const pair = [atom("a", "C", 200), atom("b", "C", 240)];
    const drawn = molecule(pair, [bond("s", "a", "b", "single", { bondStyle: "dashed-single" })]);
    expect(save(drawn, { atoms: pair, bonds: drawn.bonds }).saved.bonds).toEqual(drawn.bonds);
    expect(save(drawn, { atoms: pair, bonds: [bond("s", "a", "b", "double")] }).saved.bonds[0]!.display?.bondStyle).toBeUndefined();
  });

  it("an old dashed dative bond drawn from the metal keeps its dashes and the direction it writes", () => {
    const drawn = molecule(atoms, [bond("q", "c", "o"), bond("d", "zn", "n", "single", { bondStyle: "dashed" })]);
    const { saved } = save(drawn, { atoms, bonds: drawn.bonds });
    expect(saved.bonds.find(candidate => candidate.id === "d")).toEqual(drawn.bonds[1]);
    expect(typeNine(saved)).toEqual(typeNine(drawn));
  });
});

describe("a hydrogen bond the editor never saw", () => {
  it("stays on its atoms through an unchanged save and an added atom", () => {
    const atoms = [atom("a", "O", 200), atom("b", "O", 240), atom("c", "C", 280)];
    const drawn = molecule(atoms, [bond("h", "a", "b", "hydrogen"), bond("q", "b", "c")]);
    expect(save(drawn, { atoms, bonds: drawn.bonds }).saved.bonds).toEqual(expect.arrayContaining([drawn.bonds[0]]));
    const added = save(drawn, { atoms: [...atoms, atom("x", "N", 320)], bonds: [bond("q", "b", "c"), bond("x", "c", "x")] });
    expect(added.saved.bonds.filter(isHydrogenBond)).toEqual([drawn.bonds[0]]);
    expect(added.notices).toEqual([]);
  });

  it("follows its atoms when an earlier atom is deleted and the elements still pair one way", () => {
    // C-N and a water on the N; the C is deleted in the editor, so the save renumbers the N and the O.
    const atoms = [atom("c", "C", 160), atom("n", "N", 200), atom("w", "O", 240)];
    const drawn = molecule(atoms, [bond("q", "c", "n"), bond("h", "n", "w", "hydrogen")]);
    const { saved, ends, notices } = save(drawn, { atoms: atoms.slice(1), bonds: [] });
    const hydrogenBonds = saved.bonds.filter(isHydrogenBond);
    expect(hydrogenBonds).toHaveLength(1);
    expect(ends(hydrogenBonds[0]!).sort()).toEqual(["N", "O"]);
    expect(notices).toEqual([]);
  });

  it("is removed, and the save says so, when the deleted atom cannot be told from its twins", () => {
    // Three waters, the first two hydrogen-bonded; deleting the first leaves two O the save cannot place.
    const atoms = [atom("o1", "O", 200), atom("o2", "O", 240), atom("o3", "O", 290)];
    const drawn = molecule(atoms, [bond("h", "o1", "o2", "hydrogen")]);
    const { saved, notices } = save(drawn, { atoms: atoms.slice(1), bonds: [] });
    expect(saved.bonds).toEqual([]);
    expect(notices).toEqual([expect.stringMatching(/^The structure editor's save does not show which atoms .* a hydrogen bond was removed/)]);
  });

  it("goes with its atom when the save deleted that atom for certain", () => {
    const atoms = [atom("c", "C", 160), atom("n", "N", 200), atom("w", "O", 240)];
    const drawn = molecule(atoms, [bond("q", "c", "n"), bond("h", "n", "w", "hydrogen")]);
    const { saved, notices } = save(drawn, { atoms: atoms.slice(0, 2), bonds: [bond("q", "c", "n")] });
    expect(saved.bonds).toEqual([bond("q", "c", "n")]);
    expect(notices).toEqual([]);
  });

  it("gives way to a real bond the editor drew between its atoms", () => {
    const atoms = [atom("a", "O", 200), atom("b", "O", 240)];
    const drawn = molecule(atoms, [bond("h", "a", "b", "hydrogen")]);
    const { saved } = save(drawn, { atoms, bonds: [bond("new", "a", "b")] });
    expect(saved.bonds.map(candidate => candidate.order)).toEqual(["single"]);
    expect(saved.bonds[0]!.id).not.toBe("h");
  });
});

describe("what cannot be matched is dropped, never moved", () => {
  // Two Zn then two N: with the first Zn deleted, the save cannot tell which Zn it kept.
  const atoms = [atom("z1", "Zn", 160), atom("z2", "Zn", 200, 260), atom("n1", "N", 240), atom("n2", "N", 280, 260)];

  it("an arrow between atoms the save cannot place drops to the plain dative look, its direction kept", () => {
    const drawn = molecule(atoms, [arrow("a1", "n1", "z1"), arrow("a2", "n2", "z2")]);
    const { saved, ends, notices } = save(drawn, { atoms: atoms.slice(1), bonds: [arrow("a2", "n2", "z2")] }, { ownLayout: true });
    expect(saved.bonds).toHaveLength(1);
    expect(saved.bonds[0]!.display).toEqual({ bondStyle: "dashed" });
    expect(ends(saved.bonds[0]!)).toEqual(["N", "Zn"]);
    expect(typeNine(saved)).toEqual(["3 1"]);
    expect(notices).toEqual([expect.stringMatching(/dative arrows and dashed styles were not carried/)]);
  });

  it("an arrow it cannot place drawn from a metal stays an arrow, the one look that keeps its direction", () => {
    const drawn = molecule(atoms, [arrow("a1", "z1", "n1"), arrow("a2", "z2", "n2")]);
    const { saved, ends } = save(drawn, { atoms: atoms.slice(1), bonds: [arrow("a2", "z2", "n2")] }, { ownLayout: true });
    expect(saved.bonds[0]!.display).toEqual({ bondStyle: "dashed", dativeArrow: true });
    expect(ends(saved.bonds[0]!)).toEqual(["Zn", "N"]);
    expect(typeNine(saved)).toEqual(["1 3"]);
  });

  it("the same deletion with the layout kept places the arrow by position, and keeps it", () => {
    const drawn = molecule(atoms, [arrow("a1", "n1", "z1"), arrow("a2", "n2", "z2")]);
    const { saved, notices } = save(drawn, { atoms: atoms.slice(1), bonds: [arrow("a2", "n2", "z2")] });
    expect(saved.bonds).toEqual([arrow("a2", "n2", "z2")].map(candidate => ({ ...candidate, fromAtomId: saved.atoms[2]!.id, toAtomId: saved.atoms[0]!.id })));
    expect(notices).toEqual([]);
  });

  it("a dashed single bond between atoms it cannot place becomes plain, and the save says so", () => {
    const atoms = [atom("a", "C", 160), atom("b", "C", 200), atom("c", "C", 240)];
    const drawn = molecule(atoms, [bond("s", "b", "c", "single", { bondStyle: "dashed-single" })]);
    const { saved, notices } = save(drawn, { atoms: atoms.slice(1), bonds: [bond("s", "b", "c")] });
    expect(saved.bonds.map(candidate => candidate.display)).toEqual([undefined]);
    expect(notices).toHaveLength(1);
  });
});
