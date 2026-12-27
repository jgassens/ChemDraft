# Pulling atoms in Spin 3D: measurement

Run with `node scripts/atom-pull-benchmark.mjs` (about three minutes). It drives `openAtomPull` as the app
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
back, then out and let go. That includes each three-bonded nitrogen of the ring-nitrogen molecules and
each of its neighbors, aimed straight through the other side. "At pointer" means the gap is at most 0.1 Å at the far point. "Back to start"
means the atom came within 0.1 Å of where it was grabbed.

**Every different reported shape is judged once,** during pulls and after settling, against the shape at
opening. A shape reported again (a state change that moved nothing) is not counted again.

- **Stereo:** every stereo element of the whole structure, **drawn or not**, is read from the opening
  shape and must read the same from every later one (`atomPullStereoJudge.ts`). Group labels are told
  apart by a mass number per label. Read two ways: RDKit's CIP labels of the 3D molfile with every
  hydrogen (ring and pseudoasymmetric centers too), and signed volumes for every center whose ligands
  all differ (carbon, sulfur, phosphorus), for double bonds, and for allene and hindered biaryl axes,
  which CIP does not read. A break is any change, a failure of the drawing's strict check, or a held
  center that turns over.
- **Ring nitrogens:** the judge finds those that cannot turn over itself, from the ring list RDKit puts
  in the molecule's JSON (three ring bonds, and a ring of three or four atoms or two rings that share two
  bonds or more along a path that ends at the nitrogen), not from the rule the pull uses. Each with a
  clear side at opening must stay on it in every shape. Strychnine's is named to it by hand, since RDKit's rings don't show that cage. (With the
  pull's nitrogen rule switched off, the judge reported 7 to 90 turned-over shapes in each of
  strychnine, DABCO, the ethano-bridged Tröger's base, the cephem core and the [4.3.1] lactam.)
- **H pressed together on one atom:** two hydrogens of the same atom closer than 0.7 Å.
- **Other contacts:** any other two atoms that are not bonded to each other, closer than 0.7 Å.
- **Stretched:** a bond longer than 1.5 times its length at opening. Spin 3D places a label's placeholder
  far too close (about 0.85 Å), so a stand-in's bond is judged against the sum of the covalent radii if
  that is longer.

The run fails if a molecule doesn't open, an out-and-back pull doesn't come home, **more than a tenth of
a molecule's releases are put back**, a settled shape has an overlap or a bond stretched past 1.5 times,
any stereo change shows, or a pull loses its atom. Exceptions are named: two molecules that can't open,
and four cages that may have more than a tenth put back (see the verdict).

