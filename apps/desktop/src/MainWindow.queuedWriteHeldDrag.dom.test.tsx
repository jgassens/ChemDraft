// @vitest-environment jsdom
// A plugin write queued while a drag is held lands after the release, and must never undo the drag.
// Ledger: queued-write-undoes-mechanism-handle-drag (owner rule 2026-12-04, decision 3).
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { applyPatches, type ChemDraftDocument, type DocumentObject, type DocumentPatch, type TextObject } from "@chemdraft/chem-core";
import { PluginApiVersion, type PluginRequestResult } from "@chemdraft/plugin-api";
import type { DesktopPluginRuntime } from "./plugins/createPluginRuntime";
import { sessionDriver, type SessionHost } from "./testSupport/sessionDrivers";
import { withSessionHost, expectHeld, expectHistory, readState } from "./testSupport/sessionAssertions";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
const captured = vi.hoisted(() => ({ runtime: undefined as DesktopPluginRuntime | undefined }));
vi.mock("./plugins/createPluginRuntime", async original => {
  const actual = await original<typeof import("./plugins/createPluginRuntime")>();
  return { ...actual, createPluginRuntime: (options: import("./plugins/createPluginRuntime").DesktopPluginRuntimeOptions) => {
    captured.runtime = actual.createPluginRuntime(options);
    return captured.runtime;
  } };
});

const PLUGIN_NAME = "Held Drag Writer";
const COMMAND = "plugin.heldDragWriter.write";
const COMMAND_TITLE = "Write Target";
const WAIT = `${PLUGIN_NAME}: finish the current edit to insert the result`;
const UNDO_WRITE = `Undid ${PLUGIN_NAME}: ${COMMAND_TITLE}`;
const REDO_WRITE = `Redid ${PLUGIN_NAME}: ${COMMAND_TITLE}`;
const NOTE: TextObject = { id: "held_drag_note", type: "text", x: 600, y: 900, width: 100, height: 20,
  rotation: 0, style: {}, text: "note", spans: [] };

interface PendingWrite { invocation: Promise<unknown>; settled: boolean; result: unknown; failure: unknown }

/** One plugin command whose patch the test sets just before invoking it. */
function registerWriter(): { next: (patch: DocumentPatch) => void } {
  let patch: DocumentPatch | undefined;
  act(() => {
    captured.runtime!.registerPlugin({
      id: "org.chemdraft.test.heldDragWriter", name: PLUGIN_NAME, version: "0.0.1",
      apiVersion: "^0.1.6", entry: "test:held-drag-writer", permissions: ["document.write"],
      contributes: { commands: [{ id: COMMAND, title: COMMAND_TITLE, requiredPermissions: ["document.write"] }] }
    }, { commandHandlers: {
      [COMMAND]: context => context.documents.applyPatch!({ reason: "Write the target", patch: patch! })
    } });
  });
  return { next: value => { patch = value; } };
}

async function startWrite(): Promise<PendingWrite> {
  const write: PendingWrite = { invocation: undefined as unknown as Promise<unknown>, settled: false, result: undefined, failure: undefined };
  await act(async () => {
    write.invocation = captured.runtime!.host.invokeCommand(COMMAND);
    void write.invocation.then(value => { write.result = value; write.settled = true; },
      error => { write.failure = error; write.settled = true; });
  });
  return write;
}

async function drain(done: () => boolean): Promise<void> {
  for (let round = 0; round < 50 && !done(); round += 1) {
    await act(async () => { await Promise.resolve(); });
  }
  expect(done()).toBe(true);
}

function objectIn<T extends DocumentObject["type"]>(document: ChemDraftDocument, type: T): Extract<DocumentObject, { type: T }> {
  const objects = document.pages.flatMap(page => page.objects).filter(object => object.type === type);
  expect(objects).toHaveLength(1);
  return objects[0] as Extract<DocumentObject, { type: T }>;
}

function noteIn(document: ChemDraftDocument): TextObject | undefined {
  const object = document.pages.flatMap(page => page.objects).find(candidate => candidate.id === NOTE.id);
  return object?.type === "text" ? object : undefined;
}

