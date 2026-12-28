/**
 * The Bond tool on a live 3D model, a try-out behind a switch (`shouldEnableEdit3dTryout`). A click on an atom adds a
 * carbon (`growCarbon`), a drag moves the atom (`moveAtom`), and a drag let go while snapped onto another atom closes
 * a ring (`closeRing`). Until one guarded commit stores structure, drawing and 3D record as one Undo step, all of it
 * is picture, drawn through the camera held at the press so that what the edit does not move stays put on the
 * screen. An edit belongs to the document as it was at its press: Esc, Undo, another tool or any other change of the
 * document but the edit's own commit drops what is held, running or queued (`ticket`, `documentChanged`).
 */
import {
  attachModel3d, model3dDrawingCenter, moleculeBeforeTilt, readModel3d, withoutModel3d, type ChemDraftDocument, type Model3dRecordV1,
  type MoleculeObject
} from "@chemdraft/chem-core";
import type { Model3DLayout, Model3DProjection } from "@chemdraft/layout-engine/model3d";
import { moveDocumentObject } from "../../documentWorkflow";
import { layoutLiveRecord, liveFrameRecord, liveTopology, recordCoords, type LiveShape, type LiveTopology } from "../liveFrame";
import { pageVectorInMoleculeFrame, smootherstep, type LivePoint } from "../liveGeometry";
import { sameRecord, type LiveModel3dAtRest, type LiveModel3dEditHost, type LiveModel3dEditor, type LiveModel3dPointer } from "../liveModel";
import type { LiveModel3dEditMarks } from "../livePaint";
import { closeRing, nearestHydrogens, ringPartnerRefusal } from "./closeRing";
import { declaredChange, type DeclaredChange } from "./declaredChange";
import { messageOf, whole, type EditShape, type EditTools } from "./editEngine";
import { onlyExchanged, referredIn } from "./exchange";
import { add, at, bondLength, norm, sub, unit, type Vec3 } from "./geometry";
import { defaultGrowPlace, growCarbon, NO_ROOM_ON_PAGE, pastPage } from "./growCarbon";
import { cameraProjection, frozenLayout, holdCamera, type EditCamera } from "./liveEditView";
import { asStatusSentence, editStatus, GROWN_NOTE, type EditWordsKind } from "./editWords";
import { moveAtom } from "./moveAtom";
import { snap, SNAP_ON_PX, type SnapState } from "./snap";

/** Screen pixels a press may wander and still be a click, as in the flat drawing. */
export const EDIT_CLICK_PX = 6;
const SNAP_MS = 100;
const SNAP_UNSEEN = "The ring was not closed: hold the atom over the other one until it snaps, then let go.";
const BACK_MS = 200;
/** A click this near the middle of an atom (a part of its drawn radius) takes its default place. */
const NEAR_MIDDLE = 0.4;

export type EditKind = "grow" | "move" | "close";

export interface LiveEditOptions {
  tools: EditTools;
  /** The tab's document now, as the window holds it (a commit or Undo shows here at once). */
  document(): ChemDraftDocument;
  /** The window's guarded commit; `check` throws for a final document that must not be stored. False when refused. */
  commit(update: (current: ChemDraftDocument) => ChemDraftDocument, label: string, structure: boolean,
    check: (final: ChemDraftDocument) => void): boolean;
  timeLimitMs?: number;
  /** Milliseconds from the click or release to the first frame showing the edit, and to its commit. */
  measured?(kind: EditKind, times: { firstFrame?: number; commit: number }): void;
}

/** What is drawn in place of the model: a shape of `molecule` through the camera held at the press. */
interface Picture {
  rest: LiveModel3dAtRest;
  camera: EditCamera;
  molecule: MoleculeObject;
  topology: LiveTopology;
  shape: LiveShape;
  /** Easing back to `shape` from these coordinates (record order). */
  back?: { from: Float64Array; start: number };
}

interface Job { kind: EditKind; ticket: number; abort: AbortController; molecule: MoleculeObject; document: ChemDraftDocument; started: number; firstFrame?: number; framed: boolean }
/** What a hydrogen's index means: the drawn atoms in order, and the atom of each added hydrogen. */
interface Numbering { atoms: readonly string[]; parents: readonly number[] }
/**
 * A click, by name: the atom, and the added hydrogen whose place it takes (by its index in the numbering `on` of the
 * shape it was made on, which only a landed edit changes, `renumber`; the atom's default place when left out); or a
 * press on record atom `atom` made while the model moved, read once it is still.
 */
type Named = { atomId: string; hydrogen?: number; on: Numbering };
type Click = Named | { atom: number };
interface Drag {
  picture: Picture; projection: Model3DProjection; index: number; moving: number[]; depth: number; from: Vec3; grab: LivePoint;
  others: { index: number; x: number; y: number }[]; possible: Map<number, string | undefined>; snap: SnapState;
  /** The atom whose refusal the status line says now. */
  told?: number;
  follow: Vec3; anim?: { from: Vec3; start: number };
  /** The side of the snap target the held atom takes, from where it was followed to when it snapped. */
  snapDir?: Vec3;
  /**
   * The two hydrogens that leave for the snap, worked out once when it snaps, with the held atom in its snapped place:
   * the pair lit and the pair the ring closes with, at any moment of the ease onto it.
   */
  snapPair?: [number, number];
  /** The snap target drawn in a frame since the snap last changed: only a snap that was seen closes a ring. */
  shownSnap?: number;
}
/**
 * `atom`: what the press hit, read in what was painted: a drawn atom by id, or one of the hydrogens; record atom
 * `atom` where no model could be read, read when used.
 */
interface Held { pointerId: number; press: LivePoint; latest: LivePoint; atom: { atomId: string } | { hydrogen: true } | { atom: number }; click?: Click; dragged: boolean; drag?: Drag | string }
/** A commit waiting for `record` to come back in the molecule `id`; `document`: the window's right after the commit. */
interface Waiting { record: Model3dRecordV1; id: string; document?: ChemDraftDocument; follow: (click: Click) => Click }
interface View { molecule: MoleculeObject; topology: LiveTopology; shape: LiveShape; layout: Model3DLayout; projection: Model3DProjection }

