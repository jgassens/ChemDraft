// Owner ruling (2026-12-11): a d- or f-block metal is never a radical for drawing purposes, and the
// rule is depiction only. The drawing, document, CDXML, PDF and rendered pictures show no dot on such
// a metal; MOL, SDF and SMILES export write what release 1.2.5 writes, the metal's `M  RAD` included.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import { serializeDocument, type DocumentPage, type MoleculeObject } from "@chemdraft/chem-core";
import { buildSmilesDocument, currentMoleculeIdentityMolfile, DEPICTION_ATOM_STATES } from "../document";
import { installNodeEngines } from "../engine";
import { runDocumentCommand } from "./document";
import { runExportCommand } from "./export";
import { runRenderCommand } from "./render";
import { runRenderDocumentCommand } from "./renderDocument";

vi.setConfig({ testTimeout: 60_000 });

vi.mock("../document", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../document")>();
  return { ...actual, buildSmilesDocument: vi.fn(actual.buildSmilesDocument) };
});

let directory: string;
beforeAll(async () => {
  installNodeEngines();
  directory = await mkdtemp(join(tmpdir(), "chemdraft-metal-radical-export-"));
});
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

function collectIo() {
  const lines: string[] = [];
  return { lines, stdout: (line: string) => lines.push(line), stderr: () => {} };
}

function radicalDots(page: DocumentPage) {
  return page.objects.flatMap(object => object.type === "electron-mark" && object.markKind === "radical-dot" ? [object] : []);
}

const TEMPO = "CC1(C)CCCC(C)(C)N1[O]";

// Connection tables exactly as `pnpm chemdraft export --smiles <S> --out x.{mol,sdf}` writes them on
// release/1.2.5 (3ada4f8a), from the counts line to `M  END`. Taken from release's own files.
const RELEASE_CTAB: Record<string, string> = {
  "[Cu+2]": [
    "  1  0  0  0  0  0  0  0  0  0999 V2000",
    "   21.8571  -28.2857    0.0000 Cu  0  0  0  0  0  0  0  0  0  0  0  0",
    "M  CHG  1   1   2",
    "M  RAD  1   1   2",
    "M  END"
  ].join("\n"),
  "[Fe+3]": [
    "  1  0  0  0  0  0  0  0  0  0999 V2000",
    "   21.8571  -28.2857    0.0000 Fe  0  0  0  0  0  0  0  0  0  0  0  0",
    "M  CHG  1   1   3",
    "M  RAD  1   1   2",
    "M  END"
  ].join("\n"),
  [TEMPO]: [
    " 11 11  0  0  0  0  0  0  0  0999 V2000",
    "   24.2615  -28.0602    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "   23.1124  -29.0244    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "   24.2615  -29.9886    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "   22.3624  -30.3234    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "   20.8624  -30.3234    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "   20.1124  -29.0244    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "   20.8624  -27.7254    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "   19.4529  -27.2123    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "   21.1229  -26.2482    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "   22.3624  -27.7254    0.0000 N   0  0  0  0  0  0  0  0  0  0  0  0",
    "   23.1124  -26.4263    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0",
    "  1  2  1  0  0  0  0",
    "  2  3  1  0  0  0  0",
    "  2  4  1  0  0  0  0",
    "  4  5  1  0  0  0  0",
    "  5  6  1  0  0  0  0",
    "  6  7  1  0  0  0  0",
    "  7  8  1  0  0  0  0",
    "  7  9  1  0  0  0  0",
    "  7 10  1  0  0  0  0",
    " 10 11  1  0  0  0  0",
    " 10  2  1  0  0  0  0",
    "M  RAD  1  11   2",
    "M  END"
  ].join("\n"),
  "[Cu+2].[CH3]": [
    "  2  0  0  0  0  0  0  0  0  0999 V2000",
    "   22.3571  -28.2857    0.0000 Cu  0  0  0  0  0  0  0  0  0  0  0  0",
    "   21.3571  -28.2857    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0",
    "M  CHG  1   1   2",
    "M  RAD  2   1   2   2   2",
    "M  END"
  ].join("\n")
};

// The SMILES release writes in the .smi line and the SDF <SMILES> field.
const RELEASE_SMILES: Record<string, string> = {
  "[Cu+2]": "[Cu+2]", "[Fe+3]": "[Fe+3]", [TEMPO]: TEMPO, "[Cu+2].[CH3]": "[CH3].[Cu+2]"
};

/** Release's whole file for `smiles` exported as `name.format`; only the name differs between runs. */
function releaseFile(smiles: string, name: string, format: "sdf" | "mol" | "smi"): string {
  if (format === "smi") return `${RELEASE_SMILES[smiles]}\t${name}\n`;
  const molfile = `\n  ChemDraft\n\n${RELEASE_CTAB[smiles]}\n`;
  if (format === "mol") return molfile;
  return `${name}${molfile}> <SMILES>\n${RELEASE_SMILES[smiles]}\n\n> <Index>\n1\n\n> <Name>\n${name}\n\n$$$$\n`;
}

