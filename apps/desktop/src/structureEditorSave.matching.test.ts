// A structure-editor save must cost the user nothing when the edit is ordinary: adding an atom to a
// molecule with several equal carbons keeps every bond id, color, arrow, dashed style and hydrogen
// bond. Atoms are matched by position, then by order between them (editorSaveAtomMatch.ts); where
// neither decides, an ordinary drawing is saved as 6304ec56 saved it and the three newer marks are
// dropped with a notice, never put on another bond. Every case goes through the host's Apply path
// (`applyKetcherSave`) and its status line, with the editor's V3000 written as the editor writes it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPatches, isHydrogenBond, moleculeToMolfileV3000,
  type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import {
  applyEditorSaveResultWithLabelWarnings, createPhase4Document, editorSaveOutcome, refreshNativeSingleBondGraph
} from "./documentWorkflow";
import { applyKetcherSave } from "./KetcherEditorHost";
import { MemoryStorage } from "./testSupport/memoryStorage";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
afterEach(() => vi.unstubAllGlobals());

const atom = (id: string, element: string, x: number, y: number): MoleculeAtom => ({ id, element, x, y, formalCharge: 0 });
const bond = (id: string, from: string, to: string, order: MoleculeBond["order"] = "single", display?: MoleculeBond["display"]): MoleculeBond =>
  ({ id, fromAtomId: from, toAtomId: to, order, ...(display ? { display } : {}) });

const COLORS = { b1: "#ff0000", b2: "#0000ff", b3: "#00ff00", b7: "#ffa500", h: "#800080" };

/**
 * Five carbons in an irregular chain, a carbonyl oxygen with a water above it (hydrogen bond), an
 * N-to-Zn arrow, a dashed single bond, and colors on some bonds. `ordinary` has none of the three
 * newer bonds: a plain bond where the dashed single was, an old dashed dative bond, no water bond.
 */
function drawing(ordinary = false): MoleculeObject {
  const atoms = [
    atom("c1", "C", 100, 200), atom("c2", "C", 140, 222), atom("c3", "C", 180, 200), atom("c4", "C", 220, 222),
    atom("c5", "C", 260, 200), atom("o1", "O", 180, 155), atom("n1", "N", 300, 222), atom("zn", "Zn", 345, 200),
    atom("w", "O", 180, 95)
  ];
  const bonds = [
    bond("b1", "c1", "c2"),
    bond("b2", "c2", "c3", "single", ordinary ? undefined : { bondStyle: "dashed-single" }),
    bond("b3", "c3", "c4"), bond("b4", "c4", "c5"), bond("b5", "c3", "o1", "double"), bond("b6", "c5", "n1"),
    bond("b7", "n1", "zn", "single", ordinary ? { bondStyle: "dashed" } : { bondStyle: "dashed", dativeArrow: true }),
    ...(ordinary ? [] : [bond("h", "o1", "w", "hydrogen")])
  ];
  const colors = ordinary ? { b1: COLORS.b1, b2: COLORS.b2, b3: COLORS.b3, b7: COLORS.b7 } : COLORS;
  const object = refreshNativeSingleBondGraph({
    id: "m", type: "molecule", x: 150, y: 150, width: 180, height: 100, rotation: 0, style: { bondColors: colors },
    structure: "", structureFormat: "smiles", atoms, bonds, superatoms: [], rGroups: []
  }, atoms, bonds);
  return { ...object, style: { ...object.style, bondColors: colors } };
}

function place(object: MoleculeObject): ChemDraftDocument {
  const empty = createPhase4Document("Editor");
  const pageId = empty.pages[0]!.id;
  return applyPatches(empty, [{ op: "addObject", pageId, object }, { op: "setSelection", pageId, objectIds: [object.id] }]);
}

const v3000 = (object: MoleculeObject, options: { fromDocFrame?: boolean; coordinateScale?: number } = {}) => moleculeToMolfileV3000(object,
  { kekuleBondOrders: nativeBondOrderResolution(object.atoms, object.bonds).kekuleOrders, ...options }).contents;

interface Edit { atoms: MoleculeAtom[]; bonds: MoleculeBond[] }

/**
 * What the editor hands back for `edit`: a V3000 of its atoms and bonds in order, y up, with no
 * hydrogen bond (it never saw one), run through the host's `applyKetcherSave` and the same status
 * line the window shows.
 */
