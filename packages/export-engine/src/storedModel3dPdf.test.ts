// @vitest-environment jsdom
// The PDF is made from the SVG by svg2pdf. A stored 3D model uses what that converter draws otherwise than SVG
// (pdf.ts `prepareStoredModelsForPdf`); these tests read the PDF's own drawing operators and prove every shape, gradient,
// outline, dash and text halo of the model is in it, for every style and look, with and without the card.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildModel3dRecord, createEmptyDocument, model3dStyles, readModel3d, withModel3d, withoutModel3d,
  type BuildModel3dInput, type ChemDraftDocument, type DocumentObject, type MoleculeObject
} from "@chemdraft/chem-core";
import { storedModel3dMolecule as stored, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import { exportDocumentToPdf } from "@chemdraft/export-engine/pdf";
import { exportDocumentToSvg } from "./svg";

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Object.defineProperty(SVGElement.prototype, "getBBox", { configurable: true, value: () => ({ x: 0, y: 0, width: 80, height: 16 }) });
});
afterEach(() => vi.restoreAllMocks());
vi.setConfig({ testTimeout: 60_000 });

const documentOf = (...objects: DocumentObject[]): ChemDraftDocument =>
  ({ ...createEmptyDocument({ now: "2026-12-25T08:00:00.000Z" }), pages: [storedModel3dPage(objects)] });

/** Caffeine's model with a hydrogen bond, which every style draws as dashes, and every atom labeled. */
function caffeine(settings: BuildModel3dInput["settings"], style: MoleculeObject["style"] = {}): MoleculeObject {
  const molecule = { ...stored("caffeine", { view: { offset: { x: 0, y: 0 } }, settings: { atomLabels: "all", ...settings } }), style };
  const read = readModel3d(molecule);
  if (read.status !== "current") throw new Error(read.status);
  const { atoms, bonds, coords3d, view, show, settings: kept, updatedAt } = read.model;
  return withModel3d(molecule, buildModel3dRecord({ molecule: withoutModel3d(molecule), atoms: structuredClone(atoms) as never,
    bonds: [...bonds, [0, 13, "hydrogen"]] as never, coords3d, show, settings: { ...kept }, updatedAt,
    view: { rotation: { ...view.rotation }, unitsPerAngstrom: view.unitsPerAngstrom, offset: { ...view.offset } } }));
}

/** The operators of the page's content stream, one per line as jsPDF writes them. */
function contentLines(bytes: Uint8Array): string[] {
  const pdf = Buffer.from(bytes).toString("latin1");
  const objects = new Map([...pdf.matchAll(/(\d+) 0 obj\n([\s\S]*?)\nendobj/g)].map(match => [match[1]!, match[2]!]));
  return [...objects.values()].filter(object => /\/Type \/Page\b/.test(object)).flatMap(page => {
    const content = objects.get(/\/Contents (\d+) 0 R/.exec(page)![1]!)!;
    return content.slice(content.indexOf("stream\n") + 7, content.lastIndexOf("\nendstream")).split("\n");
  });
}

const painting = new Set(["f", "f*", "S", "s", "B", "B*", "b", "b*", "W n", "W* n"]);

/** What the SVG asks for: shapes, the PDF's extra paintings for split and seam-covered ones, fewer for merged rims. */
function planned(svg: string) {
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  const shapes = Array.from(root.querySelectorAll("circle, ellipse, line, path, polygon, polyline, rect"));
  const url = (value: string | null) => value?.startsWith("url(") ?? false;
  const split = shapes.filter(shape => url(shape.getAttribute("fill")) && !url(shape.getAttribute("stroke"))
    && (shape.getAttribute("stroke") ?? "none") !== "none").length;
  const seams = shapes.filter(shape => shape.localName !== "line" && url(shape.getAttribute("stroke"))
    && shape.getAttribute("fill") === shape.getAttribute("stroke")).length;
  const rims = Array.from(root.querySelectorAll("[data-model3d-style] g[opacity]"));
  const merged = rims.reduce((sum, rim) => sum + rim.children.length - new Set(Array.from(rim.children, piece => piece.getAttribute("opacity"))).size, 0);
  const gradientPainted = shapes.filter(shape => url(shape.getAttribute("fill")) || (shape.localName === "line" && url(shape.getAttribute("stroke")))).length;
  const texts = Array.from(root.querySelectorAll("text"));
  return {
    paintings: shapes.length + split + 4 * seams - merged,
    shadings: gradientPainted + 4 * seams,
    gradients: root.querySelectorAll("linearGradient, radialGradient").length,
    halos: texts.filter(text => text.hasAttribute("stroke")).map(text => text.getAttribute("stroke-width")!),
    inks: texts.filter(text => !text.hasAttribute("stroke")).length
  };
}

