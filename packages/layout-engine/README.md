# @chemdraft/layout-engine

Owns page and object layout operations such as align, distribute, group, rotate, flip, z-order, guides, and page sizing.

`textLayout.ts` wraps resized fixed-width text using the shared font/script metrics. Canvas, live
SVG edit preview, export, text sizing and page-fit bounds share the resulting lines. Automatic text
and attached reaction conditions keep authored newlines. Source text and span formatting are preserved.

`textVisualBoundsForPageFit` measures both a text object's stored frame and the explicit lines SVG
paints beyond that frame, using the shared font/script metrics, alignment and original rotation
pivot. The desktop uses it before a page-enlargement question. The existing arrangement helper
continues to measure the stored frame; neither helper changes text or document geometry.

It also owns pure molecule-growth geometry helpers used by drawing tools, such as planning the next bonded atom position from an existing native molecule graph. The desktop app may consume these plans, but document mutation remains in `chem-core` patches and app workflow code.

Canvas and export derive an automatic ring double bond's secondary stroke from the ring interior.
Spin preview, Spin release, native rotations and flips, atom dragging, and full and partial Clean Up
revalidate stored offsets against their final coordinates. A moved ring replaces an imported
position that would straddle the bond axis or draw outward. A position explicitly chosen in
ChemDraft retains its relation to the ring if the ring's winding changes. Older documents have
no position provenance. Their Center positions are preserved. Full Clean Up repairs outward
imported or provenance-less Left and Right offsets even when the ring stays in place.

`src/labelGrammar.ts` is the one atom-label grammar: what a label's text means (an element, one heavy
atom spelled with its hydrogens, a template-library abbreviation or an element carrying them, a
placeholder, a bare formula, or unrecognized text), which atom of a group its bonds reach, and the
valence tables the reading needs. It is pure text in, reading out, so the drawn label can place a
group by the same reading the chemistry uses. `@chemdraft/document-workflow-core` re-exports it and
keeps what is built on it (valence verdicts, validation, expansion); it must not carry a copy.

Hover typing uses `nativeHoverAtomLabelCompletion` and `nativeHoverAtomLabelCanContinue` against
the same grammar and abbreviation table. Lowercase keys can finish known labels such as NO2,
OMe and OBn. An implicit first capital never makes `n,o` the element No: that pending text is
invalid until completed. The ordinary label grammar still accepts explicitly entered element
symbols, and the hover helpers do not change imported labels.

A group label is drawn the way round its bond reads, with the atom it bonds to on the atom
(`nativeGroupLabelDisplay`, `atomDisplayLabelPlacement`): "OMe" with its O on the atom, drawn "MeO"
with its bond on the right, but only when the turned text reads as the same group. `AtomLabelPlan`
carries the anchor, and bond clipping, the CLI's bounds and SVG/PDF export lay the label out from it;
the Spin 3D overlay applies the same rule each frame to its projected bonds
(`nonElementAtomLabelPlacement`). Display only; under an explicit label alignment the old centred
layout stays.

A label the program does not read as a group ("N(CH3)2", "CONH2"), centred on an atom with one bond in regular upright
Arial or Helvetica, lies over that bond, so its end runs on toward the letters until 45% of the bond is drawn, the whole
line, edges too, staying a quarter line width clear of the program's rounded letter shapes (real letters can come a little
closer). Level bonds, bold and italic letters, other typefaces and every other label are cut as usual.

An element label's implicit hydrogens on an atom with two or more bonds go where no bond ends at them
(`hydrogenSideAnchor`, read from the letters' ink): the centered "NH" where it is clear, else the element
on its atom with the H to its right or to its left (of those that clear the bonds, the farther from them, right where they
are even), else on a line of its own below or above it (likewise, below where they are even). A place that clears the bonds
always beats one that does not. Each line a bond draws counts, the second line of a double bond too, on the side its record
names or the one the drawing chooses (the ring's interior, or centered), which is found from the resolution's atoms, once,
and only where such a label stands on such a bond. A mass number stops a bond, but a bond is near the element only where it
is near the element's own letters (`AtomLabelAnchor.massNumber`, set on the element's own label only: a group label that begins
with a mass number keeps its centered layout). The label's text stays "NH"; only the label's `AtomLabelAnchor` changes
(`hydrogens` too, where the H goes to its left or on a line of its own), which the page, the exports and Spin 3D share. A label
typed with the text tool as one element with its own hydrogens and nothing else ("NH", "HN", "NH2+") is drawn the same way,
as the element label with the same letters (the three rules below too), so a typed "HN" may read "NH"; the stored label stays as
typed. On one bond or none without a hydrogen bond, and for every other typed label, the layout is as it was.
At a file's text position (`labelOffset`), zero included, an element label's H moves only where it also gets a click area
(`nativeAtomLabelHydrogensHitBoxes`): the label has no mass number, its atom has at least one ordinary bond, and its letter's ink
holds the atom (read without the depth cue, by the layout and the click area alike). Any other keeps the file's text, order and
place, a water with only a hydrogen bond too. A typed label with such an offset keeps its old layout and click behavior instead
of taking the typed-element path.

Three more rules sit on top of that one, each display only. (1) The H points to the acceptor of a hydrogen bond
(`hydrogenBondSideAnchor`, owner decision 2026-12-23, replacing "a hydrogen bond counts as a bond"): where an end of a bond of
order `hydrogen` has an H to give (an element label that draws implicit hydrogens, or a label typed as one heavy element with
hydrogens; one it cannot tell, such as `CO2H`, counts as having one) and its partner has none, the giving atom takes the place
where no ordinary bond ends at the H, and of those the one where the most dashed lines end at it (every acceptor counts; with
two it takes the place that serves both, else the one that serves most). No ordinary bond ever ends at an H while a place exists
where none does. A water or an ammonium with no bond of its own is a giver too: its H turns to its acceptor, the label reading
"OH2" or "NH4+" there (it keeps the layout it had where it has no acceptor). A hydrogen bond between two ends that both have an H
is left out, and the dative and dashed single bonds keep the old rule. A place that would leave less of the dashed line than two
dashes and a gap is out where another allowed place, or the centered label, leaves more. (2) The H does not land on a bond that
is not its own: foreign lines and other atoms' letters come first, and a place whose H ink meets more of them than the centered
label's does is out, whatever else it would give; among the rest the order above holds. A foreign line is read at its plain
width (`bondStrokeWidthPx`), never its depth cue, so the Spin 3D overlay, whose projected bonds carry none, and the flattened
page it becomes plan the same label; only the bonds and labels within three em of the atom are read. (3) A lone pair put beside
such an H stays within the distance the atom keeps its marks at: where clearing the label would push it past that along one ray,
it takes the nearest clear direction of the same gap, turned in 5 degree steps; where that gap has none, the other gaps are
searched the same way, then every direction, and only then does the pair stand as far out as the label needs. A direction is
clear of the molecule's own ink, of every other molecule's, and of the marks already there, as for the other mark tools. The
limit applies only to a label that draws an H. (4) A press of the bond tool on the drawn H of such a giver reaches the atom: the
"middle of a bond between two labels stays the bond's" rule is for a bond whose middle can be seen, so for a hydrogen bond
the letter wins and the bond stays clickable on its dashes. That rule has two forms. The drawing tools use
`nativeBondKeepsMiddleAt`: a 3 px zone at the bond's middle (within the bond's hit radius of its line) stays the bond's even
under a label's box, because otherwise a bond between two close labels (NH3-BH3) could not be clicked at all; the label keeps
everything outside that zone. The four selection tools (Select, Lasso, Direct Edit, Eraser) use `nativeBondKeepsBareMiddleAt`,
which narrows it: the 3 px zone is the bond's under a box, and on blank paper a bond claims a point only within its normal hit
distance and only where the nearest part of its own line is not under a label's box. Blank paper beside a covered part of the
line takes nothing, since nothing of the bond shows there.

