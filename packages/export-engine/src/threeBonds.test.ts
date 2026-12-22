// @vitest-environment jsdom
// Each of the three bonds in Export SVG and in PDF: a dashed single bond as a dashed (dative) bond, a hydrogen bond
// in its own short dashes, and a dative arrow as a solid line with a filled head. Unknown order keeps its round dots.

import { applyPatch, createEmptyDocument, type ChemDraftDocument, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it, vi } from "vitest";
import { exportDocumentToPdf } from "./pdf";
import { exportDocumentToSvg } from "./svg";

const timestamp = "2026-12-22T00:00:00.000Z";

/** A level bond `ab` from (100, 200) to (180, 200), between two carbons on slanted single bonds. */
function document(order: MoleculeBond["order"], display?: MoleculeBond["display"]): ChemDraftDocument {
  const carbon = (id: string, x: number, y: number) => ({ id, element: "C", x, y, formalCharge: 0 });
  const object: MoleculeObject = {
    id: "m", type: "molecule", x: 0, y: 0, width: 400, height: 400, rotation: 0,
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], style: {},
    atoms: [carbon("a", 100, 200), carbon("b", 180, 200), carbon("p", 60, 240), carbon("q", 220, 240)],
    bonds: [
      { id: "ab", fromAtomId: "a", toAtomId: "b", order, ...(display ? { display } : {}) },
      { id: "pa", fromAtomId: "p", toAtomId: "a", order: "single" },
      { id: "bq", fromAtomId: "b", toAtomId: "q", order: "single" }
    ]
  };
  return applyPatch(createEmptyDocument({ now: timestamp }), { op: "addObject", pageId: "page_001", object }, { now: timestamp });
}

const looks = {
  solid: document("single"),
  dashed: document("single", { bondStyle: "dashed" }),
  dashedSingle: document("single", { bondStyle: "dashed-single" }),
  hydrogen: document("hydrogen"),
  unknown: document("unknown"),
  arrow: document("single", { bondStyle: "dashed", dativeArrow: true })
};

const attribute = (attributes: string, name: string) => attributes.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1];

function svgBond(doc: ChemDraftDocument) {
  const svg = exportDocumentToSvg(doc).contents;
  const lines = [...svg.matchAll(/<line\b([^>]*\bdata-bond-id="ab"[^>]*)\/?>/g)]
    .map(([, attributes]) => attributes!)
    .filter(attributes => attribute(attributes, "data-bond-segment") !== undefined)
    .map(attributes => ({
      x2: Number(attribute(attributes, "x2")),
      cap: attribute(attributes, "stroke-linecap"),
      dasharray: attribute(attributes, "stroke-dasharray")
    }));
  const heads = [...svg.matchAll(/<polygon\b([^>]*\bdata-bond-id="ab"[^>]*)\/?>/g)].map(([, attributes]) => ({
    points: attribute(attributes!, "points")!.split(" ").map(pair => pair.split(",").map(Number)),
    fill: attribute(attributes!, "fill")
  }));
  return { lines, heads };
}

/** Stroked lines in an uncompressed jsPDF page, with their dash array when one is set. */
function pdfLines(pdf: string) {
  const blocks = [...pdf.matchAll(/q\n[\d.]+ w\n[\d.]+ G\n(?:\[([^\]]*)\] ([\d.]+) d\n)?([\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+) cm\n([\d.-]+) ([\d.-]+) m\n([\d.-]+) ([\d.-]+) l\nS\n/g)];
  return blocks.map(([, dashes, , , x1, y1, x2, y2]) => ({
    dashes: dashes?.trim(), x1: Number(x1), y1: Number(y1), x2: Number(x2), y2: Number(y2)
  }));
}

