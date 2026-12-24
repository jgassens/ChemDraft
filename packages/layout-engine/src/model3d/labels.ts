// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import { measureTextRun } from "../textMetrics";
import type { Ball } from "./balls";
import { hex, svg, type Paint } from "./paint";

function chargeText(charge = 0): string {
  if (!Number.isSafeInteger(charge) || !charge) return "";
  const count = Math.abs(charge);
  return (count === 1 ? "" : String(count).replace(/\d/g, digit => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(digit)]))
    + (charge > 0 ? "⁺" : "⁻");
}

export function drawLabel(paint: Paint, ball: Ball, key: string, depth = ball.page.depth) {
  const { atomLabels, style } = paint.settings;
  const { atom, page, color, opacity } = ball;
  if (!atom.element || atomLabels === "none" || (atomLabels === "heteroatoms" && (atom.element === "C" || atom.element === "H"))) return;
  const text = atom.element + chargeText(atom.formalCharge);
  const small = style === "stick" || style === "wireframe";
  const em = measureTextRun(text, { fontSizePx: 1, fontWeight: 700 });
  const size = Math.min(0.34 * page.scale, small ? Infinity : 1.55 * page.radius / Math.max(em, 1));
  const surface = small ? paint.backdrop : paint.base(color, page.depth);
  const bright = 0.299 * (surface >> 16) + 0.587 * ((surface >> 8) & 255) + 0.114 * (surface & 255) > 140;
  const halo = small ? 0.24 : 0.1;
  const shape = svg(key, "text", {
    x: page.x, y: page.y + 0.35 * size, "text-anchor": "middle", "font-family": "Arial, sans-serif",
    "font-weight": 700, "font-size": size, fill: bright ? "#101418" : "#ffffff",
    "paint-order": "stroke", stroke: small ? hex(surface) : bright ? "#ffffff" : "#101418",
    "stroke-width": size * halo, "stroke-linejoin": "round"
  }, [{ kind: "text", key: key + "-text", text }]);
  paint.include(page, size * (em / 2 + 0.25), size * 0.9);
  paint.add(shape, depth, 2, opacity);
}
