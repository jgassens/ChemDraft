// Spin 3D places the marks it carries (`spinOverlayCarriedMarkPlacements`) by the same rule the flatten commits, but
// read them in the frame the overlay draws its bonds and labels in (`spinFrameMolecule`). The marks were read
// against the bonds as RECORDED on the source molecule, the labels against the second line of each double bond on
// the side the frame draws. When the two sides differ (a pyridinium whose double bonds carry stored sides, turned
// 180 degrees about X and then 96 degrees about Z) the labels the carry avoided were not the labels drawn: the
// preview put the circled + on the N's label and the flattened page put it 37 px away.
import { beforeAll, describe, expect, it } from "vitest";
import { applyPatch, type ChemDraftDocument, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import { phase4Timestamp } from "@chemdraft/document-workflow-core";
import { electronMarkMeetsLabelInk } from "@chemdraft/layout-engine";
import { depictSmiles2D, ensureOclResources } from "@chemdraft/ocl-adapter";
import * as workflow from "./documentWorkflow";
import { quatFromAxisAngle, quatMultiply, quatNormalize, quatToViewMatrix } from "./interaction/rotation3d";
import { projectSpin, spinFrameMolecule, type ScreenPlacement } from "./interaction/spinOverlay";
import { PRESERVE_CHEMISTRY } from "./commitChemistryGuard";
import { markCenteredAt } from "./testSupport/markGivesWay";

beforeAll(async () => { await ensureOclResources(); });

const smiles = "c1ccncc1";

/** Pyridine pasted at (300,300) with a circled + on its N, its double bonds carrying a stored side. */
function pyridinium(side: "left" | "right") {
  const plain = workflow.insertSmilesMolecule(workflow.createPhase4Document("Spin frame"), { x: 300, y: 300 }, depictSmiles2D(smiles), smiles);
  const source = plain.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  const sided = applyPatch(plain, { op: "updateObject", objectId: source.id, changes: {
    bonds: source.bonds.map(bond => bond.order === "double" ? { ...bond, display: { ...bond.display, doubleBondSide: side } } : bond)
  } }, { now: phase4Timestamp });
  const nitrogen = source.atoms.find(atom => atom.element === "N")!;
  const document = workflow.normalizeCommittedDocument(workflow.applyChargeToolAtNativeAtom(sided, { kind: "charge", charge: 1 },
    { kind: "atom", objectId: source.id, atomId: nitrogen.id, distanceToPointer: 0 }));
  const molecule = document.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  const mark = document.pages[0].objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
  const cx = molecule.atoms.reduce((sum, atom) => sum + atom.x, 0) / molecule.atoms.length;
  const cy = molecule.atoms.reduce((sum, atom) => sum + atom.y, 0) / molecule.atoms.length;
  // A planar conformer in the spin's math frame (y up), at the drawn bond length, centred where it is drawn.
  const coords3d = molecule.atoms.flatMap(atom => [atom.x - cx, -(atom.y - cy), 0]);
  const placement: ScreenPlacement = { centerX: cx, centerY: cy, scale: 1 };
  const bondPairs = molecule.bonds.map(bond => [
    molecule.atoms.findIndex(atom => atom.id === bond.fromAtomId), molecule.atoms.findIndex(atom => atom.id === bond.toAtomId)] as [number, number]);
  return { document, molecule, mark, coords3d, placement, bondPairs };
}

/** The orientation of a turn of `x` degrees about X and then `z` degrees about Z. */
const turned = (x: number, z: number) => quatNormalize(quatMultiply(
  quatFromAxisAngle([0, 0, 1], z * Math.PI / 180), quatFromAxisAngle([1, 0, 0], x * Math.PI / 180)));

/** What the overlay paints for the mark at `quat`, and what release commits. */
function overlayAndRelease(session: ReturnType<typeof pyridinium>, quat: ReturnType<typeof turned>) {
  const { document, molecule, mark, coords3d, placement, bondPairs } = session;
  const projection = projectSpin(coords3d, bondPairs, quat, placement);
  const atoms = molecule.atoms.map((atom, index) => ({ ...atom, x: projection.atoms[index]!.sx, y: projection.atoms[index]!.sy }));
  const live = workflow.spinOverlayCarriedMarkPlacements(document.pages[0], molecule, atoms).get(mark.id)!;
  const outcome = workflow.flattenSpunMolecule(document, molecule.id, coords3d, quatToViewMatrix(quat), { placement });
  expect(outcome.status, outcome.refusalReasons.join("; ")).toBe("committed");
  const flattened = workflow.normalizeCommittedDocument(outcome.document).pages[0].objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
  return { projection, live, flattened, outcome };
}

describe("Spin 3D marks are placed in the frame its labels are drawn in", () => {
  it.each(["left", "right"] as const)("stored double bond sides %s: the overlay and the flattened page put the mark in one place, at every turn", side => {
    const session = pyridinium(side);
    let compared = 0;
    for (const x of [0, 180]) for (let z = 0; z < 360; z += 6) {
      const { live, flattened } = overlayAndRelease(session, turned(x, z));
      expect(Math.hypot(live.x - flattened.x, live.y - flattened.y), `x ${x} z ${z}`).toBeLessThan(1e-6);
      expect(live.rotation).toBeCloseTo(flattened.rotation, 9);
      compared += 1;
    }
    expect(compared).toBe(120);
  });

  it("pyridine turned 180 degrees about X and then 96 degrees about Z: the sign is not on the label the overlay draws", () => {
    // The reported case: the preview put the sign on the label; the flattened page, 37 px away, put it right.
    const session = pyridinium("right");
    const { projection, live, flattened } = overlayAndRelease(session, turned(180, 96));
    expect(Math.hypot(live.x - flattened.x, live.y - flattened.y)).toBeLessThan(1e-6);
    const frame = spinFrameMolecule(session.molecule, projection);
    const shown = markCenteredAt(session.mark, { x: live.x + session.mark.width / 2, y: live.y + session.mark.height / 2 });
    expect(electronMarkMeetsLabelInk(frame, shown), "the overlay's sign is clear of the letters it draws").toBe(false);
  });

  it("a mark the operation's own carry placed is not corrected a second time by the commit funnel", () => {
    // Release writes each carried mark in the same patch set as the molecule. The step that keeps marks off letters
    // leaves those marks alone: the carry (layout-engine `carryElectronMarksToRedrawnMolecule`) is their way out.
    const session = pyridinium("right");
    const { outcome } = overlayAndRelease(session, turned(180, 96));
    const flat = outcome.document;
    const molecule = flat.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule")!;
    const mark = flat.pages[0].objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
    // Then an edit that turns the molecule's frame without its mark (so a letter can land on it) follows the release.
    const framed = (document: ChemDraftDocument, rotation: number) => ({ ...document, pages: document.pages.map(page => ({ ...page, objects: page.objects.map(object =>
      object.type === "molecule" ? { ...object, rotation } : object) })) }) as ChemDraftDocument;
    const onMolecule = (document: ChemDraftDocument) => document.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule")!;
    const turn = Array.from({ length: 35 }, (_, index) => (index + 1) * 10).find(candidate => electronMarkMeetsLabelInk(onMolecule(framed(flat, candidate)), mark));
    expect(turn, "some turn of the frame lands a letter on the carried mark").toBeDefined();
    const letters = framed(flat, turn!);
    // As the carry wrote it: left where it is.
    const kept = workflow.carryElectronMarksWithMovedAtoms(session.document, letters, PRESERVE_CHEMISTRY);
    const keptMark = kept.pages[0].objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
    expect([keptMark.x, keptMark.y]).toEqual([mark.x, mark.y]);
    // The same mark as an ordinary one (a copy the carry did not write) is corrected.
    const copied = { ...letters, pages: letters.pages.map(page => ({ ...page, objects: page.objects.map(object =>
      object.type === "electron-mark" ? { ...object } : object) })) } as ChemDraftDocument;
    const moved = workflow.carryElectronMarksWithMovedAtoms(session.document, copied, PRESERVE_CHEMISTRY);
    const movedMark = moved.pages[0].objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
    expect(Math.hypot(movedMark.x - mark.x, movedMark.y - mark.y), "an ordinary mark on a letter gives way").toBeGreaterThan(1);
    expect(molecule.atoms).toHaveLength(6);
  });
});
