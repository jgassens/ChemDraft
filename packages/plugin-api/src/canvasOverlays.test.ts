import { describe, expect, it } from "vitest";
import {
  dangerousPluginPermissions, pluginPermissions, PluginCanvasOverlayContributionSchema,
  PluginManifestSchema, PluginOverlayStatusRequestSchema, PluginPanelPromptSectionSchema,
  PluginOverlayContentRequestSchema, PluginOverlayOpenRequestSchema, PluginPanelSectionSchema, PluginOverlayContentSectionSchema,
  PluginOverlayActionsSectionSchema, PluginOverlayCardSectionSchema, overlayContentControlIds
} from "./index";
import { PLUGIN_WORKER_CAPABILITY_METHODS } from "./workerProtocol";

const commandId = "plugin.chat.submit";
const prompt = { kind: "prompt", id: "composer", commandId };
const overlay = { id: "overlay.chat.main", title: "Chat", icon: "data:image/svg+xml;base64,PHN2Zy8+",
  commandId, prompt };
const manifest = {
  id: "org.test.chat", name: "Chat", version: "0", apiVersion: "^0.1.10", entry: "worker.js",
  permissions: ["ui.canvas"], contributes: { commands: [{ id: commandId, title: "Send" }], canvasOverlays: [overlay] }
};

