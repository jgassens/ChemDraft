// The page's tools for an edit: RDKit starts loading when the editor is made, and the time its first load takes is
// not a click's time (C). RDKit here is a stand-in that takes longer to load than a click may take.
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_TIME_LIMIT_MS } from "./editEngine";
import { coneShape, drawn, fakeTools } from "./editTestKit";
import { growCarbon } from "./growCarbon";
import { pageEditTools } from "./pageTools";

const load = vi.hoisted(() => ({ ms: 0, started: 0 }));
vi.mock("../../plugins/rdkitAppLoader", () => ({
  loadRdkitWithAppLoader: async () => {
    load.started += 1;
    await new Promise(resolve => setTimeout(resolve, load.ms));
    return { ensureRdkit: async () => ({}) };
  }
}));
vi.mock("./drawingStereo", async original => ({
  ...await original<typeof import("./drawingStereo")>(),
  drawingStereo: () => ({ check: () => undefined, centers: new Set(), doubles: new Set() })
}));

describe("the page's edit tools", () => {
  it("start loading RDKit when the editor is made, and a click's clock starts once it is loaded (C)", async () => {
    load.ms = DEFAULT_TIME_LIMIT_MS + 300;
    const tools = { ...pageEditTools(), ...(({ checkStereo: _check, ...fakes }) => fakes)(fakeTools().tools) };
    const molecule = drawn([["C", 0, 0], ["C", 17, -10], ["C", 34, 0]], [[1, 2], [2, 3]]);
    const shape = await coneShape(molecule, [0, 0, 0, 1.26, 0.89, 0, 2.52, 0, 0]);
    const result = await growCarbon({ molecule, shape, atomId: molecule.atoms[0]!.id, tools });
    expect(result.status, result.status === "refused" ? result.reason : "").toBe("grown");
    // Loaded once, from the making of the tools: the click did not start it.
    expect(load.started).toBe(1);
    // An abort while it loads still ends the click at once.
    const abort = new AbortController();
    abort.abort();
    await expect(tools.loaded!(abort.signal)).resolves.toBeUndefined();
    tools.spare?.end();
  }, 10_000);
});
