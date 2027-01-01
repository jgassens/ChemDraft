import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync(new URL("../App.css", import.meta.url), "utf8");
const rule = (selector: string) => css.slice(css.indexOf(`${selector} {`)).split("}")[0]!;
const overlayCss = css.slice(css.indexOf(".plugin-canvas-overlay {"), css.indexOf("@media print { .plugin-canvas-overlay-layer"));

it("fades the entire collapsed icon until hovered or focused and makes the header a move handle", () => {
  expect(rule('.plugin-canvas-overlay[data-expanded="false"]')).toContain("opacity: 0.5");
  expect(rule('.plugin-canvas-overlay[data-expanded="false"]:hover')).toContain("opacity: 1");
  expect(rule('.plugin-canvas-overlay[data-expanded="false"]:focus-within')).toContain("opacity: 1");
  expect(rule(".plugin-canvas-overlay-header")).toContain("cursor: move");
  expect(rule(".plugin-canvas-overlay-header")).toContain("height: 44px");
  expect(rule('.plugin-canvas-overlay-resize[data-edge="top"]')).toContain("cursor: ns-resize");
  expect(rule('.plugin-canvas-overlay-resize[data-edge="left"]')).toContain("cursor: ew-resize");
});

it("scrolls only the conversation, keeps the composer and pinned actions fixed, and never scrolls sideways", () => {
  expect(rule(".plugin-canvas-overlay-conversation")).toContain("overflow-y: auto");
  expect(rule(".plugin-canvas-overlay-conversation")).toContain("overflow-x: hidden");
  expect(rule(".plugin-canvas-overlay-conversation")).toContain("overflow-wrap: anywhere");
  expect(rule(".plugin-canvas-overlay-conversation")).toContain("min-height: 0");
  expect(rule(".plugin-canvas-overlay-conversation::-webkit-scrollbar")).toContain("width: 8px");
  expect(rule(".plugin-canvas-overlay-conversation::-webkit-scrollbar-thumb")).toContain("background:");
  expect(rule(".plugin-canvas-overlay-composer")).toContain("flex-shrink: 0");
  expect(rule(".plugin-canvas-overlay-primary-actions")).toContain("flex-shrink: 0");
  // Nothing beside the conversation can grow without limit and push the composer out.
  expect(rule(".plugin-canvas-overlay-primary-actions")).toContain("max-height: 96px");
  expect(rule(".plugin-canvas-overlay-composer-above")).toContain("max-height: 132px");
  // Only starting suggestions sit at the bottom; a conversation starts at the top.
  expect(rule(".plugin-canvas-overlay-conversation-body")).not.toContain("margin-top");
  expect(rule(".plugin-canvas-overlay-conversation-body[data-suggestions]")).toContain("margin-top: auto");
  expect(rule(".plugin-canvas-overlay .plugin-report")).toContain("overflow: visible");
  expect(rule(".plugin-canvas-overlay-title")).toContain("text-overflow: ellipsis");
  expect(rule(".plugin-canvas-overlay .plugin-report-action")).toContain("overflow-wrap: anywhere");
});

it("draws a 14 px composer that starts at two lines and grows to 190 px, with a visible focus ring", () => {
  const textarea = rule(".plugin-canvas-overlay-composer textarea");
  expect(textarea).toContain("font-size: 14px");
  expect(textarea).toContain("max-height: 190px");
  expect(textarea).toContain("overflow-y: auto");
  expect(rule(".plugin-canvas-overlay-composer-box:focus-within")).toContain("box-shadow:");
  expect(overlayCss).toContain(":focus-visible {\n  outline: 2px solid var(--cd-accent);");
});

