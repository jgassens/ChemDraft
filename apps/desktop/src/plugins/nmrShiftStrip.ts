/**
 * The strip of shift labels above the NMR spectrum: pure geometry, no React, no DOM.
 *
 * Each label is upright text read from bottom to top, with a thin line down to its peak. The labels
 * stand in rows. A label in a higher row has its line pass the rows below it, between their labels, so
 * the strip grows by rows where the labels are crowded. The rules the layout keeps, for every label:
 *
 *  - the labels stand left to right in the order of their peaks, and so do their lines, which
 *    therefore never cross each other;
 *  - two labels in one row are at least `pitch` apart, center to center;
 *  - a line never touches a label of another row, and two lines keep `STRIP_LANE_GAP` between them while they
 *    pass the rows;
 *  - a line bends only inside a channel between rows (or in the zone under the lowest row), where there
 *    is no label, and it ends above the spectrum at the x of its own peak, where the caller puts the last,
 *    vertical piece. The lines of close peaks come together there, as close as the peaks are.
 *
 * Up to `MOST_ALWAYS_LABELED` labels, every one is placed and the strip is as tall as that takes. With more,
 * a label is left out when the tallest strip allowed cannot hold them all. Which one goes
 * first is one rule (`omissionOrder`): a label that repeats the text of another one, then the one
 * nearest to another label, and an estimate never before a predicted value.
 */

/** Up to this many labels none is left out, however tall the strip gets. */
export const MOST_ALWAYS_LABELED = 60;

export interface StripLabelRequest {
  key: string;
  /** Where the peak is, on the page. */
  x: number;
  /** The text without its splitting. Used for the order of omission, which the splittings must not change. */
  text: string;
  /** Length of the text as shown, along the upright direction, in pixels. */
  length: number;
  estimated: boolean;
}

export interface StripGeometry {
  /** Where labels and lines may stand, left and right. */
  left: number;
  right: number;
  /** Width of a label across (the line height of its text). */
  labelWidth: number;
  /** Least distance between the centers of two labels of one row. */
  pitch: number;
  /** Space above the highest row. */
  topPad: number;
  /** Tallest strip, including the zone where the lines bend above the spectrum. It counts only for more than
   * `MOST_ALWAYS_LABELED` labels. */
  maxHeight: number;
}

export interface PlacedStripLabel {
  key: string;
  /** Center of the label, across. */
  x: number;
  /** Where the text starts (its bottom), measured from the top of the strip. */
  bottom: number;
  length: number;
  /** 0 is the row next to the spectrum. */
  row: number;
  /** The line from just under the label down to the bottom of the strip. */
  leader: { x: number; y: number }[];
  /** Where the line reaches the bottom of the strip: the x of the label's own peak. */
  endX: number;
}

export interface StripLayout {
  /** The strip with its bending zone, down to the top of the spectrum. */
  height: number;
  rows: number;
  placed: PlacedStripLabel[];
  /** Labels left out because the strip would grow past its limit, in the order they were left out. */
  omitted: string[];
}

/** Least distance between two lines where they pass the rows, and between a line and a label of another row. */
export const STRIP_LANE_GAP = 2.2;
const LABEL_CLEARANCE = 2.2;
/** Greatest sideways run of a bending line per pixel of height, so that two bends stay apart. */
const SLANT = 1.4;
const LEADER_GAP = 2.5;
const LEAST_CHANNEL = 6;
const LEAST_BEND_ZONE = 12;
export const MOST_ROWS = 18;
/** Beyond this many labels the order of omission is computed once, not after every removal. */
const MOST_FOR_EXACT_OMISSION = 400;

interface Edge { from: number; to: number; gap: number }

interface Candidate {
  rows: number;
  rowOf: number[];
  lx: number[];
  lane: number[];
  end: number[];
  height: number;
  maxShift: number;
  channel: number[];
  bend: number;
  rowLength: number[];
}

/** Labels ordered by their peaks; stable for equal peaks. */
function byPeak<T extends { x: number }>(items: readonly T[]): T[] {
  return items.map((item, index) => ({ item, index })).sort((a, b) => a.item.x - b.item.x || a.index - b.index).map(({ item }) => item);
}

