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
  host name is at most 253 characters. Unique among services.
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
At most four requests run per plugin (`busy`) and two wait for the user's answer.

`saveSignIn: { field }` holds the reply back until it is complete (at most 65,536 bytes). For a 2xx reply that is a JSON
object whose top-level `field` is a usable secret, the value is saved as the service's sign-in, the field is removed, and
the plugin gets the rest re-encoded as JSON with `signInSaved`. A missing or unusable field is `badReply` and nothing is
saved. Any other status passes through with the field removed. If the password store refuses, the sign-in is kept in
memory until quit (`untilQuit`). `useSignIn` sends it as `Authorization: Bearer`; a reply that contains the sign-in's text,
checked on the raw bytes across chunk boundaries, is `badReply` and none of the chunk that completes it is delivered.
`signOut` with `usedBy` deletes the sign-in only if it is still the one that request sent.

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
the account is the plugin id, a space and the service's origin, so a plugin update that changes the origin does not get the
old sign-in, and a sign-in goes only to the origin it came from. It is never in a file, log, error text, environment
variable, command line, the web view or any message to the plugin.

The user is asked on the first `request` or `openPage` for a service (pages count as the first service's), never by
`status`, `poll`, `cancel` or `signOut`: one yes or no per plugin, install and origin, with calls that arrive together
sharing one question. Plugin Manager lists each allowance with its label and host, and taking it back stops the plugin's
running requests to that origin (`notAllowed`) and deletes the saved sign-in. Uninstalling removes allowances and sign-ins.
