import { useId, useMemo, useState, type ReactElement, type ReactNode } from "react";
import type { PluginPanelSection } from "@chemdraft/plugin-api";

import { LinkedFigureView } from "./LinkedFigureView";
import { NmrShiftsTable } from "./NmrShiftsTable";
import type { NucleusSwitchProps } from "./nmr/useNucleusChoice";
import type { HydrogenCounts } from "./nmrDocumentHydrogens";
import type { NmrBlock, NmrFold, NmrReportPlan } from "./nmrReportPlan";
import { atomNamesOf, splitNamesOfPeaks } from "./nmrShiftRows";
import type { SpectrumComparisonMode } from "./spectrumExport";
import type { DocumentBondStyle, NmrFigureHover } from "./types";

/**
 * A figure report of the NMR prediction plugin in the NMR Prediction window's look: one white box per
 * figure (nucleus menu, actions, spectrum, bar, structure, confidence key), then one light gray box
 * holding the sections, all closed at first. The arrangement comes from `planNmrReport`; the state of
 * each heading (which is open) belongs to the renderer above, so a rerun does not close what was opened.
 *
 * It gives the boxes back as one keyed list for the renderer's own report element. A prompt or actions section has
 * the same place in it (`controlBox`) as in a report of this plugin without a figure, so it keeps what was typed when
 * one replaces the other. Undefined where there is no plan.
 */
export function useNmrReportBoxes({
  plan, openKeys, onToggle, nucleusSwitch, hydrogens, bondStyles, comparisonChoice, onComparisonChange, renderSection
}: {
  plan: NmrReportPlan | undefined;
  openKeys: ReadonlySet<string>;
  onToggle: (key: string) => void;
  /** The nucleus menu; it stands in the top row of the figure when the report has one figure. */
  nucleusSwitch: NucleusSwitchProps | undefined;
  /** The hydrogens the document's own molecule has on the atoms of the one figure ([atom index, count]). */
  hydrogens: HydrogenCounts | undefined;
  /** Display stereo proven against the molecule this report was predicted from. */
  bondStyles: readonly DocumentBondStyle[] | undefined;
  comparisonChoice: SpectrumComparisonMode | undefined;
  onComparisonChange: (mode: SpectrumComparisonMode) => void;
  /** Draws a section of the plugin's report as the page always has; `hideTitle` where a heading of ours is above it. */
  renderSection: (section: PluginPanelSection, hideTitle: boolean) => ReactNode;
}): ReactElement[] | undefined {
  const sole = plan?.figures.length === 1;
  const [figureHover, setFigureHover] = useState<NmrFigureHover>({ figureKey: null, peakId: null, atomIndex: null });
  const [hoverPlan, setHoverPlan] = useState(plan);
  if (hoverPlan !== plan) {
    setHoverPlan(plan);
    setFigureHover({ figureKey: null, peakId: null, atomIndex: null });
  }
  const figures = useMemo(() => (plan?.figures ?? []).map(({ key, section }) => ({ key, ...section })), [plan]);
  // What the atoms of the shifts table are called, in the figure of each row's nucleus.
  const names = useMemo(() => atomNamesOf(figures), [figures]);
  // What each peak's label in a spectrum says of its splitting: what the Shifts table says, linked as its rows are.
  const splitNames = useMemo(() => {
    const tables = (plan?.folds ?? []).flatMap(({ blocks }) => blocks.flatMap((block) => (block.kind === "shifts" ? [block.section] : [])));
    return splitNamesOfPeaks(figures, tables, names, plan?.figures.length === 1 ? plan.figures[0]!.section.spectrum.nucleus : undefined);
  }, [plan, figures, names]);
  // By value: every message of the document window brings an equal list anew, which must not lay the structure out again.
  const hydrogenKey = sole && hydrogens ? JSON.stringify(hydrogens) : undefined;
  const entries = useMemo(() => (hydrogenKey === undefined ? undefined : JSON.parse(hydrogenKey) as [number, number, string?][]), [hydrogenKey]);
  const hydrogenCounts = useMemo(() => entries && new Map(entries.map(([index, count]) => [index, count] as const)), [entries]);
  // The text of each label the user typed, which the window writes as typed.
  const typedLabels = useMemo(() => entries && new Map(entries.flatMap(([index, , text]) => (text === undefined ? [] : [[index, text] as const]))), [entries]);
  if (!plan) return undefined;
  const fallbackNucleus = sole ? plan.figures[0]!.section.spectrum.nucleus : undefined;
  const renderBlock = (block: NmrBlock, index: number): ReactNode => {
    if (block.kind === "shifts") {
      return (
        <NmrShiftsTable key={index} section={block.section} names={names} fallbackNucleus={fallbackNucleus}
          figures={figures} hover={figureHover} onHover={setFigureHover}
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
  return [
    ...plan.figures.map(({ key, section, omitted, titleSaysMore, titleNote, ranges }) => (
      <section key={key} className="nmr-box nmr-figure-box">
        <LinkedFigureView
          spectrum={section.spectrum} structure={section.structure}
          look={{
            ...(sole && nucleusSwitch !== undefined ? { nucleusSwitch } : {}), ...(section.title ? { title: section.title } : {}),
            titleSaysMore, ...(titleNote ? { titleNote } : {}), ranges, shiftsNameMethods: plan.shiftsNameMethods
          }}
          {...(comparisonChoice !== undefined ? { defaultComparisonMode: comparisonChoice } : {})}
          onComparisonChange={onComparisonChange}
          {...(hydrogenCounts ? { hydrogenCounts } : {})}
          {...(typedLabels && typedLabels.size > 0 ? { typedLabels } : {})}
          {...(bondStyles ? { bondStyles } : {})}
          splitNames={splitNames.get(key)}
          figureKey={key} figureHover={figureHover} onFigureHover={setFigureHover}
        />
        {omitted ? <p className="nmr-figure-note">{omitted}</p> : null}
      </section>
    )),
    ...plan.controls.map((section, index) => controlBox(section, `idx:${index}`, "nmr-box nmr-controls", renderSection(section, false))),
    ...(plan.folds.length > 0 ? [
      <div key="folds" className="nmr-box nmr-sections">
        {plan.folds.map((fold) => (
          <Fold key={fold.key} fold={fold} open={openKeys.has(fold.key)} onToggle={() => onToggle(fold.key)} renderBlock={renderBlock} />
        ))}
      </div>
    ] : [])
  ];
}

/** The box around a section that is never folded. A prompt or actions section is named by its id, so it stays the same
 * element wherever it stands in the report. */
export function controlBox(section: PluginPanelSection, fallbackKey: string, className: string, content: ReactNode): ReactElement {
  return <div key={section.kind === "prompt" || section.kind === "actions" ? `ctl:${section.id}` : fallbackKey} className={className}>{content}</div>;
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
