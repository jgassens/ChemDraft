import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync(new URL("../App.css", import.meta.url), "utf8");
const rule = (selector: string) => css.slice(css.indexOf(`${selector} {`)).split("}")[0]!;

it("fades the entire collapsed icon until hovered or focused and makes the header a resize grip", () => {
  expect(rule('.plugin-canvas-overlay[data-expanded="false"]')).toContain("opacity: 0.5");
  expect(rule('.plugin-canvas-overlay[data-expanded="false"]:hover')).toContain("opacity: 1");
  expect(rule('.plugin-canvas-overlay[data-expanded="false"]:focus-within')).toContain("opacity: 1");
  expect(rule(".plugin-canvas-overlay-header")).toContain("cursor: ns-resize");
});

it("keeps a visible content scrollbar on WebKit and WebView2, with fixed primary actions", () => {
  expect(rule(".plugin-canvas-overlay-content")).toContain("overflow-y: scroll");
  expect(rule(".plugin-canvas-overlay-content")).toContain("scrollbar-gutter: stable");
  expect(rule(".plugin-canvas-overlay-content::-webkit-scrollbar")).toContain("width: 8px");
  expect(rule(".plugin-canvas-overlay-content::-webkit-scrollbar-thumb")).toContain("background:");
  expect(rule(".plugin-canvas-overlay-primary-actions")).toContain("flex-shrink: 0");
  expect(rule(".plugin-canvas-overlay .plugin-report")).toContain("overflow: visible");
  expect(rule(".plugin-canvas-overlay-content")).toContain("position: relative");
  expect(rule(".plugin-canvas-overlay-transcript")).toContain("overflow-y: auto");
  expect(rule(".plugin-canvas-overlay-transcript")).toContain("border: 1px solid");
});
