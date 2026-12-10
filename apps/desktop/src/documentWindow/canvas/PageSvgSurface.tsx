import { electronMarkInteractionFrames } from "../../electronMarkInteraction";
import type { ActiveTableCell } from "../../tableCommands";
import { tableCellElementId } from "@chemdraft/layout-engine";
import { type CSSProperties, Fragment, memo, useMemo } from "react";
import { type DocumentObject, type DocumentPage, pictureDisplayLimitNotice, planDocumentPictureDisplay } from "@chemdraft/chem-core";
import {
  type PageSvgElementFragment, type PageSvgRenderPlan, electronMarkHitCatcherAttributes, planTableLayout,
  projectedPlaneSvgTransformForObject
} from "@chemdraft/layout-engine";
import { DOCUMENT_OBJECT_LAYER_OFFSET, formatSvgNumber } from "../canvasPrimitives";
import { isNativeMoleculeGraph } from "../documentLookup";
import type { ObjectMouseEvent, ObjectPointerEvent } from "../types/canvasTypes";
import type { ObjectTransformPreviewState } from "../types/gestureStateTypes";
import { GraphicGlyph } from "./GraphicGlyph";
import { ArtTransformDragPreviewProxy } from "./artTransformDragPreview";
import { renderPageSvgFragment, renderStaticPageSvgFragment } from "./pageSvgFragments";

// Object paint does not change on hover. Its handlers use the same stable wrappers as the views.
export const PageSvgSurface = memo(PageSvgSurfaceContent);

