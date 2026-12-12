// @vitest-environment jsdom
// A paste whose clipboard read resolves while a gesture is held (owner decision 2 at the paste's apply step;
// decision 3b by refusal, F-undo-write-mid-drag), mounted, on macOS and Windows (passed in as the
// shortcutPlatform prop). The paste starts before the press, so nothing refuses it then; its read resolves
// during the hold and is refused with "Finish or cancel the current drag first": nothing is applied, the
// document, both stacks, the dirty flag and the selection stay as they were, and the press keeps its
// pointer. The release then commits the press as one Undo step; Escape leaves none. A paste is not queued.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument } from "@chemdraft/chem-core";
import type { ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import { readClipboardPayload } from "./clipboard";
import { readState, withSessionHost } from "./testSupport/sessionAssertions";
import { sessionDriver, type SessionHost } from "./testSupport/sessionDrivers";

vi.mock("./clipboard", async original => ({ ...await original<typeof import("./clipboard")>(), readClipboardPayload: vi.fn() }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));

const PLATFORMS = ["macos", "windows"] as const;
type Platform = typeof PLATFORMS[number];
const HELD = "Finish or cancel the current drag first";
const TEXT = "Pasted caption words";
const PAYLOAD: ClipboardReadPayload = { types: ["text/plain"], textItems: [{ type: "text/plain", text: TEXT }] };

/** The clipboard read, held open until the test resolves it. */
let resolveRead: (payload: ClipboardReadPayload) => void = () => undefined;

beforeEach(() => {
  vi.mocked(readClipboardPayload).mockReset().mockImplementation(() =>
    new Promise<ClipboardReadPayload>(resolve => { resolveRead = resolve; }));
});

afterEach(() => { resolveRead = () => undefined; });

function texts(document: ChemDraftDocument): string[] {
  return document.pages.flatMap(page => page.objects).flatMap(object => object.type === "text" ? [object.text] : []);
}

async function mount(driverId: string, platform: Platform, run: (host: SessionHost, doc0: ChemDraftDocument) => Promise<void>) {
  const driver = sessionDriver(driverId);
  await withSessionHost({ document: driver.document(), platform, tool: driver.tool }, async host => {
    await driver.prepare?.(host);
    await run(host, host.document());
  });
}

/** The Paste menu command: its clipboard read starts now and resolves when the test says. */
async function startPaste(host: SessionHost) {
  await host.command("clipboard.paste");
  expect(readClipboardPayload).toHaveBeenCalledTimes(1);
}

/** Resolves the read and lets every step after it run. */
async function resolvePaste(host: SessionHost) {
  await act(async () => { resolveRead(PAYLOAD); });
  for (let round = 0; round < 20; round += 1) await act(async () => { await Promise.resolve(); });
  await host.flushFrames();
}

describe.each(PLATFORMS)("a paste whose read resolves during a hold on %s", platform => {
  it("the control: with nothing held, the paste lands", () =>
    mount("placement-bond-on-page", platform, async (host, doc0) => {
      await startPaste(host);
      await resolvePaste(host);
      expect(texts(host.document())).toEqual([TEXT]);
      expect(host.canUndo()).toBe(true);
      expect(host.dirty()).toBe(true);
      expect(texts(doc0)).toEqual([]);
    }));

  for (const driverId of ["placement-bond-on-page", "rotate-molecule"] as const) {
    it(`${driverId}: the paste is refused and applies nothing, and the release lands the gesture as one step`, () =>
      mount(driverId, platform, async (host, doc0) => {
        const driver = sessionDriver(driverId);
        await startPaste(host);
        const gesture = await driver.begin(host);
        const held = readState(host);
        expect(held.document).not.toBe(doc0);
        await resolvePaste(host);
        const state = readState(host);
        expect(state.status).toBe(HELD);
        expect(state.document).toBe(held.document);
        expect(state.canUndo).toBe(held.canUndo);
        expect(state.canRedo).toBe(held.canRedo);
        expect(state.dirty).toBe(false);
        expect(texts(state.document)).toEqual([]);
        expect(host.captures.owner(gesture.pointerId)).toBeDefined();
        await gesture.release();
        driver.checkRelease(host, doc0, gesture);
        expect(texts(host.document())).toEqual([]);
        await host.command("edit.undo");
        expect(host.document()).toEqual(doc0);
        expect(host.canUndo()).toBe(false);
      }));
  }

  it("Escape after the refused paste cancels the Bond press and leaves no Undo step", () =>
    mount("placement-bond-on-page", platform, async (host, doc0) => {
      await startPaste(host);
      const gesture = await sessionDriver("placement-bond-on-page").begin(host);
      await resolvePaste(host);
      expect(host.status()).toBe(HELD);
      expect(host.captures.owner(gesture.pointerId)).toBeDefined();
      await host.key("Escape", { code: "Escape" });
      expect(host.document()).toEqual(doc0);
      expect(host.canUndo()).toBe(false);
      expect(host.canRedo()).toBe(false);
      expect(host.dirty()).toBe(false);
      expect(texts(host.document())).toEqual([]);
    }));
});
