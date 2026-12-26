/**
 * Which overlay window a file drag or drop belongs to. Both routes decide by the point alone: some
 * systems drop without a drag event before it. The topmost element at the point decides, so a panel
 * or dialog over the window keeps its own drops, and the collapsed icon takes none.
 */

import { useCallback, useEffect } from "react";
import { dragCarriesFiles } from "../imageDrop/dropNavigationGuard";
import {
  DOCUMENT_FILE_DRAG_EVENT, browserDropClientPoint, parseDocumentFileDrag, type DropClientPoint
} from "../imageDrop/dropPosition";
import { isDesktopRuntime } from "../window-manager";
import { listenCurrentWindowEvent } from "../window-manager/tauriEvents";
import type { AttachmentSource } from "./attachmentSources";
import type { OverlayAttachmentRegistry } from "./overlayAttachmentRegistry";

export type AttachmentDropTarget = (sources: readonly AttachmentSource[]) => void;

export function attachmentOverlayAt(
  point: DropClientPoint | undefined, surface: Partial<Pick<Document, "elementFromPoint">> = document
): string | undefined {
  if (!point || typeof surface.elementFromPoint !== "function") return undefined;
  const overlay = surface.elementFromPoint(point.x, point.y)?.closest('[data-attachments][data-expanded="true"]');
  return overlay?.getAttribute("data-attachments") || undefined;
}

const POINTER_EVENTS = ["pointermove", "pointerdown", "pointerup", "pointerover"] as const;

/** Shows the drag over the window it would drop on, and returns who takes a drop at a point. */
export function useAttachmentDrops(registry: OverlayAttachmentRegistry): (point: DropClientPoint | undefined) => AttachmentDropTarget | undefined {
  useEffect(() => {
    const show = (point: DropClientPoint | undefined) => registry.setDropTarget(attachmentOverlayAt(point));
    const end = () => registry.setDropTarget(undefined);
    // Pointer events do not reach the page during a drag, so the next one means an end was lost.
    for (const type of POINTER_EVENTS) window.addEventListener(type, end, { capture: true, passive: true });
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const over = (event: DragEvent) => { if (dragCarriesFiles(event.dataTransfer?.types)) show(browserDropClientPoint(event)); };
    const leave = (event: DragEvent) => {
      const { clientX: x, clientY: y } = event;
      if (event.relatedTarget === null && (x <= 0 || y <= 0 || x >= window.innerWidth || y >= window.innerHeight)) end();
    };
    if (isDesktopRuntime()) {
      void listenCurrentWindowEvent<unknown>(DOCUMENT_FILE_DRAG_EVENT, event => {
        const drag = disposed ? undefined : parseDocumentFileDrag(event.payload, window.devicePixelRatio);
        if (drag) show(drag.point);
      }).then(stop => {
        if (disposed) stop();
        else unlisten = stop;
      }).catch(() => undefined);
    } else {
      window.addEventListener("dragover", over, true);
      window.addEventListener("dragleave", leave, true);
      window.addEventListener("dragend", end, true);
    }
    return () => {
      disposed = true;
      unlisten?.();
      for (const type of POINTER_EVENTS) window.removeEventListener(type, end, true);
      window.removeEventListener("dragover", over, true);
      window.removeEventListener("dragleave", leave, true);
      window.removeEventListener("dragend", end, true);
      end();
    };
  }, [registry]);
  return useCallback(point => {
    registry.setDropTarget(undefined);
    const overlayId = attachmentOverlayAt(point);
    return overlayId === undefined ? undefined : sources => registry.get(overlayId)?.add(sources);
  }, [registry]);
}
