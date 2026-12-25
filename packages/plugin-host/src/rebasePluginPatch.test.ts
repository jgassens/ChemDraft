import { applyPatch, createEmptyDocument, type BracketObject, type DocumentObject, type DocumentPatch, type MoleculeObject } from "@chemdraft/chem-core";
import { PluginApiVersion, ProposedDocumentPatchSchema } from "@chemdraft/plugin-api";
import { describe, expect, it } from "vitest";
import { assertPluginPatchWriteScope, PluginHost } from "./index";
import { keepDashedSecondLineStylesInPatch, rebasePluginPatch } from "./rebasePluginPatch";

const bracket = (id: string, pairId: string, side: "open" | "close"): BracketObject => ({
  id, type: "bracket", bracketKind: "square", pairId, side, repeatUnit: true, bracketUsage: "sru",
  ...(side === "close" ? { label: "n" } : {}), containedObjectIds: [],
  x: 100, y: 100, width: 10, height: 100, rotation: 0, style: {}
});

const molecule: MoleculeObject = {
  id: "molecule", type: "molecule", x: 100, y: 100, width: 22, height: 0, rotation: 0, style: {},
  structureFormat: "smiles", structure: "C=C", superatoms: [], rGroups: [],
  atoms: [{ id: "a", element: "C", x: 100, y: 100, formalCharge: 0 },
    { id: "b", element: "C", x: 122, y: 100, formalCharge: 0 }],
  bonds: [{ id: "bond", fromAtomId: "a", toAtomId: "b", order: "double", display: { bondStyle: "dashed-second-line" } }]
};

