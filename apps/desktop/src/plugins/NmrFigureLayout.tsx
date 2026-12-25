import { Fragment, type ReactNode, type Ref } from "react";

import { WIDTH_PROBE_CLASS } from "./linkedFigureWidth";
import type { NmrFigureShape } from "./nmrFigureWidth";

/**
 * The layout of one figure in the NMR Prediction window: one white box with, from the top, the nucleus
 * menu and the three actions on one line, the "Predicted" line, the spectrum, the bar, the structure
 * and the confidence key. Narrow, they stand in one column, the bar between spectrum and structure
 * under a thin line. Wide, the spectrum and its bar are on the left and the structure on the right. In Full
 * size the figure is as tall as the screen; the spectrum takes what the other parts leave (`useFigureParts`).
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
  /** What floats over the layout without moving it: the export list and the short confirmations. */
  floating: ReactNode;
  /** What failed, in the flow under the "Predicted" line, so that it never covers a shift label. */
  problems: ReactNode;
  /** The parts of the "Predicted" line (`predictedLineParts`). */
  predicted: readonly string[];
  /** Stands in that line's place while the spectrum on the screen is not the one the menu names (`switchingLine`). */
  switching: string | undefined;
  /** The Reset button, while the spectrum is zoomed. */
  reset: ReactNode;
  spectrumBoxRef: Ref<HTMLDivElement>;
  spectrum: ReactNode;
  /** The light lines directly under the spectrum: which trace is which, ranges stated nowhere else. */
  notes: ReactNode;
  bar: ReactNode;
  structureBoxRef: Ref<HTMLDivElement>;
  /** The structure's drawing; undefined for a figure without one. */
  structure: ReactNode | undefined;
  hasStructure: boolean;
  confidenceKey: ReactNode;
  /** The figure's own title. */
  label: string | undefined;
  /** The title says more than the menu does ("(CF3 only)"), so it is a visible line. */
  showLabel: boolean;
}

export function NmrFigureLayout(props: NmrFigureLayoutProps) {
  const { shape } = props;
  return (
    <div ref={props.rootRef} className={`lf-root nmr-figure${props.fullscreen ? " is-fullscreen" : ""}`}
      data-wide={shape.wide ? "true" : "false"} data-tight={shape.tight ? "true" : "false"}>
      {props.label && !props.showLabel ? <h4 className="visually-hidden">{props.label}</h4> : null}
      <div className="nmr-top">
        <div className="nmr-top-row">
          <div className="nmr-menu-slot">{props.menu}</div>
          <div className="nmr-actions">{props.actions}</div>
        </div>
        <div className="nmr-predicted-row">
          <p className={`nmr-predicted${props.switching ? " is-switching" : ""}`}>
            {/* While another line stands here this one keeps its place, unseen, so nothing moves. */}
            <span className="nmr-predicted-line" aria-hidden={props.switching ? true : undefined}>
              {props.predicted.map((part, index) => (
                <Fragment key={index}>{index > 0 ? " " : null}<span className="nmr-predicted-part">{part}</span></Fragment>
              ))}
            </span>
            {props.switching ? <span className="nmr-switching">{props.switching}</span> : null}
          </p>
          <div className="nmr-reset-slot">{props.reset}</div>
        </div>
        {props.label && props.showLabel ? <h4 className="nmr-figure-title">{props.label}</h4> : null}
        {props.problems}
        <div className="nmr-floating">{props.floating}</div>
      </div>
      <div className={`nmr-body${props.hasStructure ? " has-structure" : ""}`}>
        <div className="nmr-plot">
          <div ref={props.spectrumBoxRef} className="nmr-spectrum-box">
            <div className={WIDTH_PROBE_CLASS} aria-hidden="true" />
            {props.spectrum}
          </div>
          <div className="nmr-under">
            {props.notes}
            {props.bar}
          </div>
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
      </div>
    </div>
  );
}
