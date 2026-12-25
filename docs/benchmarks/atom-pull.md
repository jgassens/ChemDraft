# Pulling atoms in Spin 3D: measurement

Run with `node scripts/atom-pull-benchmark.mjs` (about two minutes). It drives `openAtomPull` as the app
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
direction that is let go at the far end. Where a center, double bond or axis could be turned over, more
pulls try: the atom goes toward where it would be on the other side and a third as far again, out and
back, then out and let go. "At pointer" means the gap is at most 0.1 Å at the far point. "Back to start"
means the atom came within 0.1 Å of where it was grabbed.

**Every different reported shape is judged once,** during pulls and after settling, against the shape at
opening. A shape reported again (a state change that moved nothing) is not counted again.

- **Stereo:** every stereo element of the whole structure, **drawn or not**, is read from the opening
  shape and must read the same from every later one (`atomPullStereoJudge.ts`). Group labels are told
  apart by a mass number per label. Read two ways: RDKit's CIP labels of the 3D molfile with every
  hydrogen (ring and pseudoasymmetric centers too), and signed volumes for every center whose ligands
  all differ (carbon, sulfur, phosphorus), for double bonds, and for allene and hindered biaryl axes,
  which CIP does not read. A break is any change, a failure of the drawing's strict check, or a held
  center that turns over. A nitrogen's pyramid is judged only where it is held.
- **H pressed together on one atom:** two hydrogens of the same atom closer than 0.7 Å.
- **Other contacts:** any other two atoms that are not bonded to each other, closer than 0.7 Å.
- **Stretched:** a bond longer than 1.5 times its length at opening. Spin 3D places a label's placeholder
  far too close (about 0.85 Å), so a stand-in's bond is judged against the sum of the covalent radii if
  that is longer.

The run fails if a molecule doesn't open, an out-and-back pull doesn't come home, **more than a tenth of
a molecule's releases are put back**, a settled shape has an overlap or a bond stretched past 1.5 times,
any stereo change shows, or a pull loses its atom. One named exception to the tenth:
1-methylbicyclo[2.1.0]pentane, whose two rings are so strained that the engine's settle refuses every
release, as it would invert or flatten a stereocenter.

