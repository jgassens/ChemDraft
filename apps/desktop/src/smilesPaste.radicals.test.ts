import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEmptyDocument, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import { smilesListCandidates } from "@chemdraft/clipboard-adapter";
import { inspectHydrogenNormalizedIdentity, radicalDotOverlapWarnings, type InspectChemicalIdentity } from "@chemdraft/document-workflow-core";
import { transformPointForObject } from "@chemdraft/layout-engine";
import { ensureRdkit, generateSmiles2DMolfile, resetRdkitForTesting } from "../../../packages/rdkit-adapter/src/conformer";
import { installRealRdkitModuleLoader } from "../../../packages/rdkit-adapter/src/testing";
import { depictInWorker, type DepictInWorkerOptions, type PasteDepiction } from "./depiction2d/depict";
import { insertSmilesMolecule, SMILES_PASTE_OPTIONS, SMILES_PASTE_RADICAL_OPTIONS } from "./documentWorkflow";
import { checkedSmilesGridPaste, checkedSmilesPaste, pastedRadicalWarnings, verifySmilesPaste } from "./smilesPasteIdentity";
import { depictSmilesListForPaste } from "./smilesListPaste";

const point = { x: 200, y: 200 };
const TEMPO = "CC1(C)CCCC(C)(C)N1[O]";
const SF5 = "F[S](F)(F)(F)F";
/** d- and f-block metal atoms and ions: never radicals for drawing purposes (owner ruling, 2026-12-11). */
const METALS = ["[Cu]", "[Cu+2]", "[Fe+3]", "[Co+2]", "[Mn+2]", "[Cr+3]", "[Gd+3]",
  "[Cu+2].[O-]S(=O)(=O)[O-]", "[Fe+3].[Cl-].[Cl-].[Cl-]"];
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

  it.each(METALS)("pastes the d/f-block metal %s exactly as without radicals: no dot, no refusal, no warning", async smiles => {
    const { depiction, warnings } = await verified(smiles);
    expect(depiction).toEqual((await depict(smiles)).depiction);
    expect(warnings).toBeUndefined();
    expect(depiction.atoms.every(atom => atom.markRadicals === undefined)).toBe(true);
    const document = await singlePaste(smiles);
    expect(radicalDots(document)).toEqual([]);
    expect(pastedRadicalWarnings(document)).toEqual([]);
    expect(pastedMolecule(document).atoms.every(atom => atom.markRadicals === undefined)).toBe(true);
  }, 30_000);

  it.each([
    ["[Cl]", [["Cl", 1]]], ["[Br]", [["Br", 1]]], ["[O]", [["O", 2]]], ["[Cl].[CH3]", [["Cl", 1], ["C", 1]]],
    ["[Na]", [["Na", 1]]], ["[Ga+]", [["Ga", 2]]]
  ] as const)("pastes the main-group bare-atom radical %s with its dots, read from RDKit's atoms, not the molblock", async (smiles, radicals) => {
    const document = await singlePaste(smiles);
    const molecule = pastedMolecule(document);
    expect(molecule.atoms.map(atom => [atom.element, atom.markRadicals])).toEqual(radicals);
    expect(radicalDots(document)).toHaveLength(radicals.reduce((sum, [, count]) => sum + count, 0));
  }, 30_000);

  it("numbers atoms as they appear in the quoted SMILES when explicit [H] atoms are folded away", async () => {
    // [H][C] folds to [CH] before layout; the refusal still names the carbon as atom 2 of the text pasted.
    await expect(verified("[H][C]")).rejects.toThrow('SMILES "[H][C]": Atom 2 carries 3 radical electrons');
    await expect(depict("[H]OC[CH2]")).rejects.toThrow('atom 4 (C) of "[H]OC[CH2]" carries 1 radical electron');
  }, 30_000);

  it("places TEMPO's dot beside its oxygen at the mark distance, nearer it than any other atom, with no overlap warning", async () => {
    const document = await singlePaste(TEMPO);
    const molecule = pastedMolecule(document);
    const [dot] = radicalDots(document);
    const centre = { x: dot!.x + dot!.width / 2, y: dot!.y + dot!.height / 2 };
    const at = (atom: typeof molecule.atoms[number]) => { const point = transformPointForObject(molecule, atom);
      return Math.hypot(point.x - centre.x, point.y - centre.y); };
    const oxygen = molecule.atoms.find(atom => atom.element === "O")!;
    const bondLength = Number(molecule.style.bondLengthPx);
    // Just outside the O label (about 13 px), never out at the next bond position (a full bond length).
    expect(at(oxygen)).toBeGreaterThan(10);
    expect(at(oxygen)).toBeLessThan(16);
    expect(at(oxygen)).toBeLessThan(bondLength * 0.75);
    for (const other of molecule.atoms.filter(atom => atom !== oxygen)) expect(at(other)).toBeGreaterThan(at(oxygen) * 1.5);
    expect(pastedRadicalWarnings(document)).toEqual([]);
    expect(radicalDotOverlapWarnings(document.pages[0]!.objects, molecule)).toEqual([]);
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
    await expect(depict("[Cl]")).rejects.toThrow('Radicals can be pasted only as a single SMILES, on its own; atom 1 (Cl)');
    await expect(depict("[H]")).rejects.toThrow("Radicals can be pasted only as a single SMILES");
  }, 30_000);

  describe("with RDKit unavailable (the OpenChemLib fallback)", () => {
    const unavailable = { rdkitLoadFailure: "forced unavailable" } as const;
    it.each([[TEMPO, 'atom 11 (O), the bracket "[O]" at character 19'], ["[CH3]", 'atom 1 (C), the bracket "[CH3]" at character 1'],
      ["[Cl]", 'atom 1 (Cl), the bracket "[Cl]" at character 1']])(
      "refuses the main-group radical %s by name, with or without the opt-in, never dropping it", async (smiles, feature) => {
        for (const options of [{}, { radicals: "verified" as const }]) {
          const error = await refusal(depict(smiles, { ...options, ...unavailable }));
          expect(error.message).toBe(`SMILES "${smiles}": the full chemistry engine couldn't read this text, so bracketed atoms such as ` +
            `${feature} can't be checked for unpaired electrons; ChemDraft refuses rather than risk drawing them wrong. Try pasting again, or draw the structure.`);
          expect(error).toMatchObject({ smilesChemistryRefusal: true, radicalRepresentationRefusal: true });
        }
      }, 30_000);

    it("refuses closed-shell [NH4+] in plain words when the engine is unavailable", async () => {
      const error = await refusal(depict("[NH4+]", unavailable));
      expect(error.message).toBe('SMILES "[NH4+]": the full chemistry engine couldn\'t read this text, so bracketed atoms such as ' +
        'atom 1 (N), the bracket "[NH4+]" at character 1 can\'t be checked for unpaired electrons; ChemDraft refuses rather than risk drawing them wrong. Try pasting again, or draw the structure.');
    }, 30_000);

    it("pastes [Cu+2] closed-shell, as the ruling says, and still pastes closed-shell organic text", async () => {
      for (const options of [{}, { radicals: "verified" as const }]) {
        const copper = await depict("[Cu+2]", { ...options, ...unavailable });
        expect(copper.depiction.atoms).toMatchObject([{ element: "Cu", charge: 2 }]);
        expect(copper.depiction.atoms[0]!.markRadicals).toBeUndefined();
        expect(copper.warnings).toEqual(["RDKit failed to load: forced unavailable; used OpenChemLib fallback."]);
        expect((await depict("CCO", { ...options, ...unavailable })).depiction.atoms).toHaveLength(3);
      }
    }, 30_000);
  });

  it("refuses a radical SMILES in list paste, item by item, with the plain wording", async () => {
    const text = `CCO\nCCN\n${TEMPO}`;
    const result = await depictSmilesListForPaste(text, smilesListCandidates(text));
    expect(result?.entries.map(entry => entry.smiles)).toEqual(["CCO", "CCN"]);
    expect(result?.failures).toEqual([{ input: TEMPO, error: expect.stringMatching(
      /^Radicals can be pasted only as a single SMILES, on its own; atom 11 \(O\)/) as unknown as string }]);
  }, 60_000);

  it("counts a refused radical line as SMILES, so the list is detected and only that line is refused", async () => {
    const text = "CCO\n[CH3]";
    const result = await depictSmilesListForPaste(text, smilesListCandidates(text));
    expect(result?.entries.map(entry => entry.smiles)).toEqual(["CCO"]);
    expect(result?.failures).toEqual([{ input: "[CH3]", error: 'Radicals can be pasted only as a single SMILES, on its own; atom 1 (C) of ' +
      '"[CH3]" carries 1 radical electron. ChemDraft refuses rather than draw it without its radical.' }]);
    expect(result?.skipped).toBe(0);
  }, 60_000);

  it("pastes d/f-block metal lines in a list as before, with no dot and no refusal", async () => {
    const text = METALS.join("\n");
    const result = await depictSmilesListForPaste(text, smilesListCandidates(text));
    expect(result?.failures).toEqual([]);
    expect(result?.entries.map(entry => entry.smiles)).toEqual(METALS);
    expect(result?.entries.every(entry => entry.depiction.atoms.every(atom => atom.markRadicals === undefined))).toBe(true);
  }, 60_000);

  it("keeps grid paste closed-shell: SMILES_PASTE_OPTIONS is unchanged and the grid never admits a radical depiction", async () => {
    expect(SMILES_PASTE_OPTIONS).toEqual({ openUnspecifiedDoubleBonds: true });
    const { depiction } = await verified("CCO");
    const grid = await checkedSmilesGridPaste(createEmptyDocument(), point, [{ smiles: "CCO", depiction }], inspect);
    expect(grid.failures).toEqual([]);
  }, 30_000);
});
