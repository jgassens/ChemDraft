import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";

import { formatNucleus } from "./LinkedFigureSpectrum";
import { NmrSelect } from "./NmrSelect";
import type { NucleusSwitchView, SwitchNucleus } from "./nucleusSwitchView";

const RAISED_DIGITS = "⁰¹²³⁴⁵⁶⁷⁸⁹";

/** A nucleus with its mass number raised: ¹H, ¹³C, ¹⁹F, ³¹P. */
export function nucleusName(nucleus: string): string {
  const formatted = formatNucleus(nucleus);
  if (formatted !== nucleus) return formatted;
  return nucleus.replace(/^\d+/, (digits) => [...digits].map((digit) => RAISED_DIGITS[Number(digit)]).join(""));
}

export type NucleusChoiceResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

export interface NucleusMenuProps {
  view: NucleusSwitchView;
  /** Asks for the nucleus. May answer whether it started; a refusal is shown beside the menu. */
  onSelect: (nucleus: SwitchNucleus) => Promise<NucleusChoiceResult | void> | void;
  /** Wait before an arrow key's change is sent, so stepping through the list sends only where it stops. */
  keyboardDelayMs?: number;
  /**
   * "title" is the menu in the top row of the NMR Prediction window's figure: large and bold, with the word
   * "Nucleus" kept for assistive technology, the busy sign inside the menu's own box and the failure of a
   * switch floating over the figure, so that neither moves the spectrum. "plain" is the menu above a
   * report that has no figure yet.
   */
  variant?: "plain" | "title";
}

/** How long the menu shows a choice the document window has not yet confirmed. */
const UNCONFIRMED_CHOICE_MS = 4000;
const KEYBOARD_DELAY_MS = 400;
/** Keys that move a closed list box (and type-ahead); Enter, Tab, Escape and Space are not among them. */
const STEPPING_KEYS = /^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|[A-Za-z0-9])$/;

/**
 * The nucleus menu of the NMR Prediction window: a native list box labelled "Nucleus", a busy sign
 * while a switch runs, and the reason when one failed. It holds no chemistry and no window knowledge:
 * everything comes in as props, so the window's look can change without touching it.
 *
 * It never disables itself and never remounts, so a second choice is always possible and the focus
 * stays on it through a switch. A change made with the arrow keys of a closed list box is sent after
 * a short pause (or at once on Enter or when focus leaves), never at every step.
 */
export function NucleusMenu({ view, onSelect, keyboardDelayMs = KEYBOARD_DELAY_MS, variant = "plain" }: NucleusMenuProps) {
  const id = useId();
  const [choice, setChoice] = useState<SwitchNucleus | undefined>();
  const [refusal, setRefusal] = useState<string | undefined>();
  const keyboardRef = useRef(false);
  const delayRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const staleRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wantedRef = useRef<SwitchNucleus | undefined>(undefined);
  const viewRef = useRef(view);
  viewRef.current = view;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  // What the document window reports replaces what was chosen here.
  useEffect(() => {
    if (delayRef.current === undefined) setChoice(undefined);
  }, [view.selected, view.busy, view.error]);

  useEffect(() => () => {
    if (delayRef.current !== undefined) clearTimeout(delayRef.current);
    if (staleRef.current !== undefined) clearTimeout(staleRef.current);
  }, []);

  const send = useCallback((nucleus: SwitchNucleus) => {
    if (delayRef.current !== undefined) {
      clearTimeout(delayRef.current);
      delayRef.current = undefined;
    }
    wantedRef.current = undefined;
    setRefusal(undefined);
    if (staleRef.current !== undefined) clearTimeout(staleRef.current);
    staleRef.current = setTimeout(() => {
      staleRef.current = undefined;
      if (delayRef.current === undefined) setChoice(undefined);
    }, UNCONFIRMED_CHOICE_MS);
    const forget = () => {
      if (staleRef.current !== undefined) clearTimeout(staleRef.current);
      staleRef.current = undefined;
      setChoice(undefined);
    };
    let answer: Promise<NucleusChoiceResult | void>;
    try {
      answer = Promise.resolve(onSelectRef.current(nucleus));
    } catch (error) {
      answer = Promise.reject(error);
    }
    answer
      .then((result) => {
        if (result && !result.ok) {
          setRefusal(result.message);
          forget();
        } else if (viewRef.current.selected === nucleus && !viewRef.current.busy) {
          forget();
        }
      }, () => {
        setRefusal("ChemDraft could not receive this choice; try again.");
        forget();
      });
  }, []);

  const flush = useCallback(() => {
    if (wantedRef.current !== undefined) send(wantedRef.current);
  }, [send]);

  const shown = choice ?? view.selected;
  const busyName = nucleusName(view.selected);
  const problem = refusal ?? view.error;

  const selectProps = {
    id,
    className: "nucleus-menu-select",
    value: shown,
    onPointerDown: () => { keyboardRef.current = false; },
    onKeyDown: (event: KeyboardEvent<HTMLSelectElement>) => {
      if (event.key === "Enter") flush();
      else if (STEPPING_KEYS.test(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey) keyboardRef.current = true;
    },
    onBlur: flush,
    onChange: (event: ChangeEvent<HTMLSelectElement>) => {
      const nucleus = event.target.value as SwitchNucleus;
      setChoice(nucleus);
      if (!keyboardRef.current) {
        send(nucleus);
        return;
      }
      wantedRef.current = nucleus;
      if (delayRef.current !== undefined) clearTimeout(delayRef.current);
      delayRef.current = setTimeout(() => {
        delayRef.current = undefined;
        flush();
      }, keyboardDelayMs);
    }
  };
  // In the figure's top row the menu is the title of the spectrum, so it says "¹H NMR".
  const options = view.options.map((option) => (
    <option key={option} value={option}>{variant === "title" ? `${nucleusName(option)} NMR` : nucleusName(option)}</option>
  ));
  const busy = (
    // The live region is always there, so its text is announced when it appears.
    <span className="nucleus-menu-busy" role="status">
      {view.busy ? (
        <>
          <span className="nucleus-menu-spinner" aria-hidden="true" />
          <span className="visually-hidden">{`Predicting ${busyName} shifts…`}</span>
        </>
      ) : null}
    </span>
  );
  if (variant === "title") {
    return (
      <div className="nucleus-menu is-title" data-testid="nucleus-menu">
        <label className="nucleus-menu-label visually-hidden" htmlFor={id}>Nucleus</label>
        <span className={`nucleus-menu-box${view.busy ? " is-busy" : ""}`}>
          <NmrSelect variant="menu" {...selectProps}>{options}</NmrSelect>
          {busy}
        </span>
        {problem ? <p className="nucleus-menu-error" role="alert">{problem}</p> : null}
      </div>
    );
  }
  return (
    <div className="nucleus-menu" data-testid="nucleus-menu">
      <label className="nucleus-menu-label" htmlFor={id}>Nucleus</label>
      <select {...selectProps}>{options}</select>
      {busy}
      {problem ? <p className="nucleus-menu-error" role="alert">{problem}</p> : null}
    </div>
  );
}
