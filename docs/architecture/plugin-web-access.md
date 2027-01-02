# Plugin web access (API 0.1.34)

A plugin may send requests to web services its manifest names, after the user allowed them, and open pages in the
user's browser. A saved sign-in per service lives in the computer's password store; the plugin never sees it. A plugin
may also read a file the user added to its own prompt. Host applications other than ChemDraft may implement the same
API, so the contract assumes nothing about ChemDraft beyond what the plugin API already assumes. Authors read
[Web access](../plugin-architecture/AUTHORING.md#web-access-0134); this note says how it is built.

## Manifest

The permission `network.fetch` needs `webAccess`, and `webAccess` needs `network.fetch`. For a plugin whose `apiVersion`
does not need 0.1.34 or later, `webAccess` is refused and `network.fetch` stays as it was. It remains a dangerous
permission in the installer's list.

```
webAccess: {
  services: [{ id: "main", label: "Example service", origin: "https://api.example.org" }],   // 1 to 4
  pages: ["pay.example.org"]                                                                // 0 to 8, default []
}
```

- `id`: `/^[a-z0-9][a-z0-9-]{0,31}$/`, unique. `label`: plain text of 1 to 60 characters, no control characters.
- `origin`: `https://` and a lowercase ASCII host name only. No port, path, query, fragment, user name, trailing slash, IP
  address, single-label name, trailing dot, or name ending in `.localhost`, `.local`, `.internal` or `.home.arpa`. The
  last label of the host name begins with a letter, so no form of an IP address passes. The host name is at most 253
  characters. Unique among services.
- `pages`: exact host names under the same host rules, without a scheme or a wildcard.

TypeScript (zod, in `packages/plugin-api/src/webAccess.ts`) and Rust apply the same rules. One table of good and bad
origins, pages and paths, `packages/fixtures/plugin-web/addresses.json`, is read by both test suites.

## The API

`context.web` is present only with `network.fetch`, only for a plugin needing 0.1.34 or later, and only on a host that
offers it (the desktop app, not the web build). `context.overlays.readAttachment` additionally needs `ui.canvas`,
`assistant.run` and `native.execute`, which the overlay's attachments need already.

| Call | Answer |
| --- | --- |
| `status({ serviceId })` | `{ allowed, signedIn }`; never asks, never uses the network |
| `request(request)` | `{ requestId }`; asks the user the first time |
| `poll({ requestId, cursor, waitMs? })` | `{ text, nextCursor, status }`; `waitMs` is 0 to 1,000 |
| `cancel({ requestId })` | nothing |
| `signOut({ serviceId, usedBy? })` | `{ deleted }` |
| `openPage({ url })` | nothing |
| `overlays.readAttachment({ attachmentId })` | `{ kind: "image", name, mediaType, base64 }`, `{ kind: "pdf", name, base64 }` or `{ kind: "text", name, text }` |

The request, the poll and their codes are defined by the schemas in `webAccess.ts`; every schema is strict. The status of a
request is `running`, `finished` (any HTTP status is an answer; redirects are never followed), `stopped` or `failed`
(`unreachable`, `timedOut`, `insecure`, `replyTooLarge`, `badReply`). A refused call carries one of `notAllowed`,
`signedOut`, `busy`, `invalidArgs`, `unknownRequest`, `cancelled`, `notReady`, `passwordStore`.

Reply text is UTF-8, and a chunk that ends inside a character waits for the rest. `cursor` is a byte offset at a character
boundary, as given by `nextCursor`. One counter per request counts every received body byte against `maxReplyBytes` before
anything is parsed or kept. The text stays readable until the plugin has polled past its end, or 60 seconds after the end,
or the owner is released; then the id is unknown and every per-request record is removed. Nothing is retried by the host.
At most four requests run per plugin (`busy`) and two wait for the user's answer. A plugin has at most sixteen records in
all, running and ended; when a new request would make seventeen, the oldest ended record whose end was already delivered
to the plugin makes room, and only when there is none is the answer `busy`. A plugin that reads each reply to its end
never meets that limit.

`saveSignIn: { field }` holds the reply back until it is complete (at most 65,536 bytes). For a 2xx reply that is a JSON
object whose top-level `field` is a usable secret, the value is saved as the service's sign-in, the field is removed, and
the plugin gets the rest re-encoded as JSON with `signInSaved`. A missing or unusable field is `badReply` and nothing is
saved. Any other status passes through with the field removed. If the password store refuses, the sign-in is kept in
memory until quit (`untilQuit`). `useSignIn` sends it as `Authorization: Bearer`; a reply of any status that contains the sign-in's text, as it is, as
JSON writes it (`\"` and `\\`), or that form with every `/` written `\/`, checked on the raw bytes across chunk boundaries, is `badReply`. A reply still arrives piece
by piece: only the end of the bytes so far that could be the beginning of the sign-in, in any of these forms, is kept back until
the next chunk or the end of the reply shows it is something else, so no part of the sign-in is ever delivered.
`signOut` with `usedBy` deletes the sign-in only if it is still the one that request sent. If the password store cannot
be reached when a sign-in is removed (`signOut`, or taking an allowance back), a copy from an earlier run may still be there
and the answer is `passwordStore`, with the sign-in forgotten in memory all the same; a sign-in that was kept in memory only
since it was saved in this run (`untilQuit`) is gone, and the answer is the normal one.

## Facade rules

`PluginHost` builds the facade in `packages/plugin-host/src/index.ts` over a `PluginHostWeb` and a
`PluginHostAttachmentReader` the embedder supplies in the host's options (absent on the web build).

- Every call re-checks that the registration that created the facade still owns the plugin id, that `network.fetch` is
  still granted and that the plugin still declares an API with web access. A plugin id registered again never inherits a
  facade or a request: each registration gets a fresh owner, and a command keeps the owner it started under.
- Every request is parsed with its strict schema first (`invalidArgs`; no part of the input is echoed), and every answer is
  parsed again. An answer that does not fit is `notReady`, or, for a poll, a `failed` status with `badReply` after the
  request is cancelled. The embedder's own text never reaches the plugin: only the documented codes pass, each with the
  host's own sentence.
- An assistant tool (`invokeAssistantTool`, `invokeSharedAssistantTool`) and a request-bound tool use the registration's
  web owner as it was when the tool started. When the signal given to an assistant tool aborts, or, for a request-bound
  tool, when its own signal or its request's stop signal aborts, the web requests whose id its handler already has are
  cancelled, as an ordinary command's are; a tool that ends normally leaves them running.
- A call from a command that has ended or been stopped rejects with `cancelled` and never reaches the embedder. A call
  still open when its command ends, or when the user presses Stop, is aborted through its `AbortSignal`, and a result that
  arrives late is dropped (a request started late is cancelled).
- As with `tools.run`, a request goes on after the command that started it returns. The command's end matters only until
  the id is out. Stop on the command, or the command's own cancel signal, cancels a request it had started. Any later
  command of the plugin, a Stop command for instance, may poll or cancel it. A request ends when it is cancelled, when
  the plugin is unregistered (`cancelAllForPlugin`), when its window goes, or at quit. In a worker, the worker runtime
  rejects every call still pending when its command settles, and every later call through that context, with `cancelled`,
  and tells the host (`webHandleReceived`) when a request's id reached the plugin, so the host can stop a request whose id
  never did.
- `overlays.readAttachment` takes only an id from the running command's own `input.attachments`, has the sizes and
  refusals of `tools.run`, and passes a refusal of the reader on with its sentence and `code: "invalidArgs"`.

## The embedder

The desktop app serves `PluginHostWeb` from native code (`apps/desktop/src-tauri/src/plugin_web/`). The native side reads the
services and pages from the installed manifest itself and never takes an origin, host or label from the web view. A
sign-in is stored under the service name `org.chemdraft.desktop.plugin-web` (with `.dev` added for a non-stable build) and
the account is the plugin id, a space, the service's origin, a space and the install identity, exactly as the installed
manifest's `install_id` and an allowance row hold it. A sign-in therefore belongs to one install, as an allowance does: a plugin
replaced by another install with the same id and origin does not get the old sign-in, an update through the app keeps the
install identity (and so the sign-in; the exception is an update that drops `network.fetch`, `apps.handoff` or `assistant.run`, which gives the plugin a new install identity in `installPluginPackage.ts`, so its allowances and sign-in do not carry over, the old sign-in and permissions are deleted then, and the user allows and signs in again), one that changes the origin does not get the old one, and a sign-in goes only to the
origin it came from. Every install has its own identity, so ids that differ only in case (Windows compares credential names
without case) still give accounts that differ. The longest plugin id, origin and identity come to 429 bytes, within the 513
characters Windows allows for a credential's user name. `status`, `request` and `signOut` build the account from the origin
and identity of one reading of the manifest, and `request` refuses when either changed before it is entered. Taking
permission back, or uninstalling (which removes the catalog record first), deletes the sign-ins named by the installed
manifest with its current identity and by the plugin's allowance rows with the identity in each row. The account also
remembers whether a copy may remain in the password store: set when a sign-in is saved there or read from there, and also when a deletion could not reach the store and the sign-in was not known to be in memory only; kept when a
deletion fails or cannot reach the store, and reset only when a deletion reached the store. Signing out or taking permission
back reports a store that could not be reached as not removed unless the sign-in was held in memory only and no copy may
remain. Without a reachable password store, signing out or taking permission back before any sign-in makes later sign-outs of a sign-in kept in memory report that it could not be removed until ChemDraft quits, because an entry from an earlier run cannot be ruled out. A successful save raises the account's generation, as signing out does, so an answer that belongs to a
sign-in started before it is `cancelled` and does not replace it. It is never in a file, log, error text, environment
variable, command line, the web view or any message to the plugin.

The user is asked on the first `request` or `openPage` for a service (pages count as the first service's), never by
`status`, `poll`, `cancel` or `signOut`: one yes or no per plugin, install and origin, with calls that arrive together
sharing one question. Plugin Manager lists each allowance with its label and host, and taking it back stops the plugin's
running requests to that origin (`notAllowed`) and deletes the saved sign-in. Uninstalling removes allowances and sign-ins.

## The desktop side in TypeScript

`apps/desktop/src/pluginWeb/` joins the facade to native code. `TauriPluginWebEngine` makes the typed `plugin_web_*`
calls and checks every answer against a schema; a refusal keeps its code and sentence, and anything unreadable becomes
one plain sentence with `notReady`. `PluginWebController` implements `PluginHostWeb`:

- It makes each request id itself (`crypto.randomUUID()`) and binds the request to the plugin and the registration's
  owner, which belongs to one window. An answer to a start that does not name that id is cancelled.
- It reads the plugin's services from `plugin_web_describe`, so the question shows only words native read from the
  installed manifest. The `installId` it gets back, ending in `#` and a count, goes to `plugin_web_allow` unchanged, with the
  `host` the question showed. A changed install, or a service whose host is no longer that one (an update can keep the
  install and change an origin), refuses the answer with the same error, and the controller asks again about the new
  address.
- It asks only during a plugin command, that is after the user did something in the plugin, in the permission dialog
  programs use (`presentExternalToolInstall.ts`, text in `webConsent.ts`). For the plugin's first service, when the manifest
  names `pages`, the first paragraph adds "It can also open pages of pay.example.org in your browser." (hosts joined with
  commas and "and"). The text stays within the dialog's 1,024 characters and never cuts a host: the plugin's name is
  shortened first, and only if the page hosts still do not fit, the last ones are counted ("and 3 other sites"). Calls that arrive together share one question;
  it is withdrawn when no call waits for it any more, or when the user takes the permission back meanwhile. At most two
  calls per plugin wait for it (`busy`); a call to a service that is already allowed does not wait and takes no place.
- A request whose command ended before the id reached the plugin is cancelled (`plugin_web_cancel`); after two failed
  cancels the owner is released. The owner is released (`plugin_web_owner_release`) when the plugin is unregistered
  and when the window's page goes. When the worker of the plugin's registered version ends by itself, the host gives the
  plugin a new owner and releases the old one: the commands that were running stop, and the plugin's next command makes
  web requests under the new owner without the plugin being loaded again. A worker that never became the registered one,
  such as one of an update that did not start and was rolled back, changes nothing for the installed version.
- `overlays.readAttachment` reads from the same registry as `tools.run` files (`overlayAttachmentRegistry.ts`), with
  the same checks and sentences.

A plugin bundled with the app has no installed manifest, so native refuses its calls with `notAllowed` and one sentence
saying it is not installed with web access.

Plugin Manager shows one row per allowance, with its label and host, and Revoke calls `plugin_web_disallow`; a plugin
that could not be loaded shows its allowances the same way. An allowance
is in effect while its origin is one of the installed manifest's and the install is the same, so its row carries the
service's id, label and host as the manifest names them now, also after an update that renamed the service. The install
review names the hosts beside `network.fetch`, and a package declaring `network.fetch` without `webAccess` is refused before
anything is staged; one installed earlier stays listed so it can be removed. Uninstalling clears the plugin's allowances and
sign-ins and reports a failure as for other permissions. An update keeps the install, and its allowances, only while it
keeps `network.fetch`; native keys an allowance by origin, so an update that changes an origin asks again.