it("lets the chips and notes shrink and scroll, never the text box or Send, and keeps the drop layer out of the pointer's way", () => {
  const files = ".plugin-canvas-overlay-composer[data-files]";
  expect(rule(files)).toMatch(/flex-shrink: 1; min-height: 0/);
  expect(rule(`${files} > .plugin-canvas-overlay-composer-box > *`)).toContain("flex-shrink: 0");
  expect(rule(`${files} .plugin-canvas-overlay-composer-above`)).toContain("flex-shrink: 1");
  expect(rule(".plugin-canvas-overlay-composer-above")).toContain("overflow-y: auto");
  expect(rule(`${files} > .plugin-canvas-overlay-composer-notes`)).toMatch(/flex-shrink: 1;.*max-height: 160px; overflow-y: auto/);
  expect(rule('.plugin-canvas-overlay-file-name > span[data-part="head"]')).toContain("text-overflow: ellipsis");
  expect(rule('.plugin-canvas-overlay-file-name > span[data-part="tail"]')).toContain("flex-shrink: 0");
  expect(rule(".plugin-canvas-overlay-drop")).toMatch(/inset: 0;.*pointer-events: none/);
  expect(rule(".plugin-canvas-overlay-add-files")).toMatch(/width: 32px; height: 32px/);
  expect(rule(".plugin-canvas-overlay-file > button")).toMatch(/width: 28px; height: 28px/);
});

it("draws focus once, around the box of the text box, and as an outline where shadows are not drawn", () => {
  const textarea = rule(".plugin-canvas-overlay-composer textarea");
  expect(textarea).toContain("outline: none");
  expect(textarea).toContain("box-shadow: none");
  // The same specificity as the global ring, so it must come later.
  expect(css.indexOf(".plugin-canvas-overlay-composer textarea {")).toBeGreaterThan(css.indexOf("textarea:focus-visible,"));
  const forced = overlayCss.slice(overlayCss.lastIndexOf("@media (forced-colors: active)"));
  expect(forced).toContain(".plugin-canvas-overlay-composer-box:focus-within { outline: 2px solid Highlight; }");
});

it("leaves the same space around the chips and keeps the number of files in view above them", () => {
  expect(rule(".plugin-canvas-overlay-composer-above")).toContain("padding: 10px 10px 0");
  expect(rule(".plugin-canvas-overlay-composer-above ul")).toContain("padding: 0 0 10px");
  expect(rule(".plugin-canvas-overlay-file-count")).toMatch(/position: sticky; top: 0;/);
});

it("takes a refusal's height from the conversation, then the chips, and only then from the refusal", () => {
  const notes = ".plugin-canvas-overlay[data-file-notes]";
  const box = ".plugin-canvas-overlay-composer[data-files] > .plugin-canvas-overlay-composer-box[data-chips]";
  expect(rule(`${notes} .plugin-canvas-overlay-conversation`)).toMatch(/min-height: 0; padding-top: 0; padding-bottom: 0/);
  // The space its padding gave is still there while there is room.
  expect(rule(`${notes} .plugin-canvas-overlay-conversation::after`)).toContain("flex: 0 0 16px");
  // The box never gets smaller than the chips' least height, the two-line text box, its border and the whole row
  // with Send, at the row's real height: a fixed number would assume a row of one line, and a wrapped row would hang
  // below the box.
  const rowHeight = "var(--plugin-canvas-overlay-row-height, 42px)";
  const chips = 44, textBox = 56, border = 2;
  expect(rule(box)).toContain(`flex-shrink: 99999; min-height: calc(${chips + textBox + border}px + ${rowHeight});`);
  expect(rule(`${notes} ${box}`)).toContain(`min-height: calc(${24 + textBox + border}px + ${rowHeight});`);
  expect(rule(box)).not.toMatch(/min-height: \d+px/);
  expect(rule(`${notes} ${box}`)).not.toMatch(/min-height: \d+px/);
  expect(rule(`.plugin-canvas-overlay-composer[data-files] .plugin-canvas-overlay-composer-above`)).toContain(`min-height: ${chips}px`);
  expect(rule(".plugin-canvas-overlay-composer textarea")).toContain(`min-height: ${textBox}px`);
  expect(rule(`${notes} .plugin-canvas-overlay-composer[data-files] .plugin-canvas-overlay-composer-above`)).toContain("min-height: 24px");
});

