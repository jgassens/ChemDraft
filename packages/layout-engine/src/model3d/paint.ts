// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import type { LayoutBounds, LayoutPoint, PageSvgElementFragment as Shape, PageSvgFragment } from "../index";
import type { Ball } from "./balls";
import type { Model3DProjection } from "./projection";
import type { Model3DSettings, Model3DView } from "./types";

export function svg(key: string, tag: string, attrs: Shape["attrs"], children: PageSvgFragment[] = []): Shape {
  return { kind: "element", key, tag, attrs, children };
}

export function hex(rgb: number): string {
  return "#" + rgb.toString(16).padStart(6, "0");
}

export function mix(a: number, b: number, t: number): number {
  const channel = (shift: number) => Math.round(((a >> shift) & 255) * (1 - t) + ((b >> shift) & 255) * t);
  return (channel(16) << 16) | (channel(8) << 8) | channel(0);
}

// Keep the model subpath independent of the layout barrel.
function paperColor(view: Model3DView): number {
  const paper = typeof view?.paper === "string" ? view.paper.trim() : "";
  const color = paper.replace(/^#([\da-f])([\da-f])([\da-f])$/i, "#$1$1$2$2$3$3");
  if (/^#[\da-f]{6}$/i.test(color)) return parseInt(color.slice(1), 16);
  const rgb = paper.match(/^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*\d*(?:\.\d+)?)?\s*\)$/i);
  if (!rgb) return view?.dark ? 0x202428 : 0xffffff;
  const channel = (i: number) => Math.min(255, Math.round(Number(rgb[i])));
  return (channel(1) << 16) | (channel(2) << 8) | channel(3);
}

// Whether segment pq, widened by r, touches the box of half extents w and h around c.
function touches(p: LayoutPoint, q: LayoutPoint, r: number, c: LayoutPoint, w: number, h: number) {
  const ax = p.x - c.x, ay = p.y - c.y, dx = q.x - p.x, dy = q.y - p.y;
  function crosses(w: number, h: number) {
    let lo = 0, hi = 1;
    for (const [s, d, e] of [[ax, dx, w], [ay, dy, h]]) {
      if (!d) {
        if (Math.abs(s) > e) return false;
        continue;
      }
      const t = (-e - s) / d, u = (e - s) / d;
      lo = Math.max(lo, Math.min(t, u));
      hi = Math.min(hi, Math.max(t, u));
    }
    return lo <= hi;
  }
  if (crosses(w + r, h) || crosses(w, h + r)) return true;
  const span = dx * dx + dy * dy;
  for (const x of [-w, w]) for (const y of [-h, h]) {
    const t = span ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / span)) : 0;
    if (Math.hypot(ax + t * dx - x, ay + t * dy - y) < r) return true;
  }
  return false;
}

function gradientPrefix(id: string) {
  if (typeof id !== "string") return "_x";
  if (/^[a-z_][a-z0-9_.-]*$/i.test(id) && !id.startsWith("_x")) return id;
  return "_x" + id.replace(/./gs, c => c.charCodeAt(0).toString(16).padStart(4, "0"));
}

