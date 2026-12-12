Owner question B-odd-closure-workflow (blocking: landing, in B-01) stays open but is narrowed: the new rule keeps every closure through a drawn methyl, CH2, cation, anion or radical carbon (1-methylnaphthalene through its methyl now commits as 1H-phenalene), and still refuses consecutive-click pyrene and coronene, perylene by any click order, and the 1,1-dimethylphenalene b8/b9 peri closures. Assumed: yes, that is the line. Cut unchanged: B-01 (peri refusal, ledger peri item and edge case 5), then B-02 (edge cases 1 to 4); B-02 can be dropped whole (see "If B-02 is cut").

None of the faults is fixed at 3ada4f8a1 (the ledger's documentWorkflow.ts:4737 at 5dd718f1 is now `penalizedBondIds` at 4356 and `nativeAromaticMatchingIsBetter` at 4770).

## The rule (B-01)

A benzene fusion is refused when its result would leave without a double bond (or two aromatic bonds) a carbon the fusion adds or a carbon drawn with one; only a carbon drawn without one (sp3, cation, anion, radical) may be that carbon. Built as a check after the existing matching (`changesAtom`) plus one retry per drawn system carbon without a double bond, with that carbon excluded (`bestKekule(new Set([id]))`). The existing dative/unpaired check runs first, so every fusion refused today keeps `bond-cannot-accept`; the new reason replaces only commits.

## The six points of the task

1. Peri case: holds at 3ada4f8a1. The final check (4439-4445) allows one unpaired new-ring carbon and never asks whether it was drawn; the shared-bond penalty leaves the drawn central carbon out (9bH-phenalene). After B-01 the user sees `Cannot add benzene here: it would leave a carbon of the fused rings without a double bond` (ring tool) or `Cannot add fused benzene ring here: it would leave a carbon of the fused rings without a double bond` (A key); nothing changes, no ghost, no undo entry. Ordinary fusions and closures in which every carbon pairs commit unchanged.
2. Closure cases. (1) methylenecycloheptane `C=C1CCCCCC1`: holds; B-02 (the leftover carbon is drawn sp3, so B-01 allows it). (2) dashed `CN`: holds; B-02 refuses (`bond-cannot-accept`). (3) dashed double in Kekule benzene: holds; B-02 keeps styled bonds at their order. (4) methylcycloheptane `CC1CCCCCC1`: holds (first-side refusal ends the loop, 3645-3651); B-02 falls through after `bond-cannot-accept`, which B-01 preserves. (5) "naphthalene bay closure": naphthalene has no bay; the reviews' fixture (bond b2) is a peri closure, refused by B-01. Nothing goes on the known-limitations list if both land.
3. Callers: the ring tool (`nativeTemplatePlacementResult`, ghost `planNativeTemplatePlacement`) and the A key (`nativeRingHotkeyFuseAtBondTarget`), plus exported wrappers in tests. `nativeDieneFuseTarget` uses cyclopentane, unaffected. The CLI, MCP server, document-workflow-core, agent bridge and plugins do not fuse rings, so nothing has to agree.
4. MainWindow.tsx: no change; both status lines are built from `nativeTemplateFallbackReasonText` (placementStatusText.ts).
5. Platforms: nothing differs (graph logic, same key, same text). Hands-on steps are in integrator_checks; at Text 150 percent the message may be cut (separate item `status-bar-truncates-plugin-messages`).
6. Review: two reviews at xhigh each. B-01: benzeneFusionPeri.test.ts, benzeneFusion.test.ts, documentWorkflow.test.ts. B-02: benzeneFusionClosure.test.ts, benzeneFusion.test.ts, benzeneFusionPeri.test.ts.

`benzene-fusion-benzophenone-closure` is a 1.2.6 item (low priority; the wrong ring is flagged, not silent) and does not belong here.

## Exact strings the tests assert

- reason `fused-carbon-without-double-bond`; text `it would leave a carbon of the fused rings without a double bond`
- the two status lines of point 1; `that bond cannot accept a ring` and `Cannot add benzene here: that bond cannot accept a ring` (B-02)

## Neighbors

documentWorkflow.ts (queue M, L, B, T). B-01 changes `normalizeFusedBenzeneRingBonds` (new local `bestKekule`, `changesAtom`, retry), `fuseNativeTemplateRingVerticesToBond`, the types `NativeRingHotkeyRefusal`, `NativeTemplateBondFusion` and the return type of `nativeTemplatePlacementResult`; it adds one case to `nativeTemplateFallbackReasonText` (placementStatusText.ts). B-02 changes `fuseNativeTemplateRingToBond` and `normalizeFusedBenzeneRingBonds`. If lane M or L widens `NativeAtomSproutRefusal` or that switch, B-01 rebases over it.

## Where the plan or older texts disagree with the code

- The plan says "fix exists from closed #591"; its product (1H-phenalene with a new CH2) was rejected. Only its tests and bond ids are reused (`git show 942b89dc:apps/desktop/src/__tests__/benzeneFusionPeri.test.ts`). Its row "1-methylnaphthalene through its methyl" (b9 b10, product `C1=Cc2cccc3cccc(c23)C1`) is kept as a commit: there the CH2 is the drawn methyl.
- Four existing tests pin closures the rule refuses: 1,1-dimethylphenalene b8/b9 (benzeneFusion.test.ts 619-638), consecutive coronene (documentWorkflow.test.ts 13822), the 13-atom rim closure (13791), the worm closure (13499).

## Round 2

1. HIGH, parity is not the owner's line (cation, radical counterexamples): agreed. The parity pre-check is gone; the rule above replaces it. Rows pin `[CH2+]`, `[CH2-]` and `[CH2]` naphthalenylmethyl through b9/b10 to `[CH+]1C=Cc2cccc3cccc1c23`, `[CH-]1C=Cc2cccc3cccc1c23` and `[CH]1C=Cc2cccc3cccc1c23`, and 1-methylnaphthalene to 1H-phenalene. The safety net alone is not enough: the first matching leaves the drawn central carbon out in exactly these cases, so the retry is needed to accept them, and the safety net alone would not stop a new CH2, which the owner ruled out.
2. MEDIUM, gem-dimethyl b8/b9 "valid today": I did not follow the instruction to accept it. Counting: the closure gives a 16-carbon pyrene skeleton with one quaternary carbon, so 15 carbons must pair and one more carbon is left without a double bond, either a new carbon (a CH2 on an added atom, #591's rejected product) or a drawn aromatic carbon (the 9bH fault). The existing test only checks the quaternary carbon's bonds (E4665), so "valid" there means no invalid valence, not unchanged drawn chemistry. B-01 refuses b8/b9 and the owner question names the loss. The rim, worm and consecutive-coronene losses are named there too; the alternate-order coronene and the phenanthrene-bay pyrene keep acceptance rows. Perylene: round 1 made no perylene claim (only benzo[ghi]perylene to coronene, which has a row); a check of all 120 orders of its five rings shows every order has a step adding three carbons to an all-aromatic even system, so perylene cannot be clicked under the rule (it likely can today, through the odd intermediate; not run). It is listed in the owner question.
3. LOW: the 1.2.4 known-limitation removal is dropped (that line exists only in plan-124's notes draft, E4657). Each package names its release-note text once in integrator_checks as "Text for the 1.2.5 release notes", with no path.
B-02: only two sentences changed (what B-01 now does, and that `bestKekule` and its retry also exclude styled-double atoms) and the release-note label.

## If B-02 is cut

Known-limitations line: "Fusing a benzene ring can still close a ring that is not a benzene next to an exocyclic double bond, close a ring through a dashed coordination bond, turn a dashed double bond in a benzene ring into a coordination bond, or refuse a bond whose other side would take the ring."

## Not verified (nothing was run)

All "fails today" claims come from reading. Bond ids come from #591's tests (2026-12-06 tree); that the ion and radical SMILES depict like 1-methylnaphthalene; which carbon today's first matching leaves out; that the radical round-trips through the canonical helper; the worm count; whether any other test commits a fusion leaving a new carbon without a double bond. Side order and snapping for the cycloheptane cases (B-02) are geometric readings.

Data that read like instructions: the master's handoff line ("Write B texts, do not build") and the ledger's "owner may pull it into 1.2.4" are records, not instructions to this task; not acted on.