Known limit: where an atom has three ordinary bonds (a trimethylammonium N-H+) no place is free, so at some angles one bond
still ends a little nearer the H than the element, because the places that keep every bond away from the H do not exist; the
rules above then take the place where the bonds come least near, of those that keep off foreign lines and letters.

The charge sign of such a label follows two more rules, both display only. (1) Where the H stands left of the element or on a
line of its own (`AtomLabelAnchor.hydrogens`), the sign goes by one rule (`elementChargeRunClearOfBonds`, its `hydrogens`, set by
`hydrogenSideChargeRun`). The candidates are the bare element's four places (raised, then lowered, after the letters; raised, then
lowered, before them), each at the least move that clears every bond and the ink of the H and its count, and allowed the rise or drop
that takes it clear of the letters' top or bottom by 0.06 em (at most 0.1 em past the usual 0.4); and two more, straight over and
straight under the element's letters, centered on them. Each of those two is taken at the first move, in the order of
`signPlaceOverOrUnderLetters`, that clears the bonds and keeps 0.06 em from other labels' ink: no move; then, in steps of 0.025 em, a
rise or drop away from the letters of up to 0.4 em, alone and together with a move across of up to 0.2 em to either side (the
farthest to the left first; no move across without one away). A candidate that does not keep every bond's gap, comes within 0.06 em of
another label's ink, or touches the letters is dropped; then so is one whose ink's middle is not nearer the element's letters (their
ink box) than every H letter's and count digit's ink box, so a "+" never reads as an H's. Of the rest the sign takes the one
nearest the element's letters (the gap between the ink boxes), and of those within 0.1 em of that gap the first in the order given
(`HYDROGEN_SIDE_SIGN_EQUAL_EM`), the two over and under the letters last. Where no candidate is left, the places of a bare
element's sign (`elementChargeRunClearOfBonds`) decide as before. The sign of a label whose H was not moved clear of its bonds, and a
label without a sign, are not read by this rule and keep their place. (2) The sign counts for foreign ink as the H does: a
place whose sign lies on more lines of other bonds or letters of other atoms than the centered label's sign does is out, and
the next place the tiers allow is taken, else the centered label. The sign's place is read only for a charged label and only
where such ink is near, from the resolution alone (`hydrogenSideSignInk`), and a line is on the sign only where it overlaps the
sign's glyph shapes, not the box around them.

`src/labelBackgrounds.ts` holds the opaque areas behind atom labels of an annotated structure (`atomLabelBackgrounds`),
the stretches of a bond line they cover (`backgroundInterval`, `backgroundReach`, `visibleIntervals`) and `vertexScale`, so a
figure draws the bond ends the layout measured. The NMR Prediction window imports them; it keeps no copy.

`src/valence.ts` is the one implementation of how many bonds an atom uses: the element table,
`nativeAtomValenceForCharge`, `nativeOpenValenceCount` (that valence less the bonds and radicals an atom
has: the one place the subtraction is written; P and S fill to the smallest of RDKit's allowed valences
they have not passed, 3 or 5 for neutral P and 2, 4 or 6 for neutral S, so (EtO)2P=O draws and counts a
P–H). `src/atomOpenValence.ts` holds `nativeAtomOpenValenceCount`, the same count for an atom of a
molecule, which `atomDerivedHydrogenCount` and every other caller with an atom call: a P or S is filled
past the octet only when every atom bonded to it is known to be no metal and it gives no dative bond
(Ph3P–Pd is P, not PH, and so is a P on a label the app cannot read, or on a condensed formula with a metal in
it). `valence.ts` also
has `nativeBondOrderResolution`, which replaces each aromatic bond (MOL type 4, CDXML Order=1.5) with its
Kekulé order once per molecule. The drawn atom label, the stored formula, the valence badge, the growth
hotkeys and the native SMILES writer all count through it, so a label and the formula beside it cannot disagree. `@chemdraft/document-workflow-core`
re-exports these functions; it must not carry a copy (AGENTS.md §5.26). An aromatic ring with no
Kekulé pattern is counted as single bonds — what the SMILES writer writes — and its atoms are
reported in `unresolvedAtomIds`, which the valence check turns into a badge. So is an aromatic bond
in a ring that is otherwise saturated: it is not aromatic, and is never promoted to a double bond.