describe("canvas overlay schemas", () => {
  it("accepts only bounded restoreDraft and disabled in a strict content prompt override", () => {
    const request = { overlayId: overlay.id, sections: [] };
    for (const prompt of [{ disabled: true }, { disabled: false }, {}, { restoreDraft: "" },
      { restoreDraft: "x".repeat(20000) }, { disabled: false, restoreDraft: "draw aspirin" }]) {
      expect(PluginOverlayContentRequestSchema.parse({ ...request, prompt })).toEqual({ ...request, prompt });
    }
    for (const prompt of [{ disabled: true, label: "Busy" }, { disabled: "true" }, { commandId }, null,
      { restoreDraft: "x".repeat(20001) }, { restoreDraft: 1 }, { restoreDraft: null }]) {
      expect(PluginOverlayContentRequestSchema.safeParse({ ...request, prompt }).success).toBe(false);
    }
  });

  it("reuses the panel prompt schema and supplies overlay defaults", () => {
    expect(PluginCanvasOverlayContributionSchema.shape.prompt).toBe(PluginPanelPromptSectionSchema);
    expect(PluginManifestSchema.parse(manifest).contributes.canvasOverlays).toEqual([{
      ...overlay, prompt: PluginPanelPromptSectionSchema.parse(prompt), defaultCorner: "bottom-right", requiredPermissions: []
    }]);
    for (const defaultCorner of ["bottom-right", "bottom-left", "top-right", "top-left"]) {
      expect(PluginCanvasOverlayContributionSchema.parse({ ...overlay, defaultCorner }).defaultCorner).toBe(defaultCorner);
    }
  });

  it("requires ui.canvas and at most one overlay", () => {
    expect(PluginManifestSchema.safeParse({ ...manifest, permissions: [] }).success).toBe(false);
    expect(PluginManifestSchema.safeParse({ ...manifest, contributes: {
      ...manifest.contributes, canvasOverlays: [overlay, { ...overlay, id: "overlay.chat.second" }]
    } }).success).toBe(false);
    expect(PluginManifestSchema.safeParse({ ...manifest, contributes: {
      ...manifest.contributes, canvasOverlays: [{ ...overlay, requiredPermissions: ["document.read"] }]
    } }).success).toBe(false);
    expect(PluginManifestSchema.parse({ ...manifest, contributes: {} }).contributes.canvasOverlays).toBeUndefined();
  });

  it.each(["command", "prompt", "select"])("refuses a foreign %s command", control => {
    const foreignId = "plugin.other.submit";
    const candidate = { ...overlay,
      ...(control === "command" ? { commandId: foreignId } : {}),
      prompt: { ...prompt, ...(control === "prompt" ? { commandId: foreignId } : {}),
        ...(control === "select" ? { select: { id: "provider", label: "Provider", value: "a",
          options: [{ value: "a", label: "A" }], commandId: foreignId } } : {}) }
    };
    expect(PluginManifestSchema.safeParse({ ...manifest, contributes: {
      ...manifest.contributes, canvasOverlays: [candidate]
    } }).success).toBe(false);
  });

  it.each([
    "", "https://example.com/icon.png", "data:image/jpeg;base64,YQ==", "data:image/png,YQ==",
    "data:image/png;base64,", "data:image/png;base64,abc", "data:image/png;base64,Y@==",
    "data:image/png;base64,YQ==\n", `data:image/png;base64,${"a".repeat(64000)}`
  ])("refuses invalid or oversized icon %#", icon => {
    expect(PluginCanvasOverlayContributionSchema.safeParse({ ...overlay, icon }).success).toBe(false);
  });

  it("bounds ids, titles, statuses and control ids", () => {
    expect(PluginCanvasOverlayContributionSchema.safeParse({ ...overlay, icon: "data:image/png;base64,YQ==" }).success).toBe(true);
    for (const invalid of [{ id: "panel.chat.main" }, { title: "" }, { title: "a".repeat(81) },
      { prompt: { ...prompt, select: { id: "composer", label: "Provider", value: "a", options: [{ value: "a", label: "A" }] } } }]) {
      expect(PluginManifestSchema.safeParse({ ...manifest, contributes: {
        ...manifest.contributes, canvasOverlays: [{ ...overlay, ...invalid }]
      } }).success).toBe(false);
    }
    for (const text of ["", "x".repeat(120)]) {
      expect(PluginOverlayStatusRequestSchema.parse({ overlayId: overlay.id, text }).text).toBe(text);
    }
    expect(PluginOverlayStatusRequestSchema.safeParse({ overlayId: overlay.id, text: "x".repeat(121) }).success).toBe(false);
  });

  it("reuses existing section schemas, bounds UTF-8 content, and validates controls", () => {
    // Image, text and keyValue are the panel schemas; actions extends the panel one with `layout` (0.1.32).
    for (const schema of PluginOverlayContentSectionSchema.options) {
      if (schema === PluginOverlayActionsSectionSchema) {
        expect(Object.keys(schema.shape)).toEqual([...Object.keys(PluginPanelSectionSchema.options[1].shape), "layout"]);
      } else if (schema !== PluginOverlayCardSectionSchema) expect(PluginPanelSectionSchema.options).toContain(schema);
    }
    const request = { overlayId: overlay.id, sections: [{ kind: "text", body: "Hello" }] };
    expect(PluginOverlayContentRequestSchema.parse(request)).toEqual(request);
    expect(PluginOverlayContentRequestSchema.safeParse({ ...request, sections: Array(20).fill(request.sections[0]) }).success).toBe(true);
    expect(PluginOverlayContentRequestSchema.safeParse({ ...request, sections: Array(21).fill(request.sections[0]) }).success).toBe(false);
    expect(PluginOverlayContentRequestSchema.safeParse({ ...request, sections: [{ kind: "text", body: "界".repeat(22000) }] }).success).toBe(false);
    expect(PluginOverlayContentRequestSchema.safeParse({ ...request, sections: [prompt] }).success).toBe(false);
    expect(PluginOverlayContentRequestSchema.safeParse({ ...request, sections: [{ kind: "actions", id: "same", buttons: [
      { id: "same", label: "Duplicate", commandId }
    ] }] }).success).toBe(false);
    expect(PluginOverlayContentRequestSchema.parse({ ...request, sections: [] }).sections).toEqual([]);
    expect(PluginCanvasOverlayContributionSchema.parse({ ...overlay, showPanelLink: false }).showPanelLink).toBe(false);
    expect(PluginOverlayOpenRequestSchema.parse({ overlayId: overlay.id })).toEqual({ overlayId: overlay.id });
    expect(PluginOverlayOpenRequestSchema.safeParse({ overlayId: overlay.id, focus: 1 }).success).toBe(false);
  });

  it("exposes ui.canvas as non-dangerous and whitelists all overlay capabilities", () => {
    expect(pluginPermissions).toContain("ui.canvas");
    expect(dangerousPluginPermissions as readonly string[]).not.toContain("ui.canvas");
    expect(PLUGIN_WORKER_CAPABILITY_METHODS.overlays).toEqual(["setStatus", "setTranscript", "setContent", "open", "readAttachment"]);
  });
});

