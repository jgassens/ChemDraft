import { describe, expect, it } from "vitest";
import pluginApiPackage from "../package.json";
import type { ChemDraftDocument, DocumentPatch, RecognizedStructureResult } from "./index";
import {
  AppliedPatchReceiptSchema,
  PluginAppHandoffLimits,
  PluginAppHandoffSchemas,
  PluginCompanionPipelineSchema,
  PluginImageRequestResultSchema,
  PluginImageRequestSchema,
  PluginExternalToolRunRequestSchema,
  PluginExternalToolPollRequestSchema,
  PluginApiVersion,
  PluginPanelReportSchema,
  PluginPromptTextRequestSchema,
  PluginPromptTextResultSchema,
  PluginRecognitionResultSchema,
  PluginStructureToNameRequestSchema,
  PluginStructureToNameResultSchema,
  ProposedDocumentPatchSchema,
  RecognizedStructureResultSchema,
  createStructureSourceFingerprint,
  dangerousPluginPermissions,
  parsePluginManifest,
  validatePluginManifest
} from "./index";

describe("document patch schemas", () => {
  it("uses the same strict proposal envelope for direct patches", () => {
    expect(
      ProposedDocumentPatchSchema.parse({
        reason: "Insert deterministic structure",
        patch: { op: "addObject", pageId: "page_001", object: { id: "mol_001" } }
      })
    ).toMatchObject({
      reason: "Insert deterministic structure",
      requiresUserApproval: true,
      warnings: []
    });
    expect(() =>
      ProposedDocumentPatchSchema.parse({
        reason: "Insert deterministic structure",
        patch: { op: "addObject", pageId: "page_001", object: { id: "mol_001" } },
        unexpected: true
      })
    ).toThrow();
  });

  it("strictly validates applied-patch receipts", () => {
    expect(AppliedPatchReceiptSchema.parse({ applied: true, objectIds: ["mol_001"] })).toEqual({
      applied: true,
      objectIds: ["mol_001"]
    });
    expect(() => AppliedPatchReceiptSchema.parse({ applied: false, objectIds: [] })).toThrow();
    expect(() =>
      AppliedPatchReceiptSchema.parse({ applied: true, objectIds: [], status: "accepted" })
    ).toThrow();
  });
});

describe("plugin text-prompt schemas", () => {
  it("strictly validates and normalizes prompt requests", () => {
    expect(
      PluginPromptTextRequestSchema.parse({ title: "Chemical name", label: "Name" })
    ).toEqual({ title: "Chemical name", label: "Name", maxLength: 500 });
    expect(() =>
      PluginPromptTextRequestSchema.parse({ title: "", label: "Name" })
    ).toThrow();
    expect(() =>
      PluginPromptTextRequestSchema.parse({ title: "Name", label: "", extra: true })
    ).toThrow();
    expect(() =>
      PluginPromptTextRequestSchema.parse({
        title: "Name",
        label: "Chemical name",
        initialValue: "benzene",
        maxLength: 6
      })
    ).toThrow();
    expect(() =>
      PluginPromptTextRequestSchema.parse({ title: "Name", label: "Chemical name", maxLength: 2_001 })
    ).toThrow();
  });

  it("accepts submitted and cancelled results without trimming submitted text", () => {
    expect(PluginPromptTextResultSchema.parse({ status: "submitted", value: "  benzene  " })).toEqual({
      status: "submitted",
      value: "  benzene  "
    });
    expect(PluginPromptTextResultSchema.parse({ status: "cancelled" })).toEqual({ status: "cancelled" });
    expect(() => PluginPromptTextResultSchema.parse({ status: "submitted", value: "" })).toThrow();
    expect(() => PluginPromptTextResultSchema.parse({ status: "cancelled", value: "ignored" })).toThrow();
  });
});

