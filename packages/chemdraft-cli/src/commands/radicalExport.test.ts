import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { canonicalVisibleCdxml, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { createEmptyDocument, moleculeToMolfileV2000, nativeDrawingStyleFromObjectStyle, serializeDocument, type DocumentPage } from "@chemdraft/chem-core";
import { nativeBondOrderResolution, nativeRadicalDotNearDistancePx, radicalDotOverlapsAtomText } from "@chemdraft/layout-engine";
import { nativeSingleHeavyElementLabelValence, RADICAL_MARK_DEFAULT_PLACEMENT_CODE, radicalDotOverlapWarning, verifyRadicalMarks } from "@chemdraft/document-workflow-core";
import { metalHydrogenLossCases, preservedRadicalExportCases, radicalExportCases, readAtomStates } from "../../../document-workflow-core/test/radicalExportFixtures";
import { assertCanonicalIdentity, buildSmilesDocument, canonicalSmiles, compareRadicalAtomCounts, currentMoleculeIdentityMolfile, depictSmilesInWorker, renderSmilesToAssets, type BuiltSmilesDocument } from "../document";
import { installNodeEngines } from "../engine";
import { runDocumentCommand } from "./document";
import { runExportCommand } from "./export";
import { renderGrid, runGridCommand } from "./grid";
import { renderReactionScheme } from "./reaction";
import { runRenderCommand } from "./render";
import { runRenderDocumentCommand } from "./renderDocument";
import { runStereoCommand } from "./stereo";

// Each verified-radical case runs several real exports; match the sibling CLI suites' budget.
vi.setConfig({ testTimeout: 60_000 });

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

/** The refusal for input RDKit did not read whose raw text holds a "[" or a "|". */
function outageRefusal(smiles: string, failure: string, feature: string): string {
  return `SMILES "${smiles}": RDKit did not read it (${failure}), so ChemDraft cannot check ${feature} for radicals ` +
    "and refuses rather than draw it with the OpenChemLib fallback.";
}

function radicalDots(page: DocumentPage) {
  return page.objects.flatMap(object => object.type === "electron-mark" && object.markKind === "radical-dot" ? [object] : []);
}

/** Every radical dot whose frame holds an atom's centre (its own atom's included) carries the overlap warning naming its atom. */
function expectDotsOnAtomCentresWarned(built: Pick<BuiltSmilesDocument, "document" | "molecule" | "warnings">) {
  for (const dot of radicalDots(built.document.pages[0]!)) {
    const index = built.molecule.atoms.findIndex(atom => atom.id === dot.anchor.atomId);
    const onCentre = built.molecule.atoms.some(atom => atom.x > dot.x && atom.x < dot.x + dot.width && atom.y > dot.y && atom.y < dot.y + dot.height);
    if (onCentre) expect(built.warnings, dot.id).toContain(radicalDotOverlapWarning(built.molecule.atoms[index]!.element, index, 1));
  }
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
        error: format === "json" ? `Unable to build a document from SMILES "${smiles}": ${error}` : `Unable to export SMILES "${smiles}": ${error}`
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
  });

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
    await expect(depictSmilesInWorker(TEMPO, () => undefined, { ...options, radicals: "verified" })).rejects.toMatchObject({
      message: outageRefusal(TEMPO, "RDKit failed to load: test fallback", 'the bracket "[O]" at character 19')
    });
    await expect(depictSmilesInWorker("CCO", () => undefined, options)).resolves.toMatchObject({ engine: "ocl" });
  });

  it.each([TEMPO, "[H]", "[2H]", "[3H]", "C[C]C"])("refuses %s in the depiction worker unless the caller opts in to radicals", async smiles => {
    // The OpenChemLib fallback alone: refused before OpenChemLib reads the input.
    await expect(depictSmilesInWorker(smiles, () => undefined, { standardOnly: true, rdkitLoadFailure: "test fallback" }))
      .rejects.toThrow(new RegExp(`^SMILES "${smiles.replace(/[[\]()]/g, "\\$&")}": RDKit did not read it \\(RDKit failed to load: test fallback\\), ` +
        "so ChemDraft cannot check the bracket \"\\[[^\\]]+\\]\" at character \\d+ for radicals and refuses rather than draw it with the OpenChemLib fallback\\.$"));
    // The RDKit path refuses before any layout.
    await expect(depictSmilesInWorker(smiles, () => undefined, { standardOnly: true }))
      .rejects.toThrow(/^Atom 1 carries 1 radical electron(?: and isotope \d)?; this command does not accept radicals\.$|^Atom \d+ carries \d radical electrons?; this command does not accept radicals\.$/);
    await expect(depictSmilesInWorker(smiles, () => undefined, { standardOnly: true, radicals: "verified" }))
      .resolves.toMatchObject({ engine: "rdkit" });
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

  it.each([["[C]", 4], ["[CH]", 3]] as const)("names the SMILES when a grid refuses %s", async (smiles, electrons) => {
    const batch = join(directory, `grid-${electrons}.json`);
    const out = join(directory, `grid-${electrons}.svg`);
    await writeFile(batch, JSON.stringify([{ name: "ok", smiles: "CCO" }, { name: "refused", smiles }]));
    const io = collectIo();
    expect(await runGridCommand(["--batch", batch, "--out", out], io)).toBe(1);
    expect(io.lines).toHaveLength(1);
    expect(JSON.parse(io.lines[0]!)).toMatchObject({
      name: "grid", ok: false, smiles,
      error: `Unable to render SMILES "${smiles}": Atom 1 carries ${electrons} radical electrons; ChemDraft can draw at most two unpaired electrons on one atom.`
    });
    await expect(readFile(out)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([
    { name: "a lone hydrogen atom", smiles: "[H]", dots: [["H", 0, 1]] },
    { name: "a charged radical", smiles: "[NH3+]", dots: [["N", 1, 1]] },
    { name: "a two-site diradical", smiles: "[CH2]CC[CH2]", dots: [["C", 0, 1], ["C", 0, 1]] },
    { name: "a radical beside a stereocentre", smiles: "C[C@H](O)[CH2]", dots: [["C", 0, 1]] },
    { name: "a radical beside a stereo double bond", smiles: "C/C=C/[CH2]", dots: [["C", 0, 1]] }
  ])("draws and exports $name ($smiles) with its identity verified", async ({ smiles, dots }) => {
    const canonical = await canonicalSmiles(smiles, "input");
    const built = await buildSmilesDocument(smiles);
    const page = built.document.pages[0]!;
    expect(built.molecule.atoms.filter(atom => (atom.markRadicals ?? 0) > 0)
      .map(atom => [atom.element, atom.formalCharge, atom.markRadicals])).toEqual(dots);
    verifyRadicalMarks(built.molecule, page.objects);
    const marks = radicalDots(page);
    expect(marks).toHaveLength(dots.length);
    for (const [index, mark] of marks.entries()) for (const other of marks.slice(index + 1)) {
      expect(Math.abs(mark.x - other.x) >= 18 || Math.abs(mark.y - other.y) >= 18).toBe(true);
    }
    expect(await canonicalSmiles((await currentMoleculeIdentityMolfile(built.molecule)).contents, "drawn")).toBe(canonical);
    for (const format of ["sdf", "smi"]) {
      const out = join(directory, `behaviour-${dots.length}-${smiles.replaceAll(/[^a-z0-9]/gi, "")}.${format}`);
      const io = collectIo();
      expect(await runExportCommand(["--smiles", smiles, "--out", out], io), io.lines.join("\n")).toBe(0);
      const contents = await readFile(out, "utf8");
      const structure = format === "smi" ? contents.split(/\s/)[0]! : contents.split("> <")[0]!;
      expect(await canonicalSmiles(structure, "export")).toBe(canonical);
    }
  });

  it("refuses [PH4] by name instead of drawing a changed structure", async () => {
    for (const command of [runRenderCommand, runExportCommand, runDocumentCommand]) {
      const format = command === runRenderCommand ? "svg" : command === runExportCommand ? "sdf" : "json";
      const out = join(directory, `phosphoranyl-${format}.${format}`);
      const io = collectIo();
      expect(await command(["--smiles", "[PH4]", "--out", out], io)).toBe(1);
      const result = JSON.parse(io.lines[0]!) as { ok: boolean; error: string };
      expect(result.ok).toBe(false);
      // The refusal names the input and the structure it would have become.
      expect(result.error).toMatch(/^(?:Unable to build a document from SMILES "\[PH4\]": )?identity changed: \[PH4\] -> \[PH2\]$/);
      await expect(readFile(out)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("draws a carbene reactant's two electrons as two distinct dots in a document-style scheme", async () => {
    const rendered = await renderReactionScheme("C[C]C>>CC=C", { style: "document" });
    const page = rendered.document.pages[0]!;
    const carbene = page.objects.find(object => object.type === "molecule" && object.atoms.some(atom => atom.markRadicals === 2));
    expect(carbene?.type).toBe("molecule");
    const dots = radicalDots(page);
    expect(dots).toHaveLength(2);
    expect(new Set(dots.map(dot => dot.id)).size).toBe(2);
    for (const dot of dots) expect(dot.anchor).toMatchObject({ kind: "atom", objectId: carbene!.id });
    expect(Math.abs(dots[0]!.x - dots[1]!.x) >= 18 || Math.abs(dots[0]!.y - dots[1]!.y) >= 18).toBe(true);
    verifyRadicalMarks(carbene as Extract<typeof carbene, { type: "molecule" }>, page.objects);
    expect(rendered.svg.match(/data-mark-kind="radical-dot"/g)).toHaveLength(2);
  });

  it.each(["[H]", "C[C]C"])("refuses %s in the stereo command", async smiles => {
    const io = collectIo();
    expect(await runStereoCommand(["--smiles", smiles], io)).toBe(1);
    expect(io.lines).toHaveLength(1);
    expect(JSON.parse(io.lines[0]!)).toMatchObject({ ok: false, smiles, error: expect.stringMatching(/this command does not accept radicals\.$/) });
  });

  describe("when RDKit fails to load (OpenChemLib fallback)", () => {
    const failed = { standardOnly: true, rdkitLoadFailure: "forced loader failure" } as const;
    const loadFailure = "RDKit failed to load: forced loader failure";
    it.each([
      ["C |^1:0|", 'the CXSMILES "|" at character 3 ("|^1:0|", a radical field on atom 1)'],
      ["CC |^1:1|", 'the CXSMILES "|" at character 4 ("|^1:1|", a radical field on atom 2)'],
      // A truncated extension is refused all the same: the "|" alone decides.
      ["C |^1:0", 'the CXSMILES "|" at character 3 ("|^1:0", a radical field on atom 1)'],
      ["[N]", 'the bracket "[N]" at character 1'],
      ["[C-]", 'the bracket "[C-]" at character 1'],
      ["[B]", 'the bracket "[B]" at character 1'],
      ["[Cu]", 'the bracket "[Cu]" at character 1'],
      ["[Ga+]", 'the bracket "[Ga+]" at character 1'],
      ["[Na]", 'the bracket "[Na]" at character 1'],
      // Dative bonds: RDKit counts 3 radical electrons on N, 1 on Ga and 1 on C here.
      ["[N]->Cl", 'the bracket "[N]" at character 1'],
      ["N->[Ga+]", 'the bracket "[Ga+]" at character 4'],
      ["[CH3]->Cl", 'the bracket "[CH3]" at character 1'],
      // Malformed input around a metal: never drawn closed-shell by the fallback.
      ["[Cu]%(", 'the bracket "[Cu]" at character 1'],
      ["[Cu]@C", 'the bracket "[Cu]" at character 1'],
      ["[Cu]<C", 'the bracket "[Cu]" at character 1'],
      // A bracket after a ring-closure "%" is found all the same: the raw text is searched, not parsed.
      ["C%[Ga+]", 'the bracket "[Ga+]" at character 3'],
      ["C%(1)[Cu]", 'the bracket "[Cu]" at character 6'],
      // Closed-shell bracket atoms are refused too: without RDKit nothing can tell them from radicals.
      ["[NH3][Pt]([NH3])(Cl)Cl", 'the bracket "[NH3]" at character 1'],
      ["ClC[Cu]", 'the bracket "[Cu]" at character 4'],
      ["[NH4+]", 'the bracket "[NH4+]" at character 1'],
      ["CC=CC/C=C/C[C@H](F)Cl", 'the bracket "[C@H]" at character 12'],
      ["[Na+].[Cl-]", 'the bracket "[Na+]" at character 1']
    ])("refuses %s in both worker modes, naming what it cannot check, and never uses OpenChemLib", async (smiles, feature) => {
      const ocl = await import("@chemdraft/ocl-adapter");
      const fallback = vi.spyOn(ocl, "depictSmiles2D");
      try {
        for (const radicals of [undefined, "verified"] as const) {
          await expect(depictSmilesInWorker(smiles, () => undefined, { ...failed, ...(radicals ? { radicals } : {}) }))
            .rejects.toThrow(outageRefusal(smiles, loadFailure, feature));
        }
        expect(fallback).not.toHaveBeenCalled();
      } finally {
        fallback.mockRestore();
      }
    });

    it("refuses [HH] for the bracket it cannot check, without calling it a radical", async () => {
      await expect(depictSmilesInWorker("[HH]", () => undefined, failed))
        .rejects.toThrow(outageRefusal("[HH]", loadFailure, 'the bracket "[HH]" at character 1'));
    });

    it.each(["CCO", "CC=CC/C=C/CC(F)Cl", "c1ccccc1O", "OC(=O)CCl", "C1CC1Br"])(
      "still draws plain organic-subset %s with OpenChemLib", async smiles => {
        for (const radicals of [undefined, "verified"] as const) {
          await expect(depictSmilesInWorker(smiles, () => undefined, { ...failed, ...(radicals ? { radicals } : {}) }))
            .resolves.toMatchObject({ engine: "ocl", identityVerifiedByRdkit: false });
        }
      });

    it.each([
      ["C |^1:0", 'the CXSMILES "|" at character 3 ("|^1:0", a radical field on atom 1)'],
      ["[Cu]%(", 'the bracket "[Cu]" at character 1'],
      ["[Cu]@C", 'the bracket "[Cu]" at character 1'],
      ["[Cu]<C", 'the bracket "[Cu]" at character 1']
    ])("refuses %s, which loaded RDKit cannot parse, instead of drawing it with OpenChemLib", async (smiles, feature) => {
      const failure = "Unable to verify chemical identity: RDKit could not canonicalize the input.";
      await expect(buildSmilesDocument(smiles)).rejects.toThrow(outageRefusal(smiles, failure, feature));
      await expect(depictSmilesInWorker(smiles, () => undefined, { standardOnly: true }))
        .rejects.toThrow(outageRefusal(smiles, failure, feature));
    });

    it("refuses a radical RDKit counted when only its depiction failed", async () => {
      const depict = vi.spyOn(await import("@chemdraft/rdkit-adapter"), "generateSmiles2DMolfile")
        .mockRejectedValue(new Error("forced RDKit depiction failure"));
      try {
        await expect(depictSmilesInWorker("[Cu]", () => undefined, { standardOnly: true, radicals: "verified" })).rejects.toThrow(
          'SMILES "[Cu]" contains a radical on atom 1, which ChemDraft accepts only from a verified RDKit depiction, and RDKit failed: forced RDKit depiction failure');
        await expect(depictSmilesInWorker("[Cu+]", () => undefined, { standardOnly: true, radicals: "verified" }))
          .resolves.toMatchObject({ engine: "ocl" });
      } finally {
        depict.mockRestore();
      }
    });
  });

  describe("radicals RDKit's molblock omits (atoms with no default valence)", () => {
    it.each([
      { smiles: "[Cu]", element: "Cu", charge: 0, electrons: 1, overlap: false },
      { smiles: "[Ga+]", element: "Ga", charge: 1, electrons: 2, overlap: false },
      // The default spot beside Cu falls on the label's "2+": the dot stays there, with the overlap warning.
      { smiles: "[Cu+2]", element: "Cu", charge: 2, electrons: 1, overlap: true },
      { smiles: "[Na]", element: "Na", charge: 0, electrons: 1, overlap: false }
    ])("draws $smiles with $electrons dot(s) on the metal and keeps them in every export", async ({ smiles, element, charge, electrons, overlap }) => {
      const built = await buildSmilesDocument(smiles);
      const page = built.document.pages[0]!;
      expect(built.molecule.atoms.map(atom => [atom.element, atom.formalCharge, atom.markRadicals])).toEqual([[element, charge, electrons]]);
      verifyRadicalMarks(built.molecule, page.objects);
      expect(radicalDots(page)).toHaveLength(electrons);
      expect(built.warnings).toEqual(overlap ? [radicalDotOverlapWarning(element, 0, 1)] : []);
      expect(await readAtomStates(built.identityMolfile)).toMatchObject([{ radicals: electrons }]);
      const rendered = await renderSmilesToAssets(smiles);
      expect(rendered.svg.match(/data-mark-kind="radical-dot"/g)).toHaveLength(electrons);
      const out = join(directory, `metal-${smiles.replaceAll(/[^a-z0-9]/gi, "")}.sdf`);
      const io = collectIo();
      expect(await runExportCommand(["--smiles", smiles, "--out", out], io), io.lines.join("\n")).toBe(0);
      expect(await readAtomStates((await readFile(out, "utf8")).split("> <")[0]!)).toMatchObject([{ radicals: electrons }]);
    });

    it.each([
      { smiles: "[Fe]", atoms: [["Fe", 0]] },
      { smiles: "[Cu+]", atoms: [["Cu", 1]] },
      { smiles: "[Na+]", atoms: [["Na", 1]] },
      { smiles: "Cl[Cu]Cl", atoms: [["Cl", 0], ["Cu", 0], ["Cl", 0]] }
    ])("leaves closed-shell $smiles unchanged", async ({ smiles, atoms }) => {
      const built = await buildSmilesDocument(smiles);
      expect(built.molecule.atoms.map(atom => [atom.element, atom.formalCharge])).toEqual(atoms);
      expect(built.molecule.atoms.every(atom => atom.markRadicals === undefined)).toBe(true);
      expect(radicalDots(built.document.pages[0]!)).toEqual([]);
      expect(built.warnings).toEqual([]);
      expect(built.identityMolfile).not.toMatch(/^M {2}RAD/m);
      expect(await canonicalSmiles(built.identityMolfile, "drawn")).toBe(await canonicalSmiles(smiles, "input"));
    });

    it.each(["[Cu]", "[Ga+]"])("refuses %s in the stereo command", async smiles => {
      const io = collectIo();
      expect(await runStereoCommand(["--smiles", smiles], io)).toBe(1);
      expect(JSON.parse(io.lines[0]!)).toMatchObject({ ok: false, error: expect.stringMatching(/^Atom 1 carries \d radical electrons?; this command does not accept radicals\.$/) });
    });
  });

  it.each(["[HH]", "[2HH]", "[3HH]", "[H][H]"])("does not mistake closed-shell %s for a radical in the stereo command", async smiles => {
    const io = collectIo();
    expect(await runStereoCommand(["--smiles", smiles], io)).toBe(0);
    expect(JSON.parse(io.lines[0]!)).toMatchObject({ ok: true, smiles, stereoCenters: [], doubleBonds: [] });
    await expect(depictSmilesInWorker(smiles, () => undefined, { standardOnly: true })).resolves.toMatchObject({ engine: "rdkit" });
  });

  it("keeps clamped radical dots of a molecule wider than the page distinct and warns about each distant one", async () => {
    const smiles = "C".repeat(70) + "[CH]C[CH]C[CH]C[CH]C";
    const built = await buildSmilesDocument(smiles);
    const page = built.document.pages[0]!;
    const dots = radicalDots(page);
    expect(dots).toHaveLength(4);
    verifyRadicalMarks(built.molecule, page.objects);
    for (const [index, dot] of dots.entries()) {
      expect(dot.x).toBeGreaterThanOrEqual(0);
      expect(dot.x + dot.width).toBeLessThanOrEqual(page.width);
      for (const other of dots.slice(index + 1)) {
        expect(Math.abs(dot.x - other.x) >= 18 || Math.abs(dot.y - other.y) >= 18, `${dot.id} / ${other.id}`).toBe(true);
      }
    }
    const nearDistance = nativeRadicalDotNearDistancePx(built.molecule);
    for (const dot of dots) {
      const index = built.molecule.atoms.findIndex(atom => atom.id === dot.anchor.atomId);
      const atom = built.molecule.atoms[index]!;
      const distance = Math.hypot(dot.x + 9 - atom.x, dot.y + 9 - atom.y);
      const warned = built.warnings.some(warning => warning.startsWith(`Radical dot 1 of atom ${index + 1} (C) was moved to keep it on the page`));
      // Each of these atoms lies past the page's right edge, so its dot can only be drawn away from it, with a warning.
      expect(atom.x).toBeGreaterThan(page.width);
      expect(distance).toBeGreaterThan(nearDistance);
      expect(warned, `warning for atom ${index + 1}`).toBe(true);
    }
    expect(built.molecule.compatibility?.warnings.filter(warning => warning.code === RADICAL_MARK_DEFAULT_PLACEMENT_CODE)
      .map(warning => warning.message)).toEqual(built.warnings);
  });

  it("warns when the page clamp moves a dot even a short way, and warns if it then covers text", async () => {
    // The radical carbon lies just past the page's right edge; the clamp once put its dot beside atom 34, unwarned.
    const built = await buildSmilesDocument("C".repeat(34) + "[CH2]");
    const page = built.document.pages[0]!;
    const [dot, ...rest] = radicalDots(page);
    expect(rest).toHaveLength(0);
    const own = built.molecule.atoms[34]!;
    expect(dot!.anchor).toMatchObject({ kind: "atom", atomId: own.id });
    expect(own.x).toBeGreaterThan(page.width);
    const centre = { x: dot!.x + 9, y: dot!.y + 9 };
    const distance = Math.hypot(centre.x - own.x, centre.y - own.y);
    expect(distance).toBeLessThan(nativeRadicalDotNearDistancePx(built.molecule));
    expect(built.warnings).toContain(`Radical dot 1 of atom 35 (C) was moved to keep it on the page (the atom is at or near the page edge), ` +
      `so it sits ${Math.round(distance)} px from the atom; the radical is kept and the dot stays anchored to that atom.`);
    expectDotsOnAtomCentresWarned(built);
  });

  it.each([
    ["SF5", "F[S](F)(F)(F)F"],
    ["P(OH)4", "O[P](O)(O)O"],
    ["(CF3)3C", "FC(F)(F)[C](C(F)(F)F)C(F)(F)F"]
  ])("keeps the %s radical dot off every atom centre, or warns naming the atom", async (_name, smiles) => {
    const built = await buildSmilesDocument(smiles);
    const page = built.document.pages[0]!;
    const dots = radicalDots(page);
    expect(dots).toHaveLength(1);
    verifyRadicalMarks(built.molecule, page.objects);
    const atomIndex = built.molecule.atoms.findIndex(atom => atom.id === dots[0]!.anchor.atomId);
    const atom = built.molecule.atoms[atomIndex]!;
    // The dot sits at its default spot beside its own atom, never moved across the page.
    expect(Math.hypot(dots[0]!.x + 9 - atom.x, dots[0]!.y + 9 - atom.y)).toBeLessThan(nativeRadicalDotNearDistancePx(built.molecule));
    expectDotsOnAtomCentresWarned(built);
    // The warning is given exactly when the dot overlaps an atom point or label on the page.
    const overlapping = radicalDotOverlapsAtomText(dots[0]!, [built.molecule]);
    expect(built.warnings.includes(radicalDotOverlapWarning(atom.element, atomIndex, 1))).toBe(overlapping);
  });

  it("places reaction component dots once, by the scheme, and reports only that placement", async () => {
    const wide = "C".repeat(70) + "[CH]C[CH]C[CH]C[CH]C";
    // Standalone, on a page, this component's dots are clamped and warned about (above).
    const deferred = await buildSmilesDocument(wide, { deferRadicalDots: true });
    expect(radicalDots(deferred.document.pages[0]!)).toEqual([]);
    expect(deferred.warnings).toEqual([]);
    const placementWarnings = (molecule: { compatibility?: { warnings: { code: string }[] } }) =>
      (molecule.compatibility?.warnings ?? []).filter(warning => warning.code === RADICAL_MARK_DEFAULT_PLACEMENT_CODE);
    expect(placementWarnings(deferred.molecule)).toEqual([]);
    const rendered = await renderReactionScheme(`${wide}>>CC`);
    const page = rendered.document.pages[0]!;
    const molecule = page.objects.find(object => object.type === "molecule" && object.atoms.some(atom => atom.markRadicals === 1));
    expect(molecule?.type).toBe("molecule");
    const scheme = molecule as Extract<typeof molecule, { type: "molecule" }>;
    verifyRadicalMarks(scheme, page.objects);
    const dots = radicalDots(page);
    expect(dots).toHaveLength(4);
    // The scheme's page is sized to its content, so each dot sits beside its own atom and nothing warns.
    for (const dot of dots) {
      const atom = scheme.atoms.find(candidate => candidate.id === dot.anchor.atomId)!;
      expect(Math.hypot(dot.x + 9 - atom.x, dot.y + 9 - atom.y)).toBeLessThan(nativeRadicalDotNearDistancePx(scheme));
    }
    expect(rendered.warnings.filter(warning => /radical dot/i.test(warning))).toEqual([]);
    expect(placementWarnings(scheme)).toEqual([]);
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

describe("radicals are compared atom by atom or refused", () => {
  const carbon = (radicals: number) => ({ atomicNumber: 6, radicals });
  const hydrogen = { atomicNumber: 1, radicals: 0 };

  // The reviewers' C[CH2]CC is closed-shell butane to RDKit; C[CH]CC (sec-butyl) carries the radical on atom 2.
  it("refuses C[CH]CC when the drawing's atoms cannot be matched to the input's, even with the radical count unchanged", () => {
    // The drawing carries one more atom, and its radical has moved from atom 2 to atom 3: an element multiset would agree.
    const input = [carbon(0), carbon(1), carbon(0), carbon(0)];
    const output = [carbon(0), carbon(0), carbon(1), carbon(0), hydrogen];
    expect(() => compareRadicalAtomCounts("C[CH]CC", input, output)).toThrow(
      'SMILES "C[CH]CC": atom 2 (C) carries 1 radical electron, but the drawing\'s atoms (5) cannot be matched one to one ' +
      "with the input's (4), so ChemDraft cannot verify that each radical stays on its atom and refuses.");
  });

  it("refuses C[CH]CC when the radical moves to another carbon in the same atom order", () => {
    expect(() => compareRadicalAtomCounts("C[CH]CC", [carbon(0), carbon(1), carbon(0), carbon(0)], [carbon(0), carbon(0), carbon(1), carbon(0)]))
      .toThrow('SMILES "C[CH]CC": atom 2 (C) carries 1 radical electron, but the drawing would carry 0; ChemDraft refuses rather than change the radical.');
  });

  it("accepts closed-shell input in another atom order only when the drawing carries no radical either", () => {
    expect(() => compareRadicalAtomCounts("CCCC", [carbon(0), carbon(0), carbon(0), carbon(0)], [carbon(0), carbon(0), carbon(0), carbon(0), hydrogen]))
      .not.toThrow();
    expect(() => compareRadicalAtomCounts("CCCC", [carbon(0), carbon(0), carbon(0), carbon(0)], [carbon(0), carbon(1), carbon(0), carbon(0), hydrogen]))
      .toThrow('SMILES "CCCC" carries no radical, but the drawing would carry 1 radical electron on its atom 2 (C); ChemDraft refuses rather than add a radical.');
  });

  it("draws C[CH]CC with its dot on atom 2, and C[CH2]CC with none", async () => {
    expect((await buildSmilesDocument("C[CH2]CC")).molecule.atoms.map(atom => atom.markRadicals ?? 0)).toEqual([0, 0, 0, 0]);
    const built = await buildSmilesDocument("C[CH]CC");
    expect(built.molecule.atoms.map(atom => atom.markRadicals ?? 0)).toEqual([0, 1, 0, 0]);
    expect(radicalDots(built.document.pages[0]!).map(dot => dot.anchor.atomId)).toEqual([built.molecule.atoms[1]!.id]);
  });

  it("sends radical input that matches an authored template down the main path, which draws its dot", async () => {
    const core = await import("@chemdraft/document-workflow-core");
    const template = core.resolveStructureTemplateName("beta-cyclodextrin")!;
    const lookup = vi.spyOn(core, "structureTemplateForSmiles").mockResolvedValue(template);
    try {
      const built = await buildSmilesDocument("C[CH]CC");
      expect(lookup).toHaveBeenCalled();
      expect(built.layout).toBeUndefined();
      expect(radicalDots(built.document.pages[0]!)).toHaveLength(1);
      verifyRadicalMarks(built.molecule, built.document.pages[0]!.objects);
    } finally {
      lookup.mockRestore();
    }
  });
});

describe("H2", () => {
  it.each(["[HH]", "[2HH]"])("refuses %s, written as one hydrogen atom, saying why", async smiles => {
    await expect(buildSmilesDocument(smiles)).rejects.toThrow(
      `SMILES "${smiles}": atom 1 is a hydrogen atom carrying 1 hydrogen of its own (H2 written as one atom). ` +
      "ChemDraft keeps no hydrogen count on a hydrogen atom and draws a lone hydrogen atom as a radical, so it refuses " +
      "rather than draw H•; write each hydrogen as its own atom, as in [H][H], to draw H2.");
  });

  it("draws H2 written as two atoms, closed-shell and identity-verified", async () => {
    const built = await buildSmilesDocument("[H][H]");
    expect(built.molecule.atoms.map(atom => [atom.element, atom.markRadicals ?? 0])).toEqual([["H", 0], ["H", 0]]);
    expect(radicalDots(built.document.pages[0]!)).toEqual([]);
    expect(built.identityVerifiedByRdkit).toBe(true);
    const rendered = await renderSmilesToAssets("[H][H]");
    expect(rendered.svg).not.toContain('data-mark-kind="radical-dot"');
  });
});
