// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { pageMayTakeKeyboard } from "./pageKeyboardFocus";

describe("pageMayTakeKeyboard", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  const takes = (markup: string) => {
    document.body.innerHTML = `<section id="canvas" tabindex="-1"></section>${markup}`;
    return pageMayTakeKeyboard(document.querySelector("#focused"), document.querySelector("#canvas")!);
  };

  it.each([
    '<button id="focused"></button>',
    '<input id="focused" type="checkbox">',
    '<input id="focused" type="color">',
    '<input id="focused" type="file">',
    '<select id="focused"></select>',
    '<div role="menubar"><button id="focused" role="menuitem"></button></div>'
  ])("takes the keyboard from %s", markup => {
    expect(takes(markup)).toBe(true);
  });

  it.each([
    '<input id="focused">',
    '<input id="focused" type="number">',
    '<textarea id="focused"></textarea>',
    '<div role="menu"><button id="focused" role="menuitem"></button></div>',
    '<div aria-modal="true"><button id="focused"></button></div>',
    '<div aria-modal="true"></div><button id="focused"></button>'
  ])("leaves the keyboard with %s", markup => {
    expect(takes(markup)).toBe(false);
  });

  it("does not refocus the canvas", () => {
    const canvas = document.createElement("section");
    expect(pageMayTakeKeyboard(canvas, canvas)).toBe(false);
  });
});
