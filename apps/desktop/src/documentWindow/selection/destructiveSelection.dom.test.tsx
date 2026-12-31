// @vitest-environment jsdom
/**
 * Destructive and transforming actions on part selections, in the mounted window (review of step Q):
 * Flip never inverts a stereocentre it cannot mirror with its stored record, Copy and Cut of parts that cover a molecule
 * carry the whole molecule, pressing a handle never rewrites the selection, a box or shift-click over several molecules
 * drags and turns only what it covers in each, and Delete of a ring never takes the molecule it hangs on.
 */
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import { applyPatches, type ChemDraftDocument, type ElectronMarkObject, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { act } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadCommitStereoEngine } from "../../commitChemistryGuard";
import {
  CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, createPhase4Document, insertNativeTextObject, refreshNativeSingleBondGraph, selectDocumentObjects
} from "../../documentWorkflow";
import { benzeneChain, closeMolecules, metalLigand } from "../../pointerGrid/drawings";
import { installGlobals, MountedWindow, setClockAdvance, uninstallGlobals } from "../../pointerGrid/harness";
import { ROTATE_HANDLE_TILT_SHIFT_PX, rotateHandlePoint } from "../../pointerGrid/rotateHandle";
import { selectionItems } from "../../pointerGrid/selectionCoverage";

const clipboard = vi.hoisted(() => ({ writes: [] as Array<Array<{ type: string; text?: string }>>, texts: [] as string[] }));

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));
vi.mock("../../selectionClipboard", () => ({ selectionClipboardImageItems: vi.fn(async () => ({ items: [], warnings: [] })) }));
vi.mock("../../clipboard", async original => ({
  ...await original<typeof import("../../clipboard")>(),
  readClipboardPayload: vi.fn(async () => ({ types: [], textItems: [] })),
  writeClipboardText: vi.fn(async (text: string) => { clipboard.texts.push(text); return true; }),
  writeClipboardItems: vi.fn(async (items: Array<{ type: string; text?: string }>) => {
    clipboard.writes.push(items);
    return { ok: true, written: items.map(item => item.type), failed: [], warnings: [] };
  })
}));

beforeAll(() => {
  installGlobals(vi);
  setClockAdvance(() => vi.setSystemTime(Date.now() + 1000));
});
afterAll(() => uninstallGlobals(vi));
beforeEach(() => { clipboard.writes.length = 0; clipboard.texts.length = 0; });

const moleculesOf = (document: ChemDraftDocument): MoleculeObject[] =>
  document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
const moleculeOf = (document: ChemDraftDocument, id = "m1"): MoleculeObject => moleculesOf(document).find(molecule => molecule.id === id)!;

async function withWindow(document: ChemDraftDocument, run: (window: MountedWindow) => Promise<void>) {
  const window = new MountedWindow();
  try {
    await window.mount(document, "tool.select");
    await run(window);
  } finally {
    await window.unmount();
  }
}

const atomAt = (molecule: MoleculeObject, atomId: string) => {
  const found = molecule.atoms.find(candidate => candidate.id === atomId)!;
  return { x: found.x, y: found.y };
};
const clickAtom = (window: MountedWindow, molecule: MoleculeObject, atomId: string, shiftKey = true) =>
  window.click(atomAt(molecule, atomId), undefined, { shiftKey });
const movedAtoms = (before: MoleculeObject, after: MoleculeObject) =>
  before.atoms.filter(atom => {
    const now = after.atoms.find(candidate => candidate.id === atom.id)!;
    return Math.hypot(now.x - atom.x, now.y - atom.y) > 0.01;
  }).map(atom => atom.id).sort();

const atom = (id: string, element: string, x: number, y: number): MoleculeAtom => ({ id, element, x, y, formalCharge: 0 });

/** One molecule on a page, with stored chemistry, as an opened file or the structure editor leaves it. */
function stereoMolecule(options: { wedge: boolean }): ChemDraftDocument {
  const atoms = [atom("c", "C", 300, 300), atom("br", "Br", 300, 256), atom("cl", "Cl", 336, 320), atom("me", "C", 264, 320)];
  const bonds: MoleculeBond[] = [
    { id: "b1", fromAtomId: "c", toAtomId: "br", order: "single", ...(options.wedge ? { display: { bondStyle: "wedge" as const } } : {}) },
    { id: "b2", fromAtomId: "c", toAtomId: "cl", order: "single" },
    { id: "b3", fromAtomId: "c", toAtomId: "me", order: "single" }
  ];
  const base: MoleculeObject = { id: "m1", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {},
    structureFormat: "smiles", structure: "C[C@H](Br)Cl", superatoms: [], rGroups: [], atoms, bonds };
  const molecule: MoleculeObject = {
    ...refreshNativeSingleBondGraph(base, atoms, bonds), structure: "C[C@H](Br)Cl",
    chemistry: { formula: "C2H4BrCl", isotopeLabels: ["13C"], stereochemistry: ["c:R"], warnings: [] }
  };
  const empty = createPhase4Document("stereo");
  return selectDocumentObjects(applyPatches(empty, [{ op: "addObject", pageId: empty.pages[0]!.id, object: molecule }]), empty.pages[0]!.id, []);
}

describe("Flip of a part whose result is an exact mirror image of the whole molecule", () => {
  it("is refused when it would invert a stereocentre, with the stored record kept", async () => {
    await loadCommitStereoEngine();
    const drawing = stereoMolecule({ wedge: true });
    await withWindow(drawing, async window => {
      const molecule = moleculeOf(drawing);
      // The centre, the Cl and the methyl; the Br stays and is the only atom joining them to the rest, so they mirror about it,
      // and with the Br on the axis every atom lands where the mirror image of the whole molecule puts it.
      await clickAtom(window, molecule, "c", false);
      await clickAtom(window, molecule, "cl");
      await clickAtom(window, molecule, "me");
      expect(window.snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "parts", atomIds: ["c", "cl", "me"] });
      await window.command("layout.flipHorizontal");
      expect(window.status()).toMatch(/stereo/i);
      const after = moleculeOf(window.document());
      expect(after.atoms.map(({ x, y }) => [x, y])).toEqual(molecule.atoms.map(({ x, y }) => [x, y]));
      expect(after.chemistry?.stereochemistry).toEqual(["c:R"]);
    });
  }, 30_000);
});

