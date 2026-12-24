// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import { formatNumber as fmt } from "../formatNumber";
import { wireColor, type Ball } from "./balls";
import { hex, svg, type Paint } from "./paint";
import type { Model3DPoint, ProjectedModel3DPoint as Point } from "./types";
import { difference, length, offset } from "./projection";

export interface Rail {
  shift: Model3DPoint;
  radius: number;
  dashed: boolean;
}

const xy = (x: number, y: number) => fmt(x) + " " + fmt(y);

function litNormal(dx: number, dy: number, distance: number) {
  const side = 0.38 * dy - 0.42 * dx < 0 ? -1 : 1;
  return { nx: -dy / distance * side, ny: dx / distance * side };
}

function cylinder(paint: Paint, key: string, a: Point, b: Point, radius: number,
  color: number, depth: number, opacity: number, cap: number, split: boolean) {
  const dx = b.x - a.x, dy = b.y - a.y, distance = Math.hypot(dx, dy);
  if (distance < 1e-6) return;
  const { nx, ny } = litNormal(dx, dy, distance);
  const r = radius * a.scale, s = radius * b.scale;
  const x1 = b.x + nx * s, y1 = b.y + ny * s, x2 = b.x - nx * s, y2 = b.y - ny * s;
  // The open end at the colour seam gets no transverse stroke.
  const left = "M" + xy(x1, y1) + "L" + xy(a.x + nx * r, a.y + ny * r);
  const right = xy(a.x - nx * r, a.y - ny * r) + "L" + xy(x2, y2);
  let join = "L";
  if (cap) {
    const back = 1.33 * r * cap / distance;
    const x = a.x - dx * back, y = a.y - dy * back;
    paint.include({ x, y }, r + paint.line + 0.001);
    join = "C" + xy(x + nx * r, y + ny * r) + " " + xy(x - nx * r, y - ny * r) + " ";
  }
  const d = left + join + right;
  const fill = paint.gradient(false, { x1, y1, x2, y2 }, color);
  let path = svg(key, "path", { d, fill });
  const { line, alpha } = paint;
  if (alpha && paint.settings.style === "stick") {
    paint.contour.push(svg(key + "-rim", "path", { d, opacity }));
  } else if (alpha) {
    if (split) {
      const sides = left + "M" + right;
      const outline = svg(key + "-sides", "path", { d: sides, fill: "none" });
      path = svg(key, "g", {}, [svg(key + "-fill", "path", { d, fill, stroke: "none" }), outline]);
    }
    path.attrs.stroke = paint.rim;
    path.attrs["stroke-width"] = line * 0.8;
    path.attrs["stroke-opacity"] = alpha;
    path.attrs["stroke-linejoin"] = "round";
  }
  paint.include(a, r + line + 0.001);
  paint.include(b, s + line + 0.001);
  paint.add(path, depth, 0, opacity);
}

