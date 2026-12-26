import type { PluginPanelReport, PluginPanelSection } from "@chemdraft/plugin-api";

import { LinkedFigureView } from "./LinkedFigureView";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { writeClipboardText } from "../clipboard";
import type { CanvasOverlayPrompt } from "./pluginCanvasOverlayControls";
import type { PluginPanelActionHandler } from "./pluginPanelActionTypes";
import { PluginInlineMarkdown } from "./PluginInlineMarkdown";
import { ScrollBox } from "./ScrollBox";
import { NMR_PREDICTOR_PLUGIN_ID } from "./pluginReportWording";
import { controlBox, useNmrReportBoxes } from "./NmrFigureReport";
import type { NucleusSwitchProps } from "./nmr/useNucleusChoice";
import type { HydrogenCounts } from "./nmrDocumentHydrogens";
import { usesNmrLook } from "./nmrLook";
import { planNmrReport } from "./nmrReportPlan";
import type { SpectrumComparisonMode } from "./spectrumExport";
import type { DocumentBondStyle } from "./types";

export { bulletCount, findOmittedStructureNote } from "./nmrReportPlan";

export type { PluginPanelActionHandler, PluginPanelActionRequest, PluginPanelActionResult } from "./pluginPanelActionTypes";

/**
 * Renders a validated {@link PluginPanelReport} with core desktop UI. Plugins never ship components;
 * they describe results as data, and this is the single renderer for all of them. SVG sections are
 * drawn through an `<img>` data URL so any embedded script is inert (an `<img>` never executes
 * script), matching the security contract documented on the panel-report schema.
 *
 * `pluginId` names the plugin the report came from. It decides whether the report is drawn in the NMR
 * Prediction window's look (`usesNmrLook`, `useNmrReportBoxes`), with the plugin's outdated wording
 * corrected (see `pluginReportWording.ts`): only the NMR prediction plugin's own figure reports are. Every
 * other report, a figure report of another plugin included, is drawn section by section, as it always was.
 */
export function PluginReportRenderer({ report, copyText = writeClipboardText, onAction, pluginId, closeAllKey, nucleusSwitch, figureHydrogens, figureBondStyles }: {
  report: PluginPanelReport;
  copyText?: (text: string) => Promise<boolean>;
  onAction?: PluginPanelActionHandler;
  pluginId?: string;
  /** A change of this value closes every opened section, as when a window is closed and opened again. */
  closeAllKey?: unknown;
  /** The nucleus menu, which the NMR look puts in the top row of its figure (a report of one spectrum). */
  nucleusSwitch?: NucleusSwitchProps;
  /** The hydrogens on the atoms of its figure whose letters are drawn, where the document's own molecule says them (the NMR look). */
  figureHydrogens?: HydrogenCounts;
  /** Display stereo proven against the molecule this report was predicted from. */
  figureBondStyles?: readonly DocumentBondStyle[];
}) {
  // Which closed sections of the NMR look the reader opened, keyed by heading. It lives here, not in a section,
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
  const nmrLook = usesNmrLook(pluginId, report);
  // The shift-comparison choice the reader made on the one spectrum of a report of the NMR predictor. A new
  // spectrum of the same panel (another nucleus) starts from it, where the new report has a comparison at all;
  // the figure itself falls back to its default where it has none.
  const [comparisonChoice, setComparisonChoice] = useState<SpectrumComparisonMode>("primary");
  const rememberComparison = useCallback((mode: SpectrumComparisonMode) => setComparisonChoice(mode), []);
  const soleFigure = report.sections.filter((section) => section.kind === "linkedFigure").length === 1;
  // Planned once per report, so opening or closing a section does not plan (and search captions) again.
  const nmrPlan = useMemo(() => (nmrLook ? planNmrReport(report.sections, pluginId) : undefined), [nmrLook, report.sections, pluginId]);
  const nmrBoxes = useNmrReportBoxes({
    plan: nmrPlan, openKeys: openHeadings, onToggle: toggleHeading, nucleusSwitch, hydrogens: figureHydrogens,
    bondStyles: figureBondStyles, comparisonChoice: soleFigure ? comparisonChoice : undefined, onComparisonChange: rememberComparison,
    renderSection: (section, hideTitle) => <PluginReportSectionView section={section} copyText={copyText} onAction={onAction} hideTitle={hideTitle} />
  });
  if (nmrBoxes) return <div className="plugin-report nmr-window">{nmrBoxes}</div>;
  // The same parent element as the NMR look's, and the same element type and key for a prompt or actions section in
  // both, so such a section keeps its typed text, focus and pending state when a plugin's report goes from one layout
  // to the other.
  return (
    <div className="plugin-report">
      {report.sections.map((section, index) => {
        const key = controlKey(section) ?? `idx:${index}`;
        const view = <PluginReportSectionView key={key} section={section} copyText={copyText} onAction={onAction} />;
        // The NMR look puts such a section in a box; the same element stands around it here, without a look of its own.
        return pluginId === NMR_PREDICTOR_PLUGIN_ID && controlKey(section) !== undefined
          ? controlBox(section, key, "nmr-control-plain", <PluginReportSectionView section={section} copyText={copyText} onAction={onAction} />)
          : view;
      })}
    </div>
  );
}

/** The React key of a prompt or actions section, which is its id, or undefined for any other section. */
function controlKey(section: PluginPanelSection): string | undefined {
  return section.kind === "prompt" || section.kind === "actions" ? `ctl:${section.id}` : undefined;
}

