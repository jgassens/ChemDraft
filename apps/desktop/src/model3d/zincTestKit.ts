/**
 * Simple made-up zinc complexes for tests: drawings built atom by atom, in page units (y down), bonds about 30 long.
 */
import type { MoleculeAtom, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";

type AtomSpec = Partial<MoleculeAtom> & { element: string; x: number; y: number };

/** A drawing under construction: atoms and bonds are added in order, with ids a1.. and b1... */
export class ZincDrawing {
  readonly atoms: MoleculeAtom[] = [];
  readonly bonds: MoleculeBond[] = [];

  atom(spec: AtomSpec): number {
    this.atoms.push({ formalCharge: 0, ...spec, id: `a${this.atoms.length + 1}` });
    return this.atoms.length - 1;
  }

  bond(from: number, to: number, order: MoleculeBond["order"] = "single", extra: Partial<MoleculeBond> = {}): number {
    this.bonds.push({ id: `b${this.bonds.length + 1}`, fromAtomId: this.atoms[from]!.id, toAtomId: this.atoms[to]!.id, order, ...extra });
    return this.bonds.length - 1;
  }

  /** A dative bond, drawn from `from` to `to`. */
  dative(from: number, to: number): number {
    return this.bond(from, to, "single", { display: { bondStyle: "dashed" } });
  }

  /**
   * A six-ring of `elements` around (cx, cy), alternating double and single bonds from the first atom on; returns
   * the ring's atom indices. `start` is the angle of the first atom, in degrees.
   */
  ring(cx: number, cy: number, start: number, elements: readonly string[] = ["C", "C", "C", "C", "C", "C"]): number[] {
    const radius = 30;
    const atoms = elements.map((element, i) => {
      const angle = ((start + 60 * i) * Math.PI) / 180;
      return this.atom({ element, x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) });
    });
    atoms.forEach((atom, i) => this.bond(atom, atoms[(i + 1) % 6]!, i % 2 === 0 ? "double" : "single"));
    return atoms;
  }

  molecule(id = "zinc"): MoleculeObject {
    const xs = this.atoms.map(atom => atom.x);
    const ys = this.atoms.map(atom => atom.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return {
      id, type: "molecule", x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y, rotation: 0, style: {},
      structureFormat: "molfile-v2000", structure: "", atoms: this.atoms.map(atom => ({ ...atom })),
      bonds: this.bonds.map(bond => ({ ...bond, ...(bond.display ? { display: { ...bond.display } } : {}) })),
      superatoms: [], rGroups: []
    };
  }
}

/**
 * Two Zn(2+) sharing one phenolate O, each also bound by dative bonds to one pyridine N and two ammonias: one drawn
 * as a plain N, one typed "NH3". The left pyridine's bond is drawn from zinc to N, the right one's from N to zinc.
 */
export function twoZincCore(): MoleculeObject {
  const d = new ZincDrawing();
  const phenyl = d.ring(200, 260, -90);
  const oxygen = d.atom({ element: "O", x: 200, y: 200, formalCharge: -1 });
  d.bond(phenyl[0]!, oxygen);
  const left = d.atom({ element: "Zn", x: 150, y: 170, formalCharge: 2 });
  const right = d.atom({ element: "Zn", x: 250, y: 170, formalCharge: 2 });
  d.dative(oxygen, left);
  d.dative(right, oxygen);
  for (const [zinc, side] of [[left, -1], [right, 1]] as const) {
    const cx = 200 + side * 100;
    const pyridine = d.ring(cx + side * 30, 110, side < 0 ? 0 : 180, ["N", "C", "C", "C", "C", "C"]);
    if (side < 0) d.dative(zinc, pyridine[0]!);
    else d.dative(pyridine[0]!, zinc);
    const plain = d.atom({ element: "N", x: cx + side * 50, y: 190 });
    d.dative(plain, zinc);
    const typed = d.atom({ element: "NH3", labelLiteral: true, x: cx, y: 220 });
    d.dative(typed, zinc);
  }
  return d.molecule("two-zinc");
}

/** Zinc with four waters, each a plain O on a dative bond. */
export function zincWithFourWaters(): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
  for (const [dx, dy] of [[30, 0], [-30, 0], [0, 30], [0, -30]]) d.dative(d.atom({ element: "O", x: 100 + dx!, y: 100 + dy! }), zinc);
  return d.molecule("zinc-water");
}

/** Neutral zinc chloride with two pyridines on dative bonds. */
export function zincChlorideWithPyridines(): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 200, y: 200 });
  d.bond(zinc, d.atom({ element: "Cl", x: 200, y: 170 }));
  d.bond(zinc, d.atom({ element: "Cl", x: 200, y: 230 }));
  for (const side of [-1, 1]) {
    const pyridine = d.ring(200 + side * 60, 200, side < 0 ? 0 : 180, ["N", "C", "C", "C", "C", "C"]);
    d.dative(pyridine[0]!, zinc);
  }
  return d.molecule("zinc-chloride");
}

/** Zn(2+) with `count` partners of `element`, each on a dative bond, set around it in the plane. */
export function zincWith(element: string, count: number, options: { charge?: number; label?: boolean } = {}): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: options.charge ?? 2 });
  for (let i = 0; i < count; i += 1) {
    const angle = (2 * Math.PI * i) / count;
    const partner = d.atom({ element, x: 100 + 30 * Math.cos(angle), y: 100 + 30 * Math.sin(angle), ...(options.label ? { labelLiteral: true } : {}) });
    d.dative(partner, zinc);
  }
  return d.molecule(`zinc-${element}-${count}`);
}