const live = (shape: EditShape): LiveShape => ({ drawn: shape.drawn, hydrogens: shape.hydrogens, hydrogenParents: shape.hydrogenParents, hiddenHydrogens: [] });
const edit = ({ drawn, hydrogens, hydrogenParents }: LiveShape): EditShape => ({ drawn, hydrogens, hydrogenParents });
/** The model at rest that `picture` stands on, as a picture. */
const under = ({ rest, camera }: Picture): Picture => ({ rest, camera, molecule: rest.molecule, topology: rest.topology, shape: rest.shape });
const point = (v: Vec3) => ({ x: v[0], y: v[1], z: v[2] });
const own = (shape: LiveShape, index: number) => shape.hydrogenParents.flatMap((parent, h) => parent === index ? [h] : []);
const numbering = (molecule: MoleculeObject, shape: { hydrogenParents: readonly number[] }): Numbering =>
  ({ atoms: molecule.atoms.map(atom => atom.id), parents: shape.hydrogenParents });
const sameNumbering = (a: Numbering, b: Numbering) => a.atoms.length === b.atoms.length && a.parents.length === b.parents.length &&
  a.atoms.every((id, i) => id === b.atoms[i]) && a.parents.every((parent, h) => parent === b.parents[h]);

export class LiveEdit3d implements LiveModel3dEditor {
  private ticket = 0;
  private held?: Held;
  private hovered?: LiveModel3dPointer;
  private picture?: Picture;
  private job?: Job;
  /** Committed, and waiting for its record to come back in the molecule. */
  private waiting?: Waiting;
  /** The document the edits held, running and queued belong to: the one at the press, or the one an edit stored. */
  private base?: ChemDraftDocument;
  private queue: Click[] = [];
  private seen?: { layout: Model3DLayout; view?: View };
  /**
   * What was painted last, which a press hits in until the next paint: the picture (none: the model's own), and the
   * renumbering of an edit that landed since.
   */
  private painted?: { layout: Model3DLayout; picture?: Picture; follow?: (click: Click) => Click };
  /**
   * The status line's count of writes (`statusSerial`) right after this editor said a refusal: an edit that lands with
   * nothing to say clears it, if nothing was written since.
   */
  private told?: { serial: number | undefined };

  private disposed = false;

  constructor(private readonly host: LiveModel3dEditHost, private readonly options: LiveEditOptions) {
    // The editor appeared on a model: a spare engine may be made after the frame, for the first edit.
    this.wantSpare();
  }

  press(pointer: LiveModel3dPointer, atom: number): boolean {
    // A new edit belongs to the document as it is now; one pressed while another runs comes after that one's commit.
    if (!this.busy()) this.base = this.options.document();
    // A settle on the screen stops here, so that the press reads the shape as it is drawn now and a drag starts from it.
    this.host.stopSettling();
    // The atom hit in what was painted, read in it: an edit started or landed since is not on the screen yet.
    const view = this.paintedView();
    const click = view && this.clickOf(view, atom, pointer);
    const engine = view?.topology.engineAtom[atom];
    // Read in a numbering before a landed edit, it follows into the new one.
    const follow = this.waiting?.follow ?? this.painted?.follow;
    this.held = { pointerId: pointer.pointerId, press: pointer, latest: pointer, dragged: false,
      atom: !view || engine === undefined ? { atom } : engine < view.topology.drawnCount ? { atomId: view.molecule.atoms[engine]!.id } : { hydrogen: true },
      ...(click ? { click: follow ? follow(click) : click } : {}) };
    return true;
  }

  move(pointer: LiveModel3dPointer): void {
    const held = this.held;
    if (!held) return;
    held.latest = pointer;
    if (!held.dragged && Math.hypot(pointer.x - held.press.x, pointer.y - held.press.y) / this.host.px() < EDIT_CLICK_PX) return;
    if (!held.dragged) {
      held.dragged = true;
      held.drag = this.startDrag(held);
    }
    if (typeof held.drag === "object") this.follow(held.drag, pointer);
  }

  release(lost: boolean): void {
    const held = this.held;
    this.held = undefined;
    if (!held) return;
    const drag = held.drag;
    if (lost) {
      if (typeof drag === "object") this.picture = undefined;
    } else if (!held.dragged) {
      // A press while the model moves waits for it to be still, as a click behind an edit waits for that one.
      const click = held.click ?? ("atom" in held.atom && this.whyNoView() === STILL_MOVING ? held.atom : undefined);
      if (click) {
        this.queue.push(click);
        this.next();
      } else {
        this.say(editStatus("grow", this.whyNoView()));
      }
    } else if (typeof drag === "string") {
      this.say(drag);
    } else if (drag) {
      const { offset } = this.offsetAt(drag, this.host.clock());
      drag.picture.shape = moved(drag.picture.shape, drag.moving, offset);
      if (drag.snap.target === undefined) this.moveTo(drag, add(drag.from, drag.follow));
      else if (drag.shownSnap === drag.snap.target) this.close(drag);
      // A snap first made by the release itself was never seen: nothing is bonded, and the atom goes back.
      else this.refuse(undefined, SNAP_UNSEEN, true);
    }
    this.host.redraw();
  }

  cancel(): boolean {
    const had = this.held !== undefined || this.job !== undefined || this.queue.length > 0 || (this.picture !== undefined && !this.waiting);
    this.ticket += 1;
    this.job?.abort.abort();
    this.job = undefined;
    this.held = undefined;
    this.queue = [];
    if (!this.waiting) this.picture = undefined;
    this.host.redraw();
    this.wantSpare();
    return had;
  }

  documentChanged(): void {
    const document = this.options.document();
    const waiting = this.waiting;
    if (waiting) {
      // Still committing: what the commit stored is judged right after it.
      if (!waiting.document) return;
      if (document === waiting.document) {
        this.base = document;
        return;
      }
      // An Undo (or anything else) came before the record was back in the molecule: it never will be.
      this.giveUp();
      return;
    }
    if (document === this.base) return;
    // Undo, Esc or any other change: what is held, running or queued was meant for the document before. No words.
    if (this.held || this.busy()) this.cancel();
  }

  hover(pointer: LiveModel3dPointer | undefined): void {
    this.hovered = pointer;
    // Pointing at the model may bring back a spare gone after a minute without an edit.
    if (pointer) this.wantSpare();
  }

