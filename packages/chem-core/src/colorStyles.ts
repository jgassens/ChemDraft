import { GraphicPaintSchema, type GraphicPaint } from "./schemas";

/**
 * Typed access to the per-molecule color maps stored in a molecule object's
 * style metadata record:
 *
 * - `bondColors`: bond id → color, drawn instead of the drawing style's
 *   `bondColor` for that bond.
 * - `atomLabelColors`: atom id → color, drawn instead of the drawing style's
 *   `atomLabelColor` for that atom's label.
 * - `ringStyles`: ring key → ring fill record (`fillColor`, `fillPaint`,
 *   `fillOpacity`). A ring key is the ring's bond ids, sorted and
 *   "|"-joined (layout-engine's `moleculeFillCycleKey`).
 *
 * The style record itself stays an untyped metadata record in the document
 * schema, so these helpers are the typed boundary: reads parse exactly what
 * the layout engine accepts (a non-record map or a non-string entry reads as
 * absent), and writes produce a new style record without mutating the old
 * one, preserving every unrelated key and entry — including entries this
 * module does not understand, which the renderer ignores but the document
 * keeps.
 *
 * Ring fill precedence, as the renderer applies it: `fillPaint` wins over
 * `fillColor`; a `fillColor` of `"none"` (any case) suppresses the fill for
 * that ring even when the molecule as a whole has one; a ring with no fill
 * record falls back to the molecule-level `fillPaint`/`fillColor`. Setting a
 * `fillColor` therefore removes any `fillPaint` (and vice versa), so the
 * value just written is the value that renders.
 */

/** A molecule object's style metadata record. */
export type MoleculeStyleRecord = Record<string, unknown>;

/** One ring's fill, as stored under `ringStyles[ringKey]`. */
export interface RingFillStyle {
  /** `#RRGGBB`, or `"none"` to suppress this ring's fill. */
  fillColor?: string;
  fillPaint?: GraphicPaint;
  /** 0–1; clamped on read and write, as the renderer clamps it. */
  fillOpacity?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Store `value` as an own enumerable property. Plain assignment would invoke
 * the inherited `__proto__` setter for that id — a valid id under the
 * document schema — and silently drop the entry instead of storing it.
 */
function setOwnEntry(map: Record<string, unknown>, id: string, value: unknown): void {
  Object.defineProperty(map, id, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  });
}

function colorMapValue(style: MoleculeStyleRecord, mapKey: string, id: string): string | undefined {
  const map = style[mapKey];
  if (!isRecord(map)) {
    return undefined;
  }
  const color = map[id];
  return typeof color === "string" ? color : undefined;
}

function withColorMapEntries(
  style: MoleculeStyleRecord,
  mapKey: string,
  entries: Readonly<Record<string, string | undefined>>
): MoleculeStyleRecord {
  const existing = style[mapKey];
  const map: Record<string, unknown> = isRecord(existing) ? { ...existing } : {};
  for (const [id, color] of Object.entries(entries)) {
    const trimmed = color?.trim();
    if (trimmed) {
      setOwnEntry(map, id, trimmed);
    } else {
      delete map[id];
    }
  }
  const next = { ...style };
  if (Object.keys(map).length > 0) {
    next[mapKey] = map;
  } else {
    delete next[mapKey];
  }
  return next;
}

/** The color stored for one bond, or `undefined` for the drawing style's. */
export function bondColorFromStyle(style: MoleculeStyleRecord, bondId: string): string | undefined {
  return colorMapValue(style, "bondColors", bondId);
}

/** The color stored for one atom label, or `undefined` for the drawing style's. */
export function atomLabelColorFromStyle(
  style: MoleculeStyleRecord,
  atomId: string
): string | undefined {
  return colorMapValue(style, "atomLabelColors", atomId);
}

/**
 * A new style record with one bond's color set, or cleared when `color` is
 * `undefined` or blank. The input record is not mutated.
 */
export function withBondColor(
  style: MoleculeStyleRecord,
  bondId: string,
  color: string | undefined
): MoleculeStyleRecord {
  return withColorMapEntries(style, "bondColors", { [bondId]: color });
}

