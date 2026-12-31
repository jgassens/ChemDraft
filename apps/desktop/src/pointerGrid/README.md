# Pointer grid

A tests-only harness. It records, for ten small drawings, what the canvas does with the pointer: which part
lights up when the pointer is over a point, and which part every canvas tool acts on when it is pressed there. The
answers are checked in as an exact baseline.

It is the yardstick for the rebuild of pointer handling into one resolver, where what lights up is exactly what the
tool acts on. It changes no product code and ships nothing.

## What it records

For each drawing, each canvas tool in the app's own registry (`coreDrawingToolDefinitions`), and each point, it takes
four answers, each named by the part of the drawing it points at (`atom m1:a1`, `bond m1:b2`, `digit m1:a4 1`,
`ring m1:…`, `object <id>`, `blank`):

| Answer | What it is | Where it comes from |
|---|---|---|
| **PLAN** | The part whose transparent catcher the browser delivers the event to (the *catcher*), and the part that is drawn under the point (the *visible* part) | The render plan's own geometry, in paint order (`planParts.ts`). No resolver of the app is called. |
| **HOVER** | What the canvas lights up | The DOM, after a real pointer move to the point (the `data-delete-hover-*` attributes) |
| **PRESS** | What a press and release there acted on | What the press changed in the document, the label editor it opened, or the selection it left, then the window is put back |
| **FRESH** | What the same lookup gives with no kept state | The app's own resolvers on an independent copy of the document with new ids (`independent.ts`) |

Besides the answers each record holds the **event surface** the pointer reaches the point through (`atom-catcher`,
`atom-catcher-stroke`, `bond-catcher`, `ring-catcher`, `text-glyphs`, `mark-grab`, `mark-ink`, `arrow-catcher`,
`arrow-shaft`, `arrow-shaft-cap`, `arrow-head`, `page`), the text, arrow or mark in front, the joint at a visible part,
and, when a press made something new or did nothing, the reason the app's status line gave.

Points are *targeted* (atom centres, bond middles and visible pieces, the middle stroke of a hashed bond, every label run, digit and sign, just inside and
just outside each label box and bond catcher, half way between close bonds of two molecules, ring interiors, the grab
area of a mark, the head and catcher of an arrow, text centres, blank paper) and a regular *grid* of 10 px. Every tool
presses every targeted point. The first tool of each family hovers the whole grid and presses it, except the first tool of the art
family, which hovers the whole grid but does not press it (art tools draw new art and act on no molecule part). The
other tools hover a quarter of the grid, each from its own offset, and press none of it. Points where jsdom cannot tell what a browser hits (the edge of a text's glyph
cells) are listed beside the points as *unobservable*, never answered.

**What the window asks the page about.** While an event runs, the harness answers `document.elementFromPoint` from the plan
of the picture on screen. After a press or a commit that added objects (a text, an arrow, a symbol) the answer is the plan of
the picture *with* them, so a new foreground object takes the pointer as it does in a browser; only where the plan model
cannot name something that was added is the picture without it answered, and the reason is kept in `window.unnamedAdded`.
That is a silent approximation, so the harness **fails** the recording at the next event (naming the objects and why), except
for the objects catalogued in `UNMODELLED_PICTURES` (an electron-pushing arrow, a bracket, a new text that is not one plain line of Arial, a circle, ellipse, curve or rotated art shape, a rotated charge mark: the plan
model has no name for them). The record of a press that added one carries `pictureUnmodelled`, the reason, in the baseline, and says
the rest of that press (and its restore) was answered from the picture without the object. Any other object the model cannot
name, or a catalogued type refused for another reason, fails (`unnamedAdded.dom.test.tsx` pins this). A label's depth-cue scale is part of
the plan (`translate(x y) scale(k)` about its anchor). Every recorder sets its window up inside its `try`, so a mount that
fails part way is unmounted (`setupCleanup.dom.test.tsx`).

The records are in `baseline/`, one file per drawing and half of the tools (`grid-<drawing>-<part>of2.jsonl`), the ring
pass with the ring inspector open (`rings-…`), the after-change run (`after-change.jsonl`) and the selection coverage of
the metal-ligand drawing (`selection.jsonl`). The comparison is exact, and names drawing, tool, point and both answers
for every difference, a disagreement that disappears included.

