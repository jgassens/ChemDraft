import { useLayoutEffect, useState, type RefObject } from "react";

import { BAR_ONE_LINE_MIN_WIDTH_PX, ROOMY_FIGURE_MIN_WIDTH_PX, WIDE_FIGURE_MIN_WIDTH_PX } from "./nmrLook";

/** How the figure of the NMR look is laid out at the width of its white box. */
export interface NmrFigureShape {
  /** The wide layout: buttons at the right, the bar under the spectrum and beside the structure. */
  wide: boolean;
  /** Wide enough for more room above the shift labels. */
  roomy: boolean;
  /** Too narrow for the bar to stay on one line. */
  tight: boolean;
}

const NARROW: NmrFigureShape = { wide: false, roomy: false, tight: false };

export function nmrFigureShapeOf(width: number | undefined): NmrFigureShape {
  if (width === undefined || !(width > 0)) return NARROW;
  return { wide: width >= WIDE_FIGURE_MIN_WIDTH_PX, roomy: width >= ROOMY_FIGURE_MIN_WIDTH_PX, tight: width < BAR_ONE_LINE_MIN_WIDTH_PX };
}

/** The layout of the figure, from its box's width. Measured before the first paint and followed as it changes.
 * `place` names where the box is: Full size draws the figure in another element, which is measured in its turn. */
export function useNmrFigureShape(box: RefObject<HTMLElement | null>, enabled: boolean, place: string): NmrFigureShape {
  const [shape, setShape] = useState<NmrFigureShape>(NARROW);
  useLayoutEffect(() => {
    const element = box.current;
    if (!enabled || !element) return undefined;
    const apply = (width: number): void => {
      const next = nmrFigureShapeOf(width);
      setShape((current) => (current.wide === next.wide && current.roomy === next.roomy && current.tight === next.tight ? current : next));
    };
    apply(element.getBoundingClientRect().width);
    if (typeof ResizeObserver !== "function") return undefined;
    const observer = new ResizeObserver((entries) => {
      const entry = entries.filter((candidate) => candidate.target === element).at(-1);
      apply(entry?.contentRect?.width ?? element.getBoundingClientRect().width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [box, enabled, place]);
  return shape;
}
