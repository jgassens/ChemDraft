/**
 * A ref callback that keeps one passive `scroll` listener on whichever element React hands it: the previous element's is
 * removed when the ref is detached or moved to a new element. An effect with no dependencies read `canvasRegionRef.current`
 * once and stayed on the element it found, so a canvas element that mounted again was never listened to.
 */
export function followScrollListener(onScroll: () => void): (element: HTMLElement | null) => void {
  let current: HTMLElement | null = null;
  return (element) => {
    if (element === current) return;
    current?.removeEventListener("scroll", onScroll);
    current = element;
    current?.addEventListener("scroll", onScroll, { passive: true });
  };
}
