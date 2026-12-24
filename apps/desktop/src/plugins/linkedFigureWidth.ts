import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

/** Width of a figure whose box cannot be measured. */
export const FALLBACK_FIGURE_WIDTH = 680;
const LEAST_FIGURE_WIDTH = 160;
/** Widest scroll bar a page may show beside its content. */
const SCROLL_BAR_WIDTH = 24;
/** How long a window's width must rest before a slow drawing follows it. */
const RESIZE_REST_MS = 120;

export interface FigureWidths {
  spectrum: number;
  structure: number;
  /** The widths come from a resize that may still be going on. */
  resizing: boolean;
}

/** Whole CSS pixels inside an element's border, or undefined where nothing is laid out. */
function innerWidthOf(element: Element, contentWidth?: number): number | undefined {
  let width = contentWidth;
  if (width === undefined) {
    const { offsetWidth = 0, clientWidth = 0 } = element as HTMLElement;
    width = element.getBoundingClientRect().width - (offsetWidth - clientWidth);
  }
  return width > 0 ? Math.max(LEAST_FIGURE_WIDTH, Math.floor(width)) : undefined;
}

/**
 * The widths of the two figure boxes. They are measured before the first paint and whenever the
 * boxes are created again (`place` changes), then followed as they change. An observer reports at
 * most once per frame, before the paint, and both widths are applied together, so a resize costs
 * one new drawing per frame. The boxes' widths never depend on the drawings in them.
 */
export function useFigureWidths(
  spectrumBox: RefObject<HTMLElement | null>, structureBox: RefObject<HTMLElement | null>, place: string
): FigureWidths | undefined {
  const [widths, setWidths] = useState<FigureWidths>();
  useLayoutEffect(() => {
    const boxes = [["spectrum", spectrumBox.current], ["structure", structureBox.current]] as const;
    const measured = (name: "spectrum" | "structure"): number => {
      const box = boxes.find(([key]) => key === name)![1];
      return (box && innerWidthOf(box)) ?? FALLBACK_FIGURE_WIDTH;
    };
    let current: FigureWidths = { spectrum: measured("spectrum"), structure: measured("structure"), resizing: false };
    setWidths(current);
    if (typeof ResizeObserver !== "function") return undefined;
    let windowWidth = window.innerWidth;
    // A drawing's height follows its width, so a wider drawing can bring in the page's scroll bar,
    // which makes the box narrower, the drawing lower, and the scroll bar go away again. In an
    // unchanged window a box therefore does not return to the width it had before a scroll bar.
    let beforeScrollBar: { spectrum?: number; structure?: number } = {};
    const observer = new ResizeObserver((entries) => {
      if (window.innerWidth !== windowWidth) {
        windowWidth = window.innerWidth;
        beforeScrollBar = {};
      }
      const next = { ...current, resizing: true };
      for (const [name, box] of boxes) {
        const entry = entries.filter((candidate) => candidate.target === box).at(-1);
        const width = box && entry ? innerWidthOf(box, entry.contentRect?.width) : undefined;
        if (width === undefined || width === current[name] || width === beforeScrollBar[name]) continue;
        beforeScrollBar[name] = width < current[name] && current[name] - width <= SCROLL_BAR_WIDTH ? current[name] : undefined;
        next[name] = width;
      }
      if (next.spectrum === current.spectrum && next.structure === current.structure) return;
      current = next;
      flushSync(() => setWidths(next));
    });
    for (const [, box] of boxes) if (box) observer.observe(box);
    return () => observer.disconnect();
  }, [spectrumBox, structureBox, place]);
  return widths;
}

/** `value` at once, or, while `wait` holds, the last value until the new one has rested. */
export function useRestedValue(value: number | undefined, wait: boolean): number | undefined {
  const [rested, setRested] = useState(value);
  const waiting = wait && rested !== undefined && value !== undefined && rested !== value;
  if (!waiting && rested !== value) setRested(value);
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = window.setTimeout(() => setRested(value), RESIZE_REST_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, value]);
  return waiting ? rested : value;
}
