/** Everything inside the assistant's open box: the header, the conversation, its sections and cards, the status
 * line and the composer with its files. It knows nothing of the page around it. The frame that holds it (the box in
 * the page, `PluginCanvasOverlay`) passes values and callbacks, the header's drag handlers, and the files through
 * their port. */

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type HTMLAttributes, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { PluginCanvasOverlayHeaderSectionId, type PluginCanvasOverlayContribution, type PluginCanvasOverlayHeaderAction,
  type PluginOverlayCardSection, type PluginOverlayTranscriptEntry, type PluginPanelSection } from "@chemdraft/plugin-api";

import { ActionsSection, PluginReportRenderer, PluginReportSectionView, usePromptComposer } from "./PluginReportRenderer";
import type { PluginPanelActionHandler } from "./pluginPanelActionTypes";
import { isScrolledToBottom } from "./pluginPanelAutoscroll";
import { PluginInlineMarkdown } from "./PluginInlineMarkdown";
import type { OverlayAttachmentsPort } from "../assistantFiles/overlayAttachmentsPort";
import { AttachmentDropLayer, AttachmentNotesView, attachmentNotes, TranscriptFiles, useOverlayAttachments,
  type AttachmentNotes } from "./PluginCanvasOverlayAttachments";
import { canvasOverlayPrompt, OVERLAY_BUSY_MESSAGE, OVERLAY_PROMPT_DISABLED_MESSAGE, type CanvasOverlayContentSection, type CanvasOverlayDraftRestore, type CanvasOverlayPrompt } from "./pluginCanvasOverlayControls";

const COMPOSER_MAX_HEIGHT = 190;
/** The composer never grows past the point where the conversation would be shorter than this. */
const CONVERSATION_MIN_HEIGHT = 64;
/** The space between a conversation and the sections below it. */
const SECTION_GAP = 14;

export type CanvasOverlayStatusSource = {
  getCanvasOverlayStatuses: () => ReadonlyMap<string, string>;
  subscribeCanvasOverlayStatus: (listener: () => void) => () => void;
};

const subscribeNever = () => () => undefined;
const emptyTranscript: readonly PluginOverlayTranscriptEntry[] = Object.freeze([]);
const emptyContent: readonly CanvasOverlayContentSection[] = Object.freeze([]);
export type CanvasOverlayContentSource = {
  getCanvasOverlayContents: () => ReadonlyMap<string, readonly CanvasOverlayContentSection[]>;
  getCanvasOverlayDraftRestore?: (overlayId: string) => CanvasOverlayDraftRestore | undefined;
  clearCanvasOverlayDraftRestore?: (overlayId: string, expected?: CanvasOverlayDraftRestore) => boolean;
  subscribeCanvasOverlayContent: (listener: () => void) => () => void;
};
export type CanvasOverlayTranscriptSource = {
  getCanvasOverlayTranscripts: () => ReadonlyMap<string, readonly PluginOverlayTranscriptEntry[]>;
  subscribeCanvasOverlayTranscript: (listener: () => void) => () => void;
};
/** Places the attachment controls use: a row above the text box and the start of the row below it. */
export type CanvasOverlayComposerSlots = { above?: ReactNode; start?: ReactNode };
/** What the frame puts on the header: its drag area and double click. */
export type OverlayChatHeaderProps = Pick<HTMLAttributes<HTMLDivElement>, "title" | "onPointerDown" | "onPointerMove" | "onPointerUp"
  | "onPointerCancel" | "onLostPointerCapture" | "onDoubleClick">;
/** The chat has no element of its own around it, so each of its top-level parts carries these. */
type ChatRootHandlers = Required<Pick<HTMLAttributes<HTMLElement>, "onKeyDown" | "onClickCapture">>;

const ROLE_LABELS: Record<PluginOverlayTranscriptEntry["role"], string> = {
  user: "You", assistant: "Assistant", tool: "Step", notice: "Note", error: "Problem"
};

