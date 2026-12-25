import { type RefObject, useLayoutEffect } from "react";
import { documentZoomVisibleRect } from "../../documentZoom";
import { beginTransformEntry } from "../../transformEntryHold";
import { placeBoxAgainstObject } from "../../window-manager/popoverPlacement";
import { RULER_THICKNESS } from "./rulersAndTape";

/**
 * The typed-angle box and the stretch box live in the page (owner decision 2026-12-23). This is the
 * whole of what they do beside the typing, which they never touch: keep inside the visible drawing
 * area, and tell `transformEntryHold` where they are so floating windows over them hide.
 */

const SHIFT_X = "--cd-entry-shift-x";
const SHIFT_Y = "--cd-entry-shift-y";
const PLACEMENT = "entryPlacement";

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * The visible parts of the status row, which is drawn over the bottom of the canvas (App.css,
 * `.status-row`, z-index 1000): the chips that hold text (the status, the warnings count, the modifier
 * hint, the build stamp), not the empty space between them, and not a chip with no text. A wrapped
 * status is up to three lines tall, so its chip is taller. In client pixels, like the box.
 */
function statusTextRects(doc: Document): DOMRect[] {
  const row = doc.querySelector<HTMLElement>("[data-status-row]");
  if (!row) return [];
  const chips = new Set<Element>();
  for (const element of row.querySelectorAll("*")) {
    if (!Array.from(element.childNodes).some((node) => node.nodeType === 3 && (node.textContent ?? "").trim() !== "")) continue;
    let chip: Element = element;
    while (chip.parentElement && chip.parentElement !== row && !chip.parentElement.classList.contains("status-row-main")) {
      chip = chip.parentElement;
    }
    chips.add(chip);
  }
  return [...chips].map((chip) => chip.getBoundingClientRect()).filter((box) => box.width > 0 && box.height > 0);
}

/**
 * Moves the box inside the visible drawing area (the canvas without its scrollbars and rulers, and
 * above the status text where that would otherwise lie over it): normal place first, then the other
 * side of the object, then moved in as far as needed. Only two style variables change (the CSS adds
 * them to the box's own transform), so the box is never remounted and neither focus nor the caret
 * moves. A box that fits is left exactly where it is. Returns what was done, for tests.
 */
export function placeEntryBox(form: HTMLElement, side: "above" | "below"): "unchanged" | "flipped" | "moved" {
  form.style.removeProperty(SHIFT_X);
  form.style.removeProperty(SHIFT_Y);
  delete form.dataset[PLACEMENT];
  const canvas = form.closest<HTMLElement>(".canvas-region");
  const frame = form.offsetParent ?? form.parentElement;
  if (!canvas || !frame) return "unchanged";
  const box = form.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return "unchanged"; // Not laid out.
  const object = frame.getBoundingClientRect();
  const visible = documentZoomVisibleRect(
    canvas.getBoundingClientRect(), canvas, canvas.classList.contains("rulers-visible") ? RULER_THICKNESS : 0
  );
  if (!(visible.width > 0 && visible.height > 0)) return "unchanged";
  const place = (bottom: number) => placeBoxAgainstObject({
    box: { width: box.width, height: box.height },
    at: { x: box.left, y: box.top },
    object: { left: object.left, top: object.top, right: object.right, bottom: object.bottom },
    side,
    area: { left: visible.left, top: visible.top, right: visible.left + visible.width, bottom }
  });
  const bottom = visible.top + visible.height;
  let placed = place(bottom);
  // The status text is drawn over the canvas: where the box would sit over some of it, the text's top
  // edge is the bottom of the area instead (the other side of the object, or moved up). Else untouched.
  const under = statusTextRects(form.ownerDocument).filter((text) =>
    placed.x < text.right && text.left < placed.x + box.width && placed.y < text.bottom && text.top < placed.y + box.height);
  if (under.length > 0) {
    const textTop = Math.min(...under.map((text) => text.top));
    if (textTop > visible.top) placed = place(Math.min(bottom, textTop));
  }
  // The shift is in CSS pixels of the box's own space; the page may draw that space scaled.
  const scale = form.offsetWidth > 0 ? box.width / form.offsetWidth : 1;
  const dx = (placed.x - box.left) / scale;
  const dy = (placed.y - box.top) / scale;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01)) return "unchanged";
  if (Math.abs(dx) >= 0.01) form.style.setProperty(SHIFT_X, `${round(dx)}px`);
  if (Math.abs(dy) >= 0.01) form.style.setProperty(SHIFT_Y, `${round(dy)}px`);
  const result = placed.flipped ? "flipped" : "moved";
  form.dataset[PLACEMENT] = result;
  return result;
}

/**
 * Everything that decides where the box is drawn, on the page and on the screen: the object's
 * frame, the visible area, the box's size, the rulers, the status text over the canvas, and the
 * document window's place and scale.
 * It changes on a scroll, a zoom, a resize of the window, a move of the window, a preview that
 * moves the object. Placing the box changes none of it.
 */
export function entryBoxSignature(form: HTMLElement): string {
  const view = typeof window === "undefined" ? undefined : window;
  const canvas = form.closest<HTMLElement>(".canvas-region");
  const frame = form.offsetParent ?? form.parentElement;
  const numbers = (box: DOMRect) => [box.left, box.top, box.width, box.height].map((value) => Math.round(value * 10) / 10);
  const rect = (element: Element | null | undefined) => {
    const box = element?.getBoundingClientRect();
    return box ? numbers(box) : [];
  };
  return JSON.stringify([
    rect(frame), rect(canvas), canvas?.clientWidth, canvas?.clientHeight, canvas?.classList.contains("rulers-visible"),
    form.offsetWidth, form.offsetHeight,
    // The status text's places: the box moves when the text wraps or changes.
    statusTextRects(form.ownerDocument).map(numbers),
    view?.screenX, view?.screenY, view?.outerWidth, view?.outerHeight, view?.devicePixelRatio
  ]);
}

/**
 * One entry per opening of a box (`entryKey` is the entry's start document, so typed text, which
 * only changes the draft, is never a new entry). The layout effect places the box before the first
 * paint and begins the entry; a frame loop then follows scrolling, zooming and moving without
 * remounting anything. Cleanup ends the entry, which is every way the box closes and unmounts.
 */
export function useTransformEntryBox(
  formRef: RefObject<HTMLFormElement | null>, entryKey: unknown, side: "above" | "below"
): void {
  useLayoutEffect(() => {
    const form = formRef.current;
    if (!form) return undefined;
    const entry = beginTransformEntry({
      rect: () => {
        const box = form.getBoundingClientRect();
        return { x: box.left, y: box.top, width: box.width, height: box.height };
      }
    });
    let signature = entryBoxSignature(form);
    placeEntryBox(form, side);
    const view = typeof window === "undefined" ? undefined : window;
    let frame: number | undefined;
    const tick = () => {
      const next = entryBoxSignature(form);
      if (next !== signature) {
        signature = next;
        placeEntryBox(form, side);
        entry.moved();
      }
      frame = view?.requestAnimationFrame(tick);
    };
    if (typeof view?.requestAnimationFrame === "function") frame = view.requestAnimationFrame(tick);
    return () => {
      if (frame !== undefined) view?.cancelAnimationFrame(frame);
      entry.end();
    };
  }, [formRef, entryKey, side]);
}
