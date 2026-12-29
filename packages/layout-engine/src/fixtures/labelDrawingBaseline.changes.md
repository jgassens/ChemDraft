# Changes to `labelDrawingBaseline.json`

Each regeneration of the fixture records here every drawing it changed, with the reason.

## Step P1 of 1.2.7: a readable bond never disappears under its own labels

Regenerated with `pnpm -s exec tsx packages/layout-engine/scripts/generateLabelDrawingBaseline.ts` on the code under
test, after the hydrogen-side choice began to keep every bond at or above its visible floor
(`min(full, max(3 pt, full / 5))`).

**Changed drawings: 0 of 4,788** (1,015 label × charge entries: 364 have six layouts and 651 have four, the labels that
cannot be split into two ends). The file is byte-identical, and its `commit` stays `b2998efcc`.

No drawing changed because of how the corpus is built. Every corpus atom carries typed text (`labelLiteral`), so each label
is one of these:

- a typed group (CONH2, NMe3+, N(CH3)3+, CO2Me and the rest), which the floor never reads;
- literal text with no implicit hydrogens to place;
- a typed hydride (NH3+, OH-, 13CH3-, 15NH2+ and the rest) whose drawn place already keeps every bond above its floor
  in each layout it has.

A second check compared the full label plans with and without the floor (text, anchor, anchor position and runs) over the
same corpus. They were identical too.

Regenerated again after the floor was changed to judge each place by the finished plan: byte-identical, and the same
full-plan comparison over the corpus again found no difference.
