/**
 * A vitest reporter for the dedicated pointer-grid config: when the whole run took longer than `FOLDER_BUDGET_MS`, it
 * says so and fails the run, even though every shard passed. A harness that has slowed past its budget is a finding, not
 * a pass (README.md).
 */
import type { Reporter } from "vitest/reporters";
import { FOLDER_BUDGET_MS } from "./budget";

export default class BudgetReporter implements Reporter {
  private started = Date.now();

  onInit() {
    this.started = Date.now();
  }

  onFinished() {
    const elapsed = Date.now() - this.started;
    const seconds = (ms: number) => `${(ms / 1000).toFixed(0)} s`;
    if (elapsed > FOLDER_BUDGET_MS) {
      process.stderr.write(`\npointer-grid: the run took ${seconds(elapsed)}, over its budget of ${seconds(FOLDER_BUDGET_MS)} (apps/desktop/src/pointerGrid/budget.ts). Failing.\n`);
      process.exitCode = 1;
    } else {
      process.stderr.write(`\npointer-grid: the run took ${seconds(elapsed)}, within its budget of ${seconds(FOLDER_BUDGET_MS)}.\n`);
    }
  }
}
