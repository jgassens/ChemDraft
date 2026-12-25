# Pulling atoms in Spin 3D: measurement

Run with `node scripts/atom-pull-benchmark.mjs` (about 90 s). It drives `openAtomPull` exactly as the app
will: hydrogens from the app's conformer worker runtime, run in-process, and the real engine module
(`keepSeed`, UFF) in a Node worker. Measured 2026-12-25 on macOS, Intel Core i7-10700K, Node 24.

**Per molecule:** Spin 3D's own conformer, then up to four atoms pulled (a ring atom, a middle atom, a
terminal heavy atom, an added hydrogen). Each atom goes 1, 2 and 4 Å out in three directions, in
0.5 Å pointer steps with up to 30 resting frames at the end, back to the start, and is let go. Each
atom also gets one 2 Å pull per direction that is let go at the far end. "At pointer" means the gap is at
most 0.1 Å at the far point. "Back to start" means the atom came within 0.1 Å of where it was grabbed.

**Every reported shape is judged**, during pulls and after settling, against the shape at opening:

- **Stereo:** a break is any CIP label RDKit reads from the whole 3D shape (hydrogens included) that
  differs from the drawing, a failure of the drawing's strict check, or a held ring junction that turns
  over.
- **Overlap:** two atoms that are not bonded to each other, closer than 0.7 Å.
- **Stretched:** a bond longer than 1.5 times its length at opening.

| Molecule | Atoms with H | Open ms (H / engine) | Frame ms (median / p95) | Pulls ended: at pointer / held | Back to start | Put back | Stereo breaks | Overlaps while pulling | Stretched while pulling | Settled: overlaps / worst stretch |
|---|---|---|---|---|---|---|---|---|---|---|
| ethanol | 9 | 90 / 36 | 0.6 / 1.2 | 29 / 7 reach of 36 | 27 of 27 | 0 | 0 of 1046 | 109 of 936, closest 0.41 A (H4-H6) | 206, worst 2.42x | 0 of 73 / 1.01x |
| cyclohexane | 18 | 0.9 / 12 | 0.4 / 0.6 | 19 / 5 reach of 24 | 18 of 18 | 0 | 0 of 698 | 76 of 624, closest 0.17 A (H15-H16) | 150, worst 2.17x | 0 of 49 / 1.02x |
| menthol | 31 | 1.9 / 12 | 1.2 / 1.8 | 32 / 13 stereo, 3 reach of 48 | 36 of 36 | 0 | 0 of 2202 | 0 of 2056, closest 0.81 A (H22-H23) | 304, worst 2.06x | 0 of 97 / 1.04x |
| beta-D-glucose | 24 | 0.9 / 5.0 | 1.1 / 1.4 | 21 / 14 stereo, 1 reach of 36 | 27 of 27 | 0 | 0 of 1886 | 0 of 1776, closest 0.74 A (H14-H15) | 148, worst 1.98x | 0 of 73 / 1.02x |
| caffeine | 24 | 0.7 / 5.5 | 0.4 / 0.7 | 35 / 13 reach of 48 | 36 of 36 | 0 | 0 of 1398 | 45 of 1252, closest 0.28 A (H22-H23) | 413, worst 2.33x | 0 of 97 / 1.04x |
| (S)-ibuprofen | 33 | 0.8 / 5.6 | 1.3 / 1.6 | 27 / 9 stereo of 36 | 27 of 27 | 0 | 0 of 1586 | 14 of 1476, closest 0.54 A (H16-H17) | 774, worst 2.18x | 0 of 73 / 1.02x |
| testosterone | 49 | 0.9 / 8.3 | 2.0 / 3.4 | 34 / 11 stereo, 3 reach of 48 | 36 of 36 | 0 | 0 of 2090 | 3 of 1944, closest 0.68 A (O12-H35) | 236, worst 2.07x | 0 of 97 / 1.04x |
| atorvastatin | 76 | 1.5 / 9.3 | 2.0 / 3.3 | 37 / 11 reach of 48 | 36 of 36 | 0 | 0 of 1396 | 27 of 1250, closest 0.35 A (H43-H44) | 337, worst 2.07x | 0 of 97 / 1.02x |
| penicillin G | 41 | 1.0 / 6.0 | 1.3 / 1.7 | 40 / 8 reach of 48 | 36 of 36 | 0 | 0 of 1402 | 3 of 1256, closest 0.60 A (N19-H41) | 366, worst 2.26x | 0 of 97 / 1.08x |
| morphine | 40 | 0.9 / 5.4 | 1.3 / 2.0 | 40 / 6 reach, 2 stereo of 48 | 36 of 36 | 0 | 0 of 1520 | 138 of 1374, closest 0.25 A (H39-H40) | 432, worst 2.18x | 0 of 97 / 1.02x |
| strychnine | 47 | 1.2 / 7.1 | 2.2 / 3.1 | 23 / 9 stereo, 4 reach of 36 | 27 of 27 | 0 | 0 of 1586 | 0 of 1476, closest 0.92 A (O12-H37) | 156, worst 2.35x | 0 of 73 / 1.03x |
| Leu-enkephalin | 77 | 1.3 / 6.9 | 2.1 / 3.8 | 41 / 3 reach, 1 geometry, 3 stereo of 48 | 36 of 36 | 0 | 0 of 1650 | 0 of 1504, closest 0.86 A (H41-H42) | 557, worst 2.13x | 0 of 97 / 1.03x |
| paclitaxel | 113 | 1.9 / 9.6 | 3.0 / 4.1 | 38 / 10 reach of 48 | 36 of 36 | 0 | 0 of 1398 | 50 of 1252, closest 0.33 A (H112-H113) | 388, worst 2.07x | 0 of 97 / 1.02x |
| cyclosporin A | 196 | 2.7 / 56 | 7.2 / 9.4 | 33 / 13 stereo, 2 reach of 48 | 36 of 36 | 0 | 0 of 2282 | 22 of 2136, closest 0.38 A (H195-H196) | 194, worst 2.20x | 0 of 97 / 1.04x |
| Tröger's base | 37 | 0.9 / 5.9 | 0.6 / 1.1 | 39 / 9 reach of 48 | 36 of 36 | 0 | 0 of 1404 | 14 of 1258, closest 0.54 A (H22-H23) | 412, worst 2.27x | 0 of 97 / 1.02x |
| 1-methylbicyclo[2.1.0]pentane | 16 | 0.5 / 4.8 | 1.0 / 1.5 | 22 / 26 stereo of 48 | 36 of 36 | 0 | 0 of 2978 | 0 of 2832, closest 0.87 A (H10-H11) | 390, worst 2.13x | 0 of 97 / 1.00x |
| (E)-cinnamic acid | 19 | 1.0 / 5.1 | 1.0 / 2.5 | 33 / 10 reach, 1 catching-up, 4 stereo of 48 | 36 of 36 | 0 | 0 of 1702 | 9 of 1556, closest 0.62 A (C6-C9) | 698, worst 2.37x | 0 of 97 / 1.05x |
| L-alanine zwitterion | 13 | 0.5 / 5.3 | 0.8 / 1.5 | 22 / 11 stereo, 3 reach of 36 | 27 of 27 | 0 | 0 of 1726 | 9 of 1616, closest 0.67 A (H11-H12) | 284, worst 2.41x | 0 of 73 / 1.10x |
| TEMPO (radical) | 29 | 0.8 / 6.0 | 0.5 / 1.2 | 31 / 5 reach of 36 | 27 of 27 | 0 | 0 of 1046 | 58 of 936, closest 0.15 A (H22-H23) | 149, worst 2.08x | 0 of 73 / 1.02x |
| labels OH, NH2, Me | 17 | 0.8 / 5.5 | 0.5 / 1.1 | 29 / 2 reach, 5 stereo of 36 | 27 of 27 | 0 | 0 of 1354 | 131 of 1244, closest 0.19 A (H14-H15) | 307, worst 2.23x | 0 of 73 / 1.03x |
| label OMe | 8 drawn | not available: placeholder: the label "OMe" is a placeholder in 3D, which UFF can't pull | | | | | | | | |
| label Ph (placeholder) | 8 drawn | not available: placeholder: the label "Ph" is a placeholder in 3D, which UFF can't pull | | | | | | | | |

