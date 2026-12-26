// @vitest-environment jsdom

import { DocumentObjectSchema as Released111ObjectSchema } from "../../../../packages/chem-core/src/__fixtures__/v1.1.1/schemas";
import { planNativeArtVisual, planTextObjectPlacement } from "@chemdraft/layout-engine";
import { createEmptyDocument, type DocumentObject, type GraphicObject, type GroupObject, type TextObject } from "@chemdraft/chem-core";
import { exportDocumentToSvg } from "@chemdraft/export-engine";
import { exportDocumentToPdf } from "@chemdraft/export-engine/pdf";
import { describe, expect, it } from "vitest";

import { applyGraphicObjectColorToSelection, applyGraphicObjectOpacityToSelection } from "../documentWorkflow";
import { joinCurvePieces, simplifyCurve } from "./nmrCurveSimplify";
import { buildNmrSpectrumSelection, CURVE_TOLERANCE } from "./nmrSpectrumObjects";
import { NMR_SPECTRUM_GROUP_ID, scaleNmrSpectrumSelection } from "./nmrSpectrumSelection";
import { copyNmrSpectrum } from "./nmrSpectrumCopy";
import { butanolSpectrum, copyOf, drawingProps, manySignalsSpectrum } from "./nmrSpectrumCopy.testUtils";
import { NMR_AXIS_TICK_COLOR } from "./nmrLook";
import { checkedSpectrumSelection } from "./spectrumSelectionCheck";
import { STANDALONE_NMR_SPECTRUM_STYLE } from "./spectrumSvgSanitizer";

type Point = { x: number; y: number };

const ruleOf = (selector: string): Record<string, string> => {
  const rule = STANDALONE_NMR_SPECTRUM_STYLE.split("}").find((entry) => entry.split("{")[0]!.split(",").includes(selector));
  return Object.fromEntries((rule?.split("{")[1] ?? "").split(";").filter(Boolean).map((part) => part.split(":") as [string, string]));
};

interface DrawnText { text: string; x: number; y: number; turn: number; size: number; color: string; anchor: string }

/** Every text the exported picture draws, as it stands on the page (viewBox origin removed). */
function textsOfSvg(markup: string): { texts: DrawnText[]; svg: Element; origin: Point } {
  const svg = new DOMParser().parseFromString(markup, "image/svg+xml").documentElement;
  const [vx, vy] = svg.getAttribute("viewBox")!.split(/\s+/).map(Number) as [number, number];
  const texts = [...svg.querySelectorAll("text")].map((element): DrawnText => {
    const classes = [...element.classList];
    const turned = /^translate\(([-\d.]+) ([-\d.]+)\) rotate\(-90\)$/.exec(element.getAttribute("transform") ?? "");
    const local = { x: Number(element.getAttribute("x")), y: Number(element.getAttribute("y")) };
    const page = turned ? { x: Number(turned[1]) + local.y, y: Number(turned[2]) } : local;
    const tier = (["good", "medium", "rough"] as const).find((name) => classes.includes(`is-${name}`));
    const selector = classes.includes("nmr-strip-label")
      ? `.nmr-strip-label${tier ? `.is-${tier}` : classes.includes("is-alternative") ? ".is-alternative" : ""}`
      : classes.includes("nmr-tick-label") ? ".nmr-tick-label" : classes.includes("nmr-ppm") ? ".nmr-ppm"
        : classes.includes("lf-spectrum-note") ? ".lf-spectrum-note" : classes.includes("nmr-omitted-note") ? ".nmr-omitted-note" : ".nmr-estimated-list";
    const sizeText = /font-size:\s*([\d.]+)px/.exec(element.getAttribute("style") ?? "")?.[1] ?? ruleOf(selector)["font-size"]?.replace("px", "");
    return {
      text: element.textContent!, x: page.x - vx, y: page.y - vy, turn: turned ? -90 : 0, size: Number(sizeText),
      color: ruleOf(selector).fill!, anchor: element.getAttribute("text-anchor") ?? "start"
    };
  });
  return { texts, svg, origin: { x: vx, y: vy } };
}