function CheckIcon() {
  return <svg className="plugin-canvas-overlay-step-icon" aria-hidden="true" width="14" height="14" viewBox="0 0 16 16"
    fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8.5l3.2 3.2L13 4.8" /></svg>;
}

function HeaderActionIcon({ icon }: { icon: PluginCanvasOverlayHeaderAction["icon"] }) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {icon === "new"
      ? <path d="M12 20h8M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
      : <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>}
  </svg>;
}

function OverlayTranscript({ entries }: { entries: readonly PluginOverlayTranscriptEntry[] }) {
  if (entries.length === 0) return null;
  return <div className="plugin-canvas-overlay-transcript" role="log" aria-label="Conversation">
    {entries.map((entry, index) => <div key={index} data-role={entry.role} className="plugin-canvas-overlay-entry">
      {entry.role === "tool" ? <CheckIcon /> : null}
      <strong className="visually-hidden">{ROLE_LABELS[entry.role]}: </strong>
      <span><PluginInlineMarkdown text={entry.text} /></span>
      {entry.files?.length ? <TranscriptFiles files={entry.files} /> : null}
    </div>)}
  </div>;
}

function OverlayStatus({ overlayId, status, statusSource, finishingInput, running }: {
  overlayId: string;
  status: string | undefined;
  statusSource: CanvasOverlayStatusSource | undefined;
  finishingInput: boolean;
  running: boolean;
}) {
  const liveStatus = useSyncExternalStore(
    statusSource?.subscribeCanvasOverlayStatus ?? subscribeNever,
    () => statusSource?.getCanvasOverlayStatuses().get(overlayId) ?? status ?? "",
    () => status ?? ""
  );
  const text = finishingInput ? "Finishing input…" : liveStatus || (running ? "Working…" : "");
  // One persistent live region: its text is announced once, whether or not the spinner shows.
  return <p className="plugin-canvas-overlay-status" role="status" data-running={running || undefined}>
    {running ? <span className="plugin-canvas-overlay-spinner" aria-hidden="true" /> : null}
    {text ? <span>{text}</span> : null}
  </p>;
}

function OverlayCard({ section, onAction }: { section: PluginOverlayCardSection; onAction: PluginPanelActionHandler }) {
  const id = useId();
  const toggle = section.toggle;
  // Show the user's change until the plugin's command settles and its content answers.
  const [pendingChecked, setPendingChecked] = useState<boolean>();
  useEffect(() => setPendingChecked(undefined), [toggle?.checked]);
  const text = <span className="plugin-canvas-overlay-card-text">
    <span className="plugin-canvas-overlay-card-title" id={`${id}-title`}>{section.title}</span>
    {section.body ? <span className="plugin-canvas-overlay-card-body" id={`${id}-body`}><PluginInlineMarkdown text={section.body} /></span> : null}
    {section.status ? <span className="plugin-canvas-overlay-card-status" id={`${id}-status`} data-tone={section.status.tone}>
      {section.status.text}</span> : null}
  </span>;
  const described = [section.body ? `${id}-body` : "", section.status ? `${id}-status` : ""].filter(Boolean).join(" ");
  return <section className="plugin-canvas-overlay-card" data-tone={section.tone ?? "default"}
    role={section.tone === "error" ? "alert" : undefined}>
    {toggle ? <label className="plugin-canvas-overlay-card-toggle">
      <input type="checkbox" checked={pendingChecked ?? toggle.checked} disabled={toggle.disabled}
        aria-labelledby={`${id}-title`} aria-describedby={described || undefined}
        onChange={event => {
          setPendingChecked(event.target.checked);
          void onAction({ sectionId: section.id, control: "button", controlId: toggle.id })
            .catch(() => undefined).finally(() => setPendingChecked(undefined));
        }} />
      {text}
    </label> : text}
    {section.buttons?.length ? <div className="plugin-canvas-overlay-card-buttons">
      {section.buttons.map(button => <button key={button.id} type="button"
        className={`plugin-report-action plugin-report-action-${button.tone}`} disabled={button.disabled}
        onClick={() => void onAction({ sectionId: section.id, control: "button", controlId: button.id }).catch(() => undefined)}>
        {button.label}
      </button>)}
    </div> : null}
  </section>;
}