it("uses theme tokens, keeps text at 12 px or more and targets at 28 px or more, and honours reduced motion", () => {
  expect(overlayCss).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  for (const size of overlayCss.matchAll(/font-size:\s*(\d+)px/g)) expect(Number(size[1])).toBeGreaterThanOrEqual(12);
  expect(rule(".plugin-canvas-overlay")).toContain("font-size: 13px");
  for (const selector of [".plugin-canvas-overlay-header-action", ".plugin-canvas-overlay-select"]) {
    expect(rule(selector)).toMatch(/height: 32px/);
  }
  expect(rule(".plugin-canvas-overlay .plugin-report-action")).toContain("min-height: 32px");
  expect(rule(".plugin-canvas-overlay-panel")).toContain("min-height: 28px");
  expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.plugin-canvas-overlay-spinner \{ animation: none; \} \}/);
  expect(css).toContain("@media print { .plugin-canvas-overlay-layer, .plugin-canvas-overlay { display: none !important; } }");
});

it("wraps the text box's row instead of cutting the lists' names, with Send at the end of the last line", () => {
  // +, the lists and Send are items of one wrapping row: the group around + and the lists adds no box of
  // its own. A list keeps its full width and moves to the next line when it does not fit; it shrinks,
  // with an ellipsis, only when it alone is wider than the row. Send keeps its size and ends the line.
  const row = rule(".plugin-canvas-overlay-composer-row");
  expect(row).toContain("display: flex");
  expect(row).toContain("flex-wrap: wrap");
  expect(row).toContain("align-items: center");
  expect(row).not.toContain("justify-content");
  expect(rule(".plugin-canvas-overlay-composer-start")).toMatch(/\{ display: contents; $/);
  expect(rule(".plugin-canvas-overlay-select")).toMatch(/flex: 0 1 auto; height: 32px; min-width: 0; max-width: 100%;/);
  expect(rule(".plugin-canvas-overlay-select")).toContain("text-overflow: ellipsis");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  for (const name of [".plugin-canvas-overlay-select", ".plugin-canvas-overlay-composer-start"]) {
    const own = rules.filter(([, selectors]) => selectors!.split(",").some(selector => selector.trim().endsWith(name)));
    expect(own.length).toBeGreaterThan(0);
    // Only the one flex declaration above; nothing pins a width or a minimum that would cut a name.
    const flex = own.flatMap(([, , body]) => body!.match(/(^|[\s;])flex(-shrink|-grow|-basis)?\s*:/g) ?? []);
    expect(flex).toHaveLength(name.endsWith("select") ? 1 : 0);
    for (const [, , body] of own) {
      expect(body).not.toMatch(/(^|[\s;])width\s*:/);
      expect(body).not.toMatch(/min-width\s*:(?!\s*0\s*(;|$))/);
    }
  }
  const send = rule(".plugin-canvas-overlay-composer-row > .plugin-report-action");
  expect(send).toContain("flex-shrink: 0");
  expect(send).toContain("margin-left: auto");
  expect(send).toContain("white-space: nowrap");
  expect(rule(".plugin-canvas-overlay-add-files")).toContain("flex-shrink: 0");
});

it("keeps the panel composer's counter small, muted and right-aligned, apart from the window's own", () => {
  expect(rule(".plugin-report-composer-counter")).toContain(
    "margin: var(--cd-space-2) 0 0; color: var(--cd-text-muted); font-size: var(--plugin-report-text-size); text-align: right;");
  expect(rule(".plugin-canvas-overlay-counter")).toContain("font-size: 12px");
});

it("keeps the primary button's text readable while hovered, in the plain list layout too", () => {
  const guard = ':not(:disabled):not([aria-disabled="true"]):hover';
  const normal = `.plugin-canvas-overlay .plugin-report-action-primary${guard}`;
  const list = `.plugin-canvas-overlay .plugin-report-actions-list .plugin-report-action-primary${guard}`;
  expect(rule(normal)).toContain("color: var(--cd-bg-control)");
  expect(rule(normal)).toContain("background: var(--cd-accent-text)");
  expect(css).toContain(`${list} {`);
  expect(rule(list)).toContain("color: var(--cd-text-primary)");
  expect(rule(list)).toContain("background: var(--cd-bg-hover)");
  // Same-or-higher specificity than the normal hover rule, so it must come after it.
  expect(css.indexOf(`${list} {`)).toBeGreaterThan(css.indexOf(`${normal} {`));
});