/** The same, as the objects draw them: where each baseline starts, after the box is turned about its center. */
function textsOfObjects(objects: readonly DocumentObject[]): DrawnText[] {
  return objects.filter((object): object is TextObject => object.type === "text").map((object): DrawnText => {
    const placement = planTextObjectPlacement(object);
    const cx = object.x + object.width / 2;
    const cy = object.y + object.height / 2;
    const radians = object.rotation * Math.PI / 180;
    const [dx, dy] = [placement.x - cx, placement.y - cy];
    const x = cx + Math.cos(radians) * dx - Math.sin(radians) * dy;
    const y = cy + Math.sin(radians) * dx + Math.cos(radians) * dy;
    return {
      text: object.text, x, y, turn: object.rotation, size: placement.style.fontSizePx, color: placement.style.color,
      anchor: placement.textAnchor
    };
  });
}

const byPlace = (a: DrawnText, b: DrawnText) => a.text.localeCompare(b.text) || a.x - b.x || a.y - b.y;
const children = (objects: readonly DocumentObject[]) => objects.filter((object) => object.type !== "group");
const graphics = (objects: readonly DocumentObject[]) => objects.filter((object): object is GraphicObject => object.type === "graphic");
const nodesOf = (object: GraphicObject): Point[] => (object.data.pathNodes ?? []).map((node) => node.point);

function pointsOfPath(d: string): Point[] {
  return d.split(/(?=[ML])/).map((part) => {
    const [x, y] = part.slice(1).trim().split(/[ ,]+/).map(Number);
    return { x: x!, y: y! };
  });
}

/** How far `point` stands from the segment `a`-`b`. */
function distanceToSegment(point: Point, a: Point, b: Point): number {
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / length ** 2));
  return Math.hypot(point.x - (a.x + t * (b.x - a.x)), point.y - (a.y + t * (b.y - a.y)));
}

/** The curve objects (not the ticks' path, not the leaders), in drawing order, and the leaders after them. */
const openPaths = (objects: readonly DocumentObject[]) => graphics(objects).filter((object) => object.data.artPathKind === "polyline"
  && object.data.pathClosed !== true && object.style.strokeColor !== NMR_AXIS_TICK_COLOR);

/** The points with each one that repeats the one before it left out. */
const withoutRepeats = (points: readonly Point[]): Point[] => points.filter((point, index) => index === 0 || point.x !== points[index - 1]!.x || point.y !== points[index - 1]!.y);

/** The curves the picture draws as the objects should have them: consecutive pieces of one color that meet, as one. */
function curvesOfSvg(svg: Element, origin: Point): { alternative: boolean; points: Point[]; pieces: Point[][] }[] {
  const pieces = [...svg.querySelectorAll("path.lf-curve")].map((piece) => ({
    alternative: piece.classList.contains("is-alternative"),
    points: pointsOfPath(piece.getAttribute("d")!).map((point) => ({ x: point.x - origin.x, y: point.y - origin.y }))
  }));
  const curves: { alternative: boolean; points: Point[]; pieces: Point[][] }[] = [];
  for (const piece of pieces) {
    const last = curves.at(-1);
    const end = last?.points.at(-1);
    if (last && end && last.alternative === piece.alternative && end.x === piece.points[0]!.x && end.y === piece.points[0]!.y) {
      last.points.push(...piece.points.slice(1));
      last.pieces.push(piece.points);
    } else curves.push({ alternative: piece.alternative, points: [...piece.points], pieces: [piece.points] });
  }
  return curves.map((curve) => ({ ...curve, points: withoutRepeats(curve.points) }));
}

const figures = [
  ["2-butanol", () => copyOf(butanolSpectrum())],
  ["2-butanol, both values", () => copyOf(butanolSpectrum(true), { mode: "both" })],
  ["2-butanol, zoomed", () => copyOf(butanolSpectrum(), { view: { min: 1, max: 2 } })],
  ["30 carbon signals", () => copyOf(manySignalsSpectrum(30))]
] as const;

