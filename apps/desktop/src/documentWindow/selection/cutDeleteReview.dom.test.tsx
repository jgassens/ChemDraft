// @vitest-environment jsdom
/**
 * Review of step Q, round 5, in the mounted window: what Delete acts on when something is selected and the pointer rests on
 * another atom; what is selected after a Cut (and after a slow one); what Delete and Cut say; and the hidden-structure
 * notice a part Cut forwards as Delete does.
 */
import { applyPatches, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createPhase4Document, insertNativeTextObject, normalizeCommittedDocument, openNativeDocument, refreshNativeSingleBondGraph,
  selectDocumentObjects
} from "../../documentWorkflow";
import { metalLigand } from "../../pointerGrid/drawings";
import { installGlobals, MountedWindow, setClockAdvance, uninstallGlobals } from "../../pointerGrid/harness";

const clipboard = vi.hoisted(() => ({ writes: [] as Array<Array<{ type: string; text?: string }>>, gate: undefined as Promise<void> | undefined }));

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));
vi.mock("../../selectionClipboard", () => ({ selectionClipboardImageItems: vi.fn(async () => ({ items: [], warnings: [] })) }));
vi.mock("../../clipboard", async original => ({
  ...await original<typeof import("../../clipboard")>(),
  readClipboardPayload: vi.fn(async () => ({ types: [], textItems: [] })),
  writeClipboardText: vi.fn(async () => true),
  writeClipboardItems: vi.fn(async (items: Array<{ type: string; text?: string }>) => {
    clipboard.writes.push(items);
    await clipboard.gate;
    return { ok: true, written: items.map(item => item.type), failed: [], warnings: [] };
  })
}));

beforeAll(() => {
  installGlobals(vi);
  setClockAdvance(() => vi.setSystemTime(Date.now() + 1000));
});
afterAll(() => uninstallGlobals(vi));
beforeEach(() => { clipboard.writes.length = 0; clipboard.gate = undefined; });

const moleculeOf = (document: ChemDraftDocument, id = "m1") =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule" && object.id === id);
const atomIdsOf = (document: ChemDraftDocument) => moleculeOf(document)?.atoms.map(({ id }) => id).sort() ?? [];
const noteOf = (document: ChemDraftDocument) => document.pages[0]!.objects.find(object => object.type === "text");
const centerOf = (object: { x: number; y: number; width: number; height: number }) => ({ x: object.x + object.width / 2, y: object.y + object.height / 2 });
const atomAt = (document: ChemDraftDocument, atomId: string) => {
  const found = moleculeOf(document)!.atoms.find(candidate => candidate.id === atomId)!;
  return { x: found.x, y: found.y };
};
/** Paper, away from every object of the drawings below. */
const PAPER = { x: 60, y: 560 };

/** The metal-ligand drawing with a text note away from the molecule, nothing selected. */
function ligandWithNote(): ChemDraftDocument {
  const noted = insertNativeTextObject(metalLigand.build(), { x: 420, y: 400 }, "note");
  return selectDocumentObjects(noted, noted.pages[0]!.id, []);
}

async function withWindow<T>(document: ChemDraftDocument, run: (window: MountedWindow) => Promise<T>): Promise<T> {
  const window = new MountedWindow();
  try {
    await window.mount(document, "tool.select");
    return await run(window);
  } finally {
    await window.unmount();
  }
}

/** The note, then Cl added to it: a mixed selection of an object and an atom. Then the pointer on the unselected c1. */
async function noteAndClWithPointerOnC1(window: MountedWindow, drawing: ChemDraftDocument) {
  await window.click(centerOf(noteOf(drawing)!), undefined, { shiftKey: false });
  await window.click(atomAt(drawing, "cl"), undefined, { shiftKey: true });
  await window.hover(atomAt(drawing, "c1"));
  expect(window.readHover()).toBe("atom m1:c1");
}

