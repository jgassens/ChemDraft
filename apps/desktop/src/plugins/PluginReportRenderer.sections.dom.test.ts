// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginPanelReport, PluginPanelSection } from "@chemdraft/plugin-api";

import { NMR_PREDICTOR_PLUGIN_ID } from "./pluginReportWording";
import { PluginReportRenderer, bulletCount, findOmittedStructureNote } from "./PluginReportRenderer";

const figureMounts = vi.hoisted(() => ({ count: 0 }));

// The figure has its own tests; here it only has to appear, once, in the right place.
vi.mock("./LinkedFigureView", async () => {
  const { createElement: h, useEffect } = await import("react");
  return {
    LinkedFigureView: ({ spectrum }: { spectrum: { nucleus: string } }) => {
      useEffect(() => { figureMounts.count += 1; }, []);
      return h("div", { "data-testid": "figure", "data-nucleus": spectrum.nucleus }, "figure");
    },
    restoreLinkedFigureWindowFrame: async () => undefined
  };
});
vi.mock("../clipboard", () => ({ writeClipboardText: vi.fn(async () => true) }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  container = undefined;
  root = undefined;
  figureMounts.count = 0;
});

async function show(report: PluginPanelReport, props: { pluginId?: string; onAction?: () => Promise<{ ok: true }> } = {}) {
  if (!container) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  }
  await act(async () => root!.render(createElement(PluginReportRenderer, { report, ...props } as never)));
}

const figure = (nucleus: string, caption?: string): PluginPanelSection => ({
  kind: "linkedFigure",
  spectrum: { nucleus, domain: { min: 0, max: 12 }, peaks: [] },
  ...(caption ? { caption } : {})
} as PluginPanelSection);

const notices = "• First warning\n• Second warning\n• Third warning";

/** What a finished prediction of the NMR plugin sends, in its order. */
function prediction(extra: { caption?: string; legend?: string } = {}): PluginPanelReport {
  return {
    title: "NMR Prediction",
    sections: [
      { kind: "keyValue", title: "Prediction", rows: [{ label: "Nuclei", value: "¹H, ¹³C" }] },
      { kind: "keyValue", title: "Source", rows: [{ label: "Structure", value: "CCO" }] },
      { kind: "keyValue", title: "Estimate provenance", rows: [{ label: "Estimator", value: "rules v1" }] },
      { kind: "text", title: "Typical-value data", body: "Typical values fill the gaps." },
      figure("1H", extra.caption ?? "Predicted ¹H spectrum. Peak shading follows the GNN tier; more."),
      figure("13C", "Predicted ¹³C spectrum."),
      { kind: "table", title: "Predicted shifts", columns: ["Atom", "ppm"], rows: [["1", "1.20"]] },
      { kind: "text", title: "Rule-estimate legend", body: extra.legend ?? "Spectrum labels include est.; linked peaks are muted/italic and exported SVG sticks are dashed." },
      { kind: "text", title: "Notices", body: notices },
      { kind: "text", title: "H–D coupling legend", body: "J(HD) is a typical value." },
      { kind: "keyValue", title: "GNN model", rows: [{ label: "Version", value: "1" }] },
      { kind: "text", title: "GNN tiers", body: "high: agrees." },
      { kind: "keyValue", title: "Reference database", rows: [{ label: "Name", value: "nmrshiftdb2" }] },
      { kind: "text", body: "Data from nmrshiftdb2, licensed under the ODbL." },
      { kind: "text", body: "These are predictions, not measurements." }
    ]
  } as PluginPanelReport;
}

const toggles = (): HTMLButtonElement[] => [...container!.querySelectorAll<HTMLButtonElement>(".plugin-report-collapsible-toggle")];
const toggle = (name: string): HTMLButtonElement => {
  const found = toggles().find((button) => button.textContent === name);
  if (!found) throw new Error(`no heading "${name}" among ${toggles().map((button) => button.textContent).join(" | ")}`);
  return found;
};
const bodyOf = (button: HTMLButtonElement): HTMLElement => document.getElementById(button.getAttribute("aria-controls")!)!;
const click = async (element: Element): Promise<void> => act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });

