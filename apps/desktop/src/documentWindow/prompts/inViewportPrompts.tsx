import { useNativePrompt } from "../../nativePrompt";
import type { CSSProperties } from "react";
import type { ImportedPageFitRecommendation } from "../../documentWorkflow";

export type ImportedPageFitPromptState = ImportedPageFitRecommendation & {
  displayName: string;
  /** Identifies this open operation even when consecutive files have the same basename. */
  requestId: string;
};

interface MoleculeStyleOverridePromptProps {
  objectCount: number;
  onKeep: () => void;
  onClear: () => void;
  onCancel: () => void;
}

export function MoleculeStyleOverridePrompt({
  objectCount,
  onKeep,
  onClear,
  onCancel
}: MoleculeStyleOverridePromptProps) {
  const moleculeLabel = objectCount === 1 ? "This molecule has" : "These molecules have";
  const prompt = useNativePrompt({
    title: "Per-Ring Attributes",
    message: `${moleculeLabel} per-ring attributes from the Molecule Inspector. Whole-molecule appearance changes can either keep those ring overrides or clear them for a uniform molecule.\n\nClearing per-ring attributes removes them from the whole selected molecule. Use Undo to restore them.`,
    kind: "warning",
    choices: [
      { id: "keep", label: "Keep Overrides" },
      { id: "clear", label: "Clear Overrides", destructive: true },
      { id: "cancel", label: "Cancel", cancel: true }
    ]
  }, (choice) => {
    if (choice === "keep") onKeep();
    else if (choice === "clear") onClear();
    else onCancel();
  }, "ring-overrides");
  if (!prompt.visible) return null;

  return (
    <div
      aria-label="Per-ring appearance attributes"
      aria-modal="true"
      role="dialog"
      style={exportDialogBackdropStyle}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); prompt.choose("cancel"); } }}
    >
      <section style={exportDialogPanelStyle}>
        <div style={exportDialogHeaderStyle}>
          <h2 style={exportDialogTitleStyle}>Per-Ring Attributes</h2>
        </div>
        <p style={exportDialogHintStyle}>
          {moleculeLabel} per-ring attributes from the Molecule Inspector. Whole-molecule appearance changes can either keep those ring overrides or clear them for a uniform molecule.
        </p>
        <p style={exportDialogWarningStyle}>
          Clearing per-ring attributes removes them from the whole selected molecule. Use Undo to restore them.
        </p>
        <div style={exportDialogFooterStyle}>
          <button autoFocus type="button" style={exportDialogButtonStyle} onClick={() => prompt.choose("cancel")}>
            Cancel
          </button>
          <button type="button" style={exportDialogButtonStyle} onClick={() => prompt.choose("keep")}>
            Keep Overrides
          </button>
          <button type="button" style={exportDialogPrimaryButtonStyle} onClick={() => prompt.choose("clear")}>
            Clear Overrides
          </button>
        </div>
      </section>
    </div>
  );
}

interface ImportedPageFitPromptProps {
  recommendation: ImportedPageFitPromptState;
  onKeep: () => void;
  onResize: () => void;
}

