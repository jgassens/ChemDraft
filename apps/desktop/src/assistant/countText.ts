/** "1 molecule", "2 molecules": a count with its noun in the right number. */
export function countNoun(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * The non-zero counts joined for a sentence: "1 molecule and 1 text object", "2 molecules". A part whose
 * count is 0 is left out rather than said ("0 text objects"); all zero gives "".
 */
export function countList(parts: ReadonlyArray<readonly [count: number, one: string, many?: string]>): string {
  const said = parts.filter(([count]) => count !== 0).map(([count, one, many]) => countNoun(count, one, many));
  return said.length <= 1 ? said.join("") : `${said.slice(0, -1).join(", ")} and ${said.at(-1)}`;
}