  moleculeChanged(landed: boolean): void {
    const waiting = this.waiting;
    if (waiting) {
      this.waiting = undefined;
      if (!landed) this.host.land(undefined);
      // Until the next paint a press hits what was painted: the picture going now, or the model under it, as it was.
      const { painted, picture } = this;
      if (landed && painted) {
        this.painted = { ...painted, follow: waiting.follow, ...(!painted.picture && picture ? { picture: under(picture) } : {}) };
      }
      this.picture = undefined;
    }
    if (landed) {
      // The next queued click starts from what this edit stored.
      this.base = waiting?.document ?? this.options.document();
      this.next();
    } else {
      this.cancel();
    }
    this.wantSpare();
  }

  dispose(): void {
    this.disposed = true;
    this.options.tools.spare?.end();
    this.cancel();
    if (this.waiting) this.host.land(undefined);
    this.waiting = undefined;
    this.picture = undefined;
    this.base = undefined;
  }

  frame(now: number): { layout: Model3DLayout; moving: boolean } | undefined {
    // A click waiting for the model to be still: it is now. Not inside the frame being drawn.
    if (this.queue.length && !this.job && !this.waiting && this.host.atRest()) queueMicrotask(() => this.next());
    const picture = this.picture;
    if (!picture) return undefined;
    let moving = false;
    let shape = picture.shape;
    const drag = this.held?.drag;
    if (typeof drag === "object" && drag.picture === picture) {
      const at = this.offsetAt(drag, now);
      shape = moved(shape, drag.moving, at.offset);
      moving = at.moving;
      drag.shownSnap = drag.snap.target;
    }
    let coords = recordCoords(shape, picture.topology);
    if (picture.back) {
      const k = this.host.reducedMotion() ? 1 : smootherstep((now - picture.back.start) / BACK_MS);
      if (k >= 1) {
        this.picture = undefined;
        return undefined;
      }
      const from = picture.back.from;
      coords = coords.map((value, i) => value + (1 - k) * (from[i]! - value));
      moving = true;
    }
    const layout = layoutOf(picture, coords);
    this.painted = { layout, picture: { ...picture, shape } };
    const job = this.job;
    if (job && !job.framed && picture.molecule !== job.molecule) {
      job.framed = true;
      job.firstFrame = performance.now() - job.started;
    }
    return { layout, moving };
  }

  marks(layout: Model3DLayout): LiveModel3dEditMarks | undefined {
    // Every paint comes here: one `frame` gave nothing for is the model's own.
    if (this.painted?.layout !== layout) this.painted = { layout };
    const drag = this.held?.drag;
    if (typeof drag === "object") return this.dragMarks(drag, layout);
    if (this.held || this.picture || this.job || !this.hovered) return undefined;
    const atom = this.host.atomAt(this.hovered);
    const view = atom === undefined ? undefined : this.view(layout);
    const click = view && this.clickOf(view, atom!, this.hovered);
    if (!view || !click) return undefined;
    const index = view.molecule.atoms.findIndex(candidate => candidate.id === click.atomId);
    const h = click.hydrogen ?? defaultGrowPlace(view.molecule, edit(view.shape), click.atomId);
    const drawn = layout.atoms.find(candidate => Number(candidate.id) === index);
    if (h === undefined || !drawn) return undefined;
    const full = whole(view.shape);
    const from = at(full, index);
    const length = bondLength(view.molecule.atoms[index]!.element, "C", "single") ?? 1.5;
    const to = view.projection.project(point(add(from, unit(sub(at(full, view.molecule.atoms.length + h), from)), length)));
    return { arrow: { from: { x: drawn.x, y: drawn.y }, to: { x: to.x, y: to.y } } };
  }

  /**
   * A spare engine for the next edit, made off the press path and only while nothing here works: no press held, no
   * edit running, waiting or queued, no picture, and no engine working for the model (it would slow the settle).
   */
  private wantSpare(): void {
    // A closed panel leaves this editor working on the page, so the lease stays until the editor itself goes.
    if (!this.disposed) this.options.tools.spare?.want(this.quiet);
  }

  private readonly quiet = (): boolean =>
    !this.disposed && !this.held && !this.busy() && !this.picture && this.host.engineIdle();

  // ── Clicks: a carbon ─────────────────────────────────────────────────────

  /** An edit runs, waits for its record, or is queued. */
  private busy(): boolean {
    return this.job !== undefined || this.waiting !== undefined || this.queue.length > 0;
  }

  private next(): void {
    if (this.job || this.waiting) return;
    const click = this.queue.shift();
    if (click) this.grow(click);
  }

  private grow(waiting: Click): void {
    const begun = this.begin("grow");
    if (typeof begun === "string") {
      if (begun === STILL_MOVING) return void this.queue.unshift(waiting);
      this.queue = [];
      return this.say(editStatus("grow", begun));
    }
    const { job, rest, camera } = begun;
    const click = "atom" in waiting ? this.clickAt(waiting.atom) : waiting;
    const index = click ? rest.molecule.atoms.findIndex(atom => atom.id === click.atomId) : -1;
    if (!click || index < 0) return this.refuse(job, editStatus("grow", "the atom is gone"));
    const names = { atom: nameOf(rest.molecule, index) };
    const page = job.document.pages.find(candidate => candidate.objects.includes(rest.molecule));
    // A hydrogen remembered in another numbering than the molecule's now means nothing here.
    const place = click.hydrogen !== undefined && sameNumbering(click.on, numbering(rest.molecule, rest.shape)) ? click.hydrogen
      : defaultGrowPlace(rest.molecule, edit(rest.shape), click.atomId);
    void growCarbon({
      molecule: rest.molecule, shape: edit(rest.shape), atomId: click.atomId, ...(place === undefined ? {} : { place }),
      tools: this.options.tools, signal: job.abort.signal, timeLimitMs: this.options.timeLimitMs, settle: true,
      // A place whose drawing stays on the page comes first, then one that fits it once moved back whole.
      ...(page ? { page } : {}),
      referred: referredIn(job.document, rest.molecule.id),
      onStart: start => {
        if (!this.current(job)) return;
        try {
          const shape = live(start.shape);
          this.picture = { rest, camera, molecule: start.molecule, topology: liveTopology(start.molecule, shape, rest.place), shape };
          this.host.redraw();
        } catch {
          // Not drawable as a record: the commit below says why.
        }
      }
    }).then(result => {
      if (!this.current(job)) return;
      if (result.status === "refused") return this.refuse(job, editStatus("grow", result.reason, names));
      this.land(job, rest, {
        label: "Add atom in 3D", structure: true, molecule: result.molecule, shape: live(result.settled ?? result.shape),
        from: live(result.shape), anchors: rest.molecule.atoms.map((_, i) => i), settleOn: result.settleOn, gone: place === undefined ? [] : [place],
        declared: { addedCarbons: [result.newAtomId], addedBonds: [[click.atomId, result.newAtomId]] },
        ...(result.from ? { grownFrom: result.from } : {}),
        ...(result.note ? { note: GROWN_NOTE[result.note] } : {})
      });
    }).catch(error => this.failed(job, "grow", error));
  }

