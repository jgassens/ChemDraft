import { describe, expect, it } from "vitest";
import { validToolInstallSnapshot } from "../dialogs/dialogProtocol";
import { webConsentSnapshot } from "./webConsent";

describe("webConsentSnapshot", () => {
  it("asks in the design's words, in a shape the permission dialog accepts, with its Allow and Close", () => {
    const snapshot = webConsentSnapshot({ id: "org.example.lab", name: "Lab" }, { label: "Example service", host: "api.example.org" });
    expect(validToolInstallSnapshot(snapshot)).toBe(true);
    expect(snapshot).toMatchObject({ title: "Example service for Lab", pluginName: "Lab", pluginId: "org.example.lab",
      state: { status: "consent" }, buttons: ["allow", "close"], intent: "use", downloadBytes: 0, requiredDiskBytes: 0 });
    expect(snapshot.disclosure).toBe("Lab asks to contact api.example.org.\n\n" +
      "It can send your requests, what is on the page (including any unpublished structures) and the files you add to it.\n\n" +
      "You can take this back in Plugin Manager.");
  });
  it("stays within the dialog's limits for long names, without splitting a character", () => {
    const snapshot = webConsentSnapshot({ id: "p".repeat(300), name: "N".repeat(500) },
      { label: "🧪".repeat(60), host: `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}` });
    expect(validToolInstallSnapshot(snapshot)).toBe(true);
    expect(snapshot.toolName).toBe("🧪".repeat(40));
    expect(snapshot.disclosure).toContain(`${"d".repeat(61)}.`);
  });
  it("leaves Unicode format characters out of the plugin's name and the service's label", () => {
    const snapshot = webConsentSnapshot({ id: "org.example.lab", name: "L\u202Eab\u200B\u2066" },
      { label: "\u200FExample\u200D service\uFEFF", host: "api.example.org" });
    expect(snapshot).toMatchObject({ title: "Example service for Lab", toolName: "Example service", pluginName: "Lab" });
    expect(snapshot.disclosure.startsWith("Lab asks to contact api.example.org.")).toBe(true);
    expect(JSON.stringify(snapshot)).not.toMatch(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/);
  });
  it("shows the host for a label, and the plugin id for a name, that are nothing but format characters", () => {
    const snapshot = webConsentSnapshot({ id: "org.example.lab", name: "\u202E\u200B" }, { label: "\u200F\u2066", host: "api.example.org" });
    expect(validToolInstallSnapshot(snapshot)).toBe(true);
    expect(snapshot).toMatchObject({ title: "api.example.org for org.example.lab", toolName: "api.example.org", pluginName: "org.example.lab" });
    expect(snapshot.disclosure.startsWith("org.example.lab asks to contact api.example.org.")).toBe(true);
  });
  it("names the pages the plugin may open, joined with commas and and", () => {
    const plugin = { id: "org.example.lab", name: "Lab" };
    const text = (pages: string[]) => webConsentSnapshot(plugin, { label: "Example service", host: "api.example.org", pages }).disclosure.split("\n\n")[0];
    expect(text(["pay.example.org"])).toBe("Lab asks to contact api.example.org. It can also open pages of pay.example.org in your browser.");
    expect(text(["a.example.org", "b.example.org"])).toContain("pages of a.example.org and b.example.org in your browser.");
    expect(text(["a.example.org", "b.example.org", "c.example.org"])).toContain("pages of a.example.org, b.example.org and c.example.org in your browser.");
    expect(text([])).toBe("Lab asks to contact api.example.org.");
    expect(webConsentSnapshot(plugin, { label: "Example service", host: "api.example.org" }).disclosure.split("\n\n")[0])
      .toBe("Lab asks to contact api.example.org.");
  });
  it("keeps the question in the limit with the longest names and most pages, never cutting a host", () => {
    const host = (letter: string) => `${letter.repeat(63)}.${letter.repeat(63)}.${letter.repeat(63)}.${letter.repeat(61)}`;
    expect(host("a")).toHaveLength(253);
    const pages = "bcdefghi".split("").map(host);
    const service = { label: "🧪".repeat(60), host: host("s") };
    const plugin = { id: "p".repeat(300), name: "N".repeat(500) };
    // Everything fits when the pages are short: the plugin's name gives way first.
    const some = webConsentSnapshot({ id: "org.example.lab", name: "N".repeat(500) }, { ...service, pages: pages.slice(0, 2) });
    expect(validToolInstallSnapshot(some)).toBe(true);
    expect(some.disclosure).toContain(`pages of ${pages[0]} and ${pages[1]} in your browser.`);
    expect(some.pluginName).toHaveLength(128);
    const all = webConsentSnapshot(plugin, { ...service, pages });
    expect(validToolInstallSnapshot(all)).toBe(true);
    expect(all.disclosure.length).toBeLessThanOrEqual(1024);
    expect(all.disclosure).toContain(`${service.host}.`);
    expect(all.disclosure.endsWith("You can take this back in Plugin Manager.")).toBe(true);
    // Hosts are whole, in order, and the rest are counted.
    const sentence = /pages of (.*) in your browser\./.exec(all.disclosure)![1]!;
    const listed = sentence.split(/, | and /);
    const left = /^(\d+) other sites?$/.exec(listed.pop()!)!;
    expect(listed.length).toBeGreaterThan(0);
    expect(listed).toEqual(pages.slice(0, listed.length));
    expect(listed.length + Number(left[1])).toBe(pages.length);
  });
});
