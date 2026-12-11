import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEmptyDocument, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import { smilesListCandidates } from "@chemdraft/clipboard-adapter";
import { inspectHydrogenNormalizedIdentity, type InspectChemicalIdentity } from "@chemdraft/document-workflow-core";
import { ensureRdkit, generateSmiles2DMolfile, resetRdkitForTesting } from "../../../packages/rdkit-adapter/src/conformer";
import { installRealRdkitModuleLoader } from "../../../packages/rdkit-adapter/src/testing";
import { depictInWorker, type DepictInWorkerOptions, type PasteDepiction } from "./depiction2d/depict";
import { insertSmilesMolecule, SMILES_PASTE_OPTIONS, SMILES_PASTE_RADICAL_OPTIONS } from "./documentWorkflow";
import { checkedSmilesGridPaste, checkedSmilesPaste, pastedRadicalWarnings, verifySmilesPaste } from "./smilesPasteIdentity";
import { depictSmilesListForPaste } from "./smilesListPaste";

const point = { x: 200, y: 200 };
const TEMPO = "CC1(C)CCCC(C)(C)N1[O]";
const SF5 = "F[S](F)(F)(F)F";
const inspect: InspectChemicalIdentity = async (_format, value, stereoReference) =>
  inspectHydrogenNormalizedIdentity(await ensureRdkit(), value, stereoReference);

beforeAll(async () => {
  installRealRdkitModuleLoader();
  await ensureRdkit();
}, 30_000);
afterAll(() => resetRdkitForTesting());

function depict(smiles: string, options: DepictInWorkerOptions = {}): Promise<PasteDepiction> {
  return depictInWorker(smiles, generateSmiles2DMolfile, () => undefined, { standardOnly: true, ...options });
}

const verified = (smiles: string) => depict(smiles, { radicals: "verified" });

function refusal(promise: Promise<unknown>): Promise<Error> {
  return promise.then(() => { throw new Error("expected a refusal"); }, (error: unknown) => error as Error);
}

function pastedMolecule(document: ReturnType<typeof createEmptyDocument>): MoleculeObject {
  const molecule = document.pages[0]!.objects.find(object => object.type === "molecule");
  if (molecule?.type !== "molecule") throw new Error("no molecule");
  return molecule;
}

function radicalDots(document: ReturnType<typeof createEmptyDocument>): ElectronMarkObject[] {
  return document.pages[0]!.objects.filter((object): object is ElectronMarkObject =>
    object.type === "electron-mark" && object.markKind === "radical-dot");
}

/** Verify on an empty document, then insert with the single-paste options, as MainWindow does. */
async function singlePaste(smiles: string) {
  const { depiction } = await verified(smiles);
  await verifySmilesPaste(depiction, smiles, inspect);
  return insertSmilesMolecule(createEmptyDocument(), point, depiction, smiles, SMILES_PASTE_RADICAL_OPTIONS);
}

