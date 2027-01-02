/** Test support, Node only: made-up zinc complexes whose ligand has a double bond or an axis that the zinc is on or across. */
import type { MoleculeObject } from "@chemdraft/chem-core";
import { ZincDrawing } from "../zincTestKit";

const WATERS = [[70, 100], [100, 130], [100, 70]] as const;

/** Zn(2+) with three waters and butanal on its oxygen: Zn1, O2 to O4, O5=C6, then C7, C8 and C9. */
export function zincButanal(): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
  for (const [x, y] of WATERS) d.dative(d.atom({ element: "O", x, y }), zinc);
  const oxygen = d.atom({ element: "O", x: 130, y: 100 });
  d.dative(oxygen, zinc);
  const [c1, c2, c3, c4] = [[156, 115], [182, 100], [208, 115], [234, 100]].map(([x, y]) => d.atom({ element: "C", x: x!, y: y! }));
  d.bond(oxygen, c1!, "double");
  [c1!, c2!, c3!].forEach((from, i) => d.bond(from, [c2!, c3!, c4!][i]!));
  return d.molecule("zinc-butanal");
}

/**
 * Zn(2+) with three waters and (Et)2C=NMe on its nitrogen: Zn1, O2 to O4, N5 (Me: C6), C7=N5 with the ethyls C8-C9 and C10-C11.
 * The zinc is drawn in line with N5=C7.
 */
export function zincKetimine(): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 100, y: 100, formalCharge: 2 });
  for (const [x, y] of WATERS) d.dative(d.atom({ element: "O", x, y }), zinc);
  const nitrogen = d.atom({ element: "N", x: 130, y: 100 });
  d.dative(nitrogen, zinc);
  const [methyl, carbon, e1, e2, f1, f2] = [[130, 70], [160, 100], [175, 126], [205, 126], [175, 74], [205, 74]]
    .map(([x, y]) => d.atom({ element: "C", x: x!, y: y! }));
  d.bond(nitrogen, methyl!);
  d.bond(carbon!, nitrogen, "double");
  d.bond(carbon!, e1!);
  d.bond(e1!, e2!);
  d.bond(carbon!, f1!);
  d.bond(f1!, f2!);
  return d.molecule("zinc-ketimine");
}

/**
 * Zn with a 6,6'-difluoro-2,2'-biphenolate (C1 to C6, C7 to C12, the axis C1-C7, O13 and F14 on the first ring, O15 and F16 on
 * the second) and two waters (O18, O19): Zn17 is bound to the phenolates by ordinary bonds, or (`ordinary` false) by
 * dative bonds from phenolate oxygens charged -1.
 */
export function zincBiphenolate(ordinary = true): MoleculeObject {
  const d = new ZincDrawing();
  const first = d.ring(200, 260, -90), second = d.ring(200, 170, 90);
  d.bond(first[0]!, second[0]!);
  const [o1, f1] = [d.atom({ element: "O", x: 148, y: 230, formalCharge: ordinary ? 0 : -1 }), d.atom({ element: "F", x: 252, y: 230 })];
  d.bond(first[5]!, o1);
  d.bond(first[1]!, f1);
  const [o2, f2] = [d.atom({ element: "O", x: 148, y: 200, formalCharge: ordinary ? 0 : -1 }), d.atom({ element: "F", x: 252, y: 200 })];
  d.bond(second[1]!, o2);
  d.bond(second[5]!, f2);
  const zinc = d.atom({ element: "Zn", x: 125, y: 215, formalCharge: ordinary ? 0 : 2 });
  for (const oxygen of [o1, o2]) {
    if (ordinary) d.bond(oxygen, zinc);
    else d.dative(oxygen, zinc);
  }
  for (const [x, y] of [[95, 198], [95, 232]]) d.dative(d.atom({ element: "O", x: x!, y: y! }), zinc);
  return d.molecule("zinc-biphenolate");
}

/**
 * ZnCl2 (Cl20, Cl21 on Zn19) with a 6,6'-difluoro-2,2'-bis(hydroxymethyl)biphenyl on its two oxygens (rings C1 to C6 and C7
 * to C12, the axis C1-C7; CH2 C13 and F14 on the first ring, CH2 C15 and F16 on the second; O17 and O18): a ring of nine
 * through the zinc, which RDKit can embed where a ring of seven (`zincBiphenolate`) it can't.
 */
export function zincBiarylDiol(): MoleculeObject {
  const d = new ZincDrawing();
  const first = d.ring(200, 260, -90), second = d.ring(200, 170, 90);
  d.bond(first[0]!, second[0]!);
  const [c1, f1] = [d.atom({ element: "C", x: 148, y: 230 }), d.atom({ element: "F", x: 252, y: 230 })];
  d.bond(first[5]!, c1);
  d.bond(first[1]!, f1);
  const [c2, f2] = [d.atom({ element: "C", x: 148, y: 200 }), d.atom({ element: "F", x: 252, y: 200 })];
  d.bond(second[1]!, c2);
  d.bond(second[5]!, f2);
  const [o1, o2] = [d.atom({ element: "O", x: 122, y: 245 }), d.atom({ element: "O", x: 122, y: 185 })];
  d.bond(c1, o1);
  d.bond(c2, o2);
  const zinc = d.atom({ element: "Zn", x: 100, y: 215 });
  for (const oxygen of [o1, o2]) d.dative(oxygen, zinc);
  for (const [x, y] of [[70, 198], [70, 232]]) d.bond(zinc, d.atom({ element: "Cl", x: x!, y: y! }));
  return d.molecule("zinc-biaryl-diol");
}

/** Zn(2+) held by H2N-(CH2)6-NH2 (N2, C3 to C8, N9: a ring of nine with the zinc) and two waters, drawn as a zigzag. */
export function zincHexanediamine(): MoleculeObject {
  const d = new ZincDrawing();
  const zinc = d.atom({ element: "Zn", x: 117, y: 160, formalCharge: 2 });
  const chain = ["N", "C", "C", "C", "C", "C", "C", "N"].map((element, i) => d.atom({ element, x: 26 * i, y: i % 2 ? 85 : 100 }));
  chain.slice(1).forEach((atom, i) => d.bond(chain[i]!, atom));
  for (const end of [chain[0]!, chain.at(-1)!]) d.dative(end, zinc);
  for (const x of [101, 133]) d.dative(d.atom({ element: "O", x, y: 190 }), zinc);
  return d.molecule("zinc-hexanediamine");
}
