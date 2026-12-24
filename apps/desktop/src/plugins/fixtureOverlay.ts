import type { PluginCommandContext, PluginOverlaysAPI, PluginOverlayTranscriptEntry } from "@chemdraft/plugin-api";
import type { RegisterPluginOptions } from "@chemdraft/plugin-host";

export const FIXTURE_OVERLAY_ID = "overlay.fixture.assistant";
export const FIXTURE_OVERLAY_COMMAND_IDS = {
  send: "plugin.fixture.overlaySend",
  open: "plugin.fixture.overlayOpen",
  newChat: "plugin.fixture.overlayNewChat",
  setup: "plugin.fixture.overlaySetup",
  choose: "plugin.fixture.overlayChoose",
  suggest: "plugin.fixture.overlaySuggest"
} as const;
const ids = FIXTURE_OVERLAY_COMMAND_IDS;
const TITLE = "Overlay Demo";
const STEP_MS = 1500;

const icon = `data:image/svg+xml;base64,${/* @__PURE__ */ btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" '
  + 'stroke="#0f6e5a" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="13" rx="3"/>'
  + '<path d="M8 21l3-4M8 9h8M8 12.5h5"/></svg>')}`;

/** Contributions of the demo overlay: every part of the API 0.1.32 window, with no AI behind it. */
export const fixtureOverlayContributions = {
  commands: [
    { id: ids.send, title: "Send to Overlay Demo" },
    { id: ids.open, title: "Open Overlay Demo" },
    { id: ids.newChat, title: "New Overlay Demo Chat" },
    { id: ids.setup, title: "Set Up Overlay Demo" },
    { id: ids.choose, title: "Choose Overlay Demo Provider" },
    { id: ids.suggest, title: "Use Overlay Demo Suggestion" }
  ],
  menus: [{ id: "menu.fixture.overlay", title: TITLE, commandId: ids.open, location: "plugins" }],
  canvasOverlays: [{
    id: FIXTURE_OVERLAY_ID, title: TITLE, icon, commandId: ids.send, defaultCorner: "bottom-left", showPanelLink: false,
    headerActions: [
      { id: "new-chat", label: "New chat", icon: "new", commandId: ids.newChat },
      { id: "setup", label: "Setup", icon: "settings", commandId: ids.setup }
    ],
    attachments: { kinds: ["image", "pdf", "document", "text", "structure"] },
    prompt: { kind: "prompt", id: "request", label: "Your request", commandId: ids.send, placeholder: "Ask for a drawing or a change…" }
  }]
};

const providers = [{ value: "one", label: "Demo AI one" }, { value: "two", label: "Demo AI two" }];
const suggestions = [
  "Draw caffeine",
  "Draw the Suzuki coupling of bromobenzene and phenylboronic acid",
  "Show long text",
  "Show a problem"
];
const kindNames = { image: "picture", pdf: "PDF", document: "Word document", text: "text file", structure: "structure file" };
const longReply = "A long name, a SMILES and an address, none of which may be cut off: "
  + "methylpropylbutylpentylhexylheptyloctylnonyldecylundecyldodecylbenzenesulfonamide, "
  + `${"CC(C)(C)c1ccc(cc1)".repeat(6)}C and https://example.org/${"long-path/".repeat(12)}.`;

