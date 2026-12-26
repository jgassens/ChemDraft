import { useLayoutEffect, useState, type ReactNode } from "react";

/**
 * A box that scrolls sideways by itself. It is a Tab stop only while its content is wider than it is, so that the
 * arrow keys can scroll it; a box with nothing to scroll is passed over. Its ring is in App.css.
 */
export function ScrollBox({ className, label, children }: { className: string; label: string; children: ReactNode }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    if (!box) return;
    const measure = () => setOverflows(box.scrollWidth > box.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    // Either the box or what is in it can change width.
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, [box]);
  return (
    <div ref={setBox} className={className} {...(overflows ? { tabIndex: 0, role: "group", "aria-label": label } : {})}>
      {children}
    </div>
  );
}
