// @vitest-environment jsdom

import { DocumentObjectSchema as Released111ObjectSchema } from "../../../../packages/chem-core/src/__fixtures__/v1.1.1/schemas";
import { planTextObjectPlacement } from "@chemdraft/layout-engine";
import type { DocumentObject, GraphicObject, GroupObject, TextObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";

import { simplifyCurve } from "./nmrCurveSimplify";
import { NMR_SPECTRUM_GROUP_ID, scaleNmrSpectrumSelection } from "./nmrSpectrumObjects";
import { butanolSpectrum, copyOf, manySignalsSpectrum } from "./nmrSpectrumCopy.testUtils";
import { NMR_AXIS_TICK_COLOR } from "./nmrLook";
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

  it("has each colored piece of the curve with the same ends, the line only, and the fill apart", () => {
    const pieces = [...svg.querySelectorAll("path.lf-curve")];
    const lines = graphics(objects).filter((object) => object.data.artPathKind === "polyline" && object.data.pathClosed !== true
      && object.style.strokeColor !== NMR_AXIS_TICK_COLOR);
    const leaders = [...svg.querySelectorAll("polyline.nmr-leader")];
    // The pieces come first in the drawing, then the leaders.
    const curve = lines.slice(0, pieces.length);
    expect(lines).toHaveLength(pieces.length + leaders.length);
    curve.forEach((object, index) => {
      const original = pointsOfPath(pieces[index]!.getAttribute("d")!).map((point) => ({ x: point.x - origin.x, y: point.y - origin.y }));
      const kept = nodesOf(object);
      expect(kept[0]).toEqual(original[0]);
      expect(kept.at(-1)).toEqual(original.at(-1));
      expect(kept.length).toBeLessThanOrEqual(original.length);
      expect(object.style.fillColor).toBe("none");
      const alternative = pieces[index]!.classList.contains("is-alternative");
      expect(object.style.strokeColor).toBe(alternative ? "#b5651d" : "#1d7f68");
      expect(object.style.strokeWidth).toBe(1.25);
      expect(object.style.strokeDasharray).toBe(alternative ? "5 3" : undefined);
    });
    const fills = graphics(objects).filter((object) => object.data.pathClosed === true);
    expect(fills).toHaveLength(svg.querySelector(".nmr-curve-fill") ? 1 : 0);
    for (const fill of fills) {
      expect(fill.style.strokeColor).toBe("none");
      expect(fill.style.fillColor).toBe("#1d7f68");
      expect(fill.style.fillOpacity).toBe(0.07);
    }
  });

  it("has a line to every peak", () => {
    const leaders = [...svg.querySelectorAll("polyline.nmr-leader")];
    const lines = graphics(objects).filter((object) => object.data.artPathKind === "polyline" && object.data.pathClosed !== true
      && object.style.strokeColor !== NMR_AXIS_TICK_COLOR);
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
  const original = pointsOfPath(textsOfSvg(copyOf(butanolSpectrum())!.svg).svg.querySelector("path.lf-curve")!.getAttribute("d")!);

  it("keeps every local maximum and minimum and moves nowhere more than 0.05 from the drawn line", () => {
    const kept = simplifyCurve(original, 0.05);
    expect(kept.length).toBeLessThan(original.length);
    const keptSet = new Set(kept.map((point) => `${point.x},${point.y}`));
    for (let index = 1; index < original.length - 1; index += 1) {
      const [before, here, after] = [original[index - 1]!, original[index]!, original[index + 1]!];
      if ((here.y - before.y) * (after.y - here.y) < 0) expect(keptSet.has(`${here.x},${here.y}`), `extremum at ${here.x}`).toBe(true);
    }
    const distance = (point: Point, a: Point, b: Point) => {
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const t = Math.max(0, Math.min(1, ((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / length ** 2));
      return Math.hypot(point.x - (a.x + t * (b.x - a.x)), point.y - (a.y + t * (b.y - a.y)));
    };
    for (const point of original) {
      const nearest = Math.min(...kept.slice(1).map((end, index) => distance(point, kept[index]!, end)));
      expect(nearest).toBeLessThanOrEqual(0.05 + 1e-9);
    }
  });

  it("keeps both ends of a flat top, and a curve of two points as it is", () => {
    const flat = [{ x: 0, y: 5 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 5 }];
    expect(simplifyCurve(flat, 5)).toEqual(flat);
    expect(simplifyCurve([{ x: 0, y: 0 }, { x: 4, y: 4 }], 1)).toEqual([{ x: 0, y: 0 }, { x: 4, y: 4 }]);
  });
});
