# ChemDraft Plans

This file describes **the slice currently in flight** — nothing else. Completed slices move to
`docs/shipped/README.md` when they land, so that an agent told to "follow docs/plans/PLANS.md" gets the work
in progress rather than a changelog.

---

# In flight

## ChemDraft 1.2.4 (branch `release/1.2.4`)

1.2.4 is a maintenance release: bug fixes from the 1.2.3 reports, and the first part of one
structural job, taking `apps/desktop/src/MainWindow.tsx` apart by ownership. Stages 0 and 1 are
the 1.2.4 part and have landed. By the owner's decision of 2026-12-05, stages 2 to 5 move to 1.2.5
so 1.2.4 can ship sooner. Do not start stages 2 to 5 on `release/1.2.4`. The file is about 25,000
lines, and the `MainWindow()` component alone is about 23,000. The aim is that adding a gesture or
changing how a document is saved needs fewer unrelated things understood. A smaller line count is
not the aim.

Work for 1.2.4 lands on `release/1.2.4` by pull request. Stage 0 landed on `main` first; this branch
then took all of `main` in one merge, and it merges back into `main` once, at release. Linux beta
work and the Office editing branch (`wip/office-editing`) follow their own schedules.

### Rules

- **A move and a behavior change never share one change.** A move changes no behavior and no text
  apart from imports and exports. A fix moves nothing.
- **A move is proven, not eyeballed.** Moved declarations are byte-identical, and a verifier checks
  every step. `MainWindow.tsx` keeps exporting every name it exported before, so tests keep their
  imports. Tests that read the main window's code as text read it through one helper that joins
  `MainWindow.tsx` with the files split out of it, so a move changes no test file.
- **One commit path.** Document changes are installed by `installDocumentHistory`, one labelled undo
  entry each. No new code writes document history another way, and no feature gets its own document
  state.
- **No giant hook.** The state of `MainWindow()` is not gathered into one hook or one context that
  everything reads.
- **Chemistry and rendering math stay in their packages** (`AGENTS.md` sections 7 and 9).
- **Command IDs and the command registry's identity do not change** (`AGENTS.md` section 10).
- **Native code is fixed in place.** No function moves between Rust files in this release. A
  refactor change adds, removes and re-signs no native command, so `build.rs`, the permission and
  capability files and `apps/desktop/src/perf/commandSignatures.json` stay out of every move.
- **A refactor change edits no `package.json`, lock file or `Cargo.toml`.**

### Stages

| Stage | Release | Scope | Where the code goes | Left for a later release |
|---|---|---|---|---|
| 0 | 1.2.4 | The build stamp declaration gets its own file. | `apps/desktop/src/buildStamp.ts` | A stamp derived at build time |
| 1 | 1.2.4 | The top-level code of `MainWindow.tsx` (everything outside `MainWindow()` except a short stay list) moves out, leaf first, by a generator whose every step a verifier checks. | `apps/desktop/src/documentWindow/`; the tools in `scripts/split/` | Pruning imports, deleting dead code, re-pointing test imports |
| 2 | 1.2.5 | The gesture slots report to one trait table and registry, and the hand-kept session lists are derived from it. One handler family moves as a pilot: arrow edit. | `apps/desktop/src/interaction/sessions/` | Every other gesture family |
| 3 | 1.2.5 | One recorder for undo entries, one primitive for writing into a tab that is not showing, and a test that nothing bypasses the commit path. | `apps/desktop/src/documentHistoryBudget.ts`, `apps/desktop/src/workspace/` | Extracting the save, session and file hooks |
| 4 | 1.2.5 | The self-contained blocks of `coreCommandBindings` move out as register functions called in their original order. | `apps/desktop/src/commands/bindings/` | App and tab commands, arrange, quick actions, nudge, keyboard dispatch |
| 5 | 1.2.5 | The picture half of file drop moves out; opening documents stays in `MainWindow.tsx`. | `apps/desktop/src/imageDrop/` | The document-open half |

For 1.2.4, make the remaining fixes in today's code, then change the version and run the release
gate before shipping.

In 1.2.5, the order is the stage 3 recorder, stage 2, the rest of stage 3, the second hands-on
pass and checkpoint 2, then stage 5, stage 4 and checkpoint 3. Stages 2 to 5 keep the scope in the
table. Their work packages exist in short form, written against an earlier tree. Rewrite them
against the tree that 1.2.4 ships. At checkpoint 3 the integrator has a checked tree for
reassessing the ledger.
After the reassessment, land #527 first in the fix phase, then the other remaining fixes in the
code's new home. During stages 2 to 5, run only the named independent fixes whose changes touch
neither moved code nor behavior recorded by the baseline. The checkpoints certify the combined
tree at each stage.

### What the moves must not change

Switching tabs during a preview, Undo during a drag, a plugin write during an edit, Save during a
preview, and a late pointer-up after a cancel. Stage 1 moves only code outside `MainWindow()`, so
the handlers behind these stay where they are until stages 2, 3 and 5 in 1.2.5, and tests pin each
behavior before its handler moves. Each is checked by hand on macOS and Windows together with
focus, shortcuts and file handling (`docs/manual-stress-checklist.md`).

# ChemDraft Assistant plugin (active, branches claude/assistant-*)

## Objective

