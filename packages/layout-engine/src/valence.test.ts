import { describe, expect, it } from "vitest";
import { createEmptyDocument, DefaultNativeDrawingStyle, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";

import {
  atomBondOrderUsageMap,
  atomDisplayLabel,
  nativeAtomBondOrderUsage,
  nativeBondOrderResolution,
  nativeOpenValenceCount,
  planPageSvgRender,
  planMoleculeAtomLabels
} from "./index";
import {
  aromaticFixtures,
  fusedPyrroleLadder,
  kekuleSearchWorkForTesting,
  porphyrinoid,
  testMoleculeFromSmiles,
  unresolvableAromaticRing
} from "./testing";

// Aromatic bonds count at their Kekulé orders. A flat 1.5 per bond drew pyrrole's N–H as a bare N;
// a flat 1 made every aromatic carbon CH2. These pin the one implementation both paths use.

const visibleCarbons = (atoms: readonly MoleculeAtom[]): MoleculeAtom[] =>
  atoms.map((atom) => (atom.element === "C" ? { ...atom, labelVisible: true } : atom));

const hydrogensInLabel = (label: string | undefined): number => {
  const match = label?.match(/H(\d*)/);
  return match ? (match[1] ? Number(match[1]) : 1) : 0;
};

describe("aromatic bonds count at their Kekulé orders", () => {
  it.each(aromaticFixtures.map((fixture) => [fixture.name, fixture] as const))(
    "%s: heteroatom labels match the Kekulé structure",
    (_name, fixture) => {
      for (const [atomId, expected] of Object.entries(fixture.heteroatomLabels)) {
        const atom = fixture.atoms.find((candidate) => candidate.id === atomId)!;
        expect(atomDisplayLabel(atom, fixture.aromatic, DefaultNativeDrawingStyle, fixture.atoms), atomId).toBe(expected);
      }
    }
  );

  it.each(aromaticFixtures.map((fixture) => [fixture.name, fixture] as const))(
    "%s: every atom's usage and drawn H count equal the hand-written Kekulé form's",
    (_name, fixture) => {
      const atoms = visibleCarbons(fixture.atoms);
      const aromaticUsage = atomBondOrderUsageMap(atoms, fixture.aromatic);
      const kekuleUsage = atomBondOrderUsageMap(atoms, fixture.kekule);
      for (const atom of atoms) {
        expect(aromaticUsage.get(atom.id), atom.id).toBe(kekuleUsage.get(atom.id));
        expect(nativeAtomBondOrderUsage(atom.id, fixture.aromatic, atoms), atom.id).toBe(kekuleUsage.get(atom.id));
        expect(
          atomDisplayLabel(atom, fixture.aromatic, DefaultNativeDrawingStyle, atoms),
          atom.id
        ).toBe(atomDisplayLabel(atom, fixture.kekule, DefaultNativeDrawingStyle, atoms));
      }
      // Every ring atom ends up with a whole number of bonds: no 4.5 on a fused carbon.
      for (const value of aromaticUsage.values()) {
        expect(Number.isInteger(value)).toBe(true);
      }
      expect(nativeBondOrderResolution(atoms, fixture.aromatic).unresolvedAtomIds.size).toBe(0);
    }
  );

  it("draws the H count a chemist expects on each aromatic carbon", () => {
    const naphthalene = aromaticFixtures.find((fixture) => fixture.name === "naphthalene")!;
    const atoms = visibleCarbons(naphthalene.atoms);
    const hydrogens = atoms.map((atom) =>
      hydrogensInLabel(atomDisplayLabel(atom, naphthalene.aromatic, DefaultNativeDrawingStyle, atoms))
    );
    // a4 and a5 are the fusion carbons.
    expect(hydrogens).toEqual([1, 1, 1, 1, 0, 0, 1, 1, 1, 1]);
  });

  it("returns the input array untouched when there is no aromatic bond, so kekulized input counts as before", () => {
    for (const fixture of aromaticFixtures) {
      const resolution = nativeBondOrderResolution(fixture.atoms, fixture.kekule);
      expect(resolution.bonds).toBe(fixture.kekule);
      expect(resolution.kekuleOrders.size).toBe(0);
      expect(resolution.unresolvedAtomIds.size).toBe(0);
    }
  });

  it("reports each resolved aromatic bond's Kekulé order by bond id", () => {
    const benzene = aromaticFixtures.find((fixture) => fixture.name === "benzene")!;
    const orders = nativeBondOrderResolution(benzene.atoms, benzene.aromatic).kekuleOrders;
    expect([...orders.keys()].sort()).toEqual(benzene.aromatic.map((bond) => bond.id).sort());
    expect([...orders.values()].filter((order) => order === 2)).toHaveLength(3);
  });

  it("resolves a ring whose aromatic run is closed by an explicit double bond", () => {
    // One bond of a pasted benzene redrawn as double: the five aromatic bonds are a path, not a
    // ring, among themselves, but the ring is still there and still has a Kekulé pattern.
    const benzene = aromaticFixtures.find((fixture) => fixture.name === "benzene")!;
    const mixed = benzene.aromatic.map((bond, index): MoleculeBond => (index === 0 ? { ...bond, order: "double" } : bond));
    const resolution = nativeBondOrderResolution(benzene.atoms, mixed);
    expect(resolution.unresolvedAtomIds.size).toBe(0);
    const usage = atomBondOrderUsageMap(benzene.atoms, mixed);
    expect([...usage.values()]).toEqual([3, 3, 3, 3, 3, 3]);
  });
});

describe("aromatic rings with no Kekulé pattern", () => {
  it("counts their bonds as single, as the SMILES writer does, and names every atom as unresolved", () => {
    const { atoms, bonds } = unresolvableAromaticRing();
    const resolution = nativeBondOrderResolution(atoms, bonds);
    expect(resolution.unresolvedAromaticBondCount).toBe(5);
    expect([...resolution.unresolvedAtomIds].sort()).toEqual(atoms.map((atom) => atom.id).sort());
    expect(resolution.bonds.every((bond) => bond.order === "single")).toBe(true);
    expect([...atomBondOrderUsageMap(atoms, bonds).values()]).toEqual([2, 2, 2, 2, 2]);
  });

  it("names an aromatic bond outside any ring as unresolved too", () => {
    const atoms: MoleculeAtom[] = [
      { id: "p", element: "C", x: 0, y: 0, formalCharge: 0 },
      { id: "q", element: "C", x: 10, y: 0, formalCharge: 0 }
    ];
    const bonds: MoleculeBond[] = [{ id: "pq", fromAtomId: "p", toAtomId: "q", order: "aromatic" }];
    const resolution = nativeBondOrderResolution(atoms, bonds);
    expect(resolution.nonRingAromaticBondCount).toBe(1);
    expect([...resolution.unresolvedAtomIds].sort()).toEqual(["p", "q"]);
  });

  it("cannot judge a ring whose atoms were not supplied, and says so instead of guessing", () => {
    const benzene = aromaticFixtures.find((fixture) => fixture.name === "benzene")!;
    const resolution = nativeBondOrderResolution([], benzene.aromatic);
    expect(resolution.unresolvedAtomIds.size).toBe(6);
    expect(resolution.kekuleOrders.size).toBe(0);
  });
});

describe("nativeOpenValenceCount: valence for the charge, less bonds and radicals", () => {
  it.each([
    // element, bond orders on the atom, formal charge, radicals, what is left
    ["C", 0, 0, 0, 4],
    ["C", 1, 0, 1, 2],
    ["C", 3, 1, 0, 0],
    ["C", 2, -1, 0, 1],
    ["N", 0, 1, 0, 4],
    ["N", 1, -1, 0, 1],
    ["O", 1, -1, 0, 0],
    ["O", 1, 1, 0, 2],
    ["O", 0, 0, 2, 0],
    ["B", 3, -1, 0, 1],
    ["S", 1, 0, 0, 1],
    ["Cl", 0, 0, 0, 1],
    // The arithmetic alone: that a drawn H atom has no hydrogens is `atomDerivedHydrogenCount`'s rule.
    ["H", 0, 0, 0, 1],
    ["H", 0, 1, 0, 0],
    // Overfilled (S(VI), a five-bond carbon) and outside the table (a metal): none, never below 0.
    ["S", 6, 0, 0, 0],
    ["C", 5, 0, 0, 0],
    ["Zn", 0, 2, 0, 0]
  ] as const)("%s with bond orders %i, charge %i and %i radicals leaves %i", (element, used, charge, radicals, open) => {
    expect(nativeOpenValenceCount(element, used, charge, radicals)).toBe(open);
  });

  it("counts no radicals unless told", () => {
    expect(nativeOpenValenceCount("N", 1, 0)).toBe(2);
  });
});

describe("one resolution per molecule", () => {
  const indole = aromaticFixtures.find((fixture) => fixture.name === "indole")!;

  it("serves every atom of a molecule from one resolution", () => {
    const first = nativeBondOrderResolution(indole.atoms, indole.aromatic);
    expect(nativeBondOrderResolution(indole.atoms, indole.aromatic)).toBe(first);

    const molecule = {
      id: "mol_indole",
      type: "molecule",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      rotation: 0,
      style: {},
      structureFormat: "molfile-v2000",
      structure: "",
      atoms: [...indole.atoms],
      bonds: [...indole.aromatic],
      superatoms: [],
      rGroups: []
    } as MoleculeObject;
    const labels = planMoleculeAtomLabels(molecule);
    const resolved = nativeBondOrderResolution(molecule.atoms, molecule.bonds);
    // The planner's labels were served by this same cached resolution.
    expect(nativeBondOrderResolution(molecule.atoms, molecule.bonds)).toBe(resolved);
    expect(labels.find((plan) => plan.atom.id === "a0")?.label).toBe("NH");
  });

  it("re-resolves when a bond of the same array is edited in place", () => {
    const atoms = indole.atoms.map((atom) => ({ ...atom }));
    const bonds = indole.aromatic.map((bond) => ({ ...bond }));
    const before = nativeBondOrderResolution(atoms, bonds);
    expect(before.unresolvedAtomIds.size).toBe(0);
    bonds[0]!.order = "double";
    const after = nativeBondOrderResolution(atoms, bonds);
    expect(after).not.toBe(before);
    expect(after.bonds[0]!.order).toBe("double");
    atoms[0]!.element = "O";
    expect(nativeBondOrderResolution(atoms, bonds)).not.toBe(after);
  });

  it("re-resolves when a bond id is renamed in place", () => {
    const { atoms, bonds } = testMoleculeFromSmiles("c1ccccc1");
    const before = nativeBondOrderResolution(atoms, bonds);
    bonds[0]!.id = "renamed";
    const after = nativeBondOrderResolution(atoms, bonds);
    expect(after).not.toBe(before);
    expect(after.bonds[0]!.id).toBe("renamed");
    expect(after.kekuleOrders.has("renamed")).toBe(true);
    expect(after.kekuleOrders.has("b0")).toBe(false);
  });

  it("stays fast on a large aromatic molecule: labels for 120 atoms do not re-run the search per atom", () => {
    const atoms: MoleculeAtom[] = [];
    const bonds: MoleculeBond[] = [];
    for (let ringIndex = 0; ringIndex < 20; ringIndex += 1) {
      const ids = Array.from({ length: 6 }, (_, index) => `r${ringIndex}_${index}`);
      ids.forEach((id, index) => atoms.push({ id, element: "C", x: ringIndex * 100 + index * 10, y: 0, formalCharge: 0 }));
      ids.forEach((id, index) => bonds.push({ id: `${id}_b`, fromAtomId: id, toAtomId: ids[(index + 1) % 6]!, order: "aromatic" }));
      if (ringIndex > 0) {
        bonds.push({ id: `link${ringIndex}`, fromAtomId: `r${ringIndex - 1}_3`, toAtomId: `r${ringIndex}_0`, order: "single" });
      }
    }
    const resolution = nativeBondOrderResolution(atoms, bonds);
    const started = kekuleSearchWorkForTesting();
    const labels = atoms.map((atom) => atomDisplayLabel({ ...atom, labelVisible: true }, bonds, DefaultNativeDrawingStyle, atoms, resolution));
    expect(kekuleSearchWorkForTesting() - started).toBe(0);
    expect(labels.filter((label) => label === "CH")).toHaveLength(120 - 38);
  });
});

describe("ring nitrogens: stated H constrains its atom, and inferred H stays badged", () => {
  const nitrogenLabels = (molecule: { atoms: MoleculeAtom[]; bonds: MoleculeBond[] }): Record<string, string | undefined> =>
    Object.fromEntries(molecule.atoms.filter((atom) => atom.element === "N").map((atom) => [
      atom.id,
      atomDisplayLabel(atom, molecule.bonds, DefaultNativeDrawingStyle, molecule.atoms)
    ]));

  it("a 4n+2 choice between closed-shell readings with different H counts is guessed, not inferred", () => {
    const drawnHydrogens = (graph: { atoms: MoleculeAtom[]; bonds: MoleculeBond[] }): number => {
      const atoms = visibleCarbons(graph.atoms);
      return atoms.reduce((sum, atom) =>
        sum + hydrogensInLabel(atomDisplayLabel(atom, graph.bonds, DefaultNativeDrawingStyle, atoms)), 0);
    };
    // Two fused five-rings with a carbonyl: the whole-system 4n+2 count picks three N–H (C5H5N3O)…
    const graph = testMoleculeFromSmiles("O=c1nc2ccnc2n1");
    const resolution = nativeBondOrderResolution(graph.atoms, graph.bonds);
    expect(drawnHydrogens(graph)).toBe(5);
    expect([...resolution.inferredHydrogenAtomIds].sort()).toEqual(["a2", "a6", "a8"]);
    // …over a closed-shell reading with one (C5H3N3O). The two N the readings disagree on are the
    // preference's call, so Spin 3D must not treat them as certain; a6 carries H in both.
    expect([...resolution.guessedHydrogenAtomIds].sort()).toEqual(["a2", "a8"]);
    const minimum = {
      ...graph,
      atoms: graph.atoms.map((atom) => (atom.id === "a2" || atom.id === "a8" ? { ...atom, hydrogenCount: 0 } : atom))
    };
    const minimumResolution = nativeBondOrderResolution(minimum.atoms, minimum.bonds);
    expect(minimumResolution.unresolvedAtomIds.size).toBe(0);
    expect(drawnHydrogens(minimum)).toBe(3);

    // A single closed-shell H count stays a unique inference.
    const pyrrolopyrrole = testMoleculeFromSmiles("c1cc2nccc2n1");
    const unique = nativeBondOrderResolution(pyrrolopyrrole.atoms, pyrrolopyrrole.bonds);
    expect([...unique.inferredHydrogenAtomIds].sort()).toEqual(["a3", "a7"]);
    expect(unique.guessedHydrogenAtomIds.size).toBe(0);
  });

  it("imidazole with no H stated: exactly one N–H, and both nitrogens reported as guessed", () => {
    const imidazole = testMoleculeFromSmiles("c1cncn1");
    const resolution = nativeBondOrderResolution(imidazole.atoms, imidazole.bonds);
    expect([...resolution.guessedHydrogenAtomIds].sort()).toEqual(["a2", "a4"]);
    expect(resolution.inferredHydrogenAtomIds).toEqual(resolution.guessedHydrogenAtomIds);
    expect(resolution.unresolvedAtomIds.size).toBe(0);
    expect(Object.values(nitrogenLabels(imidazole)).sort()).toEqual(["N", "NH"]);
  });

  it.each([
    ["pyrrole", "c1ccnc1", "a3"],
    ["indole", "c1ccc2nccc2c1", "a4"],
    ["imidazole with one N's H stated", "c1c[n]cn1", "a4"],
    ["imidazole with one explicit double bond", "c1cn=cn1", "a4"],
    ["closed-shell pyridone fallback", "O=c1ncccc1", "a2"]
  ])("%s: separates a unique inferred N–H from an ambiguous placement", (_name, smiles, nh) => {
    const graph = testMoleculeFromSmiles(smiles);
    const resolution = nativeBondOrderResolution(graph.atoms, graph.bonds);
    expect([...resolution.inferredHydrogenAtomIds]).toEqual([nh]);
    expect(resolution.guessedHydrogenAtomIds.size).toBe(0);
    expect(resolution.unresolvedAtomIds.size).toBe(0);
    expect(nitrogenLabels(graph)[nh]).toBe("NH");
  });

  it("a stated hydrogen count settles it, and editing the count in place re-resolves", () => {
    const imidazole = testMoleculeFromSmiles("c1c[nH]cn1");
    const first = nativeBondOrderResolution(imidazole.atoms, imidazole.bonds);
    expect(first.inferredHydrogenAtomIds.size).toBe(0);
    expect(first.guessedHydrogenAtomIds.size).toBe(0);
    expect(nitrogenLabels(imidazole)).toEqual({ a2: "NH", a4: "N" });
    imidazole.atoms[2]!.hydrogenCount = 0;
    imidazole.atoms[4]!.hydrogenCount = 1;
    const second = nativeBondOrderResolution(imidazole.atoms, imidazole.bonds);
    expect(second).not.toBe(first);
    expect(nitrogenLabels(imidazole)).toEqual({ a2: "N", a4: "NH" });
  });

  it("an explicit H atom on one nitrogen settles it", () => {
    const imidazole = testMoleculeFromSmiles("c1c[nH]cn1", { bracketHydrogens: "atoms" });
    expect(nativeBondOrderResolution(imidazole.atoms, imidazole.bonds).guessedHydrogenAtomIds.size).toBe(0);
    // Both drawn bare: a2's hydrogen is its own atom, and a4 is pyridine-type.
    expect(nitrogenLabels(imidazole)).toEqual({ a2: "N", a4: "N" });
  });

  it("a nitrogen donating to a metal is the bare one, whichever id is higher", () => {
    for (const reverseIds of [false, true]) {
      const complex = testMoleculeFromSmiles("c1cn(->[Zn])cn1", { reverseIds });
      const donor = complex.atoms[2]!.id;
      const other = complex.atoms[5]!.id;
      const resolution = nativeBondOrderResolution(complex.atoms, complex.bonds);
      expect(resolution.guessedHydrogenAtomIds.size).toBe(0);
      expect([...resolution.inferredHydrogenAtomIds]).toEqual([other]);
      expect(nitrogenLabels(complex)).toEqual({ [donor]: "N", [other]: "NH" });
    }
  });

  it("a pyrrolide donor still resolves: the ring leaves it no double bond, and the dative bond takes its H", () => {
    const complex = testMoleculeFromSmiles("c1ccn(->[Zn])c1");
    const resolution = nativeBondOrderResolution(complex.atoms, complex.bonds);
    expect(resolution.unresolvedAtomIds.size).toBe(0);
    expect(resolution.guessedHydrogenAtomIds.size).toBe(0);
    expect(resolution.inferredHydrogenAtomIds.size).toBe(0);
    expect(nitrogenLabels(complex)).toEqual({ a3: "N" });
  });

  it("a typed literal N carries no H, so it is pyridine-type (and a literal N in pyrrole is flagged)", () => {
    const pyridine = testMoleculeFromSmiles("c1ccncc1");
    const literalPyridine = pyridine.atoms.map((atom) => (atom.element === "N" ? { ...atom, labelLiteral: true } : atom));
    const resolved = nativeBondOrderResolution(literalPyridine, pyridine.bonds);
    expect(resolved.unresolvedAtomIds.size).toBe(0);
    expect(resolved.guessedHydrogenAtomIds.size).toBe(0);

    const pyrrole = testMoleculeFromSmiles("c1ccnc1");
    const literalPyrrole = pyrrole.atoms.map((atom) => (atom.element === "N" ? { ...atom, labelLiteral: true } : atom));
    expect(nativeBondOrderResolution(literalPyrrole, pyrrole.bonds).unresolvedAtomIds.size).toBe(5);
  });

  it("unhinted five-rings may infer H while six-ring amide hydrogens are not added", () => {
    const ringNH = (molecule: { atoms: MoleculeAtom[]; bonds: MoleculeBond[] }): number =>
      Object.entries(nitrogenLabels(molecule)).filter(([atomId, label]) =>
        label === "NH" && molecule.bonds.some((bond) =>
          bond.order === "aromatic" && (bond.fromAtomId === atomId || bond.toAtomId === atomId))
      ).length;
    expect(ringNH(testMoleculeFromSmiles("Nc1nc2ncnc2c(=O)n1"))).toBe(0);
    expect(ringNH(porphyrinoid("C", false))).toBe(2);
    expect(ringNH(porphyrinoid("N", true))).toBe(2);
    expect(ringNH(testMoleculeFromSmiles("c1cc2nccc2n1"))).toBe(2);
    expect(ringNH(testMoleculeFromSmiles("c1nc2ncnc2n1"))).toBe(2);
  });
});

describe("an aromatic bond in a ring that is otherwise saturated", () => {
  it("is not aromatic: it counts single and both atoms are flagged (cyclohexane never loses two H)", () => {
    const molecule = testMoleculeFromSmiles("C1CC:CCC1");
    const resolution = nativeBondOrderResolution(molecule.atoms, molecule.bonds);
    expect(resolution.nonRingAromaticBondCount).toBe(1);
    expect([...resolution.unresolvedAtomIds].sort()).toEqual(["a2", "a3"]);
    expect(resolution.bonds.every((bond) => bond.order === "single")).toBe(true);
    expect(nativeAtomBondOrderUsage("a2", molecule.bonds, molecule.atoms)).toBe(2);
  });

  it("while a ring whose aromatic run is broken by an explicit single bond between ring atoms still resolves", () => {
    const benzene = aromaticFixtures.find((fixture) => fixture.name === "benzene")!;
    const mixed = benzene.aromatic.map((bond, index): MoleculeBond => (index === 0 ? { ...bond, order: "single" } : bond));
    const resolution = nativeBondOrderResolution(benzene.atoms, mixed);
    expect(resolution.unresolvedAtomIds.size).toBe(0);
    expect([...atomBondOrderUsageMap(benzene.atoms, mixed).values()]).toEqual([3, 3, 3, 3, 3, 3]);
  });
});

describe("search cost, counted rather than timed", () => {
  it("caches non-aromatic graph indices and invalidates them on chemical edits", () => {
    const { atoms, bonds } = testMoleculeFromSmiles("CCN");
    const first = nativeBondOrderResolution(atoms, bonds);
    expect(nativeBondOrderResolution(atoms, bonds)).toBe(first);
    expect(first.bonds).toBe(bonds);
    bonds[0]!.order = "double";
    const changed = nativeBondOrderResolution(atoms, bonds);
    expect(changed).not.toBe(first);
    expect(changed.bondOrderUsage.get("a0")).toBe(2);
    expect(nativeBondOrderResolution(atoms, bonds)).toBe(changed);
  });

  it("wedge label checks reuse one molecule resolution, with linear chemistry-field reads", () => {
    const work = (groups: number): number => {
      let reads = 0;
      const count = <T extends object>(value: T): T => new Proxy(value, {
        get(target, key, receiver) {
          if (key === "order" || key === "hydrogenCount") reads += 1;
          return Reflect.get(target, key, receiver);
        }
      });
      const atoms: MoleculeAtom[] = [];
      const bonds: MoleculeBond[] = [];
      for (let i = 0; i < groups; i += 1) {
        for (let j = 0; j < 3; j += 1) atoms.push(count({
          id: `${i}-${j}`, element: "C", x: 100 * i + 28 * j, y: j === 1 ? 28 : 0, formalCharge: 0
        }));
        for (const j of [0, 2]) bonds.push(count({
          id: `${i}-${j}`, fromAtomId: `${i}-${j}`, toAtomId: `${i}-1`, order: "single", display: { bondStyle: "wedge" }
        }));
      }
      const object: MoleculeObject = {
        id: "wedges", type: "molecule", x: 0, y: 0, width: 100 * groups, height: 50,
        rotation: 0, style: {}, structureFormat: "smiles", structure: "", atoms, bonds, superatoms: [], rGroups: []
      };
      const page = createEmptyDocument().pages[0]!;
      page.objects = [object];
      nativeBondOrderResolution(atoms, bonds);
      reads = 0;
      planPageSvgRender(page);
      return reads;
    };
    const small = work(30);
    expect(small).toBeGreaterThan(0);
    expect(work(60)).toBeLessThan(small * 2.2);
  });
  const work = (molecule: { atoms: MoleculeAtom[]; bonds: MoleculeBond[] }): number => {
    const before = kekuleSearchWorkForTesting();
    nativeBondOrderResolution(molecule.atoms, molecule.bonds);
    return kekuleSearchWorkForTesting() - before;
  };

  it("resolves phthalocyanine with bounded work, once per molecule", () => {
    const phthalocyanine = porphyrinoid("N", true);
    expect(work(phthalocyanine)).toBeLessThan(500_000);
    // Every later caller — each atom's label, the formula, the badge — is served from the cache.
    expect(work(phthalocyanine)).toBe(0);
  });

  it("stays polynomial as a fused ring system gains open nitrogens", () => {
    // One open N per ring. An exhaustive search over their arrangements would be 2^n; the
    // resolver compares arrangements only up to a fixed count and is polynomial past it.
    for (const rings of [2, 4, 6, 8, 10, 11, 12, 16, 24, 32, 40, 41, 48, 64, 128]) {
      expect(work(fusedPyrroleLadder(rings)), `${rings} rings`).toBeLessThan(500 * rings ** 3);
    }
  });

  it.each([8, 10, 11, 12, 40, 41, 64, 128])("infers and badges each five-ring N–H at %i fused rings, across both search caps", (rings) => {
    const molecule = fusedPyrroleLadder(rings);
    const resolution = nativeBondOrderResolution(molecule.atoms, molecule.bonds);
    expect(resolution.unresolvedAtomIds.size).toBe(0);
    const labels = molecule.atoms.filter((atom) => atom.element === "N").map((atom) =>
      atomDisplayLabel(atom, molecule.bonds, DefaultNativeDrawingStyle, molecule.atoms, resolution)
    );
    // Every five-ring needs its own pyrrole-type N; a matching verifies they coexist closed-shell.
    expect(labels.filter((label) => label === "NH")).toHaveLength(rings);
    expect([...resolution.inferredHydrogenAtomIds].sort()).toEqual(
      molecule.atoms.filter((atom) => atom.element === "N").map((atom) => atom.id).sort()
    );
    expect(resolution.guessedHydrogenAtomIds.size).toBe(0);
  });
});
