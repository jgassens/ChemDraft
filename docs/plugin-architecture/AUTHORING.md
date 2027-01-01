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

Where a tool chooses the place itself (`insert_structures`, `insert_reaction`, `insert_text` and `insert_table`
with nothing to sit beside, `edit_structure` with `keepPosition: false`, `move_objects` with `arrange`), the
desktop host keeps the drawing clear of ChemDraft's floating windows over the visible page (dialogs, panels, a
plugin's chat window) when the visible page has room for all of it, moving one call's drawings together. Otherwise,
in the web build, and when window positions are unknown (native Wayland), it uses the spot it would use without
windows. A window never sends a drawing out of view, enlarges the page, asks about page space or makes a call fail.
A place beside an object and an exact move (`to.by`) are kept, also under a window: the user can move the window.
Every result and later read reports the final place. Your plugin does nothing for this.

`listTools()` returns the host's tool schemas. `callTool({ name, input })` executes a tool in the
plugin's active request. For a command-line provider, call `createToolSession({ requestId })` and
pass its `sessionId` to `tools.run` as `mcpSessionId`. The server is named `chemdraft`; the returned
`tools` lists its names. The host allows two sessions per plugin and four concurrent tool calls.
`closeToolSession({ sessionId })` releases one session. Ended requests, closed tabs, cancellation,
deadlines, and unregistering the plugin prevent late writes.

From API 0.1.33, `createToolSession({ requestId, tools })` accepts 1–16 unique ChemDraft tool names.
The limit holds for that MCP session only: its catalog, returned names, and dispatch are that list plus any
`extraTools` supplied in the same call; shared tools are excluded, and an unknown name refuses the whole call.
`listTools()` and `callTool()` are not limited by it and keep the full catalog. The request's Send selection and
insertions remain the write scope across both sessions, with one undo entry for the request.

`move_objects` also accepts `to: { by: { dx, dy } }`, an exact move. `dx` and `dy` are in the same page units
as `x` and `y` in `get_document`: 96 per inch, not points. Positive `dx` moves right and positive `dy` moves
down. `rotate_objects({ objectIds, degrees })` turns whole molecules: positive degrees turn clockwise on the
page, about the middle of each molecule's atoms (their average position); a turn under 0.05 degrees is refused as too
small. Charges, radicals and lone pairs move and turn with their molecule, and condition labels with their
arrow. A curved (mechanism) arrow, or a reaction arrow with an end attached to a molecule or atom, moves along
whole when everything it is attached to moves by the same distance; a move that would move only part of that is
refused, naming the arrow and what else must move, and a molecule with such an arrow attached is not turned.
(`insert_reaction` draws its arrows with free ends, so they are not attached to anything.) These two tools leave
polymers alone. For brackets that mean a repeat unit, `to.by` and `rotate_objects` never move or turn the brackets,
a molecule they mark, or a molecule in or touching the area between them, together or not, and never move or turn
another molecule into that area. Plain brackets, as around an ion, don't count. Any other write that moves
something is refused if it changes what a repeat unit is (through `createToolSession`); through `toolSessions.open`
host tools the request-bound repeat-unit check applies, as before. A restyle moves nothing: through
`createToolSession` brackets never stand in its way. A reaction's invisible frame moves only with all its parts,
and a legacy path without editable geometry is refused. These two never ask about page space and never enlarge the
page: a move or turn that would take a changed object further off its page is refused, and the refusal says how far
it can go. New or growing overlaps, with stationary objects or between objects changed by the same call, are
refused (groups and reactions have invisible frames and never count); existing overlaps may shrink. One call may
change at most 256 objects, counting what is carried along. Atom labels stay upright and the host verifies
unchanged chemistry before writing. Plugins declaring 0.1.32 or older keep the 1.2.6 catalog, schemas and
descriptions.

