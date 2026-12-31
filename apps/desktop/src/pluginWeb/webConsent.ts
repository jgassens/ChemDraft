import type { ToolInstallSnapshot } from "../dialogs/dialogProtocol";

/** What the permission question names of a service, as `plugin_web_describe` gave them. */
export interface WebConsentTarget { label: string; host: string }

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

/** The permission question for a plugin's web access, in the shape of the programs' question (one dialog for both). */
export function webConsentSnapshot(plugin: { id: string; name: string }, service: WebConsentTarget): ToolInstallSnapshot {
  const label = clamp(withoutFormat(service.label), 80);
  const host = clamp(service.host, 260);
  const who = clamp(withoutFormat(plugin.name), 128);
  return {
    intent: "use",
    title: clamp(`${label} for ${who}`, 256),
    toolName: label, publisher: clamp(host, 80), version: "Web access", downloadHost: clamp(host, 128), downloadBytes: 0,
    pluginName: who, pluginId: clamp(plugin.id, 256),
    // Blank lines part the paragraphs of the permission question.
    disclosure: clamp(`${who} asks to contact ${host}.\n\nIt can send your requests, what is on the page (including any ` +
      "unpublished structures) and the files you add to it.\n\nYou can take this back in Plugin Manager.", 1024),
    requiredDiskBytes: 0, freeDiskBytes: null, state: { status: "consent" }, buttons: ["allow", "close"]
  };
}