describe("a report with a figure", () => {
  it("draws the figures first, in their order, and everything else below in the plugin's order", async () => {
    await show(prediction());
    const children = [...container!.querySelector(".plugin-report")!.children];
    expect(children.slice(0, 2).map((child) => child.querySelector("[data-testid=figure]")?.getAttribute("data-nucleus")))
      .toEqual(["1H", "13C"]);
    expect(toggles().map((button) => button.textContent)).toEqual([
      "Prediction", "Source", "Estimate provenance", "Typical-value data",
      "About this spectrum (¹H)", "About this spectrum (¹³C)",
      "Predicted shifts", "Rule-estimate legend", "Notices (3)", "H–D coupling legend",
      "GNN model", "GNN tiers", "Reference database", "Data credits", "About these predictions"
    ]);
    expect(children.slice(2).every((child) => child.classList.contains("plugin-report-collapsible"))).toBe(true);
  });

  it("starts with every block closed, and keeps all of the text in the page", async () => {
    await show(prediction());
    for (const button of toggles()) {
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(bodyOf(button).hidden).toBe(true);
    }
    expect(container!.textContent).toContain("Data from nmrshiftdb2, licensed under the ODbL.");
    expect(container!.textContent).toContain("These are predictions, not measurements.");
    expect(container!.textContent).toContain("Predicted ¹³C spectrum.");
  });

  it("opens and closes by its heading, and announces it", async () => {
    await show(prediction());
    const source = toggle("Source");
    await click(source);
    expect(source.getAttribute("aria-expanded")).toBe("true");
    expect(bodyOf(source).hidden).toBe(false);
    expect(bodyOf(source).textContent).toContain("CCO");
    expect(toggle("Prediction").getAttribute("aria-expanded")).toBe("false");
    await click(source);
    expect(source.getAttribute("aria-expanded")).toBe("false");
    expect(bodyOf(source).hidden).toBe(true);
  });

  it("uses a real button inside a heading, so Enter and Space work by keyboard and it stays a heading", async () => {
    await show(prediction());
    for (const button of toggles()) {
      expect(button.tagName).toBe("BUTTON");
      expect(button.type).toBe("button");
      expect(button.tabIndex).toBe(0);
      expect(button.closest("h4")).not.toBeNull();
    }
    // A button's Enter and Space presses arrive as a click in the page, which is what opens it.
    toggle("Notices (3)").focus();
    expect(document.activeElement).toBe(toggle("Notices (3)"));
  });

  it("does not draw the heading text twice and draws the section's own title nowhere else", async () => {
    await show(prediction());
    await click(toggle("Predicted shifts"));
    expect([...container!.querySelectorAll("h4")].filter((heading) => heading.textContent === "Predicted shifts")).toHaveLength(1);
    expect(bodyOf(toggle("Predicted shifts")).querySelector("table")).not.toBeNull();
    expect(bodyOf(toggle("Predicted shifts")).querySelector("h4")).toBeNull();
  });

  it("shows the number of warnings in the heading, open or closed", async () => {
    await show(prediction());
    expect(toggle("Notices (3)")).toBeTruthy();
    await click(toggle("Notices (3)"));
    expect(toggle("Notices (3)").getAttribute("aria-expanded")).toBe("true");
    expect(bodyOf(toggle("Notices (3)")).textContent).toContain("• Second warning");
    expect(toggles().filter((button) => /\(\d+\)$/.test(button.textContent!)).map((button) => button.textContent))
      .toEqual(["Notices (3)"]);
  });

  it("counts one warning too", async () => {
    const report = prediction();
    (report.sections.find((section) => section.kind === "text" && section.title === "Notices") as { body: string }).body = "• Only one";
    await show(report);
    expect(toggle("Notices (1)")).toBeTruthy();
  });

  it("names untitled texts by their place", async () => {
    await show({ title: "T", sections: [
      figure("1H"),
      { kind: "text", body: "A stray text." },
      { kind: "keyValue", title: "Reference database", rows: [{ label: "a", value: "b" }] },
      { kind: "text", body: "Credits." },
      { kind: "text", body: "General note." }
    ] } as PluginPanelReport);
    expect(toggles().map((button) => button.textContent)).toEqual(["More information", "Reference database", "Data credits", "About these predictions"]);
  });

  it("falls back to More information for untitled sections that are not texts", async () => {
    await show({ title: "T", sections: [
      figure("1H"),
      { kind: "keyValue", rows: [{ label: "a", value: "b" }] },
      { kind: "table", columns: ["a"], rows: [["1"]] }
    ] } as PluginPanelReport);
    expect(toggles().map((button) => button.textContent)).toEqual(["More information", "More information"]);
    await click(toggles()[0]);
    await click(toggles()[1]);
    expect(toggles().map((button) => button.getAttribute("aria-expanded"))).toEqual(["true", "true"]);
  });

  it("puts the figure's caption in a block of its own and calls it About this spectrum", async () => {
    await show({ title: "T", sections: [figure("1H", "Only caption.")] } as PluginPanelReport);
    expect(toggles().map((button) => button.textContent)).toEqual(["About this spectrum"]);
    expect(container!.querySelector(".plugin-report-figure .plugin-report-caption")).toBeNull();
    await click(toggles()[0]);
    expect(bodyOf(toggles()[0]).textContent).toBe("Only caption.");
  });

  it("shows why there is no structure outside the closed caption", async () => {
    const reason = "Structure drawing omitted: an atom's charge, radical or isotope state cannot be drawn faithfully here.";
    await show({ title: "T", sections: [figure("1H", `Predicted ¹H spectrum. ${reason}`)] } as PluginPanelReport);
    const note = container!.querySelector(".plugin-report-figure .plugin-report-figure-note");
    expect(note?.textContent).toBe(reason);
    expect(toggles()[0].getAttribute("aria-expanded")).toBe("false");
    expect(bodyOf(toggles()[0]).textContent).toContain(reason);
  });

  it("has no such note when the structure is drawn", async () => {
    await show(prediction());
    expect(container!.querySelector(".plugin-report-figure-note")).toBeNull();
  });

  it("leaves prompt and action sections visible and unfolded", async () => {
    await show({ title: "T", sections: [
      figure("1H"),
      { kind: "prompt", id: "p", commandId: "plugin.x.send", submitLabel: "Send", maxLength: 100, rows: 2 },
      { kind: "actions", id: "a", buttons: [{ id: "go", label: "Go", commandId: "plugin.x.go", tone: "primary" }] },
      { kind: "text", title: "Notes", body: "n" }
    ] } as PluginPanelReport, { onAction: async () => ({ ok: true }) });
    expect(container!.querySelector("textarea")).not.toBeNull();
    expect(container!.querySelector(".plugin-report-actions button")?.textContent).toBe("Go");
    expect(toggles().map((button) => button.textContent)).toEqual(["Notes"]);
    expect(container!.querySelector(".plugin-report-composer")!.closest(".plugin-report-collapsible-body")).toBeNull();
  });

  it("keeps the figure mounted while blocks open and close", async () => {
    await show(prediction());
    expect(figureMounts.count).toBe(2);
    await click(toggle("Source"));
    await click(toggle("Source"));
    await show(prediction());
    expect(figureMounts.count).toBe(2);
  });
});

