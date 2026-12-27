// The words a reason is shown in: exactly one end mark, and plain words for every sentence the 3D engine can give,
// read out of the engine's own source so that a new sentence without words of its own fails here.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ENGINE_FAULT, ENGINE_REASON_WORDS, bareReason, pullReasonWords, putBackStatus, refusalLastsForShape, withReason } from "./pullReasons";

const ENGINE_SOURCE = new URL("../../../../packages/avogadro3d-adapter/vendor/src/engine3d_session.cpp", import.meta.url);

/** Every sentence-like string literal of the engine's code, comments left out. */
function engineSentences(): string[] {
  const code = readFileSync(ENGINE_SOURCE, "utf8").split("\n")
    .map(line => line.replace(/^\s*\/\/.*$/, "").replace(/\s\/\/ .*$/, "")).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const found = new Set<string>();
  for (const match of code.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
    const text = match[1]!;
    if (/^[A-Z][A-Za-z0-9/]* [\s\S]*[a-z]/.test(text) && text.split(" ").length >= 3) found.add(text);
  }
  return [...found];
}

describe("pullReasonWords", () => {
  it("has words for every sentence of the engine, and shows none of them", () => {
    const sentences = engineSentences();
    // The engine's refusals and warnings are there: the reading did not miss them.
    expect(sentences).toContain("Rejected UFF step because it would invert or flatten a stereocenter.");
    expect(sentences).toContain("UFF energy exceeded the display range during constrained local relaxation.");
    expect(sentences.length).toBeGreaterThanOrEqual(20);
    const missing = sentences.filter(sentence => !ENGINE_REASON_WORDS.has(sentence));
    expect(missing, "engine sentences with no words in pullReasons.ts").toEqual([]);
    for (const sentence of sentences) {
      // Only an element the engine names is kept, as the words say it.
      const keepsName = ENGINE_REASON_WORDS.get(sentence)?.endsWith(" ") === true;
      for (const when of ["put-back", "refused"] as const) {
        const shown = pullReasonWords(`${sentence}${sentence.endsWith(": ") ? "Xx" : ""}`, when);
        expect(shown, sentence).not.toMatch(/Rejected|UFF step|Interactive 3D|Avogadro|sessionId|molfile|keepSeed|updateDrag|optimizeStep|beginDrag/);
        expect(shown.includes("Xx"), sentence).toBe(keepsName);
        expect(shown, sentence).not.toBe(sentence);
      }
    }
  });

  // Every sentence read from engine3d_session.cpp, by what its cause is.
  const FAULTS = [
    "Rejected UFF step because atom coordinates changed shape.", "Avogadro Core/Calc was not linked in this build.",
    "Interactive 3D request is not a JSON object.", "Interactive 3D request is missing sessionId.",
    "Interactive 3D has no open session with this sessionId.", "Unknown dragged atom id.", "Unknown interactive 3D request type.",
    "Interactive 3D sidecar supports molfile-v2000 only; molfile-v3000 is not parsed.", "Interactive 3D keepSeed must be true or false.",
    "Interactive 3D cannot keep the seed shape: the seed has 3 atoms where the molfile has 4.",
    "Interactive 3D holds no such atom: beginDrag takes hold of it.",
    "Interactive 3D updateDrag needs a target with a number under 100000 for x, y and z.", "Interactive 3D holds another atom.",
    "Interactive 3D optimizeStep iterations must be a whole number of at least 1.", "Interactive 3D met something new."
  ];

  it.each(FAULTS)("never blames the shape for a fault of the engine or the build: %s", sentence => {
    expect(pullReasonWords(sentence, "put-back")).toBe("the 3D engine stopped working");
    expect(pullReasonWords(sentence, "refused")).toBe("the 3D engine can't be used here");
    // What of ours stands before it only says the engine stopped or refused; "refused the shape" would blame the shape.
    for (const ours of ["the 3D engine stopped: ", "the 3D engine didn't start: ", "the 3D engine refused the shape: "]) {
      expect(pullReasonWords(`${ours}${sentence}`, "refused")).toBe("the 3D engine can't be used here");
      expect(pullReasonWords(`${ours}${sentence}`, "put-back")).toBe("the 3D engine stopped working");
    }
  });

  it("marks exactly the engine's faults as faults", () => {
    const faults = engineSentences().filter(sentence => ENGINE_REASON_WORDS.get(sentence) === ENGINE_FAULT);
    expect(faults.sort()).toEqual(FAULTS.filter(sentence => !sentence.endsWith("something new.")).map(sentence =>
      sentence.startsWith("Interactive 3D cannot keep the seed shape: ") ? "Interactive 3D cannot keep the seed shape: " : sentence).sort());
  });

  it("keeps the element UFF has no values for", () => {
    for (const when of ["put-back", "refused"] as const) {
      expect(pullReasonWords("UFF optimization skipped unsupported element: Xe", when)).toBe("UFF has no values for Xe");
      expect(pullReasonWords("the 3D engine stopped: UFF optimization skipped unsupported element: Xe.", when))
        .toBe("the 3D engine stopped: UFF has no values for Xe");
    }
  });

  it.each([
    ["Rejected UFF step because it would invert or flatten a stereocenter.", "it would turn over a stereocenter"],
    ["Rejected UFF step because it would turn an axis toward its other hand.", "it would turn a stereo axis to its other hand"],
    ["Rejected UFF step because it would twist a double bond toward its other side.", "it would turn a double bond to its other side (E/Z)"],
    ["Rejected UFF step because it would change which ligands lie opposite each other.", "it would change which ligands lie opposite each other"],
    ["Rejected UFF step because a bond stretched too far.", "a bond would stretch too far"],
    ["Rejected UFF step because bonded atoms collapsed together.", "atoms would come too close together"],
    ["Rejected UFF step because it collapsed the molecule too quickly.", "atoms would come too close together"],
    ["Rejected UFF step because it left a hydrogen on another atom.", "a hydrogen would end up on another atom"]
  ])("%s", (sentence, words) => {
    expect(pullReasonWords(sentence, "put-back")).toBe(words);
    expect(pullReasonWords(sentence, "refused")).toBe(words);
  });

  it("says the general words by where it is shown, for energy and every other engine sentence", () => {
    for (const reason of [
      "UFF energy exceeded the display range during constrained local relaxation.", "UFF's energy of the shape is not finite",
      "Rejected UFF step because anchored atoms moved.", "Rejected UFF step because it produced non-finite coordinates.",
      "UFF optimization failed for the current molecule.", "UFF requires at least two atoms.", "UFF failed on the shape",
      "Rejected UFF step because of something new.", "UFF met something new."
    ]) {
      expect(pullReasonWords(reason, "put-back"), reason).toBe("UFF found no usable shape there");
      expect(pullReasonWords(reason, "refused"), reason).toBe("UFF can't work with this shape");
    }
    // Ours before an engine sentence about the shape stays.
    expect(pullReasonWords("the 3D engine stopped: UFF energy exceeded the display range during constrained local relaxation.", "refused"))
      .toBe("the 3D engine stopped: UFF can't work with this shape");
  });

  // The module host's own sentences reach the status line only through these words: the controller wraps a failed start
  // ("the 3D engine didn't start: "), a lost session ("the 3D engine stopped: ") and puts a failed pull back with the
  // sentence alone, and the Workshop and Spin 3D show all three through pullReasonWords.
  it("says the module host's own sentences about a stopped engine in the general words", () => {
    const host = ["engine3dModuleHost.ts", "engine3dWorkerCore.ts", "engine3dProtocolLimits.ts", "avogadro3dWasmLoader.ts"]
      .flatMap(file => [...readFileSync(new URL(`../engine3dWasm/${file}`, import.meta.url), "utf8")
        .matchAll(/["`]([^"`\n]*Interactive 3D[^"`\n]*)["`]/g)]
        .map(match => match[1]!.replace(/\$\{[^}]*(?:\}|$)/g, "12")));
    expect(host.length).toBeGreaterThan(10);
    // A module that can't be fetched fails in the worker, which says so in its own words before it.
    const sentences = host.map(sentence => sentence.startsWith("Could not fetch") ? `Interactive 3D engine failed to load: ${sentence}` : sentence);
    for (const sentence of sentences) {
      for (const [reason, when, words] of [
        [`the 3D engine didn't start: ${sentence}`, "refused", "the 3D engine can't be used here"],
        [`the 3D engine stopped: ${sentence}`, "refused", "the 3D engine can't be used here"],
        [sentence, "put-back", "the 3D engine stopped working"]
      ] as const) {
        expect(pullReasonWords(reason, when), reason).toBe(words);
      }
    }
  });

  it("leaves our own reasons as they are", () => {
    for (const reason of ["the stereocenter at C2 would invert", "the ring junction at N9 would turn over", "this build has no 3D engine"]) {
      expect(pullReasonWords(reason, "put-back")).toBe(reason);
      expect(pullReasonWords(reason, "refused")).toBe(reason);
    }
  });
});

describe("refusalLastsForShape", () => {
  it("keeps a refusal the shape or the drawing causes, and forgets a passing one", () => {
    for (const code of ["too-large", "placeholder", "metal", "unsupported-element", "unknown-bond", "stereo"] as const) {
      expect(refusalLastsForShape(code, "any reason"), code).toBe(true);
    }
    expect(refusalLastsForShape("hydrogens", "C2 would have 1 hydrogen in 3D where the drawing has 2")).toBe(true);
    expect(refusalLastsForShape("hydrogens", "the stored hydrogens don't match C2")).toBe(true);
    for (const code of ["start-timeout", "start-failed", "no-worker", "no-engine", "closed"] as const) {
      expect(refusalLastsForShape(code, "any reason"), code).toBe(false);
    }
    expect(refusalLastsForShape("hydrogens", "hydrogens could not be placed: the job was dropped")).toBe(false);
    expect(refusalLastsForShape("hydrogens", "hydrogens could not be placed: not every one has a place")).toBe(false);
  });
});

describe("withReason", () => {
  it("ends with exactly one end mark, whether the reason had its own or not", () => {
    expect(withReason("The pull was put back: ", "a bond would stretch too far")).toBe("The pull was put back: a bond would stretch too far.");
    expect(withReason("The pull was put back: ", "a bond would stretch too far.")).toBe("The pull was put back: a bond would stretch too far.");
    expect(withReason("A: ", "Why? ")).toBe("A: Why?");
    expect(withReason("A: ", "done.. ", " Next.")).toBe("A: done. Next.");
    expect(bareReason("the drawing changed. ")).toBe("the drawing changed");
  });

  it("puts a put-back into plain words with one full stop", () => {
    for (const reason of ["Rejected UFF step because it would invert or flatten a stereocenter.", "Rejected UFF step because it would invert or flatten a stereocenter"]) {
      expect(putBackStatus(reason)).toBe("The pull was put back: it would turn over a stereocenter.");
    }
    expect(putBackStatus("the stereocenter at C2 would invert")).toBe("The pull was put back: the stereocenter at C2 would invert.");
    expect(putBackStatus("the stereocenter at C2 would invert.")).toBe("The pull was put back: the stereocenter at C2 would invert.");
  });
});
