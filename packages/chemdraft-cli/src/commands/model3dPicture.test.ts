import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createEmptyDocument, model3dStyles, readModel3d, serializeDocument,
  type ChemDraftDocument, type DocumentObject, type ElectronMarkObject, type MechanismArrowObject, type MoleculeObject
} from "@chemdraft/chem-core";
import { committedElectronMarkAssignments } from "@chemdraft/document-workflow-core";
import { layoutStoredModel3d, planPageSvgRender, storedModel3dOnPage } from "@chemdraft/layout-engine";
import { storedModel3dMolecule as stored, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import { documentVisualBounds } from "../document";
import { runRenderDocumentCommand } from "./renderDocument";

// Pictures of documents showing stored 3D models: the crop holds the model and not the drawing it hides.
// The fixture's drawing is around (300, 300), its model 130 units above.
const documentOf = (...objects: DocumentObject[]): ChemDraftDocument =>
  ({ ...createEmptyDocument({ now: "2026-12-25T08:00:00.000Z" }), pages: [storedModel3dPage(objects)] });

function modelBounds(molecule: MoleculeObject) {
  const read = readModel3d(molecule);
  if (read.status !== "current") throw new Error(`The model is ${read.status}.`);
  const { x, y, width, height } = layoutStoredModel3d(molecule, read.model)!.bounds;
  return { minX: x, minY: y, maxX: x + width, maxY: y + height };
}

let directory: string;
beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), "model3d-picture-")); });
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

async function render(document: ChemDraftDocument, format: "svg" | "png" | "pdf") {
  const input = join(directory, "input.json"), out = join(directory, `out.${format}`);
  await writeFile(input, serializeDocument(document));
  const errors: string[] = [], lines: string[] = [];
  const exit = await runRenderDocumentCommand(["--document", input, "--out", out, "--format", format],
    { stdout: line => lines.push(line), stderr: line => errors.push(line) });
  expect(exit, [...errors, ...lines].join("\n")).toBe(0);
  return readFile(out);
}

async function viewBox(document: ChemDraftDocument) {
  const svg = (await render(document, "svg")).toString();
  const [x, y, width, height] = /<svg\b[^>]*\sviewBox="([^"]*)"/.exec(svg)![1]!.split(" ").map(Number) as [number, number, number, number];
  return { minX: x, minY: y, maxX: x + width, maxY: y + height };
}

const padding = 24;

