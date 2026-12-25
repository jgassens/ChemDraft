// @vitest-environment jsdom

// An opened in-chain CONH in a chain that runs up and down is drawn on two lines. Every letter of either line belongs to
// the group's atom: a pointer on it lights, selects, relabels and clears that atom, never another, selected one. Through the
// real window, on every platform, also where the file drew the text off its atom (`labelOffset`).

import { describe, expect, it } from "vitest";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { atomLabelRunAdvance, atomLabelRunClipShapes, planMoleculeAtomLabels } from "@chemdraft/layout-engine";
import { inChainGroupFiles } from "../../../packages/cdx-compat/src/labelEnds.testkit";
import { normalizeCommittedDocument, rotateSelectedDocumentObjects90, selectDocumentObjects } from "./documentWorkflow";
import { mountSessionHost, SESSION_PLATFORMS, type SessionHost, type SessionPoint } from "./testSupport/sessionDrivers";

const moleculeOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const planOf = (molecule: MoleculeObject) => planMoleculeAtomLabels(molecule).find(({ atom }) => atom.labelLiteral)!;

/** The opened CONH turned `turns` times by 90 degrees, its text off the atom by `labelOffset` in the file, nothing selected. */
function amide(turns: number, labelOffset?: SessionPoint): ChemDraftDocument {
  let document = openChemDraftPayload(inChainGroupFiles.CONH!).document!;
  if (labelOffset) document = { ...document, pages: document.pages.map((page) => ({ ...page, objects: page.objects.map((object) => object.type !== "molecule" ? object
    : { ...object, atoms: object.atoms.map((atom) => atom.labelLiteral ? { ...atom, labelOffset } : atom) }) })) };
  const pageId = document.pages[0]!.id;
  for (let turn = 0; turn < turns; turn++) {
    document = normalizeCommittedDocument(rotateSelectedDocumentObjects90(selectDocumentObjects(document, pageId, [moleculeOf(document).id])));
  }
  return selectDocumentObjects(document, pageId, []);
}

/** The middle of each letter's ink on the page. */
function letters(molecule: MoleculeObject): (SessionPoint & { text: string })[] {
  const plan = planOf(molecule);
  return plan.layout.runs.flatMap((run) => {
    let x = run.textAnchor === "end" ? run.x - atomLabelRunAdvance(run, plan.drawingStyle) : run.x;
    return [...run.text].map((text) => {
      const letter = { ...run, text, x, textAnchor: "start" as const };
      x += atomLabelRunAdvance(letter, plan.drawingStyle);
      const { box } = atomLabelRunClipShapes([letter], plan.drawingStyle)![0]!;
      return { text, x: plan.anchor.x + box.x + box.width / 2, y: plan.anchor.y + box.y + box.height / 2 };
    });
  });
}

describe.each(SESSION_PLATFORMS)("a pointer on a letter of a two-line in-chain group (%s)", (platform) => {
  describe.each<[string, number, SessionPoint | undefined, string]>([
    ["with CO above", 1, undefined, "CONH"], ["with NH above", 3, undefined, "HNOC"], ["with its text off its atom in the file", 1, { x: 14, y: 6 }, "CONH"]
  ])("%s", (_name, turns, labelOffset, text) => {
    /** The window with the F selected and the pointer on letter `index`. */
    async function scene(index: number): Promise<{ host: SessionHost; group: string; fluorine: string; at: SessionPoint; molecule: MoleculeObject }> {
      const host = await mountSessionHost({ document: amide(turns, labelOffset), platform, tool: "tool.select" });
      const molecule = moleculeOf(host.document()), plan = planOf(molecule);
      expect(plan.labelAnchor?.stacked?.upper).toBe(2);
      const fluorine = molecule.atoms.find((atom) => atom.element === "F")!;
      host.separatePresses();
      await host.pointer(host.objectElement(molecule.id), "pointerdown", fluorine, 1);
      await host.pointerToOwner("pointerup", fluorine, 1);
      expect(host.snapshot().selectedNativeMoleculePart).toEqual({ objectId: molecule.id, kind: "atom", atomId: fluorine.id });
      const at = letters(molecule)[index]!;
      await host.pointer(host.page(), "pointermove", at, 7, { buttons: 0 });
      await host.flushFrames();
      return { host, group: plan.atom.id, fluorine: fluorine.id, at, molecule };
    }

    it.each([0, 1, 2, 3])("lights and selects the group, letter %i", async (index) => {
      const { host, group, at, molecule } = await scene(index);
      try {
        expect(letters(molecule).map((letter) => letter.text).join("")).toBe(text);
        const light = host.container.querySelector(".native-atom-hover");
        const atom = molecule.atoms.find((candidate) => candidate.id === group)!;
        expect(light && [Number(light.getAttribute("cx")) + molecule.x, Number(light.getAttribute("cy")) + molecule.y].map(Math.round))
          .toEqual([Math.round(atom.x), Math.round(atom.y)]);
        host.separatePresses();
        await host.pointer(host.objectElement(molecule.id), "pointerdown", at, 2);
        await host.pointerToOwner("pointerup", at, 2);
        expect(host.snapshot().selectedNativeMoleculePart).toEqual({ objectId: molecule.id, kind: "atom", atomId: group });
      } finally { await host.dispose(); }
    });

    it.each([0, 1, 2, 3])("clears the group's label on Backspace and not the selected F, letter %i", async (index) => {
      const { host, group, fluorine } = await scene(index);
      try {
        await host.key("Backspace");
        await host.keyUp("Backspace");
        const { atoms } = moleculeOf(host.document());
        expect(atoms.find((atom) => atom.id === fluorine)?.element).toBe("F");
        expect(atoms.find((atom) => atom.id === group)?.element).toBe("C");
        expect(atoms.some((atom) => atom.labelEnds)).toBe(false);
      } finally { await host.dispose(); }
    });
  });

  it("keeps the label and its ends when the label editor is opened and canceled", async () => {
    const host = await mountSessionHost({ document: amide(1), platform, tool: "tool.text" });
    try {
      const molecule = moleculeOf(host.document()), before = planOf(molecule).atom;
      expect(before.labelEnds).toBeDefined();
      host.separatePresses();
      await host.pointer(host.objectElement(molecule.id), "pointerdown", before, 2);
      await host.pointerToOwner("pointerup", before, 2);
      const editor = host.container.querySelector<HTMLInputElement>('[data-atom-label-editor="true"]');
      expect(editor?.value).toBe("CONH");
      await host.key("Escape");
      expect(host.container.querySelector('[data-atom-label-editor="true"]')).toBeNull();
      expect(planOf(moleculeOf(host.document())).atom).toEqual(before);
    } finally { await host.dispose(); }
  });
});
