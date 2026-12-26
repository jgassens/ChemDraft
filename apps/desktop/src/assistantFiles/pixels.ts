/**
 * Pure pixel work for pictures given to the Assistant: turning upright, scaling down, and telling line
 * art from photographs. Done here rather than in a canvas so every platform gets the same pixels. The
 * long loops give the event loop turns when given `turns`, and end with its signal's reason.
 */

import type { EventLoopTurns } from "../imageDrop/pngIntegrity";

/** Straight (not premultiplied) RGBA, row by row. */
export interface RgbaPixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** EXIF orientation, 1 (upright) to 8. */
export type ImageOrientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

/** `pixels` turned upright for its EXIF `orientation`; sides swap for 5 to 8. */
export async function orientPixels(pixels: RgbaPixels, orientation: ImageOrientation, turns?: EventLoopTurns): Promise<RgbaPixels> {
  if (orientation === 1) return pixels;
  const { width: w, height: h, data } = pixels;
  const swap = orientation >= 5;
  const width = swap ? h : w;
  const height = swap ? w : h;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    if (turns?.due()) await turns.pause();
    for (let x = 0; x < width; x += 1) {
      let sx: number;
      let sy: number;
      switch (orientation) {
        case 2: sx = w - 1 - x; sy = y; break;
        case 3: sx = w - 1 - x; sy = h - 1 - y; break;
        case 4: sx = x; sy = h - 1 - y; break;
        case 5: sx = y; sy = x; break;
        case 6: sx = y; sy = h - 1 - x; break;
        case 7: sx = w - 1 - y; sy = h - 1 - x; break;
        default: sx = w - 1 - y; sy = x; break;
      }
      const from = (sy * w + sx) * 4;
      const to = (y * width + x) * 4;
      out[to] = data[from]!;
      out[to + 1] = data[from + 1]!;
      out[to + 2] = data[from + 2]!;
      out[to + 3] = data[from + 3]!;
    }
  }
  return { width, height, data: out };
}

/** Pixels looked at between looks at the clock. */
const PIXELS_PER_CLOCK = 1 << 18;

export async function hasTransparency(pixels: RgbaPixels, turns?: EventLoopTurns): Promise<boolean> {
  const { data } = pixels;
  for (let start = 0; start < data.length; start += PIXELS_PER_CLOCK * 4) {
    if (turns?.due()) await turns.pause();
    const end = Math.min(data.length, start + PIXELS_PER_CLOCK * 4);
    for (let index = start + 3; index < end; index += 4) if (data[index]! < 255) return true;
  }
  return false;
}

export interface LineArtInfo {
  lineArt: boolean;
  /** Whether what the lines are drawn on is light: lines are then the dark parts. */
  lightBackground: boolean;
}

/** Samples looked at, at most, to classify a picture. */
const CLASSIFY_SAMPLES = 1 << 18;
/** Colours (4 bits a channel) that may cover 95% of a line drawing; a photograph needs far more. */
const LINE_ART_COLOURS = 32;
/** Grey levels (of 256) that may cover 95% of a greyscale drawing, which has only 16 such colours. */
const LINE_ART_GREYS = 48;
/** How far apart a grey pixel's channels may be. */
const GREY_SPREAD = 8;

/** How many of the largest counts it takes to cover 95% of `total`. */
function covering(counts: Uint32Array, total: number): number {
  let covered = 0;
  let used = 0;
  for (const count of Array.from(counts).filter(Boolean).sort((a, b) => b - a)) {
    covered += count;
    used += 1;
    if (covered >= total * 0.95) break;
  }
  return used;
}

/**
 * A drawing (a structure, a scheme, a screenshot of either) is a few flat colours with anti-aliased
 * edges between them; a photograph spreads over many. Counted on 4-bit-per-channel colours, and for a
 * greyscale picture on its grey levels too. Fully transparent pixels have no colour and are not counted.
 */
