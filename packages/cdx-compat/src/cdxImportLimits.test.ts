import { describe, expect, it, vi } from "vitest";
import type { GraphicObject, MoleculeObject, ReactionObject, UnknownCompatibilityObject } from "@chemdraft/chem-core";
import * as cdxCompat from "./index";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "./index";
import { readCdx } from "./cdxBinary";
import { readBioshape, shiftBioshapeAttributes } from "./bioshapes";
import { cdxmlLimits } from "./cdxmlLimits";
import { withCdxmlLimitsForTesting } from "./testSupport/lowerCdxmlLimits";

vi.mock("./cdxmlLimits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cdxmlLimits")>();
  return { ...actual, cdxmlLimits: { ...actual.cdxmlLimits } };
});

const rectangle = (id: string, x: number) =>
  `<graphic id="${id}" GraphicType="Rectangle" BoundingBox="${x} 0 ${x + 10} 10"/>`;
const arrow = (id: string, x: number) =>
  `<arrow id="${id}" Tail3D="${x} 20 0" Head3D="${x + 30} 20 0" ArrowheadHead="Full"/>`;
const text = (id: string, x: number, value = id) =>
  `<t id="${id}" p="${x} 40"><s>${value}</s></t>`;
const groupedRectangles = `<group id="g7">${rectangle("r1", 0)}${rectangle("r2", 20)}</group>`;
const pageObjects = (contents: string) => openChemDraftPayload(contents).document?.pages[0].objects ?? [];
const originalId = (objects: ReturnType<typeof pageObjects>, id: string) =>
  objects.find(object => object.id === id)?.compatibility?.originalId;
