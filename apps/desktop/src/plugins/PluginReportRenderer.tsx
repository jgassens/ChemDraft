import type { PluginPanelReport, PluginPanelSection } from "@chemdraft/plugin-api";

import { LinkedFigureView } from "./LinkedFigureView";
import { formatNucleus } from "./LinkedFigureSpectrum";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { writeClipboardText } from "../clipboard";
import type { PluginPanelActionHandler } from "./pluginPanelActionTypes";
import { PluginInlineMarkdown } from "./PluginInlineMarkdown";
import { reviseReportWording } from "./pluginReportWording";
import { NmrFigureReport } from "./NmrFigureReport";
import type { HydrogenCounts } from "./nmrDocumentHydrogens";
import { usesNmrLook } from "./nmrLook";
import { bulletCount, findOmittedStructureNote, planNmrReport } from "./nmrReportPlan";
import type { SpectrumComparisonMode } from "./spectrumExport";

export { bulletCount, findOmittedStructureNote } from "./nmrReportPlan";

export type { PluginPanelActionHandler, PluginPanelActionRequest, PluginPanelActionResult } from "./pluginPanelActionTypes";

/**
 * Renders a validated {@link PluginPanelReport} with core desktop UI. Plugins never ship components;
 * they describe results as data, and this is the single renderer for all of them. SVG sections are
 * drawn through an `<img>` data URL so any embedded script is inert (an `<img>` never executes
 * script), matching the security contract documented on the panel-report schema.
 *
 * A report with a `linkedFigure` is laid out as a figure report: the figures first, then every other
 * section below as a collapsed, headed block ({@link FigureReport}). Every other report is drawn
 * section by section, as it always was.
 *
 * `pluginId` names the plugin the report came from. It decides whether the plugin's outdated
 * wording is corrected in a figure report (see `pluginReportWording.ts`), and whether the figure report is
 * drawn in the NMR Prediction window's look (`usesNmrLook`, `NmrFigureReport`): only the NMR prediction
 * plugin's own figure reports are; every other report, a figure report of another plugin included, is
 * drawn as it always was.
 */
