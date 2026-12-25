// Where the picture of a tilted molecule reads as another molecule, for the (!) on the canvas. `readTiltedPicture` decides;
// this file only says when it is asked: a moment after the last change, never during a gesture, once per molecule object.
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import {
  drawsStereo, endedFlatDrawings, isTilted, readTiltedPicture, type OpenChemLibStereoReader, type TiltedPictureMark, type TiltedPictureReaders
} from "@chemdraft/document-workflow-core";
import { loadStereoEngine } from "./stereoReadout";
import { documentMolecules, readDrawnStereoOffThread, writtenWithDepth } from "./tiltedPictureReaders";

export interface TiltMarksReading {
  readonly marks: readonly TiltedPictureMark[];
  /** False while RDKit has not answered yet: the marks are those of the first reader. */
  readonly settled: boolean;
  /** How many of the two readers answered. When RDKit is the one that did not, the marks of the first reader stay. */
  readonly readers: number;
}

export const TILT_MARKS_DELAY_MS = 200;

const NO_MARKS: readonly TiltedPictureMark[] = [];
const lastMarks = new WeakMap<MoleculeObject, readonly TiltedPictureMark[]>();
/** The marks a molecule has been shown with, if it was read: for the commit guard. */
export const knownTiltMarks = (molecule: MoleculeObject): readonly TiltedPictureMark[] | undefined => lastMarks.get(molecule);
const NOTHING_TO_READ: TiltMarksReading = { marks: NO_MARKS, settled: true, readers: 2 };

/** A drawing no molfile can be written for. */
const UNREADABLE = { marks: NO_MARKS, readers: { rdkit: false, openChemLib: false } };

/** Both passes ask OpenChemLib about the same two drawings, on the thread that draws, so its answers are kept for the second. */
function askedOnce(engine: OpenChemLibStereoReader): OpenChemLibStereoReader {
  const kept = <T,>(ask: (molfile: string) => T) => {
    const answers = new Map<string, T>();
    return (molfile: string): T => {
      if (!answers.has(molfile)) answers.set(molfile, ask(molfile));
      return answers.get(molfile)!;
    };
  };
  let identity: { before: string; after: string; error?: unknown } | undefined;
  const { assertConstrainedLayoutIdentity: assertIdentity, perceiveUnrepresentableStereo } = engine;
  return {
    perceiveStereoCentersFromMolfile: kept(engine.perceiveStereoCentersFromMolfile),
    perceiveDoubleBondStereoFromMolfile: kept(engine.perceiveDoubleBondStereoFromMolfile),
    ...(perceiveUnrepresentableStereo ? { perceiveUnrepresentableStereo: kept(perceiveUnrepresentableStereo) } : {}),
    ...(assertIdentity ? { assertConstrainedLayoutIdentity: (before: string, after: string) => {
      if (identity?.before !== before || identity.after !== after) {
        identity = { before, after };
        try { assertIdentity(before, after); } catch (error) { identity.error = error; }
      }
      if (identity.error !== undefined) throw identity.error;
    } } : {})
  };
}

export interface TiltMarksOptions {
  /** Whether a gesture or a typed preview holds the drawing: nothing is read until it ends. */
  busy: () => boolean;
  loadOpenChemLib?: () => Promise<OpenChemLibStereoReader>;
  /** RDKit in its worker, which starts at the first call. */
  readRdkit?: NonNullable<TiltedPictureReaders["rdkit"]>;
  delayMs?: number;
}

export class TiltMarks {
  // By molecule object: an edit makes a new one, so an answer can never reach a later drawing, and undo finds the old one.
  private readonly readings = new WeakMap<MoleculeObject, TiltMarksReading>();
  private readonly listeners = new Set<() => void>();
  private wanted: ReadonlySet<MoleculeObject> = new Set();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readingFirst = false;
  private readingSecond = false;
  // What OpenChemLib said of a molecule, between the two passes. Held weakly, as the readings are.
  private readonly engines = new WeakMap<MoleculeObject, OpenChemLibStereoReader>();
  private rdkitAnswered = false;
  private revision = 0;

  constructor(private readonly options: TiltMarksOptions) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly version = (): number => this.revision;

  /** What is known of `molecule`; undefined while a tilted one has not been read. */
  readonly reading = (molecule: MoleculeObject): TiltMarksReading | undefined =>
    this.readings.get(molecule) ?? (isTilted(molecule) ? undefined : NOTHING_TO_READ);
  /** The marks to show. The same array until the molecule or the answer changes. */
  readonly marksOf = (molecule: MoleculeObject): readonly TiltedPictureMark[] => this.readings.get(molecule)?.marks ?? NO_MARKS;
  /** Whether RDKit is being waited for and has not answered in this window before, so that the wait can be long. */
  readonly startingRdkit = (molecule: MoleculeObject): boolean => !this.rdkitAnswered && this.readings.get(molecule)?.settled === false;

