import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { ORPHANED_COMPOSITION_IDLE_MS } from "../imeComposition";
import { PluginCanvasOverlayHeaderSectionId, type PluginCanvasOverlayContribution, type PluginCanvasOverlayHeaderAction,
  type PluginOverlayCardSection, type PluginOverlayTranscriptEntry, type PluginPanelSection } from "@chemdraft/plugin-api";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";

import { ActionsSection, PluginReportRenderer, PluginReportSectionView, usePromptComposer } from "./PluginReportRenderer";
import { isBrowserReloadChord } from "../keyboardShortcuts";
import type { PluginPanelActionHandler } from "./pluginPanelActionTypes";
import { isScrolledToBottom } from "./pluginPanelAutoscroll";
import { PluginInlineMarkdown } from "./PluginInlineMarkdown";
import type { OverlayAttachments } from "../assistantFiles/overlayAttachments";
import { handleAttachmentPaste } from "../assistantFiles/attachmentPaste";
import { AttachmentDropLayer, AttachmentNotesView, attachmentNotes, TranscriptFiles, useOverlayAttachments,
  type AttachmentNotes, type PickAttachments } from "./PluginCanvasOverlayAttachments";
import { canvasOverlayPrompt, OVERLAY_BUSY_MESSAGE, OVERLAY_PROMPT_DISABLED_MESSAGE, type CanvasOverlayContentSection, type CanvasOverlayDraftRestore, type CanvasOverlayPrompt } from "./pluginCanvasOverlayControls";

type Position = { x: number; y: number };
type Size = { width: number; height: number };
type Frame = Position & Size;
type Mode = "collapsed" | "expanded";
type Edge = "top" | "left" | "right" | "top-left" | "top-right";
// Keep x/y and the per-mode storage keys; optional edge distances follow the nearest corner.
// `height` is the height the placement was made at, so a top-anchored box keeps its bottom edge.
type UserPosition = Position & { version: 1; userPlaced: true; right?: number; bottom?: number; height?: number };
type Positions = Record<Mode, UserPosition | null>;
const ICON_SIZE = 36;
const DRAG_THRESHOLD = 4;
export const CANVAS_OVERLAY_DEFAULT_SIZE: Readonly<Size> = Object.freeze({ width: 390, height: 540 });
export const CANVAS_OVERLAY_WIDTH_LIMITS = Object.freeze({ min: 320, max: 640 });
export const CANVAS_OVERLAY_MIN_HEIGHT = 320;
const COMPOSER_MAX_HEIGHT = 190;
/** The composer never grows past the point where the conversation would be shorter than this. */
const CONVERSATION_MIN_HEIGHT = 64;
/** The space between a conversation and the sections below it. */
const SECTION_GAP = 14;
const PALETTE_CLEARANCE = 72;
const KEY_STEP = 10;
const KEY_STEP_LARGE = 50;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

// The size key replaces the old height-only key, so an old 220–280 px height never shrinks the window.
function readSize(key: string): Size {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (saved && typeof saved === "object" && "version" in saved && saved.version === 1
      && "width" in saved && "height" in saved && typeof saved.width === "number" && typeof saved.height === "number"
      && Number.isFinite(saved.width) && Number.isFinite(saved.height) && saved.width >= 0 && saved.height >= 0) {
      return { width: saved.width, height: saved.height };
    }
  } catch { /* Optional persistence. */ }
  return { ...CANVAS_OVERLAY_DEFAULT_SIZE };
}

function readPosition(key: string): UserPosition | null {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    // Old records also contain refit-clamped coordinates, indistinguishable from a user drag.
    // Discard them once to heal stuck launchers/boxes; only marked user placements survive.
    if (saved && typeof saved === "object" && "version" in saved && saved.version === 1
      && "userPlaced" in saved && saved.userPlaced === true && "x" in saved && "y" in saved
      && typeof saved.x === "number" && typeof saved.y === "number"
      && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      if (("right" in saved && (typeof saved.right !== "number" || !Number.isFinite(saved.right) || saved.right < 0))
        || ("bottom" in saved && (typeof saved.bottom !== "number" || !Number.isFinite(saved.bottom) || saved.bottom < 0))
        || ("height" in saved && (typeof saved.height !== "number" || !Number.isFinite(saved.height) || saved.height < 0))) return null;
      return { version: 1, userPlaced: true, x: saved.x, y: saved.y,
        ...("right" in saved ? { right: saved.right as number } : {}),
        ...("bottom" in saved ? { bottom: saved.bottom as number } : {}),
        ...("height" in saved ? { height: saved.height as number } : {}) };
    }
  } catch { /* Storage may be unavailable in a webview. */ }
  return null;
}

/** The displayed size: the remembered size within the width limits, fitted to the drawing area. */
export function canvasOverlayDisplaySize(size: Size, areaWidth: number, areaHeight: number): Size {
  return {
    width: Math.max(0, Math.min(clamp(size.width, CANVAS_OVERLAY_WIDTH_LIMITS.min, CANVAS_OVERLAY_WIDTH_LIMITS.max), areaWidth)),
    height: Math.max(0, Math.min(Math.max(size.height, CANVAS_OVERLAY_MIN_HEIGHT), areaHeight))
  };
}

