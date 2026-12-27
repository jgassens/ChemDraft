# @chemdraft/engine3d-api

Pure protocol types and guards for ChemDraft's 3D engine sessions.

This package intentionally has no native dependencies. It defines the stable newline-delimited
JSON contract between ChemDraft and its 3D engine, plus fake-engine helpers used by tests.

The engine is the Avogadro 3D WebAssembly module (`packages/avogadro3d-adapter`), run in a worker of
its own for each session (`apps/desktop/src/engine3dWasm/engine3dModuleHost.ts`). ChemDraft opens a
session, through `apps/desktop/src/atomPull/`, for two uses:

- the 3D Workshop's model on the page: pulling an atom, and finishing a new shape with `optimizeStep`
  while it opens (the shape itself is RDKit's embed);
- Spin 3D: pulling an atom in its overlay.

The app sends each request as one protocol line to the worker, the module's session handles it, and
every line it prints comes back as one reply. The product contract is ChemDraft-rendered and
engine-optimized:

- ChemDraft draws the model on the page itself, from the engine's coordinates; the engine returns
  coordinates, never images.
- The engine (the module's session in its worker) owns the session's molecule state, atom-drag
  constraints, and force-field optimization. ChemDraft owns the document and what is stored in it.
- Dragging is expressed in world-space coordinates through `beginDrag`, `updateDrag`, and `endDrag`.
- ChemDraft sends one frame at a time, aimed at the pointer's newest place; the protocol does not stream
  rendered images and has no viewport or window requests.

## Sessions

Every request but `createSession` names its session. The engine answers one that names another session, or
that comes after `dispose`, with an error, and leaves the open session alone. A `createSession` that is
refused leaves it alone too.

## Keeping the seed

`createSession` relaxes the seed as it opens (`embed`, then `initial-relax`). With `input.keepSeed: true`
it does not: the `embed` coordinates equal the seed exactly, `energyChanged` gives the seed's energy
(status `not-run`), and no atom moves until one is pulled or `optimizeStep` is asked for. The seed is
`coords3dByAtomId`, or the molfile's coordinates without it. It is refused unless every atom of the molfile
has an id of its own and three numbers under 100000, and `coords3dByAtomId` names no other atom.

### What is held

No frame, settle, commit or optimization of such a session changes

- the handedness of a **stereocenter** (a center with three or four ligands, sulfur and phosphorus included;
  isotopes count, read from the atom line's mass difference or from `M  ISO`, which replaces them all);
- the side the ligands of a **double bond** are on, or of an odd number of them in a row (a butatriene). In
  a ring of up to seven atoms, where only one side is possible, a ligand may pass through the other during a
  pull;
- the handedness of an **axis**: an even number of double bonds in a row (an allene), or the bond between two
  aromatic rings when three or four of the places beside it carry more than hydrogen (BINOL);
- the **arrangement** of a metal with four ligands, or of any center with five or six: which ligands lie
  opposite each other (cisplatin).

What gives the same molecule when it is turned over is not held. Neither is what dragging is for: rotation
about ordinary single bonds, amides and biaryls such as biphenyl included, and a nitrogen turning inside out.

The signs come from the seed, for what it shows clearly. A center is clear when every face of it is more than
0.06 out of flat (the volume the unit vectors to three ligands span) and all its faces show the same
handedness. A double bond or axis is clear when every dihedral of it is more than 0.2 (in cosine or sine),
about 12 degrees, from where it changes sides. Everything else is named
in the `createSession` result, `unheldStereo: [{ kind, atomIds }]`: a center in a flat drawing (the engine does
not read wedges), and as well a center that is nearly flat or a double bond twisted toward a right angle. A
center or arrangement names its atom, a double bond or axis its two ends. What is named is held from the
first settled shape that shows it clearly (the end of a pull or of an optimization), with whatever handedness
that has, and until then a pull may change it. A center with four bonds all to one side, such as a bridgehead
of a small propellane, is never clear: it stays named, and a pull may turn it over. The host therefore checks
a named element that its drawing defines after every settle until it is held, not only once.

The list also names, and the engine also holds, centers and axes that are not stereogenic by themselves: one
with two equal paths around a ring (the ring carbon of methylcyclohexane), or an axis between symmetric rings
(biphenyl with four ortho fluorines). They are held because cis- and trans-1,4-dimethylcyclohexane differ in
just such carbons. The host decides which of them are real.

A flat seed opens flat. The first step or pull moves its atoms up to 0.03 A out of the plane, because in a
flat shape no force leaves it. Atoms within 0.1 A of each other are moved 0.3 A apart, because the force
between them has no direction.

### Pulling an atom

`updateDrag` answers `{ atomToTarget, heldBy? }`: how far the pulled atom is from the pointer, in Angstrom,
and, when it is behind, why. The host can draw a line between the two.

- A pull starts when the pointer is more than 0.05 A (`Engine3DPullStartAngstroms`) from the atom. Until
  then, and at an `endDrag` before then, nothing moves.
- `heldBy: "reach"`: the atom's bonds stretch no farther. `"stereo"` or `"geometry"`: the next step would
  break what is held, or fold or collapse the molecule. The atom goes as near as it can.
- `"catching-up"`: the atom is on its way to the pointer, by about 0.5 A more per frame than the pointer
  moves, and goes back through shapes it has been in when the straight way is closed. When the pointer comes
  back to where the pull began, the atom always does. On the way back through those shapes no atom of the
  molecule moves farther than that in a frame, but for one: a shape part-way between two of them must keep
  the side of every held row, and where it would not, the frame goes on to the next shape whole, however far
  that is. Each frame needs a request: while the answer has a `heldBy` other than `reach`, send the same
  target again, even if the pointer rests. An atom may rest short of the pointer with `heldBy: "stereo"` or
  `"geometry"` while the pointer stays there, and the requests end with the pull. A host does not stop earlier
  because the answers repeat: the engine looks for another way round meanwhile, and an atom may move again after
  dozens of the same `guarded` answer.
- The atoms bonded only to the pulled one (its hydrogens) go with it.
- Status `guarded` means that no atom moved in this frame, and `warning` says why. An atom can be behind the
  pointer in a frame that is not `guarded`: `heldBy` is what tells. In a session without `keepSeed`,
  `updateDrag` answers no result, and in a `guarded` frame the atom is at the pointer and only the atoms
  around it were put back.
- A settle that would break what is held, or leave a hydrogen closer than 1.5 A to an atom it is not bonded
  to (or closer than nine tenths of what it was), goes back to the shape before the pull (`guarded`).
- A `commit` in the middle of a pull answers what letting go there would leave. The pull goes on.

## Optimizing in steps

`optimizeStep` runs one chunk on the whole molecule, in any session, and answers

```ts
{ iterationsRun, energy?, maxForce?, maxAtomMove, settled, stopReason?, warning? }
```

followed by `coordinatesChanged` (reason `optimize`) and `energyChanged`. Ask again until `settled`; it always
comes, and `stopReason` says why. The next request after `settled` starts a new run.

- A step runs at most the `iterations` asked for (10 without, 50 at most), and `iterationsRun` counts them all.
- A step that would break the geometry or what is held is undone: it has a `warning`, no `maxForce`, and no
  coordinates follow. The next step runs fewer iterations; the run ends with `refused` only when a single one
  can't be kept.
- On the way out of a flat or crowded shape a hydrogen may pass close to another atom. A run never ends
  there: a `commit` meanwhile answers the last shape without such a contact.
- UFF has no term for the turn about a row of double bonds, so the engine holds it with torsion restraints.
  The energies it reports are UFF's alone.
- `beginDrag`, `commit` and `dispose` may come at any point. While an atom is held, `optimizeStep` answers
  `atom-held` and moves nothing. A click does not end the run; a pull does.
- The same requests give the same coordinates every time, but the size of the chunks is part of the request:
  other sizes take another path.

The older PNG/offscreen-frame protocol was removed because it made the visible interaction depend
on image transport instead of ChemDraft's own drawing. A future engine swap should preserve the
same product semantics: ChemDraft owns the drawing and the document, the engine owns 3D mechanics.
