// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import { formatNumber as fmt } from "../formatNumber";
import type { Ball } from "./balls";
import type { Paint } from "./paint";
import type { Neighbors } from "./rails";

const turn = 2 * Math.PI;

// From one side of a single stick round its atom to the other side.
export function joint(paint: Paint, ball: Ball, end: Ball, neighbors: Neighbors, side: number) {
  const { x, y, radius } = ball.page;
  const angle = (other: Ball) => Math.atan2(other.page.y - y, other.page.x - x);
  const axis = angle(end);
  const point = (a: number, r: number, overlap = 0) => {
    const px = x + r * Math.cos(a) - overlap * Math.sin(a);
    const py = y + r * Math.sin(a) + overlap * Math.cos(a);
    paint.include({ x: px, y: py }, paint.line + 0.001);
    return fmt(px) + " " + fmt(py);
  };
  const angles = [0];
  for (const { other, order } of neighbors.get(ball) ?? []) {
    if (order !== "single" || other === end || other.opacity < 1) continue;
    if (Math.hypot(other.page.x - x, other.page.y - y) < 4 * radius) return;
    angles.push(((angle(other) - axis) * side + turn) % turn);
  }
  if (angles.length === 1 || end.opacity < 1 || Math.hypot(end.page.x - x, end.page.y - y) < 4 * radius) return;
  angles.sort((a, b) => a - b);
  angles.push(turn);
  for (let i = 1; i < angles.length; i++) if (angles[i] - angles[i - 1] < 1) return;
  const left = angles[1], right = turn - angles[angles.length - 2];
  function border(gap: number, sign: number) {
    const a = axis + sign * gap / 2;
    const points: string[] = [];
    if (gap > Math.PI) {
      const steps = Math.ceil((gap - Math.PI) * 4);
      for (let i = 0; i < steps; i++) {
        points.push(point(axis + sign * (Math.PI + (gap - Math.PI) * i / steps) / 2, radius));
      }
    }
    const distance = radius / Math.sin(Math.min(Math.PI, gap) / 2);
    points.push(point(a, distance, sign * radius * 0.06), point(a, 0, sign * radius * 0.06));
    return points;
  }
  return border(left, side).concat(border(right, -side).reverse()).join("L");
}
