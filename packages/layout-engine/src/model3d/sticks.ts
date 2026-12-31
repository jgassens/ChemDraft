// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import { formatNumber as fmt } from "../formatNumber";
import { drawBall, drawStandInDash, drawStandInHalf, standInDashPitch, wireColor, type Ball } from "./balls";
import { element, stickRadius } from "./elements";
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
  const light = (0.38 * dy - 0.42 * dx) / distance;
  const side = light < 0 ? -1 : 1;
  return { nx: -dy / distance * side, ny: dx / distance * side, bias: Math.min(1, 5 * Math.abs(light)) };
}

function cylinder(paint: Paint, key: string, a: Point, b: Point, radius: number,
  color: number, depth: number, opacity: number, options: {
    outer?: Model3DPoint; owner?: Ball;
    cap?: number; split?: boolean; closed?: boolean;
  }) {
  const { cap, split, closed } = options;
  const dx = b.x - a.x, dy = b.y - a.y, distance = Math.hypot(dx, dy);
  if (distance < 1e-6) return;
  const { nx, ny, bias } = litNormal(dx, dy, distance);
  const r = radius * a.scale, s = radius * b.scale;
  const x1 = b.x + nx * s, y1 = b.y + ny * s, x2 = b.x - nx * s, y2 = b.y - ny * s;
  // The open end at the color seam gets no transverse stroke.
  const left = "M" + xy(x1, y1) + "L" + xy(a.x + nx * r, a.y + ny * r);
  const right = xy(a.x - nx * r, a.y - ny * r) + "L" + xy(x2, y2);
  let join = "L";
  if (cap) {
    const k = 0.552285;
    const back = r * cap / distance;
    const tip = (along: number, across: number) => {
      const x = a.x - dx * back * along + nx * r * across;
      const y = a.y - dy * back * along + ny * r * across;
      return xy(x, y);
    };
    join = "C" + tip(k, 1) + " " + tip(1, k) + " " + tip(1, 0) + "C" + tip(1, -k) + " " + tip(k, -1) + " ";
  }
  const d = left + join + right + (closed ? "Z" : "");
  const fill = paint.gradient(false, { x1, y1, x2, y2 }, color, 1, bias);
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
  paint.own(options.owner, a, b, Math.max(r, s) + line / 2, depth);
  paint.add(path, depth, 0, opacity);
}

function wireSegment(paint: Paint, key: string, p: Point, q: Point, width: number,
  color: number, depth: number, opacity: number, round: boolean, owner?: Ball) {
  const dx = q.x - p.x, dy = q.y - p.y, r = width / 2;
  const { nx, ny, bias } = litNormal(dx, dy, Math.max(1e-6, Math.hypot(dx, dy)));
  const stroke = paint.settings.look === "glossy" ? paint.gradient(false, {
    x1: p.x + nx * r, y1: p.y + ny * r, x2: p.x - nx * r, y2: p.y - ny * r
  }, color, 0.4, bias) : hex(color);
  paint.add(svg(key, "line", { x1: p.x, y1: p.y, x2: q.x, y2: q.y,
    stroke, "stroke-width": width, "stroke-linecap": round ? "round" : "butt" }), depth, 0, opacity);
  paint.include(p, r);
  paint.include(q, r);
  paint.own(owner, p, q, r, depth);
}

