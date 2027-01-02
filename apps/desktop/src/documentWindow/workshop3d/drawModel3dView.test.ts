// The window side of Draw 3D View with a fake window: a document that changes while the readers load, a refusal at the
// commit's check, a commit that writes nothing, a page question answered after the document changed, and a fault of the
// window's own. MainWindow.drawModel3dView.dom.test.tsx runs the rest in the real window.
import { createEmptyDocument, type ChemDraftDocument, type Model3dReadResult, type MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit } from "@chemdraft/rdkit-adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { drawSmiles } from "../../atomPull/atomPullTestKit";
import { zincWithFourWaters } from "../../model3d/zincTestKit";
import { OCL, axisTurn, storedDocument, storedShape } from "../../model3d/drawViewTestKit";
import {
  DRAW_MODEL3D_VIEW_CHANGED, DRAW_MODEL3D_VIEW_DRAWING_HELD, DRAW_MODEL3D_VIEW_FAILED, DRAW_MODEL3D_VIEW_LOADING,
  DRAW_MODEL3D_VIEW_SELECT, DRAW_MODEL3D_VIEW_SETTLING, drawModel3dViewDisabledReason, drawModel3dViewTarget,
  Model3dViewDrawer, type Model3dViewDrawerHost, type Model3dViewWorkshop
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
  const state = { document, statuses: [] as string[], writes: 0 };
  const host: Model3dViewDrawerHost = {
    tabId: () => "tab",
    document: () => state.document,
    nativePartObjectIds: () => [],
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
    },
    ...overrides
  };
  return { host, state };
}

/** A Workshop with no live model moving, which notes what it is asked. */
function workshopFor(unsettled: () => boolean = () => false) {
  const asked = { finished: 0, folded: 0 };
  const workshop: Model3dViewWorkshop = {
    unsettled, finishLive: () => { asked.finished += 1; return true; }, foldNewDrawing: () => { asked.folded += 1; }
  };
  return { workshop, asked };
}

/** Readers that load when the test says, after `meanwhile` has happened to the window. */
async function changeWhileLoading(window_: ReturnType<typeof windowFor>, meanwhile: () => void) {
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  const load = window_.host.loadEngines;
  window_.host.loadEngines = async () => { await gate; return load(); };
  const run = new Model3dViewDrawer(() => window_.host).run();
  meanwhile();
  open();
  await run;
}