/** What the write reported back: the refusal names the changed object. */
function failureText(write: PendingWrite): string {
  if (write.failure !== undefined) return String(write.failure instanceof Error ? write.failure.message : write.failure);
  return JSON.stringify(write.result);
}

/** The curved-arrow fixture plus a separate text note, with the arrow and the note selected (the plugin's write scope). */
function arrowWithNote(): ChemDraftDocument {
  const base = sessionDriver("mechanism-handle").document();
  const pageId = base.pages[0]!.id;
  const arrow = objectIn(base, "mechanism-arrow");
  return applyPatches(base, [
    { op: "addObject", pageId, object: NOTE },
    { op: "setSelection", pageId, objectIds: [arrow.id, NOTE.id] }
  ]);
}

async function withHeldHandleDrag(run: (host: SessionHost, doc0: ChemDraftDocument,
  writer: ReturnType<typeof registerWriter>, release: () => Promise<void>) => Promise<void>): Promise<void> {
  const driver = sessionDriver("mechanism-handle");
  await withSessionHost({ document: arrowWithNote(), platform: "macos", tool: driver.tool }, async host => {
    const doc0 = readState(host).document;
    expect(doc0.selection.objectIds).toEqual([objectIn(doc0, "mechanism-arrow").id, NOTE.id]);
    const writer = registerWriter();
    const gesture = await driver.begin(host, { tabId: "initial" });
    let released = false;
    try {
      expect(expectHeld(host, gesture.pointerId, driver.captureOwnerKind)).toBe(gesture.ownerAtStart);
      // The handle drag previews into the live document.
      expect(host.document()).not.toBe(doc0);
      await run(host, doc0, writer, async () => {
        await gesture.release();
        released = true;
        // As the session suite does: the handle's pointerup does not reach the window, so the write gate
        // runs on its own timer in the app; a key release flushes it here without waiting for that timer.
        await host.keyUp("Shift");
      });
    } finally {
      if (!released) {
        try { await gesture.release(); } catch { await gesture.cancel(); }
      }
    }
  });
}

describe("plugin writes queued during a held curved-arrow handle drag", () => {
  it("refuses a write that would restore the arrow the drag changed; the drag stays one Undo step", async () => {
    await withHeldHandleDrag(async (host, doc0, writer, release) => {
      const original = objectIn(doc0, "mechanism-arrow");
      expect(original.controlPoints[0]).toEqual({ x: 236, y: 260 });
      // The final preview is already in the live document when the write is queued.
      expect(objectIn(host.document(), "mechanism-arrow").controlPoints[0]).toEqual({ x: 316, y: 310 });

      writer.next({ op: "updateObject", objectId: original.id, changes: { controlPoints: original.controlPoints } });
      const write = await startWrite();
      await drain(() => host.status() === WAIT);
      expect(write.settled).toBe(false);

      await release();
      await act(async () => { await write.invocation.catch(() => undefined); });
      expect(write.settled).toBe(true);

      // Refused with the specific error that names the arrow; nothing written.
      const text = failureText(write);
      expect(text).toContain(`"${original.id}"`);
      expect(text).toContain("changed while this write waited");
      expect(text).toContain("nothing was written");

      const released = host.document();
      const arrow = objectIn(released, "mechanism-arrow");
      expect(arrow.controlPoints[0]).toEqual({ x: 316, y: 310 });
      expect(arrow.controlPoints.slice(1)).toEqual(original.controlPoints.slice(1));

      // One Undo entry, the drag's; Undo returns the original control points.
      const { stacks } = await expectHistory(host, { past: 1, future: 0,
        undo: ["Undid last document change"], redo: ["Redid document change"] });
      expect(stacks.past).toEqual([doc0]);
      expect(objectIn(stacks.past[0]!, "mechanism-arrow").controlPoints).toEqual(original.controlPoints);
      expect(host.document()).toEqual(released);
    });
  });

  it("applies a write on an object the drag did not touch after the release, as its own Undo entry", async () => {
    await withHeldHandleDrag(async (host, doc0, writer, release) => {
      const original = objectIn(doc0, "mechanism-arrow");
      writer.next({ op: "moveObject", objectId: NOTE.id, x: 640, y: 920 });
      const write = await startWrite();
      await drain(() => host.status() === WAIT);
      expect(write.settled).toBe(false);
      expect(noteIn(host.document())).toMatchObject({ x: 600, y: 900 });

      await release();
      await act(async () => { await write.invocation.catch(() => undefined); });
      expect(write.settled).toBe(true);
      expect(write.failure).toBeUndefined();
      expect(failureText(write)).not.toContain("changed while this write waited");

      const written = host.document();
      expect(noteIn(written)).toMatchObject({ x: 640, y: 920 });
      expect(objectIn(written, "mechanism-arrow").controlPoints[0]).toEqual({ x: 316, y: 310 });

      // The drag, then the write on top: two entries, each undone on its own.
      const { stacks } = await expectHistory(host, { past: 2, future: 0,
        undo: [UNDO_WRITE, "Undid last document change"], redo: ["Redid document change", REDO_WRITE] });
      expect(stacks.past[1]).toEqual(doc0);
      const afterDrag = stacks.past[0]!;
      expect(objectIn(afterDrag, "mechanism-arrow").controlPoints[0]).toEqual({ x: 316, y: 310 });
      expect(noteIn(afterDrag)).toMatchObject({ x: 600, y: 900 });
      expect(objectIn(stacks.past[1]!, "mechanism-arrow").controlPoints).toEqual(original.controlPoints);
      expect(host.document()).toEqual(written);
    });
  });
});

