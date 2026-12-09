import { describe, expect, it } from "vitest";
import { DOCUMENT_OPEN_EXTENSIONS, DOCUMENT_OPEN_PICKER_ACCEPT, formatAlreadyOpenStatus } from "./documentOpenStatus";

describe("formatAlreadyOpenStatus", () => {
  it("says the file is already open, by its name only", () => {
    expect(formatAlreadyOpenStatus("Kept.chemdraft")).toBe("Kept.chemdraft is already open");
    expect(formatAlreadyOpenStatus("/Users/me/Drawings/Kept.chemdraft")).toBe("Kept.chemdraft is already open");
    expect(formatAlreadyOpenStatus("C:\\Drawings\\Kept.cdxml")).toBe("Kept.cdxml is already open");
  });
});

describe("the document types ChemDraft opens", () => {
  it("are one table, which the browser Open picker accepts by extension and by MIME type", () => {
    expect(DOCUMENT_OPEN_EXTENSIONS).toEqual(["chemdraft", "cdx", "cdxml", "xml", "json"]);
    expect(DOCUMENT_OPEN_PICKER_ACCEPT).toBe(".chemdraft,.cdx,.cdxml,.xml,.json,chemical/x-cdx,chemical/x-cdxml,application/xml,text/xml,"
      + "application/json,application/vnd.chemdraft+json");
  });
});