/** Stable plugin-id order, with independent slots for each declared corner. */
export function canvasOverlayDockSlots<T extends { pluginId: string; overlay: PluginCanvasOverlayContribution }>(overlays: readonly T[]) {
  const counts = new Map<string, number>();
  const slots = [...overlays].sort((a, b) => a.pluginId < b.pluginId ? -1 : a.pluginId > b.pluginId ? 1 : 0)
    .map(item => {
      const dockIndex = counts.get(item.overlay.defaultCorner) ?? 0;
      counts.set(item.overlay.defaultCorner, dockIndex + 1);
      return { ...item, dockIndex };
    });
  return slots.map(item => ({ ...item, dockCount: counts.get(item.overlay.defaultCorner)! }));
}
type CanvasOverlayStatusSource = {
  getCanvasOverlayStatuses: () => ReadonlyMap<string, string>;
  subscribeCanvasOverlayStatus: (listener: () => void) => () => void;
};

const subscribeNever = () => () => undefined;
const emptyTranscript: readonly PluginOverlayTranscriptEntry[] = Object.freeze([]);
const emptyContent: readonly CanvasOverlayContentSection[] = Object.freeze([]);
type CanvasOverlayContentSource = {
  getCanvasOverlayContents: () => ReadonlyMap<string, readonly CanvasOverlayContentSection[]>;
  getCanvasOverlayDraftRestore?: (overlayId: string) => CanvasOverlayDraftRestore | undefined;
  clearCanvasOverlayDraftRestore?: (overlayId: string, expected?: CanvasOverlayDraftRestore) => boolean;
  subscribeCanvasOverlayContent: (listener: () => void) => () => void;
};
type CanvasOverlayOpenSource = {
  getCanvasOverlayOpenRequests: () => ReadonlyMap<string, { readonly focus: boolean }>;
  subscribeCanvasOverlayOpen: (listener: () => void) => () => void;
};
type CanvasOverlayTranscriptSource = {
  getCanvasOverlayTranscripts: () => ReadonlyMap<string, readonly PluginOverlayTranscriptEntry[]>;
  subscribeCanvasOverlayTranscript: (listener: () => void) => () => void;
};
/** Places the attachment controls use: a row above the text box and the start of the row below it. */
export type CanvasOverlayComposerSlots = { above?: ReactNode; start?: ReactNode };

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
  onDraftChange, onDraftRestored, slots, notes, attachments, blockedReason, hint, panelLink, conversationRef, startRef, fitKey, conversationEmptiedKey }: {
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
  attachments?: OverlayAttachments;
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
}) {
  const composer = usePromptComposer(section, { onAction, includeSelected: true, busyMessage: OVERLAY_BUSY_MESSAGE,
    disabledMessage: OVERLAY_PROMPT_DISABLED_MESSAGE, messageResetKey: documentState, requestPending,
    draftRestore, onConsumeDraftRestore, onDraftChange, onDraftRestored, blockedReason, conversationEmptiedKey });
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
  return <div className="plugin-canvas-overlay-composer" data-files={notes ? true : undefined}>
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
        onPaste={attachments ? event => handleAttachmentPaste(event, attachments, event.currentTarget) : undefined} />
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

/** Host chrome only: actions carry control data; MainWindow resolves the live command declaration. */
export function PluginCanvasOverlay({ overlay, viewportRef, gestureActive, status, onAction,
  overlayLayerRef, statusRowRef, statusSource, transcriptSource, contentSource, openSource, onInitialize, onOpenPanel, panelTitle,
  onFocusDrawing, shortcutPlatform, onStop, stopCommandId, documentState, composerSlots, attachments, onPickAttachments, dockIndex = 0, dockCount = 1, windowId = window.name || "main" }: {
  overlay: PluginCanvasOverlayContribution;
  dockIndex?: number;
  dockCount?: number;
  viewportRef: RefObject<HTMLElement | null>;
  /** The positioned layer and bottom workspace chrome define the visible drawing area. */
  overlayLayerRef?: RefObject<HTMLElement | null>;
  statusRowRef?: RefObject<HTMLElement | null>;
  gestureActive: boolean;
  status?: string;
  /** Status updates subscribe inside the overlay, never through MainWindow's toolset synchronizer. */
  statusSource?: CanvasOverlayStatusSource;
  /** Transcript updates likewise bypass contribution/toolset synchronization. */
  transcriptSource?: CanvasOverlayTranscriptSource;
  contentSource?: CanvasOverlayContentSource;
  openSource?: CanvasOverlayOpenSource;
  onAction: PluginPanelActionHandler;
  /** Invoke the plugin's declared menu opener when an icon expansion has no live content. */
  onInitialize?: () => Promise<void>;
  onOpenPanel?: () => void;
  /** The contributed panel's live title, supplied by the document window. */
  panelTitle?: string;
  onFocusDrawing: () => void;
  windowId?: string;
  shortcutPlatform?: ShortcutPlatform;
  /** Present while the host has a request that can be stopped. */
  onStop?: () => void;
  stopCommandId?: string;
  /** A document edit or switch invalidates an earlier busy refusal, without discarding the draft. */
  documentState?: unknown;
  /** Host controls drawn inside the composer; `attachments` supplies its own. */
  composerSlots?: CanvasOverlayComposerSlots;
  /** The files of this overlay's requests, when its plugin declares that it takes them. */
  attachments?: OverlayAttachments;
  /** The native file window; without it the browser's file input is used. */
  onPickAttachments?: PickAttachments;
}) {
  const requestPending = onStop !== undefined;
  const storageKey = `chemdraft:canvas-overlay:${windowId}:${overlay.id}`;
  const [size, setSize] = useState(() => readSize(`${storageKey}:size`));
  // Document listeners of a gesture outlive the render that started it.
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const [displaySize, setDisplaySize] = useState<Size & { maxHeight: number }>(() => ({ ...CANVAS_OVERLAY_DEFAULT_SIZE, maxHeight: CANVAS_OVERLAY_DEFAULT_SIZE.height }));
  const [initializationError, setInitializationError] = useState<string>();
  const initializing = useRef(false);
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
  const openRequest = useSyncExternalStore(openSource?.subscribeCanvasOverlayOpen ?? subscribeNever,
    () => openSource?.getCanvasOverlayOpenRequests().get(overlay.id), () => undefined);
  const [expanded, setExpanded] = useState(false);
  const [positions, setPositions] = useState<Positions>(() => ({
    collapsed: readPosition(`${storageKey}:collapsed`),
    expanded: readPosition(`${storageKey}:expanded`)
  }));
  const mode: Mode = expanded ? "expanded" : "collapsed";
  const [displayPosition, setDisplayPosition] = useState<Position | null>(null);
  const position = displayPosition;
  const elementRef = useRef<HTMLDivElement>(null);
  const conversationRef = useRef<HTMLDivElement>(null);
  const { snapshot: files, slots: fileSlots } = useOverlayAttachments(attachments, onPickAttachments, elementRef);
  const { refusals, notice, notAdded, notAddedCount } = files;
  const fileNotes = useMemo(() => attachments && attachmentNotes({ refusals, notice, notAdded, notAddedCount }),
    [attachments, refusals, notice, notAdded, notAddedCount]);
  useEffect(() => {
    const element = elementRef.current;
    // A cancelled pointerdown suppresses compatibility mousedown in Chromium/WebKit.
    // selectstart is native (React has no corresponding event prop).
    const preventChromeSelection = (event: Event) => {
      const target = event.target instanceof Element ? event.target : (event.target as Node | null)?.parentElement;
      if (target?.closest(".plugin-canvas-overlay-header, .plugin-canvas-overlay-resize")) event.preventDefault();
    };
    element?.addEventListener("selectstart", preventChromeSelection);
    return () => element?.removeEventListener("selectstart", preventChromeSelection);
  }, []);
  const compositionExpiryRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const compositionEndedUntilRef = useRef(-Infinity);
  const [finishingInput, setFinishingInput] = useState(false);
  const composingCanvasRef = useRef<{ element: HTMLElement; tabIndex: string | null } | null>(null);
  const clearComposition = () => {
    if (compositionExpiryRef.current !== undefined) clearTimeout(compositionExpiryRef.current);
    compositionExpiryRef.current = undefined;
    if (elementRef.current?.dataset.composing === "true") setFinishingInput(false);
    if (elementRef.current) delete elementRef.current.dataset.composing;
    const canvas = composingCanvasRef.current;
    composingCanvasRef.current = null;
    if (canvas && canvas.tabIndex !== null) canvas.element.setAttribute("tabindex", canvas.tabIndex);
  };
  const trackComposition = () => {
    // Explicit start/update signals may start a new composition immediately.
    // Input/keydown callers separately ignore the trailing commit grace window.
    compositionEndedUntilRef.current = 0;
    if (compositionExpiryRef.current !== undefined) clearTimeout(compositionExpiryRef.current);
    if (elementRef.current) elementRef.current.dataset.composing = "true";
    const canvas = viewportRef.current;
    if (canvas && !composingCanvasRef.current) {
      composingCanvasRef.current = { element: canvas, tabIndex: canvas.getAttribute("tabindex") };
      // Cancelling pointerdown does not stop every engine's focus default. Prevent
      // the blur itself: refocusing cannot recover a native IME composition.
      canvas.removeAttribute("tabindex");
    }
    // A candidate window can remain open indefinitely while the prompt has focus.
    // If compositionend is lost, normal input/keydown or blur provides the escape.
    compositionExpiryRef.current = setTimeout(() => {
      compositionExpiryRef.current = undefined;
      const prompt = elementRef.current?.querySelector("textarea");
      if (!prompt || document.activeElement !== prompt) clearComposition();
    }, ORPHANED_COMPOSITION_IDLE_MS);
  };
  const endComposition = () => {
    // WebKit can deliver the commit's Process/229/isComposing keydown after
    // compositionend. It must not restart the ten-second orphan focus guard.
    compositionEndedUntilRef.current = performance.now() + 250;
    clearComposition();
  };
  useEffect(() => {
    const element = elementRef.current;
    const showFinishingInput = () => {
      if (element?.dataset.composing === "true") setFinishingInput(true);
    };
    element?.addEventListener("chemdraft:composition-blocked", showFinishingInput);
    // React has no compositioncancel prop; listen to the native cancellation as well.
    element?.addEventListener("compositioncancel", endComposition, { capture: true, passive: true });
    return () => {
      element?.removeEventListener("compositioncancel", endComposition, true);
      element?.removeEventListener("chemdraft:composition-blocked", showFinishingInput);
      clearComposition();
    };
  }, []);
  const focusOnExpandRef = useRef(false);
  const clickedActionRef = useRef<Element | null>(null);
  const activatedActionRef = useRef<{ button: Element | null } | null>(null);
  const expandedSizeRef = useRef<Size>({ ...CANVAS_OVERLAY_DEFAULT_SIZE });
  const suppressClickRef = useRef(false);
  const dragRef = useRef<{ pointerId: number; start: Position; origin: Position; mode: Mode; moved: boolean } | null>(null);
  // Header moves and edge resizes of the expanded box share one captured gesture.
  const frameGestureRef = useRef<{ pointerId: number; owner: HTMLElement; kind: "move" | Edge; start: Position; frame: Frame;
    moved: boolean; movedX: boolean; movedY: boolean; cleanup: () => void } | null>(null);
  const endGesture = () => {
    const gesture = frameGestureRef.current;
    frameGestureRef.current = null;
    gesture?.cleanup();
    if (gesture?.owner.hasPointerCapture?.(gesture.pointerId)) gesture.owner.releasePointerCapture(gesture.pointerId);
  };
  useEffect(() => {
    window.addEventListener("blur", endGesture);
    return () => { window.removeEventListener("blur", endGesture); endGesture(); };
  }, []);
  useLayoutEffect(() => {
    if (!expanded || gestureActive) endGesture();
  }, [expanded, gestureActive]);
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
    const element = elementRef.current;
    const action = activatedActionRef.current;
    if (action && element?.dataset.expanded === "true" && !element.hidden
      && (!replacementOnly || (action.button && !action.button.isConnected))) {
      const textarea = element.querySelector("textarea");
      if (textarea !== document.activeElement) textarea?.focus({ preventScroll: true });
    }
  };
  // Content updates restore only a removed, activated button; mounted controls retain focus.
  useLayoutEffect(() => restoreActionFocus(true), [content, expanded, gestureActive]);
  useLayoutEffect(() => {
    if (!openRequest) return;
    focusOnExpandRef.current = openRequest.focus;
    setExpanded(true);
  }, [openRequest]);
  const drawingArea = () => {
    const viewport = viewportRef.current?.getBoundingClientRect();
    const layer = overlayLayerRef?.current?.getBoundingClientRect() ?? viewport;
    const viewportElement = viewportRef.current;
    if (!viewport || !layer || !viewportElement) return { left: 0, top: 0, right: 0, bottom: 0 };

    // client dimensions exclude classic scrollbars; on platforms with overlay scrollbars they
    // naturally remain available. clientLeft/clientTop also preserve a scrollbar on the leading edge.
    const viewportLeft = viewport.left + viewportElement.clientLeft;
    const viewportTop = viewport.top + viewportElement.clientTop;
    let left = Math.max(0, viewportLeft, layer.left);
    let top = Math.max(0, viewportTop, layer.top);
    let right = Math.min(window.innerWidth, layer.right, viewportLeft + (viewportElement.clientWidth || viewport.width));
    let bottom = Math.min(window.innerHeight, layer.bottom, viewportTop + (viewportElement.clientHeight || viewport.height));
    for (const ruler of viewportElement.querySelectorAll<HTMLElement>(".ruler-left, .ruler-top, .ruler-corner")) {
      const rect = ruler.getBoundingClientRect();
      if ((ruler.classList.contains("ruler-left") || ruler.classList.contains("ruler-corner"))
        && rect.right > left && rect.left <= left && rect.top < bottom && rect.bottom > top) left = Math.min(right, rect.right);
      if ((ruler.classList.contains("ruler-top") || ruler.classList.contains("ruler-corner"))
        && rect.bottom > top && rect.top <= top && rect.left < right && rect.right > left) top = Math.min(bottom, rect.bottom);
    }
    const status = statusRowRef?.current?.getBoundingClientRect();
    if (status && status.top > top && status.top < bottom && status.right > left && status.left < right) bottom = status.top;
    return { left: left - layer.left, top: top - layer.top, right: right - layer.left, bottom: bottom - layer.top };
  };
  const clampPosition = (point: Position, targetMode: Mode): Position => {
    const bounds = drawingArea();
    const top = targetMode === "expanded" ? Math.min(bounds.bottom, bounds.top + PALETTE_CLEARANCE) : bounds.top;
    const { width, height } = targetMode === "expanded" ? expandedSizeRef.current : { width: ICON_SIZE, height: ICON_SIZE };
    return {
      x: Math.max(bounds.left, Math.min(point.x, Math.max(bounds.left, bounds.right - width))),
      y: Math.max(top, Math.min(point.y, Math.max(top, bounds.bottom - height)))
    };
  };
  const rememberPosition = (point: Position, targetMode: Mode, frameSize?: Size): UserPosition => {
    const bounds = drawingArea();
    const size = frameSize ?? (targetMode === "expanded" ? expandedSizeRef.current : { width: ICON_SIZE, height: ICON_SIZE });
    const right = Math.max(0, bounds.right - point.x - size.width);
    const bottom = Math.max(0, bounds.bottom - point.y - size.height);
    return { ...point, version: 1, userPlaced: true,
      ...(right < point.x - bounds.left ? { right } : {}),
      ...(bottom < point.y - bounds.top ? { bottom } : {}),
      ...(targetMode === "expanded" ? { height: size.height } : {}) };
  };
  const fittedPosition = (targetMode: Mode): Position => {
    const bounds = drawingArea();
    const size = targetMode === "expanded" ? expandedSizeRef.current : { width: ICON_SIZE, height: ICON_SIZE };
    const remembered = positions[targetMode];
    if (remembered) return clampPosition({
      x: remembered.right === undefined ? remembered.x : bounds.right - size.width - remembered.right,
      y: remembered.bottom === undefined ? remembered.y + (remembered.height ?? size.height) - size.height
        : bounds.bottom - size.height - remembered.bottom
    }, targetMode);
    // Wrap launcher slots onto another row when a narrow viewport cannot hold them side by side.
    const width = bounds.right - bounds.left;
    const height = bounds.bottom - bounds.top;
    const columns = Math.max(1, Math.min(dockCount, Math.floor(width / ICON_SIZE)));
    const rows = Math.ceil(dockCount / columns);
    const gapX = columns > 1 ? Math.max(0, Math.min(8, (width - columns * ICON_SIZE) / (columns - 1))) : 0;
    const gapY = rows > 1 ? Math.max(0, Math.min(8, (height - rows * ICON_SIZE) / (rows - 1))) : 0;
    // Reduce margins/gaps before clamping, so distinct slots stay disjoint in tight viewports.
    const insetX = targetMode === "collapsed" ? Math.max(0, Math.min(12, (width - columns * ICON_SIZE - (columns - 1) * gapX) / 2)) : 0;
    const insetY = targetMode === "collapsed" ? Math.max(0, Math.min(12, (height - rows * ICON_SIZE - (rows - 1) * gapY) / 2)) : 0;
    const column = targetMode === "collapsed" ? dockIndex % columns : 0;
    const row = targetMode === "collapsed" ? Math.floor(dockIndex / columns) : 0;
    return clampPosition({
      x: overlay.defaultCorner.endsWith("right") ? bounds.right - size.width - insetX - column * (ICON_SIZE + gapX)
        : bounds.left + insetX + column * (ICON_SIZE + gapX),
      y: overlay.defaultCorner.startsWith("bottom") ? bounds.bottom - size.height - insetY - row * (ICON_SIZE + gapY)
        : bounds.top + insetY + row * (ICON_SIZE + gapY)
    }, targetMode);
  };

  const fitRef = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const element = elementRef.current;
    if (!viewport || !element || gestureActive) { fitRef.current = () => undefined; return; }
    const fit = () => {
      const bounds = drawingArea();
      if (bounds.bottom <= bounds.top) return;
      // Size to the drawing area, not the larger overlay layer behind rulers/status/scrollbars.
      const areaWidth = Math.max(0, bounds.right - bounds.left);
      const available = Math.max(0, bounds.bottom - bounds.top - PALETTE_CLEARANCE);
      element.style.maxWidth = `${areaWidth}px`;
      element.style.maxHeight = `${expanded ? available : Math.max(0, bounds.bottom - bounds.top)}px`;
      // Fitting changes only the displayed size; the remembered size returns when space permits.
      const fitted = canvasOverlayDisplaySize(size, areaWidth, available);
      expandedSizeRef.current = fitted;
      setDisplaySize(current => current.width === fitted.width && current.height === fitted.height && current.maxHeight === available
        ? current : { ...fitted, maxHeight: available });
      // Refits never alter remembered placement or storage, including the hidden launcher's slot.
      const next = fittedPosition(mode);
      setDisplayPosition(current => current?.x === next.x && current.y === next.y ? current : next);
    };
    fitRef.current = fit;
    fit();
    if (expanded && focusOnExpandRef.current) {
      focusOnExpandRef.current = false;
      element.querySelector("textarea")?.focus({ preventScroll: true });
    }
  }, [expanded, gestureActive, size, openRequest, positions, dockIndex, dockCount, overlay.defaultCorner, overlayLayerRef, statusRowRef, viewportRef]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const element = elementRef.current;
    if (!viewport || !element) return;
    const fit = () => fitRef.current();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    observer?.observe(viewport);
    observer?.observe(element);
    if (overlayLayerRef?.current) observer?.observe(overlayLayerRef.current);
    if (statusRowRef?.current) observer?.observe(statusRowRef.current);
    for (const ruler of viewport.querySelectorAll<HTMLElement>(".ruler-left, .ruler-top, .ruler-corner")) observer?.observe(ruler);
    window.addEventListener("resize", fit);
    let resolution: MediaQueryList | undefined;
    const watchResolution = () => {
      resolution?.removeEventListener("change", onResolutionChange);
      resolution = window.matchMedia?.(`(resolution: ${window.devicePixelRatio}dppx)`);
      resolution?.addEventListener("change", onResolutionChange);
    };
    const onResolutionChange = () => { fit(); watchResolution(); };
    watchResolution();
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fit);
      resolution?.removeEventListener("change", onResolutionChange);
    };
  }, [overlayLayerRef, statusRowRef, viewportRef]);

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
  }, [entries, content, expanded, ownSubmit, displaySize, following]);
  useLayoutEffect(() => {
    const scroller = conversationRef.current;
    if (!expanded || !scroller || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(followConversation);
    // The body and the status line after it both change the scrolled height.
    observer.observe(scroller);
    for (const child of scroller.children) observer.observe(child);
    return () => observer.disconnect();
  }, [expanded]);

  useEffect(() => {
    try { window.localStorage.setItem(`${storageKey}:size`, JSON.stringify({ version: 1, ...size })); } catch { /* Optional persistence. */ }
  }, [size, storageKey]);

  useEffect(() => {
    // Remove unversioned shared storage, the old height-only record and discarded per-mode records.
    try { window.localStorage.removeItem(storageKey); } catch { /* Optional persistence. */ }
    try { window.localStorage.removeItem(`${storageKey}:height`); } catch { /* Optional persistence. */ }
    for (const mode of ["collapsed", "expanded"] as const) {
      try {
        if (positions[mode]) window.localStorage.setItem(`${storageKey}:${mode}`, JSON.stringify(positions[mode]));
        else window.localStorage.removeItem(`${storageKey}:${mode}`);
      } catch { /* Optional persistence. */ }
    }
  }, [positions, storageKey]);

  const startDrag = (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.button !== 0 || event.isPrimary === false) return;
    suppressClickRef.current = false;
    dragRef.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY },
      origin: position ?? { x: 0, y: 0 }, mode, moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const moveDrag = (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.start.x;
    const dy = event.clientY - drag.start.y;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    suppressClickRef.current = true;
    const next = clampPosition({ x: drag.origin.x + dx, y: drag.origin.y + dy }, drag.mode);
    setPositions(current => ({ ...current, [drag.mode]: rememberPosition(next, drag.mode),
      // A launcher drag also places its next expansion nearby. Do this during the user drag,
      // so later refits or clicks cannot save a clamped display position as user intent.
      ...(drag.mode === "collapsed" ? { expanded: rememberPosition(clampPosition(next, "expanded"), "expanded") } : {}) }));
  };
  const stopDrag = (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const currentFrame = (): Frame => ({ ...(position ?? fittedPosition("expanded")), ...expandedSizeRef.current });
  /** Resize from one edge or top corner; the opposite edges stay put. Only a dimension the drag
   * changes is remembered, so a size the drawing area reduced never replaces the remembered one. */
  const resizeFrame = (frame: Frame, edge: Edge, dx: number, dy: number, changeWidth = dx !== 0, changeHeight = dy !== 0) => {
    const bounds = drawingArea();
    const top = Math.min(bounds.bottom, bounds.top + PALETTE_CLEARANCE);
    let { x, y, width, height } = frame;
    const size = sizeRef.current;
    const shown = expandedSizeRef.current;
    const next = { ...size };
    if (changeWidth && (edge === "left" || edge === "top-left")) {
      const right = frame.x + frame.width;
      const max = Math.min(CANVAS_OVERLAY_WIDTH_LIMITS.max, right - bounds.left);
      if (max >= CANVAS_OVERLAY_WIDTH_LIMITS.min) {
        width = clamp(frame.width - dx, CANVAS_OVERLAY_WIDTH_LIMITS.min, max);
        x = right - width;
        if (width !== frame.width || width !== shown.width) next.width = width;
      }
    }
    if (changeWidth && (edge === "right" || edge === "top-right")) {
      const max = Math.min(CANVAS_OVERLAY_WIDTH_LIMITS.max, bounds.right - frame.x);
      if (max >= CANVAS_OVERLAY_WIDTH_LIMITS.min) {
        width = clamp(frame.width + dx, CANVAS_OVERLAY_WIDTH_LIMITS.min, max);
        if (width !== frame.width || width !== shown.width) next.width = width;
      }
    }
    if (changeHeight && edge.startsWith("top")) {
      const bottom = frame.y + frame.height;
      const max = bottom - top;
      if (max >= CANVAS_OVERLAY_MIN_HEIGHT) {
        height = clamp(frame.height - dy, CANVAS_OVERLAY_MIN_HEIGHT, max);
        y = bottom - height;
        if (height !== frame.height || height !== shown.height) next.height = height;
      }
    }
    if (next.width === size.width && next.height === size.height && width === shown.width && height === shown.height) return;
    expandedSizeRef.current = { width, height };
    setSize(next);
    setPositions(current => ({ ...current, expanded: rememberPosition({ x, y }, "expanded", { width, height }) }));
  };
  const startGesture = (kind: "move" | Edge) => (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.button !== 0 || event.isPrimary === false || (event.target as Element).closest("button")) return;
    event.preventDefault();
    const frame = currentFrame();
    endGesture();
    const owner = event.currentTarget;
    // Capture remains on the grip/header. Also cover a fast move delivered to the document
    // before native capture takes effect; never process an owner event twice.
    const outside = (next: globalThis.PointerEvent) => {
      if (frameGestureRef.current?.pointerId !== next.pointerId || (next.target instanceof Node && owner.contains(next.target))) return;
      next.stopPropagation();
      if (next.type === "pointermove") updateGesture(next);
      else endGesture();
    };
    const events = ["pointermove", "pointerup", "pointercancel"] as const;
    const cleanup = () => { for (const type of events) document.removeEventListener(type, outside, true); };
    frameGestureRef.current = { pointerId: event.pointerId, owner, kind, cleanup, start: { x: event.clientX, y: event.clientY },
      frame, moved: false, movedX: false, movedY: false };
    for (const type of events) document.addEventListener(type, outside, true);
    owner.setPointerCapture?.(event.pointerId);
  };
  const updateGesture = (event: Pick<PointerEvent<HTMLElement>, "pointerId" | "buttons" | "clientX" | "clientY">) => {
    const gesture = frameGestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    // A missed release (for example on leaving the native window) must not keep acting on hover.
    if (event.buttons === 0) { endGesture(); return; }
    const dx = event.clientX - gesture.start.x;
    const dy = event.clientY - gesture.start.y;
    if (gesture.kind === "move") {
      if (!gesture.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      gesture.moved = true;
      const next = clampPosition({ x: gesture.frame.x + dx, y: gesture.frame.y + dy }, "expanded");
      setPositions(current => ({ ...current, expanded: rememberPosition(next, "expanded") }));
      return;
    }
    gesture.movedX ||= dx !== 0;
    gesture.movedY ||= dy !== 0;
    resizeFrame(gesture.frame, gesture.kind, dx, dy, gesture.movedX, gesture.movedY);
  };
  const gestureHandlers = (kind: "move" | Edge) => ({
    onPointerDown: startGesture(kind),
    onPointerMove: (event: PointerEvent<HTMLElement>) => { event.stopPropagation(); updateGesture(event); },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      event.stopPropagation();
      if (frameGestureRef.current?.pointerId === event.pointerId) endGesture();
    },
    onPointerCancel: (event: PointerEvent<HTMLElement>) => {
      event.stopPropagation();
      if (frameGestureRef.current?.pointerId === event.pointerId) endGesture();
    },
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => {
      if (frameGestureRef.current?.pointerId === event.pointerId) endGesture();
    }
  });
  const resizeWithKeyboard = (edge: "top" | "left") => (event: KeyboardEvent<HTMLElement>) => {
    const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    const delta = edge === "top"
      ? { ArrowUp: -step, ArrowDown: step }[event.key as string]
      : { ArrowLeft: -step, ArrowRight: step }[event.key as string];
    if (delta === undefined) return;
    event.preventDefault();
    if (edge === "top") resizeFrame(currentFrame(), "top", 0, delta);
    else resizeFrame(currentFrame(), "left", delta, 0);
  };
  const clearChromeSelection = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    const selectable = elementRef.current?.querySelectorAll("textarea, .plugin-canvas-overlay-conversation");
    // Preserve deliberate text selections, including reverse/multi-range selections.
    const insideText = Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index))
      .every(range => Array.from(selectable ?? []).some(element =>
        element.contains(range.startContainer) && element.contains(range.endContainer)));
    if (!insideText) selection.removeAllRanges();
  };
  const resetSize = () => {
    endGesture();
    const frame = currentFrame();
    const bounds = drawingArea();
    const fitted = canvasOverlayDisplaySize(CANVAS_OVERLAY_DEFAULT_SIZE, Math.max(0, bounds.right - bounds.left),
      Math.max(0, bounds.bottom - bounds.top - PALETTE_CLEARANCE));
    setSize({ ...CANVAS_OVERLAY_DEFAULT_SIZE });
    // The edges nearest the drawing area's sides stay where they are.
    const remembered = positions.expanded;
    if (remembered) {
      const x = remembered.right === undefined ? frame.x : frame.x + frame.width - fitted.width;
      const y = remembered.bottom === undefined ? frame.y : frame.y + frame.height - fitted.height;
      expandedSizeRef.current = fitted;
      setPositions(current => ({ ...current, expanded: rememberPosition({ x, y }, "expanded", fitted) }));
    }
  };
  const initialize = async () => {
    if (content.length || !onInitialize || initializing.current) return;
    initializing.current = true;
    setInitializationError(undefined);
    try { await onInitialize(); }
    catch { setInitializationError("The assistant could not be opened. Collapse and reopen it to try again."); }
    finally { initializing.current = false; }
  };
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
  const frameSize = expanded ? displaySize : undefined;
  const panelLink = onOpenPanel && overlay.showPanelLink !== false
    ? <button type="button" className="plugin-canvas-overlay-panel" onClick={onOpenPanel}>
      {panelTitle ? `Open ${panelTitle}` : "Open panel"}
    </button> : null;
  return <div
    ref={elementRef}
    className="plugin-canvas-overlay"
    data-expanded={expanded}
    data-attachments={attachments ? overlay.id : undefined}
    data-file-notes={fileNotes?.messages.length ? true : undefined}
    onCompositionStartCapture={trackComposition}
    onCompositionUpdateCapture={trackComposition}
    onCompositionEndCapture={endComposition}
    onInputCapture={event => {
      if (!(event.target instanceof HTMLTextAreaElement)) return;
      const nativeEvent = event.nativeEvent as InputEvent & { keyCode?: number };
      if (nativeEvent.isComposing) {
        if (performance.now() >= compositionEndedUntilRef.current) trackComposition();
      } else if (nativeEvent.keyCode !== 229) clearComposition();
    }}
    onKeyDownCapture={event => {
      if (!(event.target instanceof HTMLTextAreaElement)) return;
      if (event.nativeEvent.isComposing) {
        if (performance.now() >= compositionEndedUntilRef.current) trackComposition();
      } else if (event.nativeEvent.keyCode !== 229) clearComposition();
    }}
    onBlurCapture={event => {
      if (event.target instanceof HTMLTextAreaElement
        || !(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) clearComposition();
    }}
    hidden={gestureActive}
    style={{ ...(position ? { left: position.x, top: position.y } : { right: 12, bottom: 12 }),
      width: frameSize?.width, height: frameSize?.height }}
    onPointerDown={event => event.stopPropagation()}
    onPointerMove={event => event.stopPropagation()}
    onPointerUp={event => event.stopPropagation()}
    onPointerCancel={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()}
    onClickCapture={event => {
      clickedActionRef.current = event.target instanceof Element
        ? event.target.closest("button.plugin-report-action, button.plugin-canvas-overlay-header-action, .plugin-canvas-overlay-card-toggle input")
        : null;
    }}
    onDoubleClick={event => event.stopPropagation()}
    onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
    onWheel={event => event.stopPropagation()}
    onKeyDown={event => {
      // IME events must reach the input method and every downstream observer untouched.
      // The composition guard cancels canvas pointer events only.
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.key === "Process") return;
      if (isBrowserReloadChord(event, shortcutPlatform)) event.preventDefault();
      if (event.key !== "Escape") return;
      setExpanded(false);
      onFocusDrawing();
    }}
  >
    <button type="button" className="plugin-canvas-overlay-icon" hidden={expanded}
      aria-label={overlay.title} aria-expanded={expanded}
      onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={stopDrag}
      onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}
      onClick={event => {
        if (suppressClickRef.current && event.detail !== 0) { suppressClickRef.current = false; return; }
        suppressClickRef.current = false;
        focusOnExpandRef.current = true; setExpanded(true);
        void initialize();
      }}>
      <img src={overlay.icon} alt="" draggable={false} />
    </button>
    <div className="plugin-canvas-overlay-chat" hidden={!expanded}>
      <div className="plugin-canvas-overlay-resize" data-edge="top" role="separator" aria-orientation="horizontal"
        aria-label="Resize height" tabIndex={0} aria-valuemin={Math.min(CANVAS_OVERLAY_MIN_HEIGHT, displaySize.maxHeight)}
        aria-valuemax={displaySize.maxHeight} aria-valuenow={displaySize.height}
        onKeyDown={resizeWithKeyboard("top")} onDoubleClick={clearChromeSelection} {...gestureHandlers("top")} />
      <div className="plugin-canvas-overlay-resize" data-edge="left" role="separator" aria-orientation="vertical"
        aria-label="Resize width" tabIndex={0} aria-valuemin={Math.min(CANVAS_OVERLAY_WIDTH_LIMITS.min, displaySize.width)}
        aria-valuemax={CANVAS_OVERLAY_WIDTH_LIMITS.max} aria-valuenow={displaySize.width}
        onKeyDown={resizeWithKeyboard("left")} onDoubleClick={clearChromeSelection} {...gestureHandlers("left")} />
      {(["right", "top-left", "top-right"] as const).map(edge => <div key={edge} className="plugin-canvas-overlay-resize"
        data-edge={edge} aria-hidden="true" onDoubleClick={clearChromeSelection} {...gestureHandlers(edge)} />)}
      <div className="plugin-canvas-overlay-header"
        title="Drag to move; double-click to restore the default size"
        {...gestureHandlers("move")}
        onDoubleClick={event => { clearChromeSelection(); if (!(event.target as Element).closest("button")) resetSize(); }}>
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
          onClick={() => { clearComposition(); setExpanded(false); onFocusDrawing(); }}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M3.5 8h9" /></svg>
        </button>
      </div>
      <div className="plugin-canvas-overlay-conversation" ref={conversationRef}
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
      {firstActions ? <div className="plugin-canvas-overlay-primary-actions">
        <PluginReportRenderer report={{ title: overlay.title, sections: [firstActions] }} onAction={runAction} />
      </div> : null}
      <OverlayComposer section={prompt} requestPending={requestPending} onStop={onStop} documentState={documentState}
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
        onDraftRestored={applied => attachments?.finishRestore(applied)}
        slots={fileSlots ?? composerSlots} notes={fileNotes} attachments={attachments}
        blockedReason={files.blocked} hint={prompt.hint} panelLink={panelLink}
        conversationRef={conversationRef} startRef={startRef}
        conversationEmptiedKey={entries.length === 0 ? entries : undefined}
        fitKey={`${expanded}:${displaySize.width}:${displaySize.height}:${firstActions ? JSON.stringify(firstActions) : ""}`} />
      {files.dropping && expanded ? <AttachmentDropLayer /> : null}
    </div>
  </div>;
}