/**
 * A new style record with one atom label's color set, or cleared when
 * `color` is `undefined` or blank. The input record is not mutated.
 */
export function withAtomLabelColor(
  style: MoleculeStyleRecord,
  atomId: string,
  color: string | undefined
): MoleculeStyleRecord {
  return withColorMapEntries(style, "atomLabelColors", { [atomId]: color });
}

/**
 * A new style record with many bond colors set or cleared at once (an
 * `undefined` or blank value clears that bond). The input record is not
 * mutated.
 */
export function withBondColors(
  style: MoleculeStyleRecord,
  colors: Readonly<Record<string, string | undefined>>
): MoleculeStyleRecord {
  return withColorMapEntries(style, "bondColors", colors);
}

/**
 * A new style record with many atom label colors set or cleared at once (an
 * `undefined` or blank value clears that atom). The input record is not
 * mutated.
 */
export function withAtomLabelColors(
  style: MoleculeStyleRecord,
  colors: Readonly<Record<string, string | undefined>>
): MoleculeStyleRecord {
  return withColorMapEntries(style, "atomLabelColors", colors);
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * A stored paint normalized the way the layout engine reads it
 * (`graphicPaintFromMetadata`): out-of-range opacities and gradient
 * coordinates clamp instead of voiding the paint, gradient stops sanitize
 * and sort, and fewer than two usable stops fall back to the renderer's
 * default pair. Strict schema parsing alone would reject paints the
 * renderer happily draws, and a read/write round-trip would then delete
 * them. Returns `undefined` for values the renderer also ignores.
 */
function normalizeGraphicPaint(value: unknown): GraphicPaint | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  let normalized: unknown;
  if (value.kind === "none") {
    normalized = { kind: "none" };
  } else if (value.kind === "solid" && typeof value.color === "string") {
    normalized = {
      kind: "solid",
      color: value.color,
      ...(finiteNumber(value.opacity) ? { opacity: clamp01(value.opacity) } : {})
    };
  } else if (
    value.kind === "linear-gradient" &&
    value.units === "object" &&
    finiteNumber(value.x1) &&
    finiteNumber(value.y1) &&
    finiteNumber(value.x2) &&
    finiteNumber(value.y2) &&
    Array.isArray(value.stops)
  ) {
    normalized = {
      kind: "linear-gradient",
      units: "object",
      x1: clamp01(value.x1),
      y1: clamp01(value.y1),
      x2: clamp01(value.x2),
      y2: clamp01(value.y2),
      stops: normalizeGradientStops(value.stops)
    };
  } else if (
    value.kind === "radial-gradient" &&
    value.units === "object" &&
    finiteNumber(value.cx) &&
    finiteNumber(value.cy) &&
    finiteNumber(value.r) &&
    Array.isArray(value.stops)
  ) {
    normalized = {
      kind: "radial-gradient",
      units: "object",
      cx: clamp01(value.cx),
      cy: clamp01(value.cy),
      r: Math.max(0, value.r),
      ...(finiteNumber(value.fx) ? { fx: clamp01(value.fx) } : {}),
      ...(finiteNumber(value.fy) ? { fy: clamp01(value.fy) } : {}),
      stops: normalizeGradientStops(value.stops)
    };
  } else {
    return undefined;
  }
  const paint = GraphicPaintSchema.safeParse(normalized);
  return paint.success ? paint.data : undefined;
}

function normalizeGradientStops(stops: unknown[]): { offset: number; color: string; opacity?: number }[] {
  const sanitized = stops
    .flatMap((stop) => {
      if (!isRecord(stop) || !finiteNumber(stop.offset) || typeof stop.color !== "string") {
        return [];
      }
      return [
        {
          offset: clamp01(stop.offset),
          color: stop.color,
          ...(finiteNumber(stop.opacity) ? { opacity: clamp01(stop.opacity) } : {})
        }
      ];
    })
    .sort((left, right) => left.offset - right.offset);
  return sanitized.length >= 2
    ? sanitized
    : [
        { offset: 0, color: "#1d7f68" },
        { offset: 1, color: "#ffffff" }
      ];
}

