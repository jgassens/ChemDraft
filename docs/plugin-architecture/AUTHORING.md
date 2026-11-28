# Authoring a ChemDraft plugin

A plugin is a TypeScript package that imports **only `@chemdraft/plugin-api`** and exports a manifest
plus command handlers. Bundled examples are composed from source by the desktop build; an installable
plugin is compiled into a verified multi-file worker package by `pnpm plugin:package`.

## Starting from the app

The Vibe Code Your Own Plugin… guide walks you through saving the starter and installing the finished package.

Choose **Plugins ▸ Vibe Code Your Own Plugin…** to save a Markdown brief for any coding agent.
It includes the installed app/API versions, authoring rules, working example sources, and build,
test, package and install steps for macOS and Windows. Replace its goal line with your plugin idea.

## Assistant tools (0.1.9)

Declare `document.read`, `document.write`, `selection.read`, `chemistry.compute`, `native.execute`,
and `assistant.run` to receive `context.assistant`. Every method re-checks all six permissions;
individual tools also check their own permissions. Declare `apiVersion: "^0.1.9"`.

Keep the plugin's submit command pending for the whole run. At Send, call
`assistant.beginRequest({ prompt, label? })`: the host captures the document tab and selection
and opens a labeled transaction. Tools may change only that selection plus objects inserted
earlier in the same request. Changing the selection during a run never widens its scope; an empty
selection permits additions only. Results land directly on the page, with no approval window.

`listTools()` returns the host's tool schemas. `callTool({ name, input })` executes a tool in the
plugin's active request. For a command-line provider, call `createToolSession({ requestId })` and
pass its `sessionId` to `tools.run` as `mcpSessionId`. The server is named `chemdraft`; the returned
`tools` lists its names. The host allows two sessions per plugin and four concurrent tool calls.
`closeToolSession({ sessionId })` releases one session. Ended requests, closed tabs, cancellation,
deadlines, and unregistering the plugin prevent late writes.

Always call `endRequest({ requestId })` in a `finally` block before the submit command returns.
This closes its sessions and finishes one undo entry, leaving the changed objects selected. It
returns `{ touchedIds, summary, split }`; `split` reports that a user edit interrupted the run's
history entry. Undo and redo restore the recorded states exactly and never call the plugin or
the AI again. Session ids belong to the plugin and request that created them.

```ts
const { requestId } = await context.assistant!.beginRequest({ prompt });
try {
  const session = await context.assistant!.createToolSession({ requestId });
  // Start and await the provider run, using session.sessionId as mcpSessionId.
} finally {
  await context.assistant!.endRequest({ requestId });
}
```

## Chemistry properties and plugin assistant tools (0.1.21)

Declare `apiVersion: "^0.1.21"` for these additions. Neither adds a permission.

### Chemistry properties

With `chemistry.compute`, `context.chemistry?.properties?.({ format, structure })` returns
`PluginChemistryPropertiesResult`. Format is `"smiles" | "molfile"`; input is limited to
5,000 characters and 500 heavy atoms. Molfile V2000/V3000 is detected
without modifying its contents. Invalid, oversized, or unavailable-engine input returns
`{ available: false, reason }`.

A successful result contains `formula`, `averageMass` (g/mol), `monoisotopicMass` (Da),
`formalCharge`, `isotopeLabelled`, and `method: { engine: "RDKit", version, conventions }`.
These are the property panel's source-composition and RDKit mass results, using its existing lazy
analysis worker. The whole drawn input is analyzed: sodium benzoate stays sodium benzoate.
Charge and explicit isotopes are preserved. Carry the method and conventions with displayed numbers.

```ts
const properties = await context.chemistry?.properties?.({ format: "smiles", structure: "CC(=O)Oc1ccccc1C(=O)O" });
if (properties?.available) {
  // Formula C9H8O4; values and their units/conventions are supplied by the host.
  console.log(properties.formula, properties.averageMass, properties.method);
}
```

### Session-local assistant tools

`assistant.createToolSession({ requestId, extraTools? })` accepts up to eight
`{ name, description, inputSchema }` descriptors. Names match
`/^[a-z][a-z0-9_]{0,47}$/` and are unique within the session, including the host's names.
Descriptions have at most 1,000 characters. Each input schema must be a JSON Schema object whose
UTF-8 JSON is at most 16 KiB. Invalid descriptors reject the entire request before opening a session,
with an error naming the invalid field or colliding name. Definitions are snapshotted on creation.

Register `onAssistantToolCall: PluginAssistantToolHandler` alongside `commandHandlers` and
`onPanelClosed` in `runPluginWorker`. The callback receives
`(context, { sessionId, name, input }, signal)` and returns `PluginAssistantToolResult` (or a promise).
Validate the call's input against your tool's schema in this handler. It executes in your worker,
using only your declared host capabilities; those calls work while the tool invocation is active.
The host never evaluates the callback. The in-process registration has the same hook for hosts
that embed trusted plugins directly.

```ts
import { runPluginWorker, type PluginAssistantToolHandler } from "@chemdraft/plugin-api";

const onAssistantToolCall: PluginAssistantToolHandler = async (context, call, signal) => {
  signal.throwIfAborted();
  if (call.name !== "lookup_record") throw new Error("Unknown record tool");
  // Validate call.input and perform the plugin's own lookup here.
  return { content: [{ type: "text", text: "The requested record was found." }] };
};
runPluginWorker({ manifest, commandHandlers, onAssistantToolCall });

// Inside one of this plugin's commands, after beginRequest:
const session = await context.assistant!.createToolSession({
  requestId,
  extraTools: [{ name: "lookup_record", description: "Look up a plugin-owned record",
    inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] } }]
});
```

MCP `tools/list` includes these descriptors alongside host tools for that session only.
`assistant.listTools()` and `assistant.callTool()` retain their host-tool behavior.
A different session, request, or plugin cannot see or call your extra tools. The host checks ownership
again on every MCP message. Tool calls share the host's four-call concurrency limit and default
120-second deadline; results are validated and capped at 8 MiB of UTF-8 JSON.
A thrown error or timeout is returned to the model as a tool result with `isError: true`.
Closing a session, ending a request, closing its tab, or unregistering its plugin cancels pending
calls, aborts their signals, invalidates their capability invocation, and ignores late settlements.
Check the signal during longer work and release your own resources on abort.

## The one rule

Runtime source may import `@chemdraft/plugin-api` and ordinary npm packages (e.g. `openchemlib`,
`zod`) — **never any other `@chemdraft/*` package.** This is what makes a plugin extractable and
host-portable. `tools/plugin-extract/boundary.test.ts` enforces it in CI; the extraction script
refuses to package a plugin that breaks it.

Everything the API's own signatures reference is re-exported from the SDK, so you never need to reach
into core — e.g. `import type { ChemDraftDocument, DocumentPatch } from "@chemdraft/plugin-api"`.

## Package shape

```jsonc
{
  "name": "@yourorg/plugin-widget",
  "version": "0.1.0",
  "exports": { ".": { "types": "./src/index.ts", "default": "./src/index.ts" } },
  "peerDependencies": { "@chemdraft/plugin-api": "^0.1.0" }
}
```

