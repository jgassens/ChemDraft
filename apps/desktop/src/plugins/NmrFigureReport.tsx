import { useId, useMemo, type ReactNode } from "react";
import type { PluginPanelSection } from "@chemdraft/plugin-api";

import { LinkedFigureView } from "./LinkedFigureView";
import { NmrShiftsTable } from "./NmrShiftsTable";
import type { HydrogenCounts } from "./nmrDocumentHydrogens";
import { certainHydrogenCounts } from "./nmrHydrogens";
import type { NmrBlock, NmrFold, NmrReportPlan } from "./nmrReportPlan";
import type { AtomNames } from "./nmrShiftRows";
import type { SpectrumComparisonMode } from "./spectrumExport";
import type { HostLinkedFigureStructure } from "./types";

/**
 * A figure report of the NMR prediction plugin in the NMR Prediction window's look: one white box per
 * figure (nucleus menu, actions, spectrum, bar, structure, confidence key), then one light gray box
 * holding the sections, all closed at first. The arrangement comes from `planNmrReport`; the state of
 * each heading (which is open) belongs to the renderer above, so a rerun does not close what was opened.
 */
export function NmrFigureReport({
  plan, openKeys, onToggle, nucleusMenu, hydrogens, comparisonChoice, onComparisonChange, renderSection
}: {
  plan: NmrReportPlan;
  openKeys: ReadonlySet<string>;
  onToggle: (key: string) => void;
  /** The nucleus menu; it stands in the top row of the figure when the report has one figure. */
  nucleusMenu: ReactNode | undefined;
  /** The hydrogens the document's own molecule has on the atoms of the one figure ([atom index, count]). */
  hydrogens: HydrogenCounts | undefined;
  comparisonChoice: SpectrumComparisonMode | undefined;
  onComparisonChange: (mode: SpectrumComparisonMode) => void;
  /** Draws a section of the plugin's report as the page always has; `hideTitle` where a heading of ours is above it. */
  renderSection: (section: PluginPanelSection, hideTitle: boolean) => ReactNode;
}) {
  const sole = plan.figures.length === 1;
  // What the atoms of the shifts table are called: from the structure of the figures, and the hydrogens a ¹H figure states.
  const names = useMemo<AtomNames>(() => {
    const structures: HostLinkedFigureStructure[] = plan.figures.flatMap(({ section }) => (section.structure ? [section.structure as HostLinkedFigureStructure] : []));
    const elements = new Map(structures.flatMap((structure) => structure.atoms.map((atom) => [atom.index, atom.element] as const)).reverse());
    const hydrogens = new Map<number, number>();
    for (const { section } of plan.figures) {
      for (const [atom, count] of certainHydrogenCounts(section.spectrum, section.structure as HostLinkedFigureStructure | undefined)) hydrogens.set(atom, count);
    }
    return { elementOf: (index) => elements.get(index), hydrogensOf: (index) => hydrogens.get(index) };
  }, [plan.figures]);
  // By value: every message of the document window brings an equal list anew, which must not lay the structure out again.
  const hydrogenKey = sole && hydrogens ? JSON.stringify(hydrogens) : undefined;
  const hydrogenCounts = useMemo(() => (hydrogenKey === undefined ? undefined : new Map(JSON.parse(hydrogenKey) as [number, number][])), [hydrogenKey]);
  const fallbackNucleus = sole ? plan.figures[0]!.section.spectrum.nucleus : undefined;
  const renderBlock = (block: NmrBlock, index: number): ReactNode => {
    if (block.kind === "shifts") {
      return (
        <NmrShiftsTable key={index} section={block.section} names={names} fallbackNucleus={fallbackNucleus}
          renderTable={(table) => renderSection(table, false)} />
      );
    }
    const body = block.kind === "text"
      ? <p className="nmr-block-text">{block.text}</p>
      : renderSection(block.section, true);
    return (
      <div key={index} className="nmr-block">
        {block.heading ? <h5 className="nmr-block-title">{block.heading}</h5> : null}
        {body}
      </div>
    );
  };
  return (
    <div className="plugin-report nmr-window">
      {plan.figures.map(({ key, section, omitted }) => (
        <section key={key} className="nmr-box nmr-figure-box">
          <LinkedFigureView
            spectrum={section.spectrum} structure={section.structure}
            look={{ ...(sole && nucleusMenu !== undefined ? { menu: nucleusMenu } : {}), ...(section.title ? { title: section.title } : {}) }}
            {...(comparisonChoice !== undefined ? { defaultComparisonMode: comparisonChoice } : {})}
            onComparisonChange={onComparisonChange}
            {...(hydrogenCounts ? { hydrogenCounts } : {})}
          />
          {omitted ? <p className="nmr-figure-note">{omitted}</p> : null}
        </section>
      ))}
      {plan.controls.map((section, index) => (
        <div key={section.kind === "prompt" || section.kind === "actions" ? `ctl:${section.id}` : `idx:${index}`} className="nmr-box nmr-controls">
          {renderSection(section, false)}
        </div>
      ))}
      {plan.folds.length > 0 ? (
        <div className="nmr-box nmr-sections">
          {plan.folds.map((fold) => (
            <Fold key={fold.key} fold={fold} open={openKeys.has(fold.key)} onToggle={() => onToggle(fold.key)} renderBlock={renderBlock} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** A heading that opens and closes its section. The heading stays a heading; the button inside it is
 * what takes focus, so Enter and Space work as on any button and a screen reader hears open or closed.
 * A closed section stays in the page, hidden, so it is still there when printed. */
function Fold({ fold, open, onToggle, renderBlock }: {
  fold: NmrFold;
  open: boolean;
  onToggle: () => void;
  renderBlock: (block: NmrBlock, index: number) => ReactNode;
}) {
  const bodyId = useId();
  return (
    <section className={`nmr-fold${open ? " is-open" : ""}`}>
      <h4 className="nmr-fold-heading">
        <button type="button" className="nmr-fold-toggle" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
          <span className="nmr-fold-chevron" aria-hidden="true" />
          <span className="nmr-fold-title">{fold.title}</span>
          {fold.aside !== undefined ? <span className="nmr-fold-aside">{fold.aside}</span> : null}
        </button>
      </h4>
      <div id={bodyId} className="nmr-fold-body" hidden={!open}>{fold.blocks.map(renderBlock)}</div>
    </section>
  );
}
