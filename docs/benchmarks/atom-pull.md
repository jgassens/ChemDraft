# Pulling atoms in Spin 3D: measurement

Run with `node scripts/atom-pull-benchmark.mjs` (one to a few minutes). It drives `openAtomPull` as the app
will, with Spin 3D's own conformer as the shape and the real engine module (`keepSeed`, UFF). Measured
2026-12-25 on macOS, Intel Core i7-10700K, Node 24, while the machine was busy with other work. Windows
and Linux were not measured.

**Stand-ins for the workers.** The engine module runs behind a Node stand-in for its worker, and the
conformer worker runtime that places the hydrogens runs in the same process, both on the calling thread.
Messages are cloned and passed asynchronously as a worker's are. So the loading times below leave out
what the app adds: creating the two Web Workers, and fetching and compiling their scripts and WASM
(the engine module and RDKit) in the webview. That was not measured.

**Per molecule:** up to four atoms pulled (a ring atom, a middle atom, a terminal heavy atom, an added
hydrogen). Each atom goes 1, 2 and 4 Å out in three directions, in 0.5 Å pointer steps with up to 30
resting frames at the end, back to the start, and is let go. Each atom also gets one 2 Å pull per
direction that is let go at the far end. "At pointer" means the gap is at most 0.1 Å at the far point.
"Back to start" means the atom came within 0.1 Å of where it was grabbed.

**Every different reported shape is judged once,** during pulls and after settling, against the shape at
opening. A shape reported again (a state change that moved nothing) is not counted again.

- **Stereo:** a break is a CIP label RDKit reads from the whole 3D shape (hydrogens included) that
  differs from the drawing, a failure of the drawing's strict check, or a held center that turns over.
  For CIP a placeholder label is read as a carbon in both, and a stand-in's hydrogens are left out.
- **H pressed together on one atom:** two hydrogens of the same atom closer than 0.7 Å.
- **Other contacts:** any other two atoms that are not bonded to each other, closer than 0.7 Å.
- **Stretched:** a bond longer than 1.5 times its length at opening. Spin 3D places a label's placeholder
  far too close (about 0.85 Å), so a stand-in's bond is judged against the sum of the covalent radii if
  that is longer.

The run fails if a molecule doesn't open, an out-and-back pull doesn't come home, a settled shape has an
overlap or a bond stretched past 1.5 times, any stereo break shows, or a pull loses its atom.

