import { expectedFileBonds } from "./fileBonds";
import {
  READER_IDS, type AtomState, type DrawingRow, type KnownGap, type MeasurementGap, type PresentationGap, type PresentationKind,
  type ReaderAnswer, type ReaderId, type RowAnswers
} from "./types";

const TOKEN = /^(\d*)([A-Z][a-z]?|\*)(?:(H)(\d*))?(?:([+-])(\d*))?(•*)$/;

export function atomToken(atom: AtomState): string {
  const count = (value: number) => value === 1 ? "" : String(value);
  const charge = atom.charge ? `${atom.charge > 0 ? "+" : "-"}${count(Math.abs(atom.charge))}` : "";
  return `${atom.isotope || ""}${atom.element}${atom.hydrogens ? `H${count(atom.hydrogens)}` : ""}${charge}${"•".repeat(atom.radicals)}` +
    `${atom.written ?? ""}${atom.notStated && atom.element !== "*" ? "?" : ""}`;
}

export function expectedAtoms(row: DrawingRow): AtomState[] {
  return row.expected.slice(row.expected.indexOf(":") + 2).split(" ").map((token) => {
    const match = TOKEN.exec(token);
    if (!match) throw new Error(`Row "${row.id}" expects an unreadable atom "${token}".`);
    const [, isotope, element, h, hydrogens, sign, charge, dots] = match;
    return { element: element!, isotope: Number(isotope), hydrogens: h ? Number(hydrogens || 1) : 0,
      charge: sign ? Number(`${sign}${charge || 1}`) : 0, radicals: dots!.length };
  });
}

const recordText = (formula = "no formula", charge?: number, radicals?: number) =>
  `${formula}; charge ${charge ?? "?"}; radicals ${radicals ?? "?"}`;

export function answerText(answer: ReaderAnswer): string {
  const route = "route" in answer && answer.route ? `; route ${answer.route}` : "";
  const notices = answer.notices.length ? `; ${answer.notices.join(", ")}` : "";
  if (answer.kind === "record") return `${recordText(answer.formula, answer.charge, answer.radicals)}${notices}`;
  if (answer.kind !== "chemistry") return `${answer.kind}: ${answer.reason}${route}${notices}`;
  const total = (key: "charge" | "radicals") => answer.atoms.reduce((sum, atom) => sum + atom[key], 0) === answer[key]
    ? "" : `; total ${key} ${answer[key]}`;
  return `${answer.formula}: ${answer.atoms.map(atomToken).join(" ")}${answer.stereo ? `; ${answer.stereo}` : ""}` +
    `${total("charge")}${total("radicals")}${answer.valuesHidden ? "; user sees no values" : ""}${route}${notices}`;
}

/** What `reader` must answer. CDXML and CDX state a hydrogen count only where the drawing does; the canvas states no stereo name. */
export function expectedText(row: DrawingRow, reader: ReaderId): string {
  if (reader === "stored record") {
    const total = (key: "charge" | "radicals") => expectedAtoms(row).reduce((sum, atom) => sum + atom[key], 0);
    return recordText(row.expected.split(":")[0], total("charge"), total("radicals"));
  }
  const file = reader === "CDXML" || reader === "CDX";
  const atoms = expectedAtoms(row).map((atom, index) => ({ ...atom, notStated: file && !row.statedHydrogens?.includes(index) }));
  const route = reader === "Copy As SMILES" ? `; route ${row.smilesRoute ?? "RDKit"}` : "";
  return `${row.expected.split(":")[0]}: ${atoms.map(atomToken).join(" ")}${row.stereo && reader !== "canvas" ? `; ${row.stereo}` : ""}` +
    `${route}${row.warnings?.[reader] ? `; ${row.warnings[reader]}` : ""}`;
}

export interface Disagreement { readonly row: string; readonly reader: ReaderId; readonly answer: string; readonly expected: string }

export function disagreements(rows: readonly RowAnswers[]): Disagreement[] {
  return rows.flatMap(({ row, answers }) => READER_IDS.flatMap((reader) => {
    const answer = answerText(answers[reader]), expected = expectedText(row, reader);
    return answer === expected ? [] : [{ row: row.id, reader, answer, expected }];
  }));
}

function realDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

interface PresentationDisagreement {
  readonly row: string;
  readonly kind: PresentationKind;
}

const sameStrings = (one: readonly string[], other: readonly string[]) =>
  one.length === other.length && one.every((value, index) => value === other[index]);

