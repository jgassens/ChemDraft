import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PluginAppHandoffSchemas,
  PluginExternalToolConsentListSchema,
  PluginExternalToolRunErrorSchema,
  PluginExternalToolRunHandleSchema,
  PluginExternalToolRunPollSchema,
  PluginExternalToolRunRequestSchema,
  PluginExternalToolLegacySignInResultSchema,
  PluginExternalToolSignInPollRequestSchema,
  PluginExternalToolSignInRequestSchema,
  PluginExternalToolSignInResultSchema,
  PluginExternalToolSignInStateSchema,
  PluginExternalToolStatusSchema,
  supportsPluginBrowserSignIn,
  supportsPluginSecondSelect,
  supportsPluginExtendedEfforts,
  supportsPluginModelCatalog
} from "./index";

const fixtureDir = fileURLToPath(new URL("../../../apps/desktop/src/externalTools/__fixtures__/wire/", import.meta.url));
const schemas = {
  status: PluginExternalToolStatusSchema,
  poll: PluginExternalToolRunPollSchema,
  "run-handle": PluginExternalToolRunHandleSchema,
  "run-error": PluginExternalToolRunErrorSchema,
  // Before "sign-in", whose prefix it shares.
  "sign-in-state": PluginExternalToolSignInStateSchema,
  "sign-in": PluginExternalToolSignInResultSchema,
  "consent-list": PluginExternalToolConsentListSchema,
  // Sent by TypeScript and read by Rust: the levels a run request may name.
  "effort-levels": PluginExternalToolRunRequestSchema.shape.effort.unwrap().array()
};

describe("external tools serde/Zod wire parity", () => {
  const fixtures = readdirSync(fixtureDir).filter((name) => name.endsWith(".json")).sort();
  it("contains Rust fixtures for every response type", () => {
    for (const prefix of Object.keys(schemas)) expect(fixtures.some((name) => name.startsWith(prefix))).toBe(true);
  });
  for (const name of fixtures) {
    it(`parses Rust's ${name} without stripping any fields`, () => {
      const entry = Object.entries(schemas).find(([prefix]) => name === `${prefix}.json` || name.startsWith(`${prefix}-`));
      expect(entry, `No schema for ${name}`).toBeDefined();
      const value: unknown = JSON.parse(readFileSync(join(fixtureDir, name), "utf8"));
      expect(entry![1].parse(value)).toEqual(value);
    });
  }

  it("keeps the older sign-in shape for plugins declaring an API before 0.1.32", () => {
    const browser = JSON.parse(readFileSync(join(fixtureDir, "sign-in-browser.json"), "utf8")) as unknown;
    expect(PluginExternalToolLegacySignInResultSchema.safeParse(browser).success).toBe(false);
    for (const name of ["sign-in-macos.json", "sign-in-windows.json"]) {
      const value: unknown = JSON.parse(readFileSync(join(fixtureDir, name), "utf8"));
      expect(PluginExternalToolLegacySignInResultSchema.parse(value)).toEqual(value);
    }
    for (const [range, browserSignIn] of [["^0.1.26", false], ["^0.1.31", false], ["0.1.32", true], ["^0.1.32", true], ["~0.1.33", true], ["bogus", false]] as const) {
      expect(supportsPluginBrowserSignIn(range), range).toBe(browserSignIn);
    }
  });

  it("offers model selection only from 0.1.33 and bounds the status catalog", () => {
    for (const [range, supported] of [["^0.1.32", false], ["0.1.33", true], ["~0.1.33", true], ["bogus", false]] as const) {
      expect(supportsPluginSecondSelect(range), range).toBe(supported);
      expect(supportsPluginExtendedEfforts(range), range).toBe(supported);
      expect(supportsPluginModelCatalog(range), range).toBe(supported);
    }
    const status = JSON.parse(readFileSync(join(fixtureDir, "status-installed-managed.json"), "utf8")) as Record<string, unknown>;
    const model = { id: "gpt-6.1-sol", label: "😀".repeat(60) };
    expect(PluginExternalToolStatusSchema.parse({ ...status, models: [model] }).models).toEqual([model]);
    for (const models of [
      Array(13).fill({ id: "opus", label: "Opus" }),
      [{ id: "OPUS", label: "Opus" }],
      [{ id: "opus", label: "two\nlines" }],
      [{ id: "opus", label: "x".repeat(61) }],
      [{ id: "opus", label: "Opus", extra: true }]
    ]) {
      expect(PluginExternalToolStatusSchema.safeParse({ ...status, models }).success).toBe(false);
    }
  });

  it("validates sign-in requests and refuses unknown accounts and ids", () => {
    expect(PluginExternalToolSignInRequestSchema.parse({ tool: "claude" })).toEqual({ tool: "claude" });
    expect(PluginExternalToolSignInRequestSchema.parse({ tool: "claude", terminal: true, account: "api" })).toEqual({ tool: "claude", terminal: true, account: "api" });
    for (const bad of [{ tool: "claude", account: "sso" }, { tool: "claude", code: "123456" }, { tool: "gemini" }]) {
      expect(PluginExternalToolSignInRequestSchema.safeParse(bad).success).toBe(false);
    }
    expect(PluginExternalToolSignInPollRequestSchema.safeParse({ tool: "codex", signInId: "../x" }).success).toBe(false);
    expect(PluginExternalToolSignInStateSchema.safeParse({ state: "running" }).success).toBe(false);
  });

  it("accepts exactly the effort levels Rust reads, and refuses any other", () => {
    const rust = JSON.parse(readFileSync(join(fixtureDir, "effort-levels.json"), "utf8")) as string[];
    expect(rust).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(PluginExternalToolRunRequestSchema.shape.effort.unwrap().options).toEqual(rust);
    const request = { tool: "claude", conversationId: "conversation_1", prompt: "draw water", systemPrompt: "help" };
    for (const effort of rust) expect(PluginExternalToolRunRequestSchema.parse({ ...request, effort })).toEqual({ ...request, effort });
    for (const effort of ["none", "minimal", "XHigh", "x-high", "ultra", "", null]) {
      expect(PluginExternalToolRunRequestSchema.safeParse({ ...request, effort }).success, String(effort)).toBe(false);
    }
  });

  it("allows a run with no MCP session in PR A", () => {
    const request = { tool: "codex", conversationId: "conversation_1", prompt: "draw water", systemPrompt: "help" };
    expect(PluginExternalToolRunRequestSchema.parse(request)).toEqual(request);
    expect(PluginExternalToolRunRequestSchema.parse({ ...request, mcpSessionId: "" }).mcpSessionId).toBe("");
  });
});

describe("companion output serde/Zod wire parity", () => {
  it("parses the native open request and result fixtures", () => {
    // The one fixture set, shared with wire_tests.rs (open_companion_output_fixtures_round_trip_in_both_suites).
    const directory = new URL("./__fixtures__/open-companion-output/", import.meta.url);
    const { request, result } = PluginAppHandoffSchemas.openCompanionOutput;
    for (const [name, schema] of [["request", request], ["opened", result]] as const) {
      const value: unknown = JSON.parse(readFileSync(new URL(name + ".json", directory), "utf8"));
      expect(schema.parse(value)).toEqual(value);
    }
  });
});
