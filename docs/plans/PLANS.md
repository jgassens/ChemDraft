# ChemDraft Plans

This file describes **the slice currently in flight** — nothing else. Completed slices move to
`docs/shipped/README.md` when they land, so that an agent told to "follow docs/plans/PLANS.md" gets the work
in progress rather than a changelog.

---

# In flight

## Molecule angle entry (`resubmit/molecule-rotation`)

Adapt the requested numeric context-menu option from #183 to current main's shared canvas-menu
model and current rigid rotation engine. Offer Rotate Molecule only for a whole native molecule;
reuse angle entry, preview, cancel and Undo/Redo. Keep current pointer rotation and Shift/tilt
behavior. Cover both platform settings, arbitrary angles, isotope/charge/stereo and geometry.
Native Windows and both macOS builds remain unverified.

## Main document zoom controls (`resubmit/document-zoom`)

Rebuild #188 on current main. Add the customizable Main widget with Zoom Out/In and exact
25/50/75/100/200/400% presets. Step buttons through 25/50/75/100/125/150/200/300/400/600/850%;
keep wheel/pinch smooth. Anchor toolbar/keyboard zoom at the measured visible workspace center,
accounting for rulers and scrollbars, and guard queued work when documents change. Broadcast only
validated small view state to palettes. Preserve document geometry/history and current clipboard,
assistant, text/color and menu infrastructure. Native Windows and both macOS checks remain pending.

## Native effect color picker (`resubmit/effect-color-picker`)

Rebuild #180 on current main's art/text color and opening-session protocol. Route effect colors
through the existing owned popover, preserve target-specific preview/commit/cancel and opening
identity, and keep the inline web fallback. Cover target changes, ordinary paint and dismissal.
Native Windows and both macOS builds, display scaling and monitor checks remain pending.

## Fixed-width text wrapping (`resubmit/text-box-wrap`)

Rebuild #216 with current font/script metrics, shared SVG live editing, conditions text and page-fit
bounds. Wrap resized fixed-width/fixed-size ordinary text without rewriting its source. Share
word wrapping and line metrics with sizing; distinguish paragraphs from soft wraps. Keep authored
reaction conditions and auto text unchanged. Test drag/release/blur, Undo/Redo, formatted text,
Unicode and Windows paragraphs. Native Windows and both macOS builds remain pending.

## Curly pair usage hint (`resubmit/curly-bracket-pair`)

Current main already implements curly/square/round pairs and editable repeat labels, superseding
the implementation proposed in #185. Correct the remaining stale single-glyph hint on the curly
tool and characterize click/drag pair placement. No duplicate tool or document/schema changes.

## Nested inspector scrollbar drag (`resubmit/palette-scrollbar`)

Resubmit #178 against current main. Palettes drag from their background again; only presses that
may be scrollbar presses are excluded. A press whose target is a scroll owner showing a scrollbar
(overflow auto/scroll/overlay on an axis where its content overflows, and the scrollbar not hidden
by `scrollbar-width: none` or a zero-size `::-webkit-scrollbar`) stays with the webview, on both
the drag and the Windows text-input-lease hand-back paths. That includes the owner's own blank
area, since overlay scrollbars draw inside it; its descendants, scrollers whose content fits, and
the hidden-scrollbar floating tool palette background still drag. Preserve native title dragging,
disabled-control exclusion, click compensation and the mouse fallback. Test both platform routes; actual Windows/macOS
scrollbar dragging and mixed-DPI native checks remain pending.

## Image drag and drop (`feat/1.2.3-image-drop`)

