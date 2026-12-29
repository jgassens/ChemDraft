// @vitest-environment jsdom
/**
 * Selection coverage records for the metal-ligand drawing (see selectionCoverage.ts), compared exactly with
 * `baseline/selection.jsonl`.
 */
import { afterAll, beforeAll, it, vi } from "vitest";
import { checkBaseline, formatDifferences } from "./baseline";
import { installGlobals, setClockAdvance, uninstallGlobals } from "./harness";
import { recordSelectionCoverage, type ClipboardCapture } from "./selectionCoverage";
import { SHARD_TIMEOUT_MS } from "./budget";

const capture = vi.hoisted((): ClipboardCapture => ({ writes: [] }));

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));
// Copy writes the selection payload to the clipboard writer (stood in for here, its items kept), then a picture.
vi.mock("../selectionClipboard", () => ({
  selectionClipboardImageItems: vi.fn(async () => ({ items: [], warnings: [] }))
}));
vi.mock("../clipboard", async original => ({
  ...await original<typeof import("../clipboard")>(),
  readClipboardPayload: vi.fn(async () => ({ types: [], textItems: [] })),
  writeClipboardItems: vi.fn(async (items: Array<{ type: string; text?: string }>) => {
    capture.writes.push(items);
    return { ok: true, written: items.map(item => item.type), failed: [], warnings: [] };
  })
}));

beforeAll(() => {
  installGlobals(vi);
  setClockAdvance(() => vi.setSystemTime(Date.now() + 1000));
});
afterAll(() => uninstallGlobals(vi));

it("metal-ligand selection coverage matches the baseline", async () => {
  const records = await recordSelectionCoverage(capture);
  const differences = checkBaseline("selection", records);
  if (differences.length) throw new Error(formatDifferences("selection", differences));
}, SHARD_TIMEOUT_MS);
