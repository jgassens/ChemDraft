import { useDialogContentReady } from "./dialogContentFit";
import { useEffect, useId, useRef } from "react";
import { detectDialogPlatform, type DialogPlatform, type ToolInstallAction, type ToolInstallSnapshot } from "./dialogProtocol";

const formatBytes = (bytes: number) => bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;

export function ToolInstallForm({ snapshot, onAction, onReady, busy = false, error, platform = detectDialogPlatform() }: {
  onReady?(element: HTMLElement): void;
  snapshot: ToolInstallSnapshot; onAction(action: ToolInstallAction): void;
  busy?: boolean; error?: string; platform?: DialogPlatform;
}) {
  const root = useDialogContentReady<HTMLElement>(onReady);
  const close = useRef<HTMLButtonElement>(null);
  const heading = useId();
  useEffect(() => { close.current?.focus(); }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" || ((platform === "macos" ? event.metaKey : event.ctrlKey) && event.key.toLowerCase() === "w")) {
        event.preventDefault(); event.stopPropagation(); onAction("close");
      }
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [onAction, platform]);
  const { state } = snapshot;
  const needsDownload = snapshot.requiredDiskBytes > 0 && state.status !== "installed";
  const intent = snapshot.intent ?? (needsDownload ? "download" : "use");
  const consent = state.status === "consent";
  return <section ref={root} className={`cd-dialog-fit cd-install-form${consent ? " cd-install-consent" : ""}`} role="dialog" aria-label={snapshot.title} aria-describedby={consent ? heading : undefined} style={{ padding: 20, boxSizing: "border-box" }}>
    <div className="cd-dialog-fit-body">
    <h2 id={consent ? heading : undefined}>{consent ? `Allow ${snapshot.pluginName} to ${intent === "update" ? "update and use" : intent === "download" ? "download and use" : "use"} ${snapshot.toolName}?`
      : intent === "update" ? `Update ${snapshot.toolName}` : snapshot.toolName}</h2>
    <p>Requested by {snapshot.pluginName} ({snapshot.pluginId})</p>
    {state.status === "notInstalled" ? <p>Download from {snapshot.publisher}: version {snapshot.version}, from {snapshot.downloadHost}, {formatBytes(snapshot.downloadBytes)}.</p> : null}
    {consent ? snapshot.disclosure.split("\n\n").map(paragraph => <p key={paragraph}>{paragraph}</p>) : <p>{snapshot.disclosure}</p>}
    {needsDownload ? <p>Needs about {formatBytes(snapshot.requiredDiskBytes)} free while installing. {snapshot.freeDiskBytes === null ? "Free space on this disk: unknown." : `Free now: ${formatBytes(snapshot.freeDiskBytes)}.`}</p> : null}
    {state.status === "installing" ? <div role="status"><p>{state.phase}</p>
      {state.bytesTotal !== undefined ? <progress aria-label="Tool installation" max={state.bytesTotal} value={Math.min(state.bytesDone ?? 0, state.bytesTotal)} /> : null}
      {state.bytesDone !== undefined || state.bytesTotal !== undefined ? <p>{(state.bytesDone ?? 0).toLocaleString()} of {(state.bytesTotal ?? 0).toLocaleString()} bytes</p> : null}
    </div> : null}
    {state.status === "installed" ? <p role="status">{snapshot.toolName} is installed.</p> : null}
    {state.status === "failed" ? <p role="alert">{state.message}</p> : null}
    {state.status === "broken" ? <p role="alert">{state.detail}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    </div>
    <div className="cd-page-size-buttons cd-dialog-fit-footer">
      {snapshot.buttons.includes("install") ? <button type="button" disabled={busy} onClick={() => onAction("install")}>{intent === "update" ? "Update" : "Install"}</button> : null}
      {snapshot.buttons.includes("allow") ? <button type="button" disabled={busy} onClick={() => onAction("allow")}>{intent === "update" ? "Update" : "Allow"}</button> : null}
      {snapshot.buttons.includes("cancelInstall") ? <button type="button" onClick={() => onAction("cancelInstall")}>Cancel installation</button> : null}
      <button ref={close} type="button" onClick={() => onAction("close")}>{consent ? "Don't Allow" : "Close"}</button>
    </div>
  </section>;
}