  /**
   * An edit landed that took the added hydrogens `gone` of the numbering `before`: the others keep their order, and a
   * new carbon's come after them. Every click remembered in `before`, queued or held, follows; one whose hydrogen went
   * takes its atom's default place.
   */
  private renumber(before: Numbering, after: Numbering, gone: readonly number[]): (click: Click) => Click {
    const follow = (click: Click): Click => {
      if ("atom" in click || !sameNumbering(click.on, before)) return click;
      const { hydrogen, ...rest } = click;
      const kept = hydrogen === undefined || gone.includes(hydrogen) ? undefined : hydrogen - gone.filter(h => h < hydrogen).length;
      return { ...rest, on: after, ...(kept === undefined ? {} : { hydrogen: kept }) };
    };
    this.queue = this.queue.map(follow);
    if (this.held?.click) this.held.click = follow(this.held.click);
    return follow;
  }

  /** A press on the middle of record atom `atom` in the model as it is now. */
  private clickAt(atom: number): Named | undefined {
    const view = this.view();
    const drawn = view?.layout.atoms.find(candidate => Number(candidate.id) === atom);
    return view && drawn && this.clickOf(view, atom, drawn);
  }

  /** The atom and place a press at record atom `atom` means in `view`: a hydrogen means its atom, in its place. */
  private clickOf(view: View, atom: number, pointer: LivePoint): Named | undefined {
    const n = view.topology.drawnCount;
    const engine = view.topology.engineAtom[atom];
    if (engine === undefined) return undefined;
    const full = whole(view.shape);
    const index = engine < n ? engine : view.shape.hydrogenParents[engine - n]!;
    const atomId = view.molecule.atoms[index]!.id;
    let h = engine < n ? undefined : engine - n;
    const drawn = view.layout.atoms.find(candidate => Number(candidate.id) === index);
    const off = drawn && { x: pointer.x - drawn.x, y: pointer.y - drawn.y };
    if (h === undefined && drawn && off && Math.hypot(off.x, off.y) > NEAR_MIDDLE * drawn.radius) {
      // Away from the middle: the open place whose direction on the screen is nearest the pointer's.
      const angle = (k: number) => {
        const page = view.projection.project(point(at(full, n + k)));
        const [x, y] = [page.x - drawn.x, page.y - drawn.y];
        return (x * off.x + y * off.y) / (Math.hypot(x, y) * Math.hypot(off.x, off.y) || 1);
      };
      h = own(view.shape, index).sort((a, b) => angle(b) - angle(a))[0];
    }
    return { atomId, on: numbering(view.molecule, view.shape), ...(h === undefined ? {} : { hydrogen: h }) };
  }

  // ── Drags: a moved atom, or a ring ───────────────────────────────────────

  private startDrag(held: Held): Drag | string {
    if (this.job || this.waiting || this.picture) return "Wait until the last edit is stored, then drag again.";
    const ready = this.ready();
    if (typeof ready === "string") return editStatus("move", ready);
    const { rest, camera } = ready;
    const n = rest.topology.drawnCount;
    const pressed = held.atom;
    // The atom pressed, found again in the model now: an edit may have landed while it was held.
    if ("hydrogen" in pressed) return "Drag the atom itself, not one of its hydrogens.";
    const index = "atomId" in pressed ? rest.molecule.atoms.findIndex(atom => atom.id === pressed.atomId) : rest.topology.engineAtom[pressed.atom];
    if (index === -1) return editStatus("move", "the atom is gone");
    if (index === undefined || index >= n) return "Drag the atom itself, not one of its hydrogens.";
    const projection = cameraProjection(camera, rest.settings);
    const full = whole(rest.shape);
    const from = at(full, index);
    const page = projection.project(point(from));
    const others = rest.layout.atoms.flatMap(atom => Number(atom.id) < n && Number(atom.id) !== index ? [{ index: Number(atom.id), x: atom.x, y: atom.y }] : []);
    const picture: Picture = { rest, camera, molecule: rest.molecule, topology: rest.topology, shape: rest.shape };
    this.picture = picture;
    return {
      picture, projection, index, moving: [index, ...own(rest.shape, index).map(h => n + h)], depth: projection.toView(point(from)).z, from,
      grab: { x: page.x - held.press.x, y: page.y - held.press.y }, others, possible: new Map(), snap: {}, follow: [0, 0, 0]
    };
  }

  /** The held atom follows the pointer in the plane of the screen; near another atom that can take a bond, it snaps. */
  private follow(drag: Drag, pointer: LivePoint): void {
    const to = drag.projection.unproject({ x: pointer.x + drag.grab.x, y: pointer.y + drag.grab.y }, drag.depth);
    const now = this.host.clock();
    const before = this.offsetAt(drag, now).offset;
    drag.follow = sub([to.x, to.y, to.z], drag.from);
    const px = this.host.px();
    const near = (x: number, y: number) => Math.hypot(x - pointer.x, y - pointer.y) / px <= 3 * SNAP_ON_PX;
    const atoms = drag.others.map(other => ({ index: other.index, x: other.x / px, y: other.y / px,
      possible: near(other.x, other.y) && this.possible(drag, other.index) }));
    const next = snap(drag.snap, { x: pointer.x / px, y: pointer.y / px }, atoms);
    if (next.reason && next.reason !== drag.snap.reason) this.tell(asStatusSentence(next.reason));
    if (next.target === undefined && !next.reason) this.tellRefused(drag, pointer);
    const changed = next.target !== drag.snap.target;
    drag.snap = next;
    if (changed) {
      drag.anim = { from: before, start: now };
      drag.shownSnap = undefined;
      drag.snapDir = next.target === undefined ? undefined : this.approach(drag, next.target);
      drag.snapPair = next.target === undefined ? undefined
        : nearestHydrogens(edit(moved(drag.picture.rest.shape, drag.moving, snapGoal(drag, next.target))), drag.index, next.target);
    }
  }

