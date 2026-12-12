import { describe, expect, it } from "vitest";
import {
  DefaultSavedSwatches,
  PresetColorPalettes,
  cdxmlFloatToRgbByte,
  cmykToRgb,
  contrastTextColor,
  hslToRgb,
  hsvToRgb,
  parseHexColor,
  rgbByteToCdxmlFloat,
  rgbToCmyk,
  rgbToHex,
  rgbToHsl,
  rgbToHsv
} from "./color";

describe("hex colors", () => {
  it("formats bytes as uppercase #RRGGBB and clamps out-of-range channels", () => {
    expect(rgbToHex(0, 68, 136)).toBe("#004488");
    expect(rgbToHex(255, 255, 255)).toBe("#FFFFFF");
    expect(rgbToHex(300, -5, 127.6)).toBe("#FF0080");
  });

  it("parses #RGB and #RRGGBB, with or without the hash", () => {
    expect(parseHexColor("#004488")).toEqual({ r: 0, g: 68, b: 136 });
    expect(parseHexColor("004488")).toEqual({ r: 0, g: 68, b: 136 });
    expect(parseHexColor("#048")).toEqual({ r: 0, g: 68, b: 136 });
    expect(parseHexColor("  #eecc66  ")).toEqual({ r: 238, g: 204, b: 102 });
  });

  it("rejects anything that is not a 3- or 6-digit hex color", () => {
    for (const input of ["", "#", "#12", "#1234", "#12345", "#1234567", "#GGGGGG", "red", "0x004488"]) {
      expect(parseHexColor(input)).toBeUndefined();
    }
  });

  it("round-trips every preset palette color through hex", () => {
    for (const palette of PresetColorPalettes) {
      for (const hex of palette.colors) {
        const rgb = parseHexColor(hex);
        expect(rgb).toBeDefined();
        expect(rgbToHex(rgb!.r, rgb!.g, rgb!.b)).toBe(hex);
      }
    }
  });
});

describe("HSV conversion", () => {
  it("converts the primaries and grays", () => {
    expect(rgbToHsv(255, 0, 0)).toEqual({ h: 0, s: 100, v: 100 });
    expect(rgbToHsv(0, 255, 0)).toEqual({ h: 120, s: 100, v: 100 });
    expect(rgbToHsv(0, 0, 255)).toEqual({ h: 240, s: 100, v: 100 });
    expect(rgbToHsv(0, 0, 0)).toEqual({ h: 0, s: 0, v: 0 });
    expect(rgbToHsv(255, 255, 255)).toEqual({ h: 0, s: 0, v: 100 });
  });

  it("round-trips RGB through HSV within a byte", () => {
    const samples: Array<[number, number, number]> = [
      [0, 68, 136],
      [238, 204, 102],
      [153, 68, 85],
      [18, 52, 86],
      [200, 30, 90],
      [1, 2, 3],
      [254, 253, 252]
    ];
    for (const [r, g, b] of samples) {
      const hsv = rgbToHsv(r, g, b);
      const back = hsvToRgb(hsv.h, hsv.s, hsv.v);
      expect(Math.abs(back.r - r)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.g - g)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.b - b)).toBeLessThanOrEqual(1);
    }
  });

  it("wraps hue and clamps saturation and value", () => {
    expect(hsvToRgb(360, 100, 100)).toEqual({ r: 255, g: 0, b: 0 });
    expect(hsvToRgb(-120, 100, 100)).toEqual({ r: 0, g: 0, b: 255 });
    expect(hsvToRgb(0, 250, 250)).toEqual({ r: 255, g: 0, b: 0 });
    expect(hsvToRgb(Number.NaN, 100, 100)).toEqual({ r: 255, g: 0, b: 0 });
  });
});

describe("HSL conversion", () => {
  it("converts the primaries and grays", () => {
    expect(rgbToHsl(255, 0, 0)).toEqual({ h: 0, s: 100, l: 50 });
    expect(rgbToHsl(0, 0, 0)).toEqual({ h: 0, s: 0, l: 0 });
    expect(rgbToHsl(255, 255, 255)).toEqual({ h: 0, s: 0, l: 100 });
    expect(hslToRgb(240, 100, 50)).toEqual({ r: 0, g: 0, b: 255 });
  });

  it("round-trips RGB through HSL within a few bytes (whole-percent channels)", () => {
    const samples: Array<[number, number, number]> = [
      [0, 68, 136],
      [238, 204, 102],
      [153, 68, 85],
      [18, 52, 86]
    ];
    for (const [r, g, b] of samples) {
      const hsl = rgbToHsl(r, g, b);
      const back = hslToRgb(hsl.h, hsl.s, hsl.l);
      expect(Math.abs(back.r - r)).toBeLessThanOrEqual(3);
      expect(Math.abs(back.g - g)).toBeLessThanOrEqual(3);
      expect(Math.abs(back.b - b)).toBeLessThanOrEqual(3);
    }
  });
});

