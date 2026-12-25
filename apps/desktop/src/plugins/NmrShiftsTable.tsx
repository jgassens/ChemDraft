import { useId, useState, type ReactNode } from "react";
import type { PluginPanelSection } from "@chemdraft/plugin-api";

import { compactShifts, type AtomNames } from "./nmrShiftRows";

type TableSection = Extract<PluginPanelSection, { kind: "table" }>;

/**
 * The Shifts section's table: a compact one that fits a narrow window, with the plugin's table as it is
 * behind "More columns", so that method, J, sigma, environment and the comparison stay reachable in full.
 * The plugin's table is always in the page (hidden while not asked for), and a table without the expected
 * columns is shown as it is.
 */
export function NmrShiftsTable({ section, names, fallbackNucleus, renderTable }: {
  section: TableSection;
  names: AtomNames;
  fallbackNucleus: string | undefined;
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
        <thead>
          <tr>
            {compact.showNucleus ? <th scope="col">Nucleus</th> : null}
            <th scope="col">δ (ppm)</th>
            <th scope="col" title="Atom index as the plugin numbers atoms, from zero. A hydrogen count is written only where the report states it.">Atoms</th>
            <th scope="col">Count</th>
            <th scope="col">Split</th>
            <th scope="col">Confidence</th>
          </tr>
        </thead>
        <tbody>
          {compact.rows.map((row, index) => (
            <tr key={index}>
              {compact.showNucleus ? <td>{row.nucleus}</td> : null}
              <td className={`nmr-shift-value${row.estimated ? " is-estimated" : ""}`}>
                <strong>{row.shift}</strong>{row.estimated ? <span className="nmr-shift-est"> est.</span> : null}
              </td>
              <td>{row.atoms}</td>
              <td>{row.count}</td>
              <td>{row.split}</td>
              <td className={`nmr-tier is-${row.tier}`}>{row.confidence}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="nmr-more" aria-expanded={more} aria-controls={fullId} onClick={() => setMore((open) => !open)}>
        {more ? "Fewer columns" : "More columns"}
      </button>
      <div id={fullId} className="nmr-shifts-full" hidden={!more}>{renderTable(section)}</div>
    </div>
  );
}
