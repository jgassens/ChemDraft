## New: editing in 3D

You can now edit a molecule directly in its 3D model with the main toolbar.

Known problems, with fixes planned for the next nightlies:

- **Delete can remove too much.** After you drag a bond from a flat molecule onto a 3D one, pressing Delete with no atom highlighted can remove the whole molecule. Undo brings it back.
- **Delete sometimes does nothing.** While a molecule you edited in 3D is selected, Delete does not work on an atom of a flat drawing or on an arrow. Use the Eraser instead.
- **An edit can get lost.** If you click another molecule while a 3D edit is still running, that edit is lost without a message. Make it again.
- **Some zinc shapes are wrong.** Zinc held by a large ligand such as EDTA can open with bonds that are much too short, or not open at all. Treat every zinc shape as an estimate.
