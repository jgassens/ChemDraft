/**
 * Color conversion math and preset palettes for the color picker.
 *
 * Ported from tintZ (https://github.com/mzott/tintZ), a color picker add-in
 * by Michael Zott, used under the MIT License:
 *
 *   Copyright (c) 2026 Michael Zott
 *
 *   Permission is hereby granted, free of charge, to any person obtaining a copy
 *   of this software and associated documentation files (the "Software"), to deal
 *   in the Software without restriction, including without limitation the rights
 *   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 *   copies of the Software, and to permit persons to whom the Software is
 *   furnished to do so, subject to the following conditions:
 *
 *   The above copyright notice and this permission notice shall be included in all
 *   copies or substantial portions of the Software.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 *   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 *   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 *   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 *   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 *   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 *   SOFTWARE.
 *
 * Channel conventions follow the original: RGB channels are bytes (0–255),
 * hue is degrees (0–360), and saturation/value/lightness/CMYK channels are
 * percents (0–100). Out-of-range inputs are clamped, never rejected, so a
 * picker can feed raw slider and text-field values straight in.
 */

/** An RGB color with byte channels (0–255). */
export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

/** An HSV color: hue in degrees, saturation and value in percent. */
export interface HsvColor {
  h: number;
  s: number;
  v: number;
}

/** An HSL color: hue in degrees, saturation and lightness in percent. */
export interface HslColor {
  h: number;
  s: number;
  l: number;
}

/** A CMYK color with percent channels (0–100). */
export interface CmykColor {
  c: number;
  m: number;
  y: number;
  k: number;
}

function clamp(value: number, min: number, max: number): number {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function clampByte(value: number): number {
  return Math.round(clamp(Number(value), 0, 255));
}

/** `#RRGGBB`, uppercase, channels clamped to bytes. */
export function rgbToHex(r: number, g: number, b: number): string {
  const rr = clampByte(r).toString(16).padStart(2, "0");
  const gg = clampByte(g).toString(16).padStart(2, "0");
  const bb = clampByte(b).toString(16).padStart(2, "0");
  return `#${rr}${gg}${bb}`.toUpperCase();
}

/**
 * Parse `#RGB` or `#RRGGBB` (the `#` is optional, surrounding space is
 * trimmed). Anything else returns `undefined` rather than a guessed color.
 */
export function parseHexColor(input: string): RgbColor | undefined {
  if (typeof input !== "string") {
    return undefined;
  }
  const cleaned = input.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return {
      r: parseInt(cleaned[0]! + cleaned[0]!, 16),
      g: parseInt(cleaned[1]! + cleaned[1]!, 16),
      b: parseInt(cleaned[2]! + cleaned[2]!, 16)
    };
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return {
      r: parseInt(cleaned.slice(0, 2), 16),
      g: parseInt(cleaned.slice(2, 4), 16),
      b: parseInt(cleaned.slice(4, 6), 16)
    };
  }
  return undefined;
}

export function rgbToHsv(r: number, g: number, b: number): HsvColor {
  const rn = clampByte(r) / 255;
  const gn = clampByte(g) / 255;
  const bn = clampByte(b) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d !== 0) {
    if (max === rn) {
      h = ((gn - bn) / d) % 6;
    } else if (max === gn) {
      h = (bn - rn) / d + 2;
    } else {
      h = (rn - gn) / d + 4;
    }
    h *= 60;
    if (h < 0) {
      h += 360;
    }
  }

  const s = max === 0 ? 0 : (d / max) * 100;
  const v = max * 100;
  return {
    h: Math.round(h * 100) / 100,
    s: Math.round(s * 100) / 100,
    v: Math.round(v * 100) / 100
  };
}

export function hsvToRgb(h: number, s: number, v: number): RgbColor {
  const hh = Number.isFinite(h) ? ((h % 360) + 360) % 360 : 0;
  const ss = clamp(Number(s), 0, 100) / 100;
  const vv = clamp(Number(v), 0, 100) / 100;

  const c = vv * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = vv - c;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hh < 60) {
    r1 = c;
    g1 = x;
  } else if (hh < 120) {
    r1 = x;
    g1 = c;
  } else if (hh < 180) {
    g1 = c;
    b1 = x;
  } else if (hh < 240) {
    g1 = x;
    b1 = c;
  } else if (hh < 300) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }

  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255)
  };
}

export function rgbToHsl(r: number, g: number, b: number): HslColor {
  const rn = clampByte(r) / 255;
  const gn = clampByte(g) / 255;
  const bn = clampByte(b) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === rn) {
      h = ((gn - bn) / d) % 6;
    } else if (max === gn) {
      h = (bn - rn) / d + 2;
    } else {
      h = (rn - gn) / d + 4;
    }
    h *= 60;
    if (h < 0) {
      h += 360;
    }
  }

  return {
    h: Math.round(h),
    s: Math.round(s * 100),
    l: Math.round(l * 100)
  };
}