export function classifyLineArt(pixels: RgbaPixels): LineArtInfo {
  const { data } = pixels;
  const count = pixels.width * pixels.height;
  const stride = Math.max(1, Math.floor(count / CLASSIFY_SAMPLES));
  const buckets = new Uint32Array(4096);
  const greys = new Uint32Array(256);
  let samples = 0;
  let grey = 0;
  let dark = 0;
  // The box around what is drawn: every sample that is not fully transparent.
  let left = pixels.width;
  let right = -1;
  let top = pixels.height;
  let bottom = -1;
  for (let pixel = 0; pixel < count; pixel += stride) {
    const at = pixel * 4;
    if (data[at + 3] === 0) continue;
    const x = pixel % pixels.width;
    const y = (pixel - x) / pixels.width;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
    const r = data[at]!;
    const g = data[at + 1]!;
    const b = data[at + 2]!;
    buckets[((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)]! += 1;
    samples += 1;
    if (Math.max(r, g, b) - Math.min(r, g, b) <= GREY_SPREAD) {
      grey += 1;
      greys[g]! += 1;
    }
    if (0.299 * r + 0.587 * g + 0.114 * b < 128) dark += 1;
  }
  let common = 0;
  for (let bucket = 1; bucket < 4096; bucket += 1) if (buckets[bucket]! > buckets[common]!) common = bucket;
  const lineArt = covering(buckets, samples) <= LINE_ART_COLOURS &&
    (grey < samples * 0.99 || covering(greys, grey) <= LINE_ART_GREYS);
  // What is drawn fills at least half of its box: a surface (the whole picture, or a panel inside a
  // transparent margin), and the lines are on its commonest colour. Less than that is lines on nothing,
  // to be shown on a page that is light unless the lines are light themselves.
  const box = (right - left + 1) * (bottom - top + 1);
  if (samples * stride < box / 2) return { lineArt, lightBackground: dark >= samples * 0.02 };
  const r = (common >> 8) * 17;
  const g = ((common >> 4) & 15) * 17;
  const b = (common & 15) * 17;
  return { lineArt, lightBackground: 0.299 * r + 0.587 * g + 0.114 * b >= 128 };
}

interface Taps {
  start: Int32Array;
  end: Int32Array;
  /** Coverage of each source index within its destination, flattened in order. */
  weights: Float64Array;
  /** Each destination index's total coverage. */
  cover: Float64Array;
}

/** For each destination index, the source indices it covers and how much of each. */
function taps(source: number, destination: number): Taps {
  const scale = source / destination;
  const start = new Int32Array(destination);
  const end = new Int32Array(destination);
  const cover = new Float64Array(destination);
  const weights: number[] = [];
  for (let index = 0; index < destination; index += 1) {
    const from = index * scale;
    const to = Math.min(source, (index + 1) * scale);
    start[index] = Math.floor(from);
    end[index] = Math.min(source, Math.ceil(to));
    cover[index] = to - from;
    for (let s = start[index]!; s < end[index]!; s += 1) weights.push(Math.min(to, s + 1) - Math.max(from, s));
  }
  return { start, end, weights: Float64Array.from(weights), cover };
}

export interface DownscaleOptions {
  /**
   * For a drawing: pull each result halfway from the area average towards the line colour (darkest
   * channel value on a light background, lightest on a dark one), and its opacity halfway towards the
   * most opaque pixel, so lines one source pixel wide stay visible after scaling down.
   */
  keepThinLines?: { lightBackground: boolean };
  turns?: EventLoopTurns;
}

/**
 * `pixels` scaled to `width` × `height` (never larger) by area averaging, colour weighted by alpha so
 * transparent pixels add no fringe.
 */
export async function downscalePixels(
  pixels: RgbaPixels, width: number, height: number, options: DownscaleOptions = {}
): Promise<RgbaPixels> {
  if (width >= pixels.width && height >= pixels.height) return pixels;
  const { data, width: sw } = pixels;
  const xs = taps(pixels.width, width);
  const ys = taps(pixels.height, height);
  const out = new Uint8ClampedArray(width * height * 4);
  const sum = new Float64Array(width * 4);
  const extreme = new Uint8ClampedArray(width * 3);
  const strongest = new Uint8ClampedArray(width);
  const { keepThinLines: thin, turns } = options;
  let yWeight = 0;
  for (let y = 0; y < height; y += 1) {
    sum.fill(0);
    strongest.fill(0);
    extreme.fill(thin?.lightBackground ? 255 : 0);
    for (let sy = ys.start[y]!; sy < ys.end[y]!; sy += 1) {
      if (turns?.due()) await turns.pause();
      const wy = ys.weights[yWeight++]!;
      let xWeight = 0;
      for (let x = 0; x < width; x += 1) {
        for (let sx = xs.start[x]!; sx < xs.end[x]!; sx += 1) {
          const weight = wy * xs.weights[xWeight++]!;
          const at = (sy * sw + sx) * 4;
          const alpha = data[at + 3]! * weight;
          const to = x * 4;
          sum[to] += data[at]! * alpha;
          sum[to + 1] += data[at + 1]! * alpha;
          sum[to + 2] += data[at + 2]! * alpha;
          sum[to + 3] += alpha;
          if (thin && data[at + 3]! > 0) {
            if (data[at + 3]! > strongest[x]!) strongest[x] = data[at + 3]!;
            for (let channel = 0; channel < 3; channel += 1) {
              const value = data[at + channel]!;
              const index = x * 3 + channel;
              if (thin.lightBackground ? value < extreme[index]! : value > extreme[index]!) extreme[index] = value;
            }
          }
        }
      }
    }
    for (let x = 0; x < width; x += 1) {
      const from = x * 4;
      const to = (y * width + x) * 4;
      const alpha = sum[from + 3]!;
      const opacity = alpha / (ys.cover[y]! * xs.cover[x]!);
      out[to + 3] = Math.round(thin ? (opacity + strongest[x]!) / 2 : opacity);
      if (alpha <= 0) continue;
      for (let channel = 0; channel < 3; channel += 1) {
        const average = sum[from + channel]! / alpha;
        out[to + channel] = Math.round(thin ? (average + extreme[x * 3 + channel]!) / 2 : average);
      }
    }
  }
  return { width, height, data: out };
}