describe("what stays open", () => {
  it("keeps an open block open when the prediction is run again, through a report without a figure", async () => {
    await show(prediction());
    await click(toggle("Source"));
    await click(toggle("Notices (3)"));
    await show({ title: "NMR Prediction", sections: [{ kind: "text", body: "Predicting..." }] } as PluginPanelReport);
    expect(container!.querySelector(".plugin-report-collapsible")).toBeNull();
    await show(prediction());
    expect(toggle("Source").getAttribute("aria-expanded")).toBe("true");
    expect(toggle("Notices (3)").getAttribute("aria-expanded")).toBe("true");
    expect(toggle("Prediction").getAttribute("aria-expanded")).toBe("false");
  });

  it("follows the heading, not the position, and not the count", async () => {
    await show(prediction());
    await click(toggle("Notices (3)"));
    const next = prediction();
    next.sections.reverse();
    (next.sections.find((section) => section.kind === "text" && section.title === "Notices") as { body: string }).body = "• One\n• Two";
    await show(next);
    expect(toggle("Notices (2)").getAttribute("aria-expanded")).toBe("true");
    expect(toggle("Source").getAttribute("aria-expanded")).toBe("false");
  });

  it("starts closed in a newly opened window", async () => {
    await show(prediction());
    await click(toggle("Source"));
    act(() => root!.unmount());
    root = undefined;
    container!.remove();
    container = undefined;
    await show(prediction());
    expect(toggles().every((button) => button.getAttribute("aria-expanded") === "false")).toBe(true);
  });
});