Add a document-aware Assistant plugin harness for local Claude Code and Codex. It can read the
current document and selection and place results directly on the page through typed host tools.

## Design decisions

- The host owns CLI discovery, pinning, install, sign-in, consent, command rendering, process
  lifetime, and local MCP; the plugin owns provider choice, prompt, transcript, and UI.
- Results land directly, with no approval window. Send fixes the write scope: selected objects and
  objects inserted by that request. Each request is one labeled undo entry, selects what changed,
  and redo never calls AI.
- A canvas overlay is allowed alongside the floating assistant panel. Consent names the receiving
  company and says document/page content leaves the computer.
- PRs B/C update AGENTS.md §4.4 and §12 with their corresponding behavior.

## Delivery sequence

1. **PR A — runner (merged, #186):** external-tool catalog, pins, probe/install/sign-in, consent,
   supervised runs, plugin API tools, dialog/controller, and documentation.
2. **PR B — assistant tools + local tool server (current):** batch/write scope, direct assistant
   writes and request transaction, document tools, shared reaction/grid layout, API 0.1.9
   `assistant`, run-to-session binding, and the hardened loopback MCP server. Owner decisions are
   applied: writes need no approval window; scope is the Send selection plus request insertions;
   each request is one undo entry; provider web access is open.
3. **PR C — panel input + canvas overlay (complete):** plugin input sections, panel action routing, and the
   viewport prompt overlay.
4. **Plugin repository:** `org.chemdraft.assistant`, providers, system prompt, transcript, tests,
   and release.
5. **PR D — catalog + docs:** official catalog entry, release URLs, agent documentation, and slice
   closeout.

## Verification

- macOS and Windows probe/install/sign-in/cancel paths; no batch shims or console flash.
- Pinned download checksum, archive-entry, signature, and rollback tests; release pin check.
- Consent is per plugin/tool and revocable; the host accepts no plugin argv, environment, or paths.
- Cancel/quit kills process trees (including the Windows Job Object); output limits and typed errors
  are reported. Assistant writes obey scope, group into one undo, and select touched objects.

---

# Parked

These items are not in flight; reopening any item needs a reason recorded here first.

The analyzers slice shipped and moved to
[`docs/shipped/analyzers-property-prediction-suite.md`](docs/shipped/analyzers-property-prediction-suite.md).
What remains open from it:

- **The prospective applicability protocol**, `docs/benchmarks/pka-applicability-prospective-protocol.md`.
  §7 — the rule deciding when a prediction is shown with an interval, without one, or not at all — is
  deliberately blank, and the evaluation set it will be judged on has not been assembled. Order of
  operations is enforced by three commits in sequence: the sealed set's hash, then the rule, then the
  scores. Writing the rule after seeing the set voids the result.
- **OpenClatura silent omission.** A validated patch exists at `docs/benchmarks/openclatura-patch`; it
  has not been submitted upstream.
- **The pKa model itself is frozen** at SHA-256 `79061c4d…`. Model research is stopped, not paused for
  lack of ideas: the measured gap is not where feature or optimizer work reaches. Reopening it needs a
  reason recorded here first.

Other parked work:

- **Structure naming on the CLI and MCP (jgassens/ChemDraft#165 follow-up).** The policy is shared in
  `document-workflow-core/structureName.ts`; a headless caller needs the engine directory listed in the
  user's trust file (§5), never an environment variable alone.
- **MolScribe engine install on the `engineInstall` dialog kind.** The OCSR install still uses its own
  flow; moving it onto the shared dialog kind the naming engine introduced is parked.

---

# Known open items (not in flight)

These are standing gaps left by the toolbar,
palette, and arrow bug-fixes slice (shipped 2026-08-02, PR #26, merge `2fa4c21` — see
`docs/shipped/README.md`), not active work. Two of its three original open items have since been
fixed; they are noted under the one that remains.

1. **Art inspector still styles only graphics and molecules.** `ArtInspectorStyleObject` is
   `GraphicObject | MoleculeObject` (search for the type in `apps/desktop/src/artInspectorModel.ts`),
   so Color Controls and Object Settings route a bracket or mechanism-arrow selection to a status message
   rather than a working panel. Widening it is its own slice.

(Fixed since: the stale comment in the CDXML importer, which said equilibrium and retrosynthesis arrows
stay legacy `reaction-arrow` objects, was removed on 2026-11-09 by commit `0646687b0`; the third
original open item — that electron-pushing arrows were art, not mechanism annotations, and `tool.mechanismArrow` was a retired stub — was resolved 2026-08-12 by PR #32,
merge `a4477da`. `tool.mechanismArrow` and `tool.mechanismFishhook` are now live, atom/charge-anchored
`mechanism-arrow` document objects; see `docs/shipped/README.md`. `packages/mechanism-tools` is
still only shared types, but the working feature lives in `chem-core`, `documentWorkflow.ts`, and
`layout-engine`, not that package.)

Work scoped to a branch other than `main` carries its own plan, unless a section of this file names that branch.

---

Repo-wide scope lives in `docs/plans/PLAN.md`. Two further scoped documents apply inside their areas:
`docs/plans/spin3d-forcefields.md` (Phase 3 blocked on owner decisions) and
`docs/plans/textbox-behavior.md` (the text box editing spec; each line carries a test ID). The
selection-architecture plan
finished and moved to `docs/shipped/selection-policy-refactor.md`.