export function ImportedPageFitPrompt({ recommendation, onKeep, onResize }: ImportedPageFitPromptProps) {
  const currentLabel = pageFitPromptLayoutLabel(recommendation.currentPageTitle, recommendation.currentOrientation);
  const recommendedLabel = pageFitRecommendedLabel(recommendation);
  const overflow = [
    recommendation.overflowLeftPx > 0 ? `${Math.ceil(recommendation.overflowLeftPx)} px left of the page` : undefined,
    recommendation.overflowTopPx > 0 ? `${Math.ceil(recommendation.overflowTopPx)} px above the page` : undefined,
    recommendation.overflowRightPx > 0 ? `${Math.ceil(recommendation.overflowRightPx)} px wider` : undefined,
    recommendation.overflowBottomPx > 0 ? `${Math.ceil(recommendation.overflowBottomPx)} px taller` : undefined
  ].filter(Boolean).join(" and ");

  const prompt = useNativePrompt({
    title: "Imported Content Exceeds Page",
    serializationKey: "imported-page-fit",
    message: `${recommendation.displayName} extends beyond ${currentLabel}${overflow ? ` by about ${overflow}` : ""}.\n\nChange the page to ${recommendedLabel} to fit the imported content?`,
    kind: "warning",
    choices: [
      { id: "resize", label: `Use ${recommendedLabel} Page` },
      { id: "keep", label: "Cancel", cancel: true }
    ]
  }, (choice) => { if (choice === "resize") onResize(); else onKeep(); }, recommendation.requestId);
  if (!prompt.visible) return null;

  return (
    <div
      aria-label="Imported content page size"
      aria-modal="true"
      role="dialog"
      style={exportDialogBackdropStyle}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); prompt.choose("keep"); } }}
    >
      <section style={exportDialogPanelStyle}>
        <div style={exportDialogHeaderStyle}>
          <h2 style={exportDialogTitleStyle}>Imported Content Exceeds Page</h2>
        </div>
        <p style={exportDialogHintStyle}>
          {recommendation.displayName} extends beyond {currentLabel}{overflow ? ` by about ${overflow}` : ""}.
        </p>
        <p style={exportDialogHintStyle}>
          Change the page to {recommendedLabel} to fit the imported content?
        </p>
        <div style={exportDialogFooterStyle}>
          <button autoFocus type="button" style={exportDialogButtonStyle} onClick={() => prompt.choose("keep")}>
            Cancel
          </button>
          <button type="button" style={exportDialogPrimaryButtonStyle} onClick={() => prompt.choose("resize")}>
            Use {recommendedLabel} Page
          </button>
        </div>
      </section>
    </div>
  );
}

export function pageFitPromptLayoutLabel(pageTitle: string, orientation: "portrait" | "landscape"): string {
  return `${pageTitle} ${orientation === "landscape" ? "Landscape" : "Portrait"}`;
}

/** The recommended-size label: a custom title already carries its dimensions, so the
 *  portrait/landscape suffix (meaningful only for presets) is omitted for it. */
export function pageFitRecommendedLabel(recommendation: ImportedPageFitRecommendation): string {
  return recommendation.recommendedPresetId === "custom"
    ? recommendation.recommendedPageTitle
    : pageFitPromptLayoutLabel(recommendation.recommendedPageTitle, recommendation.recommendedOrientation);
}

export const exportDialogCenteredContentStyle: CSSProperties = {
  marginBlock: "auto"
};

export const exportDialogBackdropStyle: CSSProperties = {
  alignItems: "flex-start",
  background: "rgba(12, 18, 24, 0.22)",
  display: "flex",
  inset: 0,
  justifyContent: "center",
  overflow: "auto",
  padding: "16px 24px",
  position: "absolute",
  zIndex: 1200
};

export const exportDialogPanelStyle: CSSProperties = {
  ...exportDialogCenteredContentStyle,
  background: "#f7f9fb",
  border: "1px solid #b7c1ca",
  borderRadius: 8,
  boxShadow: "0 18px 48px rgba(20, 30, 40, 0.22)",
  color: "#18212a",
  display: "grid",
  gap: 8,
  maxHeight: "calc(100vh - 64px)",
  maxWidth: "calc(100vw - 48px)",
  overflow: "auto",
  padding: 16,
  width: 480
};

const exportDialogHeaderStyle: CSSProperties = {
  alignItems: "center",
  display: "flex",
  justifyContent: "space-between",
  marginBottom: 4
};

export const exportDialogTitleStyle: CSSProperties = {
  fontSize: 16,
  fontWeight: 650,
  lineHeight: 1.2,
  margin: 0
};

export const exportDialogHintStyle: CSSProperties = {
  color: "#52606d",
  fontSize: 12,
  lineHeight: 1.3,
  margin: "0 0 2px"
};

export const exportDialogWarningStyle: CSSProperties = {
  ...exportDialogHintStyle,
  color: "#875300"
};

export const exportDialogFooterStyle: CSSProperties = {
  display: "flex",
  gap: 8,
  justifyContent: "flex-end",
  marginTop: 10
};

const exportDialogButtonStyle: CSSProperties = {
  background: "#ffffff",
  border: "1px solid #aeb8c2",
  borderRadius: 6,
  color: "#18212a",
  font: "inherit",
  fontSize: 13,
  minHeight: 30,
  padding: "4px 12px"
};

const exportDialogPrimaryButtonStyle: CSSProperties = {
  ...exportDialogButtonStyle,
  background: "#1967d2",
  borderColor: "#1967d2",
  color: "#ffffff"
};