describe("Flip of a whole molecule", () => {
  it("is still the mirror image it asks for, and no stored descriptor is left to disagree with it", async () => {
    await loadCommitStereoEngine();
    const drawing = selectDocumentObjects(stereoMolecule({ wedge: true }), stereoMolecule({ wedge: true }).pages[0]!.id, ["m1"]);
    await withWindow(drawing, async window => {
      const molecule = moleculeOf(drawing);
      await window.command("layout.flipHorizontal");
      expect(window.status()).not.toMatch(/stereo|refus/i);
      const after = moleculeOf(window.document());
      expect(atomAt(after, "cl")).toEqual({ x: atomAt(molecule, "me").x, y: atomAt(molecule, "me").y });
      expect(after.chemistry?.stereochemistry ?? []).not.toContain("c:R");
    });
  }, 30_000);
});

/** The middle of the bond's catcher, so a press lands on the bond and not on a label. */
function bondPoint(window: MountedWindow, bondId: string) {
  const line = window.container.querySelector(`.native-molecule-overlay-visual line.native-bond-hit-target[data-bond-id="${bondId}"]`)!;
  const n = (name: string) => Number(line.getAttribute(name));
  return { x: (n("x1") + n("x2")) / 2, y: (n("y1") + n("y2")) / 2 };
}

/** The molecules in the selection payload the last Copy or Cut wrote. */
function copiedPayload(): { objects: MoleculeObject[]; warnings?: string[] } {
  const item = clipboard.writes.flat().filter(candidate => candidate.type === CHEMDRAFT_SELECTION_CLIPBOARD_TYPE && candidate.text).at(-1);
  if (!item) throw new Error("nothing was copied");
  return JSON.parse(item.text!);
}

describe("Copy and Cut of parts that cover every atom of a molecule", () => {
  const selectAllBonds = async (window: MountedWindow) => {
    await window.click(bondPoint(window, "b1"), undefined, { shiftKey: false });
    await window.click(bondPoint(window, "b2"), undefined, { shiftKey: true });
    await window.click(bondPoint(window, "b3"), undefined, { shiftKey: true });
  };

  it("Copy carries the stored chemistry of the whole molecule", async () => {
    const drawing = stereoMolecule({ wedge: false });
    await withWindow(drawing, async window => {
      await selectAllBonds(window);
      await window.command("clipboard.copy");
      const [copy] = copiedPayload().objects;
      expect(copy!.structure).toBe("C[C@H](Br)Cl");
      expect(copy!.chemistry).toEqual(moleculeOf(drawing).chemistry);
    });
  });

  it("Cut carries it too (what Cut leaves on the page is what Delete leaves, below)", async () => {
    const drawing = stereoMolecule({ wedge: false });
    await withWindow(drawing, async window => {
      await selectAllBonds(window);
      await window.command("clipboard.cut");
      const [copy] = copiedPayload().objects;
      expect(copy!.chemistry?.stereochemistry).toEqual(["c:R"]);
      expect(copy!.chemistry?.isotopeLabels).toEqual(["13C"]);
    });
  });

  it("Copy of only some atoms says what stored chemistry stays behind", async () => {
    const drawing = stereoMolecule({ wedge: false });
    await withWindow(drawing, async window => {
      await window.click(bondPoint(window, "b2"), undefined, { shiftKey: false });
      await window.click(bondPoint(window, "b3"), undefined, { shiftKey: true });
      await window.command("clipboard.copy");
      const payload = copiedPayload();
      expect(payload.objects[0]!.atoms.map(({ id }) => id).sort()).toEqual(["c", "cl", "me"]);
      expect(payload.warnings?.join(" ")).toMatch(/stereochemistry/i);
      expect(window.status()).toMatch(/stereochemistry/i);
    });
  });
});

/** A lone pair beside an atom, owned by it (its anchor names the atom). */
const lonePair = (id: string, objectId: string, atomId: string, center: { x: number; y: number }): ElectronMarkObject => ({
  id, type: "electron-mark", markKind: "lone-pair", atomAssociation: "explicit", anchor: { kind: "atom", objectId, atomId },
  x: center.x - 6, y: center.y - 6, width: 12, height: 12, rotation: 0, style: {}
});

/** The metal-ligand drawing with a lone pair owned by Pd and one owned by P, and a text note away from the molecule. */
function markedMetalLigand(): ChemDraftDocument {
  const base = metalLigand.build();
  const pageId = base.pages[0]!.id;
  const withMarks = applyPatches(base, [
    { op: "addObject", pageId, object: lonePair("pd-pair", "m1", "pd", { x: 300, y: 286 }) },
    { op: "addObject", pageId, object: lonePair("p-pair", "m1", "p", { x: 324, y: 314 }) }
  ]);
  const noted = insertNativeTextObject(withMarks, { x: 420, y: 400 }, "note");
  return selectDocumentObjects(noted, pageId, []);
}
const noteOf = (document: ChemDraftDocument) => document.pages[0]!.objects.find(object => object.type === "text")!;
const centerOf = (object: { x: number; y: number; width: number; height: number }) =>
  ({ x: object.x + object.width / 2, y: object.y + object.height / 2 });

/** One molecule of `atoms` and `bonds`, alone on a page, with nothing selected. */
function drawingOf(atoms: MoleculeAtom[], bonds: Array<[string, string, string]>): ChemDraftDocument {
  const built: MoleculeBond[] = bonds.map(([id, fromAtomId, toAtomId]) => ({ id, fromAtomId, toAtomId, order: "single" }));
  const base: MoleculeObject = { id: "m1", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds: built };
  const empty = createPhase4Document("parity");
  return selectDocumentObjects(applyPatches(empty, [{ op: "addObject", pageId: empty.pages[0]!.id,
    object: refreshNativeSingleBondGraph(base, atoms, built) }]), empty.pages[0]!.id, []);
}

