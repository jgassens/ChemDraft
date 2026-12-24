import { describe, expect, it } from "vitest";

import {
  NMR_PREDICTOR_PLUGIN_ID,
  NMR_PREDICTOR_WORDING_REPLACEMENTS,
  reviseReportWording
} from "./pluginReportWording";

describe("the NMR plugin's outdated wording", () => {
  it.each([
    ["Peak shading follows the GNN tier;", "Atom colors in the structure follow the GNN tier;"],
    ["; muted italic peaks labelled est. mark rule estimates", "; peaks labeled est. mark rule estimates"],
    ["; muted italic peaks labelled est. mark coarse table estimates", "; peaks labeled est. mark coarse table estimates"],
    ["linked peaks are muted/italic and exported SVG sticks are dashed", "estimated peaks are drawn like the others"],
    [
      "rule-estimated shifts are marked ≈ in the table and drawn muted/italic in the spectrum",
      "rule-estimated shifts are marked ≈ in the table and labeled est. in the spectrum"
    ]
  ])("replaces %j", (from, to) => {
    expect(reviseReportWording(NMR_PREDICTOR_PLUGIN_ID, `Before. ${from} After.`)).toBe(`Before. ${to} After.`);
    expect(NMR_PREDICTOR_WORDING_REPLACEMENTS).toContainEqual([from, to]);
  });

  it("replaces a phrase wherever it stands in a longer text, and every time", () => {
    const text = "Peak shading follows the GNN tier; x. Peak shading follows the GNN tier; y.";
    expect(reviseReportWording(NMR_PREDICTOR_PLUGIN_ID, text))
      .toBe("Atom colors in the structure follow the GNN tier; x. Atom colors in the structure follow the GNN tier; y.");
  });

  it("passes any other text through unchanged", () => {
    const text = "Rule-estimated spectrum. Spectrum labels include est.; atom indices are zero-based.";
    expect(reviseReportWording(NMR_PREDICTOR_PLUGIN_ID, text)).toBe(text);
    expect(reviseReportWording(NMR_PREDICTOR_PLUGIN_ID, "")).toBe("");
  });

  it("changes only a whole phrase, never a part of one", () => {
    for (const near of [
      "Peak shading follows the GNN tier",
      "Peak shading follows the GNN tier,",
      "peak shading follows the GNN tier;",
      "; muted italic peaks labelled est. mark",
      "; muted italic peaks labeled est. mark rule estimates",
      "linked peaks are muted/italic",
      "linked peaks are muted/italic and exported SVG sticks are solid"
    ]) expect(reviseReportWording(NMR_PREDICTOR_PLUGIN_ID, near)).toBe(near);
  });

  it("rewords the mixed-result sentence of the plugin's closing text, keeping its period", () => {
    const text = "Mixed result: HOSE peaks use statistics from NMRShiftDB2 assignments (the database does not mark which are experimental); rule-estimated shifts are marked ≈ in the table and drawn muted/italic in the spectrum.";
    expect(reviseReportWording(NMR_PREDICTOR_PLUGIN_ID, text)).toBe(
      "Mixed result: HOSE peaks use statistics from NMRShiftDB2 assignments (the database does not mark which are experimental); rule-estimated shifts are marked ≈ in the table and labeled est. in the spectrum."
    );
  });

  it("does not change a phrase that is a part of a longer word", () => {
    for (const near of [
      "linked peaks are muted/italic and exported SVG sticks are dashedness",
      "xlinked peaks are muted/italic and exported SVG sticks are dashed",
      "rule-estimated shifts are marked ≈ in the table and drawn muted/italic in the spectrums",
      "Rule-estimated shifts are marked ≈ in the table and drawn muted/italic in the spectrum"
    ]) expect(reviseReportWording(NMR_PREDICTOR_PLUGIN_ID, near)).toBe(near);
    expect(reviseReportWording(NMR_PREDICTOR_PLUGIN_ID, "linked peaks are muted/italic and exported SVG sticks are dashed.")).toBe("estimated peaks are drawn like the others.");
  });

  it("leaves the words of another plugin's report alone", () => {
    for (const [from] of NMR_PREDICTOR_WORDING_REPLACEMENTS) {
      expect(reviseReportWording("org.example.other", from)).toBe(from);
      expect(reviseReportWording("org.chemdraft.nmr.predictor.fork", from)).toBe(from);
      expect(reviseReportWording(undefined, from)).toBe(from);
    }
  });
});
