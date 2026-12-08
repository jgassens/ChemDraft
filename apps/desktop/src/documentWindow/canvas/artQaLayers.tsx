import type { ChangeEvent } from "react";
import type { ChemDraftDocument, GraphicObject } from "@chemdraft/chem-core";
import { ART_STYLE_QA_OBJECT_IDS, ART_TRANSFORM_QA_OBJECT_IDS, type ArtTransformQaDraft } from "../artQaScenes";
import { formatSvgNumber } from "../canvasPrimitives";
import { artTransformQaProjectedCorners, documentObjectProjectedPlaneProjection } from "./objectProjection";

export function ArtTransformQaLayer({
  page,
  selectionObjectIds,
  draft,
  onDraftChange,
  onApplyScene,
  onApplySelection
}: {
  page: ChemDraftDocument["pages"][number];
  selectionObjectIds: readonly string[];
  draft: ArtTransformQaDraft;
  onDraftChange(nextDraft: ArtTransformQaDraft): void;
  onApplyScene(): void;
  onApplySelection(): void;
}) {
  const selectionSet = new Set(selectionObjectIds);
  const graphicTargets = page.objects.filter((object): object is GraphicObject => object.type === "graphic");
  const targetObjects = graphicTargets.filter((object) =>
    selectionSet.has(object.id) || ART_TRANSFORM_QA_OBJECT_IDS.includes(object.id as typeof ART_TRANSFORM_QA_OBJECT_IDS[number])
  );
  const overlayObjects = targetObjects.length > 0 ? targetObjects : graphicTargets;
  const selectedGraphicIds = graphicTargets.filter((object) => selectionSet.has(object.id)).map((object) => object.id);
  const handleDraftChange = (field: keyof ArtTransformQaDraft) => (event: ChangeEvent<HTMLInputElement>) => {
    onDraftChange({ ...draft, [field]: event.currentTarget.value });
  };

  return (
    <>
      <svg
        className="art-transform-qa-overlay"
        data-art-transform-qa-layer="true"
        data-art-transform-qa-object-count={overlayObjects.length}
        data-art-transform-qa-selected-ids={selectedGraphicIds.join(",")}
        aria-hidden="true"
        viewBox={`0 0 ${page.width} ${page.height}`}
      >
        {overlayObjects.map((object) => {
          const corners = artTransformQaProjectedCorners(object);
          const projection = documentObjectProjectedPlaneProjection(object);
          const projectedBounds = projection
            ? {
                x: object.x + (Number.parseFloat(`${projection.frameStyle?.left ?? 0}`) || 0),
                y: object.y + (Number.parseFloat(`${projection.frameStyle?.top ?? 0}`) || 0),
                width: Number.parseFloat(`${projection.frameStyle?.width ?? object.width}`) || object.width,
                height: Number.parseFloat(`${projection.frameStyle?.height ?? object.height}`) || object.height
              }
            : { x: object.x, y: object.y, width: object.width, height: object.height };

          return (
            <g data-art-transform-qa-object-id={object.id} key={object.id}>
              <rect
                className="art-transform-qa-model-frame"
                x={object.x}
                y={object.y}
                width={object.width}
                height={object.height}
              />
              <polygon
                className="art-transform-qa-projected-corners"
                points={corners.map((point) => `${formatSvgNumber(point.x)},${formatSvgNumber(point.y)}`).join(" ")}
              />
              <rect
                className="art-transform-qa-projected-bounds"
                x={projectedBounds.x}
                y={projectedBounds.y}
                width={projectedBounds.width}
                height={projectedBounds.height}
              />
              <text className="art-transform-qa-label" x={object.x} y={Math.max(10, object.y - 8)}>
                {object.id}
              </text>
            </g>
          );
        })}
      </svg>
      <section
        className="art-transform-qa-panel"
        data-art-transform-qa-panel="true"
        data-art-transform-qa-selected-ids={selectedGraphicIds.join(",")}
        data-art-transform-qa-target-count={overlayObjects.length}
        aria-label="Art transform QA"
        onPointerDown={(event) => event.stopPropagation()}
        onPointerMove={(event) => event.stopPropagation()}
        onPointerUp={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="art-transform-qa-title">Art QA</div>
        <div className="art-transform-qa-fields">
          <label>
            Z
            <input
              aria-label="Art QA Z degrees"
              data-art-transform-qa-input="z"
              inputMode="decimal"
              type="number"
              value={draft.rotationDegrees}
              onChange={handleDraftChange("rotationDegrees")}
            />
          </label>
          <label>
            X
            <input
              aria-label="Art QA X degrees"
              data-art-transform-qa-input="x"
              inputMode="decimal"
              type="number"
              value={draft.tiltXDegrees}
              onChange={handleDraftChange("tiltXDegrees")}
            />
          </label>
          <label>
            Y
            <input
              aria-label="Art QA Y degrees"
              data-art-transform-qa-input="y"
              inputMode="decimal"
              type="number"
              value={draft.tiltYDegrees}
              onChange={handleDraftChange("tiltYDegrees")}
            />
          </label>
        </div>
        <div className="art-transform-qa-actions">
          <button type="button" data-art-transform-qa-action="scene" onClick={onApplyScene}>
            Scene
          </button>
          <button type="button" data-art-transform-qa-action="apply" onClick={onApplySelection}>
            Apply
          </button>
        </div>
        <output className="art-transform-qa-output" data-art-transform-qa-output="true">
          {selectedGraphicIds.length > 0 ? selectedGraphicIds.join(", ") : "no graphic selected"}
        </output>
      </section>
    </>
  );
}

export function ArtStyleQaLayer({
  page,
  runCount,
  selectionObjectIds,
  onApplyScene,
  onRunStress
}: {
  page: ChemDraftDocument["pages"][number];
  runCount: number;
  selectionObjectIds: readonly string[];
  onApplyScene(): void;
  onRunStress(): void;
}) {
  const styleObjectCount = page.objects.filter((object) =>
    object.type === "graphic" && ART_STYLE_QA_OBJECT_IDS.includes(object.id as typeof ART_STYLE_QA_OBJECT_IDS[number])
  ).length;
  const selectedStyleObjectIds = selectionObjectIds.filter((objectId) =>
    ART_STYLE_QA_OBJECT_IDS.includes(objectId as typeof ART_STYLE_QA_OBJECT_IDS[number])
  );

  return (
    <section
      className="art-style-qa-panel"
      data-art-style-qa-panel="true"
      data-art-style-qa-count={styleObjectCount}
      data-art-style-qa-run-count={runCount}
      data-art-style-qa-selected-ids={selectedStyleObjectIds.join(",")}
      aria-label="Art style QA"
      onPointerDown={(event) => event.stopPropagation()}
      onPointerMove={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="art-style-qa-title">Art Style QA</div>
      <div className="art-style-qa-actions">
        <button type="button" data-art-style-qa-action="scene" onClick={onApplyScene}>
          Scene
        </button>
        <button type="button" data-art-style-qa-action="stress" onClick={onRunStress}>
          Stress
        </button>
      </div>
      <output className="art-style-qa-output" data-art-style-qa-output="true">
        {styleObjectCount} graphics / pass {runCount}
      </output>
    </section>
  );
}