/**
 * Every page of the drawing as a comparison reads it: each object by id, whole (a molecule with its atoms, bonds, stored
 * structure and format, chemistry with its stereo records and isotope labels, and the compatibility records of an opened
 * file; a text note with its contents; a bracket with its membership; an electron mark with its kind, charge and anchor; and
 * every other field), so nothing a delete or a cut changes in an object goes unread. Sorted by id, not by position.
 */
function normalizedPages(document: ChemDraftDocument) {
  const byId = <T extends { id: string }>(items: readonly T[]) => [...items].sort((a, b) => a.id.localeCompare(b.id));
  return document.pages.map(page => ({ id: page.id, crossings: page.crossings, objects: byId(page.objects).map(object =>
    object.type === "molecule" ? { ...object, atoms: byId(object.atoms), bonds: byId(object.bonds) } : object) }));
}

describe("Cut changes the page exactly as Delete does, for the same selection", () => {
  /** The page after `act` on the selection `select` makes, and the starting page, and (when asked) the page after an Undo. */
  async function afterKey(drawing: ChemDraftDocument, select: (window: MountedWindow) => Promise<void>,
    act: (window: MountedWindow) => Promise<void>) {
    let result: { before: ChemDraftDocument; after: ChemDraftDocument; undone: ChemDraftDocument;
      selected: { objectIds: readonly string[]; part: unknown } } | undefined;
    await withWindow(drawing, async window => {
      await select(window);
      const before = window.document();
      await act(window);
      const after = window.document();
      const snapshot = window.snapshot();
      const selected = { objectIds: snapshot.selection.objectIds, part: snapshot.selectedNativeMoleculePart };
      await window.command("edit.undo");
      result = { before, after, undone: window.document(), selected };
    });
    return result!;
  }
  /** Delete and Cut of one selection, each in its own window; the two pages must be the same. */
  async function deleteAndCut(drawing: ChemDraftDocument, select: (window: MountedWindow) => Promise<void>) {
    const deleted = await afterKey(drawing, select, window => window.key("Delete"));
    const cut = await afterKey(drawing, select, window => window.command("clipboard.cut"));
    const copied = copiedPayload();
    expect(normalizedPages(cut.after)).toEqual(normalizedPages(deleted.after));
    // What is selected afterwards is the same too (the surviving atom stays selected after a label clear, under both).
    expect(cut.selected).toEqual(deleted.selected);
    // One Undo puts the drawing back as it was, after either.
    expect(normalizedPages(cut.undone)).toEqual(normalizedPages(cut.before));
    expect(normalizedPages(deleted.undone)).toEqual(normalizedPages(deleted.before));
    expect(cut.after).not.toBe(cut.before);
    return { deleted: deleted.after, cut: cut.after, copied, selected: cut.selected };
  }
  const marksOf = (document: ChemDraftDocument) =>
    document.pages[0]!.objects.filter(object => object.type === "electron-mark").map(object => object.id).sort();
  const kindsOf = (copied: { objects: readonly { id: string; type: string }[] }, type: string) =>
    copied.objects.filter(object => object.type === type).map(({ id }) => id).sort();
  const clickBond = (bondId: string, shiftKey = false) => async (window: MountedWindow) => {
    await window.click(bondPoint(window, bondId), undefined, { shiftKey });
  };

  it("an internal bond: only the bond goes", async () => {
    const drawing = benzeneChain.build();
    const { deleted, copied } = await deleteAndCut(drawing, clickBond("b2"));
    expect(moleculeOf(deleted).bonds.map(({ id }) => id)).not.toContain("b2");
    expect(moleculeOf(deleted).atoms).toHaveLength(moleculeOf(drawing).atoms.length);
    expect(copied.objects[0]!.bonds.map(({ id }) => id)).toEqual(["b2"]);
  });

  it("a bond with marks on both ends (P-Pd): the bond goes and both marks stay", async () => {
    const drawing = markedMetalLigand();
    const { deleted, cut, copied } = await deleteAndCut(drawing, clickBond("b2"));
    expect(marksOf(deleted)).toEqual(["p-pair", "pd-pair"]);
    expect(marksOf(cut)).toEqual(["p-pair", "pd-pair"]);
    expect(moleculeOf(cut).atoms.map(({ id }) => id).sort()).toEqual(["c1", "c2", "c3", "cl", "p", "pd"]);
    // The copy keeps the bond with both its ends and the marks they own.
    expect(copied.objects.find(object => object.type === "molecule")!.atoms.map(({ id }) => id).sort()).toEqual(["p", "pd"]);
    expect(kindsOf(copied, "electron-mark")).toEqual(["p-pair", "pd-pair"]);
  });

  it("a terminal bond (Pd-Cl): the bond and its end atom go, and the mark on Pd stays", async () => {
    const drawing = markedMetalLigand();
    const { cut } = await deleteAndCut(drawing, clickBond("b1"));
    expect(moleculeOf(cut).atoms.map(({ id }) => id)).not.toContain("cl");
    expect(marksOf(cut)).toEqual(["p-pair", "pd-pair"]);
  });

  it.each([["the left", 0.2], ["the right", 0.8]])("the bond of a two-atom molecule, pointed at near %s end", async (_end, at) => {
    const drawing = drawingOf([atom("a", "C", 280, 300), atom("b", "C", 340, 300)], [["b1", "a", "b"]]);
    const { cut, copied } = await deleteAndCut(drawing, async window => {
      const point = { x: 280 + 60 * at, y: 300 };
      await window.click(point, undefined, { shiftKey: false });
      expect(window.snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "bond", bondId: "b1" });
      // The pointer rests on the bond: Delete and Cut both take the end nearer it.
      await window.hover(point);
      expect(window.readHover()).toBe("bond m1:b1");
    });
    // The end nearer the pointer goes with its bond, under both; the other atom stays.
    expect(moleculeOf(cut).atoms.map(({ id }) => id)).toEqual([at < 0.5 ? "b" : "a"]);
    expect(copied.objects[0]!.atoms.map(({ id }) => id).sort()).toEqual(["a", "b"]);
  });

  it("bonds that cover every atom: the page keeps what Delete keeps, and the copy is the whole molecule with its stereo", async () => {
    const drawing = stereoMolecule({ wedge: false });
    const { deleted, cut, copied } = await deleteAndCut(drawing, async window => {
      await window.click(bondPoint(window, "b1"), undefined, { shiftKey: false });
      await window.click(bondPoint(window, "b2"), undefined, { shiftKey: true });
      await window.click(bondPoint(window, "b3"), undefined, { shiftKey: true });
    });
    // The molecule is not taken whole (selecting every bond removes bonds, not atoms): all four atoms stay, bond-less, under both.
    for (const page of [deleted, cut]) {
      expect(moleculesOf(page).map(({ id }) => id)).toEqual(["m1"]);
      expect(moleculeOf(page).atoms.map(({ id }) => id).sort()).toEqual(["br", "c", "cl", "me"]);
      expect(moleculeOf(page).bonds).toEqual([]);
    }
    expect(copied.objects[0]!.chemistry?.stereochemistry).toEqual(["c:R"]);
    expect(copied.objects[0]!.chemistry?.isotopeLabels).toEqual(["13C"]);
    expect(copied.objects[0]!.structure).toBe("C[C@H](Br)Cl");
  });

  it("a charged atom keeps its charge on the page and in the copy, under both", async () => {
    const drawing = drawingOf([atom("a", "C", 270, 300), { ...atom("n", "N", 310, 300), formalCharge: 1 }, atom("b", "C", 350, 300), atom("c", "C", 310, 340)],
      [["b1", "a", "n"], ["b2", "n", "b"], ["b3", "n", "c"]]);
    const { cut, copied } = await deleteAndCut(drawing, async window => {
      await window.click(bondPoint(window, "b1"), undefined, { shiftKey: false });
    });
    expect(moleculeOf(cut).atoms.map(({ id, formalCharge }) => [id, formalCharge]).sort()).toEqual([["b", 0], ["c", 0], ["n", 1]]);
    expect(copied.objects[0]!.atoms.map(({ id, formalCharge }) => [id, formalCharge]).sort()).toEqual([["a", 0], ["n", 1]]);
  });

  it("every atom selected: the molecule goes whole, with its marks", async () => {
    const drawing = markedMetalLigand();
    const molecule = moleculeOf(drawing);
    const { cut } = await deleteAndCut(drawing, async window => {
      for (const [index, { id }] of molecule.atoms.entries()) await clickAtom(window, molecule, id, index > 0);
    });
    expect(moleculesOf(cut)).toHaveLength(0);
    expect(marksOf(cut)).toEqual([]);
    expect(noteOf(cut)).toBeDefined();
  });

  it("a lone labelled atom with no bonds goes", async () => {
    const drawing = drawingOf([atom("zn", "Zn", 300, 300)], []);
    const { cut, copied } = await deleteAndCut(drawing, async window => { await clickAtom(window, moleculeOf(drawing), "zn", false); });
    expect(moleculesOf(cut)).toHaveLength(0);
    expect(copied.objects[0]!.atoms.map(({ element }) => element)).toEqual(["Zn"]);
  });

  it("a bonded labelled atom loses its label and becomes carbon, under both", async () => {
    const drawing = markedMetalLigand();
    const { cut, copied, selected } = await deleteAndCut(drawing, async window => { await clickAtom(window, moleculeOf(drawing), "cl", false); });
    expect(moleculeOf(cut).atoms.find(({ id }) => id === "cl")?.element).toBe("C");
    expect(copied.objects[0]!.atoms.map(({ element }) => element)).toEqual(["Cl"]);
    // The atom that stays is the one still selected, under both.
    expect(selected.part).toMatchObject({ kind: "atom", objectId: "m1", atomId: "cl" });
  });

  it("a ligand with the bond that joins it to the metal", async () => {
    const drawing = markedMetalLigand();
    const molecule = moleculeOf(drawing);
    const { cut } = await deleteAndCut(drawing, async window => {
      for (const [index, id] of ["p", "c1", "c2", "c3"].entries()) await clickAtom(window, molecule, id, index > 0);
      await window.click(bondPoint(window, "b2"), undefined, { shiftKey: true });
    });
    expect(moleculeOf(cut).atoms.map(({ id }) => id).sort()).toEqual(["cl", "pd"]);
    // The mark P owned goes with P; the one Pd owns stays.
    expect(marksOf(cut)).toEqual(["pd-pair"]);
  });

  it("a ligand and a text note selected together: both go, the rest of the molecule stays", async () => {
    const drawing = markedMetalLigand();
    const molecule = moleculeOf(drawing);
    const { cut, copied } = await deleteAndCut(drawing, async window => {
      await window.click(centerOf(noteOf(drawing)), undefined, { shiftKey: false });
      for (const id of ["p", "c1", "c2", "c3"]) await clickAtom(window, molecule, id);
      expect(selectionItems(window)).toEqual(expect.arrayContaining([`object ${noteOf(drawing).id}`, "atom p"]));
    });
    expect(noteOf(cut)).toBeUndefined();
    expect(moleculeOf(cut).atoms.map(({ id }) => id).sort()).toEqual(["cl", "pd"]);
    expect(copied.objects.map(({ type }) => type).sort()).toEqual(["electron-mark", "molecule", "text"]);
  });

  // A bracket and its member atom selected together: MainWindow.pageEnlargement.dom.test.tsx ("takes the selected glyph and all
  // the selected member atoms"), whose window can press on a bracket glyph (the pointer-grid namer does not model brackets).
});

