import { PluginCanvasOverlayContributionSchema, PluginOverlayContentSectionSchema } from "@chemdraft/plugin-api";
import { describe, expect, it } from "vitest";

import { canvasOverlayActionReport, type CanvasOverlayContentSection } from "./pluginCanvasOverlayControls";
import { resolvePluginPanelAction } from "./pluginPanelActions";

const owned = new Set(["plugin.assist.send", "plugin.assist.newChat", "plugin.assist.choose", "plugin.assist.signIn"]);
const overlay = PluginCanvasOverlayContributionSchema.parse({
  id: "overlay.assist.chat", title: "Assistant", icon: "data:image/png;base64,AA==", commandId: "plugin.assist.send",
  prompt: { kind: "prompt", id: "message", commandId: "plugin.assist.send", maxLength: 100 },
  headerActions: [{ id: "new-chat", label: "New chat", icon: "new", commandId: "plugin.assist.newChat" }]
});
const content: CanvasOverlayContentSection[] = [
  PluginOverlayContentSectionSchema.parse({ kind: "card", id: "claude", title: "Claude Code",
    toggle: { id: "use-claude", commandId: "plugin.assist.choose", payload: { provider: "claude" }, checked: false },
    buttons: [{ id: "sign-in", label: "Sign in", commandId: "plugin.assist.signIn" }] }),
  PluginOverlayContentSectionSchema.parse({ kind: "card", id: "codex", title: "Codex",
    toggle: { id: "use-codex", commandId: "plugin.assist.choose", checked: true, disabled: true } }),
  PluginOverlayContentSectionSchema.parse({ kind: "card", id: "foreign", title: "Other",
    buttons: [{ id: "steal", label: "Steal", commandId: "plugin.other.run" }] }),
  PluginOverlayContentSectionSchema.parse({ kind: "card", id: "note", title: "Read only", body: "Nothing to press." })
];
const resolve = (request: { sectionId: string; controlId: string }) => resolvePluginPanelAction(
  canvasOverlayActionReport(overlay, content),
  { ...request, control: "button", panelId: "panel.overlay.input" }, owned);

describe("canvasOverlayActionReport", () => {
  it("resolves header actions as section \"header\"", () => {
    expect(resolve({ sectionId: "header", controlId: "new-chat" })).toEqual({ ok: true, commandId: "plugin.assist.newChat",
      input: { source: "panel", panelId: "panel.overlay.input", sectionId: "header", control: "button", controlId: "new-chat" } });
    expect(resolve({ sectionId: "header", controlId: "missing" })).toEqual({ ok: false, reason: "Unknown action button." });
  });

  it("resolves a card toggle with its payload, and a card button, from the retained content", () => {
    expect(resolve({ sectionId: "claude", controlId: "use-claude" })).toMatchObject({ ok: true, commandId: "plugin.assist.choose",
      input: { sectionId: "claude", control: "button", controlId: "use-claude", payload: { provider: "claude" } } });
    expect(resolve({ sectionId: "claude", controlId: "sign-in" })).toMatchObject({ ok: true, commandId: "plugin.assist.signIn",
      input: { sectionId: "claude", controlId: "sign-in" } });
    expect(resolve({ sectionId: "codex", controlId: "use-codex" })).toEqual({ ok: false, reason: "This action button is disabled." });
  });

  it("refuses foreign commands, cards without controls and a report without header actions", () => {
    expect(resolve({ sectionId: "foreign", controlId: "steal" }))
      .toEqual({ ok: false, reason: "This command is not owned by the panel's plugin." });
    expect(resolve({ sectionId: "note", controlId: "anything" })).toEqual({ ok: false, reason: "Unknown panel section \"note\"." });
    const plain = canvasOverlayActionReport({ ...overlay, headerActions: undefined }, []);
    expect(plain.sections.map(section => section.kind)).toEqual(["prompt"]);
    expect(resolvePluginPanelAction(plain, { sectionId: "header", control: "button", controlId: "new-chat", panelId: "panel.overlay.input" }, owned))
      .toEqual({ ok: false, reason: "Unknown panel section \"header\"." });
  });
});
