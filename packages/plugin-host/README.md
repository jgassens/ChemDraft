# @chemdraft/plugin-host

Owns plugin manifest handling, command registration, permission enforcement, plugin storage scoping, and lifecycle behavior.

API 0.1.34 serves `context.web` and `overlays.readAttachment` over the embedder's `web` and `readAttachment` options
(`PluginHostWeb`, `PluginHostAttachmentReader`), which the web build leaves out. The host checks the permission, the declared
API and a strict schema on every call and every answer; passes the embedder the plugin's owner and a signal; and gives a plugin
only its documented error codes. A call from an ended or stopped command rejects with `cancelled`. See
`docs/architecture/plugin-web-access.md`.

API 0.1.19 rejects oversized or non-finite panel reports through the existing `showReport` schema
validation failure path, before forwarding any content to the panel. See the SDK's
`PluginPanelReportLimits` and `docs/plugin-architecture/AUTHORING.md` for the complete limits.

This package validates trusted manifests, registers command-backed plugin contributions, enforces declared permissions, scopes plugin storage, queues proposed document patches for review, and applies `document.write` patches directly through the embedding host, only from the owning plugin's active command invocation. Recognition results require proposal review. Image acquisition is similarly limited to an `image.read` plugin's active command and enforces the 25 MB / 8192-pixel host limits before bytes reach plugin code.

API 0.1.17 adds optional `MoleculeBond.stereo: "either"` for E/Z-unspecified double bonds.
Preserve it when copying bonds; it is valid only on double bonds.

API 0.1.15 exposes optional `chemistry.embed3d`, `chemistry.minimize3d`, and `chemistry.flatten3d`
only to an active command from a plugin that declares `chemistry.compute`. The host runs them in its
in-process RDKit WASM worker, validates component and timeout limits, signs each model's atoms and
bonds so plugins may alter coordinates but not the chemical graph, and cancels work when the command
ends. Flattening returns objects rather than mutating the document; a plugin must use its separately
gated `document.write` patch capability to insert them. The host refuses interfragment minimization
for a single component and refuses flattening when stereochemistry would not survive.

API 0.1.6 also gates local structure recognition on `image.read`, `ml.inference`, `model.load`, and
`native.execute`, and accepts only bytes the host handed to that same command invocation.

API 0.1.8 gates `tools` on both `assistant.run` and `native.execute`, including a permission check
on every method call. Manifests declaring `assistant.run` without `native.execute` are refused.

Registration is transactional across the shared command registry: all command ids are preflighted,
partial registration is rolled back, and uninstall removes only commands still owned by that plugin.

API 0.1.10 accepts `invokeCommand(commandId, { input })` for panel controls. The host validates and
snapshots the input, requires the invoked plugin to declare its `panelId`, and delivers it as
`context.input` only for that invocation. Reports may bind prompt, select, and action controls only
to commands declared and registered by the reporting plugin.

Direct writes enforce an invocation's initial selection plus its accepted insertions. Write-scope
preflight and desktop application share `rebasePluginPatch`, including object references and independent
bracket pair ids. Every write is applied to an atomic draft and refused if core validation changes
any authored field outside that scope, naming the first offending object. Preflight's only excluded derived
object field is `molecule.chemistry.warnings` entries with code `chemistry.bracket_multiplier`,
which validation regenerates from the enclosing brackets. Other cached chemistry and warnings remain
protected, as do bracket pair/repeat metadata, membership references, and molecular graphs.
Repeated object ids match by reference identity first, then by remaining occurrence order.
Removal checks also inspect
the core's atomic draft before removal, without normalizing
partly inserted groups between operations. Embedding hosts rerun `assertPluginPatchWriteScope` against
their commit-time document using the callback's host-only `writeScopeObjectIds`, then rebase and apply.
Before recording history, embedders must also call `assertPluginDocumentWriteScope` with that baseline,
the authored patch, and the **final** document after all normalization and page placement. This check
protects every object field (including derived warnings), rejects unrequested derived additions, and
grants insertion scope only to rebased patch ids absent from the baseline. Run it inside the final
history preparation callback so a subsequent normalization cannot bypass it; a refusal records no undo.
When the user approves host-owned page fitting, first apply that exact resize and uniform page
translation to the baseline as well. The desktop's `commitWithPageFit` supplies this transform to its
commit callback; it never replans from the baseline or exempts other object position changes.
Both checks also protect page data. Page `id`, `width`, `height`, `margin`, `layout`, and
`compatibility` must match the baseline exactly; page additions, removals, and reordering are refused.
`objects` retain their object-scope checks. A `crossings` record may change only when both referenced
objects are in scope (selected at command start or inserted by that command). Protected crossing
records retain every field, occurrence, and relative order (duplicate pairs use the first override). This also
refuses implicit crossing removal when a selected molecule loses a bond shared with an unselected
molecule's crossing. Other page fields, including future additions, default to exact comparison.
Flat `batch` patches (1–256 operations) are checked as a whole before application. `invokeCommand(commandId,
{ writeSelection })` lets an embedding host pass a selection snapshot captured at Send; otherwise
the host snapshots only `getActiveDocument().selection.objectIds` at invocation start, without
calling the plugin-visible selection provider. `writePatchOps` flattens a validated batch.