const stepAttributes = (contents: string) => {
  const match = contents.match(/<step\s+([^>]+)\/>/);
  return match ? Object.fromEntries([...match[1].matchAll(/([\w]+)="([^"]*)"/g)].map(attribute => [attribute[1], attribute[2]])) : undefined;
};

describe("array appends for very large imports", () => {
  it("keeps the append helper internal", () => {
    expect(cdxCompat).not.toHaveProperty("appendAll");
  });
});

describe("reaction group expansion limits", () => {
  it("skips repeated roots before resolution, counts distinct members once, and warns per decorative object", () => {
    const rootLookup = vi.spyOn(Map.prototype, "get");
    try {
      withCdxmlLimitsForTesting({ reactionReferenceExpansions: 4 }, () => {
        const repeats = Array.from({ length: 5_000 }, () => "g7").join(" ");
        const opened = openChemDraftPayload(`<CDXML><page id="1">${groupedRectangles}${text("p1", 100)}${arrow("a1", 60)}
          <scheme id="scheme"><step id="s1" ReactionStepReactants="${repeats}" ReactionStepProducts="p1" ReactionStepArrows="a1"/></scheme>
        </page></CDXML>`);
        const objects = opened.document?.pages[0].objects ?? [];
        const reaction = objects.find((object): object is ReactionObject => object.type === "reaction");
        expect(reaction?.arrowObjectIds).toHaveLength(1);
        const warnings = opened.warnings.filter(item => item.code === "cdxml.reaction_object_role_unsupported");
        expect(warnings.map(item => item.message)).toEqual(["r1", "r2"].map(objectId =>
          `CDXML step s1: ReactionStepReactants object "${objectId}" is graphic; its source reference is preserved in compatibility metadata without assigning a participant role.`));
        expect(opened.warnings.map(item => item.code)).not.toContain("cdxml.reaction_references_limited");
        expect(rootLookup.mock.calls.filter(([key]) => key === "g7")).toHaveLength(1);
      });
    } finally {
      rootLookup.mockRestore();
    }
  });

  it("warns once when a decorative object is listed beside its containing group", () => {
    withCdxmlLimitsForTesting({ reactionReferenceExpansions: 4 }, () => {
      const opened = openChemDraftPayload(`<CDXML><page id="1">${groupedRectangles}${text("p1", 100)}${arrow("a1", 60)}
        <scheme id="scheme"><step id="s1" ReactionStepReactants="g7 r1" ReactionStepProducts="p1" ReactionStepArrows="a1"/></scheme>
      </page></CDXML>`);
      const warnings = opened.warnings.filter(item => item.code === "cdxml.reaction_object_role_unsupported");
      expect(warnings.map(item => item.message)).toEqual(["r1", "r2"].map(objectId =>
        `CDXML step s1: ReactionStepReactants object "${objectId}" is graphic; its source reference is preserved in compatibility metadata without assigning a participant role.`));
      expect(opened.warnings.map(item => item.code)).not.toContain("cdxml.reaction_references_limited");
    });
  });

  it("warns once per object when nested decorative groups are listed together", () => {
    withCdxmlLimitsForTesting({ reactionReferenceExpansions: 5 }, () => {
      const opened = openChemDraftPayload(`<CDXML><page id="1">
        <group id="outer"><group id="inner">${rectangle("r1", 0)}${rectangle("r2", 20)}</group>${rectangle("r3", 40)}</group>
        ${text("p1", 100)}${arrow("a1", 70)}
        <scheme id="scheme"><step id="s1" ReactionStepReactants="outer inner" ReactionStepProducts="p1" ReactionStepArrows="a1"/></scheme>
      </page></CDXML>`);
      const warnings = opened.warnings.filter(item => item.code === "cdxml.reaction_object_role_unsupported");
      expect(warnings.map(item => item.message)).toEqual(["r1", "r2", "r3"].map(objectId =>
        `CDXML step s1: ReactionStepReactants object "${objectId}" is graphic; its source reference is preserved in compatibility metadata without assigning a participant role.`));
      expect(opened.warnings.map(item => item.code)).not.toContain("cdxml.reaction_references_limited");
    });
  });

  it("keeps participant and agent/condition warnings separate and in step order", () => {
    const opened = openChemDraftPayload(`<CDXML><page id="1">
      ${rectangle("r1", 0)}${rectangle("r2", 20)}${text("p1", 100)}${arrow("a1", 60)}
      <scheme id="scheme"><step id="s1" ReactionStepReactants="r1" ReactionStepProducts="p1 missing"
        ReactionStepArrows="a1" ReactionStepObjectsAboveArrow="r2"/></scheme>
    </page></CDXML>`);
    const stepWarnings = opened.warnings.filter(item =>
      item.code === "cdxml.reaction_object_role_unsupported" || item.code === "cdxml.reaction_reference_unresolved");
    expect(stepWarnings.map(item => item.code)).toEqual([
      "cdxml.reaction_object_role_unsupported", "cdxml.reaction_reference_unresolved", "cdxml.reaction_object_role_unsupported"
    ]);
    const roleWarnings = stepWarnings.filter(item => item.code === "cdxml.reaction_object_role_unsupported");
    expect(roleWarnings.map(item => item.message)).toEqual([
      'CDXML step s1: ReactionStepReactants object "r1" is graphic; its source reference is preserved in compatibility metadata without assigning a participant role.',
      'CDXML step s1: ReactionStepObjectsAboveArrow object "r2" is graphic; its placement is preserved in compatibility metadata without assigning an agent or condition role.'
    ]);
  });

  it("summarizes unsupported roles only above the per-step warning threshold", () => {
    for (const count of [cdxmlLimits.reactionUnresolvedWarningThreshold, cdxmlLimits.reactionUnresolvedWarningThreshold + 1]) {
      const objectIds = Array.from({ length: count }, (_, index) => `r${index + 1}`);
      const decorations = objectIds.map((objectId, index) => rectangle(objectId, index * 20)).join("");
      const opened = openChemDraftPayload(`<CDXML><page id="1">${decorations}${text("p1", 500)}${arrow("a1", 450)}
        <scheme id="scheme"><step id="s1" ReactionStepReactants="${objectIds.join(" ")}" ReactionStepProducts="p1" ReactionStepArrows="a1"/></scheme>
      </page></CDXML>`);
      const warnings = opened.warnings.filter(item => item.code === "cdxml.reaction_object_role_unsupported");
      if (count === cdxmlLimits.reactionUnresolvedWarningThreshold) {
        expect(warnings.map(item => item.message)).toEqual(objectIds.map(objectId =>
          `CDXML step s1: ReactionStepReactants object "${objectId}" is graphic; its source reference is preserved in compatibility metadata without assigning a participant role.`));
      } else {
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toContain(`${count} objects have unsupported reaction roles`);
        expect(warnings[0].message).toContain('First warning: CDXML step s1: ReactionStepReactants object "r1"');
      }
    }
  });

  it("expands nested groups once with the correct roles", () => {
    withCdxmlLimitsForTesting({ reactionReferenceExpansions: 5 }, () => {
      const opened = openChemDraftPayload(`<CDXML><page id="1">
        <group id="outer"><group id="inner">${text("r1", 0)}${text("r2", 20)}</group>${text("r3", 40)}</group>
        ${text("p1", 100)}${arrow("a1", 70)}
        <scheme id="scheme"><step id="s1" ReactionStepReactants="outer outer" ReactionStepProducts="p1" ReactionStepArrows="a1"/></scheme>
      </page></CDXML>`);
      const objects = opened.document?.pages[0].objects ?? [];
      const reaction = objects.find((object): object is ReactionObject => object.type === "reaction");
      expect(reaction?.components.map(component => ({ role: component.role, id: originalId(objects, component.objectId) }))).toEqual([
        { role: "reactant", id: "r1" }, { role: "reactant", id: "r2" }, { role: "reactant", id: "r3" },
        { role: "product", id: "p1" }
      ]);
      expect(opened.warnings.map(item => item.code)).not.toContain("cdxml.reaction_references_limited");
    });
  });

  it("keeps one ordered warning per distinct unresolved reference and caps them without a partial step", () => {
    withCdxmlLimitsForTesting({ reactionReferenceExpansions: 5 }, () => {
      const opened = openChemDraftPayload(`<CDXML><page id="1">${text("p1", 100)}${arrow("a1", 60)}
        <scheme id="scheme"><step id="s1" ReactionStepReactants="missing1 missing2 missing3" ReactionStepProducts="p1" ReactionStepArrows="a1"/></scheme>
      </page></CDXML>`);
      const warnings = opened.warnings.filter(item => item.code === "cdxml.reaction_reference_unresolved");
      expect(warnings.map(item => item.message)).toEqual(["missing1", "missing2", "missing3"].map(missing =>
        `CDXML step s1: ReactionStepReactants id "${missing}" does not resolve to an imported object; the reactants link could not be resolved. Source text is preserved in compatibility metadata.`));
      expect(opened.document?.pages[0].objects.some(object => object.type === "reaction")).toBe(true);
    });
    withCdxmlLimitsForTesting({ reactionReferenceExpansions: 2 }, () => {
      const opened = openChemDraftPayload(`<CDXML><page id="1">${text("p1", 100)}${arrow("a1", 60)}
        <scheme id="scheme"><step id="s2" ReactionStepReactants="missing1 missing2 missing3" ReactionStepProducts="p1" ReactionStepArrows="a1"/></scheme>
      </page></CDXML>`);
      expect(opened.document?.pages[0].objects.some(object => object.type === "reaction")).toBe(false);
      expect(opened.warnings.filter(item => item.code === "cdxml.reaction_references_limited")).toHaveLength(1);
      expect(opened.warnings.map(item => item.code)).not.toContain("cdxml.reaction_reference_unresolved");
    });
  });

  it("summarizes unresolved references only above the per-step warning threshold", () => {
    for (const count of [cdxmlLimits.reactionUnresolvedWarningThreshold, cdxmlLimits.reactionUnresolvedWarningThreshold + 1]) {
      const missing = Array.from({ length: count }, (_, index) => `missing${index + 1}`).join(" ");
      const opened = openChemDraftPayload(`<CDXML><page id="1">${text("p1", 100)}${arrow("a1", 60)}
        <scheme id="scheme"><step id="s1" ReactionStepReactants="${missing}" ReactionStepProducts="p1" ReactionStepArrows="a1"/></scheme>
      </page></CDXML>`);
      const warnings = opened.warnings.filter(item => item.code === "cdxml.reaction_reference_unresolved");
      if (count === cdxmlLimits.reactionUnresolvedWarningThreshold) {
        expect(warnings).toHaveLength(count);
        expect(warnings.every(item => !item.message.includes("references did not resolve"))).toBe(true);
      } else {
        expect(warnings).toHaveLength(1);
        expect(warnings[0].message).toContain(`${count} references did not resolve`);
        expect(warnings[0].message).toContain('First warning: CDXML step s1: ReactionStepReactants id "missing1"');
      }
    }
  });

  it("builds the step-referenced id set once and preserves normal singleton-group import", () => {
    const matchAll = String.prototype.matchAll;
    let referencedListScans = 0;
    const scanner = vi.spyOn(String.prototype, "matchAll").mockImplementation(function (this: string, regexp) {
      if (this.toString() === "g1") referencedListScans += 1;
      return matchAll.call(this, regexp);
    });
    try {
      const opened = openChemDraftPayload(`<CDXML><page id="1">
        <group id="g1">${text("r1", 0)}</group><group id="g2">${text("unused", 40)}</group>
        ${text("p1", 100)}${arrow("a1", 60)}
        <scheme id="scheme"><step id="s1" ReactionStepReactants="g1" ReactionStepProducts="p1" ReactionStepArrows="a1"/></scheme>
      </page></CDXML>`);
      const objects = opened.document?.pages[0].objects ?? [];
      expect(objects.filter(object => object.type === "group").map(object => object.compatibility?.originalId)).toEqual(["g1"]);
      const reaction = objects.find((object): object is ReactionObject => object.type === "reaction");
      expect(reaction?.components.map(component => ({ role: component.role, id: originalId(objects, component.objectId) }))).toEqual([
        { role: "reactant", id: "r1" }, { role: "product", id: "p1" }
      ]);
      expect(referencedListScans).toBe(2);
    } finally {
      scanner.mockRestore();
    }
  });

  it("skips a whole over-cap step and writes it back unchanged through CDXML and binary CDX", () => {
    const source = `<CDXML><page id="1">
      <group id="70">${rectangle("71", 0)}${rectangle("72", 20)}</group>
      ${text("80", 100, "product")}${arrow("81", 50)}${arrow("82", 90)}${text("83", 30, "+")}
      <scheme id="90" Z="9"><step id="91" ReactionStepReactants="70 70" ReactionStepProducts="80" ReactionStepArrows="81 82" ReactionStepPlusses="83"/></scheme>
    </page></CDXML>`;
    withCdxmlLimitsForTesting({ reactionReferenceExpansions: 3 }, () => {
      const opened = openChemDraftPayload(source);
      const objects = opened.document?.pages[0].objects ?? [];
      expect(objects.some(object => object.type === "reaction")).toBe(false);
      const preserved = objects.find((object): object is UnknownCompatibilityObject => object.type === "unknown-compatibility-object" && object.sourceObjectType === "step");
      expect(preserved?.raw).toMatchObject({ attributes: stepAttributes(source) });
      expect(opened.warnings.filter(item => item.code === "cdxml.reaction_references_limited")).toHaveLength(1);
      expect(opened.warnings.map(item => item.code)).not.toContain("cdxml.reaction_object_role_unsupported");
      expect(opened.warnings.map(item => item.code)).not.toContain("cdxml.reaction_step_preserved");

      const xml = exportDocumentToCdxml(opened.document!, { embedNativePayload: false }).contents;
      expect(stepAttributes(xml)).toEqual(stepAttributes(source));
      const reopenedXml = openChemDraftPayload(xml);
      expect(reopenedXml.document?.pages[0].objects.some(object => object.type === "reaction")).toBe(false);
      expect(stepAttributes(exportDocumentToCdxml(reopenedXml.document!, { embedNativePayload: false }).contents)).toEqual(stepAttributes(source));

      const binary = exportDocumentToCdx(opened.document!, { embedNativePayload: false });
      const decoded = readCdx(binary.bytes);
      const step = decoded.kids.find(child => child.name === "page")?.kids.find(child => child.name === "scheme")
        ?.kids.find(child => child.name === "step");
      expect(step?.attrs).toMatchObject(stepAttributes(source)!);
      const reopenedBinary = importCdx(binary.bytes);
      expect(reopenedBinary.document?.pages[0].objects.some(object => object.type === "reaction")).toBe(false);
      expect(reopenedBinary.warnings.filter(item => item.code === "cdxml.reaction_references_limited")).toHaveLength(1);
      expect(stepAttributes(exportDocumentToCdxml(reopenedBinary.document!, { embedNativePayload: false }).contents)).toEqual(stepAttributes(source));
    });
  });
});

describe("coordinate list length limits", () => {
  it("round-trips the binary writer's largest curve unchanged through CDXML and CDX", () => {
    const points = Array.from({ length: 8_191 }, (_, index) => `${index % 10} ${index % 7}`).join(" ");
    const opened = openChemDraftPayload(`<CDXML><page id="1"><curve id="1" CurvePoints="${points}"/></page></CDXML>`);
    const original = opened.document?.pages[0].objects[0] as GraphicObject;
    expect(original.type).toBe("graphic");
    expect(original.data.pathNodes).toHaveLength(2_731);

    const xml = exportDocumentToCdxml(opened.document!, { embedNativePayload: false }).contents;
    expect(xml.match(/<curve[^>]*CurvePoints="([^"]*)"/)![1].trim().split(/\s+/)).toHaveLength(16_382);
    const reopenedXml = openChemDraftPayload(xml);
    const xmlCurve = reopenedXml.document?.pages[0].objects[0] as GraphicObject;
    expect(xmlCurve.data.pathNodes).toEqual(original.data.pathNodes);

    const binary = exportDocumentToCdx(opened.document!, { embedNativePayload: false });
    const reopenedBinary = importCdx(binary.bytes);
    const binaryCurve = reopenedBinary.document?.pages[0].objects[0] as GraphicObject;
    expect(binaryCurve.type).toBe("graphic");
    expect(binaryCurve.data.pathNodes).toEqual(original.data.pathNodes);
    for (const result of [reopenedXml, reopenedBinary]) {
      expect(result.warnings.map(item => item.code)).not.toContain("cdxml.curve_points_preserved");
    }
  });

  it("keeps a long curve with the page during origin restore and page fitting", () => {
    withCdxmlLimitsForTesting({ coordinateListChars: 24 }, () => {
      const points = "20 40 23 40 26 40 29 40 32 40 35 40 38 40";
      const offset = Buffer.from(JSON.stringify([10, 20]), "utf8").toString("hex");
      const source = `<CDXML><page id="1" attrib4346="|x|${offset}">
        <curve id="1" CurvePoints="${points}"/>${rectangle("2", 100)}
      </page></CDXML>`;
      const opened = openChemDraftPayload(source);
      const curve = opened.document?.pages[0].objects.find((object): object is UnknownCompatibilityObject =>
        object.type === "unknown-compatibility-object" && object.compatibility?.originalId === "1");
      const restoredPoints = points.split(/\s+/).map(Number).map((value, index) => value - (index % 2 === 0 ? 10 : 20)).join(" ");
      expect(curve?.raw).toMatchObject({ attributes: { CurvePoints: restoredPoints } });

      const xml = exportDocumentToCdxml(opened.document!, { embedNativePayload: false }).contents;
      const fittedPoints = xml.match(/<curve[^>]*CurvePoints="([^"]*)"/)![1].trim().split(/\s+/).map(Number);
      const fittedBox = xml.match(/<graphic[^>]*BoundingBox="([^"]*)"/)![1].trim().split(/\s+/).map(Number);
      expect(fittedPoints[0] - 20).toBeCloseTo(fittedBox[0] - 100, 10);
      expect(fittedPoints[1] - 40).toBeCloseTo(fittedBox[1] - 0, 10);
      const reopened = openChemDraftPayload(xml);
      const restored = reopened.document?.pages[0].objects.find((object): object is UnknownCompatibilityObject =>
        object.type === "unknown-compatibility-object" && object.compatibility?.originalId === "1");
      expect(restored?.raw).toMatchObject({ attributes: { CurvePoints: restoredPoints } });
    });
  });

  it.each(["p", "xyz"] as const)("skips an atom with an over-cap %s position and gives a short warning without the value", (position) => {
    withCdxmlLimitsForTesting({ coordinateListChars: 24 }, () => {
      const longList = "0 ".repeat(20);
      const opened = openChemDraftPayload(`<CDXML><page id="1">
        <fragment id="molecule"><n id="n1" ${position}="${longList}"/><n id="n2" p="14 0"/><b id="b1" B="n1" E="n2"/></fragment>
      </page></CDXML>`);
      const molecule = opened.document?.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule");
      expect(molecule?.atoms).toHaveLength(1);
      expect(molecule?.atoms[0]).toMatchObject({ x: 14 / 0.75, y: 0 });
      expect(molecule?.bonds).toHaveLength(0);
      const warnings = opened.warnings.filter(item => item.code === "cdxml.atom_position_too_long");
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toContain(`40-character ${position} position`);
      expect(warnings[0].message).toContain("atom n1");
      expect(warnings[0].message).toContain(`object ${molecule?.id}`);
      expect(warnings[0].message).toContain("skipped rather than placed at the origin");
      expect(warnings[0].message).not.toContain(longList);
    });
  });

  it("treats over-long bioshape coordinates as malformed without splitting them", () => {
    withCdxmlLimitsForTesting({ coordinateListChars: 24 }, () => {
      const longList = "0 ".repeat(20);
      const shape = readBioshape({ BoundingBox: longList, Center3D: longList, MajorAxisEnd3D: longList, p: "5 6" });
      expect(shape.boundingBox).toBeUndefined();
      expect(shape.center).toBeUndefined();
      expect(shape.majorAxisEnd).toBeUndefined();
      expect(shape.p).toEqual({ x: 5, y: 6 });
      expect(shape.placement).toBe("point");

      const attributes = { BoundingBox: longList, Center3D: longList, p: "5 6" };
      expect(shiftBioshapeAttributes(attributes, { x: 1, y: 2 })).toEqual(["BoundingBox", "Center3D"]);
      expect(attributes).toEqual({ BoundingBox: longList, Center3D: longList, p: "6 8" });
    });
  });

  it("uses the existing malformed-coordinate fallbacks for other over-long CDXML attributes", () => {
    withCdxmlLimitsForTesting({ coordinateListChars: 24 }, () => {
      const longList = "0 ".repeat(20);
      const opened = openChemDraftPayload(`<CDXML><page id="1">
        <t id="caption" p="${longList}" BoundingBox="10 20 30 40"><s>x</s></t>
        <curve id="curve" CurvePoints="${longList}" BoundingBox="0 0 30 30"/>
        <fragment id="molecule"><n id="n1" p="0 0" xyz="${longList}"/><n id="n2" p="14 0"/><b id="b1" B="n1" E="n2"/></fragment>
      </page></CDXML>`);
      expect(opened.document).toBeDefined();
      const codes = opened.warnings.map(item => item.code);
      expect(codes).toContain("cdxml.text_position_invalid");
      expect(codes).toContain("cdxml.curve_points_preserved");
      expect(codes).toContain("cdxml.atom_position_too_long");
      expect(opened.document?.pages[0].objects.every(object =>
        [object.x, object.y, object.width, object.height].every(Number.isFinite))).toBe(true);
    });
  });
});