Drop PNG, JPEG, GIF, WebP and SVG files on the canvas (owner request for 1.2.3), as native picture
objects through `createImageGraphicObject`, the same model Paste Picture uses. One shared handler in
`apps/desktop/src/imageDrop/` serves the Tauri path drop and the browser `File` drop: pictures are
recognised by their bytes, documents keep the open path unchanged, BMP/TIFF/HEIC/AVIF/SVGZ/PDF and
files over 20 MB are refused by name before reading. JPEG/GIF/WebP are decoded by the webview after a
header pixel-cap check and stored as PNG; SVG is sanitised into an inert, allow-listed copy. All
pictures of a drop are one "Insert Image" entry, placed at the drop point (per-platform position
conversion; on macOS Rust removes the live title-bar inset, `file_drop.rs`), in the tab under the drop
only; the drop's status stays with that tab and is also shown on the tab in front. No drop navigates any window. Pictures keep their aspect
ratio under every resize. Hands-on pass on native Windows and both macOS builds remains pending.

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

# Plugin live panels (API 0.1.28)

For an educational plugin that shows a target NMR spectrum beside the live prediction for whatever
the student draws. Generic: any plugin can use it.

- **Live re-run.** A panel report may set `liveRerun: true` with `rerunCommandId` (schema rejects
  the flag alone). While such a panel is open, in-app or detached, each change to the active document
  re-invokes `rerunCommandId` 250 ms after the last change, through MainWindow's per-plugin command
  queue (the "Run again" path), so runs never overlap. Selection-only and viewport changes, the
  plugin's own report, and documents committed by the same plugin's own `document.write` (tagged at
  commit in `applyDocumentPatch` and in request-history commits) do not trigger it. It stops when
  the panel closes, the plugin is unloaded, or a report without the flag replaces it. A live panel hides the "out of date" banner
  only while its re-run is scheduled or running; it shows it when its last run failed or its result
  is stale with nothing pending.
- **`documents.getMolecules()`** (`document.read`): every molecule on the active page, in the
  `getSelection` per-molecule shape, regardless of selection. In-process and worker plugins.
- **Files:** `packages/plugin-api/src/{index,workerProtocol,workerRuntime}.ts`,
  `packages/plugin-host/src/index.ts`, `apps/desktop/src/plugins/{livePanelRerun,selectionSnapshot,createPluginRuntime,PluginPanelController}.ts`,
  `apps/desktop/src/MainWindow.tsx` (hook call, banner rule, write-author tagging, failed-command
  state; the plugin command queue only gains the queued live re-run check), AUTHORING.md, AGENTS.md §4.1.
- **Tests:** `reportLimits.test.ts`, `workerProtocol.test.ts`, plugin-host `index.test.ts`,
  `livePanelRerun.dom.test.ts`, `selectionSnapshot.test.ts`, `PluginPanelController.test.ts`,
  `pluginRuntime.test.ts`, `plugins/MainWindow.plugins.dom.test.ts`.
- **Preloaded web plugins (no API change).** The browser build can run released packages that whoever
  builds or serves it stages with `scripts/stage-web-plugins.mjs` (install gates, `.sha256` required)
  and serves at `/web-plugins/` (`CHEMDRAFT_WEB_PLUGINS_DIR`, `dev:web:plugins` / `build:web:plugins`;
  refused in any Tauri build). Loaded by `plugins/webPreloadedPlugins.ts` through `loadPackagedPlugin`
  with the installed-plugin gates and handshake; listed as Preloaded in the Plugin Manager. This is
  how the external NMR teaching plugin runs on the web without entering this repository (PLAN.md §5).
  Tests: `webPreloadedPlugins{,.dom}.test.ts`, `scripts/web-plugins/{stage,vitePlugin}.test.ts`.
  Remaining: a hands-on browser pass with a real package; Windows paths in the staging script.
