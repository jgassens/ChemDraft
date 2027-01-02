import { Resvg } from "@resvg/resvg-js";
import { expect, it, vi } from "vitest";
import { createEmptyDocument, withoutModel3d, type ChemDraftDocument, type DocumentObject } from "@chemdraft/chem-core";
import { planPageSvgRender, type PageSvgElementFragment, type PageSvgFragment } from "@chemdraft/layout-engine";
import { storedModel3dMolecule as stored, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import { exportDocumentToSvg } from "./svg";

vi.setConfig({ testTimeout: 60_000 });

const documentOf = (...objects: DocumentObject[]): ChemDraftDocument =>
  ({ ...createEmptyDocument({ now: "2026-12-25T08:00:00.000Z" }), pages: [storedModel3dPage(objects)] });
const elements = (fragments: readonly PageSvgFragment[]): PageSvgElementFragment[] =>
  fragments.flatMap(f => f.kind === "element" ? [f, ...elements(f.children)] : []);
const unescaped = (value: string) => value.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

it.each((["ball-stick", "stick", "wireframe", "space-filling"] as const).flatMap(style =>
  (["ibuprofen", "caffeine", "sodiumAcetate"] as const).map(name => [style, name] as const)))(
  "writes every shape and attribute of the planned %s model of %s", (style, name) => {
    const document = documentOf(stored(name, { settings: { style, background: "card" } }));
    const planned = elements(planPageSvgRender(document.pages[0]!).fragments);
    const { contents, warnings } = exportDocumentToSvg(document);
    expect(warnings).toEqual([]);
    // Without the root and the page's own rect.
    const written = [...contents.matchAll(/<([a-zA-Z]+)((?: [\w:-]+="[^"]*")*) ?\/?>/g)].slice(2);
    expect(written.map(([, tag]) => tag)).toEqual(planned.map(f => f.tag));
    planned.forEach(({ attrs }, index) => {
      const actual = Object.fromEntries([...written[index]![2]!.matchAll(/ ([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [key, unescaped(value!)]));
      expect(actual).toEqual(Object.fromEntries(Object.entries(attrs).filter(([, value]) => value !== undefined)
        .map(([key, value]) => [key, typeof value === "number" ? String(Number(value.toFixed(3))) : String(value)])));
    });
    const ids = new Set([...contents.matchAll(/ id="([^"]*)"/g)].map(match => match[1]));
    for (const [, id] of contents.matchAll(/url\(#([^)]*)\)/g)) expect(ids.has(id)).toBe(true);
  });

/** The rendered color at the middle of the first drawn atom of the model. */
function pixels(svg: string) {
  const { pixels, width } = new Resvg(svg, { font: { loadSystemFonts: false } }).render();
  return (x: number, y: number) => [...pixels.subarray((Math.round(y) * width + Math.round(x)) * 4, (Math.round(y) * width + Math.round(x)) * 4 + 4)];
}

it("paints the model with its gradients", () => {
  const document = documentOf(stored("caffeine", { settings: { atomLabels: "none", depthFade: 0 } }));
  const oxygen = elements(planPageSvgRender(document.pages[0]!).fragments).find(f => f.key === "model3d-caffeine-atom-3")!.attrs;
  // One pixel per page unit.
  const { width: outputWidth, height: outputHeight } = document.pages[0]!;
  const { contents } = exportDocumentToSvg(document, { outputWidth, outputHeight });
  const [r, g, b, a] = pixels(contents)(Number(oxygen.cx), Number(oxygen.cy));
  expect(a).toBe(255);
  expect(r! - Math.max(g!, b!)).toBeGreaterThan(80);
});

it("carries the plan's warnings into its own", () => {
  const molecule = stored("caffeine");
  const outdated = { ...molecule, atoms: molecule.atoms.map(atom => atom.id === "a3" ? { ...atom, element: "S" } : atom) };
  const unreadable = { ...molecule, id: "bad", compatibility: { warnings: [], unknown: { "chemdraft.model3d.v1": 1 } } };
  const { contents, warnings } = exportDocumentToSvg(documentOf(outdated, unreadable), { includeWarnings: true });
  expect(warnings).toMatchObject([{ code: "model3d-outdated", severity: "warning", objectId: "caffeine" },
    { code: "model3d-unreadable", severity: "warning", objectId: "bad" }]);
  expect(contents).toContain("model3d-outdated");
  expect(contents).not.toContain("data-model3d-style");
});

it("fades the model toward the page background", () => {
  const document = documentOf(stored("caffeine", { settings: { depthFade: 1 } }));
  const model = (background?: string) => exportDocumentToSvg(document, { background }).contents.replace(/^.*\n.*<rect width[^\n]*\n/, "")
    .replace(/^<svg[^\n]*\n/, "");
  const planned = (color: string, dark: boolean) => JSON.stringify(elements(planPageSvgRender(document.pages[0]!, { paper: { color, dark } }).fragments)
    .flatMap(f => f.tag === "stop" ? [f.attrs["stop-color"]] : []));
  const written = (svg: string) => JSON.stringify([...svg.matchAll(/stop-color="([^"]*)"/g)].map(match => match[1]));
  const white = model();
  for (const background of ["#ffffff", "#FFF", "white", "transparent", "#0000", "rgba(0, 0, 0, 0)"]) expect(model(background), background).toBe(white);
  for (const background of ["#202428", "#202428ff", "rgb(32, 36, 40)"]) expect(written(model(background)), background).toBe(planned("#202428", true));
  expect(written(model("#fec"))).toBe(planned("#ffeecc", false));
  expect(written(model("#00000080"))).toBe(planned("#7f7f7f", true));
});

it("writes a page without a model as before, whatever the background", () => {
  const document = documentOf(withoutModel3d(stored("caffeine")));
  const [light, dark] = ["#ffffff", "#202428"].map(background => exportDocumentToSvg(document, { background }).contents);
  expect(dark!.replace('fill="#202428"', 'fill="#ffffff"')).toBe(light);
  expect(light).not.toContain("model3d");
});
