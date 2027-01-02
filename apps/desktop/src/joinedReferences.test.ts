// What names a molecule that another absorbs: the flat drawing's join of two molecules, and the 3D editor's, keep a
// reaction's role and the file's step reference, a note's target and a crossing override on one of its bonds, under the molecule
// that goes on (`remapAnchorsAfterMoleculeMerge`). Everything else of those objects stays as it was.
import {
  applyPatches, type AnnotationObject, type ChemDraftDocument, type DocumentObject, type MoleculeObject, type ReactionObject,
  type RGroupLabelObject, type SuperatomObject
} from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import {
  applyFreeformSingleBondToolAtPoint, createPhase4Document, getSelectedMolecule, insertNativeSingleBondMolecule, mergeNativeMoleculeObjects,
  remapAnchorsAfterMoleculeMerge
} from "./documentWorkflow";

const base = { x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {} };
const bondRef = (molecule: MoleculeObject) => ({ objectId: molecule.id, bondId: molecule.bonds[0]!.id });

/** Three two-atom molecules, left to right: the host (dragged from), the one it absorbs, and a third for a crossing. */
function threeMolecules() {
  let document = createPhase4Document("Joined references");
  const molecules: MoleculeObject[] = [];
  for (const x of [100, 300, 500]) {
    document = insertNativeSingleBondMolecule(document, { x, y: 200 });
    molecules.push(getSelectedMolecule(document)!);
  }
  const [host, absorbed, third] = molecules as [MoleculeObject, MoleculeObject, MoleculeObject];
  return { document, host, absorbed, third };
}

const withObjects = (document: ChemDraftDocument, objects: DocumentObject[]): ChemDraftDocument => applyPatches(document,
  objects.map(object => ({ op: "addObject" as const, pageId: document.pages[0]!.id, object })));

/** The page's objects of `document` by id. */
const find = <T extends DocumentObject>(document: ChemDraftDocument, id: string) => document.pages[0]!.objects.find(object => object.id === id) as T;

/** A reaction with the components given, and a file's step lists that name the host and the absorbed molecule. */
const reaction = (components: ReactionObject["components"], steps: Record<string, string[]>): ReactionObject => ({
  ...base, id: "rxn", type: "reaction", components, conditionsTextObjectIds: [], mappingState: "complete",
  compatibility: { warnings: [], unknown: { cdxmlStepReferences: steps, keptNote: "stays" } }
});
const note = (targetObjectIds: string[]): AnnotationObject => ({ ...base, id: "note", type: "annotation", targetObjectIds, message: "see this" });

describe("the flat drawing's join of two molecules", () => {
  it("keeps the absorbed molecule's role in a reaction, its step reference, a note's target and a crossing on its bond", () => {
    const { document, host, absorbed, third } = threeMolecules();
    const crossing = { bonds: [bondRef(absorbed), bondRef(third)] as [ReturnType<typeof bondRef>, ReturnType<typeof bondRef>], front: bondRef(absorbed), clearancePx: 3 };
    const other = { ...base, id: "other", type: "plus" } as DocumentObject;
    const before = applyPatches(withObjects(document, [
      reaction([{ role: "reactant", objectId: host.id }, { role: "product", objectId: absorbed.id }, { role: "agent", objectId: third.id }],
        { ReactionStepReactants: [host.id], ReactionStepProducts: [absorbed.id], ReactionStepAgents: [third.id] }),
      note([absorbed.id, third.id]), other
    ]), [{ op: "setCrossingOverride", pageId: document.pages[0]!.id, crossing }]);
    const joined = applyFreeformSingleBondToolAtPoint(before, host.id, host.atoms[1]!.id, { x: absorbed.atoms[0]!.x, y: absorbed.atoms[0]!.y });
    // The two are one molecule now, under the host's id.
    const merged = find<MoleculeObject>(joined, host.id);
    expect(merged.atoms).toHaveLength(4);
    expect(joined.pages[0]!.objects.some(object => object.id === absorbed.id)).toBe(false);
    // The reaction: the host is both reactant and product, the agent is as it was; the file's lists name the host.
    const rxn = find<ReactionObject>(joined, "rxn");
    expect(rxn.components).toEqual([{ role: "reactant", objectId: host.id }, { role: "product", objectId: host.id }, { role: "agent", objectId: third.id }]);
    expect(rxn.compatibility?.unknown).toEqual({
      cdxmlStepReferences: { ReactionStepReactants: [host.id], ReactionStepProducts: [host.id], ReactionStepAgents: [third.id] }, keptNote: "stays"
    });
    expect(rxn.mappingState).toBe("complete");
    expect(find<AnnotationObject>(joined, "note").targetObjectIds).toEqual([host.id, third.id]);
    // The crossing is on the absorbed bond's new id, which is a bond of the merged molecule; its front and clearance as they were.
    const [crossed] = joined.pages[0]!.crossings;
    const mergedBond = crossed!.bonds.find(ref => ref.objectId === host.id)!;
    expect(merged.bonds.some(bond => bond.id === mergedBond.bondId)).toBe(true);
    expect(host.bonds.map(bond => bond.id)).not.toContain(mergedBond.bondId);
    expect(crossed!.bonds).toContainEqual(bondRef(third));
    expect(crossed!.front).toEqual(mergedBond);
    expect(crossed!.clearancePx).toBe(3);
    expect(joined.pages[0]!.crossings).toHaveLength(1);
    // An object that did not name the absorbed molecule is the same object.
    expect(find(joined, "other")).toBe(find(before, "other"));
  });
});

