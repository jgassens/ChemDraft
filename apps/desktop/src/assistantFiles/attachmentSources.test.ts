import { beforeEach, describe, expect, it, vi } from "vitest";
import { attachmentExtensions, browserAttachmentSource, browserDropSources, nativeAttachmentSource, pastedAttachmentSources, pickAttachmentSources } from "./attachmentSources";

const native = vi.hoisted(() => ({ open: vi.fn(), stat: vi.fn() }));
vi.mock("../nativeFileDialog", () => ({ open: native.open }));
vi.mock("@tauri-apps/plugin-fs", () => ({ stat: native.stat }));

beforeEach(() => { native.open.mockReset(); native.stat.mockReset(); });

describe("attachment sources", () => {
  it("opens the app's file window for several files with one filter of every accepted extension", async () => {
    native.open.mockResolvedValue(["/a/one.png", "/a/two.pdf"]);
    const kinds = ["image", "pdf", "document", "text", "structure"] as const;
    for (const platform of ["macos", "windows"] as const) {
      expect((await pickAttachmentSources(kinds, platform)).map(source => source.name)).toEqual(["one.png", "two.pdf"]);
      expect(native.open).toHaveBeenLastCalledWith({ title: "Add images or documents", multiple: true, directory: false,
        filters: [{ name: "Images and documents", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff", "pdf", "docx",
          "txt", "md", "csv", "tsv", "cdxml", "mol"] }] });
    }
    await pickAttachmentSources(["image"], "linux");
    expect(native.open.mock.lastCall![0].filters[0].extensions).toEqual(expect.arrayContaining(["jpg", "JPG"]));
    expect(attachmentExtensions(["pdf"])).toEqual(["pdf"]);
  });

  it("gives nothing when the file window is cancelled", async () => {
    native.open.mockResolvedValue(null);
    expect(await pickAttachmentSources(["pdf"], "windows")).toEqual([]);
  });

  it.each(["png", "jpg", "jpeg", "gif", "tif", "tiff", "bmp", "webp"])("renames a generic clipboard picture with its own extension: %s", extension => {
    const source = browserAttachmentSource(new File(["x"], `image.${extension}`));
    expect(pastedAttachmentSources([source], new Set()).map(item => item.name)).toEqual([`Pasted picture.${extension}`]);
  });

  it("tells folders apart on both routes", async () => {
    native.stat.mockResolvedValue({ isDirectory: true });
    expect(await nativeAttachmentSource("C:\\Data\\Spectra").isFolder!()).toBe(true);
    expect(nativeAttachmentSource("C:\\Data\\Spectra").name).toBe("Spectra");
    const item = (isDirectory: boolean) => ({ kind: "file", webkitGetAsEntry: () => ({ isDirectory }) });
    const transfer = { files: [new File([], "Spectra"), new File(["x"], "a.txt")], items: [item(true), item(false)] } as unknown as DataTransfer;
    const sources = browserDropSources(transfer);
    expect(sources.map(source => source.name)).toEqual(["Spectra", "a.txt"]);
    expect(await Promise.all(sources.map(source => source.isFolder!()))).toEqual([true, false]);
  });
});
