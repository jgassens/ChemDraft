import type { PluginPanelReport, PluginPanelSection } from "@chemdraft/plugin-api";

import { LinkedFigureView } from "./LinkedFigureView";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { writeClipboardText } from "../clipboard";
import type { PluginPanelActionHandler } from "./pluginPanelActionTypes";
import { PluginInlineMarkdown } from "./PluginInlineMarkdown";

export type { PluginPanelActionHandler, PluginPanelActionRequest, PluginPanelActionResult } from "./pluginPanelActionTypes";

/**
 * Renders a validated {@link PluginPanelReport} with core desktop UI. Plugins never ship components;
 * they describe results as data, and this is the single renderer for all of them. SVG sections are
 * drawn through an `<img>` data URL so any embedded script is inert (an `<img>` never executes
 * script), matching the security contract documented on the panel-report schema.
 */
export function PluginReportRenderer({ report, copyText = writeClipboardText, onAction }: {
  report: PluginPanelReport;
  copyText?: (text: string) => Promise<boolean>;
  onAction?: PluginPanelActionHandler;
}) {
  return (
    <div className="plugin-report">
      {report.sections.map((section, index) => (
        <PluginReportSectionView
          key={(section.kind === "prompt" || section.kind === "actions") ? `ctl:${section.id}` : `idx:${index}`}
          section={section}
          copyText={copyText}
          onAction={onAction}
        />
      ))}
    </div>
  );
}

