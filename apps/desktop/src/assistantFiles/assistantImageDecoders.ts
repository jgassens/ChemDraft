import { abortReason, untilAborted, type DecodeOptions } from "../imageDrop/rasterDecode";
import type { RgbaPixels } from "./pixels";

/** Pictures the webview decodes on every platform; TIFF is decoded in `tiffDecode.ts`. */
export type AssistantDecodableType = "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp";

export type AssistantImageEncoding = { type: "image/png" } | { type: "image/jpeg"; quality: number };

/** Injected so tests (and hosts without a canvas) can supply their own. */
export interface AssistantImageDecoders {
  /**
   * The first frame as straight RGBA at its stored size. A JPEG arrives without its metadata, so no
   * orientation is applied here. Rejects when it cannot be decoded, or with the signal's reason.
   */
  decode(bytes: Uint8Array, mediaType: AssistantDecodableType, options?: DecodeOptions): Promise<RgbaPixels>;
  /** Encoded as PNG, or as JPEG at `quality` (0 to 1). */
  encode(pixels: RgbaPixels, encoding: AssistantImageEncoding, options?: DecodeOptions): Promise<Uint8Array>;
}

function canvasOf(width: number, height: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D; release: () => void } {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  // Release the backing store now rather than at garbage collection.
  const release = () => { canvas.width = 0; canvas.height = 0; };
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    release();
    throw new Error("the webview could not make a canvas.");
  }
  return { canvas, context, release };
}

/** The webview's own decoder and encoder, through `createImageBitmap` and a canvas. */
export const browserAssistantImageDecoders: AssistantImageDecoders = {
  async decode(bytes, mediaType, { signal } = {}) {
    if (signal?.aborted) throw abortReason(signal);
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mediaType });
    const bitmap = await untilAborted(createImageBitmap(blob, { premultiplyAlpha: "none" }), signal, late => late.close());
    try {
      const { context, release } = canvasOf(bitmap.width, bitmap.height);
      try {
        context.drawImage(bitmap, 0, 0);
        const image = context.getImageData(0, 0, bitmap.width, bitmap.height);
        return { width: image.width, height: image.height, data: image.data };
      } finally {
        release();
      }
    } finally {
      bitmap.close();
    }
  },
  async encode(pixels, encoding, { signal } = {}) {
    if (signal?.aborted) throw abortReason(signal);
    const { canvas, context, release } = canvasOf(pixels.width, pixels.height);
    try {
      context.putImageData(new ImageData(pixels.data as Uint8ClampedArray<ArrayBuffer>, pixels.width, pixels.height), 0, 0);
      const blob = await untilAborted(new Promise<Blob | null>(resolve =>
        canvas.toBlob(resolve, encoding.type, encoding.type === "image/jpeg" ? encoding.quality : undefined)), signal);
      if (!blob) throw new Error("the webview could not encode it.");
      return new Uint8Array(await untilAborted(blob.arrayBuffer(), signal));
    } finally {
      release();
    }
  }
};