- **Game build toolbar profile (no API change).** `CHEMDRAFT_TOOLBAR_PROFILE=molecule-drawing`
  (`dev:web:game` / `build:web:game`, via `--toolbar-profile=` on `scripts/vite-with-web-plugins.mjs`)
  starts the web build with a Main toolbar of drawing tools only (Chain added from Structure) and
  every other core toolbar hidden. Defined in `toolbars/toolbarProfile.ts` as layout state applied
  to the manifest (`defaultDesktopToolsets` in `toolsets.ts`); user layout applies on top; command
  specs still come from the full manifest (`shippedToolsetRegistry`). Unknown names fail the build
  in `vite.config.ts`; any value fails a desktop build (`desktop-tauri.mjs`, and `vite.config.ts`
  under `TAURI_ENV_*`). The saved layout records only the user's changes, never the profile's
  visibility defaults. Horizontal palette frames are sized from the items shown, placed as CSS grid
  places them (`placePaletteGridItems`), chrome included. Tests: `toolbars/toolbarProfile.test.ts`,
  `toolbars/toolbarPaletteFrame.dom.test.tsx`, `scripts/desktop-tauri.test.ts`. Remaining: the
  hands-on check in `docs/manual-stress-checklist.md`, and native palette windows on macOS and Windows.
