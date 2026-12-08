// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { inspectClipboardPayload, type ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import { createSelectionClipboardPayload, serializeSelectionClipboardPayload, CHEMDRAFT_SELECTION_CLIPBOARD_TYPE } from "./documentWorkflow";
import { deserializeDocument } from "@chemdraft/chem-core";
import { readFileSync } from "node:fs";
import {
  CHEMDRAFT_PRIVATE_SELECTION_TYPE,
  DAMAGED_PNG_PASTE_REASON,
  withDamagedPngsSkipped
} from "./clipboardPngIntegrity";
import { bytesToBase64 } from "./imageDrop/prepareDroppedImage";
import { damagedDropFixture, testPng } from "./imageDrop/pngTestImages";
import { pngWithSize } from "./imageDrop/testFixtures";

const REASON = "the PNG could not be decoded: its image data is damaged.";
const REFUSAL = `Couldn't paste the picture: ${REASON}`;

function pngPayload(bytes: Uint8Array, extra: Partial<ClipboardReadPayload> = {}, metadata: { pixelWidth?: number; pixelHeight?: number } = {}): ClipboardReadPayload {
  return {
    types: ["image/png", ...(extra.types ?? [])],
    textItems: [],
    ...extra,
    imageItems: [{ type: "image/png", bytesBase64: bytesToBase64(bytes), ...metadata }, ...(extra.imageItems ?? [])]
  };
}

function privateSelectionText(): string {
  const document = deserializeDocument(readFileSync("packages/fixtures/tables/sharpless-reagent-table.json", "utf8"));
  document.selection = { pageId: document.pages[0]!.id, objectIds: document.pages[0]!.objects.map(object => object.id) };
  return serializeSelectionClipboardPayload(createSelectionClipboardPayload(document)!);
}

