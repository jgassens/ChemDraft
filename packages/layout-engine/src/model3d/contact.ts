// Adapted from ReShiki models3d/contact.rs (6597dd4), MIT. See NOTICE.
import type { Ball } from "./balls";
import type { Paint } from "./paint";
import { difference } from "./projection";
import type { Model3DPoint as Point } from "./types";

const turn = 2 * Math.PI;
const epsilon = 1e-9;
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y + a.z * b.z;
const times = (p: Point, t: number) => ({ x: p.x * t, y: p.y * t, z: p.z * t });
const cross = (a: Point, b: Point) => ({
  x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x
});

// Relative to a sphere's centre, keep n · p >= h.
interface Plane {
  n: Point;
  h: number;
  outline: boolean;
}

interface Arc {
  start: Point;
  end: Point;
  move: string;
  curve: string;
}

interface Sphere {
  center: Point;
  radius: number;
  depth: number;
  planes: Plane[];
  hidden: boolean;
  fallback: boolean;
}

export interface Contact {
  depth: number;
  region: string;
  outline: string;
}

// Remove the angles where p cos(t) + q sin(t) < k.
function trim(spans: number[], p: number, q: number, k: number) {
  const amplitude = Math.sqrt(p * p + q * q);
  if (k <= -amplitude + epsilon) return;
  if (k >= amplitude) {
    spans.length = 0;
    return;
  }
  const mid = Math.atan2(-q, -p), half = Math.acos(-k / amplitude);
  const low = (mid - half + turn) % turn, high = low + 2 * half;
  for (let i = spans.length - 2; i >= 0; i -= 2) {
    const a = Math.max(spans[i], high - turn), b = spans[i + 1];
    if (a >= b || (a >= low && b <= high)) {
      if (i + 2 === spans.length) spans.length = i;
      else spans.splice(i, 2);
    } else if (a >= low) spans[i] = Math.max(a, high);
    else if (b <= high) {
      spans[i] = a;
      spans[i + 1] = Math.min(low, b);
    } else spans.splice(i, 2, a, low, high, b);
  }
}

function loops(arcs: Arc[]) {
  let path = "";
  while (arcs.length) {
    const first = arcs.pop()!;
    let end = first.end;
    path += first.move + first.curve;
    while (true) {
      const delta = difference(end, first.start);
      if (dot(delta, delta) < 1e-14) break;
      const index = arcs.findIndex(arc => {
        const d = difference(end, arc.start);
        return dot(d, d) < 1e-14;
      });
      if (index < 0) return undefined;
      const [next] = arcs.splice(index, 1);
      path += next.curve;
      end = next.end;
    }
  }
  return path;
}

const decimals = Array.from({ length: 1000 }, (_, i) => "." + String(i).padStart(3, "0"));

function coord(x: number) {
  if (Math.abs(x) > 1e12) return String(x);
  const n = Math.round(x * 1000);
  const whole = Math.trunc(Math.abs(n) / 1000);
  const fraction = Math.abs(n) - whole * 1000;
  return (n < 0 ? "-" : "") + whole + decimals[fraction];
}

function sample(c: Point, e: Point, f: Point, angle: number) {
  const u = Math.cos(angle), v = Math.sin(angle);
  return { x: c.x + e.x * u + f.x * v, y: c.y + e.y * u + f.y * v, z: c.z + e.z * u + f.z * v };
}

function xy(paint: Paint, x: number, y: number) {
  paint.include({ x, y }, paint.line + 0.001);
  return coord(x) + " " + coord(y);
}

