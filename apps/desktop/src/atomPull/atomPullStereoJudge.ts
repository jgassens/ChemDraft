/**
 * The measurement's judge of stereochemistry, test support only. It reads from a shape every
 * stereocenter, double bond and axis the whole structure has, drawn or not, so that a later shape can be
 * compared with the opening one. Group labels are told apart by a mass number per label, its own and not
 * the one the pull sends the engine.
 *
 * Two readings, side by side: RDKit's CIP labels of the 3D molfile (ring and pseudoasymmetric centers
 * too), and signed volumes for every center with all its ligands different, and for the allene and
 * hindered biaryl axes CIP does not read. A nitrogen's pyramid inverts, so it is an element only where
 * RDKit's own rings say it cannot: three ring bonds, and a ring of three or four atoms or two rings
 * that share two bonds or more, along a path that ends at the nitrogen. Only rings of up to 12 atoms cage it,
 * as the pull's rule has it: a larger cage turns inside out. The pull's own rule is not asked.
 */
import type { MoleculeObject } from "@chemdraft/chem-core";
import type { RdkitJsMol, RdkitMinimalModule } from "@chemdraft/rdkit-adapter";
import { handedness, sameSide } from "./atomPullTestKit";

interface Graph {
  symbols: string[];
  /** Each atom's neighbors and the bond's order, 4 for aromatic. */
  links: { atom: number; order: number }[][];
  /** Equal for two atoms whose surroundings are alike. */
  classes: number[];
  inSmallRing: (a: number, b: number) => boolean;
}

/** The engine molfile the pull sent, with each stand-in's mass replaced by one for its drawn label. */
export function judgeMolfile(sent: string, molecule: MoleculeObject, standIns: readonly number[]): string {
  const labels = [...new Set(standIns.map(atom => molecule.atoms[atom]!.element.trim()))];
  const masses = [
    ...molecule.atoms.flatMap((atom, i) => standIns.includes(i) || atom.isotope === undefined ? [] : [[i + 1, atom.isotope]]),
    ...standIns.map(atom => [atom + 1, 90 + labels.indexOf(molecule.atoms[atom]!.element.trim())])
  ];
  const lines = sent.split("\n").filter(line => !line.startsWith("M  ISO"));
  const block = masses.map(([atom, mass]) => `M  ISO  1${String(atom).padStart(4)}${String(mass).padStart(4)}`);
  lines.splice(lines.indexOf("M  END"), 0, ...block);
  return lines.join("\n");
}

const atomCountOf = (lines: string[]) => Number(lines[3]!.slice(0, 3));

function readGraph(molfile: string, aromatic: ReadonlySet<number>): Graph {
  const lines = molfile.split("\n");
  const count = atomCountOf(lines);
  const bondCount = Number(lines[3]!.slice(3, 6));
  const symbols = lines.slice(4, 4 + count).map(line => line.slice(31, 34).trim());
  const links = symbols.map(() => [] as { atom: number; order: number }[]);
  lines.slice(4 + count, 4 + count + bondCount).forEach((line, i) => {
    const a = Number(line.slice(0, 3)) - 1;
    const b = Number(line.slice(3, 6)) - 1;
    const order = aromatic.has(i) ? 4 : Number(line.slice(6, 9));
    links[a]!.push({ atom: b, order });
    links[b]!.push({ atom: a, order });
  });
  const tags = lines.filter(line => line.startsWith("M  ISO") || line.startsWith("M  CHG")).flatMap(line =>
    Array.from({ length: Number(line.slice(6, 9)) }, (_, pair) =>
      [Number(line.slice(9 + pair * 8, 13 + pair * 8)) - 1, `${line.slice(0, 6)}${line.slice(13 + pair * 8, 17 + pair * 8)}`] as const));
  const keys = symbols.map((symbol, i) => `${symbol}|${tags.filter(([atom]) => atom === i).map(tag => tag[1]).sort()}`);
  let classes = keys.map(key => keys.indexOf(key));
  for (let round = 0; round < count; round++) {
    const next = links.map((own, i) => `${classes[i]}|${own.map(link => `${classes[link.atom]}:${link.order}`).sort()}`);
    const refined = next.map(key => next.indexOf(key));
    if (new Set(refined).size === new Set(classes).size) break;
    classes = refined;
  }
  /** Whether a and b, bonded, are joined by another way of six bonds or fewer. */
  const inSmallRing = (a: number, b: number) => {
    let front = [a];
    const seen = new Set(front);
    for (let step = 1; step <= 6; step++) {
      front = front.flatMap(atom => links[atom]!.flatMap(link => {
        if ((atom === a && link.atom === b) || seen.has(link.atom)) return [];
        seen.add(link.atom);
        return [link.atom];
      }));
      if (front.includes(b)) return true;
    }
    return false;
  };
  return { symbols, links, classes, inSmallRing };
}

