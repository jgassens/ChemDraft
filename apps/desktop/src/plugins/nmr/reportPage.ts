import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginPanelReport } from "@chemdraft/plugin-api";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";

import { PluginReportRenderer } from "../PluginReportRenderer";
import { NMR_PREDICTOR_PLUGIN_ID } from "../pluginReportWording";

/** A report on a page for tests. jsdom lays nothing out, so the page gives each element the size a test names. */
export class ReportPage {
  readonly container = document.body.appendChild(document.createElement("div"));
  private readonly root: Root = createRoot(this.container);
  /** Width of every box. */
  width = 380;
  /** Heights by selector, for the parts whose height the figure measures. */
  heights: Record<string, number> = {};
  /** Inner height of the Full size view. */
  screen = 0;
  private readonly observers = new Set<() => void>();

  constructor() {
    const page = this;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const width = Number(this.getAttribute("width")) || page.width;
      const height = Number(this.getAttribute("height")) || (Object.entries(page.heights).find(([selector]) => this.matches(selector))?.[1] ?? 0);
      return { left: 0, top: 0, right: width, bottom: height, width, height } as DOMRect;
    });
    vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
      return this.matches(".lf-modal") ? page.screen : 0;
    });
    vi.stubGlobal("ResizeObserver", class {
      private readonly targets = new Set<Element>();
      private readonly report: () => void;
      constructor(callback: ResizeObserverCallback) {
        this.report = () => callback([...this.targets].map((target) => ({ target, contentRect: { width: page.width } }) as unknown as ResizeObserverEntry), this as unknown as ResizeObserver);
        page.observers.add(this.report);
      }
      observe(target: Element): void { this.targets.add(target); }
      unobserve(target: Element): void { this.targets.delete(target); }
      disconnect(): void { page.observers.delete(this.report); }
    });
  }

  show(report: PluginPanelReport, props: Record<string, unknown> = {}): void {
    act(() => this.root.render(createElement(PluginReportRenderer, { report, pluginId: NMR_PREDICTOR_PLUGIN_ID, ...props } as never)));
  }

  /** Every observer looks again, as after a resize. */
  resized(): void {
    act(() => { for (const report of [...this.observers]) report(); });
  }

  close(): void {
    act(() => this.root.unmount());
    this.container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }

  /** Looks in Full size first, where it is open. */
  find<T extends Element = HTMLElement>(selector: string): T | null {
    return document.querySelector<T>(`.lf-modal ${selector}`) ?? this.container.querySelector<T>(selector);
  }

  press(name: string): void {
    const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === name || candidate.getAttribute("aria-label") === name)!;
    act(() => { button.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  }

  choose(label: string, value: string): void {
    const select = this.find<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
}

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../App.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of every rule with exactly this selector, outside @media and @supports. */
export function cssRules(selector: string): string[] {
  return css.split("}").filter((rule) => rule.split("{").length === 2 && rule.split("{")[0]!.trim() === selector).map((rule) => rule.split("{")[1]!);
}
