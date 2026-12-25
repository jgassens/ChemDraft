// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import { measureTextRun } from "../textMetrics";
import type { Ball } from "./balls";
import { isHydrogen } from "./elements";
import { hex, svg, type Paint } from "./paint";

function chargeText(charge = 0): string {
  if (!Number.isSafeInteger(charge) || !charge) return "";
  const count = Math.abs(charge);
  return (count === 1 ? "" : String(count).replace(/\d/g, digit => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(digit)]))
    + (charge > 0 ? "⁺" : "⁻");
}

// Relative luminance where black and white have equal contrast.
function prefersBlack(rgb: number) {
  function linear(shift: number) {
    const c = ((rgb >> shift) & 255) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }
  return 0.2126 * linear(16) + 0.7152 * linear(8) + 0.0722 * linear(0) > 0.179;
}

export function drawLabel(paint: Paint, ball: Ball, key: string, depth = ball.page.depth) {
  const { atomLabels, style } = paint.settings;
  const { atom, page, color, opacity } = ball;
  if (!atom.element || atomLabels === "none" || (atomLabels === "heteroatoms" && (atom.element === "C" || isHydrogen(atom.element)))) return;
  const text = atom.element + chargeText(atom.formalCharge);
  const small = style === "stick" || style === "wireframe";
  const em = measureTextRun(text, { fontSizePx: 1, fontWeight: 700 });
  const size = Math.min(0.34 * page.scale, small ? Infinity : 1.55 * page.radius / Math.max(em, 1));
  const lightPage = prefersBlack(paint.backdrop);
  const bright = small ? lightPage : prefersBlack(color);
  // Widen the contrasting halo where fading toward the page can obscure the text.
  const halo = small ? 0.24 : bright === lightPage ? 0.1 : 0.2;
  const shape = svg(key, "text", {
    x: page.x, y: page.y + 0.35 * size, "text-anchor": "middle", "font-family": "Arial, sans-serif",
    "font-weight": 700, "font-size": size, fill: bright ? "#000000" : "#ffffff",
    "paint-order": "stroke", stroke: small ? hex(paint.backdrop) : bright ? "#ffffff" : "#000000",
    "stroke-width": size * halo, "stroke-linejoin": "round"
  }, [{ kind: "text", key: key + "-text", text }]);
  const w = size * (em / 2 + 0.25), h = size * 0.9;
  paint.include(page, w, h);
  paint.add(shape, paint.above(ball, w, h, depth), 2, opacity);
}