// The same check covers every gesture the write gate waits for: one that previews into the live document
// (rotate: refused through the gesture's start document) and one that previews in an overlay and changes
// the molecule only on release (bond from an atom: refused through the queue-time document).
const OTHER_GESTURES = [
  { id: "rotate-molecule", undo: "Undid last document change", redo: "Redid document change" },
  { id: "bond-draw", undo: "Undid Add Bond", redo: "Redid Add Bond" }
] as const;

describe("plugin writes queued during other held gestures", () => {
  OTHER_GESTURES.forEach(({ id, undo, redo }) => {
    it(`${id}: refuses a write on the molecule the gesture changed; the gesture stays one Undo step`, async () => {
      const driver = sessionDriver(id);
      const base = driver.document();
      const molecule = objectIn(base, "molecule");
      const fixture = applyPatches(base, [{ op: "setSelection", pageId: base.pages[0]!.id, objectIds: [molecule.id] }]);
      await withSessionHost({ document: fixture, platform: "windows", tool: driver.tool }, async host => {
        await driver.prepare?.(host);
        const doc0 = readState(host).document;
        const writer = registerWriter();
        const gesture = await driver.begin(host, { tabId: "initial" });
        let released = false;
        let write: PendingWrite | undefined;
        try {
          expect(host.document() !== doc0).toBe(driver.previewsInDocument);
          // A patch built from the molecule as it was before the gesture.
          const { id: _id, type: _type, ...fields } = objectIn(doc0, "molecule");
          writer.next({ op: "updateObject", objectId: molecule.id, changes: fields });
          write = await startWrite();
          await drain(() => host.status() === WAIT);
          expect(write.settled).toBe(false);
          await gesture.release();
          released = true;
          await host.keyUp("Shift");
          await act(async () => { await write!.invocation.catch(() => undefined); });
          expect(write.settled).toBe(true);
          const text = failureText(write);
          expect(text).toContain(`"${molecule.id}"`);
          expect(text).toContain("changed while this write waited");

          // The status line carries the refusal; the gesture's own result stays committed.
          expect(host.status()).toBe(`${PLUGIN_NAME}: ${text}`);
          const released_ = host.document();
          const kept = objectIn(released_, "molecule");
          expect(kept).not.toEqual(objectIn(doc0, "molecule"));
          if (id === "bond-draw") expect(kept.atoms).toHaveLength(molecule.atoms.length + 1);
          else expect(kept.transform?.rotationDegrees).toBeCloseTo(90, 6);
          const { stacks } = await expectHistory(host, { past: 1, future: 0, undo: [undo], redo: [redo] });
          expect(stacks.past).toEqual([doc0]);
          expect(host.document()).toEqual(released_);
        } finally {
          if (!released) {
            try { await gesture.release(); } catch { await gesture.cancel(); }
          }
          if (write && !write.settled) await act(async () => { await write!.invocation.catch(() => undefined); });
        }
      });
    });
  });
});

