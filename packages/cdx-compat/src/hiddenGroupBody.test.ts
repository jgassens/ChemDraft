import { describe, expect, it } from "vitest";
import type { ChemDraftDocument, MoleculeAtom, MoleculeObject } from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "./index";
import {
  acrylamide, adjacent, alkene, amide, beyond, charged, doubleAtEnd, doubleDeeper, doubleToGroup, enamide, font, hub, inside, labelFirst, lone, longAcrylamide, page, pair, phenylene, point, ringThroughLabel, rotatedEnds, toSulfur, withDepth, withNodeDepth, withPhenyl
} from "./testSupport/hiddenGroupDrawings";
import { all, fitted, hiddenText, isPoint, minus, offItsBond, placeOf, rootOf, size, statedAt, treeOf, writtenGroups, type Vec, type WrittenGroup } from "./testSupport/hiddenGroupPlaces";
import { written } from "./testSupport/hiddenGroupWritten";

type Edit = (molecule: MoleculeObject) => void;
type Record = { atomIds: string[]; expanded: boolean; mirrored?: boolean; outside?: unknown; source: { kids: { name: string }[] } };
const formats = ["CDXML", "CDX"] as const;
const moleculeOf = (document: ChemDraftDocument) => document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const closed = (molecule: MoleculeObject) => (molecule.compatibility!.unknown.cdxmlAbbreviations as Record[])
  .filter(record => !record.expanded && record.source.kids.some(kid => kid.name === "fragment"));
const open = (source: string, edit: Edit = () => {}) => {
  const document = structuredClone(openChemDraftPayload(source).document!);
  edit(moleculeOf(document));
  return document;
};
const write = (document: ChemDraftDocument, format: typeof formats[number]) =>
  (format === "CDX" ? exportDocumentToCdx : exportDocumentToCdxml)(document, { embedNativePayload: false });
const warned = ({ warnings }: { warnings: { code: string; message: string }[] }) =>
  warnings.filter(({ code }) => code === "cdxml.hidden_group_hand_not_written").map(({ message }) => /^Label "(.*?)"/.exec(message)![1]);

// Edits of the native drawing; places are given in the points of the file. A flip marks each closed group, as the app's flip does.
const px = 4 / 3;
const each = (place: (x: number, y: number) => [number, number]): Edit => molecule =>
  molecule.atoms.forEach(atom => { [atom.x, atom.y] = place(atom.x / px, atom.y / px).map(value => value * px) as [number, number]; });
const move = each((x, y) => [x + 30, y + 18.75]);
const turn = (degrees: number) => {
  const [cos, sin] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
  return each((x, y) => [150 + cos * (x - 150) - sin * (y - 150), 150 + sin * (x - 150) + cos * (y - 150)]);
};
const scale = (sx: number, sy: number) => each((x, y) => [150 + (x - 150) * sx, 150 + (y - 150) * sy]);
const flip: Edit = molecule => {
  each((x, y) => [300 - x, y])(molecule);
  for (const record of closed(molecule)) { if (record.mirrored) delete record.mirrored; else record.mirrored = true; }
};
const together = (...edits: Edit[]): Edit => molecule => edits.forEach(edit => edit(molecule));
const atomOf = (molecule: MoleculeObject, isotope: number) => molecule.atoms.find(atom => atom.isotope === isotope)!;
const labels = (molecule: MoleculeObject) => closed(molecule).map(record => molecule.atoms.find(atom => atom.id === record.atomIds[0])!);
const placeAt = (isotope: number, x: number, y: number): Edit => molecule => { Object.assign(atomOf(molecule, isotope), { x: x * px, y: y * px }); };
const drag = (isotope: number, dx: number, dy: number): Edit => molecule => { atomOf(molecule, isotope).x += dx * px; atomOf(molecule, isotope).y += dy * px; };
const bondBetween = (molecule: MoleculeObject, a: MoleculeAtom, b: MoleculeAtom) =>
  molecule.bonds.find(bond => [bond.fromAtomId, bond.toAtomId].includes(a.id) && [bond.fromAtomId, bond.toAtomId].includes(b.id))!;
/** Erases the bond from the label to an atom and draws it again: it is then the last bond in the list. */
const redraw = (isotope: number): Edit => molecule => {
  const bond = bondBetween(molecule, labels(molecule)[0]!, atomOf(molecule, isotope));
  molecule.bonds = [...molecule.bonds.filter(other => other !== bond), { ...bond, id: `redrawn_${isotope}` }];
};
const setDepth = (depth: (atom: MoleculeAtom, index: number) => number | undefined): Edit => molecule =>
  molecule.atoms.forEach((atom, index) => { const z = depth(atom, index); if (z === undefined) delete atom.z; else atom.z = z; });
const older = (edit: Edit): Edit => molecule => { closed(molecule).forEach(record => { delete record.outside; }); edit(molecule); };

/** The hidden part is one stiff, evenly scaled piece of what was opened, mirrored only where told, with every connecting atom on its drawn bond. */
function expectAnew(group: WrittenGroup, opened: WrittenGroup, mirrored = false) {
  if (group.places.length > 1) {
    const { turn: scaled, off } = fitted(opened.places, group.places, mirrored);
    expect(off, "one stiff piece").toBeLessThan(0.001);
    expect(size(scaled)).toBeGreaterThan(0);
    if (group.places.length > 2) expect(fitted(opened.places, group.places, !mirrored).off, "which way it is mirrored").toBeGreaterThan(0.05);
  }
  expect(group.ends.length).toBeGreaterThan(0);
  for (const end of group.ends) {
    expect(offItsBond(end), "on the line of its own drawn bond").toBeLessThan(0.001);
    expect(statedAt(group, end.atom), "nothing stated at a connecting atom").toEqual([]);
  }
  // The point of each end is at its outside atom.
  group.ends.forEach(({ outside }, index) => expect(size(minus(minus(placeOf(group.points[index]!), placeOf(group.node)), outside))).toBeLessThan(0.0002));
}

/** The first connecting atom at the label, the second a quarter of the way to its own outside atom. */
function expectQuarter({ ends: [first, second] }: WrittenGroup) {
  expect(size(first!.at)).toBeLessThan(0.0002);
  expect(size(minus(second!.at, [second!.outside[0] / 4, second!.outside[1] / 4]))).toBeLessThan(0.0002);
}

