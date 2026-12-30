# Sign opening report

A report tool that changes nothing. It answers one question: if ChemDraft decided once, when a file is
opened, which atom owns each charge or radical sign (the agreed opening rule, implemented in
`packages/document-workflow-core/src/signOpeningRule.ts`), what would that do to real files? The rule and
its pure apply step are exported from `document-workflow-core`; this tool reads the rule without applying it.

```sh
node --import tsx tools/sign-opening-report/cli.ts collect --list paths.txt --out results --decoder-root /path/to/chemdraft-1.2.5
node --import tsx tools/sign-opening-report/cli.ts report --out results
```

## collect

`paths.txt` holds one absolute CDX, CDXML or native `.chemdraft` path per line. `--list`, `--out` and
`--decoder-root` may be relative to the working directory. Each file is copied to a private read-only temporary copy and opened with
the ChemDraft code of the checkout given by `--decoder-root`: a child process starts in that checkout, with
tsx pinned to its `tsconfig.json`, so its modules resolve their own dependencies. A checkout without a
`tsconfig.json` at its top is refused. The child loads that
checkout's modules by absolute path and imports nothing from this one. It gets only the environment Node
needs (path, home, temporary folder, locale): loader variables such as `NODE_OPTIONS` and `NODE_PATH` are
not passed on. Both commands refuse to run while `TSX_TSCONFIG_PATH` is set, because it would choose the
modules `report` itself loads.

Name a new `--out` folder each time: `collect` refuses one whose `private/` already holds files.

To report on native `.chemdraft` files or on CDXML that ChemDraft wrote, list them and pass them through
`collect` like any other input, then run `report`. Do not copy them into `private/chemdraft` by hand:
`report` reads only a folder that `collect` finished.

- Bytes become text or CDX bytes by that checkout's `apps/desktop/src/documentText.ts` `decodeDocumentBytes`,
  as the app does it (a UTF-8 or UTF-16 byte-order mark is honoured). A checkout without it is refused.

- Decoder (`--decoder auto`, the default): the app's `apps/desktop/src/documentWorkflow.ts`
  `openNativeDocument`, then the step MainWindow ran on an opened document before showing it
  (`resetDocumentHistory`): `normalizeCommittedDocument(admitParsedDocument(document), { preserveElectronMarks: true })`.
  At release 1.2.5 that step runs `reconcileReactionArrowAttachments`, `withImpliedRadicalChemistryRederived` and
  `withNativeDocumentLabelBondSides`. Because of `preserveElectronMarks` it skips `reconcileNativeChargeMarks`, the
  nearest-atom reassignment, which 1.2.5 ran only on the first ordinary edit, not on open and not on a save without
  an edit. `openNativeDocument` itself runs `readNativeDocumentContents` (label bond sides, open warnings).
- If the app module does not load under Node (or `--decoder cdx-compat`), the fallback is that checkout's
  `packages/cdx-compat` `openChemDraftPayload` (CDXML) or `importCdx` (CDX), read through
  `document-workflow-core`'s `readNativeDocumentContents` where it exists. `--decoder app` refuses the fallback.
- Writer: that checkout's chem-core `serializeDocument`.

Standard output names the decoder, the passes, the writer and the decoder checkout's app version.

A file whose open returns a conflict (the edited-visible-CDXML question) fails: the tool never chooses
between two candidate documents. A file that fails to decode, fails a pass, takes longer than
`--timeout-ms` (default 120000; the worker is restarted) or exceeds 64 MB also fails, with a fixed code.
A worker that cannot be started (`DECODER_SPAWN`), does not load within `--startup-timeout-ms` (default
120000; `DECODER_TIMEOUT`) or cannot load the checkout's modules ends the run with a non-zero exit.

Exit codes of both commands: 0 all read, 1 a file or the run failed, 2 a refusal or bad arguments.

Output: `<out>/private/chemdraft/<id>.chemdraft`, id being the first 12 hex digits of the original content's
SHA-256 (identical files collapse to one), `<out>/private/index.tsv` (id, original path, status; the only
place paths are kept) and `<out>/private/collect.jsonl` (id and status).

## report

Run this command with this checkout's repository root as the current working directory. It refuses any
other directory, so tsx cannot resolve the rule from another checkout.

Reads exactly the files that `<out>/private/index.tsv` marks as collected (other `<id>.chemdraft` files are
ignored), each `<out>/private/chemdraft/<id>.chemdraft` from a private read-only copy with this checkout's
document reader only (chem-core `readSerializedDocument`: parse and migrate; no open-time passes, no mark
resolution, no layout), runs `signOpeningDecisions` on each page, and writes one JSON line per file to
`<out>/private/signs.jsonl`: `{ id, pages: [{ pageId, ambiguousIds, signs: { <signId>: decision }, atoms: { <moleculeId>: { <atomId>: decision } } }] }`.
Two marks of one page sharing an id are kept as `id` and `id#2`.

