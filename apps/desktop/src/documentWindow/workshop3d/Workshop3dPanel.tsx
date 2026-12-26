import type { Model3dSettings, Model3dShow } from "@chemdraft/chem-core";
import {
  useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent
} from "react";
import { detectDesktopShortcutPlatform } from "../../keyboardShortcuts";
import type { Workshop3dPanelAction } from "./panelBridge";
import {
  draggedWorkshop3dPanelPlace, firstWorkshop3dPanelPlace, WORKSHOP3D_PANEL_WIDTH, type Workshop3dPanelPoint
} from "./panelPlace";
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

export interface Workshop3dPanelControlsProps {
  state: Workshop3dPanelState;
  onAction(action: Workshop3dPanelAction): void;
}

/** The same plain-data form renders in the document's browser palette and in the native panel webview. */
export function Workshop3dPanelControls({ state, onAction }: Workshop3dPanelControlsProps) {
  useEffect(() => () => onAction({ kind: "settingPhase", phase: "end" }), [onAction]);
  const id = state.selectedId;
  return (
    <div className="workshop3d-body">
      {!id ? <p className="workshop3d-hint">Select a molecule</p> : state.modelStatus === "outdated" || state.modelStatus === "unreadable" ? (
        <>
          <p className="workshop3d-status" role="status">
            {state.modelStatus === "outdated" ? "This 3D model is out of date." : `This 3D model can't be read${state.modelReason ? `: ${state.modelReason}` : "."}`}
          </p>
          <button type="button" className="workshop3d-renew" onClick={() => onAction({ kind: "renew" })}>Make a new 3D model</button>
        </>
      ) : (
        <>
          <ShowSwitch value={state.show} onChange={show => onAction({ kind: "show", show })} />
          <div className="workshop3d-fields">
            {CHOICES.map(([key, title, options]) => (
              <label key={key} className="workshop3d-field">
                <span>{title}</span>
                <select data-setting={key} value={String(state.settings[key])}
                  onChange={event => onAction({ kind: "setting", key, value: event.target.value as never })}>
                  {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                </select>
              </label>
            ))}
            <PercentSlider title="Depth fade" setting="depthFade" value={state.settings.depthFade} onAction={onAction} />
            <PercentSlider title="Perspective" setting="perspective" value={state.settings.perspective} onAction={onAction} />
            <label className="workshop3d-field">
              <span>Background</span>
              <select data-setting="background" value={state.settings.background} aria-label="Background"
                onChange={event => onAction({ kind: "setting", key: "background", value: event.target.value as "none" | "card" })}>
                <option value="none">None</option><option value="card">Card</option>
              </select>
            </label>
            <SizeField size={state.size} onAction={onAction} />
            <div data-workshop3d-draw-view-slot="true" />
            <WorkshopStatus state={state} />
          </div>
        </>
      )}
      <p className="workshop3d-hint">Drag space to turn; drag an atom to pull; corners to resize; {OPTION} to turn from anywhere.</p>
    </div>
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

function PercentSlider({ title, setting, value, onAction }: {
  title: string; setting: "depthFade" | "perspective"; value: number; onAction: Workshop3dPanelControlsProps["onAction"];
}) {
  const held = useRef(false);
  const begin = () => {
    if (held.current) return;
    held.current = true;
    onAction({ kind: "settingPhase", phase: "begin" });
  };
  const end = () => {
    if (!held.current) return;
    held.current = false;
    onAction({ kind: "settingPhase", phase: "end" });
  };
  const percent = Math.round(value * 100);
  return (
    <label className="workshop3d-field workshop3d-range">
      <span>{title}<b>{percent}%</b></span>
      <input type="range" min={0} max={100} value={percent} data-setting={setting} aria-label={title}
        onPointerDown={begin} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} onBlur={end}
        onKeyDown={event => { if (event.key.startsWith("Arrow") || event.key === "Home" || event.key === "End") begin(); }}
        onKeyUp={end}
        onChange={event => onAction({ kind: "setting", key: setting, value: Number(event.target.value) / 100 })} />
    </label>
  );
}

function SizeField({ size, onAction }: { size: number | undefined; onAction: Workshop3dPanelControlsProps["onAction"] }) {
  const shown = size === undefined ? "" : String(Math.round(size * 100));
  const [draft, setDraft] = useState(shown);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (!editing) setDraft(shown); }, [shown, editing]);
  const commit = () => {
    const value = Number(draft);
    if (draft.trim() === "" || !/^\d+(?:\.\d+)?$/.test(draft.trim()) || !Number.isFinite(value) || value < 25 || value > 800) {
      setError("Size is 25 to 800%.");
      setDraft(shown);
      setEditing(false);
      return;
    }
    setError("");
    setEditing(false);
    onAction({ kind: "size", size: value / 100 });
  };
  return (
    <div className="workshop3d-size-block">
      <div className="workshop3d-size-row">
        <label className="workshop3d-field">
          <span>Size</span>
          <span className="workshop3d-size-input"><input type="number" min={25} max={800} step={1} value={draft}
            disabled={size === undefined} aria-label="Size in percent" inputMode="decimal"
            onChange={event => { setDraft(event.target.value); setEditing(true); setError(""); }}
            onBlur={commit} onKeyDown={event => {
              if (event.key === "Enter") { event.preventDefault(); commit(); }
              if (event.key === "Escape") { setDraft(shown); setEditing(false); setError(""); }
            }} /><span>%</span></span>
        </label>
        <button type="button" className="workshop3d-100" disabled={size === undefined}
          onClick={() => { setError(""); onAction({ kind: "size", size: 1 }); }}>100%</button>
      </div>
      {error ? <p className="workshop3d-status" role="alert">{error}</p> : null}
    </div>
  );
}

function WorkshopStatus({ state }: { state: Workshop3dPanelState }) {
  const text = state.live.pullRefused ? `Atoms can't be pulled: ${state.live.pullRefused}` :
    state.live.phase === "preparing" ? "Making the 3D shape…" :
      state.live.phase === "opening" ? "The 3D shape is opening…" :
        state.live.phase === "settling" || state.live.renewing ? "The shape is settling…" :
          state.live.displayOnly ? "This model can be shown but not changed here." : state.status;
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
      onPointerDown={stop} onMouseDown={stop} onClick={stop} onDoubleClick={stop} onContextMenu={stop}>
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