describe("withDamagedPngsSkipped", () => {
  it("keeps the module's reason and private flavor constants in step with the drop and the app", () => {
    expect(DAMAGED_PNG_PASTE_REASON).toBe(REASON);
    expect(CHEMDRAFT_PRIVATE_SELECTION_TYPE).toBe(CHEMDRAFT_SELECTION_CLIPBOARD_TYPE);
  });

  it.each(["r8-damaged.png", "r9-midcorrupt.png"] as const)("moves %s alone into skippedImageItems, and the inspector refuses it", async name => {
    const bytes = damagedDropFixture(name);
    const input = pngPayload(bytes);
    const result = await withDamagedPngsSkipped(input);
    expect(result).not.toHaveProperty("imageItems");
    expect(result.skippedImageItems).toEqual([{ type: "image/png", byteLength: bytes.length, reason: REASON }]);
    expect(inspectClipboardPayload(result)).toMatchObject({ kind: "image-refused", message: REFUSAL });
    // The input is never mutated.
    expect(input.imageItems).toHaveLength(1);
    expect(input.skippedImageItems).toBeUndefined();
  });

  it("returns the very same payload for an intact PNG", async () => {
    const input = pngPayload(testPng({ width: 5, height: 4 }));
    await expect(withDamagedPngsSkipped(input)).resolves.toBe(input);
  });

  it("returns a payload without a PNG as it is and never runs the check", async () => {
    const check = vi.fn();
    const input: ClipboardReadPayload = { types: ["text/plain"], textItems: [{ type: "text/plain", text: "CCO" }] };
    await expect(withDamagedPngsSkipped(input, check)).resolves.toBe(input);
    expect(check).not.toHaveBeenCalled();
  });

  describe("beside ChemDraft's private selection flavor", () => {
    const damaged = () => damagedDropFixture("r8-damaged.png");

    it("does no integrity work when the admitted flavor parses as a selection", async () => {
      const check = vi.fn();
      const input = pngPayload(damaged(), {
        types: [CHEMDRAFT_SELECTION_CLIPBOARD_TYPE],
        textItems: [{ type: CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, text: privateSelectionText() }]
      });
      await expect(withDamagedPngsSkipped(input, check)).resolves.toBe(input);
      expect(check).not.toHaveBeenCalled();
    });

    it("still moves the PNG when the private text is malformed", async () => {
      const input = pngPayload(damaged(), {
        types: [CHEMDRAFT_SELECTION_CLIPBOARD_TYPE],
        textItems: [{ type: CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, text: "{" }]
      });
      const result = await withDamagedPngsSkipped(input);
      expect(result).not.toHaveProperty("imageItems");
      expect(result.skippedImageItems).toEqual([{ type: "image/png", byteLength: damaged().length, reason: REASON }]);
      expect(result.textItems).toEqual(input.textItems);
      expect(inspectClipboardPayload(result)).toMatchObject({ kind: "image-refused", message: REFUSAL });
    });

    it("does not let a private flavor the size guard skipped exempt the PNG", async () => {
      const input = pngPayload(damaged(), {
        types: [CHEMDRAFT_SELECTION_CLIPBOARD_TYPE],
        textItems: [],
        skippedItems: [{ type: CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, byteLength: 300 * 1024 * 1024, limitBytes: 256 * 1024 * 1024, reason: "flavor" }]
      });
      const result = await withDamagedPngsSkipped(input);
      expect(result).not.toHaveProperty("imageItems");
      expect(result.skippedImageItems).toEqual([{ type: "image/png", byteLength: damaged().length, reason: REASON }]);
      expect(inspectClipboardPayload(result)).toMatchObject({ kind: "size-refused" });
    });

    it("keeps the inspector's size refusal when the private flavor is over its limit", async () => {
      const text = privateSelectionText();
      const input = pngPayload(damaged(), {
        types: [CHEMDRAFT_SELECTION_CLIPBOARD_TYPE],
        textItems: [{ type: CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, text }],
        skippedItems: [{ type: CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, byteLength: 300 * 1024 * 1024, limitBytes: 256 * 1024 * 1024, reason: "flavor" }]
      });
      const check = vi.fn();
      const result = await withDamagedPngsSkipped(input, check);
      expect(result).toBe(input);
      expect(check).not.toHaveBeenCalled();
      expect(inspectClipboardPayload(result)).toMatchObject({ kind: "size-refused" });
    });
  });

  describe("leaves a PNG to the inspector's own, more specific message", () => {
    it("when the framing fails", async () => {
      const check = vi.fn();
      const input = pngPayload(damagedDropFixture("r8-damaged.png").slice(0, 40));
      await expect(withDamagedPngsSkipped(input, check)).resolves.toBe(input);
      expect(check).not.toHaveBeenCalled();
      expect(inspectClipboardPayload(input).kind).toBe("image-refused");
    });

    it("when it is over the pixel limit", async () => {
      const check = vi.fn();
      const input = pngPayload(pngWithSize(20000, 10));
      await expect(withDamagedPngsSkipped(input, check)).resolves.toBe(input);
      expect(check).not.toHaveBeenCalled();
    });

    it("when supplied metadata is small but the IHDR is oversized", async () => {
      const check = vi.fn();
      const input = pngPayload(pngWithSize(20000, 10), {}, { pixelWidth: 1, pixelHeight: 1 });
      await expect(withDamagedPngsSkipped(input, check)).resolves.toBe(input);
      expect(check).not.toHaveBeenCalled();
    });

    it("when the supplied metadata is over the pixel limit", async () => {
      const check = vi.fn();
      const input = pngPayload(testPng({ width: 5, height: 4 }), {}, { pixelWidth: 20000, pixelHeight: 10 });
      await expect(withDamagedPngsSkipped(input, check)).resolves.toBe(input);
      expect(check).not.toHaveBeenCalled();
    });

    it("when the base64 cannot be decoded", async () => {
      const check = vi.fn();
      const input: ClipboardReadPayload = { types: ["image/png"], textItems: [], imageItems: [{ type: "image/png", bytesBase64: "!!not base64!!" }] };
      await expect(withDamagedPngsSkipped(input, check)).resolves.toBe(input);
      expect(check).not.toHaveBeenCalled();
    });

    it("when the encoded data is over the 25 MB limit", async () => {
      const check = vi.fn();
      const input: ClipboardReadPayload = { types: ["image/png"], textItems: [], imageItems: [{ type: "image/png", bytesBase64: "A".repeat(36 * 1024 * 1024) }] };
      await expect(withDamagedPngsSkipped(input, check)).resolves.toBe(input);
      expect(check).not.toHaveBeenCalled();
    });
  });

  it("moves only the PNG when an intact SVG sits beside it", async () => {
    const svg = { type: "image/svg+xml" as const, bytesBase64: btoa('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>') };
    const bytes = damagedDropFixture("r9-midcorrupt.png");
    const result = await withDamagedPngsSkipped(pngPayload(bytes, { types: ["image/svg+xml"], imageItems: [svg] }));
    expect(result.imageItems).toEqual([svg]);
    expect(result.skippedImageItems).toEqual([{ type: "image/png", byteLength: bytes.length, reason: REASON }]);
  });

  it("appends the damaged PNG after a skipped item the payload already had", async () => {
    const bytes = damagedDropFixture("r8-damaged.png");
    const earlier = { type: "image/png", byteLength: 99, reason: "PNG is 26.0 MB; the limit is 25 MB." };
    const result = await withDamagedPngsSkipped(pngPayload(bytes, { skippedImageItems: [earlier] }));
    expect(result.skippedImageItems).toEqual([earlier, { type: "image/png", byteLength: bytes.length, reason: REASON }]);
  });
});