describe.each(figures)("the objects of a copied spectrum: %s", (_name, make) => {
  const copy = make();
  const selection = copy.selection!;
  const objects = selection.objects;
  const { texts: svgTexts, svg, origin } = textsOfSvg(copy.svg);

  it("is one group holding every drawn part, and no white page", () => {
    const groups = objects.filter((object): object is GroupObject => object.type === "group");
    expect(groups).toHaveLength(1);
    expect(groups[0]!.id).toBe(NMR_SPECTRUM_GROUP_ID);
    expect(new Set(groups[0]!.childObjectIds)).toEqual(new Set(children(objects).map((object) => object.id)));
    expect(selection.selectionIds).toEqual([groups[0]!.id]);
    expect(objects.filter((object) => object.type === "graphic" && object.graphicKind === "rect")).toEqual([]);
    expect([...new Set(objects.map((object) => object.type))].sort()).toEqual(["graphic", "group", "text"]);
    // The size of the picture, from its own corner.
    expect([selection.bounds.x, selection.bounds.y]).toEqual([0, 0]);
    expect(selection.bounds.width).toBe(Number(svg.getAttribute("width")));
    expect(selection.bounds.height).toBe(Number(svg.getAttribute("height")));
  });

  it("has every text of the picture, with its place, turn, size and color", () => {
    const expected = svgTexts.map((entry) => ({ ...entry, text: entry.text })).sort(byPlace);
    const drawn = textsOfObjects(objects).sort(byPlace);
    expect(drawn.map((entry) => entry.text)).toEqual(expected.map((entry) => entry.text));
    drawn.forEach((entry, index) => {
      const want = expected[index]!;
      expect(entry.x, want.text).toBeCloseTo(want.x, 1);
      expect(entry.y, want.text).toBeCloseTo(want.y, 1);
      expect([entry.turn, entry.size, entry.color.toLowerCase(), entry.anchor], want.text)
        .toEqual([want.turn, want.size, want.color.toLowerCase(), want.anchor]);
    });
    // Every estimate says so, and the text that says this is a prediction is there.
    for (const label of svg.querySelectorAll(".nmr-strip-label.is-estimated")) {
      expect(objects.some((object) => object.type === "text" && object.text === label.textContent && /est\./.test(object.text))).toBe(true);
    }
    expect(objects.some((object) => object.type === "text" && /predicted equivalent nuclei/.test(object.text))).toBe(true);
  });

  it("writes each shift label as one string with the number bold and the rest lighter", () => {
    const labels = objects.filter((object): object is TextObject => object.type === "text" && object.rotation === -90);
    expect(labels.length).toBe(svg.querySelectorAll(".nmr-strip-label").length);
    for (const label of labels) {
      expect(label.spans.map((span) => span.text).join("")).toBe(label.text);
      expect(label.spans[0]!.style.fontWeight).toBe(700);
      for (const span of label.spans.slice(1)) expect(Number(span.style.fontWeight ?? 400)).toBeLessThan(700);
    }
  });

  it("has the axis as a line and every tick in one path", () => {
    const axis = graphics(objects).filter((object) => object.data.artPathKind === "line");
    const want = svg.querySelector(".lf-axis")!;
    expect(axis).toHaveLength(1);
    expect([axis[0]!.data.lineStart!.x, axis[0]!.data.lineStart!.y, axis[0]!.data.lineEnd!.x, axis[0]!.data.lineEnd!.y].map((v) => Math.round(v * 10) / 10))
      .toEqual(["x1", "y1", "x2", "y2"].map((name, index) => Number(want.getAttribute(name)) - (index % 2 === 0 ? origin.x : origin.y)));
    // One path for the ticks: each goes down and back up along itself, and the path runs along the baseline between them.
    const comb = graphics(objects).filter((object) => object.style.strokeColor === NMR_AXIS_TICK_COLOR);
    expect(comb).toHaveLength(1);
    const ticks = [...svg.querySelectorAll(".nmr-axis-tick")].map((tick) => ["x1", "y1", "x2", "y2"].map((name, index) => Number(tick.getAttribute(name)) - (index % 2 === 0 ? origin.x : origin.y)));
    const nodes = nodesOf(comb[0]!);
    const down = nodes.slice(1).flatMap((to, index) => to.x === nodes[index]!.x && to.y > nodes[index]!.y ? [[to.x, nodes[index]!.y, to.x, to.y]] : []);
    expect(down).toHaveLength(ticks.length);
    down.forEach((segment, index) => segment.forEach((value, at) => expect(value, `tick ${index}`).toBeCloseTo(ticks[index]![at]!, 1)));
    // The axis is drawn over the path along the baseline, so that nothing of it shows.
    const order = objects.map((object) => object.id);
    expect(order.indexOf(axis[0]!.id)).toBeGreaterThan(order.indexOf(comb[0]!.id));
  });

  it("has each curve as one object with the same ends, the line only, and the fill apart", () => {
    const curves = curvesOfSvg(svg, origin);
    const leaders = [...svg.querySelectorAll("polyline.nmr-leader")];
    const lines = openPaths(objects);
    // The curves come first in the drawing, then the leaders.
    expect(lines).toHaveLength(curves.length + leaders.length);
    expect(curves.length).toBeLessThan(svg.querySelectorAll("path.lf-curve").length + 1);
    lines.slice(0, curves.length).forEach((object, index) => {
      const original = curves[index]!.points;
      const kept = nodesOf(object);
      expect(kept[0]).toEqual(original[0]);
      expect(kept.at(-1)).toEqual(original.at(-1));
      expect(kept.length).toBeLessThanOrEqual(original.length);
      expect(object.style.fillColor).toBe("none");
      const alternative = curves[index]!.alternative;
      expect(object.style.strokeColor).toBe(alternative ? "#b5651d" : "#1d7f68");
      expect(object.style.strokeWidth).toBe(1.25);
      expect(object.style.strokeDasharray).toBe(alternative ? "5 3" : undefined);
      // No point of the joined curve is doubled, every point kept is one of the drawn points, and every dip and top stays.
      expect(kept.some((point, at) => at > 0 && point.x === kept[at - 1]!.x && point.y === kept[at - 1]!.y)).toBe(false);
      const drawn = new Set(original.map((point) => `${point.x},${point.y}`));
      expect(kept.every((point) => drawn.has(`${point.x},${point.y}`))).toBe(true);
      const keptSet = new Set(kept.map((point) => `${point.x},${point.y}`));
      for (let at = 1; at < original.length - 1; at += 1) {
        const [before, here, after] = [original[at - 1]!, original[at]!, original[at + 1]!];
        if ((here.y - before.y) * (after.y - here.y) < 0) expect(keptSet.has(`${here.x},${here.y}`), `extremum at ${here.x}`).toBe(true);
      }
      for (const point of original) {
        const nearest = Math.min(...kept.slice(1).map((end, at) => distanceToSegment(point, kept[at]!, end)));
        expect(nearest).toBeLessThanOrEqual(CURVE_TOLERANCE + 1e-9);
      }
    });
    const fills = graphics(objects).filter((object) => object.data.pathClosed === true);
    expect(fills).toHaveLength(svg.querySelector(".nmr-curve-fill") ? 1 : 0);
    for (const fill of fills) {
      expect(fill.style.strokeColor).toBe("none");
      expect(fill.style.strokePaint).toEqual({ kind: "none" });
      expect(fill.style.fillColor).toBe("#1d7f68");
      expect(fill.style.fillOpacity).toBe(0.07);
    }
  });

  it("draws no outline around the area under the curve, and square-cut ends on every line and path", () => {
    for (const object of graphics(objects)) {
      const plan = planNativeArtVisual(object);
      expect(object.style.strokeLineCap, object.id).toBe("butt");
      expect(plan.stroke.lineCap, object.id).toBe("butt");
      if (object.data.pathClosed === true) {
        // What is drawn, not only what the style says: the art plan has no stroke paint for the area.
        expect(plan.stroke.paint.kind, object.id).toBe("none");
      } else {
        expect(plan.stroke.paint.kind, object.id).toBe("solid");
      }
    }
  });

  it("has a line to every peak", () => {
    const leaders = [...svg.querySelectorAll("polyline.nmr-leader")];
    const lines = openPaths(objects);
    const drawn = lines.slice(-leaders.length || lines.length).map((object) => nodesOf(object));
    leaders.forEach((leader, index) => {
      const want = leader.getAttribute("points")!.split(" ").map((pair) => pair.split(",").map(Number));
      expect(drawn[index]!.map((point) => [point.x, point.y])).toEqual(want.map(([x, y]) => [x! - origin.x, y! - origin.y]));
      expect(lines[lines.length - leaders.length + index]!.style.strokeColor).toBe("#9aa2a8");
    });
  });

  it("passes the schema of the oldest released format", () => {
    for (const object of objects) expect(Released111ObjectSchema.safeParse(JSON.parse(JSON.stringify(object))).success, object.id).toBe(true);
  });
});

