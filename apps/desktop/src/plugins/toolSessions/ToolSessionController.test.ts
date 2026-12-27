import { describe, expect, it, vi } from "vitest";
import { applyPatch, createEmptyDocument, type BracketObject, type ChemDraftDocument, type DocumentObject, type MechanismArrowObject, type MoleculeObject } from "@chemdraft/chem-core";
import { isTilted, moleculeBeforeTilt } from "@chemdraft/document-workflow-core";
import { insertNativeBracket, normalizeCommittedDocument } from "../../documentWorkflow";
import { toggleBracketRepeatUnit } from "../../bracketCommands";
import { createRequestHistory } from "../requestWrites/requestHistory";
import { desktopWriteInspectionContext, inspectMolecule } from "../requestWrites/structureIdentity";
import { drawing, moleculeOf, tiltedTo } from "../../testSupport/tiltDrawings";
import {
  PluginApiVersion, type PluginCommandContext, type PluginPermission, type PluginRequestResult, type PluginToolCallResult,
  type PluginToolDefinition, type PluginToolHandler
} from "@chemdraft/plugin-api";
import { LABEL_EDIT_WRITE_REFUSAL_REASON, PluginHost } from "@chemdraft/plugin-host";
import { compatibilityTools } from "../../assistant/compatibilityToolCatalog";
import { listAssistantTools } from "../../assistant/assistantTools";
import { testContext } from "../../assistant/tools/testContext";
import { planRequestPageFit } from "../../pageEnlargement";
import { picturePngBase64 } from "../../testSupport/imageFixture";
import { ToolSessionController } from "./ToolSessionController";
import type { McpBridgeRequest, McpBridgeResponse, NativeToolCatalog } from "./transport";
import { toolDeadline } from "./deadlines";

const definition = (name: string): PluginToolDefinition => ({
  name, description: "Plugin definition", inputSchema: { type: "object" }
});
const nativeNames = listAssistantTools().map(tool => tool.name);
const unwrap = <T,>(result: PluginRequestResult<T>): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

function fixture(confirmPageSpace?: (signal: AbortSignal) => Promise<"enlarge" | "keep">,
  { desktopHistory = false, tabId }: { desktopHistory?: boolean; tabId?: string } = {}) {
  const { context: services } = testContext();
  const channels = new Map<string, (message: McpBridgeRequest) => void>();
  const replies = new Map<string, (response: McpBridgeResponse) => void>();
  const open = vi.fn(async (_plugin: { id: string }, channel: (message: McpBridgeRequest) => void, _catalog: NativeToolCatalog) => {
    const sessionId: string = crypto.randomUUID();
    channels.set(sessionId, channel);
    return { sessionId, serverName: "chemdraft" as const };
  });
  const close = vi.fn(async (_session: string) => {});
  const controller = new ToolSessionController({ open, close, respond: async (_id, call, response) => {
    replies.get(call)?.(response); replies.delete(call);
  } }, compatibilityTools(() => services, !!confirmPageSpace));
  const openings = vi.spyOn(controller, "open");
  let active = "a";
  const docs = new Map(["a", "b"].map(key => [key, createEmptyDocument({ title: key })]));
  const verify = vi.fn(async (_before: ChemDraftDocument, draft: ChemDraftDocument) => draft);
  /** The desktop's atom-label editor: open, every write is refused at once (`PluginHost.admitDocumentWrite`). */
  const labelEdit = { open: false };
  const host = new PluginHost({
    toolSessions: controller,
    atomLabelEditBlocksWrite: () => labelEdit.open,
    requestPageSpace: confirmPageSpace && { plan: planRequestPageFit, confirm: confirmPageSpace },
    getActiveDocumentKey: () => active, getActiveDocument: () => docs.get(active),
    captureRequestDocument: () => {
      const key = active;
      return { key, read: () => docs.get(key), ...(tabId !== undefined && { tabId }) };
    },
    // `desktopHistory` is the desktop's own request history, with its real checks and wiring.
    openRequestHistory: (doc, label) => desktopHistory
      ? createRequestHistory(doc, { run: async commit => commit(), onEdit: () => () => {},
        commit: (after, _label, _amend, guard) => { guard(after); docs.set(doc.key, after); } }, label)
      : { run: async commit => commit(), verify, write: (after, _, guard) => { guard(after); docs.set(doc.key, after); } }
  });
  function mcp(id: string, method: string, params: unknown, requestId: string = crypto.randomUUID()): Promise<McpBridgeResponse> {
    return new Promise(resolve => {
      replies.set(requestId, resolve);
      channels.get(id)!({ sessionId: id, requestId, method, params });
    });
  }
  async function start(id: string, handler?: PluginToolHandler, permissions: PluginPermission[] =
    ["document.read", "selection.read", "document.write", "chemistry.compute", "native.execute"]) {
    const command = `plugin.${id}.send`;
    const finish = deferred<void>();
    let ctx!: PluginCommandContext;
    host.registerPlugin({ id, name: id, apiVersion: `^${PluginApiVersion}`, version: "1", entry: "worker.js",
      permissions,
      contributes: { commands: [{ id: command, title: "Send" }] } },
    { onToolCall: handler, commandHandlers: { [command]: context => { ctx = context; return finish.promise; } } });
    const invocation = host.invokeCommand(command);
    const { requestId } = unwrap(await ctx.requests!.begin({ label: "Test tools" }));
    const openSession = async (definitions: PluginToolDefinition[], hostTools?: string[]) => {
      const result = unwrap(await ctx.toolSessions!.open({ requestId, definitions, ...(hostTools && { hostTools }) }));
      const binding = openings.mock.calls.find(([candidate]) => candidate.requestId === requestId)![0];
      const owner = binding.owner;
      return { ...result, owner, binding, call: (name: string, input: unknown = {}) => controller.call(owner, result.sessionId, name, input) };
    };
    return { ctx, requestId, openSession, end: () => ctx.requests!.end({ requestId }),
      finish: async () => { finish.resolve(); await invocation; } };
  }
  return { controller, channels, close, open, start, host, docs, verify, mcp, labelEdit, services,
    switchTo: (id: string) => { active = id; } };
}

