import { describe, expect, it } from "vitest";
import {
  ASSISTANT_FILE_EXTENSIONS, MAX_ASSISTANT_FILES, MAX_ASSISTANT_REQUEST_BYTES, MAX_ASSISTANT_TEXT_BYTES,
  assistantFileKind, checkAssistantFileTotals, formatAssistantBytes, utf8Length, type AssistantFile
} from "./assistantFileTypes";

const textFile = (name: string, byteSize: number): AssistantFile =>
  ({ name, kind: "text", byteSize, payload: { kind: "text", text: "" } });
const pdfFile = (name: string, byteSize: number): AssistantFile =>
  ({ name, kind: "pdf", byteSize, payload: { kind: "pdf", data: "" } });

describe("assistantFileKind", () => {
  it("knows every listed extension, in any case", () => {
    const expected: Record<string, string> = {
      png: "image", jpg: "image", jpeg: "image", webp: "image", gif: "image", bmp: "image", tif: "image", tiff: "image",
      pdf: "pdf", docx: "document", txt: "text", md: "text", csv: "text", tsv: "text", cdxml: "structure", mol: "structure"
    };
    expect(Object.values(ASSISTANT_FILE_EXTENSIONS).flat().sort()).toEqual(Object.keys(expected).sort());
    for (const [extension, kind] of Object.entries(expected)) {
      expect(assistantFileKind(`file.${extension}`)).toBe(kind);
      expect(assistantFileKind(`FILE.${extension.toUpperCase()}`)).toBe(kind);
    }
    expect(assistantFileKind("C:\\Users\\me\\Scan.TIF")).toBe("image");
  });

  it("knows nothing else", () => {
    for (const name of ["notes.key", "old.doc", "drawing.svg", "deck.pptx", "README", ".png", "archive.zip", "photo.heic"]) {
      expect(assistantFileKind(name)).toBeUndefined();
    }
  });
});

describe("checkAssistantFileTotals", () => {
  it("allows ten files and names the eleventh", () => {
    const files = Array.from({ length: MAX_ASSISTANT_FILES }, (_, index) => textFile(`f${index}.txt`, 10));
    expect(checkAssistantFileTotals(files)).toBeUndefined();
    expect(checkAssistantFileTotals([...files, textFile("extra.txt", 10)]))
      .toBe("extra.txt can't be added. One request can include at most 10 files.");
  });

  it("allows text up to its limit and names the file that passes it", () => {
    expect(checkAssistantFileTotals([textFile("a.txt", MAX_ASSISTANT_TEXT_BYTES - 1), textFile("b.md", 1)])).toBeUndefined();
    expect(checkAssistantFileTotals([textFile("a.txt", MAX_ASSISTANT_TEXT_BYTES - 1), textFile("b.md", 2)])).toBe(
      "b.md can't be added: the text in this request would be just over 400 KB, and one request can include at most 400 KB. " +
      "Remove a file or use a shorter one."
    );
  });

  it("allows the whole request up to its limit and names the file that passes it", () => {
    expect(checkAssistantFileTotals([pdfFile("a.pdf", MAX_ASSISTANT_REQUEST_BYTES - 5), textFile("b.txt", 5)])).toBeUndefined();
    expect(checkAssistantFileTotals([pdfFile("a.pdf", MAX_ASSISTANT_REQUEST_BYTES - 5), textFile("b.txt", 6)])).toBe(
      "b.txt can't be added: this request would be just over 20.0 MB, and one request can include at most 20.0 MB. " +
      "Remove a file or use a smaller one."
    );
  });
});

describe("sizes", () => {
  it("formats binary sizes", () => {
    expect(formatAssistantBytes(400 * 1024)).toBe("400 KB");
    expect(formatAssistantBytes(1536)).toBe("1.5 KB");
    expect(formatAssistantBytes(25 * 1024 * 1024)).toBe("25.0 MB");
  });

  it("counts UTF-8 bytes", () => {
    const text = "aé€😀\ud800";
    expect(utf8Length(text)).toBe(new TextEncoder().encode(text).length);
  });
});
