// @vitest-environment jsdom

// A paste whose spot ChemDraft chooses itself never hides on what is already there. Everything here goes through the
// mounted window: a real paste event (or the Paste command), a real loss of focus and a real click on the page.

import { act } from "react";
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, DocumentObject, MoleculeObject } from "@chemdraft/chem-core";
import type { ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import { depictSmiles2D, ensureOclResources } from "@chemdraft/ocl-adapter";
import * as clipboard from "./clipboard";
import * as depictionClient from "./depiction2d/client";
import { CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, createPhase4Document, createSelectionClipboardPayload, documentObjectVisualBounds,
  insertSmilesMolecule, serializeSelectionClipboardPayload } from "./documentWorkflow";
import { pictureSvg } from "./testSupport/imageFixture";
import { setNativePromptProvider } from "./nativePrompt";
import { installDomRdkitLoader } from "./testSupport/rdkitIdentity";
import { withSessionHost } from "./testSupport/sessionAssertions";
import { SESSION_PLATFORMS, type SessionHost, type SessionPoint } from "./testSupport/sessionDrivers";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.setConfig({ testTimeout: 60_000 });

const PAGE = (({ width, height }) => ({ width, height }))(createPhase4Document("Page size").pages[0]!);
const MIDDLE = { x: PAGE.width / 2, y: PAGE.height / 2 };
/** On the canvas, far from its middle, where these tests paste. */
const EMPTY_SPOT = { x: 40, y: 40 };
const TEN_SMILES = ["CCO", "CCN", "CCC", "CC=O", "c1ccccc1", "c1ccncc1", "CC(C)O", "C1CCCC1", "CCCl", "CC#N"];

beforeAll(async () => {
  installDomRdkitLoader();
  await ensureOclResources();
}, 20_000);

beforeEach(() => {
  vi.stubGlobal("Image", class { src = ""; async decode() {} });
  vi.spyOn(depictionClient, "depictSmilesOffThread")
    .mockImplementation(async smiles => ({ depiction: depictSmiles2D(smiles), stereoCount: 0 }));
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function mount(run: (host: SessionHost) => Promise<void>, platform: typeof SESSION_PLATFORMS[number] = "linux",
  viewMiddle: SessionPoint = MIDDLE) {
  await withSessionHost({ document: createPhase4Document("Paste spot"), platform }, async host => {
    // jsdom has no layout: the view is as large as the page, scrolled so that `viewMiddle` is in its middle.
    const rect = (left: number, top: number) => ({ x: left, y: top, left, top, right: left + PAGE.width, bottom: top + PAGE.height,
      width: PAGE.width, height: PAGE.height, toJSON: () => ({}) }) as DOMRect;
    const canvas = host.container.querySelector<HTMLElement>(".canvas-region")!;
    canvas.getBoundingClientRect = () => rect(0, 0);
    Object.defineProperties(canvas, { clientWidth: { value: PAGE.width }, clientHeight: { value: PAGE.height } });
    host.page().getBoundingClientRect = () => rect(MIDDLE.x - viewMiddle.x, MIDDLE.y - viewMiddle.y);
    await run(host);
  });
}

const objectsOf = (document: ChemDraftDocument) => document.pages[0]!.objects;

/** Runs one paste to its end and returns what it added. */
async function added(host: SessionHost, start: () => Promise<void>): Promise<DocumentObject> {
  const before = objectsOf(host.document());
  await start();
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve(); });
    expect(objectsOf(host.document()), host.status()).toHaveLength(before.length + 1);
  }, { timeout: 10_000 });
  const objects = objectsOf(host.document());
  // Nothing that was there is replaced or moved, and the new object is the selection.
  expect(objects.slice(0, -1)).toEqual(before);
  expect(host.document().selection.objectIds).toEqual([objects.at(-1)!.id]);
  return objects.at(-1)!;
}

const paste = (host: SessionHost, text: string, type = "text/plain") => added(host, async () => {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { types: [type], getData: (wanted: string) => wanted === type ? text : "" }
  });
  await act(async () => { window.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
});