describe("a writing host tool while the user types an atom label", () => {
  it("is refused up front with the typed refusal, before it reads or plans; called again after the edit, it lands", async () => {
    const f = fixture();
    const request = await f.start("labeler");
    try {
      const session = await request.openSession([], ["insert_text"]);
      const before = f.docs.get("a");
      const invoke = vi.spyOn(session.binding, "invoke");
      f.labelEdit.open = true;
      const refused = await f.mcp(session.sessionId, "tools/call", { name: "insert_text", arguments: { text: "Note" } });
      expect(refused).toEqual({ error: { code: -32000,
        message: "labeler: finish or cancel the label you are typing, then try again.",
        data: { code: "busy", reason: LABEL_EDIT_WRITE_REFUSAL_REASON } } });
      // The tool never ran: nothing read the request document, planned or verified.
      expect(invoke).not.toHaveBeenCalled();
      expect(f.verify).not.toHaveBeenCalled();
      expect(f.docs.get("a")).toBe(before);

      f.labelEdit.open = false; // Enter or Escape
      const landed = await f.mcp(session.sessionId, "tools/call", { name: "insert_text", arguments: { text: "Note" } });
      expect("result" in landed && (landed.result as { isError?: boolean }).isError, JSON.stringify(landed)).not.toBe(true);
      expect(f.docs.get("a")!.pages[0]!.objects).toHaveLength(1);
    } finally { await request.finish(); }
  });
});

describe("the floating windows a host tool reads", () => {
  it.each([["tab-7", ["tab-7"]], [undefined, []]] as const)(
    "reads them for the request document's tab %s, and without one reads nothing", async (tabId, calls) => {
      const f = fixture(undefined, { tabId });
      const getCoveredRects = vi.fn(async () => []);
      f.services.getCoveredRects = getCoveredRects;
      const request = await f.start("windows");
      try {
        const session = await request.openSession([], ["insert_text"]);
        const landed = await f.mcp(session.sessionId, "tools/call", { name: "insert_text", arguments: { text: "Note" } });
        expect("result" in landed && (landed.result as { isError?: boolean }).isError, JSON.stringify(landed)).not.toBe(true);
        expect(getCoveredRects.mock.calls).toEqual(calls.map(tab => [tab]));
      } finally { await request.finish(); }
    });
});

