import { describe, expect, it } from "vitest";
import { parseSvgPictureRasterDataUrl, svgPictureEmbeddedRasters, svgPictureEmbedsRaster } from "./index";

const SVG = 'xmlns="http://www.w3.org/2000/svg"';

describe("svgPictureEmbeddedRasters", () => {
  it("lists each rendered <image> and <feImage> bitmap, a repeated one each time, in document order", () => {
    const source = `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "<image href='data:image/png;base64,AAAA'/>">]>`
      + `<svg ${SVG} xmlns:xlink="http://www.w3.org/1999/xlink"><defs><image id="a" xlink:href="data:image/gif;base64,R0lG"/></defs>`
      + `<g><image href="data:image/png;base64,iVBO"/><image href="data:image/png;base64,iVBO"/></g>`
      + `<filter><feImage href="data:image/webp;base64,UklG"/></filter></svg>`;
    expect(svgPictureEmbeddedRasters(source)).toEqual([
      { mimeType: "image/gif", base64: "R0lG" },
      { mimeType: "image/png", base64: "iVBO" },
      { mimeType: "image/png", base64: "iVBO" },
      { mimeType: "image/webp", base64: "UklG" }
    ]);
    expect(svgPictureEmbedsRaster(source)).toBe(true);
  });

  it("reads the href as an XML parser gives it: entities decoded, line breaks as spaces", () => {
    expect(svgPictureEmbeddedRasters(`<svg ${SVG}><image href="&#100;ata:image/JPEG;base64,/9j/\n4AAQ"/></svg>`))
      .toEqual([{ mimeType: "image/jpeg", base64: "/9j/ 4AAQ" }]);
  });

  it("finds nothing in unrendered content, other namespaces, comments or other attributes", () => {
    const data = "data:image/png;base64,iVBO";
    for (const body of [
      `<metadata><image href="${data}"/></metadata>`, `<desc>${data}</desc>`, `<title><image href="${data}"/></title>`,
      `<!-- <image href="${data}"/> -->`, `<rect fill="${data}"/>`, `<image xlink:href="${data}"/>`,
      `<x:image xmlns:x="https://example.com" href="${data}"/>`
    ]) {
      expect(svgPictureEmbedsRaster(`<svg ${SVG}>${body}</svg>`), body).toBe(false);
    }
    // A root outside the SVG namespace draws nothing.
    expect(svgPictureEmbedsRaster(`<svg><image href="${data}"/></svg>`)).toBe(false);
    // An element after a closed <metadata> is drawn again.
    expect(svgPictureEmbedsRaster(`<svg ${SVG}><metadata/><metadata></metadata><image href="${data}"/></svg>`)).toBe(true);
  });

  it("keeps what it found before a malformed tag", () => {
    expect(svgPictureEmbeddedRasters(`<svg ${SVG}><image href="data:image/png;base64,iVBO"/><rect width=1/></svg>`)).toHaveLength(1);
  });
});

describe("parseSvgPictureRasterDataUrl", () => {
  it("accepts the importer's types in any case, and base64 alone", () => {
    expect(parseSvgPictureRasterDataUrl(" Data:IMAGE/Png;Base64,iVBO\t")).toEqual({ mimeType: "image/png", base64: "iVBO" });
    expect(parseSvgPictureRasterDataUrl("data:image/jpg;base64,/9j/")).toEqual({ mimeType: "image/jpeg", base64: "/9j/" });
    for (const href of ["data:image/svg+xml;base64,PHN2", "data:image/png,iVBO", "data:image/bmp;base64,Qk0=", "data:image/png;base64,iV=BO",
      "data:image/png;base64,i", "https://example.com/a.png", "#a"]) {
      expect(parseSvgPictureRasterDataUrl(href), href).toBeUndefined();
    }
  });
});