describe("what Delete and Cut act on when the selection is mixed and the pointer rests on another atom", () => {
  it.each([["Delete", (window: MountedWindow) => window.key("Delete")], ["Cut", (window: MountedWindow) => window.command("clipboard.cut")]] as const)(
    "%s removes the note and Cl, and leaves c1", async (_name, act) => {
      const drawing = ligandWithNote();
      const after = await withWindow(drawing, async window => {
        await noteAndClWithPointerOnC1(window, drawing);
        await act(window);
        return window.document();
      });
      expect(noteOf(after)).toBeUndefined();
      expect(atomIdsOf(after)).toEqual(["c1", "c2", "c3", "p", "pd"]);
    });

  it("two selected atoms are removed, not the one under the pointer", async () => {
    const drawing = ligandWithNote();
    const after = await withWindow(drawing, async window => {
      await window.click(atomAt(drawing, "c2"), undefined, { shiftKey: false });
      await window.click(atomAt(drawing, "c3"), undefined, { shiftKey: true });
      await window.hover(atomAt(drawing, "c1"));
      await window.key("Delete");
      return window.document();
    });
    expect(atomIdsOf(after)).toEqual(["c1", "cl", "p", "pd"]);
  });

  it("with nothing selected, Delete still removes the atom under the pointer", async () => {
    const drawing = ligandWithNote();
    const after = await withWindow(drawing, async window => {
      window.assertNothingSelected("start");
      await window.hover(atomAt(drawing, "c1"));
      expect(window.readHover()).toBe("atom m1:c1");
      await window.key("Delete");
      return window.document();
    });
    expect(atomIdsOf(after)).toEqual(["c2", "c3", "cl", "p", "pd"]);
    expect(noteOf(after)).toBeDefined();
  });
});

describe("what is selected after a Cut", () => {
  it("a Cut of bonded Cl keeps the carbon it became selected, so the next Delete takes the atom and not the molecule", async () => {
    const drawing = ligandWithNote();
    await withWindow(drawing, async window => {
      await window.click(atomAt(drawing, "cl"), undefined, { shiftKey: false });
      await window.command("clipboard.cut");
      expect(moleculeOf(window.document())!.atoms.find(({ id }) => id === "cl")!.element).toBe("C");
      expect(window.snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "atom", objectId: "m1", atomId: "cl" });
      await window.hover(PAPER);
      await window.key("Delete");
      expect(atomIdsOf(window.document())).toEqual(["c1", "c2", "c3", "p", "pd"]);
    });
  });

  it("matches Delete: after either, the same atom is selected and the same surviving objects remain", async () => {
    const drawing = ligandWithNote();
    const afterOne = async (act: (window: MountedWindow) => Promise<void>) => withWindow(drawing, async window => {
      await window.click(atomAt(drawing, "cl"), undefined, { shiftKey: false });
      await act(window);
      const snapshot = window.snapshot();
      return { objects: window.document().pages[0]!.objects, selection: snapshot.selection.objectIds, part: snapshot.selectedNativeMoleculePart };
    });
    expect(await afterOne(window => window.command("clipboard.cut"))).toEqual(await afterOne(window => window.key("Delete")));
  });

  it("a slow Cut of a note never overwrites an atom selected while it wrote", async () => {
    const drawing = ligandWithNote();
    let release!: () => void;
    clipboard.gate = new Promise<void>(resolve => { release = resolve; });
    await withWindow(drawing, async window => {
      await window.click(centerOf(noteOf(drawing)!), undefined, { shiftKey: false });
      await window.command("clipboard.cut");
      expect(noteOf(window.document())).toBeDefined();
      await window.click(atomAt(drawing, "c1"), undefined, { shiftKey: false });
      expect(window.snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "atom", atomId: "c1" });
      release();
      await vi.waitFor(() => expect(noteOf(window.document())).toBeUndefined());
      expect(window.snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "atom", atomId: "c1" });
      await window.hover(PAPER);
      await window.key("Delete");
      expect(atomIdsOf(window.document())).toEqual(["c2", "c3", "cl", "p", "pd"]);
    });
  });
});