describe("request tool sessions", () => {
  it("returns the legacy move_objects decline over MCP when the page question times out", async () => {
    vi.useFakeTimers();
    const late = deferred<"enlarge">();
    const confirm = vi.fn(() => late.promise);
    const f = fixture(confirm);
    const document = f.docs.get("a")!;
    const page = document.pages[0]!;
    const before = applyPatch(document, { op: "batch", patches: [
      { op: "addObject", pageId: page.id, object: { type: "plus", id: "mark", x: 40, y: 40,
        width: page.width + 40, height: 12, rotation: 0, style: {} } },
      { op: "setSelection", pageId: page.id, objectIds: ["mark"] }
    ] });
    f.docs.set("a", before);
    const request = await f.start("first");
    try {
      const session = await request.openSession([], ["move_objects"]);
      const pending = f.mcp(session.sessionId, "tools/call", { name: "move_objects",
        arguments: { objectIds: ["mark"], to: { arrange: "row" } } });
      await vi.advanceTimersByTimeAsync(0);
      expect(confirm).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(300_000);
      const reason = "declined: no answer to the enlarge-page question within 5 minutes";
      const result = { objectIds: [], summary: `Inserted nothing; ${reason}: This content.`,
        warnings: [], declined: ["This content"], reason };
      expect(await pending).toEqual({ result: { structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] } });
      late.resolve("enlarge");
      await vi.advanceTimersByTimeAsync(0);
      expect(f.docs.get("a")).toBe(before);
    } finally { await request.finish(); vi.useRealTimers(); }
  });

  it("carries an in-scope molecule's explicit mark through an exact move", async () => {
    const f = fixture();
    const { molecule } = testContext();
    const charged = { ...molecule, atoms: molecule.atoms.map(atom => ({ ...atom, markCharge: 1 })) };
    const mark = { id: "charge", type: "electron-mark" as const, markKind: "charge" as const, charge: 1,
      anchor: { kind: "atom" as const, objectId: molecule.id, atomId: molecule.atoms[0]!.id }, atomAssociation: "explicit" as const,
      x: 260, y: 220, width: 12, height: 12, rotation: 0, style: {} };
    const page = f.docs.get("a")!.pages[0]!;
    f.docs.set("a", applyPatch(f.docs.get("a")!, { op: "batch", patches: [
      { op: "addObject", pageId: page.id, object: charged }, { op: "addObject", pageId: page.id, object: mark },
      { op: "setSelection", pageId: page.id, objectIds: [molecule.id] }
    ] }));
    const request = await f.start("layout");
    try {
      const session = await request.openSession([], ["move_objects"]);
      const response = await f.mcp(session.sessionId, "tools/call", { name: "move_objects",
        arguments: { objectIds: [molecule.id], to: { by: { dx: 7, dy: -4 } } } });
      expect("result" in response && (response.result as { isError?: boolean }).isError, JSON.stringify(response)).not.toBe(true);
      const objects = f.docs.get("a")!.pages[0]!.objects;
      expect(objects.find(object => object.id === mark.id)).toMatchObject({ x: 267, y: 216 });
      const moved = objects.find(object => object.id === molecule.id)!;
      if (moved.type !== "molecule") throw new Error("molecule required");
      expect(moved.atoms[0]!.x - molecule.atoms[0]!.x).toBeCloseTo(7, 12);
      expect(moved.atoms[0]!.y - molecule.atoms[0]!.y).toBeCloseTo(-4, 12);
    } finally { await request.finish(); }
  });

  it("replaces all 15 default names and dispatches only the snapshotted definitions", async () => {
    const f = fixture();
    const seen: string[] = [];
    const request = await f.start("first", (_ctx, call) => {
      seen.push(call.name);
      return { ok: true, value: { plugin: "first", name: call.name } };
    });
    const definitions = nativeNames.map(definition);
    const session = await request.openSession(definitions);
    definitions[0]!.name = "changed";
    definitions[0]!.inputSchema.required = ["forged"];
    expect(session.tools).toEqual(nativeNames);
    const listing = await f.mcp(session.sessionId, "tools/list", {});
    expect(listing).toEqual({ result: { tools: nativeNames.map(definition) } });
    for (const name of nativeNames) {
      expect(await f.mcp(session.sessionId, "tools/call", { name })).toMatchObject({ result: { structuredContent: { plugin: "first", name } } });
    }
    expect(seen).toEqual(nativeNames);
    expect(f.open.mock.calls[0]![2].tools.every(tool => tool.deadline === "requestWrite")).toBe(true);
    await request.finish();
    expect(f.close).toHaveBeenCalledWith(session.sessionId);
  });

  it("combines selected providers once, rejects collisions atomically, and isolates two owners", async () => {
    const f = fixture();
    const one = await f.start("first", () => ({ ok: true, value: "first" }));
    const two = await f.start("second", () => ({ ok: true, value: "second" }));
    const read = definition("get_structure");
    const a = await one.openSession([read], ["get_document"]);
    const b = await two.openSession([read]);
    expect(a.tools).toEqual(["get_structure", "get_document"]);
    expect(await a.call("get_structure")).toMatchObject({ content: [{ text: "first" }] });
    expect(await b.call("get_structure")).toMatchObject({ content: [{ text: "second" }] });
    expect(await a.call("get_document")).toHaveProperty("structuredContent");
    await expect(b.call("get_document")).rejects.toThrow("Unknown session tool");
    expect(await f.mcp(b.sessionId, "tools/call", { name: "get_document" })).toMatchObject({ error: { code: -32602 } });
    expect(() => f.controller.list(b.owner, a.sessionId)).toThrow("Unknown tool session");
    await expect(f.controller.call(a.owner, b.sessionId, "get_structure", {})).rejects.toThrow("Unknown tool session");
    expect(await two.ctx.toolSessions!.close({ sessionId: a.sessionId })).toMatchObject({ ok: false, error: { code: "permission" } });
    for (const hostTools of [["get_structure"], ["missing"]]) {
      const result = await one.ctx.toolSessions!.open({ requestId: one.requestId, definitions: [read], hostTools });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid" } });
    }
    expect(f.open).toHaveBeenCalledTimes(2);
    await one.finish(); await two.finish();
  });

  it("uses the verified history and pinned document for both providers after switching tabs", async () => {
    const f = fixture();
    const request = await f.start("first", async (ctx, call) => {
      const context = unwrap(await ctx.requests!.getContext({ requestId: call.requestId }));
      if (call.name === "inspect") {
        expect(ctx.documents.applyRequestPatch).toBeUndefined();
        expect(ctx.hasPermission("document.write")).toBe(false);
        return { ok: true, value: context.documentKey };
      }
      const { pageId } = context.pages[0]!;
      const receipt = await ctx.documents.applyRequestPatch!({ requestId: call.requestId, patch: {
        op: "addObject", pageId, object: { type: "text", id: "note", text: "Worker note", spans: [],
          x: 40, y: 40, width: 80, height: 30, style: {}, rotation: 0 }
      } });
      return { ok: true, value: unwrap(receipt).insertions[0]!.objectId };
    });
    const session = await request.openSession([definition("write_note"), { ...definition("inspect"), readOnly: true }], ["insert_text"]);
    f.switchTo("b");
    expect(await session.call("inspect")).toMatchObject({ content: [{ text: "a" }] });
    expect(await session.call("write_note")).toHaveProperty("content");
    expect(await session.call("insert_text", { text: "Host note" })).toHaveProperty("structuredContent.objectIds");
    expect(f.docs.get("a")!.pages[0]!.objects.map(o => o.type === "text" && o.text)).toEqual(["Worker note", "Host note"]);
    expect(f.docs.get("b")!.pages[0]!.objects).toHaveLength(0);
    expect(f.verify).toHaveBeenCalledTimes(2);
    await request.finish();
  });

  it("rejects the whole catalog before opening when a selected write tool lacks a required permission", async () => {
    const f = fixture();
    const request = await f.start("first", () => ({ ok: true, value: "plugin" }),
      ["document.read", "selection.read", "document.write"]);
    try {
      expect(await request.ctx.toolSessions!.open({ requestId: request.requestId, definitions: [definition("lookup")],
        hostTools: ["get_document", "insert_text"] })).toEqual({
        ok: false, error: { code: "permission", message: 'Tool "insert_text" requires permission "chemistry.compute".' }
      });
      expect(f.open).not.toHaveBeenCalled();
      expect(f.channels.size).toBe(0);
      const session = await request.openSession([definition("lookup")], ["get_document"]);
      expect(session.tools).toEqual(["lookup", "get_document"]);
      expect(f.open).toHaveBeenCalledOnce();
    } finally { await request.finish(); }
  });

  it("validates arguments before dispatch and enforces JSON, schema and aggregate catalog limits", async () => {
    const f = fixture();
    const handler = vi.fn<PluginToolHandler>(() => ({ ok: true, value: true }));
    const request = await f.start("first", handler);
    const schema: PluginToolDefinition["inputSchema"] = { type: "object", properties: {
      codes: { type: "array", minItems: 1, maxItems: 2, items: { type: "string", minLength: 1, maxLength: 1 } },
      count: { type: "integer", minimum: 1, maximum: 2 },
      mode: { type: "object", enum: [{ a: true, b: null }] }
    }, required: ["codes", "count", "mode"], additionalProperties: false };
    const session = await request.openSession([{ ...definition("check"), inputSchema: schema }]);
    const good = { codes: ["💧"], count: 2, mode: { b: null, a: true } };
    await session.call("check", good);
    for (const bad of [{}, { ...good, codes: [] }, { ...good, count: 1.5 }, { ...good, mode: { a: true } },
      { ...good, extra: true }, { ...good, codes: ["aa"] }, { data: "x".repeat(1024 * 1024) }]) {
      await expect(session.call("check", bad)).rejects.toThrow();
    }
    expect(await f.mcp(session.sessionId, "tools/call", { name: "check", arguments: null })).toHaveProperty("error");
    expect(handler).toHaveBeenCalledTimes(1);
    const large = { type: "object" as const, properties: { key: { type: "string" as const, enum: ["x".repeat(15_000)] } } };
    const deep = Array.from({ length: 34 }).reduce<unknown>(items => ({ type: "array", items }), { type: "string" });
    for (const defs of [
      Array.from({ length: 33 }, (_, i) => definition(`n_${i}`)),
      Array.from({ length: 10 }, (_, i) => ({ ...definition(`n_${i}`), inputSchema: large })),
      [{ ...definition("huge"), inputSchema: { type: "object", enum: ["é".repeat(9000)] } }],
      [{ ...definition("deep"), inputSchema: { type: "object", properties: { deep } } }]
    ]) expect(await request.ctx.toolSessions!.open({ requestId: request.requestId, definitions: defs as PluginToolDefinition[] }))
      .toMatchObject({ ok: false, error: { code: "limit" } });
    expect(f.open).toHaveBeenCalledTimes(1);
    await request.finish();
  });

  it("passes through MCP content and enforces the encoded result ceiling on direct calls", async () => {
    const f = fixture();
    const png = picturePngBase64;
    const request = await f.start("first", (_ctx, call): PluginToolCallResult => {
      if (call.name === "image") return { ok: true, value: { content: [{ type: "image", data: png, mimeType: "image/png" }] } };
      return { ok: true, value: { text: "x".repeat(5 * 1024 * 1024) } };
    });
    const session = await request.openSession([definition("image"), definition("large")]);
    expect(await session.call("image")).toEqual({ content: [{ type: "image", data: png, mimeType: "image/png" }] });
    await expect(session.call("large")).rejects.toMatchObject({ code: "limit" });
    await request.finish();
  });

  it("refuses malformed PNG chunks, dimensions, and payload sizes before replying over MCP", async () => {
    const f = fixture();
    let data = "";
    const request = await f.start("first", () => ({
      ok: true, value: { content: [{ type: "image", data, mimeType: "image/png" }] }
    }));
    try {
      const session = await request.openSession([definition("image")]);
      const png = Buffer.from(picturePngBase64, "base64");
      const header = png.subarray(0, 33);
      const tooWide = Buffer.from(png);
      tooWide.writeUInt32BE(2049, 16);
      const zeroHeight = Buffer.from(png);
      zeroHeight.writeUInt32BE(0, 20);
      const badCrc = Buffer.from(png);
      badCrc[badCrc.length - 13] ^= 1; // IDAT's CRC, just before IEND.
      const oversized = (bytes: number) => {
        const payload = Buffer.alloc(bytes);
        header.copy(payload);
        return payload.toString("base64");
      };
      for (const [candidate, message] of [
        ["iVBORw0KGgo=", "complete image header"],
        [Buffer.alloc(33).toString("base64"), "PNG signature"],
        [header.toString("base64"), "missing IEND"],
        [Buffer.concat([header, png.subarray(-12)]).toString("base64"), "missing IDAT"],
        [png.subarray(0, 45).toString("base64"), "truncated PNG chunk"],
        [png.subarray(0, -1).toString("base64"), "truncated PNG chunk"],
        [png.subarray(0, -12).toString("base64"), "missing IEND"],
        [Buffer.concat([png, Buffer.of(0)]).toString("base64"), "IEND must be last"],
        [badCrc.toString("base64"), "CRC"],
        [tooWide.toString("base64"), "dimensions"],
        [zeroHeight.toString("base64"), "dimensions"],
        [oversized(3 * 1024 * 1024 + 1), "Encoded PNG exceeds the 4 MiB"],
        [oversized(4 * 1024 * 1024 + 1), "Rendered PNG exceeds the 4 MiB"]
      ] as const) {
        data = candidate;
        expect(await f.mcp(session.sessionId, "tools/call", { name: "image" }))
          .toEqual({ error: { code: -32000, message: expect.stringContaining(message) } });
      }
    } finally { await request.finish(); }
  });

  it("closes a native session that finishes opening after the request ends", async () => {
    const f = fixture();
    const ready = deferred<{ sessionId: string; serverName: "chemdraft" }>();
    f.open.mockImplementationOnce(() => ready.promise);
    const request = await f.start("first");
    const opening = request.ctx.toolSessions!.open({ requestId: request.requestId, definitions: [], hostTools: ["get_selection"] });
    unwrap(await request.end());
    ready.resolve({ sessionId: "late", serverName: "chemdraft" });
    expect(await opening).toMatchObject({ ok: false, error: { code: "cancelled" } });
    expect(f.close).toHaveBeenCalledWith("late");
    await request.finish();
  });

  it("discards late results, invalidates writes, and charges disconnected calls until the handlers settle", async () => {
    const f = fixture();
    const resume = deferred<void>();
    const signals: AbortSignal[] = [];
    const late = vi.fn();
    const one = await f.start("first", async (ctx, call, signal) => {
      signals.push(signal);
      await resume.promise;
      late(await ctx.requests!.getContext({ requestId: call.requestId }));
      return { ok: true, value: "late" };
    });
    const a = await one.openSession([definition("pending")]);
    const two = await f.start("second", () => ({ ok: true, value: "live" }));
    const b = await two.openSession([definition("another")]);
    const requests = Array.from({ length: 4 }, (_, i) => f.mcp(a.sessionId, "tools/call", { name: "pending" }, String(i)));
    f.channels.get(a.sessionId)!({ sessionId: a.sessionId, requestId: "0", method: "cancel", params: {} });
    expect(await requests[0]).toHaveProperty("error");
    expect(signals.map(signal => signal.aborted)).toEqual([true, false, false, false]);
    await expect(a.call("pending")).rejects.toMatchObject({ code: "busy" });
    unwrap(await one.end());
    expect(await Promise.all(requests)).toEqual(Array(4).fill(expect.objectContaining({ error: expect.anything() })));
    await expect(b.call("another")).rejects.toMatchObject({ code: "busy" });
    resume.resolve();
    await vi.waitFor(() => expect(late).toHaveBeenCalledTimes(4));
    expect(late.mock.calls.every(([result]) => !result.ok && result.error.code === "cancelled")).toBe(true);
    expect(await b.call("another")).toMatchObject({ content: [{ text: "live" }] });
    f.host.unregisterPlugin("second");
    expect(f.close).toHaveBeenCalledWith(b.sessionId);
    await one.finish(); await two.finish();
  });

  it("bounds preparation, gesture and consent time independently under the native ceiling", () => {
    vi.useFakeTimers();
    try {
      const abort = new AbortController();
      const clock = toolDeadline("requestWrite", abort);
      vi.advanceTimersByTime(30_000);
      const resume = clock.enterWait("human");
      vi.advanceTimersByTime(299_000); resume();
      const ready = clock.enterWait("gesture"); vi.advanceTimersByTime(60_000); ready();
      expect(abort.signal.aborted).toBe(false);
      vi.advanceTimersByTime(30_001);
      expect(abort.signal.aborted).toBe(true);
      clock.stop();
      for (const [phase, ms] of [["gesture", 61_000], ["human", 300_000]] as const) {
        const abort = new AbortController();
        const clock = toolDeadline("requestWrite", abort); clock.enterWait(phase);
        vi.advanceTimersByTime(ms); expect(abort.signal.aborted).toBe(true); clock.stop();
      }
    } finally { vi.useRealTimers(); }
  });
});

