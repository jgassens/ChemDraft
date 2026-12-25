import { useId, useState, type ReactNode } from "react";
import type { PluginPanelSection } from "@chemdraft/plugin-api";

import { compactShifts, peakIdForShiftRow, type AtomNames, type NamedFigure } from "./nmrShiftRows";
import type { NmrFigureHover } from "./types";

type TableSection = Extract<PluginPanelSection, { kind: "table" }>;

/**
 * The Shifts section's table: a compact one that fits a narrow window, with the plugin's table as it is
 * behind "More columns", so that method, J, sigma, environment and the comparison stay reachable in full.
 * The plugin's table is always in the page (hidden while not asked for), and a table without the expected
 * columns is shown as it is.
 */
export function NmrShiftsTable({ section, names, fallbackNucleus, figures, hover, onHover, renderTable }: {
  section: TableSection;
  names: AtomNames;
  fallbackNucleus: string | undefined;
  figures: readonly NamedFigure[];
  hover: NmrFigureHover;
  onHover: (hover: NmrFigureHover) => void;
  /** Draws the plugin's table as it is. */
  renderTable: (section: TableSection) => ReactNode;
}) {
  const [more, setMore] = useState(false);
  const fullId = useId();
  const compact = compactShifts(section.columns, section.rows, names, fallbackNucleus);
  if (!compact) return <>{renderTable(section)}</>;
  return (
    <div className="nmr-shifts">
      <table className="nmr-shifts-table">
        <colgroup>
          {compact.showNucleus ? <col style={{ width: 46 }} /> : null}
          <col style={{ width: 65 }} />
          <col />
          <col style={{ width: 36 }} />
          <col style={{ width: 28 }} />
          <col style={{ width: 49 }} />
        </colgroup>
        <thead>
          <tr>
            {compact.showNucleus ? <th scope="col">Nucleus</th> : null}
            <th scope="col">δ (ppm)</th>
            <th scope="col" title="Atom index as the plugin numbers atoms, from zero. A hydrogen count is written only where the report states it.">Atoms</th>
            <th scope="col">Count</th>
            <th scope="col">Split</th>
            <th scope="col" title="Confidence">Conf.</th>
          </tr>
        </thead>
        <tbody>
          {compact.rows.map((row, index) => {
            const peak = peakIdForShiftRow(figures, row.nucleus, row.atomIndices);
            const active = peak !== undefined && hover.figureKey === peak.figureKey && (hover.peakId === peak.peakId ||
              (hover.atomIndex !== null && row.atomIndices.includes(hover.atomIndex)));
            return (
              <tr key={index} className={active ? "is-active" : undefined} data-peak-id={peak?.peakId}
                style={active ? { background: "var(--cd-accent-soft)" } : undefined}
                onMouseEnter={peak ? () => onHover({ figureKey: peak.figureKey, peakId: peak.peakId, atomIndex: null }) : undefined}
                onMouseLeave={peak ? () => onHover({ figureKey: peak.figureKey, peakId: null, atomIndex: null }) : undefined}>
                {compact.showNucleus ? <td>{row.nucleus}</td> : null}
                <td className={`nmr-shift-value${row.estimated ? " is-estimated" : ""}`}>
                  <strong>{row.shift}</strong>{row.estimated ? <span className="nmr-shift-est"> est.</span> : null}
                </td>
                <td>{row.atoms}</td>
                <td>{row.count}</td>
                <td>{row.split}</td>
                <td className={`nmr-tier is-${row.tier}`}>{row.confidence}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <button type="button" className="nmr-more" aria-expanded={more} aria-controls={fullId} onClick={() => setMore((open) => !open)}>
        {more ? "Fewer columns" : "More columns"}
      </button>
      <div id={fullId} className="nmr-shifts-full" hidden={!more}>{renderTable(section)}</div>
    </div>
  );
}
