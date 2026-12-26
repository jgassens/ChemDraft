// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import { ATOM_LABEL_CHARGE_SIGN_SCALE, atomLabelChargeSignRaiseEm } from "../chargeSign";
import { measureTextRun, nativeTextScriptFontScale } from "../textMetrics";
import type { Ball } from "./balls";
import { isHydrogen } from "./elements";
import { hex, svg, type Paint } from "./paint";

// Plain characters, raised: the superscript characters fall back to another font.
function chargeText(charge = 0): string {
  if (!Number.isSafeInteger(charge) || !charge) return "";
  const count = Math.abs(charge);
  return (count === 1 ? "" : String(count)) + (charge > 0 ? "+" : "-");
}

// Relative luminance where black and white have equal contrast.
function prefersBlack(rgb: number) {
  function linear(shift: number) {
    const c = ((rgb >> shift) & 255) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }
  return 0.2126 * linear(16) + 0.7152 * linear(8) + 0.0722 * linear(0) > 0.179;
}

interface StandInRun {
  text: string;
  script: "normal" | "subscript" | "superscript";
  charge: boolean;
}

/** The drawing's plain characters, with the counts and signs the model's label code can set as scripts. */
function standInRuns(label: string): StandInRun[] {
  const runs: StandInRun[] = [];
  for (const text of label) {
    const script = /\d/.test(text) ? "subscript" : /[+\-\u2212]/.test(text) ? "superscript" : "normal";
    const charge = script === "superscript";
    const previous = runs.at(-1);
    if (previous?.script === script) previous.text += text;
    else runs.push({ text, script, charge });
  }
  // Leading digits are a mass number, as the drawing's label parser treats them.
  if (runs.length > 1 && runs[0]!.script === "subscript") {
    runs[0]!.script = "superscript";
    runs[0]!.charge = false;
  }
  return runs;
}

function drawStandInLabel(paint: Paint, ball: Ball, key: string, depth: number) {
  const label = ball.atom.label!;
  if (!label) return;
  const runs = standInRuns(label);
  const { style } = paint.settings;
  const { page, color, opacity } = ball;
  const small = style === "stick" || style === "wireframe";
  const scaleOf = (run: StandInRun) => run.charge ? ATOM_LABEL_CHARGE_SIGN_SCALE
    : run.script === "normal" ? 1 : run.script === "superscript" ? 0.88 : nativeTextScriptFontScale;
  const width = (run: StandInRun) => measureTextRun(run.text, { fontSizePx: 1, fontWeight: 700 }) * scaleOf(run);
  const em = runs.reduce((sum, run) => sum + width(run), 0);
  if (!(em > 0)) return;
  const size = Math.min(0.34 * page.scale, small ? Infinity : 1.55 * page.radius / Math.max(em, 1));
  const lightPage = prefersBlack(paint.backdrop);
  const bright = small ? lightPage : prefersBlack(color);
  const halo = small ? 0.24 : bright === lightPage ? 0.1 : 0.2;
  const haloColor = small ? hex(paint.backdrop) : bright ? "#ffffff" : "#000000";
  const baseline = page.y + 0.35 * size;
  let left = page.x - size * em / 2;
  const placed = runs.map((run, index) => {
    const runSize = size * scaleOf(run);
    const advance = size * width(run);
    const y = run.charge ? baseline - size * atomLabelChargeSignRaiseEm(run.text)
      : baseline + (run.script === "subscript" ? 0.34 : run.script === "superscript" ? -0.42 : 0) * size;
    const placed = { run, index, x: left + advance / 2, y, size: runSize };
    left += advance;
    return placed;
  });
  const texts = (part: "halo" | "ink", paintAttrs: Record<string, string | number>) => placed.map(({ run, index, x, y, size: runSize }) =>
    svg(`${key}-${part}-${index}`, "text", {
      x, y, "text-anchor": "middle", "font-family": "Arial, sans-serif",
      "font-weight": 700, "font-size": runSize, ...paintAttrs
    }, [{ kind: "text", key: `${key}-${part}-${index}-text`, text: run.text }]));
  const shape = svg(key, "g", {}, [
    ...texts("halo", { fill: haloColor, stroke: haloColor, "stroke-width": size * halo, "stroke-linejoin": "round" }),
    ...texts("ink", { fill: bright ? "#000000" : "#ffffff" })
  ]);
  // The lowered count reaches farther than an element label; reserve its halo too.
  const w = size * (em / 2 + 0.25), h = size * 1.7;
  paint.include(page, w, h);
  paint.add(shape, paint.above(ball, w, h, depth), 2, opacity);
}

export function drawLabel(paint: Paint, ball: Ball, key: string, depth = ball.page.depth) {
  if (ball.atom.label !== undefined) {
    drawStandInLabel(paint, ball, key, depth);
    return;
  }
  const { atomLabels, style } = paint.settings;
  const { atom, page, color, opacity } = ball;
  if (!atom.element || atomLabels === "none" || (atomLabels === "heteroatoms" && (atom.element === "C" || isHydrogen(atom.element)))) return;
  const charge = chargeText(atom.formalCharge);
  const small = style === "stick" || style === "wireframe";
  const width = (text: string) => measureTextRun(text, { fontSizePx: 1, fontWeight: 700 });
  const symbolEm = width(atom.element), chargeEm = charge ? ATOM_LABEL_CHARGE_SIGN_SCALE * width(charge) : 0;
  const em = symbolEm + chargeEm;
  const size = Math.min(0.34 * page.scale, small ? Infinity : 1.55 * page.radius / Math.max(em, 1));
  const lightPage = prefersBlack(paint.backdrop);
  const bright = small ? lightPage : prefersBlack(color);
  // Widen the contrasting halo where fading toward the page can obscure the text.
  const halo = small ? 0.24 : bright === lightPage ? 0.1 : 0.2;
  const haloColor = small ? hex(paint.backdrop) : bright ? "#ffffff" : "#000000";
  const baseline = page.y + 0.35 * size;
  const runs = [{ name: "symbol", text: atom.element, x: page.x - size * chargeEm / 2, y: baseline, size }];
  if (charge) runs.push({ name: "charge", text: charge, x: page.x + size * symbolEm / 2,
    y: baseline - size * atomLabelChargeSignRaiseEm(charge), size: size * ATOM_LABEL_CHARGE_SIGN_SCALE });
  // The halo is a text of its own below the letter: some programs ignore `paint-order` and paint it over.
  const texts = (part: "halo" | "ink", paintAttrs: Record<string, string | number>) => runs.map(run =>
    svg(`${key}-${part}-${run.name}`, "text", {
      x: run.x, y: run.y, "text-anchor": "middle", "font-family": "Arial, sans-serif",
      "font-weight": 700, "font-size": run.size, ...paintAttrs
    }, [{ kind: "text", key: `${key}-${part}-${run.name}-text`, text: run.text }]));
  const shape = svg(key, "g", {}, [
    ...texts("halo", { fill: haloColor, stroke: haloColor, "stroke-width": size * halo, "stroke-linejoin": "round" }),
    ...texts("ink", { fill: bright ? "#000000" : "#ffffff" })
  ]);
  const w = size * (em / 2 + 0.25), h = size * 0.9;
  paint.include(page, w, h);
  paint.add(shape, paint.above(ball, w, h, depth), 2, opacity);
}
