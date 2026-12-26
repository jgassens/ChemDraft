// A label typed with the text tool that is one heavy atom ("OH", "NH2", "O-", "NH3+") goes into CDXML and CDX
// with that atom's own numbers and its drawn sign, and ChemDraft reopens it as the same typed label.
// Every other label, and every label an opened file left a record of, is written exactly as before.
import { describe, expect, it } from "vitest";
import type { ChemDraftDocument, MoleculeAtom, MoleculeObject } from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { nativeSingleBondGraphMetadata, nativeUncountedGroupLabels } from "@chemdraft/document-workflow-core";
import { planMoleculeAtomLabels } from "@chemdraft/layout-engine";
import {
  applyNativeAtomElementTarget, applySingleBondToolAtNativeAtom, createPhase4Document, insertNativeSingleBondMolecule, SPIN3D_MODEL_KEY
} from "./documentWorkflow";

const VISIBLE = { embedNativePayload: false };
const moleculeOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const target = (document: ChemDraftDocument) =>
  ({ kind: "atom" as const, objectId: moleculeOf(document).id, atomId: moleculeOf(document).atoms[1]!.id, distanceToPointer: 0 });
const type = (document: ChemDraftDocument, label: string) => applyNativeAtomElementTarget(document, target(document), label, { literal: true });

/** `label` typed over the second atom of ethane, or over the middle atom of propane. */
function typed(label: string, chain = false): ChemDraftDocument {
  const ethane = insertNativeSingleBondMolecule(createPhase4Document("Typed label"), { x: 300, y: 300 });
  return type(chain ? applySingleBondToolAtNativeAtom(ethane, target(ethane)) : ethane, label);
}
const withMolecule = (document: ChemDraftDocument, change: (molecule: MoleculeObject) => MoleculeObject): ChemDraftDocument => ({ ...document,
  pages: document.pages.map((page) => ({ ...page, objects: page.objects.map((object) => object.type === "molecule" ? change(object) : object) })) });
const withAtom = (document: ChemDraftDocument, change: Partial<MoleculeAtom>) => withMolecule(document, (molecule) =>
  ({ ...molecule, atoms: molecule.atoms.map((atom, index) => index === 1 ? { ...atom, ...change } : atom) }));

const cdxmlOf = (document: ChemDraftDocument) => exportDocumentToCdxml(document, VISIBLE).contents;
/** The labelled node without its id and position. */
const node = (contents: string) => /<n [^>]*[^/]><t>.*?<\/n>/.exec(contents)?.[0].replace(/ (?:id|p)="[^"]*"/g, "");
const nodesAndBonds = (contents: string) => (contents.match(/<n [^>]*\/>|<n .*?<\/n>|<b [^>]*>/g) ?? [])
  .map((item) => item.replace("></n>", "/>").replace(/([^/])>$/, "$1/>").replace("</n/>", "</n>"));
const open = { CDXML: (document: ChemDraftDocument) => openChemDraftPayload(cdxmlOf(document)).document!,
  CDX: (document: ChemDraftDocument) => importCdx(exportDocumentToCdx(document, VISIBLE).bytes).document! };

const chemistry = (document: ChemDraftDocument) => {
  const molecule = moleculeOf(document), { formula, totalCharge } = nativeSingleBondGraphMetadata(molecule.atoms, molecule.bonds);
  return { formula, totalCharge, labels: planMoleculeAtomLabels(molecule).map((plan) => plan.label),
    atoms: molecule.atoms.map(({ element, formalCharge, labelLiteral }) => [element, formalCharge, labelLiteral === true]) };
};

const CASES = [
  ["OH", 'Element="8" NumHydrogens="1"', "OH"], ["HO", 'Element="8" NumHydrogens="1"', "HO"],
  ["NH2", 'Element="7" NumHydrogens="2"', "NH2"], ["H2N", 'Element="7" NumHydrogens="2"', "H2N"],
  ["SH", 'Element="16" NumHydrogens="1"', "SH"], ["NH", 'Element="7" NumHydrogens="1"', "NH"],
  ["CH3", 'NumHydrogens="3"', "CH3"],
  ["O-", 'Element="8" Charge="-1"', "O", "-"], ["S-", 'Element="16" Charge="-1"', "S", "-"],
  ["N+", 'Element="7" Charge="1"', "N", "+"], ["NH3+", 'Element="7" Charge="1" NumHydrogens="3"', "NH3", "+"],
  ["Zn2+", 'Element="30" Charge="2"', "Zn", "2+"]
] as const;

