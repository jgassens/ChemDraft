// @vitest-environment jsdom
// Exactly one box scrolls in each 3D Workshop panel. In the native panel a scroll container inside the content box
// took the wheel with nothing to scroll (Chromium, WebKitGTK); macOS WebKit scrolled anyway. The wheel itself is a hand
// test: these are the rules that decide it.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const css = readFileSync(resolve("apps/desktop/src/App.css"), "utf8");

/** Whether an element's own rules make it a scroll container, as browsers judge it: `clip` and `visible` do not. */
function scrolls(element: Element): boolean {
  const style = getComputedStyle(element);
  const overflow = [style.overflow, style.overflowX, style.overflowY, style.getPropertyValue("overflow")]
    .filter(Boolean).some(value => value.split(/\s+/).some(part => part !== "visible" && part !== "clip"));
  const overscroll = style.getPropertyValue("overscroll-behavior");
  return overflow || (overscroll !== "" && overscroll !== "auto");
}

/** The panel's markup, as Workshop3dPanelWindow and Workshop3dBrowserPanel draw it. */
const CONTROLS = `
  <div class="workshop3d-body">
    <div class="workshop3d-switch" role="radiogroup"><button type="button">2D</button></div>
    <div class="workshop3d-fields">
      <label class="workshop3d-field"><span>Style</span><select class="native-dialog-panel-select"><option>Stick</option></select></label>
      <label class="workshop3d-field workshop3d-range"><span>Depth fade<b>30%</b></span><input type="range"></label>
      <div class="workshop3d-size-block"><div class="workshop3d-size-row"><label class="workshop3d-field"><span>Size</span>
        <span class="workshop3d-size-input"><input type="number"><span>%</span></span></label>
        <button type="button" class="workshop3d-100">100%</button></div><p class="workshop3d-status" role="alert">Size</p></div>
      <button type="button" class="workshop3d-draw-view">Draw 3D View</button>
      <p class="workshop3d-status" role="status">Atoms can't be pulled.</p>
    </div>
    <p class="workshop3d-hint">Drag space to turn</p>
  </div>`;

describe("the 3D Workshop panels' scrolling", () => {
  let style: HTMLStyleElement;
  beforeAll(() => {
    style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    document.body.innerHTML = `
      <aside class="plugin-panel-shell workshop3d-native-shell" data-workshop3d-panel="native">
        <div class="palette-title plugin-panel-window-title"><span class="palette-title-label">3D Workshop</span></div>
        <div class="workshop3d-native-content">${CONTROLS}</div>
      </aside>
      <section class="web-floating-palette workshop3d-panel" data-workshop3d-panel="browser">
        <div class="palette-title"><span class="palette-title-label">3D Workshop</span></div>
        ${CONTROLS}
      </section>`;
  });
  afterAll(() => {
    style.remove();
    document.body.replaceChildren();
  });

  it("scrolls the native panel by its content box alone, which keeps the wheel from the window", () => {
    const content = document.querySelector(".workshop3d-native-content")!;
    expect(getComputedStyle(content).overflow).toBe("auto");
    expect(getComputedStyle(content).getPropertyValue("overscroll-behavior")).toBe("contain");
    const inside = [...content.querySelectorAll("*")].filter(scrolls);
    expect(inside.map(element => `${element.tagName} ${element.className}`)).toEqual([]);
    const body = content.querySelector(".workshop3d-body")!;
    expect(getComputedStyle(body).overflow).toBe("visible");
    expect(getComputedStyle(body).getPropertyValue("overscroll-behavior")).toBe("auto");
  });

  it("keeps the browser panel's one scrolling box, its body", () => {
    const panel = document.querySelector("[data-workshop3d-panel='browser']")!;
    const body = panel.querySelector(".workshop3d-body")!;
    expect(scrolls(body)).toBe(true);
    expect(getComputedStyle(body).overflow).toBe("auto");
    expect([...body.querySelectorAll("*")].filter(scrolls).map(element => `${element.tagName} ${element.className}`)).toEqual([]);
  });

  it("lets no Workshop rule make another scroll container, whichever engine", () => {
    const rules = [...css.matchAll(/([^{}]*\.workshop3d[^{}]*)\{([^}]*)\}/g)]
      .filter(([, , body]) => /(^|[;\s])(overflow(-x|-y)?|overscroll-behavior[\w-]*)\s*:/.test(body!))
      .map(([, selector]) => selector!.replace(/\/\*[\s\S]*?\*\//g, "").trim());
    expect(rules).toEqual([".workshop3d-body", ".workshop3d-native-content", ".workshop3d-native-content .workshop3d-body"]);
  });
});