| Molecule | Atoms with H | Open ms (H / engine) | Frames: count, ms median / p95 | Pulls ended: at pointer / held | Back to start | Frames refused | Releases put back | Stereo elements (engine holds none of) | Stereo breaks of different shapes | Pulling: different shapes | Pulling: H pressed together on one atom | Pulling: other contacts | Pulling: stretched | Settled: shapes, overlaps, worst stretch |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ethanol | 9 | 145 / 54 | 288, 0.8 / 1.1 | 29 / 7 reach of 36 | 27 of 27 | 0 | 0 of 36 | 0 | 0 of 325 | 324 | 37, closest 0.41 A (H4-H6) | 0 | 70, worst 2.42x | 37, 0, 1.01x |
| cyclohexane | 18 | 1.5 / 13 | 192, 0.6 / 0.9 | 19 / 5 reach of 24 | 18 of 18 | 0 | 1 of 24 | 0 | 0 of 212 | 211 | 18, closest 0.17 A (H15-H16) | 9, closest 0.40 A (C1-H18) | 50, worst 2.17x | 24, 0, 1.02x |
| menthol | 31 | 1.5 / 9.5 | 788, 1.9 / 2.9 | 32 / 13 stereo, 3 reach of 48 | 36 of 36 | 0 | 0 of 48 | 6 | 0 of 670 | 669 | 0 | 0 | 50, worst 2.06x | 49, 0, 1.04x |
| beta-D-glucose | 24 | 0.7 / 6.4 | 708, 1.3 / 2.0 | 21 / 14 stereo, 1 reach of 36 | 27 of 27 | 0 | 0 of 36 | 10 | 0 of 293 | 292 | 0 | 0 | 27, worst 1.98x | 37, 0, 1.02x |
| caffeine | 24 | 0.8 / 7.9 | 386, 0.6 / 1.0 | 35 / 13 reach of 48 | 36 of 36 | 0 | 0 of 48 | 0 | 0 of 435 | 434 | 16, closest 0.28 A (H22-H23) | 0 | 141, worst 2.33x | 49, 0, 1.04x |
| (S)-ibuprofen | 33 | 1.0 / 6.6 | 558, 1.5 / 2.3 | 27 / 9 stereo of 36 | 27 of 27 | 0 | 0 of 36 | 2 | 0 of 281 | 280 | 5, closest 0.54 A (H16-H17) | 0 | 45, worst 2.18x | 37, 0, 1.02x |
| testosterone | 49 | 1.1 / 6.1 | 732, 2.1 / 3.2 | 34 / 11 stereo, 3 reach of 48 | 36 of 36 | 0 | 0 of 48 | 12 | 0 of 516 | 515 | 0 | 1, closest 0.68 A (O12-H35) | 59, worst 2.07x | 49, 0, 1.04x |
| atorvastatin | 76 | 2.2 / 11 | 385, 2.8 / 3.8 | 37 / 11 reach of 48 | 36 of 36 | 0 | 0 of 48 | 4 | 0 of 434 | 433 | 8, closest 0.35 A (H43-H44) | 2, closest 0.57 A (H59-H60) | 116, worst 2.07x | 49, 0, 1.02x |
| penicillin G | 41 | 1.5 / 8.6 | 427, 1.9 / 3.1 | 40 / 7 reach, 1 geometry of 48 | 36 of 36 | 8 | 0 of 48 | 6 | 0 of 433 | 432 | 0 | 4, closest 0.37 A (N19-H41) | 121, worst 2.11x | 49, 0, 1.08x |
| morphine | 40 | 1.0 / 8.9 | 447, 1.8 / 2.9 | 40 / 6 reach, 2 stereo of 48 | 36 of 36 | 0 | 0 of 48 | 10 | 0 of 411 | 410 | 15, closest 0.25 A (H39-H40) | 4, closest 0.45 A (C1-C20) | 90, worst 2.18x | 49, 0, 1.02x |
| strychnine | 47 | 1.2 / 7.0 | 558, 2.7 / 3.9 | 23 / 9 stereo, 4 reach of 36 | 27 of 27 | 0 | 0 of 36 | 12 | 0 of 304 | 303 | 0 | 0 | 49, worst 2.35x | 37, 0, 1.03x |
| Leu-enkephalin | 77 | 1.4 / 9.1 | 490, 2.9 / 5.7 | 42 / 3 reach, 1 geometry, 2 stereo of 48 | 36 of 36 | 1 | 0 of 48 | 6 | 0 of 418 | 417 | 0 | 0 | 95, worst 2.13x | 49, 0, 1.03x |
| paclitaxel | 113 | 3.3 / 14 | 386, 3.7 / 5.5 | 38 / 10 reach of 48 | 36 of 36 | 0 | 0 of 48 | 22 | 0 of 435 | 434 | 17, closest 0.33 A (H112-H113) | 0 | 133, worst 2.07x | 49, 0, 1.02x |
| cyclosporin A | 196 | 3.7 / 23 | 828, 8.8 / 14 | 33 / 13 stereo, 2 reach of 48 | 36 of 36 | 0 | 0 of 48 | 26 | 0 of 626 | 625 | 6, closest 0.38 A (H195-H196) | 2, closest 0.53 A (C1-H90) | 42, worst 2.20x | 49, 0, 1.04x |
| Tröger's base | 37 | 1.3 / 8.7 | 389, 0.7 / 1.3 | 39 / 9 reach of 48 | 36 of 36 | 0 | 0 of 48 | 0 | 0 of 432 | 431 | 2, closest 0.60 A (H36-H37) | 3, closest 0.54 A (H22-H23) | 136, worst 2.27x | 49, 0, 1.02x |
| 1-methylbicyclo[2.1.0]pentane | 16 | 1.0 / 7.7 | 1155, 1.3 / 2.1 | 22 / 26 stereo of 48 | 36 of 36 | 18 | 48 of 48 | 4 (1) | 0 of 115 | 115 | 0 | 0 | 22, worst 2.13x | 1, 0, 1.00x |
| (E)-cinnamic acid | 19 | 0.7 / 6.6 | 509, 1.2 / 1.9 | 34 / 10 reach, 4 stereo of 48 | 36 of 36 | 2 | 0 of 48 | 2 | 0 of 418 | 417 | 0 | 3, closest 0.62 A (C6-C9) | 123, worst 2.37x | 49, 0, 1.05x |
| L-alanine zwitterion | 13 | 0.5 / 4.8 | 628, 0.9 / 1.5 | 22 / 11 stereo, 3 reach of 36 | 27 of 27 | 0 | 0 of 36 | 2 | 0 of 267 | 266 | 2, closest 0.67 A (H11-H12) | 0 | 41, worst 2.41x | 37, 0, 1.10x |
| TEMPO (radical) | 29 | 1.1 / 5.4 | 288, 0.5 / 1.0 | 31 / 5 reach of 36 | 27 of 27 | 0 | 0 of 36 | 0 | 0 of 325 | 324 | 20, closest 0.15 A (H22-H23) | 2, closest 0.54 A (C5-H22) | 50, worst 2.08x | 37, 0, 1.02x |
| aza Tröger's base | 36 | 1.1 / 5.9 | 401, 0.6 / 1.1 | 37 / 11 reach of 48 | 36 of 36 | 17 | 0 of 48 | 0 | 0 of 425 | 424 | 8, closest 0.50 A (H26-H27) | 0 | 129, worst 2.33x | 49, 0, 1.01x |
| aza Tröger's base, other Kekulé | 36 | 1.7 / 9.5 | 401, 1.1 / 1.5 | 37 / 11 reach of 48 | 36 of 36 | 17 | 0 of 48 | 0 | 0 of 425 | 424 | 8, closest 0.50 A (H26-H27) | 0 | 129, worst 2.33x | 49, 0, 1.01x |
| quinolizidine | 27 | 1.1 / 7.6 | 327, 0.8 / 1.1 | 25 / 10 reach, 1 stereo of 36 | 27 of 27 | 36 | 0 of 36 | 0 | 0 of 316 | 315 | 4, closest 0.63 A (H17-H18) | 10, closest 0.53 A (C5-H19) | 82, worst 2.24x | 36, 0, 1.01x |
| quinuclidine | 21 | 1.2 / 5.9 | 397, 0.7 / 1.3 | 27 / 6 reach, 3 stereo of 36 | 27 of 27 | 11 | 0 of 36 | 0 | 0 of 347 | 346 | 13, closest 0.15 A (H13-H14) | 0 | 81, worst 2.26x | 37, 0, 1.01x |
| labels OH, NH2, Me | 17 | 0.8 / 5.7 | 442, 0.6 / 1.0 | 29 / 2 reach, 5 stereo of 36 | 27 of 27 | 0 | 0 of 36 | 2 | 0 of 300 | 299 | 23, closest 0.19 A (H14-H15) | 0 | 58, worst 2.23x | 37, 0, 1.03x |
| anisole, label OMe | 13 | 1.0 / 7.1 | 389, 0.5 / 0.7 | 34 / 14 reach of 48 | 36 of 36 | 1 | 0 of 48 | 0 | 0 of 415 | 414 | 0 | 14, closest 0.12 A (C3-C5) | 144, worst 2.33x | 47, 0, 1.02x |
| label Ph | 16 | 0.9 / 5.4 | 289, 0.4 / 0.6 | 28 / 8 reach of 36 | 27 of 27 | 1 | 0 of 36 | 0 | 0 of 316 | 315 | 0 | 11, closest 0.22 A (H14-H15) | 88, worst 2.59x | 37, 0, 1.03x |
| label CO2H | 21 | 0.7 / 5.7 | 394, 0.5 / 0.9 | 35 / 13 reach of 48 | 36 of 36 | 1 | 0 of 48 | 0 | 0 of 430 | 429 | 0 | 0 | 143, worst 2.35x | 49, 0, 1.01x |
| label R1 | 16 | 0.8 / 6.7 | 678, 1.3 / 1.9 | 21 / 13 stereo, 2 reach of 36 | 27 of 27 | 0 | 0 of 36 | 2 | 0 of 450 | 449 | 13, closest 0.31 A (H14-H16) | 0 | 42, worst 2.27x | 37, 0, 1.02x |
| sugar, labels OMe and OAc | 24 | 1.2 / 5.7 | 681, 1.5 / 2.2 | 23 / 13 stereo of 36 | 27 of 27 | 0 | 0 of 36 | 10 | 0 of 389 | 388 | 0 | 0 | 17, worst 2.18x | 37, 0, 1.03x |
| undrawn, label Ph beside CH3 | 12 | 0.7 / 5.3 | 985, 0.8 / 1.4 | 24 / 19 stereo, 1 reach of 44 | 31 of 31 | 0 | 0 of 44 | 2 | 0 of 438 | 437 | 1, closest 0.67 A (H10-H11) | 5, closest 0.46 A (O3-H8) | 40, worst 2.27x | 45, 0, 1.02x |
| undrawn, label OMe beside OH | 13 | 1.2 / 6.7 | 542, 0.7 / 1.1 | 34 / 5 reach, 5 stereo of 44 | 31 of 31 | 0 | 0 of 44 | 2 | 0 of 397 | 396 | 10, closest 0.14 A (H11-H12) | 1, closest 0.62 A (O3-C4) | 78, worst 2.31x | 45, 0, 1.02x |
| undrawn, label CO2H beside CH2OH | 15 | 0.8 / 6.1 | 985, 1.1 / 1.7 | 22 / 21 stereo, 1 reach of 44 | 31 of 31 | 0 | 0 of 44 | 2 | 0 of 574 | 573 | 6, closest 0.55 A (H13-H14) | 3, closest 0.31 A (O1-C3) | 41, worst 2.23x | 45, 0, 1.02x |
| undrawn, labels Et and OMe | 12 | 0.9 / 5.9 | 761, 0.7 / 1.3 | 30 / 12 stereo, 2 reach of 44 | 31 of 31 | 0 | 0 of 44 | 2 | 0 of 441 | 440 | 0 | 0 | 37, worst 2.13x | 45, 0, 1.01x |
| wedged, label Ph | 12 | 1.1 / 6.7 | 985, 0.7 / 1.8 | 24 / 19 stereo, 1 reach of 44 | 31 of 31 | 0 | 0 of 44 | 2 | 0 of 438 | 437 | 1, closest 0.67 A (H10-H11) | 5, closest 0.46 A (O3-H8) | 40, worst 2.27x | 45, 0, 1.02x |
| alkene, labels Ph and Et | 15 | 1.4 / 9.9 | 425, 1.7 / 2.3 | 31 / 6 reach, 3 stereo of 40 | 29 of 29 | 0 | 0 of 40 | 1 | 0 of 354 | 353 | 4, closest 0.43 A (H14-H15) | 16, closest 0.35 A (C4-H15) | 85, worst 2.27x | 41, 0, 1.02x |
| methyl phenyl sulfoxide, undrawn | 17 | 1.4 / 5.9 | 539, 0.8 / 1.5 | 39 / 10 reach, 3 stereo of 52 | 38 of 38 | 0 | 1 of 52 | 2 | 0 of 472 | 471 | 0 | 0 | 131, worst 2.35x | 52, 0, 1.02x |
| methyl phenyl sulfoxide, drawn | 17 | 1.2 / 7.1 | 533, 1.7 / 2.5 | 38 / 11 reach, 3 stereo of 52 | 38 of 38 | 2 | 1 of 52 | 2 | 0 of 492 | 491 | 0 | 1, closest 0.59 A (H11-H15) | 144, worst 2.36x | 52, 0, 1.03x |
| methylphenylpropylphosphine | 26 | 1.3 / 8.0 | 500, 0.9 / 1.8 | 41 / 9 reach, 2 stereo of 52 | 38 of 38 | 1 | 0 of 52 | 1 | 0 of 533 | 532 | 0 | 1, closest 0.69 A (H19-H26) | 136, worst 2.36x | 53, 0, 1.02x |
| penta-2,3-diene | 13 | 1.1 / 8.9 | 831, 1.0 / 1.6 | 21 / 17 stereo, 4 reach of 42 | 30 of 30 | 0 | 1 of 42 | 1 | 0 of 519 | 519 | 1, closest 0.67 A (H11-H12) | 6, closest 0.32 A (H7-H13) | 70, worst 2.42x | 42, 0, 1.04x |
| 2,2'-dimethyl-6,6'-dimethoxybiphenyl | 36 | 2.4 / 8.6 | 942, 1.7 / 3.5 | 36 / 5 reach, 1 geometry, 12 stereo of 54 | 39 of 39 | 1 | 2 of 54 | 1 | 0 of 500 | 499 | 14, closest 0.31 A (H34-H36) | 18, closest 0.28 A (C10-H29) | 132, worst 2.08x | 53, 0, 1.03x |
| julolidine | 28 | 1.7 / 9.2 | 292, 1.0 / 1.6 | 29 / 7 reach of 36 | 27 of 27 | 0 | 0 of 36 | 0 | 0 of 321 | 320 | 4, closest 0.30 A (H27-H28) | 9, closest 0.33 A (C7-H20) | 108, worst 2.15x | 37, 0, 1.02x |
| lilolidine | 25 | 1.1 / 8.4 | 288, 0.8 / 1.2 | 27 / 9 reach of 36 | 27 of 27 | 0 | 0 of 36 | 0 | 0 of 317 | 316 | 7, closest 0.08 A (H24-H25) | 0 | 112, worst 2.31x | 37, 0, 1.03x |
| fused enamine | 25 | 1.3 / 7.3 | 328, 0.8 / 1.3 | 25 / 10 reach, 1 stereo of 36 | 27 of 27 | 0 | 0 of 36 | 2 | 0 of 312 | 311 | 11, closest 0.24 A (H24-H25) | 3, closest 0.62 A (C6-H19) | 95, worst 2.22x | 37, 0, 1.01x |
| hexahydropyridoquinoline | 28 | 1.4 / 7.5 | 297, 0.7 / 1.0 | 27 / 9 reach of 36 | 27 of 27 | 0 | 0 of 36 | 0 | 0 of 330 | 329 | 7, closest 0.18 A (H22-H23) | 5, closest 0.61 A (C7-H23) | 134, worst 2.39x | 37, 0, 1.02x |
| fused indoline | 28 | 0.9 / 6.1 | 353, 0.8 / 1.4 | 25 / 9 reach, 1 geometry, 1 stereo of 36 | 27 of 27 | 0 | 0 of 36 | 2 | 0 of 306 | 305 | 2, closest 0.67 A (H27-H28) | 11, closest 0.18 A (H16-H28) | 101, worst 2.37x | 37, 0, 1.01x |
| hexahydropyrroloindole | 25 | 0.9 / 8.0 | 341, 0.7 / 1.5 | 25 / 10 reach, 1 stereo of 36 | 27 of 27 | 0 | 0 of 36 | 2 | 0 of 319 | 318 | 3, closest 0.19 A (H24-H25) | 0 | 124, worst 2.33x | 37, 0, 1.02x |
| benzoquinuclidine | 25 | 0.8 / 7.1 | 682, 1.1 / 1.7 | 21 / 12 stereo, 3 reach of 36 | 27 of 27 | 0 | 0 of 36 | 0 | 0 of 408 | 407 | 38, closest 0.10 A (H18-H19) | 0 | 64, worst 2.29x | 37, 0, 1.01x |
| DABCO | 20 | 0.9 / 6.3 | 303, 0.6 / 0.9 | 26 / 9 reach, 1 stereo of 36 | 27 of 27 | 22 | 0 of 36 | 0 | 0 of 317 | 316 | 21, closest 0.35 A (H17-H18) | 1, closest 0.67 A (C8-H14) | 79, worst 2.26x | 37, 0, 1.02x |
| hexamethylenetetramine | 22 | 1.0 / 5.9 | 325, 0.6 / 0.9 | 25 / 5 stereo, 6 reach of 36 | 27 of 27 | 67 | 1 of 36 | 0 | 0 of 269 | 268 | 34, closest 0.09 A (H13-H14) | 7, closest 0.34 A (N6-H12) | 68, worst 2.27x | 29, 0, 1.01x |
| 2-quinuclidone | 20 | 1.2 / 6.9 | 478, 0.6 / 1.1 | 35 / 4 stereo, 9 reach of 48 | 36 of 36 | 50 | 0 of 48 | 0 | 0 of 390 | 389 | 2, closest 0.62 A (H19-H20) | 0 | 103, worst 2.28x | 49, 0, 1.01x |