  /** The molecules on the page now. Those of an earlier call that are gone are not read any more. */
  watch(molecules: readonly MoleculeObject[]): void {
    this.wanted = new Set(molecules.filter((molecule) => isTilted(molecule) && !this.readings.get(molecule)?.settled));
    this.schedule();
  }

  dispose(): void {
    this.wanted = new Set();
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = this.wanted.size > 0
      ? setTimeout(() => { this.timer = undefined; void this.readFirst(); }, this.options.delayMs ?? TILT_MARKS_DELAY_MS) : undefined;
  }

  private keep(molecule: MoleculeObject, reading: TiltMarksReading): void {
    this.readings.set(molecule, reading);
    lastMarks.set(molecule, reading.marks);
    if (reading.settled) this.engines.delete(molecule);
    this.revision += 1;
    for (const listener of [...this.listeners]) listener();
  }

  /** Resolves when no gesture is held. */
  private async idle(): Promise<void> {
    while (this.wanted.size > 0 && this.options.busy()) await new Promise<void>((resolve) => { setTimeout(resolve, this.options.delayMs ?? TILT_MARKS_DELAY_MS); });
  }

  /** The first reader, on this thread. It never waits for RDKit, not even for an answer about an older drawing. */
  private async readFirst(): Promise<void> {
    if (this.readingFirst) return;
    this.readingFirst = true;
    try {
      for (const molecule of this.wanted) {
        await this.idle();
        if (!this.wanted.has(molecule) || this.readings.has(molecule)) continue;
        if (!drawsStereo(molecule)) { this.keep(molecule, NOTHING_TO_READ); continue; }
        const openChemLib = await this.openChemLibFor(molecule);
        const { marks, readers } = await readTiltedPicture(molecule, openChemLib ? { openChemLib } : {}).catch(() => UNREADABLE);
        if (this.wanted.has(molecule)) this.keep(molecule, { marks, settled: false, readers: Number(readers.openChemLib) });
      }
    } finally {
      this.readingFirst = false;
      // The drawing changed meanwhile, and its own timer found this pass still running.
      if (this.timer === undefined && [...this.wanted].some((molecule) => !this.readings.has(molecule))) this.schedule();
    }
    void this.readSecond();
  }

  /** RDKit in its worker, for one molecule at a time: whatever has a first reading and is still on the page. */
  private async readSecond(): Promise<void> {
    if (this.readingSecond) return;
    this.readingSecond = true;
    try {
      for (;;) {
        await this.idle();
        const molecule = [...this.wanted].find((candidate) => this.readings.get(candidate)?.settled === false);
        if (!molecule) return;
        const first = this.readings.get(molecule)!, openChemLib = await this.openChemLibFor(molecule);
        let cancelled = false;
        const { marks, readers } = await readTiltedPicture(molecule, { ...(openChemLib ? { openChemLib } : {}),
          rdkit: async (molfile, options) => {
            if (!this.wanted.has(molecule)) { cancelled = true; throw new Error("The drawing changed."); }
            return (this.options.readRdkit ?? readDrawnStereoOffThread)(molfile, options);
          } }).catch(() => UNREADABLE);
        await this.idle();
        // An answer for a drawing that is no longer on the page is thrown away, and so is a reading that was cut short
        // because the drawing left it for a moment: a cancelled preview is no failed reader, and it is read again.
        if (cancelled || !this.wanted.has(molecule)) continue;
        if (readers.rdkit) this.rdkitAnswered = true;
        this.keep(molecule, { marks: readers.rdkit ? marks : first.marks, settled: true, readers: Number(readers.rdkit) + Number(readers.openChemLib) });
      }
    } finally {
      this.readingSecond = false;
    }
  }

  private async openChemLibFor(molecule: MoleculeObject): Promise<OpenChemLibStereoReader | undefined> {
    const known = this.engines.get(molecule);
    if (known) return known;
    const engine = await (this.options.loadOpenChemLib ?? loadStereoEngine)().then(askedOnce, () => undefined);
    if (engine) this.engines.set(molecule, engine);
    return engine;
  }
}

/** The marks of the drawing on the page. The component renders again when they change. */
export function useTiltMarks(document: ChemDraftDocument, busy: () => boolean): TiltMarks {
  const [marks] = useState(() => new TiltMarks({ busy }));
  useSyncExternalStore(marks.subscribe, marks.version, marks.version);
  useEffect(() => { marks.watch(documentMolecules(document)); }, [marks, document]);
  useEffect(() => () => marks.dispose(), [marks]);
  return marks;
}

