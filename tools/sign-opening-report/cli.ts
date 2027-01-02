// Sign opening report. A REPORT tool: it changes no product behaviour and no input file.
//
//   node --import tsx tools/sign-opening-report/cli.ts collect --list <paths.txt> --out <dir> --decoder-root <checkout>
//   node --import tsx tools/sign-opening-report/cli.ts report --out <dir>
//
// PRIVACY: the inputs are someone's private drawings. Standard output carries counts only, and neither
// stream ever carries a file name, path, id, element, label, SMILES or coordinate, errors included.
import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { UsageError } from "./output";
import type { DecoderChoice } from "./protocol";

const usage = `Usage:
  sign-opening-report collect --list <paths.txt> --out <dir> --decoder-root <checkout> [--decoder auto|app|cdx-compat]
                              [--timeout-ms <ms>] [--startup-timeout-ms <ms>]
  sign-opening-report report --out <dir>
`;

/** Messages that name no path or content: the harness's output guards. This tool's own are `UsageError`s. */
const printableMessages = new Set([
  "Output must not contain symlinks.",
  "Output must not contain hardlinked files.",
  "Output must not share an original's inode.",
  "List entries must be absolute paths without tabs or newlines.",
  "Output must be outside every original's directory.",
  "Output must not contain an original.",
  "Output must have a valid private index."
]);

/** Node writes what passes through its streams, paths and file contents among it, when the NODE_ ones are
 * set; tsx writes the paths of the modules it loads when TSX_DEBUG is. */
const diagnosticVariables = ["NODE_DEBUG", "NODE_DEBUG_NATIVE", "TSX_DEBUG"] as const;

const fail = (message: string, code: number): never => {
  process.stderr.write(`sign-opening-report: ${message}\n`);
  process.exit(code);
};

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const atRepositoryRoot = () => {
  try {
    return realpathSync(process.cwd()) === realpathSync(repositoryRoot);
  } catch {
    return false;
  }
};

/** What may be printed about an error: a fixed message, or an errno-style code, never the error's own text. */
function printableError(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (error instanceof UsageError || printableMessages.has(message)) return message;
  const code = (error as NodeJS.ErrnoException)?.code;
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? `failed (${code})` : "failed";
}

/** 2 for a refusal the user can act on, 1 for a failure. */
const exitCodeFor = (error: unknown) => (error instanceof UsageError || printableMessages.has((error as Error)?.message) ? 2 : 1);

async function main(argv: string[]): Promise<number> {
  // Before anything private is read.
  if (diagnosticVariables.some(name => process.env[name])) {
    return fail("unset NODE_DEBUG, NODE_DEBUG_NATIVE and TSX_DEBUG: their diagnostics can print paths and drawing data.", 2);
  }
  // tsx would resolve this checkout's `@chemdraft/*` imports by that file, so `report` could run other code.
  if (process.env.TSX_TSCONFIG_PATH) {
    return fail("unset TSX_TSCONFIG_PATH: it can make the report load another checkout's modules.", 2);
  }
  // Nothing loaded here may print: a reader or decoder warning can quote a drawing.
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) console[method] = () => {};
  process.removeAllListeners("warning");
  process.on("uncaughtException", () => fail("failed", 1));
  process.on("unhandledRejection", () => fail("failed", 1));

  const [command, ...rest] = argv;
  let values: Record<string, string | undefined>;
  try {
    ({ values } = parseArgs({
      args: rest,
      strict: true,
      options: {
        list: { type: "string" }, out: { type: "string" }, "decoder-root": { type: "string" },
        decoder: { type: "string" }, "timeout-ms": { type: "string" }, "startup-timeout-ms": { type: "string" }
      }
    }) as { values: Record<string, string | undefined> });
  } catch {
    // parseArgs quotes the unknown argument, which may be a path: print the usage instead.
    return fail(`unrecognised arguments.\n${usage}`, 2);
  }

  if (command === "collect") {
    if (!values.list || !values.out || !values["decoder-root"]) return fail(`collect needs --list, --out and --decoder-root.\n${usage}`, 2);
    const decoder = (values.decoder ?? "auto") as DecoderChoice;
    if (!["auto", "app", "cdx-compat"].includes(decoder)) return fail("--decoder must be auto, app or cdx-compat.", 2);
    const milliseconds = (name: "timeout-ms" | "startup-timeout-ms") => {
      if (values[name] === undefined) return undefined;
      const value = Number(values[name]);
      return Number.isSafeInteger(value) && value > 0 ? value : fail(`--${name} must be a positive whole number.`, 2);
    };
    const timeoutMs = milliseconds("timeout-ms"), startupTimeoutMs = milliseconds("startup-timeout-ms");
    const { collect } = await import("./collect");
    try {
      const { summary, exitCode } = await collect({
        list: values.list, out: values.out, decoderRoot: values["decoder-root"], decoder, timeoutMs, startupTimeoutMs
      });
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      return exitCode;
    } catch (error) {
      return fail(`collect ${printableError(error)}`, exitCodeFor(error));
    }
  }
  if (command === "report") {
    if (!values.out || Object.keys(values).some(name => name !== "out")) {
      return fail(`report takes --out only.\n${usage}`, 2);
    }
    if (!atRepositoryRoot()) return fail("report must run from this checkout's repository root.", 2);
    const { report } = await import("./report");
    try {
      const { summary, exitCode } = await report(values.out);
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      return exitCode;
    } catch (error) {
      return fail(`report ${printableError(error)}`, exitCodeFor(error));
    }
  }
  return fail(`unknown command.\n${usage}`, 2);
}

// Until the command says otherwise: a run that ends with work still unfinished is a failure.
process.exitCode = 1;
main(process.argv.slice(2)).then(code => { process.exitCode = code; }, () => fail("failed", 1));
