import { useEffect, useState } from "react";
import { DemoPluginLoading } from "./demoPluginLoading";
import { detectUndoKeyHost, webDemoUndoTitles, webDemoVersionText } from "./text";
import { isTextField } from "./undoKeys";
import {
  WEB_DEMO_COMMAND_EVENT, WEB_DEMO_FIRST_OBJECT_EVENT, WEB_DEMO_HISTORY_EVENT, webDemoHistoryState
} from "./useWebDemoHost";

/**
 * Two curved arrows, our own: Undo turns left, Redo turns right. Redo's mirror is a transform on an inner group:
 * Safari ignores a transform attribute on the outer svg element.
 */
export function HistoryIcon({ redo }: { redo: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false" fill="none"
      stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <g transform={redo ? "translate(14 0) scale(-1 1)" : undefined}>
        <path d="M4.5 2.5 2 5l2.5 2.5" />
        <path d="M2.5 5H8a3.5 3.5 0 0 1 0 7H5" />
      </g>
    </svg>
  );
}

const LAST_MENU_TITLE = ".menu-bar .menu-section:last-of-type .menu-section-button";
/** The gap between the last menu title and the buttons. */
const HISTORY_GAP = 8;

/**
 * The left edge for the buttons: the right edge of the app's last menu title plus a small gap, or null while the
 * menu bar is not there. The menu bar belongs to the app's own React root, so it is only read, never changed.
 */
function useHistoryLeft(): number | null {
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    let resizeObserver: ResizeObserver | undefined;
    let mutationObserver: MutationObserver | undefined;
    const observed = new Set<Element>();
    const measure = () => {
      const title = document.querySelector(LAST_MENU_TITLE);
      if (!title) { setLeft(null); return; }
      const next = Math.round(title.getBoundingClientRect().right + HISTORY_GAP);
      setLeft((previous) => (previous === next ? previous : next));
      if (resizeObserver) {
        // The bar and every title: an earlier title that changes width moves the last one.
        const targets = [document.querySelector(".menu-bar"), ...document.querySelectorAll(".menu-bar .menu-section-button")];
        for (const target of targets) {
          if (target && !observed.has(target)) { observed.add(target); resizeObserver.observe(target); }
        }
      }
      if (mutationObserver) { mutationObserver.disconnect(); mutationObserver = undefined; }
    };
    if (typeof ResizeObserver !== "undefined") resizeObserver = new ResizeObserver(measure);
    if (typeof MutationObserver !== "undefined" && !document.querySelector(LAST_MENU_TITLE)) {
      mutationObserver = new MutationObserver(() => { if (document.querySelector(LAST_MENU_TITLE)) measure(); });
      mutationObserver.observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener("resize", measure);
    measure();
    return () => {
      window.removeEventListener("resize", measure);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, []);
  return left;
}

/** Runs the app's own Edit > Undo or Redo, which decides between an open text field and the drawing. */
function runHistory(commandId: "edit.undo" | "edit.redo") {
  window.dispatchEvent(new CustomEvent(WEB_DEMO_COMMAND_EVENT, { detail: { commandId } }));
}

/** A press must not take the focus from the drawing or an open text field. */
const keepFocus = (event: { preventDefault(): void }) => event.preventDefault();

/**
 * The demo's own words, drawn over the menu bar and the tab row: the Undo and Redo buttons right after the last menu
 * title, the rest at the empty right end (webDemo.css). It is not part of the app's layout, so nothing in the app
 * moves.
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
  const historyLeft = useHistoryLeft();
  const titles = webDemoUndoTitles(detectUndoKeyHost());
  const canUndo = history.canUndo || inField;
  const canRedo = history.canRedo || inField;
  return (
    <aside aria-label="Browser demo">
      <div className="web-demo-history-group"
        style={historyLeft === null ? { visibility: "hidden" } : { left: historyLeft }}>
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
      </div>
      <div className="web-demo-menu-row">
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
