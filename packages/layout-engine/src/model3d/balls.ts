// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import { formatNumber as fmt } from "../formatNumber";
import type { Contact } from "./contact";
import type { Model3DAtom, Model3DPoint, ProjectedModel3DAtom } from "./types";
import { hex, mix, svg, type Paint } from "./paint";

/**
 * The one ink of a stand-in for an unknown group. Every ball color belongs to some element, so such an atom is
 * marked by form (hollow, dashed) instead; this ink keeps over 3:1 contrast on white and on dark paper.
 */
export const standInInk = 0xe040b8;

export interface Ball {
  atom: Model3DAtom;
  point: Model3DPoint;
  page: ProjectedModel3DAtom;
  color: number;
  opacity: number;
}

export function wireColor(ball: Ball, base: number) {
  return mix(base, 0, ball.atom.element === "C" ? 0.35 : 0.1);
}

/** The dashed stroke of a stand-in's outline, with a whole number of dashes around a circle of radius `r`. */
function standInStroke(paint: Paint, r: number, depth: number) {
  const width = paint.line * 1.25;
  const count = Math.max(6, 2 * Math.round(Math.PI * r / (5 * width)));
  const pitch = 2 * Math.PI * r / count;
  return { stroke: hex(paint.base(standInInk, depth)), "stroke-width": width,
    "stroke-dasharray": fmt(0.6 * pitch) + " " + fmt(0.4 * pitch) };
}

// Hollow: filled with the paper, so what lies behind stays hidden as behind any ball, and never glossed.
function drawStandIn(paint: Paint, ball: Ball, key: string, contact?: Contact) {
  const { x: cx, y: cy, radius: r, depth } = ball.page;
  const fill = hex(paint.backdrop);
  if (contact) {
    paint.add(svg(key, "path", { d: contact.region, fill, "fill-rule": "evenodd",
      stroke: fill, "stroke-width": paint.line * 0.6, "stroke-linejoin": "round" }), contact.depth, 1, 1);
    if (contact.outline) paint.add(svg(key + "-rim", "path", { d: contact.outline, fill: "none",
      ...standInStroke(paint, r, contact.depth) }), contact.depth, 1, 1);
    return;
  }
  const stroke = standInStroke(paint, r, depth);
  paint.include(ball.page, r + stroke["stroke-width"] / 2 + 0.001);
  paint.add(svg(key, "circle", { cx, cy, r, fill, ...stroke }), depth, 1, ball.opacity);
}

/** A stand-in's half of a bond where it has no ball: a dashed line in its ink, from the bond's middle `b` toward `a`. */
export function drawStandInHalf(paint: Paint, key: string, ball: Ball, a: { x: number; y: number },
  b: { x: number; y: number }, width: number, depth: number, opacity: number) {
  const distance = Math.hypot(a.x - b.x, a.y - b.y);
  if (distance < 1e-6) return;
  // Thin, so that it reads as a line and not as a stick of some element; dashes start at the middle,
  // since a dash offset is rounded to whole units on the way to PDF.
  const w = Math.min(width, 3 * paint.line);
  const pitch = standInDashPitch(paint, width);
  paint.add(svg(key, "line", { x1: b.x, y1: b.y, x2: a.x, y2: a.y, stroke: hex(paint.base(standInInk, depth)),
    "stroke-width": w, "stroke-linecap": "butt", "stroke-dasharray": fmt(0.55 * pitch) + " " + fmt(0.45 * pitch) }), depth, 0, opacity);
  paint.include(a, w / 2);
  paint.include(b, w / 2);
  paint.own(ball, a, b, w / 2, depth);
}

/** One dash and one gap of a stand-in's half (`drawStandInHalf`), for a half `width` wide before it is thinned. */
export function standInDashPitch(paint: Paint, width: number): number {
  return 4.5 * Math.max(Math.min(width, 3 * paint.line), paint.line);
}

/** One dash of a dashed bond (hydrogen, ionic, dative, aromatic) on a stand-in's side: plain ink. */
export function drawStandInDash(paint: Paint, key: string, ball: Ball, p: { x: number; y: number },
  q: { x: number; y: number }, width: number, depth: number, opacity: number) {
  const w = Math.min(width, 3 * paint.line);
  paint.add(svg(key, "line", { x1: p.x, y1: p.y, x2: q.x, y2: q.y, stroke: hex(paint.base(standInInk, depth)),
    "stroke-width": w, "stroke-linecap": "butt" }), depth, 0, opacity);
  paint.include(p, w / 2);
  paint.include(q, w / 2);
  paint.own(ball, p, q, w / 2, depth);
}

export function drawBall(paint: Paint, ball: Ball, key: string, contact?: Contact) {
  if (ball.atom.neutral) {
    drawStandIn(paint, ball, key, contact);
    return;
  }
  const { x: cx, y: cy, radius: r, depth } = ball.page;
  const { line, alpha, settings: { style } } = paint;
  const base = paint.base(ball.color, depth);
  const geometry = { cx, cy, r };
  const fill = style === "wireframe" ? hex(wireColor(ball, base))
    : style === "stick" ? paint.gradient(false, { x1: cx, y1: cy - r, x2: cx, y2: cy + r }, base)
    : paint.gradient(true, { cx, cy, r, fx: cx - r * 0.38, fy: cy - r * 0.42 }, base);
  // Space-filling surfaces stay opaque while their labels fade in.
  if (contact) {
    const path = svg(key, "path", { d: contact.region, fill, "fill-rule": "evenodd",
      stroke: fill, "stroke-width": line * 0.6, "stroke-linejoin": "round" });
    paint.add(path, contact.depth, 1, 1);
    if (contact.outline) paint.add(svg(key + "-rim", "path", { d: contact.outline, fill: "none",
      stroke: paint.rim, "stroke-width": line, "stroke-linecap": "round", "stroke-opacity": alpha }),
      contact.depth, 1, 1);
    return;
  }
  const circle = svg(key, "circle", { ...geometry, fill });
  if (alpha && style === "stick") {
    paint.contour.push(svg(key + "-rim", "circle", { ...geometry, opacity: ball.opacity }));
  } else if (alpha && style !== "wireframe") {
    circle.attrs.stroke = paint.rim;
    circle.attrs["stroke-width"] = line;
    circle.attrs["stroke-opacity"] = alpha;
  }
  paint.include(ball.page, r + (style !== "wireframe" ? line + 0.001 : 0));
  paint.add(circle, depth, 1, ball.opacity);
}