// A request-bound write (documents.applyRequestPatch) waits behind a held gesture in the same gate, but its
// patch is authored by the plugin from whatever it read earlier. Its own staleness rule compares the
// targets with the document it read when the write began, which during a previewing drag is already the
// preview the release commits unchanged, so only the queued-write target check stops it undoing the drag.
const REQUEST_PLUGIN = "Held Drag Request";
const REQUEST_COMMAND = "plugin.heldDragRequest.write";
const REQUEST_LABEL = "Request write";

interface RequestWriter {
  /** Resolves once the request is open and waiting for the patch. */
  ready: () => boolean;
  write: (patch: DocumentPatch) => void;
  result: () => PluginRequestResult<unknown> | undefined;
  invocation: Promise<unknown>;
}

async function startRequest(): Promise<RequestWriter> {
  let supply: ((patch: DocumentPatch) => void) | undefined;
  let result: PluginRequestResult<unknown> | undefined;
  act(() => {
    captured.runtime!.registerPlugin({
      id: "org.chemdraft.test.heldDragRequest", name: REQUEST_PLUGIN, version: "0.0.1",
      apiVersion: `^${PluginApiVersion}`, entry: "test:held-drag-request",
      permissions: ["document.read", "selection.read", "document.write", "chemistry.compute"],
      contributes: { commands: [{ id: REQUEST_COMMAND, title: "Write through a request" }] }
    }, { commandHandlers: {
      [REQUEST_COMMAND]: async context => {
        const begun = await context.requests!.begin({ label: REQUEST_LABEL });
        if (!begun.ok) throw new Error(begun.error.message);
        const { requestId } = begun.value;
        const patch = await new Promise<DocumentPatch>(resolve => { supply = resolve; });
        result = await context.documents.applyRequestPatch!({ requestId, patch: patch as never });
        await context.requests!.end({ requestId });
      }
    } });
  });
  let invocation!: Promise<unknown>;
  await act(async () => { invocation = captured.runtime!.host.invokeCommand(REQUEST_COMMAND); });
  const writer: RequestWriter = { ready: () => supply !== undefined, write: patch => supply!(patch), result: () => result, invocation };
  await drain(writer.ready);
  return writer;
}

async function settleRequest(writer: RequestWriter): Promise<void> {
  await act(async () => { await writer.invocation.catch(() => undefined); });
  await drain(() => writer.result() !== undefined);
}

