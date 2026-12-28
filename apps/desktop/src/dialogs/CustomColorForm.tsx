import { useEffect, useRef, useState } from "react";
import { CMYK_APPROXIMATION_NOTE, hexToRgb, parseCmykColorInput, parseHexColorInput, parseRgbColorInput, rgbToCmyk } from "../customColorSwatches";
import { detectDialogPlatform, type CustomColorSnapshot, type DialogPlatform } from "./dialogProtocol";
import { pickScreenColor, type PickColorOutcome } from "./eyedropper";

type Mode = "Hex" | "RGB" | "CMYK";
function valuesFor(mode: Mode, hex: string): string[] {
  const rgb = hexToRgb(hex)!;
  return mode === "Hex" ? [hex] : mode === "RGB" ? Object.values(rgb).map(String) : Object.values(rgbToCmyk(rgb.r, rgb.g, rgb.b)).map(String);
}

export function CustomColorForm({ initial, onSubmit, onCancel, onClear, onReady, busy = false, error,
  platform = detectDialogPlatform(), pickColor }: {
  initial: CustomColorSnapshot; onSubmit(hex: string): void; onCancel(): void; onClear(): void;
  onReady?(form: HTMLFormElement): void; busy?: boolean; error?: string; platform?: DialogPlatform;
  pickColor?(signal: AbortSignal): Promise<PickColorOutcome>;
}) {
  const form = useRef<HTMLFormElement>(null);
  const eyedropper = useRef<HTMLButtonElement>(null);
  const submitting = useRef(false);
  const composing = useRef(false);
  const activePick = useRef<{ abort: AbortController } | null>(null);
  const closeRequested = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("Hex");
  const [values, setValues] = useState([initial.color ?? "#111111"]);
  const parsed = mode === "Hex" ? parseHexColorInput(values[0]) : mode === "RGB" ? parseRgbColorInput(values[0], values[1], values[2])
    : parseCmykColorInput(values[0], values[1], values[2], values[3]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (closeTimer.current !== null) clearTimeout(closeTimer.current);
      activePick.current?.abort.abort();
      activePick.current = null;
    };
  }, []);
  useEffect(() => { if (!busy) submitting.current = false; }, [busy, error]);
  useEffect(() => {
    if (form.current) onReady?.(form.current);
  }, [onReady, mode, error, pickError, parsed.ok ? "" : parsed.message]);
  const cancelPick = () => {
    if (!activePick.current) return false;
    activePick.current.abort.abort();
    activePick.current = null;
    setPicking(false);
    eyedropper.current?.focus();
    return true;
  };
  const finishClose = () => {
    if (!mounted.current) return;
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
    closeRequested.current = false;
    activePick.current = null;
    setPicking(false);
    onCancel();
  };
  const cancel = () => {
    const current = activePick.current;
    if (platform === "windows" && current) {
      if (closeRequested.current) return;
      closeRequested.current = true;
      current.abort.abort();
      closeTimer.current = setTimeout(finishClose, 2000);
      return;
    }
    cancelPick();
    onCancel();
  };
  const labels = mode === "Hex" ? ["Hex color"] : mode === "RGB" ? ["Red", "Green", "Blue"] : ["Cyan", "Magenta", "Yellow", "Black"];
  return <form ref={form} className="cd-page-size-form cd-dialog-fit cd-custom-color-form" aria-label="Custom Color" aria-busy={busy || picking}
    onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
    onKeyDown={event => {
      if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
      const modifier = platform === "macos" ? event.metaKey : event.ctrlKey;
      if (event.key === "Escape" || modifier && event.key.toLowerCase() === "w") {
        event.preventDefault(); event.stopPropagation();
        if (event.key === "Escape" && activePick.current && platform !== "windows") return;
        cancel();
      }
      if (event.key === "F5" || modifier && event.key.toLowerCase() === "r") event.preventDefault();
    }} onSubmit={event => { event.preventDefault(); if (!parsed.ok || busy || picking || activePick.current || submitting.current || composing.current) return; submitting.current = true; onSubmit(parsed.hex); }}>
    <div className="cd-dialog-fit-body"><h2>Custom Color {initial.swatch}, Slot {initial.slot}</h2>
      <label>Color mode<select className="native-dialog-panel-select" autoFocus value={mode} disabled={busy || picking} onChange={event => {
        if (!parsed.ok) return;
        const next = event.target.value as Mode; setMode(next); setValues(valuesFor(next, parsed.hex));
      }}>{(["Hex", "RGB", "CMYK"] as const).map(value => <option key={value}>{value}</option>)}</select></label>
      <div className="cd-page-size-fields">{labels.map((label, index) => <label key={label}>{label}<input type="text" inputMode={mode === "Hex" ? "text" : "decimal"}
        value={values[index]} disabled={busy || picking} aria-invalid={!parsed.ok} aria-describedby="custom-color-error" onChange={event => {
          setValues(current => current.map((value, i) => i === index ? event.target.value : value));
        }} /></label>)}</div>
      <div className="custom-color-preview" role="img" aria-label={`Color preview: ${parsed.ok ? parsed.hex : "invalid color"}`}
        style={{ backgroundColor: parsed.ok ? parsed.hex : "transparent" }} />
      <button ref={eyedropper} type="button" disabled={busy} aria-busy={picking} onClick={() => {
        if (busy || activePick.current || submitting.current) return;
        const abort = new AbortController();
        const current = { abort };
        activePick.current = current;
        setPicking(true); setPickError(null);
        const modeAtPick = mode;
        let request: Promise<PickColorOutcome>;
        try { request = (pickColor ?? (signal => pickScreenColor({ platform, signal })))(abort.signal); }
        catch { request = Promise.resolve({ status: "failed", message: "The system color picker could not be opened." }); }
        void request.then(outcome => {
          if (!mounted.current || activePick.current !== current) return;
          if (closeTimer.current !== null) clearTimeout(closeTimer.current);
          closeTimer.current = null;
          activePick.current = null;
          setPicking(false);
          if (closeRequested.current) { finishClose(); return; }
          eyedropper.current?.focus();
          if (outcome.status === "picked") setValues(valuesFor(modeAtPick, outcome.hex));
          else if (outcome.status === "failed") setPickError(outcome.message);
        }, () => {
          if (!mounted.current || activePick.current !== current) return;
          if (closeTimer.current !== null) clearTimeout(closeTimer.current);
          closeTimer.current = null;
          activePick.current = null;
          setPicking(false);
          if (closeRequested.current) { finishClose(); return; }
          eyedropper.current?.focus();
          setPickError("The system color picker could not be opened.");
        });
      }}>{picking ? "Picking…" : "Eyedropper"}</button>
      {pickError !== null && <p role="alert">{pickError}</p>}
      {mode === "CMYK" && <p>{CMYK_APPROXIMATION_NOTE}</p>}
      <p id="custom-color-error" role="status">{error ?? (!parsed.ok ? parsed.message : "")}</p>
    </div><div className="cd-page-size-buttons cd-dialog-fit-footer">
      {initial.color !== null && <button type="button" disabled={busy || picking} onClick={() => { if (submitting.current || activePick.current) return; submitting.current = true; onClear(); }}>Clear</button>}
      <button type="button" onClick={cancel}>Cancel</button><button type="submit" disabled={!parsed.ok || busy || picking}>OK</button>
    </div>
  </form>;
}