/** The copy in another program: Alt+Tab away and back, with no mouse move. */
async function loseFocus() {
  await act(async () => { window.dispatchEvent(new Event("blur")); });
  await act(async () => { window.dispatchEvent(new Event("focus")); });
}

async function clickEmptyPage(host: SessionHost, spot: SessionPoint = EMPTY_SPOT) {
  expect(host.document().selection.objectIds).toHaveLength(1);
  host.separatePresses();
  await host.pointer(host.page(), "pointermove", spot, 1, { buttons: 0 });
  await host.pointer(host.page(), "pointerdown", spot, 1);
  await host.pointerToOwner("pointerup", spot, 1);
  await host.flushFrames();
  expect(host.document().selection.objectIds).toEqual([]);
}

const molecule = (object: DocumentObject): MoleculeObject => {
  if (object.type !== "molecule") throw new Error(`Expected a molecule, not ${object.type}.`);
  return object;
};
const centre = (object: DocumentObject) => {
  const bounds = documentObjectVisualBounds(object);
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
};

function expectBothVisible(first: DocumentObject, second: DocumentObject) {
  if (first.type === "molecule" && second.type === "molecule") {
    const nearest = Math.min(...first.atoms.flatMap(a => second.atoms.map(b => Math.hypot(a.x - b.x, a.y - b.y))));
    expect(nearest).toBeGreaterThan(5);
  }
  const a = documentObjectVisualBounds(first), b = documentObjectVisualBounds(second);
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  expect(Math.max(0, width) * Math.max(0, height)).toBeLessThanOrEqual(a.width * a.height / 2 + 1e-6);
}

function expectAllVisible(objects: readonly DocumentObject[]) {
  objects.forEach((object, index) => objects.slice(index + 1).forEach(later => expectBothVisible(object, later)));
  for (const object of objects) {
    const bounds = documentObjectVisualBounds(object);
    expect(bounds.x).toBeGreaterThanOrEqual(-1e-6);
    expect(bounds.y).toBeGreaterThanOrEqual(-1e-6);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(PAGE.width + 1e-6);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(PAGE.height + 1e-6);
  }
}