export function createFixtureOverlayHandlers(stepMs = STEP_MS): NonNullable<RegisterPluginOptions["commandHandlers"]> {
  let entries: PluginOverlayTranscriptEntry[] = [];
  let provider = "one";
  let enabled = new Set(["one"]);
  let settingUp = false;
  let running = false;

  type Sections = Parameters<PluginOverlaysAPI["setContent"]>[0]["sections"];
  const prompt = () => {
    const options = providers.filter(item => enabled.has(item.value));
    return {
      select: options.length ? { id: "ai", label: "AI", value: provider, options, commandId: ids.choose } : null,
      hint: options.length ? "Demo: nothing is sent and nothing is drawn." : "Choose a demo AI in Setup.",
      disabled: options.length === 0,
      ...(provider === "two" ? { attachments: { refuse: [{ kind: "pdf" as const, message: "Demo AI two can't read PDFs. Remove the PDF or choose Demo AI one." }] } } : {})
    };
  };
  const show = (context: PluginCommandContext, sections: Sections, restoreDraft?: string) => context.overlays!.setContent({
    overlayId: FIXTURE_OVERLAY_ID, sections, prompt: { ...prompt(), ...(restoreDraft === undefined ? {} : { restoreDraft }) } });
  const say = (context: PluginCommandContext, ...added: PluginOverlayTranscriptEntry[]) => {
    entries = [...entries, ...added].slice(-50);
    return context.overlays!.setTranscript({ overlayId: FIXTURE_OVERLAY_ID, entries });
  };
  const status = (context: PluginCommandContext, text: string) => context.overlays!.setStatus({ overlayId: FIXTURE_OVERLAY_ID, text });

  const showChat = (context: PluginCommandContext) => {
    settingUp = false;
    return show(context, entries.length || running ? [] : [{ kind: "actions", id: "ideas", title: "What should I draw?", layout: "list",
      buttons: suggestions.map((label, index) => ({ id: `idea-${index}`, label, commandId: ids.suggest, payload: index })) }]);
  };
  const showSetup = (context: PluginCommandContext) => {
    settingUp = true;
    return show(context, [
      { kind: "text", title: "Choose your AI", body: "Pick any you like. These are examples and connect to nothing." },
      ...providers.map((item, index) => ({ kind: "card" as const, id: `card-${item.value}`, title: item.label,
        status: index === 0 ? { text: "Ready", tone: "ok" as const } : { text: "Not signed in", tone: "warning" as const },
        toggle: { id: `use-${item.value}`, commandId: ids.choose, payload: item.value, checked: enabled.has(item.value) },
        ...(index === 0 ? {} : { buttons: [{ id: "sign-in", label: "Sign in", commandId: ids.setup }] }) })),
      { kind: "actions", id: "finish", buttons: [{ id: "done", label: "Done", commandId: ids.open, tone: "primary" }] }
    ]);
  };

  return {
    [ids.open]: async context => {
      await showChat(context);
      await context.overlays!.open({ overlayId: FIXTURE_OVERLAY_ID, focus: true });
    },
    [ids.newChat]: async context => {
      if (running) { await status(context, "Stop the current request first."); return; }
      entries = [];
      await say(context);
      await status(context, "");
      await showChat(context);
    },
    [ids.setup]: showSetup,
    [ids.choose]: async context => {
      const { control, selected, payload } = context.input ?? {};
      if (control === "select" && selected) provider = selected;
      else if (typeof payload === "string") {
        if (enabled.has(payload)) enabled.delete(payload); else enabled.add(payload);
        if (!enabled.has(provider)) provider = [...enabled][0] ?? "one";
      }
      // Choosing in the composer must not close Setup, and a problem's button returns to the chat.
      await (settingUp ? showSetup(context) : showChat(context));
    },
    [ids.suggest]: async context => {
      const text = suggestions[Number(context.input?.payload)];
      if (text) await show(context, [], text);
    },
    [ids.send]: async context => {
      const text = context.input?.text;
      if (!text) return;
      const files = context.input?.attachments ?? [];
      const step = () => new Promise(resolve => setTimeout(resolve, stepMs));
      running = true;
      try {
        await say(context, { role: "user", text, ...(files.length ? { files: files.map(file => file.name) } : {}) });
        await showChat(context);
        await status(context, "Reading your page…");
        await step();
        if (/problem/i.test(text)) {
          await show(context, [{ kind: "card", id: "problem", tone: "error", title: "Demo AI one has reached its usage limit",
            body: "Nothing on the page changed. Your request is back in the box below.",
            buttons: [{ id: "switch", label: "Use Demo AI two", commandId: ids.choose, payload: "two", tone: "primary" }] }], text);
          return;
        }
        await say(context, { role: "tool", text: "Read the page" });
        await status(context, "Drawing…");
        await step();
        await say(context, { role: "tool", text: "Finished the demo step" },
          ...(files.length ? [{ role: "assistant" as const,
            text: `Files received: ${files.map(file => `${file.name} (${kindNames[file.kind]})`).join(", ")}.` }] : []),
          { role: "assistant", text: /long/i.test(text) ? longReply : "This is a demo, so nothing was drawn. Answers appear here." },
          ...(/long/i.test(text) ? [{ role: "notice" as const, text: "A quiet note." },
            { role: "error" as const, text: "A problem reported inside the conversation." }] : []));
      } finally {
        running = false;
        // After Stop the host refuses this request's updates; it has already said that it stopped.
        await status(context, "").catch(() => undefined);
      }
    }
  };
}
