import { invoke, isTauri } from "@tauri-apps/api/core";
import { parseHexColorInput } from "../customColorSwatches";
import type { DialogPlatform } from "./dialogProtocol";

export type PickColorOutcome =
  | { status: "picked"; hex: string }
  | { status: "cancelled" }
  | { status: "failed"; message: string };

export interface EyeDropperLike {
  open(options?: { signal?: AbortSignal }): Promise<{ sRGBHex: string }>;
}
export type EyeDropperConstructor = new () => EyeDropperLike;
export type NativePickInvoke = (command: string) => Promise<unknown>;

export function detectEyeDropper(
  scope: { EyeDropper?: EyeDropperConstructor } = globalThis as { EyeDropper?: EyeDropperConstructor },
): EyeDropperConstructor | null {
  return typeof scope.EyeDropper === "function" ? scope.EyeDropper : null;
}

function picked(rawHex: unknown): PickColorOutcome {
  const parsed = typeof rawHex === "string" ? parseHexColorInput(rawHex) : undefined;
  return parsed?.ok
    ? { status: "picked", hex: parsed.hex }
    : { status: "failed", message: "The system color picker returned an unusable color." };
}

function failed(error: unknown): PickColorOutcome {
  const message = typeof error === "string" ? error
    : error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message : "";
  return { status: "failed", message: message.trim() || "The system color picker could not be opened." };
}

async function webOutcome(opened: Promise<{ sRGBHex: string }>): Promise<PickColorOutcome> {
  try {
    return picked((await opened).sRGBHex);
  } catch (error) {
    return error && typeof error === "object" && (error as { name?: unknown }).name === "AbortError"
      ? { status: "cancelled" } : failed(error);
  }
}

async function nativeOutcome(run: NativePickInvoke): Promise<PickColorOutcome> {
  let result: unknown;
  try { result = await run("pick_screen_color"); } catch (error) { return failed(error); }
  if (result && typeof result === "object") {
    const outcome = result as { status?: unknown; hex?: unknown; message?: unknown };
    if (outcome.status === "picked") return picked(outcome.hex);
    if (outcome.status === "cancelled") return { status: "cancelled" };
    if (outcome.status === "failed") return failed(outcome.message);
  }
  return { status: "failed", message: "The system color picker returned an unexpected result." };
}

export interface PickerDeps {
  platform: DialogPlatform;
  eyeDropper?: EyeDropperConstructor | null;
  nativeAvailable?: boolean;
  nativeInvoke?: NativePickInvoke;
  signal?: AbortSignal;
}

export function pickScreenColor(deps: PickerDeps): Promise<PickColorOutcome> {
  if (deps.platform === "windows") {
    const ctor = deps.eyeDropper === undefined ? detectEyeDropper() : deps.eyeDropper;
    if (!ctor) return Promise.resolve({
      status: "failed", message: "This version of Windows' web component has no eyedropper.",
    });
    // Deliberately synchronous in the click handler: WebView2 requires open() before any await.
    try { return webOutcome(new ctor().open({ signal: deps.signal })); }
    catch (error) { return Promise.resolve(failed(error)); }
  }
  if (!(deps.nativeAvailable ?? isTauri())) return Promise.resolve({
    status: "failed", message: "The system color picker is only available in the desktop app.",
  });
  return nativeOutcome(deps.nativeInvoke ?? (command => invoke(command)));
}