describe("plugin image-request schemas", () => {
  it("strictly validates requests and defaults to every API image source", () => {
    expect(PluginImageRequestSchema.parse({ title: "Choose an image" })).toEqual({
      title: "Choose an image",
      sources: ["file", "screenRegion"]
    });
    expect(PluginImageRequestSchema.parse({ title: "Capture", sources: ["screenRegion"] })).toEqual({
      title: "Capture",
      sources: ["screenRegion"]
    });
    expect(() => PluginImageRequestSchema.parse({ title: "", sources: ["file"] })).toThrow();
    expect(() => PluginImageRequestSchema.parse({ title: "Image", sources: [] })).toThrow();
    expect(() => PluginImageRequestSchema.parse({ title: "Image", sources: ["file", "file"] })).toThrow();
    expect(() => PluginImageRequestSchema.parse({ title: "Image", extra: true })).toThrow();
  });

  it("uses strict, structured-clone-safe Uint8Array results", () => {
    const result = PluginImageRequestResultSchema.parse({
      status: "provided",
      image: {
        mediaType: "image/png",
        bytes: new Uint8Array([137, 80, 78, 71]),
        width: 320,
        height: 240,
        source: "screenRegion"
      }
    });
    expect(result.status).toBe("provided");
    if (result.status !== "provided") throw new Error("expected a provided image");
    expect(result.image.bytes).toBeInstanceOf(Uint8Array);
    expect(() =>
      PluginImageRequestResultSchema.parse({
        status: "provided",
        image: {
          mediaType: "image/gif",
          bytes: [1, 2, 3],
          width: 1,
          height: 1,
          source: "file"
        }
      })
    ).toThrow();
    expect(() => PluginImageRequestResultSchema.parse({ status: "cancelled", reason: "ignored" })).toThrow();
    expect(() => PluginImageRequestResultSchema.parse({ status: "unavailable", reason: "" })).toThrow();
  });
});

describe("createStructureSourceFingerprint", () => {
  const base = {
    documentId: "doc1",
    pageId: "page1",
    objectId: "mol1",
    structureFormat: "smiles",
    structure: "c1ccccc1"
  };

  it("is deterministic and returns a fixed-width hex digest", () => {
    const a = createStructureSourceFingerprint(base);
    const b = createStructureSourceFingerprint({ ...base });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });

  it("changes when any identity or payload field changes", () => {
    const original = createStructureSourceFingerprint(base);
    expect(createStructureSourceFingerprint({ ...base, structure: "CCO" })).not.toBe(original);
    expect(createStructureSourceFingerprint({ ...base, objectId: "mol2" })).not.toBe(original);
    expect(createStructureSourceFingerprint({ ...base, pageId: "page2" })).not.toBe(original);
    expect(createStructureSourceFingerprint({ ...base, structureFormat: "molfile-v2000" })).not.toBe(original);
  });

  it("ignores surrounding whitespace in the payload but distinguishes field boundaries", () => {
    expect(createStructureSourceFingerprint({ ...base, structure: "  c1ccccc1  " })).toBe(
      createStructureSourceFingerprint(base)
    );
    // Field-boundary safety: shifting a character across the id/format boundary changes the hash.
    const left = createStructureSourceFingerprint({ ...base, objectId: "molX", structureFormat: "smiles" });
    const right = createStructureSourceFingerprint({ ...base, objectId: "mol", structureFormat: "Xsmiles" });
    expect(left).not.toBe(right);
  });
});

