import { useLayoutEffect, useState, type RefObject } from "react";

import type { SpectrumRoom } from "../nmrSpectrumGeometry";

/** Heights of what stands around the two drawings of a figure, in pixels. None of them depends on the height of a drawing. */
export interface FigureParts {
  /** The top block: menu, actions, "Predicted" line and what stands under it. */
  top: number;
  /** What stands below the spectrum: the bar and its lines. */
  under: number;
  /** The confidence key below the structure. */
  key: number;
  /** In Full size, the height the screen has for the whole figure. */
  screen: number | undefined;
}

/** Room above the structure's drawing in its box; App.css gives `.nmr-structure-box` the same padding. */
export const STRUCTURE_BOX_PADDING_PX = 6;

function measure(root: HTMLElement): FigureParts {
  const heightOf = (selector: string): number => root.querySelector(selector)?.getBoundingClientRect().height ?? 0;
  const modal = root.closest<HTMLElement>(".lf-modal");
  let screen: number | undefined;
  if (modal && modal.clientHeight > 0) {
    const { paddingTop, paddingBottom } = getComputedStyle(modal);
    const borders = root.offsetHeight - root.clientHeight;
    screen = modal.clientHeight - (parseFloat(paddingTop) || 0) - (parseFloat(paddingBottom) || 0) - Math.max(0, borders);
  }
  return { top: heightOf(".nmr-top"), under: heightOf(".nmr-under"), key: heightOf(".nmr-key"), screen };
}

/**
 * Measures those parts before the first paint and follows them as they change. The drawings' heights are worked
 * out from these numbers and from the widths alone, and nothing here looks at a drawing, so a drawing that
 * grows cannot start another round. `place` changes when the parts are other elements.
 */
export function useFigureParts(root: RefObject<HTMLElement | null>, enabled: boolean, place: string): FigureParts | undefined {
  const [parts, setParts] = useState<FigureParts>();
  useLayoutEffect(() => {
    const element = root.current;
    if (!enabled || !element) return undefined;
    const follow = (): void => {
      const next = measure(element);
      setParts((current) => (current && current.top === next.top && current.under === next.under && current.key === next.key &&
        current.screen === next.screen ? current : next));
    };
    follow();
    if (typeof ResizeObserver !== "function") return undefined;
    const observer = new ResizeObserver(follow);
    for (const part of [...element.querySelectorAll(".nmr-top, .nmr-under, .nmr-key"), element.closest(".lf-modal")]) if (part) observer.observe(part);
    return () => observer.disconnect();
  }, [root, enabled, place]);
  return enabled ? parts : undefined;
}

/** The heights the spectrum may grow to: with a taller structure beside it, and to fill the screen in Full size. */
export function spectrumRoom(parts: FigureParts | undefined, wide: boolean, structureHeight: number | undefined, growBeside = true): SpectrumRoom | undefined {
  if (!parts) return undefined;
  const side = structureHeight === undefined ? 0 : structureHeight + STRUCTURE_BOX_PADDING_PX + parts.key;
  const beside = growBeside && wide && side > 0 ? side - parts.under : undefined;
  const screen = parts.screen === undefined ? undefined : parts.screen - parts.top - parts.under - (wide ? 0 : side);
  return beside === undefined && screen === undefined ? undefined
    : { ...(beside !== undefined ? { beside } : {}), ...(screen !== undefined ? { screen } : {}) };
}