describe.each([["on an end atom", false], ["in a chain", true]] as const)("a typed one-atom label %s", (_place, chain) => {
  it.each(CASES)("%s is written with its numbers and reopens as typed", (label, numbers, nickname, sign?: string) => {
    const document = typed(label, chain);
    const cdxml = exportDocumentToCdxml(document, VISIBLE), cdx = exportDocumentToCdx(document, VISIBLE);
    expect(node(cdxml.contents)).toBe(`<n ${numbers} NodeType="GenericNickname" GenericNickname="${nickname}">` +
      `<t><s>${nickname}</s>${sign ? `<s face="64">${sign}</s>` : ""}</t></n>`);
    expect([...cdxml.warnings, ...cdx.warnings]).toEqual([]);
    for (const reopen of [open.CDXML, open.CDX]) {
      const once = reopen(document), twice = reopen(once);
      expect(chemistry(once)).toEqual(chemistry(document));
      expect(chemistry(twice)).toEqual(chemistry(document));
      expect(cdxmlOf(twice)).toBe(cdxmlOf(once));
    }
    expect(nodesAndBonds(cdxmlOf(open.CDXML(document)))).toEqual(nodesAndBonds(cdxml.contents));
    expect(exportDocumentToCdx(open.CDX(open.CDX(document)), VISIBLE).bytes).toEqual(exportDocumentToCdx(open.CDX(document), VISIBLE).bytes);
  });
});

describe("labels written as before", () => {
  it.each([
    ["O", 'Element="8"', "O"], ["N", 'Element="7"', "N"], ["Br", 'Element="35"', "Br"], ["C", "", "C"],
    ["OMe", 'Element="OMe"', "OMe"], ["CONH2", 'Element="CONH2"', "CONH2"], ["ArH", 'Element="ArH"', "ArH"], ["Foo", 'Element="Foo"', "Foo"]
  ])("a typed %s", (label, numbers, text) => {
    expect(node(cdxmlOf(typed(label)))).toBe(`<n ${numbers}${numbers && " "}NodeType="GenericNickname" GenericNickname="${text}"><t><s>${text}</s></t></n>`);
  });

  const old = '<n Element="OH" NodeType="GenericNickname" GenericNickname="OH"><t><s>OH</s></t></n>';
  it("an atom with a mark's charge, a mark's radical, an isotope or a stated count", () => {
    expect(node(cdxmlOf(withAtom(typed("OH"), { markCharge: -1, formalCharge: -1 })))).toBe(old.replace(" NodeType", ' Charge="-1" NodeType'));
    expect(node(cdxmlOf(withAtom(typed("OH"), { markRadicals: 1 })))).toBe(old.replace(" NodeType", ' Radical="Doublet" NodeType'));
    expect(node(cdxmlOf(withAtom(typed("O-"), { isotope: 18 })))).toBe(
      '<n Element="8" Isotope="18" Charge="-1" NodeType="GenericNickname" GenericNickname="O"><t><s>O</s></t></n>');
    expect(node(cdxmlOf(withAtom(typed("OH"), { hydrogenCount: 1 })))).toBe(old.replace(" NodeType", ' NumHydrogens="1" NodeType'));
  });

  it("an atom with a record of an opened file, but not one that Spin 3D remembers", () => {
    const document = typed("OH"), id = moleculeOf(document).atoms[1]!.id;
    const remembering = (unknown: Record<string, unknown>) =>
      withMolecule(document, (molecule) => ({ ...molecule, compatibility: { warnings: [], unknown } }));
    expect(node(cdxmlOf(remembering({ cdxmlAtomIdsByAtomId: { [id]: "77" } })))).toBe(old);
    expect(node(cdxmlOf(withAtom(document, { cdxmlSourceId: "77" })))).toBe(old);
    expect(node(cdxmlOf(remembering({ [SPIN3D_MODEL_KEY]: { atomIds: [id] } })))).toBe(node(cdxmlOf(document)));
  });

  it.each([
    'Element="OH" NodeType="GenericNickname" GenericNickname="OH"><t><s>OH</s></t>',
    'Element="8" Charge="-1" NodeType="GenericNickname" GenericNickname="O"><t><s>O</s></t>',
    'Charge="1" NodeType="Nickname"><t><s face="96">NH3+</s></t>',
    'NodeType="Nickname"><t><s face="96">OH</s></t>'
  ])("an opened %s", (source) => {
    const file = `<CDXML><page id="1"><fragment id="2"><n id="3" p="10 20"/><n id="4" p="30 20" ${source}</n><b id="5" B="3" E="4"/></fragment></page></CDXML>`;
    expect(node(cdxmlOf(openChemDraftPayload(file).document!))).toBe(`<n ${source}</n>`);
  });
});

