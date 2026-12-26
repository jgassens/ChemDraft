import { useEffect, useState } from "react";
import { DemoPluginLoading } from "./demoPluginLoading";
import { detectUndoKeyHost, webDemoUndoTitles, webDemoVersionText } from "./text";
import { isTextField } from "./undoKeys";
import {
  WEB_DEMO_COMMAND_EVENT, WEB_DEMO_FIRST_OBJECT_EVENT, WEB_DEMO_HISTORY_EVENT, webDemoHistoryState
} from "./useWebDemoHost";

/** Two curved arrows, our own: Undo turns left, Redo turns right. */
function HistoryIcon({ redo }: { redo: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false" fill="none"
      stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
      transform={redo ? "scale(-1 1)" : undefined}>
      <path d="M4.5 2.5 2 5l2.5 2.5" />
      <path d="M2.5 5H8a3.5 3.5 0 0 1 0 7H5" />
    </svg>
  );
}

/** Runs the app's own Edit > Undo or Redo, which decides between an open text field and the drawing. */
function runHistory(commandId: "edit.undo" | "edit.redo") {
  window.dispatchEvent(new CustomEvent(WEB_DEMO_COMMAND_EVENT, { detail: { commandId } }));
}

/** A press must not take the focus from the drawing or an open text field. */
const keepFocus = (event: { preventDefault(): void }) => event.preventDefault();

/**
 * The demo's own words, drawn over the empty right end of the menu bar and of the tab row
 * (webDemo.css). It is not part of the app's layout, so nothing in the app moves.
 */
export function DemoBar({ version }: { version: string }) {
  // Shown until the first object is on the page; never again in this visit.
  const [hint, setHint] = useState(true);
  useEffect(() => {
    const hide = () => setHint(false);
    window.addEventListener(WEB_DEMO_FIRST_OBJECT_EVENT, hide);
    return () => window.removeEventListener(WEB_DEMO_FIRST_OBJECT_EVENT, hide);
  }, []);
  const [history, setHistory] = useState(webDemoHistoryState);
  useEffect(() => {
    const read = () => setHistory(webDemoHistoryState());
    window.addEventListener(WEB_DEMO_HISTORY_EVENT, read);
    // A bar that mounted after the app's first state still gets it.
    read();
    return () => window.removeEventListener(WEB_DEMO_HISTORY_EVENT, read);
  }, []);
  // A text field has its own undo, which edit.undo reaches, so the buttons are on while one has the focus.
  const [inField, setInField] = useState(() => isTextField(document.activeElement ?? undefined));
  useEffect(() => {
    const follow = (event: FocusEvent) => {
      // On focusout the element that is leaving is the target; the one that gets the focus next is relatedTarget.
      setInField(isTextField((event.type === "focusout" ? event.relatedTarget : event.target) ?? undefined));
    };
    document.addEventListener("focusin", follow);
    document.addEventListener("focusout", follow);
    return () => {
      document.removeEventListener("focusin", follow);
      document.removeEventListener("focusout", follow);
    };
  }, []);
  const titles = webDemoUndoTitles(detectUndoKeyHost());
  const canUndo = history.canUndo || inField;
  const canRedo = history.canRedo || inField;
  return (
    <aside aria-label="Browser demo">
      <div className="web-demo-menu-row">
        <button type="button" className="web-demo-history" aria-label="Undo" title={titles.undo}
          aria-disabled={canUndo ? undefined : "true"} onPointerDown={keepFocus} onMouseDown={keepFocus}
          onClick={() => { if (canUndo) runHistory("edit.undo"); }}>
          <HistoryIcon redo={false} />
        </button>
        <button type="button" className="web-demo-history" aria-label="Redo" title={titles.redo}
          aria-disabled={canRedo ? undefined : "true"} onPointerDown={keepFocus} onMouseDown={keepFocus}
          onClick={() => { if (canRedo) runHistory("edit.redo"); }}>
          <HistoryIcon redo />
        </button>
        <span className="web-demo-version">Browser demo · {webDemoVersionText(version)}</span>
        <a className="web-demo-download" href="/" target="_blank" rel="noopener">Download the app</a>
      </div>
      <div className="web-demo-tab-row">
        {hint ? <span className="web-demo-hint">Paste a SMILES such as CCO, or pick a ring and click the page.</span> : null}
        <span className="web-demo-privacy">Your drawings stay on your computer.</span>
      </div>
      <DemoPluginLoading />
    </aside>
  );
}
