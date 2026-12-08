import { describe, expect, it } from "vitest";
import pathFixture from "./__fixtures__/companion-path-like.json";
import patternFixture from "./__fixtures__/companion-parameter-patterns.json";
import reportBytes from "./__fixtures__/companion-report-bytes.json";
import { companionPatternAssertionIssue } from "./companionPattern";
import {
  PluginAppHandoffLimits as limits,
  PluginCompanionRetryConditionSchema,
  PluginHandoffDiagnosticSchema,
  PluginHandoffRunCompanionResultSchema
} from "./index";

const encoder = new TextEncoder();

describe("companion parameter pattern refusals shared with the native host", () => {
  it.each(patternFixture.cases.filter(fixture => fixture.reason))("explains $pattern", ({ pattern, reason }) => {
    expect(companionPatternAssertionIssue(pattern)).toBe(reason);
  });
});

// The native host runs the same labels (runner.rs, shared_path_fixture_refuses_the_same_labels_as_the_sdk).
describe("companion path detection shared with the native host", () => {
  it.each(pathFixture.labels)("a retry label $text is refused: $pathLike", ({ text, pathLike }) => {
    const parsed = PluginCompanionRetryConditionSchema.safeParse({ step: "build", label: text, notEqual: 0 });
    expect(parsed.success).toBe(!pathLike);
    if (!parsed.success) expect(parsed.error.issues.map(issue => issue.message)).toEqual(["A retry label cannot look like a file path."]);
  });

  // Host redaction reads percent-encoded text as decoded (runner.rs, percent_encoded_separators_make_a_label_path_like).
  it.each(["%2F", "%2f", "%5C", "%5c"])("refuses a label holding the encoded separator %s", separator => {
    for (const label of [`${separator}Users`, `Saved:${separator}x`, `a${separator}b`]) {
      expect(PluginCompanionRetryConditionSchema.safeParse({ step: "build", label, notEqual: 0 }).success).toBe(false);
    }
  });

  // The host replaces its known folders in these texts (runner.rs, shared_root_fixture_replaces_known_folders_and_keeps_the_rest).
  it.each(pathFixture.hostRoots.cases)("host redaction leaves $text unchanged when it is an accepted label", ({ text, redacted }) => {
    const accepted = PluginCompanionRetryConditionSchema.safeParse({ step: "build", label: text, notEqual: 0 }).success;
    if (accepted) expect(redacted).toBe(text);
  });
});

// The native host runs the same fixture (runner.rs, shared_report_size_fixture_counts_bytes_as_the_sdk_does).
describe("companion report size shared with the native host", () => {
  it("bounds a step report at the host's limit", () => {
    expect(reportBytes.limit).toBe(limits.stepJsonBytes);
  });

  it.each(reportBytes.values)("measures $json as $bytes bytes", ({ json, bytes }) => {
    expect(encoder.encode(JSON.stringify(JSON.parse(json))).length).toBe(bytes);
  });

  it.each(reportBytes.boundary)("accepts $count copies of $element ($bytes bytes): $accepted", fixture => {
    const items = [...("padding" in fixture ? [JSON.stringify(fixture.padding)] : []), ...Array<string>(fixture.count).fill(fixture.element)];
    const json: unknown = JSON.parse(`[${items.join(",")}]`);
    expect(encoder.encode(JSON.stringify(json)).length).toBe(fixture.bytes);
    const done = { status: "done", steps: [{ id: "build", json }], opened: false };
    expect(PluginHandoffRunCompanionResultSchema.safeParse(done).success).toBe(fixture.accepted);
    expect(PluginHandoffDiagnosticSchema.safeParse({ step: "build", json }).success).toBe(fixture.accepted);
  });
});
