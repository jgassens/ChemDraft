/**
 * The companion parameter pattern grammar, shared with the native host
 * (`apps/desktop/src-tauri/src/app_handoff/command_line.rs`, `supported_pattern`). Both sides accept
 * exactly the same patterns, and every accepted pattern means the same thing to JavaScript `RegExp`
 * (with the `u` flag) and to Rust `regex`. The shared fixture
 * `__fixtures__/companion-parameter-patterns.json` runs in both test suites.
 *
 * - Printable ASCII only, at most 200 characters.
 * - Literals: any printable ASCII character except `\ ^ $ . | ? * + ( ) [ ] { }`.
 * - Escapes: only `\` followed by one of `\ ^ $ . | ? * + ( ) [ ] { } /` (and `-` inside a class).
 *   No `\d`, `\w`, `\s`, `\b`, backreferences, or other escapes: their meaning differs.
 * - `.` (any character except a line terminator; the host spells it out so `\r`, U+2028 and U+2029
 *   are refused the same way on both sides), anchors `^` and `$`, alternation `|`.
 * - Groups `( … )` and `(?: … )`, never empty. A quantified group cannot contain a zero-width
 *   assertion, including in nested groups or alternatives. No lookaround, named groups or inline flags.
 * - Classes `[…]` and `[^…]`, never empty, holding literals, escapes and ascending ranges `a-z`. A
 *   literal `-` goes first or last; `[`, `&`, `~` and a later `^` are refused (Rust set syntax).
 * - Quantifiers `*`, `+`, `?`, `{n}`, `{n,}`, `{n,m}` (n ≤ m ≤ 1000), each optionally lazy (`?`), after
 *   a literal, escape, `.`, class or group. Never after an anchor or another quantifier.
 * - An expanded size of at most 1000, so the native automaton stays within its compile limit: each
 *   atom counts 1 (an anchor 0; `.` 2; a negated class 2 plus 1 for every 8 items in it, as it spans
 *   all of Unicode and each gap between its items adds automaton states), a group counts the sum of
 *   its alternatives, and a quantifier multiplies by its upper bound (or its lower bound plus one
 *   when unbounded). An item is a literal, an escape, a range or a literal `-`. The host computes the
 *   same size from the same text and refuses a pattern over the bound before compiling it; its
 *   1 MiB compile limit stays as a backstop.
 */
export const PluginCompanionPatternLimits = { characters: 200, count: 1000, size: 1000 } as const;

const syntaxEscapes = "\\^$.|?*+()[]{}/";
const metaCharacters = "\\^$.|?*+()[]{}";
const classRefused = "\\[]-^&~";
const quantifierPattern = /^\{([0-9]{1,4})(?:(,)([0-9]{1,4})?)?\}/u;

const quantifiedAssertion = "A quantified companion parameter group cannot contain a zero-width assertion.";