export function PluginReportSectionView({ section, copyText = writeClipboardText, onAction }: {
  section: PluginPanelSection;
  copyText?: (text: string) => Promise<boolean>;
  onAction?: PluginPanelActionHandler;
}) {
  switch (section.kind) {
    case "prompt":
      return <PluginPromptSection section={section} onAction={onAction} />;
    case "actions":
      return <ActionsSection section={section} onAction={onAction} />;
    case "image":
      return (
        <section className="plugin-report-section plugin-report-image">
          {section.title ? <h4>{section.title}</h4> : null}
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
      return <ChemicalNameSection section={section} copyText={copyText} />;
    case "text":
      return (
        <section className="plugin-report-section plugin-report-text">
          {section.title ? <h4>{section.title}</h4> : null}
          <p><PluginInlineMarkdown text={section.body} /></p>
        </section>
      );
    case "keyValue":
      return (
        <section className="plugin-report-section plugin-report-keyvalue">
          {section.title ? <h4>{section.title}</h4> : null}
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
          {section.title ? <h4>{section.title}</h4> : null}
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
          {section.title ? <h4>{section.title}</h4> : null}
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
          {section.title ? <h4>{section.title}</h4> : null}
          <LinkedFigureView spectrum={section.spectrum} structure={section.structure} />
          {section.caption ? <p className="plugin-report-caption">{section.caption}</p> : null}
        </section>
      );
  }
  return <section className="plugin-report-section"><pre>{JSON.stringify(section, null, 2)}</pre></section>;
}

type PromptSection = Extract<PluginPanelSection, { kind: "prompt" }>;
export type PromptComposerOptions = {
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
  /** After a restore was taken: whether its text went into the box, or a newer draft kept its place. */
  onDraftRestored?: (applied: boolean) => void;
  /** Why this draft cannot be sent yet, for a reason outside its text. */
  blockedReason?: string;
};

/** Draft, submission and select state shared by the panel prompt and the overlay composer. */
export function usePromptComposer(section: PromptSection, { onAction, includeSelected = false, busyMessage, disabledMessage,
  messageResetKey, requestPending = false, draftRestore, onConsumeDraftRestore, onDraftChange, onDraftRestored, blockedReason }: PromptComposerOptions) {
  const [draft, setDraft] = useState("");
  const [message, setMessage] = useState<string>();
  const [pending, setPending] = useState(false);
  const clearBusyMessage = () => setMessage(current => current === busyMessage ? undefined : current);
  useEffect(() => {
    if (!section.disabled) setMessage(current => current === disabledMessage ? undefined : current);
  }, [section.disabled, disabledMessage]);
  useEffect(() => { if (!requestPending) clearBusyMessage(); }, [requestPending]);
  useEffect(clearBusyMessage, [messageResetKey]);
  useEffect(() => () => { if (blockedReason) setMessage(current => current === blockedReason ? undefined : current); }, [blockedReason]);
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
    onDraftRestored?.(draft.length === 0);
  }, [draftRestore, pending, onConsumeDraftRestore]);
  const [selected, setSelected] = useState(section.select?.value);
  useEffect(() => setSelected(section.select?.value), [section.select?.value]);
  const busy = section.disabled || pending || requestPending;
  const overLimit = draft.length > section.maxLength;
  const lengthMessage = overLimit
    ? `Your request is ${draft.length.toLocaleString("en-US")} characters; the limit is ${section.maxLength.toLocaleString("en-US")}. Shorten it to send.`
    : undefined;
  const canAttempt = !!onAction && draft.trim().length > 0;
  const canSubmit = canAttempt && !busy && !overLimit && !blockedReason;
  const submit = async (): Promise<void> => {
    if (busy || submitting.current) {
      if (requestPending && busyMessage) setMessage(busyMessage);
      else if (section.disabled && disabledMessage) setMessage(disabledMessage);
      return;
    }
    if (canAttempt && blockedReason) setMessage(blockedReason);
    if (!canSubmit || !onAction) return;
    submitting.current = true;
    const submittedDraft = draft;
    setPending(true);
    setMessage(undefined);
    try {
      const result = await onAction({ sectionId: section.id, control: "prompt", text: submittedDraft,
        ...(includeSelected && chosen !== undefined ? { selected: chosen } : {}) });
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
  const changeDraft = (value: string) => { onDraftChange?.(); setDraft(value); setMessage(undefined); };
  const select = section.select;
  // A live select can drop the option chosen earlier; never show or send a value it does not offer.
  const chosen = select?.options.some(option => option.value === selected) ? selected : select?.value;
  const changeSelect = (value: string) => {
    if (!onAction || !select) return;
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
  };
  return {
    draft, changeDraft, submit, keyDown, busy, overLimit, canAttempt, canSubmit,
    selectValue: includeSelected ? chosen : select?.value, changeSelect,
    /** The visible inline message: the length limit first, then a refusal. */
    alert: lengthMessage ?? refusal,
    showCounter: draft.length > section.maxLength * 0.9,
    sendDisabled: !canAttempt || (busy && !busyMessage && !disabledMessage)
  };
}

export function PluginPromptSection({ section, ...options }: PromptComposerOptions & { section: PromptSection }) {
  const composer = usePromptComposer(section, options);
  const { onAction } = options;
  const select = section.select;
  return <section className="plugin-report-section plugin-report-composer">
    {section.title ? <h4>{section.title}</h4> : null}
    {section.label ? <label className="plugin-report-composer-label" htmlFor={`plugin-prompt-${section.id}`}>{section.label}</label> : null}
    <textarea
      id={`plugin-prompt-${section.id}`}
      value={composer.draft}
      placeholder={section.placeholder}
      rows={section.rows}
      aria-invalid={composer.overLimit || undefined}
      aria-describedby={composer.overLimit ? `plugin-prompt-${section.id}-error` : undefined}
      onChange={(event) => composer.changeDraft(event.target.value)}
      onKeyDown={composer.keyDown}
    />
    {composer.showCounter ? <p className="plugin-report-composer-counter">
      {composer.draft.length.toLocaleString("en-US")} / {section.maxLength.toLocaleString("en-US")}
    </p> : null}
    <div className="plugin-report-composer-controls">
      {select ? <label className="plugin-report-composer-select">
        <span>{select.label}</span>
        <select className="native-dialog-panel-select"
          value={composer.selectValue}
          disabled={composer.busy || !onAction}
          onChange={(event) => composer.changeSelect(event.target.value)}
        >
          {select.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label> : null}
      <button type="button" className="plugin-report-action plugin-report-action-primary"
        disabled={composer.sendDisabled} aria-disabled={!composer.canSubmit || undefined} onClick={() => void composer.submit()}>
        {section.submitLabel}
      </button>
    </div>
    {section.hint ? <p className="plugin-report-composer-hint">{section.hint}</p> : null}
    {composer.alert ? <p id={`plugin-prompt-${section.id}-error`} className="plugin-report-composer-error" role="alert">{composer.alert}</p> : null}
  </section>;
}

export function ActionsSection({ section, onAction }: {
  /** `layout: "list"` (overlay content) draws full-width, left-aligned buttons. */
  section: Extract<PluginPanelSection, { kind: "actions" }> & { layout?: "row" | "list" };
  onAction?: PluginPanelActionHandler;
}) {
  return <section className={`plugin-report-section plugin-report-actions${section.layout === "list" ? " plugin-report-actions-list" : ""}`}>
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

function ChemicalNameSection({ section, copyText }: {
  section: Extract<PluginPanelSection, { kind: "chemicalName" }>;
  copyText: (text: string) => Promise<boolean>;
}) {
  const [error, setError] = useState<string>();
  const copy = async () => {
    try {
      const written = await copyText(section.name);
      setError(written ? undefined : "The name could not be copied to the clipboard.");
    } catch { setError("The name could not be copied to the clipboard."); }
  };
  return <section className="plugin-report-section plugin-report-chemical-name">
    <h4>{section.label}</h4>
    <pre style={{ userSelect: "text", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{section.name}</pre>
    <button type="button" onClick={() => void copy()}>Copy</button>
    <p>{section.kindLabel}</p>
    {section.warnings.map((warning, index) => <p key={index}>{warning.message}</p>)}
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}
