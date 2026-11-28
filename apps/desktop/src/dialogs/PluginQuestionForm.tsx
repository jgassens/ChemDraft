import { useEffect, useId, useRef, type ReactNode } from "react";
import type { ShortcutPlatform } from "@chemdraft/shortcut-engine";
import { detectDesktopShortcutPlatform } from "../keyboardShortcuts";
import { useDialogContentReady } from "./dialogContentFit";
import type { PluginQuestionSnapshot } from "./dialogProtocol";

export type PluginQuestionBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "bullets"; items: string[] }
  | { kind: "numbered"; start: number; items: string[] };

const BULLET = /^- (.*)$/;
const NUMBERED = /^(\d{1,9})\. (.*)$/;

/**
 * Splits a plugin question's plain-text message into blocks. A blank line separates paragraphs; a
 * block whose every line starts with "- " is a bulleted list, and one whose every line starts with
 * "N. " a numbered list. Nothing else is interpreted: the strings are rendered as React text, never
 * as HTML, so markup in a message is shown literally.
 */
export function pluginQuestionBlocks(message: string): PluginQuestionBlock[] {
  const blocks: PluginQuestionBlock[] = [];
  for (const raw of message.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/)) {
    const text = raw.replace(/^\n+|\n+$/g, "");
    if (text.trim().length === 0) continue;
    const lines = text.split("\n");
    if (lines.every(line => BULLET.test(line))) {
      blocks.push({ kind: "bullets", items: lines.map(line => line.replace(BULLET, "$1")) });
    } else if (lines.every(line => NUMBERED.test(line))) {
      blocks.push({ kind: "numbered", start: Number(NUMBERED.exec(lines[0])![1]), items: lines.map(line => line.replace(NUMBERED, "$2")) });
    } else {
      blocks.push({ kind: "paragraph", text });
    }
  }
  return blocks;
}

function renderBlock(block: PluginQuestionBlock, index: number): ReactNode {
  if (block.kind === "bullets") return <ul key={index}>{block.items.map((item, i) => <li key={i}>{item}</li>)}</ul>;
  if (block.kind === "numbered") return <ol key={index} start={block.start}>{block.items.map((item, i) => <li key={i}>{item}</li>)}</ol>;
  return <p key={index}>{block.text}</p>;
}

/**
 * A plugin's question with one to three buttons (dialogs.ask). The native dialog host renders it in
 * its own document-owned window; the browser build renders the same form in an in-page modal
 * (PluginQuestionDialog). Focus starts on the primary button (the first button when none is primary).
 * Escape (on key release), Cmd+. (macOS) and Cmd/Ctrl+W dismiss it only while it is dismissible;
 * otherwise they are swallowed so the document does not act on them either.
 */
export function PluginQuestionForm({ data, onReady, onChoose, onDismiss, busy = false, error, scope = "window",
  platform = detectDesktopShortcutPlatform() }: {
  data: PluginQuestionSnapshot;
  onReady?(element: HTMLElement): void;
  onChoose(buttonId: string): void;
  onDismiss(): void;
  busy?: boolean;
  error?: string;
  /** "window": the form owns its native window's keyboard. "form": only keys aimed at the form (in-page modal). */
  scope?: "window" | "form";
  platform?: ShortcutPlatform;
}) {
  const root = useDialogContentReady<HTMLElement>(onReady);
  const escapePressed = useRef(false);
  const titleId = useId();
  const messageId = useId();
  const attributionId = useId();
  const dismissRef = useRef<() => void>(() => undefined);
  dismissRef.current = () => { if (data.dismissible) onDismiss(); };
  const primaryIndex = Math.max(0, data.buttons.findIndex(button => button.primary === true));

  useEffect(() => {
    const element = root.current;
    const target: EventTarget | null | undefined = scope === "window" ? element?.ownerDocument.defaultView : element;
    if (!element || !target) return;
    const consume = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      const modifier = platform === "macos" ? event.metaKey : event.ctrlKey;
      if (event.key === "Escape") {
        consume(event);
        escapePressed.current ||= !event.repeat;
      } else if (platform === "macos" && event.key === "." && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        consume(event);
        if (!event.repeat) dismissRef.current();
      } else if (modifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "w") {
        consume(event);
        if (!event.repeat) dismissRef.current();
      }
    };
    // Dismiss on release so Escape's auto-repeat stays inside this dialog until the key comes up.
    const keyup = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !escapePressed.current) return;
      consume(event);
      escapePressed.current = false;
      dismissRef.current();
    };
    const view = element.ownerDocument.defaultView;
    const blur = () => { escapePressed.current = false; };
    target.addEventListener("keydown", keydown as EventListener, true);
    target.addEventListener("keyup", keyup as EventListener, true);
    view?.addEventListener("blur", blur);
    return () => {
      target.removeEventListener("keydown", keydown as EventListener, true);
      target.removeEventListener("keyup", keyup as EventListener, true);
      view?.removeEventListener("blur", blur);
    };
  }, [platform, root, scope]);

  return <section ref={root} role="dialog"
    className={scope === "window" ? "plugin-question-form plugin-text-prompt-native cd-dialog-fit" : "plugin-prompt-dialog plugin-question-form"}
    aria-modal={scope === "form" ? true : undefined} aria-labelledby={titleId} aria-describedby={`${messageId} ${attributionId}`} aria-busy={busy}>
    <div className="cd-dialog-fit-body">
      <header className="plugin-prompt-header">
        <h2 id={titleId}>{data.title}</h2>
        <p id={attributionId}>Requested by {data.pluginName} ({data.pluginId})</p>
      </header>
      <div className="plugin-prompt-body">
        <div id={messageId} className="plugin-question-message">{pluginQuestionBlocks(data.message).map(renderBlock)}</div>
        {error ? <p role="alert">{error}</p> : null}
      </div>
    </div>
    <footer className="plugin-prompt-actions cd-dialog-fit-footer">
      {data.buttons.map((button, index) =>
        <button key={button.id} type="button" data-button-id={button.id}
          className={button.primary ? "plugin-manager-button plugin-question-primary" : "plugin-manager-button"}
          autoFocus={index === primaryIndex} disabled={busy} onClick={() => onChoose(button.id)}>{button.label}</button>)}
    </footer>
  </section>;
}
