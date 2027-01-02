/** What a drop that made its bond has to tell. The bond is always made; the status line says what came with it. */
export interface DropNote {
  /** `strained`: settled, but far from the usual lengths and angles. `unsettled`: no settled shape, the atoms stand where the start put them. */
  shape?: "strained" | "unsettled";
  /** Atoms that have more bonds now than their element can have, by id. */
  overfull?: readonly string[];
  /** Double bonds whose drawn side is gone: their new ring is too small to hold it, by id. */
  sidesGone?: readonly string[];
  /** Double bonds drawn as open (E or Z not stated) now, because the drawing can't show the model's side, by id. */
  opened?: readonly string[];
  /** Wedge, hashed or wavy bonds whose mark was taken away or turned over, by id. */
  marks?: readonly string[];
  /** Atoms whose stated center ends: the drawing states none of it now (two equal groups at it, or a ring that makes it alike on both sides), by id. The wedge stays. Not one whose own mark was taken off: that mark is under `marks`. */
  centersEnded?: readonly string[];
  /** Double bonds whose stated side ends: two equal groups at an end now, so that the bond can't be E or Z, by id. Not one opened, turned cis or drawn cis in a new small ring (`opened`, `sidesGone`). */
  sidesEnded?: readonly string[];
  /** Atoms that have more hydrogens now than before, by id: the flat drawing gives an atom one more when it takes its third (S) or fourth (P) bond; no other element's count rises. */
  hydrogens?: readonly string[];
}

export const noteOf = (result: object): DropNote | undefined => (result as { note?: DropNote }).note;
