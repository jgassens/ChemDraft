// @vitest-environment jsdom
/**
 * Destructive and transforming actions on part selections, in the mounted window (review of step Q):
 * Flip never inverts a stereocentre it cannot mirror with its stored record, Copy and Cut of parts that cover a molecule
 * carry the whole molecule, pressing a handle never rewrites the selection, a box or shift-click over several molecules
 * drags and turns only what it covers in each, and Delete of a ring never takes the molecule it hangs on.
 */
import { applyPatches, type ChemDraftDocument, type ElectronMarkObject, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { act } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadCommitStereoEngine } from "../../commitChemistryGuard";
import {
  CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, createPhase4Document, insertNativeTextObject, refreshNativeSingleBondGraph, selectDocumentObjects
} from "../../documentWorkflow";
import { benzeneChain, closeMolecules, metalLigand } from "../../pointerGrid/drawings";
import { installGlobals, MountedWindow, setClockAdvance, uninstallGlobals } from "../../pointerGrid/harness";
import { rotateHandlePoint } from "../../pointerGrid/rotateHandle";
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
 * Every page of the drawing as a comparison reads it: each object by id, a molecule with its atoms (element, place,
 * charge, isotope, radical, label and every other stored field), its bonds (ends, order, display) and its stored stereo
 * records; an electron mark with its kind, charge, anchor and place; any other object with its type and box.
 */
function normalizedPages(document: ChemDraftDocument) {
  const byId = <T extends { id: string }>(items: readonly T[]) => [...items].sort((a, b) => a.id.localeCompare(b.id));
  return document.pages.map(page => ({ id: page.id, objects: byId(page.objects).map(object => {
    if (object.type === "molecule") {
      return { id: object.id, type: object.type, atoms: byId(object.atoms), bonds: byId(object.bonds),
        stereo: object.chemistry?.stereochemistry ?? [], formula: object.chemistry?.formula };
    }
    if (object.type === "electron-mark") {
      return { id: object.id, type: object.type, markKind: object.markKind, charge: object.charge, anchor: object.anchor,
        x: object.x, y: object.y };
    }
    return { id: object.id, type: object.type, x: object.x, y: object.y, width: object.width, height: object.height };
  }) }));
}

describe("Cut changes the page exactly as Delete does, for the same selection", () => {
  /** The page after `act` on the selection `select` makes, and the starting page, and (when asked) the page after an Undo. */
  async function afterKey(drawing: ChemDraftDocument, select: (window: MountedWindow) => Promise<void>,
    act: (window: MountedWindow) => Promise<void>) {
    let result: { before: ChemDraftDocument; after: ChemDraftDocument; undone: ChemDraftDocument } | undefined;
    await withWindow(drawing, async window => {
      await select(window);
      const before = window.document();
      await act(window);
      const after = window.document();
      await window.command("edit.undo");
      result = { before, after, undone: window.document() };
    });
    return result!;
  }
  /** Delete and Cut of one selection, each in its own window; the two pages must be the same. */
  async function deleteAndCut(drawing: ChemDraftDocument, select: (window: MountedWindow) => Promise<void>) {
    const deleted = await afterKey(drawing, select, window => window.key("Delete"));
    const cut = await afterKey(drawing, select, window => window.command("clipboard.cut"));
    const copied = copiedPayload();
    expect(normalizedPages(cut.after)).toEqual(normalizedPages(deleted.after));
    // One Undo puts the drawing back as it was, after either.
    expect(normalizedPages(cut.undone)).toEqual(normalizedPages(cut.before));
    expect(normalizedPages(deleted.undone)).toEqual(normalizedPages(deleted.before));
    expect(cut.after).not.toBe(cut.before);
    return { deleted: deleted.after, cut: cut.after, copied };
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
    const { cut, copied } = await deleteAndCut(drawing, async window => {
      await window.click(bondPoint(window, "b1"), undefined, { shiftKey: false });
      await window.click(bondPoint(window, "b2"), undefined, { shiftKey: true });
      await window.click(bondPoint(window, "b3"), undefined, { shiftKey: true });
    });
    expect(moleculesOf(cut).flatMap(molecule => molecule.bonds)).toEqual([]);
    expect(copied.objects[0]!.chemistry?.stereochemistry).toEqual(["c:R"]);
    expect(copied.objects[0]!.chemistry?.isotopeLabels).toEqual(["13C"]);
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
    const { cut, copied } = await deleteAndCut(drawing, async window => { await clickAtom(window, moleculeOf(drawing), "cl", false); });
    expect(moleculeOf(cut).atoms.find(({ id }) => id === "cl")?.element).toBe("C");
    expect(copied.objects[0]!.atoms.map(({ element }) => element)).toEqual(["Cl"]);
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

describe("Cut of part of a molecule with stored stereo", () => {
  it("says the stored record is kept by neither the cut part nor what is left, and what is left has lost it", async () => {
    const drawing = stereoMolecule({ wedge: false });
    await withWindow(drawing, async window => {
      await window.click(bondPoint(window, "b2"), undefined, { shiftKey: false });
      await window.click(bondPoint(window, "b3"), undefined, { shiftKey: true });
      await window.command("clipboard.cut");
      const left = moleculeOf(window.document());
      expect(left.chemistry?.stereochemistry ?? []).not.toContain("c:R");
      const warning = copiedPayload().warnings?.join(" ") ?? "";
      expect(warning).toMatch(/c:R/);
      expect(warning).not.toMatch(/stays with the whole molecule/);
      expect(warning).toMatch(/neither/);
      expect(window.status()).toContain(warning);
    });
  });

  it("Copy of the same part still says the record stays with the molecule, which is untouched", async () => {
    const drawing = stereoMolecule({ wedge: false });
    await withWindow(drawing, async window => {
      await window.click(bondPoint(window, "b2"), undefined, { shiftKey: false });
      await window.click(bondPoint(window, "b3"), undefined, { shiftKey: true });
      await window.command("clipboard.copy");
      expect(moleculeOf(window.document()).chemistry?.stereochemistry).toEqual(["c:R"]);
      expect(copiedPayload().warnings?.join(" ")).toMatch(/stays with the whole molecule/);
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
const handleOf = (window: MountedWindow, molecule: MoleculeObject) => {
  const handle = window.container.querySelector(`[data-object-controls="${molecule.id}"] .object-transform-frame [data-selection-rotate-handle]`);
  if (!handle) throw new Error(`no rotate handle on ${molecule.id}`);
  const frame = frameOf(window, molecule);
  return { handle, point: rotateHandlePoint(frame, frame.tilt) };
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