/** What makes a section the same one after an update. */
function sectionIdentity(section: CanvasOverlayContentSection, index: number): string {
  if ("id" in section && section.id) return `${section.kind}:id:${section.id}`;
  return "title" in section && section.title ? `${section.kind}:title:${section.title}` : `${section.kind}:${index}`;
}

function OverlayContentSection({ section, onAction }: { section: Exclude<CanvasOverlayContentSection, { kind: "prompt" }>; onAction: PluginPanelActionHandler }) {
  if (section.kind === "card") return <OverlayCard section={section} onAction={onAction} />;
  if (section.kind === "actions") return <ActionsSection section={section} onAction={onAction} />;
  return <PluginReportSectionView section={section as PluginPanelSection} onAction={onAction} />;
}

function OverlayComposer({ section, onAction, requestPending, onStop, documentState, draftRestore, onConsumeDraftRestore,
  onDraftChange, onDraftRestored, slots, notes, attachments, blockedReason, hint, panelLink, conversationRef, startRef, fitKey, conversationEmptiedKey,
  rootRef, rootHandlers, initialDraft, onDraftValue }: {
  section: CanvasOverlayPrompt;
  onAction: PluginPanelActionHandler;
  requestPending: boolean;
  onStop?: () => void;
  documentState: unknown;
  draftRestore?: CanvasOverlayDraftRestore;
  onConsumeDraftRestore: (restore: CanvasOverlayDraftRestore) => boolean;
  onDraftChange: () => void;
  onDraftRestored?: (applied: boolean) => void;
  slots?: CanvasOverlayComposerSlots;
  /** What the composer says about the draft's files. Undefined when it takes none. */
  notes?: AttachmentNotes;
  attachments?: OverlayAttachmentsPort;
  /** Why Send waits for the draft's files. */
  blockedReason?: string;
  hint?: string;
  panelLink: ReactNode;
  conversationRef: RefObject<HTMLElement | null>;
  /** Set while the conversation is held at the start of a section, even one that is close to its end. */
  startRef: RefObject<Element | null>;
  /** Changes when something outside the composer changes the room it has. */
  fitKey: unknown;
  /** Defined while the conversation is empty, undefined while it has entries (see `PromptComposerOptions`). */
  conversationEmptiedKey?: unknown;
  /** Holds the text box and the chips. */
  rootRef: RefObject<HTMLDivElement | null>;
  rootHandlers: ChatRootHandlers;
  initialDraft?: string;
  onDraftValue?: (draft: string) => void;
}) {
  const composer = usePromptComposer(section, { onAction, includeSelected: true, busyMessage: OVERLAY_BUSY_MESSAGE,
    disabledMessage: OVERLAY_PROMPT_DISABLED_MESSAGE, messageResetKey: documentState, requestPending,
    draftRestore, onConsumeDraftRestore, onDraftChange, onDraftRestored, blockedReason, conversationEmptiedKey, initialDraft, onDraftValue });
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const stopShown = !!onStop;
  const rowRef = useRef<HTMLDivElement>(null);
  // What the lists show decides where the row wraps; the section's objects are new on every update.
  const listLabels = [section.select, section.secondSelect]
    .map(list => list ? [list.label, ...list.options.map(option => option.label)].join("\u001f") : "").join("\u001e");
  // Grow with the draft to 190 px, then scroll inside; never push the composer out of the window.
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const conversation = conversationRef.current;
    const scrollTop = conversation?.scrollTop ?? 0;
    const following = !!conversation && !startRef.current && scrollTop > 0 && isScrolledToBottom(conversation);
    // With files, the box may not shrink below the text box, the row and the chips' least height. The row wraps
    // onto more lines when the lists do not fit beside each other, and CSS cannot take a column's least height
    // from its content without also taking all of the chips, so the row's real height is handed to the box.
    // Its own height never depends on the box's, so this measures once and does not feed back.
    const row = rowRef.current;
    const rowHeight = row?.offsetHeight ?? 0;
    if (rowHeight > 0) row!.parentElement!.style.setProperty("--plugin-canvas-overlay-row-height", `${rowHeight}px`);
    else row?.parentElement?.style.removeProperty("--plugin-canvas-overlay-row-height");
    textarea.style.height = "auto";
    // The conversation's height already leaves room for the row below the text box, which wraps onto a
    // second line when the lists do not fit beside each other; the lists, Stop and Send are dependencies.
    let limit = COMPOSER_MAX_HEIGHT;
    // A refusal can leave the conversation no height at all; only an unmeasurable text box is not laid out.
    if (conversation && textarea.offsetHeight > 0) {
      limit = Math.min(limit, textarea.offsetHeight + Math.max(0, conversation.offsetHeight - CONVERSATION_MIN_HEIGHT));
    }
    const height = Math.min(limit, textarea.scrollHeight);
    textarea.style.height = height > 0 ? `${height}px` : "";
    // Measuring briefly enlarges the conversation, which can clamp its scroll offset; put it back.
    if (conversation) {
      const next = following ? conversation.scrollHeight : scrollTop;
      if (conversation.scrollTop !== next) conversation.scrollTop = next;
    }
  }, [composer.draft, composer.alert, composer.showCounter, hint, slots, notes, fitKey, conversationRef, startRef,
    listLabels, section.submitLabel, stopShown]);
  const { select, secondSelect } = section;
  const errorId = `plugin-prompt-${section.id}-error`;
  const blockedId = `plugin-prompt-${section.id}-blocked`;
  // A sentence already standing in the notes is not said twice.
  const alert = composer.alert !== undefined && notes?.messages.includes(composer.alert) ? undefined : composer.alert;
  return <div ref={rootRef} className="plugin-canvas-overlay-composer" data-files={notes ? true : undefined} {...rootHandlers}>
    <div className="plugin-canvas-overlay-composer-box" data-chips={notes && slots?.above ? true : undefined}>
      {slots?.above ? <div className="plugin-canvas-overlay-composer-above">{slots.above}</div> : null}
      <textarea ref={textareaRef}
        id={`plugin-prompt-${section.id}`}
        aria-label={section.label || "Request"}
        value={composer.draft}
        data-prompt-clean={composer.clean ? "true" : "false"}
        placeholder={section.placeholder}
        rows={2}
        aria-invalid={composer.overLimit || undefined}
        aria-describedby={alert ? errorId : undefined}
        onChange={event => composer.changeDraft(event.target.value)}
        onKeyDown={composer.keyDown}
        onPaste={attachments ? event => attachments.paste(event, event.currentTarget) : undefined} />
      <div ref={rowRef} className="plugin-canvas-overlay-composer-row">
        <div className="plugin-canvas-overlay-composer-start">
          {slots?.start}
          {select ? <select className="plugin-canvas-overlay-select" aria-label={select.label} title={select.label}
            value={composer.selectValue} disabled={composer.busy}
            onChange={event => composer.changeSelect(event.target.value)}>
            {select.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select> : null}
          {secondSelect ? <select className="plugin-canvas-overlay-select" aria-label={secondSelect.label} title={secondSelect.label}
            value={composer.secondSelectValue} disabled={composer.busy}
            onChange={event => composer.changeSecondSelect(event.target.value)}>
            {secondSelect.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select> : null}
        </div>
        {/* Distinct keys: Stop and Send are different controls, never one element relabelled. */}
        {onStop ? <button key="stop" type="button" className="plugin-report-action plugin-report-action-danger plugin-canvas-overlay-stop"
          onClick={() => {
            onStop();
            textareaRef.current?.focus({ preventScroll: true });
          }}>Stop</button>
          : <button key="send" type="button" className="plugin-report-action plugin-report-action-primary plugin-canvas-overlay-send"
            disabled={composer.sendDisabled} aria-disabled={!composer.canSubmit || undefined}
            title={blockedReason} aria-describedby={blockedReason ? blockedId : undefined} onClick={() => void composer.submit()}>
            {section.submitLabel}
          </button>}
      </div>
    </div>
    {blockedReason ? <span id={blockedId} hidden>{blockedReason}</span> : null}
    {notes ? <AttachmentNotesView notes={notes} /> : null}
    {composer.showCounter ? <p className="plugin-canvas-overlay-counter">
      {composer.draft.length.toLocaleString("en-US")} / {section.maxLength.toLocaleString("en-US")}
    </p> : null}
    {alert ? <p id={errorId} className="plugin-canvas-overlay-composer-error" role="alert">{alert}</p> : null}
    {hint || panelLink ? <p className="plugin-canvas-overlay-hint">{hint ? <span>{hint}</span> : null}{panelLink}</p> : null}
  </div>;
}

/** The open box's contents. Every prop is a value or a callback, the header's drag handlers included, and the files
 * come through their port; the frame keeps the box's place, size, docking and the composition guard. */
export function PluginOverlayChat({ overlay, expanded, hidden = false, layoutKey = "", finishingInput = false, status, statusSource,
  transcriptSource, contentSource, onAction, initializationError, onOpenPanel, panelTitle, onCollapse, onStop, stopCommandId,
  documentKey, attachments, header, initialDraft, onDraftValue, onDraftRestored }: {
  overlay: PluginCanvasOverlayContribution;
  /** The box is open. */
  expanded: boolean;
  /** The frame hides the open box for now; it stays open. */
  hidden?: boolean;
  /** Changes when the frame changes the room the chat has. */
  layoutKey?: string;
  /** Typing with an input method is held until it finishes. */
  finishingInput?: boolean;
  status?: string;
  /** Status updates subscribe inside the chat, never through MainWindow's toolset synchronizer. */
  statusSource?: CanvasOverlayStatusSource;
  /** Transcript updates likewise bypass contribution/toolset synchronization. */
  transcriptSource?: CanvasOverlayTranscriptSource;
  contentSource?: CanvasOverlayContentSource;
  onAction: PluginPanelActionHandler;
  /** Why the icon's expansion could not open the plugin. */
  initializationError?: string;
  onOpenPanel?: () => void;
  /** The contributed panel's live title, supplied by the document window. */
  panelTitle?: string;
  /** The minus button or Escape. */
  onCollapse: () => void;
  /** Present while the host has a request that can be stopped. */
  onStop?: () => void;
  stopCommandId?: string;
  /** Changes on a document edit or switch, which invalidates an earlier busy refusal without discarding the draft. */
  documentKey?: number;
  /** The files of this overlay's requests, when its plugin declares that it takes them. */
  attachments?: OverlayAttachmentsPort;
  /** The frame's drag area and double click on the header. */
  header?: OverlayChatHeaderProps;
  /** The draft the composer starts with, and every change of it (a chat window keeps a copy over a reload). */
  initialDraft?: string;
  onDraftValue?: (draft: string) => void;
  /** After the composer took a restore: whether its text went into the box. */
  onDraftRestored?: (applied: boolean) => void;
}) {
  const requestPending = onStop !== undefined;
  const [ownSubmit, setOwnSubmit] = useState(0);
  const content = useSyncExternalStore(contentSource?.subscribeCanvasOverlayContent ?? subscribeNever,
    () => contentSource?.getCanvasOverlayContents().get(overlay.id) ?? emptyContent, () => emptyContent);
  const draftRestore = useSyncExternalStore(contentSource?.subscribeCanvasOverlayContent ?? subscribeNever,
    () => contentSource?.getCanvasOverlayDraftRestore?.(overlay.id), () => undefined);
  const entries = useSyncExternalStore(transcriptSource?.subscribeCanvasOverlayTranscript ?? subscribeNever,
    () => transcriptSource?.getCanvasOverlayTranscripts().get(overlay.id) ?? emptyTranscript,
    () => emptyTranscript);
  // The host button replaces the request Stop while it is visible. Provider controls
  // use the same command with a payload and still need their own buttons.
  const visibleContent = requestPending && stopCommandId
    ? content.map(section => section.kind === "actions"
      ? { ...section, buttons: section.buttons.filter(button => button.commandId !== stopCommandId || button.payload !== undefined) }
      : section).filter(section => section.kind !== "actions" || section.buttons.length > 0)
    : content;
  // Without header actions (an older plugin), the first row of actions stays pinned above the composer.
  const firstActions = overlay.headerActions?.length ? undefined
    : visibleContent.find((section): section is Extract<CanvasOverlayContentSection, { kind: "actions" }> =>
      section.kind === "actions" && section.layout !== "list");
  const scrollingContent = visibleContent.filter((section): section is Exclude<CanvasOverlayContentSection, { kind: "prompt" }> =>
    section !== firstActions && section.kind !== "prompt");
  // Starting suggestions sit just above the composer; a conversation or setup starts at the top.
  const firstScrolling = scrollingContent[0];
  const suggesting = entries.length === 0 && firstScrolling?.kind === "actions" && firstScrolling.layout === "list";
  const prompt = canvasOverlayPrompt(overlay, content);
  const conversationRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const { snapshot: files, slots: fileSlots } = useOverlayAttachments(attachments, composerRef, expanded);
  const { refusals, notice, notAdded, notAddedCount } = files;
  const fileNotes = useMemo(() => attachments && attachmentNotes({ refusals, notice, notAdded, notAddedCount }),
    [attachments, refusals, notice, notAdded, notAddedCount]);
  const clickedActionRef = useRef<Element | null>(null);
  const activatedActionRef = useRef<{ button: Element | null } | null>(null);
  // Document listeners outlive the render that added them.
  const shownRef = useRef(false);
  shownRef.current = expanded && !hidden;
  useEffect(() => {
    const trackPointer = (event: globalThis.PointerEvent) => {
      // A later click (including on a nonfocusable canvas) is user intent. Native/programmatic
      // focus handbacks are not. A new action will arm its own token after this pointerdown.
      if (event.target !== activatedActionRef.current?.button) activatedActionRef.current = null;
    };
    const trackKeyboard = (event: globalThis.KeyboardEvent) => {
      if (!event.isComposing && ["Tab", "F6", "Escape"].includes(event.key)) activatedActionRef.current = null;
    };
    const trackFocus = () => {
      // Removal can trigger a later host/native canvas focus handback as well as body's fallback.
      // Only an activated, removed control owns this recovery; a merely tabbed-to control does not.
      restoreActionFocus(true);
    };
    document.addEventListener("focusin", trackFocus, true);
    document.addEventListener("pointerdown", trackPointer, true);
    document.addEventListener("keydown", trackKeyboard, { capture: true, passive: true });
    return () => {
      document.removeEventListener("focusin", trackFocus, true);
      document.removeEventListener("pointerdown", trackPointer, true);
      document.removeEventListener("keydown", trackKeyboard, true);
      activatedActionRef.current = null;
    };
  }, []);
  const restoreActionFocus = (replacementOnly = false) => {
    const action = activatedActionRef.current;
    if (action && shownRef.current
      && (!replacementOnly || (action.button && !action.button.isConnected))) {
      const textarea = composerRef.current?.querySelector("textarea");
      if (textarea !== document.activeElement) textarea?.focus({ preventScroll: true });
    }
  };
  // Content updates restore only a removed, activated button; mounted controls retain focus.
  useLayoutEffect(() => restoreActionFocus(true), [content, expanded, hidden]);

  // Follow new output only while the reader is at the bottom; their own Send resumes following.
  // Content without a conversation (setup, suggestions) is read from its top instead.
  const atBottomRef = useRef(true);
  const hasEntries = entries.length > 0;
  const following = hasEntries || requestPending;
  const followingRef = useRef(following);
  followingRef.current = following;
  useLayoutEffect(() => { atBottomRef.current = true; }, [ownSubmit, following]);
  // New sections below a conversation are read from their start: this one stays in view until the reader scrolls.
  const sectionsRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<Element | null>(null);
  const placedTopRef = useRef(0);
  const shownContentRef = useRef(emptyContent);
  const followConversation = () => {
    const scroller = conversationRef.current;
    if (!scroller || !followingRef.current || !atBottomRef.current) return;
    let top = scroller.scrollHeight;
    if (startRef.current) {
      const start = startRef.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      // The browser stops at the end when the sections fit, so the conversation above them shows too.
      top = Math.min(top, Math.max(0, start - SECTION_GAP));
    }
    scroller.scrollTop = top;
    placedTopRef.current = scroller.scrollTop;
  };
  useLayoutEffect(() => {
    startRef.current = null;
    if (!following && conversationRef.current) conversationRef.current.scrollTop = 0;
  }, [following]);
  useLayoutEffect(() => {
    const previous = new Map(shownContentRef.current.map((section, index) => [sectionIdentity(section, index), section]));
    shownContentRef.current = content;
    if (startRef.current && !startRef.current.isConnected) startRef.current = null;
    if (!followingRef.current || !atBottomRef.current) return;
    const firstNew = scrollingContent.findIndex(section => !previous.has(sectionIdentity(section, content.indexOf(section))));
    if (firstNew >= 0) {
      startRef.current = sectionsRef.current?.children[firstNew] ?? null;
      return;
    }
    // An answer written into a section grows like one in the transcript: follow its end.
    const last = scrollingContent.at(-1);
    const before = last && previous.get(sectionIdentity(last, content.indexOf(last)));
    if (last?.kind === "text" && before?.kind === "text" && last.body.length > before.body.length
      && last.body.startsWith(before.body)) startRef.current = null;
  }, [content]);
  useLayoutEffect(() => {
    if (expanded) followConversation();
  }, [entries, content, expanded, ownSubmit, layoutKey, following]);
  useLayoutEffect(() => {
    const scroller = conversationRef.current;
    if (!expanded || !scroller || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(followConversation);
    // The body and the status line after it both change the scrolled height.
    observer.observe(scroller);
    for (const child of scroller.children) observer.observe(child);
    return () => observer.disconnect();
  }, [expanded]);

  const runAction: PluginPanelActionHandler = async request => {
    // Click capture identifies the activated control even on macOS, where pointer activation
    // need not focus a button. Each invocation owns its token, so older completions cannot steal it.
    // A "button" request with a `selected` is a list pick: no control was pressed, so no focus moves after it.
    const action = (request.control === "button" && request.selected === undefined) || request.control === "prompt"
      ? { button: clickedActionRef.current } : null;
    const toggled = action?.button instanceof HTMLInputElement;
    clickedActionRef.current = null;
    if (action) activatedActionRef.current = action;
    try { return await onAction(request); }
    finally {
      if (action && activatedActionRef.current === action) {
        // A checkbox that is still there keeps focus, so several choices can be made in turn.
        restoreActionFocus(toggled);
        activatedActionRef.current = null;
      }
    }
  };
  const rootHandlers: ChatRootHandlers = {
    onClickCapture: event => {
      clickedActionRef.current = event.target instanceof Element
        ? event.target.closest("button.plugin-report-action, button.plugin-canvas-overlay-header-action, .plugin-canvas-overlay-card-toggle input")
        : null;
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      // IME events must reach the input method and every downstream observer untouched.
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.key === "Process") return;
      if (event.key === "Escape") onCollapse();
    }
  };
  const panelLink = onOpenPanel && overlay.showPanelLink !== false
    ? <button type="button" className="plugin-canvas-overlay-panel" onClick={onOpenPanel}>
      {panelTitle ? `Open ${panelTitle}` : "Open panel"}
    </button> : null;
  return <>
    <div className="plugin-canvas-overlay-header" {...header} {...rootHandlers}>
      <img className="plugin-canvas-overlay-header-icon" src={overlay.icon} alt="" draggable={false} />
      <h2 className="plugin-canvas-overlay-title">{overlay.title}</h2>
      {(overlay.headerActions ?? []).map(action => <button key={action.id} type="button"
        className="plugin-canvas-overlay-header-action" aria-label={action.label} title={action.label}
        onPointerDown={event => event.stopPropagation()}
        onClick={() => void runAction({ sectionId: PluginCanvasOverlayHeaderSectionId, control: "button", controlId: action.id })
          .catch(() => undefined)}>
        <HeaderActionIcon icon={action.icon} />
      </button>)}
      <button type="button" className="plugin-canvas-overlay-collapse plugin-canvas-overlay-header-action"
        aria-label={`Collapse ${overlay.title}`} title="Collapse"
        onPointerDown={event => event.stopPropagation()}
        onClick={() => onCollapse()}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M3.5 8h9" /></svg>
      </button>
    </div>
    <div className="plugin-canvas-overlay-conversation" ref={conversationRef} {...rootHandlers}
      onScroll={() => {
        const scroller = conversationRef.current;
        if (!scroller || !expanded) return;
        // The browser also reports the placement above; only a reader's own scroll ends it.
        if (startRef.current && Math.abs(scroller.scrollTop - placedTopRef.current) <= 1) return;
        startRef.current = null;
        atBottomRef.current = isScrolledToBottom(scroller);
      }}>
      <div className="plugin-canvas-overlay-conversation-body" data-suggestions={suggesting || undefined}>
        <OverlayTranscript entries={entries} />
        {scrollingContent.length > 0 ? <div className="plugin-canvas-overlay-content">
          <div className="plugin-report" ref={sectionsRef}>
            {scrollingContent.map((section, index) => <OverlayContentSection
              key={section.kind === "actions" || section.kind === "card" ? `ctl:${section.id}` : `idx:${index}`}
              section={section} onAction={runAction} />)}
          </div>
        </div> : null}
        {initializationError ? <p className="plugin-canvas-overlay-init-error" role="alert">{initializationError}</p> : null}
      </div>
      <OverlayStatus overlayId={overlay.id} status={status} statusSource={statusSource} finishingInput={finishingInput}
        running={requestPending} />
    </div>
    {firstActions ? <div className="plugin-canvas-overlay-primary-actions" {...rootHandlers}>
      <PluginReportRenderer report={{ title: overlay.title, sections: [firstActions] }} onAction={runAction} />
    </div> : null}
    <OverlayComposer section={prompt} requestPending={requestPending} onStop={onStop} documentState={documentKey}
      onAction={request => {
        if (request.control === "prompt") setOwnSubmit(value => value + 1);
        return runAction(request);
      }}
      draftRestore={draftRestore}
      onConsumeDraftRestore={restore => contentSource?.clearCanvasOverlayDraftRestore?.(overlay.id, restore) ?? false}
      onDraftChange={() => {
        contentSource?.clearCanvasOverlayDraftRestore?.(overlay.id);
        attachments?.dismissNotice();
      }}
      onDraftRestored={applied => { attachments?.finishRestore(applied); onDraftRestored?.(applied); }}
      initialDraft={initialDraft} onDraftValue={onDraftValue}
      slots={fileSlots} notes={fileNotes} attachments={attachments}
      blockedReason={files.blocked} hint={prompt.hint} panelLink={panelLink}
      conversationRef={conversationRef} startRef={startRef}
      conversationEmptiedKey={entries.length === 0 ? entries : undefined}
      fitKey={`${expanded}:${layoutKey}:${firstActions ? JSON.stringify(firstActions) : ""}`}
      rootRef={composerRef} rootHandlers={rootHandlers} />
    {files.dropping && expanded ? <AttachmentDropLayer /> : null}
  </>;
}
