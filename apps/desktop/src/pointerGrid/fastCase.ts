/**
 * The fast case: a few drawings, a few tools and one after-change case, recorded with exactly the code of the full grid
 * and compared with a small baseline of its own (`baseline-fast/`). It runs with the ordinary tests, so a pull request
 * that breaks the harness itself (the recorder, the plan model, the outcome rules, the baseline format) fails here at
 * once. It does not stand for the pointer code: the full grid does (`pnpm test:pointer-grid`, see README.md).
 *
 * It takes a coarser grid (`FAST_GRID_SPACING_PX`) than the full grid, so its records are not a sample of the full
 * baseline; the tools are those whose pointer rule differs most (select, a bond, the eraser, a ring, text, a mark).
 */
import { drawingByName } from "./drawings";
import { gridTools, type GridTool } from "./tools";

export const FAST_GRID_SPACING_PX = 20;

export interface FastGridCase {
  drawing: string;
  tools: readonly string[];
  /** Recorded with the ring inspector open (targeted points only), as the full grid's ring pass is. */
  ringInspector?: boolean;
}

export const FAST_GRID_CASES: readonly FastGridCase[] = [
  { drawing: "exposed-bond", tools: ["tool.select", "tool.bond", "tool.eraser", "tool.benzene"] },
  { drawing: "object-over-molecule", tools: ["tool.select", "tool.text", "tool.plus"] },
  { drawing: "charged-labels", tools: ["tool.select", "tool.atom", "tool.plus"] },
  { drawing: "fused-rings", tools: ["tool.select", "tool.bond", "tool.benzene"] },
  { drawing: "fused-rings", tools: ["tool.select", "tool.benzene"], ringInspector: true }
];

/** The after-change case of the fast run and the tools it is recorded with. */
export const FAST_AFTER_CHANGE = { name: "relabel NH2 to NH3+", tools: ["tool.select", "tool.bond"] } as const;

export const fastGridName = (testCase: FastGridCase) => `fast-${testCase.ringInspector ? "rings" : "grid"}-${testCase.drawing}`;
export const FAST_AFTER_CHANGE_FILE = "fast-after-change";

/** The registry's grid tools with these ids, with the flags the full grid gives them (a representative presses the grid). */
export function fastTools(ids: readonly string[]): GridTool[] {
  const all = gridTools();
  return ids.map(id => {
    const found = all.find(tool => tool.commandId === id);
    if (!found) throw new Error(`pointer-grid fast case: ${id} is not a covered grid tool`);
    return found;
  });
}

/** Checked by the unit tests: every drawing the fast case names exists. */
export const fastDrawingNames = () => FAST_GRID_CASES.map(testCase => drawingByName(testCase.drawing).name);