const fileName = (smiles: string) => smiles === TEMPO ? "tempo" : smiles.replaceAll(/[^a-z0-9]/gi, "");

describe("MOL, SDF and SMILES export write what release 1.2.5 writes, d/f-block metal radicals included", () => {
  const matrix = ["[Cu+2]", "[Fe+3]", TEMPO].flatMap(smiles => (["sdf", "mol", "smi"] as const).map(format => ({ smiles, format })));

  it.each(matrix)("$smiles to .$format", async ({ smiles, format }) => {
    const name = `matrix-${fileName(smiles)}-${format}`;
    const out = join(directory, `${name}.${format}`);
    const io = collectIo();
    expect(await runExportCommand(["--smiles", smiles, "--out", out], io), io.lines.join("\n")).toBe(0);
    const written = await readFile(out, "utf8");
    expect(written).toBe(releaseFile(smiles, name, format));
    if (format !== "smi") {
      // The metals carry their charge and one radical electron (a doublet); TEMPO has one RAD, on O.
      expect(written.match(/^M {2}RAD.*$/gm)).toEqual([smiles === TEMPO ? "M  RAD  1  11   2" : "M  RAD  1   1   2"]);
    }
  });

  it.each(["sdf", "mol", "smi"] as const)("[Cu+2].[CH3] to .%s keeps the radical on both atoms", async format => {
    const name = `copper-methyl-${format}`;
    const out = join(directory, `${name}.${format}`);
    const io = collectIo();
    expect(await runExportCommand(["--smiles", "[Cu+2].[CH3]", "--out", out], io), io.lines.join("\n")).toBe(0);
    expect(await readFile(out, "utf8")).toBe(releaseFile("[Cu+2].[CH3]", name, format));
  });

  it("writes the same records in batch SDF and SMILES files", async () => {
    const jobs = join(directory, "metal-jobs.json");
    const smiles = ["[Cu+2]", "[Fe+3]", TEMPO, "[Cu+2].[CH3]"];
    await writeFile(jobs, JSON.stringify(smiles.map(entry => ({ name: fileName(entry), smiles: entry }))));
    for (const format of ["sdf", "smi"] as const) {
      const out = join(directory, `metal-batch.${format}`);
      const io = collectIo();
      expect(await runExportCommand(["--batch", jobs, "--out", out, "--format", format], io), io.lines.join("\n")).toBe(0);
      const records = smiles.map((entry, index) => {
        const record = releaseFile(entry, fileName(entry), format);
        return format === "sdf" ? record.replace("> <Index>\n1\n", `> <Index>\n${index + 1}\n`) : record;
      });
      expect(await readFile(out, "utf8")).toBe(records.join(""));
    }
  });

  it("checks the exported chemistry exactly: a copper molecule that lost its radical is refused", async () => {
    // The drawing alone (no `exportMolecule`) has Cu with no radical; export must not take it as the chemistry.
    const actual = await vi.importActual<typeof import("../document")>("../document");
    const built = await actual.buildSmilesDocument("[Cu+2]");
    expect(built.exportMolecule?.atoms[0]).toMatchObject({ element: "Cu", markRadicals: 1 });
    vi.mocked(buildSmilesDocument).mockResolvedValueOnce({ ...built, exportMolecule: undefined });
    const io = collectIo();
    expect(await runExportCommand(["--smiles", "[Cu+2]", "--out", join(directory, "copper-lost.mol")], io)).toBe(1);
    expect(JSON.parse(io.lines[0]!)).toMatchObject({ ok: false,
      error: expect.stringContaining("Atom a0 (Cu) is drawn with 0 radical electrons; SMILES reparses with 1 radical electron.") });
  });
});

