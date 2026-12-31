// @vitest-environment jsdom
/**
 * A recording whose window fails to mount part way leaves no window installed: every recorder sets up inside its `try`,
 * so the `finally` unmounts what a failed mount began.
 */
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { AFTER_CHANGE_CASES, recordAfterChange } from "./afterChange";
import { installGlobals, MountedWindow, uninstallGlobals } from "./harness";
import { recordSelectionCoverage } from "./selectionCoverage";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

beforeAll(() => installGlobals(vi));
afterAll(() => uninstallGlobals(vi));

/** A mount that gets as far as putting its container and root in place, then fails. */
function failingMount() {
  const unmounts: MountedWindow[] = [];
  vi.spyOn(MountedWindow.prototype, "mount").mockImplementation(async function (this: MountedWindow) {
    this.container = globalThis.document.createElement("div");
    globalThis.document.body.append(this.container);
    this.root = createRoot(this.container);
    throw new Error("pointer-grid: the window did not mount");
  });
  const unmount = MountedWindow.prototype.unmount;
  vi.spyOn(MountedWindow.prototype, "unmount").mockImplementation(async function (this: MountedWindow) {
    unmounts.push(this);
    return unmount.call(this);
  });
  return unmounts;
}

it("the after-change recorder unmounts a window that failed to mount", async () => {
  const unmounts = failingMount();
  await expect(recordAfterChange(AFTER_CHANGE_CASES[0]!, ["tool.select"])).rejects.toThrow(/did not mount/);
  expect(unmounts).toHaveLength(1);
  expect(globalThis.document.body.children).toHaveLength(0);
  vi.restoreAllMocks();
});

it("the selection-coverage recorder unmounts a window that failed to mount", async () => {
  const unmounts = failingMount();
  await expect(recordSelectionCoverage({ writes: [] })).rejects.toThrow(/did not mount/);
  expect(unmounts).toHaveLength(1);
  expect(globalThis.document.body.children).toHaveLength(0);
  vi.restoreAllMocks();
});