const STEREO_LIMIT = /stored stereochemistry/;
const occurrences = (text: string, pattern: RegExp) => text.match(new RegExp(pattern.source, "g"))?.length ?? 0;

/** Two stereocentres, each on a wedge, as a CDXML file states them (an AS attribute and a stereo tag on each): CH3-CHF-CHCl-CH3. */
function twoCentreCdxml(options: { wedges: boolean } = { wedges: true }): ChemDraftDocument {
  const tag = (label: string) => `<objecttag TagType="String" Name="stereo"><t><s>${label}</s></t></objecttag>`;
  const wedge = options.wedges ? ' Display="WedgeBegin"' : "";
  const { document } = openChemDraftPayload(`<CDXML><page id="1"><fragment id="2">
    <n id="3" p="100 114"/><n id="4" p="112 107" AS="S">${tag("(S)")}</n><n id="5" Element="9" p="112 93"/>
    <n id="6" p="124 114" AS="R">${tag("(R)")}</n><n id="7" Element="17" p="124 128"/><n id="8" p="136 107"/>
    <b id="9" B="3" E="4"/><b id="10" B="4" E="5"${wedge}/><b id="11" B="4" E="6"/>
    <b id="12" B="6" E="7"${wedge}/><b id="13" B="6" E="8"/></fragment></page></CDXML>`);
  return selectDocumentObjects(document!, document!.pages[0]!.id, []);
}
const objectIdOf = (document: ChemDraftDocument) => moleculesOf(document)[0]!.id;
const bondsAt = (window: MountedWindow, ids: readonly string[]) => async () => {
  for (const [index, id] of ids.entries()) await window.click(bondPoint(window, id), undefined, { shiftKey: index > 0 });
};