describe("depictions draw no dot on a d/f-block metal", () => {
  it.each([
    { smiles: "[Cu+2]", carbonDots: 0 },
    { smiles: "[Cu+2].[CH3]", carbonDots: 1 }
  ])("$smiles: render, CDXML, PDF, document and render-document show no dot on Cu", async ({ smiles, carbonDots }) => {
    const name = `depiction-${fileName(smiles)}`;
    const built = await buildSmilesDocument(smiles);
    expect(built.molecule.atoms[0]).toMatchObject({ element: "Cu", formalCharge: 2 });
    expect(built.molecule.atoms[0]!.markRadicals ?? 0).toBe(0);
    expect(radicalDots(built.document.pages[0]!).map(dot => dot.anchor.atomId)).toEqual(carbonDots ? ["a1"] : []);

    const svg = join(directory, `${name}.svg`);
    let io = collectIo();
    expect(await runRenderCommand(["--smiles", smiles, "--out", svg], io), io.lines.join("\n")).toBe(0);
    expect((await readFile(svg, "utf8")).match(/data-mark-kind="radical-dot"/g) ?? []).toHaveLength(carbonDots);

    const cdxml = join(directory, `${name}.cdxml`);
    io = collectIo();
    expect(await runExportCommand(["--smiles", smiles, "--out", cdxml], io), io.lines.join("\n")).toBe(0);
    const nodes = (await readFile(cdxml, "utf8")).match(/<n [^>]*>/g) ?? [];
    expect(nodes.filter(node => node.includes('Element="29"'))).toEqual([expect.not.stringContaining("Radical")]);
    expect(nodes.filter(node => node.includes('Radical="Doublet"'))).toHaveLength(carbonDots);

    io = collectIo();
    expect(await runExportCommand(["--smiles", smiles, "--out", join(directory, `${name}.pdf`)], io), io.lines.join("\n")).toBe(0);

    const json = join(directory, `${name}.json`);
    io = collectIo();
    expect(await runDocumentCommand(["--smiles", smiles, "--out", json], io), io.lines.join("\n")).toBe(0);
    const saved = openChemDraftPayload(await readFile(json, "utf8")).document!.pages[0]!;
    expect(radicalDots(saved)).toHaveLength(carbonDots);
    for (const style of [[], ["--style", "document"]]) {
      const rendered = join(directory, `${name}-document${style.length ? "-styled" : ""}.svg`);
      io = collectIo();
      expect(await runRenderDocumentCommand(["--document", json, "--out", rendered, ...style], io), io.lines.join("\n")).toBe(0);
      expect((await readFile(rendered, "utf8")).match(/data-mark-kind="radical-dot"/g) ?? []).toHaveLength(carbonDots);
    }
  });
});

describe("a main-group radical mismatch is still refused", () => {
  /** The drawing with `element`'s radical removed (and, for carbon, its three hydrogens kept). */
  function withoutRadical(molecule: MoleculeObject, element: string): MoleculeObject {
    return { ...molecule, atoms: molecule.atoms.map(atom => atom.element !== element ? atom
      : { ...atom, markRadicals: undefined, ...(element === "C" ? { hydrogenCount: 3 } : {}) }) };
  }

  it.each([
    { smiles: "[Cu+2].[CH3]", element: "C", message: "Atom a1 (C) is drawn with 0 radical electrons; SMILES reparses with 1 radical electron." },
    { smiles: "[Cu+2].[Ga+]", element: "Ga", message: "Atom a1 (Ga) is drawn with 0 radical electrons; SMILES reparses with 2 radical electrons." }
  ])("beside a metal drawn without a dot, in a depiction check: $smiles loses its $element radical", async ({ smiles, element, message }) => {
    const built = await buildSmilesDocument(smiles);
    await expect(currentMoleculeIdentityMolfile(built.molecule, [], [], DEPICTION_ATOM_STATES)).resolves.toBeDefined();
    await expect(currentMoleculeIdentityMolfile(withoutRadical(built.molecule, element), [], [], DEPICTION_ATOM_STATES))
      .rejects.toThrow(`Cannot verify chemical identity: ${message}`);
  });

  it("in render-document of a document whose methyl lost its dot", async () => {
    const built = await buildSmilesDocument("[Cu+2].[CH3]");
    const page = built.document.pages[0]!;
    const objects = page.objects.filter(object => object.type !== "electron-mark")
      .map(object => object.type === "molecule" ? withoutRadical(object, "C") : object);
    const document = { ...built.document, pages: [{ ...page, objects }] };
    const file = join(directory, "methyl-lost.json");
    await writeFile(file, serializeDocument(document));
    const io = collectIo();
    expect(await runRenderDocumentCommand(["--document", file, "--out", join(directory, "methyl-lost.svg")], io)).toBe(1);
    expect(JSON.parse(io.lines[0]!)).toMatchObject({ ok: false,
      error: "Cannot verify chemical identity: Atom a1 (C) is drawn with 0 radical electrons; SMILES reparses with 1 radical electron." });
  });

  it("in MOL export of chemistry whose methyl lost its radical", async () => {
    const actual = await vi.importActual<typeof import("../document")>("../document");
    const built = await actual.buildSmilesDocument("[Cu+2].[CH3]");
    vi.mocked(buildSmilesDocument).mockResolvedValueOnce({ ...built, exportMolecule: withoutRadical(built.exportMolecule!, "C") });
    const io = collectIo();
    expect(await runExportCommand(["--smiles", "[Cu+2].[CH3]", "--out", join(directory, "methyl-lost.mol")], io)).toBe(1);
    expect(JSON.parse(io.lines[0]!)).toMatchObject({ ok: false,
      error: expect.stringContaining("Atom a1 (C) is drawn with 0 radical electrons; SMILES reparses with 1 radical electron.") });
  });
});