- **Game build startup command (no API change).** `CHEMDRAFT_WEB_STARTUP_COMMAND` (`--startup-command=`;
  the game scripts set `plugin.nmrGame.play`) runs one preloaded plugin's command once after the
  preloaded plugins load, through MainWindow's ordinary `invoke`, and suppresses the automatic first-run
  tour. Core, bundled-plugin, unknown and malformed ids are refused with a diagnostic, as is a plugin
  declaring a dangerous permission (the diagnostic names it) unless the build lists that permission in
  `CHEMDRAFT_WEB_STARTUP_ALLOW_PERMISSIONS` (`--startup-allow-permissions=`; only `model.load` is
  accepted, anything else fails the build; the game scripts set `model.load` because Spectrum Match
  loads its GNN only on the student's click). Both variables are refused in any Tauri build.
  `plugins/webStartupCommand{,Name}.ts`. Tests: `plugins/webStartupCommand{.dom,Name}.test.ts`,
  `scripts/desktop-tauri.test.ts`, `scripts/vite-with-web-plugins.test.ts`. Remaining: the hands-on check.
- **Game build initial view (no API change).** The `molecule-drawing` profile also opens the page at
  120% (the first tab's `createViewportState` scale) and centres it horizontally in the part of the
  canvas no in-window panel covers, top of the page in view. Surfaces docked over the canvas carry
  `data-canvas-occluder` (the browser build's plugin surface); `measureInitialPageView` measures them,
  and viewport-engine's `unoccludedHorizontalSpan` / `centredPageLeft` / `scrollToPlacePage` give the
  visible span, target and scroll. The page stage reserves the covered width as
  `--page-stage-inset-left/right` padding (0px when unset, so other builds lay out as before), so the
  page under the panel stays reachable by scrolling at any zoom; when the visible span is narrower than
  the page, the page's left edge sits on the span's left edge. It centres at first layout and once more
  when the panel first docks, never after a zoom or a scroll it did not make. Not saved as a
  preference; the browser build restores no session, so every load re-applies it. New tabs open at
  100% as before. At 1440x900 (overlay scrollbars, Letter page): visible 0-1002px, inset 438px, page
  979.2px wide at 11.4px, scroll 56.6px. `initialPageView.ts`. Tests: `initialPageView{,.dom}.test.ts`,
  `packages/viewport-engine/src/index.test.ts`. Remaining: the hands-on check.
- **Review fixes.** A live re-run only runs a command the reporting plugin registered itself
  (`PluginPanelController` drops any other `liveRerun` and records `panel-live-rerun-refused`); a
  queued live re-run is dropped when it reaches the front if its panel closed, its plugin unloaded or
  its report stopped being live; request-history commits are attributed to their plugin like direct
  writes; authorship counts only for the change that first brings a document in, so undo or redo to
  a plugin-written snapshot re-runs; page crossings compare by value; a selection-only change leaves
  a pending timer alone; `getMolecules` conversion warnings reach the command's status line; and a
  plugin's failed-run marks go when it unregisters.
- **Version.** Unmerged PR #466 (app handoff) also claims 0.1.28-0.1.29; whichever lands second renumbers.
- **Remaining:** hands-on pass of a live panel on macOS and Windows; move to `docs/shipped/` on landing.

# Plugin question box (`dialogs.ask`, API 0.1.29)

For the NMR game and any plugin that needs a yes/no/maybe answer mid-command. Same availability as
`promptText` (`ui.panel`, host with dialog UI, only during one of the plugin's own commands).

- **Contract.** `PluginAskRequestSchema` (strict): title 1–120 (one line), plain-text message 1–4000
  (blank lines = paragraphs, `- ` / `N. ` runs may render as lists, never HTML), 1–3 buttons with
  unique `[a-z0-9._-]` ids (1–40), labels 1–60, at most one primary; `dismissible` defaults to true.
  Result `{status:"chosen", buttonId}` or `{status:"dismissed"}`. One open question per plugin: a
  second `ask` rejects at once (does not queue); a command may ask again after the answer. Command
  end/cancel, plugin unregister and closing the question's tab all resolve dismissed.
- **Web build.** `PluginQuestionDialog`: React portal over the document, `role="dialog"`
  `aria-modal`, labelled by the title, focus on the primary button, Tab trapped, Escape/backdrop
  only when dismissible, focus restored. Never `window.open`/alert/confirm. `promptText` was
  already an in-page modal on web; unchanged.
- **Desktop.** New native dialog kind `pluginQuestion` (`dialog-main-pluginQuestion-<slot>`) through
  the shared dialog host, owned by the document window and centred over it the first time. Its
  snapshot (up to ~14 KiB for a 4000-character CJK message) travels to the dialog in the existing
  ordered private-channel chunks used by export previews, so the 4096-byte single-delivery limit
  never clips a message. Rust refuses unknown buttons and, for `dismissible: false`, both the
  `cancel` action and the title-bar close.
- **Version.** 0.1.29; renumber if PR #466 (app handoff) lands first with the same number.
- **Remaining:** hands-on pass of both platforms (Escape/close on a non-dismissible question,
  long CJK message, focus return to the canvas); move to `docs/shipped/` on landing.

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
`docs/shipped/README.md`), not active work. One of its three original open items has since been
fixed; it is not repeated here.

1. **Art inspector still styles only graphics and molecules.** `ArtInspectorStyleObject` is
   `GraphicObject | MoleculeObject` (`apps/desktop/src/artInspectorModel.ts:156`), so Color
   Controls and Object Settings route a bracket or mechanism-arrow selection to a status message
   rather than a working panel. Widening it is its own slice.
2. **Stale comment in the CDXML importer.** `packages/cdx-compat/src/index.ts:2445` says
   equilibrium and retrosynthesis "stay the legacy `reaction-arrow` object until they're migrated
   in a later pass" — they were migrated in `163d7b7` and `4248c59`, and the condition on the
   line below already routes all four kinds to `importReactionArrowAsArtArrow`. Only `unknown` is
   legacy now. One-line comment fix.

(Fixed since: the third original open item — that electron-pushing arrows were art, not mechanism
annotations, and `tool.mechanismArrow` was a retired stub — was resolved 2026-08-12 by PR #32,
merge `a4477da`. `tool.mechanismArrow` and `tool.mechanismFishhook` are now live, atom/charge-anchored
`mechanism-arrow` document objects; see `docs/shipped/README.md`. `packages/mechanism-tools` is
still only shared types, but the working feature lives in `chem-core`, `documentWorkflow.ts`, and
`layout-engine`, not that package.)

Work scoped to a branch other than `main` carries its own plan; this file does not describe it.

---

Repo-wide scope lives in `docs/plans/PLAN.md`. One further scoped plan applies inside its area:
`docs/plans/spin3d-forcefields.md` (Phase 3 blocked on owner decisions). The selection-architecture plan
finished and moved to `docs/shipped/selection-policy-refactor.md`.
