// @vitest-environment jsdom
/**
 * The harness answers `document.elementFromPoint` from the plan of the picture on screen, what a press added included.
 * Where the plan model cannot name an object a press added, the picture without it is answered, which is a silent
 * approximation: it fails the recording, unless the caller has recorded that point as unobservable with a reason.
 */
import { act } from "react";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { excusedUnmodelledPicture, installGlobals, MountedWindow, uninstallGlobals } from "./harness";
import { objectOverMolecule } from "./drawings";
import { commitUserEditForTests } from "../testing/userEditCommit";

vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

beforeAll(() => installGlobals(vi));
afterAll(() => uninstallGlobals(vi));
afterEach(() => vi.restoreAllMocks());

const covered = () => objectOverMolecule.build();
const bare = (): ChemDraftDocument => {
  const drawing = covered();
  const page = drawing.pages[0]!;
  return { ...drawing, pages: [{ ...page, objects: page.objects.filter(object => object.type === "molecule") }, ...drawing.pages.slice(1)] };
};

/** The namer refuses any picture that holds an object the window did not mount with. */
function refuseAddedObjects(window: MountedWindow) {
  const internals = window as unknown as { buildModel(document: ChemDraftDocument, ringsLive: boolean): unknown; mountedIds: ReadonlySet<string> };
  const build = internals.buildModel.bind(window);
  vi.spyOn(internals, "buildModel").mockImplementation((document, ringsLive) => {
    if (document.pages[0]!.objects.some(object => !internals.mountedIds.has(object.id))) throw new Error("no plan for this object");
    return build(document, ringsLive);
  });
}

/** A text inserted while the pointer rests on an atom: the window asks the page what is under the pointer, and the namer refuses. */
async function withAddedText(run: (window: MountedWindow) => Promise<void>) {
  const window = new MountedWindow();
  try {
    await window.mount(bare(), "tool.select");
    refuseAddedObjects(window);
    const molecule = covered().pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
    await window.hover(molecule.atoms[1]!);
    await act(async () => { commitUserEditForTests(covered(), "Insert text"); });
    expect(window.unnamedAdded).toEqual([expect.stringContaining("text, graphic: no plan for this object")]);
    await run(window);
  } finally {
    await window.unmount();
  }
}

describe("an object a press added that the plan model cannot name", () => {
  it("fails the recording, naming what could not be modelled", async () => {
    await withAddedText(async window => {
      await expect(window.key("Shift")).rejects.toThrow(/text, graphic: no plan for this object/);
      // The failure is reported once; the window is not left holding it.
      expect(window.unnamedAdded).toEqual([]);
    });
  });

  it("is let through only where the object is catalogued as unmodelled, with the reason that goes on the record", () => {
    for (const [type, message] of [
      ["mechanism-arrow", "pointer-grid: object type mechanism-arrow is not modelled by the namer"],
      ["bracket", "pointer-grid: object type bracket is not modelled by the namer"],
      ["graphic", "pointer-grid: graphic art_circle_002 has no path; not modelled"],
      ["graphic", "pointer-grid: path command \"A\" is not modelled (path \"M 7 16 A 25 25 0 0 1 50 16\")"],
      ["graphic", "pointer-grid: object art_p_003 is rotated; not modelled"],
      ["text", "pointer-grid: text text_002 is not one plain line of Arial letters; not modelled"],
      ["electron-mark", "pointer-grid: object charge_002 is rotated; not modelled"]
    ] as const) {
      expect(excusedUnmodelledPicture([type], message), type).toMatch(new RegExp(`not modelled by the plan model: after it was placed, elementFromPoint answered the picture without it`));
    }
    // Two of one catalogued type are one reason.
    expect(excusedUnmodelledPicture(["bracket", "bracket"], "pointer-grid: object type bracket is not modelled by the namer")).not.toContain(";");
  });

  it("is never let through when any added object is not catalogued, or when it is refused for another reason", () => {
    expect(excusedUnmodelledPicture(["text"], "pointer-grid: object type text is not modelled by the namer")).toBeUndefined();
    expect(excusedUnmodelledPicture(["text"], "pointer-grid: object text_002 is rotated; not modelled")).toBeUndefined();
    expect(excusedUnmodelledPicture(["bracket", "text"], "pointer-grid: object type bracket is not modelled by the namer")).toBeUndefined();
    // A mark the namer refuses for a reason other than its rotation is a new gap, not the catalogued one.
    expect(excusedUnmodelledPicture(["electron-mark"], "pointer-grid: mark m paints a <g> whose hit shape is not modelled")).toBeUndefined();
    expect(excusedUnmodelledPicture([], "anything")).toBeUndefined();
  });

  it("a catalogued refusal is no failure, and its reason is taken once for the press", async () => {
    await withAddedText(async window => {
      // The same window, now refusing the way the namer refuses a bracket.
      const internals = window as unknown as { unnamed: Array<{ types: string[]; message: string }>; unnamedAdded: string[] };
      internals.unnamed.splice(0, internals.unnamed.length, { types: ["bracket"], message: "pointer-grid: object type bracket is not modelled by the namer" });
      await window.key("Shift");
      expect(window.takeUnnamedAdded()).toMatch(/the bracket the press adds is not modelled/);
      expect(window.takeUnnamedAdded()).toBeUndefined();
    });
  });
});
