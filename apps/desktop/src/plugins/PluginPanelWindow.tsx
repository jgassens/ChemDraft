import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { installPluginPanelInputFocus } from "./pluginPanelInputFocus";
import { installPluginPanelPointerFeed } from "./pluginPanelPointerFeed";
import { startPaletteWindowDrag } from "../window-manager";
import { hideCurrentPanelWindow } from "./panelWindowControls";
import {
  ANALYSIS_WINDOW_OWNER_ID,
  listenForAnalysisWindowSnapshots,
  listenForPluginPanelReports,
  listenForPluginPanelReportCleared,
  listenForPluginPanelStaleness,
  notifyPluginPanelClosed,
  parsePluginPanelWindowId,
  requestAnalysisWindowAction,
  requestCopyMolecularInspectorText,
  requestCopyAnalysisText,
  requestPluginPanelRerun,
  requestPluginPanelAction,
  requestPluginPanelReport,
  requestProposalDecision,
  type AnalysisWindowSnapshotPayload,
  type PluginPanelReportPayload,
  type PluginProposalReviewItem
} from "./panelBridge";
import { PluginReportRenderer } from "./PluginReportRenderer";
import { chooseNucleus } from "./nucleusChoice";
import { nucleusMenuUnderLine } from "./nucleusSwitchView";
import { NMR_PREDICTOR_PLUGIN_ID, staleReportText } from "./pluginReportWording";
import { restoreLinkedFigureWindowFrame } from "./LinkedFigureView";
import type { PluginPanelActionHandler } from "./pluginPanelActionTypes";
import { isScrolledToBottom, shouldAutoscroll } from "./pluginPanelAutoscroll";
import { PluginDiagnosticsPanel } from "./PluginDiagnosticsPanel";
import { PatchReviewList } from "./PatchReviewTray";
import { MolecularInspectorPane } from "../analysis/MolecularInspectorPane";

/**
 * Floating native analysis window. It renders either a plugin's declarative report or one of the
 * host-owned Analyze surfaces. Content arrives over the request/replay event bridge and the window
 * holds no plugin code or document authority.
 *
 * Plugin report bodies use the SAME renderer as the web fallback ({@link PluginReportRenderer}), so
 * every section kind — including `linkedFigure` — renders identically and cannot be dropped by a
 * window-private switch.
 * "Run again" is relayed to the main window (the plugin runtime lives there), staleness (D-09) is
 * pushed FROM the main window (only it can compare against the live document), and dismissing the
 * window is a real panel close (ADR-0012): the plugin gets its cancellation signal.
 */