describe("reports without a figure", () => {
  it("are drawn section by section, with open titles and no folds", async () => {
    const report = {
      title: "Mass analysis",
      sections: [
        { kind: "keyValue", title: "Summary", rows: [{ label: "Formula", value: "C2H6O" }] },
        { kind: "text", title: "Notes", body: "• one\n• two" },
        { kind: "text", body: "Untitled." },
        { kind: "table", title: "Peaks", columns: ["m/z"], rows: [["46.04"]] }
      ]
    } as PluginPanelReport;
    await show(report, { pluginId: NMR_PREDICTOR_PLUGIN_ID });
    expect(container!.querySelector(".plugin-report-collapsible, .plugin-report-figure-report, button")).toBeNull();
    expect([...container!.querySelectorAll("h4")].map((heading) => heading.textContent)).toEqual(["Summary", "Notes", "Peaks"]);
    expect(container!.querySelector(".plugin-report")!.className).toBe("plugin-report");
    expect(container!.querySelector(".plugin-report-text p")!.textContent).toBe("• one\n• two");
  });

  it("do not reword the plugin's text, even for the NMR plugin's id", async () => {
    const text = "Peak shading follows the GNN tier;";
    await show({ title: "NMR Prediction", sections: [{ kind: "text", title: "Note", body: text }] } as PluginPanelReport, { pluginId: NMR_PREDICTOR_PLUGIN_ID });
    expect(container!.textContent).toContain(text);
  });
});

describe("the wording of the NMR plugin's figure report", () => {
  const phrases = {
    caption: "Mixed HOSE and rule-estimated spectrum; muted italic peaks labelled est. mark rule estimates. Peak shading follows the GNN tier; more.",
    legend: "Spectrum labels include est.; linked peaks are muted/italic and exported SVG sticks are dashed. Atom indices are zero-based."
  };

  async function texts(pluginId: string | undefined): Promise<string> {
    await show(prediction({ caption: phrases.caption, legend: phrases.legend }), { pluginId });
    for (const button of toggles()) if (button.getAttribute("aria-expanded") === "false") await click(button);
    return container!.textContent!;
  }

  it("is corrected in the captions and legends of the plugin's own report", async () => {
    const shown = await texts(NMR_PREDICTOR_PLUGIN_ID);
    expect(shown).toContain("Mixed HOSE and rule-estimated spectrum; peaks labeled est. mark rule estimates. Atom colors in the structure follow the GNN tier; more.");
    expect(shown).toContain("Spectrum labels include est.; estimated peaks are drawn like the others. Atom indices are zero-based.");
    expect(shown).not.toMatch(/muted|italic|dashed|Peak shading/);
  });

  it("is shown unchanged for another plugin's report with the same words", async () => {
    const shown = await texts("org.example.other");
    expect(shown).toContain(phrases.caption);
    expect(shown).toContain(phrases.legend);
  });

  it("is shown unchanged when the panel names no plugin", async () => {
    const shown = await texts(undefined);
    expect(shown).toContain(phrases.caption);
    expect(shown).toContain(phrases.legend);
  });

  it("changes a whole phrase only, and leaves other text as it is", async () => {
    const near = "Peak shading follows the tier; muted peaks; linked peaks are muted/italic.";
    await show(prediction({ caption: near, legend: "Other text." }), { pluginId: NMR_PREDICTOR_PLUGIN_ID });
    const how = document.getElementById(container!.querySelectorAll<HTMLButtonElement>(".nmr-fold-toggle")[2]!.getAttribute("aria-controls")!)!;
    const block = (heading: string): HTMLElement => [...how.querySelectorAll<HTMLElement>(".nmr-block")].find((node) => node.querySelector(".nmr-block-title")?.textContent === heading)!;
    expect(block("About this spectrum (¹H)").querySelector(".nmr-block-text")!.textContent).toBe(near);
    expect(block("Rule-estimate legend").textContent).toBe("Rule-estimate legendOther text.");
  });
});