| Molecule | Atoms with H | Open ms (H / engine) | Frames: count, ms median / p95 | Pulls ended: at pointer / held | Back to start | Frames refused | Releases put back (of them in pulls aimed through a plane) | Stereo elements (engine holds none of; ring nitrogens) | Stereo breaks of different shapes | Pulling: different shapes | Pulling: H pressed together on one atom | Pulling: other contacts | Pulling: stretched | Settled: shapes, overlaps, worst stretch |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ethanol | 9 | 214 / 76 | 288, 1.0 / 1.6 | 29 / 7 reach of 36 | 27 of 27 | 0 | 0 of 36 | 0 | 0 of 325 | 324 | 37, closest 0.41 A (H4-H6) | 0 | 70, worst 2.42x | 37, 0, 1.01x |
| cyclohexane | 18 | 2.8 / 21 | 192, 1.1 / 1.7 | 19 / 5 reach of 24 | 18 of 18 | 0 | 1 of 24 | 0 | 0 of 212 | 211 | 18, closest 0.17 A (H15-H16) | 9, closest 0.40 A (C1-H18) | 50, worst 2.17x | 24, 0, 1.02x |
| menthol | 31 | 2.0 / 11 | 788, 3.0 / 4.2 | 32 / 13 stereo, 3 reach of 48 | 36 of 36 | 0 | 0 of 48 | 6 | 0 of 670 | 669 | 0 | 0 | 50, worst 2.06x | 49, 0, 1.04x |
| beta-D-glucose | 24 | 1.9 / 12 | 708, 2.7 / 3.8 | 21 / 14 stereo, 1 reach of 36 | 27 of 27 | 0 | 0 of 36 | 10 | 0 of 293 | 292 | 0 | 0 | 27, worst 1.98x | 37, 0, 1.02x |
| caffeine | 24 | 2.2 / 12 | 386, 1.1 / 1.6 | 35 / 13 reach of 48 | 36 of 36 | 0 | 0 of 48 | 0 | 0 of 435 | 434 | 16, closest 0.28 A (H22-H23) | 0 | 141, worst 2.33x | 49, 0, 1.04x |
| (S)-ibuprofen | 33 | 1.3 / 15 | 558, 3.0 / 4.3 | 27 / 9 stereo of 36 | 27 of 27 | 0 | 0 of 36 | 2 | 0 of 281 | 280 | 5, closest 0.54 A (H16-H17) | 0 | 45, worst 2.18x | 37, 0, 1.02x |
| testosterone | 49 | 2.6 / 15 | 732, 4.2 / 5.7 | 34 / 11 stereo, 3 reach of 48 | 36 of 36 | 0 | 0 of 48 | 12 | 0 of 516 | 515 | 0 | 1, closest 0.68 A (O12-H35) | 59, worst 2.07x | 49, 0, 1.04x |
| atorvastatin | 76 | 4.3 / 22 | 385, 4.4 / 5.6 | 37 / 11 reach of 48 | 36 of 36 | 0 | 0 of 48 | 4 | 0 of 434 | 433 | 8, closest 0.35 A (H43-H44) | 2, closest 0.57 A (H59-H60) | 116, worst 2.07x | 49, 0, 1.02x |
| penicillin G | 41 | 2.4 / 12 | 654, 3.5 / 5.3 | 37 / 11 reach, 8 stereo of 56 | 40 of 40 | 21 | 1 of 56 (1 of 8) | 7 (0; 1 N) | 0 of 547 | 547 | 0 | 1, closest 0.34 A (N19-H41) | 126, worst 2.36x | 56, 0, 1.08x |
| morphine | 40 | 3.1 / 14 | 447, 3.1 / 4.5 | 40 / 6 reach, 2 stereo of 48 | 36 of 36 | 0 | 0 of 48 | 10 | 0 of 411 | 410 | 15, closest 0.25 A (H39-H40) | 4, closest 0.45 A (C1-C20) | 90, worst 2.18x | 49, 0, 1.02x |
| strychnine | 47 | 2.9 / 15 | 725, 4.3 / 5.9 | 33 / 14 stereo, 5 reach of 52 | 35 of 35 | 18 | 1 of 52 (1 of 16) | 13 (0; 1 N) | 0 of 461 | 460 | 0 | 0 | 116, worst 2.35x | 52, 0, 1.06x |
| Leu-enkephalin | 77 | 2.6 / 12 | 512, 4.5 / 7.0 | 41 / 3 reach, 1 geometry, 3 stereo of 48 | 36 of 36 | 0 | 0 of 48 | 6 | 0 of 401 | 400 | 0 | 0 | 83, worst 2.13x | 49, 0, 1.03x |
| paclitaxel | 113 | 4.6 / 18 | 386, 6.1 / 7.4 | 38 / 10 reach of 48 | 36 of 36 | 0 | 0 of 48 | 22 | 0 of 435 | 434 | 17, closest 0.33 A (H112-H113) | 0 | 133, worst 2.07x | 49, 0, 1.02x |
| cyclosporin A | 196 | 5.4 / 26 | 828, 16 / 29 | 33 / 13 stereo, 2 reach of 48 | 36 of 36 | 0 | 0 of 48 | 26 | 0 of 626 | 625 | 6, closest 0.38 A (H195-H196) | 2, closest 0.53 A (C1-H90) | 42, worst 2.20x | 49, 0, 1.04x |
| Tröger's base | 37 | 3.3 / 14 | 549, 1.6 / 2.5 | 39 / 16 reach, 9 stereo of 64 | 44 of 44 | 62 | 4 of 64 (4 of 16) | 2 (0; 2 N) | 0 of 541 | 541 | 2, closest 0.60 A (H36-H37) | 3, closest 0.54 A (H22-H23) | 178, worst 2.27x | 61, 0, 1.02x |
| 1-methylbicyclo[2.1.0]pentane | 16 | 0.7 / 9.2 | 1155, 2.8 / 4.2 | 22 / 26 stereo of 48 | 36 of 36 | 18 | 48 of 48 | 4 (1; 0 N) | 0 of 115 | 115 | 0 | 0 | 22, worst 2.13x | 1, 0, 1.00x |
| (E)-cinnamic acid | 19 | 1.5 / 9.9 | 538, 2.7 / 4.1 | 33 / 10 reach, 1 catching-up, 4 stereo of 48 | 36 of 36 | 0 | 0 of 48 | 2 | 0 of 410 | 409 | 0 | 3, closest 0.62 A (C6-C9) | 120, worst 2.37x | 49, 0, 1.05x |
| L-alanine zwitterion | 13 | 1.2 / 13 | 628, 2.5 / 4.6 | 22 / 11 stereo, 3 reach of 36 | 27 of 27 | 0 | 0 of 36 | 2 | 0 of 267 | 266 | 2, closest 0.67 A (H11-H12) | 0 | 41, worst 2.41x | 37, 0, 1.10x |
| TEMPO (radical) | 29 | 1.7 / 10 | 288, 1.2 / 1.7 | 31 / 5 reach of 36 | 27 of 27 | 0 | 0 of 36 | 0 | 0 of 325 | 324 | 20, closest 0.15 A (H22-H23) | 2, closest 0.54 A (C5-H22) | 50, worst 2.08x | 37, 0, 1.02x |
| aza Tröger's base | 36 | 2.1 / 15 | 579, 1.6 / 2.6 | 37 / 16 reach, 11 stereo of 64 | 44 of 44 | 101 | 6 of 64 (6 of 16) | 2 (0; 2 N) | 0 of 512 | 512 | 8, closest 0.50 A (H26-H27) | 0 | 165, worst 2.33x | 58, 0, 1.01x |
| aza Tröger's base, other Kekulé | 36 | 2.2 / 13 | 401, 1.6 / 3.0 | 37 / 11 reach of 48 | 36 of 36 | 17 | 0 of 48 | 2 (0; 2 N) | 0 of 425 | 424 | 8, closest 0.50 A (H26-H27) | 0 | 129, worst 2.33x | 49, 0, 1.01x |
| quinolizidine | 27 | 1.9 / 13 | 418, 1.5 / 3.5 | 34 / 8 reach, 2 stereo of 44 | 31 of 31 | 0 | 0 of 44 (0 of 8) | 0 | 0 of 454 | 453 | 10, closest 0.29 A (H17-H18) | 9, closest 0.51 A (H18-H27) | 90, worst 2.36x | 45, 0, 1.01x |
| quinuclidine | 21 | 1.5 / 8.3 | 498, 1.6 / 3.1 | 27 / 6 reach, 11 stereo of 44 | 31 of 31 | 69 | 4 of 44 (4 of 8) | 1 (0; 1 N) | 0 of 393 | 393 | 13, closest 0.15 A (H13-H14) | 0 | 93, worst 2.26x | 41, 0, 1.01x |
| labels OH, NH2, Me | 17 | 3.0 / 12 | 442, 1.1 / 2.3 | 29 / 2 reach, 5 stereo of 36 | 27 of 27 | 0 | 0 of 36 | 2 | 0 of 300 | 299 | 23, closest 0.19 A (H14-H15) | 0 | 58, worst 2.23x | 37, 0, 1.03x |
| anisole, label OMe | 13 | 2.5 / 13 | 390, 1.0 / 1.9 | 35 / 13 reach of 48 | 36 of 36 | 0 | 0 of 48 | 0 | 0 of 416 | 415 | 0 | 11, closest 0.39 A (C3-C5) | 140, worst 2.33x | 47, 0, 1.02x |
| label Ph | 16 | 2.4 / 10 | 288, 1.0 / 1.5 | 28 / 8 reach of 36 | 27 of 27 | 0 | 0 of 36 | 0 | 0 of 311 | 310 | 0 | 10, closest 0.22 A (H14-H15) | 88, worst 2.59x | 37, 0, 1.03x |
| label CO2H | 21 | 2.3 / 15 | 395, 1.1 / 1.7 | 36 / 12 reach of 48 | 36 of 36 | 0 | 0 of 48 | 0 | 0 of 427 | 426 | 0 | 0 | 142, worst 2.32x | 49, 0, 1.02x |
| label R1 | 16 | 1.5 / 9.6 | 678, 2.4 / 4.0 | 21 / 13 stereo, 2 reach of 36 | 27 of 27 | 0 | 0 of 36 | 2 | 0 of 450 | 449 | 13, closest 0.31 A (H14-H16) | 0 | 42, worst 2.27x | 37, 0, 1.02x |
| sugar, labels OMe and OAc | 24 | 2.2 / 13 | 681, 3.3 / 5.0 | 23 / 13 stereo of 36 | 27 of 27 | 0 | 0 of 36 | 10 | 0 of 389 | 388 | 0 | 0 | 17, worst 2.18x | 37, 0, 1.03x |
| undrawn, label Ph beside CH3 | 12 | 2.1 / 14 | 985, 1.2 / 2.4 | 24 / 19 stereo, 1 reach of 44 | 31 of 31 | 0 | 0 of 44 (0 of 8) | 2 | 0 of 438 | 437 | 1, closest 0.67 A (H10-H11) | 5, closest 0.46 A (O3-H8) | 40, worst 2.27x | 45, 0, 1.02x |
| undrawn, label OMe beside OH | 13 | 2.6 / 12 | 542, 1.0 / 1.5 | 34 / 5 reach, 5 stereo of 44 | 31 of 31 | 0 | 0 of 44 (0 of 8) | 2 | 0 of 397 | 396 | 10, closest 0.14 A (H11-H12) | 1, closest 0.62 A (O3-C4) | 78, worst 2.31x | 45, 0, 1.02x |
| undrawn, label CO2H beside CH2OH | 15 | 1.5 / 8.0 | 985, 1.5 / 2.9 | 22 / 21 stereo, 1 reach of 44 | 31 of 31 | 0 | 0 of 44 (0 of 8) | 2 | 0 of 574 | 573 | 6, closest 0.55 A (H13-H14) | 3, closest 0.31 A (O1-C3) | 41, worst 2.23x | 45, 0, 1.02x |
| undrawn, labels Et and OMe | 12 | 2.3 / 18 | 761, 1.2 / 2.7 | 30 / 12 stereo, 2 reach of 44 | 31 of 31 | 0 | 0 of 44 (0 of 8) | 2 | 0 of 441 | 440 | 0 | 0 | 37, worst 2.13x | 45, 0, 1.01x |
| wedged, label Ph | 12 | 1.7 / 7.7 | 985, 1.2 / 2.5 | 24 / 19 stereo, 1 reach of 44 | 31 of 31 | 0 | 0 of 44 (0 of 8) | 2 | 0 of 438 | 437 | 1, closest 0.67 A (H10-H11) | 5, closest 0.46 A (O3-H8) | 40, worst 2.27x | 45, 0, 1.02x |
| alkene, labels Ph and Et | 15 | 2.5 / 8.7 | 425, 2.4 / 3.3 | 31 / 6 reach, 3 stereo of 40 | 29 of 29 | 0 | 0 of 40 (0 of 4) | 1 | 0 of 354 | 353 | 4, closest 0.43 A (H14-H15) | 16, closest 0.35 A (C4-H15) | 85, worst 2.27x | 41, 0, 1.02x |
| methyl phenyl sulfoxide, undrawn | 17 | 1.9 / 9.7 | 539, 1.1 / 1.8 | 39 / 10 reach, 3 stereo of 52 | 38 of 38 | 0 | 1 of 52 (1 of 4) | 2 | 0 of 472 | 471 | 0 | 0 | 131, worst 2.35x | 52, 0, 1.02x |
| methyl phenyl sulfoxide, drawn | 17 | 0.9 / 8.6 | 533, 2.3 / 3.4 | 38 / 11 reach, 3 stereo of 52 | 38 of 38 | 2 | 1 of 52 (1 of 4) | 2 | 0 of 492 | 491 | 0 | 1, closest 0.59 A (H11-H15) | 144, worst 2.36x | 52, 0, 1.03x |
| methylphenylpropylphosphine | 26 | 1.6 / 8.6 | 494, 1.3 / 2.3 | 41 / 9 reach, 2 stereo of 52 | 38 of 38 | 0 | 0 of 52 (0 of 4) | 1 | 0 of 525 | 524 | 0 | 5, closest 0.55 A (H18-H26) | 124, worst 2.33x | 53, 0, 1.02x |
| penta-2,3-diene | 13 | 1.2 / 8.5 | 831, 1.2 / 2.2 | 21 / 17 stereo, 4 reach of 42 | 30 of 30 | 0 | 1 of 42 (1 of 6) | 1 | 0 of 519 | 519 | 1, closest 0.67 A (H11-H12) | 6, closest 0.32 A (H7-H13) | 70, worst 2.42x | 42, 0, 1.04x |
| 2,2'-dimethyl-6,6'-dimethoxybiphenyl | 36 | 2.4 / 13 | 941, 2.3 / 4.1 | 36 / 5 reach, 1 geometry, 12 stereo of 54 | 39 of 39 | 0 | 1 of 54 (1 of 6) | 1 | 0 of 498 | 497 | 14, closest 0.31 A (H34-H36) | 15, closest 0.30 A (C10-H29) | 133, worst 2.08x | 54, 0, 1.03x |
| julolidine | 28 | 2.3 / 11 | 337, 1.3 / 1.9 | 37 / 7 reach of 44 | 31 of 31 | 0 | 0 of 44 (0 of 8) | 0 | 0 of 374 | 373 | 4, closest 0.30 A (H27-H28) | 9, closest 0.33 A (C7-H20) | 111, worst 2.15x | 45, 0, 1.02x |
| lilolidine | 25 | 3.4 / 13 | 351, 1.1 / 1.9 | 33 / 11 reach of 44 | 31 of 31 | 0 | 0 of 44 (0 of 8) | 0 | 0 of 388 | 387 | 7, closest 0.08 A (H24-H25) | 0 | 125, worst 2.31x | 45, 0, 1.03x |
| fused enamine | 25 | 2.1 / 9.4 | 427, 1.3 / 2.4 | 31 / 10 reach, 3 stereo of 44 | 31 of 31 | 0 | 0 of 44 (0 of 8) | 2 | 0 of 419 | 418 | 11, closest 0.24 A (H24-H25) | 3, closest 0.62 A (C6-H19) | 97, worst 2.22x | 45, 0, 1.01x |
| hexahydropyridoquinoline | 28 | 2.3 / 11 | 342, 1.3 / 2.4 | 35 / 9 reach of 44 | 31 of 31 | 0 | 0 of 44 (0 of 8) | 0 | 0 of 383 | 382 | 7, closest 0.18 A (H22-H23) | 5, closest 0.61 A (C7-H23) | 136, worst 2.39x | 45, 0, 1.02x |
| fused indoline | 28 | 2.4 / 13 | 467, 1.6 / 2.8 | 30 / 10 reach, 1 geometry, 3 stereo of 44 | 31 of 31 | 0 | 0 of 44 (0 of 8) | 2 | 0 of 428 | 427 | 2, closest 0.67 A (H27-H28) | 11, closest 0.18 A (H16-H28) | 108, worst 2.37x | 45, 0, 1.01x |
| hexahydropyrroloindole | 25 | 1.8 / 12 | 470, 1.4 / 2.5 | 29 / 12 reach, 3 stereo of 44 | 31 of 31 | 0 | 0 of 44 (0 of 8) | 2 | 0 of 386 | 385 | 3, closest 0.19 A (H24-H25) | 0 | 136, worst 2.33x | 45, 0, 1.02x |
| benzoquinuclidine | 25 | 2.6 / 12 | 812, 1.9 / 2.7 | 21 / 18 stereo, 4 reach, 1 geometry of 44 | 31 of 31 | 48 | 3 of 44 (3 of 8) | 1 (0; 1 N) | 0 of 461 | 461 | 38, closest 0.10 A (H18-H19) | 0 | 82, worst 2.29x | 42, 0, 1.01x |
| DABCO | 20 | 1.7 / 11 | 517, 1.4 / 2.6 | 26 / 9 reach, 17 stereo of 52 | 35 of 35 | 138 | 8 of 52 (8 of 16) | 2 (0; 2 N) | 0 of 421 | 421 | 21, closest 0.35 A (H17-H18) | 1, closest 0.67 A (C8-H14) | 111, worst 2.26x | 45, 0, 1.02x |
| hexamethylenetetramine | 22 | 2.5 / 17 | 705, 1.5 / 2.4 | 25 / 37 stereo, 6 reach of 68 | 43 of 43 | 251 | 17 of 68 (16 of 32) | 4 (0; 4 N) | 0 of 464 | 464 | 34, closest 0.09 A (H13-H14) | 7, closest 0.34 A (N6-H12) | 140, worst 2.27x | 32, 0, 1.01x |
| 2-quinuclidone | 20 | 2.8 / 14 | 579, 1.3 / 2.5 | 35 / 12 stereo, 9 reach of 56 | 40 of 40 | 108 | 4 of 56 (4 of 8) | 1 (0; 1 N) | 0 of 436 | 436 | 2, closest 0.62 A (H19-H20) | 0 | 117, worst 2.28x | 53, 0, 1.01x |
| ethano-bridged Tröger's base | 34 | 2.3 / 12 | 485, 1.4 / 2.2 | 23 / 14 reach, 15 stereo of 52 | 35 of 35 | 156 | 7 of 52 (6 of 16) | 2 (0; 2 N) | 0 of 360 | 360 | 0 | 0 | 103, worst 2.33x | 44, 0, 1.02x |
| carbapenem core | 18 | 2.2 / 8.5 | 693, 2.5 / 3.8 | 32 / 8 stereo, 16 reach of 56 | 40 of 40 | 11 | 1 of 56 (1 of 8) | 3 (0; 1 N) | 0 of 572 | 572 | 0 | 0 | 161, worst 2.42x | 56, 0, 1.09x |
| cephem core | 19 | 1.5 / 13 | 514, 2.4 / 4.8 | 38 / 11 reach, 7 stereo of 56 | 40 of 40 | 42 | 2 of 56 (2 of 8) | 3 (0; 1 N) | 0 of 449 | 449 | 0 | 0 | 151, worst 2.55x | 53, 0, 1.09x |
| azirino-indoline | 10 drawn | not available: start-failed: the 3D engine didn't start: UFF's energy of the shape is not finite | | | | | | | | | | | | |
| 1-azabicyclo[3.1.0]hex-2-ene | 6 drawn | not available: start-failed: the 3D engine didn't start: UFF's energy of the shape is not finite | | | | | | | | | | | | |
| bicyclo[3.3.1] lactam | 23 | 2.3 / 17 | 480, 1.5 / 3.2 | 28 / 9 stereo, 7 reach of 44 | 31 of 31 | 35 | 3 of 44 (3 of 8) | 3 (0; 1 N) | 0 of 418 | 418 | 17, closest 0.44 A (H22-H23) | 1, closest 0.69 A (C4-C6) | 71, worst 2.28x | 41, 0, 1.01x |
| bicyclo[4.3.1] lactam | 26 | 5.0 / 15 | 837, 2.0 / 3.2 | 29 / 6 reach, 21 stereo of 56 | 40 of 40 | 95 | 4 of 56 (3 of 8) | 3 (0; 1 N) | 0 of 598 | 598 | 8, closest 0.51 A (H25-H26) | 4, closest 0.33 A (H13-H26) | 92, worst 2.32x | 48, 0, 1.01x |
| pyrrolo[2,1-a]isoquinoline | 22 | 3.3 / 10.0 | 387, 1.3 / 2.2 | 29 / 3 geometry, 12 reach of 44 | 31 of 31 | 0 | 0 of 42 (0 of 6) | 0 | 0 of 303 | 302 | 0 | 9, closest 0.09 A (H16-H22) | 113, worst 2.33x | 43, 0, 1.04x |
| isoindoline fused to piperidine | 28 | 6.5 / 15 | 893, 2.3 / 3.8 | 23 / 3 geometry, 15 stereo, 3 reach of 44 | 31 of 31 | 0 | 0 of 44 (0 of 8) | 2 | 0 of 388 | 387 | 0 | 9, closest 0.39 A (C5-H19) | 66, worst 2.07x | 45, 0, 1.01x |
| sparteine | 43 | 2.0 / 12 | 1191, 4.5 / 7.1 | 27 / 25 stereo of 52 | 35 of 35 | 0 | 0 of 52 (0 of 16) | 8 | 0 of 642 | 641 | 8, closest 0.42 A (H24-H25) | 0 | 36, worst 1.78x | 53, 0, 1.04x |