function parsePattern(pattern: string): number | typeof quantifiedAssertion | undefined {
  if (pattern.length > PluginCompanionPatternLimits.characters || !/^[\x20-\x7e]*$/u.test(pattern)) return undefined;
  let at = 0;
  let assertions = 0;
  let unsupportedAssertionEscape = false;
  let quantifiedGroupHasAssertion = false;

  const classAtom = (): string | undefined => {
    const character = pattern[at++];
    if (character === "\\") {
      const escaped = pattern[at++];
      return escaped !== undefined && (syntaxEscapes.includes(escaped) || escaped === "-") ? escaped : undefined;
    }
    return character !== undefined && !classRefused.includes(character) ? character : undefined;
  };

  // Returns undefined for an invalid class, else its size: 1, or for a negated class 2 plus 1 per 8 items.
  const characterClass = (): number | undefined => {
    const negated = pattern[at] === "^";
    if (negated) at++;
    let items = 0;
    for (;;) {
      const character = pattern[at];
      if (character === undefined) return undefined;
      if (character === "]") {
        at++;
        return items === 0 ? undefined : negated ? 2 + Math.floor(items / 8) : 1;
      }
      if (character === "-") {
        if (items > 0 && pattern[at + 1] !== "]") return undefined;
        at++;
        items++;
        continue;
      }
      const start = classAtom();
      if (start === undefined) return undefined;
      items++;
      if (pattern[at] === "-" && pattern[at + 1] !== "]") {
        at++;
        const end = classAtom();
        if (end === undefined || end < start) return undefined;
      }
    }
  };

  // Returns null without a quantifier, undefined for an invalid one, or the size factor.
  const quantifier = (): number | null | undefined => {
    const character = pattern[at];
    let factor: number;
    if (character === "*" || character === "?") {
      at++;
      factor = 1;
    } else if (character === "+") {
      at++;
      factor = 2;
    } else if (character === "{") {
      const match = quantifierPattern.exec(pattern.slice(at));
      if (!match) return undefined;
      const min = Number(match[1]);
      const max = match[3] === undefined ? undefined : Number(match[3]);
      const limit = PluginCompanionPatternLimits.count;
      if (min > limit || (max !== undefined && (max > limit || max < min))) return undefined;
      at += match[0].length;
      factor = match[2] === undefined ? min : max ?? min + 1;
    } else {
      return null;
    }
    if (pattern[at] === "?") at++;
    return Math.max(factor, 1);
  };

  const sequence = (): number | undefined => {
    let total = 0;
    let items = 0;
    while (at < pattern.length && pattern[at] !== "|" && pattern[at] !== ")") {
      const character = pattern[at++];
      const assertionsBefore = assertions;
      let size = 1;
      let quantifiable = true;
      if (character === "^" || character === "$") {
        assertions++;
        size = 0;
        quantifiable = false;
      } else if (character === "\\") {
        const escaped = pattern[at++];
        if (escaped !== undefined && "bBAz".includes(escaped)) {
          // Defer this refusal until an enclosing group has had its quantifier checked.
          assertions++;
          unsupportedAssertionEscape = true;
          quantifiable = false;
        } else if (escaped === undefined || !syntaxEscapes.includes(escaped)) return undefined;
      } else if (character === ".") {
        size = 2;
      } else if (character === "[") {
        const classSize = characterClass();
        if (classSize === undefined) return undefined;
        size = classSize;
      } else if (character === "(") {
        if (pattern.startsWith("?:", at)) at += 2;
        else if (pattern[at] === "?") return undefined;
        const inner = alternation();
        if (inner === undefined || pattern[at] !== ")") return undefined;
        at++;
        size = inner;
      } else if (metaCharacters.includes(character)) {
        return undefined;
      }
      const factor = quantifier();
      if (factor === undefined || (factor !== null && !quantifiable)) return undefined;
      if (character === "(" && factor !== null && assertions > assertionsBefore) {
        quantifiedGroupHasAssertion = true;
        return undefined;
      }
      total += size * (factor ?? 1);
      items++;
    }
    return items ? total : undefined;
  };

  const alternation = (): number | undefined => {
    let total = 0;
    for (;;) {
      const size = sequence();
      if (size === undefined) return undefined;
      total += size;
      if (pattern[at] !== "|") return total;
      at++;
    }
  };

  const size = alternation();
  if (quantifiedGroupHasAssertion) return quantifiedAssertion;
  if (unsupportedAssertionEscape) return undefined;
  return size !== undefined && at === pattern.length && size <= PluginCompanionPatternLimits.size ? size : undefined;
}

/** @internal Returns the specific group assertion error when this is the reason for refusal. */
export function companionPatternAssertionIssue(pattern: string): string | undefined {
  const result = parsePattern(pattern);
  return typeof result === "string" ? result : undefined;
}

/** @internal Returns the expanded size of a supported pattern, or undefined when it is refused. */
export function companionPatternSize(pattern: string): number | undefined {
  const result = parsePattern(pattern);
  return typeof result === "number" ? result : undefined;
}

/** Whether a companion parameter pattern stays inside the grammar both the SDK and the native host accept. */
export function isSupportedCompanionPattern(pattern: string): boolean {
  return companionPatternSize(pattern) !== undefined;
}
