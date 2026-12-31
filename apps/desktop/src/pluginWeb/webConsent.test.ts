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
});
