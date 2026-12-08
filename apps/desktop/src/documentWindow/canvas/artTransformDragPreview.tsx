import { useEffect, useState } from "react";

export type ArtTransformDragPreviewProxy = {
  kind: "svg-image" | "bounds";
  imageUrl?: string;
  width: number;
  height: number;
  rasterScale: number;
};

const ART_TRANSFORM_DRAG_PREVIEW_MAX_RASTER_PX = 2048;

export function ArtTransformDragPreviewProxy({ proxy, asSvg = false }: { proxy: ArtTransformDragPreviewProxy; asSvg?: boolean }) {
  const [rasterImageUrl, setRasterImageUrl] = useState<string | undefined>();

  useEffect(() => {
    setRasterImageUrl(undefined);
    // The HTML copy is hidden edit chrome; only the ordered SVG image needs rasterizing.
    if (!asSvg || proxy.kind !== "svg-image" || !proxy.imageUrl) {
      return;
    }

    let active = true;
    void rasterizeSvgPreviewImage(proxy).then((nextImageUrl) => {
      if (active && nextImageUrl) {
        setRasterImageUrl(nextImageUrl);
      }
    });

    return () => {
      active = false;
    };
  }, [proxy, asSvg]);

  if (proxy.kind === "svg-image" && proxy.imageUrl) {
    const imageUrl = rasterImageUrl ?? proxy.imageUrl;
    if (asSvg) {
      return <image href={imageUrl} width={proxy.width} height={proxy.height} preserveAspectRatio="none"
        data-art-transform-drag-preview="image" data-art-transform-drag-preview-source={rasterImageUrl ? "raster" : "svg"}
        pointerEvents="none" />;
    }
    return (
      <img
        alt=""
        aria-hidden="true"
        className="art-transform-drag-preview art-transform-drag-preview-image"
        data-art-transform-drag-preview="image"
        data-art-transform-drag-preview-source={rasterImageUrl ? "raster" : "svg"}
        decoding="async"
        draggable={false}
        src={imageUrl}
      />
    );
  }

  if (asSvg) {
    return <rect width={proxy.width} height={proxy.height} fill="rgb(29 127 104 / 10%)"
      stroke="var(--cd-accent)" strokeWidth={1.5} data-art-transform-drag-preview="bounds" pointerEvents="none" />;
  }

  return (
    <div
      aria-hidden="true"
      className="art-transform-drag-preview art-transform-drag-preview-bounds"
      data-art-transform-drag-preview="bounds"
    />
  );
}

async function rasterizeSvgPreviewImage(proxy: ArtTransformDragPreviewProxy): Promise<string | undefined> {
  if (proxy.kind !== "svg-image" || !proxy.imageUrl || typeof window === "undefined" || typeof document === "undefined") {
    return undefined;
  }

  const ImageConstructor = window.Image;
  if (!ImageConstructor) {
    return undefined;
  }

  return new Promise((resolve) => {
    const image = new ImageConstructor();
    image.decoding = "async";
    image.onload = () => {
      try {
        const size = artPreviewRasterPixelSize(proxy);
        const canvas = document.createElement("canvas");
        canvas.width = size.width;
        canvas.height = size.height;
        const context = canvas.getContext("2d");
        if (!context) {
          resolve(undefined);
          return;
        }

        context.clearRect(0, 0, size.width, size.height);
        context.drawImage(image, 0, 0, size.width, size.height);
        resolve(canvas.toDataURL("image/png"));
      } catch {
        resolve(undefined);
      }
    };
    image.onerror = () => resolve(undefined);
    image.src = proxy.imageUrl!;
  });
}

function artPreviewRasterPixelSize(proxy: ArtTransformDragPreviewProxy): { width: number; height: number } {
  const deviceScale = typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio)
    ? Math.max(1, window.devicePixelRatio)
    : 1;
  const scale = Math.max(0.25, proxy.rasterScale) * deviceScale;
  const rawWidth = Math.max(1, Math.ceil(proxy.width * scale));
  const rawHeight = Math.max(1, Math.ceil(proxy.height * scale));
  const largestSide = Math.max(rawWidth, rawHeight);
  if (largestSide <= ART_TRANSFORM_DRAG_PREVIEW_MAX_RASTER_PX) {
    return { width: rawWidth, height: rawHeight };
  }

  const reduction = ART_TRANSFORM_DRAG_PREVIEW_MAX_RASTER_PX / largestSide;
  return {
    width: Math.max(1, Math.ceil(rawWidth * reduction)),
    height: Math.max(1, Math.ceil(rawHeight * reduction))
  };
}
