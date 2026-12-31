/**
 * The first 3D shape of a large molecule, several times sooner than an ordinary embed.
 *
 * Most of an ordinary embed's time goes into hydrogens, which a skeleton can do without: this embeds
 * the molecule without most of the hydrogens on carbon, puts all of them on the finished skeleton, and
 * relaxes the whole briefly. Hydrogens stay where the shape depends on them (`withoutCarbonHydrogens`),
 * and the relaxed shape is checked, because relaxing can still turn a stereocenter over.
 *
 * A molecule whose shape this can't check is not taken. The result for the others is an ordinary embed
 * payload, or nothing: then the caller embeds the ordinary way.
 */
import type { RdkitAtomJson, RdkitBondJson, RdkitJson } from "./composition";
import type { RdkitJsMol, RdkitMinimalModule } from "./conformer";
import { throwIfRdkitEngineError } from "./engineGuard";

/** Below this many drawn atoms an ordinary embed is quick enough, and its shapes stay as they are. */
export const QUICK_LARGE_EMBED_MIN_ATOMS = 40;
/** Above this many drawn atoms the quick way mostly finds nothing (measured), so it is not taken. */
export const QUICK_LARGE_EMBED_MAX_ATOMS = 200;
const MAX_TRIES = 4;
const RELAX_ITERATIONS = 50;
/** UFF kcal/mol per heavy atom. A shape above it is not trusted: parts may be pushed through each other,
 * though strained rings go above it too. */
const MAX_ENERGY_PER_HEAVY_ATOM = 10;
/** UFF gives every three-membered ring about 270 to 340 kcal/mol whatever its shape (cyclopropane 267,
 * epoxide 332, aziridine 338), so each such ring of the drawing raises the limit by this much. */
const SMALL_RING_ENERGY = 250;
const DATIVE = 9;
/** H, B, C, N, O, F, Si, P, S, Cl, Zn, Se, Br, I. UFF gives a finite energy for elements it does not really
 * know, with bonds far too short or long, so an atom with a bond has to be one of these. */
const BONDED_ELEMENTS: ReadonlySet<number> = new Set([1, 5, 6, 7, 8, 9, 14, 15, 16, 17, 30, 34, 35, 53]);
/** The stereo labels of RDKit's JSON that the check of the relaxed shape covers, or that state nothing. */
const STEREO_LABELS: ReadonlySet<string | undefined> =
  new Set([undefined, "unspecified", "either", "cw", "ccw", "cis", "trans"]);

/** What the engine's `generate_3d_embed` returns (see ../vendor/BUILD.md). */
export interface EmbedPayload {
  embedOk: boolean;
  coords3dByEngineAtom: number[];
  engineToOriginalAtom: number[];
  generatedHydrogenEngineAtoms: number[];
  molblock: string;
}

export interface QuickLargeEmbedOptions {
  seed: number;
  /** For the whole method, not for each embed. */
  timeoutSeconds: number;
  /** Milliseconds; tests pass their own. */
  now?: () => number;
}

/** The part of a V2000 molfile this needs. */
interface DrawnMolfile {
  lines: string[];
  atomCount: number;
  bonds: { atoms: [number, number]; order: number; wedged: boolean }[];
}

/** RDKit's own reading of the drawing, with the file-level defaults filled in. */
interface Graph {
  atoms: (RdkitAtomJson & { z: number })[];
  bonds: RdkitBondJson[];
  rings: number[][];
}

const FIRST_ATOM_LINE = 4;

function readDrawnMolfile(molfile: string): DrawnMolfile | undefined {
  const lines = molfile.split(/\r?\n/);
  const counts = lines[FIRST_ATOM_LINE - 1] ?? "";
  if (!/\bV2000\s*$/.test(counts)) return undefined;
  const atomCount = Number(counts.slice(0, 3));
  const bondCount = Number(counts.slice(3, 6));
  if (!Number.isInteger(atomCount) || !Number.isInteger(bondCount) || atomCount < 1) return undefined;
  const firstBondLine = FIRST_ATOM_LINE + atomCount;
  if (lines.length < firstBondLine + bondCount) return undefined;
  const bonds: DrawnMolfile["bonds"] = [];
  for (const line of lines.slice(firstBondLine, firstBondLine + bondCount)) {
    const from = Number(line.slice(0, 3)) - 1;
    const to = Number(line.slice(3, 6)) - 1;
    const order = Number(line.slice(6, 9));
    const isAtom = (index: number) => Number.isInteger(index) && index >= 0 && index < atomCount;
    // An aromatic or query bond has no order to sum.
    if (!isAtom(from) || !isAtom(to) || ![1, 2, 3, DATIVE].includes(order)) return undefined;
    bonds.push({ atoms: [from, to], order, wedged: [1, 6].includes(Number(line.slice(9, 12))) });
  }
  return { lines, atomCount, bonds };
}

