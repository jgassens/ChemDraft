// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import type { Contact } from "./contact";
import type { Model3DAtom, Model3DPoint, ProjectedModel3DAtom } from "./types";
import { hex, mix, svg, type Paint } from "./paint";

export const neutralStandInColor = 0xeee4f7;

export interface Ball {
  atom: Model3DAtom;
  point: Model3DPoint;
  page: ProjectedModel3DAtom;
  color: number;
  opacity: number;
}

export function wireColor(ball: Ball, base: number) {
  return mix(base, 0, ball.atom.neutral ? 0.55 : ball.atom.element === "C" ? 0.35 : 0.1);
}

export function drawBall(paint: Paint, ball: Ball, key: string, contact?: Contact) {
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
      stroke: ball.atom.neutral ? paint.rim : fill, "stroke-width": line * (ball.atom.neutral ? 1 : 0.6), "stroke-linejoin": "round" });
    paint.add(path, contact.depth, 1, 1);
    if (contact.outline) paint.add(svg(key + "-rim", "path", { d: contact.outline, fill: "none",
      stroke: paint.rim, "stroke-width": line, "stroke-linecap": "round", "stroke-opacity": alpha }),
      contact.depth, 1, 1);
    return;
  }
  const circle = svg(key, "circle", { ...geometry, fill });
  if (ball.atom.neutral) {
    circle.attrs.stroke = paint.rim;
    circle.attrs["stroke-width"] = line;
  } else if (alpha && style === "stick") {
    paint.contour.push(svg(key + "-rim", "circle", { ...geometry, opacity: ball.opacity }));
  } else if (alpha && style !== "wireframe") {
    circle.attrs.stroke = paint.rim;
    circle.attrs["stroke-width"] = line;
    circle.attrs["stroke-opacity"] = alpha;
  }
  paint.include(ball.page, r + (style !== "wireframe" || ball.atom.neutral ? line + 0.001 : 0));
  paint.add(circle, depth, 1, ball.opacity);
}