**After-change run.** The picture changes while the pointer stays still (relabel, a label that covers or exposes a bond,
a moved molecule, a bond order change, and Undo and Redo of each). HOVER and PRESS are compared with FRESH on the new
picture. The points of interest are found on independent copies of the before and after pictures with ids of their own,
so nothing they ask layout-engine for is kept under an id the mounted window uses too.

A point of a case may be marked `takesNothing`: blank paper on the edited picture, where Select and the Eraser must light and act on
nothing (the edit and its redo; the undo shows the old picture), and the Bond, Benzene, Atom and Electron-pushing Arrow tools must
light nothing and act on no part in a press (it may make something new there, as on any blank paper; their hover is asked again after an
edit, as the selection tools' is). The Plus tool, which joins a dropped mark to the nearest atom within reach and lights that atom, lights
and acts on no bond there, and on the atom it lights or on none. The recorder fails when they do not, so that rewriting the baseline
cannot bless a part taken where nothing of it shows. Two cases carry it: "lengthen label to cover a bond" on `exposed-bond`
("covered bond, now blank": a relabel makes a label cover most of a bond, and the blank paper beside what shows of it takes
nothing), and "shrink a large label on a short bond" on `large-label-stub` ("blank off the stub"). The same drawing, `large-label-stub`
(a C-C-O-C chain at label font size 20, the carbons bare corners), is also in the full grid, where the middle of each painted
stub of a bond between a bare corner and the large label is the bond's for the four selection tools.

**Zoomed cases.** An after-change case may set `zoom` (2, 3 or 4; the grid itself is recorded at zoom 1 only). The window is mounted, then
zoomed with the app's own zoom commands, the page's bounding box following the camera about a page point (`MountedWindow.mount(...,
{ zoom, zoomAbout })`), every event carries the client point of the page point, the bond catchers are `1 / zoom` as wide in page units
(they are non-scaling 20 px strokes), and FRESH asks the resolver at the camera's scale. Only molecules are modelled at a zoom, so a zoomed
case leaves out the tools whose press adds an electron mark or an electron-pushing arrow (`tool.plus`, `tool.mechanismArrow`). Three cases
are zoomed, all at 300 %: "relabel a short bond's end to OH at 300%" (the drawing `short-label-bond`, which only the after-change run
edits: a bare C-C-C zigzag whose last carbon becomes a normal-size OH), "relabel a short bond's end to a large OH on a background at
300%" (the same, the OH at font size 20 on a background: the clearance between the painted stub's end and the label's box is the
bond's, never the corner's again) and "shrink a large label on a short bond at 300%" (the `large-label-stub` case again).

## How the answers are judged

`outcomes.ts` holds the rules; each is a pure function of one record.

**What a press is read as.** A charge, radical or mark the document gives an atom is a change to that atom (`atom m1:a3`), also where
a mark placed at the pressed point comes with it (`atom m1:a3,new electron-mark`); a mark that joins no atom is `new electron-mark`.
The charge tools light the atom a dropped mark joins (`nativeElectronMarkDropAtomAt`), so a press that charges an atom nothing lit
shows as a press on it.

**Outcome of a press:** `target` (it acted on a part), `foreground` (on the text, arrow or mark that owns the pointer),
`new` (it made something new, such as a ring or an arrow), `none` (nothing), `unresolved` (the document does not say
which of several bonds a ring was placed on). An unresolved press names its candidate bonds. Where HOVER (or FRESH)
names a target that is not among them, it counts as a `hover-press` (or `press-fresh`) disagreement. Where the lit
target is among them, it stays unresolved and is no disagreement and no refusal; the summary keeps it in its own
`unresolved` total, per drawing and tool, so a change that turns a counted press into an unresolved one changes a total.

Three counts, kept apart in the summary:

1. **Target disagreements**, between two answers about which target is under the pointer.
   - `hover-fresh`: what is lit and what a fresh lookup would light differ.
   - `hover-press` and `press-fresh`: the press acted on a target and HOVER (or FRESH) names another, or none where a
     foreground object or a molecule part was acted on.
   - `hover-visible`: nothing is lit, or something else, on the visible ink of an atom (label letter, digit, sign,
     carbon junction) or a bond, where the tool's own rule (`toolRule`) acts on that kind of part. FRESH is not
     consulted. It is skipped where a text, arrow or mark is in front of the point.
