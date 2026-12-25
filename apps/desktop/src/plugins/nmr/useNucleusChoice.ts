import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";

import type { NucleusSwitchView, SwitchNucleus } from "../nucleusSwitchView";

export type NucleusChoiceResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

/** What the nucleus menu of a panel works with. */
export interface NucleusSwitchProps {
  view: NucleusSwitchView;
  /** Asks for the nucleus. May answer whether it started; a refusal is shown under the "Predicted" line. */
  onSelect: (nucleus: SwitchNucleus) => Promise<NucleusChoiceResult | void> | void;
  /** Names the report on the screen, by value or identity. When it changes, a choice still waiting, for the arrow keys to
   * rest or for its answer, is dropped: it was made for the report before. */
  reportKey?: unknown;
  /** Wait before an arrow key's change is sent, so stepping through the list sends only where it stops. */
  keyboardDelayMs?: number;
}

/** The state of the menu, for the menu itself, the "Predicted" line and the failure line. */
export interface NucleusChoice {
  view: NucleusSwitchView;
  /** The nucleus the menu names: the one chosen, the one being predicted, or the one on the screen. */
  shown: SwitchNucleus;
  /** Why a choice failed, until the reader closes it, chooses again, or something newer happens. */
  problem: string | undefined;
  dismissProblem: () => void;
  onPointerDown: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLSelectElement>) => void;
  onBlur: () => void;
  onChange: (event: ChangeEvent<HTMLSelectElement>) => void;
}

/** How long the menu shows a choice the document window has not yet confirmed. */
const UNCONFIRMED_CHOICE_MS = 4000;
const KEYBOARD_DELAY_MS = 400;
/** Keys that move a closed list box (and type-ahead); Enter, Tab, Escape and Space are not among them. */
const STEPPING_KEYS = /^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|[A-Za-z0-9])$/;
const NOT_RECEIVED = "ChemDraft could not receive this choice; try again.";

/** A choice sent to the document window. */
interface SentChoice {
  nucleus: SwitchNucleus;
  /** The document window took it. */
  accepted: boolean;
  /** The document window's view has named it, so an answer that comes later says nothing new. */
  confirmed: boolean;
}

/**
 * The behavior of the nucleus menu. It holds no chemistry and no window knowledge: everything comes in as
 * props. A change made with the arrow keys of a closed list box is sent after a short pause (or at once on
 * Enter or when focus leaves), never at every step. Only the newest choice counts: the answer to an earlier
 * one, however late, changes nothing.
 */
export function useNucleusChoice(props: NucleusSwitchProps | undefined): NucleusChoice | undefined {
  const [choice, setChoice] = useState<SwitchNucleus | undefined>();
  const [refusal, setRefusal] = useState<string | undefined>();
  const [errorClosed, setErrorClosed] = useState(false);
  const keyboardRef = useRef(false);
  const delayRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const staleRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wantedRef = useRef<SwitchNucleus | undefined>(undefined);
  const sentRef = useRef<SentChoice | undefined>(undefined);
  const newestRef = useRef<SentChoice | undefined>(undefined);
  const propsRef = useRef(props);
  propsRef.current = props;

  const dropWaiting = useCallback((): void => {
    if (delayRef.current !== undefined) clearTimeout(delayRef.current);
    delayRef.current = undefined;
    wantedRef.current = undefined;
  }, []);
  /** The sent choice is over; the menu shows the view again, unless a newer choice waits. */
  const settle = useCallback((): void => {
    if (staleRef.current !== undefined) clearTimeout(staleRef.current);
    staleRef.current = undefined;
    sentRef.current = undefined;
    if (wantedRef.current === undefined) setChoice(undefined);
  }, []);

  const view = props?.view;
  // What the document window reports replaces what was chosen here, and what failed before it. News about an earlier
  // choice leaves a newer one alone that the document window has not answered yet.
  useLayoutEffect(() => {
    setRefusal(undefined);
    setErrorClosed(false);
    const sent = sentRef.current;
    if (sent && view?.selected === sent.nucleus) sent.confirmed = true;
    if (!sent || sent.accepted || sent.confirmed) settle();
  }, [view?.selected, view?.busy, view?.error, view?.errorNumber, settle]);

  const reportKey = props?.reportKey;
  useLayoutEffect(() => {
    dropWaiting();
    // Nothing of a choice made on the report before is left: not its nucleus, and no late answer's error.
    newestRef.current = undefined;
    settle();
    setRefusal(undefined);
  }, [reportKey, dropWaiting, settle]);

  useEffect(() => () => {
    if (delayRef.current !== undefined) clearTimeout(delayRef.current);
    if (staleRef.current !== undefined) clearTimeout(staleRef.current);
  }, []);

  const send = useCallback((nucleus: SwitchNucleus) => {
    dropWaiting();
    const sent: SentChoice = { nucleus, accepted: false, confirmed: false };
    sentRef.current = sent;
    newestRef.current = sent;
    setRefusal(undefined);
    setErrorClosed(true);
    if (staleRef.current !== undefined) clearTimeout(staleRef.current);
    staleRef.current = setTimeout(settle, UNCONFIRMED_CHOICE_MS);
    let answer: Promise<NucleusChoiceResult | void>;
    try {
      answer = Promise.resolve(propsRef.current?.onSelect(nucleus));
    } catch (error) {
      answer = Promise.reject(error);
    }
    const refuse = (message: string): void => {
      // A newer choice, sent or still waiting for the keys to rest, is what the menu is about now; and a choice the
      // document window has already shown was taken, whatever its answer says.
      if (newestRef.current !== sent || wantedRef.current !== undefined || sent.confirmed) return;
      setRefusal(message);
      settle();
    };
    answer.then((result) => {
      if (result && !result.ok) refuse(result.message);
      else {
        sent.accepted = true;
        const now = propsRef.current?.view;
        if (sentRef.current === sent && now?.selected === nucleus && !now.busy) settle();
      }
    }, () => refuse(NOT_RECEIVED));
  }, [dropWaiting, settle]);

  const flush = useCallback(() => {
    if (wantedRef.current !== undefined) send(wantedRef.current);
  }, [send]);

  const dismissProblem = useCallback(() => {
    setRefusal(undefined);
    setErrorClosed(true);
  }, []);

  if (!view) return undefined;
  return {
    view,
    shown: choice ?? view.selected,
    problem: refusal ?? (errorClosed ? undefined : view.error),
    dismissProblem,
    onPointerDown: () => { keyboardRef.current = false; },
    onKeyDown: (event) => {
      if (event.key === "Enter") flush();
      else if (STEPPING_KEYS.test(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey) keyboardRef.current = true;
    },
    onBlur: flush,
    onChange: (event) => {
      const nucleus = event.target.value as SwitchNucleus;
      setChoice(nucleus);
      if (!keyboardRef.current) {
        send(nucleus);
        return;
      }
      dropWaiting();
      wantedRef.current = nucleus;
      delayRef.current = setTimeout(() => {
        delayRef.current = undefined;
        flush();
      }, props?.keyboardDelayMs ?? KEYBOARD_DELAY_MS);
    }
  };
}