  private possible(drag: Drag, other: number): boolean {
    return this.partnerRefusal(drag, other) === undefined;
  }

  /** Why the held atom can't bond to `other`, worked out once a drag. */
  private partnerRefusal(drag: Drag, other: number): string | undefined {
    if (!drag.possible.has(other)) {
      const { molecule, shape } = drag.picture.rest;
      drag.possible.set(other, ringPartnerRefusal(molecule, edit(shape), molecule.atoms[drag.index]!.id, molecule.atoms[other]!.id));
    }
    return drag.possible.get(other);
  }

  /** Over an atom it can't snap to, the status line says why once; its own neighbors need no words. */
  private tellRefused(drag: Drag, pointer: LivePoint): void {
    const px = this.host.px();
    const over = drag.others.find(other => Math.hypot(other.x - pointer.x, other.y - pointer.y) / px <= SNAP_ON_PX);
    if (over?.index === drag.told) return;
    drag.told = over?.index;
    const reason = over && this.partnerRefusal(drag, over.index);
    if (!over || !reason || reason === "the two atoms are bonded already") return;
    const { molecule } = drag.picture.rest;
    this.tell(editStatus("close", reason, { atom: nameOf(molecule, drag.index), other: nameOf(molecule, over.index) }));
  }

  /** From the target to where the held atom was followed when it snapped: the side it came from. */
  private approach(drag: Drag, target: number): Vec3 {
    const at3 = at(whole(drag.picture.rest.shape), target);
    const side = sub(add(drag.from, drag.follow), at3);
    return norm(side) > 1e-6 ? unit(side) : unit(sub(drag.from, at3));
  }

  /** Where the held atom is now, from where it was pressed: following the pointer, snapped, or easing between them. */
  private offsetAt(drag: Drag, now: number): { offset: Vec3; moving: boolean } {
    const goal = drag.snap.target === undefined ? drag.follow : snapGoal(drag, drag.snap.target);
    const anim = drag.anim;
    if (!anim || this.host.reducedMotion()) return { offset: goal, moving: false };
    const k = smootherstep((now - anim.start) / SNAP_MS);
    if (k >= 1) drag.anim = undefined;
    return { offset: add(anim.from, sub(goal, anim.from), k), moving: k < 1 };
  }

  private dragMarks(drag: Drag, layout: Model3DLayout): LiveModel3dEditMarks {
    const px = this.host.px();
    const ring = (index: number, held: boolean) => {
      const atom = layout.atoms.find(candidate => Number(candidate.id) === index);
      return atom && { x: atom.x, y: atom.y, radius: atom.radius + 3 * px, held };
    };
    const held = ring(drag.index, true);
    const target = drag.snap.target;
    if (target === undefined || !held) return { rings: held ? [held] : [] };
    const other = ring(target, true)!;
    // The two hydrogens that give way, the snap's own pair; only where the look shows hydrogens, since a ring on a
    // hidden one would float over nothing (and over the flat drawing in Both).
    const pair = drag.snapPair ?? [];
    const { engineAtom, drawnCount } = drag.picture.topology;
    const hydrogens = pair.flatMap(h => {
      const drawn = layout.atoms.find(candidate => engineAtom[Number(candidate.id)] === drawnCount + h);
      return drawn ? [{ x: drawn.x, y: drawn.y, radius: drawn.radius + 2 * px, held: false }] : [];
    });
    return { rings: [held, other, ...hydrogens], bond: { from: { x: held.x, y: held.y }, to: { x: other.x, y: other.y } } };
  }

  private moveTo(drag: Drag, release: Vec3): void {
    const { rest } = drag.picture;
    const job = this.jobFor("move", rest.molecule);
    const atomId = rest.molecule.atoms[drag.index]!.id;
    const atomName = nameOf(rest.molecule, drag.index);
    void moveAtom({
      molecule: rest.molecule, shape: edit(rest.shape), atomId, release, tools: this.options.tools, signal: job.abort.signal,
      timeLimitMs: this.options.timeLimitMs
    }).then(result => {
      if (!this.current(job)) return;
      if (result.status === "back") return this.refuse(job, editStatus("back", result.reason, { atom: atomName }), true);
      this.land(job, rest, {
        label: "Move atom in 3D", structure: false, molecule: rest.molecule, shape: live(result.shape), from: drag.picture.shape,
        anchors: rest.molecule.atoms.flatMap((_, i) => i === drag.index ? [] : [i]), settleOn: !result.resting,
        declared: { addedCarbons: [], addedBonds: [] }
      });
    }).catch(error => this.failed(job, "back", error));
  }

  private close(drag: Drag): void {
    const { rest, shape } = drag.picture;
    const target = drag.snap.target!;
    const job = this.jobFor("close", rest.molecule);
    const [fromAtomId, toAtomId] = [drag.index, target].map(i => rest.molecule.atoms[i]!.id) as [string, string];
    // The pair the snap lit: nearest each other with the held atom snapped, not at a moment of the ease onto it.
    const pair = drag.snapPair;
    const names = { atom: nameOf(rest.molecule, drag.index), other: nameOf(rest.molecule, target) };
    if (!pair) return this.refuse(job, editStatus("close", "an atom has no free place for a bond"), true);
    void closeRing({
      molecule: rest.molecule, shape: edit(rest.shape), fromAtomId, toAtomId, hydrogens: pair, tools: this.options.tools,
      signal: job.abort.signal, timeLimitMs: this.options.timeLimitMs
    }).then(result => {
      if (!this.current(job)) return;
      if (result.status === "refused") return this.refuse(job, editStatus("close", result.reason, names), true);
      const kept = shape.hydrogenParents.flatMap((_, h) => pair.includes(h) ? [] : [h]);
      const from: LiveShape = {
        drawn: shape.drawn, hydrogens: Float64Array.from(kept.flatMap(h => at(shape.hydrogens, h))),
        hydrogenParents: kept.map(h => shape.hydrogenParents[h]!), hiddenHydrogens: []
      };
      this.land(job, rest, {
        label: "Close ring in 3D", structure: true, molecule: result.molecule, shape: live(result.shape), from,
        anchors: rest.molecule.atoms.flatMap((_, i) => i === drag.index ? [] : [i]), settleOn: !result.resting, gone: pair,
        declared: { addedCarbons: [], addedBonds: [[fromAtomId, toAtomId]] }
      });
    }).catch(error => this.failed(job, "close", error));
  }