function readGraph(json: string): Graph | undefined {
  const parsed = JSON.parse(json) as RdkitJson;
  const molecule = parsed.molecules[0];
  if (parsed.molecules.length !== 1 || !molecule) return undefined;
  const representation = (molecule.extensions as { name?: string; atomRings?: number[][] }[] | undefined)
    ?.find((extension) => extension.name === "rdkitRepresentation");
  return {
    atoms: molecule.atoms.map((atom) => ({ z: 6, ...parsed.defaults?.atom, ...atom })),
    bonds: molecule.bonds,
    rings: representation?.atomRings ?? []
  };
}

const isStereocenter = (atom: RdkitAtomJson | undefined) => atom?.stereo === "cw" || atom?.stereo === "ccw";
const isCisTrans = (bond: RdkitBondJson) => bond.stereo === "cis" || bond.stereo === "trans";

/** Whether all that the drawing says about the shape can be checked on the relaxed one. */
function canCheck(drawn: DrawnMolfile, graph: Graph): boolean {
  const doubleBonds = new Array<number>(drawn.atomCount).fill(0);
  for (const { atoms, order, wedged } of drawn.bonds) {
    if (atoms.some((atom) => !BONDED_ELEMENTS.has(graph.atoms[atom].z))) return false;
    // A wedge or hash RDKit does not read as a stereocenter (axial stereo, for one) could get lost.
    if (wedged && !isStereocenter(graph.atoms[atoms[0]])) return false;
    if (order === 2) atoms.forEach((atom) => doubleBonds[atom]++);
  }
  // RDKit has no label for the stereo of allenes and longer cumulenes, and relaxing can turn them over.
  if (graph.atoms.some((atom, index) => atom.z === 6 && doubleBonds[index] > 1)) return false;
  return [...graph.atoms, ...graph.bonds].every(({ stereo }) => STEREO_LABELS.has(stereo));
}

/** Rings that share an atom, joined: each system's atoms and how many rings it has. */
function ringSystems(rings: number[][]): { atoms: Set<number>; ringCount: number }[] {
  let systems: { atoms: Set<number>; ringCount: number }[] = [];
  for (const ring of rings) {
    const joined = { atoms: new Set(ring), ringCount: 1 };
    const apart: typeof systems = [];
    for (const system of systems) {
      if (!ring.some((atom) => system.atoms.has(atom))) {
        apart.push(system);
        continue;
      }
      system.atoms.forEach((atom) => joined.atoms.add(atom));
      joined.ringCount += system.ringCount;
    }
    systems = [...apart, joined];
  }
  return systems;
}

/**
 * The molfile with the valence field of most carbons set to their drawn bonds, so that RDKit adds no
 * hydrogen there. Left as they are:
 *  - every other element: its hydrogens decide aromaticity (a pyrrole's NH);
 *  - charged and radical carbons: RDKit takes a missing hydrogen for an unpaired electron, and gets the
 *    geometry of these wrong when it can't tell the two apart;
 *  - stereocenters and the atoms of a cis/trans double bond: their hydrogens hold the geometry;
 *  - carbons with a dative bond, which adds nothing to their bond orders;
 *  - cramped ring systems and what is attached to them: they fold the wrong way without hydrogens. A
 *    carbon with a multiple bond is flat either way.
 */
