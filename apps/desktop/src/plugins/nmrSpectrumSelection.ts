import type { DocumentObject } from "@chemdraft/chem-core";

/**
 * What a paste needs to know of a copied spectrum, apart from how it is drawn: that a selection is one, and how to make
 * it smaller. Pure and light, so the document workflow can use it without the drawing code.
 */

/** The id of the group in the copy, which marks a selection as a spectrum for the paste that fits it to the page. */
export const NMR_SPECTRUM_GROUP_ID = "nmr-spectrum";

/** The shape of ChemDraft's selection format, with the parts a spectrum copy fills. */
export interface NmrSpectrumSelection {
  kind: "chemdraft-selection";
  version: 1;
  objects: DocumentObject[];
  selectionIds: string[];
  bounds: { x: number; y: number; width: number; height: number; centerX: number; centerY: number };
}

/** Whether a selection is a spectrum copy: the group of that copy is in it, alone selected. */
export function isNmrSpectrumSelection(selection: { objects: readonly DocumentObject[]; selectionIds: readonly string[] }): boolean {
  return selection.selectionIds.length === 1 && selection.selectionIds[0] === NMR_SPECTRUM_GROUP_ID
    && selection.objects.some((object) => object.type === "group" && object.id === NMR_SPECTRUM_GROUP_ID);
}

const scaled = (value: number, factor: number): number => Math.round(value * factor * 1000) / 1000;

function scaledPath(pathD: string, factor: number): string {
  return pathD.replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi, (number) => String(scaled(Number(number), factor)));
}

/**
 * The same selection at `factor` times the size, everything in proportion: positions, sizes of boxes, text sizes, line
 * widths and dashes. The objects are copied; the selection given is left as it is.
 */
export function scaleNmrSpectrumSelection<T extends NmrSpectrumSelection>(selection: T, factor: number): T {
  const point = (value: { x: number; y: number }): { x: number; y: number } => ({ x: scaled(value.x, factor), y: scaled(value.y, factor) });
  const objects = selection.objects.map((original): DocumentObject => {
    const object = structuredClone(original) as DocumentObject;
    object.x = scaled(object.x, factor);
    object.y = scaled(object.y, factor);
    object.width = scaled(object.width, factor);
    object.height = scaled(object.height, factor);
    if (object.type === "text") {
      const style = object.style as Record<string, unknown>;
      for (const key of ["fontSizePx", "letterSpacingPx", "paragraphSpacingPx"]) {
        if (typeof style[key] === "number") style[key] = scaled(style[key], factor);
      }
    } else if (object.type === "graphic") {
      const style = object.style as Record<string, unknown>;
      if (typeof style.strokeWidth === "number") style.strokeWidth = scaled(style.strokeWidth, factor);
      if (typeof style.strokeDasharray === "string") style.strokeDasharray = scaledPath(style.strokeDasharray, factor);
      const data = object.data;
      if (data.lineStart) data.lineStart = point(data.lineStart);
      if (data.lineEnd) data.lineEnd = point(data.lineEnd);
      if (data.pathD) data.pathD = scaledPath(data.pathD, factor);
      if (data.pathNodes) data.pathNodes = data.pathNodes.map((node) => ({ point: point(node.point) }));
    }
    return object;
  });
  const { x, y, width, height } = selection.bounds;
  const bounds = { x: scaled(x, factor), y: scaled(y, factor), width: width * factor, height: height * factor, centerX: 0, centerY: 0 };
  bounds.centerX = bounds.x + bounds.width / 2;
  bounds.centerY = bounds.y + bounds.height / 2;
  return { ...selection, objects, bounds };
}
