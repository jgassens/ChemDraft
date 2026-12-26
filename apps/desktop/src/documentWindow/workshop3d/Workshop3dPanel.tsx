import type { Model3dSettings, Model3dShow } from "@chemdraft/chem-core";
import {
  useCallback, useEffect, useReducer, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent
} from "react";
import { detectDesktopShortcutPlatform } from "../../keyboardShortcuts";
import { DRAW_MODEL3D_VIEW_LABEL } from "../../model3d/drawViewLabel";
import type { Workshop3dPanelAction, Workshop3dPanelActionInput, Workshop3dPanelTargetState } from "./panelBridge";
import {
  draggedWorkshop3dPanelPlace, firstWorkshop3dPanelPlace, WORKSHOP3D_PANEL_WIDTH, type Workshop3dPanelPoint
} from "./panelPlace";
import { SliderGesture } from "./sliderGesture";
import type { Workshop3dPanelState } from "./useWorkshop3d";

const CHOICES: [
  keyof Model3dSettings, string, readonly (readonly [string, string])[]
][] = [
  ["style", "Style", [["ball-stick", "Ball and stick"], ["stick", "Stick"], ["wireframe", "Wireframe"], ["space-filling", "Space-filling"]]],
  ["look", "Look", [["flat", "Flat"], ["glossy", "Glossy"]]],
  ["hydrogens", "Hydrogens", [["all", "All"], ["polar", "Polar only"], ["none", "None"]]],
  ["atomLabels", "Atom labels", [["none", "None"], ["heteroatoms", "All but carbon and hydrogen"], ["all", "All"]]]
];
const MODES: readonly (readonly [Model3dShow, string])[] = [["2d", "2D"], ["3d", "3D"], ["both", "Both"]];
const OPTION = detectDesktopShortcutPlatform() === "macos" ? "Option" : "Alt";
const NO_LIVE_MODEL = "Choose 3D or Both to change how the model looks.";
/** The panel's own window hides or loses activation, which takes no slider down: what a slider holds is stored. */
export const WORKSHOP3D_PANEL_STORE_EVENT = "workshop3d-panel-store";
/** Numbers a slider's stores within this panel window, so that it knows the document's answer to each. */
let storeSeq = 0;

export interface Workshop3dPanelControlsProps {
  state: Workshop3dPanelTargetState;
  onAction(action: Workshop3dPanelAction): void;
}

