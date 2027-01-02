// Draws a live model into an SVG group in page units, touching only what changed between frames.
import type { PageSvgElementFragment, PageSvgFragment } from "@chemdraft/layout-engine";
import type { ProjectedModel3DAtom } from "@chemdraft/layout-engine/model3d";
import type { LiveCorner, LiveRect } from "./liveBox";
import type { LivePoint } from "./liveGeometry";

/** One frame of a live model, in page units. */
export interface LiveModel3dPicture {
  /** The model, as `layoutStoredModel3d` gives it. */
  model: readonly PageSvgElementFragment[];
  /** Where each drawn atom is, its id the index of the atom in the record (drawn atoms first, in the molecule's order). */
  atoms: readonly ProjectedModel3DAtom[];
  /** The box, while it shows; handles only while the model is selected. */
  box?: { rect: LiveRect; handles?: readonly { corner: LiveCorner; rect: LiveRect }[]; busy: boolean };
  /** The atom a press takes, or the held one: where it is drawn and how large. */
  lit?: { x: number; y: number; radius: number; held: boolean };
  /** From a held atom that can't follow to the pointer. */
  gap?: { from: LivePoint; to: LivePoint };
  /** The 3D editing try-out's marks. */
  edit?: LiveModel3dEditMarks;
}

/**
 * Where a click adds a carbon (the growth arrow), the bond a release would make, and the atoms lit with it; or a bond
 * a click takes (`lit`), in the lit ring's color.
 */
export interface LiveModel3dEditMarks {
  /** `dashed`: the Dative Bond tool's, a dashed line. */
  arrow?: { from: LivePoint; to: LivePoint; dashed?: true };
  bond?: { from: LivePoint; to: LivePoint; lit?: true };
  /** In place of the model's own lit ring. */
  rings?: readonly { x: number; y: number; radius: number; held: boolean }[];
  /**
   * What the Eraser's click takes: rings on its atoms and their hydrogens, and its bonds, in the color the flat drawing
   * lights what the eraser takes.
   */
  erase?: { rings: readonly { x: number; y: number; radius: number }[]; bonds: readonly { from: LivePoint; to: LivePoint }[] };
}

/** Where a live model draws; `createSvgLiveModel3dSurface` in the app, a recorder in tests. */
export interface LiveModel3dSurface {
  draw(picture: LiveModel3dPicture): void;
  clear(): void;
}

const NS = "http://www.w3.org/2000/svg";
/** The page draws the stored model with the same ids; these never meet it in one document. */
export const LIVE_ID_PREFIX = "live-";

interface Node { el: Element; tag: string; attrs: Record<string, string>; kids: Map<string, Node>; text?: string }

// Thousandths of a page unit: finer than any screen, and frames that move nothing write nothing.
const written = (name: string, value: unknown) => {
  if (typeof value === "number") return String(Math.round(value * 1000) / 1000);
  const text = String(value);
  if (name === "id") return LIVE_ID_PREFIX + text;
  return text.startsWith("url(#") ? `url(#${LIVE_ID_PREFIX}${text.slice(5)}` : text;
};

/**
 * A surface in `group`: the model, then the marks, then the box, each its own group. Marks and the box keep their
 * line widths in screen pixels at every zoom.
 */
export function createSvgLiveModel3dSurface(group: SVGGElement): LiveModel3dSurface {
  const document = group.ownerDocument;
  const make = (tag: string, attrs: Record<string, string> = {}) => {
    const el = document.createElementNS(NS, tag);
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    return el;
  };
  const modelGroup = make("g", { "data-live-model3d": "model", "pointer-events": "none" });
  const marks = make("g", { "data-live-model3d": "marks", fill: "none", "pointer-events": "none", "stroke-linecap": "round" });
  const box = make("g", { "data-live-model3d": "box", fill: "none", "pointer-events": "none" });
  const model: Node = { el: modelGroup, tag: "g", attrs: {}, kids: new Map() };
  let mounted = false;
  let lastMarks = "", lastBox = "";

  const mount = () => {
    if (mounted) return;
    group.append(modelGroup, marks, box);
    mounted = true;
  };
  return {
    draw(picture) {
      mount();
      paint(model, picture.model);
      const marksKey = JSON.stringify([picture.lit, picture.gap, picture.edit]);
      if (marksKey !== lastMarks) {
        lastMarks = marksKey;
        marks.replaceChildren(...markElements(picture, make));
      }
      const boxKey = JSON.stringify(picture.box);
      if (boxKey !== lastBox) {
        lastBox = boxKey;
        box.replaceChildren(...boxElements(picture, make));
      }
    },
    clear() {
      if (!mounted) return;
      modelGroup.replaceChildren();
      model.kids.clear();
      marks.replaceChildren();
      box.replaceChildren();
      modelGroup.remove();
      marks.remove();
      box.remove();
      mounted = false;
      lastMarks = lastBox = "";
    }
  };
}