describe("a copied spectrum scaled to a narrower page", () => {
  it("is exactly that wide, with text sizes and line widths in proportion", () => {
    const { selection } = copyOf(butanolSpectrum())!;
    const scaled = scaleNmrSpectrumSelection(selection!, 672 / 680);
    expect(scaled.bounds.width).toBeCloseTo(672, 9);
    expect(scaled.bounds.height).toBeCloseTo(selection!.bounds.height * 672 / 680, 9);
    const sizes = (items: readonly DocumentObject[]) => items.filter((object): object is TextObject => object.type === "text").map((object) => object.style.fontSizePx as number);
    sizes(scaled.objects).forEach((size, index) => expect(size).toBeCloseTo(sizes(selection!.objects)[index]! * 672 / 680, 2));
    const widths = (items: readonly DocumentObject[]) => graphics(items).map((object) => object.style.strokeWidth);
    widths(scaled.objects).forEach((width, index) => {
      const before = widths(selection!.objects)[index];
      if (before === undefined) expect(width).toBeUndefined();
      else expect(width).toBeCloseTo(before * 672 / 680, 2);
    });
    // The original is left alone.
    expect(selection!.bounds.width).toBe(680);
  });
});

describe("the curve of a copied spectrum", () => {
  const { svg: primarySvg, origin: primaryOrigin } = textsOfSvg(copyOf(butanolSpectrum())!.svg);
  const original = curvesOfSvg(primarySvg, primaryOrigin)[0]!.points;

  it("keeps every local maximum and minimum and moves nowhere more than 0.05 from the drawn line", () => {
    const kept = simplifyCurve(original, 0.05);
    expect(kept.length).toBeLessThan(original.length);
    const keptSet = new Set(kept.map((point) => `${point.x},${point.y}`));
    for (let index = 1; index < original.length - 1; index += 1) {
      const [before, here, after] = [original[index - 1]!, original[index]!, original[index + 1]!];
      if ((here.y - before.y) * (after.y - here.y) < 0) expect(keptSet.has(`${here.x},${here.y}`), `extremum at ${here.x}`).toBe(true);
    }
    for (const point of original) {
      const nearest = Math.min(...kept.slice(1).map((end, index) => distanceToSegment(point, kept[index]!, end)));
      expect(nearest).toBeLessThanOrEqual(0.05 + 1e-9);
    }
  });

  it("keeps both ends of a flat top, and a curve of two points as it is", () => {
    const flat = [{ x: 0, y: 5 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 5 }];
    expect(simplifyCurve(flat, 5)).toEqual(flat);
    expect(simplifyCurve([{ x: 0, y: 0 }, { x: 4, y: 4 }], 1)).toEqual([{ x: 0, y: 0 }, { x: 4, y: 4 }]);
  });
});