export function PluginPanelWindow({ panelId }: { panelId: string }) {
  const dragPointerRef = useRef<number | undefined>(undefined);
  const stopWindowDrag = (event: PointerEvent<HTMLElement>) => {
    if (dragPointerRef.current !== event.pointerId) return;
    dragPointerRef.current = undefined;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };
  // This webview belongs to the panel, including full-size figures portalled outside the aside.
  const wrapTabRef = useRef(false);
  useEffect(() => installPluginPanelInputFocus(document.body, undefined, undefined, undefined, undefined,
    () => wrapTabRef.current), []);
  useEffect(() => installPluginPanelPointerFeed(panelId), [panelId]);
  // The Rust window route still calls this query field `panelId`, but the value is the reversible
  // composite window id produced by panelBridge. Decode it before filtering any messages.
  const identity = parsePluginPanelWindowId(panelId);
  const [payload, setPayload] = useState<PluginPanelReportPayload | undefined>();
  const payloadRef = useRef<PluginPanelReportPayload | undefined>(undefined);
  payloadRef.current = payload;
  const [analysisPayload, setAnalysisPayload] = useState<AnalysisWindowSnapshotPayload | undefined>();
  const [staleness, setStaleness] = useState<{ revision: number; stale: boolean } | undefined>();
  const [closeError, setCloseError] = useState<string | undefined>();
  // Closing the window ends its reading: the next time it opens, every collapsed section starts closed.
  const [openGeneration, setOpenGeneration] = useState(0);
  const clearedRevisionRef = useRef(0);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const scrollAfterReportRef = useRef(false);

  // The detached panel is deliberately only a messenger: the document window resolves this against
  // its live report before it invokes a plugin command. A prompt send is also the one explicit
  // request to follow the next replacement even if the reader had been reviewing older output.
  const onAction = useCallback<PluginPanelActionHandler>(async (request) => {
    if (!identity) return { ok: false, message: "This panel is no longer connected to ChemDraft." };
    if (request.control === "prompt") scrollAfterReportRef.current = true;
    try {
      const result = await requestPluginPanelAction({ panelId: identity.panelId, ...request });
      if (result.ok) return { ok: true };
      if (result.reason === "timeout") return { ok: false, message: "ChemDraft did not answer; try again." };
      if (result.reason === "unavailable") return { ok: false, message: "ChemDraft could not receive this action; try again." };
      return { ok: false, message: result.reason };
    } catch {
      return { ok: false, message: "ChemDraft could not receive this action; try again." };
    }
  }, [identity?.panelId]);

  useEffect(() => {
    document.documentElement.classList.add("palette-window-html");
    document.body.classList.add("palette-window-body");
    return () => {
      document.documentElement.classList.remove("palette-window-html");
      document.body.classList.remove("palette-window-body");
    };
  }, []);

  useEffect(() => {
    if (!identity) {
      return;
    }
    let disposed = false;
    const unlistenCleared = listenForPluginPanelReportCleared((next) => {
      if (next.pluginId !== identity.pluginId || next.panelId !== identity.panelId) return;
      clearedRevisionRef.current = Math.max(clearedRevisionRef.current, next.revision);
      setPayload((current) => current && current.revision > next.revision ? current : undefined);
      setStaleness((current) => current && current.revision > next.revision ? current : undefined);
    });
    const unlistenReports = listenForPluginPanelReports((next) => {
      if (next.pluginId !== identity.pluginId || next.panelId !== identity.panelId) {
        return;
      }
      if (next.revision <= clearedRevisionRef.current) return;
      // A new revision that only changes the nucleus menu keeps the verdict on the report's age.
      const previous = payloadRef.current;
      if (previous && previous.revision < next.revision && next.reportRevision !== undefined &&
          (previous.reportRevision ?? previous.revision) === next.reportRevision) {
        setStaleness((current) => current && current.revision === previous.revision
          ? { revision: next.revision, stale: current.stale } : current);
      }
      setPayload((current) => {
        if (current && current.revision >= next.revision) {
          // Reopening a retained webview replays the same revision rather than mounting it anew.
          if (current.revision === next.revision && contentRef.current
            && !next.report.sections.some((section) => section.kind === "prompt")) contentRef.current.scrollTop = 0;
          return current;
        }
        const wasAtBottom = contentRef.current ? isScrolledToBottom(contentRef.current) : true;
        scrollAfterReportRef.current = next.report.sections.some((section) => section.kind === "prompt") && shouldAutoscroll({
          wasAtBottom,
          ownSubmit: scrollAfterReportRef.current
        });
        return next;
      });
    });
    const unlistenAnalysis = listenForAnalysisWindowSnapshots((next) => {
      if (next.pluginId !== identity.pluginId || next.panelId !== identity.panelId) {
        return;
      }
      setAnalysisPayload((current) => (current && current.revision >= next.revision ? current : next));
    });
    const unlistenStaleness = listenForPluginPanelStaleness((next) => {
      if (next.pluginId !== identity.pluginId || next.panelId !== identity.panelId) {
        return;
      }
      // Keyed to the report revision it was computed for, so a late push can never mark a newer report.
      setStaleness((current) =>
        current && current.revision > next.revision ? current : { revision: next.revision, stale: next.stale }
      );
    });
    // MainWindow caches the latest content before opening the window. Its first broadcast can
    // precede this page, so announce readiness only after ALL native content subscriptions attach.
    // The helpers' synchronous return owns cleanup, not readiness. Focus registration is separate.
    void Promise.all([unlistenReports.ready, unlistenAnalysis.ready, unlistenStaleness.ready, unlistenCleared.ready])
      .then(() => {
        if (!disposed) return requestPluginPanelReport(identity);
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      unlistenReports();
      unlistenCleared();
      unlistenAnalysis();
      unlistenStaleness();
    };
  }, [identity?.panelId, identity?.pluginId]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content || !payload) return;
    // Results start at their heading. Only prompt-based transcripts follow appended output.
    if (!payload.report.sections.some((section) => section.kind === "prompt")) {
      content.scrollTop = 0;
    } else if (scrollAfterReportRef.current) {
      content.scrollTop = content.scrollHeight;
    }
    scrollAfterReportRef.current = false;
  }, [payload?.reportRevision ?? payload?.revision]);

  const isCoreAnalysisWindow = identity?.pluginId === ANALYSIS_WINDOW_OWNER_ID;
  const isNmrWindow = identity?.pluginId === NMR_PREDICTOR_PLUGIN_ID;
  wrapTabRef.current = isNmrWindow;
  const stale = payload !== undefined && staleness?.revision === payload.revision && staleness.stale;
  const title = isCoreAnalysisWindow
    ? analysisWindowTitle(analysisPayload)
    : payload?.report.title ?? "Plugin panel";
  const showsRunAgain = !isCoreAnalysisWindow && Boolean(payload?.commandId) &&
    !payload?.report.sections.some((section) => section.kind === "prompt");

  const closeWindow = useCallback((): void => {
    // Await pending enlargement and the native restore so a failure stays visible and retryable.
    void restoreLinkedFigureWindowFrame().then(() => {
      if (contentRef.current) contentRef.current.scrollTop = 0;
      setCloseError(undefined);
      setOpenGeneration((generation) => generation + 1);
      if (identity) {
        if (isCoreAnalysisWindow) {
          void requestAnalysisWindowAction({ kind: "close", windowId: identity.panelId }).catch(() => undefined);
        } else {
          // A plugin report window close is a real ADR-0012 close: the plugin cancels in-flight work.
          void notifyPluginPanelClosed(identity).catch(() => undefined);
        }
      }
      void hideCurrentPanelWindow().catch(() => undefined);
    }).catch(() => setCloseError("Could not restore the panel's previous size and position. Try closing it again."));
  }, [identity?.panelId, identity?.pluginId, isCoreAnalysisWindow]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      closeWindow();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeWindow]);

  const staleLine = stale && payload
    ? staleReportText(payload.pluginId, showsRunAgain, payload.nucleusSwitch?.otherTab) : undefined;

  return (
    <aside
      className="plugin-panel-shell"
      aria-label={title}
      data-panel-id={identity?.panelId}
      data-plugin-id={identity?.pluginId}
    >
      <div
        className="palette-title plugin-panel-window-title"
        data-palette-title-drag-surface="true"
        onPointerDown={(event) => {
          if (event.button === 0 && event.isPrimary !== false
            && !(event.target as HTMLElement).closest("button")) {
            event.preventDefault();
            dragPointerRef.current = event.pointerId;
            event.currentTarget.setPointerCapture(event.pointerId);
            void startPaletteWindowDrag(event.clientX, event.clientY).catch(() => undefined);
          }
        }}
        onPointerUp={stopWindowDrag}
        onPointerCancel={stopWindowDrag}
        onLostPointerCapture={stopWindowDrag}
      >
        {/* The window is undecorated (`decorations(false)` in lib.rs), so this stoplight-styled
            button IS the close control. It stays empty like the palette windows' own: a glyph
            inside it drew a stray "×" on top of the red dot. */}
        <button
          type="button"
          className="palette-close-button"
          title="Close panel"
          aria-label="Close panel"
          onClick={closeWindow}
        />
        <span className="palette-title-label">{title}</span>
        {showsRunAgain ? (
          <button
            type="button"
            className="plugin-panel-run-again"
            onClick={() => identity && void requestPluginPanelRerun(
              // The NMR window says which report was clicked, as its nucleus menu does.
              identity.pluginId === NMR_PREDICTOR_PLUGIN_ID
                ? { ...identity, reportRevision: payload?.reportRevision ?? payload?.revision }
                : identity
            ).catch(() => undefined)}
          >
            Run again
          </button>
        ) : null}
      </div>
      <div ref={contentRef} className="plugin-panel-content">
        {closeError ? <p role="alert">{closeError}</p> : null}
        {isCoreAnalysisWindow ? (
          analysisPayload ? (
            <AnalysisWindowContent payload={analysisPayload} />
          ) : (
            <p className="plugin-panel-waiting">Waiting for analysis content…</p>
          )
        ) : payload ? (
          <>
            {staleLine ? (
              <div className="plugin-panel-stale" role="status" data-testid="plugin-panel-stale">
                {staleLine}
              </div>
            ) : null}
            <PluginReportRenderer closeAllKey={openGeneration} report={payload.report} pluginId={payload.pluginId}
              copyText={requestCopyAnalysisText} onAction={onAction} figureHydrogens={payload.nucleusSwitch?.hydrogens}
              figureBondStyles={payload.nucleusSwitch?.bondStyles}
              {...(payload.nucleusSwitch && identity ? { nucleusSwitch: {
                // A message that changes only the menu is still about the same report.
                reportKey: payload.reportRevision ?? payload.revision,
                ...nucleusMenuUnderLine(staleLine, payload.nucleusSwitch,
                  (nucleus) => chooseNucleus(identity.panelId, nucleus, payload.reportRevision ?? payload.revision))
              } } : {})} />
          </>
        ) : (
          <p className="plugin-panel-waiting">Waiting for plugin content…</p>
        )}
      </div>
    </aside>
  );
}

