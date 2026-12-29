// @vitest-environment jsdom
/**
 * After-change cases: the picture changes (relabel, a label that covers or exposes a bond, a moved molecule, a bond
 * order change, and Undo and Redo of each) while the pointer stays still; HOVER and PRESS against FRESH on the new
 * picture. Compared exactly with `baseline/after-change.jsonl` (see afterChange.ts and baseline.ts).
 */
import { afterAll, beforeAll, it, vi } from "vitest";
import { AFTER_CHANGE_CASES, recordAfterChange } from "./afterChange";
import { checkBaseline, formatDifferences, type PointRecord } from "./baseline";
import { installGlobals, setClockAdvance } from "./harness";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

beforeAll(() => {
  installGlobals(vi);
  setClockAdvance(() => vi.setSystemTime(Date.now() + 1000));
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("after-change hover and press answers match the baseline", async () => {
  const records: PointRecord[] = [];
  for (const testCase of AFTER_CHANGE_CASES) records.push(...await recordAfterChange(testCase));
  const differences = checkBaseline("after-change", records);
  if (differences.length) throw new Error(formatDifferences("after-change", differences));
}, 900_000);
