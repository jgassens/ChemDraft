// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginPanelReport, PluginPanelSection } from "@chemdraft/plugin-api";
import { measureTextRun } from "@chemdraft/layout-engine";

import { NMR_PREDICTOR_PLUGIN_ID } from "./pluginReportWording";
import { PluginReportRenderer, bulletCount, findOmittedStructureNote } from "./PluginReportRenderer";
import { compactShifts } from "./nmrShiftRows";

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

const toggles = (): HTMLButtonElement[] => [...container!.querySelectorAll<HTMLButtonElement>(".nmr-fold-toggle")];
const titleOf = (button: HTMLButtonElement): string => button.querySelector(".nmr-fold-title")!.textContent!;
const toggle = (name: string): HTMLButtonElement => {
  const found = toggles().find((button) => titleOf(button) === name);
  if (!found) throw new Error(`no heading "${name}" among ${toggles().map(titleOf).join(" | ")}`);
  return found;
};
const click = async (element: Element): Promise<void> => act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const nmr = { pluginId: NMR_PREDICTOR_PLUGIN_ID };

describe.each(["org.example.other", undefined])("another plugin's report with a figure (%s)", (pluginId) => {
  it("is drawn section by section, in the plugin's order, with each caption under its figure", async () => {
    await show({ title: "T", sections: [
      { kind: "text", title: "Before", body: "b" },
      { ...figure("1H", "Only caption."), title: "Spectrum" } as PluginPanelSection
    ] } as PluginPanelReport, { pluginId });
    expect(container!.innerHTML).toBe(
      '<div class="plugin-report"><section class="plugin-report-section plugin-report-text"><h4>Before</h4><p>b</p></section>' +
      '<section class="plugin-report-section plugin-report-figure"><h4>Spectrum</h4><div data-testid="figure" data-nucleus="1H">figure</div>' +
      '<p class="plugin-report-caption">Only caption.</p></section></div>'
    );
  });

  it("folds nothing and hides nothing, so no caption stays open from one report to the next", async () => {
    await show(prediction(), { pluginId });
    expect(container!.querySelectorAll("button, [hidden], [aria-expanded]")).toHaveLength(0);
    await show(prediction({ caption: "A newer caption." }), { pluginId });
    expect(container!.querySelectorAll("button, [hidden], [aria-expanded]")).toHaveLength(0);
    expect([...container!.querySelectorAll(".plugin-report-figure .plugin-report-caption")].map((node) => node.textContent))
      .toEqual(["A newer caption.", "Predicted ¹³C spectrum."]);
    expect(container!.querySelector(".plugin-report")!.children).toHaveLength(prediction().sections.length);
  });

  it("keeps a figure mounted when the report is sent again", async () => {
    await show(prediction(), { pluginId });
    await show(prediction(), { pluginId });
    expect(figureMounts.count).toBe(2);
  });
});

describe("what stays open in the NMR predictor's report", () => {
  it("keeps an open section open when the prediction is run again, through a report without a figure", async () => {
    await show(prediction(), nmr);
    await click(toggle("Notices"));
    await show({ title: "NMR Prediction", sections: [{ kind: "text", body: "Predicting..." }] } as PluginPanelReport, nmr);
    expect(toggles()).toHaveLength(0);
    await show(prediction(), nmr);
    expect(toggle("Notices").getAttribute("aria-expanded")).toBe("true");
    expect(toggle("How it was predicted").getAttribute("aria-expanded")).toBe("false");
  });

  it("starts closed in a newly opened window", async () => {
    await show(prediction(), nmr);
    await click(toggle("Notices"));
    act(() => root!.unmount());
    root = undefined;
    container!.remove();
    container = undefined;
    await show(prediction(), nmr);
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
    await show({ title: "T", sections: [withCaption, { kind: "text", title: "Notices", body: "n" }] } as unknown as PluginPanelReport, nmr);
    const afterFirst = reads;
    expect(afterFirst).toBeGreaterThan(0);
    await click(toggle("Notices"));
    await click(toggle("Notices"));
    expect(reads).toBe(afterFirst);
  });
});

describe("the count of bullet lines", () => {
  it("counts the bullet lines of a text, and says nothing when there are none", () => {
    expect(bulletCount("• a\n• b")).toBe(2);
    expect(bulletCount("Intro.\n• a\n• b\nclosing words")).toBe(2);
    expect(bulletCount("  • indented\n\n• b")).toBe(2);
    expect(bulletCount("Just words. • not at the start of a line")).toBeUndefined();
    expect(bulletCount("")).toBeUndefined();
  });
});

