import { molfileWritableBonds, UnknownBondOrderError, type MoleculeObject } from "@chemdraft/chem-core";
// One static import. Each function here used to run its own `import("@tauri-apps/api/core")`, and
// the fire-and-forget one in logEngine3dDiagnostic overlapped a session start's; under Vitest's
// module mocker the overlapping import resolved to the real module, not the test's mock. The browser
// build loads this module too: `invoke` throws only when called, and every caller here handles that.
import { invoke } from "@tauri-apps/api/core";
import { moleculeBeforeTilt } from "@chemdraft/document-workflow-core";
import { overfilledSpelledLabels } from "./interaction/overfilledSpelledLabels";
import { serializeSpin3dStoredMolfile } from "./interaction/spin3dStereo";
import { withoutZincDativeBonds, zincDativeBonds } from "./model3d/zinc";
import { Engine3DProtocolVersion, type Engine3DCoordinate } from "@chemdraft/engine3d-api";
// The module host only: it imports no adapter, loader, glue or wasm. Those are reached only from
// the worker it starts (engine3dWasm/engine3dWorker.ts), so nothing heavy loads at startup.
import { createEngine3dModuleTransport, createEngine3dModuleWorker } from "./engine3dWasm/engine3dModuleHost";

export interface Engine3dSidecarStatus {
  available: boolean;
  protocolVersion: number;
  source: "bundled" | "missing" | string;
  bundledBinaryName: string;
  targetTriple: string;
  /** The shell was started with CHEMDRAFT_ENGINE3D_LOG=1 (see `logEngine3dDiagnostic`). */
  logEnabled?: boolean;
}

export interface Engine3dSidecarSessionOutput {
  processSessionId: string;
  stdoutLines: string[];
  stderr: string;
  exited: boolean;
  exitCode?: number;
  /**
   * The reply's number on its session handle, from 1 in the order its requests were dispatched, so a
   * caller with several out can tell the late reply to an earlier one.
   */
  seq?: number;
  /** The transport stopped waiting for the engine: a deadline passed, no reply came, and the session is over. */
  timedOut?: boolean;
  /**
   * How long the engine itself worked on the replies in `stdoutLines`, in milliseconds, measured where it
   * runs. Left out by a transport that cannot tell (then only the round trip is known).
   */
  engineMs?: number;
}

/** One running session on a transport. The caller keeps it, never a module-level map. */
export interface Engine3dSessionHandle {
  readonly processSessionId: string;
}

/**
 * How the app reaches the 3D engine: the WebAssembly module's transport
 * (`createDefaultEngine3dTransport`), one worker per session; a test may give its own.
 */
export interface Engine3dTransport {
  /**
   * `signal`, when given, abandons the session: a transport that can end it before the start answers
   * (the module's) does so as soon as the signal aborts, at any time until the session ends, and a
   * start still out then resolves with the ended session.
   */
  start(lines: string[], options: { tabId?: string; signal?: AbortSignal }): Promise<{ handle: Engine3dSessionHandle; output: Engine3dSidecarSessionOutput }>;
  send(handle: Engine3dSessionHandle, lines: string[]): Promise<Engine3dSidecarSessionOutput>;
  poll(handle: Engine3dSessionHandle): Promise<Engine3dSidecarSessionOutput>;
  stop(handle: Engine3dSessionHandle): Promise<Engine3dSidecarSessionOutput>;
  /**
   * True while a request is unanswered or held by the transport. A transport that replaces a held
   * updateDrag with a newer one changes the path the engine relaxes along, so the settled shape can
   * differ; that may happen only when a reply takes over 250 ms, and each replacement must be
   * counted in the diagnostic log.
   */
  busy(handle: Engine3dSessionHandle): boolean;
}

const Engine3dDeadlineMs = 12_000;

// Shell-wide, not document state: whether the shell's diagnostic is on, and the engine switches set
// in its environment, both from the last `engine3d_status` reply.
let engine3dDiagnosticsEnabled = false;
let engine3dShellSwitches: Record<string, string> = {};

/**
 * The engine switches the last status reply carried, verbatim: each new worker's `init` gets them, the default
 * transport's and a spare made ahead of its session (the 3D editing try-out's, `model3d/edit/spareEngine.ts`).
 */
