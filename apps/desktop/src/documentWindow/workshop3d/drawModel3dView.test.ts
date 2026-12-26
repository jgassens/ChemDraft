// The window side of Draw 3D View with a fake window: a pull that never settles, a refusal at the commit's check, a page
// question answered after the document changed, and a fault of the window's own. MainWindow.drawModel3dView.dom.test.tsx
// runs the rest in the real window.
import type { ChemDraftDocument } from "@chemdraft/chem-core";
import { ensureRdkit } from "@chemdraft/rdkit-adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { drawSmiles } from "../../atomPull/atomPullTestKit";
import { OCL, axisTurn, storedDocument, storedShape } from "../../model3d/drawViewTestKit";
import {
  DRAW_MODEL3D_VIEW_CHANGED, DRAW_MODEL3D_VIEW_FAILED, DRAW_MODEL3D_VIEW_SETTLE_MS, DRAW_MODEL3D_VIEW_SETTLING, Model3dViewDrawer,
  type Model3dViewDrawerHost, type Model3dViewWorkshop
} from "./drawModel3dView";

const LIMIT = { timeout: 120_000 };

afterEach(() => { vi.restoreAllMocks(); });

async function stored(): Promise<{ document: ChemDraftDocument; id: string }> {
  const molecule = drawSmiles(await ensureRdkit(), "CCO");
  const { document } = storedDocument(molecule, await storedShape(molecule), { turn: axisTurn([0, 1, 0], 25), show: "3d" });
  return { document, id: molecule.id };
}

/** A window holding `document`, whose commit writes unless `commit` says otherwise. */
function windowFor(document: ChemDraftDocument, overrides: Partial<Model3dViewDrawerHost> = {}) {
  const state = { document, statuses: [] as string[], waited: 0, writes: 0 };
  const host: Model3dViewDrawerHost = {
    document: () => state.document,
    nativePartObjectId: () => undefined,
    drawingHeld: () => false,
    loadedEngines: () => undefined,
    loadEngines: async () => ({ rdkit: await ensureRdkit(), ocl: OCL }),
    workshop: () => undefined,
    cancelSpin3d: () => undefined,
    setStatus: message => { state.statuses.push(message); },
    commit: request => {
      request.check(request.document);
      state.document = request.document;
      state.writes += 1;
      request.committed();
      return true;
    },
    wait: async ms => { state.waited += ms; },
    ...overrides
  };
  return { host, state };
}

describe("Draw 3D View's drawer", () => {
  it("stores the newest shape at rest once a pull has had its time to settle", LIMIT, async () => {
    const { document, id } = await stored();
    const asks: boolean[] = [];
    const workshop: Model3dViewWorkshop = {
      finishLive: (_, force = false) => { asks.push(force); return !force; },
      expectNewDrawing: () => undefined
    };
    const { host, state } = windowFor(document, { workshop: () => workshop });
    await new Model3dViewDrawer(() => host).run(id);
    expect(state.statuses[0]).toBe(DRAW_MODEL3D_VIEW_SETTLING);
    expect(state.waited).toBeGreaterThanOrEqual(DRAW_MODEL3D_VIEW_SETTLE_MS);
    expect(asks.at(-1)).toBe(true);
    expect(state.writes).toBe(1);
  });

  it("says why in plain words when the commit's check refuses, and tells the Workshop no drawing is coming", LIMIT, async () => {
    const { document, id } = await stored();
    const expected: (string | undefined)[] = [];
    const workshop: Model3dViewWorkshop = { finishLive: () => false, expectNewDrawing: (_, updatedAt) => { expected.push(updatedAt); } };
    const { host, state } = windowFor(document, {
      workshop: () => workshop,
      // What the commit is about to write is another compound (its oxygen became a nitrogen): the check reads that one.
      commit: request => {
        const page = request.document.pages[0]!;
        const objects = page.objects.map(object => object.type !== "molecule" ? object : {
          ...object, atoms: object.atoms.map(atom => atom.element === "O" ? { ...atom, element: "N" } : atom)
        });
        request.check({ ...request.document, pages: [{ ...page, objects }, ...request.document.pages.slice(1)] });
        return true;
      }
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await new Model3dViewDrawer(() => host).run(id);
    expect(state.document).toBe(document);
    expect(state.statuses.at(-1)).toMatch(/^(The 3D view could not be drawn|Cannot|Couldn)/);
    expect(state.statuses.at(-1)).not.toContain(id);
    expect(expected.at(-1)).toBeUndefined();
  });

  it("writes nothing when the page question is answered after the document changed", LIMIT, async () => {
    const { document, id } = await stored();
    const { host, state } = windowFor(document, {
      commit: request => {
        state.document = { ...state.document, title: "Changed meanwhile" };
        return request.stillCurrent() ? true : false;
      }
    });
    await new Model3dViewDrawer(() => host).run(id);
    expect(state.statuses.at(-1)).toBe(DRAW_MODEL3D_VIEW_CHANGED);
    expect(state.document.title).toBe("Changed meanwhile");
  });

  it("puts a fault of the window's own in the console, and says plainly that something went wrong", LIMIT, async () => {
    const { document, id } = await stored();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { host, state } = windowFor(document, { cancelSpin3d: () => { throw new TypeError("cancel is not a function"); } });
    const drawer = new Model3dViewDrawer(() => host);
    await drawer.run(id);
    expect(state.statuses.at(-1)).toBe(DRAW_MODEL3D_VIEW_FAILED);
    expect(errors).toHaveBeenCalledWith("Draw 3D View failed:", expect.any(TypeError));
    expect(drawer.running).toBe(false);
  });
});