**Totals:** 852 pulls, 10,617 engine frames, 32,350 reported shapes.

- **Stereo breaks: 0.** The controller refused 38 frames, all on 1-methylbicyclo[2.1.0]pentane, where
  the engine really inverts C2 (one of its `unheldStereo` centers). None were shown.
- **Put back: 0.** No settled shape failed a check here; the forced cases are in `atomPull.real.test.ts`.
- **Pulls ended:** 625 at the pointer. The rest were held: 120 by stereo, 105 at the engine's reach
  limit, 1 by geometry, 1 still catching up. All 639 out-and-back pulls came back to the start.
- **Open:** hydrogens took 0.5–4 ms per molecule (90 ms for the first, which loads RDKit in the worker).
  The engine took 4–12 ms, and 36–56 ms for the first module start and for cyclosporin A
  (196 atoms). Frames took 0.4–7 ms median and 9.4 ms p95 at worst (cyclosporin A).
- **Not available:** OMe and Ph. Spin 3D's conformer molfile sends a group label as the placeholder
  atom `*`, which UFF can't pull. The OH, NH2 and Me labels are spelled as atoms and work.

## Verdict

Pulling with every hydrogen is reliable on what the owner's condition names. No reported shape broke
stereo, every settled shape was clean (no overlaps, worst bond 1.10 times its length at opening), and
nothing changed without a pull.

The shapes shown **during** a pull are not clean, and that is the engine's drag, not the controller.
The engine moves the pulled atom straight to the pointer (bonds may stretch up to 2.05–2.55 times
their rest length; `clampToDragReach`) and runs 3 optimizer steps per frame. It asks for no more frames
once the atom reaches the pointer, so the rest of the molecule lags:

- 6,901 of 29,754 frames shown during pulls had a bond more than 1.5 times its length, the worst 2.42
  times.
- 708 frames, in 15 of the 20 molecules, had two hydrogens on one carbon pressed closer than 0.7 Å,
  the closest 0.15 Å. The engine's own notes record this (engine3d_session.cpp, "drag frames press two
  hydrogens on the carbon to 0.10-0.13 A apart").

Every settle parted them again. Interactive 3D shows the same drag but without hydrogens, so the
squeezed pairs are new to the user's eye. The owner should decide before this is connected: accept
it, have the controller ask the engine again while the pointer rests (more frames, a different
settled shape), or refuse such frames as stereo frames are refused.