describe("Cut of part of a molecule with stored stereo", () => {
  it("says the limit of the clipboard once, on the copy and on the status line, and nothing of what is left", async () => {
    const drawing = stereoMolecule({ wedge: false });
    await withWindow(drawing, async window => {
      await bondsAt(window, ["b2", "b3"])();
      await window.command("clipboard.cut");
      const left = moleculeOf(window.document());
      expect(left.chemistry?.stereochemistry ?? []).not.toContain("c:R");
      const warnings = copiedPayload().warnings ?? [];
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/not carried by the cut part/);
      expect(warnings[0]).not.toMatch(/c:R|neither|what is left|stays with the whole molecule/);
      // The status line holds the one warning once, and no second note about a record the edit lost.
      expect(window.status()).toContain(warnings[0]!);
      expect(occurrences(window.status(), STEREO_LIMIT)).toBe(1);
      expect(window.status()).not.toMatch(/kept by neither|c:R/);
    });
  });

  it("is told for a stored assignment with no wedge on the drawing, and for a stored SMILES alone", async () => {
    const base = stereoMolecule({ wedge: false });
    const smilesOnly = applyPatches(base, [{ op: "updateObject", objectId: "m1", changes: {
      chemistry: { formula: "C2H4BrCl", isotopeLabels: [], stereochemistry: [], warnings: [] } } }]);
    for (const drawing of [base, smilesOnly]) {
      expect(moleculeOf(drawing).bonds.some(bond => bond.display?.bondStyle === "wedge")).toBe(false);
      await withWindow(drawing, async window => {
        await bondsAt(window, ["b2", "b3"])();
        await window.command("clipboard.cut");
        expect(copiedPayload().warnings).toHaveLength(1);
        expect(occurrences(window.status(), STEREO_LIMIT)).toBe(1);
      });
    }
  });

  it("an opened file with two stereocentres: cutting one side gives one warning, and none about the centre that stays", async () => {
    const drawing = twoCentreCdxml();
    expect(moleculeOf(drawing, objectIdOf(drawing)).chemistry?.stereochemistry).toHaveLength(2);
    await withWindow(drawing, async window => {
      const id = objectIdOf(drawing);
      // The CHCl end: its centre, the Cl and the methyl go; the CHF centre, which the edit does not touch, stays. The centre is
      // pressed on the atom itself: the middle of the Cl bond's painted stub is that bond's (a bare corner's round target no
      // longer takes it), and a cut of two bonds alone leaves every atom.
      const centre = moleculeOf(drawing, id).atoms.find(atom => atom.id === "atom_004")!;
      await window.click({ x: centre.x, y: centre.y }, undefined, { shiftKey: false });
      await window.click(bondPoint(window, "bond_005"), undefined, { shiftKey: true });
      await window.command("clipboard.cut");
      const warnings = copiedPayload().warnings ?? [];
      expect(warnings).toHaveLength(1);
      expect(moleculeOf(window.document(), id).atoms.map(atom => atom.id)).toEqual(expect.arrayContaining(["atom_001", "atom_002", "atom_003"]));
      expect(moleculeOf(window.document(), id).atoms.length).toBeLessThan(moleculeOf(drawing, id).atoms.length);
      expect(occurrences(window.status(), STEREO_LIMIT)).toBe(1);
      expect(window.status()).not.toMatch(/atom_00\d|neither|what is left/);
    });
  });

  it("a cut remote from both centres says the same single limit, and leaves the page as Delete leaves it", async () => {
    const drawing = twoCentreCdxml();
    const id = objectIdOf(drawing);
    const after = async (act: (window: MountedWindow) => Promise<void>) => {
      let page: ChemDraftDocument | undefined;
      await withWindow(drawing, async window => {
        await clickAtom(window, moleculeOf(drawing, id), "atom_006", false);
        await act(window);
        page = window.document();
        if (act === cutIt) {
          expect(copiedPayload().warnings).toHaveLength(1);
          expect(occurrences(window.status(), STEREO_LIMIT)).toBe(1);
        }
      });
      return page!;
    };
    const cutIt = (window: MountedWindow) => window.command("clipboard.cut");
    const deleted = await after(window => window.key("Delete"));
    const cut = await after(cutIt);
    expect(moleculeOf(cut, id).atoms.map(atom => atom.id)).not.toContain("atom_006");
    expect(normalizedPages(cut)).toEqual(normalizedPages(deleted));
  });

  it("Copy of the same part says the stored stereo stays with the molecule, which is untouched", async () => {
    const drawing = stereoMolecule({ wedge: false });
    await withWindow(drawing, async window => {
      await bondsAt(window, ["b2", "b3"])();
      await window.command("clipboard.copy");
      expect(moleculeOf(window.document()).chemistry?.stereochemistry).toEqual(["c:R"]);
      expect(copiedPayload().warnings).toHaveLength(1);
      expect(copiedPayload().warnings?.join(" ")).toMatch(/stays with the whole molecule/);
    });
  });

  it("a Cut the drawing refuses says it deleted nothing, and makes no note about what the delete would have done", async () => {
    const drawing = stereoMolecule({ wedge: false });
    await withWindow(drawing, async window => {
      await bondsAt(window, ["b2", "b3"])();
      let answer!: () => void;
      const { writeClipboardItems } = await import("../../clipboard");
      vi.mocked(writeClipboardItems).mockImplementationOnce(async items => {
        await new Promise<void>(resolve => { answer = resolve; });
        return { ok: true, written: items.map(item => item.type), failed: [], warnings: [] };
      });
      // The command returns while the write is pending.
      await window.command("clipboard.cut");
      expect(answer).toBeDefined();
      // The drawing changes while the clipboard is being written: the cut objects are no longer as they were copied.
      await window.key("ArrowRight");
      const changed = window.document();
      expect(changed).not.toBe(drawing);
      await act(async () => answer());
      await act(async () => { await Promise.resolve(); });
      expect(window.status()).toMatch(/^Cut copied the selection but deleted nothing: the selection changed while it was being copied/);
      // The clipboard's own limit, said once; nothing the delete would have done (it did not happen) is reported.
      expect(occurrences(window.status(), STEREO_LIMIT)).toBe(1);
      expect(window.status()).not.toMatch(/kept by neither|rewritten|cleared|Deleted/);
      expect(window.document()).toBe(changed);
      expect(moleculeOf(window.document()).atoms).toHaveLength(4);
    });
  });
});

