# Interactive 3D on the WebAssembly module: parity gate and bench

Interactive 3D (the Spin 3D tug) runs on a built-in WebAssembly module compiled from the session
code in `packages/avogadro3d-adapter/vendor/src/engine3d_session.cpp`; it replaced the former native
helper. The module has to give the same answers as the recorded goldens of the release natives. This page covers
what the gate checks, where it runs, how to run the bench, and the stop rules for the switch.

## The parity gate

`pnpm contract:engine3d --engine module` (`scripts/engine3d-conformance.mjs`) runs all 18 contract
transcripts on the vendored module. It then checks each one with `gateModuleTranscript`
(`scripts/engine3d-conformance-lib.mjs`) against the goldens of all three release natives at once
(Apple silicon, Intel Mac, Windows):

- **Exact:** the order of the messages, and every key at every level with its exact value. This
  covers `forceField.energyUnits`, the commit's `coordinateRevision`, the bond and graph signatures,
  refusals and their errors. Only coordinates, energies, `engine` and `protocolVersion` are exempt.
  Stereo and bond orders are never compared through coordinates.
- **`protocolVersion`:** the inputs and goldens carry version 2, the version they were recorded with
  (`RECORDED_PROTOCOL_VERSION`), and are not rewritten when the protocol moves on. The module must
  answer every line with the app's version (`Engine3DProtocolVersion`). The engine reads no version
  from a request, so the recorded inputs still run.
- **`engine`:** each native must report the values its own golden recorded. The module must
  report its own values: `avogadro3d-wasm`, `engine3d-module-1`, and the adapter's pinned
  avogadrolibs commit (`packages/avogadro3d-adapter/src/pins.ts`).
- **Coordinates:** every atom of every `ready`, `embed`, `initial-relax`, `drag` and `settle`
  frame, and of the commit, in every transcript that has coordinates (the ethanol handshake
  included). Each must be within the module bound **b** of each native.
- **Energies:** every energy within the module bound **be** of each native.
- **Energy label:** wherever all three natives show the same `interactive3dEnergyLabel` text, the
  module must show that text too, with one exception, a rounding straddle: the module's energy is
  within **be** of every native's, its displayed number is one step of the last displayed digit
  from theirs, and the rest of the label (force field, status, units) is identical. The gate
  judges this with the app's own label code: it swaps only the energies between the module's and
  each native's state, and compares the numbers as `interactive3dEnergyLabel` prints them.
  Example: hold200.continuous line 541, where the module's 7842.454495 kJ/mol shows
  `UFF running · 7842.454 kJ/mol` and the natives' 7842.454503 to 7842.454508 show `7842.455`, about
  1e-5 kJ/mol apart. Two steps or more fail even inside **be** (`7842.450` or `7842.453` against
  `7842.455`), and so does any other label difference.
