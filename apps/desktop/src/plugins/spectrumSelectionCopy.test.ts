// @vitest-environment jsdom

import { Blob as NodeBlob } from "node:buffer";
import { afterEach, describe, expect, it, vi } from "vitest";

import { copyNmrSpectrum } from "./nmrSpectrumCopy";
import { butanolSpectrum, copyOf, drawingProps, manySignalsSpectrum } from "./nmrSpectrumCopy.testUtils";
import { copySpectrumToClipboard, handleSpectrumWindowAction, MAX_SPECTRUM_TRANSFER_BYTES, type SpectrumWindowActionDependencies } from "./spectrumExport";

const writeClipboard = vi.hoisted(() => vi.fn());
vi.mock("../clipboard", async (original) => ({
  ...await original<typeof import("../clipboard")>(),
  writeClipboardItems: writeClipboard
}));

const SELECTION_TYPE = "application/x-chemdraft-selection+json";
const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
const tinyPng = Uint8Array.from(atob(pngBase64), (c) => c.charCodeAt(0));
const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';

function fakes() {
  return {
    writeClipboard: vi.fn<SpectrumWindowActionDependencies["writeClipboard"]>().mockResolvedValue({
      ok: true, written: ["image/png", "image/svg+xml"], failed: [], warnings: []
    }),
    saveBinary: vi.fn<SpectrumWindowActionDependencies["saveBinary"]>().mockResolvedValue("saved"),
    saveText: vi.fn<SpectrumWindowActionDependencies["saveText"]>().mockResolvedValue("saved"),
    pdf: vi.fn<SpectrumWindowActionDependencies["pdf"]>().mockResolvedValue(new Uint8Array()),
    respondCopy: vi.fn<SpectrumWindowActionDependencies["respondCopy"]>().mockResolvedValue(undefined),
    respondSave: vi.fn<SpectrumWindowActionDependencies["respondSave"]>().mockResolvedValue(undefined)
  };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("what the desktop's Copy writes", () => {
  it("adds ChemDraft's own selection and leaves the picture items as they were, in order, with no plain text", async () => {
    vi.stubGlobal("Blob", NodeBlob);
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    writeClipboard.mockResolvedValue({ ok: true, written: [], failed: [], warnings: [] });
    const { selectionText } = copyOf(butanolSpectrum());
    await expect(copySpectrumToClipboard("<svg/>", async () => new Blob([tinyPng], { type: "image/png" }), selectionText)).resolves.toBe("image");
    const items = writeClipboard.mock.calls[0]![0] as { type: string }[];
    expect(items.filter((item) => item.type !== SELECTION_TYPE).map((item) => item.type)).toEqual(["image/png", "public.svg-image", "image/svg+xml"]);
    expect(items.find((item) => item.type === SELECTION_TYPE)).toEqual({ type: SELECTION_TYPE, text: selectionText, required: false });
    expect(items.some((item) => item.type === "text/plain")).toBe(false);
    delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });
});

describe("the document window taking a spectrum copy from the NMR window", () => {
  const request = (selection: unknown) => ({ kind: "copySpectrum", requestId: "copy-1", pngBase64, svg, selection });
  const typesOf = (dependencies: ReturnType<typeof fakes>) => dependencies.writeClipboard.mock.calls[0]![0].map((item) => item.type);

  it("writes the selection it was sent when it is one spectrum group within the limits", async () => {
    const dependencies = fakes();
    await handleSpectrumWindowAction(request(copyOf(butanolSpectrum()).selectionText), dependencies);
    expect(typesOf(dependencies)).toEqual([SELECTION_TYPE, "image/png", "public.svg-image", "image/svg+xml"]);
    expect(dependencies.respondCopy).toHaveBeenCalledWith("copy-1", true);
  });

  it("writes the checked objects written again, not the text it was sent", async () => {
    const dependencies = fakes();
    const sent = JSON.parse(copyOf(butanolSpectrum()).selectionText!) as Record<string, unknown>;
    await handleSpectrumWindowAction(request(JSON.stringify({ ...sent, warnings: ["not checked"], formatVersion: "1.0.0", extra: { more: true } })), dependencies);
    const written = dependencies.writeClipboard.mock.calls[0]![0].find((item) => item.type === SELECTION_TYPE) as { text: string };
    const back = JSON.parse(written.text) as Record<string, unknown>;
    expect(Object.keys(back).sort()).toEqual(["bounds", "kind", "objects", "selectionIds", "version"]);
    expect(back.objects).toEqual(sent.objects);
    expect(back.selectionIds).toEqual(sent.selectionIds);
    expect(back.bounds).toEqual(sent.bounds);
  });

  it("copies the picture alone when an object is not one of the group's parts", async () => {
    const dependencies = fakes();
    const sent = JSON.parse(copyOf(butanolSpectrum()).selectionText!) as { objects: { type: string; childObjectIds?: string[] }[] };
    sent.objects.find((object) => object.type === "group")!.childObjectIds!.pop();
    await handleSpectrumWindowAction(request(JSON.stringify(sent)), dependencies);
    expect(typesOf(dependencies)).toEqual(["image/png", "public.svg-image", "image/svg+xml"]);
  });

  const good = copyOf(butanolSpectrum()).selectionText!;
  const withKind = (change: (payload: Record<string, unknown>) => void) => {
    const payload = JSON.parse(good) as Record<string, unknown>;
    change(payload);
    return JSON.stringify(payload);
  };
  it.each([
    ["not a string", 42],
    ["not JSON", "{nope"],
    ["not a selection", '{"kind":"other"}'],
    ["a molecule among the objects", withKind((payload) => {
      (payload.objects as unknown[]).push({ id: "m1", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structureFormat: "smiles", structure: "C" });
    })],
    ["a picture among the objects", withKind((payload) => {
      (payload.objects as unknown[]).push({ id: "i1", type: "graphic", graphicKind: "image", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, data: {} });
    })],
    ["more than the limit of text", "{" + '"kind":"chemdraft-selection","pad":"' + "x".repeat(8 * 1024 * 1024) + '"}'],
    ["a size over the limit", good + " ".repeat(MAX_SPECTRUM_TRANSFER_BYTES)]
  ])("copies the picture alone for a selection that is %s", async (_name, selection) => {
    const dependencies = fakes();
    await handleSpectrumWindowAction(request(selection), dependencies);
    expect(typesOf(dependencies)).toEqual(["image/png", "public.svg-image", "image/svg+xml"]);
    expect(dependencies.respondCopy).toHaveBeenCalledWith("copy-1", true);
  });
});

describe("making the objects of a copy", () => {
  it("still gives the picture when the objects cannot be built", () => {
    const spectrum = butanolSpectrum();
    const copy = copyNmrSpectrum(drawingProps(spectrum), { alternativeLabel: "HOSE lookup", primaryLabel: "GNN", peaks: spectrum.peaks, wrapNote: true },
      () => { throw new Error("no objects today"); });
    expect(copy.svg).toContain("<svg");
    expect(copy.selection).toBeUndefined();
    expect(copy.selectionText).toBeUndefined();
  });

  it("does not copy what the pointer highlights", () => {
    const spectrum = butanolSpectrum();
    const plain = copyOf(spectrum).selection!.objects;
    const hovered = copyOf(spectrum, { active: ["p4"] }).selection!.objects;
    expect(JSON.stringify(hovered)).toBe(JSON.stringify(plain));
  });

  it("measures: objects, size and time for 2-butanol and for 100 signals", () => {
    const rows = [["2-butanol", butanolSpectrum()], ["100 signals", manySignalsSpectrum(100)]] as const;
    for (const [name, spectrum] of rows) {
      const started = performance.now();
      const copy = copyOf(spectrum);
      const total = performance.now() - started;
      const bytes = new TextEncoder().encode(copy.selectionText!).length;
      const built = copy.selection!.objects;
      const points = built.flatMap((object) => object.type === "graphic" ? [object.data.pathNodes?.length ?? 0] : []);
      console.info(`PROBE ${name}: ${built.length} objects, ${(bytes / 1024).toFixed(1)} KB, copy ${total.toFixed(1)} ms, polyline points ${points.join(",")}`);
      expect(bytes).toBeLessThan(2 * 1024 * 1024);
    }
  });
});
