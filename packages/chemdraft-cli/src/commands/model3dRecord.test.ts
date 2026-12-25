import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MODEL3D_KEY, readModel3d, serializeDocument, withModel3d, type MoleculeObject } from "@chemdraft/chem-core";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import { storedModelDocuments, storedModelMolecule } from "../../../chem-core/src/__fixtures__/model3d/storedModelDocument";
import { loadAgentDocument } from "../documentInput";
import { runRenderDocumentCommand } from "./renderDocument";

// The 3D Workshop's record (chem-core model3d.ts) is open metadata: the CLI keeps it through a native
// save and its chemistry does not change with it. Its pictures show the model, unless only the drawing is.
async function render(input: string, out: string, format: string) {
  const lines: string[] = [], errors: string[] = [];
  const exit = await runRenderDocumentCommand(["--document", input, "--out", out, "--format", format],
    { stdout: line => lines.push(line), stderr: line => errors.push(line) });
  expect(exit, errors.join("\n")).toBe(0);
  return JSON.parse(lines[0]!) as Record<string, unknown>;
}

describe("CLI keeps a stored 3D model", () => {
  it("loads it, writes it back in a .chemdraft save, and reports the same chemistry as without it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "model3d-cli-"));
    try {
      const { plain, withModel, model } = storedModelDocuments();
      const inputs = { with: join(directory, "with.json"), without: join(directory, "without.json") };
      await writeFile(inputs.with, serializeDocument(withModel));
      await writeFile(inputs.without, serializeDocument(plain));

      const loaded = await loadAgentDocument(inputs.with);
      expect(loaded.warnings).toEqual([]);
      expect(readModel3d(loaded.document!.pages[0]!.objects[0] as MoleculeObject)).toEqual({ status: "current", model });

      const saved = await render(inputs.with, join(directory, "with.chemdraft"), "chemdraft");
      const reopened = openChemDraftPayload(await readFile(join(directory, "with.chemdraft"), "utf8"));
      expect(reopened.warnings).toEqual([]);
      const molecule = reopened.document!.pages[0]!.objects[0] as MoleculeObject;
      expect(molecule.compatibility?.unknown[MODEL3D_KEY]).toEqual(model);
      expect(readModel3d(molecule).status).toBe("current");
      // A .chemdraft written from it is read by the CLI again with the model current.
      const again = await loadAgentDocument(join(directory, "with.chemdraft"));
      expect(readModel3d(again.document!.pages[0]!.objects[0] as MoleculeObject)).toEqual({ status: "current", model });

      const unsaved = await render(inputs.without, join(directory, "without.chemdraft"), "chemdraft");
      const strip = (result: Record<string, unknown>) => ({ ...result, name: undefined, document: undefined, files: undefined });
      expect(strip(saved)).toEqual(strip(unsaved));

      // SVG, and PDF and PNG made from it, are the drawing's own for "2d" and hold the model for "3d" and "both".
      const picture = async (input: string, format: "svg" | "png" | "pdf") => {
        const out = join(directory, `picture.${format}`);
        const result = await render(input, out, format);
        const bytes = await readFile(out);
        return { result, bytes: format !== "pdf" ? bytes.toString("latin1") : bytes.toString("latin1")
          .replace(/\/CreationDate \([^)]*\)/g, "").replace(/\/ModDate \([^)]*\)/g, "").replace(/\/ID \[[^\]]*\]/g, "") };
      };
      const drawing = { svg: await picture(inputs.without, "svg"), png: await picture(inputs.without, "png"), pdf: await picture(inputs.without, "pdf") };
      for (const show of ["2d", "3d", "both"] as const) {
        const shown = join(directory, `${show}.json`);
        await writeFile(shown, serializeDocument({ ...withModel, pages: [{ ...withModel.pages[0]!,
          objects: [withModel3d(storedModelMolecule, { ...model, show })] }] }));
        for (const format of ["svg", "png", "pdf"] as const) {
          const made = await picture(shown, format);
          expect(strip({ ...made.result, document: undefined }), `${show} ${format}`)
            .toEqual(strip({ ...drawing[format].result, document: undefined }));
          if (show === "2d") expect(made.bytes === drawing[format].bytes, `${show} ${format}`).toBe(true);
          else {
            expect(made.bytes === drawing[format].bytes, `${show} ${format}`).toBe(false);
            if (format === "svg") expect(made.bytes).toContain('data-model3d-style="stick"');
          }
        }
      }
      expect((drawing.svg.result.molecules as { canonicalSmiles: string }[])[0]!.canonicalSmiles).toBeTruthy();
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 60_000);
});