export function PluginReportSectionView({ section, copyText = writeClipboardText, onAction, hideTitle = false }: {
  section: PluginPanelSection;
  copyText?: (text: string) => Promise<boolean>;
  onAction?: PluginPanelActionHandler;
  /** The NMR window draws the heading itself (`NmrFigureReport`): the fold's, or the block's inside the fold. */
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
          <ScrollBox className="plugin-report-table-scroll" label={section.title || "Table"}>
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
          </ScrollBox>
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
          {/* Another plugin's picture has its note as it always was; the NMR predictor's figures are drawn elsewhere. */}
          <LinkedFigureView spectrum={section.spectrum} structure={section.structure} oneLineNote />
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
  /**
   * Defined while the app has emptied the conversation, undefined while it has entries. Each change to a
   * defined value (from undefined, or to another value) makes an empty box the user edited clean again;
   * the same defined value on the next render does nothing, so a caller may pass one constant while empty.
   */
  conversationEmptiedKey?: unknown;
  /** The draft the box starts with (a chat window's copy after its page reloaded). */
  initialDraft?: string;
  /** Every change of the draft, for a copy that outlives the page. */
  onDraftValue?: (draft: string) => void;
};

/** The overlay's second list: a pick is shown while its own command runs, and otherwise the plugin's value. */
function useSecondSelect(section: PromptSection, onAction: PluginPanelActionHandler | undefined,
  setMessage: (message: string | undefined) => void) {
  // Only an overlay's prompt can have one; its value never travels with Send.
  const select = (section as CanvasOverlayPrompt).secondSelect;
  const [pick, setPick] = useState<{ id: string; value: string }>();
  const latestPick = useRef<typeof pick>(undefined);
  // Never on a list with another id, or on one that does not offer it.
  const picked = pick && pick.id === select?.id && select.options.some(option => option.value === pick.value)
    ? pick.value : undefined;
  const change = (value: string) => {
    if (!onAction || !select) return;
    const mine = { id: select.id, value };
    latestPick.current = mine;
    setPick(mine);
    setMessage(undefined);
    // A "button" request is answered when its command ends; a "select" one as soon as it is accepted.
    void onAction({ sectionId: section.id, control: "button", controlId: select.id, selected: value })
      .then(result => result.ok ? undefined : result.message, () => "The action could not be completed.")
      .then(failure => {
        // An earlier pick that ends later leaves the newer one in place.
        if (latestPick.current !== mine) return;
        setPick(undefined);
        if (failure !== undefined) setMessage(failure);
      });
  };
  return { value: picked ?? select?.value, change };
}

/** Draft, submission and select state shared by the panel prompt and the overlay composer. */
export function usePromptComposer(section: PromptSection, { onAction, includeSelected = false, busyMessage, disabledMessage,
  messageResetKey, requestPending = false, draftRestore, onConsumeDraftRestore, onDraftChange, onDraftRestored, blockedReason,
  conversationEmptiedKey, initialDraft = "", onDraftValue }: PromptComposerOptions) {
  const [draft, setDraft] = useState(initialDraft);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const draftValueRef = useRef(onDraftValue);
  draftValueRef.current = onDraftValue;
  useEffect(() => draftValueRef.current?.(draft), [draft]);
  // Whether the user typed, pasted, cut, dropped or deleted anything since the app last emptied the box
  // (Send, a cleared conversation) or created it. Empty, unedited and idle is `clean`: Undo and Redo there
  // belong to the drawing (`isCleanPromptComposer`); an edited box keeps its own text undo, even when empty.
  const [edited, setEdited] = useState(initialDraft.length > 0);
  const userEdits = useRef(0);
  useEffect(() => { if (conversationEmptiedKey !== undefined && draft.length === 0) setEdited(false); }, [conversationEmptiedKey]);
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
  const second = useSecondSelect(section, onAction, setMessage);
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
    const editsAtSubmit = userEdits.current;
    setPending(true);
    setMessage(undefined);
    try {
      const result = await onAction({ sectionId: section.id, control: "prompt", text: submittedDraft,
        ...(includeSelected && chosen !== undefined ? { selected: chosen } : {}) });
      if (result.ok) {
        setDraft(currentDraft => currentDraft === submittedDraft ? "" : currentDraft);
        // The app emptied the box; one the user edited meanwhile is not the app's to call clean.
        if (userEdits.current === editsAtSubmit) setEdited(false);
      } else {
        setMessage(result.message);
        // A chat window gave up waiting, but the document accepted it after all: an untouched draft was sent, so it
        // goes, and the error with it (otherwise the user sends it twice).
        void result.late?.then(answer => {
          if (!answer.ok || userEdits.current !== editsAtSubmit || draftRef.current !== submittedDraft) return;
          setDraft("");
          setEdited(false);
          setMessage(current => current === result.message ? undefined : current);
        }, () => undefined);
      }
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
  const changeDraft = (value: string) => {
    userEdits.current += 1;
    onDraftChange?.(); setDraft(value); setEdited(true); setMessage(undefined);
  };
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
    /**
     * Empty and unedited since the app emptied or created it, and no request running; drawn as
     * `data-prompt-clean`. Send empties the box when it is acknowledged, while the request still runs:
     * Undo there must not step back past the request's start (its later writes would then fail).
     */
    clean: draft.length === 0 && !edited && !pending && !requestPending,
    selectValue: includeSelected ? chosen : select?.value, changeSelect,
    secondSelectValue: second.value, changeSecondSelect: second.change,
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
      data-prompt-clean={composer.clean ? "true" : "false"}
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
