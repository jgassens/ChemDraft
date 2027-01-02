// Reads the CLI's `--config` overlays for the build scripts that must know a nightly build.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const NIGHTLY_IDENTIFIER = "org.chemdraft.desktop.nightly";

/** The nightly overlay's Info.plist path (macOS) when `args` build a nightly, else undefined. */
export function nightlyOverlay(args, appDir) {
  let identifier;
  let infoPlist;
  const end = args.indexOf("--");
  const options = end < 0 ? args : args.slice(0, end);
  options.forEach((arg, index) => {
    const value = arg === "--config" || arg === "-c" ? options[index + 1]
      : arg.startsWith("--config=") ? arg.slice("--config=".length) : undefined;
    if (value === undefined) return;
    let config;
    try {
      config = JSON.parse(value.trim().startsWith("{") ? value : readFileSync(resolve(appDir, value), "utf8"));
    } catch {
      return; // Tauri reports an unreadable config itself.
    }
    identifier = config?.identifier ?? identifier;
    infoPlist = config?.bundle?.macOS?.infoPlist ?? infoPlist;
  });
  if (identifier !== NIGHTLY_IDENTIFIER) return undefined;
  return { infoPlist: infoPlist === undefined ? undefined : resolve(appDir, "src-tauri", infoPlist) };
}
