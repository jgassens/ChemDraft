import { annotationRingInteriorIndex, obstacleIndex, segmentIntersectsBox, type AnnotationLabelBox, type AnnotationRange } from "./atomAnnotationLabels";

/**
 * Annotation labels that stand right beside their atoms, for a drawing whose text keeps one size.
 *
 * The skeleton is already laid out (`layoutAtomAnnotationLabels` with `fixedFontSize`); this only decides
 * where each label stands:
 *
 * 1. right beside its atom, `BESIDE_GAP` away from the vertex or the letters, on a side away from the bonds,
 *    without a line;
 * 2. where every such place is taken or would touch something, a little further away with one straight line
 *    (for an atom shut in by bonds, one that runs under them);
 * 3. where no straight line gets past the other labels, with a line that bends once;
 * 4. in a crowd that leaves nothing else, with a straight line that runs behind another label.
 *
 * No label ever touches a bond, a letter or another label. The result depends on the geometry alone, so pointing
 * at an atom or drawing again moves nothing. Pure geometry; it reads no chemistry.
 */

interface Point { x: number; y: number }

/** Room between an atom (its vertex, or the ink of its letters) and the ink of a label beside it, in pixels. */
export const BESIDE_GAP = 6;

export interface BesideAnnotationInput {
  /** `letters` are the ink boxes of what is written at the atom, in the drawing's coordinates; none for a bare vertex. */
  atoms: readonly { index: number; x: number; y: number; letters: readonly AnnotationLabelBox[] }[];
  /** `lines` are the strokes the bond is drawn with. */
  bonds: readonly { from: number; to: number; lines: readonly { x1: number; y1: number; x2: number; y2: number }[] }[];
  /** One label for each annotated atom: the width of its widest line as drawn, and its number of lines. */
  labels: readonly { index: number; width: number; lineCount: number }[];
  /** Size of the labels' text. */
  fontSize: number;
  range: AnnotationRange;
}

export interface BesideAnnotationLabel extends AnnotationLabelBox {
  index: number;
  /** "beside" without a line, "straight" or "bent" with one, "crossing" with a straight one that runs under bonds or behind a label. */
  standing: "beside" | "straight" | "bent" | "crossing";
  /** The line from the atom to the label; empty for a label beside its atom. */
  leader: Point[];
}

/** Line pitch, and the ink of a line (digits and capitals) inside its box, in text sizes from the box's top. */
const LINE_EM = 1.25;
const INK_TOP_EM = 0.28;
const INK_BOTTOM_EM = 1;
/** Clear room between a label's box and a bond's axis or a letter, and between two labels beside each other. */
const CLEAR = 3;
const LABEL_GAP = 5;
/** Clear room of a line: beside bonds and letters it passes, and before the atom and the label it joins. */
const LEADER_CLEAR = 2.5;
/** Least angle between a line and a bond of its own atom. */
const LEADER_ANGLE = Math.PI / 9;
const DIRECTIONS = 24;
/** Distances at which a label with a line may stand; the last ones lie outside a large ring system. */
const REACHES = [10, 14, 18, 23, 29, 36, 44, 53, 63, 74, 86, 100, 116, 134, 154, 176, 200] as const;
/** Further ones, for a line that may run under bonds. */
const FAR_REACHES = [...REACHES, 230, 260, 300, 340, 390, 450] as const;
const BEND_LENGTHS = [9, 14, 20, 28, 38, 50] as const;
const BEND_REACHES = [6, 12, 20, 30, 42, 56, 72, 90, 110, 134, 160] as const;
/** How many labels may each step aside for the next, so that one more stands beside its atom. */
const STEP_ASIDE_DEPTH = 3;
/** Places looked at in one such search. */
const STEP_ASIDE_WORK = 600;
/** How far the skeleton may stand off the middle of the frame, where that puts more labels beside their atoms. */
const SLIDES = [0, 12, -12, 24, -24, 36, -36, 48, -48] as const;
/** With more labels than this the skeleton stays in the middle. */
const MOST_SLID = 150;
/** A label that has to move for another is moved at this cost, and at a little more each time it has moved before. */
const MOVE_COST = 30;
const MOVED_AGAIN_COST = 12;
/** A label moved this often is left for a bent line. */
const MOST_MOVES = 16;
/** What a line costs beside its length, against a place without one. */
const LINE_COST = 25;
/** Bond crossed by a line, as extra length. */
const CROSSING_COST = 40;
/** Places looked at for labels with lines, over the whole drawing. Counted, not timed, so every machine draws the same
 * picture; the drawings of ordinary molecules use a small part of it. */