**Totals:** 60 molecules (58 open), 2,696 pulls, 34,025 engine frames, 24,820 different shapes.

- **Stereo changes: 0,** held ring nitrogens included.
- **Came home: 1,939 of 1,939** out-and-back pulls. **Settled shapes:** no overlaps, worst bond 1.10
  times its length at opening.
- **Pulls ended:** 1,781 at the pointer; the rest were held by stereo (501), the engine's reach limit
  (403), geometry (10) or were still catching up (1).
- **Frames refused: 1,192,** none shown, each for stereochemistry: 1,172 name a nitrogen that would turn
  over (most of them in the pulls aimed through one), 20 another center.
- **Energy.** The engine answered with `energy: null` 348 times. 346 were drag frames of shapes beyond
  its display range (above 1e6), never a value that was not finite: 133 `running` with the warning that
  says so, 180 `guarded` (the refusal's reason takes the warning's place) and 33 `running` with no
  warning (a step back along the trail loses it). None of these is refused, since a pull does not use
  the number. The other 2 are the opening shapes of the two molecules that can't open.
- **Put back: 118 of 2,694 releases:** 52 of the 2,364 in ordinary pulls (48 of them
  1-methylbicyclo[2.1.0]pentane) and 66 of the 330 in pulls aimed through a plane.