/** The same plain-data form renders in the document's browser palette and in the native panel webview. */
export function Workshop3dPanelControls({ state, onAction }: Workshop3dPanelControlsProps) {
  const id = state.selectedId;
  const send = useCallback((action: Workshop3dPanelActionInput) => {
    if (id) onAction({ ...action, tabId: state.tabId, moleculeId: id, opened: state.opened } as Workshop3dPanelAction);
  }, [id, onAction, state.tabId, state.opened]);
  const enabled = state.live.phase !== "2d" && state.live.phase !== "closing" && state.size !== undefined;
  return (
    <div className="workshop3d-body">
      {!id ? <p className="workshop3d-hint">Select a molecule</p> : state.modelStatus === "outdated" || state.modelStatus === "unreadable" ? (
        <>
          <p className="workshop3d-status" role="status">
            {state.modelStatus === "outdated" ? "This 3D model is out of date." : `This 3D model can't be read${state.modelReason ? `: ${state.modelReason}` : "."}`}
          </p>
          <button type="button" className="workshop3d-renew" onClick={() => send({ kind: "renew" })}>Make a new 3D model</button>
          <DrawViewButton reason={state.drawViewReason} onAction={send} />
        </>
      ) : (
        <>
          <ShowSwitch value={state.show} onChange={show => send({ kind: "show", show })} />
          <div className="workshop3d-fields" key={`${state.tabId}:${id}`}>
            {CHOICES.map(([key, title, options]) => (
              <label key={key} className="workshop3d-field">
                <span>{title}</span>
                <select className="native-dialog-panel-select" data-setting={key} value={String(state.settings[key])} disabled={!enabled}
                  onChange={event => send({ kind: "setting", key, value: event.target.value as never })}>
                  {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                </select>
              </label>
            ))}
            <PercentSlider title="Depth fade" setting="depthFade" value={state.settings.depthFade} handled={state.handled}
              opened={state.opened} disabled={!enabled} onAction={send} />
            <PercentSlider title="Perspective" setting="perspective" value={state.settings.perspective} handled={state.handled}
              opened={state.opened} disabled={!enabled} onAction={send} />
            <label className="workshop3d-field">
              <span>Background</span>
              <select className="native-dialog-panel-select" data-setting="background" value={state.settings.background} aria-label="Background" disabled={!enabled}
                onChange={event => send({ kind: "setting", key: "background", value: event.target.value as "none" | "card" })}>
                <option value="none">None</option><option value="card">Card</option>
              </select>
            </label>
            <SizeField size={state.size} enabled={enabled} onAction={send} />
            <DrawViewButton reason={state.drawViewReason} onAction={send} />
            <WorkshopStatus state={state} />
          </div>
        </>
      )}
      <p className="workshop3d-hint">Drag space to turn; drag an atom to pull; corners to resize; {OPTION} to turn from anywhere.</p>
    </div>
  );
}

function DrawViewButton({ reason, onAction }: { reason: string | undefined; onAction(action: Workshop3dPanelActionInput): void }) {
  return (
    <button type="button" className="workshop3d-draw-view" disabled={reason !== undefined} title={reason}
      onClick={() => onAction({ kind: "drawView" })}>{DRAW_MODEL3D_VIEW_LABEL}</button>
  );
}

function ShowSwitch({ value, onChange }: { value: Model3dShow; onChange(show: Model3dShow): void }) {
  const arrows = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + MODES.length) % MODES.length;
    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[role='radio']");
    buttons?.[next]?.focus();
    onChange(MODES[next]![0]);
  };
  return (
    <div className="workshop3d-switch" role="radiogroup" aria-label="Show the molecule as">
      {MODES.map(([show, label], index) => (
        <button key={show} type="button" role="radio" aria-checked={value === show} data-mode={show}
          tabIndex={value === show || (!MODES.some(([mode]) => mode === value) && index === 0) ? 0 : -1}
          className={value === show ? "active" : undefined} onKeyDown={event => arrows(event, index)} onClick={() => onChange(show)}>{label}</button>
      ))}
    </div>
  );
}

/**
 * Previews while a gesture holds it and stores once when that gesture ends, so one drag is one Undo step. Its stores
 * are numbered: the document's state names the last one it dealt with, so the slider never guesses from values.
 */
