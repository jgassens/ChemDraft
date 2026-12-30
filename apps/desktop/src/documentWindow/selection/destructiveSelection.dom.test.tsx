// @vitest-environment jsdom
/**
 * Destructive and transforming actions on part selections, in the mounted window (review of step Q):
 * Flip never inverts a stereocentre it cannot mirror with its stored record, Copy and Cut of parts that cover a molecule
 * carry the whole molecule, pressing a handle never rewrites the selection, a box or shift-click over several molecules
 * drags and turns only what it covers in each, and Delete of a ring never takes the molecule it hangs on.
 */
import { applyPatches, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { act } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadCommitStereoEngine } from "../../commitChemistryGuard";
import { CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, createPhase4Document, refreshNativeSingleBondGraph, selectDocumentObjects } from "../../documentWorkflow";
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

  it("Cut carries it too, and removes the whole molecule", async () => {
    const drawing = stereoMolecule({ wedge: false });
    await withWindow(drawing, async window => {
      await selectAllBonds(window);
      await window.command("clipboard.cut");
      const [copy] = copiedPayload().objects;
      expect(copy!.chemistry?.stereochemistry).toEqual(["c:R"]);
      expect(copy!.chemistry?.isotopeLabels).toEqual(["13C"]);
      expect(moleculesOf(window.document())).toHaveLength(0);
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

describe("Cut removes exactly what Delete removes", () => {
  const graphOf = (document: ChemDraftDocument) => moleculesOf(document).map(molecule =>
    `${molecule.id}: ${molecule.atoms.map(({ id }) => id).sort().join(",")} | ${molecule.bonds.map(({ id }) => id).sort().join(",")}`);

  async function afterKey(drawing: ChemDraftDocument, select: (window: MountedWindow) => Promise<void>, act: (window: MountedWindow) => Promise<void>) {
    let result: ChemDraftDocument | undefined;
    await withWindow(drawing, async window => {
      await select(window);
      await act(window);
      result = window.document();
    });
    return result!;
  }

  it("a bond selected with neither end takes neither end atom nor their other bonds", async () => {
    const drawing = metalLigand.build();
    const select = async (window: MountedWindow) => { await window.click(bondPoint(window, "b2"), undefined, { shiftKey: false }); };
    const deleted = await afterKey(drawing, select, window => window.key("Delete"));
    const cut = await afterKey(drawing, select, window => window.command("clipboard.cut"));
    expect(graphOf(deleted)[0]).not.toContain("b2");
    expect(graphOf(cut)).toEqual(graphOf(deleted));
  });

  it("still copies the bond's two end atoms", async () => {
    const drawing = metalLigand.build();
    await withWindow(drawing, async window => {
      await window.click(bondPoint(window, "b2"), undefined, { shiftKey: false });
      await window.command("clipboard.cut");
      expect(copiedPayload().objects[0]!.atoms.map(({ id }) => id).sort()).toEqual(["p", "pd"]);
    });
  });

  it("a molecule whose atoms are all selected is cut whole, as Delete takes it", async () => {
    const drawing = metalLigand.build();
    const molecule = moleculeOf(drawing);
    const select = async (window: MountedWindow) => {
      for (const [index, atomId] of molecule.atoms.entries()) await clickAtom(window, molecule, atomId.id, index > 0);
    };
    const deleted = await afterKey(drawing, select, window => window.key("Delete"));
    const cut = await afterKey(drawing, select, window => window.command("clipboard.cut"));
    expect(moleculesOf(deleted)).toHaveLength(0);
    expect(graphOf(cut)).toEqual(graphOf(deleted));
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
