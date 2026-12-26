import { describe, expect, it } from "vitest";
import type { AppMenuSection } from "../appMenu";
import { webDemoMenuSections } from "./menuSections";
import { SAFARI_MAC_UNDO_KEYS, webDemoUndoTitles } from "./text";

function sections(): AppMenuSection[] {
  return [
    {
      id: "edit", label: "Edit", items: [
        { kind: "command", id: "edit.undo", commandId: "edit.undo", label: "Undo", shortcut: "\u2318Z", accelerator: "Cmd+Z", enabled: true },
        { kind: "command", id: "edit.redo", commandId: "edit.redo", label: "Redo", shortcut: "\u21e7\u2318Z", accelerator: "Shift+Cmd+Z", enabled: false },
        { kind: "separator", id: "sep-1" },
        { kind: "command", id: "edit.copy", commandId: "edit.copy", label: "Copy", shortcut: "\u2318C", enabled: true },
        { kind: "submenu", id: "edit.more", label: "More", items: [
          { kind: "command", id: "edit.paste", commandId: "edit.paste", label: "Paste", shortcut: "\u2318V", enabled: true }
        ] }
      ]
    }
  ];
}

describe("webDemoMenuSections", () => {
  it("names the Ctrl keys in the Edit menu in Safari on a Mac, and changes nothing else", () => {
    const input = sections();
    const out = webDemoMenuSections(input, { mac: true, safari: true });
    const [undo, redo, , copy, more] = out[0].items;
    expect(undo).toMatchObject({ shortcut: "Ctrl+Z", commandId: "edit.undo", enabled: true });
    expect(redo).toMatchObject({ shortcut: "Shift+Ctrl+Z", commandId: "edit.redo", enabled: false });
    expect(copy).toEqual(input[0].items[3]);
    expect(more).toEqual(input[0].items[4]);
    expect(input).toEqual(sections());
    const titles = webDemoUndoTitles({ mac: true, safari: true });
    expect(titles.undo).toBe(`Undo (${SAFARI_MAC_UNDO_KEYS.undo})`);
    expect(titles.redo).toBe(`Redo (${SAFARI_MAC_UNDO_KEYS.redo})`);
    expect(out[0].items.map(item => item.id)).toEqual(input[0].items.map(item => item.id));
  });

  it("returns the same copy for the same input, so the menu does not redraw", () => {
    const input = sections();
    expect(webDemoMenuSections(input, { mac: true, safari: true })).toBe(webDemoMenuSections(input, { mac: true, safari: true }));
  });

  it.each([
    ["Chrome on a Mac", { mac: true, safari: false }],
    ["Safari-like agent elsewhere", { mac: false, safari: true }],
    ["another system", { mac: false, safari: false }]
  ])("returns the very same sections for %s", (_name, host) => {
    const input = sections();
    expect(webDemoMenuSections(input, host)).toBe(input);
    expect(input[0].items[0]).toMatchObject({ shortcut: "\u2318Z" });
  });
});
