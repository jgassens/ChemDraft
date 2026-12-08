# Shared assistant tools

## 0.1.29

Tools contributed by an installed, enabled plugin are available in MCP sessions opened by other
plugins through `assistant.createToolSession`. Declare `assistant.tools.share` and register
`onAssistantToolCall` with the Worker runtime. Each plugin may contribute up to eight tools.

```json
{
  "apiVersion": "^0.1.29",
  "permissions": ["assistant.tools.share", "document.read", "selection.read"],
  "contributes": {
    "assistantTools": [
      {
        "name": "summarize_selection",
        "description": "Summarize the selected objects.",
        "inputSchema": { "type": "object", "additionalProperties": false },
        "timeoutSeconds": 30
      }
    ]
  }
}
```

Names match `/^[a-z][a-z0-9_]{0,47}$/`. Descriptions have at most 1,000 characters.
An input schema is a JSON object of at most 16 KiB when serialized as UTF-8 JSON. Validate the
received arguments in the handler. A deadline is an integer from 1 through 600 seconds and
defaults to 120 seconds. The deadline covers Worker startup, native handoff arming, and the
handler. Check the handler's abort signal during work and release resources when it aborts.

The session catalog uses the contributed name and prefixes its description with the owner's
display name in square brackets. Host and session-local tools take precedence for names and
for the catalog's 48 slots. ChemDraft logs a warning when it omits shared tools due to a name
collision or lack of space. Reopen a session to pick up new registrations. Disabling, uninstalling,
or replacing the owner revokes its existing entries and cancels its active calls.

The handler receives `(context, { sessionId, name, input }, signal)` in the owner's Worker. Its
capabilities use the owner's declared permissions. Document and selection reads follow the
drawing and selection captured at Send, including after the user switches tabs. Applying a patch
or inserting a table also requires `document.read`, `selection.read`, `document.write`, and
`chemistry.compute`. The host verifies patches against the original selection and the request's
committed insertions. Writes join the request's labelled undo entry.

An owner that declares `apps.handoff` and `native.execute` needs a host-authorized relay scoped to
the shared invocation. App handoff provenance checks still apply. The native Build/Send confirmation and the candidate-list confirmation
have an unchecked-by-default **Remember this decision** box. An unchecked answer asks again next time;
a checked approval or refusal is lasting, covers menu and assistant runs, and is revocable under
**App handoff consents** in the Plugin Manager. A remembered approval still shows a warnings-only Continue/Cancel
box when a request carries warnings. Ending the request, cancelling the call or reaching its deadline
cancels its Worker capabilities and disarms the relay.