type Make = (tag: string, attrs?: Record<string, string>) => Element;
const fixed = (value: number) => String(Math.round(value * 1000) / 1000);
const thin = { "vector-effect": "non-scaling-stroke" };

function markElements({ lit, gap, edit }: LiveModel3dPicture, make: Make): Element[] {
  const out: Element[] = edit ? editElements(edit, make) : [];
  if (gap) {
    const line = { x1: fixed(gap.from.x), y1: fixed(gap.from.y), x2: fixed(gap.to.x), y2: fixed(gap.to.y) };
    out.push(make("line", { ...line, ...thin, stroke: "#ffffff", "stroke-opacity": "0.7", "stroke-width": "3" }));
    out.push(make("line", { ...line, ...thin, stroke: "currentColor", "stroke-width": "1", "stroke-dasharray": "4 3",
      "data-live-model3d-gap": "true" }));
  }
  if (lit) {
    const ring = { cx: fixed(lit.x), cy: fixed(lit.y), r: fixed(lit.radius) };
    out.push(make("circle", { ...ring, ...thin, stroke: "#ffffff", "stroke-opacity": "0.7", "stroke-width": "3" }));
    out.push(make("circle", { ...ring, ...thin, stroke: lit.held ? "#f08a24" : "var(--cd-accent, #1d7f68)",
      "stroke-width": lit.held ? "2" : "1.5", "data-live-model3d-lit": lit.held ? "held" : "hover" }));
  }
  return out;
}

const HELD = "#f08a24";
const ACCENT = "var(--cd-accent, #1d7f68)";
/** What the flat drawing's eraser lights (`.native-atom-delete-hover`, `.native-bond-delete-hover`). */
const DANGER = "var(--cd-danger, #b3261e)";

/** In the lit ring's style: a white halo under each line, so that it shows on every look of the model. */
function editElements({ arrow, bond, rings, erase }: LiveModel3dEditMarks, make: Make): Element[] {
  const out: Element[] = [];
  const line = (from: LivePoint, to: LivePoint) => ({ x1: fixed(from.x), y1: fixed(from.y), x2: fixed(to.x), y2: fixed(to.y) });
  for (const each of erase?.bonds ?? []) {
    out.push(make("line", { ...line(each.from, each.to), ...thin, stroke: "#ffffff", "stroke-opacity": "0.7", "stroke-width": "5" }));
    out.push(make("line", { ...line(each.from, each.to), ...thin, stroke: DANGER, "stroke-width": "3", "data-live-model3d-erase": "bond" }));
  }
  for (const ring of erase?.rings ?? []) {
    const circle = { cx: fixed(ring.x), cy: fixed(ring.y), r: fixed(ring.radius) };
    out.push(make("circle", { ...circle, ...thin, stroke: "#ffffff", "stroke-opacity": "0.7", "stroke-width": "3" }));
    out.push(make("circle", { ...circle, ...thin, stroke: DANGER, "stroke-width": "1.5", "data-live-model3d-erase": "atom" }));
  }
  if (bond) {
    out.push(make("line", { ...line(bond.from, bond.to), ...thin, stroke: "#ffffff", "stroke-opacity": "0.7", "stroke-width": "5" }));
    out.push(make("line", { ...line(bond.from, bond.to), ...thin, stroke: bond.lit ? ACCENT : HELD, "stroke-width": "2.5",
      "data-live-model3d-bond": bond.lit ? "lit" : "true" }));
  }
  if (arrow) {
    const length = Math.hypot(arrow.to.x - arrow.from.x, arrow.to.y - arrow.from.y);
    if (length > 0) {
      // A head of a fifth of the arrow, drawn as two strokes so that it keeps its width in screen pixels.
      const [ux, uy] = [(arrow.to.x - arrow.from.x) / length, (arrow.to.y - arrow.from.y) / length];
      const head = length / 5;
      const wing = (side: number) => ({ x: arrow.to.x - head * (ux - side * 0.6 * uy), y: arrow.to.y - head * (uy + side * 0.6 * ux) });
      const d = `M${fixed(arrow.from.x)} ${fixed(arrow.from.y)}L${fixed(arrow.to.x)} ${fixed(arrow.to.y)}` +
        `M${fixed(wing(1).x)} ${fixed(wing(1).y)}L${fixed(arrow.to.x)} ${fixed(arrow.to.y)}L${fixed(wing(-1).x)} ${fixed(wing(-1).y)}`;
      out.push(make("path", { d, ...thin, stroke: "#ffffff", "stroke-opacity": "0.7", "stroke-width": "4", "stroke-linejoin": "round" }));
      out.push(make("path", { d, ...thin, stroke: ACCENT, "stroke-width": "1.5", "stroke-linejoin": "round", "data-live-model3d-arrow": "true",
        ...(arrow.dashed ? { "stroke-dasharray": "4 3", "data-live-model3d-dashed": "true" } : {}) }));
    }
  }
  for (const ring of rings ?? []) {
    const circle = { cx: fixed(ring.x), cy: fixed(ring.y), r: fixed(ring.radius) };
    out.push(make("circle", { ...circle, ...thin, stroke: "#ffffff", "stroke-opacity": "0.7", "stroke-width": "3" }));
    out.push(make("circle", { ...circle, ...thin, stroke: ring.held ? HELD : ACCENT, "stroke-width": ring.held ? "2" : "1.5",
      "data-live-model3d-lit": ring.held ? "held" : "hover" }));
  }
  return out;
}