describe("a label typed on a plain atom of an opened file", () => {
  const plain = () => openChemDraftPayload('<CDXML><page id="1"><fragment id="2"><n id="3" p="10 20"/><n id="4" p="30 20"/><b id="5" B="3" E="4"/></fragment></page></CDXML>').document!;
  it("has its numbers, and its sign beside hydrogens only", () => {
    expect(node(cdxmlOf(type(plain(), "OH")))).toBe(node(cdxmlOf(typed("OH"))));
    expect(node(cdxmlOf(type(plain(), "NH3+")))).toBe(node(cdxmlOf(typed("NH3+"))));
    expect(node(cdxmlOf(type(plain(), "O-")))).toBe('<n Element="8" Charge="-1" NodeType="GenericNickname" GenericNickname="O"><t><s>O</s></t></n>');
  });
});

describe("a reopened typed label that is edited", () => {
  const reopened = (label: string) => open.CDXML(typed(label));
  it("is written as a new label is once it is retyped", () => {
    for (const [from, to] of [["OH", "NH2"], ["O-", "S-"], ["OH", "O-"], ["NH3+", "OH"]] as const) {
      expect(node(cdxmlOf(type(reopened(from), to)))).toBe(node(cdxmlOf(typed(to))));
    }
    expect(cdxmlOf(type(reopened("OH"), "Ac"))).toContain('Element="Ac"></n>');
  });

  it("keeps its id, its place, its stacking order and its color", () => {
    const colored = (document: ChemDraftDocument) => withMolecule(document, (molecule) =>
      ({ ...molecule, style: { ...molecule.style, atomLabelColors: { [molecule.atoms[1]!.id]: "#ff0000" } } }));
    const file = cdxmlOf(colored(typed("OH"))).replace('NodeType="GenericNickname"', 'Z="7" NodeType="GenericNickname"');
    const written = cdxmlOf(type(openChemDraftPayload(file).document!, "Ac"));
    const attribute = (contents: string, name: string) => new RegExp(`<n [^>]*Element="(?:8|Ac)"[^>]*>`).exec(contents)![0]
      .match(new RegExp(` ${name}="([^"]*)"`))?.[1];
    for (const name of ["id", "p", "Z", "color"]) {
      expect(attribute(file, name)).toBeDefined();
      expect(attribute(written, name)).toBe(attribute(file, name));
    }
  });

  it("changes only its count or sign when the label stays", () => {
    expect(node(cdxmlOf(withAtom(reopened("O-"), { formalCharge: 0 })))).toBe('<n Element="8" NodeType="GenericNickname" GenericNickname="O"><t><s>O</s></t></n>');
  });

  it("keeps the count its label says when only its bonds change", () => {
    const document = reopened("OH");
    const bonded = applySingleBondToolAtNativeAtom(document, target(document));
    expect(moleculeOf(bonded).atoms[1]!.hydrogenCount).toBeUndefined();
    expect(node(cdxmlOf(bonded))).toBe('<n Element="8" NodeType="GenericNickname" GenericNickname="OH" NumHydrogens="1"><t><s>OH</s></t></n>');
  });
});

// Every typed one-atom label, reopened and retyped, must come out as the same label typed on a new atom.
const FROM = ["OH", "HO", "NH2", "SH", "NH", "CH3", "O-", "S-", "N+", "NH3+"];
// The last row differs from a FROM label in its charge alone.
const TO = [...FROM, "NH3", "NH2+", "NH2-", "OH-", "SH-", "O+", "S+",
  "O", "N", "C", "H", "D", "F", "Cl", "Br", "Ar", "Ac", "Pr", "Ts", "Ph", "OMe", "CO2H", "NO2", "NHBoc", "Boc",
  "R", "R1", "X", "Foo", "CONH2", "SO2NH"];

/** What another program reads of the second atom's node: its numbers, its kind and its text runs. */
const written = (contents: string) => {
  const xml = nodesAndBonds(contents)[1]!, attribute = (name: string) => new RegExp(` ${name}="([^"]*)"`).exec(xml)?.[1];
  return { Element: attribute("Element"), NumHydrogens: attribute("NumHydrogens"), Charge: attribute("Charge"),
    NodeType: attribute("NodeType"), runs: xml.match(/<s[ >].*?<\/s>/g) ?? [] };
};

const outcome = (document: ChemDraftDocument) => ({ ...chemistry(document), unread: nativeUncountedGroupLabels(moleculeOf(document)) });