function surface(paint: Paint, sphere: Sphere, strength: number): Contact | undefined {
  const { center, radius, depth, planes } = sphere;
  const { origin, units } = paint.camera;
  const arcs: Arc[] = [];
  let outline = "";
  for (const plane of planes) {
    const { n, h } = plane;
    const c = times(n, h);
    const r = Math.sqrt(Math.max(0, radius * radius - h * h));
    const axis = Math.abs(n.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    const u = cross(n, axis);
    const e = times(u, r / Math.sqrt(dot(u, u))), f = cross(n, e);
    const spans = [0, turn];
    for (const other of planes) {
      if (other === plane) continue;
      trim(spans, dot(e, other.n), dot(f, other.n), other.h - dot(c, other.n));
      if (!spans.length) break;
    }
    for (let i = 0; i < spans.length; i += 2) {
      const from = spans[i], to = spans[i + 1];
      if (to - from < epsilon) continue;
      // Project a rational quadratic, then match its tangents and midpoint with a cubic.
      const count = Math.ceil((to - from) * (strength * radius > 0.2 ? 8 : 4) / turn);
      const step = (to - from) / count;
      const w = Math.cos(step / 2);
      const start = sample(c, e, f, from);
      let end = start;
      let d0 = 1 - strength * (center.z + start.z);
      let x0 = origin.x + (center.x + start.x) * units / d0;
      let y0 = origin.y - (center.y + start.y) * units / d0;
      const move = "M" + xy(paint, x0, y0);
      let curve = "";
      for (let j = 1; j <= count; j++) {
        end = sample(c, e, f, from + j * step);
        const d1 = 1 - strength * (center.z + end.z);
        const x1 = origin.x + (center.x + end.x) * units / d1;
        const y1 = origin.y - (center.y + end.y) * units / d1;
        const mid = sample(c, e, f, from + (j - 0.5) * step);
        const d = w - strength * ((center.z + c.z) * w + mid.z - c.z);
        const x = origin.x * d + units * ((center.x + c.x) * w + mid.x - c.x);
        const y = origin.y * d - units * ((center.y + c.y) * w + mid.y - c.y);
        const k = 4 / (3 * (Math.sqrt(d0 * d1) + d));
        curve += "C" + xy(paint, x0 + k * (x - x0 * d), y0 + k * (y - y0 * d)) + " "
          + xy(paint, x1 + k * (x - x1 * d), y1 + k * (y - y1 * d)) + " " + xy(paint, x1, y1);
        d0 = d1;
        x0 = x1;
        y0 = y1;
      }
      arcs.push({ start, end, move, curve });
      if (plane.outline && paint.alpha) outline += move + curve;
    }
  }
  const region = loops(arcs);
  return region === undefined ? undefined : { depth, region, outline };
}

export function contacts(paint: Paint, balls: Ball[]) {
  const k = paint.camera.strength;
  const spheres: Sphere[] = balls.map(({ page, point: center }) => {
    const radius = page.radius / page.scale;
    // A sphere reaching the eye uses its ordinary projected disc.
    const fallback = k * (center.z + radius) >= 0.9 || k * center.z >= 0.5;
    const eye = { x: -k * center.x, y: -k * center.y, z: 1 - k * center.z };
    const inv = fallback ? 0 : 1 / Math.sqrt(dot(eye, eye));
    const rim = { n: times(eye, inv), h: radius * radius * k * inv, outline: true };
    // Sort by squared tangent distance to the eye, dropping the common term.
    const depth = center.z - k * (dot(center, center) - radius * radius) / 2;
    return { center, radius, depth, planes: [rim], hidden: false, fallback };
  });
  for (let i = 0; i < spheres.length; i++) {
    const a = spheres[i];
    if (a.fallback) continue;
    for (let j = i + 1; j < spheres.length; j++) {
      const b = spheres[j];
      const sum = a.radius + b.radius;
      if (b.fallback || Math.abs(a.center.x - b.center.x) >= sum) continue;
      if (Math.abs(a.center.y - b.center.y) >= sum || Math.abs(a.center.z - b.center.z) >= sum) continue;
      const ab = difference(b.center, a.center), square = dot(ab, ab);
      if (square >= sum * sum) continue;
      const d = Math.sqrt(square);
      const cutA = balls[i].opacity <= balls[j].opacity;
      const cutB = balls[j].opacity <= balls[i].opacity;
      if (d <= Math.abs(a.radius - b.radius) + epsilon) {
        if (a.radius <= b.radius && cutA) a.hidden = true;
        else if (b.radius <= a.radius && cutB) b.hidden = true;
        continue;
      }
      const h = (square + a.radius * a.radius - b.radius * b.radius) / (2 * d);
      if (cutA) a.planes.push({ n: times(ab, -1 / d), h: -h, outline: cutB && a.depth > b.depth });
      if (cutB) b.planes.push({ n: times(ab, 1 / d), h: h - d, outline: cutA && a.depth <= b.depth });
    }
  }
  return spheres.map(s => s.hidden ? null : s.fallback ? undefined : surface(paint, s, k));
}
