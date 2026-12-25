import { Fragment, type ReactNode, type Ref } from "react";

import { WIDTH_PROBE_CLASS } from "./linkedFigureWidth";
import type { NmrFigureShape } from "./nmrFigureWidth";

/**
 * The layout of one figure in the NMR Prediction window: one white box with, from the top, the nucleus
 * menu and the three actions on one line, the "Predicted" line, the spectrum, the bar, the structure
 * and the confidence key. Narrow, they stand in one column, the bar between spectrum and structure
 * under a thin line. Wide, the spectrum and its bar are on the left and the structure on the right.
 * Everything here is arrangement; `LinkedFigureView` owns the state and passes in each part.
 */
export interface NmrFigureLayoutProps {
  rootRef: Ref<HTMLDivElement>;
  shape: NmrFigureShape;
  fullscreen: boolean;
  /** The nucleus menu, or the nucleus name as text where there is no menu. */
  menu: ReactNode;
  /** Copy, Export and Full size. */
  actions: ReactNode;
  /** What floats over the layout without moving it: the export list, the status lines, the failure of a switch. */
  floating: ReactNode;
  /** The parts of the "Predicted" line (`predictedLineParts`). */
  predicted: readonly string[];
  /** The Reset button, while the spectrum is zoomed. */
  reset: ReactNode;
  spectrumBoxRef: Ref<HTMLDivElement>;
  spectrum: ReactNode;
  /** The light line that says which trace is which, while both are shown. */
  compareNote: ReactNode;
  bar: ReactNode;
  structureBoxRef: Ref<HTMLDivElement>;
  /** The structure's drawing; undefined for a figure without one. */
  structure: ReactNode | undefined;
  hasStructure: boolean;
  confidenceKey: ReactNode;
  /** The sentence about a structure that is left out. */
  note: ReactNode;
  label: string | undefined;
}

export function NmrFigureLayout(props: NmrFigureLayoutProps) {
  const { shape } = props;
  return (
    <div ref={props.rootRef} className={`lf-root nmr-figure${props.fullscreen ? " is-fullscreen" : ""}`}
      data-wide={shape.wide ? "true" : "false"} data-tight={shape.tight ? "true" : "false"}>
      {props.label ? <h4 className="visually-hidden">{props.label}</h4> : null}
      <div className="nmr-top">
        <div className="nmr-top-row">
          <div className="nmr-menu-slot">{props.menu}</div>
          <div className="nmr-actions">{props.actions}</div>
        </div>
        <div className="nmr-predicted-row">
          <p className="nmr-predicted">
            {props.predicted.map((part, index) => (
              <Fragment key={index}>{index > 0 ? " " : null}<span className="nmr-predicted-part">{part}</span></Fragment>
            ))}
          </p>
          <div className="nmr-reset-slot">{props.reset}</div>
        </div>
        {props.floating}
      </div>
      <div className={`nmr-body${props.hasStructure ? " has-structure" : ""}`}>
        <div className="nmr-plot">
          <div ref={props.spectrumBoxRef} className="nmr-spectrum-box">
            <div className={WIDTH_PROBE_CLASS} aria-hidden="true" />
            {props.spectrum}
          </div>
          {props.compareNote}
          {props.bar}
        </div>
        {props.hasStructure ? (
          <div className="nmr-side">
            <div ref={props.structureBoxRef} className="nmr-structure-box">
              <div className={WIDTH_PROBE_CLASS} aria-hidden="true" />
              {props.structure}
            </div>
            {props.confidenceKey}
          </div>
        ) : null}
        {props.note}
      </div>
    </div>
  );
}