  // ── Jobs and the commit ──────────────────────────────────────────────────

  /** The model at rest and its camera held, or why an edit can't start. */
  private ready(): { rest: LiveModel3dAtRest; camera: EditCamera } | string {
    this.host.stopSettling();
    const rest = this.host.atRest();
    if (!rest) return STILL_MOVING;
    const { molecule } = rest;
    if (molecule.rotation) return "a drawing turned on the page can't be edited in 3D yet";
    if (moleculeBeforeTilt(molecule) !== molecule) return "a squeezed drawing can't be edited in 3D yet";
    if (rest.shape.hiddenHydrogens.length) return "a molecule with a typed label can't be edited in 3D yet";
    // Replacing by id would take the other object too.
    if (objectsWithId(this.base ?? this.options.document(), molecule.id) !== 1) return SAME_ID;
    if (!storedInDrawingOrder(rest)) return OTHER_ORDER;
    const camera = holdCamera(molecule, rest.record, { center: rest.center, rotation: rest.place.rotation,
      unitsPerAngstrom: rest.place.unitsPerAngstrom }, rest.paper, rest.layout);
    return camera ? { rest, camera } : "the model can't be held still on this page";
  }

  private begin(kind: EditKind): { job: Job; rest: LiveModel3dAtRest; camera: EditCamera } | string {
    const ready = this.ready();
    return typeof ready === "string" ? ready : { ...ready, job: this.jobFor(kind, ready.rest.molecule) };
  }

  private jobFor(kind: EditKind, molecule: MoleculeObject): Job {
    this.job = {
      kind, ticket: this.ticket, abort: new AbortController(), molecule, document: this.base ?? this.options.document(),
      started: performance.now(), framed: kind !== "grow"
    };
    return this.job;
  }

  /** Nothing has changed the edit's molecule since it started: its result may still land. */
  private current(job: Job): boolean {
    return this.job === job && job.ticket === this.ticket && !job.abort.signal.aborted && this.host.molecule() === job.molecule;
  }

  /**
   * Nothing changes; a moved atom eases back from where it was let go. Clicks queued behind it go too: they were to
   * start from its result; and so does a press held on its picture, a molecule that never came to be.
   */
  private refuse(job: Job | undefined, message: string | undefined, back = false): void {
    if (job && this.job === job) this.job = undefined;
    const picture = this.picture;
    const click = this.held?.dragged ? undefined : this.held?.click;
    if (picture && click && "on" in click && !sameNumbering(click.on, numbering(picture.rest.molecule, picture.rest.shape))) this.held = undefined;
    this.picture = back && picture ? {
      ...picture, molecule: picture.rest.molecule, topology: picture.rest.topology, shape: picture.rest.shape,
      back: { from: recordCoords(picture.shape, picture.topology), start: this.host.clock() }
    } : undefined;
    this.queue = [];
    if (message) this.say(message);
    else this.host.redraw();
    this.wantSpare();
  }

  /** The record stored will not come back in the molecule: the edit's picture goes and the editor is ready again. */
  private giveUp(): void {
    this.waiting = undefined;
    this.host.land(undefined);
    this.cancel();
    this.picture = undefined;
  }

  /** Why a press found no model to read, for the status line. */
  private whyNoView(): string {
    const ready = this.ready();
    return typeof ready === "string" ? ready : "the atom can't be found in the 3D model";
  }

  /** A throw where none was meant: the edit ends with its reason, as a refusal does, and nothing is stored. */
  private failed(job: Job, kind: EditWordsKind, error: unknown): void {
    if (this.job === job) this.refuse(job, editStatus(kind, messageOf(error)), kind !== "grow");
  }

  /** A refusal, or why nothing could be done. */
  private tell(message: string): void {
    this.host.status(message);
    this.told = { serial: this.host.statusSerial?.() };
  }

  private say(message: string): void {
    this.tell(message);
    this.host.redraw();
  }