async function applyEdit(drawn: MoleculeObject, edit: Edit) {
  const written = { ...drawn, ...edit, bonds: edit.bonds.filter(candidate => !isHydrogenBond(candidate)) };
  const structure = v3000(written, { fromDocFrame: true, coordinateScale: 1 / 45 });
  const statuses: string[] = [];
  let applied: ReturnType<typeof applyEditorSaveResultWithLabelWarnings> | undefined;
  await applyKetcherSave({ saveObject: async () => ({ object: { ...drawn, structure, structureFormat: "molfile-v3000" as const }, warnings: [] }) },
    result => {
      applied = applyEditorSaveResultWithLabelWarnings(place(drawn), result);
      return applied.refusal ? false : editorSaveOutcome(applied);
    }, status => statuses.push(status));
  const saved = applied!.document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  // The save keeps the editor's list order, so the editor's i-th atom is the saved i-th atom.
  const of = (editorAtomId: string) => saved.atoms[edit.atoms.findIndex(candidate => candidate.id === editorAtomId)];
  return { saved, status: statuses.at(-1)!, notices: applied!.bondNotices, structure, of };
}

const DEFAULT_STATUS = "Applied Ketcher molecule edit";
const survivors = (drawn: MoleculeObject, without: string[]): Edit => ({
  atoms: drawn.atoms.filter(candidate => !without.includes(candidate.id)),
  bonds: drawn.bonds.filter(candidate => !without.includes(candidate.fromAtomId) && !without.includes(candidate.toAtomId))
});
const mapAtoms = (edit: Edit, change: (candidate: MoleculeAtom) => MoleculeAtom): Edit => ({ ...edit, atoms: edit.atoms.map(change) });

/** The saved bond between the saved atoms of these two editor atoms. */
function bondBetween(result: Awaited<ReturnType<typeof applyEdit>>, from: string, to: string) {
  const a = result.of(from), b = result.of(to);
  return result.saved.bonds.find(candidate =>
    (candidate.fromAtomId === a?.id && candidate.toAtomId === b?.id) || (candidate.fromAtomId === b?.id && candidate.toAtomId === a?.id));
}

/** What every previous bond must still be after an edit that leaves it alone: its id, style and color. */
function expectKept(drawn: MoleculeObject, result: Awaited<ReturnType<typeof applyEdit>>, except: string[] = []) {
  const atomById = new Map(drawn.atoms.map(candidate => [candidate.id, candidate]));
  for (const before of drawn.bonds.filter(candidate => !except.includes(candidate.id))) {
    const found = result.saved.bonds.find(candidate => candidate.id === before.id);
    expect(found, `bond ${before.id}`).toBeDefined();
    expect(found!.order).toBe(before.order);
    expect(found!.display, `display of ${before.id}`).toEqual(before.display);
    const sameEnds = (candidateAtomId: string, previousAtomId: string) => {
      const previous = atomById.get(previousAtomId)!;
      const saved = result.saved.atoms.find(candidate => candidate.id === candidateAtomId)!;
      return saved.element === previous.element;
    };
    expect(sameEnds(found!.fromAtomId, before.fromAtomId) && sameEnds(found!.toAtomId, before.toAtomId), `ends of ${before.id}`).toBe(true);
  }
  const colors = result.saved.style.bondColors as Record<string, string>;
  for (const id of Object.keys(drawn.style.bondColors as Record<string, string>).filter(candidate => !except.includes(candidate))) {
    expect(colors[id], `color of ${id}`).toBe((drawn.style.bondColors as Record<string, string>)[id]);
  }
}