export function engine3dSwitchesFromShell(): Record<string, string> {
  return { ...engine3dShellSwitches };
}

/**
 * The 3D engine's status, from the shell's `engine3d_status`: whether this build has it (the shell
 * reports it available on every target), the build target and the
 * diagnostic flag. The engine is the WebAssembly module built into the app. `undefined` without a
 * desktop shell (the browser build) or a usable reply.
 */
export async function readEngine3dSidecarStatus(): Promise<Engine3dSidecarStatus | undefined> {
  let reply: unknown;
  try {
    reply = await invoke<unknown>("engine3d_status");
  } catch {
    return undefined;
  }
  const shell = isRecord(reply) ? reply : undefined;
  engine3dDiagnosticsEnabled = shell?.logEnabled === true;
  engine3dShellSwitches = stringEntries(shell?.switches);
  if (!shell) return undefined;
  const targetTriple = typeof shell.targetTriple === "string" ? shell.targetTriple : "";
  const available = shell.available === true;
  return {
    available,
    protocolVersion: Engine3DProtocolVersion,
    source: available ? "bundled" : "missing",
    bundledBinaryName: "avogadro3d.wasm",
    targetTriple,
    logEnabled: shell.logEnabled === true
  };
}

/** The string-valued entries of a reply's record, values unchanged; anything else is left out. */
function stringEntries(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string")
  );
}

/**
 * The webview's half of the opt-in 3D engine diagnostic (CHEMDRAFT_ENGINE3D_LOG=1, read by the
 * shell): session phases and how each press on the 3D view was routed (rotate, pull, flatten or
 * ignored), so a tester's stderr shows whether input reached the view at all next to the shell's
 * protocol lines. A no-op unless the last status read reported the log enabled. The line travels on
 * the status command because the app's command set is fixed by its ACL (build.rs, capabilities).
 */
export function logEngine3dDiagnostic(line: string): void {
  if (!engine3dDiagnosticsEnabled) return;
  void (async () => {
    await invoke("engine3d_status", { diagnostic: line });
  })().catch(() => undefined);
}

/**
 * Why atoms can't be pulled in this build, or `undefined` when they can (or when there is no desktop
 * shell to ask). The current shell reports the engine available on every target; an
 * `available: false` reply (for example from an older shell) still gets this reason.
 */
export function engine3dSidecarDisabledReason(status: Engine3dSidecarStatus | undefined): string | undefined {
  if (!status || status.available) return undefined;
  const triple = status.targetTriple ?? "";
  const platform = triple.includes("linux") ? "Linux "
    : triple.includes("apple-darwin") ? "macOS "
      : triple.includes("windows") ? "Windows "
        : "";
  return `Pulling atoms isn't available in this ${platform}build yet`;
}

/**
 * The WebAssembly module's transport, the default: each session in a worker of its own running the
 * vendored module, its `init` carrying the engine switches set in the shell's environment (from the
 * last status read), logging through `logEngine3dDiagnostic` and stopping a session that does not
 * answer within 12 s; `env` replaces that source only where a spare worker made ahead must agree with it
 * (`model3d/edit/spareEngine.ts`). The worker factory's default is the literal
 * `new Worker(new URL("./engine3dWorker.ts", import.meta.url), { type: "module" })`
 * (`createEngine3dModuleWorker`), the one form Vite bundles a worker from.
 */
export function createDefaultEngine3dTransport(
  workerFactory: () => Worker = createEngine3dModuleWorker,
  env: () => Record<string, string> = engine3dSwitchesFromShell
): Engine3dTransport {
  return createEngine3dModuleTransport({
    workerFactory,
    log: logEngine3dDiagnostic,
    deadlineMs: Engine3dDeadlineMs,
    env
  });
}

/** The most atoms, and the most bonds, a molecule the 3D views send their engines may have. */
export const ENGINE3D_MOLFILE_MAX_COUNT = 999;