describe("the web build's clipboard events", () => {
  // The harness runs the web build (no desktop runtime), so Copy and Cut here arrive as clipboard events with a DataTransfer.
  const dispatch = async (window: MountedWindow, type: "copy" | "cut") => {
    const data = new Map<string, string>();
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { setData: (key: string, value: string) => { data.set(key, value); }, getData: (key: string) => data.get(key) ?? "" } });
    await act(async () => { globalThis.document.body.dispatchEvent(event); });
    return { event, data };
  };

  it.each(["copy", "cut"] as const)("%s of part of a molecule says what stored chemistry stays behind", async mode => {
    await withWindow(stereoMolecule({ wedge: false }), async window => {
      await window.click(bondPoint(window, "b2"), undefined, { shiftKey: false });
      await window.click(bondPoint(window, "b3"), undefined, { shiftKey: true });
      const { event, data } = await dispatch(window, mode);
      expect(event.defaultPrevented).toBe(true);
      expect(data.has(CHEMDRAFT_SELECTION_CLIPBOARD_TYPE)).toBe(true);
      expect(window.status()).toMatch(/stereochemistry/i);
    });
  });
});

describe("a selection of exactly one atom", () => {
  it("Flip turns the whole molecule, as before Flip was part-scoped (named exception)", async () => {
    const drawing = benzeneChain.build();
    await withWindow(drawing, async window => {
      await clickAtom(window, moleculeOf(drawing), "c2", false);
      await window.command("layout.flipHorizontal");
      expect(movedAtoms(moleculeOf(drawing), moleculeOf(window.document())).length).toBeGreaterThanOrEqual(8);
      expect(window.status()).not.toMatch(/No selected object/);
    });
  });

  it("Copy As copies the whole molecule", async () => {
    const drawing = benzeneChain.build();
    await withWindow(drawing, async window => {
      await clickAtom(window, moleculeOf(drawing), "c2", false);
      await window.command("clipboard.copyAs.cdxml");
      await vi.waitFor(() => expect(clipboard.texts).toHaveLength(1));
      expect(clipboard.texts[0]!.match(/<n[\s>]/g)).toHaveLength(9);
    });
  });

  it("two atoms are still a part selection", async () => {
    const drawing = benzeneChain.build();
    await withWindow(drawing, async window => {
      await clickAtom(window, moleculeOf(drawing), "c2", false);
      await clickAtom(window, moleculeOf(drawing), "c3");
      await window.command("clipboard.copyAs.cdxml");
      await vi.waitFor(() => expect(clipboard.texts).toHaveLength(1));
      expect(clipboard.texts[0]!.match(/<n[\s>]/g)).toHaveLength(2);
    });
  });
});

