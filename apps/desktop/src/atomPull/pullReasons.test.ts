// The words a reason is shown in: exactly one end mark, and plain words for every sentence the 3D engine can give,
// read out of the engine's own source so that a new sentence without words of its own fails here.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ENGINE_REASON_WORDS, bareReason, pullReasonWords, putBackStatus, withReason } from "./pullReasons";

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
      for (const when of ["put-back", "refused"] as const) {
        const shown = pullReasonWords(`${sentence}${sentence.endsWith(": ") ? "Xx" : ""}`, when);
        expect(shown, sentence).not.toMatch(/Rejected|UFF step|Interactive 3D|Avogadro|sessionId|molfile|Xx/);
        expect(shown, sentence).not.toBe(sentence);
      }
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
      "Rejected UFF step because anchored atoms moved.", "UFF optimization skipped unsupported element: Xe",
      "Rejected UFF step because of something new.", "UFF met something new."
    ]) {
      expect(pullReasonWords(reason, "put-back"), reason).toBe("UFF found no usable shape there");
      expect(pullReasonWords(reason, "refused"), reason).toBe("UFF can't work with this shape");
    }
    // Ours before an engine sentence stays.
    expect(pullReasonWords("the 3D engine stopped: Interactive 3D holds another atom.", "refused"))
      .toBe("the 3D engine stopped: UFF can't work with this shape");
  });

  it("leaves our own reasons as they are", () => {
    for (const reason of ["the stereocenter at C2 would invert", "the ring junction at N9 would turn over", "this build has no 3D engine"]) {
      expect(pullReasonWords(reason, "put-back")).toBe(reason);
      expect(pullReasonWords(reason, "refused")).toBe(reason);
    }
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
