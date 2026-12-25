/** The code of the decline each method that adds up atoms gives over a label not read as atoms. */
export const UNCOUNTED_GROUP_CODE = "structure.group_not_read";

/**
 * The one plain sentence that says which labels of a drawing are not read as atoms. Its own module, importing
 * nothing, so the app's status line and the engine's decline say the same words without the status line
 * loading the engine (`analysis.ts` reaches the pKa model).
 */
export function uncountedGroupSentence(labels: readonly string[]): string {
  const named = labels.length <= 2 ? labels.join(" and ") : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
  return `${named} ${labels.length === 1 ? "isn't" : "aren't"} read as atoms, so formula and mass can't be given.`;
}
