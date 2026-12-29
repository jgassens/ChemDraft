import { vi } from "vitest";
import {
  atomImpliedRadicalCount, atomStatedHydrogenCount, elementSymbolForAtomicNumber, isDativeBond, moleculeToMolfileV3000,
  type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "@chemdraft/cdx-compat";
import type { ExportWarning } from "@chemdraft/export-engine";
import {
  atomDerivedHydrogenCount, nativeBondOrderResolution, nativeElementFromAtomLabel, nativeSingleHeavyElementLabelValence,
  planMoleculeAtomLabels
} from "@chemdraft/layout-engine";
import {
  expandNativeMoleculeLabelGroups, moleculeSmiles, nativeMoleculeExportWarnings, nativeMoleculeUnspellableLabels,
  nativeSingleBondGraphMetadata, nativeSingleBondGraphSmiles, plainDativeClipboardFallback, writeDativeClipboardSmiles
} from "@chemdraft/document-workflow-core";
import { computeSmilesAtomStates, computeStructureIdentifiers, type StructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import {
  analysisFacingStructure, copyAsMolfileForExport, copyAsSmiles, dativeFormulaDisagreement, nativeMoleculeInvalidAtomStates
} from "../../apps/desktop/src/documentWorkflow";
import { dativeClipboardEngines } from "../../apps/desktop/src/moleculeSmiles";
import { compositionFromRdkitJson, type RdkitJson } from "../../packages/rdkit-adapter/src/composition";
import type { RdkitMinimalModule } from "../../packages/rdkit-adapter/src/conformer";
import { parseSourceXml } from "../cdx-compat-harness/xml";
import { atomToken, expectedAtoms } from "./compare";
import { fileBondText } from "./fileBonds";
import { readRawCdx, type RawCdxElement } from "./rawCdx";
import type { AtomState, ChemicalAnswer, DrawingRow, NoAnswer, ReaderAnswer, RowAnswers, SmilesRoute } from "./types";

const commandSmiles = vi.hoisted(() => ({
  engine: [] as { input: string; smiles?: string }[],
  writers: [] as { smiles: string; route: "RDKit" | "native" | "stored" }[]
}));

vi.mock("../../apps/desktop/src/moleculeSmiles", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/desktop/src/moleculeSmiles")>();
  return {
    ...actual,
    loadStructureIdentifiers: async () => {
      const compute = await actual.loadStructureIdentifiers();
      return compute && (async (...args: Parameters<typeof compute>) => {
        const result = await compute(...args);
        commandSmiles.engine.push({ input: args[0], smiles: result?.smiles });
        return result;
      });
    },
    moleculeSmiles: async (...args: Parameters<typeof actual.moleculeSmiles>) => {
      const [drawn, index, warnings, compute, molfile, options] = args;
      let structureReads = 0, engineCalls = 0, firstEngineSmiles: string | undefined;
      const observedCompute = compute && (async (...computeArgs: Parameters<NonNullable<typeof compute>>) => {
        const result = await compute(...computeArgs);
        if (engineCalls++ === 0) {
          firstEngineSmiles = result?.smiles;
          structureReads = 0;
        }
        return result;
      });
      const observed = new Proxy(drawn, {
        get(target, property, receiver) {
          if (property === "structure") structureReads += 1;
          return Reflect.get(target, property, receiver) as unknown;
        }
      });
      const smiles = await actual.moleculeSmiles(observed, index, warnings, observedCompute, molfile, options);
      commandSmiles.writers.push({ smiles,
        route: firstEngineSmiles === smiles ? "RDKit" : structureReads > 1 ? "stored" : "native" });
      return smiles;
    }
  };
});

type Expanded = ReturnType<typeof expandNativeMoleculeLabelGroups>;
type Graph = { readonly atoms: readonly MoleculeAtom[]; readonly bonds: readonly MoleculeBond[] };

/** How many H, D and T atoms are bonded to each atom, by atom id. */
function drawnHydrogens({ atoms, bonds }: Graph): Map<string, number> {
  const hydrogens = new Set(atoms.filter((atom) => ["H", "D", "T"].includes(atom.element)).map((atom) => atom.id));
  const counts = new Map<string, number>();
  for (const { fromAtomId: from, toAtomId: to } of bonds) for (const [one, other] of [[from, to], [to, from]] as const) {
    if (hydrogens.has(other)) counts.set(one, (counts.get(one) ?? 0) + 1);
  }
  return counts;
}

/** The formula worked out again from the drawn atoms, and per atom the product's own counts, which it sums. */
function canvasAnswer(row: DrawingRow, { molecule: { atoms, bonds }, placeholderAtoms }: Expanded): ChemicalAnswer {
  const metadata = nativeSingleBondGraphMetadata(row.molecule.atoms, row.molecule.bonds);
  const resolution = nativeBondOrderResolution(atoms, bonds), drawn = drawnHydrogens({ atoms, bonds });
  const states = atoms.map((atom): AtomState => {
    const heavyHydrogen = atom.element === "D" ? 2 : atom.element === "T" ? 3 : undefined;
    const spelled = nativeSingleHeavyElementLabelValence(atom.element);
    const element = heavyHydrogen ? "H" : nativeElementFromAtomLabel(atom.element) ?? spelled?.element;
    const own = atom.labelLiteral ? spelled?.hydrogens
      : atomStatedHydrogenCount(atom, bonds) ?? atomDerivedHydrogenCount(atom, bonds, atoms, resolution);
    return { element: placeholderAtoms.has(atom.id) || !element ? "*" : element, isotope: heavyHydrogen ?? atom.isotope ?? 0,
      charge: atom.formalCharge, hydrogens: (own ?? 0) + (drawn.get(atom.id) ?? 0),
      radicals: (atom.markRadicals ?? 0) + atomImpliedRadicalCount(atom, resolution.bondsByAtom.get(atom.id) ?? []) };
  });
  return { kind: "chemistry", formula: metadata.formula ?? "no formula", charge: metadata.totalCharge ?? 0,
    radicals: metadata.radicalCount ?? 0, atoms: states, notices: [] };
}

/** The record stored with the molecule, which the canvas shows, read as it is: nothing is worked out again. */
function storedAnswer({ molecule: { chemistry } }: DrawingRow): ReaderAnswer {
  if (!chemistry) return { kind: "refused", reason: "no record is stored", notices: [] };
  return { kind: "record", formula: chemistry.formula, charge: chemistry.totalCharge, radicals: chemistry.radicalCount, notices: [] };
}

/** The atoms a molfile states, without coordinates: "N CHG=1 VAL=5". Any other text is itself what was written. */
function writtenAtoms(text: string): string {
  const v3000 = [...text.matchAll(/^M {2}V30 \d+ (\S+) [-\d.]+ [-\d.]+ [-\d.]+ \d+(.*)$/gm)]
    .map(([, element, rest]) => [element!, ...rest!.trim().split(/ +/).filter(Boolean).sort()].join(" "));
  if (v3000.length) return v3000.join("; ");
  const lines = text.split(/\r?\n/), counts = lines.findIndex((line) => line.trimEnd().endsWith("V2000"));
  if (counts < 0) return text;
  const atoms = lines.slice(counts + 1, counts + 1 + Number(lines[counts]!.slice(0, 3))).map((line) => {
    const valence = Number(line.slice(48, 51)), charge = Number(line.slice(36, 39));
    const inline = ({ 1: "CHG=3", 2: "CHG=2", 3: "CHG=1", 4: "RAD=2", 5: "CHG=-1", 6: "CHG=-2", 7: "CHG=-3" } as
      Record<number, string>)[charge];
    return { element: line.slice(31, 34).trim(),
      stated: [...(inline ? [inline] : []), ...(valence ? [`VAL=${valence === 15 ? -1 : valence}`] : [])] };
  });
  for (const line of lines) {
    const [, name, values] = /^M {2}(CHG|ISO|RAD) +\d+((?: +-?\d+)+)$/.exec(line) ?? [];
    const numbers = values?.trim().split(/ +/).map(Number) ?? [];
    for (let at = 0; at < numbers.length; at += 2) atoms[numbers[at]! - 1]!.stated.push(`${name}=${numbers[at + 1]}`);
  }
  return atoms.map(({ element, stated }) => [element, ...stated.sort()].join(" ")).join("; ");
}

export function writtenMolfile(text: string): string {
  if (!/^M {2}END$/m.test(text)) return writtenAtoms(text);
  const lines = text.split(/\r?\n/);
  if (lines.some((line) => line.trimEnd().endsWith("V3000"))) {
    const atomPlaces = new Map<string, number>(), bonds: string[] = [];
    let block: "ATOM" | "BOND" | undefined;
    for (const line of lines) {
      const marker = /^M {2}V30 (BEGIN|END) (ATOM|BOND)$/.exec(line);
      if (marker) { block = marker[1] === "BEGIN" ? marker[2] as "ATOM" | "BOND" : undefined; continue; }
      if (block === "ATOM") {
        const id = /^M {2}V30 (\d+) \S+ /.exec(line)?.[1];
        if (id) atomPlaces.set(id, atomPlaces.size + 1);
      } else if (block === "BOND") {
        const match = /^M {2}V30 \d+ (\S+) (\d+) (\d+)(.*)$/.exec(line);
        if (!match) throw new Error(`Unreadable V3000 bond line in the harness: ${line}`);
        const [, order, from, to, rest] = match;
        const ends = [atomPlaces.get(from!), atomPlaces.get(to!)];
        if (ends.some((end) => end === undefined)) throw new Error(`V3000 bond names an unknown atom: ${line}`);
        bonds.push(`${ends[0]}-${ends[1]}:${order}:${/ CFG=(\d+)/.exec(rest!)?.[1] ?? "0"}`);
      }
    }
    return `${writtenAtoms(text)}; bonds ${bonds.join(" ")}`;
  }
  const counts = lines.findIndex((line) => line.trimEnd().endsWith("V2000"));
  if (counts < 0) return `${writtenAtoms(text)}; bonds ${text}`;
  const first = counts + 1 + Number(lines[counts]!.slice(0, 3));
  const bonds = lines.slice(first, first + Number(lines[counts]!.slice(3, 6))).map((line) =>
    `${Number(line.slice(0, 3))}-${Number(line.slice(3, 6))}:${Number(line.slice(6, 9))}:${Number(line.slice(9, 12)) || 0}`);
  return `${writtenAtoms(text)}; bonds ${bonds.join(" ")}`;
}

/** RDKit's reading of `text`, whose atoms are in the order of `order` (indices of the drawing's atoms). */
async function engineAnswer(engine: RdkitMinimalModule, text: string, atomCount: number, notices: readonly string[],
  order?: readonly number[]): Promise<ChemicalAnswer | NoAnswer> {
  const states = await computeSmilesAtomStates(text);
  if (!states) return { kind: "unreadable", reason: writtenMolfile(text), notices };
  const read = engine.get_mol(text, JSON.stringify({ removeHs: false }))!;
  try {
    const composition = compositionFromRdkitJson(JSON.parse(read.get_json!()) as RdkitJson), smiles = read.get_smiles!();
    const byIndex = states.map((_state, index) => states[order ? order.indexOf(index) : index]);
    if (states.length !== atomCount || byIndex.some((state) => !state)) {
      return { kind: "unreadable", reason: `the atoms do not match the drawing: ${writtenMolfile(text)}`, notices };
    }
    return { kind: "chemistry", formula: composition.formula, charge: composition.formalCharge,
      radicals: composition.radicalElectronCount, notices, ...(/[@/\\]/.test(smiles) ? { stereo: smiles } : {}),
      atoms: byIndex.map((state) => ({ element: state.element, isotope: state.isotope, charge: state.formalCharge,
        radicals: state.nRad, hydrogens: state.hydrogenCount })) };
  } finally {
    read.delete();
  }
}

async function smilesAnswer(engine: RdkitMinimalModule, row: DrawingRow, { molecule }: Expanded, native: boolean): Promise<ReaderAnswer> {
  const { atoms, bonds } = row.molecule, warnings: ExportWarning[] = [], nativeWarnings: string[] = [], ids: string[] = [];
  let used: StructureIdentifiers | undefined;
  const nativeSmiles = nativeSingleBondGraphSmiles(atoms, bonds, nativeWarnings, ids);
  const compute = async (molfile: string, options?: Parameters<typeof computeStructureIdentifiers>[1]) =>
    used = await computeStructureIdentifiers(molfile, options);
  // The command has its own route for a dative bond: a verified arrow, else the plain-bond fallback.
  const dative = !native && bonds.some(isDativeBond);
  const arrow = dative
    ? await writeDativeClipboardSmiles(row.molecule, dativeClipboardEngines()).catch(() => undefined) : undefined;
  // The arrow writer names no atom order; RDKit's reading of the same drawing gives it where the text is the same.
  if (arrow) await compute(moleculeToMolfileV3000(row.molecule,
    { fromDocFrame: true, kekuleBondOrders: nativeBondOrderResolution(atoms, bonds).kekuleOrders }).contents, { includeAtomStates: true });
  const smiles = native ? nativeSmiles : arrow ? arrow.text : dative
    ? await plainDativeClipboardFallback(row.molecule, 0, warnings, compute, dativeClipboardEngines())
    : await moleculeSmiles(row.molecule, 0, warnings, compute, undefined, { document: row.document });
  // The command itself must give the same text and exactly the writer's warnings, in either direction.
  const engineStart = commandSmiles.engine.length, writerStart = commandSmiles.writers.length;
  const said: string[] = [], copied = native ? smiles : await copyAsSmiles(row.document, said);
  const commandEngines = commandSmiles.engine.slice(engineStart), commandWriters = commandSmiles.writers.slice(writerStart);
  let route: SmilesRoute | undefined;
  if (!native) {
    if (arrow) route = "arrow";
    else if (dative) route = commandEngines.some((call) => call.input.includes("V2000") && call.smiles === copied) ? "RDKit" : "native";
    else if (commandWriters.length === 1 && commandWriters[0]!.smiles === copied) route = commandWriters[0]!.route;
    else return { kind: "refused", reason: `the command's writer was not observed: ${commandWriters.length} calls`, notices: said };
  }
  const writerMessages = native ? [] : arrow ? [...nativeMoleculeExportWarnings(row.molecule).map((warning) => warning.message),
    ...(arrow.warn ? ["Some programs can't read the arrow in this SMILES."] : [])] : warnings.map((warning) => warning.message);
  const unmatched = [...said], missing = writerMessages.filter((message) => {
    const at = unmatched.indexOf(message);
    if (at < 0) return true;
    unmatched.splice(at, 1);
    return false;
  });
  if (copied !== smiles || missing.length || unmatched.length) {
    return { kind: "refused", reason: `the command gives ${copied}, its writer ${smiles}; missing warnings: ${missing.join(" | ")}; extra warnings: ${unmatched.join(" | ")}`,
      notices: said, route };
  }
  // RDKit's SMILES comes with RDKit's atom order; the native text, which is also the fallback, with the native one.
  const order = used?.smiles === smiles && used.smilesAtomOrder ? used.smilesAtomOrder
    : ids.map((id) => molecule.atoms.findIndex((atom) => atom.id === id));
  // The arrow route's warnings are words with no code; keep each in full.
  const answer = await engineAnswer(engine, smiles, molecule.atoms.length,
    native ? nativeWarnings : arrow ? said : warnings.map((warning) => warning.code), order);
  return route ? { ...answer, route } : answer;
}

/** Copy As MOL says its warnings in words; keep every valence diagnostic distinct. */
function molfileNotice(message: string): string {
  return message.startsWith("Atom label") ? "atom label"
    : message.startsWith("V2000 has no coordination bond type") ? "dative bond as single" : message;
}

async function molfileAnswer(engine: RdkitMinimalModule, row: DrawingRow, expanded: Expanded, flavor: "v2000" | "v3000"): Promise<ReaderAnswer> {
  const warnings: string[] = [];
  const contents = await copyAsMolfileForExport(row.document, flavor, warnings, computeStructureIdentifiers);
  if (contents === undefined) return { kind: "refused", reason: "nothing to copy", notices: warnings };
  return engineAnswer(engine, contents, expanded.molecule.atoms.length, warnings.map(molfileNotice));
}

async function analysisAnswer(engine: RdkitMinimalModule, row: DrawingRow, expanded: Expanded): Promise<ReaderAnswer> {
  const { structure, refusalReason, refusalCode } = analysisFacingStructure(row.molecule, row.document);
  if (refusalReason !== undefined || refusalCode !== undefined) {
    return { kind: "refused", reason: refusalReason ?? "no reason given", notices: refusalCode ? [refusalCode] : [] };
  }
  const answer = await engineAnswer(engine, structure, expanded.molecule.atoms.length, []);
  // The app then compares formulas and shows no values where they differ (MainWindow, runSelectionAnalysis).
  return answer.kind === "chemistry" && dativeFormulaDisagreement(row.molecule, answer.formula) ? { ...answer, valuesHidden: true } : answer;
}

const visibleText = (node: RawCdxElement): string => node.text + node.kids.map(visibleText).join("");

/** One drawn label or file text as an atom, by the plain reading of its letters; undefined where it is not one atom. */
function readLabel(text: string): AtomState | undefined {
  const [, mass, before, symbol, after, charge, sign] = /^(\d*)(H\d*)?([A-Z][a-z]?)(H\d*)?(?:(\d*)([+-]))?$/.exec(text) ?? [];
  if (!symbol) return undefined;
  const heavyHydrogen = symbol === "D" ? 2 : symbol === "T" ? 3 : undefined, h = before ?? after;
  return { element: heavyHydrogen ? "H" : symbol, isotope: heavyHydrogen ?? Number(mass), radicals: 0,
    charge: sign ? Number(`${sign}${charge || 1}`) : 0, hydrogens: h ? Number(h.slice(1) || 1) : 0 };
}

/** What an exported node says beyond its numbers, or undefined where its text spells the same atom. */
function writtenBeside(node: RawCdxElement, state: AtomState): string | undefined {
  const { Element: element, GenericNickname: nickname } = node.attrs, label = node.kids.find((kid) => kid.name === "t");
  const text = label && visibleText(label), read = text === undefined ? undefined : readLabel(text);
  const agrees = read && read.element === state.element && read.isotope === state.isotope && read.charge === state.charge &&
    read.hydrogens === state.hydrogens;
  // A nickname is a typed label: its letters and its text must say the atom's hydrogens too.
  const named = nickname === undefined ? undefined : readLabel(nickname);
  const typed = nickname === undefined || agrees && text!.startsWith(nickname) && named?.element === state.element &&
    [read.hydrogens, named.hydrogens].every((count) => count === state.hydrogens);
  if (state.element !== "*" && typed && (text === undefined || agrees)) return undefined;
  const all = [element === undefined ? "" : `Element=${element}`, nickname === undefined ? "" : `Nickname=${nickname}`, text ?? "no text"];
  return `{${all.filter(Boolean).join(" ")}}`;
}

function fileAnswer(engine: RdkitMinimalModule, row: DrawingRow, binary: boolean): ReaderAnswer {
  const exported = binary ? exportDocumentToCdx(row.document, { embedNativePayload: false })
    : exportDocumentToCdxml(row.document, { embedNativePayload: false });
  const root = "bytes" in exported ? readRawCdx(exported.bytes) : parseSourceXml(exported.contents);
  const fragments = root.kids.filter((node) => node.name === "page").flatMap((page) => page.kids.filter((node) => node.name === "fragment"));
  if (fragments.length !== 1) throw new Error(`Expected one exported molecule, found ${fragments.length}.`);
  const queue = [...fragments], nodes: RawCdxElement[] = [], bondElements: RawCdxElement[] = [], attachments = new Map<string, string>();
  for (const fragment of queue) {
    const bonds = fragment.kids.filter((node) => node.name === "b");
    bondElements.push(...bonds);
    for (const node of fragment.kids) {
      if (node.name !== "n" || node.attrs.NodeType === "ExternalConnectionPoint") continue;
      const nested = node.kids.find((kid) => kid.name === "fragment");
      if (!nested) { nodes.push(node); continue; }
      queue.push(nested);
      const point = nested.kids.find((kid) => kid.name === "n" && kid.attrs.NodeType === "ExternalConnectionPoint")?.attrs.id;
      const link = nested.kids.find((kid) => kid.name === "b" && (kid.attrs.B === point || kid.attrs.E === point));
      if (point && link) attachments.set(node.attrs.id!, link.attrs.B === point ? link.attrs.E! : link.attrs.B!);
    }
  }
  const atoms = nodes.map((node): MoleculeAtom => {
    const { id, Element: number, NodeType: type, NumHydrogens: hydrogens, Isotope: isotope, Radical: radical } = node.attrs;
    // Without a number a node is carbon, but a nickname only where it states the hydrogens of an atom.
    const element = number === undefined ? !type || hydrogens !== undefined || /^(Element|Unspecified)$/i.test(type) ? "C" : undefined
      : /^\d+$/.test(number) ? elementSymbolForAtomicNumber(Number(number)) : undefined;
    return { id: id!, element: element ?? "*", x: 0, y: 0, formalCharge: Number(node.attrs.Charge ?? 0),
      ...(isotope === undefined ? {} : { isotope: Number(isotope) }), ...(hydrogens === undefined ? {} : { hydrogenCount: Number(hydrogens) }),
      markRadicals: ({ Doublet: 1, Triplet: 2 } as Record<string, number>)[radical ?? ""] ?? 0 };
  });
  const orders: Record<string, MoleculeBond["order"]> = { "1": "single", "1.5": "aromatic", "2": "double", "3": "triple" };
  const ids = new Set(atoms.map((atom) => atom.id)), end = (id: string) => attachments.get(id) ?? id;
  const readBonds = bondElements.map((node, index) => {
    const dative = node.attrs.Order?.toLowerCase() === "dative";
    const bond: MoleculeBond = { id: `b${index}`, fromAtomId: end(node.attrs.B!), toAtomId: end(node.attrs.E!),
      order: dative ? "single" : orders[node.attrs.Order ?? "1"] ?? "unknown",
      ...(dative ? { display: { bondStyle: "dashed", dativeArrow: true } } : {}) };
    return { node, bond };
  }).filter(({ bond: { fromAtomId: from, toAtomId: to } }) => ids.has(from) && ids.has(to) && from !== to);
  const bonds = readBonds.map(({ bond }) => bond), indices = new Map(atoms.map((atom, index) => [atom.id, index + 1]));
  const fileBonds = readBonds.map(({ node, bond }) => fileBondText(indices.get(bond.fromAtomId)!, indices.get(bond.toAtomId)!,
    node.attrs.Order ?? "1", node.attrs.Display, node.attrs.Display2));
  const resolution = nativeBondOrderResolution(atoms, bonds), drawn = drawnHydrogens({ atoms, bonds });
  const states = atoms.map((atom, index): AtomState => {
    const state = { element: atom.element, isotope: atom.isotope ?? 0, charge: atom.formalCharge, radicals: atom.markRadicals ?? 0,
      hydrogens: (atom.hydrogenCount ?? atomDerivedHydrogenCount(atom, bonds, atoms, resolution) ?? 0) + (drawn.get(atom.id) ?? 0) };
    return { ...state, notStated: atom.hydrogenCount === undefined, written: writtenBeside(nodes[index]!, state) };
  });
  const metadata = nativeSingleBondGraphMetadata(atoms, bonds);
  let stereo: string | undefined;
  if (row.stereo) {
    // Only here the file is opened by the app: drawn stereochemistry means nothing without its coordinates.
    const opened = "bytes" in exported ? importCdx(exported.bytes) : openChemDraftPayload(exported.contents);
    const molecule = opened.document?.pages[0]?.objects.find((object) => object.type === "molecule");
    const read = molecule?.type === "molecule" ? engine.get_mol(analysisFacingStructure(molecule).structure) : null;
    stereo = read?.get_smiles?.() ?? "wedge not readable";
    read?.delete();
  }
  return { kind: "chemistry", formula: metadata.formula ?? "no formula", charge: metadata.totalCharge ?? 0,
    radicals: metadata.radicalCount ?? 0, atoms: states, bonds: fileBonds, stereo, notices: exported.warnings.map((warning) => warning.code) };
}

/** Every label the canvas draws must spell the expected atom, unless the row gives the text it draws instead. */
function labelProblems(row: DrawingRow): string[] {
  const plans = new Map(planMoleculeAtomLabels(row.molecule).map((plan) => [plan.atom.id, plan.label]));
  const expected = expectedAtoms(row), drawn = drawnHydrogens(row.molecule);
  const bonded = new Set(row.molecule.bonds.flatMap((bond) => [bond.fromAtomId, bond.toAtomId]));
  return row.molecule.atoms.flatMap((atom, index) => {
    const label = plans.get(atom.id), excepted = row.labels?.[atom.id], state = expected[index]!;
    // The label counts the atom's own hydrogens, and radicals are dots beside it.
    const want = atomToken({ ...state, hydrogens: state.hydrogens - (drawn.get(atom.id) ?? 0), radicals: 0 });
    const read = label === undefined ? undefined : readLabel(label);
    const right = label === undefined ? bonded.has(atom.id) && /^CH?\d*$/.test(want) : read !== undefined && atomToken(read) === want;
    return (excepted === undefined ? right : !right && label === excepted) ? []
      : [`${atom.id}: draws ${label ?? "no label"} for ${want}${excepted === undefined ? "" : `, the row says ${excepted}`}`];
  });
}

/** A writer that throws has refused this drawing, and must not hide the other rows. */
async function answered(read: () => ReaderAnswer | Promise<ReaderAnswer>): Promise<ReaderAnswer> {
  try {
    return await read();
  } catch (error) {
    return { kind: "refused", reason: error instanceof Error ? error.message : String(error), notices: [] };
  }
}

export function valenceBadges(molecule: MoleculeObject): string[] {
  return nativeMoleculeInvalidAtomStates(molecule)
    .filter((state) => !state.warningSuppressed).map((state) => `${state.atomId}: ${state.invalidReason}`);
}

export async function readRow(row: DrawingRow, engine: RdkitMinimalModule): Promise<RowAnswers> {
  const expanded = expandNativeMoleculeLabelGroups(row.molecule);
  return { row, badges: valenceBadges(row.molecule),
    unreadable: nativeMoleculeUnspellableLabels(row.molecule), labelProblems: labelProblems(row),
    answers: {
      canvas: canvasAnswer(row, expanded),
      "stored record": storedAnswer(row),
      "Copy As SMILES": await answered(() => smilesAnswer(engine, row, expanded, false)),
      "native SMILES": await answered(() => smilesAnswer(engine, row, expanded, true)),
      V2000: await answered(() => molfileAnswer(engine, row, expanded, "v2000")),
      V3000: await answered(() => molfileAnswer(engine, row, expanded, "v3000")),
      "analysis molfile": await answered(() => analysisAnswer(engine, row, expanded)),
      CDXML: await answered(() => fileAnswer(engine, row, false)),
      CDX: await answered(() => fileAnswer(engine, row, true))
    } };
}
