import { describe, expect, it } from "vitest";
import { attachmentName, splitAttachmentName } from "./attachmentNames";

describe("attachment names", () => {
  it("drops folders and every character that changes how the text around it reads", () => {
    expect(attachmentName("/home/me/notes.pdf")).toBe("notes.pdf");
    expect(attachmentName("C:\\Users\\me\\notes.pdf")).toBe("notes.pdf");
    expect(attachmentName("invoice\u202Efdp.exe")).toBe("invoicefdp.exe");
    expect(attachmentName("a\u2066b\u2069\u200Fc\u061C.txt")).toBe("abc.txt");
    expect(attachmentName("a\nb\u0000\u001B[31m\u2028c\u0085.txt")).toBe("ab[31mc.txt");
    expect(attachmentName("a\uD800.txt")).toBe("a.txt");
    for (const name of ["", " ", "\u202E\u0007"]) expect(attachmentName(name)).toBe("file");
  });

  it("keeps ordinary names of any script, and markup as text", () => {
    for (const name of ["Übung 3.png", "化合物.pdf", "תרכובת.pdf", "<b>x<b>.txt", "👩‍🔬.png"]) expect(attachmentName(name)).toBe(name);
  });

  it("cuts a name past 255 characters in the middle, keeping its extension", () => {
    const name = attachmentName(`${"long ".repeat(80)}end.cdxml`);
    expect(name.length).toBeLessThanOrEqual(255);
    expect(name).toMatch(/….*\.cdxml$/);
    expect(attachmentName(`${"👩".repeat(200)}.png`)).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it("splits a name so its end always shows, and loses nothing", () => {
    expect(splitAttachmentName("Supporting information.pdf")).toEqual({ head: "Supporting informa", tail: "tion.pdf" });
    expect(splitAttachmentName("a.b")).toEqual({ head: "", tail: "a.b" });
    expect(splitAttachmentName("abc\u0301defg").tail).not.toMatch(/^\u0301/);
    for (const name of ["README", ".hidden", "x".repeat(255), `${"a".repeat(30)}.${"b".repeat(40)}`]) {
      const { head, tail } = splitAttachmentName(name);
      expect(head + tail).toBe(name);
      expect(tail.length).toBeLessThanOrEqual(14);
    }
  });
});