export function PluginReportRenderer({ report, copyText = writeClipboardText, onAction, pluginId, closeAllKey, nucleusMenu, figureHydrogens }: {
  report: PluginPanelReport;
  copyText?: (text: string) => Promise<boolean>;
  onAction?: PluginPanelActionHandler;
  pluginId?: string;
  /** A change of this value closes every opened section, as when a window is closed and opened again. */
  closeAllKey?: unknown;
  /** The nucleus menu, which the NMR look puts in the top row of its figure (a report of one spectrum). */
  nucleusMenu?: ReactNode;
  /** The hydrogens on O, N, S and P atoms of its figure, where the document's own molecule says them (the NMR look). */
  figureHydrogens?: HydrogenCounts;
}) {
  // Which collapsed sections the reader opened, keyed by heading. It lives here, not in a section,
  // so a "Predicting..." report drawn in between, a rerun, zooming or Full size do not close them.
  const [openHeadings, setOpenHeadings] = useState<ReadonlySet<string>>(() => new Set());
  const [closeAllSeen, setCloseAllSeen] = useState(closeAllKey);
  if (closeAllSeen !== closeAllKey) {
    setCloseAllSeen(closeAllKey);
    setOpenHeadings(new Set());
  }
  const toggleHeading = useCallback((key: string) => setOpenHeadings((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  }), []);
  const hasFigure = report.sections.some((section) => section.kind === "linkedFigure");
  const nmrLook = usesNmrLook(pluginId, report);
  // The shift-comparison choice the reader made on the one spectrum of a report. A new spectrum of
  // the same panel (another nucleus) starts from it, where the new report has a comparison at all;
  // the figure itself falls back to its default where it has none.
  const [comparisonChoice, setComparisonChoice] = useState<SpectrumComparisonMode>("primary");
  const rememberComparison = useCallback((mode: SpectrumComparisonMode) => setComparisonChoice(mode), []);
  // A report of one spectrum, replaced by one of another nucleus (the nucleus menu), is the same
  // spectrum of the same molecule: its caption keeps the state it had, which is keyed by nucleus.
  const soleNucleus = soleFigureNucleus(report.sections);
  const [seenNucleus, setSeenNucleus] = useState(soleNucleus);
  if (seenNucleus !== soleNucleus) {
    setSeenNucleus(soleNucleus);
    if (seenNucleus !== undefined && soleNucleus !== undefined) {
      const from = `cap:1:${seenNucleus}`;
      const to = `cap:1:${soleNucleus}`;
      setOpenHeadings((current) => current.has(from) ? new Set([...current].map((key) => (key === from ? to : key))) : current);
    }
  }
  // Planned once per report, so opening or closing a block does not plan (and search captions) again.
  const items = useMemo(
    () => (hasFigure && !nmrLook ? planFigureReport(report.sections, pluginId) : undefined),
    [hasFigure, nmrLook, report.sections, pluginId]
  );
  const nmrPlan = useMemo(() => (nmrLook ? planNmrReport(report.sections, pluginId) : undefined), [nmrLook, report.sections, pluginId]);
  if (nmrPlan) {
    return (
      <NmrFigureReport
        plan={nmrPlan} openKeys={openHeadings} onToggle={toggleHeading} nucleusMenu={nucleusMenu} hydrogens={figureHydrogens}
        comparisonChoice={soleNucleus !== undefined ? comparisonChoice : undefined} onComparisonChange={rememberComparison}
        renderSection={(section, hideTitle) => (
          <PluginReportSectionView section={section} copyText={copyText} onAction={onAction} hideTitle={hideTitle} />
        )}
      />
    );
  }
  // One parent element, and the same element type and key for a prompt or actions section on both
  // paths, so such a section keeps its typed text, focus and pending state when a plugin's report
  // goes from one layout to the other.
  if (!items) {
    return (
      <div className="plugin-report">
        {report.sections.map((section, index) => (
          <PluginReportSectionView
            key={controlKey(section) ?? `idx:${index}`}
            section={section}
            copyText={copyText}
            onAction={onAction}
          />
        ))}
      </div>
    );
  }
  return (
    <div className="plugin-report plugin-report-figure-report">
      {items.map((item) => {
        switch (item.kind) {
          case "figure": {
            const { section } = item;
            return (
              <section key={item.key} className="plugin-report-section plugin-report-figure">
                {section.title ? <h4>{section.title}</h4> : null}
                <LinkedFigureView spectrum={section.spectrum} structure={section.structure}
                  {...(soleNucleus !== undefined ? { defaultComparisonMode: comparisonChoice, onComparisonChange: rememberComparison } : {})} />
                {item.omitted ? <p className="plugin-report-caption plugin-report-figure-note">{item.omitted}</p> : null}
              </section>
            );
          }
          case "plain":
            return <PluginReportSectionView key={item.key} section={item.section} copyText={copyText} onAction={onAction} />;
          case "block":
            return (
              <CollapsibleBlock
                key={item.key}
                heading={item.heading}
                count={item.count}
                open={openHeadings.has(item.key)}
                onToggle={() => toggleHeading(item.key)}
              >
                {item.caption !== undefined
                  ? <p className="plugin-report-caption">{item.caption}</p>
                  : <PluginReportSectionView section={item.section} copyText={copyText} onAction={onAction} hideTitle />}
              </CollapsibleBlock>
            );
        }
      })}
    </div>
  );
}

type FigureSection = Extract<PluginPanelSection, { kind: "linkedFigure" }>;

/** The nucleus of the figure of a report that has exactly one, else undefined. */
function soleFigureNucleus(sections: readonly PluginPanelSection[]): string | undefined {
  const figures = sections.filter((section): section is FigureSection => section.kind === "linkedFigure");
  return figures.length === 1 ? figures[0]!.spectrum.nucleus : undefined;
}

