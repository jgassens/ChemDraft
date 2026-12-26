// The slider's gesture rules on their own: when a gesture ends (true: what the slider shows is stored), for each order
// of events that once went wrong. Workshop3dPanelWindow.dom.test.tsx and MainWindow.workshop3d.dom.test.tsx run them
// in the panel and the document.
import { describe, expect, it } from "vitest";
import { SliderGesture } from "./sliderGesture";

const mouse = { pointerId: 1, isPrimary: true, button: 0 };
const pen = { pointerId: 2, isPrimary: true, button: 0 };
const palm = { pointerId: 3, isPrimary: false, button: 0 };
const plain = true;

describe("a slider's gesture", () => {
  it("ends at the release, the cancel, lost capture, or a movement without the button, of its holder only", () => {
    for (const end of ["up", "move"] as const) {
      const gesture = new SliderGesture();
      expect(gesture.press(mouse)).toBe(true);
      expect(gesture.letGo(pen.pointerId)).toBe(false);
      expect(gesture.move({ pointerId: 1, buttons: 1 })).toBe(false);
      expect(end === "move" ? gesture.move({ pointerId: 1, buttons: 0 }) : gesture.letGo(1)).toBe(true);
      expect(gesture.idle).toBe(true);
      // Its later events end nothing more.
      expect(gesture.letGo(1)).toBe(false);
      expect(gesture.move({ pointerId: 1, buttons: 0 })).toBe(false);
    }
  });

  it("is taken by any pointer that moves on with its button down while nothing holds, press seen or not", () => {
    for (const lose of ["capture", "drop", "nothing pressed"] as const) {
      const gesture = new SliderGesture();
      if (lose !== "nothing pressed") gesture.press(mouse);
      if (lose === "capture") expect(gesture.letGo(1)).toBe(true);
      else gesture.drop();
      expect(gesture.idle).toBe(true);
      // One more step, never one per movement.
      expect(gesture.move({ pointerId: 1, buttons: 1 })).toBe(false);
      expect(gesture.idle).toBe(false);
      expect(gesture.move({ pointerId: 2, buttons: 1 })).toBe(false);
      expect(gesture.letGo(2)).toBe(false);
      expect(gesture.letGo(1)).toBe(true);
    }
  });

  it("is taken by any primary press, whatever its kind, and ignores one that is not primary while a pointer holds", () => {
    const gesture = new SliderGesture();
    expect(gesture.press({ ...mouse, button: 2 })).toBe(false);
    expect(gesture.press(mouse)).toBe(true);
    // A mouse release lost: the pen takes the slider, and the mouse's release ends nothing.
    expect(gesture.press(pen)).toBe(true);
    expect(gesture.letGo(mouse.pointerId)).toBe(false);
    expect(gesture.press(palm)).toBe(false);
    expect(gesture.letGo(palm.pointerId)).toBe(false);
    expect(gesture.letGo(pen.pointerId)).toBe(true);
    // A palm that rests elsewhere may itself drag when nothing holds.
    expect(gesture.press(palm)).toBe(true);
    expect(gesture.press({ ...palm, pointerId: 6 })).toBe(false);
    expect(gesture.letGo(palm.pointerId)).toBe(true);
    // A key gesture whose key-up was lost holds nothing up.
    gesture.keyDown("ArrowUp", plain);
    expect(gesture.press(palm)).toBe(true);
  });

  it("ends a pointer's hold at a slider key going down, and the key gesture at its key-up", () => {
    const gesture = new SliderGesture();
    gesture.press(mouse);
    expect(gesture.keyDown("Shift", plain)).toBe(false);
    expect(gesture.keyDown("ArrowRight", !plain)).toBe(false);
    expect(gesture.keyUp("ArrowRight")).toBe(false);
    expect(gesture.keyDown("ArrowRight", plain)).toBe(true);
    expect(gesture.idle).toBe(false);
    // The pointer's release now ends nothing; the key's key-up ends the key gesture.
    expect(gesture.letGo(1)).toBe(false);
    expect(gesture.keyUp("ArrowRight")).toBe(true);
    expect(gesture.idle).toBe(true);
  });

  it("stores nothing at a blur while a pointer holds, and ends a key gesture there", () => {
    const gesture = new SliderGesture();
    gesture.press(mouse);
    expect(gesture.blur()).toBe(false);
    expect(gesture.letGo(1)).toBe(true);
    gesture.keyDown("ArrowUp", plain);
    expect(gesture.blur()).toBe(true);
    expect(gesture.idle).toBe(true);
  });

  it("ends a key gesture at the key-up of any slider key or of Meta, also after a lost key-up", () => {
    const gesture = new SliderGesture();
    // ArrowLeft's key-up never comes: Home's ends both.
    gesture.keyDown("ArrowLeft", plain);
    gesture.keyDown("Home", plain);
    expect(gesture.keyUp("Shift")).toBe(false);
    expect(gesture.keyUp("Home")).toBe(true);
    expect(gesture.keyUp("ArrowLeft")).toBe(false);
    // Two arrows held: each key-up may end a step.
    gesture.keyDown("ArrowUp", plain);
    gesture.keyDown("ArrowRight", plain);
    expect(gesture.keyUp("ArrowUp")).toBe(true);
    gesture.keyDown("ArrowRight", plain);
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
    expect(gesture.keyUp("End")).toBe(false);
    expect(gesture.keyUp("Meta")).toBe(false);
  });
});