const count = (value: number, one: string, many: string): string => `${value} ${value === 1 ? one : many}`;
/** Status texts in a row, each ended by a mark. */
export const sentences = (...parts: readonly (string | undefined)[]): string => parts.filter((part) => part !== undefined && part !== "").map((part, index, all) =>
  index < all.length - 1 && !/[.!?…]$/.test(part!) ? `${part}.` : part).join(" ");

/** The note for a picture that not both readers have checked; none when they have, or while RDKit can still answer. */
export function missingReaderNote(reading: TiltMarksReading | undefined): string | undefined {
  if (!reading?.settled || reading.readers === 2) return undefined;
  return reading.readers === 1 ? "Only one of two readers checked how the picture reads." : "ChemDraft could not check how the picture reads.";
}

/** What the status line said when the molecules were tilted or saved, and what it says once their marks are known. */
export interface TiltStatus {
  readonly base: string;
  readonly kind: "tilted" | "saved";
  readonly molecules: readonly MoleculeObject[];
}

export function tiltStatusText({ base, kind, molecules }: TiltStatus, marks: Pick<TiltMarks, "marksOf" | "reading" | "startingRdkit">): string {
  // A saved file holds the depth of a molecule that came with depth, and other programs read that, not its picture.
  const places = molecules.reduce((sum, molecule) => {
    const marked = marks.marksOf(molecule).length;
    return marked === 0 || kind === "saved" && writtenWithDepth(molecule) ? sum : sum + marked;
  }, 0);
  // Said at every tilt of a molecule that not both readers can read, not once: no mark then means less.
  const note = kind === "tilted" ? molecules.map((molecule) => missingReaderNote(marks.reading(molecule))).find(Boolean) : undefined;
  if (places === 0) {
    return sentences(base, kind === "tilted" && molecules.some(marks.startingRdkit) ? "Checking how the picture reads…" : undefined, note);
  }
  return sentences(base, kind === "tilted" ? `The picture now reads differently at ${count(places, "place", "places")}; click a (!).`
    : `Other programs may read R/S or E/Z differently at ${count(places, "place", "places")}; click a (!).`, note);
}

/**
 * What the status line adds when an edit from `before` to `after` made the picture of a marked molecule the molecule: how
 * many centers and double bonds mean something else now. Clean Up, "Show the flat drawing again" and a tilt back also end
 * the tilt, but they move the atoms to the drawing the molecule means, so nothing changed for it.
 */
export function pictureIsMoleculeStatus(before: ChemDraftDocument, after: ChemDraftDocument, marksOf: TiltMarks["marksOf"]): string | undefined {
  if (before === after) return undefined;
  let centers = 0, doubleBonds = 0;
  const ended = endedFlatDrawings(before, after);
  for (const page of before.pages) {
    const now = (after.pages.find(({ id }) => id === page.id)?.objects ?? []).filter((object): object is MoleculeObject => object.type === "molecule");
    for (const molecule of page.objects) {
      if (molecule.type !== "molecule" || marksOf(molecule).length === 0) continue;
      const kept = keptPlaces(molecule, now, ended.some(({ pageId, objectId }) => pageId === page.id && objectId === molecule.id));
      if (!kept) continue;
      for (const mark of marksOf(molecule)) {
        const bond = "bondId" in mark ? molecule.bonds.find(({ id }) => id === mark.bondId) : undefined;
        if ("atomId" in mark ? kept(mark.atomId) : bond && kept(bond.fromAtomId) && kept(bond.toAtomId)) {
          if (bond) doubleBonds += 1; else centers += 1;
        }
      }
    }
  }
  if (centers + doubleBonds === 0) return undefined;
  const changed = [centers && count(centers, "center", "centers"), doubleBonds && count(doubleBonds, "double bond", "double bonds")].filter(Boolean);
  return `The picture is now the molecule: ${changed.join(" and ")} changed.`;
}

/** Which atoms of a tilted molecule are still drawn where its picture had them, in a molecule that is read from its picture. */
function keptPlaces(molecule: MoleculeObject, now: readonly MoleculeObject[], ended: boolean): ((atomId: string) => boolean) | undefined {
  const same = now.find(({ id }) => id === molecule.id);
  const onSpot = (a: { x: number; y: number }, b: { x: number; y: number }): boolean => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
  if (same) {
    if (!ended) return undefined;
    const atoms = new Map(same.atoms.map((atom) => [atom.id, atom]));
    return molecule.atoms.every((atom) => !atoms.has(atom.id) || onSpot(atom, atoms.get(atom.id)!)) ? (atomId) => atoms.has(atomId) : undefined;
  }
  // Joined to another molecule, which gives its atoms new ids.
  return now.some((other) => !isTilted(other) && molecule.atoms.every((atom) => other.atoms.some((candidate) => onSpot(atom, candidate))))
    ? () => true : undefined;
}
