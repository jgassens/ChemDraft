// @vitest-environment jsdom
// The registered bond stereo commands (E/Z unspecified, Use drawn geometry, Use the other geometry)
// change stereo on purpose. They must commit under a chemistry edit scoped to the molecule they
// change, never the preserve-chemistry default, which refuses any stereo change (AGENTS.md
// section 7). Every case states the canonical isomeric SMILES OpenChemLib reads back from the
// app's own stereo-perception molfile, before and after, for the edited molecule and a bystander.
// The same scoped policy must follow a command previewed from a flyout, whether the preview is
// committed by a click or settled by the next history edit, and a settled preview records exactly
// what a click records, a free charge beside a moved atom included; Flip commits a chiral molecule
// under its own policy, the only one under which a mirror is not read back.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Molecule } from "openchemlib";
import { applyPatches, type ChemDraftDocument, type ElectronMarkObject, type MoleculeAtom, type MoleculeBond,
  type MoleculeObject } from "@chemdraft/chem-core";
import { nativeChargeAssociationRadiusPx, stereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import { depictSmiles2D, ensureOclResources } from "@chemdraft/ocl-adapter";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";
import { MainWindow } from "./MainWindow";
import { loadCommitStereoEngine } from "./commitChemistryGuard";
import { committedElectronMarkAssignments, createPhase4Document, insertNativeMolfileMolecule,
  selectDocumentObjects } from "./documentWorkflow";
import { moleculeBondStereoCommandId } from "./commands";
import { DOM_COMMAND_EVENT, PALETTE_COMMAND_COMMIT_EVENT, PALETTE_COMMAND_PREVIEW_EVENT } from "./window-manager";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

const canonical = (molecule: MoleculeObject) => Molecule.fromMolfile(stereoPerceptionMolfile(molecule)).toIsomericSmiles();

describe("bond stereo commands commit as a scoped chemistry edit", () => {
  let container: HTMLDivElement, root: Root;
  const captureMethods = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;
  let captures: (PropertyDescriptor | undefined)[];
  beforeAll(async () => { await ensureOclResources(); });
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    captures = captureMethods.map(name => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
    for (const name of captureMethods) Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true, value: name === "hasPointerCapture" ? () => false : () => {}
    });
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount()); container.remove();
    captures.forEach((descriptor, i) => {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, captureMethods[i], descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, captureMethods[i]);
    });
    vi.restoreAllMocks(); vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/"); delete window.__CHEMDRAFT_AGENT__;
  });

  async function mount(initialDocument: ChemDraftDocument, platform: ShortcutPlatform) {
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument, initialActiveToolCommandId: "tool.select", initialCrosshairsVisible: false,
      initialRulersVisible: false, initialPaletteMode: "hidden", nativePalette: true, shortcutPlatform: platform
    })));
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) element.getBoundingClientRect = () => rect;
    const canvas = container.querySelector(".canvas-region")!;
    Object.defineProperties(canvas, { clientWidth: { value: 792 }, clientHeight: { value: 612 } });
    // The flip command needs the lazily imported OpenChemLib E/Z reader; let it arrive.
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    // The commit guard's stereo read-back engine loads lazily too; a commit made before it has
    // arrived is refused as still starting, so wait for it deterministically.
    await act(async () => { await loadCommitStereoEngine(); });
  }
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot();
  const molecules = () => snapshot().document.pages[0].objects.filter((o): o is MoleculeObject => o.type === "molecule");
  const status = () => container.querySelector('[role="status"]')?.textContent ?? "";
  async function command(commandId: string) {
    await act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
  }
  // A flyout's hover preview and click, as the native palette sends them.
  async function palette(event: string, commandId: string) {
    await act(async () => { window.dispatchEvent(new CustomEvent(event, { detail: { commandId } })); });
  }
  async function bondClick(mol: MoleculeObject) {
    const bond = mol.bonds.find(b => b.order === "double")!;
    const from = mol.atoms.find(a => a.id === bond.fromAtomId)!, to = mol.atoms.find(a => a.id === bond.toAtomId)!;
    const target = container.querySelector(`[data-object-id="${mol.id}"]`)!;
    await act(async () => {
      for (const type of ["pointerdown", "pointerup"]) {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1,
          clientX: (from.x + to.x) / 2, clientY: (from.y + to.y) / 2, shiftKey: true });
        Object.defineProperties(event, { pointerId: { value: 77 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
        target.dispatchEvent(event);
      }
    });
  }
  function twoMolecules(): ChemDraftDocument {
    const one = insertNativeMolfileMolecule(createPhase4Document("Stereo commands"), { x: 200, y: 250 },
      depictSmiles2D("C/C=C/C").molfile, "molfile-v2000");
    const two = insertNativeMolfileMolecule(one, { x: 520, y: 250 }, depictSmiles2D("C/C=C\\CC").molfile, "molfile-v2000");
    return selectDocumentObjects(two, two.pages[0].id, []);
  }

  it.each(["macos", "windows"] as const)("changes E/Z of the selected bond only, as one undo entry each (%s)", async platform => {
    await mount(twoMolecules(), platform);
    const [a, b] = molecules();
    expect(canonical(a)).toBe("C/C=C/C");
    expect(canonical(b)).toBe("CC/C=C\\C");
    // A bond click selects the bond without changing the drawing.
    await bondClick(a);
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "bond", objectId: a.id });
    expect(molecules()).toEqual([a, b]);

    await command(moleculeBondStereoCommandId("either"));
    expect(status()).not.toMatch(/^Cannot/);
    const either = molecules();
    expect(canonical(either[0])).toBe("CC=CC");
    expect(either[1]).toEqual(b);

    await command(moleculeBondStereoCommandId("geometry"));
    expect(status()).not.toMatch(/^Cannot/);
    const geometry = molecules();
    expect(canonical(geometry[0])).toBe("C/C=C/C");
    expect(geometry[1]).toEqual(b);

    await command(moleculeBondStereoCommandId("flipped"));
    expect(status()).not.toMatch(/^Cannot/);
    const flipped = molecules();
    expect(canonical(flipped[0])).toBe("C/C=C\\C");
    expect(flipped[1]).toEqual(b);

    await command("edit.undo"); expect(molecules()).toEqual(geometry);
    await command("edit.undo"); expect(molecules()).toEqual(either);
    await command("edit.undo"); expect(molecules()).toEqual([a, b]);
  }, 20_000);

  it.each(["macos", "windows"] as const)("commits a flyout preview of the other geometry as one undo entry (%s)", async platform => {
    await mount(twoMolecules(), platform);
    const [a, b] = molecules();
    await bondClick(a);
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "bond", objectId: a.id });

    await palette(PALETTE_COMMAND_PREVIEW_EVENT, moleculeBondStereoCommandId("flipped"));
    expect(canonical(molecules()[0])).toBe("C/C=C\\C");
    await palette(PALETTE_COMMAND_COMMIT_EVENT, moleculeBondStereoCommandId("flipped"));
    expect(status()).not.toMatch(/^Cannot/);
    const committed = molecules();
    expect(canonical(committed[0])).toBe("C/C=C\\C");
    expect(committed[1]).toEqual(b);

    await command("edit.undo"); expect(molecules()).toEqual([a, b]);
  }, 20_000);

  it.each(["macos", "windows"] as const)("settles an open flyout preview of the other geometry before undo (%s)", async platform => {
    await mount(twoMolecules(), platform);
    const [a, b] = molecules();
    await bondClick(a);
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "bond", objectId: a.id });

    await palette(PALETTE_COMMAND_PREVIEW_EVENT, moleculeBondStereoCommandId("flipped"));
    expect(canonical(molecules()[0])).toBe("C/C=C\\C");
    // Undo first settles the open preview as its own undo entry, then undoes that entry. A settle
    // refused as a chemistry change would withdraw the preview unrecorded, leaving nothing to redo.
    await command("edit.undo");
    expect(status()).not.toMatch(/^Cannot/);
    expect(molecules()).toEqual([a, b]);
    await command("edit.redo");
    expect(status()).not.toMatch(/^Cannot/);
    const settled = molecules();
    expect(canonical(settled[0])).toBe("C/C=C\\C");
    expect(settled[1]).toEqual(b);
  }, 20_000);

  /**
   * twoMolecules() with a free legacy +1 charge (a point anchor, no explicit association) just past
   * where "Use the other geometry" reflects the first molecule's methyl: out of every atom's reach
   * before the flip, within the association radius of the moved methyl after it. A commit carries
   * marks from its start document (`carryElectronMarksWithMovedAtoms`), so a mark the edit did not
   * move stays free; read afresh from the flipped drawing alone, it would attach to that methyl.
   */
  function twoMoleculesWithFreeCharge() {
    const start = twoMolecules();
    const page = start.pages[0];
    const molecule = page.objects.find((o): o is MoleculeObject => o.type === "molecule")!;
    const bond = molecule.bonds.find(b => b.order === "double")!;
    const atomOf = (id: string) => molecule.atoms.find(a => a.id === id)!;
    const from = atomOf(bond.fromAtomId), to = atomOf(bond.toAtomId);
    // Both ends hold two atoms, so the flip reflects the `to` end across the bond's line; the test
    // checks below that this methyl is the atom that moved.
    const edge = molecule.bonds.find(b => b.id !== bond.id && (b.fromAtomId === to.id || b.toAtomId === to.id))!;
    const methyl = atomOf(edge.fromAtomId === to.id ? edge.toAtomId : edge.fromAtomId);
    const dx = to.x - from.x, dy = to.y - from.y;
    const t = ((methyl.x - from.x) * dx + (methyl.y - from.y) * dy) / (dx * dx + dy * dy);
    const image = { x: 2 * (from.x + t * dx) - methyl.x, y: 2 * (from.y + t * dy) - methyl.y };
    const center = { x: to.x + 1.5 * (image.x - to.x), y: to.y + 1.5 * (image.y - to.y) };
    const mark = { id: "free-charge", type: "electron-mark", markKind: "charge", charge: 1,
      x: center.x - 4, y: center.y - 4, width: 8, height: 8, rotation: 0, style: {},
      anchor: { kind: "point", point: center } } as ElectronMarkObject;
    const document = applyPatches(start, [{ op: "addObject", pageId: page.id, object: mark }]);
    return { document, markId: mark.id, methylId: methyl.id, image, center };
  }

  it.each(["macos", "windows"] as const)("settles a flyout preview of the other geometry leaving a nearby free charge free (%s)", async platform => {
    const { document: initial, markId, methylId, image, center } = twoMoleculesWithFreeCharge();
    await mount(initial, platform);
    const page = () => snapshot().document.pages[0];
    const owner = () => committedElectronMarkAssignments(page()).anchorByMarkId.get(markId);
    const methyl = () => molecules()[0].atoms.find(atom => atom.id === methylId)!;
    const startObjects = page().objects;
    const [a] = molecules();
    expect(owner()).toBeUndefined();
    expect(a.atoms.every(atom => atom.formalCharge === 0 && !atom.markCharge)).toBe(true);
    expect(canonical(a)).toBe("C/C=C/C");

    // Committed by a click, the edit carries marks from its start document: the charge stays free.
    await bondClick(a);
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "bond", objectId: a.id });
    await palette(PALETTE_COMMAND_PREVIEW_EVENT, moleculeBondStereoCommandId("flipped"));
    await palette(PALETTE_COMMAND_COMMIT_EVENT, moleculeBondStereoCommandId("flipped"));
    expect(status()).not.toMatch(/^Cannot/);
    // The methyl moved next to the charge, within the radius that would attach it.
    expect(Math.hypot(methyl().x - image.x, methyl().y - image.y)).toBeLessThan(1e-6);
    expect(Math.hypot(center.x - image.x, center.y - image.y)).toBeLessThanOrEqual(nativeChargeAssociationRadiusPx);
    expect(owner()).toBeUndefined();
    expect(methyl()).toMatchObject({ formalCharge: 0 });
    expect(methyl().markCharge).toBeUndefined();
    expect(canonical(molecules()[0])).toBe("C/C=C\\C");
    const committed = page().objects;
    await command("edit.undo"); expect(page().objects).toEqual(startObjects);

    // Settled by the next history edit, the same preview must record exactly what the click did.
    if ((snapshot().selectedNativeMoleculePart as { kind?: string } | undefined)?.kind !== "bond") await bondClick(molecules()[0]);
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "bond", objectId: a.id });
    await palette(PALETTE_COMMAND_PREVIEW_EVENT, moleculeBondStereoCommandId("flipped"));
    await command("edit.undo");
    expect(status()).not.toMatch(/^Cannot/);
    expect(page().objects).toEqual(startObjects);
    await command("edit.redo");
    expect(status()).not.toMatch(/^Cannot/);
    expect(owner()).toBeUndefined();
    expect(methyl()).toMatchObject({ formalCharge: 0 });
    expect(methyl().markCharge).toBeUndefined();
    expect(canonical(molecules()[0])).toBe("C/C=C\\C");
    expect(page().objects).toEqual(committed);
  }, 20_000);

  /**
   * NC(F)Cl with a wedge from c1 to F: c1 is a stereocentre (F, Cl, N, implicit H), selected. Built
   * by hand because the 2D depiction of N[C@@H](F)Cl draws its stereocentre with a hash, not a wedge.
   */
  function wedgeMolecule(): ChemDraftDocument {
    const atom = (id: string, element: string, x: number, y: number): MoleculeAtom => ({ id, element, x, y, formalCharge: 0 });
    const bond = (id: string, fromAtomId: string, toAtomId: string, bondStyle?: "wedge"): MoleculeBond =>
      ({ id, fromAtomId, toAtomId, order: "single", ...(bondStyle ? { display: { bondStyle } } : {}) });
    const molecule = { id: "wedge_mol", type: "molecule", x: 281, y: 228, width: 38, height: 33, rotation: 0, style: {},
      atoms: [atom("c1", "C", 300, 250), atom("f", "F", 300, 228), atom("cl", "Cl", 281, 261), atom("n", "N", 319, 261)],
      bonds: [bond("b1", "c1", "f", "wedge"), bond("b2", "c1", "cl"), bond("b3", "c1", "n")],
      structureFormat: "smiles", structure: "NC(F)Cl", superatoms: [], rGroups: [] } as MoleculeObject;
    const empty = createPhase4Document("Flip a stereocentre");
    const one = applyPatches(empty, [{ op: "addObject", pageId: empty.pages[0].id, object: molecule }]);
    return selectDocumentObjects(one, one.pages[0].id, [molecule.id]);
  }

  it.each(["macos", "windows"] as const)("Flip Horizontal commits the mirror image of a molecule with a wedge (%s)", async platform => {
    await mount(wedgeMolecule(), platform);
    const [start] = molecules();
    expect(start.bonds.filter(b => b.display?.bondStyle === "wedge")).toHaveLength(1);
    expect(canonical(start)).toContain("@");
    expect(canonical(start)).toBe("N[C@H](F)Cl");

    await command("layout.flipHorizontal");
    expect(status()).not.toMatch(/^Cannot/);
    const flipped = molecules();
    expect(flipped).toHaveLength(1);
    expect(canonical(flipped[0])).toBe("N[C@@H](F)Cl");

    await command("edit.undo"); expect(molecules()).toEqual([start]);
  }, 20_000);
});