describe("a paste ChemDraft places itself", () => {
  it.each(SESSION_PLATFORMS)("shows both molecules after a paste, a click on the empty page and a second paste (%s)", async platform => {
    await mount(async host => {
      await loseFocus();
      const first = await paste(host, "CCO");
      expect(centre(first).x).toBeCloseTo(MIDDLE.x, 6);
      expect(centre(first).y).toBeCloseTo(MIDDLE.y, 6);
      await clickEmptyPage(host);
      const before = host.document();
      await loseFocus();
      const second = await paste(host, "CCN");

      expectBothVisible(first, second);
      // The usual step is the first spot tried after the middle.
      expect(centre(second).x).toBeCloseTo(MIDDLE.x + 24, 6);
      expect(centre(second).y).toBeCloseTo(MIDDLE.y + 24, 6);
      // One undo step, and only the second paste.
      await host.command("edit.undo");
      expect(objectsOf(host.document())).toEqual(objectsOf(before));
      await host.command("edit.redo");
      expect(objectsOf(host.document())).toEqual([first, second]);
      expect(host.document().selection.objectIds).toEqual([second.id]);
    }, platform);
  });

  it.each([true, false])("keeps ten different pastes in a row apart (a click on the page between them: %s)", async clicks => {
    await mount(async host => {
      for (const smiles of TEN_SMILES) {
        await loseFocus();
        await paste(host, smiles);
        if (clicks) await clickEmptyPage(host);
      }
      expect(objectsOf(host.document())).toHaveLength(10);
      expectAllVisible(objectsOf(host.document()));
    });
  });

  it.each([
    ["top left", { x: 0, y: 0 }], ["bottom right", { x: PAGE.width, y: PAGE.height }], ["top right", { x: PAGE.width, y: 0 }]
  ])("keeps pastes apart and on the page in a view scrolled to the %s corner", async (_corner, viewMiddle) => {
    await mount(async host => {
      for (const smiles of ["CCO", "CCN", "c1ccccc1", "c1ccncc1"]) {
        await loseFocus();
        await paste(host, smiles);
        // The part of the page that shows is on the other side of the middle of the view.
        await clickEmptyPage(host, { x: MIDDLE.x + (viewMiddle.x ? -300 : 300), y: MIDDLE.y + (viewMiddle.y ? -300 : 300) });
      }
      expectAllVisible(objectsOf(host.document()));
    }, "linux", viewMiddle);
  });

  it("pastes at a known pointer even on top of another molecule", async () => {
    await mount(async host => {
      const first = await paste(host, "CCO");
      await clickEmptyPage(host);
      await host.pointer(host.page(), "pointermove", centre(first), 1, { buttons: 0 });
      const second = await paste(host, "CCN");
      expect(centre(second).x).toBeCloseTo(centre(first).x, 6);
      expect(centre(second).y).toBeCloseTo(centre(first).y, 6);
    });
  });

  it("keeps a step of a repeated paste at the pointer off the molecule it would land on", async () => {
    await mount(async host => {
      const pointer = { x: 300, y: 300 };
      await host.pointer(host.page(), "pointermove", { x: pointer.x + 24, y: pointer.y + 24 }, 1, { buttons: 0 });
      const blocker = await paste(host, "CCC");
      await host.pointer(host.page(), "pointermove", pointer, 1, { buttons: 0 });
      const first = await paste(host, "CCO");
      expect(centre(first).x).toBeCloseTo(pointer.x, 6);
      expect(centre(first).y).toBeCloseTo(pointer.y, 6);
      expectAllVisible([blocker, first, await paste(host, "CCN")]);
    });
  });

  it.each(["text", "MOL", "ChemDraft selection", "picture"])("gives a %s paste the same rule", async kind => {
    await mount(async host => {
      const source = insertSmilesMolecule(createPhase4Document("Source"), MIDDLE, depictSmiles2D("CCO"), "CCO");
      const payloads: Record<string, ClipboardReadPayload> = {
        picture: { types: ["image/svg+xml"], textItems: [{ type: "image/svg+xml", text: pictureSvg }] }
      };
      for (const [name, type, text] of [
        ["text", "text/plain", "Heat to reflux"],
        ["MOL", "chemical/x-mdl-molfile", molecule(objectsOf(source)[0]!).structure],
        ["ChemDraft selection", CHEMDRAFT_SELECTION_CLIPBOARD_TYPE,
          serializeSelectionClipboardPayload(createSelectionClipboardPayload(source)!)]
      ] as const) payloads[name] = { types: [type], textItems: [{ type, text }] };
      vi.spyOn(clipboard, "readClipboardPayload").mockResolvedValue(payloads[kind]!);

      const pasteIt = () => added(host, () => host.command("clipboard.paste"));
      const objects: DocumentObject[] = [];
      for (let count = 0; count < 3; count += 1) {
        await loseFocus();
        objects.push(await pasteIt());
        await clickEmptyPage(host);
      }
      expectAllVisible(objects);
      const pasted = host.document();
      await host.command("edit.undo");
      expect(objectsOf(host.document())).toEqual(objects.slice(0, 2));
      await host.command("edit.redo");
      expect(objectsOf(host.document())).toEqual(objectsOf(pasted));
    });
  });

  it("leaves a picture larger than the page in the middle of the view, for the page-size question", async () => {
    const restorePrompt = setNativePromptProvider(async () => "keep");
    try {
      await mount(async host => {
        const text = pictureSvg.replaceAll('width="144"', `width="${PAGE.width + 100}"`);
        vi.spyOn(clipboard, "readClipboardPayload")
          .mockResolvedValue({ types: ["image/svg+xml"], textItems: [{ type: "image/svg+xml", text }] });
        for (let count = 0; count < 2; count += 1) {
          await loseFocus();
          const picture = await added(host, () => host.command("clipboard.paste"));
          expect(centre(picture).x).toBeCloseTo(MIDDLE.x, 6);
          expect(centre(picture).y).toBeCloseTo(MIDDLE.y, 6);
        }
      });
    } finally { restorePrompt(); }
  });
});
