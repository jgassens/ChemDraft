import type { ToolInstallSnapshot } from "../dialogs/dialogProtocol";

/**
 * What the permission question names of a service, as `plugin_web_describe` gave them. `pages` is present only for the
 * plugin's first service, whose allowance also lets the plugin open those pages in the browser.
 */
export interface WebConsentTarget { label: string; host: string; pages?: string[] }

/** The disclosure's limit in the dialog, in UTF-16 units. */
const DISCLOSURE_MAX = 1024;
/** The plugin's name is cut to fit the page hosts, but not below this many units (or its own length). */
const MIN_NAME = 16;

/** At most `max` UTF-16 units, the dialog's measure, without splitting a character. */
function clamp(text: string, max: number): string {
  let out = "";
  for (const character of text) {
    if (out.length + character.length > max) break;
    out += character;
  }
  return out;
}

/** The words a plugin supplies, without Unicode format characters (`\p{Cf}`: direction marks, zero-width joiners). */
const withoutFormat = (text: string): string => text.replace(/\p{Cf}/gu, "");

/** `a`, `a and b`, `a, b and c`; `others` hosts left out end the list as `N other sites`. */
function joined(hosts: string[], others: number): string {
  const names = others > 0 ? [...hosts, `${others} other ${others === 1 ? "site" : "sites"}`] : hosts;
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The first paragraph, and the sentence about pages when there are some; hosts are never cut. */
function opening(who: string, host: string, pages: string[]): string {
  const rest = "\n\nIt can send your requests, what is on the page (including any unpublished structures) and the files you add to it." +
    "\n\nYou can take this back in Plugin Manager.";
  const text = (name: string, listed: number) => `${name} asks to contact ${host}.` +
    (pages.length === 0 ? "" : ` It can also open pages of ${joined(pages.slice(0, listed), pages.length - listed)} in your browser.`);
  // The plugin's name gives way first; only when even a short name leaves too little room are page hosts left out.
  for (let listed = pages.length; listed >= 0; listed--) {
    const room = DISCLOSURE_MAX - rest.length - text("", listed).length;
    const name = clamp(who, room);
    if (name.length >= Math.min(who.length, MIN_NAME)) return text(name, listed) + rest;
  }
  return text(clamp(who, MIN_NAME), 0) + rest;
}

/** The permission question for a plugin's web access, in the shape of the programs' question (one dialog for both). */
export function webConsentSnapshot(plugin: { id: string; name: string }, service: WebConsentTarget): ToolInstallSnapshot {
  const host = clamp(service.host, 260);
  // A name that is nothing but format characters shows the host (service) or the id (plugin) instead.
  const label = clamp(withoutFormat(service.label), 80) || clamp(host, 80);
  const who = clamp(withoutFormat(plugin.name), 128) || clamp(plugin.id, 128);
  return {
    intent: "use",
    title: clamp(`${label} for ${who}`, 256),
    toolName: label, publisher: clamp(host, 80), version: "Web access", downloadHost: clamp(host, 128), downloadBytes: 0,
    pluginName: who, pluginId: clamp(plugin.id, 256),
    // Blank lines part the paragraphs of the permission question.
    disclosure: opening(who, host, service.pages ?? []),
    requiredDiskBytes: 0, freeDiskBytes: null, state: { status: "consent" }, buttons: ["allow", "close"]
  };
}
