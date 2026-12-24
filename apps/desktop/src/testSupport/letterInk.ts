import { atomLabelRunAdvance, atomLabelRunClipShapes, planMoleculeAtomLabels } from "@chemdraft/layout-engine";
import type { MoleculeObject } from "@chemdraft/chem-core";

/**
 * The ink box of every glyph a molecule's labels draw, from the label plans and their clip shapes: what a point must be off to be
 * blank paper, found without the press boxes (`nativeAtomLabelPressBoxes`, `atomLabelAtPoint`) that the code under test reads.
 */
export const letterInk = (molecule: MoleculeObject) => planMoleculeAtomLabels(molecule).flatMap(plan => plan.layout.runs.flatMap(run => {
  const advance = atomLabelRunAdvance(run, plan.drawingStyle);
  let x = run.textAnchor === "middle" ? run.x - advance / 2 : run.textAnchor === "end" ? run.x - advance : run.x;
  return [...run.text].flatMap(text => {
    const glyph = { ...run, text, x, textAnchor: "start" as const };
    x += atomLabelRunAdvance(glyph, plan.drawingStyle);
    return (atomLabelRunClipShapes([glyph], plan.drawingStyle) ?? []).map(({ box }) => ({
      atomId: plan.atom.id, text, script: run.script, x: plan.anchor.x + box.x, y: plan.anchor.y + box.y, width: box.width, height: box.height }));
  });
}));
export type LetterInk = ReturnType<typeof letterInk>[number];
/** Whether `point` lies in an ink box of `ink`, or within `slack` px of one. */
export const onInk = (ink: ReadonlyArray<LetterInk>, point: { x: number; y: number }, slack = 0) => ink.some(box =>
  point.x >= box.x - slack && point.x <= box.x + box.width + slack && point.y >= box.y - slack && point.y <= box.y + box.height + slack);
export const centerOf = (box: LetterInk) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