`report` refuses a folder with no finished collection (no index, or no `private/chemdraft`) and one holding a
`.chemdraft` file that is not named by a 12-hex id. A collection in which nothing could be read exits 1.

Standard output: files read and failed, signs per pile and reason, atoms per pile D action, extra detail
counts (MAYBE-FREE tests, loose signs, dead anchors, non-molecule anchors, ambiguous ids), and the same tally
for the subset of files that hold at least one charge sign and no atom with a non-zero `formalCharge`.

## Piles

| Pile | Signs | Atom actions |
|---|---|---|
| A settled | ADOPTED, OWNED, FREE-ON-PURPOSE | |
| B debatable | RIVAL, AMOUNT, MAYBE-FREE | |
| C nothing to decide | NO-TAKER, NO-CANDIDATE, RECORDED, LONE-PAIR, UNKNOWN-KIND, NO-CHEMISTRY | |
| D owner-decided actions | | DRAW-CHARGE, DRAW-RADICAL, UNCOVERED-BESIDE-SIGN, CONVERT-TO-OWN, LABEL-SHOWS-CHARGE, SIGNS-EXCEED-SHARE, RADICALS-EXCEED-SHARE |

### How the rule reads the doubtful cases

- A sign whose anchor names something live gets candidates only from it. An empty molecule, a bond whose end
  atoms are gone, or a text or bracket gives none (NO-CANDIDATE). Only a point anchor, or an anchor naming
  nothing on the page, is loose (candidates within the radius).
- A saved unresolved sign, or an explicit sign whose anchor cannot own it, is RECORDED and is not decided again.
- A charge mark the counting code ignores, including one with a zero charge or a charge beyond ±9, is
  NO-CHEMISTRY even when it also carries a radical flag.
- UNCOVERED-BESIDE-SIGN: nothing is drawn where a sign that could be this atom's (owned by it, or with it as
  a candidate, adopted or unresolved) has a part of the same sign as the share. So an atom with one OWNED +
  and a saved +2 gets no second sign.
- LABEL-SHOWS-CHARGE follows the renderer: the label's letters count unless their sign text is the atom's
  own charge suffix (`Fe1+` with its own + is drawn `Fe1++`, so the letters show the other +1). Letters
  that show exactly the atom's whole `formalCharge` own it: nothing is drawn, and the action names the
  whole uncovered share. Otherwise only their charge of the same sign as that share reduces it.
- SIGNS-EXCEED-SHARE: the atom's OWNED signs hold more than its stored `markCharge`, or have the opposite
  sign. No sign is drawn, the excess is only recorded, and the atom takes no further charge sign (a loose
  one is not adopted by it). RADICALS-EXCEED-SHARE is the same for dots.

### MAYBE-FREE tests (an ADOPTED sign moves to pile B when any fires)

- `FAR`: a LOOSE sign whose centre is farther than 0.9 × `electronMarkAssociationRadiusPx(molecule)` from its
  atom's displayed position. Anchor-named signs are never FAR.
- `NEARER-BRACKET`, `NEARER-ARROW`, `NEARER-PLUS`, `NEARER-TEXT`: a `bracket`; a `reaction-arrow` or
  `mechanism-arrow`; a `plus` (ChemDraft's plus object is the scheme plus: a charge sign is an electron mark);
  or a `text` object comes strictly closer to the sign's centre than the atom's displayed position. Distance is
  to the object's frame turned with its rotation; a reaction arrow with two point ends is measured to its stroke.
- `SCHEME-PLUS`: the atom's molecule is a component of a `reaction` whose `plusObjectIds` name a live object
  within 2 radii of the sign's centre.

The nearer-object and scheme-plus tests apply to every adopted sign, loose or anchor-named; the counts
split MAYBE-FREE signs into loose and anchored.

## Privacy

The inputs are someone's private drawings. Both streams carry counts and fixed messages only: never a
file name, path, id, element, label, SMILES or coordinate, errors included. Both commands refuse to run when
`NODE_DEBUG` or `NODE_DEBUG_NATIVE` is set, because Node's diagnostics print what passes through its streams,
or when `TSX_DEBUG` is, because tsx then prints the paths of the modules it loads. tsx starts printing before
the tool runs, so the refusal cannot take those lines back: unset the variable before sharing any output.
The decode worker's own output is discarded, every failure crossing the process boundary is a fixed code, console output is silenced in both
processes, and unknown arguments are not echoed. Output safety is the CDX compatibility harness's
(`tools/cdx-compat-harness/safety.ts`, `io.ts`): private 0700 output, no symlinks or hardlinks in it, output
outside every original's folder, inputs copied before reading. On macOS and Linux an existing `--out` folder
that others can open is refused, and what already lies under `<out>/private` is tightened to 0700 and 0600
before anything is written (`output.ts`). Tests use synthetic fixtures only.
