import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { MODEL3D_KEY, readModel3d, serializeDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import { storedModelDocuments } from "../../chem-core/src/__fixtures__/model3d/storedModelDocument";
import { createChemDraftMcpServer } from "./server";

// The MCP server calls the CLI in-process; a native save through it keeps the 3D Workshop's record.
describe("MCP keeps a stored 3D model", () => {
  it("render_document to .chemdraft writes the record back equal and current", async () => {
    const server = createChemDraftMcpServer();
    const client = new Client({ name: "model3d-test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const directory = await mkdtemp(join(tmpdir(), "model3d-mcp-"));
    try {
      const { withModel, model } = storedModelDocuments();
      const result = await client.callTool({ name: "render_document",
        arguments: { documentJson: serializeDocument(withModel), format: "chemdraft", outDir: directory } });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      const blocks = result.content as { type: string; text?: string }[];
      const payload = JSON.parse(blocks.find(block => block.type === "text")!.text!) as { files: string[] };
      const opened = openChemDraftPayload(await readFile(payload.files[0]!, "utf8"));
      expect(opened.warnings).toEqual([]);
      const molecule = opened.document!.pages[0]!.objects[0] as MoleculeObject;
      expect(molecule.compatibility?.unknown[MODEL3D_KEY]).toEqual(model);
      expect(readModel3d(molecule)).toEqual({ status: "current", model });
    } finally {
      await client.close(); await server.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