export function createPaint(camera: Model3DProjection, settings: Model3DSettings,
  view: Model3DView, idPrefix: string, outline: number) {
  const dark = view?.dark;
  const paper = paperColor(view);
  const card = dark ? mix(paper, 0xffffff, 0.08) : 0xf4f6f8;
  const edge = dark ? mix(paper, 0xffffff, 0.16) : 0xe3e7ea;
  const backdrop = settings.background === "card" ? card : paper;
  const glossy = settings.look === "glossy";
  const line = camera.units * 0.024;
  const rim = dark ? 0xe1e8ee : 0x1e2226;
  const alpha = glossy ? 0 : outline * (dark ? 0.55 : 0.85);
  const definitions: Shape[] = [];
  const contour: Shape[] = [];
  const layers: { depth: number; priority: number; shape: Shape }[] = [];
  // Pieces of each atom's own bond halves that sort nearer than the atom.
  const owned = new Map<Ball, { p: LayoutPoint; q: LayoutPoint; r: number; depth: number }[]>();
  // Charge halos lie under everything but the card, far to near; they widen the bounds, not the card.
  const halos: { depth: number; shapes: Shape[] }[] = [];
  const prefix = gradientPrefix(idPrefix);
  let haloLeft = Infinity, haloTop = Infinity, haloRight = -Infinity, haloBottom = -Infinity;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;

  function include(p: LayoutPoint, rx: number, ry = rx) {
    left = Math.min(left, p.x - rx);
    top = Math.min(top, p.y - ry);
    right = Math.max(right, p.x + rx);
    bottom = Math.max(bottom, p.y + ry);
  }

  function base(color: number, depth: number) {
    return mix(color, backdrop, settings.depthFade * Math.max(0, Math.min(1, (1 - depth / camera.reach) / 2)));
  }

  function gradient(radial: boolean, coords: Shape["attrs"], color: number, contrast = 1, bias = 1) {
    const id = prefix + "-g" + definitions.length;
    const stop = (offset: number, shade: number) => svg(id + "-" + offset, "stop", {
      offset, "stop-color": hex(mix(color, shade < 0 ? 0 : 0xffffff, Math.abs(shade) * contrast))
    });
    const stops = radial
      ? glossy ? [stop(0, 0.85), stop(0.18, 0.35), stop(0.75, 0), stop(1, -0.45)]
        : [stop(0, 0.45), stop(0.6, 0), stop(1, -0.18)]
      : glossy ? [stop(0, -0.45 + 0.05 * bias), stop(0.5 - 0.2 * bias, 0.55), stop(1, -0.45)]
        : [stop(0, -0.22 + 0.02 * bias), stop(0.5 - 0.1 * bias, 0.3), stop(1, -0.22)];
    definitions.push(svg(id, radial ? "radialGradient" : "linearGradient",
      { id, gradientUnits: "userSpaceOnUse", ...coords }, stops));
    return "url(#" + id + ")";
  }

  function add(shape: Shape, depth: number, priority: number, opacity: number) {
    if (opacity < 1) shape.attrs.opacity = opacity;
    layers.push({ shape, depth, priority });
  }

  function halo(shapes: Shape[], depth: number, p: LayoutPoint, r: number) {
    halos.push({ depth, shapes });
    haloLeft = Math.min(haloLeft, p.x - r);
    haloTop = Math.min(haloTop, p.y - r);
    haloRight = Math.max(haloRight, p.x + r);
    haloBottom = Math.max(haloBottom, p.y + r);
  }

  function own(ball: Ball | undefined, p: LayoutPoint, q: LayoutPoint, r: number, depth: number) {
    if (!ball || depth <= ball.page.depth) return;
    const pieces = owned.get(ball);
    if (pieces) pieces.push({ p, q, r, depth });
    else owned.set(ball, [{ p, q, r, depth }]);
  }

  // A label rises above the own pieces that touch its box, and no further.
  function above(ball: Ball, w: number, h: number, depth: number) {
    for (const piece of owned.get(ball) ?? []) {
      if (piece.depth > depth && touches(piece.p, piece.q, piece.r, ball.page, w, h)) depth = piece.depth;
    }
    return depth;
  }

  function finish() {
    const fragments: Shape[] = [];
    const bounds: LayoutBounds = { ...camera.origin, width: 0, height: 0 };
    if (left === Infinity) return { fragments, bounds };
    bounds.x = left;
    bounds.y = top;
    bounds.width = right - left;
    bounds.height = bottom - top;
    if (settings.background === "card") {
      const pad = 0.45 * camera.units;
      bounds.x -= pad;
      bounds.y -= pad;
      bounds.width += 2 * pad;
      bounds.height += 2 * pad;
      fragments.push(svg("card", "rect", {
        x: bounds.x + line / 2, y: bounds.y + line / 2, rx: pad * 0.75,
        width: bounds.width - line, height: bounds.height - line,
        fill: hex(card), stroke: hex(edge), "stroke-width": line
      }));
    }
    if (definitions.length) fragments.push(svg("defs", "defs", {}, definitions));
    halos.sort((a, b) => a.depth - b.depth);
    for (const { shapes } of halos) fragments.push(...shapes);
    if (halos.length) {
      const x = Math.min(bounds.x, haloLeft), y = Math.min(bounds.y, haloTop);
      bounds.width = Math.max(bounds.x + bounds.width, haloRight) - x;
      bounds.height = Math.max(bounds.y + bounds.height, haloBottom) - y;
      bounds.x = x;
      bounds.y = y;
    }
    if (contour.length) fragments.push(svg("rim", "g", { stroke: hex(rim), "stroke-width": line * 2,
      "stroke-linejoin": "round", fill: "none", opacity: alpha }, contour));
    layers.sort((a, b) => a.depth - b.depth || a.priority - b.priority);
    for (const layer of layers) fragments.push(layer.shape);
    return { fragments, bounds };
  }

  return { camera, settings, dark: !!dark, backdrop, line, rim: hex(rim), alpha, contour, include, base, gradient, add, halo, own, above, finish };
}

export type Paint = ReturnType<typeof createPaint>;