/**
 * Why `molecule` is too large for the 3D views, or undefined when it fits: the engine molfile is
 * V2000, whose counts line holds at most 999 atoms and 999 bonds. The views decline such a molecule
 * up front, before any stereo perception or embed starts, and say so with this text (the V2000
 * writer's own wording).
 * A V3000 molfile would carry it, but then numbered dummies are lost (RDKit's V3000 reader drops
 * `MASS=` on a "*"), so the conformer engine could again swap two typed groups at random, and an embed
 * that large is slow enough to look hung.
 */
export function engine3dMoleculeSizeLimitReason(molecule: Pick<MoleculeObject, "atoms" | "bonds">): string | undefined {
  const bondCount = molfileWritableBonds(molecule).length;
  if (molecule.atoms.length <= ENGINE3D_MOLFILE_MAX_COUNT && bondCount <= ENGINE3D_MOLFILE_MAX_COUNT) return undefined;
  return `V2000 supports at most ${ENGINE3D_MOLFILE_MAX_COUNT} atoms and ${ENGINE3D_MOLFILE_MAX_COUNT} bonds ` +
    `(got ${molecule.atoms.length} atoms, ${bondCount} bonds).`;
}

/**
 * The molfile the 3D views send their engines: Spin 3D's conformer request and speculative prefetch,
 * atom pulling, and the 3D Workshop's models. It is the storage spelling a flatten keeps
 * (`serializeSpin3dStoredMolfile`), so the 3D views read typed labels the way the flatten stores
 * them: a typed label naming one heavy element and its hydrogens ("OH", "NH2", "CH3") goes as that
 * element with an explicit valence; a group the live reading writes out as one atom ("Me") as that
 * atom; a label standing for a larger group ("Et", "Ph", "OMe"; a bonded typed "Ac", "Pr" or "Ts",
 * acetyl, propyl or tosyl there, never the element) as the dummy "*", with the writer's warning.
 * A one-element label whose hydrogens overfill its element as the molfile counts bonds
 * (`overfilledSpelledLabels`; a dative bond counts there) goes as "*" too, with its own warning,
 * rather than as an atom RDKit cannot read.
 *
 * Each dummy a typed label is sent as carries its label's number (`numberLabelDummies`), so two
 * different groups on one alkene carbon or stereocentre ("Et" and "OMe") are different ligands to the
 * conformer engine, as they are to the Spin 3D stereo check, and the embed keeps the drawn E/Z and R/S.
 *
 * One molfile atom per drawn atom, in drawn order: spelling and the dummy atom add no atom, so
 * molfile index i is molecule.atoms[i] and the conformer maps back unchanged. The same molecule
 * always gives the same text (the conformer worker caches by it). Unknown-order bonds are refused,
 * never written, and so is a molecule past 999 atoms or bonds (`engine3dMoleculeSizeLimitReason`):
 * the text is always V2000. A tilted molecule is written from the drawing before the tilt, which is what it means.
 *
 * Dative bonds to zinc are written as CTfile coordination bonds (type 9, donor first, zinc second), which RDKit reads
 * as dative, so a pyridine or amine N keeps its three bonds and its hydrogens: the molecule is written without them,
 * exactly as any other, and they are added at the end of the bond block. The engine's own input reads them as plain
 * bonds (`atomPullEngineInput`). Every other molecule's text is as it always was.
 */
export function serializeEngine3dMolfile(drawn: MoleculeObject, warnings?: string[]): string {
  const molecule = moleculeBeforeTilt(drawn);
  const unknownBondIds = molecule.bonds.filter((bond) => bond.order === "unknown").map((bond) => bond.id);
  if (unknownBondIds.length > 0) throw new UnknownBondOrderError(unknownBondIds);
  const tooLarge = engine3dMoleculeSizeLimitReason(molecule);
  if (tooLarge) throw new Error(tooLarge);
  const bare = withoutZincDativeBonds(molecule);
  return bare === molecule ? engine3dMolfileText(molecule, warnings)
    : withCoordinationBonds(molecule, engine3dMolfileText(bare, warnings));
}

