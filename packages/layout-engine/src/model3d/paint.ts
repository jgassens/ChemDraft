// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import type { LayoutBounds, LayoutPoint, PageSvgElementFragment as Shape, PageSvgFragment } from "../index";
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
  const underlay: { depth: number; shape: Shape }[] = [];
  const prefix = gradientPrefix(idPrefix);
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
    if (contour.length) fragments.push(svg("rim", "g", { stroke: hex(rim), "stroke-width": line * 2,
      "stroke-linejoin": "round", fill: "none", opacity: alpha }, contour));
    if (underlay.length) {
      underlay.sort((a, b) => a.depth - b.depth);
      for (const layer of underlay) fragments.push(layer.shape);
    }
    layers.sort((a, b) => a.depth - b.depth || a.priority - b.priority);
    for (const layer of layers) fragments.push(layer.shape);
    return { fragments, bounds };
  }

  return { camera, settings, backdrop, line, rim: hex(rim), alpha, contour, include, base, gradient, add, underlay, finish };
}

export type Paint = ReturnType<typeof createPaint>;
