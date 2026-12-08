import { OpenWarningsList } from "../../OpenWarningsList";
import {
  OPEN_WARNINGS_LIST_ID, type OpenWarningSelection, type OpenWarningsReport, describeOpenWarningTarget, openWarningsHeading
} from "../../openWarnings";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { ChemDraftDocument } from "@chemdraft/chem-core";

/** One list and focus boundary, with import findings before the latest save findings. */
export function FileWarningsList({ reports, document, onShow, onClose }: {
  reports: readonly OpenWarningsReport[];
  document: ChemDraftDocument;
  onShow: (selection: OpenWarningSelection, label: string) => void;
  onClose: () => void;
}) {
  if (reports.length === 1) {
    return <OpenWarningsList report={reports[0]!} document={document} onShow={onShow} onClose={onClose} />;
  }
  const heading = reports.map(openWarningsHeading).join("; ");
  const keepFocus = (event: ReactMouseEvent) => event.preventDefault();
  return (
    <div id={OPEN_WARNINGS_LIST_ID} className="open-warnings-list" data-open-warnings-list role="dialog" aria-label={heading}>
      <div className="open-warnings-header">
        <h2 className="open-warnings-heading">Open and save warnings</h2>
        <button type="button" className="open-warnings-close" aria-label="Close the warnings list" onMouseDown={keepFocus} onClick={onClose}>
          ×
        </button>
      </div>
      <div className="open-warnings-items">
        {reports.map((report, reportIndex) => (
          <section key={reportIndex} aria-label={openWarningsHeading(report)}>
            <div className="open-warnings-header">
              <h3 className="open-warnings-heading">{openWarningsHeading(report)}</h3>
            </div>
            <ol className="open-warnings-items">
              {report.warnings.map((warning, index) => {
                const target = describeOpenWarningTarget(document, warning);
                const selection = target.selection;
                return (
                  <li key={index} className="open-warnings-item" data-open-warning-row data-warning-code={warning.code}>
                    <p className="open-warnings-message">{warning.message}</p>
                    <div className="open-warnings-meta">
                      <span className={target.missing ? "open-warnings-target missing" : "open-warnings-target"} data-open-warning-target>
                        {target.label}
                      </span>
                      <code className="open-warnings-code">{warning.code}</code>
                      {selection ? (
                        <button type="button" className="open-warnings-show" data-open-warning-show
                          onMouseDown={keepFocus} onClick={() => onShow(selection, target.label)}>
                          Show
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </div>
    </div>
  );
}