function half(paint: Paint, key: string, ball: Ball, rail: Rail, start: Model3DPoint, end: Model3DPoint,
  opacity: number, first: boolean, candidates: Occluders, other: Ball, neighbors: Neighbors, behind = false) {
  const { camera, settings: { style } } = paint;
  const v = difference(end, start);
  const distance = length(v);
  if (distance < 1e-6) return;
  let from = 0;
  let cap = style === "stick" ? 1 : 0;
  const rise = v.z * 0.25 + rail.shift.z;
  const front = style === "ball-stick" && !behind && rise > 0.025;
  if (front) {
    // Crossfade the exposed cap over the rail beneath the rim.
    const weight = Math.min(1, (rise - 0.025) / 0.05);
    if (weight < 1) {
      half(paint, key + "-back", ball, rail, start, end, opacity * (1 - weight * weight),
        first, candidates, other, neighbors, true);
      opacity *= weight * (2 - weight);
    }
    // A stick pointing forward emerges on the visible face of its ball.
    const r = ball.page.radius / ball.page.scale;
    from = Math.sqrt(Math.max(0, r * r - length(rail.shift) ** 2 - rail.radius ** 2)) / distance;
    cap = Math.abs(v.z) / distance;
  }
  if (from >= 0.5) return;
  const a = camera.projectView(offset(start, v, from));
  const b = camera.projectView(offset(start, v, 0.5));
  // An offset rail can be nearer than the center of its own ball but behind its surface.
  const multiple = style === "stick" && rail.radius < stickRadius;
  const sortDepth = (z: number) => style === "ball-stick" && !front ? Math.min(z, ball.page.depth) : z;
  const depth = sortDepth((a.depth + b.depth) / 2);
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
  if (ball.atom.neutral) {
    standInPieces(paint, key, ball, a, b, cuts.map(t => camera.projectView(offset(start, v, t))),
      rail.radius * (a.scale + b.scale), sortDepth, opacity);
    return;
  }
  const base = paint.base(ball.color, depth);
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
    if (!last && (Math.hypot(next.x - prev.x, next.y - prev.y) < 1e-6
      || Math.hypot(next.x - b.x, next.y - b.y) < 1e-6)) continue;
    const part = last ? key : key + "-part" + i;
    const z = sortDepth((prev.depth + next.depth) / 2);
    if (wire) {
      wireSegment(paint, part, prev, next, width, wireColor(ball, base), z, opacity, true, ball);
    } else {
      // Overlap the first half under its mate to hide the antialiasing seam.
      const overlap = last && first ? opacity * Math.min(0.05, rail.radius / distance, Math.abs(v.z)) : 0;
      let tip = overlap ? camera.projectView(offset(start, v, 0.5 + overlap)) : next;
      // A depth split can fall on a joint, where two butted stick pieces would let paper through.
      if (!last && style === "stick") {
        const past = opacity * 0.25 * rail.radius * next.scale / Math.hypot(b.x - next.x, b.y - next.y);
        tip = camera.projectView(offset(start, v, cuts[i] + (0.5 - cuts[i]) * Math.min(1, past)));
      }
      let layer = z;
      if (multiple && prev === a) {
        // Both rails enter under the same joint.
        layer = Math.min(layer, ball.page.depth);
        for (const { other, order } of neighbors.get(ball) ?? []) {
          if (order === "single") layer = Math.min(layer, ball.page.depth + (other.page.depth - ball.page.depth) / 4 - 0.001);
        }
      }
      cylinder(paint, part, prev, tip, rail.radius, base, layer, opacity, {
        cap: prev === a ? cap : 0, split: prev !== a, outer: rail.outer, owner: ball
      });
    }
    prev = next;
  }
}

/**
 * A stand-in's dashed half, cut where the other halves are so that each piece sorts by its own depth. Each cut moves to
 * the nearest dash boundary counted from the middle, so every piece starts its pattern there and the dashes run on
 * across the pieces with no dash offset (which the PDF converter would round).
 */
function standInPieces(paint: Paint, key: string, ball: Ball, a: Point, b: Point, cutPoints: readonly Point[],
  width: number, sortDepth: (z: number) => number, opacity: number) {
  const total = Math.hypot(a.x - b.x, a.y - b.y);
  if (total < 1e-6) return;
  const pitch = standInDashPitch(paint, width);
  const stops = [...new Set(cutPoints.map(point => Math.round(Math.hypot(point.x - b.x, point.y - b.y) / pitch) * pitch))]
    .filter(stop => stop > 1e-6 && stop < total - 1e-6).sort((x, y) => x - y);
  // From the middle outward; depth taken along the screen line, which is as straight as the bond.
  const at = (distance: number): Point => {
    const t = distance / total;
    return { x: b.x + (a.x - b.x) * t, y: b.y + (a.y - b.y) * t, scale: b.scale + (a.scale - b.scale) * t,
      depth: b.depth + (a.depth - b.depth) * t };
  };
  let near = 0;
  [...stops, total].forEach((far, index) => {
    const p = at(far), q = at(near);
    drawStandInHalf(paint, index === 0 ? key : key + "-part" + index, ball, p, q, width, sortDepth((p.depth + q.depth) / 2), opacity);
    near = far;
  });
}

