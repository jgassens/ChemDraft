import { describe, expect, it } from "vitest";
import patternFixture from "./__fixtures__/companion-parameter-patterns.json";
import pipelineFixture from "./__fixtures__/companion-pipelines.json";
import { PluginManifestSchema } from "./index";

const manifestWithPattern = (pattern: string) => ({
  id: "org.test.handoff", name: "Handoff", version: "1.0.0",
  apiVersion: "^0.1.29", entry: "index.js", permissions: ["apps.handoff", "native.execute"],
  companions: [{
    ...pipelineFixture.base,
    parameters: [{ name: "topology", label: "Topology", pattern, maxLength: 16 }]
  }]
});

describe("companion parameter patterns in manifests", () => {
  it.each(patternFixture.cases.filter(fixture => fixture.valid))("accepts $pattern", ({ pattern }) => {
    expect(PluginManifestSchema.safeParse(manifestWithPattern(pattern)).success).toBe(true);
  });

  it.each(patternFixture.cases.filter(fixture => !fixture.valid && fixture.reason))
    ("reports the assertion reason for $pattern", ({ pattern, reason }) => {
      const result = PluginManifestSchema.safeParse(manifestWithPattern(pattern));
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.issues.map(issue => issue.message)).toContain(reason);
    });
});
