// @vitest-environment jsdom

// A paste whose spot ChemDraft chooses itself never hides on what is already there. Everything here goes through the
// mounted window: a real paste event (or the Paste command), a real loss of focus and a real click on the page.

import { act } from "react";
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, DocumentObject, MoleculeObject } from "@chemdraft/chem-core";
import type { ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import { depictSmiles2D, ensureOclResources } from "@chemdraft/ocl-adapter";
import { activateDocumentTabCommandId } from "./commands";
import * as clipboard from "./clipboard";
import * as depictionClient from "./depiction2d/client";
import { documentZoomCommandId } from "./documentZoom";
import { CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, createPhase4Document, createSelectionClipboardPayload, documentObjectVisualBounds,
  insertSmilesMolecule, serializeSelectionClipboardPayload } from "./documentWorkflow";
import { deferred } from "./testSupport/deferred";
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
  viewMiddle: SessionPoint = MIDDLE, zoom: 100 | 400 = 100, view: { width: number; height: number } = PAGE) {
  await withSessionHost({ document: createPhase4Document("Paste spot"), platform }, async host => {
    // jsdom has no layout: the view is as large as the page unless given, scrolled so that `viewMiddle` is in its middle.
    await host.command(documentZoomCommandId(zoom));
    const scale = zoom / 100;
    const rect = (left: number, top: number, { width, height }: typeof view) => ({ x: left, y: top, left, top, right: left + width,
      bottom: top + height, width, height, toJSON: () => ({}) }) as DOMRect;
    const canvas = host.container.querySelector<HTMLElement>(".canvas-region")!;
    canvas.getBoundingClientRect = () => rect(0, 0, view);
    Object.defineProperties(canvas, { clientWidth: { value: view.width }, clientHeight: { value: view.height } });
    host.page().getBoundingClientRect = () => rect(view.width / 2 - viewMiddle.x * scale, view.height / 2 - viewMiddle.y * scale,
      { width: PAGE.width * scale, height: PAGE.height * scale });
    await run(host);
  });
}

const objectsOf = (document: ChemDraftDocument) => document.pages[0]!.objects;

/** Runs one paste to its end and returns the last object it added. */
async function added(host: SessionHost, start: () => Promise<void>, count = 1): Promise<DocumentObject> {
  const before = objectsOf(host.document());
  await start();
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve(); });
    expect(objectsOf(host.document()), host.status()).toHaveLength(before.length + count);
  }, { timeout: 10_000 });
  const objects = objectsOf(host.document());
  // Nothing that was there is replaced or moved, and the new object is the selection.
  expect(objects.slice(0, -count)).toEqual(before);
  expect(host.document().selection.objectIds).toEqual([objects.at(-1)!.id]);
  return objects.at(-1)!;
}

