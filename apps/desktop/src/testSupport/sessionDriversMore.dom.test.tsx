// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureRdkit, resetRdkitForTesting } from "../../../../packages/rdkit-adapter/src/conformer";
import { installDomRdkitLoader } from "./rdkitIdentity";
import { stereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import { inspectStructureInWorker } from "../depiction2d/identityInspect";
import { ALL_SESSION_DRIVERS, HANDLE_AND_DRAW_SESSION_DRIVERS, MORE_SESSION_DRIVERS, PRECEDENT_SESSION_DRIVERS,
  SESSION_PLATFORMS, moleculeIdentity, mountSessionHost, runSessionDriverContract, sessionDriver } from "./sessionDrivers";

beforeAll(async () => { installDomRdkitLoader(); await ensureRdkit(); });
afterAll(() => resetRdkitForTesting());

it("registers all thirty unique drivers in order", () => {
  expect(ALL_SESSION_DRIVERS).toEqual([...PRECEDENT_SESSION_DRIVERS, ...HANDLE_AND_DRAW_SESSION_DRIVERS, ...MORE_SESSION_DRIVERS]);
  expect(MORE_SESSION_DRIVERS.map(driver => driver.id)).toEqual(["tape-measure", "mechanism-arrow-draw", "eraser-sweep", "bond-edit",
    "marker", "gradient", "text-resize", "group-resize", "group-rotate", "group-tilt", "table-column-drag", "pen-draw"]);
  expect(new Set(ALL_SESSION_DRIVERS.map(driver => driver.id)).size).toBe(30);
  for (const driver of ALL_SESSION_DRIVERS) expect(sessionDriver(driver.id)).toBe(driver);
  expect(() => sessionDriver("missing")).toThrowError(/^Unknown session driver: missing$/);
});

describe.each(SESSION_PLATFORMS)("more session drivers (%s)", platform => {
  describe("contract", () => {
  for (const driver of MORE_SESSION_DRIVERS) {
    it(driver.pinnedDefect ? `${driver.id} (${driver.pinnedDefect}, defect, pinned)` : driver.id, async () => {
      const result = await runSessionDriverContract(driver, platform);
      expect(result.platform).toBe(platform);
      if (driver.id === "mechanism-arrow-draw" || driver.id === "bond-edit") {
        const before = result.doc0.pages[0].objects.find(object => object.type === "molecule");
        if (!before || before.type !== "molecule") throw new Error("Expected molecule.");
        const after = result.released.pages[0].objects.find(object => object.id === before.id);
        if (!after || after.type !== "molecule") throw new Error("Expected molecule.");
        expect(moleculeIdentity(result.released, before.id)).toEqual(moleculeIdentity(result.doc0, before.id));
        const module = await ensureRdkit();
        const original = inspectStructureInWorker(module, stereoPerceptionMolfile(before));
        const actual = inspectStructureInWorker(module, stereoPerceptionMolfile(after));
        const benzene = inspectStructureInWorker(module, "c1ccccc1");
        if (!original.valid || !actual.valid || !benzene.valid) throw new Error("Expected valid benzene.");
        expect(original.canonicalSmiles).toBe(benzene.canonicalSmiles);
        expect(actual.canonicalSmiles).toBe(benzene.canonicalSmiles);
      }
      if (driver.id === "eraser-sweep") {
        const molecule = result.released.pages[0].objects.find(object => object.type === "molecule");
        if (!molecule || molecule.type !== "molecule") throw new Error("Expected molecule.");
        const module = await ensureRdkit();
        const actual = inspectStructureInWorker(module, stereoPerceptionMolfile(molecule));
        const expected = inspectStructureInWorker(module, "CCCCCCCCCCCCC.CCCCCCCCCCCCC");
        expect(actual.valid).toBe(true); expect(expected.valid).toBe(true);
        if (!actual.valid || !expected.valid) throw new Error("Expected valid structures.");
        expect(actual.canonicalSmiles).toBe(expected.canonicalSmiles);
      }
      if (driver.id === "group-tilt") {
        const module = await ensureRdkit();
        for (const before of result.doc0.pages[0].objects) {
          if (before.type !== "molecule") throw new Error("Expected molecule.");
          const after = result.released.pages[0].objects.find(object => object.id === before.id);
          if (!after || after.type !== "molecule") throw new Error("Expected molecule.");
          const original = inspectStructureInWorker(module, stereoPerceptionMolfile(before));
          const tilted = inspectStructureInWorker(module, stereoPerceptionMolfile(after));
          if (!original.valid || !tilted.valid) throw new Error("Expected valid structures.");
          expect(tilted.canonicalSmiles).toBe(original.canonicalSmiles);
        }
      }
    });
  }
  });
  describe("cancel", () => {
  for (const driver of MORE_SESSION_DRIVERS) {
    it(driver.id, async () => {
      const host = await mountSessionHost({ document: driver.document(), platform, tool: driver.tool });
      try {
        await driver.prepare?.(host);
        const gesture = await driver.begin(host);
        const owner = gesture.captureOwner();
        expect(owner).toBeDefined();
        expect(owner?.isConnected).toBe(true);
        if (driver.captureOwnerKind === "page") expect(owner).toBe(host.page());
        else expect(owner).toBe(gesture.pressTarget);
        const releaseCount = host.captures.releases.length;
        const dropCount = host.captures.implicitDrops.length;
        const foreignCount = host.captures.foreignReleases.length;
        const delivered: Array<{ target: EventTarget | null; pointerId: number }> = [];
        const listener = (event: Event) => delivered.push({ target: event.target, pointerId: (event as PointerEvent).pointerId });
        const cancelTarget = driver.id === "table-column-drag" ? window : host.container;
        if (driver.id === "table-column-drag") expect((owner as HTMLElement).style.left).toBe("137px");
        cancelTarget.addEventListener("pointercancel", listener, true);
        try { await gesture.cancel(); } finally { cancelTarget.removeEventListener("pointercancel", listener, true); }
        if (driver.id === "table-column-drag") {
          expect((owner as HTMLElement).style.left).toBe("97px");
          await host.pointer(owner!, "pointermove", { x: 260, y: 100 }, gesture.pointerId);
          await host.flushFrames();
          expect((owner as HTMLElement).style.left).toBe("97px");
        }
        expect(delivered).toEqual([{ target: owner, pointerId: gesture.pointerId }]);
        expect(gesture.captureOwner()).toBeUndefined();
        const releases = host.captures.releases.slice(releaseCount).filter(record => record.pointerId === gesture.pointerId);
        const drops = host.captures.implicitDrops.slice(dropCount).filter(record => record.pointerId === gesture.pointerId);
        if (driver.cancelCapture === "explicit") {
          expect(releases).toContainEqual({ element: owner, pointerId: gesture.pointerId }); expect(drops).toEqual([]);
        } else {
          expect(releases).toEqual([]); expect(drops).toEqual([{ element: owner, pointerId: gesture.pointerId, cause: "pointercancel" }]);
        }
        expect(host.captures.foreignReleases.slice(foreignCount)).toEqual([]);
        if (driver.previewSelector) expect(host.container.querySelector(driver.previewSelector)).toBeNull();
        if (driver.id === "tape-measure") expect(host.container.querySelector(".tape-measure-overlay")).toBeNull();
      } finally { await host.dispose(); }
    });
  }
  });
  for (const id of ["marker", "gradient"]) {
    it(`${id} transfers capture from handle to page`, async () => {
      const driver = sessionDriver(id);
      const host = await mountSessionHost({ document: driver.document(), platform, tool: driver.tool });
      try {
        const gesture = await driver.begin(host);
        expect(host.captures.sets.filter(record => record.pointerId === gesture.pointerId)).toEqual([
          { element: gesture.pressTarget, pointerId: gesture.pointerId }, { element: host.page(), pointerId: gesture.pointerId }
        ]);
        expect(gesture.captureOwner()).toBe(host.page());
        await gesture.release();
      } finally { await host.dispose(); }
    });
  }
  it("table-column-drag previews both boundary positions before committing", async () => {
    const driver = sessionDriver("table-column-drag");
    const host = await mountSessionHost({ document: driver.document(), platform, tool: driver.tool });
    try {
      const table = host.document().pages[0].objects.find(item => item.type === "table");
      if (!table || table.type !== "table") throw new Error("Expected table.");
      const handle = host.container.querySelector<HTMLElement>(`[data-table-column-resizer="${table.columns[0].id}"]`);
      if (!handle) throw new Error("Expected column resizer.");
      const currentWidth = () => {
        const object = host.document().pages[0].objects.find(item => item.id === table.id);
        if (!object || object.type !== "table") throw new Error("Expected table.");
        return object.columns[0].width;
      };
      expect(handle.style.left).toBe("97px");
      await host.pointer(handle, "pointerdown", { x: 200, y: 100 }, 1);
      for (const [x, left] of [[210, "107px"], [240, "137px"]] as const) {
        await host.pointerToOwner("pointermove", { x, y: 100 }, 1); await host.flushFrames();
        expect(handle.style.left).toBe(left); expect(currentWidth()).toEqual({ mode: "fixed", px: 100 });
      }
      await host.pointerToOwner("pointerup", { x: 240, y: 100 }, 1); await host.flushFrames();
      expect(currentWidth()).toEqual({ mode: "fixed", px: 140 });
      expect(host.status()).toBe("Resize column");
      await host.historyStacks({ past: 1, future: 0 });
      await host.command("edit.undo"); expect(host.status()).toBe("Undid Resize column");
      await host.command("edit.redo"); expect(host.status()).toBe("Redid Resize column");
    } finally { await host.dispose(); }
  });
  // History replaces the table, dropping the resizers' drag state while pointer capture survives until pointerup.
  it("table-column-drag held Undo (undo-drag-guard-coverage-gaps, defect, pinned)", async () => {
    const driver = sessionDriver("table-column-drag");
    const host = await mountSessionHost({ document: driver.document(), platform, tool: driver.tool });
    try {
      const table = () => {
        const object = host.document().pages[0].objects.find(item => item.type === "table");
        if (!object || object.type !== "table") throw new Error("Expected table.");
        return object;
      };
      const original = host.document();
      expect(table().headerRowCount).toBe(0);
      await host.command("table.headerRows.1");
      const edited = host.document();
      expect(table().headerRowCount).toBe(1);
      expect(table().columns[0].width).toEqual({ mode: "fixed", px: 100 });
      expect(host.status()).toBe("Set header rows"); expect(host.dirty()).toBe(true);
      expect(await host.historyStacks({ past: 1, future: 0 })).toEqual({ past: [original], future: [] });
      const gesture = await driver.begin(host);
      const owner = gesture.captureOwner();
      const releasesBefore = host.captures.releases.length;
      expect((owner as HTMLElement).style.left).toBe("137px");
      await host.command("edit.undo");
      expect(gesture.captureOwner()).toBe(owner);
      expect(host.captures.releases).toHaveLength(releasesBefore);
      expect(host.document()).toEqual(original); expect(table().headerRowCount).toBe(0);
      expect(table().columns[0].width).toEqual({ mode: "fixed", px: 100 });
      expect((owner as HTMLElement).style.left).toBe("97px");
      expect(host.status()).toBe("Undid Set header rows"); expect(host.dirty()).toBe(true);
      expect(host.canUndo()).toBe(false); expect(host.canRedo()).toBe(true);
      const events: Array<{ target: EventTarget | null; pointerId: number; x: number; y: number }> = [];
      const listener = (event: Event) => { const pointer = event as PointerEvent;
        events.push({ target: event.target, pointerId: pointer.pointerId, x: pointer.clientX, y: pointer.clientY }); };
      window.addEventListener("pointerup", listener, true);
      try { await gesture.release(); } finally { window.removeEventListener("pointerup", listener, true); }
      expect(events).toEqual([{ target: owner, pointerId: gesture.pointerId, x: 240, y: 100 }]);
      expect(host.captures.implicitDrops).toContainEqual({ element: owner, pointerId: gesture.pointerId, cause: "pointerup" });
      expect(host.captures.releases.slice(releasesBefore)).toEqual([]);
      expect(gesture.captureOwner()).toBeUndefined(); expect(host.document()).toEqual(original);
      expect(host.status()).toBe("Undid Set header rows"); expect(host.dirty()).toBe(true);
      expect(await host.historyStacks({ past: 0, future: 1 })).toEqual({ past: [], future: [edited] });
      await host.command("edit.redo");
      expect(host.document()).toEqual(edited); expect(table().columns[0].width).toEqual({ mode: "fixed", px: 100 });
      expect(host.status()).toBe("Redid Set header rows"); expect(host.dirty()).toBe(true);
      expect(await host.historyStacks({ past: 1, future: 0 })).toEqual({ past: [original], future: [] });
    } finally { await host.dispose(); }
  });
});