**Totals:** 50 molecules, 2,108 pulls, 26,256 engine frames, 19,610 different shapes.

- **Stereo changes: 0.**
- **Came home: 1,564 of 1,564** out-and-back pulls. **Settled shapes:** no overlaps, worst bond 1.10
  times its length at opening.
- **Pulls ended:** 1,499 at the pointer; the rest were held by stereo (290), the engine's reach limit
  (315) or geometry (4).
- **Frames refused: 256,** none shown. 247 are a center that turned over, on the engine, against the
  drawing or a held center. 9, in 8 molecules, had **no finite energy**: a drag frame the engine marks
  `running` with `energy: null` and no warning. A refused point is asked once more after the engine
  starts over, and the count includes that second answer.
- **Put back: 55 of 2,108 releases.** 48 are 1-methylbicyclo[2.1.0]pentane. The other 7: the engine's
  own settle (cyclohexane 1, a hydrogen left on another atom; the sulfoxides 1 each; penta-2,3-diene 1;
  the biaryl 2) and hexamethylenetetramine 1, a nitrogen turning over.
- **Open:** hydrogens took 0.5–3.7 ms per molecule, 145 ms for the first, which loads RDKit. The engine
  took 5–23 ms, 54 ms for the first module start.
- **Frames** took 0.4–8.8 ms median, and 14 ms p95 at worst (cyclosporin A, 196 atoms).

