import { describe, expect, it } from "vitest";
import {
  atomLabelColorFromStyle,
  bondColorFromStyle,
  ringFillStyleFromStyle,
  withAtomLabelColor,
  withAtomLabelColors,
  withBondColor,
  withBondColors,
  withRingFillStyle,
  withoutMoleculeColors,
  type MoleculeStyleRecord
} from "./colorStyles";

describe("bond and atom label colors", () => {
  it("reads stored colors and reports absent ones as undefined", () => {
    const style: MoleculeStyleRecord = {
      bondColors: { b1: "#c03080" },
      atomLabelColors: { a1: "#1f5fbf" }
    };
    expect(bondColorFromStyle(style, "b1")).toBe("#c03080");
    expect(bondColorFromStyle(style, "b2")).toBeUndefined();
    expect(atomLabelColorFromStyle(style, "a1")).toBe("#1f5fbf");
    expect(atomLabelColorFromStyle({}, "a1")).toBeUndefined();
  });

  it("reads malformed maps and entries as absent, as the renderer does", () => {
    expect(bondColorFromStyle({ bondColors: "#123456" }, "b1")).toBeUndefined();
    expect(bondColorFromStyle({ bondColors: ["#123456"] }, "b1")).toBeUndefined();
    expect(bondColorFromStyle({ bondColors: { b1: 42 } }, "b1")).toBeUndefined();
    expect(atomLabelColorFromStyle({ atomLabelColors: null }, "a1")).toBeUndefined();
  });

  it("sets a color without mutating the input or dropping other keys", () => {
    const style: MoleculeStyleRecord = {
      stylePresetId: "chemdraft.synthetic",
      bondColors: { b1: "#000000" }
    };
    const next = withBondColor(style, "b2", "#c03080");
    expect(next).toEqual({
      stylePresetId: "chemdraft.synthetic",
      bondColors: { b1: "#000000", b2: "#c03080" }
    });
    expect(style).toEqual({
      stylePresetId: "chemdraft.synthetic",
      bondColors: { b1: "#000000" }
    });
    expect(next).not.toBe(style);
    expect(next.bondColors).not.toBe(style.bondColors);
  });

  it("trims written colors and clears on undefined or blank", () => {
    const style = withAtomLabelColor({}, "a1", "  #1f5fbf  ");
    expect(style).toEqual({ atomLabelColors: { a1: "#1f5fbf" } });
    expect(withAtomLabelColor(style, "a1", undefined)).toEqual({});
    expect(withAtomLabelColor(style, "a1", "   ")).toEqual({});
  });

  it("stores prototype-named ids as own properties", () => {
    // "__proto__" is a valid document id; plain assignment would invoke the
    // inherited setter and drop the entry instead of storing it.
    const style = withAtomLabelColor({}, "__proto__", "#123456");
    expect(atomLabelColorFromStyle(style, "__proto__")).toBe("#123456");
    expect(Object.prototype.hasOwnProperty.call(style.atomLabelColors, "__proto__")).toBe(true);
    const bulk = withBondColors({}, { ["__proto__"]: "#c03080", b1: "#000000" });
    expect(bondColorFromStyle(bulk, "__proto__")).toBe("#c03080");
    expect(bondColorFromStyle(bulk, "b1")).toBe("#000000");
    expect(withAtomLabelColor(style, "__proto__", undefined)).toEqual({});
  });

  it("drops the map key when its last entry clears, keeping other maps", () => {
    const style: MoleculeStyleRecord = {
      bondColors: { b1: "#c03080" },
      atomLabelColors: { a1: "#1f5fbf" }
    };
    expect(withBondColor(style, "b1", undefined)).toEqual({
      atomLabelColors: { a1: "#1f5fbf" }
    });
  });

  it("preserves entries it does not understand instead of deleting them", () => {
    const style: MoleculeStyleRecord = { bondColors: { b1: 42, b2: "#000000" } };
    expect(withBondColor(style, "b2", undefined)).toEqual({ bondColors: { b1: 42 } });
  });

  it("sets and clears many colors at once", () => {
    const style: MoleculeStyleRecord = { bondColors: { b1: "#000000", b2: "#111111" } };
    const next = withBondColors(style, { b2: undefined, b3: "#c03080", b4: "#1f5fbf" });
    expect(next).toEqual({ bondColors: { b1: "#000000", b3: "#c03080", b4: "#1f5fbf" } });
    expect(style).toEqual({ bondColors: { b1: "#000000", b2: "#111111" } });

    const atoms = withAtomLabelColors({}, { a1: "#c03080", a2: undefined });
    expect(atoms).toEqual({ atomLabelColors: { a1: "#c03080" } });
  });

  it("replaces a malformed map rather than spreading it", () => {
    expect(withBondColor({ bondColors: "#123456" }, "b1", "#c03080")).toEqual({
      bondColors: { b1: "#c03080" }
    });
  });
});

