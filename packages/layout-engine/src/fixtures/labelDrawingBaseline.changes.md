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

## Plain-atom labels added for the bond floor (P1 of 1.2.7)

The corpus above found no change only because every one of its atoms carries typed text. Labels drawn from plain atoms, as
a pasted SMILES draws them, were not covered, and that is where the floor moves letters: four app tests failed on such
drawings (H2N-NH2, HO-NH2 and H2N-CH3 pasted, and a pyrrole N-H with a + mark during a tilt) while this corpus stayed
byte-identical.

The fixture gains a `plain` section, written after `entries`; `commit` and every line of `entries` are byte-identical
(regenerated with `pnpm -s exec tsx packages/layout-engine/scripts/generateLabelDrawingBaseline.ts --plain-before <file>`
and compared). Each of its 13 molecules (`BASELINE_PLAIN_CASES`) is built as a paste draws it, element atoms with no
typed text and implicit hydrogens, and records every label it draws (text, anchor, and each run's offset from its atom):

- `before`: the drawing of `d0a222253`, the base of P1, printed there with `--print-plain` (the base's `src/index.ts`
  in place of this one's; nothing else the drawing reads differs). Never regenerated.
- `now`: the drawing of the code under test, checked by `tools/bond-visibility/plainAtomLabels.test.ts` together with
  the exact list of cases whose drawing the floor changes.

**Changed drawings: 7 of 13**, each only in where a label's letters stand (same atoms, same text):

| Case | Before P1 | Now |
|---|---|---|
| NN, pasted (22 px bond) | NH2 centred | NH2 with its N on the atom, H2 after it |
| NO, pasted | NH2 centred | NH2, N on the atom |
| OO, pasted | OH centred | OH, O on the atom |
| NC, 14 px bond | NH2 centred | NH2, N on the atom |
| c1cc[nH]c1, tilted (bonds at the N foreshortened) | NH centred | NH, N on the atom |
| CC, C+ in the label, 36 px | CH2+ centred | CH2+, C on the atom |
| C[NH3+], 36 px | NH3+ centred | NH3+, N on the atom |

Unchanged: NC pasted, NC on a 16 px bond and pyrrole as pasted (their bonds keep the floor where they are), NO on a 14 px
bond (no place keeps its floor, so nothing moves), and the two labels whose charge a separate mark draws (the tilted
pyrrole with a + mark on its N, and a CH2 with a + mark at 36 px). The floor does not move a label whose charge or
radical a separate mark draws (`markCharge`, `markRadicals`): the mark was placed beside the letters drawn before the
floor, the label plan cannot see where it is, and letters moved onto it make it give way and jump, in a tilt's preview
as on a commit. Before that rule the floor changed those two as well (9 of 13).