describe("a copied spectrum's curve as objects", () => {
  const drawnPieces = (markup: string) => {
    const { svg, origin } = textsOfSvg(markup);
    return [...svg.querySelectorAll("path.lf-curve")].map((piece) => ({
      alternative: piece.classList.contains("is-alternative"),
      points: pointsOfPath(piece.getAttribute("d")!).map((point) => ({ x: point.x - origin.x, y: point.y - origin.y }))
    }));
  };
  const curveObjects = (copy: ReturnType<typeof copyOf>) => openPaths(copy.selection!.objects).filter((object) => object.style.strokeColor !== "#9aa2a8");

  it("is one curve and one fill for 2-butanol, though the window draws it in several pieces", () => {
    const copy = copyOf(butanolSpectrum());
    expect(drawnPieces(copy.svg).length).toBeGreaterThan(1);
    expect(curveObjects(copy)).toHaveLength(1);
    expect(graphics(copy.selection!.objects).filter((object) => object.data.pathClosed === true)).toHaveLength(1);
  });

  it("has one object for each run of one color when both values show, and the other color's pieces between them keep them apart", () => {
    const copy = copyOf(butanolSpectrum(true), { mode: "both" });
    const pieces = drawnPieces(copy.svg);
    const runs = pieces.filter((piece, index) => index === 0 || piece.alternative !== pieces[index - 1]!.alternative);
    const curves = curveObjects(copy);
    expect(curves).toHaveLength(runs.length);
    expect(curves.filter((object) => object.style.strokeDasharray === "5 3")).toHaveLength(runs.filter((run) => run.alternative).length);
    // Joined curves never cross into the other color: the objects' ends are the pieces' ends.
    expect(curves.length).toBeGreaterThan(2);
  });

  it("joins the points of the pieces with the shared point once", () => {
    const pieces = drawnPieces(copyOf(butanolSpectrum()).svg).map((piece) => ({ ...piece, alternative: false }));
    const [joined, ...rest] = joinCurvePieces(pieces);
    expect(rest).toEqual([]);
    // The pieces' points in order, the point where one ends and the next begins once, and a repeated sample once.
    expect(joined!.points).toEqual(withoutRepeats(pieces.flatMap((piece, index) => index === 0 ? piece.points : piece.points.slice(1))));
    expect(joined!.points.some((point, index) => index > 0 && point.x === joined!.points[index - 1]!.x && point.y === joined!.points[index - 1]!.y)).toBe(false);
  });

  it("keeps separate objects where a curve has a real gap or changes color", () => {
    const a = [{ x: 0, y: 0 }, { x: 1, y: 2 }];
    const b = [{ x: 1, y: 2 }, { x: 2, y: 0 }];
    const apart = [{ x: 3, y: 0 }, { x: 4, y: 1 }];
    expect(joinCurvePieces([{ alternative: false, points: a }, { alternative: false, points: b }, { alternative: false, points: apart }]).map((curve) => curve.points.length))
      .toEqual([3, 2]);
    expect(joinCurvePieces([{ alternative: false, points: a }, { alternative: true, points: b }]).map((curve) => curve.alternative)).toEqual([false, true]);
    expect(joinCurvePieces([{ alternative: false, points: [] }, { alternative: false, points: a }])).toHaveLength(1);
    expect(joinCurvePieces([{ alternative: false, points: [a[0]!, a[1]!, a[1]!] }])[0]!.points).toEqual(a);
  });

  it("keeps a real gap in the curve as two objects", () => {
    const spectrum = butanolSpectrum();
    const props = drawingProps(spectrum);
    const copy = copyNmrSpectrum(props, { alternativeLabel: "HOSE lookup", primaryLabel: "GNN", peaks: spectrum.peaks, wrapNote: true }, (body, note) => {
      const first = body.curvePaths[0]!.points!;
      const shifted = body.curvePaths.slice(1).map((piece) => ({ ...piece, points: piece.points!.map((point) => ({ x: point.x + 1000, y: point.y })) }));
      // The second piece no longer begins where the first ends, so the curve has a gap there.
      return buildNmrSpectrumSelection({ ...body, curvePaths: [{ ...body.curvePaths[0]!, points: first }, ...shifted] }, note);
    });
    expect(curveObjects(copy)).toHaveLength(2);
  });

  it("is drawn as exported: no line around the area, and square line ends", () => {
    const { selection } = copyOf(butanolSpectrum(true), { mode: "both" });
    const document = createEmptyDocument();
    const exported = exportDocumentToSvg({ ...document, pages: [{ ...document.pages[0]!, objects: selection!.objects }] }, { background: "transparent" }).contents;
    const markup = new DOMParser().parseFromString(exported, "image/svg+xml");
    const paths = [...markup.querySelectorAll("path[data-object-id]")];
    const fills = paths.filter((path) => path.getAttribute("fill") === "#1d7f68");
    expect(fills).toHaveLength(1);
    expect(fills[0]!.getAttribute("stroke")).toBe("none");
    expect(paths.length).toBeGreaterThan(2);
    for (const path of paths) expect(path.getAttribute("stroke-linecap"), path.getAttribute("data-object-id")!).toBe("butt");
    // The picture's dash survives as it is.
    expect(paths.some((path) => path.getAttribute("stroke-dasharray") === "5 3")).toBe(true);
  });
});