/** The drawing of each text in `written`, which the writer of eeef1181c also wrote after a move by 30 and 18.75 points. */
const unchanged: { [name in keyof typeof written]: string } = {
  "an amide": amide, "an amide whose label alone has a depth": withNodeDepth(amide), "hidden centers": inside(false),
  "a hidden double bond": alkene, "one hidden atom with three ends": hub, "a charged group": charged, "two groups": pair,
  "a drawn center": beyond, "a group without a bond": lone
};
const movedText = (text: string) =>
  text.replace(/\b(p|xyz)="([\d.]+) ([\d.]+)/g, (_whole, key, x, y) => `${key}="${Number(x) + 30} ${Number(y) + 18.75}`);

describe.each(formats)("the hidden atoms of an unchanged drawing, %s", format => {
  it.each(Object.entries(unchanged) as [keyof typeof written, string][])("are written as before the change, untouched and moved: %s", (name, source) => {
    const text = written[name].trim();
    for (const [edit, expected] of [[() => {}, text], [move, movedText(text)]] as [Edit, string][]) {
      const saved = write(open(source, edit), format);
      expect(hiddenText(saved)).toBe(expected);
      const ids = ["n", "b"].flatMap(kind => all(rootOf(saved), kind)).map(element => element.attrs.id);
      expect(new Set(ids).size, "every id once").toBe(ids.length);
    }
  });

  it("keep their depth through a move", () => {
    const [was, now] = [treeOf(inside(true)), rootOf(write(open(inside(true), move), format))].map(root => writtenGroups(root)[0]!);
    expect(now!.places).toEqual(was!.places);
    now!.atoms.forEach((atom, index) => expect(atom.attrs.xyz).toBe(`${atom.attrs.p} ${was!.atoms[index]!.attrs.xyz!.split(" ")[2]}`));
  });

  it("give no warning, also where nothing tells which bond meets which end, or in a document of an older version", () => {
    for (const source of [amide, inside(false), alkene, hub, charged, pair, beyond, lone]) {
      for (const text of [source, source.replace(/ BondOrdering="[^"]*"/g, "")]) for (const edit of [() => {}, move]) expect(warned(write(open(text, edit), format))).toEqual([]);
    }
    for (const source of [charged, pair]) for (const edit of [() => {}, move]) expect(warned(write(open(source, older(edit)), format))).toEqual([]);
  });
});

const twoCenters = adjacent(false).replace('B="21" E="22"/>', 'B="21" E="22" Display="WedgeBegin"/>').replace('B="23" E="24"/>', 'B="24" E="23" Display="WedgedHashEnd"/>');
/** One turn, flip or even scale of everything, as a mirror and then a turn with a scale. */
const motions: [string, Edit, number, number, boolean][] = [
  ["a turn", together(move, turn(37)), 37, 1, false], ["a flip", flip, 180, 1, true], ["an even scale", scale(1.4, 1.4), 0, 1.4, false],
  ["a turn, a flip and a scale", together(turn(30), flip, scale(0.7, 0.7)), 150, 0.7, true], ["a flip, a turn and a flip", together(flip, turn(20), flip), -20, 1, false]
];
const withPoints = ({ node, places, points }: WrittenGroup) => [...places, ...points.map(other => minus(placeOf(other), placeOf(node)))];
const expectCarried = (group: WrittenGroup, opened: WrittenGroup, degrees: number, by: number, mirrored: boolean) => {
  const { turn: found, off } = fitted(withPoints(opened), withPoints(group), mirrored);
  expect(off).toBeLessThan(0.001);
  expect(found[0]).toBeCloseTo(by * Math.cos(degrees * Math.PI / 180), 3);
  expect(found[1]).toBeCloseTo(by * Math.sin(degrees * Math.PI / 180), 3);
  // Seen from the label too, not only among themselves.
  expect(size(group.places[0]!)).toBeCloseTo(by * size(opened.places[0]!), 3);
};

describe.each(formats)("a hand stated at a connecting atom, %s", format => {
  const stating: [string, string][] = [["a wedge", inside(false)], ["two centers", twoCenters], ["E/Z", alkene], ["three ends", hub]];
  describe.each(stating)("%s", (_name, source) => {
    const opened = writtenGroups(treeOf(source))[0]!;
    it.each(motions)("is kept by giving the hidden atoms the common motion: %s", (_motion, edit, degrees, by, mirrored) => {
      const saved = write(open(source, edit), format), group = writtenGroups(rootOf(saved))[0]!;
      expectCarried(group, opened, degrees, by, mirrored);
      expect(group.bonds.map(bond => bond.attrs.Display)).toEqual(opened.bonds.map(bond => bond.attrs.Display));
      expect(warned(saved)).toEqual([]);
    });
  });

  it.each([["a dragged neighbor", drag(36, -20, 30)], ["another element", (molecule: MoleculeObject) => { atomOf(molecule, 36).element = "Br"; }],
    ["a drag and a flip", together(drag(36, -20, 30), flip)]] as [string, Edit][])("is left out with a warning, and the one deeper inside kept, after %s", (name, edit) => {
    for (const [source, label, kept] of [[inside(false), "GRP", ["WedgedHashBegin"]], [twoCenters, "AB", []], [alkene, "GRP", ["Wavy"]]] as const) {
      const saved = write(open(source, edit), format), group = writtenGroups(rootOf(saved))[0]!;
      expectAnew(group, writtenGroups(treeOf(source))[0]!, name.includes("flip"));
      expect(group.bonds.flatMap(bond => bond.attrs.Display ?? [])).toEqual(kept);
      expect(warned(saved)).toEqual([label]);
    }
  });

  it("takes its letter, geometry, bond order and tag out too", () => {
    const tag = `<objecttag Name="cip" TagType="string"><t p="104 124"><s ${font}>R</s></t></objecttag>`;
    const letters = inside(false, () => "").replace('<n id="21" p="110 130" Isotope="31"/>', `<n id="21" p="110 130" Isotope="31" Geometry="Tetrahedral" AS="R" BondOrdering="27 30 31 0"><t p="104 133"><s ${font}>C</s></t>${tag}</n>`)
      .replace('<n id="23" p="140 130" Isotope="33"/>', '<n id="23" p="140 130" Isotope="33" Geometry="Tetrahedral" AS="S" BondOrdering="31 32 33 0"/>');
    const stated = (edit: Edit) => {
      const saved = write(open(letters, edit), format), [first, , deeper] = writtenGroups(rootOf(saved))[0]!.atoms;
      return [first!.attrs.AS, first!.attrs.Geometry, first!.attrs.BondOrdering?.split(" ").length, all(first!, "objecttag").length, all(first!, "t").length, deeper!.attrs.AS, warned(saved).length];
    };
    // An odd number of flips turns R into S.
    expect(stated(move)).toEqual(["R", "Tetrahedral", 4, 1, 2, "S", 0]);
    expect(stated(turn(40))).toEqual(["R", "Tetrahedral", 4, 1, 2, "S", 0]);
    expect(stated(flip)).toEqual(["S", "Tetrahedral", 4, 0, 1, "R", 0]);
    expect(stated(together(flip, flip))).toEqual(["R", "Tetrahedral", 4, 1, 2, "S", 0]);
    expect(stated(drag(36, 5, 25))).toEqual([undefined, undefined, undefined, 0, 1, "S", 1]);
    expect(stated(together(flip, drag(36, 5, 25)))).toEqual([undefined, undefined, undefined, 0, 1, "R", 1]);
  });
});

const hashed: Edit = molecule => { molecule.bonds.find(bond => bond.display?.bondStyle === "wedge")!.display = { bondStyle: "hashed" }; };
describe.each(formats)("the hidden atoms of a changed flat drawing, %s", format => {
  const edits: [string, Edit][] = [...motions.map(([name, edit]): [string, Edit] => [name, edit]), ["a stretch", scale(0.5, 1.5)], ["a wedge made a hash", hashed],
    ["a neighbor's neighbor dragged", drag(32, 12, 6)],
    ["an atom drawn elsewhere", molecule => { molecule.atoms.push({ id: "elsewhere", element: "C", formalCharge: 0, x: 400, y: 400 }); }], ["another element beside it", molecule => { atomOf(molecule, 31).element = "Br"; }]];
  it.each(edits)("are placed anew on the drawn bonds, with no warning for an ordinary group, after %s", (_name, edit) => {
    for (const source of [amide, beyond, charged, pair, withNodeDepth(amide)]) {
      const document = open(source, edit), mirrored = closed(moleculeOf(document))[0]!.mirrored === true;
      const saved = write(document, format), groups = writtenGroups(rootOf(saved)), opened = writtenGroups(treeOf(source));
      expect(groups).toHaveLength(opened.length);
      groups.forEach((group, index) => expectAnew(group, opened[index]!, mirrored));
      if (source === amide || source === beyond) expectQuarter(groups[0]!);
      expect(warned(saved)).toEqual([]);
    }
  });

  it("keep their text beside them, in its own size", () => {
    const labelled = amide.replace('Element="8" Isotope="37"/>', `Element="8" Isotope="37"><t p="112 159" BoundingBox="112 152 119 159"><s ${font}>O</s></t></n>`);
    const oxygen = writtenGroups(rootOf(write(open(labelled, turn(45)), format)))[0]!.atoms[1]!, text = all(oxygen, "t")[0]!;
    const [x, y] = placeOf(oxygen), box = text.attrs.BoundingBox!.split(" ").map(Number);
    [...placeOf(text), ...box].forEach((value, index) => expect(value).toBeCloseTo([x - 3, y + 3, x - 3, y - 4, x + 4, y + 3][index]!, 3));
  });

  it("mirror a group that no bond joins to the page about its label after a flip, and only then", () => {
    const opened = writtenGroups(treeOf(lone))[0]!;
    for (const [edit, mirrored] of [[turn(50), false], [flip, true], [together(flip, flip), false]] as const) {
      const saved = write(open(lone, edit), format), group = writtenGroups(rootOf(saved))[0]!;
      group.places.forEach((place, index) => expect(size(minus(place, [opened.places[index]![0], (mirrored ? -1 : 1) * opened.places[index]![1]]))).toBeLessThan(0.001));
      expect(warned(saved)).toEqual([]);
    }
  });

  it("keep a group inside the group in the stiff piece", () => {
    const nested = inside(false, () => "").replace('<n id="24" p="140 100" Element="9" Isotope="34"/>',
      `<n id="24" p="140 100" NodeType="Nickname" BondOrdering="32"><t p="136 103"><s ${font}>OMe</s></t><fragment id="70"><n id="71" p="140 100" Element="8" Isotope="34"/><n id="72" p="150 85" Isotope="39"/><b id="73" B="71" E="72"/>${point(74, "140 130", "71")}</fragment></n>`);
    const places = (root: ReturnType<typeof rootOf>) => all(writtenGroups(root).find(group => group.atoms.length > 3)!.node, "n").filter(node => node.attrs.Isotope).map(placeOf);
    const [was, now] = [treeOf(nested), rootOf(write(open(nested, drag(36, 0, 25)), format))].map(places);
    expect(was).toHaveLength(6);
    expect(fitted(was!, now!, false).off).toBeLessThan(0.001);
  });
});

/** The amide with its numbers of the connection points in order, reversed or absent. */
const numbered = (source: string, numbers: string) => numbers === "absent" ? source : source.replace(/<n id="(26|28)" /g, (whole, id) =>
  `${whole}ExternalConnectionNum="${(id === "26") === (numbers === "in order") ? 1 : 2}" `);
const numberings = ["in order", "reversed", "absent"];

describe.each(formats)("the lines of the drawn bonds hold everywhere, %s", format => {
  const opened = writtenGroups(treeOf(amide))[0]!;
  const expectOnLines = (source: string, edit: Edit) => {
    const saved = write(open(source, edit), format), group = writtenGroups(rootOf(saved))[0]!;
    expectAnew(group, opened);
    expectQuarter(group);
    // Each end still meets its own neighbor: the C the one with the F, the N the one with the Cl.
    expect(group.ends.map(({ atom }) => atom.attrs.Isotope)).toEqual(["36", "38"]);
    expect(warned(saved)).toEqual([]);
    return group;
  };
  const secondAt = (degrees: number, distance: number): Edit => molecule => {
    const label = labels(molecule)[0]!, first = atomOf(molecule, 30), angle = Math.atan2(first.y - label.y, first.x - label.x) + degrees * Math.PI / 180;
    Object.assign(atomOf(molecule, 33), { x: label.x + distance * px * Math.cos(angle), y: label.y + distance * px * Math.sin(angle) });
  };

  it("with the second neighbor in every direction, 0 degrees from the first one included", () => {
    for (let degrees = 0; degrees < 360; degrees += 5) expectOnLines(amide, secondAt(degrees, 30));
  });

  it("with drawn bonds of 5 to 80 points", () => {
    for (const distance of [5, 8, 13, 21, 34, 55, 80]) for (const degrees of [0, 5, 90, 180]) expectOnLines(amide, secondAt(degrees, distance));
  });

  it.each(numberings)("with connection point numbers %s, every order of the drawn bonds, and each bond drawn again", numbers => {
    const source = numbered(amide, numbers);
    const orders = (left: number[]): number[][] => left.length ? left.flatMap(first => orders(left.filter(other => other !== first)).map(rest => [first, ...rest])) : [[]];
    // The two bonds of the label and one bond of each neighbor, in every order.
    for (const order of orders([0, 1, 2, 4])) {
      const { ends } = expectOnLines(source, together(drag(33, 6, 9), molecule => { molecule.bonds = [...order, 3, 5].map(index => molecule.bonds[index]!); }));
      expect(ends.map(({ outside }) => outside)).toEqual([[-46, 15], [12, -6]]);
    }
    for (const isotope of [30, 33]) for (const edit of [() => {}, turn(70), drag(33, 6, 9)]) expectOnLines(source, together(edit, redraw(isotope)));
  });
});

// Three files the first version of this code got wrong. Each hand named here is what RDKit 2025.09.3 read from the file with these places.
describe.each(formats)("three failures of the first version, %s", format => {
  const wedges = (root: ReturnType<typeof rootOf>) => all(root, "b").filter(bond => bond.attrs.Display).length;

  it("the center beside the label keeps its bond's direction where the other neighbor lies almost behind it", () => {
    const source = beyond.replace("110 150.6", "110 150.9"), edit = placeAt(33, 110.1949, 144.4195);
    const saved = write(open(source, edit), format), group = writtenGroups(rootOf(saved))[0]!;
    expectAnew(group, writtenGroups(treeOf(source))[0]!);
    expect([group.ends[0]!.at, group.ends[1]!.at[0], group.ends[1]!.at[1]]).toEqual([[0, 0], expect.closeTo(-19.9513, 3), expect.closeTo(-1.3951, 3)]);
    expect(wedges(rootOf(saved))).toBe(1);
    expect(warned(saved)).toEqual([]);
  });

  it("a bond to the label drawn again is no change where numbers in the file contradict its order", () => {
    const source = numbered(inside(false), "reversed");
    const saved = write(open(source, redraw(30)), format), group = writtenGroups(rootOf(saved))[0]!, opened = writtenGroups(treeOf(source))[0]!;
    expect(group.places).toEqual(opened.places);
    expect(group.ends.map(({ atom, outside }) => [atom.attrs.Isotope, outside])).toEqual([["31", [-80, -30]], ["35", [80, 30]]]);
    expect(wedges(rootOf(saved))).toBe(2);
    expect(warned(saved)).toEqual([]);
  });

  it("the center beside the N of an amide reads as drawn after a carbon was bonded to it and all of it turned", () => {
    const grown: Edit = molecule => {
      molecule.atoms.push({ id: "grown", element: "C", isotope: 39, formalCharge: 0, x: 145 * px, y: 190 * px });
      molecule.bonds.push({ id: "grown_bond", fromAtomId: atomOf(molecule, 35).id, toAtomId: "grown", order: "single" });
    };
    const saved = write(open(numbered(amide, "reversed"), together(grown, turn(32))), format), group = writtenGroups(rootOf(saved))[0]!;
    expectAnew(group, writtenGroups(treeOf(amide))[0]!);
    expectQuarter(group);
    expect(wedges(rootOf(saved))).toBe(2);
    expect(warned(saved)).toEqual([]);
  });
});

describe.each(formats)("the warning, %s", format => {
  const doubleBeside: Edit = molecule => {
    bondBetween(molecule, atomOf(molecule, 30), atomOf(molecule, 32)).order = "double";
    molecule.atoms.push({ id: "beyond", element: "C", isotope: 39, formalCharge: 0, x: 80 * px, y: 190 * px });
    molecule.bonds.push({ id: "beyond_bond", fromAtomId: atomOf(molecule, 32).id, toAtomId: "beyond", order: "single" });
  };
  const doubleToLabel: Edit = molecule => { bondBetween(molecule, labels(molecule)[0]!, atomOf(molecule, 30)).order = "double"; };
  const center = '<n id="7" p="40 80" Isotope="40"/><n id="8" p="40 120" Isotope="41"/><b id="64" B="3" E="7" Display="WedgeBegin"/><b id="65" B="3" E="8"/>';
  const besideIt = (source: string) => source.replace('<n id="10"', `${center}<n id="10"`).replace('Element="9" Isotope="30"', 'Isotope="30"');
  const without = (source: string) => source.replace(/ BondOrdering="[^"]*"/, "");
  const shortWedge = inside(false).replace('<n id="24" p="140 100"', '<n id="24" p="140 128"');
  const inOnePlace = amide.replace('<n id="23" p="200 140"', '<n id="23" p="95 115"');
  const threeAtoms = amide.replace('<b id="60"', '<n id="9" p="150 100" Element="53" Isotope="39"/><b id="66" B="10" E="9"/><b id="60"')
    .replace('BondOrdering="60 61"', 'BondOrdering="60 61 66"').replace("</fragment></n>", `${point(40, "150 100", "22")}</fragment></n>`).replace('E="22" Order="2"', 'E="22"');
  const twoAndTwo = amide.replace('<b id="60"', '<n id="9" p="150 100" Element="53" Isotope="39"/><n id="11" p="150 160" Element="35" Isotope="40"/><b id="66" B="10" E="9"/><b id="67" B="10" E="11"/><b id="60"')
    .replace('BondOrdering="60 61"', 'BondOrdering="60 61 66 67"').replace("</fragment></n>", `${point(40, "150 100", "21")}${point(42, "150 160", "23")}</fragment></n>`);
  const cases: [string, string, Edit, string[]][] = [
    ["a hand is left out", inside(false), drag(36, 5, 20), ["GRP"]],
    ["an E/Z is left out", alkene, drag(36, 5, 20), ["GRP"]],
    ["a center stands beside hidden atoms that got the common motion", besideIt(inside(false)), turn(25), ["GRP"]],
    ["a hidden wedge gets too short to read", shortWedge, together(turn(9), placeAt(36, 145, 131)), ["GRP"]],
    ["a double bond is drawn to the label", amide, together(doubleToLabel, turn(12)), ["CONH"]],
    ["nothing tells which bond meets which end", without(amide), turn(25), ["CONH"]],
    ["three hidden atoms connect", threeAtoms, turn(25), ["CONH"]],
    ["two hidden atoms connect with two bonds each", twoAndTwo, turn(25), ["CONH"]],
    ["both connecting atoms stand in one place", inOnePlace, turn(25), ["CONH"]],
    ["a neighbor stands on the label", amide, molecule => { Object.assign(atomOf(molecule, 33), { x: labels(molecule)[0]!.x + 0.4, y: labels(molecule)[0]!.y }); }, ["CONH"]],
    ["a double bond stands beside a group whose ends are not told", without(amide).replace(/ Display="WedgeBegin"/g, ""), together(turn(25), doubleBeside), ["CONH"]],
    ["one of two groups bonded to each other states a hand", pair.replace('<b id="30" B="21" E="22" Order="2"/>', '<b id="30" B="21" E="22" Display="WedgeBegin"/>'), drag(33, 9, 9), ["CO"]],
    ["the drawing got depth", amide, setDepth((_atom, index) => index), ["CONH"]],
    ["the drawing lost its depth", withDepth(amide), setDepth(() => undefined), ["CONH"]],
    ["a drawing with depth was resized in x and y alone", withDepth(amide), scale(1.4, 1.4), ["CONH"]],
    ["a neighbor in a drawing with depth was dragged", withDepth(amide), drag(33, 9, 9), ["CONH"]],
    ["the depth of the opened file stood at other places", withDepth(amide).replace('xyz="104 145 ', 'xyz="108 145 '), () => {}, ["CONH"]],
    ["a hidden atom with depth is not in the direction of the drawn bond", withDepth(amide), turn(25), ["CONH"]],
    ["only hidden atoms have depth, beside a drawn center", amide.replace('p="95 115"', 'p="95 115" xyz="95 115 6"'), turn(25), ["CONH"]],
    ["only hidden atoms have depth, and a center is drawn farther away", inside(true).replace(/(<n id="[34]" p="[^"]*") xyz="[^"]*"/g, "$1").replace('<b id="60"',
      '<n id="7" p="30 100" Isotope="40"/><n id="8" p="15 74" Isotope="41"/><n id="9" p="15 126" Isotope="42"/><b id="64" B="3" E="7"/><b id="65" B="7" E="8" Display="WedgeBegin"/><b id="66" B="7" E="9"/><b id="60"'), turn(25), ["GRP"]],
    ["a turned document of an older version has a hidden hand", inside(false), older(turn(45)), ["GRP"]],
    ["a document of an older version has depth", withDepth(amide), older(() => {}), ["CONH"]]
  ];
  it.each(cases)("is given once, for the right label, where %s", (_name, source, edit, expected) => {
    const document = open(source, edit), before = structuredClone(document), saved = write(document, format);
    expect(warned(saved)).toEqual(expected);
    expect(document).toEqual(before);
  });

  it("is plain English", () => {
    const { warnings } = write(open(alkene, drag(36, 5, 20)), format), [warning] = warnings.filter(({ code }) => code.includes("hidden_group"));
    expect(warning!.message).toBe('Label "GRP": the R/S or E/Z inside this label or beside it was left out of the file, or may read differently in another program. ' +
      "Check it there. The drawing in ChemDraft is unchanged.");
  });

  it("writes the hidden atoms as before the change, only shifted with the label, where they can't be placed", () => {
    for (const [name, source, edit] of cases.filter(([, , , [label]]) => label === "CONH").slice(1, 6)) {
      const group = writtenGroups(rootOf(write(open(source, edit), format)))[0]!;
      group.places.forEach((place, index) => expect(size(minus(place, writtenGroups(treeOf(source))[0]!.places[index]!)), name).toBeLessThan(0.001));
    }
  });
});

describe.each(formats)("hidden atoms with depth, %s", format => {
  const depths = (group: WrittenGroup) => group.atoms.map(atom => Number(atom.attrs.xyz!.split(" ")[2]));
  it.each(motions)("get the common motion, their depth too: %s", (_name, edit, degrees, by, mirrored) => {
    const deeper = together(edit, molecule => molecule.atoms.forEach(atom => { if (atom.z !== undefined) atom.z *= by; }));
    const saved = write(open(inside(true), deeper), format), group = writtenGroups(rootOf(saved))[0]!, opened = writtenGroups(treeOf(inside(true)))[0]!;
    expectCarried(group, opened, degrees, by, mirrored);
    depths(group).forEach((depth, index) => expect(depth).toBeCloseTo(by * depths(opened)[index]!, 3));
    group.atoms.forEach(atom => expect(atom.attrs.xyz!.startsWith(`${atom.attrs.p} `)).toBe(true));
    expect(warned(saved)).toEqual([]);
  });

  it("read as drawn beside a center where they stand in the direction of the drawn bond", () => {
    const { ends: [first, second] } = writtenGroups(treeOf(amide))[0]!, label = '<n id="10" p="150 130"';
    expect([first, second]).not.toContain(undefined);
    // The hidden C at the label and the N on its drawn bond, all in one leaning plane.
    const aligned = amide.replace('<n id="21" p="95 115"', '<n id="21" p="150 130"').replace('<n id="23" p="200 140"', '<n id="23" p="151.5 126.25"');
    const leaning = aligned.replace(/<n id="(\d+)" p="([\d.]+) ([\d.]+)"/g, (_whole, id, x, y) => `<n id="${id}" p="${x} ${y}" xyz="${x} ${y} ${(Number(x) - Number(y)) / 4}"`);
    expect(leaning).toContain(`${label} xyz="150 130 5"`);
    for (const edit of [() => {}, move, turn(25), flip]) expect(warned(write(open(leaning, edit), format))).toEqual([]);
  });
});

/** The displays of the hidden bonds that have one. */
const displays = (group: WrittenGroup) => group.bonds.flatMap(bond => bond.attrs.Display ?? []);
const saveOf = (source: string, edit: Edit, format: typeof formats[number]) => {
  const saved = write(open(source, edit), format);
  return { warnings: warned(saved), groups: writtenGroups(rootOf(saved)) };
};
const expectOnDrawnBonds = (group: WrittenGroup) => group.ends.forEach(end => expect(offItsBond(end)).toBeLessThan(0.001));

describe.each(formats)("a double bond in a ring of up to 7 atoms has no hand, %s", format => {
  it("so a closed C6H4 stays a plain ring, with no warning, after every edit", () => {
    const [opened] = writtenGroups(treeOf(phenylene));
    for (const [edit, mirrored] of [[drag(41, 5, 25), false], [turn(33), false], [together(flip, drag(40, -9, 14)), true]] as const) {
      const { warnings, groups: [group] } = saveOf(phenylene, edit, format);
      expect(fitted(opened!.places, group!.places, mirrored).off).toBeLessThan(0.001);
      expectOnDrawnBonds(group!);
      expect(displays(group!)).toEqual([]);
      expect(group!.bonds.map(bond => bond.attrs.Order === "2")).toEqual(opened!.bonds.map(bond => bond.attrs.Order === "2"));
      expect(warnings).toEqual([]);
    }
    // With depth it can only be shifted.
    for (const edit of [drag(41, 5, 25), turn(33), older(() => {})]) expect(saveOf(withDepth(phenylene), edit, format).warnings).toEqual([]);
  });

  it("so a phenyl beside a label is no hand at stake", () => {
    const beside = withPhenyl(alkene, "3", [60, 100]);
    for (const edit of [turn(25), flip]) {
      const { warnings, groups: [group] } = saveOf(beside, edit, format);
      expect(fitted(writtenGroups(treeOf(beside))[0]!.places, group!.places, edit === flip).off).toBeLessThan(0.001);
      expect(displays(group!)).toEqual([]);
      expect(warnings).toEqual([]);
    }
    // Neither where the file doesn't tell which bond meets which end, nor with depth.
    expect(saveOf(withPhenyl(phenylene, "3", [90, 130]).replace(/ BondOrdering="[^"]*"/, ""), turn(25), format).warnings).toEqual([]);
    expect(saveOf(withDepth(withPhenyl(phenylene, "3", [90, 130])), drag(41, 5, 25), format).warnings).toEqual([]);
  });

  it.each([5, 6, 7, 8, 9])("also where a ring of %i atoms closes only through the label", size => {
    const isSmall = size <= 7;
    const hidden = saveOf(ringThroughLabel(size, "hidden"), drag(40, 6, 4), format);
    expectOnDrawnBonds(hidden.groups[0]!);
    expect(displays(hidden.groups[0]!)).toEqual(isSmall ? [] : ["Wavy"]);
    expect(hidden.warnings).toEqual(isSmall ? [] : ["AB"]);
    // The drawn one next to the label, where the file doesn't tell which bond meets which end.
    const drawn = ringThroughLabel(size, "drawn").replace(/ BondOrdering="[^"]*"/, "");
    expect(saveOf(drawn, turn(25), format).warnings).toEqual(isSmall ? [] : ["AB"]);
  });
});

describe.each(formats)("two groups bonded to each other that did not move alike, %s", format => {
  const parted: Edit = molecule => {
    const [conh, alkeneLabel] = labels(molecule);
    const bond = bondBetween(molecule, conh!, alkeneLabel!);
    molecule.bonds = [...molecule.bonds.filter(other => other !== bond), { ...bond, id: "redrawn" }];
    closed(molecule)[0]!.mirrored = true;
  };

  it("are placed anew, and the hidden E/Z between them goes with a warning", () => {
    const { warnings, groups } = saveOf(enamide, parted, format);
    writtenGroups(treeOf(enamide)).forEach((opened, index) => expect(fitted(opened.places, groups[index]!.places, index === 0).off).toBeLessThan(0.001));
    groups.forEach(expectOnDrawnBonds);
    expect(groups.map(displays)).toEqual([[], ["Wavy"]]);
    expect(warnings).toEqual(["C2H2"]);
  });

  it("are only shifted, each with a warning, where the drawing has depth", () => {
    const { warnings, groups } = saveOf(withDepth(enamide), parted, format);
    groups.forEach((group, index) => expect(group.places).toEqual(writtenGroups(treeOf(enamide))[index]!.places));
    expect(warnings).toEqual(["CONH", "C2H2"]);
  });

  it("keep it where both were flipped, turned and resized together", () => {
    const { warnings, groups } = saveOf(enamide, together(flip, turn(30), scale(1.3, 1.3)), format);
    groups.forEach((group, index) => expectCarried(group, writtenGroups(treeOf(enamide))[index]!, 210, 1.3, true));
    expect(groups.map(displays)).toEqual([[], []]);
    expect(warnings).toEqual([]);
  });
});

/** Atoms 32 and 33 are three bonds away from the label, and the hidden C stands on the other side of the drawn double bond than the label. */
const twoMethyls = acrylamide("", "124 85");
const change = (isotope: number, properties: Partial<MoleculeAtom>): Edit => molecule => { Object.assign(atomOf(molecule, isotope), properties); };
const changeBond = (properties: Partial<MoleculeObject["bonds"][number]>): Edit => molecule => {
  Object.assign(bondBetween(molecule, atomOf(molecule, 31), atomOf(molecule, 32)), properties);
};
const farEdits: [string, Edit][] = [
  ["another element", change(32, { element: "Cl" })], ["a charge", change(32, { formalCharge: -1 })], ["another isotope", change(32, { isotope: 45 })],
  ["a radical", change(32, { markRadicals: 1 })], ["another hydrogen count", change(32, { hydrogenCount: 2 })], ["another bond order", changeBond({ order: "triple" })],
  ["another bond style", changeBond({ display: { bondStyle: "bold" } })],
  ["two atoms that changed places", together(placeAt(32, 72, 115), placeAt(33, 98, 160))]
];
describe.each(formats)("a change far from the label is a change, %s", format => {
  const [opened] = writtenGroups(treeOf(twoMethyls));

  it.each(farEdits)("the hidden atoms are placed on the drawn bonds after %s", (_name, edit) => {
    const { warnings, groups: [group] } = saveOf(twoMethyls, edit, format);
    expectAnew(group!, opened!);
    expectQuarter(group!);
    expect(warnings).toEqual([]);
  });

  it("and they keep their places where there was none", () => {
    for (const edit of [() => {}, move]) expect(saveOf(twoMethyls, edit, format).groups[0]!.places).toEqual(opened!.places);
  });
});

describe.each(formats)("every atom of the molecule is compared by itself, %s", format => {
  const degrees = -14.036;
  const [cos, sin] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
  const aboutLabel = each((x, y) => [140 + cos * (x - 140) - sin * (y - 130), 130 + sin * (x - 140) + cos * (y - 130)]);

  it("so a turn about the label whose moves would cancel in a sum takes the hidden double bond along, which stays E", () => {
    const [opened] = writtenGroups(treeOf(labelFirst));
    const { warnings, groups: [group] } = saveOf(labelFirst, aboutLabel, format);
    expectCarried(group!, opened!, degrees, 1, false);
    const [left, right] = group!.ends;
    const along = minus(right!.at, left!.at);
    const sideOf = ({ at, outside }: WrittenGroup["ends"][number]) => Math.sign(along[0] * (outside[1] - at[1]) - along[1] * (outside[0] - at[0]));
    expect(sideOf(left!) * sideOf(right!)).toBe(-1);
    expect(warnings).toEqual([]);
  });

  it("so two drags that would cancel in a sum put the hidden carbon on the label's side of the drawn double bond", () => {
    const edit = together(drag(31, 2, -40), drag(43, -1, 20));
    const document = open(longAcrylamide, edit), molecule = moleculeOf(document);
    const [label, near, far] = [labels(molecule)[0]!, atomOf(molecule, 30), atomOf(molecule, 31)];
    const side = (x: number, y: number) => Math.sign((far.x - near.x) * (y - near.y) - (far.y - near.y) * (x - near.x));
    const { warnings, groups: [group] } = saveOf(longAcrylamide, edit, format);
    const [x, y] = group!.ends[0]!.at;
    // The atom at the label itself is on the label's side.
    expect(side(label.x + x * px, label.y + y * px)).toBe(side(label.x, label.y));
    expectAnew(group!, writtenGroups(treeOf(longAcrylamide))[0]!);
    expectQuarter(group!);
    expect(warnings).toEqual([]);
  });

  it("so a move of any one atom counts from 0.002 px on", () => {
    const [opened] = writtenGroups(treeOf(longAcrylamide));
    for (const isotope of [30, 31, 32, 33, 34, 42, 43]) {
      expect(saveOf(longAcrylamide, drag(isotope, 0.001, 0), format).groups[0]!.places).toEqual(opened!.places);
      expectQuarter(saveOf(longAcrylamide, drag(isotope, 0.002, 0), format).groups[0]!);
    }
  });

  it("and another order of the atoms counts as a change", () => {
    expectQuarter(saveOf(longAcrylamide, molecule => { molecule.atoms.reverse(); }, format).groups[0]!);
  });
});

it("the record holds the place of every atom from its own group, and the same digests for each group of a molecule", () => {
  const molecule = moleculeOf(open(enamide));
  const records = closed(molecule).map(({ outside }) => outside as { places: number[]; look: string; molecule: string });
  records.forEach(({ places }, index) => {
    const label = labels(molecule)[index]!;
    expect(places).toHaveLength(2 * molecule.atoms.length);
    molecule.atoms.forEach((atom, at) => {
      expect(places[2 * at]).toBeCloseTo(atom.x - label.x, 3);
      expect(places[2 * at + 1]).toBeCloseTo(atom.y - label.y, 3);
    });
    expect(JSON.stringify(places)).not.toMatch(/\.\d{4}/);
  });
  expect(records[1]!.look).toBe(records[0]!.look);
  expect(records[1]!.molecule).toBe(records[0]!.molecule);
});

describe.each(formats)("an element's spelling, %s", format => {
  it.each(["C", "06", " 6 "])("Element=\"%s\" is carbon at a hidden double bond", spelling => {
    const source = alkene.replace('Isotope="31"', `Element="${spelling}" Isotope="31"`).replace('Isotope="33"', `Element="${spelling}" Isotope="33"`);
    const { warnings, groups: [group] } = saveOf(source, drag(36, 5, 20), format);
    expect(displays(group!)).toEqual(["Wavy"]);
    expect(warnings).toEqual(["GRP"]);
  });
});

/** The group of `inside`, its deeper center (33) with a letter and a shown one, beside an atom that has a chlorine. */
const lettered = (letter: string, isDrawn: boolean) => {
  const tags = ["stereo", "cip"].map(name => `<objecttag Name="${name}" TagType="String"><t p="134 124"><s ${font}>${letter}</s></t></objecttag>`).join("");
  const mark = (display: string) => isDrawn && display.startsWith("WedgedHash") ? ` Display="${display}"` : "";
  return inside(false, mark).replace('<n id="23" p="140 130" Isotope="33"/>',
    `<n id="23" p="140 130" Isotope="33" Geometry="Tetrahedral" AS="${letter}" BondOrdering="31 32 33 0">${tags}</n>`)
    .replace('Element="9" Isotope="30"/>', 'Isotope="30"/><n id="7" p="34 115" Element="17" Isotope="40"/><n id="8" p="60 70" Isotope="41"/><b id="64" B="3" E="7"/><b id="65" B="3" E="8"/>');
};
const lettersOf = (source: string, edit: Edit, format: typeof formats[number]) => {
  const { warnings, groups: [group] } = saveOf(source, edit, format);
  const center = group!.atoms.find(atom => atom.attrs.Isotope === "33")!;
  return { letter: center.attrs.AS, geometry: center.attrs.Geometry, tags: all(center, "objecttag").length, displays: displays(group!), warnings };
};
describe.each(formats)("the letter of a hidden center, %s", format => {
  const toCarbon: Edit = molecule => { atomOf(molecule, 40).element = "C"; };
  const grown: Edit = molecule => {
    molecule.atoms.push({ id: "grown", element: "C", isotope: 42, formalCharge: 0, x: 80, y: 60 });
    molecule.bonds.push({ id: "grown_bond", fromAtomId: atomOf(molecule, 41).id, toAtomId: "grown", order: "single" });
  };
  const farBond: Edit = molecule => { bondBetween(molecule, atomOf(molecule, 30), atomOf(molecule, 41)).order = "double"; };
  const edited: [string, Edit][] = [["another element", toCarbon], ["a charge", change(41, { formalCharge: 1 })], ["another isotope", change(41, { isotope: 14 })],
    ["another bond order", farBond], ["a new atom", grown], ["a flip and another element", together(flip, toCarbon)]];

  it.each([...edited, ["a turn", turn(40)], ["a flip", flip], ["a drag", drag(36, 5, 25)]] as [string, Edit][])("goes without a word beside a wedge, which stays, after %s", (_name, edit) => {
    expect(lettersOf(lettered("S", true), edit, format)).toEqual({ letter: undefined, geometry: "Tetrahedral", tags: 0, displays: ["WedgedHashBegin"], warnings: [] });
  });

  it.each(edited)("goes with a warning where it stands alone, after %s", (_name, edit) => {
    expect(lettersOf(lettered("S", false), edit, format)).toEqual({ letter: undefined, geometry: undefined, tags: 0, displays: [], warnings: ["GRP"] });
  });

  it("stays where it stands alone and only places changed, as that of the mirror image after an odd number of flips", () => {
    const stays = (letter: string, tags: number) => ({ letter, geometry: "Tetrahedral", tags, displays: [], warnings: [] });
    for (const edit of [turn(40), drag(41, 9, -9), drag(36, 5, 25), together(flip, flip)]) expect(lettersOf(lettered("S", false), edit, format)).toEqual(stays("S", 2));
    for (const [was, now] of [["R", "S"], ["S", "R"], ["r", "r"], ["s", "s"]] as const) expect(lettersOf(lettered(was, false), flip, format)).toEqual(stays(now, 0));
  });

  it("stays beside a wedge too in an untouched or moved drawing, also one whose depth is unclear", () => {
    for (const source of [lettered("S", true), withDepth(lettered("S", true)).replace('xyz="34 115 ', 'xyz="38 115 ')]) {
      for (const edit of [() => {}, move]) expect(lettersOf(source, edit, format)).toMatchObject({ letter: "S", tags: 2, displays: ["WedgedHashBegin"] });
    }
  });
});

describe.each(formats)("the E/Z that a hidden double bond states in words, %s", format => {
  const stated = alkene.replace('E="23" Order="2"/>', `E="23" Order="2" BS="Z"><objecttag Name="stereo" TagType="String"><t p="140 120"><s ${font}>Z</s></t></objecttag></b>`);
  const words = (edit: Edit) => saveOf(stated, edit, format).groups[0]!.bonds.filter(bond => bond.attrs.Order === "2").map(bond => [bond.attrs.Display, bond.attrs.BS, all(bond, "objecttag").length]);

  it("goes where the bond is made wavy or the molecule was edited, and else stays", () => {
    expect(words(drag(36, 5, 20))).toEqual([["Wavy", undefined, 0]]);
    expect(words(change(36, { element: "Br" }))).toEqual([["Wavy", undefined, 0]]);
    expect(words(change(36, { formalCharge: 1 }))).toEqual([[undefined, undefined, 0]]);
    for (const edit of [() => {}, move, turn(40), flip]) expect(words(edit)).toEqual([[undefined, "Z", 1]]);
  });
});

/** A stereo or cip tag with its text shown or as a value. */
const handTag = (name: string, letter: string, isShown: boolean) => isShown
  ? `<objecttag Name="${name}" TagType="String"><t p="134 124"><s ${font}>${letter}</s></t></objecttag>` : `<objecttag Name="${name}" TagType="String" Value="${letter}"/>`;
const tagForms = [["stereo", true], ["cip", true], ["stereo", false], ["cip", false]] as const;
describe.each(formats)("a hand that only a tag states, %s", format => {
  const toBromine = change(36, { element: "Br" });
  const center = (id: number, tag: string, mark?: (display: string) => string) =>
    inside(false, mark ?? (() => "")).replace(new RegExp(`(<n id="${id}"[^>]*)/>`), `$1>${tag}</n>`);
  const tagsIn = (group: WrittenGroup) => all(group.node, "objecttag").length;

  it.each(tagForms)("at a hidden center goes with a warning where a letter would: %s, shown: %s", (name, isShown) => {
    for (const letter of ["R", "(S)"]) {
      const source = center(23, handTag(name, letter, isShown));
      // A tag can't be mirrored, so a flip takes it out too.
      for (const edit of [toBromine, change(30, { formalCharge: 1 }), flip]) {
        const { warnings, groups: [group] } = saveOf(source, edit, format);
        expect(tagsIn(group!)).toBe(0);
        expect(warnings).toEqual(["GRP"]);
      }
      for (const edit of [() => {}, move, turn(40), drag(36, 5, 25)]) {
        const { warnings, groups: [group] } = saveOf(source, edit, format);
        expect(tagsIn(group!)).toBe(1);
        expect(warnings).toEqual([]);
      }
      for (const edit of [() => {}, turn(40)]) expect(saveOf(source, older(edit), format).warnings).toEqual(["GRP"]);
    }
  });

  it("at a connecting atom follows a turn, and goes with a warning after a drag", () => {
    const source = center(21, handTag("stereo", "(R)", true)), [opened] = writtenGroups(treeOf(source));
    const turned = saveOf(source, turn(40), format), dragged = saveOf(source, drag(36, 5, 25), format);
    expectCarried(turned.groups[0]!, opened!, 40, 1, false);
    expect([tagsIn(turned.groups[0]!), turned.warnings]).toEqual([1, []]);
    expect([tagsIn(dragged.groups[0]!), dragged.warnings]).toEqual([0, ["GRP"]]);
  });

  it("goes without a word beside a wedge, and one that names no hand always does", () => {
    const beside = saveOf(center(23, handTag("stereo", "(S)", true), display => display.startsWith("WedgedHash") ? ` Display="${display}"` : ""), toBromine, format);
    expect([tagsIn(beside.groups[0]!), displays(beside.groups[0]!), beside.warnings]).toEqual([0, ["WedgedHashBegin"], []]);
    const none = center(23, handTag("stereo", "?", true));
    for (const edit of [toBromine, older(() => {})]) expect(saveOf(none, edit, format).warnings).toEqual([]);
  });

  const wavy = (words: string, tag = "") => alkene.replace('E="23" Order="2"/>', `E="23" Order="2" Display="Wavy"${words}>${tag}</b>`);
  const wordsOnly = [wavy(' BS="Z"'), ...tagForms.map(([name, isShown]) => wavy("", handTag(name, "(E)", isShown)))];
  it("or only words state at a hidden double bond goes with a warning too", () => {
    for (const source of wordsOnly) {
      const { warnings, groups: [group] } = saveOf(source, change(36, { formalCharge: 1 }), format);
      expect([tagsIn(group!), group!.bonds.filter(({ attrs }) => attrs.BS).length, warnings]).toEqual([0, 0, ["GRP"]]);
      expect(saveOf(source, older(() => {}), format).warnings).toEqual(["GRP"]);
      for (const edit of [() => {}, move, turn(40), flip]) expect(saveOf(source, edit, format).warnings).toEqual([]);
    }
    // Without words, or where the places state it too, nothing is lost.
    for (const source of [wavy(""), wavy(' BS="N"'), alkene.replace('E="23" Order="2"/>', 'E="23" Order="2" BS="Z"/>')]) {
      expect(saveOf(source, change(36, { formalCharge: 1 }), format).warnings).toEqual([]);
    }
  });
});

describe.each(formats)("a wavy double bond drawn to the label, %s", format => {
  const toLabel = (display: string) => amide.replace('<b id="60" B="3" E="10"/>', `<b id="60" B="3" E="10" Order="2"${display}/>`);
  it("has no hand and is no reason for the warning", () => {
    const untold = (source: string) => source.replace(/ BondOrdering="[^"]*"/, "").replace(/ Display="WedgeBegin"/g, "");
    // Placed on the drawn bonds, and only shifted where nothing tells which bond meets which end.
    for (const version of [(source: string) => source, untold]) for (const edit of [turn(12), drag(34, 9, 9)]) {
      expect(saveOf(version(toLabel(' Display="Wavy"')), edit, format).warnings).toEqual([]);
      expect(saveOf(version(toLabel("")), edit, format).warnings).toEqual(["CONH"]);
    }
  });
});

describe.each(formats)("a document of an older version, %s", format => {
  it("is always placed anew, also untouched, and a hand stated inside gives a warning", () => {
    const opened = writtenGroups(treeOf(inside(false)))[0]!;
    for (const edit of [() => {}, move, turn(45), flip, drag(36, 9, 9)]) {
      const { warnings, groups: [group] } = saveOf(inside(false), older(edit), format);
      expectAnew(group!, opened, edit === flip);
      expect(warnings).toEqual(["GRP"]);
    }
  });

  it("follows a drag of the far end of a drawn double bond, which no connection point shows", () => {
    // The chlorine and the label are on one side, and on two sides after the drag. The hidden C stands where it was on the chlorine's side both times.
    const source = acrylamide(' Element="17"', "124 145");
    for (const edit of [() => {}, placeAt(31, 100, 90)]) {
      const { warnings, groups: [group] } = saveOf(source, older(edit), format);
      expectAnew(group!, writtenGroups(treeOf(source))[0]!);
      expectQuarter(group!);
      expect(warnings).toEqual([]);
    }
  });

  it("keeps the drawn hands of an untouched drawing whose connection points do not stand at the outside atoms", () => {
    const source = amide.replace('p="115 104" NodeType', 'p="70 90" NodeType').replace('p="175 156" NodeType', 'p="230 190" NodeType');
    const { warnings, groups: [group] } = saveOf(source, older(() => {}), format);
    expectAnew(group!, writtenGroups(treeOf(source))[0]!);
    expectQuarter(group!);
    expect(warnings).toEqual([]);
  });

  it("is only shifted where it has depth, with a warning if a hand can be there", () => {
    for (const edit of [() => {}, move, turn(45)]) {
      const { warnings, groups: [group] } = saveOf(withDepth(amide), older(edit), format);
      expect(group!.places).toEqual(writtenGroups(treeOf(amide))[0]!.places);
      expect(warnings).toEqual(["CONH"]);
    }
  });
});

/** The same drawing with its connection point 28 written before 26, the bond of each going with it or not. */
const swapPoints = (source: string, withBonds: boolean) => source.replace(/(<n id="26"[^>]*>)(<b id="27"[^>]*>)(<n id="28"[^>]*>)(<b id="29"[^>]*>)/,
  (_whole, first, bond, second, other) => withBonds ? second + other + first + bond : second + bond + first + other);
const swapLists = (source: string) => source.replace('ConnectionOrder="26 28"', 'ConnectionOrder="28 26"').replace('BondOrdering="60 61"', 'BondOrdering="61 60"');

describe.each(formats)("ConnectionOrder says which connection point each bond meets, %s", format => {
  const edits: [string, Edit, boolean][] = [["nothing", () => {}, false], ["a move", move, false], ["a turn", turn(40), false], ["a flip", flip, true]];
  it.each([["an amide", amide], ["hidden centers", inside(false)]])("in any order of the elements or of both lists: %s", (_name, source) => {
    for (const other of [swapPoints(source, true), swapPoints(source, false), swapLists(source)]) {
      expect(other).not.toBe(source);
      const dragged: [string, Edit, boolean] = ["a drag", drag(source === amide ? 33 : 36, 5, 25), false];
      for (const [name, edit, isMirrored] of [...edits, dragged]) {
        const normal = saveOf(source, edit, format), { warnings, groups: [group] } = saveOf(other, edit, format);
        const [usual] = normal.groups, endsByAtom = ({ ends }: WrittenGroup) => ends.map(({ atom, outside }) => [atom.attrs.Isotope, outside]).sort();
        expect(warnings, name).toEqual(normal.warnings);
        expect(endsByAtom(group!), name).toEqual(endsByAtom(usual!));
        // With both lists swapped, the other connecting atom may go to the label when they are placed anew.
        const isChanged = name !== "nothing" && name !== "a move";
        if (other !== swapLists(source) || !isChanged) expect(group!.places, name).toEqual(usual!.places);
        if (!isChanged) continue;
        const opened = writtenGroups(treeOf(other))[0]!;
        expect(fitted(opened.places, group!.places, isMirrored).off, name).toBeLessThan(0.001);
        expect(fitted(opened.places, group!.places, !isMirrored).off, name).toBeGreaterThan(0.05);
        group!.ends.forEach(({ outside }, index) => expect(size(minus(minus(placeOf(group!.points[index]!), placeOf(group!.node)), outside)), name).toBeLessThan(0.0002));
        // Placed anew; a hand at a connecting atom of the hidden centers carries them through a turn and a flip instead.
        if (name === "a drag" || source === amide) expectOnDrawnBonds(group!);
      }
    }
  });

  it("also where it is a rotation of the element order", () => {
    for (const [edit, mirrored] of [[turn(25), false], [flip, true], [drag(36, 9, 9), false]] as const) {
      const { warnings, groups: [group] } = saveOf(rotatedEnds, edit, format);
      expectAnew(group!, writtenGroups(treeOf(rotatedEnds))[0]!, mirrored);
      expectQuarter(group!);
      expect(group!.ends.map(({ atom }) => atom.attrs.Isotope)).toEqual(["31", "33", "31"]);
      // Written in list order, the points are those of the first, the second and the third drawn bond.
      const points = all(group!.node, "n").filter(isPoint);
      group!.ends.forEach(({ outside }, index) => expect(size(minus(minus(placeOf(points[index]!), placeOf(group!.node)), outside))).toBeLessThan(0.0002));
      const listed = all(group!.node, "fragment")[0]!.attrs.ConnectionOrder!.trim().split(/\s+/);
      expect(points.map(point => point.attrs.id)).toEqual(listed);
      expect(warnings).toEqual([]);
    }
  });

  const wrong = [["an id missing", "28"], ["an unknown id", "26 99"], ["an id twice", "26 26"], ["an id too many", "26 28 26"]];
  it.each(wrong)("and no ends are told with %s", (_name, list) => {
    for (const [source, label, far] of [[amide, "CONH", 33], [inside(false), "GRP", 36]] as const) {
      const invalid = source.replace('ConnectionOrder="26 28"', `ConnectionOrder="${list}"`), untold = source.replace(/ BondOrdering="[^"]*"/, "");
      for (const edit of [() => {}, move]) {
        const { warnings, groups: [group] } = saveOf(invalid, edit, format);
        expect(group!.places).toEqual(writtenGroups(treeOf(source))[0]!.places);
        expect(warnings).toEqual([]);
      }
      for (const edit of [turn(25), drag(far, 5, 25)]) {
        const { warnings, groups: [group] } = saveOf(invalid, edit, format);
        expect(group!.places).toEqual(saveOf(untold, edit, format).groups[0]!.places);
        writtenGroups(treeOf(source))[0]!.places.forEach((place, index) => expect(size(minus(group!.places[index]!, place))).toBeLessThan(0.001));
        expect(warnings).toEqual([label]);
      }
    }
  });

  it("but one connection point is told whatever the list says", () => {
    const invalid = charged.replace('<fragment id="12">', '<fragment id="12" ConnectionOrder="99">');
    expect(invalid).not.toBe(charged);
    for (const edit of [() => {}, move, turn(25), drag(31, 5, 25)]) {
      const { warnings, groups: [group] } = saveOf(invalid, edit, format);
      expect(group!.places).toEqual(saveOf(charged, edit, format).groups[0]!.places);
      expect(warnings).toEqual([]);
    }
  });
});

/** Which side of the line from `from` to `to` a place is on. */
const sideOf = (from: Vec, to: Vec, at: Vec) => Math.sign((to[0] - from[0]) * (at[1] - from[1]) - (to[1] - from[1]) * (at[0] - from[0]));
const atomAt = ({ atoms, places }: WrittenGroup, isotope: string) => places[atoms.findIndex(atom => atom.attrs.Isotope === isotope)]!;
/** 1 where the two neighbors are on one side of the double bond of the written places, -1 where they are not. */
const ezAtEnd = (group: WrittenGroup) => {
  const [a, q] = [atomAt(group, "31"), atomAt(group, "33")];
  return sideOf(a, q, group.ends[0]!.outside) * sideOf(a, q, atomAt(group, "34"));
};
const ezDeeper = (group: WrittenGroup) => {
  const [b, q] = [atomAt(group, "32"), atomAt(group, "33")];
  return sideOf(b, q, atomAt(group, "31")) * sideOf(b, q, atomAt(group, "34"));
};
const mirrorImage = (source: string) => source.replace(/\bp="([\d.]+) /g, (_whole, x) => `p="${300 - Number(x)} `);
const doubles = [["C=Si", 6, 14], ["C=Ge", 6, 32], ["C=P", 6, 15], ["N=S", 7, 16]] as const;

describe.each(formats)("a hidden double bond of any elements, %s", format => {
  const stereoOf = (source: string, edit: Edit) => {
    const { warnings, groups: [group] } = saveOf(source, edit, format);
    return { warnings, group: group!, display: group!.bonds.find(bond => bond.attrs.Order === "2")!.attrs.Display };
  };
  const kept: Edit[] = [() => {}, move, turn(40), turn(160), flip, together(turn(40), flip)];

  it.each(doubles)("keeps its E/Z at a connecting atom, or is left out with the warning: %s", (_name, a, q) => {
    expect(mirrorImage(doubleAtEnd(a, q))).not.toBe(doubleAtEnd(a, q));
    for (const source of [doubleAtEnd(a, q), mirrorImage(doubleAtEnd(a, q))]) {
      const opened = ezAtEnd(writtenGroups(treeOf(source))[0]!);
      expect(Math.abs(opened)).toBe(1);
      for (const edit of kept) {
        const { warnings, group, display } = stereoOf(source, edit);
        expect([ezAtEnd(group), display, warnings]).toEqual([opened, undefined, []]);
      }
      const dragged = stereoOf(source, drag(36, 5, 25));
      expect([dragged.display, dragged.warnings]).toEqual(["Wavy", ["GRP"]]);
      // Only shifted where the file doesn't tell which bond meets which end.
      expect(stereoOf(source.replace(/ BondOrdering="[^"]*"/, ""), turn(40)).warnings).toEqual(["GRP"]);
    }
  });

  it.each(doubles)("keeps its E/Z deeper inside: %s", (_name, b, q) => {
    expect(mirrorImage(doubleDeeper(b, q))).not.toBe(doubleDeeper(b, q));
    for (const source of [doubleDeeper(b, q), mirrorImage(doubleDeeper(b, q))]) {
      const opened = ezDeeper(writtenGroups(treeOf(source))[0]!);
      expect(Math.abs(opened)).toBe(1);
      for (const edit of [...kept, drag(36, 5, 25)]) {
        const { warnings, group, display } = stereoOf(source, edit);
        expect([ezDeeper(group), display, warnings]).toEqual([opened, undefined, []]);
      }
    }
    // With depth it can only be shifted.
    expect(saveOf(withDepth(doubleDeeper(b, q)), drag(36, 5, 25), format).warnings).toEqual(["GRP"]);
  });

  // Each with the Isotope of a drawn atom to drag.
  const silent: [string, string, number][] = [
    ["three other bonds on P", doubleAtEnd(6, 15, '<n id="22" p="160 150" Element="9" Isotope="32"/><b id="33" B="23" E="22"/>'), 36],
    ["three other bonds on S", doubleAtEnd(7, 16, '<n id="22" p="160 150" Element="8" Isotope="32"/><b id="33" B="23" E="22" Order="2"/>'), 36],
    ["a ring with Si at an end", phenylene.replace('<n id="21"', '<n id="21" Element="14"'), 41],
    ["a ring with P at an end", phenylene.replace('<n id="21"', '<n id="21" Element="15"'), 41],
    ["a ring with Si deeper", phenylene.replace('<n id="22"', '<n id="22" Element="14"'), 41]
  ];
  it.each(silent)("has none with %s", (_name, source, far) => {
    const opened = writtenGroups(treeOf(source))[0]!;
    for (const edit of [turn(33), flip, drag(far, 5, 25)]) {
      const { warnings, groups: [group] } = saveOf(source, edit, format);
      expect(displays(group!)).toEqual(displays(opened));
      expect(warnings).toEqual([]);
    }
    expect(saveOf(source.replace(/ BondOrdering="[^"]*"/, ""), turn(33), format).warnings).toEqual([]);
  });
});

describe.each(formats)("a hidden double bond to a group inside, %s", format => {
  it.each([["three more bonds", 3], ["no other bond", 0]] as const)("may have E/Z, with %s", (_name, others) => {
    const turned = saveOf(doubleToGroup(others), turn(40), format), dragged = saveOf(doubleToGroup(others), drag(36, 5, 25), format);
    expect([displays(turned.groups[0]!), turned.warnings]).toEqual([[], []]);
    expect([displays(dragged.groups[0]!), dragged.warnings]).toEqual([["Wavy"], ["GRP"]]);
  });
});

describe.each(formats)("a double bond at an atom that is no C or N, %s", format => {
  const outcomes = (source: string) => [turn(40), flip, drag(36, 5, 25)].map(edit => {
    const { warnings, groups: [group] } = saveOf(source, edit, format);
    return [displays(group!), warnings];
  });
  const none = [[], []];

  it.each([["N=S=O", toSulfur(7, [8, 2])], ["N=S(=O)=O", toSulfur(7, [8, 2], [8, 2])], ["C=S=O", toSulfur(6, [8, 2])]])("has no E/Z beside double bonds alone: %s", (_name, source) => {
    expect(outcomes(source)).toEqual([none, none, none]);
  });

  it("has E/Z beside one single bond: C=S(=O)C", () => {
    expect(outcomes(toSulfur(6, [8, 2], [6, 1]))).toEqual([none, none, [["Wavy"], ["GRP"]]]);
  });
});

describe.each(formats)("a hidden C=S whose S is a connecting atom, %s", format => {
  const doublePoint = (id: number, at: string) => point(id, at, "21").replace('E="21"/>', 'E="21" Order="2"/>');
  /** X=[S(=CH-F)]=Y */
  const source = page(`<n id="3" p="100 160" Element="9" Isotope="30"/><n id="4" p="100 100" Element="17" Isotope="36"/>
    <n id="10" p="140 130" NodeType="Fragment" BondOrdering="60 61"><t p="136 133.6"><s ${font}>GRP</s></t><fragment id="12" ConnectionOrder="26 28">
     <n id="21" p="140 130" Element="16" Isotope="33"/><n id="23" p="165 130" Isotope="31"/><n id="24" p="180 150" Element="9" Isotope="34"/>
     <b id="30" B="23" E="21" Order="2"/><b id="31" B="23" E="24"/>${doublePoint(26, "100 160")}${doublePoint(28, "100 100")}</fragment></n>
    <b id="60" B="10" E="3" Order="2"/><b id="61" B="10" E="4" Order="2"/>`);
  const single: Edit = molecule => { for (const atom of [30, 36]) bondBetween(molecule, labels(molecule)[0]!, atomOf(molecule, atom)).order = "single"; };

  const saveAndOpen = (document: ChemDraftDocument, edit: Edit) => {
    const saved = write(document, format);
    const opened = structuredClone(("bytes" in saved ? importCdx(saved.bytes) : openChemDraftPayload(saved.contents)).document!);
    edit(moleculeOf(opened));
    return opened;
  };
  const outcome = (document: ChemDraftDocument) => {
    const saved = write(document, format);
    return [displays(writtenGroups(rootOf(saved))[0]!), warned(saved)];
  };
  const dragged = drag(36, 5, 25), lost = [["Wavy"], ["GRP"]];

  it("has E/Z once the page bonds are single", () => {
    expect(outcome(open(source, together(single, dragged)))).toEqual(lost);
    expect(outcome(saveAndOpen(open(source), together(single, dragged)))).toEqual(lost);
    // Saved between the two edits: that save writes the wavy line and warns, so the next one has nothing left to lose.
    expect(outcome(open(source, single))).toEqual(lost);
    expect(outcome(saveAndOpen(open(source, single), dragged))).toEqual([["Wavy"], []]);
  });
});

describe.each(formats)("connection points are written in the order of ConnectionOrder, %s", format => {
  const rotatedInOrder = rotatedEnds.replace(/(<n id="26"[^>]*><b id="27"[^>]*>)(.*?)(?=<\/fragment>)/, "$2$1");
  // Each with the same drawing whose elements are in order already, and a drawn atom to drag.
  const cases: [string, string, string, number][] = [
    ...([[amide, 33], [inside(false), 36]] as const).flatMap(([source, far]): [string, string, string, number][] => [
      ["points swapped with their bonds", swapPoints(source, true), source, far], ["points swapped alone", swapPoints(source, false), source, far],
      ["lists swapped", swapLists(source), swapPoints(swapLists(source), false), far]
    ]),
    ["a rotated list", rotatedEnds, rotatedInOrder, 36]
  ];
  const depthsOf = (root: ReturnType<typeof rootOf>) => all(root, "n").map(node => node.attrs.xyz ?? "").sort();
  const endsIn = (root: ReturnType<typeof rootOf>) => writtenGroups(root)[0]!.ends.map(({ atom, outside }) => [atom.attrs.Isotope, outside]);

  it.each(cases)("with %s", (_name, source, ordered, far) => {
    expect(source).not.toBe(ordered);
    for (const version of [(text: string) => text, withDepth]) for (const edit of [() => {}, move, turn(40), flip, drag(far, 5, 25)]) {
      const saved = write(open(version(source), edit), format), root = rootOf(saved), fragment = all(writtenGroups(root)[0]!.node, "fragment")[0]!;
      expect(fragment.kids.filter(isPoint).map(point => point.attrs.id)).toEqual(fragment.attrs.ConnectionOrder!.trim().split(/\s+/));
      const byElements = rootOf(saved);
      all(byElements, "fragment").forEach(other => delete other.attrs.ConnectionOrder);
      expect(endsIn(byElements)).toEqual(endsIn(root));
      const ids = ["n", "b"].flatMap(kind => all(root, kind)).map(element => element.attrs.id);
      expect(new Set(ids).size, "every id once").toBe(ids.length);
      expect(depthsOf(root), "each node keeps its own depth").toEqual(depthsOf(rootOf(write(open(version(ordered), edit), format))));
    }
  });

  it("also in a group inside", () => {
    const source = doubleToGroup(1).replace('<fragment id="70">', '<fragment id="70" ConnectionOrder="76 74">');
    for (const edit of [() => {}, drag(36, 5, 25)]) {
      const nested = all(rootOf(write(open(source, edit), format)), "fragment").find(fragment => fragment.kids.some(kid => kid.attrs.Isotope === "33"))!;
      expect(nested.kids.filter(isPoint).map(point => point.attrs.id)).toEqual(nested.attrs.ConnectionOrder!.trim().split(/\s+/));
    }
  });
});
