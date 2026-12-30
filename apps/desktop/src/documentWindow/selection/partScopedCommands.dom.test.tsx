// @vitest-environment jsdom
/**
 * A box over a ligand in the mounted window: the metal is neither lit nor framed, Flip mirrors the ligand alone and is
 * one undo step, Copy As writes the ligand alone, and a part flip that would change a stereocentre is refused.
 */
import { applyPatches, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { loadCommitStereoEngine } from "../../commitChemistryGuard";
import { createPhase4Document, refreshNativeSingleBondGraph } from "../../documentWorkflow";
import { metalLigand } from "../../pointerGrid/drawings";
import { installGlobals, MountedWindow, setClockAdvance, uninstallGlobals } from "../../pointerGrid/harness";
import { frameAtoms } from "../../pointerGrid/selectionCoverage";

const copied = vi.hoisted((): string[] => []);

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));
vi.mock("../../clipboard", async original => ({
  ...await original<typeof import("../../clipboard")>(),
  writeClipboardText: vi.fn(async (text: string) => { copied.push(text); return true; })
}));

beforeAll(() => {
  installGlobals(vi);
  setClockAdvance(() => vi.setSystemTime(Date.now() + 1000));
});
afterAll(() => uninstallGlobals(vi));

const moleculeOf = (document: ChemDraftDocument): MoleculeObject =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;

async function withWindow(document: ChemDraftDocument, run: (window: MountedWindow) => Promise<void>) {
  const window = new MountedWindow();
  try {
    await window.mount(document, "tool.select");
    await run(window);
  } finally {
    await window.unmount();
  }
}

const attribute = (window: MountedWindow, name: string) =>
  [...window.container.querySelectorAll(`[${name}]`)].map(element => element.getAttribute(name)!).sort();

describe("a box over the ligand of a metal complex", () => {
  const drawing = metalLigand.build();
  const boxLigand = (window: MountedWindow) => window.drag({ x: 318, y: 270 }, { x: 362, y: 330 });
  const at = (document: ChemDraftDocument, id: string) => {
    const atom = moleculeOf(document).atoms.find(candidate => candidate.id === id)!;
    return [atom.x, atom.y];
  };

  it("lights the ligand and the dative bond, not the Pd", async () => {
    await withWindow(drawing, async window => {
      await boxLigand(window);
      expect(attribute(window, "data-selected-atom-id")).toEqual(["c1", "c2", "c3", "p"]);
      expect(attribute(window, "data-selected-bond-id")).toContain("b2");
    });
  });

  it("frames the ligand alone: the transform frame holds the lit atoms and leaves the Pd and the Cl outside", async () => {
    await withWindow(drawing, async window => {
      await boxLigand(window);
      expect(frameAtoms(window, moleculeOf(drawing))).toEqual(["c1", "c2", "c3", "p"]);
    });
  });

  it("flips the ligand alone, in one undo step", async () => {
    await withWindow(drawing, async window => {
      await boxLigand(window);
      await window.command("layout.flipHorizontal");
      const flipped = window.document();
      expect([at(flipped, "pd"), at(flipped, "cl")]).toEqual([at(drawing, "pd"), at(drawing, "cl")]);
      // The P, where the ligand joins the metal, is the pivot; a methyl crosses to its other side.
      expect(at(flipped, "p")).toEqual(at(drawing, "p"));
      expect(at(flipped, "c2")[0]).toBeLessThan(at(flipped, "p")[0]!);
      await window.command("edit.undo");
      expect(window.document().pages).toEqual(drawing.pages);
    });
  });

  it("copies the ligand alone as CDXML", async () => {
    await withWindow(drawing, async window => {
      await boxLigand(window);
      copied.length = 0;
      await window.command("clipboard.copyAs.cdxml");
      await vi.waitFor(() => expect(copied).toHaveLength(1));
      // The P and its three carbons.
      expect(copied[0]!.match(/<n[\s>]/g)).toHaveLength(4);
      expect(copied[0]!.match(/<b[\s>]/g)).toHaveLength(3);
    });
  });
});

describe("a part flip that would change a stereocentre", () => {
  /** CHBrCl with a methyl and a wedge to the Br, on the end of an ethyl chain. */
  function chiral(): ChemDraftDocument {
    const atom = (id: string, element: string, x: number, y: number) => ({ id, element, x, y, formalCharge: 0 });
    const atoms = [atom("c", "C", 300, 300), atom("br", "Br", 300, 276), atom("cl", "Cl", 321, 312), atom("me", "C", 279, 312),
      atom("e1", "C", 258, 300), atom("e2", "C", 237, 312)];
    const bonds = [["b1", "c", "br"], ["b2", "c", "cl"], ["b3", "c", "me"], ["b4", "me", "e1"], ["b5", "e1", "e2"]]
      .map(([id, fromAtomId, toAtomId]) => ({ id: id!, fromAtomId: fromAtomId!, toAtomId: toAtomId!, order: "single" as const,
        ...(id === "b1" ? { display: { bondStyle: "wedge" as const } } : {}) }));
    const molecule = refreshNativeSingleBondGraph({ id: "m1", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0,
      style: {}, structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds }, atoms, bonds);
    const empty = createPhase4Document("chiral");
    return applyPatches(empty, [{ op: "addObject", pageId: empty.pages[0]!.id, object: molecule }]);
  }

  it("is refused and leaves the drawing as it was", async () => {
    // The commit guard's stereo engine, which the window otherwise loads in its own time.
    await loadCommitStereoEngine();
    const drawing = chiral();
    await withWindow(drawing, async window => {
      // A box over the stereocentre and its three neighbours, which the CH2 joins to the chain: mirrored top to bottom
      // about that CH2 while the chain stays, the centre's surroundings are their mirror image under the same wedge.
      await window.drag({ x: 270, y: 262 }, { x: 335, y: 325 });
      await window.command("layout.flipVertical");
      expect(window.container.textContent).toMatch(/stereo/i);
      expect(window.document().pages).toEqual(drawing.pages);
    });
  }, 30_000);
});
