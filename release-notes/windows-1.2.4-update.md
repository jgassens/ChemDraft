# ChemDraft 1.2.4

ChemDraft 1.2.4 fixes floating toolbars at larger Windows Text sizes, keeps stereochemistry in pasted 3D MOL structures, and refuses edits that would quietly change a molecule's chemistry.

- Floating toolbars, flyouts and tooltips now fit when Windows Text size or display scale is above 100%, except toolbars after a live Text size change.
- Pasting a 3D MOL keeps its wedges and E/Z where the file encodes them, and refuses what it cannot verify.
- Move, rotate, Clean Up and similar commands refuse to change an element, charge, bond or stereocenter.
- Pasted MOL text keeps radicals and stated hydrogen counts.
- Fusing a benzene onto a bond leaves unrelated rings elsewhere in the molecule unchanged.
- Undo and Redo name the right action on the status line, and wait while a drag is held.

Full release notes: https://github.com/jgassens/ChemDraft/releases/tag/v1.2.4