| Molecule | Atoms with H | Open ms (H / engine) | Frames: count, ms median / p95 | Pulls ended: at pointer / held | Back to start | Put back | Stereo breaks of different shapes | Pulling: different shapes | Pulling: H pressed together on one atom | Pulling: other contacts | Pulling: stretched | Settled: shapes, overlaps, worst stretch |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ethanol | 9 | 93 / 40 | 288, 0.5 / 0.9 | 29 / 7 reach of 36 | 27 of 27 | 0 | 0 of 325 | 324 | 37, closest 0.41 Å (H4-H6) | 0 | 70, worst 2.42× | 37, 0, 1.01× |
| cyclohexane | 18 | 1.3 / 15 | 192, 0.5 / 0.9 | 19 / 5 reach of 24 | 18 of 18 | 1 | 0 of 212 | 211 | 18, closest 0.17 Å (H15-H16) | 9, closest 0.40 Å (C1-H18) | 50, worst 2.17× | 24, 0, 1.02× |
| menthol | 31 | 1.1 / 9.5 | 788, 1.7 / 2.5 | 32 / 13 stereo, 3 reach of 48 | 36 of 36 | 0 | 0 of 670 | 669 | 0 | 0 | 50, worst 2.06× | 49, 0, 1.04× |
| beta-D-glucose | 24 | 0.8 / 7.5 | 708, 1.3 / 2.1 | 21 / 14 stereo, 1 reach of 36 | 27 of 27 | 0 | 0 of 293 | 292 | 0 | 0 | 27, worst 1.98× | 37, 0, 1.02× |
| caffeine | 24 | 1.1 / 9.2 | 386, 0.6 / 1.0 | 35 / 13 reach of 48 | 36 of 36 | 0 | 0 of 435 | 434 | 16, closest 0.28 Å (H22-H23) | 0 | 141, worst 2.33× | 49, 0, 1.04× |
| (S)-ibuprofen | 33 | 1.2 / 6.1 | 558, 1.5 / 2.2 | 27 / 9 stereo of 36 | 27 of 27 | 0 | 0 of 281 | 280 | 5, closest 0.54 Å (H16-H17) | 0 | 45, worst 2.18× | 37, 0, 1.02× |
| testosterone | 49 | 1.0 / 6.2 | 732, 2.2 / 3.4 | 34 / 11 stereo, 3 reach of 48 | 36 of 36 | 0 | 0 of 516 | 515 | 0 | 1, closest 0.68 Å (O12-H35) | 59, worst 2.07× | 49, 0, 1.04× |
| atorvastatin | 76 | 1.6 / 12 | 385, 2.3 / 3.5 | 37 / 11 reach of 48 | 36 of 36 | 0 | 0 of 434 | 433 | 8, closest 0.35 Å (H43-H44) | 2, closest 0.57 Å (H59-H60) | 116, worst 2.07× | 49, 0, 1.02× |
| penicillin G | 41 | 1.5 / 8.0 | 393, 1.6 / 2.4 | 37 / 11 reach of 48 | 36 of 36 | 0 | 0 of 419 | 418 | 0 | 1, closest 0.34 Å (N19-H41) | 126, worst 2.36× | 49, 0, 1.08× |
| morphine | 40 | 1.0 / 6.6 | 447, 1.7 / 2.7 | 40 / 6 reach, 2 stereo of 48 | 36 of 36 | 0 | 0 of 411 | 410 | 15, closest 0.25 Å (H39-H40) | 4, closest 0.45 Å (C1-C20) | 90, worst 2.18× | 49, 0, 1.02× |
| strychnine | 47 | 1.1 / 7.3 | 558, 2.5 / 3.6 | 23 / 9 stereo, 4 reach of 36 | 27 of 27 | 0 | 0 of 304 | 303 | 0 | 0 | 49, worst 2.35× | 37, 0, 1.03× |
| Leu-enkephalin | 77 | 2.4 / 7.7 | 512, 2.5 / 4.3 | 41 / 3 reach, 1 geometry, 3 stereo of 48 | 36 of 36 | 0 | 0 of 401 | 400 | 0 | 0 | 83, worst 2.13× | 49, 0, 1.03× |
| paclitaxel | 113 | 2.1 / 12 | 386, 4.6 / 6.0 | 38 / 10 reach of 48 | 36 of 36 | 0 | 0 of 435 | 434 | 17, closest 0.33 Å (H112-H113) | 0 | 133, worst 2.07× | 49, 0, 1.02× |
| cyclosporin A | 196 | 3.2 / 20 | 828, 8.2 / 13 | 33 / 13 stereo, 2 reach of 48 | 36 of 36 | 0 | 0 of 626 | 625 | 6, closest 0.38 Å (H195-H196) | 2, closest 0.53 Å (C1-H90) | 42, worst 2.20× | 49, 0, 1.04× |
| Tröger's base | 37 | 1.3 / 9.0 | 389, 0.7 / 1.1 | 39 / 9 reach of 48 | 36 of 36 | 0 | 0 of 432 | 431 | 2, closest 0.60 Å (H36-H37) | 3, closest 0.54 Å (H22-H23) | 136, worst 2.27× | 49, 0, 1.02× |
| 1-methylbicyclo[2.1.0]pentane | 16 | 0.8 / 5.5 | 1155, 1.6 / 2.6 | 22 / 26 stereo of 48 | 36 of 36 | 48 | 0 of 115 | 115 | 0 | 0 | 22, worst 2.13× | 1, 0, 1.00× |
| (E)-cinnamic acid | 19 | 1.2 / 6.8 | 538, 1.3 / 2.1 | 33 / 10 reach, 1 catching-up, 4 stereo of 48 | 36 of 36 | 0 | 0 of 410 | 409 | 0 | 3, closest 0.62 Å (C6-C9) | 120, worst 2.37× | 49, 0, 1.05× |
| L-alanine zwitterion | 13 | 0.6 / 7.3 | 628, 1.0 / 1.8 | 22 / 11 stereo, 3 reach of 36 | 27 of 27 | 0 | 0 of 267 | 266 | 2, closest 0.67 Å (H11-H12) | 0 | 41, worst 2.41× | 37, 0, 1.10× |
| TEMPO (radical) | 29 | 0.8 / 5.7 | 288, 0.6 / 1.0 | 31 / 5 reach of 36 | 27 of 27 | 0 | 0 of 325 | 324 | 20, closest 0.15 Å (H22-H23) | 2, closest 0.54 Å (C5-H22) | 50, worst 2.08× | 37, 0, 1.02× |
| aza Tröger's base | 36 | 1.4 / 6.4 | 401, 0.7 / 1.2 | 37 / 11 reach of 48 | 36 of 36 | 0 | 0 of 425 | 424 | 8, closest 0.50 Å (H26-H27) | 0 | 129, worst 2.33× | 49, 0, 1.01× |
| aza Tröger's base, other Kekulé | 36 | 0.9 / 6.4 | 401, 1.0 / 1.5 | 37 / 11 reach of 48 | 36 of 36 | 0 | 0 of 425 | 424 | 8, closest 0.50 Å (H26-H27) | 0 | 129, worst 2.33× | 49, 0, 1.01× |
| quinolizidine | 27 | 0.9 / 9.5 | 327, 0.7 / 1.2 | 25 / 10 reach, 1 stereo of 36 | 27 of 27 | 0 | 0 of 316 | 315 | 4, closest 0.63 Å (H17-H18) | 10, closest 0.53 Å (C5-H19) | 82, worst 2.24× | 36, 0, 1.01× |
| quinuclidine | 21 | 1.1 / 6.7 | 397, 0.8 / 1.5 | 27 / 6 reach, 3 stereo of 36 | 27 of 27 | 0 | 0 of 347 | 346 | 13, closest 0.15 Å (H13-H14) | 0 | 81, worst 2.26× | 37, 0, 1.01× |
| labels OH, NH2, Me | 17 | 1.2 / 6.7 | 442, 0.6 / 1.1 | 29 / 2 reach, 5 stereo of 36 | 27 of 27 | 0 | 0 of 300 | 299 | 23, closest 0.19 Å (H14-H15) | 0 | 58, worst 2.23× | 37, 0, 1.03× |
| anisole, label OMe | 13 | 0.8 / 5.1 | 390, 0.4 / 0.8 | 35 / 13 reach of 48 | 36 of 36 | 0 | 0 of 416 | 415 | 0 | 11, closest 0.39 Å (C3-C5) | 140, worst 2.33× | 47, 0, 1.02× |
| label Ph | 16 | 0.9 / 8.4 | 288, 0.5 / 0.8 | 28 / 8 reach of 36 | 27 of 27 | 0 | 0 of 311 | 310 | 0 | 10, closest 0.22 Å (H14-H15) | 88, worst 2.59× | 37, 0, 1.03× |
| label CO2H | 21 | 0.9 / 6.2 | 395, 0.5 / 0.9 | 36 / 12 reach of 48 | 36 of 36 | 0 | 0 of 427 | 426 | 0 | 0 | 142, worst 2.32× | 49, 0, 1.02× |
| label R1 | 16 | 0.6 / 6.4 | 678, 1.2 / 1.9 | 21 / 13 stereo, 2 reach of 36 | 27 of 27 | 0 | 0 of 450 | 449 | 13, closest 0.31 Å (H14-H16) | 0 | 42, worst 2.27× | 37, 0, 1.02× |
| sugar, labels OMe and OAc | 24 | 1.4 / 5.8 | 681, 1.6 / 2.5 | 23 / 13 stereo of 36 | 27 of 27 | 0 | 0 of 389 | 388 | 0 | 0 | 17, worst 2.18× | 37, 0, 1.03× |

