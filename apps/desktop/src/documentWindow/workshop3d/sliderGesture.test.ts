// The slider's gesture rules on their own: when a gesture ends (true: what the slider shows is stored), for each order
// of events that once went wrong. Workshop3dPanelWindow.dom.test.tsx and MainWindow.workshop3d.dom.test.tsx run them
// in the panel and the document.
import { describe, expect, it } from "vitest";
import { SliderGesture } from "./sliderGesture";

const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
const pen = { pointerId: 2, pointerType: "pen", isPrimary: true, button: 0 };
const palm = { pointerId: 3, pointerType: "touch", isPrimary: false, button: 0 };
const plain = true;

describe("a slider's gesture", () => {
  it("ends at the release, the cancel, or a movement without the button, of its own pointer only", () => {
    for (const end of ["up", "cancel", "move"] as const) {
      const gesture = new SliderGesture();
      expect(gesture.press(mouse)).toBe(true);
      expect(gesture.letGo(pen.pointerId, true)).toBe(false);
      expect(gesture.move({ pointerId: 1, buttons: 1 })).toBe(false);
      expect(end === "move" ? gesture.move({ pointerId: 1, buttons: 0 }) : gesture.letGo(1, true)).toBe(true);
      expect(gesture.idle).toBe(true);
      // Gone: its later events end nothing more.
      expect(gesture.move({ pointerId: 1, buttons: 1 })).toBe(false);
      expect(gesture.idle).toBe(true);
    }
  });

  it("lets go at lost capture or a drop, and holds again when the same pointer moves on with its button down", () => {
    for (const lose of ["capture", "drop"] as const) {
      const gesture = new SliderGesture();
      gesture.press(mouse);
      if (lose === "capture") expect(gesture.letGo(1, false)).toBe(true);
      else gesture.drop();
      // An abandoned press keeps nothing from storing: a change now is assistive, a key's gesture is its own.
      expect(gesture.idle).toBe(true);
      gesture.keyDown("ArrowRight", plain);
      expect(gesture.keyUp("ArrowRight")).toBe(true);
      // The drag goes on: one more step, never one per movement.
      expect(gesture.move({ pointerId: 1, buttons: 1 })).toBe(false);
      expect(gesture.idle).toBe(false);
      expect(gesture.letGo(1, true)).toBe(true);
    }
  });

  it("ignores another press while a pointer holds, unless it is the same pointer or the primary one of its kind", () => {
    const gesture = new SliderGesture();
    gesture.press(mouse);
    expect(gesture.press(pen)).toBe(false);
    expect(gesture.press({ ...mouse, pointerId: 4, isPrimary: false })).toBe(false);
    expect(gesture.letGo(pen.pointerId, true)).toBe(false);
    expect(gesture.press({ ...mouse, button: 2 })).toBe(false);
    expect(gesture.press(mouse)).toBe(true);
    expect(gesture.press({ ...mouse, pointerId: 5 })).toBe(true);
    // A palm that rests elsewhere may itself drag: it is the one that holds then.
    const touch = new SliderGesture();
    expect(touch.press(palm)).toBe(true);
    expect(touch.press({ ...palm, pointerId: 6 })).toBe(false);
    expect(touch.letGo(palm.pointerId, true)).toBe(true);
    // Not held any more (capture lost): a new press is taken.
    gesture.letGo(5, false);
    expect(gesture.press(pen)).toBe(true);
  });

  it("stores nothing at a blur while a pointer holds, and ends a key gesture there", () => {
    const gesture = new SliderGesture();
    gesture.press(mouse);
    gesture.keyDown("ArrowUp", plain);
    expect(gesture.blur()).toBe(false);
    expect(gesture.letGo(1, true)).toBe(true);
    gesture.keyDown("ArrowUp", plain);
    expect(gesture.blur()).toBe(true);
    expect(gesture.idle).toBe(true);
  });

  it("makes one step of two arrows held together, and ends at a key that comes up without going down, or at Meta", () => {
    const gesture = new SliderGesture();
    gesture.keyDown("ArrowUp", plain);
    gesture.keyDown("ArrowRight", plain);
    expect(gesture.keyUp("ArrowUp")).toBe(false);
    expect(gesture.keyUp("Shift")).toBe(false);
    expect(gesture.keyUp("ArrowRight")).toBe(true);
    // With Fn let go first, PageUp comes up as ArrowUp.
    gesture.keyDown("PageUp", plain);
    expect(gesture.keyUp("ArrowUp")).toBe(true);
    // macOS swallows the arrow's key-up while Cmd is down.
    gesture.keyDown("ArrowLeft", plain);
    expect(gesture.keyUp("Meta")).toBe(true);
    // With Ctrl, Alt or Meta the key belongs to the system and the menus.
    gesture.keyDown("ArrowLeft", !plain);
    expect(gesture.idle).toBe(true);
    // A key-up while a pointer holds ends nothing.
    gesture.press(mouse);
    gesture.keyDown("End", plain);
    expect(gesture.keyUp("End")).toBe(false);
  });
});