/** One pass left to right and one right to left over the difference constraints; undefined when they cannot all hold. */
function solve(
  count: number, target: readonly number[], lower: readonly number[], upper: readonly number[], edges: readonly Edge[]
): number[] | undefined {
  const into: Edge[][] = Array.from({ length: count }, () => []);
  const out: Edge[][] = Array.from({ length: count }, () => []);
  for (const edge of edges) {
    into[edge.to]!.push(edge);
    out[edge.from]!.push(edge);
  }
  const latest = new Array<number>(count);
  for (let v = count - 1; v >= 0; v -= 1) {
    let value = upper[v]!;
    for (const edge of out[v]!) value = Math.min(value, latest[edge.to]! - edge.gap);
    latest[v] = value;
  }
  const earliest = new Array<number>(count);
  for (let v = 0; v < count; v += 1) {
    let value = lower[v]!;
    for (const edge of into[v]!) value = Math.max(value, earliest[edge.from]! + edge.gap);
    earliest[v] = value;
    if (value > latest[v]! + 1e-9) return undefined;
  }
  const placed = new Array<number>(count);
  for (let v = 0; v < count; v += 1) {
    let value = Math.max(target[v]!, lower[v]!);
    for (const edge of into[v]!) value = Math.max(value, placed[edge.from]! + edge.gap);
    placed[v] = Math.min(value, latest[v]!);
  }
  return placed;
}

/** The row of each label, in the order of their peaks, for a number of rows and a way of sharing them. */
function assignRows(
  labels: readonly StripLabelRequest[], rows: number, scheme: "even" | "rising" | "lowest" | "capacity", geometry: StripGeometry
): number[] {
  const rowOf = new Array<number>(labels.length).fill(0);
  if (rows === 1) return rowOf;
  if (scheme === "lowest") {
    // Each label in the lowest row where it clears the last one of that row without moving.
    const last = new Array<number>(rows).fill(-Infinity);
    labels.forEach((label, index) => {
      let choice = -1;
      for (let row = 0; row < rows; row += 1) {
        if (label.x - last[row]! >= geometry.pitch) { choice = row; break; }
      }
      if (choice < 0) {
        choice = 0;
        for (let row = 1; row < rows; row += 1) if (last[row]! < last[choice]!) choice = row;
      }
      rowOf[index] = choice;
      last[choice] = label.x;
    });
    return rowOf;
  }
  // Rows share the labels in turn, a row in proportion to its weight: equal ones, or rising with the
  // row, so that the low rows (which every line above has to pass) hold fewer. By capacity, a row holds
  // as many labels as fit beside the lines of all the labels above it.
  const weights = Array.from({ length: rows }, (_, row) => (scheme === "rising" ? row + 1 : 1));
  if (scheme === "capacity") {
    let remaining = labels.length;
    const perBox = 2 * (geometry.labelWidth / 2 + LABEL_CLEARANCE) - STRIP_LANE_GAP;
    for (let row = 0; row < rows; row += 1) {
      const room = geometry.right - geometry.left - STRIP_LANE_GAP * (remaining - 1);
      const holds = row === rows - 1 ? remaining : Math.max(1, Math.min(remaining, Math.floor(room / perBox)));
      weights[row] = holds;
      remaining -= holds;
      if (remaining <= 0) { for (let rest = row + 1; rest < rows; rest += 1) weights[rest] = 0; break; }
    }
  }
  const credit = new Array<number>(rows).fill(0);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  labels.forEach((_, index) => {
    for (let row = 0; row < rows; row += 1) credit[row] += weights[row]! / total;
    let choice = 0;
    for (let row = 1; row < rows; row += 1) if (credit[row]! > credit[choice]! + 1e-12) choice = row;
    credit[choice] -= 1;
    rowOf[index] = choice;
  });
  return rowOf;
}

