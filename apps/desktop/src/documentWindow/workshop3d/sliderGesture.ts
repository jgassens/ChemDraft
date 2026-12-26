/** Keys that move a range input. With Ctrl, Alt or Meta they belong to the system and the menus, not to a gesture. */
const SLIDER_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);

/**
 * Who holds a slider: the pointer pressed on it and not seen to let go, whether that pointer holds it now, and which
 * of its keys are down. A method that returns true ended the gesture: what the slider shows is stored.
 */
export class SliderGesture {
  private pressed?: { id: number; type: string };
  private holds = false;
  private readonly keys = new Set<string>();

  /** Neither pointer nor key: a change now comes from assistive technology and is stored at once. */
  get idle(): boolean { return !this.holds && this.keys.size === 0; }

  /**
   * True when the press takes the slider (what was held before is then stored first). While a pointer holds, another
   * is ignored (a palm, a pen during a mouse drag) unless it is that pointer or the primary one of its kind: the
   * old one's release was lost.
   */
  press(event: { pointerId: number; pointerType: string; isPrimary: boolean; button: number }): boolean {
    const held = this.pressed;
    if (event.button !== 0 || (this.holds && held && event.pointerId !== held.id &&
        !(event.isPrimary && event.pointerType === held.type))) return false;
    this.pressed = { id: event.pointerId, type: event.pointerType };
    this.holds = true;
    this.keys.clear();
    return true;
  }

  /** Without its button the release was lost (outside the window, say); with it the drag goes on, also after a store. */
  move(event: { pointerId: number; buttons: number }): boolean {
    if (event.pointerId !== this.pressed?.id) return false;
    if ((event.buttons & 1) === 0) return this.letGo(event.pointerId, true);
    this.holds = true;
    return false;
  }

  /** Release or cancel (`gone`), or lost capture, after which the same pointer moving on with its button holds again. */
  letGo(pointerId: number, gone: boolean): boolean {
    if (pointerId !== this.pressed?.id) return false;
    if (gone) this.pressed = undefined;
    this.holds = false;
    return this.keys.size === 0;
  }

  /** Deactivation, hidden, `pagehide`, closing, Escape, disabled: no key-up or release may ever come. */
  drop(): void { this.holds = false; this.keys.clear(); }

  /** WebView2 and WebKit blur the slider or its window for a moment in mid-click: only a key gesture ends. */
  blur(): boolean { this.keys.clear(); return !this.holds; }

  /** `plain`: without Ctrl, Alt or Meta. */
  keyDown(key: string, plain: boolean): void { if (plain && SLIDER_KEYS.has(key)) this.keys.add(key); }

  /**
   * Ends when no key is left, when one comes up that never went down (with Fn let go first PageUp comes up as
   * ArrowUp), or when Meta comes up (macOS swallows key-ups while Cmd is down). Two arrows held are one step.
   */
  keyUp(key: string): boolean {
    if (key === "Meta") this.keys.clear();
    else if (!SLIDER_KEYS.has(key)) return false;
    else if (!this.keys.delete(key)) this.keys.clear();
    return this.idle;
  }
}