- **Open:** hydrogens took 0.7–6.5 ms per molecule, 214 ms for the first, which loads RDKit. The engine
  took 8–26 ms, 76 ms for the first module start.
- **Frames** took 1.0–16 ms median, and 29 ms p95 at worst (cyclosporin A, 196 atoms).

## What the engine holds, and how it is told

Undrawn stereocenters, double bonds, sulfoxides, phosphines, allenes and hindered biaryls all kept the
hand they opened with, and the engine named none of them as not held. It can only hold what it can tell
apart. A group label goes to it as one stand-in atom (carbon for Ph, oxygen for OMe), so each stand-in
carries its label's mass number (`M  ISO`), which the engine reads for its ligand classes and for nothing
else. Without it, "Ph" beside CH3 looked like two methyls, and pulls turned the undrawn center over.

## Which centers are held

A nitrogen turns over by itself, and that makes another conformer of the same compound. So a nitrogen
with three ligands, all by ring bonds, is held only where its rings forbid the turned-over form:

- it lies in a ring of three or four atoms (aziridines, β-lactams), or
- it is a **bridgehead**: two of the smallest rings through it share two bonds or more.

Every other ring nitrogen is free, whatever its double bonds, aromatic neighbors or shape:
quinolizidine, indolizidine, julolidine, lilolidine, fused enamines, indolines, lactams, sparteine.
A carbon with three ligands is never held by its rings: a curved aromatic turns its bowl over
(corannulene, sumanene), which makes the same compound. Atoms of other elements with three ring bonds
(P, As, S+) are held where their side is clear.
Four ligands, and the centers the engine says it doesn't hold, are held as the drawing's check reads
them. A three-ligand atom is held only with a clear side at opening (the volume of its three unit bond
vectors at least 0.35; about 0.77 for a tetrahedral amine): a flatter one has no side to lose.