/** One row of a figure report, in the order it is drawn. */
type FigureReportItem =
  | { kind: "figure"; key: string; section: FigureSection; omitted: string | undefined }
  /** Drawn as it is without a figure: prompts, actions and chemical names (which can carry a warning). */
  | { kind: "plain"; key: string; section: PluginPanelSection }
  | { kind: "block"; key: string; heading: string; count?: number; section: PluginPanelSection; caption?: string };

const UNTITLED_HEADING = "More information";

/** The React key of a prompt or actions section, which is its id, or undefined for any other section. */
function controlKey(section: PluginPanelSection): string | undefined {
  return section.kind === "prompt" || section.kind === "actions" ? `ctl:${section.id}` : undefined;
}

function headingOf(title: string | undefined): string | undefined {
  const trimmed = title?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Orders a figure report: the figures first, in their order, then everything else in the plugin's
 * order. A figure's caption becomes a block of its own at the figure's place in that order. Prompt,
 * action and chemical-name sections are never collapsed. The key of a block is the key of its open
 * state: a caption is named by its nucleus, any other block by its heading and how many blocks before
 * it have the same heading (an untitled one is named by where it sits). The occurrence number comes
 * first, so no heading, whatever it contains, can make two keys equal.
 */
function planFigureReport(sections: readonly PluginPanelSection[], pluginId: string | undefined): FigureReportItem[] {
  const figureCount = sections.filter((section) => section.kind === "linkedFigure").length;
  const seen = new Map<string, number>();
  const uniqueKey = (prefix: "sec" | "cap", name: string): string => {
    const id = `${prefix}:${name}`;
    const occurrence = (seen.get(id) ?? 0) + 1;
    seen.set(id, occurrence);
    return `${prefix}:${occurrence}:${name}`;
  };
  const figures: FigureReportItem[] = [];
  const rest: FigureReportItem[] = [];
  sections.forEach((section, index) => {
    if (section.kind === "prompt" || section.kind === "actions") {
      rest.push({ kind: "plain", key: controlKey(section) as string, section });
      return;
    }
    if (section.kind === "chemicalName") {
      rest.push({ kind: "plain", key: `idx:${index}`, section });
      return;
    }
    if (section.kind === "linkedFigure") {
      const caption = section.caption ? reviseReportWording(pluginId, section.caption) : undefined;
      // A figure without a structure says why, and that sentence must not hide in a closed block.
      figures.push({ kind: "figure", key: `fig:${index}`, section, omitted: findOmittedStructureNote(caption) });
      if (caption) {
        const nucleus = formatNucleus(section.spectrum.nucleus);
        const about = figureCount > 1 ? `About this spectrum (${nucleus})` : "About this spectrum";
        const count = bulletCount(caption);
        rest.push({ kind: "block", key: uniqueKey("cap", section.spectrum.nucleus), heading: about, ...(count !== undefined ? { count } : {}), section, caption });
      }
      return;
    }
    // A section kind this build does not know can still carry a title.
    const rawTitle: unknown = (section as { title?: unknown }).title;
    let heading = typeof rawTitle === "string" ? headingOf(rawTitle) : undefined;
    if (!heading) {
      const previous = sections[index - 1];
      if (section.kind === "text" && previous?.kind === "keyValue" && headingOf(previous.title) === "Reference database") {
        heading = "Data credits";
      } else if (section.kind === "text" && index === sections.length - 1) {
        heading = "About these predictions";
      } else {
        heading = UNTITLED_HEADING;
      }
    }
    const shown = section.kind === "text" ? { ...section, body: reviseReportWording(pluginId, section.body) } : section;
    const count = section.kind === "text" ? bulletCount(section.body) : undefined;
    rest.push({ kind: "block", key: uniqueKey("sec", heading), heading, ...(count !== undefined ? { count } : {}), section: shown });
  });
  return [...figures, ...rest];
}

/**
 * A heading that opens and closes its content. The heading stays a heading; the button inside it is
 * what takes focus, so Enter and Space work as on any button and a screen reader hears open or closed.
 * Closed content stays in the page, hidden, so it is still there when printed.
 */
function CollapsibleBlock({ heading, count, open, onToggle, children }: {
  heading: string;
  count?: number;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const bodyId = useId();
  return (
    <section className={`plugin-report-section plugin-report-collapsible${open ? " is-open" : ""}`}>
      <h4 className="plugin-report-collapsible-heading">
        <button type="button" className="plugin-report-collapsible-toggle" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
          <span className="plugin-report-collapsible-chevron" aria-hidden="true" />
          <span>{count !== undefined ? `${heading} (${count})` : heading}</span>
        </button>
      </h4>
      <div id={bodyId} className="plugin-report-collapsible-body" hidden={!open}>{children}</div>
    </section>
  );
}

function PluginReportSectionView({ section, copyText, onAction, hideTitle = false }: {
  section: PluginPanelSection;
  copyText: (text: string) => Promise<boolean>;
  onAction?: PluginPanelActionHandler;
  /** The heading is drawn by the collapsible block around this section. */
  hideTitle?: boolean;
}) {
  switch (section.kind) {
    case "prompt":
      return <PluginPromptSection section={section} onAction={onAction} />;
    case "actions":
      return <ActionsSection section={section} onAction={onAction} />;
    case "image":
      return (
        <section className="plugin-report-section plugin-report-image">
          {section.title && !hideTitle ? <h4>{section.title}</h4> : null}
          <img
            className="plugin-report-image-content"
            src={section.dataUri}
            alt={section.alt}
            style={section.maxWidthPx ? { maxWidth: `${section.maxWidthPx}px` } : undefined}
          />
          {section.caption ? <p className="plugin-report-caption">{section.caption}</p> : null}
        </section>
      );
    case "chemicalName":
      return <ChemicalNameSection section={section} copyText={copyText} hideTitle={hideTitle} />;
    case "text":
      return (
        <section className="plugin-report-section plugin-report-text">
          {section.title && !hideTitle ? <h4>{section.title}</h4> : null}
          <p><PluginInlineMarkdown text={section.body} /></p>
        </section>
      );
    case "keyValue":
      return (
        <section className="plugin-report-section plugin-report-keyvalue">
          {section.title && !hideTitle ? <h4>{section.title}</h4> : null}
          <dl>
            {section.rows.map((row, index) => (
              <div key={index} className="plugin-report-kv-row">
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      );
    case "table":
      return (
        <section className="plugin-report-section plugin-report-table">
          {section.title && !hideTitle ? <h4>{section.title}</h4> : null}
          <div className="plugin-report-table-scroll">
            <table>
              <thead>
                <tr>
                  {section.columns.map((column, index) => (
                    <th key={index}>{column}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {section.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <td key={cellIndex}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      );
    case "svg":
      return (
        <section className="plugin-report-section plugin-report-svg">
          {section.title && !hideTitle ? <h4>{section.title}</h4> : null}
          <img
            className="plugin-report-svg-image"
            alt={section.title ?? section.caption ?? "Plugin visualization"}
            src={`data:image/svg+xml;utf8,${encodeURIComponent(section.svg)}`}
          />
          {section.caption ? <p className="plugin-report-caption">{section.caption}</p> : null}
        </section>
      );
    case "linkedFigure":
      return (
        <section className="plugin-report-section plugin-report-figure">
          {section.title && !hideTitle ? <h4>{section.title}</h4> : null}
          <LinkedFigureView spectrum={section.spectrum} structure={section.structure} />
          {section.caption ? <p className="plugin-report-caption">{section.caption}</p> : null}
        </section>
      );
  }
  return <section className="plugin-report-section"><pre>{JSON.stringify(section, null, 2)}</pre></section>;
}

export function PluginPromptSection({ section, onAction, includeSelected = false, busyMessage, disabledMessage, messageResetKey, requestPending = false, draftRestore, onConsumeDraftRestore, onDraftChange }: {
  section: Extract<PluginPanelSection, { kind: "prompt" }>;
  onAction?: PluginPanelActionHandler;
  /** Overlays retain the choice locally and include it with Send as well as select actions. */
  includeSelected?: boolean;
  /** Overlay submissions stay editable and explain why a running request cannot accept Send. */
  busyMessage?: string;
  disabledMessage?: string;
  /** Host document state; stale busy refusals must not travel to an edited or different document. */
  messageResetKey?: unknown;
  /** Host command lifetime when acceptance returns before execution completes. */
  requestPending?: boolean;
  /** One host request per setContent, applied only to an empty draft and never submitted. */
  draftRestore?: { readonly text: string };
  onConsumeDraftRestore?: (restore: { readonly text: string }) => boolean;
  onDraftChange?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [message, setMessage] = useState<string>();
  const [pending, setPending] = useState(false);
  const clearBusyMessage = () => setMessage(current => current === busyMessage ? undefined : current);
  useEffect(() => {
    if (!section.disabled) setMessage(current => current === disabledMessage ? undefined : current);
  }, [section.disabled, disabledMessage]);
  useEffect(() => { if (!requestPending) clearBusyMessage(); }, [requestPending]);
  useEffect(clearBusyMessage, [messageResetKey]);
  // React state alone does not guard two events delivered before the next render.
  const submitting = useRef(false);
  const consumedRestore = useRef<typeof draftRestore>(undefined);
  useEffect(() => {
    // A plugin can refuse before the Send acknowledgement clears the submitted text. Settle
    // that acknowledgement first, then restore only if no new draft occupies the composer.
    if (!draftRestore || pending || submitting.current || consumedRestore.current === draftRestore) return;
    consumedRestore.current = draftRestore;
    if (onConsumeDraftRestore?.(draftRestore) === false) return;
    setDraft(current => current.length === 0 ? draftRestore.text : current);
  }, [draftRestore, pending, onConsumeDraftRestore]);
  const [selected, setSelected] = useState(section.select?.value);
  useEffect(() => setSelected(section.select?.value), [section.select?.value]);
  const busy = section.disabled || pending || requestPending;
  const overLimit = draft.length > section.maxLength;
  const lengthMessage = overLimit
    ? `Your request is ${draft.length.toLocaleString("en-US")} characters; the limit is ${section.maxLength.toLocaleString("en-US")}. Shorten it to send.`
    : undefined;
  const canAttempt = !!onAction && draft.trim().length > 0;
  const canSubmit = canAttempt && !busy && !overLimit;
  const submit = async (): Promise<void> => {
    if (busy || submitting.current) {
      if (requestPending && busyMessage) setMessage(busyMessage);
      else if (section.disabled && disabledMessage) setMessage(disabledMessage);
      return;
    }
    if (!canSubmit || !onAction) return;
    submitting.current = true;
    const submittedDraft = draft;
    setPending(true);
    setMessage(undefined);
    try {
      const result = await onAction({ sectionId: section.id, control: "prompt", text: submittedDraft,
        ...(includeSelected && selected !== undefined ? { selected } : {}) });
      if (result.ok) setDraft(currentDraft => currentDraft === submittedDraft ? "" : currentDraft);
      else setMessage(result.message);
    } catch {
      setMessage("The action could not be completed.");
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };
  const refusal = message === busyMessage && !requestPending ? undefined : message;
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    const nativeEvent = event.nativeEvent;
    if (event.key !== "Enter" || event.shiftKey || nativeEvent.isComposing || nativeEvent.keyCode === 229) return;
    event.preventDefault();
    if (event.repeat) return;
    void submit();
  };
  const select = section.select;
  return <section className="plugin-report-section plugin-report-composer">
    {section.title ? <h4>{section.title}</h4> : null}
    {section.label ? <label className="plugin-report-composer-label" htmlFor={`plugin-prompt-${section.id}`}>{section.label}</label> : null}
    <textarea
      id={`plugin-prompt-${section.id}`}
      value={draft}
      placeholder={section.placeholder}
      rows={section.rows}
      aria-invalid={overLimit || undefined}
      aria-describedby={overLimit ? `plugin-prompt-${section.id}-error` : undefined}
      onChange={(event) => { onDraftChange?.(); setDraft(event.target.value); setMessage(undefined); }}
      onKeyDown={keyDown}
    />
    {draft.length > section.maxLength * 0.9 ? <p className="plugin-report-composer-counter">
      {draft.length.toLocaleString("en-US")} / {section.maxLength.toLocaleString("en-US")}
    </p> : null}
    <div className="plugin-report-composer-controls">
      {select ? <label className="plugin-report-composer-select">
        <span>{select.label}</span>
        <select className="native-dialog-panel-select"
          value={includeSelected ? selected : select.value}
          disabled={busy || !onAction}
          onChange={(event) => {
            if (!onAction) return;
            const value = event.target.value;
            if (includeSelected) setSelected(value);
            void onAction({ sectionId: section.id, control: "select", controlId: select.id, selected: value })
              .then(result => {
                if (!includeSelected) return;
                setMessage(result.ok ? undefined : result.message);
                if (!result.ok) setSelected(select.value);
              }, () => {
                if (!includeSelected) return;
                setMessage("The action could not be completed.");
                setSelected(select.value);
              });
          }}
        >
          {select.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label> : null}
      <button type="button" className="plugin-report-action plugin-report-action-primary"
        disabled={!canAttempt || (busy && !busyMessage && !disabledMessage)} aria-disabled={!canSubmit || undefined} onClick={() => void submit()}>
        {section.submitLabel}
      </button>
    </div>
    {section.hint ? <p className="plugin-report-composer-hint">{section.hint}</p> : null}
    {lengthMessage || refusal ? <p id={`plugin-prompt-${section.id}-error`} className="plugin-report-composer-error" role="alert">{lengthMessage ?? refusal}</p> : null}
  </section>;
}

function ActionsSection({ section, onAction }: {
  section: Extract<PluginPanelSection, { kind: "actions" }>;
  onAction?: PluginPanelActionHandler;
}) {
  return <section className="plugin-report-section plugin-report-actions">
    {section.title ? <h4>{section.title}</h4> : null}
    <div className="plugin-report-actions-buttons">
      {section.buttons.map((button) => (
        <button
          key={button.id}
          type="button"
          className={`plugin-report-action plugin-report-action-${button.tone}`}
          disabled={button.disabled || !onAction}
          onClick={() => {
            if (!onAction) return;
            void onAction({ sectionId: section.id, control: "button", controlId: button.id }).catch(() => undefined);
          }}
        >
          {button.label}
        </button>
      ))}
    </div>
  </section>;
}

function ChemicalNameSection({ section, copyText, hideTitle = false }: {
  section: Extract<PluginPanelSection, { kind: "chemicalName" }>;
  copyText: (text: string) => Promise<boolean>;
  hideTitle?: boolean;
}) {
  const [error, setError] = useState<string>();
  const copy = async () => {
    try {
      const written = await copyText(section.name);
      setError(written ? undefined : "The name could not be copied to the clipboard.");
    } catch { setError("The name could not be copied to the clipboard."); }
  };
  return <section className="plugin-report-section plugin-report-chemical-name">
    {hideTitle ? null : <h4>{section.label}</h4>}
    <pre style={{ userSelect: "text", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{section.name}</pre>
    <button type="button" onClick={() => void copy()}>Copy</button>
    <p>{section.kindLabel}</p>
    {section.warnings.map((warning, index) => <p key={index}>{warning.message}</p>)}
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}