/** The selection frame of a molecule, in page coordinates, from its inline style (`calc(<n>px * var(--page-scale))`). */
function frameOf(window: MountedWindow, molecule: MoleculeObject) {
  const frame = window.container.querySelector<HTMLElement>(`[data-object-controls="${molecule.id}"] .object-transform-frame`);
  if (!frame) throw new Error(`no selection frame on ${molecule.id}`);
  const read = (value: string) => Number(/calc\((-?[\d.]+)px/.exec(value)?.[1]);
  return { x: molecule.x + read(frame.style.left), y: molecule.y + read(frame.style.top), width: read(frame.style.width),
    height: read(frame.style.height), tilt: frame.getAttribute("data-has-tilt3d") === "true" };
}
const handleOf = (window: MountedWindow, molecule: MoleculeObject, kind: "rotate" | "tilt" = "rotate") => {
  const handle = window.container.querySelector(`[data-object-controls="${molecule.id}"] .object-transform-frame [data-selection-${kind === "rotate" ? "rotate" : "tilt3d"}-handle]`);
  if (!handle) throw new Error(`no ${kind} handle on ${molecule.id}`);
  const frame = frameOf(window, molecule);
  const point = rotateHandlePoint(frame, frame.tilt);
  // The tilt handle stands to the right of the centre line where the rotate handle stands to the left of it.
  return { handle, point: kind === "rotate" ? point : { x: point.x + 2 * ROTATE_HANDLE_TILT_SHIFT_PX, y: point.y } };
};

/** One gesture on a transform handle, each ending a different way: a press and release in place, a drag and release, and a drag that is cancelled. */
const HANDLE_GESTURES = {
  "press and release": async (window: MountedWindow, handle: Element, point: { x: number; y: number }) => {
    await window.pointer("pointerdown", point, handle, { shiftKey: true });
    await window.pointer("pointerup", point, handle, { shiftKey: true });
  },
  "drag and release": async (window: MountedWindow, handle: Element, point: { x: number; y: number }) => {
    await window.drag(point, { x: point.x + 24, y: point.y + 30 }, handle, { shiftKey: true });
  },
  "drag, then Escape": async (window: MountedWindow, handle: Element, point: { x: number; y: number }) => {
    await window.pointer("pointerdown", point, handle, { shiftKey: true });
    await window.pointer("pointermove", { x: point.x + 24, y: point.y + 30 }, handle, { shiftKey: true });
    await window.key("Escape");
  },
  "drag, then the pointer is cancelled": async (window: MountedWindow, handle: Element, point: { x: number; y: number }) => {
    await window.pointer("pointerdown", point, handle, { shiftKey: true });
    await window.pointer("pointermove", { x: point.x + 24, y: point.y + 30 }, handle, { shiftKey: true });
    await window.pointer("pointercancel", point, handle, { shiftKey: true });
  }
};

describe("pressing a transform handle", () => {
  it("never rewrites the selection, so Delete still removes only what was selected", async () => {
    const drawing = benzeneChain.build();
    await withWindow(drawing, async window => {
      const molecule = moleculeOf(drawing);
      await window.click(bondPoint(window, "b2"), undefined, { shiftKey: false });
      await window.click(bondPoint(window, "b8"), undefined, { shiftKey: true });
      const selected = selectionItems(window);
      expect(selected).toEqual(["bond b2", "bond b8", "object m1"]);
      await window.withShiftHeld(async () => {
        const { handle, point } = handleOf(window, molecule);
        await window.drag(point, point, handle, { shiftKey: true });
      });
      expect(window.document()).toBe(window.document());
      expect(selectionItems(window)).toEqual(selected);
      await window.key("Delete");
      const after = moleculeOf(window.document());
      expect(after.atoms.map(({ id }) => id).sort()).toEqual(molecule.atoms.map(({ id }) => id).sort());
      expect(after.bonds.map(({ id }) => id).sort()).toEqual(molecule.bonds.filter(({ id }) => id !== "b2" && id !== "b8").map(({ id }) => id).sort());
    });
  });

  // The expanded transform target (the selected bonds with the atoms at their ends) is the handle's own business: it was written
  // back as the selection, which then held atoms the user never selected, and a later Delete or Cut removed them.
  describe.each(["rotate", "tilt"] as const)("the %s handle", kind => {
    describe.each(Object.keys(HANDLE_GESTURES) as Array<keyof typeof HANDLE_GESTURES>)("%s", gesture => {
      it.each(["Delete", "Cut"])("leaves two selected bonds as selected, so %s removes only those bonds", async removal => {
        const drawing = benzeneChain.build();
        await withWindow(drawing, async window => {
          const molecule = moleculeOf(drawing);
          await window.click(bondPoint(window, "b2"), undefined, { shiftKey: false });
          await window.click(bondPoint(window, "b8"), undefined, { shiftKey: true });
          const selected = selectionItems(window);
          const part = window.snapshot().selectedNativeMoleculePart;
          await window.withShiftHeld(async () => {
            const { handle, point } = handleOf(window, molecule, kind);
            await HANDLE_GESTURES[gesture](window, handle, point);
          });
          // The part the user selected, not the transform target built from it: no atom is in it.
          expect(window.snapshot().selectedNativeMoleculePart).toEqual(part);
          expect(selectionItems(window)).toEqual(selected);
          if (removal === "Delete") await window.key("Delete"); else await window.command("clipboard.cut");
          const after = moleculeOf(window.document());
          expect(after.atoms.map(({ id }) => id).sort()).toEqual(molecule.atoms.map(({ id }) => id).sort());
          expect(after.bonds.map(({ id }) => id).sort())
            .toEqual(molecule.bonds.filter(({ id }) => id !== "b2" && id !== "b8").map(({ id }) => id).sort());
        });
      }, 20_000);

      it("keeps the selected parts of every molecule, so Delete removes each of them and nothing else", async () => {
        const drawing = closeMolecules.build();
        await withWindow(drawing, async window => {
          const first = moleculeOf(drawing, "m1");
          for (const [index, [objectId, atomId]] of ([["m1", "a1"], ["m1", "a2"], ["m2", "a1"], ["m2", "a2"]] as const).entries()) {
            await clickAtom(window, moleculeOf(drawing, objectId), atomId, index > 0);
          }
          const selected = selectionItems(window);
          await window.withShiftHeld(async () => {
            const { handle, point } = handleOf(window, first, kind);
            await HANDLE_GESTURES[gesture](window, handle, point);
          });
          expect(selectionItems(window)).toEqual(selected);
          await window.key("Delete");
          const after = window.document();
          expect(moleculeOf(after, "m1").atoms.map(({ id }) => id).sort()).toEqual(["a3", "a4"]);
          expect(moleculeOf(after, "m2").atoms.map(({ id }) => id).sort()).toEqual(["a3", "a4"]);
        });
      }, 20_000);
    });
  });
});

describe("a handle over an atom the selection does not cover", () => {
  /** Two selected atoms 30 apart (their frame is as wide as they are), a far F off one of them, and atoms where the handle stands. */
  function crowded(): ChemDraftDocument {
    const atoms = [atom("a", "C", 300, 300), atom("b", "C", 330, 300), atom("f", "F", 351, 300),
      atom("g1", "C", 315, 264.5), atom("g2", "C", 298, 264.5)];
    const bonds: MoleculeBond[] = [["b1", "a", "b"], ["b2", "b", "f"], ["b3", "a", "g1"], ["b4", "a", "g2"]]
      .map(([id, fromAtomId, toAtomId]) => ({ id: id!, fromAtomId: fromAtomId!, toAtomId: toAtomId!, order: "single" as const }));
    const base: MoleculeObject = { id: "m1", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {},
      structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds };
    const empty = createPhase4Document("crowded");
    return selectDocumentObjects(applyPatches(empty, [{ op: "addObject", pageId: empty.pages[0]!.id,
      object: refreshNativeSingleBondGraph(base, atoms, bonds) }]), empty.pages[0]!.id, []);
  }

  it("is measured on the covered atoms only: a Shift-press on the handle selects nothing under it", async () => {
    const drawing = crowded();
    await withWindow(drawing, async window => {
      const molecule = moleculeOf(drawing);
      await clickAtom(window, molecule, "a", false);
      await clickAtom(window, molecule, "b");
      const selected = selectionItems(window);
      await window.withShiftHeld(async () => {
        const { handle, point } = handleOf(window, molecule);
        await window.drag(point, point, handle, { shiftKey: true });
      });
      expect(selectionItems(window)).toEqual(selected);
    });
  });
});

describe("a selection over two molecules", () => {
  const drawing = closeMolecules.build();
  const selectAtoms = async (window: MountedWindow, ids: Array<[string, string]>) => {
    for (const [index, [objectId, atomId]] of ids.entries()) {
      await clickAtom(window, moleculeOf(drawing, objectId), atomId, index > 0);
    }
  };

  it("drags only the covered atoms of each molecule", async () => {
    await withWindow(drawing, async window => {
      await selectAtoms(window, [["m1", "a1"], ["m2", "a1"]]);
      const start = atomAt(moleculeOf(drawing, "m1"), "a1");
      await window.drag(start, { x: start.x - 20, y: start.y - 12 });
      const after = window.document();
      expect(movedAtoms(moleculeOf(drawing, "m1"), moleculeOf(after, "m1"))).toEqual(["a1"]);
      expect(movedAtoms(moleculeOf(drawing, "m2"), moleculeOf(after, "m2"))).toEqual(["a1"]);
    });
  });

  it("turns only the covered atoms of the molecule whose rotate handle is dragged", async () => {
    await withWindow(drawing, async window => {
      await selectAtoms(window, [["m1", "a1"], ["m1", "a2"], ["m2", "a1"], ["m2", "a2"]]);
      await window.withShiftHeld(async () => {
        const first = moleculeOf(drawing, "m1");
        const { handle, point } = handleOf(window, first);
        // A quarter turn about the junction atom (a2) the fragment hangs from.
        const pivot = atomAt(first, "a2");
        await window.drag(point, { x: pivot.x - (point.y - pivot.y), y: pivot.y + (point.x - pivot.x) }, handle, { shiftKey: true });
      });
      const after = window.document();
      expect(movedAtoms(moleculeOf(drawing, "m1"), moleculeOf(after, "m1"))).toEqual(["a1"]);
      // Each molecule's frame has its own handle, and it turns what its own frame advertises; the other's selection stays.
      expect(movedAtoms(moleculeOf(drawing, "m2"), moleculeOf(after, "m2"))).toEqual([]);
    });
  });
});

describe("Delete of a selected ring", () => {
  it("removes the ring's atoms and bonds and leaves the chain it carried", async () => {
    const drawing = benzeneChain.build();
    const window = new MountedWindow();
    try {
      await window.mount(drawing, "tool.select", { ringInspector: true });
      await window.click({ x: 300, y: 300 });
      expect(window.snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "ring" });
      await window.key("Delete");
      const after = moleculeOf(window.document());
      expect(after.atoms.map(({ id }) => id).sort()).toEqual(["c1", "c2", "c3"]);
      expect(after.bonds.map(({ id }) => id).sort()).toEqual(["b8", "b9"]);
    } finally {
      await window.unmount();
    }
  });
});

