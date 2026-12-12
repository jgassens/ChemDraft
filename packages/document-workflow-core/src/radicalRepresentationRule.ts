// The d/f-block radical rule shared by every SMILES path, kept free of imports so that both
// radicalRepresentation.ts and moleculeSmiles.ts (which radicalRepresentation.ts imports) can use it.

/**
 * Whether an atomic number is a d- or f-block metal: a transition metal (groups 3 to 12), a
 * lanthanide or an actinide.
 */
export function isDOrFBlockMetal(atomicNumber: number): boolean {
  return (atomicNumber >= 21 && atomicNumber <= 30) || (atomicNumber >= 39 && atomicNumber <= 48) ||
    (atomicNumber >= 57 && atomicNumber <= 80) || (atomicNumber >= 89 && atomicNumber <= 112);
}

/**
 * The radical electrons ChemDraft draws on an atom RDKit reads with `radicals` unpaired electrons.
 * Owner ruling (2026-12-11): a d- or f-block metal atom or ion ([Cu], [Cu+2], [Fe+3], [Gd+3]) is never
 * a radical for drawing purposes. Its unpaired electrons are d or f electrons, on which chemists draw
 * no dots, so it is drawn closed-shell, with no dot, no refusal and no warning. Every SMILES path
 * (desktop paste, plugin structure building, the CLI and MCP) reads radicals through this rule, so
 * the radical guards apply only to main-group atoms.
 */
export function drawnRadicalCount(atomicNumber: number, radicals: number): number {
  return isDOrFBlockMetal(atomicNumber) ? 0 : radicals;
}
