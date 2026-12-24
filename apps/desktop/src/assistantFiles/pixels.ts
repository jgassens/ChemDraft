/**
 * Pure pixel work for pictures given to the Assistant: turning upright, scaling down, and telling line
 * art from photographs. Done here rather than in a canvas so every platform gets the same pixels.
 */

/** Straight (not premultiplied) RGBA, row by row. */
export interface RgbaPixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** EXIF orientation, 1 (upright) to 8. */
export type ImageOrientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

/** `pixels` turned upright for its EXIF `orientation`; sides swap for 5 to 8. */
export function orientPixels(pixels: RgbaPixels, orientation: ImageOrientation): RgbaPixels {
  if (orientation === 1) return pixels;
  const { width: w, height: h, data } = pixels;
  const swap = orientation >= 5;
  const width = swap ? h : w;
  const height = swap ? w : h;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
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

export function hasTransparency(pixels: RgbaPixels): boolean {
  const { data } = pixels;
  for (let index = 3; index < data.length; index += 4) if (data[index]! < 255) return true;
  return false;
}

export interface LineArtInfo {
  lineArt: boolean;
  /** Whether the most common colour is light: lines are then the dark parts. */
  lightBackground: boolean;
}

/** Samples looked at, at most, to classify a picture. */
const CLASSIFY_SAMPLES = 1 << 18;
/** Colours (4 bits a channel) that may cover 95% of a line drawing; a photograph needs far more. */
const LINE_ART_COLOURS = 32;

/**
 * A drawing (a structure, a scheme, a screenshot of either) is a few flat colours with anti-aliased
 * edges between them; a photograph spreads over many. Counted on 4-bit-per-channel colours.
 */
export function classifyLineArt(pixels: RgbaPixels): LineArtInfo {
  const { data } = pixels;
  const count = pixels.width * pixels.height;
  const stride = Math.max(1, Math.floor(count / CLASSIFY_SAMPLES));
  const buckets = new Uint32Array(4096);
  let samples = 0;
  for (let pixel = 0; pixel < count; pixel += stride) {
    const at = pixel * 4;
    buckets[((data[at]! >> 4) << 8) | ((data[at + 1]! >> 4) << 4) | (data[at + 2]! >> 4)]! += 1;
    samples += 1;
  }
  let top = 0;
  for (let bucket = 1; bucket < 4096; bucket += 1) if (buckets[bucket]! > buckets[top]!) top = bucket;
  const sorted = Array.from(buckets).filter(Boolean).sort((a, b) => b - a);
  let covered = 0;
  let colours = 0;
  for (const bucket of sorted) {
    covered += bucket;
    colours += 1;
    if (covered >= samples * 0.95) break;
  }
  const r = (top >> 8) * 17;
  const g = ((top >> 4) & 15) * 17;
  const b = (top & 15) * 17;
  return { lineArt: colours <= LINE_ART_COLOURS, lightBackground: 0.299 * r + 0.587 * g + 0.114 * b >= 128 };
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
   * channel value on a light background, lightest on a dark one), so lines one source pixel wide stay
   * visible after scaling down.
   */
  keepThinLines?: { lightBackground: boolean };
}

/**
 * `pixels` scaled to `width` × `height` (never larger) by area averaging, colour weighted by alpha so
 * transparent pixels add no fringe.
 */
export function downscalePixels(pixels: RgbaPixels, width: number, height: number, options: DownscaleOptions = {}): RgbaPixels {
  if (width >= pixels.width && height >= pixels.height) return pixels;
  const { data, width: sw } = pixels;
  const xs = taps(pixels.width, width);
  const ys = taps(pixels.height, height);
  const out = new Uint8ClampedArray(width * height * 4);
  const sum = new Float64Array(width * 4);
  const extreme = new Uint8ClampedArray(width * 3);
  const thin = options.keepThinLines;
  let yWeight = 0;
  for (let y = 0; y < height; y += 1) {
    sum.fill(0);
    extreme.fill(thin?.lightBackground ? 255 : 0);
    for (let sy = ys.start[y]!; sy < ys.end[y]!; sy += 1) {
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
      out[to + 3] = Math.round(alpha / (ys.cover[y]! * xs.cover[x]!));
      if (alpha <= 0) continue;
      for (let channel = 0; channel < 3; channel += 1) {
        const average = sum[from + channel]! / alpha;
        out[to + channel] = Math.round(thin ? (average + extreme[x * 3 + channel]!) / 2 : average);
      }
    }
  }
  return { width, height, data: out };
}
