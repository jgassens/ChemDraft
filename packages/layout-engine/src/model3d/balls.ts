// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import type { Contact } from "./contact";
import type { Model3DAtom, Model3DPoint, ProjectedModel3DAtom } from "./types";
import { hex, mix, svg, type Paint } from "./paint";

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

export function drawBall(paint: Paint, ball: Ball, key: string, contact?: Contact, underlay = 0) {
  const { x: cx, y: cy, radius: r, depth } = ball.page;
  const { line, alpha, settings: { style } } = paint;
  const base = paint.base(ball.color, depth);
  const geometry = { cx, cy, r };
  const fill = style === "wireframe" ? hex(wireColor(ball, base))
    : style === "stick" ? paint.gradient(false, { x1: cx, y1: cy - r, x2: cx, y2: cy + r }, base)
    : paint.gradient(true, { cx, cy, r, fx: cx - r * 0.38, fy: cy - r * 0.42 }, base);
  if (contact) {
    // Back translucent caps with the solid atoms' projected silhouettes.
    if (underlay && ball.opacity === 1) {
      const angle = ball.page.angle ?? 0;
      const dx = r * Math.cos(angle), dy = r * Math.sin(angle);
      const arc = "A" + r + " " + ball.page.minorRadius + " " + angle * 180 / Math.PI + " 0 1 ";
      const start = (cx + dx) + " " + (cy + dy);
      const d = "M" + start + arc + (cx - dx) + " " + (cy - dy) + arc + start;
      const shape = svg(key + "-base", "path", { d, fill, opacity: underlay });
      paint.underlay.push({ depth: contact.depth, shape });
    }
    const path = svg(key, "path", { d: contact.region, fill, "fill-rule": "evenodd",
      stroke: fill, "stroke-width": line * 0.6, "stroke-linejoin": "round" });
    paint.add(path, contact.depth, 1, ball.opacity);
    if (contact.outline) paint.add(svg(key + "-rim", "path", { d: contact.outline, fill: "none",
      stroke: paint.rim, "stroke-width": line, "stroke-linecap": "round", "stroke-opacity": alpha }),
      contact.depth, 1, ball.opacity);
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