describe("a prompt or actions section when the report gains or loses a figure", () => {
  const controls = (): PluginPanelSection[] => [
    { kind: "prompt", id: "composer", commandId: "plugin.x.send", submitLabel: "Send", maxLength: 100, rows: 2 } as PluginPanelSection,
    { kind: "actions", id: "a", buttons: [{ id: "go", label: "Go", commandId: "plugin.x.go", tone: "primary" }] } as PluginPanelSection
  ];
  const onAction = async () => ({ ok: true as const });

  it("keeps its typed text, focus and element when the figure appears and goes", async () => {
    await show({ title: "T", sections: [{ kind: "text", title: "Notes", body: "n" } as PluginPanelSection, ...controls()] }, { onAction });
    const area = container!.querySelector("textarea")!;
    area.focus();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "typed text");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const button = container!.querySelector(".plugin-report-actions button")!;
    await show({ title: "T", sections: [figure("1H"), { kind: "text", title: "Notes", body: "n" } as PluginPanelSection, ...controls()] }, { onAction });
    expect(container!.querySelector("textarea")).toBe(area);
    expect(container!.querySelector(".plugin-report-actions button")).toBe(button);
    expect(area.value).toBe("typed text");
    expect(document.activeElement).toBe(area);
    await show({ title: "T", sections: [{ kind: "text", title: "Notes", body: "n" } as PluginPanelSection, ...controls()] }, { onAction });
    expect(container!.querySelector("textarea")).toBe(area);
    expect(area.value).toBe("typed text");
    expect(document.activeElement).toBe(area);
  });

  it("keeps a report without a figure exactly as it was drawn before", async () => {
    await show({ title: "T", sections: [{ kind: "text", title: "Notes", body: "n" } as PluginPanelSection] });
    expect(container!.innerHTML).toBe(
      '<div class="plugin-report"><section class="plugin-report-section plugin-report-text"><h4>Notes</h4><p>n</p></section></div>'
    );
  });
});

describe("the keys and the open state of the blocks", () => {
  it("keeps blocks whose titles would have made the same key apart", async () => {
    await show({ title: "T", sections: [
      figure("1H"),
      { kind: "text", title: "A", body: "first" },
      { kind: "text", title: "A", body: "second" },
      { kind: "text", title: "A#2", body: "third" }
    ] } as PluginPanelReport);
    await click(toggles()[1]);
    expect(toggles().map((button) => button.getAttribute("aria-expanded"))).toEqual(["false", "true", "false"]);
    expect(toggles().map((button) => bodyOf(button).textContent)).toEqual(["first", "second", "third"]);
  });

  it("warns about no duplicate key when titles are A, A and A#2", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await show({ title: "T", sections: [
      figure("1H"),
      { kind: "text", title: "A", body: "1" },
      { kind: "text", title: "A", body: "2" },
      { kind: "text", title: "A#2", body: "3" }
    ] } as PluginPanelReport);
    expect(errors.mock.calls.map((call) => String(call[0]) + String(call[1])).filter((text) => /same key/.test(text))).toEqual([]);
    errors.mockRestore();
  });

  it("keeps a caption's state with its nucleus when a rerun has another set of nuclei", async () => {
    const report = (...nuclei: string[]): PluginPanelReport => ({ title: "T", sections: nuclei.map((nucleus) => figure(nucleus, `About ${nucleus}.`)) } as PluginPanelReport);
    await show(report("13C"));
    await click(toggle("About this spectrum"));
    await show(report("1H", "13C"));
    expect(toggle("About this spectrum (¹H)").getAttribute("aria-expanded")).toBe("false");
    expect(toggle("About this spectrum (¹³C)").getAttribute("aria-expanded")).toBe("true");
    await show(report("1H"));
    expect(toggle("About this spectrum").getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps an open caption open when the other nucleus is added", async () => {
    const report = (...nuclei: string[]): PluginPanelReport => ({ title: "T", sections: nuclei.map((nucleus) => figure(nucleus, `About ${nucleus}.`)) } as PluginPanelReport);
    await show(report("1H"));
    await click(toggle("About this spectrum"));
    await show(report("1H", "13C"));
    expect(toggle("About this spectrum (¹H)").getAttribute("aria-expanded")).toBe("true");
    expect(toggle("About this spectrum (¹³C)").getAttribute("aria-expanded")).toBe("false");
  });
});