function analysisWindowTitle(payload: AnalysisWindowSnapshotPayload | undefined): string {
  if (!payload) return "Analysis";
  switch (payload.content.kind) {
    case "molecularInspector":
      return "Molecular Inspector";
    case "pluginDiagnostics":
      return "Bundled Plugins";
    case "patchReview":
      return "Plugin Proposals";
    case "report":
      return payload.content.report.title || "Analysis";
  }
}

function AnalysisWindowContent({ payload }: { payload: AnalysisWindowSnapshotPayload }) {
  const { content } = payload;
  switch (content.kind) {
    case "molecularInspector":
      return (
        <MolecularInspectorPane
          report={content.report}
          busy={content.busy}
          stale={content.stale}
          onCopy={(text) => requestCopyMolecularInspectorText(text)}
          onChangeInterpretation={(interpretationId) => {
            void requestAnalysisWindowAction({
              kind: "changeMolecularInterpretation",
              ...(interpretationId ? { interpretationId } : {})
            }).catch(() => undefined);
          }}
        />
      );
    case "report":
      return <PluginReportRenderer report={content.report} copyText={requestCopyAnalysisText} />;
    case "pluginDiagnostics":
      return <PluginDiagnosticsPanel plugins={content.plugins} diagnostics={content.diagnostics} />;
    case "patchReview":
      return <ProposalReviewContent proposals={content.proposals} />;
  }
}

