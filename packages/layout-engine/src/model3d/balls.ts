// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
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

export function drawBall(paint: Paint, ball: Ball, key: string) {
  const { x: cx, y: cy, radius: r, depth } = ball.page;
  const { line, alpha, settings: { style } } = paint;
  const base = paint.base(ball.color, depth);
  const geometry = { cx, cy, r };
  const fill = style === "wireframe" ? hex(wireColor(ball, base))
    : paint.gradient(true, { ...geometry, fx: cx - r * 0.38, fy: cy - r * 0.42 }, base);
  const circle = svg(key, "circle", { ...geometry, fill });
  if (alpha && style === "stick") {
    paint.contour.push(svg(key + "-rim", "circle", { ...geometry, opacity: ball.opacity }));
  } else if (alpha && style !== "wireframe") {
    circle.attrs.stroke = paint.rim;
    circle.attrs["stroke-width"] = line;
    circle.attrs["stroke-opacity"] = alpha;
  }
  paint.include(ball.page, r + (alpha && style !== "wireframe" ? line : 0));
  paint.add(circle, depth, 1, ball.opacity);
}