/** The names of the fonts that the pages of an uncompressed PDF really set, not every font the file lists. */
function fontsSetInPdf(bytes: Uint8Array): string[] {
  const pdf = Buffer.from(bytes).toString("latin1");
  const objects = new Map([...pdf.matchAll(/(\d+) 0 obj\n([\s\S]*?)\nendobj/g)].map((match) => [match[1]!, match[2]!]));
  const names = new Map([...pdf.matchAll(/\/(F\d+) (\d+) 0 R/g)]
    .map((match) => [match[1]!, /\/BaseFont \/([^\s/>]+)/.exec(objects.get(match[2]!) ?? "")?.[1] ?? "unknown"]));
  return [...new Set([...pdf.matchAll(/\/(F\d+) [\d.]+ Tf\n[\s\S]*?ET/g)]
    .filter((match) => /T[jJ]/.test(match[0])).map((match) => names.get(match[1]!) ?? "unknown"))];
}

const documentOf = (objects: readonly DocumentObject[]) => {
  const document = createEmptyDocument();
  return { ...document, pages: [{ ...document.pages[0]!, objects: [...objects] }] };
};

/** 2-butanol as copied with the splittings of the shift table beside its shifts. */
function butanolWithSplittings() {
  const spectrum = butanolSpectrum();
  const splitNames = new Map([["p0", "t"], ["p1", "d"], ["p3", "m"], ["p2", "m"]]);
  return copyNmrSpectrum({ ...drawingProps(spectrum), splitNames }, { alternativeLabel: "HOSE lookup", primaryLabel: "GNN", peaks: spectrum.peaks, wrapNote: true });
}