describe("the PDF holds a stored 3D model", () => {
  it.each(model3dStyles.flatMap(style => (["flat", "glossy"] as const).flatMap(look =>
    (["none", "card"] as const).map(background => [style, look, background] as const))))(
    "%s, %s, background %s", async (style, look, background) => {
      const document = documentOf(caffeine({ style, look, background }));
      const svg = exportDocumentToSvg(document).contents;
      const expected = planned(svg);
      expect(expected.gradients > 0 || (style === "wireframe" && look === "flat")).toBe(true);
      const { bytes, warnings } = await exportDocumentToPdf(document, { compress: false });
      expect(warnings).toEqual([]);
      const lines = contentLines(bytes);
      // Every shape is painted: none is dropped as a gradient stroke svg2pdf cannot draw.
      expect(lines.filter(line => painting.has(line)).length).toBe(expected.paintings);
      // Every gradient fill (and glossy wire) is a shading.
      expect(lines.filter(line => / sh$/.test(line)).length).toBe(expected.shadings);
      // No outline is painted below its gradient fill, which would hide its inner half.
      expect(lines.filter(line => line === "W S" || line === "W* S")).toEqual([]);
      // Each label is a halo, stroked at the SVG's width, below its letter.
      expect(lines.filter(line => line === "2 Tr").length).toBe(expected.halos.length);
      expect(lines.filter(line => line === "0 Tr").length).toBe(expected.inks);
      expect(expected.halos.length).toBe(expected.inks);
      const widths = lines.flatMap(line => /^([\d.]+) w$/.exec(line) ? [Number(line.slice(0, -2))] : []);
      for (const width of new Set(expected.halos)) expect(widths.some(value => Math.abs(value - Number(width)) < 1e-9), width).toBe(true);
      const pdf = Buffer.from(bytes).toString("latin1");
      // The outline's opacity, and the card's color.
      expect(pdf.includes("/CA 0.85")).toBe(look === "flat" && style !== "wireframe");
      expect(lines.includes("0.96 0.96 0.97 rg")).toBe(background === "card");
    });

  it("holds the charge halo, see-through, under the ball, and none with the switch off", async () => {
    const pdfOf = async (chargeHalo: "on" | "off") => {
      const { bytes, warnings } = await exportDocumentToPdf(documentOf(stored("sodiumAcetate", { settings: { style: "ball-stick", look: "flat", chargeHalo } })),
        { compress: false });
      expect(warnings).toEqual([]);
      return { pdf: Buffer.from(bytes).toString("latin1"), lines: contentLines(bytes) };
    };
    const on = await pdfOf("on"), off = await pdfOf("off");
    // The halo's 0.28, as the rim group's 0.85 is read: in a graphics state of its own, which the six circles use
    // (three for the sodium ion, three for the oxygen), each filled in the model's first paintings, before any ball.
    expect(on.pdf).toMatch(/\/ca 0\.28\b/);
    expect(off.pdf).not.toMatch(/\/ca 0\.28\b/);
    const objects = new Map([...on.pdf.matchAll(/(\d+) 0 obj\n([\s\S]*?)\nendobj/g)].map(match => [match[1]!, match[2]!]));
    const halo = [...on.pdf.matchAll(/\/(GS\d+) (\d+) 0 R/g)].filter(([, , id]) => /\/ca 0\.28\b/.test(objects.get(id!) ?? "")).map(([, name]) => name!);
    expect(new Set(halo).size).toBe(1);
    const uses = on.lines.flatMap((line, index) => line === `/${halo[0]} gs` ? [index] : []);
    expect(uses).toHaveLength(6);
    for (const use of uses) expect(on.lines.slice(use, use + 12).includes("f")).toBe(true);
    expect(Math.max(...uses)).toBeLessThan(on.lines.findIndex(line => / sh$/.test(line)));
    // Switching it off takes exactly the six circles.
    const painted = (lines: string[]) => lines.filter(line => painting.has(line)).length;
    expect(painted(on.lines) - painted(off.lines)).toBe(6);
  });

  it("multiplies the molecule's opacity into every part of its model", async () => {
    const { bytes } = await exportDocumentToPdf(documentOf(caffeine({ style: "stick", look: "flat" }, { opacity: 0.5 })), { compress: false });
    const pdf = Buffer.from(bytes).toString("latin1");
    // The rim group's 0.85, under the molecule's 0.5, not in place of it.
    expect(pdf).toMatch(/\/CA 0\.42/);
    expect(pdf).not.toMatch(/\/CA 0\.85\b/);
  });

  it("keeps alternating outline opacity in paint order and never merges a filled group", async () => {
    const circle = (cx: number, opacity?: number) => `<circle cx="${cx}" cy="30" r="10"${opacity === undefined ? "" : ` opacity="${opacity}"`}/>`;
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">'
      + '<g data-model3d-style="ball-stick">'
      + `<g opacity="0.5" fill="none" stroke="#000000">${circle(10, 0.2)}${circle(30)}${circle(50, 0.2)}${circle(70)}</g>`
      + `<g opacity="0.5" fill="#ffffff">${circle(20)}${circle(40)}</g></g></svg>`;
    const { exportSvgToPdf } = await import("@chemdraft/export-engine/pdf");
    const lines = contentLines((await exportSvgToPdf(svg, { outputWidth: 96, outputHeight: 96, compress: false })).bytes);
    expect(lines.filter(line => line === "S")).toHaveLength(4);
    expect(lines.filter(line => line === "f")).toHaveLength(2);
    const alpha = lines.filter(line => /^\/GS\d+ gs$/.test(line)).slice(0, 4);
    expect(alpha).toHaveLength(4);
    expect(alpha[0]).toBe(alpha[2]);
    expect(alpha[1]).toBe(alpha[3]);
    expect(alpha[0]).not.toBe(alpha[1]);
  });

  it("leaves a page without a model as svg2pdf draws it", async () => {
    // Nothing is rewritten outside a model, even shapes the rewrite would change inside one.
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><defs><linearGradient id="g">'
      + '<stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient></defs>'
      + '<circle cx="30" cy="30" r="20" fill="url(#g)" stroke="#000000" stroke-width="2"/>'
      + '<line x1="0" y1="90" x2="90" y2="90" stroke="url(#g)" stroke-width="4"/></svg>';
    const { exportSvgToPdf } = await import("@chemdraft/export-engine/pdf");
    const lines = contentLines((await exportSvgToPdf(svg, { outputWidth: 96, outputHeight: 96, compress: false })).bytes);
    expect(lines).toContain("W S");
    expect(lines.filter(line => / sh$/.test(line))).toHaveLength(1);
  });
});