"The smallest rings" are, for each two of the three ring bonds, the smallest ring through both that does
not pass the third neighbor, counted if it is no larger than the other two rings merged. The plainer
reading, the two smallest rings only, is wrong for **strychnine**: its amine's 5- and 6-rings share one
bond, yet they are bridged to each other and it cannot turn over (60 embeddings all gave one form, and
the other, settled with UFF, was about 560 kJ/mol higher). The test in `lockedCenters.test.ts` lists
the cages and fused systems the rule is checked on. Rings beyond 12 atoms are not looked at: larger cryptands
turn inside out, and the search stays near each atom.

## Verdict

No reported shape changed a stereo element, every settled shape was clean, every out-and-back pull came
home, and no pull of an ordinary fused amine was put back.

**Not reliable:**

- **1-methylbicyclo[2.1.0]pentane** (48 of 48 releases put back), and 1-azabicyclo[1.1.0]butane
  (measured apart before this change, 24 of 24): they can be pulled, but the engine's settle rejects
  every release, so no pull is kept.
- **Cages, when a pull asks them to turn a nitrogen over.** Put back: hexamethylenetetramine 17 of 68
  (16 of 32 aimed through a nitrogen, 1 of 36 others), DABCO 8 of 52 (8 of 16 aimed), the ethano-bridged
  Tröger's base 7 of 52 (6 of 16 aimed, 1 of 36 others). These ask for what the cage forbids.
- **An aziridine nitrogen beside a double bond in a fused ring can't be pulled at all**
  (azirino-indoline, 1-azabicyclo[3.1.0]hex-2-ene). UFF puts even the opening shape beyond the display
  range, and such a shape is not one to keep.
- **A nitrogen in a three- or four-membered ring fused to a larger ring may be held although it could turn**
  (1-azabicyclo[5.2.0]nonane, a four-membered ring fused to a seven-membered one): the rule holds every
  nitrogen in any ring of three or four.

The shapes shown **during** a pull are not clean, and that is the engine's drag, not the controller. The
engine moves the pulled atom straight to the pointer (bonds may stretch up to 2.05–2.55 times their rest
length; `clampToDragReach`) and runs 3 optimizer steps per frame. It asks for no more frames once the
atom reaches the pointer, so the rest of the molecule lags. Of 24,777 different shapes shown during
pulls:

- 5,402 had a bond more than 1.5 times its length, the worst 2.59 times.
- 420, in 37 molecules, had hydrogens of one atom pressed closer than 0.7 Å, the closest 0.08 Å. The
  engine's own notes record this (engine3d_session.cpp, "drag frames press two hydrogens on the carbon
  to 0.10-0.13 A apart").
- 173, in 31 molecules, had another contact below 0.7 Å, the closest 0.09 Å.

Every settle parted them again. Interactive 3D stretches the same way, Spin 3D does not show added
hydrogens, and a view that shows them has to deal with it.

## Size

Run with `ATOM_PULL_SIZES=1 node node_modules/vitest/vitest.mjs run apps/desktop/src/atomPull/spinAtomPull.size.real.test.ts --maxWorkers=1 --configLoader runner`
(about a minute). The same stand-ins as above (Node, the engine module and the conformer worker runtime
in one process). The molecule is a peptide of 13 residues, glycine with an L-alanine every fifth (103
atoms with hydrogens), as one chain, as a 26-residue chain, and as 3 to 9 copies side by side in one
drawing: RDKit's embed timed out (10 s) on one chain much past 300 atoms with hydrogens on this busy
machine, and the engine's cost follows the atoms it has, joined or not. An alpha carbon of the middle
chain goes 2 Å out in 0.5 Å steps, rests up to 10 frames, and is let go. Measured 2026-12-25 on macOS,
Intel Core i7-10700K, Node 24, while the machine was busy with other work.

| Chains x residues | Drawn atoms | Atoms with H | Open ms (H / engine) | Frames | Frame ms median / p95 | Settle ms |
|---|---|---|---|---|---|---|
| 1 x 13 | 56 | 103 | 108 / 61 (first open) | 14 | 6.7 / 9.5 | 19 |
| 1 x 26 | 110 | 200 | 5 / 19 | 4 | 8.2 / 14 | 39 |
| 3 x 13 | 168 | 309 | 7 / 21 | 14 | 14 / 20 | 53 |
| 4 x 13 | 224 | 412 | 7 / 28 | 14 | 16 / 18 | 67 |
| 5 x 13 | 280 | 515 | 6 / 26 | 14 | 23 / 27 | 81 |
| 6 x 13 | 336 | 618 | 7 / 35 | 14 | 30 / 74 | 120 |
| 7 x 13 | 392 | 721 | 8 / 52 | 14 | 46 / 67 | 132 |
| 8 x 13 | 448 | 824 | 10 / 47 | 14 | 39 / 69 | 177 |
| 9 x 13 | 504 | 927 | 10 / 63 | 14 | 54 / 63 | 188 |

**Verdict.** No size up to the engine's own limit makes a pull unusable: at 927 atoms with hydrogens a
frame takes 54 ms at the median, well under 150 ms, and a settle under 0.2 s. So Spin 3D adds no size
limit of its own; a molecule over 999 atoms or bonds with its hydrogens is refused as too large by the
session (`atomPullEngineInput`), and with it any drawing of more than about 500 heavy atoms. 600 drawn
atoms are past that limit for any ordinary organic molecule. The webview runs the same WASM in another
engine; that was not measured, and a frame there may be slower.

**The first press.** The engine starts at the first press on an atom. Its first start in this process
took 61 ms, later ones 19 to 63 ms (they grow with the molecule); the first hydrogens 108 ms, which is
RDKit's own start in the conformer worker runtime, and that worker has RDKit loaded by the time Spin 3D
has opened. Loading the module ahead would save at most the difference between a first and a later
start, about 40 ms here, at a press that is kept and caught up anyway; so nothing is loaded ahead.
Creating the engine's Web Worker and fetching and compiling its 0.9 MB module in the webview add to the
first start and were not measured: if that is a wait one can feel, loading ahead is the place to look.

## When pulling becomes available