/** The molfile of `molecule` as the 3D views write it, once the checks above have passed. */
function engine3dMolfileText(molecule: MoleculeObject, warnings?: string[]): string {
  const overfilled = overfilledSpelledLabels(molecule);
  if (overfilled.size === 0) return numberLabelDummies(molecule, serializeSpin3dStoredMolfile(molecule, warnings));
  warnings?.push(...overfilled.values());
  // Element, charge, isotope and radical record stay as drawn; only the symbol becomes the dummy
  // atom, and its stated count goes with the label it belonged to.
  const sent: MoleculeObject = {
    ...molecule,
    atoms: molecule.atoms.map((atom) => overfilled.has(atom.id) ? { ...atom, element: "*", hydrogenCount: undefined } : atom)
  };
  return numberLabelDummies(molecule, serializeSpin3dStoredMolfile(sent, warnings));
}

/** `molfile` (written for `molecule` without its dative bonds to zinc) with those bonds added as type 9, the counts line updated. */
function withCoordinationBonds(molecule: MoleculeObject, molfile: string): string {
  const lines = molfile.split("\n");
  const atomCount = Number(lines[3]?.slice(0, 3));
  const bondCount = Number(lines[3]?.slice(3, 6));
  if (!lines[3]?.endsWith(" V2000") || atomCount !== molecule.atoms.length) throw new Error("the 3D molfile doesn't list the drawn atoms");
  const indexById = new Map(molecule.atoms.map((atom, index) => [atom.id, index + 1]));
  const n3 = (value: number) => String(value).padStart(3);
  const added = zincDativeBonds(molecule).map(({ donorAtomId, zincAtomId }) =>
    `${n3(indexById.get(donorAtomId)!)}${n3(indexById.get(zincAtomId)!)}  9  0  0  0  0`);
  const bondEnd = 4 + atomCount + bondCount;
  return [
    ...lines.slice(0, 3),
    `${lines[3].slice(0, 3)}${n3(bondCount + added.length)}${lines[3].slice(6)}`,
    ...lines.slice(4, bondEnd),
    ...added,
    ...lines.slice(bondEnd)
  ].join("\n");
}

/**
 * `molfile` (written for `molecule`, one atom line per drawn atom) with each dummy atom ("*") that
 * stands for a typed label numbered in its mass field (`M  ISO`), as RDKit numbers R-group dummies
 * ([1*], [2*]): one number per distinct label, keyed by everything a reading of the label could tell
 * apart (its text, isotope, charge, radicals and stated hydrogens), so the same label always has the
 * same number and different labels never share one.
 *
 * Why: the Spin 3D stereo check reads the drawing with each group written out
 * (`Spin3dStereoReference`), so "Et" beside "OMe" on an alkene carbon is an E/Z it holds the 3D view
 * to. Sent as two bare "*", the conformer engine saw two identical ligands there, no E/Z, and placed
 * them either way round: the open check then refused about half of all embeds at random. Numbered,
 * RDKit ranks them apart as the check does, reads the drawn E/Z or R/S from the 2D coordinates, and
 * ETKDG keeps it. Two typed "Et" share a number and stay one ligand, as the check reads them. A
 * number can only add a distinction the 2D drawing already fixes, never remove one.
 *
 * A "*" drawn as such names no group and keeps its own mass field; numbers skip any mass a drawn "*"
 * carries, so a label never reads as a drawn dummy. Only a molfile with dummies of two or more kinds
 * (distinct labels, or a label beside a drawn "*") changes: a number breaks ties between dummies
 * only, so with one kind every dummy already reads alike and the text stays as written. Besides the
 * conformer engine, only the engine's session reads the number, to tell ligands apart when it
 * holds stereochemistry (engine3d_session.cpp); the stored structure is `serializeSpin3dStoredMolfile`
 * itself, and CIP perception spells its own file.
 *
 * Limits, both measured: RDKit's ETKDG embeds no conformer for a stereocentre whose three heavy
 * ligands are all such dummies (a CH carrying typed Et, OMe and Ph); the conformer worker then falls
 * back to OpenChemLib, which keeps the drawn hand, as it does for any structure RDKit cannot embed.
 * And RDKit's V3000 reader drops `MASS=` on a "*", so numbering needs V2000: a molecule past 999
 * atoms or bonds, which only V3000 could carry, is refused before it gets here
 * (`engine3dMoleculeSizeLimitReason`), and any other molfile is left as written.
 */