  private land(job: Job, rest: LiveModel3dAtRest, change: {
    label: string; structure: boolean; molecule: MoleculeObject; shape: LiveShape; from: LiveShape; anchors: number[];
    settleOn: boolean; declared: DeclaredChange; note?: string;
    /** The added hydrogens of `rest` the edit took. */
    gone?: readonly number[];
    /** The drawing grown from, when not the document's: two equal groups exchanged in their flat places. */
    grownFrom?: MoleculeObject;
  }): void {
    const { document, molecule: before } = job;
    const { label } = change;
    const id = before.id;
    const notKept = (reason: string) => this.refuse(job, editStatus(job.kind, reason), job.kind !== "grow");
    const page = document.pages.find(candidate => candidate.objects.includes(before));
    if (!page) return notKept("the molecule is not on a page");
    if (objectsWithId(document, id) !== 1) return notKept(SAME_ID);
    let molecule = change.molecule;
    if (pastPage(molecule, page)) {
      // The drawing moves back onto the page whole: hidden in 3D; in Both only for a new atom, which looked for a place
      // on the page first and found none, and took one that fits the page once moved.
      if (rest.show !== "3d" && job.kind !== "grow") return notKept("the drawing would reach past the page's edge");
      const moved = moveDocumentObject(withObject(document, molecule), id, { x: molecule.x, y: molecule.y }, { clampToPage: true });
      // Only the drawing may move: a mark the move takes along (or anything else it changes) refuses the edit.
      if (!othersAsBefore(document, moved, id)) return notKept("moving the drawing back onto the page would move other objects too");
      molecule = moved.pages.flatMap(candidate => candidate.objects).find(object => object.id === id) as MoleculeObject;
      if (pastPage(molecule, page)) return notKept(NO_ROOM_ON_PAGE);
    }
    const shift = { x: molecule.atoms[0]!.x - change.molecule.atoms[0]!.x, y: molecule.atoms[0]!.y - change.molecule.atoms[0]!.y };
    let record, from, stored;
    try {
      const topology = liveTopology(molecule, change.shape, rest.place);
      from = recordCoords(change.from, topology);
      const place = this.landingPlace(molecule, topology, from, rest, change.anchors);
      const attached = attachModel3d(withObject(document, molecule), id, this.host.recordFor(molecule, change.shape, place))
        .pages.flatMap(candidate => candidate.objects).find(object => object.id === id) as MoleculeObject;
      // Only the molecule is taken: every other object stays its old self, the same object, not a copy.
      stored = withObject(document, attached);
      // The record as the molecule will hold it, which the live model knows again when it comes back.
      const read = readModel3d(attached);
      if (read.status !== "current") throw new Error(`the 3D model would read back as ${read.status}`);
      record = read.model as Model3dRecordV1;
    } catch (error) {
      return notKept(messageOf(error));
    }
    // The ticket, right before the commit: Esc, Undo, another tool or any other change since the press drops it.
    if (!this.current(job)) return;
    if (this.options.document() !== document) return notKept("the document changed");
    const check = (final: ChemDraftDocument) => finalCheck(document, final, before, shift, change.declared, change.grownFrom);
    this.job = undefined;
    // What is remembered in the old numbering follows the hydrogens the edit takes, before the commit: the molecule
    // may come back inside it. Not kept, the edit is refused: the held press is as it was, and the queue goes.
    const { held } = this;
    const pressed = held?.click;
    const follow = this.renumber(numbering(before, rest.shape), numbering(change.molecule, change.shape), change.gone ?? []);
    const waiting: Waiting = { record, id, follow };
    this.waiting = waiting;
    this.host.land({ record, from, settleOn: change.settleOn });
    let kept: boolean | string;
    try {
      kept = this.options.commit(current => current === document ? stored : current, label, change.structure, check);
    } catch (error) {
      // The final check refused the document: nothing was stored.
      kept = messageOf(error);
    }
    if (this.waiting !== waiting) return;
    if (kept !== true) {
      this.host.land(undefined);
      this.waiting = undefined;
      if (held && held === this.held && pressed) held.click = pressed;
      // A refusal the window gave has its own words already.
      return typeof kept === "string" ? notKept(kept) : this.refuse(job, undefined);
    }
    // The window holds what it stored at once. One that does not hold this record (a commit that changed nothing)
    // never brings it back: nothing waits for it.
    const now = this.options.document();
    if (holdsRecord(now, id, record)) waiting.document = now;
    else this.giveUp();
    this.options.measured?.(job.kind, { ...(job.firstFrame === undefined ? {} : { firstFrame: job.firstFrame }), commit: performance.now() - job.started });
    // Added, with what the shape still lacks; or nothing to say, and a refusal said before, still shown, is no longer true.
    if (change.note || (this.told && this.told.serial === this.host.statusSerial?.())) this.host.status(change.note ?? "");
    this.told = undefined;
    this.wantSpare();
  }

  /**
   * The stored offset that leaves the atoms the edit did not move where the picture shows them: the page centers the
   * model on the mean of its atoms and places it from the drawing's middle, and an edit moves both.
   */
  private landingPlace(molecule: MoleculeObject, topology: LiveTopology, from: Float64Array, rest: LiveModel3dAtRest, anchors: number[]) {
    const picture = this.picture;
    const shown = picture ? layoutOf(picture, recordCoords(picture.shape, picture.topology)) : rest.layout;
    const before = new Map(shown.atoms.map(atom => [atom.id, atom]));
    const [was, now] = [model3dDrawingCenter(rest.molecule), model3dDrawingCenter(molecule)];
    let offset = { x: rest.place.offset.x + was.x - now.x, y: rest.place.offset.y + was.y - now.y };
    for (let pass = 0; pass < 2; pass += 1) {
      const record = liveFrameRecord(molecule, topology, { ...rest.place, offset, coords: from }, rest.settings, rest.show);
      const after = new Map(layoutLiveRecord(molecule, record, rest.paper)?.atoms.map(atom => [atom.id, atom]) ?? []);
      let dx = 0, dy = 0, count = 0;
      for (const index of anchors) {
        const [a, b] = [before.get(String(index)), after.get(String(index))];
        if (!a || !b) continue;
        dx += a.x - b.x;
        dy += a.y - b.y;
        count += 1;
      }
      if (!count) break;
      const shift = pageVectorInMoleculeFrame(molecule, { x: dx / count, y: dy / count });
      offset = { x: offset.x + shift.x, y: offset.y + shift.y };
    }
    return { ...rest.place, offset };
  }

  /**
   * What was painted last: its picture; or the model's own, which a picture put in place since stands on (`rest`);
   * the model as it is now when nothing was painted.
   */
  private paintedView(): View | undefined {
    const painted = this.painted;
    if (!painted) return this.view();
    const picture = painted.picture ?? this.picture;
    if (!picture) return this.view(painted.layout);
    const shown = painted.picture ?? under(picture);
    return { ...shown, layout: painted.layout, projection: cameraProjection(shown.camera, shown.rest.settings) };
  }

  /** The model as it is now and the camera it is drawn with: the picture's, or the model's own at rest. */
  private view(layout?: Model3DLayout): View | undefined {
    const picture = this.picture;
    if (picture) {
      return { ...picture, layout: layout ?? layoutOf(picture, recordCoords(picture.shape, picture.topology)),
        projection: cameraProjection(picture.camera, picture.rest.settings) };
    }
    if (layout && this.seen?.layout === layout) return this.seen.view;
    // A record stored in another atom order is drawn in its own: its atoms can't be read through the drawing's order.
    const atRest = this.host.atRest();
    const rest = atRest && storedInDrawingOrder(atRest) ? atRest : undefined;
    const camera = rest && holdCamera(rest.molecule, rest.record, { center: rest.center, rotation: rest.place.rotation,
      unitsPerAngstrom: rest.place.unitsPerAngstrom }, rest.paper, rest.layout);
    const view = rest && camera ? { ...rest, projection: cameraProjection(camera, rest.settings) } : undefined;
    if (layout) this.seen = { layout, ...(view ? { view } : {}) };
    return view;
  }
}