Always call `endRequest({ requestId })` in a `finally` block before the submit command returns.
This closes its sessions and finishes one undo entry, leaving the changed objects selected. It
returns `{ touchedIds, summary, split, changed }`; `split` reports that a user edit interrupted the run's
history entry. `changed` (0.1.32) is true when this request wrote anything to the document, including when
all it did was delete objects. `touchedIds` leaves deleted objects out, so an empty list does not mean that
nothing changed. A refused write does not count; a split request's earlier writes still do. Older hosts omit
`changed`, so treat `undefined` as unknown, not as false. Undo and redo restore the recorded states exactly and never call the plugin or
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
`0.1.34`). An installed plugin whose `apiVersion` or handshake this ChemDraft cannot accept is not
loaded and registers nothing; Plugin Manager lists it with the reason and an Uninstall button. API 0.1.21 adds plugin chemistry properties and plugin assistant tools (#310).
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
API 0.1.28 changes nothing a plugin sees. It restores the 0.1.26 contract that a command may edit its
own insertion when the embedding host omits `onCommitted` and returns the committed document
asynchronously (see [Embedding hosts: object identity](#embedding-hosts-object-identity-123)).
API 0.1.29 adds [app handoff](#app-handoff), selection connection points and handoff graphs,
[bounded retries](#bounded-companion-retry), [shared assistant tools and companion batches](#shared-assistant-tools-and-companion-batches),
[installed plugin setup](#plugin-setup), and [companion workspaces and JSON output selection](#companion-workspaces).
API 0.1.30 adds `MoleculeBond.display.bondStyle: "dashed-second-line"`, a double bond with only its
second line dashed (for transition states). It is display only: the bond stays an ordinary double
bond in every chemical sense. It is kept only on a double bond without `stereo: "either"`; the schema
drops it from any other bond. Analyzers receive a molfile, where it is a plain double bond.
A write that sends a molecule's bonds back without `bondStyle` keeps the style on any such bond still
joining the same two atoms as an uncrossed double bond; to change it, set another `bondStyle` explicitly.
API 0.1.31 adds three bonds. `MoleculeBond.order: "hydrogen"` is a hydrogen bond: it is drawn and kept,
but it is no chemical bond, so every formula, hydrogen count, SMILES, name and property is that of the
same atoms without it. It carries no `bondStyle` or `stereo`. Molfiles handed to plugins (selection
snapshots, handoff graphs) leave hydrogen bonds out, so a plugin that does not know them reads the
same chemistry as before. A write that sends a molecule's bonds back without a hydrogen bond it had
keeps it, as long as both its atoms are still there and no other bond joins them; to turn one into a
real bond, send that bond with an ordinary order. `bondStyle: "dashed-single"` draws a single bond
dashed and is display only, kept on rewrite like `dashed-second-line`; it is dropped from any bond
that is not single. `display.dativeArrow: true` on a dative bond (`order: "single"`, `bondStyle: "dashed"`)
draws it as an arrow from `fromAtomId` (the donor) to `toAtomId` (the acceptor); a dative bond without it
is the same dative bond drawn dashed. A write that sends a dative bond back without `dativeArrow` keeps the
arrow, pointing from the `fromAtomId` it sends. A write cannot yet insert a molecule holding a dative bond
(arrow or dashed), nor change the chemistry of a molecule holding one, the direction of an arrow included:
the desktop's chemistry check reads a V2000 molfile, which has no dative bond type, and refuses the write.
Plugins that read or write these should declare `^0.1.31`.
Molfiles handed to plugins may also leave out one mark at a center drawn with a wedge on one bond and a
hash on its drawn H (or the reverse), so that readers agree (`readerMolfile` in `chem-core` holds the
rule); the document keeps both marks.
API 0.1.32 adds canvas overlay header actions, a live prompt select, hint and placeholder, cards, and
list-layout actions (see [Overlay header actions, cards and live prompt](#overlay-header-actions-cards-and-live-prompt-01320133)),
files the user attaches to an overlay request (see [Files in an overlay request](#files-in-an-overlay-request-0132)),
and browser sign-in (see [Signing in](#signing-in-0132)). It also adds `changed` to `assistant.endRequest`'s answer
(see the assistant request lifecycle above) and `storage.loadState()` (see [Plugin storage](#plugin-storage)).
API 0.1.33 adds a second list in the overlay's text box, `prompt.secondSelect` in `overlays.setContent` (see the live prompt
below), the `xhigh` and `max` effort levels in `tools.run`, and `models` in an installed program's `tools.status`.
It also adds limited assistant sessions, exact-distance `move_objects`, and whole-molecule `rotate_objects`.
Plugins using any of them should declare `^0.1.33`.
API 0.1.34 adds web access: `webAccess` in the manifest, `context.web` and `overlays.readAttachment` (see
[Web access](#web-access-0134)). Plugins using it should declare `^0.1.34`.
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
Existing `^0.1.0` through `^0.1.33` packages remain compatible, each on a host at or above the version
it declares.

| API version | Additive capability | Permission |
| --- | --- | --- |
| 0.1.32 | Canvas overlay `headerActions`; `select`, `hint` and `placeholder` in `overlays.setContent`'s `prompt`; the overlay `card` section; `layout` on overlay `actions` | `ui.canvas`, as before |
| 0.1.32 | Files in an overlay request: `attachments` on the overlay contribution, on prompt input and in `setContent`'s `prompt`; `attachmentIds` in `tools.run`; `files` on user transcript entries | `assistant.run` and `native.execute`, which `tools.run` needs already |
| 0.1.32 | Browser sign-in: `tools.signIn` takes `terminal` and `account` and returns `method: "browser"` with a `signInId`; `tools.signInPoll` and `tools.signInCancel` (see [Signing in](#signing-in-0132)). A plugin declaring an older API gets the older result for the same sign-in | `assistant.run` and `native.execute`, as `tools.signIn` |
| 0.1.32 | `changed` in `assistant.endRequest`'s answer; `storage.loadState()` | As `assistant` and `storage` need already |
| 0.1.33 | `secondSelect` in `overlays.setContent`'s `prompt`, a second list with its own command | `ui.canvas`, as before |
| 0.1.33 | `effort: "xhigh"` and `"max"` in `tools.run`, beside `"low"`, `"medium"` and `"high"` | `assistant.run` and `native.execute`, as `tools.run` |
| 0.1.33 | `models` in an installed program's `tools.status` | `assistant.run` and `native.execute`, as `tools.status` |
| 0.1.33 | Limited assistant sessions, exact-distance moves and whole-molecule rotations | Existing assistant permissions |
| 0.1.34 | `webAccess` in the manifest; `context.web`: `status`, `request`, `poll`, `cancel`, `signOut` and `openPage`, for the services and pages the manifest names (see [Web access](#web-access-0134)). A plugin declaring an older API has no `web` | `network.fetch` (which needs `webAccess`), checked on every call; the user is asked once per service |
| 0.1.34 | `overlays.readAttachment`: a file the user added to the plugin's own prompt, returned as `tools.run` would hand it to a program | `network.fetch`, with `ui.canvas`, `assistant.run` and `native.execute` as attachments need already |
| 0.1.31 | Hydrogen bonds (order 'hydrogen', left out of plugin molfiles and kept on rewrite), bondStyle 'dashed-single' (display only) and display.dativeArrow (kept on rewrite) | No new permission |
| 0.1.30 | bondStyle 'dashed-second-line' (a double bond with one dashed line, display only) | No new permission |
| 0.1.29 | App handoff with warnings and success status, host identity, atom IDs, connection points, handoff graphs and graph input to `embed3d`. Companion pipelines support bounded retries, parameters, named inputs, candidate batches, workspaces, JSON output selection and the relative `filed` path. Plugins may declare setup and share assistant tools. | `apps.handoff` and `native.execute` for handoff and the setup chooser, `plugin.storage` for setup settings, `selection.read` and `chemistry.compute` for handoff chemistry, `document.write` for connection point writes, `assistant.tools.share` for shared tools |
| 0.1.28 | No plugin-facing change: an embedder that omits `onCommitted` and returns the committed document asynchronously again lets a command edit its own insertion | No new permission |
| 0.1.27 | Optional refusal `reason` and `details` on `PluginWorkerCapabilityError` and request failures (first reason: `hydrogen_count_unrepresentable`) | No new permission |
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

## App handoff

Declare `apiVersion: "^0.1.29"` and both `apps.handoff` and `native.execute`.
Stable builds require an allowlisted plugin installed from its matching catalog repository with a
verified checksum. ChemDraft (dev) also accepts hand-installed packages and legacy install records
for allowlisted IDs. The native consent box explains when a hand-installed package is accepted only
because this is a development build. Handoff plugins must run in a Worker. Their own user-started
native menu commands and host-routed shared assistant tools can authorize handoff.
The native Build/Send confirmation and the candidate-list confirmation have an unchecked-by-default
**Remember this decision** box. An unchecked answer asks again next time; a checked approval or refusal
is lasting, covers menu and assistant runs, and is revocable under **App handoff consents** in the Plugin Manager.
A remembered approval still shows a warnings-only Continue/Cancel box when a request carries warnings.
The saved decision applies to the same plugin, app identity, and pipeline or file send.
The host authenticates the Worker relay for that invocation. One invocation can send
one file or run one pipeline. A shown host box consumes the allowance even when cancelled.
Using a remembered approval also consumes the allowance when no box is shown.

- `context.apps.chooseApp({ purpose })` opens the native picker and returns `chosen` with an opaque
  `appId` and display name, or `cancelled`. No app path is exposed. `purpose` is at most 200 characters.
- `status({ appId })` reports `available: true` when the chosen main app is present and unchanged.
  The optional `reason` can still describe a companion problem. The host checks companion
  availability and identity again when running a pipeline. Choose the app again after an identity
  change to get a fresh confirmation. File send requires its own consent.
- `sendFile({ appId, fileName, extension, text, warnings? })` writes a temporary UTF-8 file and
  opens it with the app. The host sanitizes the file name; extensions are `xyz`, `cif`, `mol`, `sdf`,
  `pdb`, `smi`, `csv`, `json`, or `txt`. Text is limited to 5 MiB. Warnings appear under the
  plugin's name in the native send confirmation. With a remembered approval, a native
  **App handoff format warnings** box asks the user to continue or cancel. The limit is 20 lines
  of 300 Unicode code points each, up to 24,019 UTF-8 bytes including line separators and excluding
  the host's heading.
- `runCompanion({ appId, pipeline, combination, input?, openOutput?, warnings? })` runs the complete declared
  pipeline. Input is one UTF-8 file of at most 1 MiB. Optional plain-text warnings appear in the
  build confirmation and on a possible rebuild, under the plugin's name. A remembered approval
  keeps the combination chooser for single builds started from the menu and asks the user to
  continue or cancel when there are warnings. Warnings accept up to 20 lines of 300 Unicode code
  points each at the API boundary. Each serialized menu combination or rebuild snapshot has a
  budget of 3,400 UTF-8 bytes, including the envelope, plugin name, choices, composition, and JSON
  escaping.
  For Crystal Builder's two pcu/N16 choices and a C₆H₄X₂ input, the confirmation leaves 2,770 bytes
  for the JSON warning array and the rebuild preflight leaves 2,900 bytes. The confirmation limit
  fits 2,739 unescaped ASCII bytes in ten lines. Larger choices, names, or compositions can leave
  less room. The host checks both budgets before opening the menu combination dialog.

The command can correct a refused request and retry while it still has its handoff allowance.
The host keeps the refusal visible until a later call to the same capability succeeds. A
concurrent attempt cannot clear a refusal it started before. Await every capability call before
returning a command result.

For example, inside an eligible command handler:

```ts
const picked = await context.apps!.chooseApp({ purpose: "Open a text file" });
if (picked.status === "chosen") {
  const result = await context.apps!.sendFile({
    appId: picked.app.appId, fileName: "notes", extension: "txt", text: "Hello from ChemDraft\n"
  });
  if (result.status === "failed") throw new Error(result.message);
}
```

The optional `context.host?.version` identifies the running ChemDraft version. Web hosts and hosts
without a native version may omit `host`. In ordinary commands targeting `^0.1.29` or later,
`selection.getSelection()` keeps the starting object and atom IDs and reads current molecule
content from those objects. A second read can see X atoms added by the command. For earlier API
versions, each read uses the current whole-object selection, which may change while a command runs.
The optional `selectedAtomIds` contains drawn atom IDs matching `handoffGraph` and is empty for
whole-object selection.

With `document.write`, `documents.addConnectionPoints` accepts one batch of 1–999 anchors in one
molecule selected when the command started. The host applies a successful batch as one patch and
refuses a second call for that molecule in the same command because the molecule has changed.
Pass all of its anchors in the same call or start a new command to mark additional points.
Each anchor must be an RDKit-aromatic carbon with room for a new single bond. The host refuses the
whole batch if the molecule has any non-aromatic ring, any cumulated double bonds (including
allenes, ketenes and carbodiimides), any retained nested CDXML fragment, or any stored or imported
stereochemistry record (non-empty `chemistry.stereochemistry` or retained source stereo attributes).
It also refuses assigned or potential tetrahedral or double-bond stereochemistry in the original
or marked molecule, and wedged, hashed, wavy or E/Z-unspecified bonds in the drawing.
The marking rule covers stereochemistry ChemDraft perceives or stores. ChemDraft does not perceive
a biaryl axis that is neither drawn nor stored, and marking leaves that axis unchanged. Any refusal
leaves the drawing unchanged.
Draw X by hand in these cases. Check for the method on older hosts.

```ts
const anchors = molecule.selectedAtomIds ?? [];
if (anchors.length && context.documents.addConnectionPoints) {
  await context.documents.addConnectionPoints({ objectId: molecule.objectId, anchors: [...anchors] });
}
```

An eligible handoff command may return `{ ok: true, data: { status: "Sent" } }`. Plugin status and
failure detail are plain text with the plugin name displayed in a host-rendered label. The host
reads at most 500 Unicode code points of each message, adds an ellipsis when truncated, and limits
the display name to 80 code points. Control and invisible format characters are removed, and line
breaks become spaces. If a handoff is refused, the status area shows the host's reason and any
plugin failure detail on separate lines. Once native code confirms a send or build, the status area
keeps that outcome alongside any remaining refusal and the plugin's attributed success summary.
Selection warnings appear under the host's `Selection warning` label and use the same text bounds.
If a build completed and its output could not open, the host shows the open error alongside any
plugin success summary.

Companion pipelines are declared in the manifest's `companions` array, including an ID, relative
macOS and Windows tool paths inside the chosen app, tested versions, ordered steps with arguments and
timeouts, and named `combinations` or [parameters](#shared-assistant-tools-and-companion-batches). The Windows tool must be an `.exe`. The macOS tool must
be a Mach-O executable (thin or universal) with an embedded code signature, which may be ad hoc,
and at most 512 MiB. ChemDraft starts it directly, so a script with an interpreter line (`#!`) is
not accepted. Before each step ChemDraft reads the tool whole, checks it against the consented
digest, starts its process suspended, and lets the process run only once it is confirmed to run
those bytes. Start every pipeline with
the `preflight` step and arguments `["capabilities", "--json"]`. Declare the XYZ inputs a companion
step needs. When the pipeline declares combinations, the plugin supplies a declared combination
ID. Host placeholders provide file paths and declared values. Each occupies a whole argument or
follows a fixed `key=` prefix. The host validates the declaration, runs all steps in order, checks
the app and tool, and refuses untested versions. See `PluginCompanionPipeline` in the SDK for the
schema; each step is capped at 300 seconds and the pipeline at 600 seconds. Every launch after the
first step, and opening the output, also needs the menu click to be still live (hosts with API
0.1.29): closing or reloading the document window, choosing one of the plugin's menu commands again,
or clearing the plugin's consents ends the build before its next step with `bad-param`, and the
output is not opened. A step already running finishes within its time limit; quitting stops it.
The companion must not detach helpers into a new session or process group (including `setsid` or
daemonizing on macOS), or break away from the Job Object on Windows. On Stop, timeout and quit,
the host stops and reaps the companion's process group or Job Object; it cannot supervise detached helpers.

The native host asks for consent for the app and, for a companion, its pipeline. Consent is visible
and revocable in Plugin Manager, and is cleared on uninstall or an update dropping `apps.handoff`.
Reinstalling requires fresh consent even if cleanup failed. App identity and pipeline changes
also require renewed consent. `sendFile` returns `sent`, `declined`, or
`failed` with a code and message; `runCompanion` returns `done`, `declined`, or `failed`, with an
optional bounded diagnostic. Handle cancellation and failure explicitly; failures include missing or
changed apps, launch or write failures, and companion version, timeout, exit, or output errors.
The code `tool-missing` is used when the companion is not installed and also when it could not be
started or verified; read the message to tell these apart.
Invalid requests and unauthorized calls can also reject. Do not treat a declined or failed operation
as success.

**Diagnosing a handoff.** Start ChemDraft with the environment variable
`CHEMDRAFT_TRACE_APP_HANDOFF=1` and it writes one line to stderr for each traced event, in the
form `[app handoff +<ms>ms] <event> (<file>:<line>:<column>)`: the milliseconds since the first
traced event, a fixed event name, and the place in ChemDraft's source that recorded it. The trace
follows the menu arming lifecycle of a handoff: a menu click armed, dispatch begun, submission
claimed, presentation authorized and an arm retired, plus some of the refusals along the way. It is
not a complete record: some refusals and every other step of a handoff are not traced. The lines
hold no paths, file contents or document data, so they can be attached to a bug report as they are. Any
other value, or none, leaves the trace off. On macOS, run the app's binary from Terminal, for
example `CHEMDRAFT_TRACE_APP_HANDOFF=1 /Applications/ChemDraft.app/Contents/MacOS/chemdraft`. On
Windows the app has no console, so redirect stderr to a file from PowerShell:
`$env:CHEMDRAFT_TRACE_APP_HANDOFF = "1"; Start-Process -FilePath <ChemDraft executable> -RedirectStandardError handoff-trace.txt`.

### Companion workspaces

Declare `apiVersion: "^0.1.29"` and both handoff permissions. Use `{workspaceDir}` as a whole
argument or after a fixed `key=` prefix. ChemDraft creates the directory on demand in its app
data. Each plugin ID and companion pipeline ID has a persistent parent directory that survives
restarts and handoff cache cleanup. Within it, ChemDraft creates a fresh private directory for every attempt and candidate.
The companion may write files there, but files from one attempt are not available to the next.
Candidate directories keep their results separate until the user chooses one.

Set `open` on the pipeline to select a file reported by a step after preflight. The named step or
an earlier step must receive `{workspaceDir}`. The step prints one JSON object within the 1 MiB
stdout limit. Its `jsonField` is a top-level key containing an absolute file path. The host checks
that the file exists, resolves inside this attempt or candidate's workspace, matches the declared `extension`
from the handoff allowlist, and was written during that run or candidate. Paths through symlinks or
Windows junctions are refused. ChemDraft records the file's identity, modification time, and size
when the named step ends, and checks them again before opening. In reports and messages returned
to the plugin, a known folder prefix (the user's home folder, the system temporary folder, a drive
or share root used as one of those, and the run's own folders) is replaced with
`[local path removed]` at folder boundaries, and the rest of the path is kept, so
`/Users/name/Lab/x.cif` arrives as `[local path removed]/Lab/x.cif` and `/Users/name-old/x.cif`
is left alone. Matching ignores case and slash direction, accepts any long or short (8.3) spelling of
each Windows folder name, and reads percent-encoded text, such as a file URL or a query string, as
decoded: `file:///Users/name%2FLab` arrives as `file://[local path removed]%2FLab`. The declared
`jsonField` value is replaced in full with `[local path removed]`, not only its prefix. A report
key naming such a folder makes the report invalid.

```json
{
  "id": "buildStructure",
  "tool": { "macos": "Contents/MacOS/structure-cli", "windows": "structure-cli.exe" },
  "testedVersions": ["1.0.0"],
  "steps": [
    { "id": "preflight", "args": ["capabilities", "--json"], "timeoutSeconds": 5 },
    {
      "id": "build",
      "args": ["build", "--workspace", "{workspaceDir}", "--json"],
      "timeoutSeconds": 120
    }
  ],
  "combinations": { "default": {} },
  "open": { "step": "build", "jsonField": "filed", "extension": "cif" }
}
```

For a single build, pass `openOutput: true` to open the verified result. For a batch, use
`apps.openCompanionOutput({ candidate: index })` in the same invocation. Pass
`includeFiled: true` to receive `filed` on a successful workspace open, for example
`"Filed a1b2c3d4e5f60718293a4b5c6d7e8f90/results/framework.cif"`. The path is relative to the persistent pipeline workspace,
includes the random attempt or candidate directory name, uses `/` on both platforms, and can be
shown in a saved-file message. Requests without `includeFiled` keep the original result
shape, including for plugins using earlier SDKs. Temporary outputs have no `filed` path.

On macOS, a pipeline that declares `open` passes the verified file as a startup argument on cold
launch and sends an open-document event if the app is already running. Pipelines that omit `open`
select their last declared temporary output and use the macOS open-document event for both launches.
On Windows, ChemDraft passes the file path directly to the verified executable.
`{outputFile:ext}` and `{previousOutput}` control temporary pipeline files.

### Shared assistant tools and companion batches

Declare `apiVersion: "^0.1.29"`, `assistant.tools.share`, and `contributes.assistantTools` to make
up to eight tools available to other plugins' assistant MCP sessions. Register `onAssistantToolCall`
in your Worker to handle them. The session catalog accommodates up to 48 tools including host and
session-local tools. Each shared tool can set `timeoutSeconds` between 1 and 600, with a default of
120. See [Shared assistant tools](shared-assistant-tools.md) for the manifest and handler contract.

Declare `apiVersion: "^0.1.29"` and both handoff permissions to use the companion additions. A pipeline can
declare up to eight `parameters` alongside `combinations` or by themselves. Each parameter has `name`,
`label`, `pattern`, and `maxLength`. Use a lowercase ASCII letter followed by at most 31 ASCII letters
or digits for the name. Labels are plain text
up to 60 characters. Patterns must start with `^` and end with `$` and follow the grammar below.
The host matches the entire value. Values are safe
single arguments of up to `maxLength` characters, with a maximum of 64. They start with a letter,
digit, or underscore and may additionally contain dots, plus signs, hyphens, commas, and equals
signs. Consecutive dots are refused. An argument can use `{param.topology}` or a fixed prefix such
as `topology={param.topology}`. Supply one value for every declared parameter. The build and rebuild
confirmations show each label and value.

### Companion parameter pattern grammar

The SDK and native host accept the same patterns, with the same meaning in JavaScript `RegExp`
(with the `u` flag) and Rust `regex`:

- Printable ASCII only, at most 200 characters.
- Literals are printable ASCII except `\ ^ $ . | ? * + ( ) [ ] { }`.
- Escapes are `\` followed only by one of `\ ^ $ . | ? * + ( ) [ ] { } /` (or `-` inside a class).
  No `\d`, `\w`, `\s`, `\b`, backreferences, or other escapes.
- `.` matches any character except a line terminator; `^` and `$` are anchors and `|` is alternation.
  The host also refuses `\r`, U+2028 and U+2029 for `.` to match both engines.
- Groups `( … )` and `(?: … )` are never empty. Lookaround, named groups and inline flags are refused.
- Classes `[…]` and `[^…]` are never empty; they hold literals, escapes and ascending ranges such as
  `a-z`. A literal `-` goes first or last; `[`, `&`, `~` and a later `^` are refused.
- Quantifiers `*`, `+`, `?`, `{n}`, `{n,}`, `{n,m}` (n ≤ m ≤ 1000) are each optionally lazy (`?`)
  and follow a literal, escape, `.`, class or group, never an anchor or another quantifier.
  Zero-width assertions are refused anywhere inside a quantified group, including nested groups and
  alternatives; this includes `^`, `$`, `\b`, `\B` and similar assertions. Assertion escapes such as
  `\b` and `\B` are also refused outside quantified groups.
- The expanded size of at most 1000 keeps the native automaton within its compile limit. Each atom
  counts 1 (an anchor 0; `.` 2; a negated class 2 + floor(items / 8)). An item is a literal, an
  escape, a range or a literal `-`. A group counts the sum of its alternatives, and a quantifier
  multiplies by its upper bound, or its lower bound plus one when unbounded.

### Named inputs and candidate batches

Declare `inputs: [{ name, extension }]` on one step for up to 32 named XYZ or CGD files. File names start with an ASCII
letter and contain at most 32 ASCII letters, digits, or underscores. Names must be unique when
compared without case and portable to Windows. Run with `inputs: { [name]: { extension, text } }` using
the declared extension (`"xyz"` or `"cgd"`). The host writes each file as `<name>.<extension>` in a fresh directory. Refer to that directory with `{inputDir}`
and to a declared stem with `{inputStem.<name>}`. Each file can contain up to 1 MiB of UTF-8 text,
and all named files in one candidate can total up to 4 MiB. The host validates the XYZ files and
groups identical formulas and atom counts in the build and rebuild confirmations. CGD topology files
must be UTF-8 text without NUL. Single XYZ `input` with `{inputStem}`
is also supported.

Pass one to six `candidates: [{ parameters?, inputs?, input? }]` instead of the top-level parameters and inputs. The same
`combination`, if required by the pipeline, applies to every candidate. The native candidate-list
confirmation lists every candidate in order and follows the consent rule described above. The host checks the companion version once, then runs the remaining
steps independently for each candidate, continuing after individual failures. The 600-second
limit covers the entire batch, including preflight. The done result contains a `candidates` array
with zero-based indexes, candidate status, and completed step reports. A failed candidate includes
its failure code and message and can include a diagnostic. Candidate step reports cover the steps after the shared preflight. Batch runs open
no files. After the run, call `apps.openCompanionOutput({ candidate: index })` once in the same invocation
to open a successful candidate's output in the chosen app. If the index has no output, you can
correct it and try again within the same invocation. Batch runs are incompatible with `retry`
and `openOutput: true`.

For example, a pipeline declaring a `topology` parameter and named `node` and `edge` inputs can be
called as follows.

```ts
const result = await context.apps!.runCompanion({
  appId,
  pipeline: "mofBuild",
  candidates: ["pcu", "dia"].map(topology => ({
    parameters: { topology },
    inputs: {
      node: { extension: "xyz", text: nodeXyz },
      edge: { extension: "xyz", text: edgeXyz }
    }
  }))
});
if (result.status === "done" && "candidates" in result) {
  const candidate = result.candidates.find(row => row.status === "done");
  if (candidate) await context.apps?.openCompanionOutput?.({ candidate: candidate.index });
}
```

A shared assistant tool can use this capability when ChemDraft routes the call to its owning
plugin and that plugin declares both handoff permissions. The relay is scoped to the individual
invocation and ends on completion, cancellation, owner unload, request end, document window closure
or reload, or after ten minutes. The remembered app handoff decision also applies to a send or
build from a shared assistant tool. A remembered approval skips the consent box, and any warnings
for that request still require the user to continue or cancel.

### Bounded companion retry

API 0.1.29. Some companion searches end in a poor result for one input and a good one for an input
that differs very slightly. `runCompanion` accepts an optional `retry` so the host can try again in
the same consented run, without asking the user again between attempts:

```ts
const result = await context.apps!.runCompanion({
  appId, pipeline: "mofBuild", combination: "pcu-N16-1x1x1", openOutput: true,
  input: { extension: "xyz", text: first },
  retry: {
    inputs: [nudgedA, nudgedB],  // one or two alternative texts
    when: { step: "build", label: "Joint twist left", notEqual: 0 }
  }
});
if (result.status === "done" && result.attempts && result.attempts > 1) {
  // result.variant 0 is `input`; n is retry.inputs[n - 1].
}
```

- **Inputs.** `retry` requires `input`. Supply every alternative up front: one or two texts with the
  first input's extension and its 1 MiB UTF-8 limit. Each alternative must be the first input with
  only atom coordinates changed: the same lines in the same order with the same line breaks, and
  the atom count line, comment line and bond records byte for byte. Each atom record keeps its
  element; only its three coordinates, and the spaces or tabs between its fields, may differ. No
  atom may be more than 0.1 Å (`PluginAppHandoffLimits.retryDisplacementAngstroms`) from its
  position in the first input, and each alternative must move at least one atom from where every
  earlier input has it. Alternatives are refused when the first input has no bond records, or when
  the host detects a changed or near-planar double-bond or allene configuration. It also checks every
  atom with three or more bonded neighbours, regardless of element, by a signed volume in Å³ that
  counts as near-planar at 1e-4 or less; "first three neighbours" means the three with the lowest
  atom numbers.
  - **Three neighbours:** the volume of the first three neighbours relative to the centre. A centre
    near-planar in the first input is skipped. Any other must, in each alternative, keep the sign
    of that volume and stay above 1e-4 Å³ in absolute value.
  - **Four neighbours:** the signed volume of the four neighbours. A centre near-planar in the first
    input must stay near-planar (1e-4 Å³ or less in absolute value). Any other must, in each
    alternative, keep the sign of that volume and stay above 1e-4 Å³ in absolute value.
  - **Five or more neighbours:** a centre with more than 24 neighbours, or with a neighbour farther
    than 10 Å from it in the first input, is declined. When the centre and all its neighbours lie
    within 1e-4 Å of one least-squares plane fitted to them in the first input, the centre is judged
    by that plane alone: in each alternative every one of those points must lie within 1e-4 Å of
    the plane fitted afresh to the alternative's coordinates, and every neighbour within 10 Å of the
    centre. A neighbourhood whose root-mean-square spread along its second principal axis is under
    0.001 Å is a line, not a plane. Any other centre is judged like a three-neighbour one by its
    first three neighbours: it is declined when that volume is near-planar in the first input, and
    otherwise must, in each alternative, keep the sign of that volume and stay above 1e-4 Å³ in
    absolute value.

  Before anything is shown or run, the host refuses any other request with
  `bad-param`.
- **Condition.** `when` is data, not code: a declared step ID, a row label of 1–80 plain characters
  (no control or invisible format characters, no line breaks, no leading or trailing spaces), and one
  finite number. The host reads the condition from the report the plugin receives, after it has
  substituted known folder prefixes (see `open` above), so labels are matched against the
  substituted text, and a label that substitution could rewrite is refused with `bad-param`: one
  containing a backslash, `file:` or a percent-encoded separator (`%2F` or `%5C`, either case), a
  `/` right after a percent escape such as `%3A`, or
  `/` at the start or after a non-letter, non-digit character, except after
  a parenthesized screw axis such as `P2(1)/c`. The replacement label `[local path removed]` is
  also refused. The step must belong to the pipeline. After an attempt **completes**, the host looks
  in that step's JSON report only at `tables[i].rows[j]`: the report must be an object whose `tables`
  is an array. A table that is not an object with a `rows` array, and a row that is not an object,
  contributes nothing. A row matches when its `label` string equals the declared label exactly.
  The condition holds only when exactly one row matches and its `value` is a finite JSON number, or a
  string whose trimmed text parses as one, and that number is not equal to `notEqual`. A missing
  step, table or row, a duplicate step or row, or a missing, non-numeric, or non-finite value does
  not hold, so the host does not retry. Every completed attempt has a JSON report for each step; an
  attempt that fails has none to judge.
- **When it retries.** Only after a completed attempt for which the condition holds, and only while an
  untried input remains: at most three attempts. A crash, timeout, nonzero exit, unreadable or
  missing output, refused launch, or declined box never leads to another attempt.
- **One confirmation.** The build confirmation states the maximum number of builds, that the next
  input keeps the atoms, bonds and comment line and moves no atom more than 0.1 Å, and when the host
  builds again. No box appears between attempts. The invocation
  still allows one `runCompanion` call. A later rebuild offer reruns only the input finally used.
- **Checks on every launch.** Each attempt revalidates consent, the app and companion identity, the
  plugin install, and the menu command, exactly as each step of a single run does. Every step of
  every later attempt, and opening the final output, also needs the menu click to be still live:
  revoking consent, uninstalling or disabling the plugin, a changed app or companion, closing or
  reloading the document window, quitting, or choosing one of the plugin's menu commands again
  stops the sequence before its next launch. Each attempt keeps the 600-second pipeline bound,
  and the whole sequence is bounded by `PluginAppHandoffLimits.retrySequenceSeconds` (1200 seconds).
- **Output.** Each attempt uses its own temporary folder, removed like a single run's. Only the final
  attempt's output is opened when `openOutput` is set; earlier outputs are never opened. If every
  attempt meets the condition, the last one is returned and opened as a single run would be.
- **Result.** With `retry`, `done`, and a `failed` result once the first attempt has begun, carry
  `attempts` (attempts started, 1–3) and `variant` (`attempts - 1`: 0 for `input`, n for `retry.inputs[n - 1]`); the
  returned steps, output, or failure come from that variant. A later attempt counts once its first
  companion step has started: one stopped before that (the time limit, revoked consent, an ended
  menu click, quitting) is not counted, and its failure carries the counts of the attempts that ran.
  A failure on a later attempt is returned as that failure, never as an earlier attempt's success. Requests without `retry` return
  results without these fields.

The plugin judges the final result itself and applies the same judgement to every variant.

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

Report section kinds: `text`, `keyValue`, `table`, `svg`, `chemicalName`, and `linkedFigure` (an interactive
spectrum/structure figure with a generic primary/alternative method model).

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
persist it in `app_data_dir/plugins/<pluginId>/storage.json`; the web build keeps it in memory.

`storage.loadState?.()` (0.1.32) answers `"ok"` or `"failed"`. `"failed"` means the saved file exists but
could not be read or parsed, so `get` answers `undefined` for keys that may have been saved: do not treat
that as a first run. After a corrupt file it lasts until something you save has reached disk (saves are
written shortly after `set` or `delete`, and replace the old file). After an unreadable file it lasts for
the session, because nothing is saved then. No file yet is `"ok"`, as is the web build. In a Worker (the
usual case) the method is offered to commands, assistant tool calls (`onAssistantToolCall`) and the setup
hook of plugins declaring `^0.1.32`, and is absent inside `onToolCall`, where only request capabilities are
available. A plugin the host runs outside a Worker gets the host's storage, which has the method whatever
API it declares. Older hosts have none, so call it optionally and treat `undefined` as unknown.

Explicit **Uninstall clears the plugin's stored settings**, including cached values in the current
session. **Updates keep storage**, as does handing an installed plugin's id back to its bundled copy.
Uninstall stops the plugin and removes its catalog entry before clearing storage, so pending saves
cannot recreate it. If deletion fails, uninstall still completes and reports that the stored settings
could not be deleted; those settings may remain on disk.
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

## External tools (0.1.8)

`context.tools` lets a plugin use host-managed AI command-line tools (`claude` and `codex`). Declare
both `assistant.run` and `native.execute`, and `apiVersion: "^0.1.8"`. The capability is absent
without either permission, and every method re-checks both when called. Manifest validation refuses
`assistant.run` without `native.execute` because external tools spawn processes. The
host obtains consent separately for each plugin and each tool, so a plugin must be prepared for
install or run to be declined. Claude Code and Codex are available on macOS, Windows and Linux x64
(both `.deb` and AppImage); the Linux x64 support has not yet been verified by hand on Linux.

Plugins send typed tool requests, never argv, environment variables, or file paths. Files the user added to
an overlay request go by id (see [Files in an overlay request](#files-in-an-overlay-request-0132)). The host renders
the fixed command line and owns installation, sign-in, process lifecycle, and output limits. For
Codex it reads the selected executable's feature list and disables only the host-denied features that
executable lists, whatever stage the list gives them (`deprecated` included). A list that was read is kept
until the program file changes; a read that failed is repeated by the next request, by `refresh: true`, or
when the program file changes. If the list cannot be read, only ChemDraft's pinned Codex version starts,
with the pinned-version deny list, and only after that very file reports the pinned version again; any other
Codex version is refused with a sentence asking the user to send the request again, and that next request
reads the list again. A request waits up to 20 seconds for the list, which may take up to 90 seconds on a slow
computer: a request that stops waiting is refused with a sentence saying Codex is still starting up, the read
goes on, and the next request joins it or uses the finished list. A long-running command can poll with `tools.poll` (up to one second of waiting) while its submitting
command remains active. Stopping a run is a separate plugin command that calls `tools.cancel`; do not
try to cancel by ending the submitting command. Refusals from `tools.run`, `tools.poll`, `tools.cancel` and
`tools.clearConversation` arrive as Errors: read `message`, and `code` where the refusal has one.
A `tools.run` or `tools.install` still waiting (on the user's permission, for one) is refused with code `cancelled`
when its command ends or the user presses Stop, and so is one sent after that Stop. Treat it as stopped, not as a failure.
A `tools.run` whose program had already started at the Stop instead answers with its handle, and the run ends as cancelled.

### Signing in (0.1.32)

`tools.status` reports `signedIn` only for a login a ChemDraft run can use, and `authMethod` names its
kind: `claude.ai` or `api_key` (a key Claude Code created and keeps itself) for Claude Code, `chatgpt` or
`api_key` for Codex. Runs get a cleaned environment and, for Claude Code, no settings files, so a key or
token Claude Code reads from the user's settings file or environment stays signed out, with a `detail` that
says what to do. Show that `detail` as it is. When a sign-in starts or ends during every one of the host's
checks for an answer, `tools.status` is refused with code `busy` and "The sign-in changed while ChemDraft was
checking it. Check again.": ask again rather than show an old answer.

`tools.signIn({ tool, terminal?, account? })` starts the program's own login. ChemDraft only starts, watches
and stops it: the program opens the default browser, finishes through its publisher's own sign-in page, and
keeps the login itself (the macOS Keychain or its own protected file; Codex its own file or the system's
store). ChemDraft never sees, stores or passes on a credential, code or sign-in address, and never shows the
program's output.

```ts
const started = await context.tools!.signIn({ tool: "claude" });
if (started.method === "browser") {
  let state = await context.tools!.signInPoll({ tool: "claude", signInId: started.signInId! });
  // Poll every second or two from a command that stays active; signInPoll answers at once.
  // state.state: "waiting" | "done" | "failed" | "cancelled" | "timedOut"; state.detail is a plain sentence.
}
```

- By default the login runs in the background with no window (`method: "browser"`, with a `signInId`).
  `signInPoll` answers at once; `"done"` means the program ended well and a fresh status check says it is
  signed in, so the next `tools.status` is fresh too. `"failed"`, `"cancelled"` and `"timedOut"` may carry a
  `detail` such as "The sign-in ended without signing in.". A sign-in is stopped after 10 minutes.
- `signInCancel({ tool, signInId })` stops it. So do unloading the plugin, withdrawing its permission or
  consent, installing, updating or removing the program, and quitting ChemDraft.
- One sign-in per program: starting another ends the first (its state becomes `"cancelled"`, detail "A newer
  sign-in replaced this one.") and waits for it to be gone.
- A `signInId` belongs to the plugin that started it; another plugin's id, or an unknown one, is refused.
- `terminal: true` opens the Terminal (macOS) or a console window (Windows) instead (`method:
  "terminal.command"` or `"newConsole"`, no `signInId`). On Linux the plugin receives an `Error`
  whose `message` says that ChemDraft cannot open a terminal. The command for the user to run follows
  the explanation after a line break. Preserve that line break when showing the message; tell the user
  to open a terminal, run the command, then choose "Check again".
  Offer it for a user whose browser cannot return to the program and is asked to paste a code; the
  code goes into the program, never to ChemDraft. After `terminal: true`, poll `tools.status` with
  `refresh: true` until `signedIn` changes.
- `account: "api"` starts Claude Code's own API key sign-in (`claude auth login --console`), which creates
  the key and keeps it itself. Codex refuses it with a plain message: Codex takes a key only from the user
  typing it into Codex (`codex login --with-api-key`), which ChemDraft never collects.
- A Codex sign-in is refused when `CODEX_HOME` is ChemDraft's own Codex folder, by any name, since a login
  there would never be the user's: "Codex's folder (CODEX_HOME, or .codex in your home folder) is ChemDraft's
  own copy. Point it at yours, then try again."
- A plugin declaring an API before 0.1.32 gets the same background browser sign-in, answered in the older
  shape (`method: "terminal.command"` on macOS, `"newConsole"` on Windows, with a `detail` saying to continue
  in the browser, and no `signInId`). Its `tools.status` notices when the sign-in ends, without a refresh.

### Models and effort (0.1.33)

An installed program's `tools.status` may carry `models`, at most 12 `{ id, label }` entries, best first.
Claude Code offers Opus, Sonnet, Haiku and Fable. Codex reads its built-in catalog without config, login or
network; only listed models that accept images and all five efforts appear, and of two with the same id the
first counts. Every status waits up to two seconds while this catalog is being read and omits `models` if it is
not ready then; a later status can include it. Failure or an unreadable catalog changes nothing else in the
status. An answer is kept until the program file changes. A catalog that could not be read (it timed out, was
too long, could not be parsed, or the program ended by a signal or crashed) is read again on `refresh: true` or
when the program file changes; a Codex that exits normally with an error code has no such command and is asked
once. While ChemDraft installs, updates or removes its own Codex, neither the catalog nor the feature list of
that copy is read.

Pass a model's `id` as `model` in `tools.run`. The efforts are `low`, `medium`, `high`, `xhigh` and `max`;
the last two require 0.1.33. A plugin declaring 0.1.32 or older receives no `models` field and is refused
`secondSelect`, `xhigh` and `max`, as ChemDraft 1.2.6 refuses them; the refusal now names the API they need
(`Effort "max" requires plugin API 0.1.33.`).

## Web access (0.1.34)

A plugin can send requests to web services it names in its manifest, after the user allowed them, and open
pages in the user's browser. Declare `apiVersion: "^0.1.34"`, the permission `network.fetch` and `webAccess`; each
needs the other, and a manifest declaring an earlier API may not carry `webAccess`. A plugin declaring 0.1.33 or
older keeps what it had: no `context.web`, and no `overlays.readAttachment`. ChemDraft installs a package declaring
`network.fetch` only with `webAccess`, refuses one without it before installing anything, and names the hosts beside the
permission in the install review.

```ts
export const labManifest = parsePluginManifest({
  id: "org.example.lab",
  name: "Lab",
  version: "0.1.0",
  apiVersion: "^0.1.34",
  entry: "src/index.ts",
  permissions: ["network.fetch"],
  webAccess: {
    services: [{ id: "main", label: "Example service", origin: "https://api.example.org" }],
    pages: ["pay.example.org"]
  },
  contributes: { commands: [{ id: "plugin.lab.ask", title: "Ask" }] }
});
```

- `services` lists one to four services. `id` is lowercase letters, digits and hyphens, 1 to 32 characters, and
  unique. `label` is plain text of 1 to 60 characters with no control characters; the user sees it in the permission
  question and in Plugin Manager. `origin` is `https://` and a lowercase ASCII host name, nothing else: no port, path,
  query, fragment, user name or trailing slash, no IP address, no single-label name or trailing dot, a last label that
  begins with a letter, no name ending in `.localhost`, `.local`, `.internal` or `.home.arpa`, at most 253 characters,
  and different for each service.
- `pages` lists up to eight exact host names under the same rules, without a scheme or a wildcard. It is empty by
  default. `openPage` opens only pages on these hosts. A service's own host is not opened unless `pages` lists it too, so
  a plugin that opens pages on its service's host lists that host in `pages` as well.

Check `context.web` before using it, including in a worker. It is absent in the web build, on hosts without web access,
and for plugins without `network.fetch` or declaring an earlier API. Every call checks the permission again. A plugin
names a service by its `id`; it never sees an address, a saved sign-in or a header, and cannot reach a host its manifest
does not name.

```ts
const web = context.web;
if (!web) return; // older host, or no permission
const { requestId } = await web.request({ serviceId: "main", method: "POST", path: "/v1/ask", body: { question }, useSignIn: true });
let cursor = 0;
for (;;) {
  const poll = await web.poll({ requestId, cursor, waitMs: 1_000 });
  show(poll.text);
  cursor = poll.nextCursor;
  if (poll.status.state !== "running") return report(poll.status);
}
```

### Calls

| Call | Does |
| --- | --- |
| `status({ serviceId })` | `{ allowed, signedIn }`. Never asks the user and never uses the network. |
| `request(request)` | Starts a request and answers `{ requestId }`. The first `request` or `openPage` for a service asks the user. |
| `poll({ requestId, cursor, waitMs? })` | The reply text since `cursor`, the `nextCursor` and a `status`. `waitMs` is 0 to 1,000. |
| `cancel({ requestId })` | Stops a request. |
| `signOut({ serviceId, usedBy? })` | Deletes the service's saved sign-in: `{ deleted }`. With `usedBy`, only if the sign-in is still the one that request sent, so a late "signed out" answer cannot delete a newer sign-in. |
| `openPage({ url })` | Opens the page in the user's browser, only on a host the manifest's `pages` lists (list a service's own host there too if the plugin opens pages on it). The first one for a service asks the user, and pages count as the first service's. |

A request has `serviceId`, `method` (`GET`, `POST`, `PUT` or `DELETE`) and `path`, and optionally:

- `path` starts with one `/` and is printable ASCII without spaces, 1 to 1,024 characters: `/v1/things?x=1`. It holds no `#`
  or `\`, does not start with `//`, and has no `.` or `..` segment, also when percent-encoded.
- `body`, any JSON value, sent as `application/json`; at most 8 MiB encoded, and not with `GET`.
- `useSignIn`, to send the saved sign-in as `Authorization: Bearer`. It is refused with `signedOut` when there is none.
- `saveSignIn: { field }`, to save a sign-in the service gives (see below); not together with `useSignIn`. `field` is a
  letter and up to 63 letters, digits or `_`.
- `timeoutMs`, for the whole request: 1,000 to 1,800,000, default 30,000.
- `maxReplyBytes`: 1 to 8,388,608, default 65,536. Every received byte counts, across the whole reply; over it the
  connection is dropped and the status is `failed` with `replyTooLarge`.

Nothing is retried by ChemDraft. Any HTTP status is an answer, and redirects are never followed: a 3xx arrives as
`finished` with its `httpStatus`, and the plugin decides.

**Reading the reply.** `poll.text` is UTF-8 text, in order; join it. `cursor` is a byte offset at a character boundary,
exactly the `nextCursor` of the last poll, or 0; anything else is `invalidArgs`. A chunk that ends inside a character
waits for the rest, and invalid UTF-8 is `failed` with `badReply`. The text stays readable until you have polled past
its end, or 60 seconds after the request ended, or the plugin is unregistered; then the id is unknown.

**Status** (`poll.status`): `running`, with `httpStatus` once the headers arrived; `finished` with `httpStatus` and
sometimes `signInSaved`; `stopped` with reason `cancelled`, `timeout`, `appExit`, `pluginUnregistered` or `notAllowed`
(the user took the permission back); `failed` with a `code` and a `message` fit to show.

| `failed` code | Meaning |
| --- | --- |
| `unreachable` | ChemDraft could not connect. |
| `timedOut` | The request took longer than `timeoutMs`. |
| `insecure` | The connection was not secure. |
| `replyTooLarge` | The reply went over `maxReplyBytes`. |
| `badReply` | The reply was not usable text, or did not hold what `saveSignIn` asked for. |

**Saving a sign-in.** With `saveSignIn: { field }` the reply is held back until it is complete (`maxReplyBytes` is at most
65,536 here). For a 2xx reply that is a JSON object whose top-level `field` is a usable secret, ChemDraft saves the value
as this service's sign-in in the computer's password store, removes the field, and gives you the rest as JSON with
`signInSaved` (`stored`, or `untilQuit` when the password store refused and ChemDraft keeps it in memory until quit).
A 2xx reply without a usable `field` is `failed` with `badReply` and nothing is saved; any other status passes through
with the field removed if it was there. The plugin never receives the value. A sign-in belongs to this plugin and this
service's origin; an update that changes the origin does not get it, and it is sent only to the origin it came from.
With `useSignIn`, a reply of any status that contains the sign-in's text, as it is, as JSON writes it, or with every `/` written `\/`, is `failed` with
`badReply`. The reply still arrives piece by piece, except that its last few characters wait for the next piece when they
could be the beginning of the sign-in; no part of the sign-in is ever delivered.

**Refusals.** Each call can reject with an Error. Its `message` is a single sentence fit to show; use `code` to decide.

| Code | Meaning |
| --- | --- |
| `notAllowed` | The user has not allowed this plugin to use the service, or took it back. |
| `signedOut` | `useSignIn` was set and there is no saved sign-in. |
| `busy` | At most four requests run, two wait for the user's answer, and sixteen exist (running, or ended and not yet read to their end), per plugin. Reading a reply to its end makes room. |
| `invalidArgs` | Check the request against the rules above. |
| `unknownRequest` | ChemDraft no longer has that request. |
| `cancelled` | The command ended or was stopped. |
| `notReady` | Web access is not available now. |
| `passwordStore` | The computer's password store could not be used. `signOut` also answers it when the store cannot be reached and the sign-in was not kept in memory only, since an earlier copy may still be there; the sign-in is forgotten for this run either way. |

**Lifetime.** A request belongs to the plugin and the window it started in, and any later command of the plugin, such
as a Stop command, may poll or cancel it. It ends when it finishes or fails, when it is cancelled, when the plugin is
unregistered or its window goes, or at quit. As with `tools.run`, a request goes on after the command that started it
returns, but the command's end or Stop while `request` is still waiting for the id (or for the user's answer) rejects
it with `cancelled` and starts nothing; ChemDraft stops a request whose id the plugin never received. Stop on the
request's own command, or the command's cancel signal, cancels a request it had started; so does the abort signal of an
assistant tool for the requests its handler already has, while a tool that ends normally leaves them running. In a worker, await **every** web call before returning: open calls reject with
`cancelled` when the command ends, as do later calls through the same context, so use the next command's own context to
poll or cancel a request you started earlier.

**Asking the user.** The first `request` or `openPage` for a service asks the user, once per plugin and service, in
ChemDraft's permission window; calls that arrive together share the question. For the plugin's first service it also names the hosts in `pages`, which
the plugin may open in the browser once that service is allowed. The user can take the permission back in
Plugin Manager, which stops the plugin's running requests to that service with `notAllowed` and deletes its saved sign-in.
Uninstalling the plugin removes its permissions and sign-ins, and an update that changes a service's origin asks again.
`status`, `poll`, `cancel` and `signOut` never ask.

### Reading an attachment

`context.overlays.readAttachment({ attachmentId })` returns a file the user added to the plugin's own prompt (see [Files
in an overlay request](#files-in-an-overlay-request-0132)), for an id from this command's own `input.attachments`. It needs
`network.fetch` and the permissions the attachments already need, and returns what `tools.run` would hand to a program:

```ts
type Attachment =
  | { kind: "image"; name: string; mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif"; base64: string }
  | { kind: "pdf"; name: string; base64: string }
  | { kind: "text"; name: string; text: string };
```

It has the sizes and refusals of `tools.run`: a file refused there is refused here with the same sentence and
`code: "invalidArgs"`, and so is an id from another plugin or request. Treat names and contents as untrusted text. The
file stays in memory in ChemDraft; sending it to a service is your plugin's choice, and the user is told so when
asked to allow the service.

**Older hosts.** A ChemDraft before 1.2.7 does not load a plugin declaring `^0.1.34`; Plugin Manager says which API it
needs. A plugin that needs web access declares `^0.1.34` and needs ChemDraft 1.2.7 or later.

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

## Panel input and canvas overlays (0.1.10–0.1.33)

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
it). Per AGENTS.md §12, the overlay's icon is the only allowed in-viewport plugin surface: one declared
overlay per plugin. On the desktop the open box is its own native window; in the web build it is drawn in the
page. Panels, palettes, and dialogs remain separate floating native windows.

API **0.1.11** adds `context.overlays.setTranscript({ overlayId, entries })`; declare `^0.1.11`
when using it. This replaces the owned overlay's conversation with at most 50 entries of
`{ role: "user" | "assistant" | "tool" | "notice" | "error", text: string }`. Text is at most
4,000 characters per entry; the UTF-8 JSON serialization of the entries array, including JSON
overhead, must fit in 64 KiB. An empty array clears it. The host validates these limits and
rechecks `ui.canvas` and ownership on every call, including calls through a worker. Plugins trim
their transcript before sending; the host refuses an oversized transcript rather than truncating it.

The overlay is a small chat window: a header, a conversation that takes the remaining space and is the
part that scrolls, and a composer that stays visible. User entries are bubbles, replies plain text,
`tool` entries one-line steps with a check mark, `notice` entries quiet text and `error` entries cards.
The conversation follows new replies only when the reader is already at the bottom. The status from
`setStatus` is a line at its end, with a spinner while a request runs ("Working…" if the status is empty).

In both places Enter sends and Shift+Enter adds a newline; the text box starts at two lines whatever the
declared `rows`, and grows to 190 px. While a request can be stopped, Stop takes Send's place and the text box
stays editable. The prompt's `label` is the text box's accessible name; its `title` is not drawn. Transcript
updates use their own runtime subscription and never synchronize toolsets. The floating panel is optional; a
plugin can use its canvas overlay as its complete chat UI.

**On the desktop the open box is a window.** Clicking the icon opens it as its own native window, like a panel:
owned by the document window, with no taskbar entry, and free to leave the document window, also for another
screen. The icon stays in the drawing. The first time, the window opens right of the document window at
390 × 540 px (left of it, or over its right edge, where the screen has no room). It is at least 320 × 320 px and
can grow to the size of the screen. The user moves it by its header and resizes it by its edges; its place and
size are remembered across restarts, and a place no screen shows any more is not used. It stays open during
canvas gestures and while the user draws; a native prompt, the system's file window or a rotate or stretch
number box hides it for that moment, as it hides the palettes. Minus and Escape close it to the icon. The draft
survives closing and reopening. Typing, Copy, Cut, Paste and Select All stay in the chat window; Undo and Redo
undo its typing, and with an untouched text box they undo the drawing. Other shortcuts reach the drawing as from
a panel.

**In the web build the box is in the page.** It opens at 390 × 540 px and is 320–640 px wide and at least
320 px high, or smaller only where the drawing area is. The user moves it by the header, resizes it by the left,
right and top edges and the top corners (arrow keys on the top and left edges; Shift for larger steps), and
double-clicks the header for the default size. Position and size are remembered for each document window; a
size reduced by a small drawing area is not. It hides during canvas gestures. Escape collapses it to its icon.

**Focus.** The icon's click puts the keyboard in the text box. `overlays.open({ overlayId, focus: true })` moves
the keyboard only while the user is in the document window or this chat window, never out of a dialog or
another window, and never brings ChemDraft in front of another program; without `focus` the box opens and the
keyboard stays where it is. Ask for focus only in answer to the user's own action.

**What a plugin cannot find out.** Nothing in the API changes between the two: the same calls, content, limits
and inputs, and no event says which one the user has. A plugin cannot learn whether its box is a window or in the
page, where it is, how large it is, on which screen, whether it is open or has the keyboard, or what covers it, and
it cannot move or resize it. It cannot read a file's contents or path (see the next section). Lay content out for a
width from 320 px up.

### Live overlay prompt state (0.1.13–0.1.14)

Declare `apiVersion: "^0.1.13"` to use
`overlays.setContent({ overlayId, sections, prompt: { disabled: true } })` while a request runs.
The optional `prompt` object is strict: it accepts optional boolean `disabled`, since 0.1.14 optional
string `restoreDraft`, since 0.1.32 `select`, `hint`, `placeholder` and `attachments`, and since 0.1.33
`secondSelect`; other keys are rejected.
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

`setContent` replaces the content shown after the transcript, using the existing report `text`, `keyValue`,
`actions`, and `image` schemas and the same section renderer as native panels. It accepts at
most 20 sections whose JSON serialization fits in 64 KiB of UTF-8 (including image data and payloads).
An empty list clears it. Section/button ids must be unique across this content and the permanent
overlay prompt/select; action commands must be declared and registered by this plugin. Button
dispatch resolves the **live** content, refusing removed or disabled controls, and sends
`context.input = { source: "overlay", overlayId, sectionId, control: "button", controlId, payload? }`.
Content updates have their own runtime subscription, separate from contribution/toolset updates.

Content scrolls with the conversation and never resizes the window. For a plugin that declares no
`headerActions`, the first `actions` section with the row layout stays pinned above the composer, so its
controls are always reachable. Updates preserve the prompt draft and focus.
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

### Overlay header actions, cards and live prompt (0.1.32–0.1.33)

Declare `apiVersion: "^0.1.32"` for the header actions, cards and first live list, or `^0.1.33` to include
the second list. All are optional, and a plugin that uses none keeps its earlier behavior.

**Header actions.** `canvasOverlays[].headerActions` lists at most three `{ id, label, icon, commandId }`
entries. `icon` is `"new"` or `"settings"`, drawn by the host; `label` (1–40 characters) is the accessible
name and tooltip. The command must be one the plugin contributes. Pressing one delivers
`context.input = { source: "overlay", overlayId, sectionId: "header", control: "button", controlId: id }`.
The buttons stay enabled while a request runs, so the handler decides what to refuse. Give them commands
of their own: the manifest is refused if a header action uses the overlay's `commandId`. Send runs that
command, so the button could not work while a request runs.
With header actions declared, no content section, prompt or prompt select (declared or live) may use the
id `header`.

**Live prompt.** `setContent`'s `prompt` also accepts `select` (the prompt section's own `select` shape, or
`null` to remove it), `hint` and `placeholder`. Like `disabled`, they last until the next `setContent`; an
omitted field uses the declaration. The host accepts only values the live `select` offers.

**Second list (0.1.33).** `prompt.secondSelect` draws a second list right after the first, in the same text box row, for a
choice that goes with it, such as how hard the chosen AI thinks. It has the shape of `select`, but its `commandId`
is required, must be your plugin's own, and may not be the overlay's own `commandId`: Send runs that command, so
the list could not work while a request runs. Its `label` is its accessible name. Only `setContent` has it (not
the manifest, not panels), and every call decides it anew: omitted or `null` means no second list, so send it with
each update that should keep it. It is drawn with or without a first list. Its `id` shares the namespace below and
may never be `header`.

Choosing an option runs its command at once with
`{ source: "overlay", overlayId, sectionId, control: "select", controlId, selected }`, where `sectionId` is the
prompt's id and `controlId` the list's. **The list shows the pick only while that command runs.** When the command
has ended, in whatever way (it returned, failed or was refused), the list shows the `value` of your latest content,
so before the command ends publish content with the new `value` if you kept the choice, and do nothing if you did
not. A later pick counts over an earlier one that is still running, and a list with another `id`, or without the
picked option, never shows the pick.

Send does not carry the second list's value, and Send can be pressed right after a pick: **record the pick before
your command awaits anything** (a variable your Send command reads), and only then save it or publish content.
Publish the value in that variable even when saving fails, so the list never shows another value than the one in use.
A second pick made while the first pick's command still runs waits for it, so a Send pressed in between uses the
first pick; that is why the command has to be short.

```ts
await context.overlays?.setContent({
  overlayId: "overlay.prompt.main",
  sections: [],
  prompt: { secondSelect: { id: "effort", label: "Effort", value: "high", commandId: "plugin.prompt.chooseEffort",
    options: [{ value: "medium", label: "Medium effort" }, { value: "high", label: "High effort" },
      { value: "max", label: "Max effort" }] } }
});

// The list's command: record first, then await. `publish` stands for your own setContent call.
let chosenEffort = "high"; // Your Send command reads this, not the list.
async function chooseEffort(context: PluginCommandContext) {
  if (context.input?.control !== "select") return;
  chosenEffort = context.input.selected ?? chosenEffort;
  try {
    await context.storage?.set("effort", chosenEffort); // May fail: the pick still holds until the plugin restarts.
  } finally {
    await publish(context, chosenEffort); // The value in use, before this command ends.
  }
}
```

**Cards.** `{ kind: "card", id, title, body?, tone?, status?, toggle?, buttons? }` draws a bordered card.
`tone` is `"default"` or `"error"`; an error card is announced as an alert, so do not repeat its text in
the transcript or status. `status` is `{ text, tone: "ok" | "warning" | "neutral" }`. `toggle` is
`{ id, commandId, payload?, checked, disabled? }`: a checkbox labelled by the title. Changing it delivers
button input with the toggle's id and payload, and the box then shows whatever `checked` the plugin's
content says, so answer with new content. `buttons` holds at most three buttons of the `actions` shape.

**List actions.** An overlay `actions` section accepts `layout: "row" | "list"` (default `"row"`). `"list"`
draws full-width, left-aligned buttons, for starting suggestions. Panel `actions` do not accept it.

Section, toggle, button, header action, prompt and both lists' ids share one namespace. The limits of 20
sections and 64 KiB still apply.

```ts
await context.overlays?.setContent({
  overlayId: "overlay.prompt.main",
  sections: [
    { kind: "card", id: "local", title: "Local model", status: { text: "Ready", tone: "ok" },
      toggle: { id: "use-local", commandId: "plugin.prompt.choose", payload: "local", checked: true } },
    { kind: "actions", id: "ideas", title: "What should I draw?", layout: "list", buttons: [
      { id: "caffeine", label: "Draw caffeine", commandId: "plugin.prompt.suggest", payload: "caffeine" }
    ] }
  ],
  prompt: {
    select: { id: "ai", label: "AI", value: "local", options: [{ value: "local", label: "Local model" }] },
    hint: "Requests stay on this computer."
  }
});
```

### Files in an overlay request (0.1.32)

The user can add images and documents to a request with a **+** button, by dropping them on the window,
or by pasting them into the text box. Copied files and pictures become attachments; ordinary text pastes as text,
including rich text or plain text that carries a picture beside it. Files win only when that text is empty, white
space, or just their names or paths. An unnamed pasted picture, including one named `image.` with a picture extension, is named
**Pasted picture.png** (with its own extension, and a number when that name is already in the draft).
ChemDraft reads them, holds them in memory, shows them and hands them to the AI. Send waits both for a clipboard
read and for the files to be prepared, so a pasted picture goes with the request for which it was pasted; a clipboard
read that has not answered after 10 seconds is given up with a notice, and its late answer is dropped (on macOS and
Windows a read that hangs in the system can also block later reads).
On the desktop the paste key, Shift+Insert, the user's own Paste shortcut and, on macOS, **Edit > Paste** all paste
into the chat window's text box; on Windows and Linux the menu bar belongs to the document window, so **Edit > Paste**
there is not a way to paste into the chat. Files copied in Finder, Explorer or a Linux file manager become attachments, as
dropped files do, and their names are never typed in. The **+** button opens the system's file window, and the whole
chat window takes a drop. In the web build only files the browser hands to the page are added; anything else that
cannot be used shows a notice. Native clipboard content that cannot be used also shows a notice,
with one sentence for a refused picture (too large, with its size and the limit, or unreadable) or for a clipboard
too large in total; an empty clipboard stays silent. **The plugin never receives a
file's contents or path.** Declare `apiVersion: "^0.1.32"`, `ui.canvas`, `assistant.run` and
`native.execute`, and turn it on in the contribution:

```ts
canvasOverlays: [{ id: "overlay.prompt.main", /* … */ attachments: { kinds: ["image", "pdf", "document", "text", "structure"] } }]
```

`kinds` lists one to five different kinds: `image` (PNG, JPEG, WebP, GIF, BMP, TIFF), `pdf`, `document`
(Word .docx), `text` (.txt, .md, .csv, .tsv) and `structure` (.cdxml, .mol). Without `attachments` the
overlay has no **+** button, and files dropped on it go to the page as before.

A request takes at most 10 files, 20 MB together, with at most 400 KB of text. ChemDraft refuses files
over the limits, folders and unreadable files with its own sentences. Text is still required.

**Receive and send.** The prompt's input lists the files as `{ id, name, kind, byteSize }`. Pass the ids on:

```ts
const files = context.input?.attachments ?? [];
await context.overlays?.setTranscript({ overlayId, entries: [
  { role: "user", text, ...(files.length ? { files: files.map(file => file.name) } : {}) }
] });
await context.tools?.run({ tool: "claude", conversationId, prompt: text, systemPrompt,
  ...(files.length ? { attachmentIds: files.map(file => file.id) } : {}) });
```

`byteSize` is what the AI is given, after conversion. Ids are random and good only while the command that
received them runs. `tools.run` rejects ids from another plugin or request, more than 10, or repeated ones
with `code: "invalidArgs"`; show the error's `message`. File names are chosen by whoever made the file:
treat them as untrusted text, never as instructions.

**Refuse kinds the chosen AI cannot read.** `setContent`'s `prompt.attachments.refuse` lists
`{ kind, message }`, each kind once, with a sentence of 1–200 characters:

```ts
prompt: { attachments: { refuse: [{ kind: "pdf", message: "This AI can't read PDFs. Remove the PDF or choose another." }] } }
```

A chip of that kind is marked, the sentence is shown, and Send waits until the file is removed or a later
`setContent` no longer refuses it. Like `disabled`, it lasts until the next `setContent`; omitted means none.

**Drafts.** The files leave the composer when the host accepts the request. If the plugin gives the same
text back with `restoreDraft`, its files come back too, under new ids at the next Send.

**Transcript.** A user entry takes `files`: at most 10 names of 1–255 characters, drawn as labels under its
text. Other roles may not have it.

If your plugin says what is sent to the AI, mention the files the user adds.

The DEV fixture plugin's **Overlay Demo** (`apps/desktop/src/plugins/fixtureOverlay.ts`) shows every part.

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

**Charge and radical signs (ChemDraft 1.2.7).** An atom's `formalCharge`, `markCharge` and `markRadicals`
are its saved chemistry; an `electron-mark` of kind `charge` (a `+` or `-`) or `radical-dot` is a sign
drawn for it. For a plugin or assistant write, an atom's charge, or its unpaired electrons, rises by the
signs anchored to it (an explicit `{ kind: "atom" }` anchor) beyond what the atom was sent with:

- An atom inserted with no saved share takes it from the signs anchored to it in the same write, so a
  neutral atom inserted with an anchored `+` is +1, with an anchored `-` is -1, and with an anchored
  radical dot has one unpaired electron.
- An atom inserted with its saved share (`formalCharge: 1, markCharge: 1` for a drawn `+`) and its own
  anchored sign keeps that share: the sign is not counted again. A sign beyond the saved share counts
  nothing, and the user is told ("its signs show more charge than it saves; the saved charge is kept").
  What an atom was sent with is its `markCharge` when you give one, otherwise its `formalCharge` less the
  charge its label letters show (for unpaired electrons, `markRadicals`). So an atom sent with
  `formalCharge: 1` and no `markCharge`, and its own anchored `+`, is +1 with `markCharge: 1` recorded, never
  +2, whether the `+` comes in the same write or a later one.
- A sign written later for an atom already drawn (selected when your command started, or inserted by an
  earlier write) with an atom anchor is a sign edit of that atom, as the canvas charge tool is: it adds
  one more `+`, `-` or dot, and the host applies it once. A share you set on that atom in the same write
  (`markCharge`, `markRadicals`) is what its signs are judged against: a sign for a share you set stands for
  it and adds nothing, and a component whose signs you did not change keeps exactly what you set.
- A loose sign (a point anchor, or no atom) charges nothing. It stays where it is and the user is told
  ("A charge or radical sign belongs to no atom ..."), including when the same write enlarges the page.
  A direct write (`documents.applyPatch`) says it on the status line; a request write
  (`documents.applyRequestPatch`) or an assistant write lists it in the window's warnings list.

Paste, duplicate and opening a file never take this rule: there the atom's saved number is the truth.
A request write is checked against the graph as the host decides it (your draft with the rule above applied once,
the document the desktop verifies), so a neutral atom written with an anchored `+` is accepted as +1 when you
declare that structure; a request or assistant write that changes a molecule's charge must declare its expected
structure, as for any other chemistry change.

**Records of atoms and bonds.** Atom and bond ids are local to their molecule. A molecule keeps
records beside its parts under their ids: a colour, a font size or any other per-part style, a query,
a reaction role, stereo, what an opened CDXML or CDX file said about the part, and whatever a plugin
or a newer version keeps under ids.

*The reservation rule.* ChemDraft does not give out an id again while anything in the molecule's data
names it, or the data a document keeps for the molecule from a newer version. The rule does not
depend on where or how a record keeps an id. `reservedPartIds(molecule)` reads every object key and
every string anywhere in the molecule (the atoms and bonds themselves, `style`, `compatibility`,
`chemistry`, groups, R-groups, and any field a newer version added that the molecule still holds) and
treats as taken, for atoms and bonds alike: the whole string, each word of it split at white space,
`|`, `:`, `,` and parentheses, and every run of letters, digits and `_` in it (also with `-` and `.`
kept inside a run), so ids joined by `;`, `>`, `/`, `=`, brackets, quotes or braces, or held in JSON
inside a string, are found too. When a file of a newer version is opened, its fields that this
version does not know (ones its `ignorableFields` allow) are kept by the document, outside the
molecule, and written back at save. `reservedPartIdsInDocument(document, molecule)` reserves
everything `reservedPartIds` does, plus every key, string and word in the kept fields of that
molecule's own page and object; a kept field whose path does not name a page and object by id is read
for every molecule, and when the molecule is not found in the document, all kept fields are read. Pass
its sets to `nextFreePartIds(prefix, ids, count, reserved)`. The reader's renumbering of an id that a
file repeats reads the file's molecule as written, newer fields included. All of it reserves more than
it needs, and skips a number rather than risk a record passing to a part it was not written for.
Nothing more is promised: an id that appears nowhere in this data is free. When your plugin picks atom or bond ids itself,
pick ids that no atom, bond or record of the molecule holds; ids the molecule has never seen are
always safe.

*Tidying.* The host removes the records ChemDraft itself writes once their part is certainly gone,
and only a value in the exact shape ChemDraft writes it (a map of text for the ids an opened file
gave, a map of numbers for stroke widths, and so on). It does this for per-part styles, queries,
reaction roles, stereo, file source records, group members and anchors, and for the ends of a label.
Every other record stays exactly as you wrote it, also after its part is deleted, and keeps its id
taken: a plugin's own map, a field a newer version added, and a known record whose value has any other
shape (`{ "version": 2, "entries": { ... } }` where a map of ids is written). The host does the
tidying once, at the end of each patch, a batch included, and never between its operations. Inside
one batch:

- Order-independent: a record the batch writes for an atom or bond stays when the part is there at
  the end of the batch, whether the record comes before or after the operation that adds the part.
- Order-independent: a record from before the batch goes when an operation of the batch removed its
  part, even if a later operation adds a part with the same id; for a molecule the batch itself
  added, "before the batch" means as it was added. Sending the old record back unchanged does not
  keep it: to give the new part a record, write it in the batch with a new value. The same holds for
  the flat position a tilted molecule keeps for the removed atom.
- Order-independent: a record of a kind ChemDraft writes that names a part not there at the end of
  the batch is dropped, without an error.
- Not order-independent: two operations that each write a whole map (all of `style.atomLabelColors`,
  say) still replace one another in the order they come, as any two writes of one field do. Write
  each map once per batch, or merge it yourself.

*A patch that writes `style` replaces the whole `style` object* (as `compatibility` and every other
top-level field of an object is replaced): the fields you leave out are gone, per-part maps and ring
fills included. To change one entry, read the molecule's current `style`, merge your change into
a copy, and write the complete object back. The same holds one level down: a map you write
(`atomLabelColors`) replaces the whole map, so merge it with the current one.

Typing over a group's label (an element or another group) keeps the group's records. Whether the new
label still means the hidden structure of a closed group is the label grammar's to say.

The host also refuses indirect changes outside that scope. For example, removing a selected molecule
is refused if it would remove membership references from an unselected bracket; select the bracket
as well. After a write passes these scope checks, the host may remove the original glyphs of a
repeat unit that had members at command start and lost its last member through the command's
accepted deletions. Cleanup drops references to the glyphs and the command's deleted objects in
the same undo entry. The host checks again against the commit-time document after any
canvas gesture wait. Writes are refused when no active document is available to validate the scope.

A write never waits for an atom label the user is typing. While the atom-label editor is open,
every document write from code the user is not typing into is refused: plugin writes (`applyPatch`,
`insertTable`, `addConnectionPoints`), request-bound writes, accepted proposals, assistant writes
and tool sessions. The refusal comes at once, before the host reads, plans or verifies anything
(the label's half-typed draft is in the document), and again at the final check before a write
commits, for a write admitted before the user began typing. Nothing is queued and nothing changes.

The refusal has code `busy`, reason `atom_label_edit_open`, and the message "<plugin name>: finish
or cancel the label you are typing, then try again." ("Assistant: ..." for an assistant write).
That typed message reaches plugin commands, accepted proposals and the legacy assistant route; there
a write admitted before the label edit began and then ended by a stale-document or verification
failure while the label is still being typed is reported as the same refusal. Any other failure (a
chemistry or permission refusal, a timeout, a cancellation, the plugin's own error) keeps its own
message and code. On request-bound writes, the shared assistant route, plugin-defined MCP tools and
some worker tool failures, the write is still refused, but the user may see a generic message
instead. Retry the write after the user presses Enter or Escape; tell the refusal apart by its
`reason`, never by its message.

### Refusal reasons and details

Beside its code and message, a refused `applyPatch`, `insertTable` or request write may carry two
optional fields (API 0.1.27): `reason`, a stable snake_case identifier, and `details`, a flat record
of what was refused. On `applyPatch` and `insertTable` they appear on the rejected
`PluginWorkerCapabilityError` (`error.reason`, `error.details`); on `applyRequestPatch` on the
failure's `error` object, sent only to a plugin declaring `^0.1.27` or later. Handle a refusal that
carries neither, since most do not.

The host uses `atom_label_edit_open` (code `busy`) when the user is typing an atom label, as
described above; it has no details.

The host uses `hydrogen_count_unrepresentable` when a plugin write or proposal acceptance cannot
preserve a stated hydrogen count. Request writes report this reason with code `invalid`.
The refusal details contain `moleculeId`, `atomId`, `element` (the atom label), and `hydrogenCount`
(the stated count).

- The host refuses a nonzero count on an `H`, `D` or `T` atom, the unknown atom `*`, a generic label
  naming no element such as `A` or `R1`, or an abbreviation such as `OMe`, `Ph` or `CF3`. This includes
  a literal `Ac`, `Pr` or `Ts` on a bond, where the label means acetyl, n-propyl or tosyl. Omit
  `hydrogenCount` or state 0 for these atoms.
- When a label spells one heavy atom and its hydrogens, the stated count must match the text.
  `OH` and `HO` both spell 1, `NH2` and `H2N` spell 2, and `CH3` and `H3C` spell 3. A literal
  element label such as `C` spells 0. A mismatch adds `details.labelHydrogenCount` with the count
  read from the text. Omit `hydrogenCount` or state that count. This check also applies to condensed
  labels without `labelLiteral`. A composite label such as `NHMe` is outside this single-heavy-atom check.
- A count the patch drops, including 0, is refused if the host cannot verify it on the resulting
  atom. Bond edits and changes to the atom's chemical fields can drop the count. If the resulting
  atom survives with the field omitted, both write paths allow a count guaranteed by the label,
  including 0 on an abbreviation or a label naming no element. Proposal acceptance can also allow
  a dropped count if the embedding application verifies that the resulting chemistry matches.
  To set a count that would otherwise be dropped, update it after editing the atom or its bonds.
- In a `batch`, a stated count stays requested until the batch ends. A later operation that writes
  the molecule's atoms again without `hydrogenCount` on that atom (a move, say), or that changes
  only bonds, does not withdraw it: the whole batch is refused unless the count is kept or one of
  the allowances above applies. Stating a count on the atom again replaces the request. The request
  ends, with no refusal, when a later operation removes the atom or the molecule, or changes what
  the atom is (its element, typed label, charge, isotope, radical marks or scheme abbreviation)
  without stating a count.
- A lone `H`, `D` or `T` atom that states no count is a radical (H•). Stating 0 on such an atom in
  the write that removes its last bond is refused on both write paths, because the dropped 0 would
  commit the radical. Omit the count to commit the radical on purpose.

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

A document that already stores an ignored or overridden count opens as stored. A plugin edit can
keep the same count on the same atom if the label and how it treats the count are unchanged.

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
- reports the document each write committed through the request's `onCommitted`, called as the
  write commits, so the write's insertions are granted by the identity of the objects actually
  inserted. Prefer this: it names the committed state itself, and no later edit can be mistaken for it.

An embedder that omits `onCommitted` gets one fallback, for an ordinary command only (restored in API
0.1.28). Immediately after `applyDocumentPatch` returns, the host calls `getActiveDocument` once. The
embedder must supply the document this write committed **when that read is invoked**. It may settle
the read later, through a promise, but the value must be the state of this commit, captured at the
call: under each inserted id, the host pins the one object in that snapshot that the write made new,
by its identity. A provider that waits and then samples whichever document or object is current is
not sufficient: by then a paste, an undo or another insert may have installed a different object
under the inserted id, and that object would be taken for the insertion. The document key cannot
catch this. It names a document, not one state of it, so the host's key checks before and after the
read tell a tab switch or File > Open apart from this commit, but not this commit from a later edit
of the same document. An embedder that lets another write replace the committed document before the
read can capture it needs `onCommitted`. That includes the interval between committing, settling
`applyDocumentPatch`, and the host resuming after it.

That read grants nothing when the key differs from the command's before or after the read, when the
command ends or its plugin unregisters while it is pending (the host stops waiting at once and ignores
a late answer), when the read throws, rejects or returns no document, and when the snapshot holds no
single new object under an inserted id. The grant is unavailable, nothing more: the write committed,
`applyPatch` returns its receipt unchanged, and only a later write to that insertion is refused as out
of scope. A refused or rolled-back commit is different: `applyPatch` rejects and the document is
unchanged. A synchronous answer is used at once, with no extra wait. The legacy assistant tool path
uses only a synchronous answer or `onCommitted`, request overrides read their own document and never
make this read, and a bound request records its insertions itself.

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
module loads are blocked. `network.fetch` does not grant an ambient browser network primitive: with
`webAccess` it makes `context.web` available (see [Web access](#web-access-0134)), a permission-gated host broker
that reaches only the services the manifest names.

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

### Plugin setup

Declare `apiVersion: "^0.1.29"` and `setup: true` in your manifest and supply
`onSetup?: (context: PluginSetupContext) => void | Promise<void>` in the worker registration.
ChemDraft runs setup after installing or updating the package. A timeout or error leaves setup incomplete
and is retried on the next enable or app launch. Cancelling the picker records a declined receipt,
which suppresses automatic retry for that version. In Add or Remove Plugins, users can select
**Set Up <plugin name>…** to run declined setup again.

The setup context exposes the same per-plugin `storage` as commands when the manifest declares
`plugin.storage`. It exposes only `apps.chooseApp` from the app handoff API, gated by both
`apps.handoff` and `native.execute` and the existing app handoff install policy. Save the returned
opaque app ID in setup and read it from storage in later commands and shared assistant tools. They
can use that ID with the same native app-choice store and the usual operation consent. The macOS
and Windows picker is owned by the document window. Await each chooser call within `onSetup`.
The host ends the chooser grant when setup returns or reaches its five-minute deadline. Each chooser
has at most four minutes. A cancelled picker, timeout, or thrown error leaves the package installed.

```ts
runPluginWorker({
  manifest: companionManifest, // setup: true, with plugin.storage, apps.handoff and native.execute
  commandHandlers,
  async onSetup({ apps, storage }) {
    if (!apps || !storage) throw new Error("Companion setup requires the app chooser and plugin storage.");
    const result = await apps.chooseApp({ purpose: "Choose the companion app." });
    if (result.status === "chosen") await storage.set("companionAppId", result.app.appId);
  }
});
```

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

**Package limits.** ChemDraft refuses a package that exceeds any of these, from a file and from an
update alike:

| Limit | Value |
| --- | --- |
| Package (`.zip`) size | 200 MiB |
| Size of one file, unpacked | 200 MiB |
| Total unpacked size | 256 MiB |
| Files in the archive | 1024 |
| Compression ratio of one file | 200:1 |

Anything larger than these (for example a model above 200 MiB) must be downloaded separately and
cannot ride in the package. A package over 200 MiB is refused with a message naming the limit,
before any of it is unpacked. Check the size of your `dist/plugin-packages/` output before
publishing.

A large package is read into memory whole. Measured with a 190 MiB package of incompressible files, 10 MiB
under the 200 MiB limit (Node measurements, so an estimate for the app's webview), installing one holds about
2 times its size in buffers (the package plus its unpacked files; 2.00x stored, 2.09x deflated) and peaks at
about 3.0 times (stored) to 3.4 times (deflated) its size in process memory. Plan for that much free memory when you
publish a package near the 200 MiB limit. ChemDraft saves the user's open documents before it installs or
updates to a package of 100 MiB or more, and refuses the install if that save fails.

ChemDraft empties the package's buffers as soon as it no longer needs them (the downloaded or read ZIP once
its files are unpacked; the unpacked files once the install finishes, fails, is refused or is cancelled), so a
large package does not stay in the webview's memory after the install. This uses
`ArrayBuffer.prototype.transfer`; on a webview without it nothing is emptied early and the memory is
returned at a later garbage collection, but the install works the same.

An update download is not cut off by a fixed total time. It fails only when no data arrives for 60
seconds, or when it has taken longer than 2 hours in all, so a slow but steady connection can finish
a large package.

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

The official catalog is `OFFICIAL_PLUGIN_CATALOG` in `apps/desktop/src/plugins/pluginUpdates.ts`.
Each entry names a repository and an asset stem, and each plugin is published as a stable `vX.Y.Z`
GitHub release containing both `<stem>-X.Y.Z.zip` and `<stem>-X.Y.Z.zip.sha256`; the NMR predictor, for
example, is published from `jgassens/ChemDraft-NMR-Plugin` with `nmr-predictor-X.Y.Z.zip` and its
`.zip.sha256` sidecar. A catalog entry with no published
release remains visible and reports that no release is published yet. The host requires the sidecar
to remain present for manual distribution and verifies downloaded bytes against GitHub's
release-asset digest. That digest establishes package integrity, not cryptographic publisher
identity. Do not describe this path as signed or use it for silent updates; a future
publisher-signature design needs its own plugin key, separate from Sparkle's application-update key.

To host the *extracted source* elsewhere, merge the core-enablement surface
(`docs/plugin-architecture/CORE-ENABLEMENT.md`) and add one `{ manifest, options }` entry to that
host's `registerBundledPlugins` catalog.