function PercentSlider({ title, setting, value, handled, opened, disabled, onAction }: {
  title: string; setting: "depthFade" | "perspective"; value: number; handled: number | undefined;
  opened: number | undefined; disabled: boolean; onAction(action: Workshop3dPanelActionInput): void;
}) {
  const gesture = useRef(new SliderGesture());
  /** Moved to and only previewed; `from` is the stored value it started from. */
  const draft = useRef<{ value: number; from: number } | undefined>(undefined);
  /** The last store not answered yet: shown until it is, since the state's value is older. */
  const out = useRef<{ seq: number; value: number } | undefined>(undefined);
  const seen = useRef(opened);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  if (seen.current !== opened) {
    // Opened anew: nothing of a gesture, draft or store from before is kept.
    seen.current = opened;
    gesture.current = new SliderGesture();
    draft.current = out.current = undefined;
  }
  // The browser palette's document answers within the call, and its state carries no number.
  if (out.current && (handled === undefined || handled >= out.current.seq)) out.current = undefined;
  // Another value is stored than the draft started from (Undo, an outside change, a refusal): the next movement starts anew.
  if (!out.current && draft.current && draft.current.from !== value) draft.current = undefined;

  const store = useCallback(() => {
    const moved = draft.current;
    if (!moved) return;
    draft.current = undefined;
    out.current = { seq: ++storeSeq, value: moved.value };
    redraw();
    onAction({ kind: "setting", key: setting, value: moved.value / 100, from: moved.from, seq: out.current.seq });
  }, [onAction, setting]);
  const drop = useCallback(() => { gesture.current.drop(); store(); }, [store]);
  const blurred = useCallback(() => { if (gesture.current.blur()) store(); }, [store]);
  useEffect(() => { if (disabled) drop(); }, [disabled, drop]);
  useEffect(() => {
    const hidden = () => { if (document.hidden) drop(); };
    const listeners: [EventTarget, string, () => void][] = [
      [window, WORKSHOP3D_PANEL_STORE_EVENT, drop], [window, "blur", blurred], [window, "pagehide", drop], [document, "visibilitychange", hidden]
    ];
    for (const [target, type, listener] of listeners) target.addEventListener(type, listener);
    return () => { for (const [target, type, listener] of listeners) target.removeEventListener(type, listener); };
  }, [blurred, drop]);
  const ended = (end: boolean) => { if (end) store(); };
  const percent = draft.current?.value ?? out.current?.value ?? Math.round(value * 100);
  return (
    <label className="workshop3d-field workshop3d-range">
      <span>{title}<b>{percent}%</b></span>
      <input type="range" min={0} max={100} value={percent} data-setting={setting} aria-label={title} disabled={disabled}
        // React's `onChange` hears both `input` and `change`: only a gesture's end stores, never the browser's `change`.
        onChange={event => {
          const next = Number(event.target.value);
          if (next === percent) return;
          const from = draft.current?.from ?? (out.current ? out.current.value / 100 : value);
          draft.current = { value: next, from };
          // Neither pointer nor key holds it: assistive technology, each change its own step.
          if (gesture.current.idle) return store();
          redraw();
          onAction({ kind: "preview", key: setting, value: next / 100, from });
        }}
        onPointerDown={event => {
          if (!gesture.current.press(event)) return;
          // What a lost release or key-up left behind is its own step.
          store();
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* its release or next movement still ends it */ }
        }}
        onPointerMove={event => ended(gesture.current.move(event))}
        onPointerUp={event => ended(gesture.current.letGo(event.pointerId, true))}
        onPointerCancel={event => ended(gesture.current.letGo(event.pointerId, true))}
        onLostPointerCapture={event => ended(gesture.current.letGo(event.pointerId, false))}
        onKeyDown={event => {
          if (event.key === "Escape") drop();
          else gesture.current.keyDown(event.key, !event.ctrlKey && !event.altKey && !event.metaKey);
        }}
        onKeyUp={event => ended(gesture.current.keyUp(event.key))}
        onBlur={blurred} />
    </label>
  );
}