function PageSvgSurfaceContent({
  pageScale,
  directElectronMarkEditing = false,
  ariaLabel,
  pageHeight,
  pageWidth,
  plan,
  page,
  objectOverlayFragments,
  objectTransformPreview,
  spinningObjectId,
  spinCarriedMarkIds,
  editingTextObjectId,
  editingTableCell,
  ...handlers
}: {
  pageScale: number;
  directElectronMarkEditing?: boolean;
  ariaLabel: string;
  pageHeight: number;
  pageWidth: number;
  plan: PageSvgRenderPlan;
  page: DocumentPage;
  objectOverlayFragments: ReadonlyMap<string, readonly PageSvgElementFragment[]>;
  objectTransformPreview?: ObjectTransformPreviewState;
  /** The id of the molecule being spun in 3D; its drawn structure fades to a faint ghost. */
  spinningObjectId?: string;
  /** Marks the Spin 3D overlay paints at their spun atoms; hidden here so they are not drawn twice. */
  spinCarriedMarkIds?: ReadonlySet<string>;
  /** The SVG editing preview owns this text's paint until its edit ends. */
  editingTextObjectId?: string;
  editingTableCell?: ActiveTableCell;
  onPointerDown(objectId: string, event: ObjectPointerEvent): void;
  onPointerMove(objectId: string, event: ObjectPointerEvent): void;
  onPointerUp(objectId: string, event: ObjectPointerEvent): void;
  onPointerCancel(event: ObjectPointerEvent): void;
  onPointerLeave(objectId: string, event: ObjectPointerEvent): void;
  onContextMenu(objectId: string, event: ObjectMouseEvent): void;
  onTextDoubleClick(objectId: string, event: ObjectMouseEvent): void;
}) {
  const visualLayers = useMemo(() => {
    const layers: { layerIndex: number; objects: DocumentObject[] }[] = [];
    let current: typeof layers[number] | undefined;
    page.objects.forEach((object, layerIndex) => {
      if (!editorPageSvgSurfaceIncludesObject(object)) {
        current = undefined;
        return;
      }
      if (!objectOverlayFragments.get(object.id)?.length) return;
      if (!current) {
        current = { layerIndex, objects: [] };
        layers.push(current);
      }
      current.objects.push(object);
    });
    return layers;
  }, [page, objectOverlayFragments]);
  const previewIds = useMemo(() => new Set(objectTransformPreview?.objectIds ?? []), [objectTransformPreview?.objectIds]);
  // The display memory limit (chem-core's pictureDisplayBudget.ts): pictures are shown in drawing order
  // while their decoded surfaces fit in 1.5 GiB; the rest are drawn as placeholder boxes. The editor
  // shows the document's first page only (MainWindow's `activePage`), which comes first in document
  // order, so planning this page alone gives the same pictures as planning the whole document. Display
  // only: the document, selection, hits, undo, saving and exports never see this.
  const pictureDisplay = useMemo(() => planDocumentPictureDisplay([page]), [page]);
  const pictureNotice = pictureDisplayLimitNotice(pictureDisplay.skippedCount);

  return (
    <>
      <svg
        aria-label={`${ariaLabel} page drawing`}
        className="page-svg-surface"
        data-page-svg-surface="true"
        viewBox={`0 0 ${pageWidth} ${pageHeight}`}
      >
        {/* Non-object page helpers, if any, stay below the object stack. Each object's
            hits share its paint layer; no invisible lower copy can steal a front hit. */}
        {plan.fragments.filter(fragment => fragment.attrs["data-object-id"] === undefined)
          .map(fragment => renderPageSvgFragment(fragment, handlers))}
      </svg>
      {visualLayers.map(({ layerIndex, objects }) => (
        <svg
          key={objects[0]!.id}
          className="page-svg-visual-layer"
          data-page-svg-visual-layer={layerIndex}
          viewBox={`0 0 ${pageWidth} ${pageHeight}`}
          style={{ zIndex: layerIndex + DOCUMENT_OBJECT_LAYER_OFFSET, pointerEvents: "none" }}
        >
          {objects.map(object => {
            const preview = previewIds.has(object.id) ? objectTransformPreview : undefined;
            const fragments = objectOverlayFragments.get(object.id)!;
            const editingText = object.type === "text" && object.id === editingTextObjectId;
            const tableLayout = object.type === "table" ? planTableLayout(object) : undefined;
            return (
              <Fragment key={object.id}>
                <g
                  data-page-svg-object-visual={object.id}
                  data-object-type={object.type}
                  data-layer-index={Number(fragments[0]!.attrs["data-layer-index"])}
                  opacity={object.id === spinningObjectId ? 0.1 : undefined}
                  visibility={editingText || spinCarriedMarkIds?.has(object.id) ? "hidden" : undefined}
                  transform={preview ? objectTransformPreviewSvgTransform(preview) : undefined}
                  style={{ pointerEvents: object.id === spinningObjectId || editingText || spinCarriedMarkIds?.has(object.id) ? "none" : "auto" }}
                  onPointerDown={event => handlers.onPointerDown(object.id, event)}
                  onPointerMove={event => handlers.onPointerMove(object.id, event)}
                  onPointerUp={event => handlers.onPointerUp(object.id, event)}
                  onPointerCancel={handlers.onPointerCancel}
                  onPointerLeave={event => handlers.onPointerLeave(object.id, event)}
                  onContextMenu={event => handlers.onContextMenu(object.id, event)}
                  onDoubleClick={object.type === "text" ? event => handlers.onTextDoubleClick(object.id, event) : undefined}
                >
                  {object.type === "graphic" ? (
                    // Keep the existing art renderer and its generous stroke/fill catchers.
                    // It uses the same art-engine geometry as export, in local coordinates.
                    <svg x={object.x} y={object.y} width={object.width} height={object.height}
                      viewBox={`0 0 ${object.width} ${object.height}`} overflow="visible">
                      <g transform={`rotate(${object.rotation} ${object.width / 2} ${object.height / 2})`}>
                        {preview?.artPreviewProxies?.[object.id]
                          ? <ArtTransformDragPreviewProxy proxy={preview.artPreviewProxies[object.id]!} asSvg />
                          : <GraphicGlyph object={object} definitionPrefix="canvas-"
                            pictureDisplay={object.graphicKind === "image" && !pictureDisplay.shownIds.has(object.id) ? "memory-limit" : "shown"} />}
                      </g>
                    </svg>
                  ) : (
                    <>
                      {object.type === "table" || object.type === "bracket" || object.type === "reaction-arrow" || object.type === "electron-mark" ? (
                        <rect {...(object.type === "electron-mark" ? { ...electronMarkHitCatcherAttributes(object), ...electronMarkInteractionFrames(object, pageScale).move } : {
                          x: object.x, y: object.y,
                          width: tableLayout?.width ?? object.width,
                          height: tableLayout?.height ?? object.height,
                          transform: object.type === "table" ? String(fragments[0].attrs.transform ?? "")
                            : projectedPlaneSvgTransformForObject(object)
                        })}
                          data-table-hit-target={object.type === "table" ? object.id : undefined}
                          data-electron-mark-hit-target={object.type === "electron-mark" ? object.id : undefined}
                          fill="transparent" pointerEvents="all" />
                      ) : null}
                      {fragments.map(fragment => {
                        const prefix = editingTableCell?.tableId === object.id
                          ? `${tableCellElementId(object.id, editingTableCell.rowId,
                            editingTableCell.columnId)}-line-` : undefined;
                        return renderStaticPageSvgFragment(prefix ? { ...fragment, children: fragment.children.filter(child =>
                          child.kind === "text" || !String(child.attrs.id ?? "").startsWith(prefix)) } : fragment);
                      })}
                    </>
                  )}
                </g>
                {editingText ? (
                  // Share the canvas viewport, transform and inherited text styles.
                  // A second SVG in HTML chrome resolves its fractional viewport
                  // independently, even with identical text attributes and viewBox math.
                  <g className="text-object-edit-preview" aria-hidden="true"
                    transform={preview ? objectTransformPreviewSvgTransform(preview) : undefined}>
                    {fragments.map(renderStaticPageSvgFragment)}
                  </g>
                ) : null}
              </Fragment>
            );
          })}
        </svg>
      ))}
      {pictureNotice ? (
        // One notice per document, over the page's top left corner, in screen pixels at any zoom.
        // It takes no pointer events, so the drawing under it stays reachable.
        <div className="picture-display-limit-notice" role="note" data-picture-display-limit-notice={pictureDisplay.skippedCount}
          style={PICTURE_NOTICE_STYLE}>
          {pictureNotice}
        </div>
      ) : null}
    </>
  );
}

