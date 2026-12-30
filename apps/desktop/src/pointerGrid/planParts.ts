/**
 * Names the part of the drawing plan under a page point, from the plan's own geometry. No resolver of the
 * app is called here: this is the yardstick the app's hover and press answers are measured against.
 *
 * Two answers per point:
 *
 * - `plan` (the catcher): the fragment a browser would deliver the pointer event to. Only elements the stylesheet lets
 *   take pointer events count (App.css): the atom catchers (`circle`/`rect.native-atom-hit-target`, pointer-events all,
 *   which takes their 1 px stroke too), the bond catchers (`line.native-bond-hit-target`, pointer-events stroke, a
 *   non-scaling 20 px stroke = `BOND_HIT_CATCHER_STROKE_PX`, butt caps), the ring catchers
 *   (`path.native-molecule-ring-hit-target`, only while the ring inspector is open), and the surfaces of non-molecule
 *   objects: a text's glyph cells; an electron mark's painted ink, above its transparent grab area; an arrow's painted
 *   head and shaft, above its wider transparent catcher. Labels (`.native-atom-label`), bond ink (`.native-bond-line`),
 *   carbon junctions and the molecule wrapper (`.document-object-overlay`) take none. The topmost containing element
 *   wins: objects in page order (each object's layer is its z-index), and within a molecule the plan's fragment order
 *   (later paints over earlier). Nothing hit: `blank` (the page).
 * - `ink` (the visible part): the topmost drawn mark at the point, as the user sees it: label runs (their ink boxes
 *   from `atomLabelInkBoxes`, named `label-run`, `digit` for a run of digits only, `sign` for the charge run), bond ink
 *   lines (their own stroke width; a hashed bond's
 *   hash strokes are its visible ink), carbon junctions, and the painted parts of non-molecule objects.
 *
 * Every `plan` answer also names the event surface it is (`PlanAnswer.surface`): the atom catcher's body or its stroke,
 * a mark's grab area or its ink, an arrow's catcher, shaft (round caps included) or head. The baseline stores it with
 * each point, so a later change of what a point is hit through shows up even where the part named stays the same.
 *
 * Where the plan cannot say what a browser hits (the edge of a text object's glyph cells, mark ink drawn in a way not
 * modelled), `uncertain` gives the reason and the point is recorded as unobservable instead of answered.
 *
 * Geometry that cannot be read from the plan exactly is approximated and says so in `approximations`; anything
 * not modelled (a rotated molecule, a curved art path, an unknown object type) throws, so a drawing can never be
 * measured against geometry the namer silently got wrong.
 */
import type { ChemDraftDocument, DocumentObject, MoleculeObject } from "@chemdraft/chem-core";
import {
  atomLabelInkBoxes,
  planMoleculeAtomLabels,
  planNativeArtVisual,
  sansSerifAdvanceEm,
  type PageSvgElementFragment,
  type PageSvgFragment,
  type PageSvgRenderPlan
} from "@chemdraft/layout-engine";
import { BOND_HIT_CATCHER_HALF_WIDTH_PX } from "../interaction/hitTest";
import { electronMarkInteractionFrames } from "../electronMarkInteraction";

export interface Point { x: number; y: number }

/** A part of the drawing plan, by name: `atom m1:a1`, `bond m1:b2`, `label-run m1:a1 0`, `digit m1:a1 1`, `sign m1:a1`,
 * `ring m1:<key>`, `object <id>` (non-molecule objects), or `blank`. */
export type PartName = string;

/** Where a pointer event is dispatched: the DOM element standing for the plan fragment. */
export type DispatchTarget =
  | { kind: "catcher"; objectId: string; selector: string; index: number }
  | { kind: "object"; objectId: string; surface: ObjectSurface; index?: number }
  | { kind: "page" };

/** Which element of a non-molecule object is hit: a text's glyphs, a mark's grab area or painted ink, an arrow's
 * catcher, painted shaft or painted head. */
export type ObjectSurface = "text" | "grab" | "mark-ink" | "catcher" | "shaft" | "head";

interface Shape {
  part: PartName;
  contains(point: Point): boolean;
  target?: DispatchTarget;
  /** The event surface a pointer-receiving shape is, where the point lies: a fixed name, or one that depends on where in
   * the shape. Ink shapes have none. */
  surface?: string | ((point: Point) => string);
}