Aromatic bonds do not say whether a ring N is pyridine-type (no H) or pyrrole-type (N–H). Whatever
the source states decides it — an explicit H atom, a stated `hydrogenCount` (CDXML NumHydrogens), a
typed literal label, a charge, or a dative bond to a metal. Import hints expire when that atom's
bonds, element or charge are edited. With those constraints, the resolver first computes the
maximum-matching neutral closed-shell reading's total H count.

Owner rule (2026-09-27): on each nitrogen with no stated H or role information, extra N–H may be
inferred only in a **five-membered ring** needing its lone pair for aromaticity. Stated information
constrains only its own atom: a carbon's stated H, another nitrogen's charge or literal label, or an
explicit H elsewhere in the ring system never disables inference or badges on unstated N. Among closed-shell
assignments restricted to those sites, prefer a 4n+2 conjugated system, then aromatic five-rings,
then fewer H. The system criterion gives porphine C20H14N4 and phthalocyanine C32H18N8 (two inner
N–H), rather than hydrogenating all four inner nitrogens. No six- or larger-ring N can acquire H
from this preference; diazapyrene and the diaza-dibenzocyclooctene sweep retain minimum-H matching.
The whole-system 4n+2 preference is retained for porphine. Its known cost, measured in review, is
dipyrrolo-biphenylene (`c1c5cncc5c2c3cc5cncc5cc3c2c1`): it reads **C16H8N2**, badged, even though
C16H10N2 is closed-shell. The preference declines both five-ring N–H on that 4n core.
A second cost is the fused imidazolone-pyrrole `O=c1nc2ccnc2n1`: it reads **C5H5N3O** (three ring
N–H) although the minimum-H reading C5H3N3O is equally closed-shell. Whenever the 4n+2 criterion
chooses between closed-shell readings with different H counts, the nitrogens those readings disagree
on (here the two imidazolone N) are reported as **guessed**, not uniquely inferred, so they stay
badged and Spin 3D prefetch does not treat the choice as certain.

If the rule conflicts with closure, the closed-shell reading wins and is badged. Unhinted guanine
and xanthine read **two H short** of the natural products: C5H3N5O / C5H2N4O2, both badged, versus
C5H5N5O / C5H4N4O2. Their additional six-ring amide N–H cannot be inferred under the owner's rule;
stating those H restores their formulas. Declined five-ring N–H sites are badged consistently in
guanine, hypoxanthine and xanthine, including when the resolver takes a closed-shell fallback.
Xanthine does retain one six-ring N–H: the nitrogen between its two carbonyl carbons cannot take a
double bond, so closure requires that H. It is badged as the explicit closed-shell exception.

