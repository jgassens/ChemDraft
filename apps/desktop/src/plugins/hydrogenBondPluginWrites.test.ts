import { readFileSync } from "node:fs";
import { compareStoredSource } from "@chemdraft/document-workflow-core";
import {
  applyPatch, bondToFileForm, createEmptyDocument, deserializeDocument, moleculeToMolfileV3000, type ChemDraftDocument, type DocumentPatch, type MoleculeAtom,
  type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { PluginHost, rebasePluginPatch } from "@chemdraft/plugin-host";
import { describe, expect, it, vi } from "vitest";
import { normalizeCommittedDocument, refreshNativeSingleBondGraph } from "../documentWorkflow";
import { applyPluginDocumentPatch, refreshPluginPatchChemistry } from "./applyPluginDocumentPatch";
import { verifyStoredSources } from "./requestWrites/storedChemistry";
import { buildPluginSelectionSnapshot } from "./selectionSnapshot";

// Plugin writes and reads of molecules holding a hydrogen bond or a dative arrow, through the desktop's own
// path (MainWindow's applyDocumentPatch: the real PluginHost, application, normalization and the RDKit-backed
// chemistry refresh), each beside its plain or dative control. A hydrogen bond is no chemical bond, and no
// stored hydrogen bond record (molfile type 10) reaches an engine, a check or a plugin.

const now = "2026-12-22T00:00:00.000Z";
const atom = (id: string, element: string, x: number, y = 120): MoleculeAtom => ({ id, element, x, y, formalCharge: 0 });
const bond = (id: string, fromAtomId: string, toAtomId: string, order: MoleculeBond["order"] = "single",
  display?: MoleculeBond["display"]): MoleculeBond => ({ id, fromAtomId, toAtomId, order, ...(display ? { display } : {}) });
/** A molecule as the canvas derives it. */
const drawn = (id: string, atoms: MoleculeAtom[], bonds: MoleculeBond[]): MoleculeObject => refreshNativeSingleBondGraph({
  id, type: "molecule", x: 100, y: 110, width: 60, height: 20, rotation: 0, style: {},
  structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds
}, atoms, bonds);

function documentWith(objects: MoleculeObject[]): ChemDraftDocument {
  let document = createEmptyDocument({ now });
  if (objects.length) {
    document = applyPatch(document, { op: "batch", patches: objects.map(object => ({ op: "addObject", pageId: document.pages[0]!.id, object })) }, { now });
  }
  return normalizeCommittedDocument(document);
}
const moleculeOf = (document: ChemDraftDocument, id = "m") =>
  document.pages.flatMap(page => page.objects).find((object): object is MoleculeObject => object.id === id)!;

/** A plugin command calling documents.applyPatch, committed as MainWindow's applyDocumentPatch commits it. */
async function pluginApplyPatch(before: ChemDraftDocument, patch: DocumentPatch, selected: string[] = ["m"]): Promise<ChemDraftDocument> {
  let document: ChemDraftDocument = { ...before, selection: { pageId: before.pages[0]!.id, objectIds: selected } };
  const host = new PluginHost({
    getActiveDocument: () => document,
    getSelection: () => ({ objectIds: selected, molecules: [] }),
    applyDocumentPatch: async ({ patch: proposed, writeScopeObjectIds, writeScopePages, signal, onCommitted }) => {
      const start = document;
      const applied = applyPluginDocumentPatch(start, proposed);
      let prepared = normalizeCommittedDocument(applied.document);
      const refreshed = refreshPluginPatchChemistry(start, prepared, rebasePluginPatch(start, proposed), writeScopeObjectIds, signal, writeScopePages);
      if (refreshed) prepared = await refreshed;
      document = prepared;
      onCommitted?.(document);
      return applied.receipt;
    }
  });
  host.registerPlugin({
    id: "org.test.bonds", name: "Bonds", version: "0.0.1", apiVersion: "^0.1.31", entry: "plugin.js",
    permissions: ["document.write"], contributes: { commands: [{ id: "plugin.bonds.write", title: "Write" }] }
  }, { commandHandlers: { "plugin.bonds.write": context => context.documents.applyPatch!({ reason: "bonds", patch }) } });
  await host.invokeCommand("plugin.bonds.write");
  return document;
}

const waters = (between?: MoleculeBond) => drawn("m", [atom("a", "O", 100), atom("b", "O", 140)], between ? [between] : []);

describe("a plugin's chemical edit of a molecule holding a hydrogen bond", () => {
  const toNitrogen: DocumentPatch = { op: "updateObject", objectId: "m", changes: { atoms: [atom("a", "N", 100), atom("b", "O", 140)] } };

  it("commits as the same edit without the hydrogen bond, and keeps the bond", async () => {
    const control = moleculeOf(await pluginApplyPatch(documentWith([waters()]), toNitrogen));
    const edited = moleculeOf(await pluginApplyPatch(documentWith([waters(bond("h", "a", "b", "hydrogen"))]), toNitrogen));
    expect(control.structure).toBe("N.O");
    expect(edited.structure).toBe(control.structure);
    expect(edited.chemistry?.formula).toBe(control.chemistry?.formula);
    expect(edited.bonds).toEqual([bond("h", "a", "b", "hydrogen")]);
  });

  it("commits beside a dashed single bond as beside the plain one", async () => {
    const ethanol = (display?: MoleculeBond["display"]) => drawn("m", [atom("c", "C", 100), atom("a", "C", 130), atom("b", "O", 160)],
      [bond("cc", "c", "a"), bond("co", "a", "b", "single", display), bond("h", "b", "c", "hydrogen")]);
    const edit: DocumentPatch = { op: "updateObject", objectId: "m", changes: {
      atoms: [atom("c", "C", 100), atom("a", "C", 130), atom("b", "N", 160)] } };
    const plainBond = moleculeOf(await pluginApplyPatch(documentWith([ethanol()]), edit));
    const dashed = moleculeOf(await pluginApplyPatch(documentWith([ethanol({ bondStyle: "dashed-single" })]), edit));
    expect(dashed.structure).toBe(plainBond.structure);
    expect(dashed.bonds.find(entry => entry.id === "co")?.display).toEqual({ bondStyle: "dashed-single" });
  });
});

describe("a stored source holding a hydrogen bond record (type 10)", () => {
  const pair = () => waters(bond("h", "a", "b", "hydrogen"));
  /** The source an earlier build stored for a pasted V3000 file: the bond as type 10. */
  const withType10 = (molecule: MoleculeObject): MoleculeObject => {
    const structure = moleculeToMolfileV3000(molecule, { fromDocFrame: true, kekuleBondOrders: new Map(), hydrogenBonds: "export" }).contents;
    expect(structure).toMatch(/^M {2}V30 \d+ 10 /m);
    return { ...molecule, structureFormat: "molfile-v3000", structure };
  };

  it("never reaches the chemistry check", async () => {
    const sent: string[] = [];
    const molecule = withType10(pair());
    await verifyStoredSources({ chemistry: { inspectStructure: async (_format: string, value: string) => {
      sent.push(value);
      return { valid: true, orderedIdentity: "O.O", hasStoredGroups: false, identitySmiles: "O.O" };
    } } } as unknown as Parameters<typeof verifyStoredSources>[0], molecule, { replacementIdentity: "O.O" });
    expect(sent).toEqual([moleculeToMolfileV3000(pair(), { fromDocFrame: true, kekuleBondOrders: new Map() }).contents]);
  });

  it("lets a chemical edit commit, and the refreshed source holds no type 10", async () => {
    const document = documentWith([withType10(pair())]);
    const edited = moleculeOf(await pluginApplyPatch(document, {
      op: "updateObject", objectId: "m", changes: { atoms: [atom("a", "N", 100), atom("b", "O", 140)] } }));
    expect(edited.structureFormat).toBe("molfile-v3000");
    expect(edited.structure).not.toMatch(/^M {2}V30 \d+ 10 /m);
    expect(edited.bonds).toEqual([bond("h", "a", "b", "hydrogen")]);
  });

  it("is handed to a plugin without it when the graph is too large to write", () => {
    const atoms = Array.from({ length: 1000 }, (_, index) => atom(`o${index}`, "O", (index % 40) * 20, Math.floor(index / 40) * 20));
    const large = drawn("m", atoms, [bond("h", "o0", "o1", "hydrogen")]);
    const document = documentWith([withType10(large)]);
    const warnings: string[] = [];
    const snapshot = buildPluginSelectionSnapshot({ ...document, selection: { pageId: document.pages[0]!.id, objectIds: ["m"] } }, warnings);
    expect(warnings.at(-1)).toContain("using its stored structure");
    expect(snapshot.molecules[0]).toMatchObject({ structureFormat: "molfile-v3000",
      structure: moleculeToMolfileV3000(large, { fromDocFrame: true, kekuleBondOrders: new Map() }).contents });
  });
});

describe("a plugin rewrite that sends a dative arrow back as a dative bond", () => {
  // Zn to N, drawn from the zinc as the arrow points; the old metal correction would write a plain dashed one N to Zn.
  const complex = (display: MoleculeBond["display"]) => drawn("m", [atom("zn", "Zn", 100), atom("n", "N", 135), atom("c", "C", 165)],
    [bond("d", "zn", "n", "single", display), bond("nc", "n", "c")]);
  const v3000 = (molecule: MoleculeObject) => moleculeToMolfileV3000(molecule, { fromDocFrame: true, kekuleBondOrders: new Map() }).contents;
  const rewrite = (from: string, to: string): DocumentPatch => ({ op: "updateObject", objectId: "m", changes: {
    bonds: [bond("d", from, to, "single", { bondStyle: "dashed" }), bond("nc", "n", "c")] } });

  it("keeps the arrow and its direction, alone and in a batch: the V3000 is the same before and after", async () => {
    const arrow = complex({ bondStyle: "dashed", dativeArrow: true });
    expect(v3000(arrow)).toMatch(/^M {2}V30 1 9 1 2$/m);
    for (const patch of [rewrite("zn", "n"), { op: "batch" as const, patches: [rewrite("zn", "n")] }]) {
      const after = moleculeOf(await pluginApplyPatch(documentWith([arrow]), patch));
      expect(after.bonds[0]!.display).toEqual({ bondStyle: "dashed", dativeArrow: true });
      expect(v3000(after)).toBe(v3000(arrow));
    }
  });

  it("leaves an old dashed dative bond as it was", async () => {
    const old = complex({ bondStyle: "dashed" });
    const after = moleculeOf(await pluginApplyPatch(documentWith([old]), rewrite("zn", "n")));
    expect(after.bonds[0]!.display).toEqual({ bondStyle: "dashed" });
    expect(v3000(after)).toBe(v3000(old));
    expect(v3000(old)).toMatch(/^M {2}V30 1 9 2 1$/m);
  });
});

describe("a plugin insert of a molecule an earlier release cached with its hydrogen bond as a real bond", () => {
  it("is repaired before it is verified and committed", async () => {
    const today = drawn("m", [atom("w", "O", 100), atom("o", "O", 140), atom("c", "C", 170)],
      [bond("h", "w", "o", "hydrogen"), bond("co", "o", "c")]);
    const joined = refreshNativeSingleBondGraph(today, today.atoms, today.bonds.map(entry => bondToFileForm(entry)));
    const stale = { ...today, structure: joined.structure, chemistry: joined.chemistry };
    expect(stale.structure).not.toContain(".");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const empty = documentWith([]);
    const inserted = moleculeOf(await pluginApplyPatch(empty, { op: "addObject", pageId: empty.pages[0]!.id, object: stale }, []));
    warn.mockRestore();
    expect(inserted.structure).toBe(today.structure);
    expect(inserted.chemistry?.bondCount).toBe(1);
    expect(inserted.bonds.find(entry => entry.id === "h")?.order).toBe("hydrogen");
  });

  it("is said to be written again, not kept, when that loses something", () => {
    const today = drawn("m", [atom("w", "O", 100), atom("o", "O", 140), atom("c", "C", 170)],
      [bond("h", "w", "o", "hydrogen"), bond("co", "o", "c")]);
    const empty = documentWith([]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { document, warnings } = applyPluginDocumentPatch(empty, { reason: "bonds", warnings: [], requiresUserApproval: true, patch: { op: "addObject", pageId: empty.pages[0]!.id, object: { ...today, structure: "O[O:7]C" } } });
    warn.mockRestore();
    expect(moleculeOf(document).structure).toBe(today.structure);
    expect(warnings).toEqual(['Molecule "m": The stored copy of a molecule with a hydrogen bond did not match its drawing and was written again from it. Lost with the old copy: atom-map numbers.']);
  });

  // How the file was made: packages/document-workflow-core/tests/hydrogenBondsSavedBy125.test.ts.
  const saved = deserializeDocument(readFileSync(new URL(
    "../../../../packages/document-workflow-core/tests/fixtures/hydrogenBonds-saved-by-1.2.5.json", import.meta.url), "utf8"));
  it.each(["water-methanol", "aminoethenol", "butanol-wedge", "methoxyethane", "methoxyethanol"].flatMap(name =>
    ["edit", "validate", "both", "spin"].map(state => `${name}.${state}`)))(
    "is committed as release 1.2.5 left it wherever the same molecule without the bond is: %s", async id => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const insert = (molecule: MoleculeObject) => {
        const empty = documentWith([]);
        return pluginApplyPatch(empty, { op: "addObject", pageId: empty.pages[0]!.id, object: molecule }, [])
          .then(document => moleculeOf(document, molecule.id), () => undefined);
      };
      const inserted = await insert(moleculeOf(saved, `${id}.hb`)), control = await insert(moleculeOf(saved, `${id}.plain`));
      warn.mockRestore();
      if (control) expect(inserted).toBeDefined();
      if (!inserted) return;
      expect(compareStoredSource(inserted)).not.toBe("differs");
      expect(inserted.chemistry?.formula).toBe(moleculeOf(saved, `${id}.plain`).chemistry?.formula);
    });
});
