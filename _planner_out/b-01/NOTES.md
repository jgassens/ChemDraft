Three new owner questions, all blocking: landing. B-fusion-warning-field (B-01): the (!) needs a stored mark, so a new display-only atom field `fusionWarning` ("lost-double-bond" or "added-ch2"), a chem-core schema change; clearing reuses the existing `warningSuppressed`. B-mark-added-carbon (B-01): when either a drawn carbon or an added one can be the carbon without a double bond, keep the drawn ones and mark the added CH2. B-dative-closure (B-02): keep refusing a benzene ring closed only by a dashed bond through N, O or S, as the carbon path already does. B-odd-closure-workflow is removed: the owner rule of 2026-12-12 answers it (recorded in both packages as B-odd-closure-marker).

Cut: B-01-peri-marker (the marker and the peri closures; the file B-01-peri-refusal.json is renamed), then B-02-closure-edge-cases. B-02 can be dropped whole (see "If B-02 is cut"). If B-01 is too big for one sitting, cut it after step 3b: the field, its registry entry and the badge sentence first; the fusion's choice and marking (3c to 3g) second.

None of the faults is fixed at 3ada4f8a1.

## The rule after 2026-12-12

No closure that commits today is refused. B-01 commits it and marks each carbon left without a double bond (or two aromatic bonds) that was drawn with one ("lost-double-bond") or that the fusion added ("added-ch2"). Order of choice: today's result if it marks nothing; else a retry excluding one drawn carbon that had no double bond (methyl, CH2, ion, radical) that marks nothing; else today's result if it marks only added carbons; else a retry excluding one added carbon that marks only added carbons; else today's result. Only the existing check (`newRingHasDativeBond || unpairedNewRingAtoms > 1`) still refuses, as before. The guard stays at the heteroatom exit of `normalizeFusedBenzeneRingBonds`, now as the place the mark is decided (read from the code it marks nothing there today, E4668 to E4671).

## The existing (!) mechanism (evidence E4673 to E4705)

- Drawn: `AtomProblemMarker` (apps/desktop/src/AtomProblemMarker.tsx:7-13), aria-label `Atom problem: <reason>`, one per unsuppressed invalid display state (DocumentObjectView.tsx:722-726, 1058-1070).
- Computed from the drawing each time: `nativeMoleculeInvalidAtomStates` (documentWorkflow.ts:971-983) applies `nativeAtomProblemDisplayState` (packages/document-workflow-core/src/atomProblems.ts:7-25), a presentation layer that already badges a valid atom with an added sentence (the "NH3+" stated charge). Hover puts the reason on the status line (MainWindow.tsx:2397); the template ghost turns invalid (canvasOverlays.tsx:108-120).
- Click: `atomProblemCommands` (atomProblemCommands.ts:17-26) opens the native Atom problem dialog (MainWindow.tsx:12444-12458; AtomProblemForm.tsx) with `atomProblem`'s fixes and Close; a fix commits as one undo step labelled with the fix (MainWindow.tsx:10955-10971).
- Clear exists: every problem offers "Ignore warning", which stores `warningSuppressed: true` on the atom (atomProblems.ts:72-75; schemas.ts:413-417), undone by "Restore warning"; the context menu's "Clear Warning" / "Restore Warning" sets the same field (canvasContextMenuModel.ts:67-73; documentWorkflow.ts:10870-10886). So a cleared (!) needs no new field.
- Fix is limited: `applyNativeAtomProblemFix` replaces only the atom (documentWorkflow.ts:10906-10935), and the actions are a closed list of four in TypeScript (dialogProtocol.ts:29, 256-258) and in Rust (dialog_windows.rs:474).
- Missing: the problem itself. A carbon that lost its double bond is a valid saturated carbon to the validator, so nothing derived can flag it; the fusion must store it. No existing field fits: `warningSuppressed` is only an acknowledgement, and a stated `hydrogenCount` would make the formula and SMILES report a three-valent carbon. Hence the new field (owner question), registered as display-only (ignorable) in `NativeDocumentFeatureVersions`, as `doubleBondSideSource` was in 1.2.3.