describe("tidying moves and turns on the request-bound path", () => {
  type Fixture = ReturnType<typeof fixture>;
  const failed = (response: McpBridgeResponse) => "error" in response || (response.result as { isError?: boolean }).isError === true;
  const text = (response: McpBridgeResponse) => "error" in response ? response.error.message
    : (response.result as { content: { text: string }[] }).content[0]!.text;
  const objects = (f: Fixture) => f.docs.get("a")!.pages[0]!.objects;
  function place(f: Fixture, selected: string[], ...added: DocumentObject[]) {
    const document = f.docs.get("a")!;
    const page = document.pages[0]!;
    f.docs.set("a", applyPatch(document, { op: "batch", patches: [
      ...added.map(object => ({ op: "addObject" as const, pageId: page.id, object })),
      { op: "setSelection", pageId: page.id, objectIds: selected }] }));
  }
  const call = (f: Fixture, sessionId: string, name: string, args: unknown) =>
    f.mcp(sessionId, "tools/call", { name, arguments: args });

  it("turns a molecule clockwise for positive degrees without asking about the page", async () => {
    const confirm = vi.fn(async () => "enlarge" as const);
    const f = fixture(confirm);
    const { molecule } = testContext();
    const bent: MoleculeObject = { ...molecule, atoms: [...molecule.atoms, { ...molecule.atoms[1]!, id: "bend", element: "O",
      y: molecule.atoms[1]!.y + 20 }], bonds: [...molecule.bonds, { ...molecule.bonds[0]!, id: "bendBond",
      fromAtomId: molecule.atoms[1]!.id, toAtomId: "bend" }] };
    place(f, [bent.id], bent);
    const request = await f.start("layout");
    try {
      const session = await request.openSession([], ["rotate_objects"]);
      const response = await call(f, session.sessionId, "rotate_objects", { objectIds: [bent.id], degrees: 90 });
      expect(failed(response), JSON.stringify(response)).toBe(false);
      const turned = objects(f).find(object => object.id === bent.id) as MoleculeObject;
      const centre = { x: bent.atoms.reduce((sum, atom) => sum + atom.x, 0) / 3, y: bent.atoms.reduce((sum, atom) => sum + atom.y, 0) / 3 };
      bent.atoms.forEach((atom, index) => {
        expect(turned.atoms[index]!.x).toBeCloseTo(centre.x - (atom.y - centre.y), 6);
        expect(turned.atoms[index]!.y).toBeCloseTo(centre.y + (atom.x - centre.x), 6);
      });
      const tiny = await call(f, session.sessionId, "rotate_objects", { objectIds: [bent.id], degrees: 0.01 });
      expect(text(tiny)).toContain("too small to change anything");
      expect(confirm).not.toHaveBeenCalled();
      expect(f.verify).toHaveBeenCalledOnce();
    } finally { await request.finish(); }
  });

  it("refuses a move off the page without asking, saying how far it can go", async () => {
    const confirm = vi.fn(async () => "enlarge" as const);
    const f = fixture(confirm);
    const { molecule } = testContext();
    place(f, [molecule.id], molecule);
    const before = f.docs.get("a");
    const request = await f.start("layout");
    try {
      const session = await request.openSession([], ["move_objects"]);
      const response = await call(f, session.sessionId, "move_objects", { objectIds: [molecule.id], to: { by: { dx: 0, dy: 2000 } } });
      expect(failed(response)).toBe(true);
      expect(text(response)).toMatch(/past the bottom edge of page .*can move at most .* and [\d.]+ down \(dx from .*, dy from -[\d.]+ to [\d.]+\)/);
      expect(confirm).not.toHaveBeenCalled();
      expect(f.verify).not.toHaveBeenCalled();
      expect(f.docs.get("a")).toBe(before);
    } finally { await request.finish(); }
  });

  it.each([
    ["move_objects", { to: { by: { dx: 0, dy: 20 } } }],
    ["rotate_objects", { degrees: 90 }]
  ] as const)("never asks about the page: %s of a molecule already off it", async (name, args) => {
    const confirm = vi.fn(async () => "enlarge" as const);
    const f = fixture(confirm);
    const { molecule } = testContext();
    const left = Math.min(...molecule.atoms.map(atom => atom.x)) + 100;
    const off: MoleculeObject = { ...molecule, x: molecule.x - left, atoms: molecule.atoms.map(atom => ({ ...atom, x: atom.x - left })) };
    place(f, [off.id], off);
    const page = f.docs.get("a")!.pages[0]!;
    const request = await f.start("layout");
    try {
      const session = await request.openSession([], [name]);
      const response = await call(f, session.sessionId, name, { objectIds: [off.id], ...args });
      expect(failed(response), JSON.stringify(response)).toBe(false);
      expect(confirm).not.toHaveBeenCalled();
      expect(f.docs.get("a")!.pages[0]).toMatchObject({ width: page.width, height: page.height });
    } finally { await request.finish(); }
  });

  it("keeps its own bracket rule: a stray pair refuses a restyle, and a noted polymer is not moved", async () => {
    const f = fixture(undefined, { desktopHistory: true });
    const { molecule } = testContext();
    const xs = molecule.atoms.map(atom => atom.x), ys = molecule.atoms.map(atom => atom.y);
    place(f, [], molecule);
    const framed = normalizeCommittedDocument(toggleBracketRepeatUnit(insertNativeBracket(f.docs.get("a")!,
      { x: Math.min(...xs) - 20, y: Math.min(...ys) - 30 }, "square", { x: Math.max(...xs) + 20, y: Math.max(...ys) + 30 })));
    const brackets = framed.pages[0]!.objects.filter(object => object.type === "bracket").map(object => object.id);
    const ids = [molecule.id, ...brackets];
    f.docs.set("a", applyPatch(framed, { op: "setSelection", pageId: framed.pages[0]!.id, objectIds: ids }));
    const before = f.docs.get("a");
    const request = await f.start("layout");
    try {
      const session = await request.openSession([], ["move_objects"]);
      for (const objectIds of [[molecule.id], ids]) {
        const response = await call(f, session.sessionId, "move_objects", { objectIds, to: { by: { dx: 0, dy: -100 } } });
        expect(failed(response)).toBe(true);
        expect(text(response)).toBe(`These tools can't move or turn a structure in polymer brackets (${brackets.join(", ")}). Leave it where it is.`);
      }
      expect(f.docs.get("a")).toBe(before);
    } finally { await request.finish(); }
  });

  it("refuses a restyle beside a pair it can't work out, as before", async () => {
    const f = fixture(undefined, { desktopHistory: true });
    const { molecule } = testContext();
    const open: BracketObject = { id: "open", type: "bracket", bracketKind: "square", pairId: "pair", side: "open", repeatUnit: true,
      bracketUsage: "sru", x: 30, y: 30, width: 6, height: 60, rotation: 0, style: {}, containedObjectIds: [] };
    place(f, [molecule.id], molecule, open, { ...open, id: "close", side: "close", x: 110, rotation: 15 });
    const before = f.docs.get("a");
    const request = await f.start("layout");
    try {
      const session = await request.openSession([], ["style_objects"]);
      const response = await call(f, session.sessionId, "style_objects", { objectIds: [molecule.id], style: { color: "#112233" } });
      expect(failed(response)).toBe(true);
      expect(text(response)).toMatch(/Cannot verify repeat unit "pair"/);
      expect(f.docs.get("a")).toBe(before);
    } finally { await request.finish(); }
  });

  it("refuses moving part of a curved arrow's molecules and moving a polymer without its brackets", async () => {
    const f = fixture();
    const { molecule } = testContext();
    const other: MoleculeObject = { ...molecule, id: "other", x: molecule.x + 150,
      atoms: molecule.atoms.map(atom => ({ ...atom, x: atom.x + 150 })) };
    const arrow: MechanismArrowObject = { id: "curved", type: "mechanism-arrow", arrowKind: "full-headed",
      source: { kind: "atom", objectId: molecule.id, atomId: molecule.atoms[1]!.id },
      target: { kind: "atom", objectId: other.id, atomId: other.atoms[0]!.id },
      controlPoints: [{ x: molecule.atoms[1]!.x + 50, y: molecule.atoms[1]!.y - 40 }],
      x: molecule.atoms[1]!.x, y: molecule.atoms[1]!.y - 40, width: 120, height: 40, rotation: 0, style: {}, warnings: [] };
    const xs = other.atoms.map(atom => atom.x), ys = other.atoms.map(atom => atom.y);
    const open: BracketObject = { id: "open", type: "bracket", bracketKind: "square", pairId: "pair", side: "open", repeatUnit: true,
      bracketUsage: "sru", x: Math.min(...xs) - 20, y: Math.min(...ys) - 30, width: 6, height: Math.max(...ys) - Math.min(...ys) + 60,
      rotation: 0, style: {}, containedObjectIds: [] };
    place(f, [molecule.id, other.id, open.id, "close"], molecule, other, arrow, open,
      { ...open, id: "close", side: "close", x: Math.max(...xs) + 14, label: "n" });
    const before = f.docs.get("a");
    const request = await f.start("layout");
    try {
      const session = await request.openSession([], ["move_objects", "rotate_objects"]);
      const part = await call(f, session.sessionId, "move_objects", { objectIds: [molecule.id], to: { by: { dx: 0, dy: -100 } } });
      expect(text(part)).toContain("curved arrow curved points at");
      const bracketed = await call(f, session.sessionId, "move_objects", { objectIds: [open.id, "close"], to: { by: { dx: 0, dy: -100 } } });
      expect(text(bracketed)).toContain("structure in polymer brackets (open, close)");
      const turned = await call(f, session.sessionId, "rotate_objects", { objectIds: [molecule.id], degrees: 20 });
      expect(text(turned)).toContain("curved arrow curved is attached to it");
      expect(f.verify).not.toHaveBeenCalled();
      expect(f.docs.get("a")).toBe(before);
    } finally { await request.finish(); }
  });

  // A tilted molecule keeps the drawing from before the tilt: a whole-molecule move or turn carries it along.
  it.each([
    ["move_objects", { to: { by: { dx: 40, dy: 30 } } }],
    ["rotate_objects", { degrees: 90 }]
  ] as const)("%s on a tilted molecule passes the real checks and keeps what was drawn", async (name, args) => {
    const f = fixture(undefined, { desktopHistory: true });
    const tilted = normalizeCommittedDocument(tiltedTo(drawing("wedge"), 0, 120));
    const molecule = moleculeOf(tilted);
    f.docs.set("a", applyPatch(tilted, { op: "setSelection", pageId: tilted.pages[0]!.id, objectIds: [molecule.id] }));
    const request = await f.start("layout");
    try {
      const session = await request.openSession([], [name]);
      const response = await call(f, session.sessionId, name, { objectIds: [molecule.id], ...args });
      expect(failed(response), JSON.stringify(response)).toBe(false);
      const after = objects(f).find(object => object.id === molecule.id) as MoleculeObject;
      expect(isTilted(after)).toBe(true);
      const context = desktopWriteInspectionContext();
      expect((await inspectMolecule(context, after)).identitySmiles).toBe((await inspectMolecule(context, molecule)).identitySmiles);
      const distances = (flat: MoleculeObject) => flat.atoms.map(atom => Number(Math.hypot(atom.x - flat.atoms[0]!.x, atom.y - flat.atoms[0]!.y).toFixed(6)));
      expect(distances(moleculeBeforeTilt(after))).toEqual(distances(moleculeBeforeTilt(molecule)));
    } finally { await request.finish(); }
  }, 60_000);
});