function SizeField({ size, enabled, onAction }: {
  size: number | undefined; enabled: boolean; onAction(action: Workshop3dPanelActionInput): void;
}) {
  const shown = size === undefined ? "" : String(Math.round(size * 100));
  const [draft, setDraft] = useState(shown);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    // Settling sizes and a refused commit leave the model's value, never an unfinished draft.
    if (editing && enabled) return;
    setDraft(shown);
    setEditing(false);
  }, [shown, editing, enabled]);
  const commit = () => {
    if (!editing) return;
    const value = Number(draft);
    if (draft.trim() === "" || !/^\d+(?:\.\d+)?$/.test(draft.trim()) || !Number.isFinite(value) || value < 25 || value > 800) {
      setError("Size is 25 to 800%.");
      setDraft(shown);
      setEditing(false);
      return;
    }
    setError("");
    setEditing(false);
    if (value !== Number(shown)) onAction({ kind: "size", size: value / 100 });
  };
  return (
    <div className="workshop3d-size-block">
      <div className="workshop3d-size-row">
        <label className="workshop3d-field">
          <span>Size</span>
          <span className="workshop3d-size-input"><input type="number" min={25} max={800} step={1} value={draft}
            disabled={!enabled} aria-label="Size in percent" inputMode="decimal"
            onChange={event => { setDraft(event.target.value); setEditing(true); setError(""); }}
            onBlur={commit} onKeyDown={event => {
              if (event.key === "Enter") { event.preventDefault(); commit(); }
              if (event.key === "Escape" && editing) {
                event.preventDefault();
                event.stopPropagation();
                setDraft(shown);
                setEditing(false);
                setError("");
              }
            }} /><span>%</span></span>
        </label>
        <button type="button" className="workshop3d-100" disabled={!enabled}
          onClick={() => { setError(""); if (size !== 1) onAction({ kind: "size", size: 1 }); }}>100%</button>
      </div>
      {error ? <p className="workshop3d-status" role="alert">{error}</p> : null}
    </div>
  );
}

function WorkshopStatus({ state }: { state: Workshop3dPanelState }) {
  const noLiveModel = state.live.phase === "2d" || state.live.phase === "closing" || (state.live.phase === "rest" && state.size === undefined);
  const text = state.live.phase === "preparing" ? "Making the 3D shape…" :
    state.live.phase === "opening" ? "The 3D shape is opening…" :
      state.live.phase === "settling" || state.live.renewing ? "The shape is settling…" :
        state.live.pullRefused ? `Atoms can't be pulled: ${state.live.pullRefused}` :
          state.live.displayOnly ? "This model can be shown but not changed here." : state.status ||
            (noLiveModel && !state.selectToolActive && state.show !== "2d" ? "Choose the Select tool to change how the model looks." :
              noLiveModel ? NO_LIVE_MODEL : "");
  return text ? <p className="workshop3d-status" role="status" data-workshop3d-status="true">{text}</p> : null;
}

export function Workshop3dBrowserPanel({ state, onAction, onClose }: Workshop3dPanelControlsProps & { onClose(): void }) {
  const [place, setPlace] = useState<Workshop3dPanelPoint>(firstWorkshop3dPanelPlace);
  const drag = useRef<{ pointer: number; from: Workshop3dPanelPoint; place: Workshop3dPanelPoint } | undefined>(undefined);
  useEffect(() => {
    const resize = () => setPlace(current => draggedWorkshop3dPanelPlace(current, 0, 0));
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const stop = (event: { stopPropagation(): void }) => event.stopPropagation();
  const end = (event: PointerEvent) => { if (drag.current?.pointer === event.pointerId) drag.current = undefined; };
  return (
    <section className="web-floating-palette workshop3d-panel" aria-label="3D Workshop" data-workshop3d-panel="browser"
      style={{ "--palette-x": `${place.x}px`, "--palette-y": `${place.y}px`, "--palette-width": `${WORKSHOP3D_PANEL_WIDTH}px` } as CSSProperties}
      onPointerDown={stop} onMouseDown={stop} onClick={stop} onDoubleClick={stop} onContextMenu={stop}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}>
      <div className="palette-title" data-palette-title-drag-surface="true"
        onPointerDown={event => {
          if (event.button !== 0 || (event.target as Element).closest("button")) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointer: event.pointerId, from: { x: event.clientX, y: event.clientY }, place };
        }}
        onPointerMove={event => {
          const current = drag.current;
          if (current?.pointer === event.pointerId) setPlace(draggedWorkshop3dPanelPlace(current.place,
            event.clientX - current.from.x, event.clientY - current.from.y));
        }} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
        <button type="button" className="palette-close-button" title="Close" aria-label="Close 3D Workshop" onClick={onClose} />
        <span className="palette-title-label">3D Workshop</span>
      </div>
      <Workshop3dPanelControls state={state} onAction={onAction} />
    </section>
  );
}