The embedding `applyDocumentPatch` callback also receives an optional host-only `signal`, stable
across writes in one command and aborted when that command ends or unregisters. The desktop uses
its identity to ask about page enlargement once per user action, and its cancellation to reject
late writes while a native page question is open. This is not a plugin-visible capability or a
change to `@chemdraft/plugin-api`.

Call the request's host-only `onCommitted` with the document the write committed, as it commits:
the host grants the write's insertions by the identity of the objects actually inserted there, so the
command can edit its own insertion and nothing that later reuses the id. Prefer it. An embedder that
omits it must supply the committed document when the host invokes `getActiveDocument` once,
immediately after `applyDocumentPatch` returns, for an ordinary command (0.1.28). Settling that read
later through a promise is fine; returning a later state is not, and sampling whichever object is
current after a delay is not sufficient, because a same-id object installed meanwhile would be taken
for the insertion. The active-document key names a document, not one state of it, so it cannot
detect that. An embedder that lets another write replace the committed document before that read
captures it (including between committing, settling `applyDocumentPatch` and the host resuming after
it) needs `onCommitted`. When the read cannot be used (key changed before or after it, command ended
or plugin unregistered while it is pending, read failed or found no single new object), the host
grants nothing and still returns the write's receipt; a refused or rolled-back commit rejects instead.
See `docs/plugin-architecture/AUTHORING.md`, "Embedding hosts: object identity".

Canvas overlays are registered only with `ui.canvas`, owned command references, and an overlay id
unique across registered plugins. `listCanvasOverlays()` returns `{ pluginId, overlay }` entries.
An embedding host can supply `overlays.setStatus(pluginId, overlayId, text)`; the capability
re-checks permission, ownership, and the 120-character limit before forwarding each call. Without
a sink the capability rejects with a specific error. Overlay input is accepted only for an overlay
contributed by the invoked command's plugin, including invocation through the shared registry.

API 0.1.11 adds the optional embedding sink `overlays.setTranscript(pluginId, overlayId, entries)`.
The host snapshots and validates entries (50 maximum, 4,000 characters each, 64 KiB UTF-8 JSON total),
checks ownership and `ui.canvas` on each call, and rejects specifically if no transcript sink exists.

API 0.1.32 extends that prompt argument with `select` (or `null`), `hint` and `placeholder`, and content
with `card` sections and an `actions` `layout`. The host checks that every header action, toggle, button
and live select uses the plugin's own command, and that ids are unique across the prompt, live select,
header actions and content. Registration refuses a header action that uses the overlay's own `commandId`:
Send runs that command, so the button could not work while a request runs. Omitted prompt fields fall back to the declaration; the embedding host merges them.

API 0.1.33 also carries `secondSelect` in the prompt argument, a second list after `select`. It is never
declared, so an omitted or `null` one means none. The host refuses one whose `commandId` is not the plugin's own or is the overlay's own
(Send runs it), and one whose id is already taken or is `header`. An embedding host shows the user's pick only while
that command runs, then the latest content's `value`, and does not send that value with the prompt.