describe("render-document crops to what a stored model draws", () => {
  it.each(model3dStyles.flatMap(style => (["3d", "both"] as const).flatMap(show =>
    (["none", "card"] as const).map(background => [style, show, background] as const))))(
    "holds the %s model, shown %s, background %s", async (style, show, background) => {
      const molecule = stored("caffeine", { show, settings: { style, background } });
      const model = modelBounds(molecule);
      // The drawing alone would be cropped well below the model.
      expect(model.maxY).toBeLessThan(Math.min(...molecule.atoms.map(atom => atom.y)));
      const picture = await viewBox(documentOf(molecule));
      expect(picture.minX).toBeLessThanOrEqual(model.minX - padding + 0.01);
      expect(picture.minY).toBeLessThanOrEqual(model.minY - padding + 0.01);
      expect(picture.maxX).toBeGreaterThanOrEqual(model.maxX + padding - 0.01);
      expect(picture.maxY).toBeGreaterThanOrEqual(model.maxY + padding - 0.01);
      const lowestAtom = Math.max(...molecule.atoms.map(atom => atom.y));
      if (show === "both") expect(picture.maxY).toBeGreaterThan(lowestAtom);
      else {
        // Nothing of the hidden drawing is counted.
        expect(picture.minX).toBeCloseTo(model.minX - padding, 1);
        expect(picture.maxX).toBeCloseTo(model.maxX + padding, 1);
        expect(picture.maxY).toBeCloseTo(model.maxY + padding, 1);
      }
    }, 60_000);

  it("holds a model that lies past the page, in SVG and PDF", async () => {
    const molecule = stored("caffeine", { view: { offset: { x: 0, y: -600 } } });
    const document = documentOf(molecule);
    expect(modelBounds(molecule).maxY).toBeLessThan(0);
    const picture = await viewBox(document);
    const { minX, maxX, minY, maxY } = modelBounds(molecule);
    expect(picture.maxX - picture.minX).toBeCloseTo(maxX - minX + 2 * padding, 1);
    expect(picture.maxY - picture.minY).toBeCloseTo(maxY - minY + 2 * padding, 1);
    const height = async (value: ChemDraftDocument) =>
      Number(/\/MediaBox \[\s*0 0 [\d.]+ ([\d.]+)/.exec((await render(value, "pdf")).toString("latin1"))![1]);
    const unmoved = await height(documentOf(stored("caffeine", { show: "2d" })));
    // 600 units up from a drawing at 300: the page grows by the part above its top edge, at 0.75 pt a unit.
    expect(await height(document)).toBeGreaterThan(unmoved + 0.75 * -modelBounds(molecule).minY);
  }, 60_000);

  it.each(["svg", "png", "pdf"] as const)("says in %s when a model could not be drawn, as it says other export warnings", async format => {
    const molecule = stored("caffeine");
    const outdated = { ...molecule, atoms: molecule.atoms.map(atom => atom.id === "a3" ? { ...atom, element: "S" } : atom) };
    const unreadable = { ...stored("alanine", { id: "bad", x: 480 }), compatibility: { warnings: [], unknown: { "chemdraft.model3d.v1": 1 } } };
    const input = join(directory, `warned-${format}.json`), out = join(directory, `warned.${format}`);
    await writeFile(input, serializeDocument(documentOf(outdated, unreadable)));
    const lines: string[] = [];
    expect(await runRenderDocumentCommand(["--document", input, "--out", out, "--format", format],
      { stdout: line => lines.push(line), stderr: () => undefined })).toBe(0);
    const result = JSON.parse(lines.at(-1)!);
    const expected = [
      expect.objectContaining({ code: "model3d-outdated", severity: "warning", objectId: "caffeine",
        message: expect.stringContaining("The stored 3D model is out of date and is not drawn.") }),
      expect.objectContaining({ code: "model3d-unreadable", severity: "warning", objectId: "bad",
        message: expect.stringContaining("The stored 3D model is not drawn.") })
    ];
    expect(result.exportWarnings).toEqual(expected);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings).toEqual(expect.arrayContaining([expect.stringContaining("The stored 3D model is out of date and is not drawn."),
      expect.stringContaining("The stored 3D model is not drawn.")]));
    // Each also goes with its molecule, once.
    expect(result.molecules.find((entry: { objectId: string }) => entry.objectId === "caffeine").exportWarnings)
      .toEqual([expected[0]]);
    expect(result.molecules.find((entry: { objectId: string }) => entry.objectId === "bad").exportWarnings)
      .toEqual([expected[1]]);
  }, 60_000);

  it("measures no hidden mark, and an arrow where it is drawn", () => {
    const molecule = stored("caffeine");
    const atom = molecule.atoms.find(a => a.id === "a3")!;
    const mark: ElectronMarkObject = { id: "pair", type: "electron-mark", markKind: "lone-pair", x: atom.x + 9, y: atom.y - 6,
      width: 12, height: 12, rotation: 0, style: {}, anchor: { kind: "atom", objectId: "caffeine", atomId: "a3" } };
    const other = stored("alanine", { id: "other", x: 480, show: "2d" });
    const arrow: MechanismArrowObject = { id: "arrow", type: "mechanism-arrow", arrowKind: "full-headed", rotation: 0, style: {},
      // The frame it was stored with, around the drawing's atom.
      x: atom.x - 12, y: atom.y - 12, width: 500 - atom.x, height: 40, controlPoints: [], warnings: [],
      source: { kind: "atom", objectId: "caffeine", atomId: "a3" }, target: { kind: "atom", objectId: "other", atomId: "a1" } };
    // From the mark, with a stored frame far off that must not be measured either.
    const fromPair: MechanismArrowObject = { ...arrow, x: 2000, y: 2000, source: { kind: "object", objectId: "pair" } };
    for (const frames of [false, true]) {
      expect(documentVisualBounds(documentOf(molecule, mark), frames)).toEqual(documentVisualBounds(documentOf(molecule), frames));
    }
    for (const objects of [[molecule, other, arrow], [molecule, other, mark, fromPair]]) {
      const bounds = documentVisualBounds(documentOf(...objects), true);
      expect(bounds.maxX).toBeLessThan(1000);
      const path = planPageSvgRender(storedModel3dPage(objects)).fragments.filter(f => f.attrs["data-object-id"] === "arrow")
        .flatMap(f => [f, ...f.children]).flatMap(child => child.kind === "element" && child.tag === "path" ? [String(child.attrs.d)] : [])[0]!;
      const numbers = path.match(/-?[\d.]+(e-?\d+)?/g)!.map(Number);
      for (let i = 0; i < numbers.length; i += 2) {
        expect(numbers[i]!).toBeGreaterThanOrEqual(bounds.minX);
        expect(numbers[i]!).toBeLessThanOrEqual(bounds.maxX);
        expect(numbers[i + 1]!).toBeGreaterThanOrEqual(bounds.minY);
        expect(numbers[i + 1]!).toBeLessThanOrEqual(bounds.maxY);
      }
    }
  });

  it("leaves out the same marks the commit counts to a hidden atom", () => {
    const molecules = [stored("caffeine"), stored("alanine", { id: "other", x: 345, show: "2d" })];
    const anchors: ElectronMarkObject["anchor"][] = [{ kind: "point", point: { x: 0, y: 0 } },
      { kind: "atom", objectId: "other", atomId: "a1" }, { kind: "atom", objectId: "caffeine", atomId: "a1" }];
    // Marks all over both drawings: on their atoms, between them and out of reach.
    const marks: ElectronMarkObject[] = [];
    for (let x = 250; x <= 400; x += 7) for (let y = 250; y <= 350; y += 7) {
      for (const [i, anchor] of anchors.entries()) {
        marks.push({ id: `m${x}-${y}-${i}`, type: "electron-mark", markKind: "charge", charge: 1, x, y, width: 12, height: 12,
          rotation: 0, style: {}, anchor });
      }
    }
    const page = storedModel3dPage([...molecules, ...marks]);
    const owners = committedElectronMarkAssignments(page).anchorByMarkId;
    // A mark the commit gives no atom goes where its link does.
    const expected = marks.filter(({ id, anchor }) =>
      (owners.get(id)?.objectId ?? (anchor.kind === "atom" ? anchor.objectId : undefined)) === "caffeine").map(mark => mark.id);
    // Was: some linked to the hidden molecule belonged to the shown one by distance. 1.2.7 owns nothing by distance,
    // so none does: each goes where its link does.
    expect(marks.filter(({ id, anchor }) => anchor.kind === "atom" && anchor.objectId === "caffeine" &&
      owners.get(id)?.objectId === "other")).toEqual([]);
    expect(expected.length).toBeGreaterThan(50);
    expect(expected.length).toBeLessThan(marks.length - 50);
    expect([...storedModel3dOnPage(page)!.hiddenMarkIds]).toEqual(expected);
  });
});
