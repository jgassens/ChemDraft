import { describe, expect, it } from "vitest";
import patterns from "./__fixtures__/companion-parameter-patterns.json";
import { PluginCompanionParameterSchema } from "./index";

// The native host runs the same fixture (command_line.rs, shared_parameter_pattern_fixtures).
describe("companion parameter pattern grammar", () => {
  it.each(patterns.cases)("SDK manifest validation of $pattern is $valid", ({ pattern, valid }) => {
    const declaration = { name: "value", label: "Value", pattern, maxLength: 64 };
    expect(PluginCompanionParameterSchema.safeParse(declaration).success).toBe(valid);
  });

  it.each(patterns.cases.filter(fixture => fixture.valid))("RegExp matches whole values for $pattern as the native host does", fixture => {
    // The native host wraps each pattern as \A(?:pattern)\z; ^ and $ mean the same without the m flag.
    const expression = new RegExp(`^(?:${fixture.pattern})$`, "u");
    for (const value of fixture.matches ?? []) expect(expression.test(value), value).toBe(true);
    for (const value of fixture.rejects ?? []) expect(expression.test(value), value).toBe(false);
  });
});