describe("ring fill styles", () => {
  const ringKey = "b1|b2|b3|b4|b5|b6";

  it("reads a stored fill and reports an absent ring as empty", () => {
    const style: MoleculeStyleRecord = {
      ringStyles: { [ringKey]: { fillColor: "#eecc66", fillOpacity: 0.5 } }
    };
    expect(ringFillStyleFromStyle(style, ringKey)).toEqual({
      fillColor: "#eecc66",
      fillOpacity: 0.5
    });
    expect(ringFillStyleFromStyle(style, "b7|b8|b9")).toEqual({});
    expect(ringFillStyleFromStyle({}, ringKey)).toEqual({});
    expect(ringFillStyleFromStyle({ ringStyles: "nope" }, ringKey)).toEqual({});
  });

  it("reads fields the renderer ignores as absent and clamps opacity", () => {
    const style: MoleculeStyleRecord = {
      ringStyles: {
        [ringKey]: { fillColor: "  ", fillPaint: { kind: "solid" }, fillOpacity: 4 }
      }
    };
    expect(ringFillStyleFromStyle(style, ringKey)).toEqual({ fillOpacity: 1 });
    const negative: MoleculeStyleRecord = {
      ringStyles: { [ringKey]: { fillOpacity: -2 } }
    };
    expect(ringFillStyleFromStyle(negative, ringKey)).toEqual({ fillOpacity: 0 });
  });

  it("normalizes paints the renderer accepts instead of rejecting them", () => {
    // The layout engine clamps a solid paint's opacity to 1; strict schema
    // parsing used to void the whole paint, so a read/write round-trip
    // deleted it.
    const style: MoleculeStyleRecord = {
      ringStyles: {
        [ringKey]: { fillPaint: { kind: "solid", color: "#123456", opacity: 1.5 } }
      }
    };
    expect(ringFillStyleFromStyle(style, ringKey)).toEqual({
      fillPaint: { kind: "solid", color: "#123456", opacity: 1 }
    });
    const roundTripped = withRingFillStyle(style, ringKey, ringFillStyleFromStyle(style, ringKey));
    expect(ringFillStyleFromStyle(roundTripped, ringKey)).toEqual({
      fillPaint: { kind: "solid", color: "#123456", opacity: 1 }
    });
  });

  it("sets a fill without mutating the input", () => {
    const style: MoleculeStyleRecord = { fillColor: "#ffffff" };
    const next = withRingFillStyle(style, ringKey, { fillColor: "#eecc66", fillOpacity: 0.5 });
    expect(next).toEqual({
      fillColor: "#ffffff",
      ringStyles: { [ringKey]: { fillColor: "#eecc66", fillOpacity: 0.5 } }
    });
    expect(style).toEqual({ fillColor: "#ffffff" });
  });

  it("stores \"none\" as an explicit fill suppression", () => {
    const next = withRingFillStyle({ fillColor: "#eecc66" }, ringKey, { fillColor: "none" });
    expect(next).toEqual({
      fillColor: "#eecc66",
      ringStyles: { [ringKey]: { fillColor: "none" } }
    });
    expect(ringFillStyleFromStyle(next, ringKey)).toEqual({ fillColor: "none" });
  });

  it("setting a fillColor removes a stored fillPaint, and vice versa", () => {
    const painted = withRingFillStyle({}, ringKey, {
      fillPaint: { kind: "solid", color: "#1d7f68", opacity: 0.4 }
    });
    expect(ringFillStyleFromStyle(painted, ringKey)).toEqual({
      fillPaint: { kind: "solid", color: "#1d7f68", opacity: 0.4 }
    });

    const colored = withRingFillStyle(painted, ringKey, { fillColor: "#eecc66" });
    expect(colored).toEqual({ ringStyles: { [ringKey]: { fillColor: "#eecc66" } } });

    const repainted = withRingFillStyle(colored, ringKey, {
      fillPaint: { kind: "none" },
      fillOpacity: 2
    });
    expect(repainted).toEqual({
      ringStyles: { [ringKey]: { fillPaint: { kind: "none" }, fillOpacity: 1 } }
    });
  });

  it("preserves other fields on the ring record and other rings", () => {
    const style: MoleculeStyleRecord = {
      ringStyles: {
        [ringKey]: { fillColor: "#000000", visualEffects: [{ kind: "glow" }] },
        "b7|b8|b9": { fillColor: "#111111" }
      }
    };
    const next = withRingFillStyle(style, ringKey, { fillColor: "#eecc66" });
    expect(next).toEqual({
      ringStyles: {
        [ringKey]: { fillColor: "#eecc66", visualEffects: [{ kind: "glow" }] },
        "b7|b8|b9": { fillColor: "#111111" }
      }
    });
  });

  it("clearing a fill keeps other ring fields and drops empty records", () => {
    const withEffects: MoleculeStyleRecord = {
      ringStyles: { [ringKey]: { fillColor: "#eecc66", visualEffects: [{ kind: "glow" }] } }
    };
    expect(withRingFillStyle(withEffects, ringKey, undefined)).toEqual({
      ringStyles: { [ringKey]: { visualEffects: [{ kind: "glow" }] } }
    });

    const plain: MoleculeStyleRecord = {
      ringStyles: { [ringKey]: { fillColor: "#eecc66", fillOpacity: 0.5 } }
    };
    expect(withRingFillStyle(plain, ringKey, undefined)).toEqual({});
    expect(plain).toEqual({
      ringStyles: { [ringKey]: { fillColor: "#eecc66", fillOpacity: 0.5 } }
    });
  });
});

describe("withoutMoleculeColors", () => {
  it("removes all three color maps and keeps everything else", () => {
    const style: MoleculeStyleRecord = {
      stylePresetId: "chemdraft.synthetic",
      fillColor: "#ffffff",
      bondColors: { b1: "#c03080" },
      atomLabelColors: { a1: "#1f5fbf" },
      ringStyles: { "b1|b2|b3": { fillColor: "#eecc66" } }
    };
    expect(withoutMoleculeColors(style)).toEqual({
      stylePresetId: "chemdraft.synthetic",
      fillColor: "#ffffff"
    });
    expect(style.bondColors).toEqual({ b1: "#c03080" });
  });

  it("keeps non-color ring fields such as visual effects", () => {
    const style: MoleculeStyleRecord = {
      ringStyles: {
        "b1|b2|b3": {
          fillColor: "#eecc66",
          fillOpacity: 0.5,
          visualEffects: [{ kind: "shadow" }]
        },
        "b4|b5|b6": { fillPaint: { kind: "solid", color: "#123456" } }
      }
    };
    expect(withoutMoleculeColors(style)).toEqual({
      ringStyles: { "b1|b2|b3": { visualEffects: [{ kind: "shadow" }] } }
    });
  });
});