describe("what Delete and Cut say", () => {
  const twoAtoms = () => {
    const atoms: MoleculeAtom[] = [{ id: "a", element: "C", x: 280, y: 300, formalCharge: 0 }, { id: "b", element: "C", x: 340, y: 300, formalCharge: 0 }];
    const bonds: MoleculeBond[] = [{ id: "b1", fromAtomId: "a", toAtomId: "b", order: "single" }];
    const base: MoleculeObject = { id: "m1", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {},
      structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds };
    const empty = createPhase4Document("status");
    return selectDocumentObjects(applyPatches(empty, [{ op: "addObject", pageId: empty.pages[0]!.id,
      object: refreshNativeSingleBondGraph(base, atoms, bonds) }]), empty.pages[0]!.id, []);
  };
  const zinc = () => {
    const atoms: MoleculeAtom[] = [{ id: "zn", element: "Zn", x: 300, y: 300, formalCharge: 0 }];
    const base: MoleculeObject = { id: "m1", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {},
      structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds: [] };
    const empty = createPhase4Document("zinc");
    return selectDocumentObjects(applyPatches(empty, [{ op: "addObject", pageId: empty.pages[0]!.id,
      object: refreshNativeSingleBondGraph(base, atoms, []) }]), empty.pages[0]!.id, []);
  };

  it("Delete of a lone Zn says Zn, not carbon", async () => {
    const drawing = zinc();
    await withWindow(drawing, async window => {
      await window.click(atomAt(drawing, "zn"), undefined, { shiftKey: false });
      await window.key("Delete");
      expect(window.status()).toBe("Deleted Zn atom");
    });
  });

  it("Delete of Cl and a note says Cl, and of a bare carbon and a note says carbon", async () => {
    const drawing = ligandWithNote();
    for (const [atomId, name] of [["cl", "Cl"], ["c1", "carbon"]] as const) {
      await withWindow(drawing, async window => {
        await window.click(centerOf(noteOf(drawing)!), undefined, { shiftKey: false });
        await window.click(atomAt(drawing, atomId), undefined, { shiftKey: true });
        await window.key("Delete");
        expect(window.status()).toBe(`Deleted ${name} atom and 1 selected object`);
      });
    }
  });

  it("Delete of the lone selected bond with the pointer near one end names the terminal end it takes", async () => {
    const drawing = twoAtoms();
    await withWindow(drawing, async window => {
      const point = { x: 292, y: 300 };
      await window.click(point, undefined, { shiftKey: false });
      await window.hover(point);
      await window.key("Delete");
      expect(window.status()).toBe("Deleted terminal carbon");
    });
  });
});

/** F-CONH-Cl with carbon-13 in the hidden CONH group, as an opened CDXML file holds it. */
const CDXML = `<CDXML><page id="1"><fragment id="2"><n id="3" p="40 70" Element="9"/>
  <n id="5" p="60 60" NodeType="Fragment" BondOrdering="4 10"><t id="6" p="56 63"><s>CONH</s></t>
   <fragment id="7" ConnectionOrder="26 28"><n id="20" p="60 60" Isotope="13"/><n id="21" p="60 40" Element="8"/><n id="24" p="80 70" Element="7"/><b id="22" B="20" E="21" Order="2"/><b id="25" B="20" E="24"/>
    <n id="26" p="40 70" NodeType="ExternalConnectionPoint"/><b id="27" B="26" E="20"/><n id="28" p="100 60" NodeType="ExternalConnectionPoint"/><b id="29" B="28" E="24"/></fragment></n>
  <n id="8" p="100 60" Element="17"/>
  <b id="4" B="3" E="5" BeginAttach="1"/><b id="10" B="5" E="8" EndAttach="2"/></fragment></page></CDXML>`;

describe("the hidden structure a part removal takes with its group's atoms", () => {
  it.each([["Delete", (window: MountedWindow) => window.key("Delete")], ["Cut", (window: MountedWindow) => window.command("clipboard.cut")]] as const)(
    "%s of the group's atom and Cl names it on the status line", async (_name, act) => {
      const drawing = selectDocumentObjects(normalizeCommittedDocument(openNativeDocument(CDXML).document!, { preserveElectronMarks: true }),
        "page_001", []);
      const molecule = drawing.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
      const group = molecule.atoms.find(({ element }) => element === "CONH")!;
      const chloride = molecule.atoms.find(({ element }) => element === "Cl")!;
      await withWindow(drawing, async window => {
        await window.click({ x: group.x, y: group.y }, undefined, { shiftKey: false });
        await window.click({ x: chloride.x, y: chloride.y }, undefined, { shiftKey: true });
        await act(window);
        expect(moleculeOf(window.document(), molecule.id)?.atoms.map(({ element }) => element) ?? []).not.toContain("CONH");
        expect(window.status()).toContain('group "CONH" (it held an isotope)');
      });
    });
});