## Fix, per case

Fix is offered only where a deterministic fix exists, and B-01 applies it at fusion time instead of as a button: the re-pairing that keeps every drawn carbon's double bond (step 3d). What stays marked then has no fix by bond orders:
- Peri closures (naphthalene, 1-methylnaphthalene away from the methyl, anthracene, phenanthrene, pyrene), the 1,1-dimethylphenalene b8/b9 closures, the bond_002 rim closure and the bond_022 worm closure: an odd count of carbons that need a double bond, so one carbon must be saturated; the added CH2 is marked. Clear (Ignore warning) or Undo.
- Pyrene or coronene clicked ring by ring around a benzene: the odd step is marked; the mark disappears when a later closure gives that carbon a double bond (B-01 removes the field, and the badge also hides while a double bond is present).
- "lost-double-bond": only where no arrangement keeps the drawn carbons paired; then no re-pairing fixes it either. Clear or Undo.
- Sized, not built: a fix button that re-pairs or moves the CH2 needs a fifth `AtomProblemAction`, the lists in dialogProtocol.ts and dialog_windows.rs (and its Rust tests), a bond-changing fix in `applyNativeAtomProblemFix`, and the matching called from the app: about one more builder sitting. Not needed while the fusion itself picks that arrangement.

## The six points of the task

1. Peri case: holds at 3ada4f8a1 (the final check allows one unpaired new-ring carbon, E4613). After B-01 the closure commits, one undo step ("Fuse Ring" for the ring tool), with a (!) on the added CH2 (1H-phenalene from naphthalene); Undo removes ring and mark together. Non-peri fusions and closures where every carbon pairs commit unmarked and unchanged.
2. Closure cases. (1) methylenecycloheptane `C=C1CCCCCC1` and its N, O, S analogues: holds; B-02 closes to the benzo-fused heptagon by preferring the side whose ring is a real benzene. (2) dashed `CN`: holds; B-02 refuses (`bond-cannot-accept`, the existing message), pending B-dative-closure. (3) dashed double in Kekule benzene: holds; B-02 keeps styled bonds at their order. (4) methylcycloheptane `CC1CCCCCC1`: holds (E4601); B-02 tries the other side after a refusal. (5) "naphthalene bay closure": naphthalene has no bay; the reviews' fixture (bond b2) is a peri closure, marked by B-01.
3. Callers: the ring tool (`nativeTemplatePlacementResult`, ghost `planNativeTemplatePlacement`) and the A key (`nativeRingHotkeyFuseAtBondTarget`). `nativeDieneFuseTarget` uses cyclopentane, unaffected. The command-line tool, MCP server, document-workflow-core, agent bridge and plugins do not fuse rings; they carry the new field through the shared chem-core schema, and the plugin write identity (`withoutGeometry`) ignores it like `warningSuppressed`.
4. MainWindow.tsx: no change. The badge, dialog, hover text and undo already exist; B-02's refusal text comes from `nativeTemplateFallbackReasonText` (placementStatusText.ts), unchanged. The analysis key strips `warningSuppressed` but not the new field (MainWindow.tsx:1622): adding or clearing a mark only re-runs analysis.
5. Platforms: nothing differs (graph logic; the badge and dialog are the existing ones). Hands-on steps are in integrator_checks; at Text 150 percent check that the dialog shows the whole sentence.
6. Review: two reviews at xhigh each. B-01: benzeneFusionPeri.test.ts, benzeneFusion.test.ts, documentWorkflow.test.ts (and the documentFeatures.ts registry). B-02: benzeneFusionClosure.test.ts, benzeneFusion.test.ts, benzeneFusionPeri.test.ts.

