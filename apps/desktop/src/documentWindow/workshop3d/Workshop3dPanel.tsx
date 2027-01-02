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
  ["atomLabels", "Atom labels", [["none", "None"], ["heteroatoms", "All but carbon and hydrogen"], ["all", "All"]]],
  ["chargeHalo", "Charge halo", [["on", "On"], ["off", "Off"]]]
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
                <select className="native-dialog-panel-select" data-setting={key} value={String(state.settings[key] ?? "on")} disabled={!enabled}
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
            {state.shapeNote ? <p className="workshop3d-hint" data-workshop3d-note="true">{state.shapeNote}</p> : null}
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
          className={value === show ? "active" : undefined} onKeyDown={event => arrows(event, index)}
          onClick={event => {
            onChange(show);
            // A pointer's choice gives the keyboard back, so the next arrow moves the drawing (Enter and Space give 0).
            if (event.detail > 0) event.currentTarget.blur();
          }}>{label}</button>
      ))}
    </div>
  );
}

/**
 * Previews while a gesture holds it and stores once when that gesture ends, so one drag is one Undo step. Its stores
 * are numbered: the document's state names the last one it dealt with, so the slider never guesses from values.
 *
 * The range input keeps its own drag: pointer capture on it stops WebKit (macOS and WebKitGTK) from moving the thumb.
 * While a pointer holds it, the window is listened to instead, so that a release beside it or outside the panel ends
 * the gesture.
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
  /** Takes off the window's listeners of the pointer that holds the slider. */
  const following = useRef<(() => void) | undefined>(undefined);
  /** A press that is to give the slider the keyboard once the browser's own handling of it is done. */
  const keyboard = useRef<{ input: HTMLInputElement; before: Element | null; timer?: ReturnType<typeof setTimeout> } | undefined>(undefined);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  if (seen.current !== opened) {
    // Opened anew: nothing of a gesture, draft or store from before is kept. Listeners of the old gesture see it gone.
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
  const storeRef = useRef(store);
  storeRef.current = store;
  const unfollow = useCallback(() => {
    following.current?.();
    following.current = undefined;
  }, []);
  const forgetKeyboard = useCallback(() => {
    clearTimeout(keyboard.current?.timer);
    keyboard.current = undefined;
  }, []);
  /**
   * WebKit focuses no range input on a press, and the key would go to the page as a shortcut (the molecule moves).
   * After the browser's own handling of the press or release, which may itself put the focus on `body`, the slider
   * takes it, unless the panel closed, another control was pressed, or something else has taken the focus since.
   */
  const giveKeyboard = useCallback((last: boolean) => {
    const pending = keyboard.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      pending.timer = undefined;
      if (keyboard.current !== pending) return;
      if (last) keyboard.current = undefined;
      const { input, before } = pending;
      const active = document.activeElement;
      if (!input.isConnected || input.disabled || document.hidden || active === input) return;
      if (active && active !== document.body && active !== document.documentElement && active !== before) return;
      input.focus({ preventScroll: true });
    }, 0);
  }, []);
  /** Whatever ends a gesture: the window's listeners go with the pointer that held it. */
  const ended = useCallback((end: boolean) => {
    if (gesture.current.pointer === undefined) unfollow();
    if (end) storeRef.current();
  }, [unfollow]);
  const drop = useCallback(() => {
    gesture.current.drop();
    forgetKeyboard();
    ended(true);
  }, [ended, forgetKeyboard]);
  const blurred = useCallback(() => { ended(gesture.current.blur()); }, [ended]);
  /** Listens on the window, in the capture phase, while a pointer holds the slider: its release may come anywhere. */
  const follow = useCallback((input: HTMLInputElement) => {
    if (following.current || gesture.current.pointer === undefined) return;
    const held = gesture.current;
    /** False once the panel was opened anew: that gesture is gone, and so are these listeners. */
    const current = () => {
      if (gesture.current === held) return true;
      unfollow();
      return false;
    };
    const move = (event: globalThis.PointerEvent) => { if (current()) ended(held.move(event)); };
    const up = (event: globalThis.PointerEvent) => {
      if (!current()) return;
      const end = held.letGo(event.pointerId);
      if (end) giveKeyboard(true);
      ended(end);
    };
    // A press elsewhere: another control has the keyboard, and a new primary press means the old release was lost.
    const press = (event: globalThis.PointerEvent) => {
      if (!current() || event.target === input) return;
      forgetKeyboard();
      if (!event.isPrimary) return;
      held.drop();
      ended(true);
    };
    const listeners: [string, (event: globalThis.PointerEvent) => void][] = [
      ["pointermove", move], ["pointerup", up], ["pointercancel", up], ["pointerdown", press]
    ];
    for (const [type, listener] of listeners) window.addEventListener(type, listener as EventListener, true);
    following.current = () => {
      for (const [type, listener] of listeners) window.removeEventListener(type, listener as EventListener, true);
    };
  }, [ended, forgetKeyboard, giveKeyboard, unfollow]);
  useEffect(() => { if (disabled) drop(); }, [disabled, drop]);
  useEffect(() => {
    const hidden = () => { if (document.hidden) drop(); };
    const listeners: [EventTarget, string, () => void][] = [
      [window, WORKSHOP3D_PANEL_STORE_EVENT, drop], [window, "blur", blurred], [window, "pagehide", drop], [document, "visibilitychange", hidden]
    ];
    for (const [target, type, listener] of listeners) target.addEventListener(type, listener);
    return () => { for (const [target, type, listener] of listeners) target.removeEventListener(type, listener); };
  }, [blurred, drop]);
  // Taken down (the browser palette closed, the panel's page left): nothing listens or waits any more.
  useEffect(() => () => { unfollow(); forgetKeyboard(); }, [forgetKeyboard, unfollow]);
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
          unfollow();
          follow(event.currentTarget);
          keyboard.current = { input: event.currentTarget, before: document.activeElement };
          giveKeyboard(false);
        }}
        // A pointer that moves on with its button down while nothing holds takes the slider (`SliderGesture.move`).
        onPointerMove={event => {
          if (following.current) return;
          ended(gesture.current.move(event));
          follow(event.currentTarget);
        }}
        onLostPointerCapture={event => ended(gesture.current.letGo(event.pointerId))}
        onKeyDown={event => {
          if (event.key === "Escape") drop();
          else ended(gesture.current.keyDown(event.key, !event.ctrlKey && !event.altKey && !event.metaKey));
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
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => scrollPanelByWheel(box.current!), []);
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
          <span className="workshop3d-size-input"><input ref={box} type="number" min={25} max={800} step={1} value={draft}
            disabled={!enabled} aria-label="Size in percent" inputMode="decimal"
            onChange={event => { setDraft(event.target.value); setEditing(true); setError(""); }}
            onBlur={commit} onKeyDown={event => {
              // Return ends the edit, and the blur commits it once: the keyboard goes back to the drawing. The palettes' own release
              // (`data-palette-return-releases`) is installed only by their windows, and neither this panel nor the page has it.
              if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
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

/**
 * WebView2 and browsers step a focused number box by the wheel; here it scrolls the panel, as everywhere else in it.
 * Attached by hand, since React's `onWheel` is passive and cannot prevent the step. Returns what takes it off again.
 */
function scrollPanelByWheel(box: HTMLInputElement): () => void {
  const wheel = (event: WheelEvent) => {
    // Without the keyboard the box steps nothing, and the browser's own scrolling is left alone.
    if (document.activeElement !== box) return;
    // A scroll already under way can't be canceled: the browser scrolls it, so adding ours would scroll twice.
    if (!event.cancelable) return;
    event.preventDefault();
    // A trackpad pinch arrives as a wheel with Ctrl: it scrolls nothing.
    if (event.ctrlKey) return;
    // The native window's content scrolls; in the browser panel its body does.
    const panel = box.closest<HTMLElement>(".workshop3d-native-content") ?? box.closest<HTMLElement>(".workshop3d-body");
    if (!panel) return;
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 :
      event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? panel.clientHeight : 1;
    panel.scrollTop += event.deltaY * unit;
  };
  box.addEventListener("wheel", wheel, { passive: false });
  return () => box.removeEventListener("wheel", wheel);
}

function WorkshopStatus({ state }: { state: Workshop3dPanelState }) {
  const noLiveModel = state.live.phase === "2d" || state.live.phase === "closing" || (state.live.phase === "rest" && state.size === undefined);
  const text = state.live.phase === "preparing" ? "Making the 3D shape…" :
    state.live.phase === "opening" ? "The 3D shape is opening…" :
      state.live.phase === "settling" || state.live.renewing ? "The shape is settling…" :
        // What matters first: the rest of the message may wrap at the panel's bottom.
        state.live.pullRefused ? `Atoms can't be pulled. Dragging turns the model. ${asSentence(state.live.pullRefused)}` :
          state.live.displayOnly ? "This model can be shown but not changed here." : state.status ||
            (noLiveModel && !state.selectToolActive && state.show !== "2d" ? "Choose the Select tool to change how the model looks." :
              noLiveModel ? NO_LIVE_MODEL : "");
  return text ? <p className="workshop3d-status" role="status" data-workshop3d-status="true">{text}</p> : null;
}

/** A reason given as a clause ("the 3D engine stopped"), as a sentence of its own: a capital first, one full stop last. */
function asSentence(reason: string): string {
  const text = reason.trim().replace(/[.\s]+$/, "");
  return text ? `${text[0]!.toUpperCase()}${text.slice(1)}.` : "";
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
