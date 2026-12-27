/** Keys that move a range input. With Ctrl, Alt or Meta they belong to the system and the menus, not to a gesture. */
const SLIDER_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);

/**
 * Who holds a slider: a pointer (its id), a key, or nothing. One holder and no memory of what went down, so a lost
 * release or key-up never outlasts the next complete press or drag. A method that returns true ended a gesture: what
 * the slider shows is stored.
 */
export class SliderGesture {
  private holder?: number | "key";

  /** Neither pointer nor key: a change now comes from assistive technology and is stored at once. */
  get idle(): boolean { return this.holder === undefined; }

  /** The pointer that holds the slider, if one does: while it does, its release is listened for on the whole window. */
  get pointer(): number | undefined { return typeof this.holder === "number" ? this.holder : undefined; }

  /**
   * True when the press takes the slider (what was held before is then stored first): any primary press does, since a
   * holder's release may have been lost. A press that is not primary is ignored while a pointer holds (a palm).
   */
  press(event: { pointerId: number; isPrimary: boolean; button: number }): boolean {
    if (event.button !== 0 || (!event.isPrimary && typeof this.holder === "number")) return false;
    this.holder = event.pointerId;
    return true;
  }

  /**
   * Without its button the holder's release was lost (outside the window, say). With it, a pointer takes a slider that
   * nothing holds, its press seen or not: a drag that goes on after a store is one more step, not one per movement.
   */
  move(event: { pointerId: number; buttons: number }): boolean {
    if ((event.buttons & 1) === 0) return this.letGo(event.pointerId);
    this.holder ??= event.pointerId;
    return false;
  }

  /** Release, cancel or lost capture of the holder. */
  letGo(pointerId: number): boolean {
    if (this.holder !== pointerId) return false;
    this.holder = undefined;
    return true;
  }

  /** Deactivation, hidden, `pagehide`, closing, Escape, disabled: no key-up or release may ever come. */
  drop(): void { this.holder = undefined; }

  /** WebView2 and WebKit blur the slider or its window for a moment in mid-click: only a key gesture ends. */
  blur(): boolean { if (typeof this.holder !== "number") this.drop(); return this.idle; }

  /** `plain`: without Ctrl, Alt or Meta. True when it ends a pointer's hold, as lost capture does. */
  keyDown(key: string, plain: boolean): boolean {
    if (!plain || !SLIDER_KEYS.has(key)) return false;
    const pointer = typeof this.holder === "number";
    this.holder = "key";
    return pointer;
  }

  /**
   * Any slider key coming up ends a key gesture: with Fn let go first PageUp comes up as ArrowUp, and two arrows held
   * may make two steps. So does Meta, since macOS swallows key-ups while Cmd is down.
   */
  keyUp(key: string): boolean {
    if (this.holder !== "key" || (key !== "Meta" && !SLIDER_KEYS.has(key))) return false;
    this.holder = undefined;
    return true;
  }
}
