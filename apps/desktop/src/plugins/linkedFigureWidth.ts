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

/** The marker of the zero-height element inside a figure box that the observer watches. */
export const WIDTH_PROBE_CLASS = "lf-width-probe";

/** The element whose size says how wide a box is. It is as wide as the box and has no height, so
 * nothing the drawing does to the box's height changes it, and the observer never sees a change
 * that its own redraw caused. A box without one is watched itself. */
function probeOf(box: HTMLElement): Element {
  return Array.from(box.children).find((child) => child.classList.contains(WIDTH_PROBE_CLASS)) ?? box;
}

/**
 * The widths of the two figure boxes. They are measured before the first paint and whenever the
 * boxes are created again (`place` changes), then followed as they change. An observer reports at
 * most once per frame, before the paint, and both widths are applied together, so a resize costs
 * one new drawing per frame. The boxes' widths never depend on the drawings in them, except through
 * the page's scroll bar: a taller drawing can bring it in, which narrows the box. The panel reserves
 * the bar's place where the browser allows it (`scrollbar-gutter`, in App.css); where it does not,
 * a box that goes back to the width it had before a scroll bar waits until it has rested there,
 * so that a drawing and a bar cannot take turns at the speed of the frames.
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
    // The width a box had before a scroll bar narrowed it, the width it was last seen at, and
    // whether waiting for it to rest at the former width has been done once already.
    let before: { spectrum?: number; structure?: number } = {};
    const lastSeen: { spectrum?: number; structure?: number } = {};
    let waited: { spectrum?: boolean; structure?: boolean } = {};
    let timer: number | undefined;
    const apply = (next: FigureWidths): void => {
      if (next.spectrum === current.spectrum && next.structure === current.structure) return;
      current = next;
      setWidths(next);
    };
    const observer = new ResizeObserver((entries) => {
      if (window.innerWidth !== windowWidth) {
        windowWidth = window.innerWidth;
        before = {};
        waited = {};
      }
      const next = { ...current, resizing: true };
      let holding = false;
      for (const [name, box] of boxes) {
        const probe = box ? probeOf(box) : undefined;
        const entry = entries.filter((candidate) => candidate.target === probe).at(-1);
        const width = box && entry ? innerWidthOf(box, entry.contentRect?.width) : undefined;
        if (width === undefined) continue;
        lastSeen[name] = width;
        if (width === current[name]) continue;
        if (width === before[name]) {
          // Perhaps the scroll bar going away again. Draw at this width once the box rests at it.
          holding ||= !waited[name];
          continue;
        }
        before[name] = width < current[name] && current[name] - width <= SCROLL_BAR_WIDTH ? current[name] : undefined;
        next[name] = width;
      }
      window.clearTimeout(timer);
      timer = undefined;
      if (holding) {
        timer = window.setTimeout(() => {
          timer = undefined;
          const rested = { ...current, resizing: true };
          for (const [name] of boxes) {
            if (before[name] === undefined || lastSeen[name] !== before[name] || rested[name] === before[name]) continue;
            rested[name] = before[name]!;
            waited[name] = true;
            before[name] = undefined;
          }
          apply(rested);
        }, RESIZE_REST_MS);
      }
      if (next.spectrum === current.spectrum && next.structure === current.structure) return;
      current = next;
      flushSync(() => setWidths(next));
    });
    for (const [, box] of boxes) if (box) observer.observe(probeOf(box));
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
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
