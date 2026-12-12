New owner question B-odd-closure-workflow (blocking: landing, in B-01): refusing every benzene closure that leaves an odd ring system also stops building pyrene and coronene by clicking consecutive bonds around a ring, and refuses the closure through a drawn peri methyl (1-methylnaphthalene to 1H-phenalene), where no drawn atom would change. Recommended and assumed: yes, refuse; the release notes say to fuse alternate bonds first. Cut: two packages. B-01 (peri and odd closures, the owner's decision; ledger cases 1 of the peri item and 5 of the edge-case item) and B-02 (edge cases 1 to 4), B-02 after B-01. B-02 can be dropped whole if time runs short; see "If B-02 is cut".

None of the faults is fixed at 3ada4f8a1: the code paths named in the packages are as the 2026-12-05 reviews described them, with the line numbers moved (the ledger's documentWorkflow.ts:4737 at 5dd718f1 is now `penalizedBondIds` at 4356 and `nativeAromaticMatchingIsBetter` at 4770).

## The six points of the task

1. Peri case: holds. `normalizeFusedBenzeneRingBonds` lets a 13-carbon system through with one unpaired carbon (final check at 4439-4445), and the shared-bond penalty puts that carbon on the central atom (9bH-phenalene). B-01 refuses before matching when `systemAtomIdList` (4332) has odd length, plus a safety net after matching: no atom drawn with a double bond may lose it. The user sees `Cannot add benzene here: it would leave a carbon of the fused rings without a double bond` (ring tool) or `Cannot add fused benzene ring here: it would leave a carbon of the fused rings without a double bond` (A key), and nothing changes. Ordinary fusions and even closures (1H-phenalene to pyrene, bays to pyrene and coronene, 2,3-dihydrophenalene to dihydropyrene) commit unchanged. I chose the parity rule over #591's matching change because it does not depend on tie-breaks and never moves a Kekule structure.
2. The five closure cases. (1) methylenecycloheptane `C=C1CCCCCC1`, either ring bond at the =CH2 carbon: holds (silent bridged ring); B-02 refuses that side by a stricter count (a double bond in no ring does not pair a second gap) and, with (4), commits the right ring through the =CH2 carbon, C11H14. (2) `CN`, bond dashed: holds (the heteroatom exit at 4270-4273 comes before the dative check); B-02 refuses, `Cannot add benzene here: that bond cannot accept a ring`. (3) Kekule benzene, b2 dashed, fuse on b0: holds (only dative singles are kept out of re-pairing, 4323-4328); B-02 keeps any dashed, wedge, hashed or wavy bond at its order and produces naphthalene; I widened it from dashed to the stereo styles because a styled double demoted to single becomes a stereo bond (rule 6). (4) methylcycloheptane `CC1CCCCCC1`: holds (the loop at 3645-3651 returns the first side's refusal); B-02 falls through after `bond-cannot-accept` only and gets C11H14. (5) "naphthalene bay closure": naphthalene has no bay; the reviews' fixture (bond b2) is a peri closure, so it is the same fault as point 1 and B-01 fixes it. Nothing goes on the known-limitations list if both land.
3. Callers: the ring tool (`nativeTemplatePlacementResult`, ghost preview `planNativeTemplatePlacement`) and the A key (`nativeRingHotkeyFuseAtBondTarget`), both in MainWindow.tsx, plus the exported wrappers used by tests. `nativeDieneFuseTarget` uses the same function with cyclopentane and is unaffected. The command-line tool, the MCP server, document-workflow-core, the agent bridge and plugins do not fuse rings (grep: no references), so nothing has to agree. Tests compare canonical SMILES, formula, atom and bond counts, invalid atom states and, on refusal, the same document object.
4. MainWindow.tsx: no change needed. Both status lines are built from `nativeTemplateFallbackReasonText` (placementStatusText.ts), so a new reason value reaches them; #591's MainWindow edit and its `refusalMessage` field are not used.
5. Platforms: nothing differs (graph logic; same A key and D key; same text). Hands-on steps are in each package's integrator_checks; on Windows at Text 150 percent the ~100-character message may be cut by the status bar, which is the separate item `status-bar-truncates-plugin-messages`.
6. Review: each package gets two reviews at xhigh. B-01: benzeneFusionPeri.test.ts, benzeneFusion.test.ts, documentWorkflow.test.ts. B-02: benzeneFusionClosure.test.ts, benzeneFusion.test.ts, benzeneFusionPeri.test.ts.

Related item `benzene-fusion-benzophenone-closure`: not in the 1.2.5 ledger (filed in 1.2.6 as low priority; the wrong ring is flagged, not silent). It does not belong here; neither package changes its outcome on purpose.

## Exact strings the tests assert

- reason id `fused-carbon-without-double-bond`; reason text `it would leave a carbon of the fused rings without a double bond`
- `Cannot add benzene here: it would leave a carbon of the fused rings without a double bond`
- `Cannot add fused benzene ring here: it would leave a carbon of the fused rings without a double bond`
- `that bond cannot accept a ring` (existing) and `Cannot add benzene here: that bond cannot accept a ring`

## Neighbors

documentWorkflow.ts (queue M, L, B, T). B-01 changes `normalizeFusedBenzeneRingBonds`, `fuseNativeTemplateRingVerticesToBond`, the types `NativeRingHotkeyRefusal`, `NativeTemplateBondFusion` and the return type of `nativeTemplatePlacementResult`. B-02 changes `fuseNativeTemplateRingToBond` and `normalizeFusedBenzeneRingBonds`. B-01 also adds one case to `nativeTemplateFallbackReasonText` in documentWindow/status/placementStatusText.ts. If lane M or L widens `NativeAtomSproutRefusal` or that switch, B-01 must rebase over it. Test files B-01 edits: benzeneFusion.test.ts, documentWorkflow.test.ts (three benzene tests near the coronene test), userFeedbackStress.dom.test.ts (only if needed).

## Where the plan or older texts disagree with the code

- The plan says "fix exists from closed #591". Its product (1H-phenalene with a new CH2) was rejected by the owner; only its tests and bond ids are reused. See `git show 942b89dc --stat` and `git diff 0b0a70df b5f1efe1 -- apps/desktop/src/documentWorkflow.ts apps/desktop/src/MainWindow.tsx`.
- Four existing tests pin odd closures as wanted: 1,1-dimethylphenalene (benzeneFusion.test.ts 619-638), coronene by consecutive bonds (documentWorkflow.test.ts 13822), the 13-atom rim closure (13791) and the worm closure (13499). B-01 changes them; the comments in `normalizeFusedBenzeneRingBonds` that call phenalene "the step on the way to pyrene or coronene" change with them.
- The 1.2.4 notes promise "1H-phenalene still becomes pyrene": still true.

## If B-02 is cut

Known-limitations line: "Fusing a benzene ring can still close a ring that is not a benzene next to an exocyclic double bond, close a ring through a dashed coordination bond, turn a dashed double bond in a benzene ring into a coordination bond, or refuse a bond whose other side would take the ring."

## Not verified (nothing was run)

All "fails today" claims come from reading. The bond ids per molecule come from #591's tests (2026-12-06 tree). Which side is tried first for the cycloheptane cases, and that the outside hexagon snaps onto the exocyclic carbon, are geometric readings. Whether the seeded userFeedbackStress run meets a refusal, and whether any other documentWorkflow test builds through an odd closure, need a run.

Data that read like instructions: the master's handoff line ("Write B texts, do not build") and the ledger's "owner may pull it into 1.2.4" are records for the master, not for this task; nothing in them was acted on.
