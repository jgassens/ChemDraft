// @vitest-environment jsdom
// Owner decision 2026-12-23 (a mark gives way to a letter), review finding 6: through the real window, the placement tools'
// previews show the marks as the release commits them. The Chain tool's preview (and the press of a ring) used to run only the
// step that clears new bonds, not the commit's whole mark step (`committedMarksOfEdit`), so a sign the new letters would cover
// stood still in every frame and jumped on release. CN turned 60 with a + on N, a chain dragged by (-52, +30): the sign jumped
// 14 px.
import { beforeAll, describe, expect, it } from "vitest";
import type { ChemDraftDocument, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { committedElectronMarkAssignments } from "@chemdraft/document-workflow-core";
import { transformPointForObject } from "@chemdraft/layout-engine";
import { depictSmiles2D, ensureOclResources } from "@chemdraft/ocl-adapter";
import { applyChargeToolAtNativeAtom, createPhase4Document, insertSmilesMolecule, normalizeCommittedDocument, rotateDocumentObjectsAroundPoint, selectDocumentObjects } from "./documentWorkflow";
import { withSessionHost } from "./testSupport/sessionAssertions";

const PLATFORMS = ["macos", "windows"] as const;
beforeAll(async () => { await ensureOclResources(); });

const moleculesOf = (document: ChemDraftDocument) =>
  document.pages[0].objects.filter((object): object is MoleculeObject => object.type === "molecule");
const markOf = (document: ChemDraftDocument) =>
  document.pages[0].objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
const spot = (mark: ElectronMarkObject) => [mark.x, mark.y, mark.rotation];
const center = (mark: ElectronMarkObject) => ({ x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 });

/** CN drawn at (300, 300), turned `turn` degrees about it, with a circled + on its N; nothing selected. */
function chargedCn(turn: number) {
  const smiles = "CN";
  let document = normalizeCommittedDocument(insertSmilesMolecule(createPhase4Document("Preview is release"), { x: 300, y: 300 }, depictSmiles2D(smiles), smiles));
  const id = moleculesOf(document)[0].id;
  if (turn) document = normalizeCommittedDocument(rotateDocumentObjectsAroundPoint(document, [id], { x: 300, y: 300 }, turn));
  const molecule = moleculesOf(document)[0], nitrogen = molecule.atoms.find(atom => atom.element === "N")!;
  document = applyChargeToolAtNativeAtom(document, 1, { objectId: molecule.id, kind: "atom", atomId: nitrogen.id, distanceToPointer: 0 });
  document = normalizeCommittedDocument(selectDocumentObjects(document, document.pages[0].id, []));
  return { document, molecule: moleculesOf(document)[0], nitrogen, point: transformPointForObject(moleculesOf(document)[0], nitrogen) };
}

describe.each(PLATFORMS)("a placement tool previews the marks as its release commits them (%s)", platform => {
  it("chain drag off the N of a charged CN turned 60, by (-52, +30): the sign does not move on release", async () => {
    const { document, molecule, nitrogen, point } = chargedCn(60);
    await withSessionHost({ document, platform, tool: "tool.chain" }, async host => {
      host.separatePresses();
      const before = host.document();
      await host.pointer(host.objectElement(molecule.id), "pointerdown", point, 1);
      const moves = [0.25, 0.5, 0.75, 1].map(step => ({ x: point.x - 52 * step, y: point.y + 30 * step }));
      for (const move of moves) {
        await host.pointerToOwner("pointermove", move, 1);
        await host.flushFrames();
      }
      const preview = host.document();
      expect(moleculesOf(preview)[0].atoms.length, "the chain is drawn").toBeGreaterThan(molecule.atoms.length);
      await host.pointerToOwner("pointerup", moves.at(-1)!, 1);
      await host.flushFrames();
      const after = host.document();
      expect(moleculesOf(after)[0].atoms).toEqual(moleculesOf(preview)[0].atoms);
      const jump = Math.hypot(center(markOf(after)).x - center(markOf(preview)).x, center(markOf(after)).y - center(markOf(preview)).y);
      console.info(`chain drag (${platform}): the sign moves ${jump.toFixed(2)} px at release`);
      expect(spot(markOf(after)), "the release commits the mark the last preview showed").toEqual(spot(markOf(preview)));
      expect(committedElectronMarkAssignments(after.pages[0]).anchorByMarkId.get(markOf(after).id)).toEqual({ objectId: molecule.id, atomId: nitrogen.id });
      expect(markOf(after).charge).toBe(markOf(before).charge);
    });
  });

  it("a ring pressed onto the charged N, at every turn of CN: what the press shows is what the release commits", async () => {
    let differ = 0, moved = 0;
    for (let turn = 0; turn < 360; turn += 30) {
      const { document, molecule, point } = chargedCn(turn);
      await withSessionHost({ document, platform, tool: "tool.cyclohexane" }, async host => {
        host.separatePresses();
        const start = markOf(host.document());
        await host.pointer(host.objectElement(molecule.id), "pointerdown", point, 1);
        await host.flushFrames();
        const preview = host.document();
        await host.pointerToOwner("pointerup", point, 1);
        await host.flushFrames();
        const after = host.document();
        if (spot(markOf(preview)).join() !== spot(markOf(after)).join()) differ += 1;
        if (spot(markOf(after)).join() !== spot(start).join()) moved += 1;
        expect(spot(markOf(after)), `turn ${turn}: the release commits the mark the press showed`).toEqual(spot(markOf(preview)));
      });
    }
    console.info(`ring press (${platform}): the sign moved off its place in ${moved} of 12 turns; press and release differed in ${differ}`);
  });
});
