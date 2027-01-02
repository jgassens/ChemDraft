import type { Ball } from "./balls";
import { element } from "./elements";
import { hex, svg, type Paint } from "./paint";

/** Width of the halo for one unit of charge, in Å, and the most units that widen it. */
const WIDTH_PER_CHARGE = 0.22;
const MOST_CHARGE = 4;
const STEPS = 3;
const STEP_OPACITY = 0.28;
const PLUS = { light: 0x1f5bff, dark: 0x6ba8ff };
const MINUS = { light: 0xff9900, dark: 0xffa838 };

/** The charge a halo shows: the whole one when the input names it, else the label's; none unless a nonzero whole number. */
function haloCharge({ atom }: Ball): number {
  const charge = atom.haloCharge ?? atom.formalCharge;
  return typeof charge === "number" && Number.isSafeInteger(charge) ? charge : 0;
}

/**
 * A see-through halo behind an atom's ball, in flat steps that are strongest at the ball's edge: blue for plus and
 * amber for minus, as wide as the charge (`WIDTH_PER_CHARGE` each, up to `MOST_CHARGE`). It lies under the whole
 * model, so it never covers an atom, a bond or a label, and it is no target: `atoms` does not know it.
 */
export function drawChargeHalo(paint: Paint, ball: Ball, key: string) {
  const charge = haloCharge(ball);
  if (!charge || paint.settings.chargeHalo === "off") return;
  const { x: cx, y: cy, depth, scale } = ball.page;
  const dark = paint.dark;
  // Stick and wireframe have almost no ball: the halo starts where the ball of ball-and-stick ends, in all three.
  const { style } = paint.settings;
  const start = style === "ball-stick" || style === "space-filling" ? ball.page.radius
    : element(ball.atom.element, "ball-stick", dark).radius * scale;
  const width = WIDTH_PER_CHARGE * Math.min(Math.abs(charge), MOST_CHARGE) * scale;
  const colors = charge > 0 ? PLUS : MINUS;
  const fill = hex(paint.base(dark ? colors.dark : colors.light, depth));
  const radii = Array.from({ length: STEPS }, (_, i) => start + width * (STEPS - i) / STEPS);
  const shapes = radii.map((r, i) => svg(key + "-" + (STEPS - i), "circle", { cx, cy, r, fill,
    opacity: STEP_OPACITY * ball.opacity }));
  paint.halo(shapes, depth, ball.page, radii[0]!);
}