// A relabel keeps the atom's charge unless the new text states one ("O-" retyped as "Ph" stays charged, with or
// without any save), so the new atom the label is typed on has FROM's charge: 0, -1 or +1.
const chargeOf = (label: string) => label.endsWith("+") ? 1 : label.endsWith("-") ? -1 : 0;
function onNewAtom(label: string, charge: number, chain: boolean): ChemDraftDocument {
  const ethane = insertNativeSingleBondMolecule(createPhase4Document("Typed label"), { x: 300, y: 300 });
  return type(withAtom(chain ? applySingleBondToolAtNativeAtom(ethane, target(ethane)) : ethane, { formalCharge: charge }), label);
}

describe.each([["on an end atom", false], ["in a chain", true]] as const)("every typed label retyped %s", (_place, chain) => {
  it.each(["CDXML", "CDX"] as const)("comes out of %s as the same label typed on a new atom", (format) => {
    const fresh = new Map<string, { read: ReturnType<typeof outcome>; node: ReturnType<typeof written> }>();
    const different: unknown[] = [];
    for (const from of FROM) {
      const reopened = open[format](typed(from, chain));
      for (const to of TO) {
        const key = `${to} ${chargeOf(from)}`;
        let wanted = fresh.get(key);
        if (!wanted) {
          const document = onNewAtom(to, chargeOf(from), chain);
          fresh.set(key, wanted = { read: outcome(open[format](document)), node: written(cdxmlOf(document)) });
        }
        const retyped = type(reopened, to);
        const got = { read: outcome(open[format](retyped)), node: written(cdxmlOf(retyped)) };
        if (JSON.stringify(got) !== JSON.stringify(wanted)) different.push({ from, to, got, wanted });
        // ChemDraft wrote the old node itself, so nothing of it is reported as left out.
        if (warned(retyped).length) different.push({ from, to, warnings: warned(retyped) });
      }
    }
    expect(different).toEqual([]);
  }, 20_000);
});

const code = "cdxml.atom_snapshot_attribute_not_written";
const warned = (document: ChemDraftDocument) => exportDocumentToCdxml(document, VISIBLE).warnings.filter((warning) => warning.code === code);

describe("the formatting notice when a reopened typed label is retyped", () => {
  const notKept = expect.objectContaining({ message: expect.stringContaining("formatting was not kept") });
  /** A file another program saved: the typed atom's numbers, its text in `runs`. */
  const formatted = (runs: string) => openChemDraftPayload('<CDXML><page id="1"><fragment id="2"><n id="3" p="10 20"/>' +
    '<n id="4" p="30 20" Element="7" Charge="1" NumHydrogens="3" NodeType="GenericNickname" GenericNickname="NH3">' +
    `<t>${runs}</t></n><b id="5" B="3" E="4"/></fragment></page></CDXML>`).document!;

  it.each([
    '<s font="3" size="14" face="1">NH3</s><s font="3" size="14" face="65">+</s>', '<s font="3">NH3</s><s face="64">+</s>',
    '<s size="14">NH3+</s>', '<s face="1">NH3</s><s face="65">+</s>', '<s face="2">NH3+</s>',
    '<s color="4">NH3</s><s color="5" face="64">+</s>'
  ])("says once that %s was not kept, retyped or with another charge", (runs) => {
    for (const document of [type(formatted(runs), "OH"), withAtom(formatted(runs), { formalCharge: 0 })]) {
      expect(warned(document)).toEqual([notKept]);
    }
    expect(warned(formatted(runs))).toEqual([]);
  });

  it.each([
    '<s>NH3</s><s face="64">+</s>', '<s face="96">NH3+</s>', '<s color="4">NH3</s><s color="4" face="64">+</s>'
  ])("says nothing for %s", (runs) => {
    expect(warned(type(formatted(runs), "OH"))).toEqual([]);
  });


  it.each([["O-", "S-"], ["O-", "NH2"], ["NH3+", "OH"], ["N+", "Foo"]])("is not raised for %s retyped as %s, whose text is written anew", (from, to) => {
    for (const reopen of [open.CDXML, open.CDX]) {
      const document = type(reopen(typed(from)), to);
      expect(warned(document)).toEqual([]);
      expect(exportDocumentToCdx(document, VISIBLE).warnings.filter((warning) => warning.code === code)).toEqual([]);
    }
  });

  it("says nothing for the file's own LabelFont and LabelSize, and says so for another font or size", () => {
    const own = (run: string) => openChemDraftPayload('<CDXML BondLength="30" LabelFont="3" LabelSize="10">' +
      '<fonttable><font id="3" name="Arial"/><font id="4" name="Times"/></fonttable><page id="1"><fragment id="2"><n id="3" p="10 20"/>' +
      '<n id="4" p="30 20" Element="8" NumHydrogens="1" NodeType="GenericNickname" GenericNickname="OH">' +
      `<t><s ${run} face="96">OH</s></t></n><b id="5" B="3" E="4"/></fragment></page></CDXML>`).document!;
    expect(warned(type(own('font="3" size="10"'), "NH2"))).toEqual([]);
    expect(warned(type(own('font="4" size="10"'), "NH2"))).toEqual([notKept]);
    expect(warned(type(own('font="3" size="12"'), "NH2"))).toEqual([notKept]);
  });

  it("is raised for the runs of an opened label that keeps the first run's formatting", () => {
    const file = '<CDXML><page id="1"><fragment id="2"><n id="3" p="10 20"/><n id="4" p="30 20" NodeType="Nickname">' +
      '<t><s face="96">NH</s><s face="64">+</s></t></n><b id="5" B="3" E="4"/></fragment></page></CDXML>';
    const document = type(openChemDraftPayload(file).document!, "OH");
    expect(warned(document)).toEqual([expect.objectContaining({ message: expect.stringContaining("run formatting") })]);
  });
});