describe("validatePluginManifest", () => {
  it("refuses plugin ids ending in a dot while accepting existing valid ids", () => {
    const candidate = {
      id: "org.example.plugin.", name: "Plugin", version: "0", apiVersion: "^0.1.0", entry: "x", permissions: []
    };

    expect(validatePluginManifest(candidate)).toEqual({
      ok: false,
      errors: ['id: Plugin id must not end with "."']
    });
    for (const id of ["Org.ChemDraft.Fixture", "a..b_-"]) {
      expect(validatePluginManifest({ ...candidate, id }).ok).toBe(true);
    }
  });

  it("refuses assistant.run without native.execute and accepts the permission pair", () => {
    const candidate = {
      id: "org.test.tools", name: "Tools", version: "0", apiVersion: "^0.1.8", entry: "x",
      permissions: ["assistant.run"]
    };
    const result = validatePluginManifest(candidate);
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual([
      'permissions: Plugin "org.test.tools" declares "assistant.run" without "native.execute". External tools spawn processes; declare both permissions.'
    ]);
    expect(() => parsePluginManifest(candidate)).toThrow(/assistant\.run.*without.*native\.execute/);
    expect(validatePluginManifest({ ...candidate, permissions: ["assistant.run", "native.execute"] }).ok).toBe(true);
    expect(validatePluginManifest({ ...candidate, permissions: ["native.execute"] }).ok).toBe(true);
  });

  it("accepts a manifest with command, menu, panel, toolbar, and recognizer contributions", () => {
    const result = validatePluginManifest({
      id: "org.chemdraft.demo",
      name: "Demo Plugin",
      version: "0.0.1",
      apiVersion: "^1.0.0",
      entry: "dist/plugin.js",
      permissions: ["document.read", "document.proposePatch", "image.read", "ui.menu", "ui.panel", "ui.toolbar"],
      contributes: {
        commands: [
          {
            id: "plugin.demo.recognize",
            title: "Recognize Image",
            category: "Tools",
            requiredPermissions: ["document.proposePatch", "image.read"]
          }
        ],
        menus: [
          {
            id: "menu.demo.recognize",
            title: "Recognize Image",
            commandId: "plugin.demo.recognize",
            location: "analyze",
            requiredPermissions: ["ui.menu"]
          }
        ],
        panels: [
          {
            id: "panel.demo.review",
            title: "Recognition Review",
            requiredPermissions: ["ui.panel"]
          }
        ],
        toolbarButtons: [
          {
            id: "toolbar.demo.recognize",
            commandId: "plugin.demo.recognize",
            title: "Recognize",
            requiredPermissions: ["ui.toolbar"]
          }
        ],
        recognizers: [
          {
            id: "recognizer.demo.image",
            title: "Image Recognizer",
            commandId: "plugin.demo.recognize",
            input: "selected-image",
            requiredPermissions: ["image.read"]
          }
        ]
      }
    });

    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.manifest?.contributes.commands[0].requiredPermissions).toEqual([
      "document.proposePatch",
      "image.read"
    ]);
  });

  it("rejects undeclared permission names", () => {
    const result = validatePluginManifest({
      id: "org.chemdraft.bad",
      name: "Bad Plugin",
      version: "0.0.1",
      apiVersion: "^1.0.0",
      entry: "dist/plugin.js",
      permissions: ["document.teleport"]
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toContain('Unsupported plugin permission "document.teleport".');
  });

  it("rejects contribution ids outside their documented namespaces", () => {
    const result = validatePluginManifest({
      id: "org.chemdraft.bad-names",
      name: "Bad Names",
      version: "0.0.1",
      apiVersion: "^0.1.0",
      entry: "dist/plugin.js",
      permissions: [],
      contributes: {
        commands: [{ id: "document.save", title: "Impersonate Save" }],
        menus: [{ id: "plugin.demo.menu", title: "Menu", commandId: "plugin.demo.run" }],
        panels: [{ id: "nmr.results", title: "Results" }],
        analyzers: [{ id: "analysis.demo.main", title: "Analysis", commandId: "plugin.demo.run" }]
      }
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Plugin command ids must use the form "plugin.<pluginName>.<name>"'),
        expect.stringContaining('Plugin menu ids must use the form "menu.<pluginName>.<name>"'),
        expect.stringContaining('Plugin panel ids must use the form "panel.<pluginName>.<name>"'),
        expect.stringContaining('Plugin analyzer ids must use the form "analyzer.<pluginName>.<name>"')
      ])
    );
  });

  it("normalizes the legacy analyzer id in already-packaged standalone plugins", () => {
    const manifest = parsePluginManifest({
      id: "org.chemdraft.nmr.predictor",
      name: "NMR Shift Predictor",
      version: "0.1.0",
      apiVersion: "^0.1.0",
      entry: "dist/plugin.js",
      permissions: [],
      contributes: {
        commands: [{ id: "plugin.nmrPredictor.predictSelectedStructure", title: "Predict" }],
        analyzers: [
          {
            id: "plugin.nmrPredictor.forwardPrediction",
            title: "NMR Forward Prediction",
            commandId: "plugin.nmrPredictor.predictSelectedStructure"
          }
        ]
      }
    });

    expect(manifest.contributes.analyzers[0]?.id).toBe("analyzer.nmrPredictor.forwardPrediction");
  });

  it("rejects contribution permissions that are not declared by the manifest", () => {
    const result = validatePluginManifest({
      id: "org.chemdraft.bad",
      name: "Bad Plugin",
      version: "0.0.1",
      apiVersion: "^1.0.0",
      entry: "dist/plugin.js",
      permissions: ["document.read"],
      contributes: {
        commands: [
          {
            id: "plugin.bad.write",
            title: "Write",
            requiredPermissions: ["document.proposePatch"]
          }
        ]
      }
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toEqual([
      expect.stringContaining('undeclared permission "document.proposePatch"')
    ]);
  });

  it("rejects duplicate permissions and duplicate command IDs", () => {
    const result = validatePluginManifest({
      id: "org.chemdraft.duplicate",
      name: "Duplicate Plugin",
      version: "0.0.1",
      apiVersion: "^1.0.0",
      entry: "dist/plugin.js",
      permissions: ["document.read", "document.read"],
      contributes: {
        commands: [
          { id: "plugin.duplicate.run", title: "Run" },
          { id: "plugin.duplicate.run", title: "Run Again" }
        ]
      }
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toEqual([
      expect.stringContaining("Duplicate permission"),
      expect.stringContaining("Duplicate command id")
    ]);
  });

  it("rejects duplicate menu, panel, and analyzer ids", () => {
    const result = validatePluginManifest({
      id: "org.chemdraft.duplicate-surfaces",
      name: "Duplicate Surfaces",
      version: "0.0.1",
      apiVersion: "^0.1.0",
      entry: "dist/plugin.js",
      permissions: [],
      contributes: {
        commands: [{ id: "plugin.duplicate.run", title: "Run" }],
        menus: [
          { id: "menu.duplicate.run", title: "Run", commandId: "plugin.duplicate.run" },
          { id: "menu.duplicate.run", title: "Run again", commandId: "plugin.duplicate.run" }
        ],
        panels: [
          { id: "panel.duplicate.result", title: "Result" },
          { id: "panel.duplicate.result", title: "Another result" }
        ],
        analyzers: [
          { id: "analyzer.duplicate.main", title: "Analyze", commandId: "plugin.duplicate.run" },
          { id: "analyzer.duplicate.main", title: "Analyze again", commandId: "plugin.duplicate.run" }
        ]
      }
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Duplicate menu id"),
        expect.stringContaining("Duplicate panel id"),
        expect.stringContaining("Duplicate analyzer id")
      ])
    );
  });

  it("parses default contribution collections for a minimal manifest", () => {
    const manifest = parsePluginManifest({
      id: "org.chemdraft.minimal",
      name: "Minimal Plugin",
      version: "0.0.1",
      apiVersion: "^1.0.0",
      entry: "dist/plugin.js",
      permissions: []
    });

    expect(manifest.contributes.commands).toEqual([]);
    expect(manifest.contributes.recognizers).toEqual([]);
  });
});

describe("RecognizedStructureResult", () => {
  it("uses strict API 0.1.6 recognition outcome envelopes", () => {
    expect(PluginRecognitionResultSchema.parse({ status: "engineNotInstalled" })).toEqual({
      status: "engineNotInstalled"
    });
    // A user cancel is its own outcome, so a plugin can stay silent instead of explaining an install.
    expect(PluginRecognitionResultSchema.parse({ status: "cancelled" })).toEqual({ status: "cancelled" });
    expect(() => PluginRecognitionResultSchema.parse({ status: "cancelled", reason: "abort" })).toThrow();
    expect(
      PluginRecognitionResultSchema.parse({
        status: "failed",
        code: "timeout",
        message: "Recognition took too long."
      })
    ).toEqual({ status: "failed", code: "timeout", message: "Recognition took too long." });
    expect(() =>
      PluginRecognitionResultSchema.parse({ status: "engineNotInstalled", downloaded: false })
    ).toThrow();
    expect(() =>
      PluginRecognitionResultSchema.parse({ status: "failed", code: "unknown", message: "No" })
    ).toThrow();
  });

  it("represents a reviewable image-to-structure result with a real proposed patch envelope", () => {
    const result: RecognizedStructureResult = RecognizedStructureResultSchema.parse({
      sourceImageRef: "fixture://benzene.png",
      proposedSmiles: "c1ccccc1",
      proposedMolfile: "mock molfile placeholder",
      confidence: 0.91,
      atomConfidence: [{ id: "a1", confidence: 0.9 }],
      bondConfidence: [{ id: "b1", confidence: 0.88 }],
      warnings: [{ code: "mock-output", message: "Mocked recognition output, not real inference." }],
      proposedPatch: {
        reason: "recognized-structure",
        patch: {
          op: "addObject",
          pageId: "page_001",
          object: {
            id: "mol_001",
            type: "molecule",
            x: 80,
            y: 96,
            width: 160,
            height: 120,
            rotation: 0,
            style: {},
            structureFormat: "smiles",
            structure: "c1ccccc1",
            atoms: [],
            bonds: [],
            superatoms: [],
            rGroups: []
          }
        }
      }
    });

    expect(result.confidence).toBeGreaterThan(0.9);
    expect(result.proposedPatch?.requiresUserApproval).toBe(true);
    expect(result.proposedPatch?.patch.op).toBe("addObject");
  });

  it("accepts nullable confidence and strict engine provenance added in API 0.1.6", () => {
    const result = RecognizedStructureResultSchema.parse({
      sourceImageRef: "data:image/png;base64,iVBORw==",
      proposedSmiles: "C",
      proposedMolfile: "mol",
      confidence: null,
      atomConfidence: [{ id: "0", confidence: 0.61 }],
      bondConfidence: [{ id: "0-1", confidence: 0.72 }],
      warnings: [],
      elapsedMs: 21,
      engine: {
        name: "MolScribe",
        molscribeCommit: "abc123",
        modelSha256: "a".repeat(64)
      }
    });

    expect(result.confidence).toBeNull();
    expect(result.atomConfidence?.[0]?.confidence).toBe(0.61);
    expect(result.engine?.name).toBe("MolScribe");
    expect(() =>
      RecognizedStructureResultSchema.parse({
        ...result,
        engine: { ...result.engine, modelSha256: "not-a-sha" }
      })
    ).toThrow();
  });

  it("keeps dangerous permission names explicit for host review surfaces", () => {
    expect(dangerousPluginPermissions).toContain("native.execute");
    expect(dangerousPluginPermissions).toContain("model.download");
    expect(dangerousPluginPermissions).toContain("assistant.run");
  });

  it("validates external-tool request caps", () => {
    expect(
      PluginExternalToolRunRequestSchema.parse({
        tool: "codex", conversationId: "conversation_1", prompt: "draw benzene", systemPrompt: "help", mcpSessionId: "session", timeoutMs: 1_000
      })
    ).toMatchObject({ tool: "codex", timeoutMs: 1_000 });
    expect(() => PluginExternalToolRunRequestSchema.parse({ tool: "claude", conversationId: "short", prompt: "", systemPrompt: "", mcpSessionId: "s" })).toThrow();
    expect(() => PluginExternalToolRunRequestSchema.parse({ tool: "claude", conversationId: "conversation_1", prompt: "x".repeat(32_769), systemPrompt: "", mcpSessionId: "s" })).toThrow();
    expect(() => PluginExternalToolPollRequestSchema.parse({ runId: "run", cursor: 0, maxLines: 5_001 })).toThrow();
    expect(() => PluginExternalToolPollRequestSchema.parse({ runId: "run", cursor: 0, waitMs: 1_001 })).toThrow();
  });

  // The patch interior is deliberately `passthrough()` (chem-core owns its shape, and the SDK boundary
  // forbids a runtime chem-core dependency here), which makes this schema the only checkpoint between
  // untrusted worker output and a trusted `applyPatch`. It must at least refuse keys that are dangerous
  // purely by being copied onto a target. `JSON.parse` and `structuredClone` both produce these as real
  // own keys, so a worker really can send one.
  it("refuses a proposed patch carrying a prototype-polluting key", () => {
    const polluted = (patch: unknown) => () =>
      RecognizedStructureResultSchema.parse({
        sourceImageRef: "fixture://x.png",
        confidence: 0.5,
        proposedPatch: { reason: "recognized-structure", patch }
      });

    // Top level, nested in an object, and nested inside an array element.
    expect(polluted(JSON.parse('{"op":"addObject","__proto__":{"polluted":true}}'))).toThrow(/prototype-polluting/);
    expect(polluted(JSON.parse('{"op":"addObject","object":{"__proto__":{"polluted":true}}}'))).toThrow(/prototype-polluting/);
    expect(polluted(JSON.parse('{"op":"addObject","objects":[{"constructor":{"prototype":{}}}]}'))).toThrow(
      /prototype-polluting/
    );

    // Object.prototype must be intact regardless — the guard rejects, it does not merge.
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // An ordinary patch with the same shape but no dangerous key still parses.
    expect(
      RecognizedStructureResultSchema.parse({
        sourceImageRef: "fixture://x.png",
        confidence: 0.5,
        proposedPatch: {
          reason: "recognized-structure",
          patch: JSON.parse('{"op":"addObject","pageId":"page_001","object":{"id":"mol_001"}}')
        }
      }).proposedPatch?.patch.op
    ).toBe("addObject");
  });
});

describe("StructureToName API 0.1.7", () => {
  const named = {
    status: "named" as const,
    name: "ethanol",
    kind: "preferredIupacName" as const,
    kindLabel: "Preferred IUPAC name",
    verification: {
      method: "opsin-exact-isomeric-smiles" as const,
      opsin: { id: "opsin" as const, version: "2.9.0" as const, radicals: true as const },
      canonicalizer: { id: "rdkit-minimallib" as const, version: "2026.03.5" }
    },
    engine: {
      id: "orthonym" as const,
      version: "1.0.8" as const,
      commit: "461987b947f76e41ff0baa6c2aa19ecd79cacd0b",
      tier: "valid" as const
    },
    warnings: [{ code: "stereoLimitedEvidence" as const, message: "Stereo naming has limited evidence." }]
  };

  it("strictly validates the selection request and named result", () => {
    expect(PluginStructureToNameRequestSchema.parse({ objectId: "molecule-1" })).toEqual({ objectId: "molecule-1" });
    expect(() => PluginStructureToNameRequestSchema.parse({ objectId: "", extra: true })).toThrow();
    expect(PluginStructureToNameResultSchema.parse(named)).toEqual(named);
    expect(() => PluginStructureToNameResultSchema.parse({ ...named, extra: true })).toThrow();
  });

  it("validates every decline code and all non-named result variants", () => {
    for (const code of [
      "noVerifiedName",
      "notFullyVerified",
      "unsupportedElement",
      "unnameable",
      "engineLimit",
      "structureNotExact",
      "tooLarge"
    ]) {
      expect(
        PluginStructureToNameResultSchema.parse({
          status: "declined",
          code,
          reason: "No verified name is available.",
          limitCode: "LIMIT",
          engine: { id: "orthonym", version: "1.0.8" }
        })
      ).toMatchObject({ status: "declined", code });
    }

    expect(PluginStructureToNameResultSchema.parse({ status: "engineNotInstalled" })).toEqual({ status: "engineNotInstalled" });
    expect(PluginStructureToNameResultSchema.parse({ status: "cancelled" })).toEqual({ status: "cancelled" });
    expect(PluginStructureToNameResultSchema.parse({ status: "unsupported", reason: "Intel Mac is unsupported." })).toMatchObject({
      status: "unsupported"
    });
    for (const code of ["engineCrashed", "timeout", "busy", "installFailed", "invalidResult"]) {
      expect(PluginStructureToNameResultSchema.parse({ status: "failed", code, message: "Naming failed." })).toMatchObject({
        status: "failed",
        code
      });
    }
  });

  it("accepts both documented warning codes and the chemicalName panel section", () => {
    const report = PluginPanelReportSchema.parse({
      title: "Name",
      sections: [
        {
          kind: "chemicalName",
          label: "Name",
          name: "ethanol",
          kindLabel: "Preferred IUPAC name",
          warnings: [
            { code: "stereoLimitedEvidence", message: "Stereo naming has limited evidence." },
            { code: "abbreviationExpanded", message: "An abbreviation was expanded." }
          ]
        }
      ]
    });
    expect(report.sections[0]).toMatchObject({ kind: "chemicalName", name: "ethanol" });
    expect(() =>
      PluginPanelReportSchema.parse({
        ...report,
        sections: [{ ...report.sections[0], warnings: [{ code: "unknown", message: "No." }] }]
      })
    ).toThrow();
  });

  it("accepts an optional title on chemicalName sections and rejects unknown fields", () => {
    const section = {
      kind: "chemicalName" as const,
      label: "Name",
      name: "ethanol",
      kindLabel: "Preferred IUPAC name",
      warnings: []
    };
    expect(PluginPanelReportSchema.parse({ title: "Name", sections: [section] }).sections[0]).toMatchObject(section);
    expect(
      PluginPanelReportSchema.parse({ title: "Name", sections: [{ ...section, title: "Preferred name" }] }).sections[0]
    ).toMatchObject({ ...section, title: "Preferred name" });
    expect(() =>
      PluginPanelReportSchema.parse({ title: "Name", sections: [{ ...section, extra: true }] })
    ).toThrow();
  });
});

describe("linkedFigure panel section (ADR-0015)", () => {
  const figureReport = {
    title: "NMR Prediction",
    sections: [
      {
        kind: "linkedFigure" as const,
        title: "Predicted ¹H NMR",
        caption: "Hover a peak to highlight its atoms.",
        spectrum: {
          nucleus: "1H",
          domain: { min: 0, max: 8 },
          reversed: true,
          comparison: { primaryLabel: "database", alternativeLabel: "rule", alternativeMarker: "ᵣ" },
          peaks: [
            { id: "h-0", ppm: 7.34, intensity: 2, label: "7.34", atomIndices: [0, 2] },
            { id: "h-5", ppm: 2.43, intensity: 2, atomIndices: [5] }
          ]
        },
        structure: {
          atoms: [
            { index: 0, x: 0, y: 0, element: "C" },
            { index: 2, x: 1.2, y: 0.4, element: "C" },
            { index: 5, x: -0.8, y: 1.1, element: "C" }
          ],
          bonds: [{ from: 0, to: 2, order: 2 }]
        }
      }
    ]
  };

  it("accepts a data-only interactive figure (spectrum + structure geometry)", () => {
    expect(() => PluginPanelReportSchema.parse(figureReport)).not.toThrow();
  });

  it("accepts a figure with no structure (fixture backends omit geometry)", () => {
    const noStructure = {
      ...figureReport,
      sections: [{ ...figureReport.sections[0], structure: undefined }]
    };
    expect(() => PluginPanelReportSchema.parse(noStructure)).not.toThrow();
  });

  it("rejects a stray/script-carrying property (strict, data-only)", () => {
    const withScript = {
      ...figureReport,
      sections: [{ ...figureReport.sections[0], onClick: "alert(1)" }]
    };
    expect(() => PluginPanelReportSchema.parse(withScript)).toThrow();
  });

  it("rejects a negative bond order", () => {
    const badBond = {
      ...figureReport,
      sections: [
        {
          ...figureReport.sections[0],
          structure: { atoms: figureReport.sections[0].structure.atoms, bonds: [{ from: 0, to: 2, order: 0 }] }
        }
      ]
    };
    expect(() => PluginPanelReportSchema.parse(badBond)).toThrow();
  });
});

describe("SDK document-type re-exports (M33 boundary)", () => {
  it("keeps the published package version aligned with the advertised API contract", () => {
    expect(pluginApiPackage.version).toBe(PluginApiVersion);
  });

  it("re-exports ChemDraftDocument and DocumentPatch so plugins never import chem-core directly", () => {
    // Compile-time guarantee: if the SDK stopped re-exporting these, `tsc` (lint) fails here. The
    // runtime assertion just keeps the test non-empty; the value is the typed signature above.
    const identity = (document: ChemDraftDocument | undefined, patch: DocumentPatch | undefined): number =>
      (document ? 1 : 0) + (patch ? 1 : 0);
    expect(identity(undefined, undefined)).toBe(0);
  });
});

describe("0.1.29 companion handoff", () => {
  const pipeline = {
    id: "mofBuild",
    tool: { macos: "Contents/MacOS/build", windows: "bin/build.exe" },
    testedVersions: ["1.2.3"],
    parameters: [{ name: "topology", label: "Topology", pattern: "^[a-z]+$", maxLength: 16 }],
    steps: [
      { id: "preflight", args: ["capabilities", "--json"], timeoutSeconds: 5 },
      {
        id: "build", args: ["build", "net={param.topology}", "{inputDir}", "{inputStem.node}", "{outputFile:cif}"],
        inputs: [{ name: "node", extension: "xyz" }], timeoutSeconds: 300
      }
    ]
  };
  const candidate = { parameters: { topology: "pcu" }, inputs: { node: { extension: "xyz", text: "1\\nnode\\nC 0 0 0\\n" } } };

  it("accepts parameters without combinations, as well as both together", () => {
    expect(PluginCompanionPipelineSchema.safeParse(pipeline).success).toBe(true);
    expect(PluginCompanionPipelineSchema.safeParse({ ...pipeline, combinations: { small: { repeat: "1x1x1" } } }).success).toBe(true);
    for (const pattern of ["x$", "^x", "^(x$", "^" + "x".repeat(200) + "$"]) {
      expect(PluginCompanionPipelineSchema.safeParse({
        ...pipeline, parameters: [{ ...pipeline.parameters[0], pattern }]
      }).success).toBe(false);
    }
    for (const argument of ["{param.unknown}", "prefix{param.topology}", "{inputStem}", "{inputStem.edge}"]) {
      expect(PluginCompanionPipelineSchema.safeParse({
        ...pipeline, steps: [pipeline.steps[0], { ...pipeline.steps[1], args: [argument] }]
      }).success).toBe(false);
    }
  });

  it("accepts comma and equals in companion parameter values while refusing separators and options", () => {
    const schema = PluginAppHandoffSchemas.runCompanion.request;
    const request = { appId: "app", pipeline: "mofBuild", parameters: { topology: "0=BTC1395,1=N409_D2h_075" } };
    expect(schema.safeParse(request).success).toBe(true);
    for (const value of ["a/b", "a\\b", "a..b", "-option", "has space"]) {
      expect(schema.safeParse({ ...request, parameters: { topology: value } }).success).toBe(false);
    }
  });

  it("accepts up to 32 named XYZ and CGD inputs within the byte limits", () => {
    const request = { appId: "app", pipeline: "mofBuild" };
    const schema = PluginAppHandoffSchemas.runCompanion.request;
    expect(schema.parse({ ...request, ...candidate })).toEqual({ ...request, ...candidate });
    const text = "é".repeat(PluginAppHandoffLimits.inputBytes / 2);
    const input = { extension: "cgd", text };
    const full = Object.fromEntries(Array.from({ length: 32 }, (_, index) =>
      [`node${index}`, { ...input, text: index < 4 ? text : "" }]));
    for (const inputs of [
      { "../node": input }, { NUL: input }, { foo: input, FOO: input },
      { ...full, extra: { ...input, text: "" } }, { ...full, node4: { ...input, text: "x" } },
      { a: { ...input, text: text + "x" } }, { a: { ...input, text: "x\0" } },
      { a: { ...input, text: "\uD800" } }
    ]) {
      expect(schema.safeParse({ ...request, inputs }).success).toBe(false);
    }
    expect(schema.safeParse({ ...request, inputs: full }).success).toBe(true);
    expect(schema.safeParse({ ...request, input }).success).toBe(false);
    expect(PluginAppHandoffSchemas.sendFile.request.safeParse({ appId: "app", fileName: "topology", ...input }).success).toBe(false);
    expect(schema.safeParse({ ...request, ...candidate, input: candidate.inputs.node }).success).toBe(false);
    const inputs = Object.entries(full).map(([name, { extension }]) => ({ name, extension }));
    const withDeclarations = (inputs: unknown[]) => ({ ...pipeline, steps: [pipeline.steps[0],
      { ...pipeline.steps[1], inputs, args: ["run", "{inputDir}", "{inputStem.node0}"] }] });
    expect(PluginCompanionPipelineSchema.safeParse(withDeclarations(inputs)).success).toBe(true);
    expect(PluginCompanionPipelineSchema.safeParse(withDeclarations([...inputs, { name: "extra", extension: "cgd" }])).success).toBe(false);
  });

  it("requires one to six mutually exclusive candidates and validates the output index", () => {
    const request = { appId: "app", pipeline: "mofBuild", candidates: [candidate] };
    expect(PluginAppHandoffSchemas.runCompanion.request.parse(request)).toEqual(request);
    for (const patch of [
      { candidates: [] }, { candidates: Array(7).fill(candidate) }, { ...candidate },
      { openOutput: true }, { retry: { inputs: ["text"], when: { step: "build", label: "Report", notEqual: 0 } } }
    ]) {
      expect(PluginAppHandoffSchemas.runCompanion.request.safeParse({ ...request, ...patch }).success).toBe(false);
    }
    const open = PluginAppHandoffSchemas.openCompanionOutput.request;
    expect(open.parse({ candidate: 5 })).toEqual({ candidate: 5 });
    for (const index of [-1, 6, 0.5]) expect(open.safeParse({ candidate: index }).success).toBe(false);
  });

  it("accepts the opt-in workspace-relative file receipt and rejects unsafe paths", () => {
    const { request, result } = PluginAppHandoffSchemas.openCompanionOutput;
    const optIn = { candidate: 1, includeFiled: true };
    expect(request.parse(optIn)).toEqual(optIn);
    expect(result.parse({ status: "opened" })).toEqual({ status: "opened" });
    const opened = { status: "opened", filed: "Filed results/Échantillon.cif" };
    expect(result.parse(opened)).toEqual(opened);
    for (const filed of ["", "/Users/name/result.cif", "C:/result.cif", "C:\\result.cif", "sub/../result.cif", "./result.cif"]) {
      expect(result.safeParse({ status: "opened", filed }).success).toBe(false);
    }
  });
});