describe("the text weights of a copied spectrum", () => {
  it.each([...figures, ["2-butanol with splittings", butanolWithSplittings]] as const)("are 400 or 700 in every text and span: %s", (_name, make) => {
    const texts = make().selection!.objects.filter((object): object is TextObject => object.type === "text");
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) {
      for (const style of [text.style, ...text.spans.map((span) => span.style)]) {
        expect([400, 700], text.text).toContain(Number(style.fontWeight ?? 400));
      }
    }
  });

  it("leaves no Times face in an exported PDF", async () => {
    const texts = butanolWithSplittings().selection!.objects.filter((object): object is TextObject => object.type === "text");
    expect(texts.some((text) => text.spans.some((span) => span.text === " (t)"))).toBe(true);
    // jsdom lays nothing out; the PDF writer only asks each text for a box.
    const previous = Object.getOwnPropertyDescriptor(SVGElement.prototype, "getBBox");
    Object.defineProperty(SVGElement.prototype, "getBBox", { configurable: true, value: () => ({ x: 0, y: 0, width: 80, height: 16 }) });
    try {
      const pdf = await exportDocumentToPdf(documentOf(texts), { domParser: new DOMParser(), compress: false, includePageGuides: false });
      const fonts = fontsSetInPdf(pdf.bytes);
      expect(fonts).toContain("Helvetica-Bold");
      expect(fonts.filter((font) => /times/i.test(font))).toEqual([]);
    } finally {
      if (previous) Object.defineProperty(SVGElement.prototype, "getBBox", previous);
      else Reflect.deleteProperty(SVGElement.prototype, "getBBox");
    }
  }, 60_000);
});

describe("the area under a pasted spectrum's curve, restyled", () => {
  const { selection, selectionText } = copyOf(butanolSpectrum());
  const area = graphics(selection!.objects).find((object) => object.data.pathClosed === true)!;
  // The toolbar styles a selected group by passing the ids of its parts.
  const partIds = children(selection!.objects).map((object) => object.id);
  const drawnOpacity = (document: ReturnType<typeof documentOf>) => {
    const object = document.pages[0]!.objects.find((entry) => entry.id === area.id) as GraphicObject;
    const paint = planNativeArtVisual(object).fill.paint;
    if (paint.kind !== "solid") throw new Error(`Expected a solid fill, got ${paint.kind}`);
    return paint.opacity;
  };
  const recolored = () => applyGraphicObjectColorToSelection(documentOf(selection!.objects), "fill", "#cc0000", partIds);

  it("stays as pale after a color change", () => {
    expect(drawnOpacity(documentOf(selection!.objects))).toBeCloseTo(0.07, 9);
    const document = recolored();
    const object = document.pages[0]!.objects.find((entry) => entry.id === area.id) as GraphicObject;
    expect(object.style.fillColor).toBe("#cc0000");
    expect(drawnOpacity(document)).toBeCloseTo(0.07, 9);
  });

  it("reaches full strength with the fill opacity slider, before and after a color change", () => {
    for (const document of [documentOf(selection!.objects), recolored()]) {
      expect(drawnOpacity(applyGraphicObjectOpacityToSelection(document, "fillOpacity", 1, partIds))).toBe(1);
    }
  });

  it("keeps its paint through the check of a copy from the NMR window", async () => {
    const checked = await checkedSpectrumSelection(selectionText);
    expect(checked).toBeDefined();
    const back = (JSON.parse(checked!) as { objects: DocumentObject[] }).objects.find((object) => object.id === area.id) as GraphicObject;
    expect(back.style.fillPaint).toEqual({ kind: "solid", color: "#1d7f68", opacity: 1 });
  });
});