async function sendPaste(text: string, type = "text/plain") {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { types: [type], getData: (wanted: string) => wanted === type ? text : "" }
  });
  await act(async () => { window.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
}

const paste = (host: SessionHost, text: string, type?: string, count?: number) => added(host, () => sendPaste(text, type), count);

const pastePicture = (host: SessionHost, width: number, height: number) => {
  const text = pictureSvg.replaceAll('width="144"', `width="${width}"`).replaceAll('height="72"', `height="${height}"`);
  vi.spyOn(clipboard, "readClipboardPayload").mockResolvedValue({ types: ["image/svg+xml"], textItems: [{ type: "image/svg+xml", text }] });
  return added(host, () => host.command("clipboard.paste"));
};

/** A paste of ChemDraft's own copy of the selected objects of `source`. */
const pasteCopy = (host: SessionHost, source: ChemDraftDocument) =>
  paste(host, serializeSelectionClipboardPayload(createSelectionClipboardPayload(source)!), CHEMDRAFT_SELECTION_CLIPBOARD_TYPE);

/** The copy in another program: Alt+Tab away and back, with no mouse move. */
async function loseFocus() {
  await act(async () => { window.dispatchEvent(new Event("blur")); });
  await act(async () => { window.dispatchEvent(new Event("focus")); });
}

async function clickEmptyPage(host: SessionHost, spot: SessionPoint = EMPTY_SPOT) {
  host.separatePresses();
  await host.pointer(host.page(), "pointermove", spot, 1, { buttons: 0 });
  await host.pointer(host.page(), "pointerdown", spot, 1);
  await host.pointerToOwner("pointerup", spot, 1);
  await host.flushFrames();
  expect(host.document().selection.objectIds).toEqual([]);
}

async function switchTabs(host: SessionHost) {
  await host.command("document.new");
  expect(host.activeTabId()).not.toBe("initial");
  await host.command(activateDocumentTabCommandId("initial"));
  expect(host.activeTabId()).toBe("initial");
}

const molecule = (object: DocumentObject): MoleculeObject => {
  if (object.type !== "molecule") throw new Error(`Expected a molecule, not ${object.type}.`);
  return object;
};
const centre = (object: DocumentObject) => {
  const bounds = documentObjectVisualBounds(object);
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
};

const offset = (from: DocumentObject, to: DocumentObject) => ({ x: centre(to).x - centre(from).x, y: centre(to).y - centre(from).y });

/** The area of a frame inside another one. */
function areaIn(object: DocumentObject, frame: { x: number; y: number; width: number; height: number }) {
  const bounds = documentObjectVisualBounds(object);
  return Math.max(0, Math.min(bounds.x + bounds.width, frame.x + frame.width) - Math.max(bounds.x, frame.x)) *
    Math.max(0, Math.min(bounds.y + bounds.height, frame.y + frame.height) - Math.max(bounds.y, frame.y));
}

/** `object` is one of its own sizes plus 24 px from `first`, on the given side, wholly on the page and on no other object. */
function expectBeside(first: DocumentObject, object: DocumentObject, [x, y]: readonly [number, number], others = [first]) {
  const { width, height } = documentObjectVisualBounds(object);
  expect(offset(first, object).x).toBeCloseTo(x * (width + 24), 6);
  expect(offset(first, object).y).toBeCloseTo(y * (height + 24), 6);
  for (const other of others) expect(areaIn(object, documentObjectVisualBounds(other))).toBeLessThan(1e-6);
  expect(areaIn(object, { x: 0, y: 0, ...PAGE })).toBeCloseTo(width * height, 6);
}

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

      expectBeside(first, second, [1, 0]);
      // One undo step, and only the second paste.
      await host.command("edit.undo");
      expect(objectsOf(host.document())).toEqual(objectsOf(before));
      await host.command("edit.redo");
      expect(objectsOf(host.document())).toEqual([first, second]);
      expect(host.document().selection.objectIds).toEqual([second.id]);
    }, platform);
  });

  it.each([["a click on the empty page", clickEmptyPage], ["a tab switch", switchTabs]] as const)(
    "puts the same SMILES beside the first after %s", async (_name, endRun) => {
      await mount(async host => {
        await loseFocus();
        const first = await paste(host, "Oc1ccccc1");
        await endRun(host);
        await loseFocus();
        expectBeside(first, await paste(host, "Oc1ccccc1"), [1, 0]);
      });
    });

  it("puts a third and a fourth paste on other sides of the first, with a click before each", async () => {
    await mount(async host => {
      const objects: DocumentObject[] = [];
      for (const side of [[0, 0], [1, 0], [0, 1], [-1, 0]] as const) {
        await loseFocus();
        const object = await paste(host, "Oc1ccccc1");
        expectBeside(objects[0] ?? object, object, side, objects);
        objects.push(object);
        await clickEmptyPage(host);
      }
    });
  });

  it("takes the 24 px step when there is no room in view beside the first", async () => {
    await mount(async host => {
      await loseFocus();
      const first = await paste(host, "Oc1ccccc1");
      // In the corner of the 100 by 75 px that show.
      await clickEmptyPage(host, { x: MIDDLE.x + 48, y: MIDDLE.y + 35 });
      await loseFocus();
      const second = await paste(host, "Oc1ccccc1");
      expect(offset(first, second).x).toBeCloseTo(24, 6);
      expect(offset(first, second).y).toBeCloseTo(24, 6);
    }, "linux", MIDDLE, 400, { width: 400, height: 300 });
  });

  it("keeps ten pastes in a row 24 px apart with no click between them", async () => {
    await mount(async host => {
      await loseFocus();
      let previous = await paste(host, "Oc1ccccc1");
      for (let count = 1; count < 10; count += 1) {
        const next = await paste(host, "Oc1ccccc1");
        expect(offset(previous, next).x).toBeCloseTo(24, 6);
        expect(offset(previous, next).y).toBeCloseTo(24, 6);
        previous = next;
      }
    });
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
      const second = await paste(host, "c1ccccc1");
      expect(centre(second).x).toBeCloseTo(centre(first).x, 6);
      expect(centre(second).y).toBeCloseTo(centre(first).y, 6);
    });
  });

  it("steps aside at a known pointer from the same molecule pasted there before", async () => {
    await mount(async host => {
      const pointer = { x: 300, y: 300 };
      await host.pointer(host.page(), "pointermove", pointer, 1, { buttons: 0 });
      const first = await paste(host, "CCO");
      expect(centre(first).x).toBeCloseTo(pointer.x, 6);
      expect(centre(first).y).toBeCloseTo(pointer.y, 6);
      await clickEmptyPage(host, pointer);
      const second = await paste(host, "CCO");
      expect(offset(first, second).x).toBeCloseTo(24, 6);
      expect(offset(first, second).y).toBeCloseTo(24, 6);
      expectBothVisible(first, second);
    });
  });

  it.each(["picture", "text"].flatMap(kind => [3, -3, 10].map(off => ({ kind, off }))))(
    "pastes a copied $kind with the pointer $off px off its middle: aside when it would hide, else at the pointer", async ({ kind, off }) => {
      await mount(async host => {
        await loseFocus();
        const original = kind === "picture" ? await pastePicture(host, 160, 120) : await paste(host, "Heat to reflux");
        expect(original.type).toBe(kind === "picture" ? "graphic" : "text");
        const pointer = { x: centre(original).x + off, y: centre(original).y + off };
        await host.pointer(host.page(), "pointermove", pointer, 1, { buttons: 0 });
        const copy = await pasteCopy(host, host.document());
        if (off === 10) {
          expect(centre(copy).x).toBeCloseTo(pointer.x, 6);
          expect(centre(copy).y).toBeCloseTo(pointer.y, 6);
        } else expectBothVisible(original, copy);
      });
    });

  it("pastes a different molecule with a frame of the same size at a known pointer 3 px off", async () => {
    await mount(async host => {
      const first = await paste(host, "CC(C)CCC");
      const pointer = { x: centre(first).x + 3, y: centre(first).y + 3 };
      await host.pointer(host.page(), "pointermove", pointer, 1, { buttons: 0 });
      const second = await paste(host, "CCC(C)CC");
      const [a, b] = [documentObjectVisualBounds(first), documentObjectVisualBounds(second)];
      expect(b.width).toBeCloseTo(a.width, 6);
      expect(b.height).toBeCloseTo(a.height, 6);
      expect(centre(second).x).toBeCloseTo(pointer.x, 6);
      expect(centre(second).y).toBeCloseTo(pointer.y, 6);
    });
  });

  it("keeps the 24 px steps of a large copied drawing, and leaves one only when it is exactly taken", async () => {
    await mount(async host => {
      const original = await paste(host, "c1ccc2cc3cc4ccccc4cc3cc2c1");
      expect(documentObjectVisualBounds(original).width).toBeGreaterThan(80);
      const source = host.document();
      await loseFocus();
      const copies = [await pasteCopy(host, source), await pasteCopy(host, source), await pasteCopy(host, source)];
      copies.forEach((copy, index) => {
        expect(offset(original, copy).x).toBeCloseTo(24 * (index + 1), 6);
        expect(offset(original, copy).y).toBeCloseTo(24 * (index + 1), 6);
      });
      // A new run starts at the first step again, where the first copy lies.
      await clickEmptyPage(host);
      await loseFocus();
      const next = await pasteCopy(host, source);
      for (const copy of copies) expect(Math.hypot(offset(copy, next).x, offset(copy, next).y)).toBeGreaterThan(20);
    });
  });

  it("puts a cut molecule back exactly, and a second one after Undo beside the first", async () => {
    await mount(async host => {
      const write = vi.spyOn(clipboard, "writeClipboardItems").mockImplementation(async items => ({
        ok: true, written: items.map(item => item.type), failed: [], warnings: []
      }));
      const original = await paste(host, "CCO");
      const source = host.document();
      await loseFocus();
      await host.command("clipboard.cut");
      expect(write).toHaveBeenCalledOnce();
      expect(objectsOf(host.document())).toHaveLength(0);
      const back = await pasteCopy(host, source);
      expect(offset(original, back).x).toBeCloseTo(0, 6);
      expect(offset(original, back).y).toBeCloseTo(0, 6);
      await host.command("edit.undo");
      await host.command("edit.undo");
      expect(objectsOf(host.document())).toEqual([original]);
      expectBothVisible(original, await pasteCopy(host, source));
    });
  });

  it.each([
    ["Reflux overnight at room temperature", "Reflux overnight"], ["Reflux overnight", "Reflux overnight at room temperature"]
  ])("puts the second of the texts %j and %j below the first", async (...texts) => {
    await mount(async host => {
      const objects: DocumentObject[] = [];
      for (const text of texts) {
        await loseFocus();
        objects.push(await paste(host, text));
        await clickEmptyPage(host);
      }
      expect(objects.map(object => object.type)).toEqual(["text", "text"]);
      // Texts start at the middle of the view, so the right side has no room for either second text.
      const [a, b] = objects.map(object => documentObjectVisualBounds(object));
      expect(b!.x).toBeCloseTo(a!.x, 6);
      expect(b!.y).toBeCloseTo(a!.y + a!.height + 24, 6);
    });
  });

  it("keeps a picture off a much smaller molecule", async () => {
    await mount(async host => {
      await loseFocus();
      const small = await paste(host, "CCO");
      await clickEmptyPage(host);
      await loseFocus();
      expectBeside(small, await pastePicture(host, 256, 128), [1, 0]);
    });
  });

  it("keeps four pictures in view at 400% zoom while there is room beside the first", async () => {
    const view = { width: 1400, height: 900 };
    await mount(async host => {
      const shown = { x: MIDDLE.x - 175, y: MIDDLE.y - 112.5, width: 350, height: 225 };
      const pictures: DocumentObject[] = [];
      for (let count = 0; count < 4; count += 1) {
        await loseFocus();
        pictures.push(await pastePicture(host, 144, 72));
      }
      expect(centre(pictures[0]!)).toEqual(MIDDLE);
      for (const picture of pictures) expect(areaIn(picture, shown)).toBeGreaterThanOrEqual(144 * 72 / 2);
      expectAllVisible(pictures);
    }, "linux", MIDDLE, 400, view);
  });

  it("keeps the part of a picture that is on the page visible in a view centered on the page corner", async () => {
    const restorePrompt = setNativePromptProvider(async () => "keep");
    try {
      await mount(async host => {
        await loseFocus();
        const first = await pastePicture(host, 144, 72);
        expect(centre(first)).toEqual({ x: 0, y: 0 });
        await loseFocus();
        const second = await pastePicture(host, 144, 72);
        expect(areaIn(second, { x: 0, y: 0, width: 72, height: 36 })).toBeLessThanOrEqual(72 * 36 / 2);
      }, "linux", { x: 0, y: 0 });
    } finally { restorePrompt(); }
  });

  it("checks every molecule of an RXN paste, and leaves its place on an empty page alone", async () => {
    await mount(async host => {
      const block = (smiles: string) => molecule(objectsOf(insertSmilesMolecule(
        createPhase4Document("Block"), MIDDLE, depictSmiles2D(smiles), smiles))[0]!).structure;
      const rxn = ["$RXN", "", "  ChemDraft", "", "  1  1", "$MOL", block("CCO"), "$MOL", block("CCN")].join("\n");
      const type = "chemical/x-mdl-rxnfile";
      await loseFocus();
      await paste(host, rxn, type, 2);
      objectsOf(host.document()).forEach((object, index) => {
        expect(centre(object).x).toBeCloseTo(MIDDLE.x + 180 * index, 6);
        expect(centre(object).y).toBeCloseTo(MIDDLE.y, 6);
      });
      await host.command("edit.undo");

      // Only the first of the two, which is not the selected one, would land on this molecule.
      await loseFocus();
      await paste(host, "CCO");
      await clickEmptyPage(host);
      await loseFocus();
      await paste(host, rxn, type, 2);
      expect(objectsOf(host.document())).toHaveLength(3);
      expectAllVisible(objectsOf(host.document()));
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

describe("two pastes of one SMILES in flight", () => {
  const POINTER = { x: 300, y: 300 };
  const CLICKS = ["no click", "a click between the pastes", "a click between the two landings"] as const;
  it.each([true, false].flatMap(pointer => CLICKS.flatMap(click => [[0, 1], [1, 0]].map(order => ({ pointer, click, order })))))(
    "never puts both on one spot (known pointer: $pointer, $click, drawn in the order $order)", async ({ pointer, click, order }) => {
      await mount(async host => {
        type Drawn = Awaited<ReturnType<typeof depictionClient.depictSmilesOffThread>>;
        const drawings: ReturnType<typeof deferred<Drawn>>[] = [];
        vi.mocked(depictionClient.depictSmilesOffThread).mockImplementation(() => {
          const drawing = deferred<Drawn>();
          drawings.push(drawing);
          return drawing.promise;
        });
        const settle = async (check: () => void) => vi.waitFor(async () => {
          await act(async () => { await Promise.resolve(); });
          check();
        }, { timeout: 10_000 });
        // The mouse rests on the page, or its place is forgotten with the focus.
        const rest = async () => pointer
          ? host.pointer(host.page(), "pointermove", POINTER, 1, { buttons: 0 }) : loseFocus();
        const clickThere = async () => { await clickEmptyPage(host, pointer ? POINTER : EMPTY_SPOT); await rest(); };

        await rest();
        await sendPaste("CCO");
        await settle(() => expect(drawings).toHaveLength(1));
        if (click === "a click between the pastes") await clickThere();
        await sendPaste("CCO");
        await settle(() => expect(drawings).toHaveLength(2));
        expect(objectsOf(host.document())).toHaveLength(0);

        drawings[order[0]!]!.resolve({ depiction: depictSmiles2D("CCO"), stereoCount: 0 });
        await settle(() => expect(objectsOf(host.document()), host.status()).toHaveLength(1));
        if (click === "a click between the two landings") await clickThere();
        drawings[order[1]!]!.resolve({ depiction: depictSmiles2D("CCO"), stereoCount: 0 });
        // Nothing changes the document while the second is drawn, so it lands too.
        await settle(() => expect(objectsOf(host.document()), host.status()).toHaveLength(2));

        const [first, second] = objectsOf(host.document()) as [DocumentObject, DocumentObject];
        expectBothVisible(first, second);
        await host.command("edit.undo");
        expect(objectsOf(host.document())).toEqual([first]);
        await host.command("edit.undo");
        expect(objectsOf(host.document())).toEqual([]);
        expect(host.canUndo()).toBe(false);
      });
    });

  it("keeps both apart, or refuses the second, when both are drawn at the same moment", async () => {
    await mount(async host => {
      // Both drawings arrive in one turn, so the first may land during the checks of the second.
      const drawing = deferred<void>();
      vi.mocked(depictionClient.depictSmilesOffThread).mockImplementation(async smiles => {
        await drawing.promise;
        return { depiction: depictSmiles2D(smiles), stereoCount: 0 };
      });
      await loseFocus();
      await sendPaste("CCO");
      await sendPaste("CCO");
      await vi.waitFor(async () => {
        await act(async () => { await Promise.resolve(); });
        expect(depictionClient.depictSmilesOffThread).toHaveBeenCalledTimes(2);
      });
      drawing.resolve();
      await vi.waitFor(async () => {
        await act(async () => { await Promise.resolve(); });
        expect(objectsOf(host.document()).length === 2 || /paste again/.test(host.status()), host.status()).toBe(true);
      }, { timeout: 10_000 });
      const objects = objectsOf(host.document());
      expectAllVisible(objects);
      for (let count = objects.length; count > 0; count -= 1) {
        await host.command("edit.undo");
        expect(objectsOf(host.document())).toEqual(objects.slice(0, count - 1));
      }
      expect(host.canUndo()).toBe(false);
    });
  });
});
