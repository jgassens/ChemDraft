import { useId, type RefObject } from "react";

import { formatNucleus } from "./LinkedFigureSpectrum";
import { NmrSelect } from "./NmrSelect";
import type { NucleusChoice } from "./nmr/useNucleusChoice";

export type { NucleusChoiceResult } from "./nmr/useNucleusChoice";

/**
 * The nucleus menu of the NMR Prediction window, in the top row of its figure: a native list box labelled
 * "Nucleus" for assistive technology, large and bold ("¹H NMR"), with a busy sign inside its own box while a
 * switch runs. What it does is in `useNucleusChoice`; this only draws it.
 *
 * It never disables itself and never remounts, so a second choice is always possible and the focus stays on
 * it through a switch.
 */
export function NucleusMenu({ choice, selectRef }: { choice: NucleusChoice; selectRef?: RefObject<HTMLSelectElement | null> }) {
  const id = useId();
  const { view } = choice;
  return (
    <div className="nucleus-menu" data-testid="nucleus-menu">
      <label className="nucleus-menu-label visually-hidden" htmlFor={id}>Nucleus</label>
      <span className={`nucleus-menu-box${view.busy ? " is-busy" : ""}`}>
        <NmrSelect variant="menu" id={id} ref={selectRef} className="nucleus-menu-select" value={choice.shown}
          onPointerDown={choice.onPointerDown} onKeyDown={choice.onKeyDown} onBlur={choice.onBlur} onChange={choice.onChange}>
          {view.options.map((option) => <option key={option} value={option}>{`${formatNucleus(option)} NMR`}</option>)}
        </NmrSelect>
        {/* The live region is always there, so its text is announced when it appears. */}
        <span className="nucleus-menu-busy" role="status">
          {view.busy ? (
            <>
              <span className="nucleus-menu-spinner" aria-hidden="true" />
              <span className="visually-hidden">{`Predicting ${formatNucleus(view.selected)} shifts…`}</span>
            </>
          ) : null}
        </span>
      </span>
    </div>
  );
}

/** Why a switch failed: in the flow under the "Predicted" line, so that it covers nothing, with its whole text in
 * reach (a long one scrolls by itself) and a button that closes it. */
export function NucleusProblem({ text, onClose }: { text: string; onClose: () => void }) {
  return (
    <div className="nmr-problem">
      <p className="nmr-problem-text" role="alert" tabIndex={0}>{text}</p>
      <button type="button" className="nmr-btn nmr-problem-close" aria-label="Close the message" onClick={onClose}>Close</button>
    </div>
  );
}
