// Joins the page's pointer events to its live models: press, move, release, cancel, lost capture, Esc, double click,
// hover and the cursor. Pointer events only, so mouse, trackpad, pen and touch take one path on every system.
import { SPIN_PULL_CURSORS } from "../atomPull/SpinAtomPullView";
import type { LiveModel3d, LiveModel3dCursor, LiveModel3dPointer } from "./liveModel";

export interface LiveModel3dPointerOptions {
  /** The element the page's pointer events reach (the page's SVG); listened to before the page's own tools. */
  target: Element;
  /** The page's live models in drawing order: the last is on top and is asked first. */
  models: () => readonly LiveModel3d[];
  /** A client point in page units. */
  toPage: (clientX: number, clientY: number) => { x: number; y: number };
  /** Whether something drawn over `model` takes the pointer there, so the model must not. */
  covered?: (model: LiveModel3d, at: { x: number; y: number }, eventTarget: EventTarget | null) => boolean;
  /** Sets the cursor over the page; undefined gives the page its own back. */
  setCursor?: (cursor: string | undefined) => void;
}

/** The CSS cursor for each kind: turning and pulling look as they do in Spin 3D. */
export const LIVE_MODEL3D_CURSORS: Record<LiveModel3dCursor, string> = {
  grab: SPIN_PULL_CURSORS.grab, grabbing: SPIN_PULL_CURSORS.grabbing, turn: SPIN_PULL_CURSORS.turn,
  move: "move", "nwse-resize": "nwse-resize", "nesw-resize": "nesw-resize"
};

/** Listens until the returned function is called; a press a model takes never reaches the page's tools. */
export function connectLiveModel3dPointer(options: LiveModel3dPointerOptions): () => void {
  const { target } = options;
  const view = target.ownerDocument.defaultView;
  let held: { model: LiveModel3d; pointerId: number } | undefined;
  /** The click that ends a press a model took is the model's too. */
  let swallowClick = false;
  /** Alt was down during a press a model took: its release is not a menu key (Windows would open the menu bar). */
  let altUsed = false;
  let cursor: string | undefined;

  const pointerOf = (event: PointerEvent | MouseEvent): LiveModel3dPointer => {
    const { x, y } = options.toPage(event.clientX, event.clientY);
    const pointer = event as Partial<PointerEvent>;
    return {
      pointerId: pointer.pointerId ?? 1, x, y, pointerType: pointer.pointerType || "mouse", button: event.button, altKey: event.altKey
    };
  };
  const showCursor = (next: LiveModel3dCursor | undefined) => {
    const css = next && LIVE_MODEL3D_CURSORS[next];
    if (css === cursor) return;
    cursor = css;
    options.setCursor?.(css);
  };
  const covered = (model: LiveModel3d, pointer: LiveModel3dPointer, event: Event) =>
    options.covered?.(model, pointer, event.target) === true;
  const topAt = (pointer: LiveModel3dPointer, event: Event) =>
    [...options.models()].reverse().find(model => model.hitTest(pointer) !== undefined && !covered(model, pointer, event));
  const eat = (event: Event) => {
    event.stopPropagation();
    event.preventDefault();
  };

  const down = (event: PointerEvent) => {
    // A touch or pen drag sends no click after its release: a click to swallow belongs to that press only.
    swallowClick = false;
    const pointer = pointerOf(event);
    if (held && held.pointerId !== pointer.pointerId) {
      // A second pointer never takes the first one's hold, whether or not the models share one.
      if (topAt(pointer, event)) eat(event);
      return;
    }
    if (held) {
      // The same pointer pressed again: its release was lost somewhere, so it was never let go (an edit does nothing).
      const { model, pointerId } = held;
      held = undefined;
      model.release(pointerId, true);
    }
    for (const model of [...options.models()].reverse()) {
      if (covered(model, pointer, event)) continue;
      const answer = model.press(pointer);
      if (answer === undefined) continue;
      eat(event);
      if (answer === "held") {
        held = { model, pointerId: pointer.pointerId };
        altUsed = event.altKey;
        try {
          target.setPointerCapture(pointer.pointerId);
        } catch {
          // A pointer the system does not let be captured still sends its moves here while over the page.
        }
        showCursor(model.cursorAt());
      }
      return;
    }
  };
  const move = (event: PointerEvent) => {
    const pointer = pointerOf(event);
    if (held && held.pointerId === pointer.pointerId) {
      event.stopPropagation();
      altUsed ||= event.altKey;
      held.model.move(pointer);
      return;
    }
    if (held) return;
    const top = topAt(pointer, event);
    for (const model of options.models()) model.hoverAt(model === top ? pointer : undefined);
    showCursor(top?.cursorAt(pointer));
  };
  const up = (event: PointerEvent) => {
    if (!held || held.pointerId !== (event.pointerId ?? 1)) return;
    event.stopPropagation();
    const { model, pointerId } = held;
    held = undefined;
    swallowClick = event.type === "pointerup";
    const at = pointerOf(event);
    // A cancel or a lost capture is not a let-go: an edit held by it does nothing. A let-go edit acts where it was let
    // go, which need not be where the last move was.
    model.release(pointerId, event.type !== "pointerup", event.type === "pointerup" ? at : undefined);
    try {
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
    } catch {
      // Already released.
    }
    showCursor(model.cursorAt(at));
  };
  const leave = () => {
    if (held) return;
    for (const model of options.models()) model.hoverAt(undefined);
    showCursor(undefined);
  };
  const click = (event: MouseEvent) => {
    if (!swallowClick) return;
    swallowClick = false;
    event.stopPropagation();
  };
  const double = (event: MouseEvent) => {
    const pointer = pointerOf(event);
    const top = topAt(pointer, event);
    if (top?.doubleClick(pointer)) eat(event);
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === "Alt" && held) altUsed = true;
    if (event.key !== "Escape") return;
    const models = held ? [held.model] : options.models();
    if (models.some(model => model.escape())) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };

  const keyUp = (event: KeyboardEvent) => {
    if (event.key !== "Alt" || !altUsed) return;
    altUsed = false;
    event.preventDefault();
  };
  // Alt released in another window never arrives here; an edit held is given up there.
  const blur = () => {
    altUsed = false;
    held?.model.blurred?.();
  };

  const listeners: [EventTarget | null, string, EventListener][] = [
    [target, "pointerdown", down as EventListener],
    [target, "pointermove", move as EventListener],
    [target, "pointerup", up as EventListener],
    [target, "pointercancel", up as EventListener],
    [target, "lostpointercapture", up as EventListener],
    [target, "pointerleave", leave],
    [target, "click", click as EventListener],
    [target, "dblclick", double as EventListener],
    [view, "keydown", key as EventListener],
    [view, "keyup", keyUp as EventListener],
    [view, "blur", blur]
  ];
  for (const [on, type, listener] of listeners) on?.addEventListener(type, listener, true);
  return () => {
    for (const [on, type, listener] of listeners) on?.removeEventListener(type, listener, true);
    if (held) {
      // Not let go: an edit held does nothing.
      held.model.release(held.pointerId, true);
      held = undefined;
    }
    showCursor(undefined);
  };
}