## What the engine holds, and how it is told

Undrawn stereocenters, double bonds, sulfoxides, phosphines, allenes and hindered biaryls all kept the
hand they opened with, and the engine named none of them as not held. It can only hold what it can tell
apart. A group label goes to it as one stand-in atom (carbon for Ph, oxygen for OMe), so each stand-in
carries its label's mass number (`M  ISO`), which the engine reads for its ligand classes and for nothing
else. Without it, "Ph" beside CH3 looked like two methyls, and pulls turned the undrawn center over.

## Which centers are held

An atom with three ring bonds keeps its side if it has four ligands, or if it has three and the volume of
its three unit bond vectors is at least **0.62** at the start (about 0.77 for a tetrahedral amine). One
exception: a nitrogen on an aromatic ring or an alkene is left free unless it is a bridgehead.

Measured on 12 conformers of each molecule (three-ligand ring junctions):

| Ring nitrogen or junction | Volume | Turns over freely |
|---|---|---|
| Flat: aromatic and alkene carbons, strychnine's lactam N | 0.00–0.26 | |
| Enamines | 0.15–0.39 | yes |
| Manxine, 1-azabicyclo[4.3.3]dodecane (large, flexible cages) | 0.22–0.47 | yes |
| Fused lactams | 0.41–0.42 | yes |
| Fused anilines | 0.19–0.94 | yes, if not caged |
| Alkyl amines: quinolizidine, indolizidine, pyrrolizidine, penicillin, strychnine, Tröger's bases, yohimbine and berbine cores, isoindoline fused | 0.65–0.80 | held |
| Caged: quinuclidine, DABCO, hexamethylenetetramine, 2-quinuclidone, 1-azaadamantane, small bicycles | 0.65–0.96 | cannot |
| Twisted lactams in bicyclo[3.3.1] and [4.3.1] | 0.38–0.58 | see below |