Spin 3D shows the embedded shape first and refines it in the conformer worker afterwards. Pulling is there
only once that refinement has ended; until then the overlay is as it was without pulling, so a press on an
atom turns the molecule and nothing is held or queued. The refinement time is therefore how long after the
view opens a pull becomes available. The same command as under "Size" measures it (the test "refinement by
size"): tetrathiafulvalenes with four poly(ethylene glycol) arms of 0, 2, 6 and 15 units (`pegTtf`), Spin
3D's default settings (quality, MMFF94s), the providers called in the test's own thread. Measured
2026-12-25 on macOS, Intel Core i7-10700K, Node 24, busy with other work, three runs. Windows, Linux, Apple
silicon and the app's webviews were not measured.

| Heavy atoms | Engine | Embed ms (shape on screen) | Refinement ms (until pulling) | Iteration cap | Result |
|---|---|---|---|---|---|
| 22 | RDKit | 171-260 | 22-30 | 800 | converged |
| 46 | RDKit | 854-888 | 189-206 | 400 | cap reached |
| 94 | RDKit | 3,612-4,355 | 500-594 | 240 | cap reached |
| 202 | OpenChemLib (RDKit's embed failed) | 1,455-1,996 | 37,900-39,500 | 240 | cap reached |

Up to about 100 heavy atoms pulling is there within 0.6 s of the shape. At about 200 heavy atoms, where
the shape comes from the OpenChemLib fallback, it takes **about 40 s**; the molecule turns all that time.
It can't be had sooner: stopping a running refinement terminates the worker that also places the pull's
hydrogens.

## Optimization for the 3D Workshop

`AtomPullSession.optimize()` runs the same engine session as a pull. Nothing is requested and no atom moves
until it is called; Spin 3D does not call it. One `optimizeStep` goes out per display frame, starting at 10
iterations and adapting within the engine's 1 to 50 range, doubling or halving at most each time, so that the
engine's own time fills the chunk's budget (see "How a chunk is sized" below). Every shown chunk
passes the pull's stereo and held-center checks and has finite coordinates and energy. A bad chunk is not
shown, the last good shape is restored in the engine, and the run ends with `optimizationReason`. A step the
engine undoes (an answer without coordinates that is not `settled`) is not the end: the shape shown stays, and
the next chunk asks for a quarter of the iterations, as the engine itself allows. The engine ends a run once a
single iteration is undone, so from 50 iterations at most four come in a row; six in a row end the run with a
plain reason. Bicyclo[1.1.0]butane, whose first steps would flatten a ring junction, goes on that way to the
engine's own end. When the engine ends a run by going back to its last acceptable shape (`refused` with
coordinates, as when a hydrogen was left on another atom), that shape is shown and kept with the engine's
reason if it passes the same checks and its energy is finite. A grab ends the run without resuming it after
release; cancel and close end it too.

### How a chunk is sized, and the time limit

The size follows the engine's own time, measured where it runs: the module worker
(`engine3dWasm/engine3dWorkerCore.ts`) times its work on each batch and sends it as `engineMs` in its own
`output` envelope; the host passes it on in the session output, and `EngineLink` puts it on the answer. The
engine protocol does not change. Until 2026-12 the size followed the whole round trip, and the answer waits
while the page draws: once a drawing took longer than about 14 ms, every chunk halved down to one iteration a
frame and stayed there. Paclitaxel (113 atoms) on the real engine, drawing 0, 5, 20 and 30 ms a frame, took
36, 46, 1,302 and 1,302 frames (1.1, 1.6, 51.7 and 64.6 s), about 1,300 to 1,700 iterations each time. In the
app on Linux (WebKitGTK, no graphics chip) it sent 2,524 steps, sized 10, 5, 3, 2, then 1 to the end, 2,540
iterations in 68 s, a median 24 ms apart. How many iterations a settle needs depends on the starting shape:
1,300 to 2,540 were seen.

- **Budget.** A chunk may take 14 ms of engine time. More is free only while the page itself is busy drawing, and
  that is measured apart from the engine's time: as the request goes out from the display frame's callback, a task is queued
  (a `MessageChannel` message, which no timer throttling holds back), and it runs once the page is free. It queues a
  second one, which also waits for a webview that paints in a task of its own after the frame. The engine works in
  a worker, so neither task ever waits for it. The budget is the busy time less 3 ms, at least 14 ms and at most
  100 ms (a press waits for a chunk, and a suspended window can come back with a measure of any length), and the
  least of the last three measures, so one slow frame does not grow a chunk; one measure alone does not either, so
  the budget is 14 ms until there are two. When drawing gets fast it is 14 ms again at once; the size then halves at
  most per chunk. The measure ends when the answer is read, before the page's work on it (the stereo check, the
  report, the drawing it starts), so that work never counts. A request that went out apart from a drawing sees an
  idle page.
- **Answers that overtake.** Tasks and worker messages do not always run in the order they were queued: WebKit
  (measured in WKWebView) reads an answer that arrived while the page drew before the message task queued earlier.
  If the first task has not run when the answer is read, the page was busy the whole time, and the time since the
  request is the busy time; an idle page runs the task within about 1 ms, long before an answer, so the engine's
  time does not enter. If the first has run and only the second is out, what the first measured counts. Before,
  such a measure was dropped, and at 80 ms a picture 12 of 12 steps in WKWebView went unmeasured and stayed at
  14 ms.
- **Not seen: drawing off the page's main thread.** Slow drawing outside it (Chromium without graphics
  acceleration, and WKWebView as well) leaves the page free, so steps stay at 14 ms and the 5 s limit ends the
  animation.
- **Why not the round trip.** Until 2026-12-26 the wait was the round trip less the engine's time. Every answer also
  carries 1 to 5 ms of parsing and transport, which counted as waiting, so on a fast computer the budget followed
  the last chunk's own length and the chunks stayed large or crept up to 50 iterations. From 0b870c248 the budget
  had followed the run's own display frames, which hold each chunk and the page's work: with more than 3 ms of it
  the chunks climbed to 50 and a fast page drew 14 to 30 instead of 30 to 60 pictures a second.
- **No engine time.** A transport that gives none sizes by the round trip, which may make the next chunk larger but
  never smaller.
- **Undone steps** still quarter the size.
- **One request at a time**, one chunk and at most one drawing per display frame, as before.
- **Time limit.** A run not finished 5 s after it began (`OPTIMIZE_ANIMATION_LIMIT_MS`) goes on without
  waiting for display frames and without drawing: each next chunk is its own task (a zero timeout), so the
  page still takes input, scrolling and a press in between, and each has a 50 ms engine budget, so a press
  waits for one chunk at most. Every chunk passes the same checks as before, a refused one ends the run as
  before, and the run ends only by the engine's own end or an existing reason. Only the end is reported, so it
  is drawn once. A press on the model ends the run with the last checked shape, as before.
- **Pulls** are not sized this way: they keep their fixed steps per frame.

`atomPullPacing.test.ts` proves the rule on the fake engine with a virtual clock, task queue and frames the test
runs. On a fast page (0.5 ms an iteration) whose answers each carry 0, 1, 3, 5 or 10 ms, with one 80 ms picture,
every chunk from the third on asks for 28 iterations; sized by the round trip, the same page went up to 50 with 5 or
10 ms an answer. A page that draws 80 ms is given 77 ms (39 iterations of 2 ms), whether it paints in the frame's task
or after it, and is back at 14 ms within a few answers once it is fast. With every answer read before the measuring
task, pages drawing 80 and 40 ms get 50 and 37 iterations of 1 ms, and the fast page still stays at 14 ms. It also
covers a second task still out, a request sent outside a frame, a window that was away, a session closed or grabbed while a measure is out,
page work after an answer, a transport with no engine time, an undone step and the time limit. Two cases run the real
message task in real time.

