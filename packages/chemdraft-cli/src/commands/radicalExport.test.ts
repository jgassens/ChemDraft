import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { canonicalVisibleCdxml, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { createEmptyDocument, moleculeToMolfileV2000, nativeDrawingStyleFromObjectStyle, serializeDocument, type DocumentPage } from "@chemdraft/chem-core";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import { nativeSingleHeavyElementLabelValence, verifyRadicalMarks } from "@chemdraft/document-workflow-core";
import { metalHydrogenLossCases, preservedRadicalExportCases, radicalExportCases, readAtomStates } from "../../../document-workflow-core/test/radicalExportFixtures";
import { assertCanonicalIdentity, buildSmilesDocument, canonicalSmiles, currentMoleculeIdentityMolfile, depictSmilesInWorker, renderSmilesToAssets, type BuiltSmilesDocument } from "../document";
import { installNodeEngines } from "../engine";
import { runDocumentCommand } from "./document";
import { runExportCommand } from "./export";
import { renderGrid } from "./grid";
import { runRenderDocumentCommand } from "./renderDocument";
import { runStereoCommand } from "./stereo";

vi.mock("../document", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../document")>();
  return { ...actual, buildSmilesDocument: vi.fn(actual.buildSmilesDocument) };
});

let directory: string;
beforeAll(async () => {
  installNodeEngines();
  directory = await mkdtemp(join(tmpdir(), "chemdraft-radical-export-"));
});
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

function collectIo() {
  const lines: string[] = [];
  return { lines, stdout: (line: string) => lines.push(line), stderr: () => {} };
}

const TEMPO = "CC1(C)CCCC(C)(C)N1[O]";
const radicalSmiles = [
  { name: "tempo", smiles: TEMPO, electrons: 1, atomIndex: 10 },
  { name: "benzyl", smiles: "[CH2]c1ccccc1", electrons: 1, atomIndex: 0 },
  { name: "carbene", smiles: "C[C]C", electrons: 2, atomIndex: 1 },
  { name: "methyl", smiles: "[CH3]", electrons: 1, atomIndex: 0 },
  { name: "carbon-13-methyl", smiles: "[13CH3]", electrons: 1, atomIndex: 0 },
  { name: "deuterium", smiles: "[2H]", electrons: 1, atomIndex: 0 },
  { name: "tritium", smiles: "[3H]", electrons: 1, atomIndex: 0 }
];

function radicalDots(page: DocumentPage) {
  return page.objects.flatMap(object => object.type === "electron-mark" && object.markKind === "radical-dot" ? [object] : []);
}