const PICTURE_NOTICE_STYLE: CSSProperties = {
  position: "absolute", left: 8, top: 8, maxWidth: "calc(100% - 16px)", boxSizing: "border-box",
  // Above every object layer (each takes zIndex layerIndex + DOCUMENT_OBJECT_LAYER_OFFSET).
  zIndex: 2_147_483_000, padding: "6px 10px", border: "1px solid #69757d", borderRadius: 4,
  background: "rgb(255 255 255 / 94%)", color: "#52616b", font: "12px/1.35 -apple-system, BlinkMacSystemFont, sans-serif",
  pointerEvents: "none", userSelect: "none"
};

function objectTransformPreviewSvgTransform(preview: ObjectTransformPreviewState): string {
  const { origin, translateX, translateY, rotationDegrees, scaleX, scaleY } = preview;
  return `translate(${formatSvgNumber(translateX)} ${formatSvgNumber(translateY)}) ` +
    `translate(${formatSvgNumber(origin.x)} ${formatSvgNumber(origin.y)}) ` +
    `rotate(${formatSvgNumber(rotationDegrees)}) scale(${formatSvgNumber(scaleX)} ${formatSvgNumber(scaleY)}) ` +
    `translate(${formatSvgNumber(-origin.x)} ${formatSvgNumber(-origin.y)})`;
}

export function editorPageSvgSurfaceIncludesObject(object: DocumentObject): boolean {
  return object.type !== "molecule" || !isNativeMoleculeGraph(object);
}