describe("what else a retyped node held", () => {
  const file = (attributes: string, children: string) => openChemDraftPayload('<CDXML><page id="1"><fragment id="2"><n id="3" p="10 20"/>' +
    `<n id="4" p="30 20" Element="8" NumHydrogens="1" NodeType="GenericNickname" GenericNickname="OH" ${attributes}>` +
    `<t><s>OH</s></t>${children}</n><b id="5" B="3" E="4"/></fragment></page></CDXML>`).document!;

  it("is named in one warning with the new label", () => {
    const document = type(file('AtomNumber="7" ShowAtomNumber="yes" Foo="1"',
      '<objecttag Name="number"><t><s>7</s></t></objecttag><annotation Keyword="k" Content="v"/>'), "NH2");
    for (const warnings of [exportDocumentToCdxml(document, VISIBLE).warnings, exportDocumentToCdx(document, VISIBLE).warnings]) {
      expect(warnings.filter((warning) => warning.code === code).map((warning) => warning.message)).toEqual([
        'Source atom node 4, now "NH2": the atom number, the Foo setting, an object tag, an annotation were left out.'
      ]);
    }
  });

  it("is nothing for place, order, color, stereo and redraw settings", () => {
    expect(warned(type(file('Z="7" color="0" AS="N" NeedsClean="yes"', ""), "NH2"))).toEqual([]);
  });
});

describe("a charged typed label in a re-indented file", () => {
  const indented = (contents: string) => contents.replace(/<t>(.*?)<\/t>/g, (_match, runs: string) =>
    `\n  <t>\n    ${runs.replace(/<s([^>]*)>(.*?)<\/s>/g, "<s$1>\n      $2\n    </s>\n    ")}\n  </t>\n`);
  const between = (contents: string) => contents.replace("</s><s ", "</s>\n    <s ").replace("<t><s>", "<t>\n    <s>").replace("</s></t>", "</s>\n  </t>");

  it.each(["O-", "NH3+"])("reads %s as the same atom, with the trimmed label", (label) => {
    const document = typed(label);
    for (const change of [indented, between]) {
      const contents = change(cdxmlOf(document));
      expect(contents).not.toBe(cdxmlOf(document));
      const opened = openChemDraftPayload(contents).document!;
      expect(chemistry(opened)).toEqual(chemistry(document));
      expect(chemistry(open.CDXML(opened))).toEqual(chemistry(document));
      expect(chemistry(open.CDX(opened))).toEqual(chemistry(document));
    }
  });

  it("reads a padded nickname and text as the trimmed label", () => {
    const contents = cdxmlOf(typed("OH")).replace('GenericNickname="OH"', 'GenericNickname=" OH "').replace("<s>OH</s>", "<s> OH </s>");
    expect(chemistry(openChemDraftPayload(contents).document!)).toEqual(chemistry(typed("OH")));
  });

  it.each([["<s>O</s>", "<s>\n O x\n </s>"], ["<s>O</s>", "<s>\n S\n </s>"]])("does not take %s changed to %j for the typed atom", (from, to) => {
    const contents = cdxmlOf(typed("O-")).replace(from, to);
    expect(contents).not.toBe(cdxmlOf(typed("O-")));
    const atom = moleculeOf(openChemDraftPayload(contents).document!).atoms[1]!;
    expect(atom.element).not.toBe("O");
  });
});