function half(paint: Paint, key: string, ball: Ball, rail: Rail, start: Model3DPoint, end: Model3DPoint,
  opacity: number, first: boolean, balls: readonly Ball[], other: Ball) {
  const { camera, settings: { style } } = paint;
  const v = difference(end, start);
  const distance = length(v);
  if (distance < 1e-6) return;
  let from = 0;
  let cap = 0;
  const front = v.z * 0.25 + rail.shift.z > 0.05;
  if (style === "ball-stick" && front) {
    // A stick pointing forward emerges on the visible face of its ball.
    const r = ball.page.radius / ball.page.scale;
    from = Math.sqrt(Math.max(0, r * r - length(rail.shift) ** 2 - rail.radius ** 2)) / distance;
    cap = Math.abs(v.z) / distance;
  }
  if (from >= 0.5) return;
  const a = camera.projectView(offset(start, v, from));
  const b = camera.projectView(offset(start, v, 0.5));
  // An offset rail can be nearer than the centre of its own ball but behind its surface.
  const sortDepth = (z: number) => style === "ball-stick" && !front ? Math.min(z, ball.page.depth) : z;
  const depth = sortDepth((a.depth + b.depth) / 2);
  const base = paint.base(ball.color, depth);
  // Split sloping bonds at intervening atom depths only where their projections overlap.
  const cuts: number[] = [];
  const halfWidth = rail.radius * Math.max(a.scale, b.scale);
  const low = Math.min(a.depth, b.depth), high = Math.max(a.depth, b.depth);
  if (high > low) for (const candidate of balls) {
    const p = candidate.page;
    if (candidate === ball || candidate === other || p.depth <= low || p.depth >= high) continue;
    const pad = p.radius + halfWidth;
    if (p.x + pad < Math.min(a.x, b.x) || p.x - pad > Math.max(a.x, b.x)
      || p.y + pad < Math.min(a.y, b.y) || p.y - pad > Math.max(a.y, b.y)) continue;
    cuts.push((p.depth - start.z) / v.z);
  }
  cuts.sort((x, y) => x - y);
  const wire = style === "wireframe";
  const width = rail.radius * (a.scale + b.scale);
  if (wire && length(rail.shift) > 0) {
    paint.add(svg(key + "-joint", "line", { x1: ball.page.x, y1: ball.page.y, x2: a.x, y2: a.y,
      stroke: hex(wireColor(ball, base)), "stroke-width": width, "stroke-linecap": "round" }), ball.page.depth, 0, opacity);
    paint.include(ball.page, width / 2);
  }
  let prev = a;
  let drawn = 0;
  for (let i = 0; i <= cuts.length; i++) {
    const last = i === cuts.length;
    const next = last ? b : camera.projectView(offset(start, v, cuts[i]));
    const part = last ? key : key + "-part" + i;
    const z = sortDepth((prev.depth + next.depth) / 2);
    if (wire || rail.dashed) {
      const color = wire ? wireColor(ball, base) : base;
      let stroke = hex(color);
      if (wire && paint.settings.look === "glossy") {
        const dx = next.x - prev.x, dy = next.y - prev.y;
        const { nx, ny } = litNormal(dx, dy, Math.max(1e-6, Math.hypot(dx, dy)));
        stroke = paint.gradient(false, { x1: prev.x + nx * width / 2, y1: prev.y + ny * width / 2,
          x2: prev.x - nx * width / 2, y2: prev.y - ny * width / 2 }, color, 0.4);
      }
      const line = svg(part, "line", { x1: prev.x, y1: prev.y, x2: next.x, y2: next.y,
        stroke, "stroke-width": width, "stroke-linecap": rail.dashed ? "butt" : "round" });
      if (rail.dashed) {
        line.attrs["stroke-dasharray"] = fmt(width * 1.5) + " " + fmt(width * 1.2);
        line.attrs["stroke-dashoffset"] = -drawn;
        drawn += Math.hypot(next.x - prev.x, next.y - prev.y);
      }
      paint.include(prev, width / 2);
      paint.include(next, width / 2);
      paint.add(line, z, 0, opacity);
    } else {
      // Overlap the first half under its mate to hide the antialiasing seam.
      const overlap = last && first && opacity === 1 ? Math.min(0.05, rail.radius / distance) : 0;
      const tip = overlap ? camera.projectView(offset(start, v, 0.5 + overlap)) : next;
      cylinder(paint, part, prev, tip, rail.radius, base, z, opacity, i ? 0 : cap, i > 0);
    }
    prev = next;
  }
}

export function drawRail(paint: Paint, key: string, a: Ball, b: Ball, rail: Rail, balls: readonly Ball[]) {
  const start = offset(a.point, rail.shift, 1), end = offset(b.point, rail.shift, 1);
  const opacity = Math.min(a.opacity, b.opacity);
  half(paint, key + "-a", a, rail, start, end, opacity, start.z <= end.z, balls, b);
  half(paint, key + "-b", b, rail, end, start, opacity, end.z < start.z, balls, a);
}