function withoutCarbonHydrogens(drawn: DrawnMolfile, graph: Graph): string {
  const bondOrders = new Array<number>(drawn.atomCount).fill(0);
  const hasMultipleBond = new Array<boolean>(drawn.atomCount).fill(false);
  const neighbors = Array.from({ length: drawn.atomCount }, () => [] as number[]);
  const keeps = new Set<number>();
  for (const { atoms: [a, b], order } of drawn.bonds) {
    neighbors[a].push(b);
    neighbors[b].push(a);
    if (order === DATIVE) {
      keeps.add(a).add(b);
      continue;
    }
    for (const atom of [a, b]) {
      bondOrders[atom] += order;
      if (order > 1) hasMultipleBond[atom] = true;
    }
  }

  graph.bonds.filter(isCisTrans).forEach((bond) => bond.atoms.forEach((atom) => keeps.add(atom)));
  for (const { atoms, ringCount } of ringSystems(graph.rings)) {
    const saturated = [...atoms].filter((atom) => graph.atoms[atom].z === 6 && !hasMultipleBond[atom]);
    if (ringCount < 2 || saturated.length <= 2) continue;
    for (const atom of [...atoms].flatMap((member) => [member, ...neighbors[member]])) {
      if (!hasMultipleBond[atom]) keeps.add(atom);
    }
  }

  const lines = [...drawn.lines];
  graph.atoms.forEach((atom, index) => {
    if (atom.z !== 6 || atom.chg || atom.nRad || isStereocenter(atom) || keeps.has(index)) return;
    const line = lines[FIRST_ATOM_LINE + index].padEnd(51);
    if (bondOrders[index] === 0 || Number(line.slice(48, 51)) !== 0) return;
    lines[FIRST_ATOM_LINE + index] = line.slice(0, 48) + String(bondOrders[index]).padStart(3) + line.slice(51);
  });
  return lines.join("\n");
}

/** The drawing's molfile with its atoms in space; undefined when a coordinate does not fit the format. */
function withCoordinates(drawn: DrawnMolfile, coords: number[]): string | undefined {
  const lines = [...drawn.lines];
  lines[1] = "  ChemDraft         3D"; // columns 21-22: RDKit then places hydrogens in space, not in the plane
  for (let atom = 0; atom < drawn.atomCount; atom++) {
    const fields = coords.slice(3 * atom, 3 * atom + 3).map((value) => value.toFixed(4).padStart(10));
    if (fields.length !== 3 || fields.some((field) => field.length > 10 || !Number.isFinite(Number(field)))) return undefined;
    lines[FIRST_ATOM_LINE + atom] = fields.join("") + lines[FIRST_ATOM_LINE + atom].slice(30);
  }
  return lines.join("\n");
}

/** The drawing's atoms and bonds first, in its order, and after them only hydrogens. */
function extendsDrawing(shape: Graph, drawing: Graph): boolean {
  return shape.atoms.length >= drawing.atoms.length &&
    shape.atoms.every((atom, index) => atom.z === (drawing.atoms[index]?.z ?? 1)) &&
    drawing.bonds.every(({ atoms: [a, b] }, index) => {
      const atoms = shape.bonds[index]?.atoms;
      return atoms !== undefined && atoms.includes(a) && atoms.includes(b);
    });
}

/**
 * Every stereocenter and cis/trans bond the drawing specifies, as drawn. Both graphs list the same atoms
 * and bonds in the same order (`extendsDrawing`), and RDKit counts a hydrogen that is not drawn as the
 * last neighbor, where the added one stands, so the labels of a center compare directly.
 */
function hasDrawnStereo(shape: Graph, drawing: Graph): boolean {
  return drawing.atoms.every((atom, index) => !isStereocenter(atom) || shape.atoms[index].stereo === atom.stereo) &&
    drawing.bonds.every((bond, index) => {
      if (!isCisTrans(bond)) return true;
      const found = shape.bonds[index];
      if (!isCisTrans(found)) return false;
      // RDKit may name the other substituent at either end, which swaps cis and trans.
      const swaps = bond.atoms.filter((end, side) =>
        bond.stereoAtoms?.[side] !== found.stereoAtoms?.[found.atoms.indexOf(end)]).length;
      return (found.stereo === bond.stereo) === (swaps % 2 === 0);
    });
}

/** Run `use` on a molecule that is deleted however it ends. */
function withMolecule<T>(rdkit: RdkitMinimalModule, molfile: string, use: (molecule: RdkitJsMol) => T): T | undefined {
  const molecule = rdkit.get_mol(molfile, JSON.stringify({ removeHs: false }));
  if (!molecule) return undefined;
  try {
    return use(molecule);
  } finally {
    molecule.delete();
  }
}

interface RelaxedShape {
  coords: number[];
  molblock: string;
  energy: number;
}