function boxElements({ box }: LiveModel3dPicture, make: Make): Element[] {
  if (!box) return [];
  const rect = (r: LiveRect) => ({ x: fixed(r.x), y: fixed(r.y), width: fixed(r.width), height: fixed(r.height) });
  const out = [make("rect", { ...rect(box.rect), ...thin, stroke: "var(--cd-accent, #1d7f68)", "stroke-width": "1",
    "stroke-dasharray": box.busy ? "" : "4 3", "data-live-model3d-outline": "true" })];
  for (const handle of box.handles ?? []) {
    out.push(make("rect", { ...rect(handle.rect), ...thin, fill: "#ffffff", stroke: "var(--cd-accent, #1d7f68)", "stroke-width": "1",
      "data-live-model3d-handle": handle.corner }));
  }
  return out;
}

/** Writes `children` into `node`, keyed by fragment key, reusing every element whose key and tag stay. */
function paint(node: Node, children: readonly PageSvgFragment[]): void {
  const seen = new Set<string>();
  const order: Element[] = [];
  let text: string | undefined;
  for (const child of children) {
    if (child.kind === "text") {
      text = (text ?? "") + child.text;
      continue;
    }
    let kid = node.kids.get(child.key);
    if (kid && kid.tag !== child.tag) {
      kid.el.remove();
      kid = undefined;
    }
    if (!kid) {
      kid = { el: node.el.ownerDocument.createElementNS(NS, child.tag), tag: child.tag, attrs: {}, kids: new Map() };
      node.kids.set(child.key, kid);
    }
    seen.add(child.key);
    order.push(kid.el);
    for (const name in child.attrs) {
      const value = child.attrs[name];
      if (value === undefined) continue;
      const shown = written(name, value);
      if (kid.attrs[name] !== shown) kid.el.setAttribute(name, kid.attrs[name] = shown);
    }
    for (const name in kid.attrs) {
      if (child.attrs[name] === undefined) {
        kid.el.removeAttribute(name);
        delete kid.attrs[name];
      }
    }
    if (child.children.length || kid.kids.size || kid.text) paint(kid, child.children);
  }
  for (const [key, kid] of node.kids) {
    if (!seen.has(key)) {
      kid.el.remove();
      node.kids.delete(key);
    }
  }
  if (text !== undefined || node.text) {
    if (node.text !== text) node.el.textContent = node.text = text ?? "";
    return;
  }
  sort(node.el, order);
}

/** Puts the children in order, moving as few as possible: the longest run already in order stays. */
function sort(parent: Element, order: Element[]): void {
  const place = new Map<Element, number>();
  let i = 0, right = true;
  for (let el = parent.firstElementChild; el; el = el.nextElementSibling) {
    if (order[i] !== el) right = false;
    place.set(el, i++);
  }
  if (right && i === order.length) return;
  const tails: number[] = [];
  const before = new Int32Array(order.length).fill(-1);
  const at = order.map(el => place.get(el) ?? -1);
  at.forEach((p, k) => {
    if (p < 0) return;
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (at[tails[mid]!]! < p) lo = mid + 1;
      else hi = mid;
    }
    if (lo) before[k] = tails[lo - 1]!;
    tails[lo] = k;
  });
  const stay = new Set<number>();
  for (let k = tails.length ? tails[tails.length - 1]! : -1; k >= 0; k = before[k]!) stay.add(k);
  let after: Element | null = null;
  for (let k = order.length - 1; k >= 0; k--) {
    if (!stay.has(k)) parent.insertBefore(order[k]!, after);
    after = order[k]!;
  }
}
