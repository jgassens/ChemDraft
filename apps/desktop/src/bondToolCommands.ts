/** Value-encoded drawing tool IDs; retain the released IDs for ordinary bond tools. */
export function bondDrawingToolCommandId(order: "single" | "double" | "triple", variant?: "either" | "dashed"): string {
  if (variant !== undefined) {
    if (order !== "double") throw new Error(`The ${variant} bond tool requires a double bond.`);
    return `tool.doubleBond:${variant}`;
  }
  return order === "single" ? "tool.bond" : `tool.${order}Bond`;
}

/** Words besides the title that find the Dative Bond tool and its hover key. */
export const dativeBondSearchTerms = ["coordinate", "coordination", "donor", "acceptor"] as const;
/** Words besides the title that find the Hydrogen Bond tool and its hover key. */
export const hydrogenBondSearchTerms = ["H-bond", "hbond"] as const;