describe("canvas overlay schemas (API 0.1.32)", () => {
  const otherId = "plugin.chat.settings";
  const withCommands = { ...manifest, contributes: { ...manifest.contributes,
    commands: [...manifest.contributes.commands, { id: otherId, title: "Settings" }] } };
  const headerManifest = (headerActions: unknown[], prompt: object = overlay.prompt) => ({ ...withCommands, contributes: {
    ...withCommands.contributes, canvasOverlays: [{ ...overlay, prompt, headerActions }] } });
  const action = { id: "new-chat", label: "New chat", icon: "new", commandId: otherId };

  it("accepts up to three header actions with owned commands and bounded labels", () => {
    const actions = [action, { id: "setup", label: "Setup", icon: "settings", commandId: otherId },
      { id: "third", label: "x".repeat(40), icon: "new", commandId: otherId }];
    expect(PluginManifestSchema.parse(headerManifest(actions)).contributes.canvasOverlays![0]!.headerActions).toEqual(actions);
    expect(PluginManifestSchema.parse(manifest).contributes.canvasOverlays![0]!.headerActions).toBeUndefined();
    expect(PluginManifestSchema.safeParse(headerManifest([...actions, { ...action, id: "fourth" }])).success).toBe(false);
  });

  it.each([
    ["an empty label", { label: "" }],
    ["a 41-character label", { label: "x".repeat(41) }],
    ["an unknown icon", { icon: "trash" }],
    ["an invalid id", { id: "-bad" }],
    ["an extra key", { tone: "primary" }],
    ["a foreign command", { commandId: "plugin.other.reset" }]
  ])("refuses a header action with %s", (_name, change) => {
    expect(PluginManifestSchema.safeParse(headerManifest([{ ...action, ...change }])).success).toBe(false);
  });

  it("refuses header action ids that repeat each other, the prompt, its select or the header section", () => {
    const select = { id: "provider", label: "AI", value: "a", options: [{ value: "a", label: "A" }] };
    expect(PluginManifestSchema.safeParse(headerManifest([action, { ...action, label: "Again" }])).success).toBe(false);
    expect(PluginManifestSchema.safeParse(headerManifest([{ ...action, id: "composer" }])).success).toBe(false);
    expect(PluginManifestSchema.safeParse(headerManifest([{ ...action, id: "provider" }], { ...prompt, select })).success).toBe(false);
    expect(PluginManifestSchema.safeParse(headerManifest([{ ...action, id: "header" }])).success).toBe(false);
    expect(PluginManifestSchema.safeParse(headerManifest([action], { ...prompt, id: "header" })).success).toBe(false);
    // Without header actions, "header" is an ordinary prompt id as before.
    expect(PluginManifestSchema.safeParse({ ...manifest, contributes: { ...manifest.contributes,
      canvasOverlays: [{ ...overlay, prompt: { ...prompt, id: "header" } }] } }).success).toBe(true);
  });

  it("refuses a header action that shares the command Send runs, and says why", () => {
    const refused = PluginManifestSchema.safeParse(headerManifest([action, { ...action, id: "again", commandId }]));
    expect(refused.error?.issues).toEqual([expect.objectContaining({
      path: ["contributes", "canvasOverlays", 0, "headerActions", 1, "commandId"],
      message: `Overlay header action "again" needs a command of its own: "${commandId}" is the command Send runs, so the button could not work while a request runs.`
    })]);
  });

  it("refuses the select id header beside header actions only", () => {
    const select = { id: "header", label: "AI", value: "a", options: [{ value: "a", label: "A" }] };
    const refused = PluginManifestSchema.safeParse(headerManifest([action], { ...prompt, select }));
    expect(refused.error?.issues).toEqual([expect.objectContaining({
      path: ["contributes", "canvasOverlays", 0, "prompt", "select", "id"],
      message: 'An overlay with header actions cannot use the prompt select id "header".'
    })]);
    expect(PluginManifestSchema.safeParse(headerManifest([], { ...prompt, select })).success).toBe(true);
    expect(PluginManifestSchema.safeParse({ ...manifest, contributes: { ...manifest.contributes,
      canvasOverlays: [{ ...overlay, prompt: { ...prompt, select } }] } }).success).toBe(true);
  });

  it("accepts a live prompt select, hint and placeholder, and null to remove the select", () => {
    const request = { overlayId: overlay.id, sections: [] };
    const select = { id: "ai", label: "AI", value: "claude", options: [{ value: "claude", label: "Claude Code" }, { value: "codex", label: "Codex" }] };
    for (const live of [{ select }, { select: null }, { hint: "Your page goes to the AI you choose." }, { placeholder: "Ask for a drawing" },
      { hint: "", placeholder: "" }, { disabled: true, select, hint: "Busy", placeholder: "Wait" }]) {
      expect(PluginOverlayContentRequestSchema.parse({ ...request, prompt: live }).prompt).toEqual(live);
    }
    for (const live of [{ select: { ...select, options: [] } }, { select: { ...select, extra: 1 } }, { hint: 1 },
      { placeholder: null }, { select: { ...select, commandId: "not a command" } }, { submitLabel: "Go" }]) {
      expect(PluginOverlayContentRequestSchema.safeParse({ ...request, prompt: live }).success).toBe(false);
    }
  });

  describe("the second list (0.1.33)", () => {
    const options = [{ value: "high", label: "High" }, { value: "xhigh", label: "Extra high effort" }];
    const first = { id: "ai", label: "AI", value: "a", options: [{ value: "a", label: "A" }] };
    const secondSelect = { id: "effort", label: "Effort", value: "high", options, commandId: otherId };
    const parse = (prompt: object, sections: unknown[] = []) =>
      PluginOverlayContentRequestSchema.safeParse({ overlayId: overlay.id, sections, prompt });

    it("accepts it with or without a first list, and null to have none", () => {
      for (const live of [{ secondSelect }, { select: first, secondSelect }, { select: null, secondSelect },
        { secondSelect: null }, { select: first, secondSelect: null }]) {
        expect(parse(live).data?.prompt).toEqual(live);
      }
    });

    it("requires its command", () => {
      const { commandId: _commandId, ...missing } = secondSelect;
      expect(parse({ secondSelect: missing }).error?.issues).toEqual([expect.objectContaining({
        path: ["prompt", "secondSelect", "commandId"] })]);
      // The first list's command stays optional.
      expect(parse({ select: first }).success).toBe(true);
    });

    it("checks its options as for the first list", () => {
      const full = Array.from({ length: 20 }, (_, index) => ({ value: `${index}`.padEnd(100, "x"), label: "A" }));
      expect(parse({ secondSelect: { ...secondSelect, options: full, value: full[0]!.value } }).success).toBe(true);
      for (const change of [{ options: [] }, { options: Array(21).fill(options[0]) }, { options: [{ value: "a", label: "" }] },
        { options: [{ value: "x".repeat(101), label: "A" }] }, { value: "x".repeat(101) }, { label: "" }, { id: "-bad" },
        { commandId: "not a command" }, { extra: 1 }]) {
        const refused = parse({ secondSelect: { ...secondSelect, ...change } });
        const name = JSON.stringify(change).slice(0, 80);
        expect(refused.success, name).toBe(false);
        // Refused for what is wrong inside the list, not for the list being there.
        expect(refused.error!.issues.map(issue => issue.path.slice(0, 2)), name)
          .toEqual(refused.error!.issues.map(() => ["prompt", "secondSelect"]));
        expect(parse({ select: { ...secondSelect, ...change } }).success, name).toBe(false);
      }
    });

    it("shares the one namespace of control ids and never takes the header id", () => {
      expect(parse({ select: first, secondSelect }).success).toBe(true);
      const messages = (prompt: object, sections: unknown[] = []) =>
        parse(prompt, sections).error?.issues.map(issue => issue.message);
      expect(messages({ select: first, secondSelect: { ...secondSelect, id: "ai" } }))
        .toEqual(['Duplicate panel control id "ai".']);
      expect(messages({ secondSelect }, [{ kind: "card", id: "effort", title: "T" }]))
        .toEqual(['Duplicate panel control id "effort".']);
      expect(messages({ secondSelect }, [{ kind: "actions", id: "a", buttons: [{ id: "effort", label: "x", commandId }] }]))
        .toEqual(['Duplicate panel control id "effort".']);
      expect(parse({ secondSelect: { ...secondSelect, id: "header" } }).error?.issues).toEqual([expect.objectContaining({
        path: ["prompt", "secondSelect", "id"], message: 'The second select cannot use the id "header".' })]);
    });

    it("cannot be declared by a manifest or a panel", () => {
      const declare = (extra: object) => PluginManifestSchema.safeParse({ ...withCommands, contributes: {
        ...withCommands.contributes, canvasOverlays: [{ ...overlay, prompt: { ...prompt, ...extra } }] } });
      const unknownKey = expect.objectContaining({ code: "unrecognized_keys", keys: ["secondSelect"] });
      expect(declare({}).success).toBe(true);
      expect(declare({ secondSelect }).error?.issues).toEqual([unknownKey]);
      expect(PluginPanelSectionSchema.safeParse(prompt).success).toBe(true);
      expect(PluginPanelSectionSchema.safeParse({ ...prompt, secondSelect }).error?.issues).toEqual([unknownKey]);
    });
  });

  it("accepts cards with a toggle, status, tone and up to three buttons", () => {
    const card = { kind: "card", id: "claude", title: "Claude Code", body: "Made by Anthropic.", tone: "default",
      status: { text: "Ready", tone: "ok" },
      toggle: { id: "use-claude", commandId, payload: { provider: "claude" }, checked: true, disabled: false },
      buttons: [{ id: "sign-in", label: "Sign in", commandId }] };
    const parsed = PluginOverlayContentRequestSchema.parse({ overlayId: overlay.id, sections: [card] });
    expect(parsed.sections[0]).toEqual({ ...card, buttons: [{ ...card.buttons[0], disabled: false, tone: "default" }] });
    expect(PluginOverlayContentRequestSchema.parse({ overlayId: overlay.id, sections: [
      { kind: "card", id: "problem", title: "Usage limit reached", tone: "error" }] }).sections).toHaveLength(1);
    const buttons = ["a", "b", "c", "d"].map(id => ({ id, label: id, commandId }));
    expect(PluginOverlayCardSectionSchema.safeParse({ ...card, buttons: buttons.slice(0, 3) }).success).toBe(true);
    expect(PluginOverlayCardSectionSchema.safeParse({ ...card, buttons }).success).toBe(false);
  });

  it.each([
    ["no title", { title: "" }],
    ["an unknown tone", { tone: "warning" }],
    ["an unknown status tone", { status: { text: "Ready", tone: "error" } }],
    ["an empty status", { status: { text: "", tone: "ok" } }],
    ["a toggle without checked", { toggle: { id: "t", commandId } }],
    ["a toggle with an extra key", { toggle: { id: "t", commandId, checked: false, label: "Use" } }],
    ["an oversized toggle payload", { toggle: { id: "t", commandId, checked: false, payload: "x".repeat(4001) } }],
    ["an invalid id", { id: "a b" }],
    ["an extra key", { icon: "new" }]
  ])("refuses a card with %s", (_name, change) => {
    expect(PluginOverlayCardSectionSchema.safeParse({ kind: "card", id: "c", title: "Card", ...change }).success).toBe(false);
  });

  it("keeps section and control ids unique across cards, toggles, buttons and the live select", () => {
    const request = (sections: unknown[], live?: object) => PluginOverlayContentRequestSchema.safeParse({
      overlayId: overlay.id, sections, ...(live ? { prompt: live } : {}) });
    const card = (id: string, toggleId: string, buttonId = "b") => ({ kind: "card", id, title: "T",
      toggle: { id: toggleId, commandId, checked: false }, buttons: [{ id: buttonId, label: "B", commandId }] });
    expect(request([card("one", "t1", "b1"), card("two", "t2", "b2")]).success).toBe(true);
    expect(request([card("one", "one")]).success).toBe(false);
    expect(request([card("one", "t1", "t1")]).success).toBe(false);
    expect(request([card("one", "t1", "b1"), card("two", "t1", "b2")]).success).toBe(false);
    expect(request([card("one", "t1"), { kind: "actions", id: "a", buttons: [{ id: "t1", label: "x", commandId }] }]).success).toBe(false);
    expect(request([card("one", "t1")], { select: { id: "t1", label: "AI", value: "a", options: [{ value: "a", label: "A" }] } }).success).toBe(false);
    expect(overlayContentControlIds(PluginOverlayContentRequestSchema.parse({ overlayId: overlay.id,
      sections: [{ kind: "text", body: "x" }, card("one", "t1", "b1")] }).sections).map(entry => entry.id)).toEqual(["one", "t1", "b1"]);
  });

  it("accepts a row or list layout on overlay actions only", () => {
    const actions = { kind: "actions", id: "ideas", buttons: [{ id: "caffeine", label: "Draw caffeine", commandId }] };
    for (const layout of ["row", "list"]) {
      expect(PluginOverlayContentRequestSchema.parse({ overlayId: overlay.id, sections: [{ ...actions, layout }] }).sections[0])
        .toMatchObject({ layout });
    }
    expect(PluginOverlayContentRequestSchema.parse({ overlayId: overlay.id, sections: [actions] }).sections[0]).not.toHaveProperty("layout");
    expect(PluginOverlayContentRequestSchema.safeParse({ overlayId: overlay.id, sections: [{ ...actions, layout: "grid" }] }).success).toBe(false);
    expect(PluginPanelSectionSchema.safeParse({ ...actions, layout: "list" }).success).toBe(false);
  });

  it("applies the 64 KiB content limit to cards", () => {
    const card = { kind: "card", id: "c", title: "T", body: "界".repeat(22000) };
    expect(PluginOverlayContentRequestSchema.safeParse({ overlayId: overlay.id, sections: [card] }).success).toBe(false);
  });
});