**Totals:** 29 molecules, 1,224 pulls, 14,559 engine frames, 11,117 different shapes.

- **Stereo breaks: 0.**
- **Came home: 918 of 918** out-and-back pulls. **Settled shapes:** no overlaps, worst bond 1.10 times its
  length at opening.
- **Pulls ended:** 891 at the pointer; the rest were held by stereo, the engine's reach limit, geometry
  (1), or were still catching up (1).
- **Frames refused: 104,** none shown. Each is a center that turned over: 1-methylbicyclo[2.1.0]pentane
  (C2), quinolizidine (N4), both aza Tröger's bases (N9), quinuclidine (N3) and penicillin G (N19). A
  refused point is asked once more after the engine starts over, and the count includes that second
  answer. No frame of morphine, strychnine or paclitaxel was refused.
- **Put back: 49.** All are settles the engine itself put back: 48 on 1-methylbicyclo[2.1.0]pentane
  (it would invert or flatten a stereocenter) and 1 on cyclohexane (a hydrogen left on another atom).
- **Group labels** (OMe, OAc, Ph, CO2H, R1) open and pull as stand-ins.
- **Open:** hydrogens took 0.6–3.2 ms per molecule, 93 ms for the first, which loads RDKit. The engine
  took 5–20 ms, 40 ms for the first module start.