/** The event surfaces the plan tells apart (`PlanAnswer.surface`), recorded with every point: `atom-catcher` (the circle
 * or box), `atom-catcher-stroke` (the outer half of its 1 px stroke), `bond-catcher`, `ring-catcher`, `text-glyphs`,
 * `mark-grab` (the transparent grab area), `mark-ink`, `arrow-catcher` (the wide transparent stroke), `arrow-shaft`,
 * `arrow-shaft-cap` (the shaft's round cap beyond its end), `arrow-head`, and `page`. */
export interface PlanAnswer {
  part: PartName;
  target: DispatchTarget;
  surface: string;
}

export interface PlanModel {
  plan(point: Point): PlanAnswer;
  ink(point: Point): PartName;
  /** Why the plan cannot say what a browser hits at the point, where it cannot. */
  uncertain(point: Point): string | undefined;
  /** Every pointer-receiving part containing the point, bottom to top (for the drawing claims and namer tests). */
  pointerPartsAt(point: Point): PartName[];
  /** Every pointer-receiving shape, in paint order. */
  readonly pointerParts: readonly PartName[];
  readonly approximations: readonly string[];
}


function distanceToSegment(p: Point, a: Point, b: Point): { distance: number; t: number } {
  const dx = b.x - a.x, dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared;
  const clamped = Math.max(0, Math.min(1, t));
  return { distance: Math.hypot(p.x - (a.x + clamped * dx), p.y - (a.y + clamped * dy)), t };
}

/** A stroked segment: `halfWidth` either side; butt caps stop at the ends, round caps extend by a half width. */
function strokeContains(p: Point, a: Point, b: Point, halfWidth: number, caps: "butt" | "round"): boolean {
  const { distance, t } = distanceToSegment(p, a, b);
  if (caps === "round") return distance <= halfWidth;
  return t >= 0 && t <= 1 && distance <= halfWidth;
}

