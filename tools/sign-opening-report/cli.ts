// Sign opening report. A REPORT tool: it changes no product behaviour and no input file.
//
//   node --import tsx tools/sign-opening-report/cli.ts collect --list <paths.txt> --out <dir> --decoder-root <checkout>
//   node --import tsx tools/sign-opening-report/cli.ts report --out <dir>
//
// PRIVACY: the inputs are someone's private drawings. Standard output carries counts only, and neither
// stream ever carries a file name, path, id, element, label, SMILES or coordinate, errors included.
import { parseArgs } from "node:util";
import type { DecoderChoice } from "./protocol";

const usage = `Usage:
  sign-opening-report collect --list <paths.txt> --out <dir> --decoder-root <checkout> [--decoder auto|app|cdx-compat] [--timeout-ms <ms>]
  sign-opening-report report --out <dir>
`;

/** Messages that name no path or content: the harness's output guards and this tool's usage errors. */
const printableMessages = new Set([
  "Output must not contain symlinks.",
  "Output must not contain hardlinked files.",
  "Output must not share an original's inode.",
  "List entries must be absolute paths without tabs or newlines.",
  "Output must be outside every original's directory.",
  "Output must not contain an original.",
  "Output must have a valid private index.",
  "The decoder checkout could not be loaded.",
  "--decoder-root must be an existing directory.",
  "--decoder must be auto, app or cdx-compat.",
  "--timeout-ms must be a positive whole number."
]);

const fail = (message: string, code: number): never => {
  process.stderr.write(`sign-opening-report: ${message}\n`);
  process.exit(code);
};

/** What may be printed about an error: a fixed message, or an errno-style code, never the error's own text. */
function printableError(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (printableMessages.has(message)) return message;
  const code = (error as NodeJS.ErrnoException)?.code;
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? `failed (${code})` : "failed";
}

async function main(argv: string[]): Promise<number> {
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
        decoder: { type: "string" }, "timeout-ms": { type: "string" }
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
    const timeoutMs = values["timeout-ms"] === undefined ? undefined : Number(values["timeout-ms"]);
    if (timeoutMs !== undefined && !(Number.isSafeInteger(timeoutMs) && timeoutMs > 0)) return fail("--timeout-ms must be a positive whole number.", 2);
    const { collect, UsageError } = await import("./collect");
    try {
      const { summary, exitCode } = await collect({ list: values.list, out: values.out, decoderRoot: values["decoder-root"], decoder, timeoutMs });
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      return exitCode;
    } catch (error) {
      return fail(`collect ${printableError(error)}`, error instanceof UsageError || printableMessages.has((error as Error)?.message) ? 2 : 1);
    }
  }
  if (command === "report") {
    if (!values.out || values.list || values["decoder-root"] || values.decoder || values["timeout-ms"]) {
      return fail(`report takes --out only.\n${usage}`, 2);
    }
    const { report } = await import("./report");
    try {
      const { summary, exitCode } = await report(values.out);
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      return exitCode;
    } catch (error) {
      return fail(`report ${printableError(error)}`, printableMessages.has((error as Error)?.message) ? 2 : 1);
    }
  }
  return fail(`unknown command.\n${usage}`, 2);
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; }, () => fail("failed", 1));