- **Switches:** each switch variant runs with that switch set in the module's `ENV` and is compared
  with the same variant's golden. The timing variants' stdout equals the default's, so the gate
  also compares the timing markers in the module's diagnostics with each native's recorded stderr:
  each `[engine3d-timing]` line's phase and atom count, never its elapsed time. They must be
  present exactly when `CHEMDRAFT_ENGINE3D_TIMING` is on. `CHEMDRAFT_ENGINE3D_NO_REUSE` has no
  observable effect in the goldens (its stdout equals the default's, its stderr is empty), so the
  gate has nothing more to check it by. A `--candidate` directory must hold each transcript's
  `<name>.stderr.txt` beside its `<name>.jsonl`.

Each problem names its transcript, line, field and reference native. Any problem exits 1.

### The bounds

The bounds are read only from `scripts/fixtures/engine3d-conformance/bounds.json`, never typed in
code:

- **Top-level `b` and `be`** are the natives' own spread: the largest per-atom distance and the
  largest energy difference between any two release natives at any checkpoint (0.00507 Å and
  0.00227 kJ/mol). This is the reference. `--bounds` re-measures it from the goldens, and nothing
  else changes it.
- **The `module` entry** (`b` 0.01 Å, `be` 0.005 kJ/mol) is the gate's bound. The gate reads it
  through `readModuleBounds()` in `scripts/engine3d-smoke-lib.mjs`.

The module bound is **2× the natives' spread, rounded**. Why: when the bound was set, the module and the natives were separate compilers' builds of the same code. (The recorded natives speak protocol 2; the module now speaks protocol 3, and on these transcripts it must still answer as they did.) The module's measured drift (0.0036 Å, 0.00221 kJ/mol) sits
close to the natives' own energy spread, so a 1× bound would fail on compiler noise. 2× still
catches a real change in geometry or energy. The entry's `source` and `rationale` record this.

**Never widen a bound to make the module pass.** A gate failure is a finding.

### Where it runs

- **`ci.yml`, `web` job:** step `Interactive 3D module parity gate`, after the module smokes, on
  the vendored module. It fails the job.
- **`engine3d-module.yml`, `wasm-gate` job:** the same gate on every fresh `wasm-build`. The
  artifact's `avogadro3d.js` and `avogadro3d.wasm` are copied over the vendored files in the job's
  own checkout and never committed. The required `wasm-pin` check needs it: whenever a rebuild was
  requested, `wasm-pin` fails unless `wasm-gate` succeeded.
- **The hard-pull smoke** (`pnpm smoke:engine3d-hard-pull --engine module`) runs after the gate in
  `wasm-gate`, with the module smokes in `ci.yml`, and in the Intel smoke workflow. It runs in both
  drag modes and checks:
  - *Fixed hard pulls* of ethanol (heavy atoms only, and with its hydrogens drawn in), ethylamine with
    its hydrogens and tridecan-1-ol (whose far atoms the engine anchors) must relax after release,
    and the gentle pull after them must not be refused.
  - *A 26-direction sweep*: in a fresh session, one heavy atom is pulled along each of the 26
    directions of a cube, released and followed by a gentle pull. Sweep pulls get the same relax and
    gentle-pull checks as the fixed pulls. It pulls every heavy atom of ethanol (with and without
    hydrogens), butane, isopropanol and acetic acid; C1 to C3 of pentane; C1 and C2 of cyclohexane; and
    C and O of methanol with its hydrogens drawn in. After the settle, two heavy atoms that share no
    bond must stay at least their fold floor apart: for two atoms bonded to the same atom, their
    distance before the pull less 0.5 Å; for any other two, the smaller of that and 2.3 Å. In methanol,
    two atoms bonded to the same atom, hydrogens included, must also stay at least 1.2 Å apart.
  - `knownSweepExceptions` lists the pulls that fail on native builds of the source (or, for one,
    only on the module). Each carries a reason: refused by the 1-3 rule that keeps the propyne pull
    refused, or accepted by the guard before any recovery existed. A known exception may fail the
    relax check (the settle is refused, or a bond ends more than 10% off its relaxed length), the
    gentle-pull check (a step is refused) and the fold-floor and methanol checks. Those failures are
    printed as known, not failed. A non-finite coordinate or a commit that changes the molecule
    (atom ids, elements, bonds or bond orders) still fails.
  - *Propyne* is the one must-stay-refused case: a hard pull of its middle carbon folds it, and the
    settle must be refused as a collapse, with finite coordinates and no pair of heavy atoms that
    share no bond closer than its fold floor (or, if the drag frames already left it lower, closer
    than the last drag frame left it).
  - *With every hydrogen, on a kept seed* (`keepSeed`, below): isopropanol, (Z)-2-butene, L-alanine and
    glucose from committed RDKit seeds (`hydrogen-seeds.json`). Every atom is pulled outward in the
    middle of an optimization, in both drag modes; all but glucose also get the 26-direction sweep. No
    frame, settle or commit may invert a stereocenter or flip a double bond, and a settle may not leave
    a bond more than 10% off or a hydrogen within 1.5 Å of an atom it is not bonded to.
  - *Pentane, C1 pulled onto C5's place and 20% past it*, is a far fold case. Every coordinate must
    stay finite. The settle is expected to be accepted; an accepted settle must leave C1 and C5 no
    closer than 2.3 Å. If a settle were refused, they must be no closer than the smaller of 2.3 Å
    and their distance after the last drag frame.

A failed gate blocks the change that caused it from landing.

The tests behind it: `scripts/engine3d-module-gate.test.ts` (the CLI on recorded candidates),
`apps/desktop/src/engine3dWasm/engine3dStereoContract.real.test.ts` (the window's stereo check
accepts and rejects the module's stereo frames exactly as each native's) and the module cases of
`apps/desktop/src/MainWindow.interactive3dFlatten.dom.test.tsx` (the real window on the module
transport: open, pull, release, flatten).

## Kept seeds and `optimizeStep`

Protocol 3 opens a session on a 3D seed without moving it (`keepSeed`) and optimizes it one chunk at a
time (`optimizeStep`). `packages/engine3d-api/README.md` gives the contract. No golden covers either;
the tests are `avogadro3d.keepSeed.real.test.ts` and `avogadro3d.pull.real.test.ts` in
`packages/avogadro3d-adapter/src`, and the smoke above.

### Hard pulls with every hydrogen

Every atom pulled 4 Å over 6 frames and released, from RDKit seeds, in both drag modes: outward, and
along the 26 directions of a cube (every 2nd pull for ibuprofen, every 8th for testosterone, every 24th
for the sterol and the peptide, every 400th for cyclosporin). "Before" is an ordinary session, "after" one
that keeps its seed. Native build of the session source, Intel Mac. The sweep:

| Molecule (atoms) | Pulls | Settles refused | Stereocenter inverted | Double bond flipped | Bond off > 10% | Hydrogen within 1.5 Å |
| --- | --- | --- | --- | --- | --- | --- |
| ethanol (9) | 468 | 0 → 0 | – | – | 0 → 0 | 3 → 0 |
| ethylamine (10) | 520 | 0 → 0 | – | – | 0 → 0 | 8 → 0 |
| isopropanol (12) | 624 | 0 → 2 | – | – | 0 → 0 | 12 → 0 |
| butane (14) | 728 | 0 → 0 | – | – | 0 → 0 | 7 → 0 |
| cyclohexane (18) | 936 | 0 → 0 | – | – | 0 → 0 | 10 → 0 |
| L-alanine (13) | 676 | 0 → 0 | 24 → 0 | – | 2 → 0 | 7 → 0 |
| (E)-2-butene (12) | 624 | 0 → 0 | – | 8 → 0 | 0 → 0 | 0 → 0 |
| (Z)-2-butene (12) | 624 | 0 → 2 | – | 16 → 0 | 1 → 0 | 1 → 0 |
| glucose (24) | 1248 | 0 → 4 | 128 → 0 | – | 0 → 0 | 0 → 0 |
| ibuprofen (33) | 858 | 0 → 6 | 6 → 0 | – | 0 → 0 | 5 → 0 |
| testosterone (49) | 320 | 0 → 3 | 17 → 0 | – | 0 → 0 | 0 → 0 |
| peptide (72) | 156 | 0 → 0 | 8 → 0 | – | 0 → 0 | 0 → 0 |
| sterol (74) | 162 | 0 → 3 | 6 → 0 | – | 0 → 0 | 4 → 0 |
| cyclosporin (196) | 26 | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 |

Outward, the 412 pulls of the first eleven molecules had no refused settle and no fault either way. The
684 of the last three had no refused settle; they inverted a stereocenter in 8 → 0 pulls and left a
hydrogen within 1.5 Å in 1 → 0, but a bond off by more than 10% in 0 → 5 (peptide 1, cyclosporin 4).

Measured again once a kept seed held only the stereo it shows clearly (the rest named in `unheldStereo`), the
"after" columns and the frame counts below came out the same pull for pull: every RDKit seed shows all its
stereo clearly, so nothing held changed.

A refused settle goes back to the shape before the pull. The price of the held stereo is in the drag: where
following the pointer would break it, the atom stays behind. Frames that ended behind the pointer for any
reason but the length of the pull (`heldBy` other than `reach`), and those of them in which nothing moved
(`guarded`):

| Pulls | Frames | Behind the pointer | Nothing moved |
| --- | --- | --- | --- |
| Sweep, first eleven molecules | 45756 | 6753 | 1936 |
| of these glucose | 7488 | 3308 | 785 |
| Sweep, last three | 2064 | 451 | 100 |
| Outward, first eleven | 2472 | 154 | 23 |
| Outward, last three | 4104 | 603 | 143 |

An ordinary session refused 295 of the 45756 frames.

### Time per drag frame

Milliseconds per `updateDrag` of a kept seed: 12 atoms (every atom of ethanol), 4 directions, both drag
modes, 4 Å in 6 frames and 6 more with the pointer at rest, each frame's best of 3 runs (2 for
cyclosporin). Native build, Intel Mac, on a busy machine:

| Molecule (atoms) | Mean | Median | 95th percentile | Longest |
| --- | --- | --- | --- | --- |
| ethanol (9) | 0.07 | 0.07 | 0.08 | 0.14 |
| L-alanine (13) | 0.18 | 0.12 | 0.30 | 0.42 |
| glucose (24) | 0.43 | 0.54 | 0.63 | 0.90 |
| ibuprofen (33) | 0.29 | 0.27 | 0.32 | 1.39 |
| testosterone (49) | 0.90 | 0.51 | 1.75 | 3.28 |
| peptide (72) | 1.04 | 0.66 | 2.32 | 7.78 |
| sterol (74) | 1.33 | 0.76 | 2.76 | 7.03 |
| cyclosporin (196) | 4.43 | 2.49 | 12.35 | 30.68 |

The 30.68 ms frame of cyclosporin was measured on a loaded machine: rerun on their own, such frames took 2.5 to
3.2 ms, and the slowest that repeats 7.7 ms.

The slow frames are those held back for stereo: in one run of the same pulls they took 2.8 ms on average
for the sterol, against 0.9 ms with the atom at the pointer, and 9.0 against 2.6 ms for cyclosporin.

### Chunk size

`optimizeStep` on cyclosporin with every hydrogen (196 atoms), from an RDKit seed to convergence, each
request's best of 3 runs, native build, Intel Mac, on a busy machine:

| Iterations per request | Requests | Median (ms) | 95th percentile (ms) | Longest (ms) |
| --- | --- | --- | --- | --- |
| 5 | 1464 | 3.14 | 3.94 | 7.64 |
| 10 | 355 | 5.74 | 8.32 | 12.37 |
| 15 | 406 | 8.84 | 12.12 | 20.13 |
| 20 | 312 | 10.94 | 13.69 | 17.79 |
| 30 | 203 | 15.76 | 17.76 | 21.12 |

**10 is the recommended size, and the default.** On the module, 10 iterations of the 196-atom molecule took
4.6 ms at the median and 5.0 ms at the 95th percentile, and 7.7 ms at the 95th percentile on a second,
busier run, within 16 ms (see [The module's times](#the-modules-times)). Smaller molecules, native build,
10 iterations per request, best of 5 runs (3 for the peptide and the sterol):

| Molecule (atoms) | Requests | Median (ms) | 95th percentile (ms) | Longest (ms) |
| --- | --- | --- | --- | --- |
| ethanol (9) | 19 | 0.10 | 0.15 | 0.15 |
| glucose (24) | 34 | 0.34 | 0.41 | 0.42 |
| ibuprofen (33) | 37 | 0.58 | 0.65 | 0.75 |
| testosterone (49) | 38 | 1.00 | 1.11 | 1.12 |
| peptide (72) | 150 | 1.34 | 1.52 | 2.00 |
| sterol (74) | 83 | 1.59 | 1.89 | 2.87 |

### The module's times

The `optimizeStep` and `updateDrag` tables were measured on the module of run 51684825261 and were not
repeated for the module of run 52317872890. The release table compares the modules of runs 52222293356
and 52317872890.

The vendored module under Node 24 (`createNodeAvogadro3dSession`), and a native build (clang `-O3`) of the
same session source, run one right after the other on an Intel i7-10700K Mac. The molecules, RDKit seeds,
pulls and best-of counts are those of the tables above; cholesteryl octanoate is added for a size near 100
atoms (best of 3). The load average was 7 to 17 during the run shown, lower than when the native tables above
were taken, so compare the module with the "native" numbers here, not with those. The app runs the module in
its webview, which was not measured.

`optimizeStep` on cyclosporin (196 atoms), from the seed to convergence, in ms:

| Iterations per request | Requests, native / module | Median, native / module | 95th percentile, native / module | Longest, native / module |
| --- | --- | --- | --- | --- |
| 5 | 1464 / 872 | 1.97 / 2.54 | 2.66 / 3.11 | 3.40 / 4.22 |
| 10 | 355 / 721 | 3.45 / 4.57 | 4.12 / 5.03 | 4.78 / 5.84 |
| 15 | 406 / 343 | 5.01 / 6.53 | 5.49 / 6.99 | 6.74 / 7.33 |
| 20 | 312 / 318 | 6.85 / 9.06 | 7.54 / 10.38 | 8.27 / 11.14 |
| 30 | 203 / 174 | 10.20 / 13.13 | 11.70 / 14.90 | 13.33 / 16.63 |

A module request took about 1.3 times as long as a native one. A whole settle can differ by more, because the
two builds' arithmetic differs in the last digits and cyclosporin then settles into one of two shapes (about
816 or 840 kJ/mol). At 10 iterations the module needed 721 requests, about 3.3 s of engine time, against the
native build's 355 and 1.2 s. At 5 iterations it was the module that needed fewer (872 against 1464).

A second run, at load 15 to 37, had module 95th percentiles of 4.36, 7.71, 10.47, 13.43 and 16.99 ms for the
five sizes. Counting every run instead of each request's best of 3, the module's 95th percentile at 10
iterations was 6.8 ms in the first run and 11.9 ms in the second, and its longest request 16.5 and 71 ms.

Smaller molecules, 10 iterations per request, in ms:

| Molecule (atoms) | Requests, native / module | Median, native / module | 95th percentile, native / module | Longest, native / module |
| --- | --- | --- | --- | --- |
| ethanol (9) | 19 / 19 | 0.06 / 0.11 | 0.11 / 0.15 | 0.11 / 0.15 |
| L-alanine (13) | 32 / 32 | 0.10 / 0.16 | 0.14 / 0.22 | 0.16 / 0.22 |
| glucose (24) | 34 / 34 | 0.25 / 0.31 | 0.31 / 0.51 | 0.32 / 0.56 |
| ibuprofen (33) | 37 / 36 | 0.38 / 0.56 | 0.44 / 0.80 | 0.48 / 0.82 |
| testosterone (49) | 38 / 41 | 0.67 / 1.03 | 0.85 / 1.32 | 0.94 / 1.47 |
| peptide (72) | 150 / 139 | 0.99 / 1.48 | 1.30 / 1.87 | 1.45 / 2.06 |
| sterol (74) | 83 / 81 | 1.22 / 1.58 | 1.47 / 1.90 | 1.66 / 2.06 |
| cholesteryl octanoate (97) | 127 / 134 | 1.49 / 2.22 | 1.91 / 2.82 | 2.15 / 3.12 |

`updateDrag` of a kept seed, as in [Time per drag frame](#time-per-drag-frame), in ms:

| Molecule (atoms) | Mean, native / module | Median, native / module | 95th percentile, native / module | Longest, native / module |
| --- | --- | --- | --- | --- |
| ethanol (9) | 0.06 / 0.09 | 0.05 / 0.09 | 0.07 / 0.14 | 0.09 / 0.26 |
| L-alanine (13) | 0.12 / 0.16 | 0.08 / 0.12 | 0.20 / 0.29 | 0.27 / 0.39 |
| glucose (24) | 0.31 / 0.40 | 0.38 / 0.47 | 0.52 / 0.69 | 0.66 / 0.94 |
| ibuprofen (33) | 0.20 / 0.28 | 0.18 / 0.24 | 0.26 / 0.39 | 0.92 / 1.34 |
| testosterone (49) | 0.65 / 0.83 | 0.36 / 0.48 | 1.41 / 1.83 | 1.85 / 2.35 |
| peptide (72) | 0.79 / 1.02 | 0.61 / 0.79 | 1.90 / 2.41 | 2.43 / 3.27 |
| sterol (74) | 1.21 / 1.60 | 0.74 / 1.00 | 2.66 / 3.41 | 4.56 / 6.24 |
| cholesteryl octanoate (97) | 1.16 / 1.47 | 0.77 / 1.01 | 3.04 / 3.69 | 3.80 / 4.95 |
| cyclosporin (196) | 3.33 / 4.25 | 2.26 / 2.92 | 8.62 / 10.77 | 11.23 / 21.57 |

The module's longest cyclosporin frame was 12.75 ms in the second run.

### Release of a pull

The module of run 52317872890 adds SessionUFF's terms for small flat rings, trivalent cations and rings of
three and four atoms, and after a release it settles the ring area for at most 40 more rounds of 12
iterations. For a molecule without these terms the session does the same work as before: 144 test pulls gave
the same shapes. These 144 pulls, 48 each on benzene, croconate and cyclopentadienone, were all timed;
the table below shows only benzene.

Time of the whole `endDrag` call, in ms, under Node 24 on the Intel i7-10700K Mac, load average 5 to 17,
28 December 2026. Each pull's best of 3 runs; pulls of 0.5 to 3.5 Å in several directions, slow and quick.
"Before" is the module of the first version of this change (run 52222293356), which has the terms but not
the longer settle of the ring area. The app's webviews were not measured.

| Molecule (atoms) | Pulls | Median, before / now (ms) | 95th percentile, before / now (ms) | Longest, before / now (ms) |
| --- | ---: | --- | --- | --- |
| squarate (8) | 48 | 0.8 / 1.6 | 1.0 / 2.2 | 1.1 / 2.6 |
| cyclobutanone (11) | 48 | 1.1 / 2.0 | 2.8 / 3.8 | 5.4 / 9.1 |
| N-methyl beta-lactam (13) | 48 | 1.2 / 3.5 | 2.3 / 5.4 | 2.6 / 6.0 |
| tropylium (14) | 48 | 1.3 / 2.1 | 1.5 / 3.9 | 1.6 / 4.2 |
| dibutyl squarate (34) | 144 | 3.5 / 10.5 | 4.2 / 17.9 | 6.5 / 22.5 |
| penicillin G (41) | 144 | 4.9 / 14.9 | 5.4 / 19.6 | 10.2 / 29.2 |
| squaraine, zwitterion (44) | 72 | 5.1 / 15.9 | 5.8 / 24.8 | 6.6 / 29.4 |
| squaraine, dihydroxy (46) | 72 | 5.1 / 21.7 | 6.0 / 31.0 | 6.0 / 35.2 |
| ezetimibe (51) | 144 | 6.5 / 18.6 | 7.4 / 24.1 | 8.8 / 33.5 |
| benzene (12), no such terms | 48 | 1.2 / 1.2 | 1.4 / 1.5 | 1.6 / 1.7 |

### Adaptive chunks for the 3D Workshop

`openAtomPull(...).optimize()` starts at 10 iterations and adapts each later `optimizeStep` within 1 to 50,
toward a 14 ms engine chunk and one request per display frame. On 2026-12-25, the Intel i7-10700K Mac
under Node 24, with the module of run 51684825261, took 224 ms wall time to converge (S)-ibuprofen (33 atoms, 11 frames, 2.69 ms
median), 168 ms for caffeine (24 atoms, 9 frames, 1.97 ms), 201 ms for testosterone (49 atoms, 9 frames,
5.21 ms), 3,021 ms for cyclosporin A (199 atoms, 93 frames, 13.97 ms median / 15.83 ms p95), and 6,133 ms
for a 300-atom peptide (181 frames, 14.00 ms median / 15.97 ms p95). Wall time includes a 16 ms pacer and
message overhead. All five converged from unrefined RDKit embedded seeds; none had a step undone, which then
ended a run and now goes on with a shorter chunk, so these figures stand. The complete protocol, machine
conditions and engine-time totals are in [Pulling atoms in Spin 3D: measurement](atom-pull.md#optimization-for-the-3d-workshop).
Windows, Linux and the app's webviews were not measured.

## The bench

```sh
node --import tsx scripts/engine3d-bench.mjs
```

It benches the built-in module only; the native helper was removed, and `--sidecar` is rejected
with an error. It runs the committed 43-atom smoke input (`inputs/hold200.jsonl`) and prints one table, in ms and
MB:

- **Time to the `ready` event**, from the same cold-start boundary for both: the factory call for
  the module, `spawn` for the helper. It is taken when that line is read. The helper prints `ready`
  before its initial relaxation and answers no ping until that ends, so stdout is read line by line.
  The module answers createSession in one call, so its `ready` line is read when the whole reply
  arrives.
- **Full createSession completion** (its last line), from the same boundary.
- **Reply times for the 200 held `updateDrag` frames:** median and 95th percentile.
- **The `endDrag` settle** reply.
- **Memory after the session:** for the module, the growth of `rss` and `arrayBuffers` in the Node
  process since before the load; for the helper, its resident size (`ps` on macOS and Linux,
  `tasklist` on Windows).

Results vary by machine, so the bench is never a CI step.

### Measurements

| Machine | Node bench: ready (ms) | Node bench: createSession (ms) | Node bench: updateDrag median / p95 (ms) | Node bench: settle (ms) | Node bench: memory (MB) | In-app log reply times (A-09's branch) |
| --- | --- | --- | --- | --- | --- | --- |
| MacBook (Apple silicon) | not measured yet | not measured yet | not measured yet | not measured yet | not measured yet | not measured yet |
| iMac (Intel) | not measured yet | not measured yet | not measured yet | not measured yet | not measured yet | not measured yet |
| Windows VM | not measured yet | not measured yet | not measured yet | not measured yet | not measured yet | not measured yet |

## Stop rules

The switch to the module stops if any of these holds on any machine:

| Measure | Stops the switch when |
| --- | --- |
| First session's time to the `ready` event | over 12 s anywhere, or more than 1 s above the helper's, from the same cold-start boundary on the same machine (owner question 5) |
| Drag frame reply, median | over 33 ms anywhere |
| Settle | over 2 s anywhere |
| Memory (worker and module) | more than 100 MB above the helper process (owner question 5) |

These stop nothing:

| Measure | Why it does not stop the switch |
| --- | --- |
| Disk size, engine values, log format | Not a stop condition. |
| Held drag updates replaced when a reply takes over 250 ms | The last target is the same. Skipped frames can change the settled geometry, but this happens only when a reply exceeds 250 ms, and each replacement is counted in the log line `replaced held updateDrag (<n> this session)`. |
| Switches in the app between A-09 and A-11 | The defaults apply. |