/** Undefined when this shape can't be relaxed, "unsupported" when no shape of the molecule can. */
function addHydrogensAndRelax(rdkit: RdkitMinimalModule, molfile: string): RelaxedShape | "unsupported" | undefined {
  return withMolecule(rdkit, molfile, (molecule) => {
    molecule.add_hs_in_place!();
    const relaxed = JSON.parse(molecule.optimize_3d_conformer(JSON.stringify({
      forceField: "uff",
      maxIters: RELAX_ITERATIONS,
      // Separate parts still lie on top of each other here, and would push each other's atoms apart.
      ignoreInterfragInteractions: true
    }))) as { coords3dByEngineAtom?: number[]; forceField?: { status?: string; energy?: number } };
    if (relaxed.forceField?.status === "setup-failed") return "unsupported";
    const coords = relaxed.coords3dByEngineAtom;
    const energy = relaxed.forceField?.energy;
    if (!coords?.length || !coords.every(Number.isFinite) || !Number.isFinite(energy)) return undefined;
    return { coords, energy: energy!, molblock: molecule.get_molblock!() };
  });
}

/** "not-taken" is decided before any embedding; undefined means that it tried and found nothing. */
export function quickLargeEmbed(
  rdkit: RdkitMinimalModule,
  molfile: string,
  { seed, timeoutSeconds, now = () => performance.now() }: QuickLargeEmbedOptions
): EmbedPayload | "not-taken" | undefined {
  const end = now() + timeoutSeconds * 1000;
  // The engine takes whole seconds, and 0 means no limit: less than a second left is none.
  const secondsLeft = () => Math.floor((end - now()) / 1000);

  /** An engine failure ends everything; any other error only the step it happened in. */
  const attempt = <T>(step: () => T): T | undefined => {
    try {
      return step();
    } catch (error) {
      throwIfRdkitEngineError(error);
      return undefined;
    }
  };

  const drawn = readDrawnMolfile(molfile);
  if (!drawn) return "not-taken";
  const drawing = attempt(() => withMolecule(rdkit, molfile, (molecule) =>
    molecule.get_json && molecule.add_hs_in_place && molecule.get_molblock ? readGraph(molecule.get_json()) : undefined));
  if (!drawing || drawing.atoms.length !== drawn.atomCount || drawing.bonds.length !== drawn.bonds.length ||
    !canCheck(drawn, drawing)) return "not-taken";
  const skeleton = withoutCarbonHydrogens(drawn, drawing);
  const maxEnergy = MAX_ENERGY_PER_HEAVY_ATOM * drawing.atoms.filter((atom) => atom.z !== 1).length +
    SMALL_RING_ENERGY * drawing.rings.filter((ring) => ring.length === 3).length;

  let ordinaryStartFails = false;
  const embed = (trySeed: number, useRandomCoords: boolean): EmbedPayload | undefined => {
    const left = secondsLeft();
    if (left < 1) return undefined;
    const payload = attempt(() => withMolecule(rdkit, skeleton, (molecule) => JSON.parse(molecule.generate_3d_embed(
      JSON.stringify({ seed: trySeed, timeoutSeconds: left, useRandomCoords })
    )) as EmbedPayload));
    return payload?.embedOk ? payload : undefined;
  };

  let accepted: RelaxedShape | undefined;
  for (let tried = 0; tried < MAX_TRIES && !accepted && secondsLeft() >= 1; tried++) {
    let embedded = ordinaryStartFails ? undefined : embed(seed + tried, false);
    if (!embedded) {
      ordinaryStartFails = true;
      embedded = embed(seed + tried, true);
    }
    const placed = embedded && withCoordinates(drawn, embedded.coords3dByEngineAtom);
    if (!placed) continue;
    const relaxed = attempt(() => addHydrogensAndRelax(rdkit, placed));
    if (relaxed === "unsupported") return undefined;
    if (!relaxed || relaxed.energy > maxEnergy) continue;
    // Read back from the relaxed coordinates: the molecule that was relaxed still has its old labels.
    const shape = attempt(() => withMolecule(rdkit, relaxed.molblock, (molecule) => readGraph(molecule.get_json!())));
    if (!shape || shape.atoms.length * 3 !== relaxed.coords.length ||
      !extendsDrawing(shape, drawing) || !hasDrawnStereo(shape, drawing)) continue;
    accepted = relaxed;
  }

  if (!accepted) return undefined;
  const engineAtoms = Array.from({ length: accepted.coords.length / 3 }, (_, index) => index);
  return {
    embedOk: true,
    coords3dByEngineAtom: accepted.coords,
    engineToOriginalAtom: engineAtoms.map((index) => index < drawn.atomCount ? index : -1),
    generatedHydrogenEngineAtoms: engineAtoms.slice(drawn.atomCount),
    molblock: accepted.molblock
  };
}
