// @vitest-environment jsdom
/**
 * A press on the page asks the one resolver, and hands a molecule's part on with that answer. It asks with the same
 * `includeRings` the press on the molecule's own catcher uses (the ring inspector's state), so the two never resolve one
 * point two ways.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { benzeneChain } from "../../pointerGrid/drawings";
import { installGlobals, MountedWindow, setClockAdvance, uninstallGlobals } from "../../pointerGrid/harness";
import * as pointerResolver from "../../interaction/pointerResolver";

vi.mock("../../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

beforeAll(() => {
  installGlobals(vi);
  setClockAdvance(() => vi.setSystemTime(Date.now() + 1000));
});
afterAll(() => uninstallGlobals(vi));

describe.each([true, false])("a press on the page with the ring inspector open: %s", ringInspector => {
  it("resolves with the ring inspector's state, as the press on a molecule does", async () => {
    const window = new MountedWindow();
    try {
      await window.mount(benzeneChain.build(), "tool.select", { ringInspector });
      const resolve = vi.spyOn(pointerResolver, "resolvePointer");
      // Blank paper well away from the drawing: the page's own handler resolves it.
      const blank = { x: 60, y: 60 };
      await window.pointer("pointerdown", blank, window.page());
      await window.pointer("pointerup", blank, window.page());
      const onPage = resolve.mock.calls.filter(([input]) => input.surface === window.page());
      expect(onPage.length).toBeGreaterThan(0);
      for (const [input] of onPage) expect(input.includeRings ?? false).toBe(ringInspector);
      resolve.mockRestore();
    } finally {
      await window.unmount();
    }
  });
});