describe("remapAnchorsAfterMoleculeMerge", () => {
  /** The patches that merge `absorbed` into `host` on the page of `document`, applied. */
  function merge(document: ChemDraftDocument, host: MoleculeObject, absorbed: MoleculeObject): ChemDraftDocument {
    const merged = mergeNativeMoleculeObjects(host, absorbed)!;
    const page = document.pages[0]!;
    return applyPatches(document, [
      { op: "updateObject", objectId: host.id, changes: merged.molecule },
      ...remapAnchorsAfterMoleculeMerge(page, absorbed.id, host.id, merged.atomIdMap, merged.bondIdMap),
      { op: "removeObject", objectId: absorbed.id }
    ]);
  }

  it("names the host once where it already stood in the role or the list, and keeps it in another role", () => {
    const { document, host, absorbed, third } = threeMolecules();
    const before = withObjects(document, [
      reaction([{ role: "product", objectId: host.id }, { role: "product", objectId: absorbed.id }, { role: "reactant", objectId: absorbed.id },
        { role: "reactant", objectId: third.id }], { ReactionStepProducts: [host.id, absorbed.id, third.id], ReactionStepReactants: [absorbed.id] }),
      note([host.id, absorbed.id, absorbed.id])
    ]);
    const joined = merge(before, host, absorbed);
    const rxn = find<ReactionObject>(joined, "rxn");
    expect(rxn.components).toEqual([{ role: "product", objectId: host.id }, { role: "reactant", objectId: host.id }, { role: "reactant", objectId: third.id }]);
    expect(rxn.compatibility?.unknown.cdxmlStepReferences).toEqual({ ReactionStepProducts: [host.id, third.id], ReactionStepReactants: [host.id] });
    expect(find<AnnotationObject>(joined, "note").targetObjectIds).toEqual([host.id]);
  });

  it("keeps a crossing between a bond of the absorbed molecule and one of the host, with its front, and leaves another crossing as it is", () => {
    const { document, host, absorbed, third } = threeMolecules();
    const page = document.pages[0]!;
    const set = (a: ReturnType<typeof bondRef>, b: ReturnType<typeof bondRef>, front: ReturnType<typeof bondRef>) => ({ op: "setCrossingOverride" as const, pageId: page.id,
      crossing: { bonds: [a, b] as [typeof a, typeof b], front } });
    const before = applyPatches(document, [
      set(bondRef(absorbed), bondRef(host), bondRef(absorbed)), set(bondRef(host), bondRef(third), bondRef(third))
    ]);
    const merged = mergeNativeMoleculeObjects(host, absorbed)!;
    const joined = merge(before, host, absorbed);
    const crossings = joined.pages[0]!.crossings;
    expect(crossings).toHaveLength(2);
    const newBond = { id: merged.bondIdMap.get(absorbed.bonds[0]!.id)! };
    const crossed = crossings.find(crossing => crossing.bonds.every(ref => ref.objectId === host.id))!;
    expect(crossed.bonds.map(ref => ref.bondId).sort()).toEqual([host.bonds[0]!.id, newBond.id].sort());
    // The front was the absorbed bond: it is that bond under its new id.
    expect(crossed.front).toEqual({ objectId: host.id, bondId: newBond.id });
    expect(crossings.find(crossing => crossing !== crossed)).toEqual(before.pages[0]!.crossings.find(crossing => crossing.bonds.some(ref => ref.objectId === third.id)));
  });

  it("re-points the attachment points of a superatom or R-group label at the absorbed molecule's atoms", () => {
    const { document, host, absorbed } = threeMolecules();
    const anchor = { kind: "atom" as const, objectId: absorbed.id, atomId: absorbed.atoms[1]!.id };
    const elsewhere = { kind: "atom" as const, objectId: host.id, atomId: host.atoms[0]!.id };
    const superatom: SuperatomObject = { ...base, id: "sup", type: "superatom", label: "Ph", metadata: { label: "Ph", attachmentPoints: [anchor, elsewhere], warnings: [] } };
    const label: RGroupLabelObject = { ...base, id: "rg", type: "r-group-label", label: "R1", display: { label: "R1", querySemantics: "unknown", attachmentPoints: [anchor], warnings: [] } };
    const merged = mergeNativeMoleculeObjects(host, absorbed)!;
    const joined = merge(withObjects(document, [superatom, label]), host, absorbed);
    const mapped = { kind: "atom", objectId: host.id, atomId: merged.atomIdMap.get(absorbed.atoms[1]!.id) };
    expect(find<SuperatomObject>(joined, "sup").metadata.attachmentPoints).toEqual([mapped, elsewhere]);
    expect(find<RGroupLabelObject>(joined, "rg").display.attachmentPoints).toEqual([mapped]);
  });
});