describe("The Delete status says what the delete removed, not how many parts were selected", () => {
  /** Two molecules side by side; the second holds a bond to an atom it does not have, which the part delete refuses to edit. */
  function withRefusedMolecule(): ChemDraftDocument {
    const first = drawingOf([atom("a", "C", 200, 300), atom("b", "C", 260, 300), atom("c", "C", 320, 300)], [["b1", "a", "b"], ["b2", "b", "c"]]);
    const atoms = [atom("x", "C", 500, 300), atom("y", "C", 560, 300)];
    const bonds: MoleculeBond[] = [{ id: "d1", fromAtomId: "x", toAtomId: "y", order: "single" },
      { id: "d2", fromAtomId: "y", toAtomId: "missing", order: "single" }];
    const second: MoleculeObject = { id: "m2", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {},
      structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds };
    return selectDocumentObjects(applyPatches(first, [{ op: "addObject", pageId: first.pages[0]!.id, object: second }]), first.pages[0]!.id, []);
  }

  it("a part the part delete refuses is not a fragment deleted", async () => {
    const drawing = withRefusedMolecule();
    await withWindow(drawing, async window => {
      await clickAtom(window, moleculeOf(drawing), "c", false);
      await clickAtom(window, moleculeOf(drawing, "m2"), "x");
      await window.key("Delete");
      expect(moleculeOf(window.document()).atoms.map(({ id }) => id)).toEqual(["a", "b"]);
      expect(moleculeOf(window.document(), "m2").atoms.map(({ id }) => id)).toEqual(["x", "y"]);
      // Two parts were selected and one edit was made: the status counts the edit.
      expect(window.status()).toBe("Deleted carbon atom");
    });
  });
});
