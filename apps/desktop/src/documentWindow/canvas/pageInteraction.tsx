import type { ReactNode } from "react";
import { createPortal } from "react-dom";

export function objectHoverOwner(target: EventTarget | null): string | undefined {
  if (!(target instanceof Element)) return undefined;
  const owner = target.closest("[data-page-svg-object-visual], [data-object-controls], [data-object-chrome], [data-object-id]");
  return owner?.getAttribute("data-page-svg-object-visual") ?? owner?.getAttribute("data-object-controls") ??
    owner?.getAttribute("data-object-chrome") ?? owner?.getAttribute("data-object-id") ?? undefined;
}

export function PageInteractionPortal({ target, children }: { target: HTMLDivElement | null; children: ReactNode }) {
  // Static rendering has no mounted DOM target. Keep its affordance markup available.
  return target ? createPortal(children, target) : <>{children}</>;
}
