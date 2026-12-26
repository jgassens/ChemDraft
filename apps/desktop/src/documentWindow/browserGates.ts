import { WEB_DEMO } from "../webDemo/flag";

export function shouldEnableArtTransformQaLayer(): boolean {
  if (WEB_DEMO) return false;
  if (typeof window === "undefined") {
    return false;
  }

  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get("artQa") === "0" || params.get("chemdraftArtQa") === "0") {
      return false;
    }
    return params.get("artQa") === "1" ||
      params.get("chemdraftArtQa") === "1" ||
      params.get("agentBridge") === "1" ||
      params.get("chemdraftAgentBridge") === "1" ||
      window.localStorage.getItem("chemdraft.artTransformQa") === "enabled";
  } catch {
    return false;
  }
}

export function shouldEnableArtStyleQaLayer(): boolean {
  if (WEB_DEMO) return false;
  if (typeof window === "undefined") {
    return false;
  }

  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get("artStyleQa") === "0" || params.get("chemdraftArtStyleQa") === "0") {
      return false;
    }
    return params.get("artStyleQa") === "1" ||
      params.get("chemdraftArtStyleQa") === "1" ||
      window.localStorage.getItem("chemdraft.artStyleQa") === "enabled";
  } catch {
    return false;
  }
}

/**
 * The browser demo keeps the old window until it is taken out everywhere. Otherwise it is for tests and
 * development builds only: the build replaces `DEV`, so a released app has no way to it.
 */
export function shouldUseLegacyInteractive3dWorkspace(): boolean {
  if (WEB_DEMO) return true;
  if (!import.meta.env.DEV || typeof window === "undefined") return false;
  try {
    return new URLSearchParams(window.location.search).get("legacyInteractive3d") === "1" ||
      window.localStorage.getItem("chemdraft.legacyInteractive3d") === "enabled";
  } catch {
    return false;
  }
}

export function openBrowserUtilityWindow(windowKind: string, section = ""): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  const url = new URL(window.location.href);
  url.searchParams.set("window", windowKind);
  url.hash = section;
  const opened = window.open(
    url.toString(),
    `chemdraft-${windowKind}`,
    "popup,width=960,height=720"
  );
  return opened !== null;
}