- **Frames** took 0.4–8.2 ms median, and 13 ms p95 at worst (cyclosporin A, 196 atoms).

## Which centers are held

An atom with three ring bonds keeps its side if it has four ligands, or if it has three and the volume of
its three unit bond vectors is at least 0.35 at the start (about 0.77 for a tetrahedral amine). Measured
on the starting shapes of the ring junctions here:

| Three-ligand junction | Volume |
|---|---|
| Flat: aromatic and alkene carbons | up to 0.17 (paclitaxel C3) |
| Flat: strychnine's lactam nitrogen | 0.26 |
| Pyramidal nitrogen: strychnine, penicillin, Tröger's bases, quinolizidine, quinuclidine | 0.69–0.79 |

0.35 sits in the gap. It also holds the nitrogen of a fused amine such as quinolizidine, which inverts
quickly in a flask: a pull does not quietly make the other form.

## Verdict

No reported shape broke stereo, every settled shape was clean, and every out-and-back pull came home.

**Not reliable:** 1-methylbicyclo[2.1.0]pentane. It can be pulled, but the engine's settle rejects every
release, so no pull is kept.

The shapes shown **during** a pull are not clean, and that is the engine's drag, not the controller. The
engine moves the pulled atom straight to the pointer (bonds may stretch up to 2.05–2.55 times their rest
length; `clampToDragReach`) and runs 3 optimizer steps per frame. It asks for no more frames once the
atom reaches the pointer, so the rest of the molecule lags. Of 11,089 different shapes shown during
pulls:

- 2,358 had a bond more than 1.5 times its length, the worst 2.59 times.
- 215, in 17 of the 29 molecules, had hydrogens of one atom pressed closer than 0.7 Å, the closest
  0.15 Å. The engine's own notes record this (engine3d_session.cpp, "drag frames press two hydrogens on
  the carbon to 0.10-0.13 A apart").
- 58, in 12 molecules, had another contact below 0.7 Å, the closest 0.22 Å.

Every settle parted them again. Interactive 3D stretches the same way, Spin 3D does not show added
hydrogens, and a view that shows them has to deal with it.
