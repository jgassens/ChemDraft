import { describe, expect, it } from "vitest";
import {
  dangerousPluginPermissions, PluginApiVersion, PluginManifestSchema, readSharedAssistantTools,
  SharedAssistantToolContributionSchema, SharedAssistantToolPermission
} from "./index";

const tool = { name: "build_framework", description: "Build a framework.", inputSchema: { type: "object" } };

describe("shared assistant tool declarations", () => {
  it("accepts the endpoints for tool names and deadlines", () => {
    for (const timeoutSeconds of [1, 600]) {
      const boundary = { ...tool, name: "t".repeat(48), description: "d".repeat(1000), timeoutSeconds };
      expect(SharedAssistantToolContributionSchema.parse(boundary)).toEqual(boundary);
    }
    expect(SharedAssistantToolContributionSchema.parse(tool)).toEqual(tool);
  });

  it.each([
    { name: "Build_framework" }, { name: "t".repeat(49) }, { description: "d".repeat(1001) },
    { timeoutSeconds: 0 }, { timeoutSeconds: 601 }, { timeoutSeconds: 1.5 },
    { inputSchema: undefined }, { inputSchema: [] }, { inputSchema: { maximum: Infinity } }
  ])("refuses invalid descriptors (%o)", override => {
    expect(SharedAssistantToolContributionSchema.safeParse({ ...tool, ...override }).success).toBe(false);
  });

  it("bounds UTF-8 JSON including escaping and detaches the parsed schema", () => {
    const title = "é".repeat((16 * 1024 - JSON.stringify({ title: "" }).length) / 2);
    const inputSchema = { title };
    const result = SharedAssistantToolContributionSchema.parse({ ...tool, inputSchema });
    expect(result.inputSchema).toEqual(inputSchema);
    expect(result.inputSchema).not.toBe(inputSchema);
    for (const suffix of ["x", "\n"]) {
      expect(SharedAssistantToolContributionSchema.safeParse({ ...tool, inputSchema: { title: title + suffix } }).success).toBe(false);
    }
    expect(SharedAssistantToolContributionSchema.safeParse({
      ...tool, inputSchema: { get title() { throw new Error("getter called"); } }
    }).success).toBe(false);
  });

  it("requires the manifest permission and refuses the whole contribution list above eight", () => {
    const assistantTools = Array.from({ length: 8 }, (_, index) => ({ ...tool, name: `tool_${index}` }));
    const manifest = { id: "org.test.builder", name: "Builder", version: "1", apiVersion: PluginApiVersion,
      entry: "worker.js", permissions: [SharedAssistantToolPermission], contributes: { assistantTools } };
    expect(dangerousPluginPermissions).toContain(SharedAssistantToolPermission);
    expect(PluginManifestSchema.parse(manifest).contributes.assistantTools).toEqual(assistantTools);
    expect(PluginManifestSchema.safeParse({ ...manifest, permissions: [] }).success).toBe(false);
    expect(readSharedAssistantTools(manifest)).toEqual(assistantTools);
    expect(readSharedAssistantTools({ ...manifest, permissions: [] })).toEqual([]);
    assistantTools.push(tool);
    expect(PluginManifestSchema.safeParse(manifest).success).toBe(false);
    expect(readSharedAssistantTools(manifest)).toEqual([]);
  });
});