export function hslToRgb(h: number, s: number, l: number): RgbColor {
  const hh = Number.isFinite(h) ? ((h % 360) + 360) % 360 : 0;
  const ss = clamp(Number(s), 0, 100) / 100;
  const ll = clamp(Number(l), 0, 100) / 100;

  const c = (1 - Math.abs(2 * ll - 1)) * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = ll - c / 2;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hh < 60) {
    r1 = c;
    g1 = x;
  } else if (hh < 120) {
    r1 = x;
    g1 = c;
  } else if (hh < 180) {
    g1 = c;
    b1 = x;
  } else if (hh < 240) {
    g1 = x;
    b1 = c;
  } else if (hh < 300) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }

  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255)
  };
}

export function rgbToCmyk(r: number, g: number, b: number): CmykColor {
  const rn = clampByte(r) / 255;
  const gn = clampByte(g) / 255;
  const bn = clampByte(b) / 255;
  const k = 1 - Math.max(rn, gn, bn);
  if (k >= 1) {
    return { c: 0, m: 0, y: 0, k: 100 };
  }
  const c = (1 - rn - k) / (1 - k);
  const m = (1 - gn - k) / (1 - k);
  const y = (1 - bn - k) / (1 - k);
  return {
    c: Math.round(c * 100),
    m: Math.round(m * 100),
    y: Math.round(y * 100),
    k: Math.round(k * 100)
  };
}

export function cmykToRgb(c: number, m: number, y: number, k: number): RgbColor {
  const cn = clamp(Number(c), 0, 100) / 100;
  const mn = clamp(Number(m), 0, 100) / 100;
  const yn = clamp(Number(y), 0, 100) / 100;
  const kn = clamp(Number(k), 0, 100) / 100;
  return {
    r: Math.round(255 * (1 - cn) * (1 - kn)),
    g: Math.round(255 * (1 - mn) * (1 - kn)),
    b: Math.round(255 * (1 - yn) * (1 - kn))
  };
}

/**
 * A byte channel as a CDXML `<color>` attribute value (`r`/`g`/`b`, 0–1).
 *
 * ChemDraw truncates floor(float * 255) when reading CDXML colors, so rounding down
 * (e.g. 136/255 -> 0.5333 -> 135.9915 -> 135) shifts ~half of all RGB channels by -1.
 * Ceiling to 4 decimals guarantees exact 256-of-256 lossless round-trip in ChemDraw.
 */
export function rgbByteToCdxmlFloat(byteValue: number): string {
  const b = clampByte(byteValue);
  if (b === 0) return "0";
  if (b === 255) return "1";
  return String(Math.ceil((b / 255) * 10000) / 10000);
}

/** A CDXML `<color>` attribute value back to a byte channel; unparseable reads as 0. */
export function cdxmlFloatToRgbByte(attributeValue: string): number {
  const num = parseFloat(attributeValue);
  if (Number.isNaN(num)) {
    return 0;
  }
  return clampByte(Math.round(clamp(num, 0, 1) * 255));
}

/**
 * The readable text color on a swatch of the given color: whichever of
 * near-black or white has the higher WCAG contrast ratio against it. A
 * fixed luminance threshold picks the weaker option on mid-tones (white on
 * #009E73 is 3.42:1, under the 4.5:1 normal-text floor; near-black is
 * 5.19:1), so both candidates are scored.
 */
export function contrastTextColor(r: number, g: number, b: number): string {
  const toLinear = (channel: number): number => {
    const s = clampByte(channel) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const luminanceOf = (rr: number, gg: number, bb: number): number =>
    0.2126 * toLinear(rr) + 0.7152 * toLinear(gg) + 0.0722 * toLinear(bb);
  const background = luminanceOf(r, g, b);
  const contrastAgainst = (textLuminance: number): number => {
    const lighter = Math.max(background, textLuminance);
    const darker = Math.min(background, textLuminance);
    return (lighter + 0.05) / (darker + 0.05);
  };
  const nearBlack = luminanceOf(0x11, 0x18, 0x27);
  return contrastAgainst(nearBlack) >= contrastAgainst(1) ? "#111827" : "#FFFFFF";
}

/** A named set of preset swatch colors (`#RRGGBB`). */
export interface ColorPalette {
  name: string;
  colors: readonly string[];
}

/**
 * One-click scientific palettes, as shipped in tintZ: Paul Tol's
 * medium-contrast scheme, the Okabe–Ito colorblind-safe scheme, and a set of
 * publication accent colors.
 */
export const PresetColorPalettes: readonly ColorPalette[] = [
  {
    name: "Paul Tol Medium-Contrast",
    colors: ["#EECC66", "#997700", "#EE99AA", "#994455", "#6699CC", "#004488", "#111827"]
  },
  {
    name: "Okabe-Ito (Colorblind-Safe)",
    colors: ["#E69F00", "#56B4E9", "#009E73", "#F0E442", "#0072B2", "#D55E00", "#CC79A7", "#000000"]
  },
  {
    name: "Publication Accents",
    colors: ["#1D4ED8", "#0F766E", "#B91C1C", "#B45309", "#6D28D9", "#BE185D", "#374151"]
  }
];

/** The saved-swatch row a fresh picker starts with (the Paul Tol colors). */
export const DefaultSavedSwatches: readonly string[] = [
  "#004488",
  "#6699CC",
  "#994455",
  "#EE99AA",
  "#997700",
  "#EECC66",
  "#111827"
];
