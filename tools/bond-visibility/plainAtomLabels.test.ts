// The bond floor (P1 of 1.2.7) on labels drawn from plain atoms, as a pasted SMILES draws them: no typed text, the
// hydrogens implicit. The label-drawing corpus (`labelDrawingBaseline.test.ts`) types every label, so it never showed the
// floor moving one of these; its fixture's `plain` section holds them (`BASELINE_PLAIN_CASES`), each with its drawing from
// before the floor (`before`, of `BASELINE_PLAIN_COMMIT`) and its drawing now. Every case must draw as recorded, and the
// cases the floor changes are exactly those listed below; see `labelDrawingBaseline.changes.md`.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BASELINE_PLAIN_CASES, BASELINE_PLAIN_COMMIT, drawPlainCase, type BaselinePlainEntry
} from "../../packages/layout-engine/scripts/generateLabelDrawingBaseline";

const fixture = JSON.parse(readFileSync(new URL("../../packages/layout-engine/src/fixtures/labelDrawingBaseline.json", import.meta.url), "utf8")) as
  { plain: { commit: string; entries: BaselinePlainEntry[] } };

/** The plain cases whose drawing the floor changes: a label whose hydrogens take another side to keep a bond readable. */
const changedByTheFloor = [
  "NN, pasted", "NO, pasted", "OO, pasted", "NC, 14 px bond", "c1cc[nH]c1, tilted", "CC, C+ in the label, 36 px", "C[NH3+], 36 px"
];

describe("labels drawn from plain atoms, before and after the bond floor", () => {
  it(`has a drawing from ${BASELINE_PLAIN_COMMIT} and one now for every plain case`, () => {
    expect(fixture.plain.commit).toBe(BASELINE_PLAIN_COMMIT);
    expect(fixture.plain.entries.map((entry) => entry.name)).toEqual(BASELINE_PLAIN_CASES.map((plain) => plain.name));
  });

  it("draws every plain case as recorded", () => {
    const differences = BASELINE_PLAIN_CASES.flatMap((plain, index) => {
      const now = drawPlainCase(plain), recorded = fixture.plain.entries[index]!.now;
      return now === recorded ? [] : [{ name: plain.name, recorded, now }];
    });
    expect(differences).toEqual([]);
  });

  it("changes exactly the listed cases from their drawing before the floor, each only in where its letters stand", () => {
    const changed = fixture.plain.entries.filter((entry) => entry.before !== entry.now);
    expect(changed.map((entry) => entry.name)).toEqual(changedByTheFloor);
    // The same labels, with the same text: the floor moves letters, never what they say.
    const labels = (drawing: string) => drawing.split("; ").map((label) => label.split(" ").slice(0, 2).join(" "));
    for (const entry of changed) expect(labels(entry.now), entry.name).toEqual(labels(entry.before));
  });

  it("leaves a label whose charge a separate mark draws where it was, as the mark was placed beside it", () => {
    for (const name of ["c1cc[nH]c1, tilted, N+ by a mark", "CC, C+ by a mark, 36 px"]) {
      const entry = fixture.plain.entries.find((candidate) => candidate.name === name)!;
      expect(entry.now, name).toBe(entry.before);
    }
  });
});