It also lets overlay prompt input carry `attachments` of the kinds the overlay declares, and forwards
`prompt.attachments.refuse` to `overlays.setContent`. The host accepts `attachmentIds` in `tools.run` only
from the running command that received them, and otherwise throws with `code: "invalidArgs"`. An embedding
host that offers attachments makes the ids (random, new for each submission), keeps the files, and in
`externalTools.run` replaces `attachmentIds` with them. It must never return a file's contents to the plugin.

`externalTools.run` also takes an optional third argument, `signal`, which counts until the program has started.
A `tools.run` or `tools.install` still waiting when its command ends, or when the embedder calls
`stopExternalToolRequests(commandId)` for the user's Stop, is refused with code `cancelled`; a plugin should treat
that as stopped, not as a failure. A Stop that finds the program already started does not refuse `tools.run`: it
answers with its handle and the run ends as cancelled.

API 0.1.33 also adds the `xhigh` and `max` efforts and optional `models` in an installed program's status.
For a plugin declaring 0.1.32 or older the host refuses the two efforts and `secondSelect`, and removes
`models` from status and install answers. The worker runtime and desktop bridge apply the same gates.

API 0.1.33 limited assistant sessions snapshot 1–16 ChemDraft tool names plus their own extra tools. The
desktop excludes shared tools and refuses every unlisted dispatch. Exact moves and whole-molecule rotations
derive carried-object scope from the desktop transform, pin those objects at write time, refuse new or
growing overlaps, and pass the existing normalized chemistry verification before history. Their request
writes set `RequestToolExecution.keepPageSize`, so the host never asks about page space for them.
Older plugins are refused `createToolSession.tools` and retain the legacy catalog and schemas.

For sign-in, the host validates `tools.signIn`'s `{ tool, terminal?, account? }` and adds `tools.signInPoll`
and `tools.signInCancel`, each behind the same `assistant.run` and `native.execute` checks, forwarded to the
embedder's `externalTools.signInPoll` and `signInCancel`. The embedder refuses an id that is unknown or that
another plugin started. For a plugin whose manifest `apiVersion` starts before 0.1.32
(`supportsPluginBrowserSignIn`), the host calls `externalTools.signIn(plugin, request, { legacy: true })` and
accepts only the older result (`PluginExternalToolLegacySignInResultSchema`): the embedder signs in the same
way, answers with its platform's Terminal or console method and no id, and lets that plugin's later `status`
calls notice the end of the sign-in. `unregisterPlugin` still calls `cancelAllForPlugin`, which also stops
the plugin's sign-ins.

API 0.1.14 adds `restoreDraft?: string` to that prompt argument, validates it against the owned
overlay prompt's `maxLength`, and snapshots it before forwarding. Embedding hosts restore once per
call into an empty draft only; restoration never submits or overwrites a draft typed meanwhile.

API 0.1.13 forwards a validated, snapshotted optional fourth argument `prompt: { disabled?: boolean }`
to the `overlays.setContent` embedding sink. Hosts replace the prompt's disabled flag on every call;
an omitted prompt or disabled flag means false. Permission and ownership checks remain unchanged.

API 0.1.12 adds optional `overlays.setContent(pluginId, overlayId, sections)` and
`overlays.open(pluginId, overlayId, focus)` embedding sinks. Content passes directly through the same parameterised bounded detached JSON snapshot as panel reports before schema
parsing, without invoking plugin getters or iterators or retaining nested payload references.
Content is bounded to 20 existing
text/keyValue/actions/image sections and 64 KiB UTF-8 JSON; ids must be unique alongside the overlay's
prompt/select, and commands obey the same ownership rules as panel reports. Both methods recheck
`ui.canvas` and ownership. `open` additionally requires a live command invocation from that plugin;
focus defaults to false. Embedding hosts resolve action metadata from their current content store.


API 0.1.21 forwards `chemistry.properties` through the permission-checked `computeProperties`
embedding callback, validates its response, and supports `onAssistantToolCall` registrations.
The assistant controller owns session validation and lifetime; `invokeAssistantTool` supplies a
declared-only capability context for the callback and invalidates it when the call is cancelled.