describe("an ordinary edit in the structure editor costs the user nothing", () => {
  const drawn = drawing();
  const [o1, w] = [drawn.atoms[5]!, drawn.atoms[8]!];

  it("adding an atom keeps every id, color, arrow, dashed style and hydrogen bond", async () => {
    const result = await applyEdit(drawn, {
      atoms: [...drawn.atoms, atom("x", "C", 60, 222)],
      bonds: [...drawn.bonds, bond("bx", "c1", "x")]
    });
    expectKept(drawn, result);
    expect(result.saved.bonds).toHaveLength(drawn.bonds.length + 1);
    const added = bondBetween(result, "c1", "x")!;
    expect(drawn.bonds.map(candidate => candidate.id)).not.toContain(added.id);
    expect(Object.keys(result.saved.style.bondColors as object)).not.toContain(added.id);
    expect(result.notices).toEqual([]);
    expect(result.status).toBe(DEFAULT_STATUS);
    expect(result.saved.bonds.filter(isHydrogenBond)).toHaveLength(1);
  });

  it("deleting a far atom keeps what is left, and removes only what hung on it", async () => {
    const result = await applyEdit(drawn, survivors(drawn, ["c1"]));
    expectKept(drawn, result, ["b1"]);
    expect(result.saved.bonds.map(candidate => candidate.id).sort()).toEqual(["b2", "b3", "b4", "b5", "b6", "b7", "h"]);
    expect(result.status).toBe(DEFAULT_STATUS);
  });

  it("changing a far bond keeps its id and color, and everything else", async () => {
    const edit = { atoms: drawn.atoms, bonds: drawn.bonds.map(candidate => candidate.id === "b4" ? { ...candidate, order: "double" as const } : candidate) };
    const result = await applyEdit(drawn, edit);
    expectKept(drawn, result, ["b4"]);
    expect(result.saved.bonds.find(candidate => candidate.id === "b4")!.order).toBe("double");
    expect(result.status).toBe(DEFAULT_STATUS);
  });

  it("changing a far element leaves that atom the same atom, and every bond on it", async () => {
    const result = await applyEdit(drawn, mapAtoms({ atoms: drawn.atoms, bonds: drawn.bonds },
      candidate => candidate.id === "c5" ? { ...candidate, element: "S" } : candidate));
    expectKept(drawn, result, ["b4", "b6"]);
    expect(result.saved.bonds.find(candidate => candidate.id === "b4")).toMatchObject({ order: "single" });
    expect(result.saved.bonds.find(candidate => candidate.id === "b6")).toMatchObject({ order: "single" });
    expect(result.saved.style.bondColors).toMatchObject(COLORS);
    expect(result.of("c5")?.element).toBe("S");
    expect(result.status).toBe(DEFAULT_STATUS);
  });

  it("moving everything, or scaling everything, changes nothing about the bonds", async () => {
    const edit = { atoms: drawn.atoms, bonds: drawn.bonds };
    for (const change of [
      (candidate: MoleculeAtom) => ({ ...candidate, x: candidate.x + 55, y: candidate.y - 31 }),
      (candidate: MoleculeAtom) => ({ ...candidate, x: candidate.x * 1.7, y: candidate.y * 1.7 })
    ]) {
      const result = await applyEdit(drawn, mapAtoms(edit, change));
      expectKept(drawn, result);
      expect(result.notices).toEqual([]);
      expect(result.status).toBe(DEFAULT_STATUS);
    }
  });

  it("deleting the first of three oxygens and adding a new one does not hand its hydrogen bond to another oxygen", async () => {
    const withThird = [...drawn.atoms, atom("o2", "O", 60, 222)];
    const bonds = [...drawn.bonds, bond("b8", "c1", "o2")];
    const three = { ...drawn, atoms: withThird, bonds };
    const result = await applyEdit(three, {
      atoms: [...withThird.filter(candidate => candidate.id !== "o1"), atom("o3", "O", 230, 150)],
      bonds: [...bonds.filter(candidate => candidate.id !== "b5" && candidate.id !== "h"), bond("b9", "c4", "o3")]
    });
    expect(result.saved.bonds.filter(isHydrogenBond)).toEqual([]);
    expect(result.saved.bonds.some(candidate => candidate.id === "h")).toBe(false);
    expect(result.saved.bonds.some(candidate => candidate.id === "b8")).toBe(true);
    expect(result.status).toBe(DEFAULT_STATUS);
    // The water that was bonded to the deleted oxygen is still there, and is not hydrogen-bonded.
    expect(result.of("w")?.element).toBe("O");
  });

  it("an unchanged Apply changes nothing: ids, styles, colors, hydrogen bond, positions and sizes", async () => {
    const result = await applyEdit(drawn, { atoms: drawn.atoms, bonds: drawn.bonds });
    expect(result.saved.bonds).toEqual(drawn.bonds);
    expect(result.saved.style.bondColors).toEqual(COLORS);
    expect(result.status).toBe(DEFAULT_STATUS);
    result.saved.atoms.forEach((saved, index) => {
      expect(saved.x).toBeCloseTo(drawn.atoms[index]!.x, 2);
      expect(saved.y).toBeCloseTo(drawn.atoms[index]!.y, 2);
    });
    expect([result.saved.x, result.saved.y, result.saved.width, result.saved.height].map(Math.round))
      .toEqual([drawn.x, drawn.y, drawn.width, drawn.height].map(Math.round));
    // The long hydrogen bond is no bond of the drawing the editor saw, so it must not set the scale.
    expect(Math.hypot(o1.x - w.x, o1.y - w.y)).toBeGreaterThan(55);
  });
});