describe("shared plugin insertion rebasing", () => {
  it("allocates pair ids even without object-id collisions and reserves later pair names", () => {
    let document = createEmptyDocument();
    const pageId = document.pages[0].id;
    document = applyPatch(document, { op: "batch", patches: [bracket("old-open", "pair", "open"),
      bracket("old-close", "pair", "close")].map(object => ({ op: "addObject", pageId, object })) });
    const objects = [bracket("new-open", "pair", "open"), bracket("new-close", "pair", "close"),
      bracket("next-open", "pair_003", "open"), bracket("next-close", "pair_003", "close")];
    const proposed = ProposedDocumentPatchSchema.parse({ reason: "Pairs", patch: { op: "batch", patches: [
      ...objects.map(object => ({ op: "addObject", pageId, object })),
      { op: "updateObject", objectId: "new-close", changes: { pairId: "pair", label: "m" } }
    ] } });
    const rebased = rebasePluginPatch(document, proposed);
    const result = applyPatch(document, rebased.patch);
    const inserted = result.pages[0].objects.filter((object): object is BracketObject =>
      object.type === "bracket" && object.id.startsWith("new-"));
    expect(inserted).toHaveLength(2);
    expect(inserted[0].pairId).not.toBe("pair");
    expect(inserted[0].pairId).not.toBe("pair_003");
    expect(inserted[1]).toMatchObject({ pairId: inserted[0].pairId, repeatUnit: true, label: "m" });
    expect(result.pages[0].objects.slice(0, 2)).toEqual(document.pages[0].objects);
    if (proposed.patch.op !== "batch") throw new Error("Expected batch");
    expect(proposed.patch.patches[0]).toMatchObject({ object: { pairId: "pair" } });
  });

  it("remaps live preserved CDXML membership and step references while retaining source and local ids", () => {
    const empty = createEmptyDocument();
    const pageId = empty.pages[0].id;
    const molecule = { id: "mol", type: "molecule", x: 100, y: 100, width: 30, height: 10,
      rotation: 0, style: {}, structureFormat: "smiles", structure: "CC", atoms: [], bonds: [], superatoms: [], rGroups: [] } as const;
    const document = applyPatch(empty, { op: "addObject", pageId, object: { ...molecule, atoms: [], bonds: [], superatoms: [], rGroups: [] } });
    const unknown = {
      cdxmlBracketMembership: JSON.stringify(["mol"]), cdxmlBracketMemberObjectIds: ["mol"],
      cdxmlBracketMembers: [{ objectId: "mol", atomId: "mol", sourceId: "mol" }],
      cdxmlBracketCrossings: [{ ref: { objectId: "mol", bondId: "mol" }, attributes: { BondID: "mol" } }],
      cdxmlStepReferences: { ReactionStepReactants: ["mol"], opaque: "mol" },
      cdxmlBracketAtomSnapshots: [{ sourceId: "mol", atomId: "mol", element: "C", incidentBonds: [] }],
      opaque: { objectId: "mol" }
    };
    const object: DocumentObject = { ...bracket("open", "pair", "open"), containedObjectIds: ["mol"],
      compatibility: { originalId: "mol", warnings: [], unknown } };
    const proposed = ProposedDocumentPatchSchema.parse({ reason: "References", patch: { op: "batch", patches: [
      { op: "addObject", pageId, object: molecule }, { op: "addObject", pageId, object },
      { op: "updateObject", objectId: "open", changes: { compatibility: object.compatibility } }
    ] } });
    const rebased = rebasePluginPatch(document, proposed);
    if (rebased.patch.op !== "batch") throw new Error("Expected batch");
    const first = rebased.patch.patches[0];
    if (first.op !== "addObject") throw new Error("Expected insertion");
    const id = first.object.id;
    expect(id).not.toBe("mol");
    const expected = { originalId: "mol", warnings: [], unknown: { ...unknown,
      cdxmlBracketMembership: JSON.stringify([id]), cdxmlBracketMemberObjectIds: [id],
      cdxmlBracketMembers: [{ objectId: id, atomId: "mol", sourceId: "mol" }],
      cdxmlBracketCrossings: [{ ref: { objectId: id, bondId: "mol" }, attributes: { BondID: "mol" } }],
      cdxmlStepReferences: { ReactionStepReactants: [id], opaque: "mol" }
    } };
    expect(rebased.patch.patches[1]).toMatchObject({ object: { compatibility: expected } });
    expect(rebased.patch.patches[2]).toMatchObject({ changes: { compatibility: expected } });
    expect(object.compatibility?.unknown).toEqual(unknown);
  });

  it("checks removals within one atomic draft without stripping transient bracket metadata", () => {
    const document = createEmptyDocument();
    const pageId = document.pages[0].id;
    const patches: DocumentPatch[] = [bracket("open", "pair", "open"), bracket("close", "pair", "close")]
      .map(object => ({ op: "addObject", pageId, object }));
    patches.push({ op: "removeObject", objectId: "close" });
    let inspected = false;
    expect(() => applyPatch(document, { op: "batch", patches }, { beforeRemoveObjects: (draft, ids) => {
      inspected = true;
      expect(ids).toEqual(["close"]);
      expect(draft.pages[0].objects).toEqual([bracket("open", "pair", "open"), bracket("close", "pair", "close")]);
      throw new Error("Refused by host");
    } })).toThrow("Refused by host");
    expect(inspected).toBe(true);
    expect(document.pages[0].objects).toEqual([]);
  });

  describe("one-line-dashed double bonds", () => {
    const empty = createEmptyDocument();
    const pageId = empty.pages[0]!.id;
    const document = applyPatch(empty, { op: "addObject", pageId, object: molecule });
    const plainBonds = molecule.bonds.map(({ display: _display, ...bond }) => bond);
    const update = (bonds: MoleculeObject["bonds"]) => ({ op: "updateObject" as const, objectId: molecule.id, changes: { bonds } });
    const proposed = (patches: DocumentPatch[]) => ProposedDocumentPatchSchema.parse({
      reason: "Batch rewrite", patch: { op: "batch", patches }
    });

    it("does not restore a style removed by an earlier operation in the same batch", () => {
      const rebased = rebasePluginPatch(document, proposed([update([]), update(plainBonds)]));
      const result = applyPatch(document, rebased.patch);
      expect((result.pages[0]!.objects[0] as MoleculeObject).bonds[0]!.display?.bondStyle).toBeUndefined();
    });

    it("uses a styled insertion as the baseline for its later rebased update", () => {
      const rebased = rebasePluginPatch(document, proposed([
        { op: "removeObject", objectId: molecule.id }, { op: "addObject", pageId, object: molecule }, update(plainBonds)
      ]));
      const result = applyPatch(document, rebased.patch);
      expect((result.pages[0]!.objects[0] as MoleculeObject).bonds[0]!.display?.bondStyle).toBe("dashed-second-line");
    });

    it("keeps the style through default proposal acceptance", () => {
      const host = new PluginHost({ getActiveDocument: () => document });
      const pluginId = "org.chemdraft.test.dashed-second-line";
      host.registerPlugin({ id: pluginId, name: "Test", version: "1.0.0", apiVersion: PluginApiVersion,
        entry: "index.js", permissions: ["document.proposePatch"] });
      const queued = host.proposePatch(pluginId, { reason: "Rewrite bonds", patch: update(plainBonds) });
      const result = host.acceptProposedPatch(queued.id, document);
      expect((result.pages[0]!.objects[0] as MoleculeObject).bonds[0]!.display?.bondStyle).toBe("dashed-second-line");
    });

    it("keeps the style through default acceptance of a batch proposal", () => {
      const host = new PluginHost({ getActiveDocument: () => document });
      const pluginId = "org.chemdraft.test.dashed-second-line-batch";
      host.registerPlugin({ id: pluginId, name: "Test", version: "1.0.0", apiVersion: PluginApiVersion,
        entry: "index.js", permissions: ["document.proposePatch"] });
      const queued = host.proposePatch(pluginId, { reason: "Rewrite bonds", patch: { op: "batch", patches: [update(plainBonds)] } });
      const result = host.acceptProposedPatch(queued.id, document);
      expect((result.pages[0]!.objects[0] as MoleculeObject).bonds[0]!.display?.bondStyle).toBe("dashed-second-line");
    });

    it("returns the same proposal when there is no style to keep", () => {
      const insertion = ProposedDocumentPatchSchema.parse({ reason: "Insert", patch: { op: "addObject", pageId, object: molecule } });
      expect(keepDashedSecondLineStylesInPatch(empty, insertion)).toBe(insertion);
    });
  });

  describe("the record of which end of an in-chain group meets which bond", () => {
    const labelEnds = [{ text: "CO", atomId: "a" }, { text: "NH", atomId: "b" }];
    const group = { id: "g", element: "CONH", x: 111, y: 90, formalCharge: 0, labelLiteral: true };
    const amide: MoleculeObject = { ...molecule, structure: "", atoms: [...molecule.atoms, { ...group, labelEnds }],
      bonds: ["a", "b"].map(id => ({ id: `g${id}`, fromAtomId: "g", toAtomId: id, order: "single" })) };
    const empty = createEmptyDocument();
    const pageId = empty.pages[0]!.id;
    const document = applyPatch(empty, { op: "addObject", pageId, object: amide });
    const swapped = labelEnds.map(({ text }, index) => ({ text, atomId: labelEnds[1 - index]!.atomId }));
    const written = (patch: DocumentPatch) =>
      (applyPatch(document, rebasePluginPatch(document, ProposedDocumentPatchSchema.parse({ reason: "Write", patch })).patch).pages[0]!.objects as MoleculeObject[]);
    const update = (atoms: MoleculeObject["atoms"]): DocumentPatch => ({ op: "updateObject", objectId: molecule.id, changes: { atoms } });

    it.each([["states it the other way around", { labelEnds: swapped }], ["leaves it out", {}]])("stays as it was when a write %s", (_name, stated) => {
      expect(written(update([...molecule.atoms, { ...group, ...stated }]))[0]!.atoms[2]).toEqual({ ...group, labelEnds });
      expect(written({ op: "batch", patches: [update([...molecule.atoms, group]), update([...molecule.atoms, { ...group, ...stated }])] })[0]!.atoms[2])
        .toEqual({ ...group, labelEnds });
    });

    const plainAtoms = [...molecule.atoms, group];
    const change = (changes: Partial<MoleculeObject>): DocumentPatch => ({ op: "updateObject", objectId: molecule.id, changes });
    const batch = (...patches: DocumentPatch[]): DocumentPatch => ({ op: "batch", patches: patches as never });
    const freed = [{ text: "CO" }, labelEnds[1]];
    const newBond = { ...amide.bonds[0]!, id: "again" };

    it("frees an end whose neighbor's bond a step that states atoms replaces", () => {
      expect(written(change({ atoms: plainAtoms, bonds: [amide.bonds[1]!, newBond] }))[0]!.atoms[2]!.labelEnds).toEqual(freed);
      // Both neighbors taken out and other atoms written under their ids, on bonds with the old ids.
      const again = written(batch(change({ atoms: [group], bonds: [] }), change({ atoms: plainAtoms, bonds: amide.bonds })));
      expect(again[0]!.atoms[2]!.labelEnds).toEqual([{ text: "CO" }, { text: "NH" }]);
    });

    it("is kept by a move, and by a bond written back the other way round", () => {
      const moved = plainAtoms.map(atom => ({ ...atom, x: atom.x + 10 }));
      expect(written(update(moved))[0]!.atoms).toEqual([moved[0], moved[1], { ...moved[2], labelEnds }]);
      const turned = amide.bonds.map(bond => ({ ...bond, fromAtomId: bond.toAtomId, toAtomId: bond.fromAtomId }));
      expect(written(change({ atoms: plainAtoms, bonds: turned }))[0]!.atoms[2]!.labelEnds).toEqual(labelEnds);
    });

    it("leaves a step that states no atoms as it is, so no imported hydrogen count becomes a request of the plugin", () => {
      const counted: MoleculeObject = { ...amide, atoms: amide.atoms.map(atom => atom.id === "a" ? { ...atom, hydrogenCount: 2 } : atom) };
      const start = applyPatch(empty, { op: "addObject", pageId, object: counted });
      const patch = change({ bonds: [amide.bonds[1]!, newBond] });
      const proposed = ProposedDocumentPatchSchema.parse({ reason: "Redraw a bond", patch });
      const host = new PluginHost();
      const pluginId = "org.chemdraft.test.bonds-only";
      host.registerPlugin({ id: pluginId, name: "Test", version: "1.0.0", apiVersion: PluginApiVersion,
        entry: "index.js", permissions: ["document.proposePatch"] });
      const queued = host.proposePatch(pluginId, { reason: "Redraw a bond", patch });
      for (const write of [() => assertPluginPatchWriteScope(start, proposed, [molecule.id]), () => host.previewProposedPatch(queued.id, start)]) {
        const result = write().pages[0]!.objects[0] as MoleculeObject;
        expect(result.bonds.map(bond => bond.id)).toEqual(["gb", "again"]);
        expect(result.atoms[0]).not.toHaveProperty("hydrogenCount");
      }
      expect(rebasePluginPatch(start, proposed).patch).toEqual(proposed.patch);
    });

    describe("in a document where two molecules share an id", () => {
      const other: MoleculeObject = { ...amide, y: 300, atoms: [...molecule.atoms, { ...group, labelEnds: swapped }].map(atom => ({ ...atom, y: atom.y + 200 })) };
      const twice = { ...document, pages: [{ ...document.pages[0]!, objects: [amide, other] }] };
      const result = (patch: DocumentPatch) =>
        applyPatch(twice, rebasePluginPatch(twice, ProposedDocumentPatchSchema.parse({ reason: "Write", patch })).patch).pages[0]!.objects as MoleculeObject[];

      it("writes no atoms of one over the other's after a reorder", () => {
        const bonds = [amide.bonds[1]!, newBond];
        expect(result(batch({ op: "reorderObject", objectId: molecule.id, placement: "front" }, change({ bonds })))).toEqual([{ ...other, bonds }, amide]);
      });

      it("leaves the second as it was when the first is moved, and gives no record back", () => {
        const moved = plainAtoms.map(atom => ({ ...atom, x: atom.x + 10 }));
        expect(result(change({ x: amide.x + 10, atoms: moved }))).toEqual([{ ...amide, x: amide.x + 10, atoms: moved }, other]);
      });
    });

    it("is not taken from a write that adds the group", () => {
      expect(written({ op: "addObject", pageId, object: { ...amide, id: "second", atoms: [...molecule.atoms, { ...group, labelEnds: swapped }] } })[1]!.atoms[2]).toEqual(group);
      const other = { ...group, id: "other" };
      expect(written(update([...amide.atoms, { ...other, labelEnds }]))[0]!.atoms.slice(2)).toEqual([{ ...group, labelEnds }, other]);
    });
  });

  describe("default proposal acceptance", () => {
    const pluginId = "org.chemdraft.test.default-acceptance";
    const host = new PluginHost();
    host.registerPlugin({ id: pluginId, name: "Test", version: "1.0.0", apiVersion: PluginApiVersion,
      entry: "index.js", permissions: ["document.proposePatch"] });

    it("inserts an object with its proposed id and position", () => {
      const document = createEmptyDocument();
      const pageId = document.pages[0]!.id;
      const object: MoleculeObject = { ...molecule, id: "inserted", x: 17, y: 29 };
      const queued = host.proposePatch(pluginId, { reason: "Insert", patch: { op: "addObject", pageId, object } });
      const result = host.acceptProposedPatch(queued.id, document);
      expect(result.pages[0]!.objects).toEqual([object]);
    });

    it("rejects a colliding insertion exactly like direct patch application", () => {
      const empty = createEmptyDocument();
      const pageId = empty.pages[0]!.id;
      const document = applyPatch(empty, { op: "addObject", pageId, object: molecule });
      const patch = { op: "addObject", pageId, object: { ...molecule, x: molecule.x + 40 } } as const;
      const queued = host.proposePatch(pluginId, { reason: "Colliding insert", patch });
      const directError = (() => {
        try { applyPatch(document, patch); } catch (error) {
          if (error instanceof Error) return error;
          throw error;
        }
        throw new Error("Expected direct patch application to reject the collision.");
      })();
      expect(() => host.acceptProposedPatch(queued.id, document)).toThrow(directError);
      expect(host.listProposedPatches("pending").map(proposal => proposal.id)).toContain(queued.id);
    });
  });
});
