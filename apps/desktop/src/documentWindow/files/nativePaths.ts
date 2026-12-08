import { basename } from "@tauri-apps/api/path";
import { detectDesktopShortcutPlatform } from "../../keyboardShortcuts";

export function ensureChemDraftFileExtension(path: string): string {
  return /\.(chemdraft|cdxml|cdx)$/i.test(path) ? path : `${path}.chemdraft`;
}

export function ensureExportFileExtension(path: string, extensions: readonly string[]): string {
  if (extensions.length === 0) {
    return path;
  }
  const escapedExtensions = extensions.map((extension) => extension.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const extensionPattern = new RegExp(`\\.(${escapedExtensions.join("|")})$`, "i");
  return extensionPattern.test(path) ? path : `${path}.${extensions[0]}`;
}

export function documentTabPathKey(path: string, platform = detectDesktopShortcutPlatform()): string {
  const key = path.replace(/\\/g, "/");
  return platform === "windows" ? key.toLowerCase() : key;
}

export function nativePathBasename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

export async function resolveNativePathBasename(path: string): Promise<string> {
  return await basename(path).catch(() => undefined) ?? nativePathBasename(path);
}

export function nativePathDirname(path: string): string | undefined {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const separatorIndex = normalized.lastIndexOf("/");
  if (separatorIndex <= 0) {
    return undefined;
  }
  return normalized.slice(0, separatorIndex);
}

export function nativePathJoin(directory: string | undefined, filename: string): string | undefined {
  if (!directory) {
    return undefined;
  }
  return `${directory.replace(/[\\/]+$/, "")}/${filename}`;
}

export function nativePathWithBasename(path: string | undefined, filename: string): string | undefined {
  return nativePathJoin(path ? nativePathDirname(path) : undefined, filename);
}