/** An element of the graph and how to read its sign from a shape. */
interface Geometric { key: string; read: (shape: ArrayLike<number>) => number }

function geometricElements({ symbols, links, classes, inSmallRing }: Graph): Geometric[] {
  const others = (atom: number, but: number) => links[atom]!.filter(link => link.atom !== but).map(link => link.atom);
  const distinct = (atoms: readonly number[]) => new Set(atoms.map(atom => classes[atom])).size === atoms.length;
  const first = (atoms: readonly number[]) => [...atoms].sort((a, b) => classes[a]! - classes[b]! || a - b)[0]!;
  const double = (atom: number) => links[atom]!.filter(link => link.order === 2);
  const found: Geometric[] = [];
  links.forEach((own, center) => {
    const ligands = own.map(link => link.atom);
    const lonePair = ligands.length === 3 && ["S", "Se", "P", "As", "Sb"].includes(symbols[center]!);
    if ((ligands.length !== 4 && !lonePair) || !distinct(ligands)) return;
    const [a, b, c, d] = [...ligands].sort((x, y) => classes[x]! - classes[y]!) as [number, number, number, number?];
    found.push({
      key: `center ${center}`,
      // Four: the tetrahedron of the ligands, wherever the center is. Three: the side the center is on.
      read: d === undefined ? shape => handedness(shape, [center, a, b, c]) : shape => handedness(shape, [a, b, c, d])
    });
  });
  links.forEach((own, a) => own.forEach(({ atom: b, order }) => {
    // A double bond, or the whole row of them from one end, reported once.
    if (order !== 2 || double(a).length !== 1) return;
    let [previous, end, length] = [a, b, 1];
    while (double(end).length === 2) {
      [previous, end] = [end, double(end).find(link => link.atom !== previous)!.atom];
      length += 1;
    }
    if (a > end || (length === 1 && inSmallRing(a, b))) return;
    const near = others(a, b);
    const far = others(end, previous);
    if (!near.length || !far.length || !distinct(near) || !distinct(far)) return;
    const [p, q] = [first(near), first(far)];
    found.push(length % 2 === 1
      ? { key: `double bond ${a}-${end}`, read: shape => sameSide(shape, [p, a, end, q]) }
      // An allene: the two ends stand across each other, and the hand is that of p, the ends and q.
      : { key: `axis ${a}-${end}`, read: shape => handedness(shape, [a, p, end, q]) });
  }));
  const aryl = (atom: number) => links[atom]!.some(link => link.order === 4);
  links.forEach((own, a) => own.forEach(({ atom: b, order }) => {
    if (a > b || order !== 1 || !aryl(a) || !aryl(b) || inSmallRing(a, b)) return;
    const near = others(a, b);
    const far = others(b, a);
    const crowded = [...near.map(atom => others(atom, a)), ...far.map(atom => others(atom, b))]
      .filter(beyond => beyond.filter(atom => symbols[atom] !== "H").length >= 2).length;
    if (near.length !== 2 || far.length !== 2 || !distinct(near) || !distinct(far) || crowded < 3) return;
    // The twist: the side of the far ortho atom against the plane of the near ring.
    found.push({ key: `axis ${a}-${b}`, read: shape => handedness(shape, [a, first(near), b, first(far)]) });
  }));
  return found;
}

/** A larger ring leaves a nitrogen room to turn over (`lockedCenters.ts`, `LONGEST_WAY`). */
const LARGEST_CAGING_RING = 12;

