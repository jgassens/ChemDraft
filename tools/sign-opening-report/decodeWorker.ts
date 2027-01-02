// Child process of `collect`. It runs with its working directory at the decoder checkout (`--decoder-root`),
// so tsx reads that checkout's tsconfig and every module it loads resolves its own dependencies there. It
// imports nothing of this checkout: only Node built-ins here, and the decoder's modules by absolute path.
// Its standard output and error are discarded by the parent; it answers over IPC only, with fixed codes.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { DecodeReply, DecodeRequest, DecoderChoice, WorkerMessage } from "./protocol";

type OpenResult = { document?: unknown; conflict?: unknown };
type Contents = string | Uint8Array;
type Decoder = {
  name: string;
  passes: string[];
  open(contents: string | Uint8Array): OpenResult;
  /** The passes, on a document `open` returned. */
  install(document: unknown): unknown;
};

const send = (message: WorkerMessage) => process.send?.(message);
const moduleAt = (root: string, path: string) => import(pathToFileURL(join(root, ...path.split("/"))).href) as Promise<Record<string, unknown>>;
const isFunction = (value: unknown): value is (...args: never[]) => unknown => typeof value === "function";
/** The open path's option (1.2.7 on) to read a file as saved, its signs not yet given owners by the opening rule. */
const AS_SAVED = Object.freeze({ signOpening: false });

/** What release 1.2.5 does on open: `openNativeDocument`, then the install step MainWindow runs before
 * the document is shown (`normalizeCommittedDocument(admitParsedDocument(document), { preserveElectronMarks: true })`). */
async function appDecoder(root: string, chemCore: Record<string, unknown>): Promise<Decoder | undefined> {
  const workflow = await moduleAt(root, "apps/desktop/src/documentWorkflow.ts");
  const open = workflow.openNativeDocument;
  if (!isFunction(open)) return undefined;
  const normalize = workflow.normalizeCommittedDocument;
  const admit = chemCore.admitParsedDocument;
  const install = isFunction(normalize) && isFunction(admit);
  return {
    name: "app: desktop documentWorkflow.openNativeDocument",
    passes: install ? ["desktop documentWorkflow.normalizeCommittedDocument(chem-core admitParsedDocument(document), { preserveElectronMarks: true })"] : [],
    // From 1.2.7 the open path gives every sign its owner itself; it is asked for the file as saved, so the report
    // counts what the rule does. An older checkout ignores the option.
    open: contents => (open as (contents: string | Uint8Array, options: object) => OpenResult)(contents, AS_SAVED),
    install: document => install
      ? (normalize as (document: unknown, options: object) => unknown)((admit as (document: unknown) => unknown)(document), { preserveElectronMarks: true })
      : document
  };
}

/** The fallback: that checkout's cdx-compat decoders, read through its shared open path where it has one. */
async function cdxDecoder(root: string): Promise<Decoder> {
  const cdx = await moduleAt(root, "packages/cdx-compat/src/index.ts");
  const payload = cdx.openChemDraftPayload, binary = cdx.importCdx;
  if (!isFunction(payload) || !isFunction(binary)) throw new Error("decoder-unavailable");
  let read: ((contents: string, reader: (contents: string) => OpenResult, options: object) => OpenResult) | undefined;
  try {
    const core = await moduleAt(root, "packages/document-workflow-core/src/index.ts");
    if (isFunction(core.readNativeDocumentContents)) read = core.readNativeDocumentContents as typeof read;
  } catch { /* the bare decoders below */ }
  const openText = (contents: string) => (payload as (contents: string) => OpenResult)(contents);
  const openBytes = (bytes: Uint8Array) => (binary as (bytes: Uint8Array) => OpenResult)(bytes);
  return {
    name: "fallback: cdx-compat openChemDraftPayload (CDXML) / importCdx (CDX)",
    passes: read ? ["document-workflow-core readNativeDocumentContents"] : [],
    open(contents) {
      if (typeof contents === "string") return read ? read(contents, openText, AS_SAVED) : openText(contents);
      return read ? read("", () => openBytes(contents), AS_SAVED) : openBytes(contents);
    },
    install: document => document
  };
}

type Loaded = { decoder: Decoder; decodeBytes: (bytes: Uint8Array) => Contents; serialize: (document: unknown) => string };

async function load(root: string, choice: DecoderChoice): Promise<Loaded> {
  const chemCore = await moduleAt(root, "packages/chem-core/src/index.ts");
  const serialize = chemCore.serializeDocument;
  if (!isFunction(serialize)) throw new Error("decoder-unavailable");
  // How that release's app turns a file's bytes into what it opens: CDX stays bytes, text follows its BOM.
  const decodeBytes = (await moduleAt(root, "apps/desktop/src/documentText.ts")).decodeDocumentBytes;
  if (!isFunction(decodeBytes)) throw new Error("decoder-unavailable");
  let decoder: Decoder | undefined;
  if (choice !== "cdx-compat") {
    try { decoder = await appDecoder(root, chemCore); } catch { decoder = undefined; }
    if (!decoder && choice === "app") throw new Error("decoder-unavailable");
  }
  decoder ??= await cdxDecoder(root);
  return { decoder, decodeBytes: decodeBytes as (bytes: Uint8Array) => Contents, serialize: serialize as (document: unknown) => string };
}

/** The decoder checkout's app version, as its Tauri config states it (a version string only). */
async function releaseVersion(root: string): Promise<string | undefined> {
  try {
    const version = (JSON.parse(await readFile(join(root, "apps", "desktop", "src-tauri", "tauri.conf.json"), "utf8")) as { version?: unknown }).version;
    return typeof version === "string" && /^[0-9A-Za-z.+-]{1,40}$/.test(version) ? version : undefined;
  } catch { return undefined; }
}

async function main() {
  // Nothing the decoder logs may leave this process: the parent discards these streams as well.
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) console[method] = () => {};
  const root = process.env.SIGN_OPENING_DECODER_ROOT ?? process.cwd();
  const choice = (process.env.SIGN_OPENING_DECODER ?? "auto") as DecoderChoice;
  let loaded: Awaited<ReturnType<typeof load>>;
  try {
    loaded = await load(root, choice);
  } catch {
    send({ type: "fatal", code: "decoder-unavailable" });
    process.exit(3);
  }
  send({ type: "ready", decoder: loaded.decoder.name, passes: loaded.decoder.passes, version: await releaseVersion(root) });
  process.on("message", async (message: DecodeRequest) => {
    if (message?.type !== "decode") return;
    const reply = (result: DecodeReply) => send({ type: "result", requestId: message.requestId, ...result });
    let bytes: Uint8Array;
    try { bytes = await readFile(message.path); } catch { reply({ ok: false, code: "read-error" }); return; }
    let result: OpenResult;
    try {
      result = loaded.decoder.open(loaded.decodeBytes(bytes));
    } catch { reply({ ok: false, code: "decode-error" }); return; }
    // A visible-layer conflict asks the user to choose: never choose for them.
    if (result.conflict) { reply({ ok: false, code: "conflict" }); return; }
    if (!result.document) { reply({ ok: false, code: "no-document" }); return; }
    let installed: unknown;
    try { installed = loaded.decoder.install(result.document); } catch { reply({ ok: false, code: "pass-error" }); return; }
    let contents: string;
    try { contents = loaded.serialize(installed); } catch { reply({ ok: false, code: "serialize-error" }); return; }
    reply({ ok: true, contents });
  });
  process.on("disconnect", () => process.exit(0));
}

void main();
