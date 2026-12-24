// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import { formatNumber as fmt } from "../formatNumber";
import { drawBall, wireColor, type Ball } from "./balls";
import { stickRadius } from "./elements";
import { joint } from "./joints";
import type { Occluders } from "./occlusion";
import type { Neighbors } from "./rails";
import { hex, svg, type Paint } from "./paint";
import type { Model3DPoint, ProjectedModel3DPoint as Point } from "./types";
import { difference, length, offset } from "./projection";

export interface Rail {
  shift: Model3DPoint;
  radius: number;
  dashed: boolean;
  outer?: Model3DPoint;
}

const xy = (x: number, y: number) => fmt(x) + " " + fmt(y);

function litNormal(dx: number, dy: number, distance: number) {
  const side = 0.38 * dy - 0.42 * dx < 0 ? -1 : 1;
  return { nx: -dy / distance * side, ny: dx / distance * side, side };
}

function cylinder(paint: Paint, key: string, a: Point, b: Point, radius: number,
  color: number, depth: number, opacity: number, options: {
    outer?: Model3DPoint;
    cap?: number; split?: boolean; joint?: { ball: Ball; other: Ball; neighbors: Neighbors }; closed?: boolean;
  }) {
  const { cap, split, closed } = options;
  const dx = b.x - a.x, dy = b.y - a.y, distance = Math.hypot(dx, dy);
  if (distance < 1e-6) return;
  const { nx, ny, side } = litNormal(dx, dy, distance);
  const r = radius * a.scale, s = radius * b.scale;
  const border = options.joint && distance >= r * 2
    ? joint(paint, options.joint.ball, options.joint.other, options.joint.neighbors, side) : undefined;
  const x1 = b.x + nx * s, y1 = b.y + ny * s, x2 = b.x - nx * s, y2 = b.y - ny * s;
  // The open end at the colour seam gets no transverse stroke.
  const left = "M" + xy(x1, y1) + "L" + xy(a.x + nx * r, a.y + ny * r);
  const right = xy(a.x - nx * r, a.y - ny * r) + "L" + xy(x2, y2);
  let join = "L";
  if (cap && !border) {
    const k = 0.552285;
    const back = r * cap / distance;
    const tip = (along: number, across: number) => {
      const x = a.x - dx * back * along + nx * r * across;
      const y = a.y - dy * back * along + ny * r * across;
      paint.include({ x, y }, paint.line + 0.001);
      return xy(x, y);
    };
    join = "C" + tip(k, 1) + " " + tip(1, k) + " " + tip(1, 0) + "C" + tip(1, -k) + " " + tip(k, -1) + " ";
  }
  const d = (border ? "M" + xy(x1, y1) + "L" + border + "L" + xy(x2, y2) : left + join + right)
    + (closed ? "Z" : "");
  const fill = paint.gradient(false, { x1, y1, x2, y2 }, color);
  let path = svg(key, "path", { d, fill });
  const { line, alpha } = paint;
  if (alpha && paint.settings.style === "stick") {
    const shift = options.outer;
    const outside = shift ? nx * shift.x - ny * shift.y : undefined;
    if (outside !== 0) {
      const edge = outside === undefined ? d : outside > 0 ? left : "M" + right;
      paint.contour.push(svg(key + "-rim", "path", { d: edge, opacity }));
    }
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

function wireSegment(paint: Paint, key: string, p: Point, q: Point, width: number,
  color: number, depth: number, opacity: number, round: boolean) {
  const dx = q.x - p.x, dy = q.y - p.y, r = width / 2;
  const { nx, ny } = litNormal(dx, dy, Math.max(1e-6, Math.hypot(dx, dy)));
  const stroke = paint.settings.look === "glossy" ? paint.gradient(false, {
    x1: p.x + nx * r, y1: p.y + ny * r, x2: p.x - nx * r, y2: p.y - ny * r
  }, color, 0.4) : hex(color);
  paint.add(svg(key, "line", { x1: p.x, y1: p.y, x2: q.x, y2: q.y,
    stroke, "stroke-width": width, "stroke-linecap": round ? "round" : "butt" }), depth, 0, opacity);
  paint.include(p, r);
  paint.include(q, r);
}

function half(paint: Paint, key: string, ball: Ball, rail: Rail, start: Model3DPoint, end: Model3DPoint,
  opacity: number, first: boolean, candidates: Occluders, other: Ball, neighbors: Neighbors) {
  const { camera, settings: { style } } = paint;
  const v = difference(end, start);
  const distance = length(v);
  if (distance < 1e-6) return;
  let from = 0;
  let cap = style === "stick" ? 1 : 0;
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
  const multiple = style === "stick" && rail.radius < stickRadius;
  const sortDepth = (z: number) => style === "ball-stick" && !front ? Math.min(z, ball.page.depth) : z;
  const depth = sortDepth((a.depth + b.depth) / 2);
  const base = paint.base(ball.color, depth);
  // Split sloping bonds at intervening atom depths only where their projections overlap.
  const cuts: number[] = [];
  const halfWidth = rail.radius * Math.max(a.scale, b.scale);
  const low = Math.min(a.depth, b.depth), high = Math.max(a.depth, b.depth);
  if (high > low) {
    for (const candidate of candidates(a, b, halfWidth)) {
      const p = candidate.page;
      if (candidate === ball || candidate === other || p.depth <= low) continue;
      cuts.push((p.depth - start.z) / v.z);
    }
    // Bound depth error at crossings without subdividing ordinary bonds.
    if (high - low > 1) {
      const count = Math.min(64, Math.ceil((high - low) / 0.5));
      for (let i = 1; i < count; i++) cuts.push(from + (0.5 - from) * i / count);
    }
    cuts.sort((x, y) => x - y);
  }
  const wire = style === "wireframe";
  const width = rail.radius * (a.scale + b.scale);
  if (wire && length(rail.shift) > 0) {
    paint.add(svg(key + "-joint", "line", { x1: ball.page.x, y1: ball.page.y, x2: a.x, y2: a.y,
      stroke: hex(wireColor(ball, base)), "stroke-width": width, "stroke-linecap": "round" }), ball.page.depth, 0, opacity);
    paint.include(ball.page, width / 2);
  }
  let prev = a;
  for (let i = 0; i <= cuts.length; i++) {
    const last = i === cuts.length;
    const next = last ? b : camera.projectView(offset(start, v, cuts[i]));
    const part = last ? key : key + "-part" + i;
    const z = sortDepth((prev.depth + next.depth) / 2);
    if (wire) {
      wireSegment(paint, part, prev, next, width, wireColor(ball, base), z, opacity, true);
    } else {
      // Overlap the first half under its mate to hide the antialiasing seam.
      const overlap = last && first && opacity === 1 ? Math.min(0.05, rail.radius / distance) : 0;
      const tip = overlap ? camera.projectView(offset(start, v, 0.5 + overlap)) : next;
      const join = style === "stick" && !i && !multiple ? { ball, other, neighbors } : undefined;
      let layer = z;
      if (multiple && !i) {
        // Both rails enter under the same joint.
        layer = Math.min(layer, ball.page.depth);
        for (const { other, order } of neighbors.get(ball) ?? []) {
          if (order === "single") layer = Math.min(layer, ball.page.depth + (other.page.depth - ball.page.depth) / 4 - 0.001);
        }
      }
      cylinder(paint, part, prev, tip, rail.radius, base, layer, opacity, {
        cap: i ? 0 : cap, split: i > 0, joint: join, outer: rail.outer
      });
    }
    prev = next;
  }
}

function dashes(paint: Paint, key: string, a: Ball, b: Ball, rail: Rail, candidates: Occluders,
  start: Point, end: Point, opacity: number) {
  const dx = end.x - start.x, dy = end.y - start.y, length = Math.hypot(dx, dy);
  if (length < 1e-6) return;
  const ux = dx / length, uy = dy / length;
  const wire = paint.settings.style === "wireframe";
  const radius = rail.radius * Math.max(start.scale, end.scale);
  const line = paint.alpha && !wire ? paint.line : 0;
  function at(distance: number): Point {
    const t = distance / length;
    const scale = start.scale + t * (end.scale - start.scale);
    return { x: start.x + ux * distance, y: start.y + uy * distance, scale,
      depth: start.depth + (end.depth - start.depth) * t * end.scale / scale };
  }
  let from = 0, to = length;
  const blocked: [number, number][] = [];
  for (const ball of candidates(start, end, radius + 2 * line, rail.radius + line / Math.min(start.scale, end.scale))) {
    const p = ball.page;
    const x = p.x - start.x, y = p.y - start.y;
    const across = Math.max(0, Math.abs(x * uy - y * ux) - radius - line);
    if (across >= p.radius + line) continue;
    const along = x * ux + y * uy;
    const half = Math.sqrt((p.radius + line) ** 2 - across ** 2);
    const low = Math.max(0, along - half), high = Math.min(length, along + half);
    if (low >= high) continue;
    if (ball === a) from = high;
    else if (ball === b) to = low;
    else if (Math.min(at(low).depth, at(high).depth) - rail.radius <= p.depth + half / p.scale) {
      blocked.push([low, high]);
    }
  }
  const span = to - from;
  if (span <= 0) return;
  // Count in model space so foreshortening cannot rephase the pattern.
  const v = difference(b.point, a.point);
  const extent = Math.hypot(v.x, v.y, v.z) - a.page.radius / a.page.scale - b.page.radius / b.page.scale;
  const count = Math.max(1, Math.min(512, Math.round(extent / (4.8 * rail.radius) + 1e-9)));
  const pitch = span / count;
  blocked.sort((x, y) => x[0] - y[0]);
  function segment(i: number, low: number, high: number, suffix: string) {
    const p = at(low), q = at(high);
    const depth = (p.depth + q.depth) / 2;
    const ball = i < count / 2 ? a : b;
    const base = paint.base(ball.color, depth);
    const part = key + "-dash" + i + suffix;
    const alpha = opacity * Math.min(1, (high - low) / radius);
    if (wire) {
      wireSegment(paint, part, p, q, (p.scale + q.scale) * rail.radius, wireColor(ball, base), depth, alpha, false);
    } else {
      cylinder(paint, part, p, q, rail.radius, base, depth, alpha, { closed: true });
    }
  }
  let first = 0;
  for (let i = 0; i < count; i++) {
    let low = from + (i + 0.21) * pitch;
    const high = from + (i + 0.79) * pitch;
    while (first < blocked.length && blocked[first][1] <= low) first++;
    for (let j = first; j < blocked.length && blocked[j][0] < high; j++) {
      const [left, right] = blocked[j];
      if (left > low) segment(i, low, left, "-part" + j);
      low = Math.max(low, right);
    }
    if (low < high) segment(i, low, high, "");
  }
}

// Blend the cylinder into its end disc as its projected length vanishes.
function stickTilt(p: Point, q: Point) {
  const t = Math.hypot(q.x - p.x, q.y - p.y) / (0.8 * stickRadius * Math.max(p.scale, q.scale));
  return Math.min(1, t);
}

export function drawJoint(paint: Paint, key: string, ball: Ball, neighbors: Neighbors) {
  const covalent = (neighbors.get(ball) ?? []).filter(({ order }) =>
    ["single", "double", "triple", "aromatic"].includes(order));
  if (!covalent.length) return drawBall(paint, ball, key);
  const bonds = covalent.filter(({ other }) =>
    Math.hypot(other.page.x - ball.page.x, other.page.y - ball.page.y) >= 1e-6);
  if (!bonds.length) return drawBall(paint, ball, key, undefined, true);
  const multi = bonds[0];
  const p = ball.page, q = multi.other.page;
  const dx = q.x - p.x, dy = q.y - p.y, distance = Math.hypot(dx, dy);
  const tilt = stickTilt(p, q);
  if (bonds.length === 1 && tilt < 1) {
    const opacity = ball.opacity * Math.min(1, 2 * (1 - tilt));
    drawBall(paint, { ...ball, opacity }, key + "-end", undefined, true);
  }
  if (bonds.some(b => b.order === "single")) return;
  const d = Math.min(p.radius * 0.75, distance / 4) / distance;
  const end = { ...p, x: p.x + d * dx, y: p.y + d * dy };
  const start = bonds.length === 1 ? p : { ...p, x: p.x - d * dx, y: p.y - d * dy };
  cylinder(paint, key, start, end, stickRadius, paint.base(ball.color, p.depth), p.depth,
    ball.opacity * Math.min(1, 2 * tilt), { cap: bonds.length === 1 ? 1 : 0, closed: true });
}

export function drawRail(paint: Paint, key: string, a: Ball, b: Ball, rail: Rail, candidates: Occluders, neighbors: Neighbors) {
  const start = offset(a.point, rail.shift, 1), end = offset(b.point, rail.shift, 1);
  let opacity = Math.min(a.opacity, b.opacity);
  if (rail.dashed) {
    dashes(paint, key, a, b, rail, candidates, paint.camera.projectView(start), paint.camera.projectView(end), opacity);
    return;
  }
  if (paint.settings.style === "stick") {
    opacity *= Math.min(1, 2 * stickTilt(a.page, b.page));
    if (!opacity) return;
  }
  half(paint, key + "-a", a, rail, start, end, opacity, start.z <= end.z, candidates, b, neighbors);
  half(paint, key + "-b", b, rail, end, start, opacity, end.z < start.z, candidates, a, neighbors);
}