/** The nitrogens of `links` that cannot turn over, by the rings given, with a clear side in `opening`. */
function cagedNitrogens({ symbols, links }: Graph, rings: readonly number[][], opening: ArrayLike<number>, more: readonly number[]): Geometric[] {
  const small = rings.filter(ring => ring.length <= LARGEST_CAGING_RING);
  const ringBonds = small.map(ring => new Set(ring.map((atom, i) => [atom, ring[(i + 1) % ring.length]!].sort((a, b) => a - b).join("-"))));
  return symbols.flatMap((symbol, n): Geometric[] => {
    const near = links[n]!.map(link => link.atom);
    if (symbol !== "N" || near.length !== 3) return [];
    const own = ringBonds.filter((_, i) => small[i]!.includes(n));
    const toNear = near.map(atom => [n, atom].sort((a, b) => a - b).join("-"));
    const inRing = toNear.every(bond => own.some(bonds => bonds.has(bond)));
    // A bridgehead is where a shared path ends: of its bonds the two rings share one. A path running
    // through the nitrogen shares two, and leaves it free to turn.
    const bridged = (a: Set<string>, b: Set<string>) =>
      [...a].filter(bond => b.has(bond)).length >= 2 && toNear.filter(bond => a.has(bond) && b.has(bond)).length === 1;
    const caged = own.some((bonds, i) => bonds.size <= 4 || own.slice(i + 1).some(other => bridged(bonds, other)));
    const [u, v, w] = near.map(atom => {
      const d = [0, 1, 2].map(axis => opening[3 * atom + axis]! - opening[3 * n + axis]!);
      return d.map(x => x / Math.hypot(...d));
    }) as [number[], number[], number[]];
    const volume = u[0]! * (v[1]! * w[2]! - v[2]! * w[1]!) - u[1]! * (v[0]! * w[2]! - v[2]! * w[0]!) + u[2]! * (v[0]! * w[1]! - v[1]! * w[0]!);
    if (!(inRing && (caged || more.includes(n))) || Math.abs(volume) < 0.35) return [];
    return [{ key: `nitrogen ${n}`, read: shape => handedness(shape, [n, ...near]) }];
  });
}

/**
 * Reads every element from a whole shape (x, y, z of every atom of `molfile`); keys are stable.
 * `opening` is the shape whose nitrogens count; `caged` names some that RDKit's rings don't show as caged.
 */
export function stereoJudge(
  rdkit: RdkitMinimalModule, molfile: string, opening: ArrayLike<number>, caged: readonly number[] = []
): (shape: ArrayLike<number>) => Map<string, string> {
  const withShape = (shape: ArrayLike<number>) => {
    const lines = molfile.split("\n");
    lines[1] = "  ChemDraft         3D";
    for (let i = 0; i < atomCountOf(lines); i++) {
      lines[4 + i] = [0, 1, 2].map(axis => shape[3 * i + axis]!.toFixed(4).padStart(10)).join("") + lines[4 + i]!.slice(30);
    }
    return rdkit.get_mol(lines.join("\n"), JSON.stringify({ removeHs: false }));
  };
  const plain = rdkit.get_mol(molfile, JSON.stringify({ removeHs: false }))!;
  let aromatic: number[] = [];
  let rings: number[][] = [];
  try {
    const json = JSON.parse((plain as RdkitJsMol & { get_json(): string }).get_json()) as {
      molecules: { extensions?: { name: string; aromaticBonds?: number[]; atomRings?: number[][] }[] }[];
    };
    const found = json.molecules[0]?.extensions?.find(e => e.name === "rdkitRepresentation");
    aromatic = found?.aromaticBonds ?? [];
    rings = found?.atomRings ?? [];
  } finally {
    plain.delete();
  }
  const graph = readGraph(molfile, new Set(aromatic));
  const elements = [...geometricElements(graph), ...cagedNitrogens(graph, rings, opening, caged)];
  return shape => {
    const read = new Map<string, string>(elements.map(element => [element.key, String(element.read(shape))]));
    const mol = withShape(shape);
    if (!mol) return read.set("RDKit", "can't read the shape");
    try {
      const tags = JSON.parse((mol as RdkitJsMol & { get_stereo_tags(): string }).get_stereo_tags()) as {
        CIP_atoms?: [number, string][]; CIP_bonds?: [number, number, string][];
      };
      for (const [atom, label] of tags.CIP_atoms ?? []) if (label !== "(?)") read.set(`CIP atom ${atom}`, label);
      for (const [a, b, label] of tags.CIP_bonds ?? []) if (label !== "(?)") read.set(`CIP bond ${Math.min(a, b)}-${Math.max(a, b)}`, label);
    } finally {
      mol.delete();
    }
    return read;
  };
}

/** The elements of `opening` that `shape`'s reading no longer has as they were. */
export function changedElements(opening: ReadonlyMap<string, string>, read: ReadonlyMap<string, string>): string[] {
  return [...opening].flatMap(([key, value]) => read.get(key) === value ? [] : [key]);
}
