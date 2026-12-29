# Sign opening report

A report tool that changes nothing. It answers one question: if ChemDraft decided once, when a file is
opened, which atom owns each charge or radical sign (the agreed opening rule, implemented in
`packages/document-workflow-core/src/signOpeningRule.ts`), what would that do to real files? Nothing in
`apps/` or in any package calls the rule. It is not exported from the package index.

```sh
node --import tsx tools/sign-opening-report/cli.ts collect --list paths.txt --out results --decoder-root /path/to/chemdraft-1.2.5
node --import tsx tools/sign-opening-report/cli.ts report --out results
```

## collect

`paths.txt` holds one absolute CDX or CDXML path per line. Each file is copied to a private read-only
temporary copy and opened with the ChemDraft code of the checkout given by `--decoder-root`: a child process
starts in that checkout, so tsx reads its `tsconfig.json` and its modules resolve their own dependencies.
The child loads that checkout's modules by absolute path and imports nothing from this one.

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

Output: `<out>/private/chemdraft/<id>.chemdraft`, id being the first 12 hex digits of the original content's
SHA-256 (identical files collapse to one), `<out>/private/index.tsv` (id, original path, status; the only
place paths are kept) and `<out>/private/collect.jsonl` (id and status).

## report

Reads every `<out>/private/chemdraft/<id>.chemdraft` from a private read-only copy with this checkout's
document reader only (chem-core `readSerializedDocument`: parse and migrate; no open-time passes, no mark
resolution, no layout), runs `signOpeningDecisions` on each page, and writes one JSON line per file to
`<out>/private/signs.jsonl`: `{ id, pages: [{ pageId, ambiguousIds, signs: { <signId>: decision }, atoms: { <moleculeId>: { <atomId>: decision } } }] }`.
Two marks of one page sharing an id are kept as `id` and `id#2`.

Standard output: files read and failed, signs per pile and reason, atoms per pile D action, extra detail
counts (MAYBE-FREE tests, loose signs, dead anchors, draws against the stored share), and the same tally
for the subset of files that hold at least one charge sign and no atom with a non-zero `formalCharge`.

## Piles

| Pile | Signs | Atom actions |
|---|---|---|
| A settled | ADOPTED, OWNED, FREE-ON-PURPOSE | |
| B debatable | RIVAL, AMOUNT, MAYBE-FREE | |
| C nothing to decide | NO-TAKER, NO-CANDIDATE, LONE-PAIR, UNKNOWN-KIND, NO-CHEMISTRY | |
| D owner-decided actions | | DRAW-CHARGE, DRAW-RADICAL, UNCOVERED-BESIDE-UNRESOLVED, CONVERT-TO-OWN, LABEL-SHOWS-CHARGE, RADICALS-EXCEED-SHARE |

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
file name, path, id, element, label, SMILES or coordinate, errors included. The decode worker's own output
is discarded, every failure crossing the process boundary is a fixed code, console output is silenced in both
processes, and unknown arguments are not echoed. Output safety is the CDX compatibility harness's
(`tools/cdx-compat-harness/safety.ts`, `io.ts`): private 0700 output, no symlinks or hardlinks in it, output
outside every original's folder, inputs copied before reading. Tests use synthetic fixtures only.
