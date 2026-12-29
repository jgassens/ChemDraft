// `collect`: open each listed CDX or CDXML file with the ChemDraft code of ANOTHER checkout
// (`--decoder-root`) and save what that checkout's app would hold as a native `.chemdraft` file under
// `<out>/private/chemdraft/<id>.chemdraft`, id being the first 12 hex digits of the content's SHA-256.
// The decoding runs in a child process started in the decoder checkout (`decodeWorker.ts`), so that
// checkout's modules resolve their own dependencies. This process does all reading of originals (through a
// private read-only copy) and all writing (through the harness's private-output guards).
import { fork, type ChildProcess } from "node:child_process";
import { mkdir, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { lines, withCopy } from "../cdx-compat-harness/io";
import { trackChild } from "../cdx-compat-harness/lifecycle";
import { noSymlink, prepareOutput, validateDestination, writeOutput } from "../cdx-compat-harness/safety";
import { decodeFailureCodes, type DecodeFailureCode, type DecodeReply, type DecoderChoice, type WorkerMessage } from "./protocol";

/** Inputs larger than this are not decoded (the harness's own default bound). */
export const MAX_INPUT_BYTES = 64 * 1024 * 1024;

export interface CollectOptions {
  list: string;
  out: string;
  decoderRoot: string;
  decoder?: DecoderChoice;
  timeoutMs?: number;
}

export interface CollectSummary {
  command: "collect";
  decoder: string;
  decoderVersion: string | null;
  passes: string[];
  writer: string;
  files: { listed: number; unique: number; duplicates: number; collected: number; failed: number };
  failures: Record<DecodeFailureCode, number>;
}

export class UsageError extends Error {}

type Result = DecodeReply;

/** One decode worker; restarted after a timeout or an exit, so one bad file costs only itself. */
class DecodeWorker {
  private child?: ChildProcess;
  private nextId = 1;
  private pending?: { id: number; child: ChildProcess; done: (result: Result) => void };

  constructor(private readonly root: string, private readonly choice: DecoderChoice) {}

  start(): Promise<Extract<WorkerMessage, { type: "ready" }>> {
    const loader = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    const worker = join(dirname(fileURLToPath(import.meta.url)), "decodeWorker.ts");
    const child = fork(worker, [], {
      cwd: this.root,
      env: { ...process.env, SIGN_OPENING_DECODER_ROOT: this.root, SIGN_OPENING_DECODER: this.choice },
      execArgv: ["--import", loader, "--max-old-space-size=4096"],
      // The worker's own output can quote a file: never forwarded.
      stdio: ["ignore", "ignore", "ignore", "ipc"]
    });
    trackChild(child);
    this.child = child;
    return new Promise((resolve, reject) => {
      let started = false;
      const fail = () => reject(new UsageError("The decoder checkout could not be loaded."));
      child.on("error", () => {});
      child.once("exit", () => {
        if (this.child === child) this.child = undefined;
        if (!started) fail();
        if (this.pending?.child === child) {
          const { done } = this.pending;
          this.pending = undefined;
          done({ ok: false, code: "worker-exit" });
        }
      });
      child.on("message", (message: WorkerMessage) => {
        if (message.type === "ready") { started = true; resolve(message); }
        else if (message.type === "fatal") fail();
        else if (message.type === "result" && this.pending?.child === child && message.requestId === this.pending.id) {
          const { done } = this.pending;
          this.pending = undefined;
          if (message.ok) done({ ok: true, contents: message.contents });
          else done({ ok: false, code: decodeFailureCodes.includes(message.code) ? message.code : "decode-error" });
        }
      });
    });
  }

  async decode(path: string, timeoutMs: number): Promise<Result> {
    if (!this.child) await this.start();
    const child = this.child!;
    const id = this.nextId++;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (this.pending?.child === child) this.pending = undefined;
        // Never reused: the next file starts a fresh worker.
        if (this.child === child) this.child = undefined;
        child.kill("SIGKILL");
        resolve({ ok: false, code: "timeout" });
      }, timeoutMs);
      this.pending = { id, child, done: result => { clearTimeout(timer); resolve(result); } };
      try { child.send({ type: "decode", requestId: id, path }); }
      catch {
        this.pending = undefined;
        clearTimeout(timer);
        resolve({ ok: false, code: "worker-exit" });
      }
    });
  }

  stop(): void {
    const child = this.child;
    this.child = undefined;
    if (child?.connected) child.disconnect();
  }
}

export async function collect(options: CollectOptions): Promise<{ summary: CollectSummary; exitCode: number }> {
  const choice = options.decoder ?? "auto";
  let root: string;
  try {
    root = await realpath(options.decoderRoot);
    if (!(await stat(root)).isDirectory()) throw new Error();
  } catch { throw new UsageError("--decoder-root must be an existing directory."); }

  await prepareOutput(options.out);
  const originals: string[] = [];
  for await (const line of lines(options.list)) originals.push(line.trim());
  // Every original is checked before anything is written (absolute, outside the output, output outside its folder).
  for (const original of originals) await validateDestination(original, options.out);
  const directory = join(options.out, "private", "chemdraft");
  await noSymlink(directory);
  await mkdir(directory, { recursive: true, mode: 0o700 });

  const worker = new DecodeWorker(root, choice);
  const ready = await worker.start();
  const failures = Object.fromEntries(decodeFailureCodes.map(code => [code, 0])) as Record<DecodeFailureCode, number>;
  const seen = new Map<string, "ok" | DecodeFailureCode>();
  const index: string[] = [];
  const log: string[] = [];
  let duplicates = 0, collected = 0, failed = 0;
  try {
    for (const original of originals) {
      let id = "unavailable";
      let status: "ok" | "duplicate" | DecodeFailureCode;
      try {
        status = await withCopy(original, async (copy, contentId, size) => {
          id = contentId;
          // Identical content collapses to one file, decoded once.
          if (seen.has(contentId)) return "duplicate";
          if (size > MAX_INPUT_BYTES) return "too-large";
          const result = await worker.decode(copy, options.timeoutMs ?? 120_000);
          if (!result.ok) return result.code;
          try {
            await writeOutput(join(directory, `${contentId}.chemdraft`), result.contents, { mode: 0o600 });
          } catch { return "write-error"; }
          return "ok";
        });
      } catch {
        status = "copy-error";
      }
      if (status === "duplicate") {
        duplicates += 1;
      } else {
        if (id !== "unavailable") seen.set(id, status);
        if (status === "ok") collected += 1;
        else { failed += 1; failures[status] += 1; }
      }
      index.push(`${id}\t${original}\t${status}`);
      log.push(JSON.stringify({ id, status }));
    }
  } finally {
    worker.stop();
  }
  // Private: the only record of which original became which id.
  await writeOutput(join(options.out, "private", "index.tsv"), index.length ? `${index.join("\n")}\n` : "", { mode: 0o600 });
  await writeOutput(join(options.out, "private", "collect.jsonl"), log.length ? `${log.join("\n")}\n` : "", { mode: 0o600 });

  return {
    summary: {
      command: "collect",
      decoder: ready.decoder,
      decoderVersion: ready.version ?? null,
      passes: ready.passes,
      writer: "chem-core serializeDocument",
      files: { listed: originals.length, unique: seen.size, duplicates, collected, failed },
      failures
    },
    exitCode: failed ? 1 : 0
  };
}
