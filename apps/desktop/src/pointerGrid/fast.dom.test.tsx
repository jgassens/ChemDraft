// @vitest-environment jsdom
/**
 * The fast case (see fastCase.ts): runs with the ordinary tests, in well under 30 seconds, against `baseline-fast/`.
 */
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { AFTER_CHANGE_CASES, recordAfterChange } from "./afterChange";
import { checkBaseline, FAST_BASELINE_DIR, formatDifferences } from "./baseline";
import { drawingByName } from "./drawings";
import { FAST_AFTER_CHANGE, FAST_AFTER_CHANGE_FILE, FAST_GRID_CASES, FAST_GRID_SPACING_PX, fastGridName, fastTools } from "./fastCase";
import { recordGrid } from "./gridRun";
import { installGlobals, setClockAdvance, uninstallGlobals } from "./harness";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

// Well inside the 30 s the case is held to on this machine; a slow shared host is allowed more.
const FAST_TIMEOUT_MS = process.env.CI ? 120_000 : 60_000;

beforeAll(() => {
  installGlobals(vi);
  setClockAdvance(() => vi.setSystemTime(Date.now() + 1000));
});
afterAll(() => uninstallGlobals(vi));

describe("pointer grid, fast case", () => {
  for (const testCase of FAST_GRID_CASES) {
    it(`${testCase.ringInspector ? "rings " : ""}${testCase.drawing}: hover, fresh, press, catcher and visible answers match the fast baseline`, async () => {
      const { records, points, notes, unobservable } = await recordGrid(drawingByName(testCase.drawing), fastTools(testCase.tools), { spacing: FAST_GRID_SPACING_PX, ringInspector: testCase.ringInspector });
      const differences = checkBaseline(fastGridName(testCase), records, { points, notes, unobservable }, FAST_BASELINE_DIR);
      if (differences.length) throw new Error(formatDifferences(fastGridName(testCase), differences));
    }, FAST_TIMEOUT_MS);
  }

  it(`after change (${FAST_AFTER_CHANGE.name}): hover and press answers match the fast baseline`, async () => {
    const testCase = AFTER_CHANGE_CASES.find(candidate => candidate.name === FAST_AFTER_CHANGE.name);
    if (!testCase) throw new Error(`pointer-grid fast case: no after-change case "${FAST_AFTER_CHANGE.name}"`);
    const records = await recordAfterChange(testCase, FAST_AFTER_CHANGE.tools);
    const differences = checkBaseline(FAST_AFTER_CHANGE_FILE, records, undefined, FAST_BASELINE_DIR);
    if (differences.length) throw new Error(formatDifferences(FAST_AFTER_CHANGE_FILE, differences));
  }, FAST_TIMEOUT_MS);
});