/**
 * The fill stored for one ring. Fields the renderer would ignore (a blank
 * `fillColor`, a malformed `fillPaint`, a non-finite `fillOpacity`) read as
 * absent; a paint the renderer accepts reads back normalized (opacities and
 * gradient coordinates clamped), and `fillOpacity` is clamped to 0–1.
 */
export function ringFillStyleFromStyle(
  style: MoleculeStyleRecord,
  ringKey: string
): RingFillStyle {
  const ringStyles = style.ringStyles;
  const record = isRecord(ringStyles) ? ringStyles[ringKey] : undefined;
  if (!isRecord(record)) {
    return {};
  }
  const fill: RingFillStyle = {};
  if (typeof record.fillColor === "string" && record.fillColor.trim().length > 0) {
    fill.fillColor = record.fillColor.trim();
  }
  const paint = normalizeGraphicPaint(record.fillPaint);
  if (paint !== undefined) {
    fill.fillPaint = paint;
  }
  if (typeof record.fillOpacity === "number" && Number.isFinite(record.fillOpacity)) {
    fill.fillOpacity = Math.min(1, Math.max(0, record.fillOpacity));
  }
  return fill;
}

/**
 * A new style record with one ring's fill set, or cleared when `fill` is
 * `undefined`. Setting `fillColor` removes any stored `fillPaint` and
 * setting `fillPaint` removes any stored `fillColor`, matching the
 * renderer's precedence; `fillColor: "none"` suppresses the ring's fill
 * against a molecule-level fill. Other fields on the ring's record (effects
 * and anything this module does not know) are preserved. The input record
 * is not mutated.
 */
export function withRingFillStyle(
  style: MoleculeStyleRecord,
  ringKey: string,
  fill: RingFillStyle | undefined
): MoleculeStyleRecord {
  const existing = style.ringStyles;
  const ringStyles: Record<string, unknown> = isRecord(existing) ? { ...existing } : {};
  const previous = ringStyles[ringKey];
  const record: Record<string, unknown> = isRecord(previous) ? { ...previous } : {};

  delete record.fillColor;
  delete record.fillPaint;
  delete record.fillOpacity;
  if (fill?.fillPaint !== undefined) {
    record.fillPaint = fill.fillPaint;
  } else if (fill?.fillColor !== undefined && fill.fillColor.trim().length > 0) {
    record.fillColor = fill.fillColor.trim();
  }
  if (fill?.fillOpacity !== undefined && Number.isFinite(fill.fillOpacity)) {
    record.fillOpacity = Math.min(1, Math.max(0, fill.fillOpacity));
  }

  if (Object.keys(record).length > 0) {
    setOwnEntry(ringStyles, ringKey, record);
  } else {
    delete ringStyles[ringKey];
  }
  const next = { ...style };
  if (Object.keys(ringStyles).length > 0) {
    next.ringStyles = ringStyles;
  } else {
    delete next.ringStyles;
  }
  return next;
}

/**
 * A new style record with every per-bond, per-atom-label, and per-ring color
 * removed. Ring records keep their non-color fields (visual effects and
 * anything else stored beside the fill); a ring record left empty drops
 * out. Molecule-level fill and all other style keys are preserved. The
 * input record is not mutated.
 */
export function withoutMoleculeColors(style: MoleculeStyleRecord): MoleculeStyleRecord {
  const next = { ...style };
  delete next.bondColors;
  delete next.atomLabelColors;
  if (isRecord(style.ringStyles)) {
    const ringStyles: Record<string, unknown> = {};
    for (const [ringKey, value] of Object.entries(style.ringStyles)) {
      if (!isRecord(value)) {
        continue;
      }
      const record = { ...value };
      delete record.fillColor;
      delete record.fillPaint;
      delete record.fillOpacity;
      if (Object.keys(record).length > 0) {
        setOwnEntry(ringStyles, ringKey, record);
      }
    }
    if (Object.keys(ringStyles).length > 0) {
      next.ringStyles = ringStyles;
    } else {
      delete next.ringStyles;
    }
  } else {
    delete next.ringStyles;
  }
  return next;
}
