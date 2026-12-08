import { describe, expect, it } from "vitest";
import { shownAppPath } from "./AppHandoffConsentSection";

describe("shownAppPath", () => {
  it("strips the verbatim drive prefix", () => {
    expect(shownAppPath("\\\\?\\C:\\a b\\x.exe")).toBe("C:\\a b\\x.exe");
  });
  it("strips the verbatim prefix from volume GUID paths", () => {
    expect(shownAppPath("\\\\?\\Volume{1234}\\Tools\\app.exe")).toBe("Volume{1234}\\Tools\\app.exe");
  });
  it("converts verbatim UNC paths", () => {
    expect(shownAppPath("\\\\?\\UNC\\srv\\share\\x.exe")).toBe("\\\\srv\\share\\x.exe");
  });
  it("leaves other paths unchanged", () => {
    expect(shownAppPath("C:\\x.exe")).toBe("C:\\x.exe");
    expect(shownAppPath("/Applications/X.app")).toBe("/Applications/X.app");
  });
});