describe("request-bound writes queued during a held gesture", () => {
  it("curved-arrow handle drag: refuses a request write that would restore the arrow; the drag stays one Undo step", async () => {
    const driver = sessionDriver("mechanism-handle");
    await withSessionHost({ document: arrowWithNote(), platform: "macos", tool: driver.tool }, async host => {
      const doc0 = readState(host).document;
      const original = objectIn(doc0, "mechanism-arrow");
      // The request opens, and the plugin reads the arrow, before the drag starts.
      const request = await startRequest();
      const gesture = await driver.begin(host, { tabId: "initial" });
      let released = false;
      try {
        expect(objectIn(host.document(), "mechanism-arrow").controlPoints[0]).toEqual({ x: 316, y: 310 });
        await act(async () => { request.write({ op: "updateObject", objectId: original.id, changes: { controlPoints: original.controlPoints } }); });
        for (let round = 0; round < 10; round += 1) await act(async () => { await Promise.resolve(); });
        // It waits behind the held drag.
        expect(request.result()).toBeUndefined();
        await gesture.release();
        released = true;
        await host.keyUp("Shift");
        await settleRequest(request);
      } finally {
        if (!released) {
          try { await gesture.release(); } catch { await gesture.cancel(); }
        }
      }
      const result = request.result()!;
      expect(result.ok).toBe(false);
      const error = (result as Extract<PluginRequestResult<unknown>, { ok: false }>).error;
      expect(error.code).toBe("stale");
      expect(error.message).toContain(`"${original.id}"`);
      expect(error.message).toContain("changed while this write waited");

      const kept = host.document();
      expect(objectIn(kept, "mechanism-arrow").controlPoints[0]).toEqual({ x: 316, y: 310 });
      const { stacks } = await expectHistory(host, { past: 1, future: 0,
        undo: ["Undid last document change"], redo: ["Redid document change"] });
      expect(stacks.past).toEqual([doc0]);
      expect(host.document()).toEqual(kept);
    });
  });

  it("molecule rotate: refuses a request write that would restore the molecule; the rotate stays one Undo step", async () => {
    const driver = sessionDriver("rotate-molecule");
    const base = driver.document();
    const molecule = objectIn(base, "molecule");
    const fixture = applyPatches(base, [{ op: "setSelection", pageId: base.pages[0]!.id, objectIds: [molecule.id] }]);
    await withSessionHost({ document: fixture, platform: "windows", tool: driver.tool }, async host => {
      await driver.prepare?.(host);
      const doc0 = readState(host).document;
      const request = await startRequest();
      const gesture = await driver.begin(host, { tabId: "initial" });
      let released = false;
      try {
        const { id: _id, type: _type, ...fields } = objectIn(doc0, "molecule");
        await act(async () => { request.write({ op: "updateObject", objectId: molecule.id, changes: fields }); });
        for (let round = 0; round < 10; round += 1) await act(async () => { await Promise.resolve(); });
        expect(request.result()).toBeUndefined();
        await gesture.release();
        released = true;
        await host.keyUp("Shift");
        await settleRequest(request);
      } finally {
        if (!released) {
          try { await gesture.release(); } catch { await gesture.cancel(); }
        }
      }
      const result = request.result()!;
      expect(result.ok).toBe(false);
      const error = (result as Extract<PluginRequestResult<unknown>, { ok: false }>).error;
      expect(error.code).toBe("stale");
      expect(error.message).toContain(`"${molecule.id}"`);
      expect(error.message).toContain("changed while this write waited");
      const kept = host.document();
      expect(objectIn(kept, "molecule").transform?.rotationDegrees).toBeCloseTo(90, 6);
      const { stacks } = await expectHistory(host, { past: 1, future: 0,
        undo: ["Undid last document change"], redo: ["Redid document change"] });
      expect(stacks.past).toEqual([doc0]);
      expect(host.document()).toEqual(kept);
    });
  });

  it("curved-arrow handle drag: a request write on an object the drag did not touch lands after the release as its own Undo entry", async () => {
    const driver = sessionDriver("mechanism-handle");
    await withSessionHost({ document: arrowWithNote(), platform: "macos", tool: driver.tool }, async host => {
      const doc0 = readState(host).document;
      const request = await startRequest();
      const gesture = await driver.begin(host, { tabId: "initial" });
      let released = false;
      try {
        await act(async () => { request.write({ op: "moveObject", objectId: NOTE.id, x: 640, y: 920 }); });
        for (let round = 0; round < 10; round += 1) await act(async () => { await Promise.resolve(); });
        expect(request.result()).toBeUndefined();
        expect(noteIn(host.document())).toMatchObject({ x: 600, y: 900 });
        await gesture.release();
        released = true;
        await host.keyUp("Shift");
        await settleRequest(request);
      } finally {
        if (!released) {
          try { await gesture.release(); } catch { await gesture.cancel(); }
        }
      }
      expect(request.result()).toMatchObject({ ok: true });
      const written = host.document();
      expect(noteIn(written)).toMatchObject({ x: 640, y: 920 });
      expect(objectIn(written, "mechanism-arrow").controlPoints[0]).toEqual({ x: 316, y: 310 });
      const { stacks } = await expectHistory(host, { past: 2, future: 0 });
      expect(stacks.past[1]).toEqual(doc0);
      expect(objectIn(stacks.past[0]!, "mechanism-arrow").controlPoints[0]).toEqual({ x: 316, y: 310 });
      expect(noteIn(stacks.past[0]!)).toMatchObject({ x: 600, y: 900 });
    });
  });
});