/** The held atom's offset from where it was pressed once snapped onto `target`, on the side it came from. */
function snapGoal(drag: Drag, target: number): Vec3 {
  const there = at(whole(drag.picture.rest.shape), target);
  const atoms = drag.picture.molecule.atoms;
  const length = bondLength(atoms[drag.index]!.element, atoms[target]!.element, "single") ?? 1.5;
  return sub(add(there, drag.snapDir ?? unit(sub(drag.from, there)), length), drag.from);
}

/** The atom's name as the edit functions write it in a reason. */
const nameOf = (molecule: MoleculeObject, index: number) => `${molecule.atoms[index]!.element}${index + 1}`;

function layoutOf(picture: Picture, coords: Float64Array): Model3DLayout {
  const { rest } = picture;
  const record = liveFrameRecord(picture.molecule, picture.topology, { ...rest.place, coords }, rest.settings, rest.show);
  return frozenLayout(picture.molecule, record, picture.camera, rest.paper);
}

/** `shape` with the atoms `moving` (drawn atoms, then n + hydrogen) moved by `offset`. */
function moved(shape: LiveShape, moving: readonly number[], offset: Vec3): LiveShape {
  const drawn = shape.drawn.slice();
  const hydrogens = shape.hydrogens.slice();
  const n = drawn.length / 3;
  for (const i of moving) {
    const [array, k] = i < n ? [drawn, i] : [hydrogens, i - n];
    for (let axis = 0; axis < 3; axis += 1) array[3 * k + axis]! += offset[axis]!;
  }
  return { ...shape, drawn, hydrogens };
}

function withObject(document: ChemDraftDocument, molecule: MoleculeObject): ChemDraftDocument {
  return { ...document, pages: document.pages.map(page => page.objects.some(object => object.id === molecule.id)
    ? { ...page, objects: page.objects.map(object => object.id === molecule.id ? molecule : object) } : page) };
}

const STILL_MOVING = "the 3D model is still moving: try again when it is still";
const SAME_ID = "another object in the document has the same id as this molecule";
const OTHER_ORDER = "a 3D model stored with its atoms in another order can't be edited in 3D yet";

function objectsWithId(document: ChemDraftDocument, id: string): number {
  return document.pages.reduce((count, page) => count + page.objects.filter(object => object.id === id).length, 0);
}

/** The same content, whatever the order of keys (a document's patch rebuilds every object in the schema's order). */
const sameContent = (a: unknown, b: unknown) => a === b || sameRecord(JSON.parse(JSON.stringify(a ?? null)), JSON.parse(JSON.stringify(b ?? null)));

/** Every object of `after` but the molecule `id` has the content it had in `before`, in the same place. */
function othersAsBefore(before: ChemDraftDocument, after: ChemDraftDocument, id: string): boolean {
  return after.pages.length === before.pages.length && before.pages.every((page, p) => {
    const objects = after.pages[p]!.objects;
    return objects.length === page.objects.length &&
      page.objects.every((object, k) => object.id === id ? objects[k]!.id === id : sameContent(objects[k], object));
  });
}

/** The molecule `id` in `document` holds `record`. */
function holdsRecord(document: ChemDraftDocument, id: string, record: Model3dRecordV1): boolean {
  const molecule = document.pages.flatMap(page => page.objects).find(object => object.id === id);
  if (molecule?.type !== "molecule") return false;
  const read = readModel3d(molecule);
  return read.status === "current" && sameRecord(read.model, record);
}

/**
 * The page draws a stored record at rest as it is, in its own atom order; the editor reads atoms through the order
 * the drawing gives (`liveTopology`). Only a record in that same order can be read so.
 */
function storedInDrawingOrder(rest: LiveModel3dAtRest): boolean {
  const read = readModel3d(rest.molecule);
  if (read.status !== "current") return true;
  const [stored, mine] = [read.model.atoms, rest.topology.atoms];
  return stored.length === mine.length && stored.every((atom, i) =>
    atom.element === mine[i]!.element && atom.id === mine[i]!.id && atom.parent === mine[i]!.parent);
}

/**
 * The final document, as it will be stored, holds the declared change and nothing else: the record reads back as
 * current, the molecule differs only as declared (and by the whole move onto the page), it is the only object with
 * its id, and every other object is as it was when the edit started. A growth from another drawing (`grownFrom`) is
 * compared with that one, which must differ from the document's in nothing but which atom stands where.
 */
function finalCheck(document: ChemDraftDocument, final: ChemDraftDocument, before: MoleculeObject, shift: LivePoint,
  declared: DeclaredChange, grownFrom?: MoleculeObject): void {
  if (objectsWithId(final, before.id) !== 1) throw new Error(SAME_ID);
  const after = final.pages.flatMap(page => page.objects).find(object => object.id === before.id);
  if (after?.type !== "molecule") throw new Error("the molecule would be gone");
  const read = readModel3d(after);
  if (read.status !== "current") throw new Error(`the 3D model would read back as ${read.status}`);
  const exchanged = grownFrom && onlyExchanged(before, grownFrom);
  if (exchanged) throw new Error(`the edit would change more than it should: ${exchanged}`);
  const old = new Map((grownFrom ?? before).atoms.map(atom => [atom.id, atom]));
  const unshifted = withoutModel3d({ ...after, atoms: after.atoms.map(atom => {
    const was = old.get(atom.id);
    const [x, y] = [atom.x - shift.x, atom.y - shift.y];
    return was && Math.abs(x - was.x) < 1e-9 && Math.abs(y - was.y) < 1e-9 ? { ...atom, x: was.x, y: was.y } : { ...atom, x, y };
  }) });
  const reason = declaredChange(withoutModel3d(grownFrom ?? before), unshifted, declared);
  if (reason) throw new Error(`the edit would change more than it should: ${reason}`);
  if (final.pages.length !== document.pages.length) throw new Error("the edit would change the pages");
  document.pages.forEach((page, p) => {
    const objects = final.pages[p]!.objects;
    if (objects.length !== page.objects.length) throw new Error("the edit would add or remove objects");
    page.objects.forEach((object, k) => {
      if (object.id === before.id) return;
      if (!sameContent(objects[k], object)) throw new Error(`the edit would change ${object.id}`);
    });
  });
}