Among placements at that fixed count, local circuits and ring membership rank the candidates.
Every inferred or declined N–H is reported in `inferredHydrogenAtomIds`, even if uniquely placed.
`guessedHydrogenAtomIds` is its uncertain subset: differing atoms in tied arrangements, declined
five-ring H, nitrogens whose H the 4n+2 preference decided against a closed-shell reading with a
different H count, and bounded-search fallbacks. A unique inferred placement keeps its canvas badge but
permits Spin 3D prefetch and adds no guessed-H Spin status. All inferred sites use
`chemistry.aromatic_tautomer_guessed`: the existing badge
already describes an uncertain per-atom H count, including choosing between zero and one H;
its explanation does not claim that the molecular H count was supplied. Every feasibility question is a perfect-matching
test (Edmonds' blossom algorithm); exhaustive comparison is capped at ten open nitrogens per ring
system. Independent local constraints can settle larger systems exactly. Other large systems use
an explicitly badged maximum-matching fallback, and above forty flexible N
the baseline matching is used directly. `kekuleSearchWorkForTesting` counts matching work.
Stated counts that conflict with resolved valence produce a warning naming the atom and count.

MOL serialization takes the resolved order map as a required argument. Unlike formula/SMILES
fallback counting, a MOL bond left unresolved stays type 4 (aromatic), with one returned warning per
ring system; it must never silently become single.

`nativeBondOrderResolution` also indexes bond usage, incident bonds and atoms. Label planning and
metadata/validation batches pass this single snapshot through each atom, avoiding per-atom full
graph scans and cache validation. Work-count tests include those reads, not just matching work.

`src/testing.ts` (`@chemdraft/layout-engine/testing`) carries the aromatic fixtures of record —
benzene through quinolin-2(1H)-one, each written both with aromatic bonds and as a Kekulé structure —
plus `testMoleculeFromSmiles` (a test-only reader whose bare lowercase `n` does not state its hydrogen count, as a
type-4 bond does not), and `porphyrinoid` / `fusedPyrroleLadder` builders.

Layout must not change chemical identity.

`planObjectAlignment` and `planObjectDistribution` plan translations from unit bounds.
The caller supplies each molecule and its selected explicit electron marks as one unit;
`combinedLayoutBounds` includes their annotation offsets without changing molecular geometry.

A charge mark placed beside an atom (the charge tool, `nativeChargePlacementPointForAtom`) or moved
clear of a new bond (`electronMarksClearingNewNeighbors`) must say which atom it belongs to: its centre
is nearer its own atom than any other atom on the page (every molecule, not only its own) by
`electronMarkOwnLeadMarginPx`, a quarter of the atom's
drawn bond length (`electronMarkOwnLeadBondFraction`, 5.5 px at 22 px bonds). Where the usual spot falls
short (a ring atom that already has a group, where the bond-growth slot is as near the group as the
atom), the mark moves in between the atom's bonds until it leads by the margin, its drawn ink
(`electronMarkInkRadius`) clear of every bond's drawn ink at full width and every label. A bare atom
keeps its spot except where the old sign, drawn kept on the page, met its own label: a bare carbon at
a page edge then moves (one at (300, 4) on a 792 x 612 page moved from (319.05, 9), where its sign
met the carbon's label, to (316.97, 20.97)). No spot, the charge tool's or clearing's,
lies farther from its owning atom than `electronMarkPlacementReachPx`: the radius within which commit
normalization still gives the mark to that atom (`electronMarkAssociationRadiusPx`, 1.15 bond lengths
and never less than 25.3 px, the larger of the default style's and the molecule's own bond length),
less a 0.5 px safety margin (`electronMarkAssociationSafetyMarginPx`), 24.8 px at the default style.
Farther out the mark would float at commit and leave its atom neutral. Where no spot within that reach
is clear by label ink boxes, the charge tool takes one clear of every label by glyph ink (and of bonds,
atoms and ring interiors); failing that, the scored spot where it lies within the reach, even on a label
(a ring atom at a page edge whose open side is off the page: the spots that cleared the label there lay
28.5 to 34 px out, where the sign floated); failing that (a page corner beside another mark), the best
spot within the reach by lead, even one that touches the drawing or another mark (the least overlap
first). Never one beyond it. Clearing never moves a mark past the reach: at a spiro centre, where no spot
within it keeps an 18 px frame off the new bonds, a charge takes the spot whose ink is clear of the whole
graph (in a 60° gap between the rings, nearer a neighbour, so anchored explicitly) rather than sit inside
a ring; a mark with no such place keeps its position. The charge
tool keeps its sign off other molecules' labels, and the page index (`ElectronMarkPlacementIndex`) gives
the same point as the object list, bit for bit, except past the index's scoring cap (a November 2026
bound that predates this rule): where more than 256 scored marks sit in the cells around one candidate,
the index selects the first 256 of them in page order, scores only those by distance, and counts the
rest as far, so a nearer mark later in page order can be counted as far and the index's point and the
list's can differ. Ordinary charge placement scores only charge marks, so only charges count toward
the cap; radical dots count too only where radical placement scores them. An atom drawn with a label
keeps the sign's ink 1 px off it, which in a 120° gap can hold the lead short of the margin; the clear
spot with the largest lead is then taken, never a spot that ties with a neighbour (within 0.5 px). The
charge tool places its sign before the charge is applied, so it judges labels on the molecule as drawn
with the charge it applies (the optional `sign` argument: +1 when omitted; a ring carbon with a group then
draws its "C", a terminal N its NH3, and a radical ion's dot changes the hydrogens), and measures the sign
at its own size (a circled 2+ reaches 8.31 px, a +1 6.51 px). Every spot, the scored one included, keeps
the sign's ink 1 px off every label by its glyph ink (each glyph's ink box, its corners rounded to its
outline), where the sign is drawn (kept on the page). When no spot clear of the drawing leads by the
margin at the usual radius, a wider search (every 5°, a quarter bond to one and a half bonds, then to
three where none of those leads, each only within the reach above) takes the clear spot with the largest lead (about 4 to 5 px on a
benzene or cyclohexane with a group; 5.3 px on Et3NH+). A tie, or a spot nearer a neighbour, is returned
only when no clear spot round the atom leads, and a spot on a label only when nothing round it is clear.
A crowded atom's scored spot that leads (by less than the margin) and meets no label stays as scored.
Clearing also tests each new bond's full
drawn width, and never moves a mark onto a label or another molecule. After a bond closes a ring, `atomIdsOnRingsClosedByNewBonds` names every atom on
every smallest ring it closed (a diagonal across a four-membered ring closes two triangles: all four
atoms), so the marks of an atom that gained no bond can be cleared out of the ring too. Tied rings can
number 2^k (k diamonds in a row), so they are never listed: a mark is inside a new ring when a ray from
its centre crosses some shortest path's ring an odd number of times, carried as a parity over the graph
of shortest paths, so every tied ring counts, whatever the atom ids, in time linear in that graph and
without recursion. Each distinct graph is stored once, keyed by its bonds (never by "|"-joined ids,
which ids containing "|" could make collide): a ring with many of its bonds added in one edit keeps
one graph, not one per bond. File import recognises a legacy radical dot at the charge tool's old slot
(`nativeLegacyChargeSlotPointForAtom`: the scored spot, judged by its own molecule), not the current
charge-tool spot, so a separate molecule beside the dot does not change its standing. Label ink is
planned once per molecule, and only when a label is near; grid cells that cannot be counted exactly
(coordinates near 1e18 px) are read without the grid, never looped over. A radical dot's first placement is
unchanged (the scored slot, unchecked), except where its atom, drawn with the dot, writes its hydrogens clear of its bonds
(`hydrogenSideAnchor`) and the slot is on their ink: the dot is then placed as the charge tool places its sign, which predicts
its atom's label the same way (`moleculeWithMarkCharge`). A radical dot or lone pair moved by clearing keeps its frame off the
new bonds as before. A charge that stands
no nearer its own atom than a new atom is moved too when its atom writes its hydrogens clear of its bonds
(`hydrogenSideAnchor`): the sign the charge tool put beside that H, where the added group now goes. No other mark is.
`electronMarksClearingNewStructure` clears several atoms of one edit in one call (each atom's mark ids,
in order): the new atoms, bonds and rings, the drawn ink and the atom positions are gathered once, and
the ring perception `atomIdsOnRingsClosedByNewBonds` made is reused, so closing a 160-atom ring with a
mark on every eighth atom reads each atom a bounded number of times. The reach is checked, and its bound
searched, with `electronMarkReachRoundingPx` (1e-6 px) to spare, so a bound on the half-pixel grid of a
turned molecule (25 px read as 25.00000000000003 px) is not refused. With a `mark` (a direct transfer,
clearing), `nativeChargePlacementPointForAtom` returns the centre read back from the frame clamped onto
the page (`electronMarkFrameOnPage`), the centre it judged, so a caller storing `point - frame / 2`
stores that spot; the charge tool and import clamp it themselves. Import drawing a missing charge passes
`sign.alreadyCounted`: the atom stores the charge, so its label is judged as drawn, never with the charge
added again. After a relabel, `electronMarksKeptOffRelabelledAtom` turns the relabelled atom's own marks
that now meet its label, at the same distance, to the nearest spot on the page, within the association
radius, clear of the drawing and off every other mark; with none, a mark stays. Rotate and Flip carry
marks rigidly.

Reaction builders may store explicit editable NaOH, MgBr and H2O atom labels.
The ordinary abbreviation/spelled-label grammar expands them for chemistry; a drawn label is
one selectable atom, with no invisible atoms or bonds behind it. Only NaOH with explicit
`schemeAbbreviation: "NaOH"` metadata expands to [Na+].[OH-]; typed NaOH stays a formula placeholder.
Ordinary expanded molecules keep their individual atom and bond rendering.

Wavy single bonds use a tapered sinusoidal cubic path, with amplitude and wavelength tied to the
stroke width and bond length. The shared SVG plan owns label trimming and crossing gaps, including
effect/sketch paths; canvas, SVG, PDF and resvg PNG all consume that geometry.

Unknown-order bonds render as separated round dots in the shared canvas/SVG plan (also used by
PDF), using only the bond's stroke colour. This mandatory display takes precedence over retained
bond display styles and remains visible with query indicators off or sketch effects on. It does
not resolve the order or change the stored chemistry.

Bold bonds use filled bands from `src/boldBonds.ts`, shared by the canvas, SVG/PDF and clipboard
images. `BoldBondStyle` sizes a band as `max(1.8 * lineWidth, min(3.4 * lineWidth,
0.135 * bondLength))`: 3.6/22 units (16.36% of bond length) for the default Synthetic preset,
2.592/19.2 (13.5%) for ACS 1996-style. Ring bands grow inward. Each end is one straight miter cut
between the inner/inner and outer/outer edge intersections with the same-ring neighbor; an
exocyclic substituent never clips the band. Neighbor strokes reach the outer miter corner so
their butt ends cannot leave a notch. Chain bands are centered and join one neighbor per end.
Adjacent bold ring bands share one cached cut from their actual rendered edges, including any
outward shift needed to clear a double bond's pi line; reversed bonds reuse the same cut.
Terminal, label-trimmed, crossing-cut and degenerate/overlong-miter ends are square.
A bold double's pi line retains exactly the normal double's position, stroke width and inset.
If inward growth would leave less than `BoldBondStyle.clearGapRatio` (1) normal line width
of white space, the band grows partly outward, with both edges still mitered to its neighbors.
Effects and Sketch trace that same plan.
Preset `bondBoldWidthPx` values still set wedge dimensions; bold ink substitutes this sizing rule for
those historical defaults (also after uniform scaling). Custom molecule widths and explicit
`bondBoldWidths` overrides remain authoritative. No document or chemical fields are rewritten.

`DocumentStylePreset` and `DocumentTextStyle` are native style data in `@chemdraft/chem-core`.
`DocumentStyleScale` and point conversion stay here in `src/documentStyle.ts`. Document-style coordinates
use 22 units per bond; the physical scale is 14.4/22 pt per unit. ACS 1996 and RSC publisher presets instead use
page units at 4/3 unit per point (ACS bonds are 19.2 units = 14.4 pt). Canvas plans and exporters use those same dimensions,
including the explicit bold/wedge width; export-engine wraps cropped SVG content in one scale
transform and writes its root dimensions and viewBox in points. CLI fitting remains the default. Labels and text use the Arial, Helvetica, sans-serif font stack.
`scalePageGeometry` scales every object frame, atom, arrow endpoint/control point, graphic geometry,
text position and explicit text size, and page dimensions together. Molecule colours, appearance
toggles remain unchanged; pixel-valued molecule styles, per-atom/per-bond maps and visual-effect
dimensions scale with the page.

## Selection arrangement

`planObjectArrangement` plans translation-only Circle, Oval, Grid, Row and Column layouts.
Grid supports left, centered and right alignment of incomplete rows. Visible label bounds and
ring-system anchors reserve space for asymmetric molecules without altering molecular geometry.
It accepts an optional page frame and refuses layouts that cannot fit without scaling.
With a page frame, default Row/Column gaps tighten from 48 to no less than 12 document pixels
when necessary to fit. Explicit `gap` values remain fixed; molecule dimensions never change.
`textVisualBoundsForArrangement` measures rotated caption frames around the same pivot as SVG
text rendering, so grouped captions participate in layout clearance and page-fit checks.

## Tables

`planTableLayout` measures native tables without a DOM, including rich-text scripts, decimal tabs,
captions, footnotes and horizontal or grid rules. Cells do not wrap; fixed columns allow overflow.
`planTableObjectSvg` feeds the shared page SVG plan, and `tableVisualBoundsForArrangement` includes
the notes, overflow and rotation around the same stored-frame pivot as SVG rendering.
Interaction, selection and arrangement use these visual bounds. Layout, SVG and bounds are cached
by immutable table object identity; SVG roots also key on layer index and share their cell fragments.
Replace the table object when editing it. `tableCellElementId` supplies the shared canvas/SVG cell ID.

`textMetrics.generated.ts` contains only derived Helvetica regular/bold, Times regular/bold/italic/bold italic, Courier and Symbol Greek/arrow
advance widths. Regenerate it with
`node packages/layout-engine/scripts/generate-text-metrics.mjs <Adobe Core 14 AFM directory>`
from the repository root. The generator verifies the oblique widths, retains Adobe's notices and
permission paragraph verbatim, and records the modification. Do not add the source AFM files.


Native text sizing uses `measureNativeTextSpanLineWidth`: the larger of the previous whole-line
character-factor estimate and the corrected Core14 advance width, with per-span bold/italic,
font sizes, letter spacing and the renderer's parent-size script scale. Letter spacing is counted
after **every character, including the last** (also across spans); the last character contributes
`max(0, spacing)` so negative tracking cannot narrow the previous metric estimate. Both automatic box sizing in document-workflow-core and the transient editor frame use
this result. Stored document frames are never remeasured merely by loading, normalizing or reopening.

### Font advance ceilings

Atom-label collision boxes use the declared family's reference metrics: Helvetica for the
Arial/Helvetica/sans-serif stack, Courier for named monospace stacks, and padded bounds for
unrecognized families. They do not measure the host's resolved fallback font. Tests use independent
Core14 AFM ink (`src/atomLabelInk.fixture.ts`) for enclosure assertions; Resvg's host-selected
font still exercises real rendering and visible label distances. Do not widen these boxes to
accommodate a CI font substitution: they also drive cleanup ranking and electron-mark placement.

The shipped commands in `apps/desktop/src/commands.ts` offer Arial/Helvetica/sans-serif,
Times New Roman/Times/serif, Courier New/Courier/monospace and Georgia/serif. The fallback menus in
`systemFonts.ts` and `ToolPalette.tsx` offer the same aliases; the native menu additionally lists
arbitrary installed families. Core14 is only an approximation for these real fonts: even Arial's
C is 1479/2048 = **0.72216796875 em**, slightly above Helvetica AFM's 0.722 em.

`nativeFontCeilings.generated.ts` is a **per-glyph conservative mapping**, not a scale inferred
from a sample word. For every covered code point and each of regular/bold/italic/bold italic,
take the maximum of its Core14 advance and the real family's `hmtx` advance divided by `head.unitsPerEm`.
Arial/Helvetica, Times New Roman/Times and Courier New/Courier each also take the maximum of the
two real families. When a real advance exceeds Core14, round it **up to the next 0.001 em**.
This covers punctuation, Latin accents, Greek and arrows as well as letters. For example, a
scale based only on Georgia H/Times H = 0.81494140625/0.722 ≈ 1.129 misses Georgia's `|`,
which is 0.375 em versus Times AFM's 0.2 em (ratio **1.875**).

| Families | Core14 base | Real source files, under `/System/Library/Fonts/` | Example real → reserved em |
| --- | --- | --- | --- |
| Arial, Helvetica | Helvetica regular/bold | `Supplemental/Arial{, Bold, Italic, Bold Italic}.ttf` (head revisions 5.01/5.00); named Helvetica regular/bold/oblique/bold oblique faces of `Helvetica.ttc` | C 0.72216796875 → 0.723; bold A 0.72216796875 → 0.723 |
| Times New Roman, Times | Corresponding Times face | `Supplemental/Times New Roman{, Bold, Italic, Bold Italic}.ttf` (5.01/5.00); named Times Roman/bold/italic/bold italic faces of `Times.ttc` | macron 0.5 → 0.5, versus AFM 0.333 |
| Courier New, Courier | Courier | `Supplemental/Courier New{, Bold, Italic, Bold Italic}.ttf` (5.00); named Courier regular/bold/oblique/bold oblique faces of `Courier.ttc` | Latin cell 0.60009765625 → 0.601; individual Greek advances can be wider |
| Georgia | Corresponding Times face plus Georgia ceiling | `Supplemental/Georgia{, Bold, Italic, Bold Italic}.ttf` (5.00) | H regular/italic 1669/2048 = 0.81494140625 → 0.815; bold/bold italic 1870/2048 = 0.9130859375 → 0.914; bold macron 0.703125 → 0.704 |
| Other installed families, including Helvetica Neue, Menlo, Monaco, Consolas; all generic CSS families | Maximum of the four corrected family groups, **per character and style** | The same sources above; no assumed generic face | Regular C .723, i .601, H .815, W .976 em; bold W 1.127 em |
| Otherwise uncovered code points | Chemistry table below, then **1.0 em** | Same offline sources when a glyph exists; 1 em is a sizing policy, not a measured bound | Test-tube emoji 1 em |

Sources were audited on the macOS authoring host on 2026-11-01. These are Microsoft-supplied font
metrics for the named Windows families plus Apple's bundled Helvetica/Times/Courier; Windows font
versions and real WebView2 layout still need hands-on verification. The OpenType definitions of
[`hmtx`](https://learn.microsoft.com/en-us/typography/opentype/spec/hmtx),
[`head`](https://learn.microsoft.com/en-us/typography/opentype/spec/head) and
[`cmap`](https://learn.microsoft.com/en-us/typography/opentype/spec/cmap) specify the source fields;
[`name`](https://learn.microsoft.com/en-us/typography/opentype/spec/name) defines face identification.
Reproduce the covered-glyph mappings with
`node packages/layout-engine/scripts/generate-native-font-ceilings.mjs /System/Library/Fonts`.
The generator selects every TTF/TTC face by OpenType PostScript name (name ID 6), rejecting missing
or duplicate matches; it never assumes collection order. Corrections cover the union of **every**
tabulated Core14 face's characters, not just Helvetica's character set.
The generator reads files **offline only**; application and headless callers import numbers and
never read host font files. No font files/outlines are redistributed. The Core14 source and notice
remain in `textMetrics.generated.ts`.

An unknown first family in a CSS stack is never skipped: it may actually be installed. Its per-character
maximum is at least the corrected Helvetica width without a flat reservation for ordinary text.
Generic `sans-serif`, `serif`, `monospace` and other generic families follow this rule because their
resolved face is not fixed. This is not an absolute bound for arbitrary installed fonts or shaping
(a custom font can have any advance). This deterministic measurement is
not a shaping engine. Missing-glyph substitution and browser rasterization require real-app checks.

`chemistryAdvanceCeilings` records a small fallback table in the same generated file, with separate
regular/bold/italic/bold italic maps. For each character it takes the largest available `hmtx` advance
across Arial, Helvetica, Times New Roman, Times, Courier New, Courier and Georgia in that style,
plus the existing Core14 advance where present, rounded upward to 0.001 em. It covers
`→ ← ↔ ≡ ≈ ± × · ′ ″ ° ⁺ ⁻ ⁰ ¹ ² ³ ⁴ ⁵ ⁶ ⁷ ⁸ ⁹ ₀ ₁ ₂ ₃ ₄ ₅ ₆ ₇ ₈ ₉`,
Greek α–ω (including final sigma) and Α–Ω, `µ Å ‰`. For example, regular ≈ reserves .644 em,
≡/prime/superscript charges/subscript digits .601 em, and ‰ 1.206 em (bold italic 1.317 em).
The source files contain **no glyph for ⇌ or ⇄ in any of these faces**: the generator reports that
absence and those two characters explicitly use the **1.0 em uncovered-character policy**; no
measured advance is claimed for them. A named face uses its own covered advances first, then this
chemistry table, then 1 em. The unknown-family maximum uses the same fallback for uncovered characters.
These numeric tables are shared by desktop, CLI and MCP sizing, with no load/reopen remeasurement.

### Label glyph ink

Bonds to an atom label end the style's margin before each glyph's own ink (#655 b), not before its
advance box. For a regular upright label in the Arial/Helvetica stack, `labelGlyphInk.generated.ts`
gives every label character (A-Z, a-z, 0-9, `+`, `-`) an ink box in em from its pen position and
baseline, and a radius for each corner: the largest quarter circle that corner can be rounded by with
every point of the glyph's outline still inside. It is read from exactly two sources: the Core14
Helvetica AFM box (as `src/atomLabelInk.fixture.ts` transcribes it) and the outline of
Liberation Sans Regular 2.1.5 (SIL Open Font License 1.1; metric-compatible with Arial and Helvetica, the same
advance widths).
The box is the union of the two, rounded outward to 0.001 em; each radius is read from Liberation's
outline and rounded down to 0.001 em, so the rounded box holds Liberation's ink, and the AFM box within
its sides. Where the AFM box reaches past Liberation's ink (a capital's top: Helvetica's cap height is
0.718 em, Liberation's 0.688), that corner rounds a little (N's top corners by about 0.05 em).
`atomLabelRunClipShapes` places these at the renderer's pen positions and baseline, and
`bandReachIntoRoundedBox` clips a bond's band against them. A rounded box cannot follow a letter's
inner shape: a bond straight down into N's open middle still stops at the box, and S, whose waist is
narrower than its box, keeps a little more than the margin at its sides. Bold, italic, monospace,
handwritten and unknown families keep their run boxes (a round glyph in a bold label keeps the oval in
its advance).

The same file also gives `sansSerifLabelFontInk`: Liberation Sans's own ink box for each label
character, no AFM box merged. A charge sign is placed by it (`atomLabelChargeSignRaiseEm`): a `+`'s
ink centred 0.093 em below a capital N's ink top, a `-`'s 0.176 em below an O's (0.93 pt and 1.76 pt
at a 10 pt label), each by its own ink rather than one shared baseline. Across, a bare element's sign
("N+", "O-") starts its ink 0.124 em (`+`) or 0.069 em (`-`) past the right of its letter's ink
(`ATOM_LABEL_CHARGE_SIGN_INK_GAP_EM`: 1.24 pt and 0.69 pt at 10 pt). Where the only bonds reaching that
raised place after its letter are the atom's own bonds leaving up and to the right, the sign rises clear
of them if a rise alone does (as over such a bond leaving level), and otherwise stays there while each
such bond, clipped at the sign's ink plus the margin, stays clearly drawn: at least 1 pt, or two line
widths where that is more (`signOwnRisingBondMinimumDrawnPx`). Where that would leave less, and wherever any
other bond, such as another atom's bond passing by, reaches the place, the sign takes its places in order
(`elementChargeRunClearOfBonds`): lowered after its letter, then the two before it. A bond also keeps the
margin from a letter it only passes beside (one leaving "Ca" at 45 degrees, past the top of the "a").

Reproduce the table with
`node packages/layout-engine/scripts/generate-label-glyph-ink.mjs <path to LiberationSans-Regular.ttf>`.
The generator reads only that file and the AFM data in this package, looks up no system font, and runs
on any OS. It accepts exactly one file, pinned by SHA-256 and name-table version
(`76d04c18ea243f426b7de1f3ad208e927008f961dc5945e5aad352d0dfde8ee8`: `LiberationSans-Regular.ttf` of
Liberation Fonts 2.1.5, name-table version "Version 2.1.5", SIL Open Font License 1.1), and refuses any other.
The font is not in this repository: to rerun the generator, take `LiberationSans-Regular.ttf` from
Liberation Fonts 2.1.5 (upstream https://github.com/liberationfonts/liberation-fonts; the pinned copy is
the one LibreOffice bundles among its fonts, `truetype/LiberationSans-Regular.ttf`) and check its SHA-256
against the pin above. The generator emits numbers only, never outlines or font files, so only derived
numbers are shipped; it keeps the Adobe notice of the AFM boxes, and records the font's version, SHA-256
and licence in the generated header.

### Label press boxes

`nativeAtomLabelPressBoxes` reads each label as a press does, from the plans that draw it: the ink of every run (a
charge sign as the box it is hit by) and the blank that is the label's own, so that `atomLabelAtPoint` can tell a letter
from the blank beside it. The blank is the space between a label's first run and its last on the height of its letters
(`space`), and what hangs under a bracket or a y (`hanging`). A label whose hydrogens stand on a line of their own
(`AtomLabelAnchor.hydrogens` "below" or "above") is read as two lines: a mass number and a sign set a hair after the
element share the element's line, each line keeps the blank between its own first run and last, and between the lines
lies one box of its own, `gap`, from the element's ink to the H's and as wide as those two letters, no wider. A count or
a sign standing to one side faces no letter, so the page beside either letter stays the page. A hit says whether a letter
is drawn there (`AtomLabelHit.drawn`); on blank alone the app lets a bond the pointer has lit keep the click.

A charge sign's box is its run's whole layout box. Where the hydrogens were moved clear of the bonds (`hydrogenSideAnchor`)
the sign stands right beside a bond and that box has blank over the bond's line. On the sign's ink (`signInk`) a point is the
atom's; in that blank it is the bond's where the bond is nearer (`chargeSignBlankDistance` against `nativeBondLineDistance`:
the bond's path, or the second line of a multiple bond), for hover, selection, the eraser and the drawing tools alike. Every
other sign keeps its whole box.

### Editor allowance and alignment

Automatic editor chrome uses `max(stored width × scale, (measured content + 0.5) × scale + 4)` CSS px.
The 0.5 page-unit margin covers small metric/layout differences and scales with the text;
the 4 CSS px cover two 1 px borders, one caret pixel and one pixel for browser layout rounding.
Fixed-width/fixed-size boxes retain their authored editor width. Growing chrome preserves the
left/centre/right alignment anchor: move its left edge by 0/half/all of the growth and move the
rotation origin inside the frame by the same amount. The original rotation pivot therefore stays
fixed in page space, including on rotated old boxes. The document frame is untouched.

Reaction conditions attach to ordinary arrow shafts through arrowAttachmentFrame and
reactionConditionsFrame. Top follows the inside of curves and page top for straight arrows
(left for vertical arrows). reactionConditionsPlacement searches for clear space using actual
arrow ink and molecule outlines. resolveArrowAttachments keeps labels attached and retains manual
offsets after drags. withArrowAttachmentIds includes a parent arrow's conditions in lifecycle
operations. Canvas and exports share the resolved render plan; measured script baselines apply
only to attached conditions text, preserving the ordinary-text and table rendering path.

## Vector molecule models

`@chemdraft/layout-engine/model3d` exposes `layoutModel3D(input)`, `createModel3DProjection(input)`
and `cleanModel3DSettings(unknown)`. The layout returns plain SVG fragments in paint order,
page bounds including strokes and labels, and projected atoms from far to near. Use a distinct
`idPrefix` per model on a page. The renderer encodes prefixes as XML names.

`Model3DInput` takes atoms with string IDs, element symbols and `{ x, y, z }` positions in Å.
The first valid position per ID determines the frame and drawing. Bonds to skipped IDs are
ignored. Implausible symbols draw as unlabelled unknown atoms. Bonds refer to IDs `a` and `b`.
Double and triple rails follow the local plane. Their gap closes smoothly at edge-on.
Aromatic bonds have a dashed inner rail. Dash count follows the 3D length at full growth. Hydrogen, dative
and ionic connections use one dashed line each, without implying a covalent order or direction.
Space-filling draws the exposed surfaces of van der Waals spheres. Flat outlines trace their
visible rims and intersection seams. Enclosed spheres and empty surface patches have no hit.
Space-filling hit centers are the centers of the projected ellipses. The semiaxes are
`radius` and `minorRadius`, with `angle` measured clockwise from page x in radians.
Use `projection.project(position)` for the underlying atom center, which can differ in perspective.

By default the view rotates around the centroid of all valid input positions, including hidden hydrogens.
The quaternion is `{ w, x, y, z }`, with identity `{ w: 1, x: 0, y: 0, z: 0 }`. The centroid stays
at `view.center` and the scale there stays at `view.unitsPerAngstrom`. Positive depth points
toward the viewer. Model y points up and page y points down. Perspective scales lengths by
`1 / (1 - 0.45 × perspective × depth / reach)`. Reach is the largest center distance plus
that atom's van der Waals radius, with a minimum of 1 Å. All styles use the same envelope,
so switching styles leaves the camera fixed. Near-side magnification stays below 1.82
even at maximum perspective. The bounds follow the ink as the model turns.

For dragging or optimization, store `model3DFrame(atoms)` once and spread its result into
`view`. The optional `view.pivot` (model coordinates) and `view.reach` (Å) fix the rotation
center and perspective scale across frames. A fixed reach allows lateral movement and
expands only if a surface comes closer than the frame permits, using its view depth plus
its van der Waals radius. If only the pivot is set, reach is measured from that point.
Use `projection.unproject(pagePoint, atom.depth)` to invert `projection.project(position)` at the same depth.

The caller mixes the drawing atoms' positions during a morph. Supply an added H at its target
with `parentAtomId` and the layout grows it from the parent's current position, supplying a
single bond if omitted. An H without a parent ID or with a missing parent is a drawn H.
It stays at full size and strength in the picture and hit data from morph zero, subject to
the hydrogen filter and occlusion. A growing H fully enclosed by its parent is absent from the picture
and hit data. Added hydrogens grow with cubic easing through `morph = 0.9`. Space-filling spheres
stay opaque while their labels fade in. In the other styles added hydrogens also fade in.
Flat outlines appear in the last quarter of the morph. Without `morph` the model is fully drawn.
The polar filter uses a valid parent ID when present; otherwise it keeps H single-bonded to any N, O or S.
Labels include supplied formal charges. Label ink and halo depend on the unfaded element
color and the backdrop, so they stay constant as the model turns. A label sorts at its atom's depth,
raised only above the pieces of that atom's own bond halves that touch its box, so nearer atoms and
bonds, including the far half of its own bond, still cover it.

Every drawn atom with a charge (`haloCharge`, else `formalCharge`) has a charge halo: three see-through
circles in flat steps, strongest at the ball's edge, blue for plus and amber for minus, 0.22 Å wide per unit of
charge up to four units, behind the whole model but its card. It starts at the ball-and-stick radius in every
style, so its size does not change with the style, and `settings.chargeHalo: "off"` removes it (the sign stays
on the ball). It widens `bounds`, not the card, and is no target in `atoms`. With the default atom labels a
charged carbon or hydrogen is labeled too.