describe("CMYK conversion", () => {
  it("converts black, white, and a primary", () => {
    expect(rgbToCmyk(0, 0, 0)).toEqual({ c: 0, m: 0, y: 0, k: 100 });
    expect(rgbToCmyk(255, 255, 255)).toEqual({ c: 0, m: 0, y: 0, k: 0 });
    expect(rgbToCmyk(255, 0, 0)).toEqual({ c: 0, m: 100, y: 100, k: 0 });
    expect(cmykToRgb(0, 0, 0, 100)).toEqual({ r: 0, g: 0, b: 0 });
    expect(cmykToRgb(100, 0, 0, 0)).toEqual({ r: 0, g: 255, b: 255 });
  });

  it("round-trips RGB through CMYK within a few bytes (whole-percent channels)", () => {
    const samples: Array<[number, number, number]> = [
      [0, 68, 136],
      [238, 204, 102],
      [153, 68, 85]
    ];
    for (const [r, g, b] of samples) {
      const cmyk = rgbToCmyk(r, g, b);
      const back = cmykToRgb(cmyk.c, cmyk.m, cmyk.y, cmyk.k);
      expect(Math.abs(back.r - r)).toBeLessThanOrEqual(3);
      expect(Math.abs(back.g - g)).toBeLessThanOrEqual(3);
      expect(Math.abs(back.b - b)).toBeLessThanOrEqual(3);
    }
  });
});

describe("CDXML float channels", () => {
  it("round-trips all 256 byte values losslessly, including through a truncating reader", () => {
    for (let byte = 0; byte <= 255; byte += 1) {
      const attribute = rgbByteToCdxmlFloat(byte);
      expect(cdxmlFloatToRgbByte(attribute)).toBe(byte);
      // The reader this guards against truncates floor(float * 255).
      expect(Math.floor(parseFloat(attribute) * 255)).toBe(byte);
    }
  });

  it("writes the endpoints plainly and clamps out-of-range bytes", () => {
    expect(rgbByteToCdxmlFloat(0)).toBe("0");
    expect(rgbByteToCdxmlFloat(255)).toBe("1");
    expect(rgbByteToCdxmlFloat(-10)).toBe("0");
    expect(rgbByteToCdxmlFloat(999)).toBe("1");
  });

  it("reads unparseable or out-of-range attributes safely", () => {
    expect(cdxmlFloatToRgbByte("")).toBe(0);
    expect(cdxmlFloatToRgbByte("not-a-number")).toBe(0);
    expect(cdxmlFloatToRgbByte("-0.5")).toBe(0);
    expect(cdxmlFloatToRgbByte("2")).toBe(255);
    expect(cdxmlFloatToRgbByte("0.5")).toBe(128);
  });
});

describe("contrast text color", () => {
  it("puts near-black text on light swatches and white on dark ones", () => {
    expect(contrastTextColor(255, 255, 255)).toBe("#111827");
    expect(contrastTextColor(238, 204, 102)).toBe("#111827");
    expect(contrastTextColor(0, 0, 0)).toBe("#FFFFFF");
    expect(contrastTextColor(0, 68, 136)).toBe("#FFFFFF");
    // Mid-tones: near-black beats white on ratio (6.00:1 vs 2.96:1 on the
    // gray; 5.19:1 vs 3.42:1 on Okabe-Ito green), where a fixed luminance
    // threshold used to pick white and fail the 4.5:1 normal-text floor.
    expect(contrastTextColor(150, 150, 150)).toBe("#111827");
    expect(contrastTextColor(0, 158, 115)).toBe("#111827");
  });
});

describe("preset palettes", () => {
  it("ships the Paul Tol, Okabe-Ito, and Publication Accents palettes", () => {
    expect(PresetColorPalettes.map((palette) => palette.name)).toEqual([
      "Paul Tol Medium-Contrast",
      "Okabe-Ito (Colorblind-Safe)",
      "Publication Accents"
    ]);
    expect(PresetColorPalettes[0]!.colors).toEqual([
      "#EECC66",
      "#997700",
      "#EE99AA",
      "#994455",
      "#6699CC",
      "#004488",
      "#111827"
    ]);
    expect(PresetColorPalettes[1]!.colors).toHaveLength(8);
    expect(PresetColorPalettes[2]!.colors).toHaveLength(7);
  });

  it("starts saved swatches from the Paul Tol colors", () => {
    expect(DefaultSavedSwatches).toEqual([
      "#004488",
      "#6699CC",
      "#994455",
      "#EE99AA",
      "#997700",
      "#EECC66",
      "#111827"
    ]);
    expect(new Set(DefaultSavedSwatches)).toEqual(new Set(PresetColorPalettes[0]!.colors));
  });
});
