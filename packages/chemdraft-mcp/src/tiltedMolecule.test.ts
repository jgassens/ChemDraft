// A document that holds a tilted molecule, through the CLI's render-document and the MCP server's render_document: the
// reported SMILES and stereo counts are those of the drawing before the tilt, and one line says so.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEmptyDocument, serializeDocument, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { stereoPerceptionMolfile, withFlatDrawingOfTilt } from "@chemdraft/document-workflow-core";
import { runCli } from "../../chemdraft-cli/src/cli";
import { canonicalSmiles } from "../../chemdraft-cli/src/document";
import { loadAgentDocument } from "../../chemdraft-cli/src/documentInput";
import { installNodeEngines } from "../../chemdraft-cli/src/engine";
import { createChemDraftMcpServer } from "./server";

let directory: string, client: Client, server: ReturnType<typeof createChemDraftMcpServer>;
beforeAll(async () => {
  installNodeEngines();
  directory = await mkdtemp(join(tmpdir(), "chemdraft-tilted-"));
  server = createChemDraftMcpServer({ tempDirectory: () => directory });
  client = new Client({ name: "tilt-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
});
afterAll(async () => {
  await client?.close();
  await server?.close();
  await rm(directory, { recursive: true, force: true });
});

const flat: MoleculeObject = {
  id: "m", type: "molecule", x: 284, y: 286, width: 24, height: 28, rotation: 0, style: {}, structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
  atoms: ([["c", "C", 300, 300], ["f", "F", 308, 286], ["cl", "Cl", 308, 314], ["me", "C", 284, 300]] as const).map(([id, element, x, y]) => ({ id, element, x, y, formalCharge: 0 })),
  bonds: [{ id: "b1", fromAtomId: "c", toAtomId: "f", order: "single" }, { id: "b2", fromAtomId: "c", toAtomId: "cl", order: "single" },
    { id: "b3", fromAtomId: "c", toAtomId: "me", order: "single", display: { bondStyle: "wedge" } }]
};
/** Turned about the vertical past the edge: the picture is squeezed, and shows the mirror image. */
const tilted = withFlatDrawingOfTilt(flat, { ...flat, x: 296, width: 12, atoms: flat.atoms.map((atom) => ({ ...atom, x: 300 - (atom.x - 300) / 2, z: atom.x - 300 })) });
const documentWith = (molecule: MoleculeObject): ChemDraftDocument => {
  const empty = createEmptyDocument();
  return { ...empty, pages: [{ ...empty.pages[0]!, objects: [molecule] }] };
};
const WRITTEN = "Molecule 1 is tilted; written from the drawing before the tilt.";

describe("a tilted molecule", () => {
  it.each(["svg", "chemdraft"] as const)("render-document and render_document to %s", async (format) => {
    const means = await canonicalSmiles(stereoPerceptionMolfile(flat), "flat drawing");
    expect(await canonicalSmiles(stereoPerceptionMolfile(tilted), "picture")).not.toBe(means);
    const file = join(directory, `tilted-${format}.json`), out = join(directory, `out.${format}`), lines: string[] = [];
    await writeFile(file, serializeDocument(documentWith(tilted)));
    expect(await runCli(["render-document", "--document", file, "--out", out, "--format", format], { stdout: (text: string) => lines.push(text), stderr: () => {} })).toBe(0);
    const result = await client.callTool({ name: "render_document", arguments: { documentPath: file, format, outDir: directory } });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    for (const report of [JSON.parse(lines.join("")), result.structuredContent ?? JSON.parse((result.content as { text?: string }[]).find(({ text }) => text)!.text!)]) {
      const text = JSON.stringify(report);
      expect(text).toContain(JSON.stringify(means));
      expect(text).toContain(WRITTEN);
      expect(text).toContain('"stereoCenters":1');
    }
    if (format === "chemdraft") {
      const { document, warnings } = await loadAgentDocument(out);
      expect(warnings).toEqual([]);
      expect(document!.pages[0]!.objects[0]).toMatchObject({ compatibility: tilted.compatibility! });
    }
  }, 60_000);

  it("in the document style keeps its drawing, scaled, and its hand", async () => {
    const file = join(directory, "style.json"), lines: string[] = [];
    await writeFile(file, serializeDocument(documentWith(tilted)));
    expect(await runCli(["render-document", "--document", file, "--out", join(directory, "style.svg"), "--style", "document"],
      { stdout: (text: string) => lines.push(text), stderr: () => {} }), lines.join("")).toBe(0);
    expect(lines.join("")).toContain(JSON.stringify(await canonicalSmiles(stereoPerceptionMolfile(flat), "flat drawing")));
  }, 60_000);

  it("whose picture was changed by a version that does not know the drawing is read as it is drawn, with a warning", async () => {
    const file = join(directory, "moved.json"), lines: string[] = [];
    await writeFile(file, serializeDocument(documentWith({ ...tilted, atoms: tilted.atoms.map((atom) => ({ ...atom, y: atom.y + 5 })) })));
    expect(await runCli(["render-document", "--document", file, "--out", join(directory, "moved.svg")], { stdout: (text: string) => lines.push(text), stderr: () => {} })).toBe(0);
    expect(lines.join("")).toContain("A tilted structure no longer matches its stored flat drawing. It is now read as it is drawn.");
    expect(lines.join("")).toContain(JSON.stringify(await canonicalSmiles(stereoPerceptionMolfile(tilted), "picture")));
    expect(lines.join("")).not.toContain(WRITTEN);
  }, 60_000);
});