function polygonContains(p: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!, b = polygon[j]!;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Arial's line metrics (hhea ascent and descent), which bound its glyph cells. */
const ARIAL_ASCENT_EM = 0.905;
const ARIAL_DESCENT_EM = 0.212;
/** How far from a glyph cell's modelled edge a browser's own edge may lie. */
const TEXT_CELL_SLACK_PX = 1;

/** The stroke a pointer-events-all shape has without saying so (SVG's default), which catches too. */
const SVG_DEFAULT_STROKE_PX = 1;

const boxContains = (p: Point, box: { x: number; y: number; width: number; height: number }) =>
  p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height;

/** Straight-line path data only ("M x y L x y ... Z"); anything else is not modelled and throws. */
export function parseStraightPath(d: string): Point[][] {
  const tokens = d.trim().split(/[\s,]+|(?=[A-Za-z])|(?<=[A-Za-z])/).filter(Boolean);
  const polylines: Point[][] = [];
  let current: Point[] | undefined;
  for (let index = 0; index < tokens.length;) {
    const token = tokens[index]!;
    if (token === "M" || token === "L") {
      const point = { x: Number(tokens[index + 1]), y: Number(tokens[index + 2]) };
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error(`pointer-grid: unreadable path data "${d}"`);
      if (token === "M") { current = [point]; polylines.push(current); } else current!.push(point);
      index += 3;
    } else if (token === "Z" || token === "z") {
      if (current) current.push(current[0]!);
      index += 1;
    } else {
      throw new Error(`pointer-grid: path command "${token}" is not modelled (path "${d}")`);
    }
  }
  return polylines;
}

function walk(fragment: PageSvgFragment, visit: (element: PageSvgElementFragment) => void) {
  if (fragment.kind !== "element") return;
  visit(fragment);
  fragment.children.forEach(child => walk(child, visit));
}

const num = (value: unknown) => Number(value);
const classOf = (element: PageSvgElementFragment) => String(element.attrs.class ?? "");

/** The kind of a label run, from its text: digits only, a charge sign, or letters. */
export function labelRunPart(objectId: string, atomId: string, index: number, text: string, isCharge: boolean): PartName {
  if (isCharge || /^[0-9]*[+\-−]+$/.test(text)) return `sign ${objectId}:${atomId}`;
  if (/^[0-9]+$/.test(text)) return `digit ${objectId}:${atomId} ${index}`;
  return `label-run ${objectId}:${atomId} ${index}`;
}

/** The atom, bond, ring, molecule or object a part belongs to; `undefined` for blank paper, nothing, or something new. */
export function partOwner(part: PartName | undefined): string | undefined {
  if (!part || part === "blank" || part === "none") return undefined;
  const [kind, id] = part.split(" ");
  // A press that made something new ("new molecule", "new graphic") acted on no existing part.
  if (kind === "new") return undefined;
  if (kind === "label-run" || kind === "digit" || kind === "sign" || kind === "atom") return `atom ${id}`;
  return `${kind} ${id}`;
}

export function buildPlanModel(
  document: ChemDraftDocument,
  plan: PageSvgRenderPlan,
  options: { ringCatchersLive?: boolean; scale?: number } = {}
): PlanModel {
  // The camera's zoom. The catchers' strokes are non-scaling (a constant on-screen width, App.css), so in page units they are
  // `1 / scale` as wide; everything else a molecule draws is in page units. Only molecules are modelled at a zoom.
  const scale = options.scale ?? 1;
  const page = document.pages[0]!;
  if (scale !== 1 && page.objects.some(object => object.type !== "molecule")) {
    throw new Error(`pointer-grid: the plan model of a zoomed picture (${scale}) models molecules only`);
  }
  const pointer: Shape[] = [];
  const ink: Shape[] = [];
  const approximations = new Set<string>();
  const uncertain: Array<{ reason: string; contains(point: Point): boolean }> = [];
  const fragmentsByObject = new Map<string, PageSvgElementFragment[]>();
  for (const fragment of plan.fragments) {
    const objectId = fragment.attrs["data-object-id"];
    if (typeof objectId !== "string") continue;
    const list = fragmentsByObject.get(objectId) ?? [];
    list.push(fragment);
    fragmentsByObject.set(objectId, list);
  }

  for (const object of page.objects) {
    const fragments = fragmentsByObject.get(object.id) ?? [];
    if (object.type === "molecule") addMolecule(object, fragments);
    else addObject(object, fragments);
  }

  function addMolecule(object: MoleculeObject, fragments: PageSvgElementFragment[]) {
    if (Math.abs(object.rotation) > 1e-9) throw new Error(`pointer-grid: molecule ${object.id} is rotated; the namer models unrotated molecules only`);
    const labelPlans = new Map(planMoleculeAtomLabels(object).map(labelPlan => [labelPlan.atom.id, labelPlan]));
    // Per selector, how many catchers of that selector came before: the DOM keeps the plan's order.
    const seen = new Map<string, number>();
    const catcher = (selector: string): DispatchTarget => {
      const index = seen.get(selector) ?? 0;
      seen.set(selector, index + 1);
      return { kind: "catcher", objectId: object.id, selector, index };
    };
    for (const root of fragments) {
      walk(root, element => {
        const cls = classOf(element);
        if (element.attrs.transform !== undefined && element.tag !== "g") {
          throw new Error(`pointer-grid: transformed ${element.tag} in ${object.id} is not modelled`);
        }
        if (cls.includes("native-molecule-ring-hit-target")) {
          const key = String(element.attrs["data-ring-hit-key"]);
          const polygons = parseStraightPath(String(element.attrs.d));
          const shape = { part: `ring ${object.id}:${key}`, surface: "ring-catcher", contains: (p: Point) => polygons.some(polygon => polygonContains(p, polygon)) };
          const target = catcher(`path.native-molecule-ring-hit-target[data-ring-hit-key="${key}"]`);
          if (options.ringCatchersLive) pointer.push({ ...shape, target });
        } else if (cls.includes("native-bond-hit-target")) {
          const bondId = String(element.attrs["data-bond-id"]);
          const a = { x: num(element.attrs.x1), y: num(element.attrs.y1) }, b = { x: num(element.attrs.x2), y: num(element.attrs.y2) };
          pointer.push({
            part: `bond ${object.id}:${bondId}`, surface: "bond-catcher",
            contains: p => strokeContains(p, a, b, BOND_HIT_CATCHER_HALF_WIDTH_PX / scale, "butt"),
            target: catcher(`line.native-bond-hit-target[data-bond-id="${bondId}"]`)
          });
        } else if (cls.includes("native-atom-hit-target")) {
          const atomId = String(element.attrs["data-atom-id"]);
          const selector = `${element.tag}.native-atom-hit-target[data-atom-id="${atomId}"]`;
          // `pointer-events: all` with a stroke set (App.css): the outer half of the stroke catches too.
          const outset = num(element.attrs["stroke-width"] ?? SVG_DEFAULT_STROKE_PX) / 2 / scale;
          if (element.tag === "circle") {
            const c = { x: num(element.attrs.cx), y: num(element.attrs.cy) }, r = num(element.attrs.r) + outset;
            const core = Number(element.attrs.r);
            pointer.push({
              part: `atom ${object.id}:${atomId}`, contains: p => Math.hypot(p.x - c.x, p.y - c.y) <= r, target: catcher(selector),
              surface: p => Math.hypot(p.x - c.x, p.y - c.y) <= core ? "atom-catcher" : "atom-catcher-stroke"
            });
          } else if (element.tag === "rect") {
            const box = { x: num(element.attrs.x) - outset, y: num(element.attrs.y) - outset,
              width: num(element.attrs.width) + 2 * outset, height: num(element.attrs.height) + 2 * outset };
            // The charge sign's own box is the sign; a hydrogens box is the atom.
            const part = element.key.startsWith("atom-charge-hit-") ? `sign ${object.id}:${atomId}` : `atom ${object.id}:${atomId}`;
            const inner = { x: num(element.attrs.x), y: num(element.attrs.y), width: num(element.attrs.width), height: num(element.attrs.height) };
            pointer.push({
              part, contains: p => boxContains(p, box), target: catcher(selector),
              surface: p => boxContains(p, inner) ? "atom-catcher" : "atom-catcher-stroke"
            });
          } else {
            throw new Error(`pointer-grid: atom catcher <${element.tag}> is not modelled`);
          }
        } else if (cls.includes("native-bond-line")) {
          const bondId = String(element.attrs["data-bond-id"]);
          // A hashed bond is a group: its hash strokes (and terminal join) are its children and carry no bond id.
          const drawn = element.tag === "g" ? element.children.filter(child => child.kind === "element") : [element];
          for (const mark of drawn) addBondInk(`bond ${object.id}:${bondId}`, mark);
        } else if (cls.includes("native-carbon-junction") && !cls.includes("effect-source")) {
          const atomId = String(element.attrs["data-atom-id"]);
          if (element.tag === "circle") {
            const c = { x: num(element.attrs.cx), y: num(element.attrs.cy) }, r = num(element.attrs.r);
            ink.push({ part: `atom ${object.id}:${atomId}`, contains: p => Math.hypot(p.x - c.x, p.y - c.y) <= r });
          } else {
            const polygons = parseStraightPath(String(element.attrs.d));
            ink.push({ part: `atom ${object.id}:${atomId}`, contains: p => polygons.some(polygon => polygonContains(p, polygon)) });
          }
        } else if (cls === "native-atom-label") {
          const atomId = element.key.slice(`label-${object.id}-`.length);
          const labelPlan = labelPlans.get(atomId);
          if (!labelPlan) throw new Error(`pointer-grid: no label plan for ${object.id}:${atomId}`);
          // A translate to the label anchor, with the depth cue's scale about it where the label is cued.
          const translate = /^translate\(([-\d.e]+) ([-\d.e]+)\)(?: scale\(([-\d.e]+)\))?$/.exec(String(element.attrs.transform));
          if (!translate || Math.abs(Number(translate[1]) - labelPlan.anchor.x) > 0.01 || Math.abs(Number(translate[2]) - labelPlan.anchor.y) > 0.01) {
            throw new Error(`pointer-grid: label ${object.id}:${atomId} has an unmodelled transform ${String(element.attrs.transform)}`);
          }
          const cue = translate[3] === undefined ? 1 : Number(translate[3]);
          const boxes = atomLabelInkBoxes(labelPlan);
          labelPlan.layout.runs.forEach((run, index) => {
            const box = boxes[index] ?? boxes[0]!;
            const onPage = { x: labelPlan.anchor.x + box.x * cue, y: labelPlan.anchor.y + box.y * cue, width: box.width * cue, height: box.height * cue };
            ink.push({ part: labelRunPart(object.id, atomId, index, run.text, run.script === "superscript" && /[+\-−]/.test(run.text)), contains: p => boxContains(p, onPage) });
          });
        }
      });
    }
  }

  function addBondInk(part: PartName, element: PageSvgElementFragment) {
    if (element.tag === "line") {
      const a = { x: num(element.attrs.x1), y: num(element.attrs.y1) }, b = { x: num(element.attrs.x2), y: num(element.attrs.y2) };
      const half = Math.max(num(element.attrs["stroke-width"] ?? 2), 1) / 2;
      ink.push({ part, contains: p => strokeContains(p, a, b, half, "butt") });
    } else if (element.tag === "polygon") {
      const points = String(element.attrs.points).trim().split(/\s+/).map(pair => {
        const [x, y] = pair.split(",").map(Number);
        return { x: x!, y: y! };
      });
      ink.push({ part, contains: p => polygonContains(p, points) });
    } else {
      approximations.add(`bond ink <${element.tag}> not drawn into the ink answer`);
    }
  }

  function addObject(object: DocumentObject, fragments: PageSvgElementFragment[]) {
    const part = `object ${object.id}`;
    const surface = (kind: ObjectSurface, index?: number): DispatchTarget =>
      ({ kind: "object", objectId: object.id, surface: kind, ...(index === undefined ? {} : { index }) });
    if (Math.abs(object.rotation) > 1e-9) throw new Error(`pointer-grid: object ${object.id} is rotated; not modelled`);
    if (object.type === "text") {
      // A browser hits a text element by its glyph cells (each glyph's advance by the font's ascent and descent), not
      // by the text box's frame. The cells are read from the planned text with Arial's metrics.
      const [text, ...more] = fragments.filter(fragment => fragment.tag === "text");
      const [line, ...lines] = text?.children ?? [];
      const content = line?.kind === "element" ? line.children.map(child => child.kind === "text" ? child.text : "").join("") : "";
      const advances = [...content].map(character => sansSerifAdvanceEm[character]);
      if (!text || more.length || lines.length || !content || advances.some(advance => advance === undefined) || !/^Arial/.test(String(text.attrs["font-family"])) ||
        text.attrs["text-anchor"] !== "start" || num(text.attrs["font-weight"]) !== 400) {
        throw new Error(`pointer-grid: text ${object.id} is not one plain line of Arial letters; not modelled`);
      }
      const size = num(text.attrs["font-size"]);
      const cell = {
        x: num(text.attrs.x), y: num(text.attrs.y) - ARIAL_ASCENT_EM * size,
        width: advances.reduce<number>((sum, advance) => sum + advance!, 0) * size, height: (ARIAL_ASCENT_EM + ARIAL_DESCENT_EM) * size
      };
      const shape = { part, surface: "text-glyphs", contains: (p: Point) => boxContains(p, cell), target: surface("text") };
      pointer.push(shape); ink.push(shape);
      const grown = (by: number) => ({ x: cell.x - by, y: cell.y - by, width: cell.width + 2 * by, height: cell.height + 2 * by });
      uncertain.push({
        reason: `on the edge of the glyph cells of text ${object.id}: the browser's own font metrics decide, and jsdom has none`,
        contains: p => boxContains(p, grown(TEXT_CELL_SLACK_PX)) && !boxContains(p, grown(-TEXT_CELL_SLACK_PX))
      });
    } else if (object.type === "electron-mark") {
      // The page draws one transparent catcher per mark (PageSvgSurface: the mark's frame, grown to 36 px), and the
      // mark's painted ink over it. MainWindow tells them apart (`pointerIsOnElectronMarkGrabArea`).
      const frame = electronMarkInteractionFrames(object, 1).move;
      pointer.push({ part, surface: "mark-grab", contains: p => boxContains(p, frame), target: surface("grab") });
      fragments.forEach((fragment, index) => {
        const painted = markInk(fragment);
        if (!painted) {
          uncertain.push({ reason: `mark ${object.id} paints a <${fragment.tag}> whose hit shape is not modelled`,
            contains: p => boxContains(p, frame) });
          return;
        }
        const shape = { part, surface: "mark-ink", contains: painted, target: surface("mark-ink", index) };
        pointer.push(shape); ink.push(shape);
      });
    } else if (object.type === "graphic") {
      // As the canvas draws it (GraphicGlyph): the local-space plan inside an <svg> placed at the object's x, y.
      const visual = planNativeArtVisual(object, { coordinateSpace: "local" });
      if (!visual.pathD) throw new Error(`pointer-grid: graphic ${object.id} has no path; not modelled`);
      const polylines = parseStraightPath(visual.pathD).map(line => line.map(point => ({ x: point.x + object.x, y: point.y + object.y })));
      const strokeWidth = typeof object.style.strokeWidth === "number" ? object.style.strokeWidth : 2;
      // GraphicGlyph's open-path catcher: stroke max(strokeWidth + 10, 14), round caps, pointer-events stroke.
      const half = Math.max(strokeWidth + 10, 14) / 2;
      // An arrowhead is a filled path of its own, so it takes the pointer where it is painted.
      const heads = fragments.filter(fragment => fragment.attrs["data-graphic-marker"] !== undefined)
        .flatMap(fragment => parseStraightPath(String(fragment.attrs.d)));
      if (heads.length !== [visual.markerStart, visual.markerEnd].filter(marker => marker && marker.kind !== "none").length) {
        throw new Error(`pointer-grid: graphic ${object.id} has an arrowhead the plan does not draw as one path; not modelled`);
      }
      const along = (p: Point, width: number, caps: "butt" | "round") =>
        polylines.some(line => line.slice(1).some((to, index) => strokeContains(p, line[index]!, to, width, caps)));
      // Paint order (GraphicGlyph): the wide transparent catcher, the painted shaft, then each painted head. The shaft is
      // stroked with round caps: App.css gives `.graphic-glyph-stroke` `stroke-linecap: round`, which wins over the
      // attribute the glyph also carries.
      pointer.push({ part, surface: "arrow-catcher", contains: p => along(p, half, "round"), target: surface("catcher") });
      const shaft = {
        part, target: surface("shaft"), contains: (p: Point) => along(p, strokeWidth / 2, "round"),
        surface: (p: Point) => along(p, strokeWidth / 2, "butt") ? "arrow-shaft" : "arrow-shaft-cap"
      };
      pointer.push(shaft); ink.push(shaft);
      heads.forEach((polygon, index) => {
        const head = { part, surface: "arrow-head", contains: (p: Point) => polygonContains(p, polygon), target: surface("head", index) };
        pointer.push(head); ink.push(head);
      });
    } else {
      throw new Error(`pointer-grid: object type ${object.type} is not modelled by the namer`);
    }
  }

  /** The painted shape of one mark fragment (`visiblePainted`: its fill where filled, its stroke where stroked). */
  function markInk(element: PageSvgElementFragment): ((point: Point) => boolean) | undefined {
    if (element.attrs.transform !== undefined || element.children.length) return undefined;
    const stroked = element.attrs.stroke !== undefined && element.attrs.stroke !== "none";
    const half = stroked ? num(element.attrs["stroke-width"] ?? SVG_DEFAULT_STROKE_PX) / 2 : 0;
    if (element.tag === "circle") {
      const c = { x: num(element.attrs.cx), y: num(element.attrs.cy) }, r = num(element.attrs.r);
      const filled = element.attrs.fill !== "none";
      return p => {
        const distance = Math.hypot(p.x - c.x, p.y - c.y);
        return distance <= r + half && (filled || distance >= r - half);
      };
    }
    if (element.tag === "line" && stroked) {
      const a = { x: num(element.attrs.x1), y: num(element.attrs.y1) }, b = { x: num(element.attrs.x2), y: num(element.attrs.y2) };
      const caps = element.attrs["stroke-linecap"] === "round" ? "round" : "butt";
      return p => strokeContains(p, a, b, half, caps);
    }
    return undefined;
  }

  const topmost = (shapes: readonly Shape[], point: Point) => {
    for (let index = shapes.length - 1; index >= 0; index--) if (shapes[index]!.contains(point)) return shapes[index]!;
    return undefined;
  };

  return {
    plan(point) {
      const shape = topmost(pointer, point);
      if (!shape) return { part: "blank", target: { kind: "page" }, surface: "page" };
      return { part: shape.part, target: shape.target!, surface: typeof shape.surface === "function" ? shape.surface(point) : shape.surface! };
    },
    ink(point) {
      return topmost(ink, point)?.part ?? "blank";
    },
    uncertain: point => uncertain.find(area => area.contains(point))?.reason,
    pointerPartsAt: point => pointer.filter(shape => shape.contains(point)).map(shape => shape.part),
    pointerParts: pointer.map(shape => shape.part),
    approximations: [...approximations].sort()
  };
}
