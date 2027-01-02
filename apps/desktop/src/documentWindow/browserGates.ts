import { isNightlyBuild } from "../nightlyBuild";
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
 * The try-out of editing a structure in its live 3D model with the Bond tool. Off unless `?edit3d=1` or localStorage
 * `chemdraft.edit3dTryout` is "enabled"; in a nightly build (`isNightlyBuild`) on unless `?edit3d=0` or the stored
 * setting is "disabled". Never in the web demo. Read once, when the window opens.
 */
export function shouldEnableEdit3dTryout(): boolean {
  if (WEB_DEMO || typeof window === "undefined") return false;
  if (!isNightlyBuild()) {
    try {
      return new URLSearchParams(window.location.search).get("edit3d") === "1" ||
        window.localStorage.getItem("chemdraft.edit3dTryout") === "enabled";
    } catch {
      return false;
    }
  }
  // A nightly is on by itself; only an explicit "off" turns it off, and an unreadable setting is no "off".
  try {
    const address = new URLSearchParams(window.location.search).get("edit3d");
    if (address === "0") return false;
    if (address === "1") return true;
    return window.localStorage.getItem("chemdraft.edit3dTryout") !== "disabled";
  } catch {
    return true;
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
