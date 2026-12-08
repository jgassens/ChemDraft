import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PluginAppHandoffSchemas, PluginHandoffRunCompanionResultSchema } from "./index";

const fixtureDir = fileURLToPath(new URL("../../../apps/desktop/src/appHandoff/__fixtures__/wire/", import.meta.url));
const fixtureSchemas = [
  ["choose-app", PluginAppHandoffSchemas.chooseApp],
  ["status", PluginAppHandoffSchemas.status],
  ["send-file", PluginAppHandoffSchemas.sendFile],
  ["run-companion", PluginAppHandoffSchemas.runCompanion]
] as const;
describe("app handoff serde/Zod wire parity", () => {
  // Private dialog snapshots use the desktop dialog schema, tested in dialogProtocol.test.ts.
  const fixtures = readdirSync(fixtureDir).filter(name => name.endsWith(".json") && !name.startsWith("dialog-")).sort();
  it("retains inspection results when a completed build could not open", () => {
    const value: unknown = JSON.parse(readFileSync(join(fixtureDir, "run-companion-done-unopened.json"), "utf8"));
    expect(PluginHandoffRunCompanionResultSchema.parse(value)).toMatchObject({
      status: "done", opened: false,
      steps: expect.arrayContaining([{ id: "inspect", json: { formula: "C6H4X2", n_atoms: 12 } }])
    });
  });
  for (const name of fixtures) {
    it(`parses Rust's ${name} without stripping any fields`, () => {
      const value: unknown = JSON.parse(readFileSync(join(fixtureDir, name), "utf8"));
      // Use <method>-request[-<case>].json for inputs and <method>[-<case>].json for results.
      const stem = name.slice(0, -".json".length).replace(/[A-Z]/gu, letter => `-${letter.toLowerCase()}`).replaceAll("_", "-");
      const match = fixtureSchemas.find(([method]) => stem === method || stem.startsWith(`${method}-`));
      if (!match) throw new Error(`No app handoff schema for ${name}.`);
      const [method, schemas] = match;
      const schema = /^-request(?:-|$)/u.test(stem.slice(method.length)) ? schemas.request : schemas.result;
      expect(schema.parse(value)).toEqual(value);
    });
  }
});

// Shared with wire_tests.rs (open_companion_output_fixtures_round_trip_in_both_suites), which encodes
// each fixture from Rust values and decodes it again.
describe("openCompanionOutput serde/Zod wire parity", () => {
  const directory = fileURLToPath(new URL("./__fixtures__/open-companion-output/", import.meta.url));
  const { request, result } = PluginAppHandoffSchemas.openCompanionOutput;
  const fixtures = readdirSync(directory).filter(name => name.endsWith(".json")).sort();

  it("covers the original and opt-in filed shapes of the request, success and failure", () => {
    expect(fixtures).toEqual([
      "failed.json", "opened-filed.json", "opened.json",
      "request-include-filed-false.json", "request-include-filed.json", "request.json"
    ]);
  });

  it.each(fixtures)("round-trips %s without stripping or adding fields", name => {
    const value: unknown = JSON.parse(readFileSync(join(directory, name), "utf8"));
    const schema = name.startsWith("request") ? request : result;
    const parsed = schema.parse(value);
    expect(parsed).toEqual(value);
    expect(JSON.parse(JSON.stringify(parsed))).toEqual(value);
  });
});