`atomPullSettling.real.test.ts` settles testosterone and paclitaxel from RDKit's embedded shape (seed 42) on the
real engine, on a virtual 60 Hz page whose every frame draws for 0, 20, 60 or 80 ms; an answer that comes meanwhile
waits for the drawing (at 20 and 80 ms also read before the measuring task, as in WebKit). The engine's time is virtual too (0.5 ms an iteration, about twice paclitaxel's on the
machine below, and 3 ms of transport on every answer), so frames, chunk sizes and the 5 s limit do not depend on
the computer's speed; the real engine gives the shapes, the iterations they need and its own end. Run 2026-12-26 on macOS, Intel Core i7-10700K,
Node 24:

| Molecule | Drawing a frame | Frames | Chunks | Iterations | Median iterations asked | End | End energy (kJ/mol) |
|---|---|---|---|---|---|---|---|
| testosterone | 0 / 20 / 60 / 80 ms | 14 / 12 / 9 / 9 | 14 / 12 / 9 / 9 | 366 / 370 / 370 / 370 | 28 / 34 / 50 / 50 | converged | 284.44 |
| paclitaxel | 0 / 20 / 60 / 80 ms | 58 / 52 / 36 / 36 | 58 / 52 / 36 / 36 | 1,598 / 1,730 / 1,720 / 1,720 | 28 / 34 / 50 / 50 | converged | 1,241.02 |
| paclitaxel, 4 ms an iteration | 60 ms | 75 (the 5 s limit), then 27 chunks past it | 102 | 1,384 | 14 | converged | 1,241.02 |

