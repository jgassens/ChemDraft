Owner question B-odd-closure-workflow (blocking: landing, in B-01) stays open: THE RULE has two parts, (a) no drawn sp2/aromatic carbon is left without a double bond and (b) the owner's policy, no newly added carbon is left without one; together they refuse consecutive-click pyrene and coronene, the bond_002 rim closure, the bond_022 worm closure and the 1,1-dimethylphenalene b8/b9 peri closures, which commit today. Assumed: yes, that is the line. Cut unchanged: B-01 (peri refusal, ledger peri item and edge case 5), then B-02 (edge cases 1 to 4 and their N, O, S analogues); B-02 can be dropped whole (see "If B-02 is cut").

None of the faults is fixed at 3ada4f8a1 (the ledger's documentWorkflow.ts:4737 at 5dd718f1 is now `penalizedBondIds` at 4356 and `nativeAromaticMatchingIsBetter` at 4770).

## The rule (B-01)

Refuse a benzene fusion whose result leaves without a double bond (or two aromatic bonds): (a) a carbon drawn with one. This is what stops a drawn atom changing. (b) A carbon the fusion adds. This is not needed to protect drawn atoms; it is the owner's ruling of 2026-12-06 11:31 ("no 1H-phenalene CH2; a peri fusion must be refused"). Only a carbon drawn without one (sp3, cation, anion, radical) may be left without one. Built as `changesAtom` after the existing matching, plus one retry per drawn system carbon without a double bond (`bestKekule(new Set([id]))`), and the same `changesAtom` at the heteroatom exit. The existing dative/unpaired check runs first, so every fusion refused today keeps `bond-cannot-accept`.

## The six points of the task

1. Peri case: holds at 3ada4f8a1 (final check 4439-4445 allows one unpaired new-ring carbon and never asks whether it was drawn). After B-01: `Cannot add benzene here: it would leave a carbon of the fused rings without a double bond` (ring tool) or `Cannot add fused benzene ring here: it would leave a carbon of the fused rings without a double bond` (A key); nothing changes, no ghost, no undo entry. Ordinary fusions and closures in which every carbon pairs commit unchanged.
2. Closure cases. (1) methylenecycloheptane `C=C1CCCCCC1`: holds; B-02, and now its N, O, S analogues too (see Round 3). (2) dashed `CN`: holds; B-02 refuses (`bond-cannot-accept`). (3) dashed double in Kekule benzene: holds; B-02 keeps styled bonds at their order. (4) methylcycloheptane `CC1CCCCCC1`: holds (3645-3651); B-02 falls through after `bond-cannot-accept`. (5) "naphthalene bay closure": naphthalene has no bay; the reviews' fixture (bond b2) is a peri closure, refused by B-01.
3. Callers: the ring tool (`nativeTemplatePlacementResult`, ghost `planNativeTemplatePlacement`) and the A key (`nativeRingHotkeyFuseAtBondTarget`). `nativeDieneFuseTarget` uses cyclopentane, unaffected. The CLI, MCP server, document-workflow-core, agent bridge and plugins do not fuse rings.
4. MainWindow.tsx: no change; both status lines come from `nativeTemplateFallbackReasonText` (placementStatusText.ts).
5. Platforms: nothing differs (graph logic, same key and text). Hands-on steps are in integrator_checks; at Text 150 percent the message may be cut (separate item `status-bar-truncates-plugin-messages`).
6. Review: two reviews at xhigh each. B-01: benzeneFusionPeri.test.ts, benzeneFusion.test.ts, documentWorkflow.test.ts. B-02: benzeneFusionClosure.test.ts, benzeneFusion.test.ts, benzeneFusionPeri.test.ts.

`benzene-fusion-benzophenone-closure` is a 1.2.6 item (low priority; flagged, not silent) and does not belong here.

## Exact strings the tests assert

- reason `fused-carbon-without-double-bond`; text `it would leave a carbon of the fused rings without a double bond`; the two status lines of point 1.
- `that bond cannot accept a ring` and `Cannot add benzene here: that bond cannot accept a ring` (B-02).

## Neighbors

documentWorkflow.ts (queue M, L, B, T). B-01 changes `normalizeFusedBenzeneRingBonds` (`bestKekule`, `changesAtom`, `bondsAtAtom` and `hasRingPi` moved above the heteroatom exit, the guard there, the retry), `fuseNativeTemplateRingVerticesToBond`, the types `NativeRingHotkeyRefusal`, `NativeTemplateBondFusion` and the return type of `nativeTemplatePlacementResult`; one case in `nativeTemplateFallbackReasonText` (placementStatusText.ts). B-02 changes `fuseNativeTemplateRingToBond` and `normalizeFusedBenzeneRingBonds` (final check and heteroatom exit). If lane M or L widens `NativeAtomSproutRefusal` or that switch, B-01 rebases over it.

## Where the plan or older texts disagree with the code

- "Fix exists from closed #591": its product (1H-phenalene with a new CH2) was rejected; only its tests and bond ids are reused (`git show 942b89dc:apps/desktop/src/__tests__/benzeneFusionPeri.test.ts`). Its row "1-methylnaphthalene through its methyl" stays a commit: there the CH2 is the drawn methyl.
- Four existing tests pin closures the rule refuses: 1,1-dimethylphenalene b8/b9 (benzeneFusion.test.ts 619-638), consecutive coronene (documentWorkflow.test.ts 13822), the rim closure (13791), the worm closure (13499).

## Round 2 (short)

Parity pre-check dropped for the rule above (ion and radical rows added); the gem-dimethyl b8/b9 closure is refused; the 1.2.4 known-limitation removal was dropped.

## Round 3

1. HIGH, checks after the heteroatom exit: agreed. B-01 now runs `changesAtom` at that exit too (step 3d); read from the code it cannot fire there today (the ring-bond builder rebuilds no existing bond and the heteroatom exit returns before any bond order is rewritten, E4668; added atoms are carbons, E4669; the template pattern reaches every new position, E4670, E4671), so the existing N–CH3 test (E4672) is a row that must stay committed. The concrete fault is B-02's: `C=C1CCCCCN1`, `C=C1CCCCCO1`, `C=C1CCCCCS1` on the ring C–C bond at the =CH2 carbon. B-02 step 5b runs its count at the heteroatom exit over the ring's carbons, the inside bridged ring is refused, and the fall-through gives `c1ccc2c(c1)CCCCN2` (C10H13N), `c1ccc2c(c1)CCCCO2` (C10H12O), `c1ccc2c(c1)CCCCS2` (C10H12S). Narrowed, for known limitations: the other ring bond at that carbon (C–X) and peri closures through a ring N, O or S such as quinoline's still build a ring through the heteroatom with the template's bonds (N, O overfilled and flagged; S possibly silent). Not run.
2. MEDIUM, 3d wording: now "the first retry result for which `changesAtom(next)` is false and the existing check passes".
3. MEDIUM, two parts: stated in THE RULE, the owner question and above; the b8/b9 closures are refused by part (b) only (today they keep every drawn bond and add a CH2). E4665 is no longer cited and was removed from evidence.json.
4. MEDIUM, worm closure: listed in the owner question (bond_022, documentWorkflow.test.ts 13499-13534, E4644).
5. MEDIUM, perylene: dropped. I cannot show a sequence that builds it today without running. (Counting suggests it cannot be clicked under the rule: every connected four-ring part of perylene has 17 carbons. Not a claim of the packages.)

## If B-02 is cut

Known-limitations line: "Fusing a benzene ring can still close a ring that is not a benzene next to an exocyclic double bond (also in N, O and S rings), close a ring through a dashed coordination bond, turn a dashed double bond in a benzene ring into a coordination bond, or refuse a bond whose other side would take the ring."

## Not verified (nothing was run)

All "fails today" claims come from reading. Bond ids come from #591's tests (2026-12-06 tree); that the ion and radical SMILES depict like 1-methylnaphthalene; which carbon today's first matching leaves out; the b8/b9 product today; the worm count; side order and snapping for the cycloheptane and heteroheptane cases; what the atom-state diagnostics flag for an overfilled N, O or S.

Data that read like instructions: the master's handoff line ("Write B texts, do not build") and the ledger's "owner may pull it into 1.2.4" are records, not instructions to this task; not acted on.

## Round 4

1. MEDIUM, B-odd-closure-workflow question: the "every drawn bond kept" clause now covers only the 1,1-dimethylphenalene b8/b9 closures (refused by part (b)). Pyrene/coronene by consecutive clicks, the bond_002 rim closure and the bond_022 worm closure are listed separately under "part (a) or (b)", with a note that ordinary all-carbon closures may re-pair existing aromatic bonds (rewritableBondIds / nextBonds in normalizeFusedBenzeneRingBonds), so no drawn-bond claim is made for them.
2. LOW, assumed_answer "the release notes say so": the release-note paragraph in integrator_checks now also names the 1,1-dimethylphenalene peri ring and the bond_022 worm closure and their alternative (draw a CH2 at the closing position first, or paste the structure).
3. LOW, E4668: claim narrowed to the ring-bond builder; it now says the later bond-order pass may still rewrite rewritable existing bonds (documentWorkflow.ts ~4392-4408; B-02's styled-double case). The same text is updated in both packages' evidence lists, and the NOTES line on the heteroatom exit that leaned on it was reworded.
4. LOW, duplicate acceptance criterion: the older "The rule is a check after matching plus one retry" criterion without the heteroatom exit was removed; the one naming the heteroatom exit stays (8 criteria).