const WORK_LIMIT = 300_000;

const TURN = Math.PI * 2;
const angleBetween = (a: number, b: number): number => {
  const turn = Math.abs(a - b) % TURN;
  return turn > Math.PI ? TURN - turn : turn;
};
const grown = (box: AnnotationLabelBox, by: number): AnnotationLabelBox =>
  ({ x: box.x - by, y: box.y - by, width: box.width + 2 * by, height: box.height + 2 * by });
const overlap = (a: AnnotationLabelBox, b: AnnotationLabelBox): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const spanOf = (a: Point, b: Point): AnnotationLabelBox =>
  ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });

function pointToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const square = dx * dx + dy * dy;
  const t = square > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / square)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

function segmentsApart(a: Point, b: Point, c: Point, d: Point): number {
  const side = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0;
  return Math.min(pointToSegment(a, c, d), pointToSegment(b, c, d), pointToSegment(c, a, b), pointToSegment(d, a, b));
}

/** What is placed so far, found by where it is. */
class Placed<T> {
  private readonly cells = new Map<string, Set<T>>();
  private static keys(box: AnnotationLabelBox): string[] {
    const keys: string[] = [];
    for (let x = Math.floor(box.x / 64); x <= Math.floor((box.x + box.width) / 64); x += 1) {
      for (let y = Math.floor(box.y / 64); y <= Math.floor((box.y + box.height) / 64); y += 1) keys.push(`${x},${y}`);
    }
    return keys;
  }
  add(item: T, box: AnnotationLabelBox): void {
    for (const key of Placed.keys(box)) (this.cells.get(key) ?? this.cells.set(key, new Set()).get(key)!).add(item);
  }
  remove(item: T, box: AnnotationLabelBox): void {
    for (const key of Placed.keys(box)) this.cells.get(key)?.delete(item);
  }
  near(box: AnnotationLabelBox): Set<T> {
    const found = new Set<T>();
    for (const key of Placed.keys(box)) for (const item of this.cells.get(key) ?? []) found.add(item);
    return found;
  }
}

interface Subject {
  index: number;
  x: number;
  y: number;
  /** Extent of the letters from the atom's position; zero for a bare vertex. */
  left: number; right: number; up: number; down: number;
  lettered: boolean;
  width: number;
  height: number;
  /** Directions of the bonds, in order. */
  bondAngles: number[];
  /** The free sectors between them: middle direction and width. */
  sectors: { middle: number; width: number }[];
  outward: number;
}

interface LinePart { index: number; a: Point; b: Point }
interface Place { box: AnnotationLabelBox; cost: number; key: number }
interface Line { points: Point[]; standing: "straight" | "bent" | "crossing" }
/** A place, with the points of its line; none for a place beside the atom. */
interface LinePlace { box: AnnotationLabelBox; points: Point[]; cost: number }

