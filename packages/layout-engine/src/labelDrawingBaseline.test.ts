// Every stored label text × stored charge of the corpus draws as it did at b2998efcc, from before typed group labels were
// read as their groups: the same text runs and the same charge signs, in every layout. There is no allow-list: every
// difference is a failure. Changing how a label is split, read or placed for drawing and seeing this fail means
// the drawing of someone's saved file changed: fix the code, never the fixture.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BASELINE_CHARGES, BASELINE_COMMIT, BASELINE_LABELS, baselineEnds, baselineLayoutsFor, drawBaselineLabel,
  type BaselineEntry
} from "../scripts/generateLabelDrawingBaseline";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/labelDrawingBaseline.json", import.meta.url), "utf8")) as
  { commit: string; entries: BaselineEntry[] };

/** Every label, charge and layout whose drawing now is not the base's. */
const differences = fixture.entries.flatMap((entry) => Object.entries(entry.drawn).flatMap(([layout, base]) => {
  const now = drawBaselineLabel(entry.label, entry.charge, layout as keyof BaselineEntry["drawn"], entry.ends);
  return now === base ? [] : [{ key: `${entry.label} @ ${entry.charge}`, layout, base, now }];
}));

describe("label drawing against the base", () => {
  it(`has a base drawing for every label and charge of the corpus, from ${BASELINE_COMMIT}`, () => {
    expect(fixture.commit).toBe(BASELINE_COMMIT);
    expect(fixture.entries.map((entry) => `${entry.label} @ ${entry.charge}`))
      .toEqual(BASELINE_LABELS.flatMap((label) => BASELINE_CHARGES.map((charge) => `${label} @ ${charge}`)));
    for (const entry of fixture.entries) {
      expect(Object.keys(entry.drawn), entry.label).toEqual(baselineLayoutsFor(entry.ends));
      // The record drawn with is one for this text, wherever today's reading can still make one.
      expect(entry.ends !== undefined, entry.label).toBe(baselineEnds(entry.label) !== undefined);
    }
  });

  it("draws every one exactly as the base did: nothing is allow-listed", () => {
    expect(differences).toEqual([]);
  });
});