function numberLabelDummies(molecule: MoleculeObject, molfile: string): string {
  const lines = molfile.split("\n");
  // V2000 only (see above); its atom block is lines 4.. in drawn order.
  if (!lines[3]?.endsWith(" V2000") || Number(lines[3].slice(0, 3)) !== molecule.atoms.length) return molfile;
  const symbolAt = (atomIndex: number) => lines[4 + atomIndex]!.slice(31, 34).trim();
  const drawnDummyMasses = new Set(molecule.atoms.flatMap((atom) => atom.element.trim() === "*" && atom.isotope !== undefined ? [atom.isotope] : []));
  const dummyLabels = molecule.atoms.flatMap((atom, atomIndex) =>
    symbolAt(atomIndex) === "*" && atom.element.trim() !== "*" ? [atomIndex] : []);
  const numbered = molfileLabelNumbers(molecule, dummyLabels, drawnDummyMasses);
  const drawnDummy = molecule.atoms.some((atom, atomIndex) => atom.element.trim() === "*" && symbolAt(atomIndex) === "*");
  if (new Set(numbered.values()).size + (drawnDummy ? 1 : 0) < 2) return molfile;
  return withMolfileMasses(molfile, numbered);
}

/**
 * A mass number for each atom of `atomIndices`: the same for the same label, different for different
 * ones, none of them in `taken`. A label is its text, isotope, charge, radicals and stated hydrogens.
 */
export function molfileLabelNumbers(
  molecule: MoleculeObject, atomIndices: readonly number[], taken: ReadonlySet<number>
): Map<number, number> {
  const numberByLabel = new Map<string, number>();
  const numbered = new Map<number, number>();
  let next = 1;
  for (const atomIndex of atomIndices) {
    const atom = molecule.atoms[atomIndex]!;
    const label = JSON.stringify([atom.element.trim(), atom.isotope ?? null, atom.formalCharge, atom.markRadicals ?? 0,
      atom.hydrogenCount ?? null]);
    let number = numberByLabel.get(label);
    if (number === undefined) {
      while (taken.has(next)) next++;
      number = next++;
      numberByLabel.set(label, number);
    }
    numbered.set(atomIndex, number);
  }
  return numbered;
}

/** A V2000 `molfile` with `masses` (by atom index) in its `M  ISO` block, its other entries kept. */
export function withMolfileMasses(molfile: string, masses: ReadonlyMap<number, number>): string {
  if (masses.size === 0) return molfile;
  const lines = molfile.split("\n");
  // The mass of every atom, the writer's own `M  ISO` entries kept, rewritten as one block.
  const all = new Map<number, number>();
  const isotopeLines = lines.flatMap((line, index) => line.startsWith("M  ISO") ? [index] : []);
  for (const index of isotopeLines) {
    const line = lines[index]!;
    const count = Number(line.slice(6, 9));
    for (let pair = 0; pair < count; pair++) {
      const at = 9 + pair * 8;
      all.set(Number(line.slice(at, at + 4)), Number(line.slice(at + 4, at + 8)));
    }
  }
  for (const [atomIndex, mass] of masses) all.set(atomIndex + 1, mass);
  const entries = [...all].sort(([a], [b]) => a - b);
  const block: string[] = [];
  for (let start = 0; start < entries.length; start += 8) {
    const chunk = entries.slice(start, start + 8);
    block.push(`M  ISO${String(chunk.length).padStart(3)}${chunk.map(([atom, mass]) =>
      `${String(atom).padStart(4)}${String(mass).padStart(4)}`).join("")}`);
  }
  const insertAt = isotopeLines[0] ?? lines.indexOf("M  END");
  if (insertAt < 0) return molfile;
  const kept = lines.filter((_, index) => !isotopeLines.includes(index));
  // Every line removed sits at or after `insertAt`, so it is the same place in `kept`.
  kept.splice(insertAt, 0, ...block);
  return kept.join("\n");
}

export function engine3dCoordsInAtomOrder(
  ids: readonly string[], coords: Readonly<Record<string, Engine3DCoordinate>>
): Float64Array | undefined {
  const result = new Float64Array(ids.length * 3);
  for (const [i, id] of ids.entries()) {
    const point = coords[id];
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) return undefined;
    result.set([point.x, point.y, point.z], i * 3);
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
