// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { keepsSelectMenuOpen, opensDropdownMenu, SELECT_MENU_GRACE_MS } from "./selectMenuFocus";

const select = (attrs = "") => {
  const host = document.createElement("div");
  host.innerHTML = `<select ${attrs}><option>a</option><option>b</option></select>`;
  return host.firstElementChild as HTMLSelectElement;
};

describe("a select whose list is opening keeps its focus", () => {
  it("knows which selects open a popup list", () => {
    expect(opensDropdownMenu(select())).toBe(true);
    expect(opensDropdownMenu(select("disabled"))).toBe(false);
    expect(opensDropdownMenu(select("multiple"))).toBe(false);
    expect(opensDropdownMenu(select('size="4"'))).toBe(false);
    expect(opensDropdownMenu(document.createElement("input"))).toBe(false);
    expect(opensDropdownMenu(null)).toBe(false);
  });

  it("protects the select from the blur of a refused acquisition, on Linux and Windows, just after its press", () => {
    const active = select();
    expect(keepsSelectMenuOpen("linux", active, 1_000, 1_000 + 40)).toBe(true);
    expect(keepsSelectMenuOpen("linux", active, 1_000, 1_000 + SELECT_MENU_GRACE_MS - 1)).toBe(true);
    // The list is long closed: a refusal later is an ordinary one.
    expect(keepsSelectMenuOpen("linux", active, 1_000, 1_000 + SELECT_MENU_GRACE_MS)).toBe(false);
    expect(keepsSelectMenuOpen("linux", active, undefined, 1_040)).toBe(false);
    expect(keepsSelectMenuOpen("macos", active, 1_000, 1_040)).toBe(false);
    expect(keepsSelectMenuOpen("windows", active, 1_000, 1_040)).toBe(true);
    expect(keepsSelectMenuOpen("windows", active, 1_000, 1_000 + SELECT_MENU_GRACE_MS)).toBe(false);
    expect(keepsSelectMenuOpen("windows", active, undefined, 1_040)).toBe(false);
    expect(keepsSelectMenuOpen("windows", document.createElement("input"), 1_000, 1_040)).toBe(false);
    expect(keepsSelectMenuOpen("linux", document.createElement("input"), 1_000, 1_040)).toBe(false);
    expect(keepsSelectMenuOpen("linux", null, 1_000, 1_040)).toBe(false);
  });
});