describe("CLI refuses radical loss before making a canonical source", () => {
  it.each([...radicalExportCases, ...metalHydrogenLossCases.map((entry) => ({ ...entry, loss: true })), ...preservedRadicalExportCases.map((entry) => ({ ...entry, loss: false }))])("native document job: $name", async ({ molecule, name, states, loss }) => {
    const document = createEmptyDocument();
    document.pages[0]!.objects = [molecule];
    const file = join(directory, `${name.replaceAll(/[^a-z0-9]/gi, "-")}.json`);
    await writeFile(file, serializeDocument(document));
    const out = file.replace(/\.json$/, ".svg");
    const io = collectIo();
    const status = await runRenderDocumentCommand(["--document", file, "--out", out], io);
    const result = JSON.parse(io.lines[0]!) as { ok: boolean; error?: string; warnings: string[]; molecules: { canonicalSmiles: string }[] };
    if (!loss && molecule.atoms.every((atom) => (atom.markRadicals ?? 0) <= 2)) {
      expect(status).toBe(0);
      expect(result.ok).toBe(true);
      expect(result.warnings).toEqual([]);
      expect(await readAtomStates(result.molecules[0]!.canonicalSmiles, true)).toEqual(states);
    } else {
      expect(status).toBe(1);
      expect(result).toMatchObject({ ok: false, error: expect.stringContaining(`Atom ${molecule.atoms[0]!.id}`) });
      expect(result.error).toMatch(/(?:radical electrons?|total hydrogens?)/);
      if (loss) expect(result.error).toContain("SMILES reparses with");
      await expect(readFile(out)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  // Inject the native graph at the shared builder boundary: a SMILES input cannot encode the
  // impossible probe rows (literal C/1, Zn/1, D/2 or CH3/2). Real RDKit still makes and reparses
  // the canonical source. This proves equal canonicals alone would accept an already lossy source.
  it.each([...radicalExportCases, ...metalHydrogenLossCases.map((entry) => ({ ...entry, loss: true })), ...preservedRadicalExportCases.map((entry) => ({ ...entry, loss: false }))])("SMI/SDF job with a canonical source made from its own molfile: $name", async ({ molecule, name, states, loss }) => {
    const document = createEmptyDocument();
    document.pages[0]!.objects = [molecule];
    const identityMolfile = moleculeToMolfileV2000(molecule, {
      spellLabel: nativeSingleHeavyElementLabelValence,
      kekuleBondOrders: nativeBondOrderResolution(molecule.atoms, molecule.bonds).kekuleOrders
    }).contents;
    const isotope = molecule.atoms[0]!.element;
    const sourceCanonicalSmiles = await canonicalSmiles(
      isotope === "D" ? "[2H]" : isotope === "T" ? "[3H]" : identityMolfile, "already converted source");
    if (isotope !== "D" && isotope !== "T") {
      await expect(assertCanonicalIdentity(sourceCanonicalSmiles, identityMolfile)).resolves.toBeUndefined();
    }
    const built: BuiltSmilesDocument = {
      name: "probe", smiles: sourceCanonicalSmiles, document, molecule,
      engine: "rdkit", stereoCenters: 0, unspecifiedStereoCenters: 0, unspecifiedDoubleBonds: 0,
      dativeBonds: 0, sourceCanonicalSmiles, identityVerifiedByRdkit: true, identityMolfile, warnings: []
    };
    for (const format of ["smi", "sdf"]) {
      vi.mocked(buildSmilesDocument).mockResolvedValueOnce(built);
      const out = join(directory, `${name.replaceAll(/[^a-z0-9]/gi, "-")}.${format}`);
      const io = collectIo();
      const status = await runExportCommand(["--smiles", sourceCanonicalSmiles, "--out", out], io);
      const result = JSON.parse(io.lines[0]!) as { ok: boolean; error?: string; warnings: string[] };
      if (!loss && molecule.atoms.every((atom) => (atom.markRadicals ?? 0) <= 2)) {
        expect(status).toBe(0);
        expect(result.warnings).toEqual([]);
        const contents = await readFile(out, "utf8");
        expect(await readAtomStates(format === "sdf" ? contents.split("> <SMILES>")[0]! : contents.split("\t")[0]!, true)).toEqual(states);
      } else {
        expect(status).toBe(1);
        expect(result).toMatchObject({ ok: false, error: expect.stringContaining(`Atom ${molecule.atoms[0]!.id}`) });
        expect(result.error).toMatch(/(?:radical electrons?|total hydrogens?)/);
        if (loss) expect(result.error).toContain("SMILES reparses with");
        await expect(readFile(out)).rejects.toMatchObject({ code: "ENOENT" });
      }
    }
  });

  it.each([["[C]", 4], ["[CH]", 3]] as const)("refuses %s by atom before writing any file", async (smiles, electrons) => {
    const error = `Atom 1 carries ${electrons} radical electrons; ChemDraft can draw at most two unpaired electrons on one atom.`;
    for (const format of ["json", "sdf", "mol"]) {
      const command = format === "json" ? runDocumentCommand : runExportCommand;
      const out = join(directory, `input.${format}`);
      const io = collectIo();
      expect(await command(["--smiles", smiles, "--out", out], io)).toBe(1);
      expect(io.lines).toHaveLength(1);
      expect(JSON.parse(io.lines[0]!)).toMatchObject({
        ok: false,
        error: format === "json" ? error : `Unable to export SMILES "${smiles}": ${error}`
      });
      await expect(readFile(out)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });
});

describe("CLI verified radical SMILES", () => {
  it.each(radicalSmiles)("keeps $smiles in the document and all chemical exports", async ({ name, smiles, electrons, atomIndex }) => {
    const canonical = await canonicalSmiles(smiles, "input");
    expect(canonical).toBe(smiles);
    const states = await readAtomStates(smiles, true);
    const verify = async (structure: string, source: string) => {
      expect(await canonicalSmiles(structure, source)).toBe(canonical);
      expect(await readAtomStates(structure, true)).toEqual(states);
    };
    const verifyPage = async (page: DocumentPage, source: string, objectId: string, atomId: string) => {
      const molecule = page.objects.find(object => object.type === "molecule")!;
      expect(molecule.atoms.reduce((total, atom) => total + (atom.markRadicals ?? 0), 0)).toBe(electrons);
      verifyRadicalMarks(molecule, page.objects);
      await verify((await currentMoleculeIdentityMolfile(molecule)).contents, source);
      expect(radicalDots(page)).toMatchObject(Array.from({ length: electrons }, (_, index) => ({
        id: `${objectId}_${atomId}_radical_${index + 1}`,
        anchor: { kind: "atom", objectId, atomId },
        atomAssociation: "explicit"
      })));
    };

    for (const format of ["json", "mol", "sdf", "smi", "cdxml"]) {
      const command = format === "json" ? runDocumentCommand : runExportCommand;
      const out = join(directory, `${name}.${format}`);
      const io = collectIo();
      expect(await command(["--smiles", smiles, "--out", out], io), io.lines.join("\n")).toBe(0);
      expect(io.lines).toHaveLength(1);
      expect(JSON.parse(io.lines[0]!)).toMatchObject({ ok: true });
      const contents = await readFile(out, "utf8");
      if (format === "json" || format === "cdxml") {
        const page = openChemDraftPayload(contents).document!.pages[0]!;
        await verifyPage(page, format, "mol_clipboard_001", `a${atomIndex}`);
        if (format === "cdxml") {
          const visible = openChemDraftPayload(canonicalVisibleCdxml(contents));
          expect(visible.source).toBe("external-cdxml");
          const visibleAtomId = `atom_${String(atomIndex + 1).padStart(3, "0")}`;
          await verifyPage(visible.document!.pages[0]!, visible.source, "cdxml_molecule_1_1", visibleAtomId);
        }
      } else {
        const structure = format === "smi" ? contents.split(/\s/)[0]! : contents.split("> <")[0]!;
        await verify(structure, "export");
      }
    }
  }, 30_000);

  it.each(radicalSmiles)("renders one SVG radical dot per electron for $smiles", async ({ smiles, electrons }) => {
    const rendered = await renderSmilesToAssets(smiles);
    expect(rendered.svg.match(/data-mark-kind="radical-dot"/g)).toHaveLength(electrons);
  });

  it.each([{ style: "document" as const }, { bondLength: 40 }])("places an 18 px TEMPO dot after sizing with %j", async options => {
    const { document, molecule } = await buildSmilesDocument(TEMPO, options);
    const dots = radicalDots(document.pages[0]!);
    expect(dots).toHaveLength(1);
    const dot = dots[0]!;
    const atom = molecule.atoms.find(atom => atom.id === dot.anchor.atomId)!;
    expect(dot).toMatchObject({ width: 18, height: 18 });
    expect(Math.hypot(dot.x + 9 - atom.x, dot.y + 9 - atom.y))
      .toBeLessThan(1.5 * nativeDrawingStyleFromObjectStyle(molecule.style).bondLengthPx);
  });

  it("requires RDKit to verify a radical but still allows the closed-shell fallback", async () => {
    const options = { standardOnly: true, rdkitLoadFailure: "test fallback" };
    await expect(depictSmilesInWorker(TEMPO, () => undefined, options)).rejects.toMatchObject({
      message: `Unable to render SMILES "${TEMPO}": it contains a radical, which ChemDraft draws only from a verified RDKit depiction, and RDKit failed: RDKit failed to load: test fallback`
    });
    await expect(depictSmilesInWorker("CCO", () => undefined, options)).resolves.toMatchObject({ engine: "ocl" });
  });

  it("keeps each repeated grid entry's dot anchored to its own molecule", async () => {
    const result = await renderGrid([{ name: "a", smiles: TEMPO }, { name: "b", smiles: TEMPO }],
      { columns: 2, labels: "letters", width: 600, gutter: 32, padding: 24, background: "white" }, collectIo());
    const dots = radicalDots(result.document.pages[0]!);
    expect(dots).toMatchObject(["mol_grid_001", "mol_grid_002"].map(objectId => ({
      id: `${objectId}_a10_radical_1`, anchor: { kind: "atom", objectId, atomId: "a10" }
    })));
    expect(result.svg.match(/data-mark-kind="radical-dot"/g)).toHaveLength(2);
  });

  it("still refuses TEMPO in the stereo command", async () => {
    const io = collectIo();
    expect(await runStereoCommand(["--smiles", TEMPO], io)).toBe(1);
    expect(io.lines).toHaveLength(1);
    expect(JSON.parse(io.lines[0]!)).toMatchObject({
      ok: false, error: "Atom 11 carries 1 radical electron; this command does not accept radicals."
    });
  });
});