async function pdf(doc: ChemDraftDocument) {
  const canvasContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  // jsdom has no SVG text metrics; an unknown-order bond carries a "?" indicator.
  const bbox = Object.getOwnPropertyDescriptor(SVGElement.prototype, "getBBox");
  Object.defineProperty(SVGElement.prototype, "getBBox", { configurable: true,
    value: () => ({ x: 0, y: 0, width: 10, height: 10 }) });
  try {
    const result = await exportDocumentToPdf(doc, { domParser: new DOMParser(), compress: false });
    const text = Buffer.from(result.bytes).toString("latin1");
    return {
      // Only `ab`'s lines are level.
      level: pdfLines(text).filter(line => Math.abs(line.y1 - line.y2) < 1e-6),
      filledTriangles: [...text.matchAll(/([-\d.]+) ([-\d.]+) m\n([-\d.]+) ([-\d.]+) l\n([-\d.]+) ([-\d.]+) l\nh\nf\n/g)]
        .map(match => match.slice(1, 7).map(Number))
    };
  } finally {
    canvasContext.mockRestore();
    if (bbox) Object.defineProperty(SVGElement.prototype, "getBBox", bbox);
    else Reflect.deleteProperty(SVGElement.prototype, "getBBox");
  }
}

describe("the three bonds in exports", () => {
  it("SVG: a dashed single bond is today's dashed bond; hydrogen, unknown and solid each differ", () => {
    const dashed = svgBond(looks.dashed).lines;
    expect(dashed).toHaveLength(1);
    expect(svgBond(looks.dashedSingle).lines).toEqual(dashed);
    const patterns = (["solid", "dashed", "hydrogen", "unknown"] as const).map(look => svgBond(looks[look]).lines[0]!);
    expect(new Set(patterns.map(line => `${line.cap}|${line.dasharray}`)).size).toBe(4);
    const hydrogen = svgBond(looks.hydrogen).lines[0]!;
    expect(hydrogen.cap).toBe("butt");
    const [dash, gap] = hydrogen.dasharray!.split(" ").map(Number);
    const [dashedDash, dashedGap] = dashed[0]!.dasharray!.split(" ").map(Number);
    expect(dash! + gap!).toBeLessThan((dashedDash! + dashedGap!) * 0.6);
  });

  it("SVG: a dative arrow is one solid line and a filled head whose tip is at the acceptor", () => {
    const { lines, heads } = svgBond(looks.arrow);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.dasharray).toBeUndefined();
    expect(heads).toHaveLength(1);
    expect(heads[0]!.points[0]).toEqual([180, 200]);
    expect(lines[0]!.x2).toBeLessThan(180);
    expect(lines[0]!.x2).toBeGreaterThan(Math.min(heads[0]!.points[1]![0]!, heads[0]!.points[2]![0]!));
    expect(svgBond(looks.dashed).heads).toEqual([]);
  });

  it("PDF: each look keeps its own line; the arrow's head is a filled triangle", async () => {
    const [solid, dashed, dashedSingle, hydrogen, arrow] = await Promise.all(
      [looks.solid, looks.dashed, looks.dashedSingle, looks.hydrogen, looks.arrow].map(pdf));
    expect(solid!.level).toHaveLength(1);
    expect(solid!.level[0]!.dashes).toBeUndefined();
    expect(dashed!.level[0]!.dashes).toBeDefined();
    expect(dashedSingle!.level).toEqual(dashed!.level);
    expect(hydrogen!.level[0]!.dashes).toBeDefined();
    expect(hydrogen!.level[0]!.dashes).not.toBe(dashed!.level[0]!.dashes);
    expect(arrow!.level).toHaveLength(1);
    expect(arrow!.level[0]!.dashes).toBeUndefined();
    expect(arrow!.level[0]!.x2).toBeLessThan(180);
    expect(arrow!.filledTriangles.filter(points => points[0] === 180 && points[1] === 200)).toHaveLength(1);
    expect(dashed!.filledTriangles.filter(points => points[0] === 180 && points[1] === 200)).toHaveLength(0);
  });
});