Morphine's nitrogen has only two ring bonds, so it is not held.

- **Alkyl amines and lactams** part between 0.58 and 0.65; 0.62 is in that gap.
- **Anilines and enamines** do not part from amines by any number: lilolidine (0.66) and a
  hexahydropyrroloindole (0.76) are as pyramidal as quinolizidine. Held, their pulls were put back 10 and
  4 times of 42; free, 0 and 1. Hence the exception, which also frees julolidine and the enamines
  whatever their shape. Tröger's base and benzoquinuclidine are anilines too, and a bridge holds them.
- A held amine such as quinolizidine inverts quickly in a flask: a pull does not quietly make the other
  form.

## Verdict

No reported shape changed a stereo element, every settled shape was clean, and every out-and-back pull
came home.

**Not reliable:**

- **1-methylbicyclo[2.1.0]pentane**, and 1-azabicyclo[1.1.0]butane (measured apart, 24 of 24 releases put
  back): they can be pulled, but the engine's settle rejects every release, so no pull is kept.
- **Twisted lactams in small cages.** The engine turns the bridgehead nitrogen of the bicyclo[3.3.1] and
  [4.3.1] lactams over in shown shapes (18 of 685 and 55 of 648, in pulls aimed at the nitrogen and its
  neighbors in six directions). Holding every bridgehead whose system has a one-atom bridge would stop
  it, and leave the large flexible cages free; held, those two were put back 4 and 5 times of 42. Not
  done.
- **Pulls aimed straight at a held ring-fused amine** can be refused more often than one in ten: an
  isoindoline fused to piperidine was put back 5 times of 42 in the same six-direction pulls.

The shapes shown **during** a pull are not clean, and that is the engine's drag, not the controller. The
engine moves the pulled atom straight to the pointer (bonds may stretch up to 2.05–2.55 times their rest
length; `clampToDragReach`) and runs 3 optimizer steps per frame. It asks for no more frames once the
atom reaches the pointer, so the rest of the molecule lags. Of 19,562 different shapes shown during
pulls:

- 4,295 had a bond more than 1.5 times its length, the worst 2.59 times.
- 381, in 34 of the 50 molecules, had hydrogens of one atom pressed closer than 0.7 Å, the closest
  0.08 Å. The engine's own notes record this (engine3d_session.cpp, "drag frames press two hydrogens on
  the carbon to 0.10-0.13 A apart").
- 157, in 27 molecules, had another contact below 0.7 Å, the closest 0.12 Å.

Every settle parted them again. Interactive 3D stretches the same way, Spin 3D does not show added
hydrogens, and a view that shows them has to deal with it.