describe("the compact shifts table", () => {
  it("lets the browser size the columns: no fixed widths, and no rule of the compact table breaks inside words", async () => {
    const columns = ["Nucleus", "δ (ppm)", "Method", "Equiv.", "Mult. (est.)", "J est. (Hz)", "± σ (ppm)", "Confidence", "Atoms", "Environment"];
    const rows = [
      ["¹H", "-220.50", "Rule", "100", "dd", "—", "—", "medium", "0, 1", "long atom names wrap"],
      ["¹³C", "128.00", "GNN", "1", "s", "—", "—", "high", "2", ""]
    ];
    await show({ title: "NMR Prediction", sections: [figure("1H"), figure("13C"), { kind: "table", title: "Predicted shifts", columns, rows }] } as PluginPanelReport, nmr);
    const table = container!.querySelector<HTMLElement>(".nmr-shifts-table")!;
    expect(table.querySelector("colgroup, col")).toBeNull();
    expect(table.querySelector("[style*='width']")).toBeNull();
    const body = [...table.querySelectorAll<HTMLTableRowElement>("tbody tr")][0]!;
    expect([...body.cells].map((cell) => cell.className.replace(/\s*is-\w+/g, "").trim())).toEqual(["", "nmr-shift-value", "nmr-shift-atoms", "", "nmr-shift-split", "nmr-tier"]);
    // The scrolling wrapper holds the table alone; the button and the full table stay outside it.
    const scroll = container!.querySelector(".nmr-shifts-scroll")!;
    expect(scroll.contains(table)).toBe(true);
    expect(scroll.querySelector(".nmr-more, .nmr-shifts-full")).toBeNull();
    expect(container!.querySelector(".nmr-more")!.closest(".nmr-shifts-scroll")).toBeNull();
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../App.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (selector: string) => css.slice(css.indexOf(`\n${selector} {`) + 1).split("}")[0]!;
    expect(rule(".nmr-shifts-table")).toContain("width: 100%");
    expect(rule(".nmr-shifts-table")).not.toContain("table-layout");
    expect(rule(".nmr-shifts-table")).toContain("font-size: 11px");
    expect(rule(".nmr-shifts-scroll")).toContain("overflow-x: auto");
    const cells = rule(".nmr-shifts-table th,\n.nmr-shifts-table td");
    expect(cells).toContain("var(--cd-space-4) var(--cd-space-3) var(--cd-space-4) 0");
    expect(cells).toContain("white-space: nowrap");
    expect(cells).not.toContain("anywhere");
    const tableCss = css.split("\n}").filter((block) => /nmr-shift|nmr-tier/.test(block.split("{")[0]!)).join("\n}");
    expect(tableCss).not.toMatch(/overflow-wrap:\s*anywhere|word-break:\s*(break-all|break-word)|table-layout:\s*fixed/);
  });

  const names = () => ({ elementOf: () => undefined, hydrogensOf: () => undefined });
  const columns = ["Nucleus", "δ (ppm)", "Method", "Equiv.", "Mult. (est.)", "J est. (Hz)", "± σ (ppm)", "Confidence", "Atoms", "Environment"];
  const row = (shift: string, confidence: string) => ["¹H", shift, "Rule", "1", "s", "—", "—", confidence, "0", ""];

  it("marks a row as an estimate when its shift starts with the estimate sign", () => {
    const compact = compactShifts(columns, [row("≈7.20", "high")], names, "1H");
    expect(compact!.rows[0]).toMatchObject({ shift: "7.20", estimated: true });
  });

  it.each(["est. · low", "estimated · low", " est. · low", "  estimated · low"])("marks a row as an estimate when its confidence starts with %j", (confidence) => {
    const compact = compactShifts(columns, [row("7.20", confidence)], names, "1H");
    expect(compact!.rows[0]).toMatchObject({ shift: "7.20", estimated: true });
  });

  it("reads the tier of a confidence with a leading space as it does without one", () => {
    expect(compactShifts(columns, [row("7.20", " est. · low")], names, "1H")!.rows[0]).toMatchObject({ tier: "rough", confidence: "rough" });
  });

  it("keeps a shift whole with its est. mark, and a confidence and the headings on one line", async () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../App.css"), "utf8");
    const rule = (selector: string) => css.slice(css.indexOf(`\n${selector} {`) + 1).split("}")[0]!;
    expect(rule(".nmr-shifts-table th")).toContain("word-break: keep-all");
    expect(css).toMatch(/@container \(max-width: 400px\) \{[^}]*\.nmr-shift-value,[^}]*\.nmr-shift-split \{\s*white-space: normal/);
    const rows = [["¹H", "-162.76", "Rule", "1", "s", "—", "—", "est. · low", "0", ""], ["¹H", "7.20", "Rule", "1", "s", "—", "—", "unrecognizedtier", "1", ""]];
    await show({ title: "NMR Prediction", sections: [figure("1H"), { kind: "table", title: "Predicted shifts", columns, rows }] } as PluginPanelReport, nmr);
    const cells = [...container!.querySelectorAll(".nmr-shifts-table tbody td")];
    // The mark follows the number after a no-break space, so a shift never parts from it.
    const value = container!.querySelector(".nmr-shift-value")!;
    expect(value.querySelector("strong")!.textContent).toBe("-162.76");
    expect(value.querySelector(".nmr-shift-est")!.textContent).toBe("\u00a0est.");
    expect(cells.some((cell) => cell.textContent === "unrecognizedtier")).toBe(true);
  });
});