describe("what the editor's own layout leaves no way to match", () => {
  /** A Clean Up: every atom on a layout of the editor's own (a rotation with a warp). */
  const cleanUp = (candidate: MoleculeAtom): MoleculeAtom => ({ ...candidate,
    x: 400 + 0.64 * candidate.x - 0.77 * candidate.y + 12 * Math.sin(candidate.y / 17),
    y: 100 + 0.77 * candidate.x + 0.64 * candidate.y });

  it("saves a drawing with none of the three newer bonds exactly as 6304ec56 did: ids by place in the list", async () => {
    const ordinary = drawing(true);
    const result = await applyEdit(ordinary, mapAtoms({ atoms: ordinary.atoms, bonds: ordinary.bonds }, cleanUp));
    expect(result.saved.bonds.map(candidate => candidate.id)).toEqual(ordinary.bonds.map(candidate => candidate.id));
    expect(result.saved.atoms.map(candidate => candidate.id)).toEqual(ordinary.atoms.map(candidate => candidate.id));
    expect(result.saved.bonds.map(candidate => candidate.order)).toEqual(ordinary.bonds.map(candidate => candidate.order));
    expect(result.saved.bonds.find(candidate => candidate.id === "b7")!.display).toEqual({ bondStyle: "dashed" });
    expect(result.notices).toEqual([]);
    expect(result.status).toBe(DEFAULT_STATUS);
  });

  it("drops the arrow, the dashed style and the hydrogen bond, and tells the user, never moving them", async () => {
    const result = await applyEdit(drawing(), mapAtoms({ atoms: drawing().atoms, bonds: drawing().bonds }, cleanUp));
    expect(result.saved.bonds.filter(isHydrogenBond)).toEqual([]);
    expect(result.saved.bonds.some(candidate => candidate.display?.bondStyle === "dashed-single")).toBe(false);
    expect(result.saved.bonds.some(candidate => candidate.display?.dativeArrow === true)).toBe(false);
    expect(result.saved.bonds.find(candidate => candidate.order === "double")).toBeDefined();
    expect(result.status).toMatch(/does not show which atoms are the ones drawn before/);
    expect(result.status).toMatch(/dative arrows and dashed styles were not carried/);
    expect(result.status).toMatch(/a hydrogen bond was removed/);
    // The marked bonds' ids are not given to other bonds, so no color of theirs can land on one.
    for (const id of ["b2", "b7", "h"]) expect(result.saved.bonds.map(candidate => candidate.id)).not.toContain(id);
  });
});

describe("the same edits on an ordinary drawing, against 6304ec56", () => {
  const drawn = drawing(true);
  /** 6304ec56's ids: by place in the list. Where the bond at that place is the right one, ours is the same. */
  const legacyId = (index: number) => drawn.bonds[index]?.id;

  it.each([
    ["adding an atom", { atoms: [...drawn.atoms, atom("x", "C", 60, 222)], bonds: [...drawn.bonds, bond("bx", "c1", "x")] }],
    ["changing a far bond", { atoms: drawn.atoms, bonds: drawn.bonds.map(candidate => candidate.id === "b4" ? { ...candidate, order: "double" as const } : candidate) }],
    ["moving everything", mapAtoms({ atoms: drawn.atoms, bonds: drawn.bonds }, candidate => ({ ...candidate, x: candidate.x + 55, y: candidate.y - 31 }))],
    ["an unchanged save", { atoms: drawn.atoms, bonds: drawn.bonds }],
    ["deleting a far atom", survivors(drawn, ["c1"])]
  ])("%s keeps every id 6304ec56 kept rightly", async (_name, edit) => {
    const result = await applyEdit(drawn, edit);
    edit.bonds.forEach((truth, index) => {
      if (legacyId(index) === truth.id) expect(result.saved.bonds[index]!.id).toBe(truth.id);
    });
    // And ids that 6304ec56 gave to the wrong bond are given to the right one here.
    for (const [index, truth] of edit.bonds.entries()) {
      if (drawn.bonds.some(candidate => candidate.id === truth.id)) expect(result.saved.bonds[index]!.id).toBe(truth.id);
    }
    expect(result.status).toBe(DEFAULT_STATUS);
  });
});

describe("a dative bond the editor returns with its ends reversed", () => {
  it("takes the returned direction, so the drawing and the stored source agree", async () => {
    const drawn = drawing();
    const reversed = { atoms: drawn.atoms, bonds: drawn.bonds.map(candidate => candidate.id === "b7" ? { ...candidate, fromAtomId: "zn", toAtomId: "n1" } : candidate) };
    const result = await applyEdit(drawn, reversed);
    const typeNine = (text: string) => text.split("\n").flatMap(line => / 9 (\d+ \d+)$/.exec(line)?.[1] ?? []);
    expect(typeNine(result.structure)).toEqual(["8 7"]);
    expect(typeNine(v3000(result.saved))).toEqual(typeNine(result.structure));
    expect(result.saved.bonds.find(candidate => candidate.id === "b7")).toMatchObject({ display: { bondStyle: "dashed", dativeArrow: true } });
    expect(result.saved.style.bondColors).toMatchObject({ b7: COLORS.b7 });
  });
});