2. **Lit but refused**, its own kind: HOVER names a target and the press did not act on it (the tool refused, did
   nothing, or made something new instead, such as a ring tool placing a separate ring beside the bond it will not fuse
   onto). No tool is excused: a tool must not light what it will not act on, so a tool that stops acting shows up here. It is
   measured only at pressed points: the targeted points, and the grid points of each family's first tool (not the art
   family's). Lit grid records that are never pressed (the sampled tools' grid points and the art family's) are not
   measured; today that is about 4,637 records, so a refusal there is not seen.
   The summary gives its total, and totals per outcome, drawing and tool. Where the app said why on its status line, the
   record keeps the reason.
3. **Routing**, counted apart: where the transparent catchers send the event (`catcherNotHover`,
   `catcherNotVisible`, `highlightOverBlankInk`, `atomOnOwnBondInk`). It is no disagreement.

The totals are not checked in; `summary.test.ts` adds the baseline files up. `POINTER_GRID_TOTALS=1` prints them.

## How to run it

Two runs, because the full grid is too heavy for every pull request.

**Ordinary run** (`pnpm vitest run apps/desktop/src/pointerGrid --maxWorkers=4`, and the whole suite): the harness's own
unit tests (naming, the outcome rules, the baseline comparison, tool-registry coverage, the drawings, the config split)
and the **fast case** (`fast.dom.test.tsx`): four drawing and tool sets on a 20 px grid, a ring pass (the fused-rings drawing with the ring inspector open,
targeted points only, no grid) and one after-change case, recorded with exactly the code of the full grid and compared with its own small baseline in
`baseline-fast/`. It takes about 15 to 20 seconds on this machine. A break in the harness itself (recorder, plan model,
outcome rules, baseline format) fails here on every pull request. It does not stand for the pointer code.

**Full grid** (`pnpm test:pointer-grid`): everything above, with the shards in parallel (`vitest.pointer-grid.config.ts`,
`--maxWorkers=4`). On this machine (Apple silicon, 4 workers) it takes about 5 minutes. Each shard may take 5 minutes
(10 on CI), the whole run 10 minutes (20 on CI); a run over its budget fails even when every shard passed
(`budgetReporter.ts`, numbers in `budget.ts`). Each worker has a 3 GB limit on its JavaScript heap (`--max-old-space-size`); that limits only the heap, not the
worker's whole memory (native and external memory come on top).

To record the baseline again, on purpose, after a change that is meant to move answers:

```
POINTER_GRID_UPDATE=1 pnpm test:pointer-grid
```

That rewrites the files in `baseline/` and `baseline-fast/` (atomically) and fails nothing. Read the diff of the baseline
before committing it: every changed line is a changed answer. Run it plainly again afterwards; it must pass.

## When it must run

The full grid must run, and pass against a baseline that was changed only on purpose:

- at rebuild steps **Q**, **R** and **P**;
- before any rebuild step that touches pointer or hit-testing code lands (`MainWindow.tsx` pointer handlers,
  `interaction/hitTest.ts`, the hover and press resolvers in `documentWorkflow`, and the plan and hit-box code in
  `packages/layout-engine`).

A step that is meant to bring the lit-but-refused count, the hover-visible count or the target disagreements down
regenerates the baseline in the same change, and the pull request says which counts moved and why. The ordinary run
keeps the harness itself honest; it does not replace the full grid.

## Files

- `drawings.ts`: the ten drawings. `tools.ts`: the covered tools and the sampling. `points.ts`: the points.
- `planParts.ts`: the plan model (catcher, event surface, visible part). `independent.ts`: independent copies.
- `harness.ts`: drives a mounted `MainWindow` with real DOM events. `gridRun.ts`, `afterChange.ts`,
  `selectionCoverage.ts`: the recordings. `rotateHandle.ts`: where the rotate-handle drag starts and ends. `outcomes.ts`: the rules. `baseline.ts`: records, summary, comparison.
- `fastCase.ts`, `fast.dom.test.tsx`: the fast case. `grid.*`, `rings.*`, `afterChange.dom`, `selection.dom`: the shards.
- `budget.ts`, `budgetReporter.ts`: the time and memory limits of the full run.