`apiVersion` in your manifest declares the SDK contract you target (`PluginApiVersion`, currently
`0.1.29`). API 0.1.29 adds [`dialogs.ask`](#questions-with-buttons-0129), a question box with one to three buttons. API 0.1.28 adds [live panel re-run and `documents.getMolecules()`](#live-panels-and-page-molecules-0128). API 0.1.21 adds plugin chemistry properties and plugin assistant tools (#310).
API 0.1.22 adds optional name-to-structure `source`, `matchedName` and `matchedCas` provenance for the offline name dictionary (#318).
API 0.1.23 adds native wavy single bonds (#327).
Set `MoleculeBond.display.bondStyle: "wavy"` only with `order: "single"`; the schema rejects other orders.
`fromAtomId` is the explicitly unknown stereocenter. Preserve both endpoints when copying; never
assign R/S there. The SDK exports `MoleculeBond` and `MoleculeBondDisplay`; plugins using wavy bonds
should declare `^0.1.23`.
API 0.1.24 adds reaction `arrowObjectIds`/`plusObjectIds` for shared scheme arrows and plus signs (#335),
and binary CDX import/export (#316). API 0.1.25 adds optional bracketUsage, repeatCount and scoped crossingBondIds (#338 bracketed groups).
API 0.1.26 adds [request-bound plugin tools](#request-bound-plugin-tools), depiction, and document-change notifications.
API 0.1.27 adds optional machine-readable [refusal fields](#refusal-reasons-and-details), `reason` and
`details`, beside a refused call's code and message.
API 0.1.20 adds optional `tableStyle.autoColumnMinEm`, the minimum auto column width in em. API 0.1.19 bounds panel reports: strings, collection sizes, aggregate work and UTF-8 JSON
size are validated before a report is forwarded to the renderer (see [Panel report limits](#panel-report-limits)).
API 0.1.17 adds optional `MoleculeBond.stereo: "either"` for an E/Z-unspecified double bond.
It is allowed only on double bonds; plugins must preserve it when copying bonds and must not set it on other orders.
API 0.1.16 adds optional positive integer `isotope` mass numbers to native document atoms.
Native molecule objects returned by `chemistry.structureFromSmiles` and passed through document
patches also preserve isotope masses. Hydrogen-2 and hydrogen-3 use elements `D` and `T` without an
`isotope` field; other labeled atoms (including hydrogen-1) carry the mass number in `isotope`.
Plugins using isotope fields should declare `^0.1.16`.
API 0.1.18 adds command-scoped `documents.insertTable`; plugins using it should declare `^0.1.18`.
API 0.1.15 adds command-scoped 3D embedding, minimization, and flattening; plugins using
any of those methods should declare `^0.1.15`. API 0.1.14 adds one-shot draft restoration to overlay content; plugins using it
should declare `^0.1.14`. API 0.1.13 adds live prompt disabled state to overlay content; plugins using it
should declare `^0.1.13`. API 0.1.12 adds overlay content and command-scoped opening; plugins that use either
should declare `^0.1.12`. API 0.1.10 adds panel input and canvas overlays; plugins that use either should declare
`^0.1.10`. API 0.1.8 adds host-owned `context.tools`; plugins that use it should declare `^0.1.8`.
API 0.1.7 adds host-owned `context.chemistry.structureToName`; plugins that use it should declare
`^0.1.7`. API 0.1.6 adds host-owned `context.recognition.recognizeStructure`; plugins that
use it should declare `^0.1.6`. API 0.1.5 added command-scoped `context.images.requestImage`, 0.1.4 added
`context.documents.applyPatch`, and 0.1.3 added the host-owned `context.dialogs.promptText`
capability. API 0.1.9 adds `context.assistant` for request-scoped tools and MCP sessions.
Existing `^0.1.0` through `^0.1.28` packages remain compatible, each on a host at or above the version
it declares.

| API version | Additive capability | Permission |
| --- | --- | --- |
| 0.1.27 | Optional refusal `reason` and `details` on `PluginWorkerCapabilityError` and request failures (first reason: `hydrogen_count_unrepresentable`) | No new permission |
| 0.1.29 | `dialogs.ask`: a question with one to three buttons, resolving the chosen button or `dismissed` | `ui.panel` (as `promptText`) |
| 0.1.28 | Live panel re-run (`liveRerun` with `rerunCommandId` on a panel report) and `documents.getMolecules()` | `ui.panel` for the panel; `document.read` for `getMolecules` |
| 0.1.26 | Request lifecycle, pinned document reads and patches, session-local tools, chemistry and depiction, and document-change notifications | Existing permissions, listed below |
| 0.1.25 | Optional bracketUsage, repeatCount and crossingBondIds (scoped objectId/bondId references); legacy repeatUnit remains supported | No new permission |
| 0.1.24 | Binary CDX import/export (#316) and optional reaction `arrowObjectIds`/`plusObjectIds` (#335); shared scheme arrows and plus signs are referenced by id, never copied | No new permission |
| 0.1.23 | bondStyle 'wavy' (single-bond either stereo) | No new permission |
| 0.1.22 | Optional name-to-structure `source`, `matchedName`, `matchedCas`; OPSIN-first offline dictionary fallback | No new permission |
| 0.1.21 | `chemistry.properties` and session-local extra assistant tools | Existing `chemistry.compute` / assistant permissions |
| 0.1.20 | Optional `tableStyle.autoColumnMinEm` | No new permission |
| 0.1.19 | Bounded panel reports (`PluginPanelReportLimits`) and the exported `snapshotPanelReport` walk | No new permission |
| 0.1.18 | `documents.insertTable(spec)` | `document.write`, during the plugin's own command |
| 0.1.17 | Optional bond `stereo: "either"` for E/Z-unspecified double bonds | No new permission |
| 0.1.16 | Optional atom `isotope` fields | No new permission |
| 0.1.15 | `chemistry.embed3d`, `minimize3d`, `flatten3d` | `chemistry.compute`, during the plugin's own command |

## Request-bound plugin tools

Declare `apiVersion: "^0.1.26"` to use these optional capabilities. Methods return
`{ ok: true, value }` or `{ ok: false, error: { code, message } }`. Embedding hosts may return
`unsupported` for a capability they have yet to implement. The SDK exports request and result
schemas by method in `PluginRequestCapabilities` and corresponding types through
`PluginRequestArguments<Namespace, Method>` and `PluginCapabilityResult<Namespace, Method>`.

| Method | Arguments and successful value | Permissions |
| --- | --- | --- |
| `requests.begin` | `{ label }` → `{ requestId }`. Starts from the document and selection of the initiating user command. | `document.read` and `selection.read` for the captured context |
| `requests.getContext` | `{ requestId }` → pinned document key, page sizes and revisions, optional viewport, initial selection, committed insertions and object revisions. | `document.read` and `selection.read` for both snapshots |
| `requests.end` | `{ requestId }` → `{ touched }` and releases the request. | Same permissions as the request lifecycle |
| `requests.requestPageSpace` | `{ requestId, pageId, requiredBounds, revision }` → `fits`, `keep`, `enlarge` with a decision ID on each, or `unanswered`. Requires the `requests` namespace. | `document.read`, `selection.read`, and `document.write` because a subsequent patch may resize the page |
| `documents.readRequest` | `{ requestId, pageId, cursor?, objectIds? }` → page revision, native objects with revisions, and optional next cursor. Reuse the same filter for subsequent pages. | `document.read` for native objects |
| `documents.applyRequestPatch` | `{ requestId, patch, preconditions?, expectedStructures?, pageSpace? }` → `{ touched, insertions }`. | `document.read`, `selection.read`, `document.write` and `chemistry.compute` |
| `toolSessions.open` | `{ requestId, definitions, hostTools? }` → `{ sessionId, tools }`. | `document.read` and `selection.read` to bind the session to the captured request |
| `toolSessions.close` | `{ sessionId }` → `null` and releases the session. | Same permissions as opening |
| `chemistry.inspectStructure` | `{ kind: "serialized", source }` or `{ kind: "molecule", requestId, pageId, objectId }` → source serialization, canonical isomeric SMILES, heavy atom count and warnings. Source formats are `smiles`, `molfile-v2000` and `molfile-v3000`. | `chemistry.compute` plus `document.read` for a pinned molecule |
| `chemistry.rings` | `{ requestId, pageId, objectId, representation }` → revision, warnings and native atom and bond IDs for each ring. Only `drawable` rings carry renderer keys. | `chemistry.compute` and `document.read` for the pinned graph and depiction |
| `depiction.measure` | `{ requestId, pageId, target, preview? }` → ink bounds, object and atom label bounds, nominal and measured bond lengths, unsupported object types and warnings. Units are document units. | `document.read` for pinned depiction data |
| `depiction.renderRegion` | `{ requestId, pageId, target, widthPx, heightPx, preview? }` → PNG base64, page-space bounds, image dimensions and warnings. | `document.read` for the pinned image |
| `depiction.planLayout` | `{ requestId, pageId, spec, preview? }` → proposed objects, translations and warnings. Specs describe a reaction or a grid. | `document.read` for pinned objects and style defaults |
| `depiction.listStylePresets` | `{ requestId }` → native preset IDs/names and the pinned document's effective drawing and text defaults. | `document.read` for document defaults |
| `depiction.planStyle` | `{ requestId, pageId, objectIds, presetId?, targetBondLength?, preview? }` → proposed updates, affected IDs and warnings. Supply a preset, a target bond length in document units, or both. | `document.read` for pinned objects and styles |

Selections, revisions and insertion receipts use page-scoped object IDs. A request ID identifies
host state. Subsequent calls also need a live invocation bound to the request or session. The
request follows its original document when the active tab changes. Replacing or closing that
document ends the request and its tool sessions. A region target has `kind: "region"` and
`bounds: { x, y, width, height }` in page units. An objects target has `kind: "objects"` and
`objectIds`. Preview patches are flat native patches evaluated as temporary inputs to the planner
or renderer.

Patch preconditions are `{ kind: "objectRevision", pageId, objectId, token }` and
`{ kind: "pageAtLeast", pageId, width, height }`. Revision tokens come from the pinned context
or read. Preconditions can depend on read-only anchors. Edits remain scoped to the initial
selection and committed insertions. Chemical expectations pair `sourceSmiles` with either
`{ kind: "object", pageId, objectId }` for an edited molecule or
`{ kind: "insertion", opIndex }` for an inserted molecule. `opIndex` is the zero-based position
in the flat patch or zero for a single operation. Each insertion receipt maps that index to the
final page ID, object ID and revision. Failures include `stale`, `scope`, `chemistry`,
`cancelled`, `limit` and `interrupted`. A refused patch yields no receipt or undo entry. A plugin
declaring `^0.1.27` or later may also find a [`reason` and `details`](#refusal-reasons-and-details)
on the failure; an older one receives the same code and message without them.

Successful writes through `applyRequestPatch`, `applyPatch` or `insertTable` during the bound
invocation share a single labelled Undo entry. The host verifies the final normalized chemistry and
selects the changed objects. A drawing edit after the request's first write makes further writes
return `interrupted` if they would need another entry. Undo and redo restore the recorded states.

Use `requestPageSpace` to ask about a proposed rectangle in page units before committing. Use the
page revision from the pinned context or read. Pass an answered decision back with
`pageSpace: { pageId, decisionId }`. The decision applies to that request, page instance, revision
and bounds. A write requiring space outside those bounds or using a stale decision is refused.
`fits` needs no question. `keep` allows reflow or a write at the existing page size. After
`enlarge`, the host computes page growth and any whole-page translation from the actual patch.
An overflow write without a decision reference asks about the normalized fit. Repeating a
page-space question at the same revision with the same bounds reuses the answer. A new revision
or different bounds require a fresh decision. Timeout or cancellation leaves the question
unanswered.

```ts
// Inside the initiating command or a dispatched tool with write permissions.
// Obtain pageId and revision from getContext or readRequest.
const space = await context.requests?.requestPageSpace?.({
  requestId, pageId, revision, requiredBounds: { x: -12, y: 40, width: 230, height: 90 }
});
if (space?.ok && space.value.outcome !== "unanswered") {
  const receipt = await context.documents.applyRequestPatch?.({
    requestId, patch,
    pageSpace: { pageId, decisionId: space.value.decisionId }
  });
  // Check receipt.ok before using the committed object IDs.
}
```

An open session freezes its definitions. Each definition supplies a unique `name`,
`description` and object-root `inputSchema`. Omit `hostTools` for a catalog consisting only
of plugin definitions. An explicit `hostTools` list selects published compatibility tools and
must have distinct names across both providers. Neither operation confers external process or
transport permissions. The embedding host checks those permissions and user consent separately.
Register `onToolCall(context, { requestId, sessionId, name, input }, signal)` for session calls.
It returns a typed result with JSON data on success. The host validates arguments against the
session schema before dispatch. Check the abort signal during work and release resources on
cancellation. Only dispatched tools receive an invocation context.

Tool input schemas accept single `type` declarations for object, array, string, integer, number,
boolean and null. Every type may have `description` and `enum`. Objects support `properties`,
`required` (declared property names), and boolean `additionalProperties` (JSON Schema's default
is true). Arrays require a single schema in `items` and support `minItems` and `maxItems`.
Strings support `minLength` and `maxLength`, and numbers and integers support inclusive
`minimum` and `maximum`. Keywords outside this subset, including references, combinators,
formats and patterns, are rejected.

With `document.read`, a plugin may register `onActiveDocumentChanged({ documentKey, sequence })`.
The opaque key identifies the newly active document instance, or is `null` when no document is
active. The sequence orders notifications on tab switches, document replacement and close.
Edits that keep the same document instance leave its key and sequence unchanged. A packaged
worker receives the current event once it starts and opts in. Disabling the plugin removes
its subscription. Events grant no invocation context and leave existing request bindings intact.
Protocol v1 workers opt in during startup to request capabilities, tool calls and
document-change delivery.

`PluginRequestLimits` defines independent work limits. A session has up to 32 tools across
providers, names of 1–48 lowercase letters/digits/underscores starting with a letter, descriptions
of up to 1,000 characters, 16 KiB per schema and 128 KiB for the complete open request. Direct
requests and results use 1 MiB and 8 MiB UTF-8 JSON envelopes, with at most 32 nesting levels,
250,000 values and 1,024 keys per object. Reads return at most 64 objects per result and context
includes up to 256 pages. Patches, object targets and proposed results use at most 256 entries
per list, with 2,500 atoms and 5,000 bonds per native molecule. Inspection is limited to 500
heavy atoms, 5,000 characters for SMILES and 262,144 UTF-16 code units for a molfile. PNGs use at
most 4,096 pixels per edge, 4,194,304 pixels total and 2 MiB decoded. Per worker, the transport
allows up to 16 pending request capability calls, 16 pending document-change notifications and
four concurrent tool calls. A cancelled tool keeps its slot until the handler settles or its
worker stops.

## Manifest + registration

Export a validated manifest and register it with the host (the desktop does this in
`registerBundledPlugins.ts`):

```ts
import { parsePluginManifest } from "@chemdraft/plugin-api";

export const widgetManifest = parsePluginManifest({
  id: "org.yourorg.widget",
  name: "Widget",
  version: "0.1.0",
  apiVersion: "^0.1.0",
  entry: "src/index.ts",
  permissions: ["selection.read", "analysis.write", "ui.menu", "ui.panel"],
  contributes: {
    commands: [{ id: "plugin.widget.run", title: "Run Widget", requiredPermissions: ["selection.read"] }],
    menus: [{ id: "menu.widget.run", title: "Run Widget", commandId: "plugin.widget.run", location: "analyze", requiredPermissions: ["ui.menu"] }],
    panels: [{ id: "panel.widget.result", title: "Widget Result", requiredPermissions: ["ui.panel"] }]
  }
});
```

Command ids are `plugin.<name>.<action>`, menus `menu.<name>.<action>`, panels
`panel.<name>.<name>`, and analyzers `analyzer.<name>.<name>`. The parser normalizes the older
`plugin.<name>.<name>` analyzer-id spelling only so already-built NMR packages remain loadable; new
source must use the canonical analyzer namespace.

## Command handler

A handler receives a `PluginCommandContext` (plugin identity, permission-gated `selection` / `analysis`
/ `panels` APIs) and returns a value or a `{ ok: false, error }` result. Render output as a declarative
`PluginPanelReport` — the host renders it; plugins never ship React:

```ts
const runWidget: PluginCommandHandler = async (context) => {
  const selection = await context.selection?.getSelection();
  await context.panels?.showReport("panel.widget.result", {
    title: "Widget",
    sections: [{ kind: "keyValue", title: "Result", rows: [{ label: "Atoms", value: String(selection?.objectIds.length ?? 0) }] }]
  });
  return { ok: true };
};
```

Report section kinds: `text`, `keyValue`, `table`, `svg`, `chemicalName`, `linkedFigure` (an interactive
spectrum/structure figure with a generic primary/alternative method model), and the input and media
kinds `prompt`, `actions` and `image` (API 0.1.10; see [Panel input](#panel-input-and-canvas-overlays-0110014)
below).

### Live panels and page molecules (0.1.28)

Declare `apiVersion: "^0.1.28"` for either feature.

**Live re-run.** A panel report that sets `liveRerun: true` together with `rerunCommandId` is
re-run by the host whenever the active document changes while that panel is open, in the app or in
its own window. The host waits 250 ms after the last change, then invokes `rerunCommandId` through
the same per-plugin queue as the "Run again" button, so a run never overlaps the previous one and the
latest edit wins. Selection and viewport changes do not count, and neither does your own panel
update. Live re-runs stop when the panel closes, the plugin is disabled or removed, or a report
without `liveRerun` replaces it. `rerunCommandId` must be a command your own plugin registers:
for any other command (a core command such as undo, or another plugin's) the host ignores
`liveRerun`, still shows the report, and records the reason in plugin diagnostics. Edits your own
plugin's commands commit through `documents.applyPatch` or a request's
`documents.applyRequestPatch` do not re-run your live panel; edits by the user or other plugins do,
and so do undo and redo, even back to a state your plugin wrote. A live
panel hides the "out of date" banner while its re-run is scheduled or running, and shows it when its
last run failed or its result is out of date with nothing pending. `liveRerun` without
`rerunCommandId` fails validation. Keep the command fast.

**Every molecule on the page.** `context.documents.getMolecules()` (permission `document.read`)
returns every molecule on the active page, in page order and regardless of selection, each in the
shape `selection.getSelection()` returns per molecule (`objectId`, `pageId`, `structureFormat`,
`structure` — a molfile written from the drawn graph — and `sourceFingerprint`). Without
`document.read` the call is refused like any other ungranted capability.

```ts
const livePredict: PluginCommandHandler = async (context) => {
  const molecules = await context.documents.getMolecules();
  const drawn = molecules[0];
  await context.panels?.showReport("panel.nmrgame.live", {
    title: "Your molecule",
    sections: [{ kind: "text", body: drawn ? `Predicting for ${drawn.objectId}` : "Draw a molecule to begin." }],
    rerunCommandId: "plugin.nmrgame.predict",
    liveRerun: true
  });
  return { ok: true };
};
```

For rule-based shift estimates, set `linkedFigure.spectrum.peaks[i].estimated: true` on each
estimated peak (`PluginLinkedFigurePeak` already includes this optional boolean). A report caption
alone does not identify the estimated rows to the host; map any provider-specific `source:
"rule-estimate"` flag to `estimated: true` when building the report. For example:
`{ id: "c0", ppm: 42.5, intensity: 1, atomIndices: [0], estimated: true }`.
The host retains this disclosure in JCAMP-DX comments listing ppm and zero-based structure atom
indices, and in SVG captions shared by PNG, PDF and image clipboard exports. Method labels apply
only to non-estimated primary peaks when estimates are present. Exports without estimates retain
their existing output. There is no spectrum CSV export in the host.

### Panel report limits

API 0.1.19 rejects an entire report when any limit is exceeded; it never truncates content.
`PluginPanelReportLimits` exports the ceilings. `panels.showReport` validates before forwarding
anything to a panel, preserving the previous report on failure. Its rejected promise carries a
specific Zod issue, for example `linkedFigure peaks: 50001 exceeds the limit of 50000`.
The existing command failure path displays the error in the desktop status line (and analyzer
notice for analyzer commands); the worker capability error preserves the same message.

| Content | Maximum |
| --- | --- |
| Entire report, UTF-8 JSON including field names and escaping | 134,217,728 bytes (128 MiB) |
| Sections | 300 |
| Each string (titles, labels, captions, method labels, nucleus, cells, text, source ids, etc.) | 1,048,576 UTF-16 code units |
| SVG / image data URI | 512,000 / 1,048,576 code units |
| Peaks, across all linked figures | 50,000 |
| Atom indices per peak / across the report | 4,000 / 100,000 |
| Couplings per peak / across the report | 16 / 160,000 |
| Structure atoms / bonds, across all figures | 10,000 / 20,000 |
| Table rows, across tables | 50,000 |
| Table columns / cells per row | 256 / 256 |
| Table cells, including column headers, across tables | 256,000 |
| Key/value rows, across sections | 5,000 |
| Chemical-name warnings, across sections | 10,000 |

These are independent ceilings: a report must satisfy all of them together. Existing smaller
limits still apply: solvent 120, alternative marker 8, control ids 64, select values 100,
20 select options, 8 action buttons, prompt `maxLength` 20,000 and `rows` 12, and control
payloads 4,000 serialized characters. Numbers anywhere in a report must be finite; `NaN`
and positive/negative infinity are refused. Atom and bond endpoint indices and peak assignments
must be non-negative integers; with structure geometry present, each must name a declared atom
index, and structure atom indices must be unique. Without geometry there is no upper reference
bound. The SDK also refuses cycles, accessors, non-JSON objects, nesting deeper than 128,
objects with more than 256 own fields, and traversal beyond 2,000,000 nodes before schema parsing.
The byte limit applies both before parsing and after defaults are filled in; an early size error
reports the observed lower bound as `report serialized bytes (at least)`.

The capacity tests generate synthetic data in memory: a 300-heavy-atom example expanded to
900 explicit atoms/assignments and 14,400 coupling entries, and a long Assistant reply with
eight near-1-MiB image sections. These test capacities, not prediction accuracy.

Unreleased **0.1.19** also exports snapshotPanelReport(raw, overrides?), the bounded detached
plain-data walk used before Zod. Overrides parameterise the existing ceilings. The overlay host
snapshots the request directly with a 2 MiB traversal envelope, then applies
PluginOverlayContentRequestSchema: 20 sections and 64 KiB of UTF-8 section JSON remain the
overlay contract. It never wraps content in an action payload (whose separate limit is 4,000
serialized characters). Getters, iterators, cycles and shared mutable references remain refused
or detached before schema parsing.

## Plugin storage

Declare `plugin.storage` to use `context.storage`, a per-plugin key/value store. Desktop builds
persist it in `app_data_dir/plugins/<pluginId>/storage.json`. The browser build persists the same
JSON document in the page's `localStorage`, one key per plugin (`chemdraft.pluginStorage.<pluginId>`),
so values survive a reload. Both write through a 250 ms debounce (the browser build also saves a
pending change when the page is hidden or reloaded), and both cap a plugin's serialized document at
5 MiB (5,242,880 UTF-8 bytes): a larger save is refused with the diagnostic "Plugin storage payload
exceeds 5242880 bytes.", the values stay readable in memory, and later smaller saves go through.
Browser storage is per origin and shared by every plugin on it, so the browser's own quota may be
reached first. If the browser blocks `localStorage` (site data disabled), refuses a save (quota
exceeded), or the stored document cannot be read, storage keeps working in memory for the rest of the
session and the host logs one diagnostic; `context.storage` never throws those errors at the plugin.
Clearing the site's data in the browser clears plugin storage too.
Explicit **Uninstall clears the plugin's stored settings**, including cached values in the current
session. **Updates keep storage**, as does handing an installed plugin's id back to its bundled copy.
Uninstall stops the plugin and removes its catalog entry before clearing storage, so pending saves
cannot recreate it. If deletion fails, uninstall still completes and reports that the stored settings
could not be deleted; those settings may remain on disk. In the browser build, preloaded plugins
cannot be uninstalled, so their stored values are kept; turning a plugin off does not clear them.
Plugin ids cannot end in a dot (Windows strips trailing dots). If another installed or bundled
plugin has the same id ignoring letter case, uninstall preserves their shared settings and logs why.
Removing an empty storage folder is best-effort; a folder cleanup failure does not make deletion of
`storage.json` fail. The plugin list and recognition-engine removal offer still update when deleting
the settings file fails.

## One-line text prompts

A plugin declaring `ui.panel` may ask for one line of text from inside one of its own command
handlers. The desktop renders core-owned modal chrome and shows the manifest-declared name and id of
the plugin that invoked it. The host guarantees which plugin made the request; it does not attest that
the plugin's self-declared display name is honest:

```ts
const answer = await context.dialogs?.promptText({
  title: "Insert from chemical name",
  label: "Chemical name",
  placeholder: "e.g. 2-acetyloxybenzoic acid",
  submitLabel: "Convert",
  maxLength: 500
});

if (answer?.status === "submitted") {
  // answer.value is exactly what the user typed; trim or otherwise interpret it here if appropriate.
}
```

`dialogs` is absent without `ui.panel` and present with it, whether the plugin runs in-process or in its
worker. An embedding host that has no prompt UI rejects the call with a plain error rather than hiding
the capability, so both execution paths see the same shape. `promptText` rejects outside that plugin's active command
invocation, and each command invocation may call it at most once (including after its first prompt has
settled). Only a prompt the user was actually shown uses up that allowance: a call the host refuses
first — an invalid request, another of the plugin's prompts still open, or a host with no prompt UI —
leaves it, so a corrected retry in the same invocation still works. Submit is disabled for an empty field; cancellation returns `{ status: "cancelled" }`.
Disabling, unregistering, or terminating the plugin while its prompt is open also cancels it.

`maxLength` (1–2,000, default 500) and `initialValue` count UTF-16 code units, but the desktop app
carries the question and its answer in native messages of fixed size, so the effective limits can be
smaller. The desktop byte limits count the text as it is sent: UTF-8 after JSON string escaping, so
most characters cost their UTF-8 size (1 byte for ASCII, 3 for most CJK), a quotation mark or
backslash costs 2 bytes, and a control character costs 2 (a tab or newline) or 6. An `initialValue` of at
most 1,600 such bytes (for example 533 CJK characters) is always shown whole, except that NUL (U+0000) characters are removed (no other character is stripped); a longer one may be cut
at a character boundary. An answer is limited to `maxLength` and to about 2,800 such bytes (for
example 933 CJK characters): the window keeps Submit off for a longer one. The browser build has
neither byte limit.

## Questions with buttons (0.1.29)

A plugin declaring `ui.panel` and `apiVersion: "^0.1.29"` may ask the user a question with one to
three buttons from inside one of its own command handlers. Availability is exactly as for
`promptText`: `dialogs` is present with `ui.panel` whether the plugin runs in-process or in its
worker, and a host with no question UI rejects the call. `ask` is typed optional, so write
`context.dialogs?.ask?.(...)`:

```ts
const answer = await context.dialogs?.ask?.({
  title: "Replace the spectrum?",
  message: "The panel already shows a spectrum for this molecule.\n\n- Replace discards it\n- Keep leaves it as it is",
  buttons: [
    { id: "keep", label: "Keep" },
    { id: "replace", label: "Replace", primary: true }
  ],
  dismissible: true // the default
});

if (answer?.status === "chosen" && answer.buttonId === "replace") {
  // ...
} // otherwise { status: "dismissed" }, or the chosen button's id
```

The request is validated by `PluginAskRequestSchema` (strict; lengths in UTF-16 code units):

- `title`: 1–120 characters, one line.
- `message`: 1–4,000 characters of **plain text**. A blank line separates paragraphs, and a run of
  lines that all start with `- ` (or all with `1. `, `2. `, …) may be shown as a list. Nothing else is
  interpreted: no HTML, no markdown; the host renders the text as text, so `<b>` or `**` appear
  literally. Line endings are normalised to `\n`. Control characters other than tab and newline,
  and unpaired surrogates, are refused.
- `buttons`: 1–3 of `{ id, label, primary? }`. `id` is 1–40 characters of `a-z`, `0-9`, `.`, `_`
  and `-`, unique within the question; `label` is 1–60 characters, one line; at most one button is
  `primary`. Focus starts on the primary button (on the first button when none is primary).
- `dismissible` (default `true`): whether Escape, Cmd+. (macOS), Cmd/Ctrl+W, the window's close
  button or a click on the backdrop may close the question without a choice. With `false` the user
  must choose a button.

The result is `{ status: "chosen", buttonId }` (always one of the question's own ids) or
`{ status: "dismissed" }`. A question also ends as dismissed, whatever `dismissible` says, when the
asking command returns or is cancelled, when the plugin is disabled or unregistered, or when the
document tab the command started on closes. So do not return from the command before you have the
answer.

`ask` rejects outside the plugin's active command invocation. Unlike `promptText`, a command may ask
more than once, **one question at a time**: a second `ask` while the plugin's first is still open
rejects at once with a `PluginHostError` (`already has an open dialogs.ask question`); it does not
queue. Await each answer before asking again. Questions from different plugins queue in the host and
are shown one at a time.

In the browser build the question is an in-page modal over the document (never a browser window or
popup); on desktop it is its own small native window owned by the document window, centred over it
the first time, like `promptText`. Both name the requesting plugin.

## External tools (0.1.8)

`context.tools` lets a plugin use host-managed AI command-line tools (`claude` and `codex`). Declare
both `assistant.run` and `native.execute`, and `apiVersion: "^0.1.8"`. The capability is absent
without either permission, and every method re-checks both when called. Manifest validation refuses
`assistant.run` without `native.execute` because external tools spawn processes. The
host obtains consent separately for each plugin and each tool, so a plugin must be prepared for
install or run to be declined.

Plugins send typed tool requests, never argv, environment variables, or file paths. The host renders
the fixed command line and owns installation, sign-in, process lifecycle, and output limits. A
long-running command can poll with `tools.poll` (up to one second of waiting) while its submitting
command remains active. Stopping a run is a separate plugin command that calls `tools.cancel`; do not
try to cancel by ending the submitting command.

## Host-owned image acquisition

A plugin declaring `image.read` may request a user-selected image only while one of its own commands
is executing:

```ts
const result = await context.images?.requestImage({
  title: "Recognize Structure from Image",
  // Omit `sources` to offer every provider this host currently has.
  sources: ["file", "screenRegion"]
});

if (result?.status === "provided") {
  const { mediaType, bytes, width, height, source, fileName } = result.image;
}
```

`images` is absent without `image.read`, and a retained method rejects after its command ends. The
result is `provided`, `cancelled`, or `unavailable` with a reason. Image bytes are a `Uint8Array`, not
base64: typed arrays cross the worker transport through structured clone without base64's expansion.
The host rejects images larger than 25 MB or 8192 pixels on either side. Supported media types are
PNG, JPEG, TIFF, and WebP. A plugin receives bytes only after the user explicitly chooses a file or
screen region; this permission does not grant arbitrary filesystem or whole-screen access.

## Bundled models in the CLI and MCP server

The headless NMR command and `predict_nmr` MCP tool load a source checkout only when its plugin ID
and directory are listed in the owner's [trust file](../../packages/chemdraft-cli/README.md#plugin-trust-file).
`CHEMDRAFT_NMR_PLUGIN_DIR` selects a checkout. Declare `model.load` to let the CLI pass a
scoped asset reader into the NMR runtime's existing `fetchAsset` option. In the installed desktop
package, the runtime reads those assets through the same-origin package mechanism.

The headless adapter converts the runtime's module-relative `file:` asset references to filesystem
paths and refuses remote URLs. The host reader follows symlinks when resolving the path and checks
that the result is inside the trusted checkout. It opens the resolved file once, checks that the
path still resolves to the same location, and reads through the handle only if it is a regular file
with matching bigint device and inode IDs from path stats before and after opening. It refuses a
zero inode ID and files that exceed 256 MiB at open or during reading. These checks use separate
filesystem calls and rely on Node's file IDs, which some Windows filesystems may report without
guaranteeing uniqueness. Repeated concurrent path changes or nonunique IDs can defeat verification.
The CLI and MCP server refuse `model.download` at manifest validation. Headless plugins execute as
trusted Node code. The scope applies to the host reader.

## Host-owned structure recognition

API 0.1.6 exposes local image recognition without giving a plugin model installation or native-call
authority. Declare all four capability permissions — `image.read`, `ml.inference`, `model.load`, and
`native.execute` — then pass the exact image returned by `requestImage` during the same command:

```ts
const selected = await context.images?.requestImage({
  title: "Recognize Structure from Image",
  sources: ["file", "screenRegion"]
});
if (selected?.status !== "provided") return;

const recognized = await context.recognition?.recognizeStructure(selected.image);
if (recognized?.status === "recognized") {
  // Validate warnings and submit recognized.result.proposedPatch with documents.proposePatch.
}
```

`recognition` is absent if any one permission is missing. The host rejects an image constructed by the
plugin, modified after selection, retained from another invocation, or used after the command ends.
If the local engine is absent, the host identifies the requesting plugin and offers installation; the
plugin cannot request a download. A plugin declaring all four recognition permissions is a recognizer,
and the host refuses to register one that also declares `model.download` or `document.write` (see
below) — the error names the plugin and the conflicting permissions. Declining the install, or an
install that fails, gives `engineNotInstalled`, which a plugin may explain. Cancelling — the user
cancels a running install, or the command invocation is abandoned — gives `cancelled`: the user
already knows, so the plugin should stay silent. Recognition failures are typed, and successful results include nullable overall
confidence, atom/bond confidence, elapsed time, and engine/model provenance.

MolScribe results remain uncertain inferred output. A recognizer must validate the MOL/SMILES through
available chemistry before proposing it, preserve the source-image preview and applicable uncertainty
warnings, and use `documents.proposePatch`. It must never use `documents.applyPatch` for recognition,
and the host enforces that (below).

**The review describes the recognition as the host saw it.** When the host recognizes an image it keeps
its own record of that recognition: the warnings it attached (engine disagreement across image sizes,
missing scores, validation and import notes), a confidence tier it assigns itself, the recognized bytes,
and the SMILES and MOL block. When a proposal of that recognition is queued — through the
`hostHeldRecognition` reference below, or with a `recognition` review block, or (for a plugin holding
`document.read`) as the host's own insertion — the host attaches that record to it:

- the review block's `confidenceTier`, `sourceImageRef`, `proposedSmiles`, and `proposedMolfile` are the
  host's, whatever the plugin sent. On the desktop the tier is the engine score's tier capped by how far
  the engine's readings agreed, so a split vote is shown as low even if the plugin claims high;
- the proposal's `reason` is the host's, since a plugin's text could claim a confidence the review does
  not show;
- the host's warnings always come first. A plugin may add warnings of its own after them; it cannot
  remove or replace the host's, so passing `warnings: []` hides nothing.

A `recognition` review block on a proposal that no recognition in the same command invocation produced
is refused: only the host may describe a recognition for review.

## Structure naming (0.1.7)

API 0.1.7 exposes `context.chemistry?.structureToName?.({ objectId })` for a molecule in the current
selection, or the page’s only molecule when nothing is selected. An object outside that scope is refused. The desktop host reads the current document itself. Declare all three permissions — `chemistry.compute`, `native.execute`, and
`selection.read` — and declare `apiVersion: "^0.1.7"`. The method is absent if any is missing, and is
valid only during one of the plugin's command invocations. The host reads the selected molecule; a
plugin supplies neither SMILES nor a name, and it cannot request an engine download.

```ts
const result = await context.chemistry?.structureToName?.({ objectId: "molecule-1" });
if (result?.status === "named") {
  await context.panels?.showReport("panel.example.result", {
    title: "Name",
    sections: [{
      kind: "chemicalName",
      label: "Name",
      name: result.name,
      kindLabel: result.kindLabel,
      warnings: result.warnings
    }]
  });
}
```

`named` carries either `preferredIupacName` or `systematicName`, verification provenance, engine
provenance, and warnings. The host fixes `kindLabel` text: it is exactly **“Preferred IUPAC name”** or
**“Systematic name (not the preferred IUPAC name)”**; a plugin must display that value rather than
inventing its own label. `stereoLimitedEvidence` means the name includes stereodescriptors but stereo
naming has limited benchmark evidence. `abbreviationExpanded` records an exact-SMILES conversion that
expanded an abbreviation. `chemicalName` is a declarative report section; the host provides its Copy
button, so a plugin needs no clipboard permission.

Every result status is significant: `declined` means no name passed host policy; its codes are
`noVerifiedName`, `notFullyVerified`, `unsupportedElement`, `unnameable`, `engineLimit`,
`structureNotExact`, and `tooLarge` (the raw naming-engine limit is available as `limitCode` where
applicable). `engineNotInstalled` means the user declined or did not finish host-owned installation;
`cancelled` means the user canceled or abandoned the invocation and the plugin should stay silent;
`unsupported` identifies a platform, host, or OPSIN-runtime limitation; and `failed` has one of
`engineCrashed`, `timeout`, `busy`, `installFailed`, or `invalidResult` plus a message. Never show a
partial or unverified name: only `named` carries a name. A failed engine install is `failed` with `installFailed`, rather than a chemical decline.

For `named`, the host reads the name back through OPSIN and compares host-canonical exact isomeric
SMILES, including formal charge, isotopes, radicals, and stereo. This check cannot catch a name that
Orthonym and OPSIN both misread in the same way, because both use OPSIN 2.9.0; do not describe it as a
proof beyond that limitation.

**`proposedPatch` without `document.read`.** The insertion the host builds for a recognized structure is
laid out against the active document — its page id, an object id derived from the document's object
count, and page-center coordinates. A plugin that did not declare `document.read` must not learn those,
so it receives `proposedPatch.patch` as an opaque `{ op: "hostHeldRecognition", ref }`
(`HostHeldRecognitionPatchOp` in `@chemdraft/plugin-api`). Pass the `proposedPatch` to
`documents.proposePatch` unchanged — adding warnings is fine; the host's reason, warnings, and review
block apply regardless (above) — during the same command invocation; the host substitutes the real insertion, queues it once, and returns a
receipt without the patch. A second proposal of the same `ref`, a forged `ref`, or a proposal after the
command ends is refused. A plugin that holds `document.read` receives the insertion itself, as before.
The official MolScribe plugin declares `document.proposePatch`, not `document.read`, and spreads
`proposedPatch` unchanged, so it takes this path with no code change.

## 3D chemistry (0.1.15)

Declare `chemistry.compute` and `apiVersion: "^0.1.15"` to receive the optional
`context.chemistry` methods `embed3d`, `minimize3d`, and `flatten3d`. They are available only while
one of the plugin's own commands is running. They use the app's in-process RDKit WASM worker: they
do not start a process, use the network, or require a new permission.

Use this sequence for a genuine host–guest or other multi-component complex. It embeds each
component independently, lets the plugin arrange their relative positions, then relaxes the complex
and writes the returned native molecules through the normal patch capability:

```ts
const embedded = await context.chemistry?.embed3d?.({
  components: [{ smiles: hostSmiles }, { smiles: guestSmiles }],
  seed: 42
});
if (!embedded) throw new Error("3D chemistry is unavailable");

// Arrange the guest relative to the host by changing coordinates only.
const arranged = moveComponent(embedded.model, 1, { x: 4, y: 0, z: 0 });
const minimized = await context.chemistry?.minimize3d?.({
  model: arranged,
  interfragment: true,
  maxIters: 10_000
});
if (!minimized) throw new Error("3D chemistry is unavailable");
if (minimized.clash) throw new Error("Clashing 3D model; retry with another arrangement before insertion.");

const flattened = await context.chemistry?.flatten3d?.({
  model: minimized.model,
  view: "auto"
});
if (!flattened) throw new Error("3D chemistry is unavailable");

// Declare document.read and document.write for this insertion sequence.
const documents = context.documents;
if (!documents?.applyPatch) throw new Error("Document writing is unavailable");
const document = await documents.getActiveDocument();
const pageId = document?.pages[0]?.id;
if (!pageId) throw new Error("No document page is available");
await documents.applyPatch({
  reason: "Insert complex",
  patch: {
    op: "batch",
    patches: flattened.objects.map((object) => ({ op: "addObject", pageId, object }))
  }
});
```

`embed3d({ components, seed? })` accepts 1–8 `{ smiles }` components and defaults `seed` to 42. It
creates explicit hydrogens, uses ETKDGv3 per component, and puts components side by side. The plugin
is responsible for positioning one component relative to another before minimization. It returns
`{ model, method, warnings }`.
`minimize3d({ model, forceField?, interfragment, maxIters? })` accepts `mmff94s` (the default),
`mmff94`, or `uff`; `maxIters` is at most 20,000. `interfragment` is required. Set it to `true` for
the forces between components of a complex; it is refused for a single component. The returned force
field result names the field, reports `converged`, `not-converged`, or `setup-failed`, energy, and
the iterations budget; it may also report the closest inter-component heavy-atom distance in Angstrom. The complete
result is `{ model, forceField, clash, closestInterComponentHeavyAtomA?, method, warnings }`.
`clash` is a boolean, true when the closest inter-component heavy-atom contact is below 2.2 A,
even when the force field reports `converged` or interactions are off. Single-component models
return `clash: false` and omit the distance. A clash adds a specific warning naming the distance
and the two atoms. Callers must not insert a clashing model. Screen starting arrangements for
contacts and interpenetrating rings/chains, and retry with another arrangement; local minimization
does not search for an unthreaded geometry or guarantee that a converged structure is usable.
`flatten3d` independently refuses contacts below 2.2 A, including plugin-edited coordinates.
The host screens the verified model before worker dispatch, so even a cold worker cannot delay
this refusal behind RDKit startup:
`flatten3d refused a clashing model: closest inter-component heavy-atom contact is 1.850 A between C atom 1 (component 1) and O atom 10 (component 2); below 2.2 A. Retry with another arrangement.`
These atom indices are one-based in the complete model; component numbers are one-based too.

The model includes a host-signed `modelToken` over its atoms and bonds. A plugin may change its
coordinates, but never its chemical graph. `flatten3d({ model, view })` accepts an orthonormal,
row-major 3×3 rotation (nine numbers) or `"auto"`; it returns one native molecule per component,
2D coordinates, wedges/hashes for input-specified centers, `depthByAtom`, and warnings. It uses the same
flattening as Spin 3D and refuses a component whose stereochemistry would not survive. It returns
`{ objects, depthByAtom, method, warnings }`: inserting them requires `document.write` and
`documents.applyPatch`, so each call (including one batch) creates one labeled undo entry.
Returned molecule frames use the same padded atom/label bounds as SMILES paste, without changing
projected atoms or `depthByAtom`. Placement measures molecules by the union of their frame and atom
extents, even for plugin-supplied objects with inconsistent frames; other objects use their existing bounds.
The host preserves authored positions when the inserted group's combined bounds are fully inside
the page. A group overlapping the page but sticking out is nudged by the smallest translation
that brings the whole group inside. A group entirely outside the page is translated to the visible
page center, clamped inside page bounds, before that commit. A group referencing any object that
existed before the patch (including atom-anchored charges and arrows) is never moved. Relative positions are preserved and
changed objects stay selected. Oversized groups retain their authored geometry for the host's page
question, rather than being rejected or rescaled. After placement, an insertion or geometry edit that
still extends beyond the page opens a native message box: “This doesn't fit on the page. Enlarge the
page to fit? Content on the page may shift to make room.” **Enlarge** records the larger layout with
the patch in its existing undo entry. For left/top overflow, the host translates every object on the
affected page right/down by the overflow, including pre-existing content and the new objects.
It grows the opposite sides as needed to keep all content on the page. Chemical identity and relative
positions stay intact; other pages stay unchanged. Only the patch's inserted/edited objects remain
selected, and host-shifted objects do not enter the plugin's editable scope. Undo restores the original
page size and all positions exactly; redo restores the saved result without another question.
**Keep Page Size** applies the same objects at the same coordinates without resizing. A command asks
at most once across all its patch calls (each call still has its own undo entry), and its receipt is returned only after the answer and commit. A changed or closed
drawing invalidates a pending plan. Legacy assistant tool calls and direct patches share one decision
for the entire request. Public request tools bind consent to the page revision and geometry. Both
paths retain a single undo entry per request. An explicit Keep Page Size keeps all requested content.
Cancellation and unanswered assistant questions retain their refusal behavior.
See [the page-enlargement inventory and translation policy](../architecture/page-enlargement.md).
Colliding inserted object ids are rebased to fresh ids. All native references within the batch,
including attachment points on superatoms and R-groups (standalone or inside molecules), follow
the rebased objects, including self and forward insertion references. Atom and bond ids remain local
to their molecule and unchanged; opaque strings and original source ids are preserved.
Flatten outputs retain input atoms, including separate explicit H atoms from the input SMILES,
and omit H atoms added only to build the 3D model. Wedges/hashes are reconciled on the retained
graph; canonical isomeric SMILES must still match. `depthByAtom` is indexed by each returned native
molecule's atom order, centered on that retained atom centroid and rotated into view, in Angstrom.
It is not indexed by the model's full explicit-H atom list.

Each SMILES is limited to 5,000 characters; all components together are limited to 500 heavy atoms.
Embedding has one total budget of 15 seconds multiplied by the supplied component count;
minimization has 60 seconds and flattening 5 seconds. Queue time counts inside that budget,
including both the plugin queue and the app-wide worker queue; component progress never resets it.
An assigned cold worker's module/WASM startup has its own bounded 30-second budget, excluded from
both work timers. Readiness resumes the remaining work budget, preserving queue time already spent.
The refusal is `<method> worker startup timed out after 30 seconds.`; work/queue expiry remains
`<method> timed out after <seconds> seconds including queue time.`. Queueing behind another call's
startup still counts. Warm PEG2/PEG8 Node measurements and the rationale for keeping the fixed
five-second flatten budget are in `apps/desktop/src/chemistry3d/README.md`.
Each plugin may run one 3D call and queue eight; further calls
fail with `Plugin "<id>" 3D chemistry is busy: at most 1 running call and 8 queued calls are allowed.`
The app shares at most two reusable RDKit 3D workers. Command end cancels running work and clears
that plugin's queue; timeout or cancellation terminates the affected worker.
Minimization checks only the tetrahedral centers and E/Z bonds explicitly specified in each
component's signed SMILES, both before and after optimization. Unspecified sites are ignored.
Refusals identify the component and one-based center or bond, for example
`Component 1: minimize3d input would change specified tetrahedral stereo at centre 2; restore the input geometry.`
or `Component 1: minimize3d result would change specified E/Z stereo at bond 2-3; restore the input geometry.`
Flattening checks incoming geometry by the same rule (phase `flatten3d input`), keeps specified
stereo, and never adds wedges/hashes at unspecified tetrahedral sites. A stereogenic double bond
without E/Z in the signed SMILES becomes a native `stereo: "either"` bond, preserving unspecified
intent through MOL serialization and later Spin 3D flattening. Specified `/` or `\` stereo must
survive projection and final canonical isomeric SMILES read-back. RDKit perceives potential E/Z;
carbonyls, terminal and symmetric alkenes, small-ring double bonds, aromatic rings, and a symmetric
TTF central double bond receive no either flag. `embed3d` and `minimize3d` also accept unspecified E/Z.

Native drawing atoms have no isotope mass field. `flatten3d` therefore refuses isotopic components
before depiction or view search:
`Component 1 ([13CH3]CO) carries isotope labels (13C), which ChemDraft drawings cannot store yet; flatten3d refuses rather than drop them.`
`embed3d` and `minimize3d` still accept and preserve isotopes in the 3D-only model.
Do not call `minimize3d` for a single
molecule: normal 2D layout (`structureFromSmiles`) is its appropriate path and does not pay for 3D.

Every result records this method contract: **RDKit MinimalLib Release_2026_03_3 + patches
0001-0008; ETKDGv3 seed; force field; nonbonded cutoff 10 A; gas phase; no counterions or solvent;
energies rank starting geometries only and are not binding energies; a local minimum, not an
equilibrium structure.** A plugin must never present the energy to users as meaningful.

## Panel input and canvas overlays (0.1.10–0.1.14)

API 0.1.10 lets a report contain interactive, host-rendered sections. Declare
`apiVersion: "^0.1.10"`; add `ui.panel` for a panel and `ui.canvas` for a canvas overlay. Panels
may also declare `preferredWindowSize: { width, height }`, where both values are positive integers.
It is a preferred native-window size, not a fixed frame.

Set the panel contribution's `commandId` to the command that opens it and calls
`context.panels.showReport(panelId, report)`. The overlay's "Open …" link invokes that command;
creating a native window alone cannot initialize plugin content. Older packages without this field
can use an unambiguous owned menu command whose title matches the panel title (a trailing ellipsis
is ignored). Prefer the explicit field, especially for plugins with multiple panels or menus.

`PluginPanelReport.sections` adds these section kinds. Control and section ids use
`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$` and must be unique within the report.

- `prompt` has `id`, `commandId`, and optional `title`, `label`, `placeholder`, `submitLabel`
  (default `"Send"`), `hint`, and `disabled`. Its `maxLength` is 1–20,000 (default 4,000), and
  `rows` is 1–12 (default 3). It may have one `select`: `{ id, label, value, options,
  commandId? }`, with 1–20 `{ value, label }` options and values no longer than 100 characters.
- `actions` has `id`, optional `title`, and 1–8 buttons. A button has `id`, `label`, `commandId`,
  optional JSON-serialisable `payload` (at most 4,000 characters), optional `disabled`, and a
  `tone` of `default`, `primary`, or `danger`.
- `image` has `dataUri`, `alt`, and optional `title`, `caption`, and positive-integer `maxWidthPx`.
  The data URI is base64 `image/png`, `image/jpeg`, or `image/webp`, at most 1 MiB.

When a user activates a control, its handler receives `context.input`. It contains `source`
(`"panel"` or `"overlay"`), exactly the matching `panelId` or `overlayId`, `sectionId`, and
`control` (`"prompt"`, `"select"`, or `"button"`), plus `controlId`, `text`, `selected`, or
`payload` when that control supplies one. Treat it as invocation-scoped input, not stored UI state.
The host takes the command id, button payload, select options, and input limits from the live report
in the document window — never from the detached panel's message. It refuses unknown, disabled,
foreign, or over-limit controls. The textarea itself is never disabled while an action is pending,
because doing so would end its native input-focus lease; only Send and the select become unavailable.
Its draft clears only after the host accepts the action.

The host acknowledges a panel or overlay submission as soon as it **accepts and queues** the
command; it does not wait for a long-running command such as an AI run. The accepted draft therefore
clears immediately. A **host refusal** — a stale or closed panel, disabled control, too-long text,
unknown option, or foreign command — keeps the draft and appears inline. A refusal or failure decided
by the plugin's own command is the plugin's to report in its panel or overlay content (for example, a
transcript line or `overlays.setStatus`); the document status line also reports command failures.

The native **Plugins** menu is the `plugins` menu location. A plugin may also contribute at most one
`canvasOverlays` entry. It requires `ui.canvas` and has an `overlay.<plugin>.<name>` id, a title of
at most 80 characters, a base64 PNG or SVG data-URI icon of at most 64 KB, the overlay command id,
the same `prompt` declaration, an optional `defaultCorner` (`bottom-right` by default; also
`bottom-left`, `top-right`, or `top-left`), and optional required permissions. `context.overlays?.setStatus({
overlayId, text })` updates its status line; text is at most 120 characters (an empty string clears
it). Per AGENTS.md §12, this icon-plus-prompt widget is the only allowed in-viewport plugin surface:
one declared overlay per plugin. Panels, palettes, and dialogs remain separate floating native
windows.

API **0.1.11** adds `context.overlays.setTranscript({ overlayId, entries })`; declare `^0.1.11`
when using it. This replaces the owned overlay's conversation with at most 50 entries of
`{ role: "user" | "assistant" | "tool" | "notice" | "error", text: string }`. Text is at most
4,000 characters per entry; the UTF-8 JSON serialization of the entries array, including JSON
overhead, must fit in 64 KiB. An empty array clears it. The host validates these limits and
rechecks `ui.canvas` and ownership on every call, including calls through a worker. Plugins trim
their transcript before sending; the host refuses an oversized transcript rather than truncating it.

The small chat shows the prompt above a scrollable conversation, following new replies only when
the reader is already at the bottom. Errors use the error style. Drag its top-edge handle upward
to grow it while keeping its bottom edge fixed, or downward to shrink it. The default/minimum
height is 220 px (clipped further for a smaller drawing area); height is remembered separately
from position for each document window. Escape collapses without forgetting the height; Enter
sends and Shift+Enter adds a newline. Overlay prompts display one row to preserve room for replies.
Transcript updates use their own runtime subscription and never synchronize toolsets. The floating
panel is optional; a plugin can use its canvas overlay as its complete chat UI.

### Live overlay prompt state (0.1.13–0.1.14)

Declare `apiVersion: "^0.1.13"` to use
`overlays.setContent({ overlayId, sections, prompt: { disabled: true } })` while a request runs.
The optional `prompt` object is strict: it accepts optional boolean `disabled` and, since 0.1.14,
optional string `restoreDraft`; other keys are rejected.
Every `setContent` call replaces this state: `prompt.disabled` overrides the declared overlay prompt,
and omitting `prompt` or `disabled` means not disabled. Send and Enter refuse submission with an
inline hint while busy; the textarea remains editable. The existing `ui.canvas`, ownership, section
limits and command checks still apply. No prompt section is allowed in `sections`.

```ts
await context.overlays?.setContent({ overlayId: "overlay.prompt.main", sections: [], prompt: { disabled: true } });
// After the run, restore sending by replacing content without a prompt override.
await context.overlays?.setContent({ overlayId: "overlay.prompt.main", sections: [] });
```

Declare `apiVersion: "^0.1.14"` to restore a submitted draft after a request fails before sending
(for example, declined consent):

```ts
await context.overlays?.setContent({
  overlayId: "overlay.prompt.main", sections: [], prompt: { restoreDraft: submittedText }
});
```

The host checks `restoreDraft.length <=` the contributed prompt's `maxLength` (at most 20,000).
Each call restores once, only if the current draft is exactly empty. Any text typed since submission,
including whitespace, wins. A skipped restore is consumed too: clearing later never replays it.
Restoration does not submit, focus the prompt, or change the selection. Repeated `setContent` calls
may request the same restoration again; an omitted restore leaves the draft alone.

### Overlay content and opening (0.1.12)

API **0.1.12** adds `overlays.setContent({ overlayId, sections })` and
`overlays.open({ overlayId, focus?: boolean })`. Declare `apiVersion: "^0.1.12"` and
`ui.canvas`; a plugin with no panel needs neither a panel contribution nor `ui.panel`.

`setContent` replaces content above the transcript, using the existing report `text`, `keyValue`,
`actions`, and `image` schemas and the same `PluginReportRenderer` as native panels. It accepts at
most 20 sections whose JSON serialization fits in 64 KiB of UTF-8 (including image data and payloads).
An empty list clears it. Section/button ids must be unique across this content and the permanent
overlay prompt/select; action commands must be declared and registered by this plugin. Button
dispatch resolves the **live** content, refusing removed or disabled controls, and sends
`context.input = { source: "overlay", overlayId, sectionId, control: "button", controlId, payload? }`.
Content updates have their own runtime subscription, separate from contribution/toolset updates.

An overlay grows to fit content up to about 70% of the visible drawing-area height (a larger
user-chosen height is retained), always clamped inside rulers, scrollbars and the status row.
Clearing content restores the remembered height. Updates preserve the prompt draft and focus.
`open` is allowed only while one of the plugin's own commands is running. It expands without
moving focus unless `focus: true`; a menu command can use that option to focus the prompt.
The "Open …" panel shortcut exists only if the plugin contributes a panel. An overlay contribution
can set `showPanelLink: false` to suppress the shortcut even when a panel exists.

```ts
// Inside the plugin's menu/open command. Buttons use this plugin's registered commands.
await context.overlays?.setContent({
  overlayId: "overlay.prompt.main",
  sections: [
    { kind: "text", title: "Setup", body: "Choose an installed provider to begin." },
    { kind: "actions", id: "setup", buttons: [
      { id: "check", label: "Check again", commandId: "plugin.prompt.check" }
    ] }
  ]
});
await context.overlays?.open({ overlayId: "overlay.prompt.main", focus: true });
// After setup: await context.overlays?.setContent({ overlayId: "overlay.prompt.main", sections: [] });
```

```ts
await context.overlays?.setTranscript({
  overlayId: "overlay.prompt.main",
  entries: [
    { role: "user", text: "Draw water" },
    { role: "assistant", text: "Water is on the page." }
  ]
});
```

```ts
export const manifest = parsePluginManifest({
  id: "org.example.prompt", name: "Prompt", version: "0.1.0", apiVersion: "^0.1.10", entry: "src/index.ts",
  permissions: ["ui.panel", "ui.canvas", "ui.menu"],
  contributes: {
    commands: [{ id: "plugin.prompt.send", title: "Send" }, { id: "plugin.prompt.open", title: "Open Prompt" }],
    menus: [{ id: "menu.prompt.open", title: "Prompt…", commandId: "plugin.prompt.open", location: "plugins" }],
    panels: [{ id: "panel.prompt.main", title: "Prompt", commandId: "plugin.prompt.open", preferredWindowSize: { width: 420, height: 560 } }],
    canvasOverlays: [{ id: "overlay.prompt.quick", title: "Quick prompt", icon: "data:image/png;base64,...",
      commandId: "plugin.prompt.send", prompt: { kind: "prompt", id: "quick", commandId: "plugin.prompt.send" } }]
  },
});

const send: PluginCommandHandler = async (context) => {
  if (context.input?.control === "prompt") await context.overlays?.setStatus({
    overlayId: "overlay.prompt.quick", text: `Received ${context.input.text?.length ?? 0} characters`
  });
};
const open: PluginCommandHandler = async (context) => {
  await context.panels?.showReport("panel.prompt.main", {
    title: "Prompt",
    sections: [{ kind: "prompt", id: "message", commandId: "plugin.prompt.send" }]
  });
};
```

## Direct document writes versus proposals

A plugin declaring the dangerous `document.write` permission may insert content directly while one of
its own commands is executing. The host validates the same strict `ProposedDocumentPatch` envelope as
`proposePatch`, commits it through the normal document patch/history path, selects objects inserted by
the patch, and returns a strict `{ applied: true, objectIds: string[] }` receipt:

```ts
const receipt = await context.documents.applyPatch?.({
  reason: "Deterministic structure generated from the name the user entered",
  patch: { op: "addObject", pageId, object: molecule }
});
```

`applyPatch` is absent without `document.write`, and a retained method reference rejects after the
command invocation ends. It may insert objects and annotations, and update, move, remove, or reorder
only objects selected when that command started plus its accepted insertions. Flat batches of
1–256 operations are atomic. The direct write is one undo entry labeled with the plugin and command;
it does not open the proposal review tray/window. Assistant writes join one transaction per request.

The host also refuses indirect changes outside that scope. For example, removing a selected molecule
is refused if it would remove membership references from an unselected bracket; select the bracket
as well. After a write passes these scope checks, the host may remove the original glyphs of a
repeat unit that had members at command start and lost its last member through the command's
accepted deletions. Cleanup drops references to the glyphs and the command's deleted objects in
the same undo entry. The host checks again against the commit-time document after any
canvas gesture wait. Writes are refused when no active document is available to validate the scope.

### Refusal reasons and details

Beside its code and message, a refused `applyPatch`, `insertTable` or request write may carry two
optional fields (API 0.1.27): `reason`, a stable snake_case identifier, and `details`, a flat record
of what was refused. On `applyPatch` and `insertTable` they appear on the rejected
`PluginWorkerCapabilityError` (`error.reason`, `error.details`); on `applyRequestPatch` on the
failure's `error` object, sent only to a plugin declaring `^0.1.27` or later. Handle a refusal that
carries neither, since most do not.

| `reason` | Refused when | `details` |
| --- | --- | --- |
| `hydrogen_count_unrepresentable` | A write would store `hydrogenCount` other than 0 on an atom that cannot carry hydrogens of its own: an `H`, `D` or `T` atom, the unknown atom `*`, another label naming no element (no element symbol starts it), such as the generic labels `A`, `Q`, `M`, `X` and R-groups like `R1`, or an abbreviation such as `OMe`, `Ph` or `CF3`, whose hydrogens come from what it stands for. `details.element` gives the label. No label, formula or export reads such a count, so it would be lost silently. A label that names an element and spells its hydrogens (`NH2`, `CH3`, `NHMe`) is not refused. Omit `hydrogenCount` or set it to 0 (a request write fails with code `invalid`). A count the molecule already held unchanged is not refused. | `{ moleculeId, atomId, element, hydrogenCount }` |

```ts
try {
  await context.documents.applyPatch?.({ reason: "Add hydrogens", patch });
} catch (error) {
  const { reason, details } = error as { reason?: string; details?: Record<string, string | number | boolean> };
  if (reason === "hydrogen_count_unrepresentable") {
    // details.atomId names the atom; write it again without hydrogenCount.
  }
}
```

Only plugin and assistant writes are refused this way. A document that already stores such a count
(an older file, a restored session, a paste) opens and edits as stored, and the app flags the atom.

### Embedding hosts: object identity (1.2.3)

The host binds each object selected when a command or request started, and each object it inserts,
to that object's in-memory identity, never to its id alone: an id freed by a deletion and reused by a
paste, an undo or another insert names a different object, and writes to it are refused. The identity
lives in chem-core beside the document, never in it. It is not serialized or structured-cloned, a
plugin never receives one, and everything a plugin writes is parsed into a new value. chem-core's own
edits (`applyPatch`, `adoptDerivedDocument`) carry it to the edited value.

`@chemdraft/plugin-host` bundles its own chem-core runtime. Compatible copies that successfully adopt the published runtime share it; copies finding another
version, an untrusted runtime, or an unpublishable global keep private runtimes. The identity runtime is published on `globalThis` under
`Symbol.for("chemdraft.chem-core.objectIdentity")` and versioned, so an embedder that commits plugin
writes through its own `@chemdraft/chem-core` keeps the identities the SDK pinned, and a command's
second write to the same object still resolves. For that, the embedder:

- commits in the same realm as its `PluginHost` (not in another Worker or iframe);
- uses a chem-core with the same identity-runtime version, currently 2 (a copy that finds another
  version keeps its identities private, so pins stop resolving and writes are refused: fail closed,
  never a wrong match);
- loads every chem-core copy it will use (its own, the host's, the `@chemdraft/plugin-host` SDK
  bundle's) before any script it does not trust runs in that realm, not only the first copy: each
  copy captures the built-ins it relies on (`Object.isFrozen`, the `WeakMap.prototype` methods and
  so on) when it loads, so a copy that loads after untrusted code replaced one rejects the genuine
  runtime, makes a private one and calls the replaced methods;
- calls `retainObjectIdentity(before, after)` from `@chemdraft/chem-core` for each object value it
  edits itself instead of through chem-core's patches (only a same-id, same-type value continues an
  object);
- reports the document each write committed through the request's `onCommitted`, so the write's
  insertions are granted by the identity of the objects actually inserted.

The first copy publishes only if the global property can be defined: it publishes the runtime as a
fixed, hidden property that cannot be replaced. It exposes only what chem-core already exports: read an object's identity, test one, and
continue an object onto its edited copy. Nothing in it can replace an identity an object already
holds. The engine gives every object of every document it adopts (a patch result, `toEngineDocument`,
`admitParsedDocument`, an adopted derived document) an identity, so once a document is adopted,
nothing can move another object's identity onto any of its objects. This applies to documents the
engine adopts. Two early returns hand back their input unchanged: `applyPatches` with no patches, and
`adoptDerivedDocument` when `next` is `base`, is already an engine document, or comes with a `base`
that is not an engine document. These returns perform no cloning, adoption, or identity minting. A
non-engine input is returned unadopted and is not newly pre-identified; an already-engine input
remains adopted and pre-identified. The runtime calls
only built-ins captured when each chem-core copy loads, so replacing `WeakMap.prototype` methods,
`Function.prototype.call` or `Symbol` later changes nothing. A later copy adopts a published runtime
only if it has exactly the runtime's shape and behaves as chem-core's on fresh probe objects. A
runtime that answers every identity check with "yes" is not adopted. A copy that finds anything else
under that key keeps its identities private: silently for a runtime of another version, otherwise
with one console warning.

Run untrusted plugins in a Worker, as the app does: code in the host's own realm can always reach
the host's globals. The accepted trust boundary is this: code that runs in the page before
ChemDraft's chem-core copies load is outside what the page can defend, and a fake runtime that
behaves correctly except for a targeted object cannot be detected from inside the realm. Two limits
follow. First, a script that runs in the realm before a chem-core copy loads can publish a forgery
that passes the adoption check: it behaves exactly like chem-core until it is asked about an object it
targets. No check made from inside the realm can tell the two apart, and a script that runs first
controls the realm anyway. Such scripts are out of scope. Second, carrying only fills a missing identity, so an object in an engine-adopted document cannot be
handed another object's identity; an unidentified value, including one already in a non-engine
document, still can, through the runtime's `retain` (chem-core's
`retainObjectIdentity`), as an edited copy does. A patch parses anything it inserts into a new value,
so ordinary patch insertion is not a bypass. Such a value reaches a document only if a trusted caller
gives the engine a document that contains it. Each of these paths takes such a document, and each
needs a trusted caller to submit it:

- `adoptDerivedDocument`, when it adopts (a `next` whose objects were pre-retained);
- `admitParsedDocument`, which admits the document as it is and keeps any identity an object holds;
- `toEngineDocument` and `cloneDocument`, which copy each object's identity onto its copy;
- `applyPatches` on an input that is not an engine document, which starts with `cloneDocument` only
  when `patches.length > 0`. With no patches it returns the supplied document unchanged, without
  cloning, adopting or pre-identifying it, so an identity retained beforehand survives.

Code the host trusts that far can change the document without any pin.

### Native tables (0.1.18)

Plugins may read the optional `tableStyle.autoColumnMinEm` minimum auto column width in em.
`documents.insertTable` does not set it.

Declare `document.write` and `apiVersion: "^0.1.18"`. The optional
`context.documents.insertTable(spec: PluginTableSpec)` validates untrusted input with the shared
table builder, places it beside the command's selection (or at the viewport center), and uses the
same command-scoped direct-patch path. It returns `AppliedPatchReceipt`, leaves the native table
selected, and creates one undo entry labeled **Insert table**. The inserted table is in scope for
later `applyPatch` calls during that command. A retained method rejects after the command ends.

```ts
import type { PluginCommandContext, PluginTableSpec } from "@chemdraft/plugin-api";

export async function insertMeasuredValues(context: PluginCommandContext) {
  const spec: PluginTableSpec = {
    columns: [{ header: "Formula" }, { header: "Mass (g)", align: "decimal" }],
    rows: [["H2O", "18.015"], ["CO2", "44.01"]],
    caption: "Measured values",
    footnotes: ["Values supplied by the user."],
    style: { preset: "three-line", headerBold: true }
  };
  return context.documents.insertTable!(spec);
}
```

`PluginTableSpec` accepts column `header`, `align`, `widthPx`, and `formula` (`auto` or `off`),
body `rows`, optional explicit `headerRows`, `caption`, `footnotes`, and `style` (`preset`,
`headerBold`, `fontFamily`, `fontSizePx`). A cell is a string or `{ text, spans?, formula? }`;
spans accept `text`, `script` (`normal`, `subscript`, `superscript`), `bold`, and `italic`, and their
text must concatenate to the cell text. Limits are 64 columns, 500 total rows including headers,
2,000 characters per cell, and 50 footnotes. Invalid input rejects with the same typed validation
errors as patches; ragged rows name the row, and cell errors carry their row/column path.

Plain strings in text columns receive formula subscripts automatically; decimal columns default
to formula formatting off. Put numbers in decimal columns and units in headers. Tables never compute
values. The assistant's `insert_table` tool accepts this same spec plus optional `besideObjectId`
(placement to its right, using the same host placement rules as `insert_text`). It joins the request's
single undo transaction, and its table is in scope for later tools in that request. `listTools()` and
MCP tool sessions advertise the schema automatically.

Use `applyPatch` only when the user supplied the input and the result is deterministic, such as a
name-to-structure command acting on text entered in the host prompt. Use `proposePatch` for uncertain
or inferred output that needs inspection. Image recognition remains a proposal flow: low confidence,
stereochemistry, charge/radical, and abbreviation uncertainty require explicit user approval before
insertion, and the host enforces that at registration: **a plugin declaring the four recognition
permissions may not also declare `document.write`** (nor `model.download`), and such a manifest is
refused with an error naming the plugin and the conflicting permissions. A per-invocation rule was not
enough: a plugin holding both could recognize an image in one command and insert the structure through
`applyPatch` from another — or from a concurrent — command, where nothing ties the write to the
recognition. A plugin that needs both recognition and deterministic direct writes (a typed name) ships
them as two plugins.

Behind that, as defence in depth, `applyPatch` still refuses every call in an invocation that has
recognized a structure, and any patch carrying a `recognition` review block or a `hostHeldRecognition`
reference.

**A direct write is bound to its document.** The host records which document was active when the
command started and refuses `applyPatch` if a different document is active when the write arrives —
after File > New, File > Open, or a switch to another document window — with "The document changed
while the plugin was running; nothing was inserted." Edits and undo inside the same document do not
count as a change. Proposals remain queued for review in their originating document.

## Proposal lifetime

A proposal stays in the host's queue only while it is pending. Accepting or rejecting it removes it
(a recognition proposal carries its whole source image, which must not be held for the session), so
`listProposedPatches("accepted")` and `listProposedPatches("rejected")` are always empty; the result of
an accept or reject is carried by its return value and the `onProposedPatchesChanged` notification.
Pending proposals survive unregistering the plugin — an update or disable must not discard review the
user has not done yet.

A desktop proposal belongs to the document tab its command started in, even if the result arrives
after a tab switch. Switching or closing tabs never discards pending proposals. Accepting brings the
originating document forward and applies the proposal there; if that document was closed, Accept is
refused and the proposal stays pending and can only be rejected. With multiple tabs open, the review
window names each proposal's document.

**Accepting is the user's action, not the plugin's.** `acceptProposedPatch` is the review step the
recognition rule above waits for, so none of `applyPatch`'s refusals reach it: not the recognition
rule, not the invocation binding (the command finished long ago), and not the direct-write document
key. The desktop activates the proposal's own tab and inserts an accepted proposal as one
undo entry, selects what it inserted, and reports the result in the status line. A proposal whose
patch cannot be applied stays pending, and the reason is shown both in the status line and on the
proposal in the review window, so the user can retry or reject it. The review window waits for the
main window's answer to every Accept and Reject and says so if none arrives — an Accept is never a
button that silently does nothing.

## Worker entry

A plugin that ships as an **installable package** also exports a worker entry at `src/workerEntry.ts`.
It runs inside the plugin's own Web Worker, wires whatever services the command handlers need, and
hands the finished registration to `runPluginWorker`:

```ts
import { runPluginWorker } from "@chemdraft/plugin-api";

import { widgetManifest } from "./manifest";
import { createWidgetRegistration } from "./register";

runPluginWorker({
  manifest: widgetManifest,
  commandHandlers: createWidgetRegistration().commandHandlers
  // onPanelClosed?: cancel in-flight work when your panel closes
});
```

The plugin owns this file because only the plugin knows how to construct its own runtime (the NMR
predictor, for instance, must first stand up its nested OpenChemLib worker). Two rules:

- it has a **top-level side effect**, so never re-export it from `src/index.ts` — importing your public
  surface must not start a worker runtime;
- it obeys the one rule above: `@chemdraft/plugin-api` plus your own relative modules. In particular
  import your own files relatively (`./providers/…`), never by your package's own name.

Installed worker responses carry a restrictive CSP: code, nested workers, WASM, and reference data
may load from the package's own origin, but arbitrary external `fetch`, XHR, WebSocket, and remote
module loads are blocked. `network.fetch` remains a declared future capability; it does not grant an
ambient browser network primitive. External access must eventually travel through a permission-gated
host broker rather than bypassing the command context.

Nested module workers are supported on both macOS and Windows to depth 1: on Windows, a plugin
worker can start a nested module worker, but a worker started from inside that nested worker
(depth 2 or greater) is not supported. Use
`new Worker(new URL("./assets/worker.js", import.meta.url), { type: "module" })` and keep the
worker's assets co-located. On Windows, the host installs a compatibility shim before plugin
code executes: same-origin module workers start through a small blob with a static import of
the real absolute URL. The imported module retains its real `import.meta.url`, and worker
options and native messaging APIs are preserved. The shim is installed in the plugin worker, but
not reinstalled by the nested worker's blob wrapper, which is why deeper nesting still fails.
macOS and web builds retain their native behavior. Classic workers and cross-origin URLs are not
shimmed. This grants no additional permissions or network access.

## Distribute

Two artifacts, both fail-closed on a missing license, a dirty or untracked plugin tree, an import
outside the public SDK root, or a relative import that escapes the plugin package. Add an explicit
`LICENSE` or `LICENSE.md` and commit every file that will ship, then run either:

```bash
# Built, installable package — the zip a user downloads and the app loads into a Worker.
pnpm plugin:package -- examples/plugins/<your-plugin>
# → dist/plugin-packages/<name>-<version>.zip          {manifest.json, entry.js + chunks/assets, LICENSE}
# → dist/plugin-packages/<name>-<version>.zip.sha256

# Source distribution — for hosts that compose plugins at build time.
pnpm plugin:extract -- examples/plugins/<your-plugin>
# → dist/plugins/<name>-<version>.zip
# → dist/plugins/<name>-<version>.zip.sha256
```

`plugin:package` builds `src/workerEntry.ts` (override with `--entry`) into an ES-module worker and
emits its chunks and assets alongside it. Its `manifest.json` is your manifest plus the built entry
filename and provenance — enough for a host to identify, permission, and load the plugin with no
ChemDraft monorepo present.

**A built package is relocatable but not a single file.** Its internal references (nested workers,
code-split chunks, data assets) resolve relative to each module's own URL, so a host must keep the
unpacked files **co-located** and serve them from a real directory URL on its **own origin**. A blob
URL cannot host one: a blob has no siblings, so nothing relative can resolve. See
`reports/0030` in the planning workspace for the measured evidence.

The checksum sidecar makes either archive independently verifiable. It is an **integrity** check, not
a signature and not a trust decision — and a successful technical build does not override the license
terms inside the archive.

To install a package by hand, choose **Plugins ▸ Add or Remove Plugins…**, then
**Add plugin from package…**, and pick the `.zip`. Keep
the `.zip.sha256` beside it: ChemDraft reads it automatically and refuses the install if it is
present but wrong. Without it the package still installs, unverified by checksum. See
`docs/architecture/plugin-package-reading.md`.

### Running a plugin in the web build

The browser build (`pnpm dev:web`, `pnpm --filter @chemdraft/desktop build:web`) cannot install
packages: it has no app-data directory to stage them in. Whoever builds or serves it can **preload**
released packages instead. The plugin's code and data stay in its own repository and release; nothing
of it is added to this one.

```bash
# 1. Stage one or more released packages. Each .zip needs its .zip.sha256 beside it.
node scripts/stage-web-plugins.mjs ~/Downloads/my-plugin-1.0.0.zip [more.zip …] [--out <dir>]
#    (or: pnpm --filter @chemdraft/desktop stage:web-plugins -- <zip> …)
# → apps/desktop/.web-plugins/<plugin-id>/…   the unpacked package (gitignored)
# → apps/desktop/.web-plugins/index.json      { version: 1, plugins: [{ id, version, dir, sha256 }] }

# 2a. Develop against it: Vite serves the staged directory at /web-plugins/.
pnpm --filter @chemdraft/desktop dev:web:plugins

# 2b. Or build a static site that ships it: dist/ gains web-plugins/ and a _headers file.
pnpm --filter @chemdraft/desktop build:web:plugins
```

Staging runs the install gates with the install code itself: the `.sha256` sidecar is **required**
here (an install merely prefers it), then every entry's CRC-32, the size and entry-count limits,
path-traversal refusal, the manifest schema, the entry file, and `apiVersion` compatibility. Staging
then refuses two entries that would collide on disk (a file `x` beside `x/y`, or paths equal up to
letter case) and a plugin id equal up to letter case to another one being staged or already staged
(`org.example.a` and `Org.Example.A` would share one directory on macOS and Windows). If any zip
fails, nothing is written, and the error names the zip and the gate (`…/x.zip: sha256 gate
failed: …`). Re-staging a plugin replaces its directory by rename and updates its index entry; other
staged plugins are kept. Staging several zips is all-or-nothing: each is unpacked to a hidden
temporary directory first, the plugin directories are swapped in, and the index is written last. If
anything fails on the way, every swapped directory is put back and the index is left as it was.

The `:plugins` scripts set `CHEMDRAFT_WEB_PLUGINS_DIR` to `apps/desktop/.web-plugins`. To use another
directory, set the variable yourself and run the plain `dev:web` or `build:web`. Without the variable,
nothing is served or copied. The desktop app never uses preloaded plugins: `scripts/desktop-tauri.mjs`
refuses to run with the variable set, and so does the Vite config inside any Tauri build.

**Game build.** `dev:web:game` and `build:web:game` are the `:plugins` scripts with the build-time
toolbar profile `molecule-drawing` (`CHEMDRAFT_TOOLBAR_PROFILE`), for a preloaded teaching game. The
Main toolbar starts with only what drawing a molecule needs: zoom over Select, Lasso, Eraser and
Charges (the four cells under the four-cell zoom control), then the bond tools (Bond, Wedge, Hashed,
Dashed, Bold, Double/Triple), Chain, Rings and Clean Up Structure 2D, each with its usual flyout,
with no empty toolbar cell before the last column. Every other core toolbar starts hidden; plugin toolbars and
the menus are unchanged, and View and Customize Toolbars still bring any tool back. The profile only
changes the starting toolbars, through the same layout machinery as a user's customization, so a
user's own changes apply on top, and only those changes are ever saved (the profile's defaults are
re-applied underneath on each load, so another build on the same origin never inherits them). An
unknown profile name fails the build; without the variable (every other script) the toolbars are the
standard ones. A desktop build refuses the variable outright: `scripts/desktop-tauri.mjs` exits before
building, signing or packaging on macOS and Windows, and `vite.config.ts` throws inside any Tauri
build, so an inherited `CHEMDRAFT_TOOLBAR_PROFILE` can never ship the game toolbars in the app.

The game scripts also set a build-time **startup command**, `CHEMDRAFT_WEB_STARTUP_COMMAND` (via
`--startup-command=` on `scripts/vite-with-web-plugins.mjs`), to `plugin.nmrGame.play`, so the
page opens with the Spectrum Match board showing. Once the preloaded plugins have finished loading, the
browser build invokes that command once, through the same command path a menu item uses (permissions,
the plugin's command queue and the status line all apply). It runs only if a *preloaded* plugin
registered it: a core command, a bundled plugin's command, an unknown id or a malformed one is not run,
and a diagnostic names the reason (plugin diagnostics and the console). If the preloaded plugin failed
to load, its load failure is the only message. A preloaded plugin that declares any dangerous permission
is refused too, and the diagnostic names the permission(s) that blocked it: nothing dangerous runs
without your action, and a build setting is not one. A build may relax this for exactly one permission
with `CHEMDRAFT_WEB_STARTUP_ALLOW_PERMISSIONS` (via `--startup-allow-permissions=`), a comma-separated
list in which only `model.load` is accepted; any other name, another dangerous permission included, fails
the build. The game scripts set it to `model.load`, because Spectrum Match declares `model.load` for its
GNN but loads the model only when the student clicks its download button. A plugin that declares any
other dangerous permission is still refused. It never runs twice in a page load, and with a startup
command set the first-run tour does not open on its own (Help > Take the Tour still opens it). Unset
(every other script) changes nothing. Like the toolbar profile, a desktop build refuses both variables in
`scripts/desktop-tauri.mjs` and in `vite.config.ts` inside any Tauri build.

The `molecule-drawing` profile also sets the game's **initial view**: the page opens at 120%, centred in
the part of the canvas the in-window plugin panel does not cover, with its top in view (on a window too
narrow for that, the page's left edge sits at the canvas's left edge). When the panel opens after the
first layout, as the startup command's board does, the page is centred again once, unless you have
already zoomed or scrolled. Nothing is saved, so every load starts the same way; other builds keep the
100% start.

At startup the browser build reads `/web-plugins/index.json`. If it is missing, there are no preloaded
plugins and nothing is reported. Each listed package is loaded from its own same-origin directory
through `loadPackagedPlugin`, after the same checks as an installed plugin: manifest schema, the
index's id and version against the manifest, `apiVersion`, refusal of permissions this build cannot
provide (such as `network.fetch`), and the worker's `ready` handshake. A package that fails is named
in the status line and in plugin diagnostics, and the app and the other plugins still start. The
Plugin Manager lists preloaded plugins with a **Preloaded** badge. You can turn them on and off, but
you cannot uninstall or update them from the app; re-stage a newer release instead. A preloaded plugin's
`context.storage` persists in the browser's `localStorage` (see [Plugin storage](#plugin-storage)), and
turning it off keeps its stored values.

**The host must send the worker CSP.** A plugin worker's Content-Security-Policy comes from its own
script response, not from the page, and that header is what confines the plugin to the network
access its manifest grants:

```
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'
```

The dev server sends it on every `/web-plugins/` response. A static host sends only what it is
configured to, so before starting each preloaded plugin the browser build fetches its entry script
and **refuses the plugin** unless the response carries this policy or a stricter one (every fetch
directive, after CSP's `default-src` fallbacks, allowing no more than the policy above). The status
line then names the entry script and says whether the header was missing or which directive was too
loose. Nothing about the plugin runs until the host is fixed.

`build:web:plugins` writes `dist/_headers` with the rule for `/web-plugins/*` (under the build's
`base`); Netlify and Cloudflare Pages read it as is. If the app already ships a `_headers`, the rule is
appended. For other hosts, add the header to the `web-plugins/` location yourself:

```nginx
# nginx: inside the server block that serves dist/
location /web-plugins/ {
    add_header Content-Security-Policy "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'" always;
    add_header X-Content-Type-Options nosniff always;
    add_header Cache-Control no-cache always;
}
```

```apache
# Apache (mod_headers): in the vhost, or in dist/web-plugins/.htaccess without the <Location> wrapper
<Location "/web-plugins/">
    Header always set Content-Security-Policy "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'"
    Header always set X-Content-Type-Options nosniff
    Header always set Cache-Control no-cache
</Location>
```

nginx drops inherited `add_header` lines in a block that has its own, so keep any site-wide headers
you need by repeating them inside `location /web-plugins/`. Check the result with
`curl -sI https://<host>/web-plugins/<plugin-id>/<entry>.js | grep -i content-security-policy`.

## Official catalog, installs, and updates

Plugins do not advertise themselves to ChemDraft, self-update, or carry install/update URLs in their
manifests. ChemDraft compiles a fixed official-plugin catalog into the desktop host. The catalog owns
each plugin's id, display name, description, exact GitHub repository, and release asset stem; there is
no network discovery. The **Available** section of **Add or Remove Plugins** lists every catalog entry
that is not installed and offers a one-click **Install** action.

The desktop host fetches stable releases only from that catalog entry's repository and
requires the exact versioned ZIP and `.zip.sha256` asset names. It applies the same redirect-host,
download-size, checksum, archive, manifest, API, permission, and worker-handshake gates used by
manual package installs and updates. Before either an official install or an update is committed, the
ordinary package-review screen discloses permissions and provenance. The plugin worker remains under
its same-origin-only CSP and receives no network or filesystem capability for this workflow.

**Release body markers (required for official releases).** Every official plugin release,
including **NMR Shift Predictor**, **MolScribe OCSR**, and **Orthonym**, MUST include both
machine-readable lines in its GitHub release body. The exact format is
`ChemDraft-Plugin-API: <manifest apiVersion>` and `ChemDraft-Min-App: <minimum app version>`,
each on its own line with one space after the colon. For example:

```text
ChemDraft-Plugin-API: ^0.1.26
ChemDraft-Min-App: 1.2.0
```

Set `ChemDraft-Plugin-API` to the manifest's `apiVersion` (an exact Semantic Version, caret range,
or tilde range, as supported by the install gate). `ChemDraft-Min-App` is the minimum ChemDraft
version to display to users, as a plain `MAJOR.MINOR.PATCH` release version without a prerelease
or build suffix. Each marker value is limited to 64 characters; longer, missing, malformed, or
duplicate markers are treated as unknown.
When the host API is too old, an incompatible marker says **Needs ChemDraft 1.2.0 or later**, or
**Needs a newer ChemDraft** without a valid minimum app version. When the host API is newer than
the release supports, it says **Not yet available for this ChemDraft version**. Neither case
offers or downloads that release when metadata is available; the host first looks for a compatible
fallback. An installed version equal to or newer than the latest release stays **Up to date**
regardless of markers. A release without a valid API marker keeps the existing version-based flow.
The install-time gate remains the real compatibility check, even when release markers are present.

For a fresh catalog install or installed-plugin update whose latest release is incompatible, the
host checks only the first 20 releases at
`https://api.github.com/repos/<repository>/releases?per_page=20`, skipping drafts and prereleases.
It chooses the newest version with a compatible API marker, or the newest release with
unknown compatibility only if no usable marked compatible release exists. Installed-plugin updates
consider only versions newer than the installed version. A candidate with malformed or missing
assets is skipped in favor of the next candidate; if none is usable, the existing asset error is
reported. Fresh-install package review explains the selected version and reason. If no compatible
or unknown candidate exists, the appropriate incompatibility message is shown without downloading.
All selected packages still pass the unchanged install gates; an installed plugin is never changed
by checking or preparing a package.

GitHub rate limits (HTTP 403 with `x-ratelimit-remaining: 0`, or HTTP 429), offline/network failures,
and metadata timeouts stay silent during background automatic checks and are not retried in a loop.
User-initiated **Check for updates** shows **Couldn't reach GitHub to check for plugin updates. Try again later.**
**Install from the catalog** shows **Couldn't reach GitHub to download the plugin. Try again later.**
Metadata failures are logged with the URL host and error kind, including allowlist denials.
If the release list is unavailable,
the host falls back to the latest release by version and leaves compatibility enforcement to the
install-time gate. If latest metadata itself is unavailable, existing offers remain unchanged;
without version and asset metadata, a new offer or fresh install waits for a later check. These
metadata outages open no error dialog. A successful fallback still shows the inline metadata status
for a user-initiated action. Package download and validation failures still report errors.

On macOS and Windows, ChemDraft automatically checks installed official plugins daily, starting
15 seconds after the installed catalog is ready. **Check for plugin updates automatically** in
Preferences is on by default; turning it off leaves the Plugin Manager's manual **Check** available.
Checks fetch release metadata only. Available updates appear in **Plugins ▸ Plugin Updates
Available (N)…** and in each Plugin Manager row. A status-line notice appears once per new
plugin version; automatic failures are logged quietly. No check runs in the web preview or when
no official plugin is installed. A daily timestamp is saved only when at least one source answers.

Installs remain user-initiated. ChemDraft first shows an available version, then
downloads and inspects the package for a second review screen; only an explicit **Update** action
starts the replacement transaction. The active package stays intact until the candidate has passed
its worker handshake and the new install record commits.

The official catalog contains `org.chemdraft.nmr.predictor`, published from
`jgassens/ChemDraft-NMR-Plugin` as a stable `vX.Y.Z` GitHub release containing both
`nmr-predictor-X.Y.Z.zip` and `nmr-predictor-X.Y.Z.zip.sha256`, and
`org.chemdraft.opsin.nameToStructure`, published from `jgassens/ChemDraft-OPSIN-Plugin` with
`opsin-name-to-structure-X.Y.Z.zip` and its `.zip.sha256` sidecar. A catalog entry with no published
release remains visible and reports that no release is published yet. The host requires the sidecar
to remain present for manual distribution and verifies downloaded bytes against GitHub's
release-asset digest. That digest establishes package integrity, not cryptographic publisher
identity. Do not describe this path as signed or use it for silent updates; a future
publisher-signature design needs its own plugin key, separate from Sparkle's application-update key.

To host the *extracted source* elsewhere, merge the core-enablement surface
(`docs/plugin-architecture/CORE-ENABLEMENT.md`) and add one `{ manifest, options }` entry to that
host's `registerBundledPlugins` catalog.
