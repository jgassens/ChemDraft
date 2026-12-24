# @chemdraft/engine3d-api

Pure protocol types and guards for ChemDraft's interactive 3D engine sessions.

This package intentionally has no native dependencies. It defines the stable newline-delimited
JSON contract between ChemDraft and its 3D engine, plus fake-engine helpers used by tests.

The engine is the Avogadro 3D WebAssembly module (`packages/avogadro3d-adapter`), run in a worker of
its own for each Interactive 3D session. The app sends each request as one protocol line to the
worker, the module's session handles it, and every line it prints comes back as one reply. The
product contract is ChemDraft-rendered and engine-optimized:

- ChemDraft owns the visible 3D Workspace panel.
- ChemDraft renders the scene in a React-owned WebGL canvas from the engine's coordinates.
- The engine (the module's session in its worker) owns molecule state, atom-drag constraints, and
  force-field optimization.
- Dragging is expressed in world-space coordinates through `beginDrag`, `updateDrag`, and `endDrag`.
- Coordinate events are latest-frame-wins from the React side; the protocol does not stream rendered images.
- `showViewport` / `hideViewport` window semantics are not part of the product protocol.

## Keeping the seed and optimizing in steps

`createSession` relaxes the seed as it opens (`embed`, then `initial-relax`). With `input.keepSeed: true`
it does not: the `embed` coordinates equal the seed exactly, `energyChanged` gives the seed's energy
(status `not-run`), and no atom moves until one is pulled or `optimizeStep` is asked for. The seed is
`coords3dByAtomId`, or the molfile's coordinates without it; a seed that lacks an atom is refused.

- A flat seed opens flat. The first step or pull moves its atoms up to 0.03 A out of the plane, because in a
  flat shape no force leaves it. The engine does not read wedges, so a flat drawing's stereocenters settle
  with whatever handedness that gives: the host checks them.
- No frame or commit of such a session inverts a stereocenter of the seed or flips a double bond. An atom
  pulled that way follows the pointer as far as the stereo allows, then stays (`guarded`, with a warning).
- The atoms bonded only to the pulled one (its hydrogens) go with it. A settle that would leave a hydrogen
  closer than 1.5 A to an atom it is not bonded to, or that is refused, goes back to the shape before the pull.
- `endDrag` with nothing pulled moves nothing.

`optimizeStep` runs one chunk on the whole molecule, in any session, and answers

```ts
{ iterationsRun, energy?, maxForce?, maxAtomMove, settled, stopReason?, warning? }
```

followed by `coordinatesChanged` (reason `optimize`) and `energyChanged`. Ask again until `settled`; it always
comes, and `stopReason` says why. A refused step is undone, sends no coordinates and settles the run. The next
request after `settled` starts a new run. `beginDrag`, `commit` and `dispose` may come at any point; while an
atom is held, `optimizeStep` answers `atom-held` and moves nothing. The same requests give the same
coordinates every time, but the size of the chunks is part of the request: other sizes take another path.

The older PNG/offscreen-frame protocol was removed because it made the visible interaction depend
on image transport instead of a real editor viewport. A future engine swap should preserve the
same product semantics: ChemDraft owns the panel, the engine owns 3D mechanics.