export function placeAnnotationsBesideAtoms(input: BesideAnnotationInput): BesideAnnotationLabel[] {
  const { fontSize } = input;
  const atoms = input.atoms.filter(({ index, x, y }) => [index, x, y].every(Number.isFinite));
  const byIndex = new Map(atoms.map((atom) => [atom.index, atom]));
  const wanted = input.labels.filter((label) => byIndex.has(label.index) && Number.isFinite(label.width) && label.lineCount >= 1);
  if (wanted.length === 0) return [];
  const inkTop = INK_TOP_EM * fontSize;
  const inkBottomRest = (LINE_EM - INK_BOTTOM_EM) * fontSize;
  const bonds = input.bonds.filter((bond) => byIndex.has(bond.from) && byIndex.has(bond.to) && bond.from !== bond.to);
  const strokes = bonds.flatMap((bond) => {
    const a = byIndex.get(bond.from)!, b = byIndex.get(bond.to)!;
    return [{ bond, a: a as Point, b: b as Point }, ...bond.lines.map((line) => ({ bond, a: { x: line.x1, y: line.y1 }, b: { x: line.x2, y: line.y2 } }))];
  });
  const letters = atoms.flatMap((atom) => atom.letters.map((box) => ({ index: atom.index, box })));
  const strokeIndex = obstacleIndex(strokes, ({ a, b }) => spanOf(a, b));
  const letterIndex = obstacleIndex(letters, ({ box }) => box);
  const pointIndex = obstacleIndex(atoms, ({ x, y }) => ({ x, y, width: 0, height: 0 }));
  const insideRing = annotationRingInteriorIndex(atoms.map(({ index, x, y }) => ({ index, x, y, element: "C" })), bonds);
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  const include = (box: AnnotationLabelBox): void => {
    left = Math.min(left, box.x); right = Math.max(right, box.x + box.width);
    top = Math.min(top, box.y); bottom = Math.max(bottom, box.y + box.height);
  };
  for (const { x, y } of atoms) include({ x, y, width: 0, height: 0 });
  for (const { box } of letters) include(box);
  const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const neighbors = new Map<number, Point[]>(atoms.map((atom) => [atom.index, []]));
  for (const { from, to } of bonds) {
    neighbors.get(from)!.push(byIndex.get(to)!);
    neighbors.get(to)!.push(byIndex.get(from)!);
  }

  const subjects = wanted.map((label): Subject => {
    const atom = byIndex.get(label.index)!;
    const bondAngles = neighbors.get(atom.index)!.filter((other) => other.x !== atom.x || other.y !== atom.y)
      .map((other) => Math.atan2(other.y - atom.y, other.x - atom.x)).sort((a, b) => a - b);
    const outward = Math.atan2(atom.y - center.y, atom.x - center.x);
    const edges = atom.letters.reduce((edge, box) => ({
      left: Math.max(edge.left, atom.x - box.x), right: Math.max(edge.right, box.x + box.width - atom.x),
      up: Math.max(edge.up, atom.y - box.y), down: Math.max(edge.down, box.y + box.height - atom.y)
    }), { left: 0, right: 0, up: 0, down: 0 });
    return {
      index: atom.index, x: atom.x, y: atom.y, ...edges, lettered: atom.letters.length > 0,
      width: label.width, height: label.lineCount * LINE_EM * fontSize, bondAngles, outward,
      sectors: bondAngles.length === 0 ? [{ middle: outward, width: TURN }] : bondAngles.map((angle, position) => {
        const width = ((bondAngles[(position + 1) % bondAngles.length]! - angle + TURN) % TURN) || TURN;
        return { middle: angle + width / 2, width };
      })
    };
  });

  const inkOf = (box: AnnotationLabelBox): AnnotationLabelBox =>
    ({ x: box.x, y: box.y + inkTop, width: box.width, height: box.height - inkTop - inkBottomRest });
  /** The label's box when its ink stands `gap` from the atom in the given direction (a square, not a circle, around it). */
  const boxAt = (subject: Subject, direction: number, gap: number): AnnotationLabelBox => {
    const cos = Math.cos(direction), sin = Math.sin(direction);
    const reach = Math.max(Math.abs(cos), Math.abs(sin));
    const tx = cos / reach, ty = sin / reach;
    const inkHeight = subject.height - inkTop - inkBottomRest;
    const x = subject.x + tx * (subject.width / 2 + gap + (tx > 0 ? subject.right : subject.left));
    const y = subject.y + ty * (inkHeight / 2 + gap + (ty > 0 ? subject.down : subject.up));
    return { x: x - subject.width / 2, y: y - inkHeight / 2 - inkTop, width: subject.width, height: subject.height };
  };
  // The sides labels keep to. They may slide along the skeleton (below), never grow.
  let limits: AnnotationRange = input.range;
  /** Clear of everything that never moves: bonds, letters, atoms, the inside of rings, the sides of the drawing. */
  const clearOfDrawing = (box: AnnotationLabelBox): boolean => {
    if (box.x < limits.left - 1e-6 || box.x + box.width > limits.right + 1e-6) return false;
    const ink = inkOf(box);
    const room = { x: box.x - CLEAR, y: ink.y - CLEAR - 1, width: box.width + 2 * CLEAR, height: ink.height + 2 * CLEAR + 2 };
    return !letterIndex(room, (letter) => overlap(room, letter.box)) &&
      !pointIndex(room, ({ x, y }) => x > room.x && x < room.x + room.width && y > room.y && y < room.y + room.height) &&
      !strokeIndex(room, ({ a, b }) => segmentIntersectsBox(a, b, room)) && !insideRing(room);
  };

  let placedLabels = new Placed<number>();
  let placedLines = new Placed<LinePart>();
  let parts = new Map<number, LinePart[]>();
  let boxes = new Map<number, AnnotationLabelBox>();
  /** The labels that have a line; every other placed label stands beside its atom. */
  let lines = new Map<number, Line>();
  const put = (index: number, box: AnnotationLabelBox, line?: Line): void => {
    boxes.set(index, box);
    placedLabels.add(index, box);
    if (!line) return;
    lines.set(index, line);
    parts.set(index, line.points.slice(1).map((b, piece) => ({ index, a: line.points[piece]!, b })));
    for (const part of parts.get(index)!) placedLines.add(part, spanOf(part.a, part.b));
  };
  const lift = (index: number): void => {
    const box = boxes.get(index);
    if (!box) return;
    placedLabels.remove(index, box);
    boxes.delete(index);
    for (const part of parts.get(index) ?? []) placedLines.remove(part, spanOf(part.a, part.b));
    parts.delete(index);
    lines.delete(index);
  };
  const clear = (): void => {
    placedLabels = new Placed();
    placedLines = new Placed();
    parts = new Map();
    boxes = new Map();
    lines = new Map();
  };
  const goBack = (labels: ReadonlyMap<number, AnnotationLabelBox>, kept: ReadonlyMap<number, Line>): void => {
    clear();
    for (const [index, box] of labels) put(index, box, kept.get(index));
  };
  const labelsAt = (box: AnnotationLabelBox): number[] => {
    const room = { x: box.x - LABEL_GAP, y: box.y, width: box.width + 2 * LABEL_GAP, height: box.height };
    return [...placedLabels.near(room)].filter((index) => overlap(room, boxes.get(index)!));
  };
  const linesAt = (box: AnnotationLabelBox): number[] => {
    const room = grown(box, LEADER_CLEAR);
    return [...placedLines.near(room)].filter(({ a, b }) => segmentIntersectsBox(a, b, room)).map(({ index }) => index);
  };

  // How well a direction suits an atom: the middle of a wide free side first; for an atom with letters, their left or right.
  const costOf = (subject: Subject, direction: number, box: AnnotationLabelBox): number => {
    const widest = Math.max(...subject.sectors.map((sector) => sector.width));
    let cost = Math.min(...subject.sectors.map((sector) =>
      angleBetween(direction, sector.middle) / Math.max(sector.width / 2, 0.1) + (widest - sector.width) / Math.PI));
    if (subject.lettered) cost = 0.3 * cost + 1.5 * Math.abs(Math.sin(direction));
    cost += 0.12 * (1 - Math.cos(direction - subject.outward));
    // Beside another atom as well, a label is less clearly its own atom's.
    const near = grown(inkOf(box), BESIDE_GAP + 2);
    if (pointIndex(near, (atom) => atom.index !== subject.index && atom.x > near.x && atom.x < near.x + near.width && atom.y > near.y && atom.y < near.y + near.height)) cost += 0.5;
    return cost;
  };

  // Step 1: the places right beside each atom that the drawing itself leaves free, best first.
  const places = new Map<number, Place[]>();
  // The atom with the fewest places chooses first; where another label is in the way, that one may step aside.
  let looked = 0;
  const settle = (index: number, depth: number, moving: ReadonlySet<number>): boolean => {
    const options = places.get(index)!;
    looked += options.length;
    for (const { box } of options) {
      if (labelsAt(box).length === 0 && linesAt(box).length === 0) {
        put(index, box);
        return true;
      }
    }
    if (depth === 0) return false;
    for (const { box } of options) {
      if (looked > STEP_ASIDE_WORK) break;
      const blocking = labelsAt(box);
      const other = blocking[0]!;
      if (blocking.length !== 1 || moving.has(other) || lines.has(other) || linesAt(box).length > 0) continue;
      const before = boxes.get(other)!;
      lift(other);
      put(index, box);
      if (settle(other, depth - 1, new Set([...moving, index]))) return true;
      lift(index);
      put(other, before);
    }
    return false;
  };
  const settleOne = (subject: Subject): boolean => {
    looked = 0;
    return settle(subject.index, STEP_ASIDE_DEPTH, new Set([subject.index]));
  };
  const choosingOrder = (): Subject[] => subjects.map((subject, position) => ({ subject, position }))
    .sort((a, b) => places.get(a.subject.index)!.length - places.get(b.subject.index)!.length || a.position - b.position)
    .map(({ subject }) => subject);
  /** Puts every label beside its atom that fits there between the present limits; gives back the others. */
  const settleAll = (): Subject[] => {
    clear();
    for (const subject of subjects) {
      const free: Place[] = [];
      const directions = [...Array.from({ length: DIRECTIONS }, (_, step) => step * TURN / DIRECTIONS), ...subject.sectors.map((sector) => sector.middle)];
      directions.forEach((direction, key) => {
        const box = boxAt(subject, direction, BESIDE_GAP);
        if (clearOfDrawing(box)) free.push({ box, cost: costOf(subject, direction, box), key });
      });
      places.set(subject.index, free.sort((a, b) => a.cost - b.cost || a.key - b.key));
    }
    return choosingOrder().filter((subject) => !settleOne(subject));
  };
  // Only where labels are left over is the skeleton tried a little off the middle, which may give their side the room.
  let waiting = settleAll();
  if (waiting.length > 0 && subjects.length <= MOST_SLID) {
    let bestSlide = 0;
    for (const slide of SLIDES) {
      if (slide === 0 || left < input.range.left + slide || right > input.range.right + slide) continue;
      limits = { left: input.range.left + slide, right: input.range.right + slide };
      const over = settleAll();
      if (over.length < waiting.length) [waiting, bestSlide] = [over, slide];
      if (waiting.length === 0) break;
    }
    limits = { left: input.range.left + bestSlide, right: input.range.right + bestSlide };
    waiting = settleAll();
  }

  // Steps 2 to 4: a line. It leaves the atom between its bonds and passes everything else at a distance.
  let work = 0;
  const leaves = (subject: Subject, direction: number): boolean => subject.bondAngles.every((angle) => angleBetween(angle, direction) >= LEADER_ANGLE);
  /** Where a line in this direction starts: just off the vertex, or off the letters. */
  const startOf = (subject: Subject, direction: number): Point => {
    const cos = Math.cos(direction), sin = Math.sin(direction);
    const across = Math.abs(cos) > 1e-9 ? (cos > 0 ? subject.right : subject.left) / Math.abs(cos) : Infinity;
    const along = Math.abs(sin) > 1e-9 ? (sin > 0 ? subject.down : subject.up) / Math.abs(sin) : Infinity;
    const distance = (subject.lettered ? Math.min(across, along) : 0) + LEADER_CLEAR;
    return { x: subject.x + cos * distance, y: subject.y + sin * distance };
  };
  /** A line touches no letter, no other atom and, unless it may run under them, no bond. */
  const passesDrawing = (a: Point, b: Point, own: Subject, first: boolean, crossing: boolean): boolean => {
    const bounds = grown(spanOf(a, b), LEADER_CLEAR);
    return !letterIndex(bounds, (letter) => !(first && letter.index === own.index) && segmentIntersectsBox(a, b, grown(letter.box, LEADER_CLEAR - 0.5))) &&
      !pointIndex(bounds, (atom) => atom.index !== own.index && pointToSegment(atom, a, b) < LEADER_CLEAR) &&
      // Its own bonds start at the atom too: the angle keeps the first piece off them (`leaves`).
      (crossing || !strokeIndex(bounds, (stroke) => !(first && (stroke.bond.from === own.index || stroke.bond.to === own.index)) &&
        segmentsApart(a, b, stroke.a, stroke.b) < LEADER_CLEAR));
  };
  /** The labels a line runs through, or whose lines it meets. */
  const alongLine = (a: Point, b: Point): number[] => {
    const bounds = grown(spanOf(a, b), LEADER_CLEAR);
    return [
      ...[...placedLabels.near(bounds)].filter((index) => segmentIntersectsBox(a, b, grown(boxes.get(index)!, 1))),
      ...[...placedLines.near(bounds)].filter((line) => segmentsApart(a, b, line.a, line.b) < LEADER_CLEAR).map(({ index }) => index)
    ];
  };
  const endOf = (box: AnnotationLabelBox, from: Point): Point => {
    const ink = grown(inkOf(box), LEADER_CLEAR - 0.5);
    return { x: Math.max(ink.x, Math.min(ink.x + ink.width, from.x)), y: Math.max(ink.y, Math.min(ink.y + ink.height, from.y)) };
  };
  const bondsCrossed = (a: Point, b: Point, own: Subject): number => {
    const crossed = new Set<unknown>();
    strokeIndex(grown(spanOf(a, b), LEADER_CLEAR), ({ bond, ...stroke }) => {
      if (bond.from !== own.index && bond.to !== own.index && segmentsApart(a, b, stroke.a, stroke.b) < LEADER_CLEAR) crossed.add(bond);
      return false;
    });
    return crossed.size;
  };

  /** The places a straight line reaches past everything that never moves, nearest first. With `crossing` it may run under bonds. */
  const straightPlaces = (subject: Subject, crossing: boolean): LinePlace[] => {
    const found: LinePlace[] = [];
    for (const reach of crossing ? FAR_REACHES : REACHES) {
      // Further out, a step to the side is longer: more of them.
      const steps = DIRECTIONS * (reach > 40 ? 4 : 2);
      for (let step = 0; step < steps; step += 1) {
        const direction = step * TURN / steps;
        const box = boxAt(subject, direction, reach);
        work += 1;
        if (!clearOfDrawing(box)) continue;
        const target = endOf(box, subject);
        const heading = Math.atan2(target.y - subject.y, target.x - subject.x);
        if (!leaves(subject, heading)) continue;
        const start = startOf(subject, heading);
        const length = Math.hypot(target.x - start.x, target.y - start.y);
        // The line must be long enough to be seen, and must not turn back on itself behind its own letters.
        if (length < 3 || (target.x - start.x) * (target.x - subject.x) + (target.y - start.y) * (target.y - subject.y) <= 0) continue;
        if (!passesDrawing(start, target, subject, true, crossing)) continue;
        found.push({
          box, points: [start, target],
          cost: LINE_COST + length + 10 * costOf(subject, direction, box) + (crossing ? CROSSING_COST * bondsCrossed(start, target, subject) : 0)
        });
      }
    }
    return found.sort((a, b) => a.cost - b.cost);
  };
  const reachable = new Map<number, LinePlace[]>();
  /** Every place for a label, without a line and with a straight one; under bonds only where nothing else gets out. */
  const choicesOf = (subject: Subject): LinePlace[] => {
    let choices = reachable.get(subject.index);
    if (!choices && work >= WORK_LIMIT) return [];
    if (!choices) {
      const beside = places.get(subject.index)!.map(({ box, cost }): LinePlace => ({ box, points: [], cost: 10 * cost }));
      const straight = straightPlaces(subject, false);
      const all = [...beside, ...straight];
      choices = (all.length > 0 ? all : straightPlaces(subject, true)).sort((a, b) => a.cost - b.cost);
      reachable.set(subject.index, choices);
    }
    return choices;
  };
  const inTheWayOf = (place: LinePlace, own: Subject): number[] => [...new Set([
    ...labelsAt(place.box), ...linesAt(place.box), ...(place.points.length > 0 ? alongLine(place.points[0]!, place.points[1]!) : [])
  ])].filter((index) => index !== own.index);
  const take = (subject: Subject, { box, points }: LinePlace): void =>
    put(subject.index, box, points.length > 0 ? { points, standing: bondsCrossed(points[0]!, points[1]!, subject) + alongLine(points[0]!, points[1]!).length > 0 ? "crossing" : "straight" } : undefined);
  const bentPlace = (subject: Subject): LinePlace | undefined => {
    let best: LinePlace | undefined;
    for (let step = 0; step < DIRECTIONS; step += 1) {
      const heading = step * TURN / DIRECTIONS;
      if (!leaves(subject, heading)) continue;
      const start = startOf(subject, heading);
      for (const length of BEND_LENGTHS) {
        const bend = { x: start.x + Math.cos(heading) * length, y: start.y + Math.sin(heading) * length };
        if (!passesDrawing(start, bend, subject, true, false) || alongLine(start, bend).length > 0) break;
        const elbow: Subject = { ...subject, ...bend, left: 0, right: 0, up: 0, down: 0, lettered: false };
        for (const reach of BEND_REACHES) {
          if (work > WORK_LIMIT || (best && length + reach >= best.cost)) break;
          for (let turn = 0; turn < DIRECTIONS; turn += 1) {
            const box = boxAt(elbow, turn * TURN / DIRECTIONS, reach);
            const target = endOf(box, bend);
            const cost = length + Math.hypot(target.x - bend.x, target.y - bend.y);
            if (best && cost >= best.cost - 1e-9) continue;
            work += 1;
            if (!clearOfDrawing(box) || labelsAt(box).length > 0 || linesAt(box).length > 0 || segmentIntersectsBox(start, bend, grown(box, LEADER_CLEAR))) continue;
            if (!passesDrawing(bend, target, subject, false, false) || alongLine(bend, target).length > 0) continue;
            best = { box, points: [start, bend, target], cost };
          }
        }
      }
    }
    return best;
  };
  const bent = (subject: Subject): boolean => {
    const place = bentPlace(subject);
    if (!place) return false;
    put(subject.index, place.box, { points: place.points, standing: "bent" });
    return true;
  };
  const subjectOf = new Map(subjects.map((subject) => [subject.index, subject]));
  /**
   * Finds a place for every label left over, each taking the cheapest one. A label in the way moves on and finds its
   * own next place; one that keeps being moved costs more to move, so the labels of a crowd come to terms. Gives back
   * what is still left over at the best moment, and leaves the drawing as it was then.
   */
  const negotiate = (over: Subject[]): Subject[] => {
    const queue = [...over];
    const moved = new Map<number, number>();
    const given: Subject[] = [];
    let best = { count: queue.length, labels: new Map(boxes), kept: new Map(lines) };
    while (queue.length > 0 && work < WORK_LIMIT) {
      const subject = queue.shift()!;
      let chosen: { place: LinePlace; way: number[]; cost: number } | undefined;
      for (const place of choicesOf(subject)) {
        if (chosen && place.cost >= chosen.cost) break;
        work += 1;
        const way = inTheWayOf(place, subject);
        const cost = way.reduce((sum, index) => sum + MOVE_COST + MOVED_AGAIN_COST * (moved.get(index) ?? 0), place.cost);
        if (!chosen || cost < chosen.cost - 1e-9) chosen = { place, way, cost };
      }
      if (!chosen) {
        given.push(subject);
        continue;
      }
      for (const index of chosen.way) {
        lift(index);
        moved.set(index, (moved.get(index) ?? 0) + 1);
        ((moved.get(index)! >= MOST_MOVES) ? given : queue).push(subjectOf.get(index)!);
      }
      take(subject, chosen.place);
      const count = queue.length + given.length;
      if (count < best.count) best = { count, labels: new Map(boxes), kept: new Map(lines) };
    }
    goBack(best.labels, best.kept);
    // Room that others left meanwhile is taken, so that no line is longer than it must be.
    for (const subject of subjects) {
      if (!lines.has(subject.index)) continue;
      const box = boxes.get(subject.index)!, line = lines.get(subject.index)!;
      lift(subject.index);
      const place = choicesOf(subject).find((candidate) => inTheWayOf(candidate, subject).length === 0);
      if (place) take(subject, place);
      else put(subject.index, box, line);
    }
    return subjects.filter((subject) => !boxes.has(subject.index));
  };
  /** Where nothing is left: the place whose line runs behind the fewest labels, in rows above and below everything if need be. */
  const behind = (subject: Subject): void => {
    let highest = top, lowest = bottom;
    for (const box of boxes.values()) {
      highest = Math.min(highest, box.y);
      lowest = Math.max(lowest, box.y + box.height);
    }
    for (const { y } of [...lines.values()].flatMap((line) => line.points)) {
      highest = Math.min(highest, y);
      lowest = Math.max(lowest, y);
    }
    const last = Math.max(limits.left, limits.right - subject.width);
    const across = [Math.max(limits.left, Math.min(last, subject.x - subject.width / 2)), ...Array.from({ length: 9 }, (_, part) => limits.left + (last - limits.left) * part / 8)];
    const rows = [highest - 8 - subject.height, lowest + 8].flatMap((y) => across.map((x): LinePlace => {
      const box = { x, y, width: subject.width, height: subject.height };
      const target = endOf(box, subject);
      const start = startOf(subject, Math.atan2(target.y - subject.y, target.x - subject.x));
      return { box, points: [start, target], cost: LINE_COST + Math.hypot(target.x - start.x, target.y - start.y) + CROSSING_COST * bondsCrossed(start, target, subject) };
    }));
    // In a drawing that has used up its work, the nearest row above or below: always free, and not weighed further.
    if (work >= WORK_LIMIT) return take(subject, subject.y < center.y ? rows[0]! : rows[across.length]!);
    const options = [...straightPlaces(subject, true), ...rows].flatMap((place) =>
      labelsAt(place.box).length > 0 || linesAt(place.box).length > 0 ? [] : [{ place, cost: place.cost + 2 * CROSSING_COST * alongLine(place.points[0]!, place.points[1]!).length }]);
    const { place } = options.reduce((best, option) => (option.cost < best.cost ? option : best));
    take(subject, place);
  };
  if (waiting.length > 0) waiting = negotiate(waiting);
  for (const subject of waiting.filter((candidate) => !bent(candidate))) behind(subject);
  return wanted.flatMap((label) => {
    const box = boxes.get(label.index), line = lines.get(label.index);
    return box ? [{ index: label.index, ...box, standing: line?.standing ?? "beside" as const, leader: line?.points ?? [] }] : [];
  });
}