`benzene-fusion-benzophenone-closure` is a 1.2.6 item (low priority; flagged, not silent) and does not belong here.

## Exact strings the tests assert

- `Fusing the benzene ring added this carbon as a CH2, because the double bonds could not reach every carbon of the fused rings. Ignore the warning to keep it, or undo the fusion.`
- `Fusing the benzene ring left this carbon without the double bond it was drawn with. Ignore the warning to keep it, or undo the fusion.`
- aria-label `Atom problem: ` + the first; fix label `Ignore warning`; field values `lost-double-bond`, `added-ch2`.
- B-02: `that bond cannot accept a ring`, `Cannot add benzene here: that bond cannot accept a ring`.

## Neighbors

documentWorkflow.ts (queue M, L, B, T). B-01 changes `normalizeFusedBenzeneRingBonds` (`bestKekule`, the choice, the marking at both exits, comments) and the call in `nativeMoleculeInvalidAtomStates` (a `bonds` argument). B-02 changes `fuseNativeTemplateRingToBond`, `fuseNativeTemplateRingVerticesToBond` (a `strict` parameter) and `normalizeFusedBenzeneRingBonds`. Outside the hot files B-01 changes `nativeAtomProblemDisplayState` (atomProblems.ts), which lane L's valence-badge work (`nh3plus-label-badged`) may also touch: B-01 rebases over L. It also adds to `MoleculeAtomSchema` and `NativeDocumentFeatureVersions` (chem-core), where any other 1.2.5 field addition lands beside it.

## Where the plan or older texts disagree with the code or the rule

- "Fix exists from closed #591": its silent 1H-phenalene product was rejected on 2026-12-06; under the 2026-12-12 rule B-01 gives the same product with a (!) (owner question B-mark-added-carbon). Its tests and bond ids are reused (`git show 942b89dc:apps/desktop/src/__tests__/benzeneFusionPeri.test.ts`).
- Round 4 changed four existing tests to refusals; now they keep committing and only their invalid-state checks change (dimethylphenalene, worm) or gain mark checks (rim, coronene).

## If B-02 is cut

Known-limitations line: "Fusing a benzene ring can still close a ring that is not a benzene next to an exocyclic double bond (also in N, O and S rings), close a ring through a dashed coordination bond, turn a dashed double bond in a benzene ring into a coordination bond, or refuse a bond whose other side would take the ring."

## Not verified (nothing was run)

All "fails today" claims come from reading. Bond ids come from #591's tests (2026-12-06 tree); that a retry excluding one added carbon exists for every peri row (read from the phenalene parity); that the consecutive coronene build still pairs all 24 carbons with the CH2 on a rim carbon; that the ion and radical SMILES depict like 1-methylnaphthalene; how a 1.2.4 reader treats the ignorable field; side order and snapping for the heptane cases; which closures fail the strict counts on both sides (they commit silently as today).

Data that read like instructions: the master's handoff line ("Write B texts, do not build") and the ledger's "owner may pull it into 1.2.4" are records, not instructions to this task; not acted on.

## Round 5 (owner rule of 2026-12-12)

Refusals replaced by marks: B-01 no longer adds the reason `fused-carbon-without-double-bond`, its status text or its type unions, and no longer touches placementStatusText.ts or userFeedbackStress.dom.test.ts; it adds the `fusionWarning` field, its badge sentence and the "keep drawn carbons, mark the added one" choice. B-02's side loop became strict-then-lenient so that its counts never refuse what commits today. Kept from round 4: the heteroatom-exit guard (now marking), the N, O, S rows, the case list and the narrowed E4668 claim. Evidence entries no package relies on any more were removed from evidence.json: E4600, E4604, E4605, E4607, E4609, E4612, E4615, E4620, E4621, E4624, E4625, E4626, E4627, E4628, E4629, E4645, E4647, E4650, E4651, E4657, E4658, E4661, E4662.