/**
 * The review window's proposals, with each Accept/Reject waiting for the main window's answer. A
 * success needs no message here: the proposal leaves the list and the window closes with the last
 * one. A failure — refused insertion, an already-resolved proposal, or no answer at all — is shown on
 * the proposal itself, where the user just clicked, rather than only in a status line that another
 * window may be covering.
 */
function ProposalReviewContent({ proposals }: { proposals: readonly PluginProposalReviewItem[] }) {
  const [notices, setNotices] = useState<Readonly<Record<string, string>>>({});
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const decide = (decision: "accept" | "reject", proposalId: string): void => {
    if (pending.has(proposalId)) return;
    setPending((current) => new Set(current).add(proposalId));
    setNotices(({ [proposalId]: _cleared, ...rest }) => rest);
    void requestProposalDecision(decision, proposalId).then((outcome) => {
      setPending((current) => {
        const next = new Set(current);
        next.delete(proposalId);
        return next;
      });
      if (!outcome.ok) setNotices((current) => ({ ...current, [proposalId]: outcome.message }));
    });
  };
  return (
    <PatchReviewList
      proposals={proposals}
      notices={notices}
      busyIds={pending}
      onAccept={(proposalId) => decide("accept", proposalId)}
      onReject={(proposalId) => decide("reject", proposalId)}
    />
  );
}