describe("a chemical name in a figure report", () => {
  it("stays open and uncollapsed with its warning, in the plugin's order", async () => {
    await show({ title: "T", sections: [
      { kind: "text", title: "Before", body: "b" },
      figure("1H"),
      { kind: "chemicalName", label: "IUPAC name", name: "ethanol", kindLabel: "IUPAC", warnings: [{ code: "stereoLimitedEvidence", message: "Stereo evidence is limited." }] }
    ] } as unknown as PluginPanelReport);
    expect(toggles().map((button) => button.textContent)).toEqual(["Before"]);
    expect(container!.textContent).toContain("IUPAC name");
    expect(container!.textContent).toContain("ethanol");
    const warning = [...container!.querySelectorAll("p")].find((p) => p.textContent === "Stereo evidence is limited.")!;
    expect(warning).toBeTruthy();
    expect(warning.closest(".plugin-report-collapsible")).toBeNull();
    expect(warning.closest("[hidden]")).toBeNull();
  });
});

describe("the sentence about an omitted structure", () => {
  it("finds the sentence up to the first period that ends a word", () => {
    expect(findOmittedStructureNote("A. Structure drawing omitted: no 3.5 Å fit. Then more.")).toBe("Structure drawing omitted: no 3.5 Å fit.");
    expect(findOmittedStructureNote("Structure drawing omitted: ends here.")).toBe("Structure drawing omitted: ends here.");
    expect(findOmittedStructureNote("Structure drawing omitted: no period")).toBeUndefined();
    expect(findOmittedStructureNote("Nothing here.")).toBeUndefined();
    expect(findOmittedStructureNote(undefined)).toBeUndefined();
  });

  it("is linear in a caption with many starts and no period", () => {
    const caption = "Structure drawing omitted: x ".repeat(20000);
    const started = performance.now();
    expect(findOmittedStructureNote(caption)).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("is looked for once per report, not again on a toggle", async () => {
    let reads = 0;
    const withCaption = { kind: "linkedFigure", spectrum: { nucleus: "1H", domain: { min: 0, max: 12 }, peaks: [] } } as Record<string, unknown>;
    Object.defineProperty(withCaption, "caption", { enumerable: true, get: () => { reads += 1; return "Predicted. Structure drawing omitted: because."; } });
    await show({ title: "T", sections: [withCaption, { kind: "text", title: "Notes", body: "n" }] } as unknown as PluginPanelReport);
    const afterFirst = reads;
    expect(afterFirst).toBeGreaterThan(0);
    await click(toggle("Notes"));
    await click(toggle("Notes"));
    expect(reads).toBe(afterFirst);
  });
});

describe("the count in a heading", () => {
  it("counts the bullet lines of a text, and says nothing when there are none", () => {
    expect(bulletCount("• a\n• b")).toBe(2);
    expect(bulletCount("Intro.\n• a\n• b\nclosing words")).toBe(2);
    expect(bulletCount("  • indented\n\n• b")).toBe(2);
    expect(bulletCount("Just words. • not at the start of a line")).toBeUndefined();
    expect(bulletCount("")).toBeUndefined();
  });

  it("is drawn for a text made of bullets, for a caption made of bullets, and for a text with bullets among other lines", async () => {
    await show({ title: "T", sections: [
      figure("1H", "• c1\n• c2"),
      { kind: "text", title: "Mixed", body: "Read these:\n• one\n• two\n• three" },
      { kind: "text", title: "Prose", body: "No bullets here." }
    ] } as PluginPanelReport);
    expect(toggles().map((button) => button.textContent)).toEqual(["About this spectrum (2)", "Mixed (3)", "Prose"]);
  });
});
