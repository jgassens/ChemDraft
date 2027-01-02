// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import { drawBall, type Ball } from "./balls";
import { drawChargeHalo } from "./chargeHalo";
import { contacts } from "./contact";
import { drawLabel } from "./labels";
import { element, isHydrogen } from "./elements";
import { occluders } from "./occlusion";
import { createPaint } from "./paint";
import { difference, length, offset, projection, validAtoms } from "./projection";
import { bondRails, type Neighbors } from "./rails";
import { cleanModel3DSettings, fraction } from "./settings";
import { drawJoint, drawRail } from "./sticks";
import type { Model3DAtom, Model3DBond, Model3DInput, Model3DLayout } from "./types";

function hydrogenParents(atoms: Map<string, Model3DAtom>, bonds: readonly Model3DBond[]) {
  const parents = new Map<string, Model3DAtom>();
  const rank = new Map([...atoms.keys()].map((id, i) => [id, i]));
  const choose = (h: Model3DAtom, candidate: Model3DAtom) => {
    const old = parents.get(h.id);
    const polar = (a: Model3DAtom) => ["N", "O", "S"].includes(a.element);
    if (!old || Number(polar(candidate)) > Number(polar(old))
      || (polar(candidate) === polar(old) && rank.get(candidate.id)! < rank.get(old.id)!)) parents.set(h.id, candidate);
  };
  for (const bond of bonds) {
    if (bond.order !== "single") continue;
    const a = atoms.get(bond.a), b = atoms.get(bond.b);
    if (a && b) {
      if (isHydrogen(a.element)) choose(a, b);
      if (isHydrogen(b.element)) choose(b, a);
    }
  }
  return parents;
}

export function layoutModel3D(input: Model3DInput): Model3DLayout {
  if (!input) return { fragments: [], atoms: [], bounds: { x: 0, y: 0, width: 0, height: 0 } };
  const { view, idPrefix } = input;
  const atoms = validAtoms(input.atoms);
  const bonds: Model3DBond[] = Array.isArray(input.bonds) ? input.bonds.filter(b => b && b.a !== b.b
    && ["single", "double", "triple", "aromatic", "hydrogen", "ionic", "dative"].includes(b.order)) : [];
  const settings = cleanModel3DSettings(input.settings);
  const solid = settings.style === "space-filling";
  const camera = projection(input, [...atoms.values()]);
  const m = fraction(input.morph, 1);
  const grown = m < 0.5 ? 4 * m ** 3 : 1 - 0.5 * Math.max(0, (0.9 - m) / 0.4) ** 3;
  const paint = createPaint(camera, settings, view, idPrefix, Math.max(0, 4 * m - 3));
  const parents = hydrogenParents(atoms, bonds);
  // Atoms the input already joins to their parent, by any order of bond.
  const joined = new Set<string>();
  for (const { a, b } of bonds) {
    if (atoms.get(a)?.parentAtomId === b) joined.add(a);
    if (atoms.get(b)?.parentAtomId === a) joined.add(b);
  }
  const balls = new Map<string, Ball>();
  for (const atom of atoms.values()) {
    const hydrogen = isHydrogen(atom.element);
    const parent = hydrogen && atom.parentAtomId !== undefined ? atoms.get(atom.parentAtomId) : undefined;
    if (hydrogen) {
      if (settings.hydrogens === "none" || (parent && !grown)) continue;
      const bonded = parent ?? parents.get(atom.id);
      if (settings.hydrogens === "polar" && (!bonded || !["N", "O", "S"].includes(bonded.element))) continue;
      if (parent && !joined.has(atom.id)) {
        bonds.push({ a: parent.id, b: atom.id, order: "single" });
        // Two H can name each other; this bond then serves both.
        if (parent.parentAtomId === atom.id) joined.add(parent.id);
      }
    }
    const physical = element(atom.element, settings.style, view?.dark);
    const { radius } = physical;
    // The simulated element's color would claim that an unknown stand-in is that element: it takes the paper's.
    const color = atom.neutral ? paint.backdrop : physical.color;
    let position = atom.position;
    let opacity = 1;
    if (parent) {
      const delta = difference(position, parent.position);
      const parentRadius = element(parent.element, settings.style, view?.dark).radius;
      const distance = length(delta);
      const exposed = distance * grown + radius - parentRadius;
      if (exposed <= 0) continue;
      if (grown < 1) {
        opacity = grown * Math.min(1, exposed / Math.min(radius, distance + radius - parentRadius));
        position = offset(parent.position, delta, grown);
      }
    }
    const point = camera.toView(position);
    const { x, y, depth, scale } = camera.projectView(point);
    const page = { x, y, depth, scale, id: atom.id, radius: radius * scale };
    balls.set(atom.id, { atom, point, page, color, opacity });
  }

  const neighbors: Neighbors = new Map();
  const visible = [...balls.values()];
  const sorted = visible.slice().sort((a, b) => a.page.depth - b.page.depth);
  if (!solid) {
    for (const ball of balls.values()) neighbors.set(ball, []);
    for (const { a, b, order } of bonds) {
      const start = balls.get(a), end = balls.get(b);
      if (!start || !end) continue;
      neighbors.get(start)?.push({ other: end, order });
      neighbors.get(end)?.push({ other: start, order });
    }
    if (settings.style === "wireframe") {
      for (const [ball, edges] of neighbors) {
        let connected = 0;
        for (const edge of edges) connected = Math.max(connected, edge.other.opacity);
        ball.page.radius *= 2 - connected;
      }
    }
    const candidates = occluders(sorted, camera);
    bonds.forEach(({ a, b, order }, index) => {
      const start = balls.get(a), end = balls.get(b);
      if (!start || !end) return;
      bondRails(paint, start, end, order, neighbors).forEach((rail, i) =>
        drawRail(paint, "bond-" + index + "-" + i, start, end, rail, candidates, neighbors));
    });
  }

  const surfaces = solid ? contacts(paint, visible) : undefined;
  const hidden = new Set<Ball>();
  for (let index = 0; index < visible.length; index++) {
    const ball = visible[index];
    const contact = surfaces?.[index];
    const key = "atom-" + index;
    if (contact === null || contact?.region === "") {
      hidden.add(ball);
      continue;
    }
    drawChargeHalo(paint, ball, key + "-charge");
    // Stick and wireframe have no ball to hollow out: a stand-in is its dashed bond halves and its label.
    const ballless = ball.atom.neutral && (settings.style === "stick" || settings.style === "wireframe");
    if (settings.style === "stick" && !ballless) drawJoint(paint, key, ball, neighbors);
    else if (!ballless) drawBall(paint, ball, key, contact);
    drawLabel(paint, ball, key + "-label", contact?.depth);
  }
  const projected = (hidden.size ? sorted.filter(ball => !hidden.has(ball)) : sorted).map(ball => ball.page);
  return { ...paint.finish(), atoms: projected };
}