function attempt(
  labels: readonly StripLabelRequest[], rowsWanted: number, scheme: "even" | "rising" | "lowest" | "capacity", geometry: StripGeometry
): Candidate | undefined {
  const count = labels.length;
  const half = geometry.labelWidth / 2;
  const boxToLane = half + LABEL_CLEARANCE;
  const rowOf = assignRows(labels, rowsWanted, scheme, geometry);
  // Rows without labels are closed up.
  const used = [...new Set(rowOf)].sort((a, b) => a - b);
  const renumber = new Map(used.map((row, index) => [row, index]));
  for (let index = 0; index < count; index += 1) rowOf[index] = renumber.get(rowOf[index]!)!;
  const rows = used.length;

  // Variables, in the order of the labels: 2 * i is the center of label i, 2 * i + 1 the lane of its line
  // through the rows below. The lane of a label of the lowest row is its center (it passes no row).
  const target: number[] = [];
  const lower: number[] = [];
  const upper: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const x = labels[index]!.x;
    target[2 * index] = Math.min(geometry.right - half, Math.max(geometry.left + half, x));
    lower[2 * index] = geometry.left + half;
    upper[2 * index] = geometry.right - half;
    target[2 * index + 1] = Math.min(geometry.right - 1, Math.max(geometry.left + 1, x));
    lower[2 * index + 1] = geometry.left + 1;
    upper[2 * index + 1] = geometry.right - 1;
  }
  const edges: Edge[] = [];
  const isBox = (variable: number): boolean => variable % 2 === 0;
  // At the height of a row: the labels of that row, and the lines of every label above it.
  for (let row = 0; row < rows; row += 1) {
    let previous = -1;
    for (let index = 0; index < count; index += 1) {
      if (rowOf[index]! < row) continue;
      const item = rowOf[index] === row ? 2 * index : 2 * index + 1;
      if (previous >= 0) {
        const gap = isBox(previous) && isBox(item) ? geometry.pitch : isBox(previous) || isBox(item) ? boxToLane : STRIP_LANE_GAP;
        edges.push({ from: previous, to: item, gap });
      }
      previous = item;
    }
  }
  // Labels of different rows keep the order of their peaks as well.
  for (let index = 1; index < count; index += 1) edges.push({ from: 2 * (index - 1), to: 2 * index, gap: 0 });
  // Under the lowest row every line stands in a lane of its own; the line of a lowest-row label starts at its center.
  let previous = -1;
  for (let index = 0; index < count; index += 1) {
    const item = rowOf[index] === 0 ? 2 * index : 2 * index + 1;
    if (previous >= 0) edges.push({ from: previous, to: item, gap: STRIP_LANE_GAP });
    previous = item;
  }
  const positions = solve(count * 2, target, lower, upper, edges);
  if (!positions) return undefined;
  const lx = labels.map((_, index) => positions[2 * index]!);
  const lane = labels.map((_, index) => (rowOf[index] === 0 ? positions[2 * index]! : positions[2 * index + 1]!));

  // Each line ends at its own peak. The lanes above and the peaks below have the same order, so the bending
  // pieces between them never cross; those of close peaks meet as closely as the peaks stand.
  const end = labels.map((label) => label.x);

  const rowLength = new Array<number>(rows).fill(0);
  labels.forEach((label, index) => { rowLength[rowOf[index]!] = Math.max(rowLength[rowOf[index]!]!, label.length); });
  const channel = new Array<number>(rows).fill(LEAST_CHANNEL);
  labels.forEach((_, index) => {
    const row = rowOf[index]!;
    if (row > 0) channel[row] = Math.max(channel[row]!, Math.abs(lane[index]! - lx[index]!) / SLANT);
  });
  let bend = LEAST_BEND_ZONE;
  for (let index = 0; index < count; index += 1) bend = Math.max(bend, Math.abs(end[index]! - lane[index]!) / SLANT);
  let height = geometry.topPad;
  for (let row = rows - 1; row >= 0; row -= 1) {
    height += rowLength[row]!;
    height += LEADER_GAP + (row > 0 ? channel[row]! + LABEL_CLEARANCE : bend);
  }
  let maxShift = 0;
  for (let index = 0; index < count; index += 1) maxShift = Math.max(maxShift, Math.abs(lx[index]! - labels[index]!.x));
  return { rows, rowOf, lx, lane, end, height, maxShift, channel, bend, rowLength };
}

function build(labels: readonly StripLabelRequest[], candidate: Candidate, geometry: StripGeometry): StripLayout {
  const { rows, rowOf, lx, lane, end, channel, bend, rowLength } = candidate;
  // Bottom (where the text starts) of each row, from the top down.
  const bottomOf = new Array<number>(rows).fill(0);
  let cursor = geometry.topPad;
  for (let row = rows - 1; row >= 0; row -= 1) {
    cursor += rowLength[row]!;
    bottomOf[row] = cursor;
    cursor += LEADER_GAP + (row > 0 ? channel[row]! + LABEL_CLEARANCE : bend);
  }
  const height = cursor;
  const placed = labels.map((label, index): PlacedStripLabel => {
    const row = rowOf[index]!;
    const start = bottomOf[row]! + LEADER_GAP;
    const leader: { x: number; y: number }[] = [{ x: lx[index]!, y: start }];
    const round = (value: number) => Math.round(value * 100) / 100;
    if (row > 0) {
      const channelEnd = start + channel[row]!;
      leader.push({ x: lane[index]!, y: channelEnd });
      // Straight down through the rows below, to the bottom of the lowest row.
      const lowest = bottomOf[0]! + LEADER_GAP;
      if (lowest > channelEnd + 1e-6) leader.push({ x: lane[index]!, y: lowest });
    }
    leader.push({ x: end[index]!, y: height });
    return {
      key: label.key, x: round(lx[index]!), bottom: round(bottomOf[row]!), length: label.length, row,
      leader: leader.map((point) => ({ x: round(point.x), y: round(point.y) })), endX: round(end[index]!)
    };
  });
  return { height, rows, placed, omitted: [] };
}

/** The lowest layout of exactly these labels, or undefined when none fits: within the geometry's height, or, with
 * `always`, as tall as they need. The height already holds what a sideways run costs (a bending line needs room to bend), so the lowest is also
 * the one with the least slant for its height. */