export function assertAgreement(rows: readonly RowAnswers[], knownGaps: readonly KnownGap[], fileBondGaps: readonly KnownGap[] = [],
  presentationGaps: readonly PresentationGap[] = [], measurementGaps: readonly MeasurementGap[] = []): void {
  const failures: string[] = [], rowIds = new Set<string>(), gaps = new Map<string, KnownGap>(), fileGapKeys = new Set<string>();
  const currentFileBonds: Disagreement[] = [], currentPresentation: PresentationDisagreement[] = [];
  const key = (item: { row: string; reader: string }) => `${item.row} / ${item.reader}`;
  const presentationKey = (item: { row: string; kind: PresentationKind }) => `${item.row} / ${item.kind}`;
  for (const { row, answers, badges, unreadable, labelProblems } of rows) {
    if (rowIds.has(row.id)) failures.push(`Duplicate row: ${row.id}.`);
    rowIds.add(row.id);
    for (const [kind, name, actual, expected] of [["badges", "valence badges", badges, row.badges ?? []],
      ["unreadable", "unreadable labels", unreadable, row.unreadable ?? []],
      ["labels", "drawn label problems", labelProblems, []]] as const) {
      if (!sameStrings(actual, expected)) {
        const problem = { row: row.id, kind };
        currentPresentation.push(problem);
        const gap = presentationGaps.find((candidate) => presentationKey(candidate) === presentationKey(problem));
        if (!gap || !sameStrings(gap.answer, actual)) {
          failures.push(`${gap ? "Known presentation gap changed" : "New presentation disagreement"}: ${presentationKey(problem)}: ` +
            `${name} were ${JSON.stringify(actual)}; expected ${JSON.stringify(expected)}.`);
        }
      }
    }
    for (const reader of ["CDXML", "CDX"] as const) {
      const answer = answers[reader], actual = answer.kind === "chemistry" ? answer.bonds?.join(" ") : undefined;
      const expected = expectedFileBonds(row).join(" ");
      if (actual !== expected) {
        const problem = { row: row.id, reader, answer: actual ?? "no chemical answer", expected };
        currentFileBonds.push(problem);
        if (fileBondGaps.find((gap) => key(gap) === key(problem))?.answer !== problem.answer) {
          failures.push(`${row.id} / ${reader}: file bonds were ${actual}; expected ${expected}.`);
        }
      }
    }
  }
  for (const gap of knownGaps) {
    if (gaps.has(key(gap))) failures.push(`Duplicate known gap: ${key(gap)}.`);
    gaps.set(key(gap), gap);
  }
  for (const gap of fileBondGaps) {
    if (fileGapKeys.has(key(gap))) failures.push(`Duplicate known file-bond gap: ${key(gap)}.`);
    fileGapKeys.add(key(gap));
  }
  const presentationGapKeys = new Set<string>();
  for (const gap of presentationGaps) {
    if (presentationGapKeys.has(presentationKey(gap))) failures.push(`Duplicate known presentation gap: ${presentationKey(gap)}.`);
    presentationGapKeys.add(presentationKey(gap));
    if (!rowIds.has(gap.row)) failures.push(`Known presentation gap names unknown row: ${presentationKey(gap)}.`);
    if (!realDate(gap.date) || !gap.why.endsWith(".")) failures.push(`Known presentation gap lacks a real date or a reason: ${presentationKey(gap)}.`);
  }
  for (const gap of [...knownGaps, ...fileBondGaps]) {
    if (!rowIds.has(gap.row)) failures.push(`Known gap names unknown row: ${key(gap)}.`);
    if (!READER_IDS.includes(gap.reader)) failures.push(`Known gap names unknown reader: ${key(gap)}.`);
    if (!realDate(gap.date) || !gap.why.endsWith(".")) failures.push(`Known gap lacks a real date or a reason: ${key(gap)}.`);
  }
  for (const [index, gap] of measurementGaps.entries()) {
    if (!realDate(gap.date) || !gap.why.endsWith(".")) failures.push(`Measurement gap ${index + 1} lacks a real date or a reason.`);
  }
  const current = disagreements(rows);
  for (const problem of current) {
    const gap = gaps.get(key(problem));
    if (gap?.answer === problem.answer) continue;
    const { answers } = rows.find(({ row }) => row.id === problem.row)!;
    failures.push([`${gap ? "Known gap changed" : "New chemistry disagreement"}: ${key(problem)}`,
      `  answer today: ${problem.answer}`, `  expected:     ${problem.expected}`,
      ...(gap ? [`  recorded gap: ${gap.answer}`, `  recorded why (${gap.date}): ${gap.why}`] : []),
      ...READER_IDS.map((reader) => `    ${reader}: ${answerText(answers[reader])}`)].join("\n"));
  }
  for (const gap of knownGaps) {
    if (rowIds.has(gap.row) && !current.some((problem) => key(problem) === key(gap))) {
      failures.push(`Known gap no longer exists: ${key(gap)}; delete it.`);
    }
  }
  for (const gap of fileBondGaps) {
    if (rowIds.has(gap.row) && !currentFileBonds.some((problem) => key(problem) === key(gap))) {
      failures.push(`Known file-bond gap no longer exists: ${key(gap)}; delete it.`);
    }
  }
  for (const gap of presentationGaps) {
    if (rowIds.has(gap.row) && !currentPresentation.some((problem) => presentationKey(problem) === presentationKey(gap))) {
      failures.push(`Known presentation gap no longer exists: ${presentationKey(gap)}; delete it.`);
    }
  }
  if (failures.length > 0) throw new Error(failures.join("\n\n"));
}