Before 0b870c248 the size followed the round trip, and the same run on real time took 120 frames for 136 to 140
iterations at 20 and 60 ms (the test's guard closed it there), never converged. The test allows up to 120
frames, compares each slow page's end energy with the fast page's (within 5 kJ/mol or 1%, whichever is larger:
different chunk sizes can end in a nearby minimum), and does not cap iterations, so a settle of 2,600 or more passes. It also pulls a terminal atom
of testosterone, (E)-cinnamic acid and a hindered biphenyl out and back on pages drawing 20 and 60 ms: the atom
reaches the pointer and comes home, and no stereocenter, double bond or axis changes. Windows, Linux and the
app's webviews were not measured. In particular the busy-time measure has not been run on Linux without a graphics
chip, where paclitaxel took about 55 chunks and 5 s under the round-trip wait: whether WebKitGTK paints on the
page's main thread is what decides that there.

Run with `ATOM_PULL_OPTIMIZE_BENCHMARK=1 node node_modules/vitest/vitest.mjs run
apps/desktop/src/atomPull/atomPullOptimize.benchmark.real.test.ts --maxWorkers=4 --configLoader runner`.
Measured 2026-12-25 on macOS, Intel Core i7-10700K, Node 24, on a busy machine. RDKit supplied its embedded
shape with no force-field refinement; the module and hydrogen placement ran in this process. The default
session pacer waited 16 ms between requests. Wall time includes that pacing and message overhead; engine
time is the sum of the request times. Frames include the last, settled request. Windows, Linux and the app's
webviews were not measured.

| Molecule | Atoms with H | Frames | Iterations | Frame ms median / p95 | Engine time (ms) | Time to settle, wall (ms) | End |
|---|---|---|---|---|---|---|---|
| (S)-ibuprofen | 33 | 11 | 470 | 2.69 / 4.61 | 32 | 224 | converged |
| caffeine | 24 | 9 | 370 | 1.97 / 3.33 | 19 | 168 | converged |
| testosterone | 49 | 9 | 370 | 5.21 / 6.47 | 41 | 201 | converged |
| cyclosporin A | 199 | 93 | 2,894 | 13.97 / 15.83 | 1,294 | 3,021 | converged |
| peptide, 41 glycines and one alanine | 300 | 181 | 3,020 | 14.00 / 15.97 | 2,534 | 6,133 | converged |

The peptide had 170 drawn atoms, 130 added hydrogens and 299 bonds. The 300-atom and cyclosporin runs show
that a large molecule makes visible progress at near-display-frame cost rather than waiting for one long
optimization.

## Spin 3D

`apps/desktop/src/atomPull/spinAtomPull.ts` connects the session to Spin 3D, and `SpinAtomPullView.tsx`
draws its marks; MainWindow only forwards press, move, release, Esc and the overlay's end to them.

- **What lights up is what a press takes.** Under the pointer, a quiet ring marks the atom a press there
  would pull, and the cursor is `grab` (`grabbing` while pulling, the turning cursor elsewhere in the rotate
  area). One function answers for both (`spinOverlayAtomAt` in `interaction/spinOverlayPick.ts`): within half
  a median bond of an atom, at least 14 screen pixels around its center for mouse and pen and 22 for touch at
  every zoom; where areas overlap, the atom whose center is nearest, then the one nearer the viewer. Touch
  has no hover: the ring appears with the press. Hovering renders only the small view of the marks.
- A press on an atom pulls it, tested before the rotate area, so an atom drawn outside the area pulls instead
  of flattening. A press on an atom that is not a pull (another button, the view already turning, pulling not
  available) turns and never flattens. Empty space turns the molecule as before. Shift on an atom still pulls.
- **Pulling becomes available when the refinement of the shape on screen has ended**, however it ended:
  refined, no refined shape to follow (Fast mode, skipped, a refinement that threw), failed, canceled, the
  worker crashed or was replaced, or the in-page fallback done. Until then no atom lights up, the cursor is
  the turning cursor inside the rotate area, and a press turns or flattens exactly as without pulling; a
  turn begun before the end stays a turn. `conformerClient` says the end once per request (`onEnded`) and
  the window clears its mark there. So a pull never stops a refinement, and no refined or fallback shape
  replaces one a pull has shown. When the refinement ends under a resting pointer, the controller looks again
  and the atom lights without another pointer event.
- The engine starts at the first press on an atom, never when Spin 3D opens. A press during that start
  keeps its newest pointer position; a release before it is done pulls nothing, and the start goes on, so
  the next press is immediate.
- A zoom, a scroll or a window resize under a resting pointer puts the light out until the next pointer
  event, so the lit atom is always the one a press would pull.
- The atom follows the pointer in the view plane at any orientation (the tug's un-projection). The
  overlay draws about the drawn atoms' centroid, which a pull moves, so that drift (in the view plane) is
  added to the target at each move: the atom stays under the pointer on screen.
- What the session reports as `drawn` is the overlay's shape, kept for turning and flattening. A flatten
  while a pull runs or settles waits for it and flattens the settled shape, only for the same Spin 3D
  session and molecule; presses on the overlay start nothing meanwhile, and work again if the flatten is
  refused. A flatten without a pull is the flatten before pulling, byte for byte
  (`spin3dAtomPull.dom.test.tsx` compares it with the one recorded from the window before that change).
- The stereo check is the overlay's own reference, strict (`checkGeometry(coords, true)`). A drawing with
  nothing for that reference to hold (no wedge, no stereo double bond) has none on the overlay; it gets the
  one the flatten builds for it, so a saturated drawing can be pulled too, its undrawn centers held by
  `lockedCenters`.
- Where the atom can't follow (`gap.heldBy`), a thin dashed line runs from it to the pointer and a ring
  marks it, in the molecule's bond color over a halo of the opposite lightness. The status line says only
  why a pull was put back, or why pulling is not available.
- Not available (a metal, an element UFF has no parameters for, too large, the engine did not start or
  stopped): nothing lights up, a press turns the molecule, the reason is said once, and later presses on the
  molecule turn without trying again, until the overlay closes.
  What the session refuses before starting (no worker to place hydrogens, too large, a metal or an
  unparameterized element) is checked at the press itself, so that press turns with all of its drag; a
  refusal found later turns from the pointer's newest position. Hydrogen placement that failed only because
  another request replaced the conformer worker is tried once more immediately.
- Esc during a pull (held, starting or settling) puts it back and keeps the view; a second Esc closes it.
  Esc while a flatten waits for the settle drops the flatten too, and the view stays.
  A lost capture is the release; a second pointer during a pull is ignored. A held pull counts as a held
  gesture, as a held rotation does, so edits and Undo wait for its release.
- A build without the 3D engine (the shell's `engine3d_status`, asked without starting the engine) has no
  pulling: Spin 3D is as it was without it.
- Opening Interactive 3D for the molecule ends the pull session at once. While it is open or opening none of
  this runs: its tug, hit radius, queue of deferred presses and messages are as before.
- Outside Interactive 3D, the page under the overlay is not hovered: its atoms are hidden there.

## The 3D Workshop's live view

`apps/desktop/src/model3d/liveModel.ts` shows a molecule's model live on the page and pulls its atoms with
the same session. It draws every frame through the page's own `layoutStoredModel3d`, with the frame's
shape and place given as a record, so a model at rest looks exactly as the page draws its record.

**Hydrogens pressed together.** The engine's drag can press two hydrogens of one atom together for some
frames (see the verdict above), and the live view shows added hydrogens. While a pull runs or settles, an
atom whose hydrogens come closer than 0.7 Å is drawn with its hydrogens where they last stood apart,
measured from the atom, so they travel with it (`PressedHydrogens` in `livePick.ts`). It is the simplest
fix that hides the pressing: it needs no geometry of its own (no pushing apart along a direction that two
nearly equal points do not define), it cannot make a hydrogen flicker in and out as hiding it would, and
for the few frames it lasts the atom's bonds turn too little for the held hydrogens to look wrong. It
changes only what is drawn: records, the engine and the stereo checks always get the engine's own
positions, and every settle parted the hydrogens again.

**Records wait for the shape at rest.** A pull is held, settling (let go, or put back by Esc, and the
engine's answer not back yet) or neither, and one place hands out records: once no pull is held or settling
and no optimization runs, what finished meanwhile goes out as one record, in order. A turn, move, resize,
setting or show finished while a pull settles shares that settle's record, its labels joined ("Pull atom in
3D and turn 3D model"); an action whose part of the record did not change loses its label, and a record
that holds what the last one holds is not handed out at all. Records are compared as stored, four decimals,
without a label's hidden stand-in hydrogens, so a click on an OMe or Ph molecule records nothing. When the
model ends with something due (`dispose`), it is stored at once with the newest shape at rest, never a
strained one; a pull whose settle had not come back is then said to be lost in the status line. A record
from outside (undo, redo) or a changed drawing replaces what was due; that is said too, unless it changed
nothing. A model made where the engine can't start says `rdkit` in its engine field and holds RDKit's
hydrogens, so a later opening with the engine pulls it. A pull that settled while another is held is the
newest shape at rest, and is what `dispose` stores. Esc is the model's only while it puts something back: not
after a put-back the engine is still taking up again, and after Esc on a second pull the first one's settle is
no longer Esc's and finishes as the engine answers it. A setting chosen while a new shape is made goes into that
shape's record (or, if the new shape is given up, into a record of its own).

Alone (3D), the model stands in its drawing's place unless the user moved it while it was alone; where it
last stood alone is kept for the life of the view, so Both and back, or Both, 2D and 3D, return it there. A
record stored in 2D or Both does not say where it stood alone, so it opens to 3D in the drawing's place. Both
stands it beside its drawing within the reachable page, over other things when no place there is free.

`liveModel.random.test.ts` runs 48 fixed seeds of random input, engine answers, window stores, renewals and
records from outside (some while the model's own records are still on their way) against a fake session.
`liveModel.test.ts` checks that the fake answers as the real controller does on the fake engine transport: a
put-back goes through settling and a new seed, a grab let go before the engine began resolves by itself, a pull
begins only past `Engine3DPullStartAngstroms`, and an optimization cancelled while a chunk is out reports ready,
settling, ready. Throughout each run every record holds the newest shape at rest when it is handed out (hydrogens
included), none repeats the one before, and every finished action goes into exactly one record and is named in
its label, unless it changed nothing there or a record from outside replaced it. After each run the last record is
what is shown with the settings last chosen, nothing waits, Esc is the page's and no frame is asked for. It has
no wall-clock limit.

**Frame times.** Run with `LIVE_MODEL3D_BENCHMARK=1 node node_modules/vitest/vitest.mjs run
apps/desktop/src/model3d/liveModel.benchmark.real.test.ts --maxWorkers=1 --configLoader runner` (about 15
seconds). Each molecule opens from its drawing (RDKit's embedded shape, the real engine module, hydrogens
placed in this thread, the same stand-ins as above), then turns through 60 pointer moves in ball and stick
and in space filling, all hydrogens shown. A frame is the live model's own work: the record-shaped input,
the page's layout of the model and the picture handed to the surface. Painting the SVG in the webview is
not in it and was not measured. Measured 2026-12-25 on macOS, Intel Core i7-10700K, Node 24, load
average about 4.

| Molecule | Drawn atoms / with H | Shape and engine start (ms) | Opening and settling (ms) | Opening frames, median / p95 / max (ms) | Turning, ball and stick (ms) | Turning, space filling (ms) |
|---|---|---|---|---|---|---|
| (S)-ibuprofen | 15 / 33 | 237 | 762 | 1.1 / 1.8 / 8.2 | 1.1 / 1.6 / 1.9 | 0.7 / 1.0 / 1.3 |
| testosterone | 21 / 49 | 276 | 762 | 0.8 / 1.0 / 1.6 | 1.4 / 2.2 / 2.8 | 0.8 / 1.1 / 1.3 |
| cyclosporin A | 86 / 199 | 3,865 | 2,132 | 2.7 / 3.4 / 4.0 | 5.2 / 6.2 / 6.7 | 3.0 / 3.3 / 3.7 |

Opening frames use the default settings (hydrogens on N, O and S only). Ibuprofen and testosterone
settle within the opening animation (0.75 s); cyclosporin A goes on settling on screen for about 1.4 s
after it. Most of cyclosporin A's start is RDKit's embed. Windows, Linux, Apple silicon and the app's
webviews were not measured.