function layoutAll(labels: readonly StripLabelRequest[], geometry: StripGeometry, always: boolean): StripLayout | undefined {
  if (labels.length === 0) return { height: 0, rows: 0, placed: [], omitted: [] };
  const limit = always ? Infinity : geometry.maxHeight;
  const leastRow = Math.min(...labels.map((label) => label.length)) + LEADER_GAP + LEAST_CHANNEL;
  let best: Candidate | undefined;
  // In a very narrow plot the labels take more rows than usual, down to one label in each: that fits wherever their
  // lines fit side by side.
  for (let rows = 1; rows <= (always && !best ? Math.max(MOST_ROWS, labels.length) : MOST_ROWS); rows += 1) {
    if (rows * leastRow > Math.min(limit, best?.height ?? Infinity)) break;
    for (const scheme of rows === 1 ? (["even"] as const) : (["lowest", "even", "rising", "capacity"] as const)) {
      const candidate = attempt(labels, rows, scheme, geometry);
      if (!candidate || candidate.height > limit) continue;
      if (!best || candidate.height < best.height - 1e-6 ||
        (Math.abs(candidate.height - best.height) <= 1e-6 && candidate.maxShift < best.maxShift)) best = candidate;
    }
  }
  return best ? build(labels, best, geometry) : undefined;
}

/**
 * The order in which labels are left out when they do not all fit: first the labels that repeat the
 * text of another label, then the one nearest to another label; a predicted value always before an
 * estimate. Each choice is made again after every removal, up to a number of labels; beyond it the
 * order is fixed once from the full set.
 */
export function omissionOrder(labels: readonly StripLabelRequest[]): string[] {
  const sorted = byPeak(labels);
  const order: string[] = [];
  const alive = new Set(sorted.map((label) => label.key));
  const textCount = new Map<string, number>();
  for (const label of sorted) textCount.set(label.text, (textCount.get(label.text) ?? 0) + 1);
  const nearest = (index: number, live: readonly StripLabelRequest[]): number => {
    let distance = Infinity;
    if (index > 0) distance = Math.min(distance, live[index]!.x - live[index - 1]!.x);
    if (index < live.length - 1) distance = Math.min(distance, live[index + 1]!.x - live[index]!.x);
    return distance;
  };
  const exact = sorted.length <= MOST_FOR_EXACT_OMISSION;
  let live = sorted.slice();
  let distances = exact ? [] : live.map((_, index) => nearest(index, live));
  while (live.length > 0) {
    if (exact) distances = live.map((_, index) => nearest(index, live));
    const hasPredicted = live.some((label) => !label.estimated);
    let choice = -1;
    for (let index = 0; index < live.length; index += 1) {
      const label = live[index]!;
      if (hasPredicted && label.estimated) continue;
      if (choice < 0) { choice = index; continue; }
      const chosen = live[choice]!;
      const repeats = (textCount.get(label.text) ?? 0) > 1;
      const chosenRepeats = (textCount.get(chosen.text) ?? 0) > 1;
      if (repeats !== chosenRepeats) { if (repeats) choice = index; continue; }
      if (distances[index]! < distances[choice]! - 1e-9) choice = index;
    }
    const gone = live[choice]!;
    order.push(gone.key);
    alive.delete(gone.key);
    textCount.set(gone.text, (textCount.get(gone.text) ?? 1) - 1);
    live = live.filter((_, index) => index !== choice);
    if (!exact) distances = distances.filter((_, index) => index !== choice);
  }
  return order;
}

/** The layout of the strip for these labels, leaving labels out only when there are more than `MOST_ALWAYS_LABELED`
 * and the tallest strip cannot hold them. */
export function layoutShiftStrip(labels: readonly StripLabelRequest[], geometry: StripGeometry): StripLayout {
  const sorted = byPeak(labels);
  const all = layoutAll(sorted, geometry, sorted.length <= MOST_ALWAYS_LABELED);
  if (all) return all;
  const order = omissionOrder(sorted);
  const without = (count: number): StripLabelRequest[] => {
    const gone = new Set(order.slice(0, count));
    return sorted.filter((label) => !gone.has(label.key));
  };
  // The fewest removals that fit; fitting is close to monotone in the number removed.
  let low = 0;
  let high = sorted.length;
  let best: StripLayout | undefined;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    const layout = layoutAll(without(middle), geometry, false);
    if (layout) { high = middle; best = layout; } else low = middle;
  }
  const layout = best ?? layoutAll(without(high), geometry, false) ?? { height: 0, rows: 0, placed: [], omitted: [] };
  return { ...layout, omitted: order.slice(0, high) };
}