describe("Draw 3D View's drawer", () => {
  const selected = (document: ChemDraftDocument, id: string): ChemDraftDocument =>
    ({ ...document, selection: { pageId: document.pages[0]!.id, objectIds: [id] } });

  for (const [what, other] of [
    // The same file open twice: every id is the same, and only the document object tells them apart.
    ["another tab holding the same molecule ids is now in front", (document: ChemDraftDocument) => structuredClone(document)],
    ["an edit was made", (document: ChemDraftDocument) => ({ ...document, title: "Edited meanwhile" })],
    ["Undo went back to an earlier document", (document: ChemDraftDocument) => ({ ...document, pages: [...document.pages] })]
  ] as const) {
    it(`writes nothing when ${what} while the readers load`, LIMIT, async () => {
      const { document, id } = await stored();
      const { workshop, asked } = workshopFor();
      const window_ = windowFor(selected(document, id), { workshop: () => workshop });
      let now!: ChemDraftDocument;
      await changeWhileLoading(window_, () => { window_.state.document = now = other(window_.state.document); });
      expect(window_.state.statuses.at(-1)).toBe(DRAW_MODEL3D_VIEW_CHANGED);
      expect(window_.state.document).toBe(now);
      expect(window_.state.writes).toBe(0);
      // Only the first finishing, on the document it was asked for: the other one's models are left alone.
      expect(asked.finished).toBe(1);
    });
  }

  it("asks again, once the readers have loaded, whether a drawing is held or the model moves", LIMIT, async () => {
    const { document, id } = await stored();
    for (const which of ["held", "moving"] as const) {
      let later = false;
      const { workshop } = workshopFor(() => which === "moving" && later);
      const window_ = windowFor(selected(document, id), {
        workshop: () => workshop, drawingHeld: () => which === "held" && later
      });
      await changeWhileLoading(window_, () => { later = true; });
      expect(window_.state.statuses.at(-1)).toBe(which === "held" ? DRAW_MODEL3D_VIEW_DRAWING_HELD : DRAW_MODEL3D_VIEW_SETTLING);
      expect(window_.state.writes).toBe(0);
    }
  });

  it("refuses parts of two molecules as it refuses two selected", LIMIT, async () => {
    const molecule = drawSmiles(await ensureRdkit(), "CCO");
    const { document } = storedDocument(molecule, await storedShape(molecule), { show: "3d" },
      [{ ...molecule, id: "other", x: molecule.x + 200, atoms: molecule.atoms.map(atom => ({ ...atom, x: atom.x + 200 })) }]);
    let parts = ["other", molecule.id];
    const window_ = windowFor(document, { nativePartObjectIds: () => parts });
    const drawer = new Model3dViewDrawer(() => window_.host);
    await drawer.run();
    expect(window_.state.statuses).toEqual([DRAW_MODEL3D_VIEW_SELECT]);
    expect(window_.state.writes).toBe(0);
    parts = [molecule.id];
    await drawer.run();
    expect(window_.state.writes).toBe(1);
  });

  it("does nothing while the live model moves, before it even reads the record", LIMIT, async () => {
    const { document, id } = await stored();
    const { workshop, asked } = workshopFor(() => true);
    // No record at all, as while a first model is opening.
    const bare = { ...document, pages: document.pages.map(page => ({
      ...page, objects: page.objects.map(object => ({ ...object, compatibility: undefined }))
    })) };
    const { host, state } = windowFor(bare, { workshop: () => workshop });
    await new Model3dViewDrawer(() => host).run(id);
    expect(state.statuses).toEqual([DRAW_MODEL3D_VIEW_SETTLING]);
    expect(asked.finished).toBe(0);
    expect(state.writes).toBe(0);
  });

  it("folds nothing and says nothing was drawn when the commit calls back without having written", LIMIT, async () => {
    const { document, id } = await stored();
    const { workshop, asked } = workshopFor();
    let written: boolean | undefined;
    const { host, state } = windowFor(document, {
      workshop: () => workshop,
      commit: request => { written = request.committed(); }
    });
    await new Model3dViewDrawer(() => host).run(id);
    expect(written).toBe(false);
    expect(asked.folded).toBe(0);
    expect(state.statuses.join(" ")).not.toContain("Drew");
  });

  it("says why in plain words when the commit's check refuses, and tells the Workshop no drawing is coming", LIMIT, async () => {
    const { document, id } = await stored();
    const { workshop, asked } = workshopFor();
    const { host, state } = windowFor(document, {
      workshop: () => workshop,
      // What the commit is about to write is another compound (its oxygen became a nitrogen): the check reads that one.
      commit: request => {
        const page = request.document.pages[0]!;
        const objects = page.objects.map(object => object.type !== "molecule" ? object : {
          ...object, atoms: object.atoms.map(atom => atom.element === "O" ? { ...atom, element: "N" } : atom)
        });
        request.check({ ...request.document, pages: [{ ...page, objects }, ...request.document.pages.slice(1)] });
      }
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await new Model3dViewDrawer(() => host).run(id);
    expect(state.document).toBe(document);
    expect(state.statuses.at(-1)).toMatch(/^(The 3D view could not be drawn|Cannot|Couldn)/);
    expect(state.statuses.at(-1)).not.toContain(id);
    expect(asked.folded).toBe(0);
  });

  it("writes and stores nothing when the page question is answered after the document or the tab changed", LIMIT, async () => {
    const { document, id } = await stored();
    for (const changed of ["document", "tab"] as const) {
      const { workshop, asked } = workshopFor();
      let tab = "tab";
      const { host, state } = windowFor(document, {
        tabId: () => tab, workshop: () => workshop,
        commit: request => {
          if (changed === "document") state.document = { ...state.document, title: "Changed meanwhile" };
          else tab = "other";
          const finished = asked.finished;
          expect(request.stillCurrent(true)).toBe(false);
          // Nothing held is stored into the document or tab now in front.
          expect(asked.finished).toBe(finished);
        }
      });
      await new Model3dViewDrawer(() => host).run(id);
      expect(state.statuses.at(-1)).toBe(DRAW_MODEL3D_VIEW_CHANGED);
      expect(state.writes).toBe(0);
    }
  });

  it("asks, once the page question is answered, whether a drawing is held or the model moves", LIMIT, async () => {
    const { document, id } = await stored();
    for (const which of ["held", "moving"] as const) {
      let later = false;
      const { workshop } = workshopFor(() => which === "moving" && later);
      const { host, state } = windowFor(document, {
        workshop: () => workshop,
        drawingHeld: () => which === "held" && later,
        commit: request => {
          expect(request.stillCurrent(true)).toBe(true);
          later = true;
          expect(request.stillCurrent(true)).toBe(false);
        }
      });
      await new Model3dViewDrawer(() => host).run(id);
      expect(state.statuses.at(-1)).toBe(which === "held" ? DRAW_MODEL3D_VIEW_DRAWING_HELD : DRAW_MODEL3D_VIEW_SETTLING);
    }
  });

  it("ends no held turn and keeps the message when the page question got no answer", LIMIT, async () => {
    const { document, id } = await stored();
    const { workshop, asked } = workshopFor();
    const { host, state } = windowFor(document, {
      workshop: () => workshop,
      commit: request => {
        const finished = asked.finished;
        state.document = { ...state.document, title: "Changed meanwhile" };
        expect(request.stillCurrent(false)).toBe(true);
        expect(asked.finished).toBe(finished);
      }
    });
    await new Model3dViewDrawer(() => host).run(id);
    expect(state.statuses.filter(line => line !== DRAW_MODEL3D_VIEW_LOADING)).toEqual([]);
    expect(state.writes).toBe(0);
  });

  it("stores a turn held when the page question is answered, and then writes nothing over the document it changed", LIMIT, async () => {
    const { document, id } = await stored();
    for (const stores of [true, false]) {
      const { workshop } = workshopFor();
      let later = false;
      const { host, state } = windowFor(document, {
        workshop: () => ({
          ...workshop,
          finishLive: () => {
            if (!later) return true;
            if (stores) state.document = { ...state.document, title: "Turn 3D model" };
            return stores;
          }
        }),
        commit: request => {
          later = true;
          expect(request.stillCurrent(true)).toBe(false);
        }
      });
      await new Model3dViewDrawer(() => host).run(id);
      // Stored: the document changed, and that is said. Not stored: the Workshop's own message stands.
      expect(state.statuses.filter(line => line !== DRAW_MODEL3D_VIEW_LOADING)).toEqual(stores ? [DRAW_MODEL3D_VIEW_CHANGED] : []);
    }
  });

  it("takes a press for the selected molecule of a tab only while that tab and selection are still current", LIMIT, async () => {
    const { document, id } = await stored();
    for (const [tab, chosen, draws] of [["tab", id, true], ["other", id, false], ["tab", "elsewhere", false]] as const) {
      const { host, state } = windowFor(selected(document, chosen), { tabId: () => tab });
      await new Model3dViewDrawer(() => host).run(id, { tabId: "tab" });
      expect([state.writes, state.statuses.length > 0]).toEqual([draws ? 1 : 0, draws]);
    }
  });

  it("stops, and says nothing over the Workshop's message, when what was due could not be stored", LIMIT, async () => {
    const { document, id } = await stored();
    const { workshop } = workshopFor();
    const { host, state } = windowFor(document, { workshop: () => ({ ...workshop, finishLive: () => false }) });
    await new Model3dViewDrawer(() => host).run(id);
    expect(state.statuses).toEqual([]);
    expect(state.writes).toBe(0);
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

describe("when Draw 3D View is available for a molecule with a metal", () => {
  const holding = (molecule: MoleculeObject): ChemDraftDocument => {
    const empty = createEmptyDocument({ title: "Metal", now: "2026-12-29T08:00:00.000Z", pageId: "p" });
    return { ...empty, pages: [{ ...empty.pages[0]!, objects: [molecule] }], selection: { pageId: "p", objectIds: [molecule.id] } };
  };
  /** A record that reads as current and shows the model, whatever the molecule. */
  const shown = (() => ({ status: "current", model: { show: "3d" } })) as unknown as () => Model3dReadResult;
  const METAL = "The 3D view could not be drawn: a new drawing of a molecule with Zn isn't supported yet.";

  it("disables the button, the menu item and the context menu's item with one sentence, and refuses the command", () => {
    const document = holding(zincWithFourWaters());
    // The three of them ask here, alike.
    expect(drawModel3dViewDisabledReason(document, undefined, undefined, shown)).toBe(METAL);
    expect(drawModel3dViewTarget(document, undefined, "zinc-water", undefined, shown)).toEqual({ reason: METAL });
    expect(drawModel3dViewTarget(document, undefined, "zinc-water", () => true, shown)).toEqual({ reason: DRAW_MODEL3D_VIEW_SETTLING });
  });

  it("gives the record's own reasons before it, and never refuses a molecule without a metal", async () => {
    const zinc = holding(zincWithFourWaters());
    expect(drawModel3dViewDisabledReason(zinc, undefined, undefined, () => ({ status: "none" }) as Model3dReadResult))
      .toBe("This molecule has no 3D model. Show it in 3D first.");
    const plain = drawSmiles(await ensureRdkit(), "CCO");
    expect(drawModel3dViewDisabledReason(holding(plain), undefined, undefined, shown)).toBeUndefined();
  });
});