describe("single SMILES paste with verified radicals", () => {
  it("pastes TEMPO with exactly one radical dot, on its oxygen", async () => {
    const document = await singlePaste(TEMPO);
    const molecule = pastedMolecule(document);
    const dots = radicalDots(document);
    expect(dots).toHaveLength(1);
    const oxygen = molecule.atoms.find(atom => atom.element === "O")!;
    expect(oxygen.markRadicals).toBe(1);
    expect(molecule.atoms.filter(atom => (atom.markRadicals ?? 0) > 0)).toEqual([oxygen]);
    expect(dots[0]!.anchor).toEqual({ kind: "atom", objectId: molecule.id, atomId: oxygen.id });
  }, 30_000);

  it("pastes [CH3] with its dot", async () => {
    const document = await singlePaste("[CH3]");
    expect(pastedMolecule(document).atoms).toMatchObject([{ element: "C", markRadicals: 1 }]);
    expect(radicalDots(document)).toHaveLength(1);
  }, 30_000);

  it("pastes [H] as H with a radical dot", async () => {
    const { depiction } = await verified("[H]");
    // The worker states the lone H's unpaired electron explicitly, so verification reads the committed graph.
    expect(depiction.atoms).toMatchObject([{ element: "H", markRadicals: 1 }]);
    const document = await singlePaste("[H]");
    expect(radicalDots(document)).toHaveLength(1);
  }, 30_000);

  it("verifies the same graph single paste commits: plain and radical options build the same molecule", async () => {
    for (const smiles of [TEMPO, "[H]", "[CH3]", "CCO"]) {
      const { depiction } = await verified(smiles);
      const plain = await checkedSmilesPaste(createEmptyDocument(), point, depiction, smiles, inspect);
      const radical = insertSmilesMolecule(createEmptyDocument(), point, depiction, smiles, SMILES_PASTE_RADICAL_OPTIONS);
      expect(pastedMolecule(radical).atoms).toEqual(pastedMolecule(plain).atoms);
    }
  }, 60_000);

  it("pastes SF5 with its dot on sulfur, or warns about the dot's placement; never an identity mismatch", async () => {
    const document = await singlePaste(SF5);
    const molecule = pastedMolecule(document);
    expect(molecule.atoms.find(atom => atom.element === "S")?.markRadicals).toBe(1);
    expect(radicalDots(document)).toHaveLength(1);
    for (const warning of pastedRadicalWarnings(document)) expect(warning).toMatch(/radical/i);
  }, 30_000);

  it("refuses [Cu] by name: RDKit's molblock omits its radical, so it is never pasted closed-shell", async () => {
    const error = await refusal(verified("[Cu]"));
    expect(error.message).toBe('SMILES "[Cu]": atom 1 (Cu) carries 1 radical electron, but the drawing would carry 0; ' +
      "ChemDraft refuses rather than change the radical.");
    expect((error as { radicalRepresentationRefusal?: boolean }).radicalRepresentationRefusal).toBe(true);
    await expect(verified("[Ga+]")).rejects.toThrow('SMILES "[Ga+]": atom 1 (Ga) carries 2 radical electrons');
  }, 30_000);

  it("refuses [HH] rather than draw H2 as H•", async () => {
    await expect(verified("[HH]")).rejects.toThrow('SMILES "[HH]": atom 1 (H) carries 0 radical electrons, but the drawing would carry 1');
  }, 30_000);

  it("refuses more than two unpaired electrons on one atom", async () => {
    await expect(verified("[C]")).rejects.toThrow("Atom 1 carries 4 radical electrons");
  }, 30_000);

  it("leaves closed-shell paste unchanged", async () => {
    expect(await verified("CCO")).toEqual(await depict("CCO"));
  }, 30_000);
});

describe("radicals outside single SMILES paste refuse in plain words", () => {
  it("refuses a radical SMILES without the opt-in, naming the atom, never with the identity-mismatch text", async () => {
    const error = await refusal(depict(SF5));
    expect(error.message).toBe(`Radicals can be pasted only as a single SMILES, on its own; atom 2 (S) of "${SF5}" carries ` +
      "1 radical electron. ChemDraft refuses rather than draw it without its radical.");
    expect((error as { smilesChemistryRefusal?: boolean }).smilesChemistryRefusal).toBe(true);
    await expect(depict(TEMPO)).rejects.toThrow(`atom 11 (O) of "${TEMPO}" carries 1 radical electron`);
    await expect(depict("[Cu]")).rejects.toThrow('Radicals can be pasted only as a single SMILES, on its own; atom 1 (Cu)');
    await expect(depict("[H]")).rejects.toThrow("Radicals can be pasted only as a single SMILES");
  }, 30_000);

  it("refuses in the OpenChemLib fallback, which cannot verify radicals", async () => {
    for (const options of [{}, { radicals: "verified" as const }]) {
      const error = await refusal(depict("[CH3]", { ...options, rdkitLoadFailure: "test" }));
      expect(error.message).toMatch(/^The OpenChemLib fallback cannot verify radicals, and "\[CH3\]" contains one/);
      expect((error as { smilesChemistryRefusal?: boolean }).smilesChemistryRefusal).toBe(true);
    }
    // Closed-shell input still uses the fallback.
    expect((await depict("CCO", { rdkitLoadFailure: "test", radicals: "verified" })).depiction.atoms).toHaveLength(3);
  }, 30_000);

  it("refuses a radical SMILES in list paste, item by item, with the plain wording", async () => {
    const text = `CCO\nCCN\n${TEMPO}`;
    const result = await depictSmilesListForPaste(text, smilesListCandidates(text));
    expect(result?.entries.map(entry => entry.smiles)).toEqual(["CCO", "CCN"]);
    expect(result?.failures).toEqual([{ input: TEMPO, error: expect.stringMatching(
      /^Radicals can be pasted only as a single SMILES, on its own; atom 11 \(O\)/) as unknown as string }]);
  }, 60_000);

  it("keeps grid paste closed-shell: SMILES_PASTE_OPTIONS is unchanged and the grid never admits a radical depiction", async () => {
    expect(SMILES_PASTE_OPTIONS).toEqual({ openUnspecifiedDoubleBonds: true });
    const { depiction } = await verified("CCO");
    const grid = await checkedSmilesGridPaste(createEmptyDocument(), point, [{ smiles: "CCO", depiction }], inspect);
    expect(grid.failures).toEqual([]);
  }, 30_000);
});