/**
 * The depth of the point a fraction `t` of the way from `a` to `b` on the screen. With perspective the near half of a bond
 * is drawn longer than the far half, so the depth is not straight along the screen line: a depth is along the bond in
 * space, and the screen fraction maps to it through the two scales.
 */
export function depthAlongBond(a: { depth: number; scale: number }, b: { depth: number; scale: number }, t: number): number {
  const scale = a.scale + t * (b.scale - a.scale);
  return a.depth + (b.depth - a.depth) * t * b.scale / scale;
}

function dashes(paint: Paint, key: string, a: Ball, b: Ball, rail: Rail, candidates: Occluders,
  start: Point, end: Point, opacity: number) {
  const dx = end.x - start.x, dy = end.y - start.y, length = Math.hypot(dx, dy);
  if (length < 1e-6) return;
  const ux = dx / length, uy = dy / length;
  const wire = paint.settings.style === "wireframe";
  const radius = rail.radius * Math.max(start.scale, end.scale);
  const line = !wire && paint.settings.look === "flat" ? paint.line : 0;
  function at(distance: number): Point {
    const t = distance / length;
    const scale = start.scale + t * (end.scale - start.scale);
    return { x: start.x + ux * distance, y: start.y + uy * distance, scale, depth: depthAlongBond(start, end, t) };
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
    else {
      // Intersect the sloping dash with the front hemisphere along this chord.
      const clearance = (x: number) => (at(x).depth - p.depth) * p.scale
        - Math.sqrt(Math.max(0, half * half - (x - along) ** 2));
      const left = clearance(low), right = clearance(high);
      if (left <= 0 && right <= 0) {
        blocked.push([low, high]);
        continue;
      }
      if (Math.min(at(low).depth, at(high).depth) > p.depth + half / p.scale) continue;
      let lo = low, hi = high;
      for (let i = 0; i < 24; i++) {
        const mid = (lo + hi) / 2;
        const slope = (end.depth - start.depth) * start.scale * end.scale * p.scale / (length * at(mid).scale ** 2);
        const chord = Math.sqrt(Math.max(0, half * half - (mid - along) ** 2));
        if (slope * chord + mid - along > 0) hi = mid;
        else lo = mid;
      }
      const inside = left <= 0 ? low : right <= 0 ? high : (lo + hi) / 2;
      if (clearance(inside) > 0) continue;
      function boundary(outside: number) {
        let hidden = inside;
        for (let i = 0; i < 24; i++) {
          const mid = (hidden + outside) / 2;
          if (clearance(mid) <= 0) hidden = mid;
          else outside = mid;
        }
        return hidden;
      }
      blocked.push([left <= 0 ? low : boundary(low), right <= 0 ? high : boundary(high)]);
    }
  }
  const span = to - from;
  if (span <= 0) return;
  // Count at full growth, before projection and wire endpoint scaling.
  const v = difference(b.atom.position, a.atom.position);
  const radiusAtRest = (ball: Ball) => element(ball.atom.element, paint.settings.style, false).radius;
  const extent = Math.hypot(v.x, v.y, v.z) - radiusAtRest(a) - radiusAtRest(b);
  const count = Math.max(1, Math.min(512, Math.round(extent / (4.8 * rail.radius) + 1e-9)));
  const pitch = span / count;
  blocked.sort((x, y) => x[0] - y[0]);
  function segment(i: number, low: number, high: number, suffix: string) {
    const p = at(low), q = at(high);
    const depth = (p.depth + q.depth) / 2;
    const ball = i < count / 2 ? a : b;
    if (ball.atom.neutral) {
      drawStandInDash(paint, key + "-dash" + i + suffix, ball, p, q, (p.scale + q.scale) * rail.radius, depth,
        opacity * Math.min(1, (high - low) / radius));
      return;
    }
    const base = paint.base(ball.color, depth);
    const part = key + "-dash" + i + suffix;
    const alpha = opacity * Math.min(1, (high - low) / radius);
    if (wire) {
      wireSegment(paint, part, p, q, (p.scale + q.scale) * rail.radius, wireColor(ball, base), depth, alpha, false, ball);
    } else {
      cylinder(paint, part, p, q, rail.radius, base, depth, alpha, { closed: true, owner: ball });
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
// Bonds and their joints share this one fade, so a joint knows what a bond still covers.
function stickTilt(p: Point, q: Point) {
  return Math.hypot(q.x - p.x, q.y - p.y) / (0.8 * stickRadius * Math.max(p.scale, q.scale));
}

const stickFade = (p: Point, q: Point) => Math.min(1, 2 * stickTilt(p, q));

// The share of a ball or stub still needed over what already covers a joint. Two partial
// pieces do not add up to one, so it holds on late: together they stay above 1 - 1/24.
const needed = (covered: number) => Math.min(1, 6 * (1 - covered));

export function drawJoint(paint: Paint, key: string, ball: Ball, neighbors: Neighbors) {
  const p = ball.page;
  // How strongly each bond is drawn here, as a share of the atom's own opacity.
  const bonds = (neighbors.get(ball) ?? []).filter(({ order }) => ["single", "double", "triple", "aromatic"].includes(order))
    .map(({ other, order }) => ({ q: other.page, single: order === "single",
      shows: Math.min(1, other.opacity / ball.opacity) * stickFade(p, other.page) }));
  const strongest = (list: typeof bonds) => Math.max(0, ...list.map(b => b.shows));
  // The ball also leaves slowly as the longest bond tips out, or it flickers in a drag. That fade by tilt
  // ignores how faint a growing H's bond is, so the cover it still needs stays the lower bound.
  const tilt = Math.max(0, ...bonds.map(b => stickTilt(p, b.q)));
  const opacity = ball.opacity * Math.max(needed(strongest(bonds)), Math.min(1, 2 * (1 - tilt)));
  if (opacity > 0) drawBall(paint, { ...ball, opacity }, key);
  // A single bond runs through the center and is its own stub. Double and triple rails pass beside it.
  const open = needed(strongest(bonds.filter(b => b.single)));
  // One stub toward each bond. Following only the longest would jump when two look equally long.
  bonds.forEach(({ q, single, shows }, i) => {
    const opacity = ball.opacity * shows * open;
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    if (single || !opacity) return;
    // A quarter of the bond, but across the center even when the bond is only a pixel or two long.
    const d = Math.min(p.radius * 0.75, Math.max(length / 4, Math.min(length, p.radius / 4))) / length;
    const end = { ...p, x: p.x + d * (q.x - p.x), y: p.y + d * (q.y - p.y) };
    cylinder(paint, key + "-" + i, p, end, stickRadius, paint.base(ball.color, p.depth), p.depth,
      opacity, { cap: 1, closed: true, owner: ball });
  });
}

export function drawRail(paint: Paint, key: string, a: Ball, b: Ball, rail: Rail, candidates: Occluders, neighbors: Neighbors) {
  const start = offset(a.point, rail.shift, 1), end = offset(b.point, rail.shift, 1);
  let opacity = Math.min(a.opacity, b.opacity);
  if (rail.dashed) {
    dashes(paint, key, a, b, rail, candidates, paint.camera.projectView(start), paint.camera.projectView(end), opacity);
    return;
  }
  if (paint.settings.style === "stick") {
    opacity *= stickFade(a.page, b.page);
    if (!opacity) return;
  }
  half(paint, key + "-a", a, rail, start, end, opacity, start.z <= end.z, candidates, b, neighbors);
  half(paint, key + "-b", b, rail, end, start, opacity, end.z < start.z, candidates, a, neighbors);
}
