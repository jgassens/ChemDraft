# ChemDraft 1.2.3

ChemDraft 1.2.3 lets you drop pictures onto the canvas, shows R/S and E/Z in the right-click menu, moves charge marks with their atoms, and keeps hydrogen counts stated in CDXML and CDX files. It also adds zoom controls, tidies floating toolbars and text boxes, and moves to one keyboard shortcut set. Plugin authors get machine-readable refusal reasons (plugin API 0.1.27).

## What's new

- **Drop pictures on the canvas.** Drag PNG, JPEG, GIF, WebP or SVG files onto a document to insert them as pictures, all in one Undo step. A picture larger than most of the page is scaled to fit it. Most JPEGs keep their own image data, drawn upright, with location and other photo metadata removed; CMYK JPEGs are converted to PNG, and very large ones are re-encoded smaller. SVG files are cleaned of scripts, animation and outside links before they are inserted. Other formats, files over 20 MB, and drops of more than 50 pictures or 200 MB are refused, and the status line names each file that was not inserted. Pictures appear in PDF, SVG and image exports.
- **R/S and E/Z in the right-click menu.** Right-clicking on or near a stereocenter or a stereo double bond shows its R/S or E/Z at the top of the menu. The row is read-only and appears only for a defined descriptor.
- **Charge marks follow their atom.** When you move, rotate, flip or resize atoms, drag or nudge part of a molecule, or use Clean Up, 2D relayout, Spin 3D or bond-length scaling, each charge or radical mark moves with its atom and keeps its distance from it. A mark turns only when its molecule turns or mirrors as a whole. A mark whose atom did not move stays put. A Ketcher edit that adds, removes or rearranges atoms of a molecule with charge or radical marks is refused with a message: remove the marks first, or edit on the canvas.
- **Stated hydrogen counts.** A hydrogen count in a CDXML or CDX file that differs from the one ChemDraft works out is now kept as written, and the atom shows the red (!) badge. Before, the count was replaced, so an O stated with no hydrogens opened as OH. The label, formula, mass and SMILES follow the stated count. Typing a different label on the atom, or changing its element, charge, isotope, radicals or bonds, drops it. A stated count on an atom that cannot carry hydrogens of its own (H, D, T, *, labels such as A or R1, or abbreviations such as OMe) is kept and flagged. Typing a label over a ring atom is refused, with a reason, when dropping its stated count would leave the ring with no valid structure or move its hydrogen to another atom.
- **Rotate a molecule by a typed angle.** Right-click one whole molecule and choose Rotate molecule… to enter an exact angle. The rotation keeps charges, isotopes, stereo and bond geometry, and is one Undo step named "Rotate molecule".
- **Zoom controls.** The Main toolbar has a Document Zoom widget: Zoom Out, a percentage menu and Zoom In. If you customized the Main toolbar before, add it from Customize Toolbar. The View menu now has Zoom In, Zoom Out and Actual Size. Zoom In and Zoom Out keep their existing keys; Actual Size has no default key. Zooming from the toolbar, the menu or the keys keeps the page in view.
- **Floating toolbars.** The empty title row is gone. Each floating toolbar has a narrow grip rail on the left, with its close control at the top. Right-click a toolbar for Customize Toolbar… (on Main) and Hide Toolbar; a right-click on a button does not press it. Toolbars with a fixed set of controls, such as Rings, now fit their contents.
- **One keyboard shortcut set.** ChemDraft now has one built-in shortcut set. The second set and the places to choose it, in Preferences and the guided tour, are gone. If you used it, you move to the standard set and keep every key you customized. A one-time message on the status line says so.
- **Type an element as an atom.** A Text-tool box that holds only an element symbol, with or without a charge (Zn, Zn2+, Fe3+, Cl-, Na+), becomes a one-atom molecule when you finish it, so you can bond to it. It is part of the same Undo step. Formatted text stays text. Typing such a label over an existing atom sets that element and that charge.
- **Double bond lines.** Pressing 2 over a double bond, or clicking it with the Double Bond tool, again moves its second line: left, center, right. Clean Up keeps the side you chose.
- **Structure from Name in its own window.** The Name to Structure prompt now opens in its own window instead of over the canvas. It stays tied to the tab it was opened from: on another tab, Insert is off and the status line says which tab to switch back to.
- **NMR predictor 0.4.0** is offered in the plugin updater. The update shows its new permission to load its bundled model before it installs.

## Fixes

- **Repeated ids in .chemdraft files.** A file in which two objects on one page, or two atoms or bonds in one molecule, share an id now opens with the repeats renumbered and a warning. The document opens with unsaved changes; save it to keep the fix.
- **CDXML Save As.** Straight reaction arrows keep their arrowhead size, captions keep their fonts, position, box and justification, circular arrows stay arcs, and lone pairs attached to an atom stay attached. A malformed atom position in a CDXML file is now reported on open instead of being dropped silently.
- **Formatting imported captions.** Selecting a whole caption imported from CDXML and choosing bold, italic, underline, a font or a size now changes all of its text.
- **Lone hydrogen atoms.** A lone H, D or T with no bonds is now one atom with an unpaired electron: formula H, SMILES [H]. A file saved by an earlier version is updated on open when its stored data is ChemDraft's own; otherwise the stored data is kept and a warning says so.
- **Pasting atom-mapped SMILES.** A SMILES with atom-map numbers, such as [CH3:1][OH:2], was refused. It now pastes without the map numbers, and the status line says they were removed. Copying or exporting a molecule whose stored source has maps warns that they are dropped.
- **Ring double bonds.** A ring double bond no longer ends up drawn outside its ring after import, Spin 3D, Clean Up or a drag. A double bond shared by two fused rings may point into either ring.
- **Spin 3D.** If the molecule changed while Spin 3D was open, for example by Clean Up, clicking outside now ends the session instead of refusing every click. Charge, radical and lone-pair marks stay beside their own atoms through Spin 3D. A molecule selected together with its marks can now be spun or rotated by angle, and typing + over an atom of a selected molecule keeps the molecule selected.
- **3D Workspace.** Porphyrins and similar rings open flat instead of bent. The status line explains that atoms you pull relax back to a nearby shape when you let go.
- **Charge key over an atom.** Hovering an atom and pressing + now charges the atom on keyboards where + is Shift+=, instead of picking the Positive Charge tool.
- **Text boxes.** The caret, selection and drawn text now share one layout, so the caret stays in place after a line wraps, typing over part of a selection no longer clears the box, and an auto-width box no longer grows and shrinks as you type. Double-click selects the word under the pointer. With nothing selected, the subscript and superscript buttons apply to what you type next and show whether they are on. Undo and Redo inside the text keep its formatting. Long runs of spaces wrap inside the box, and a resized box wraps with the current font.
- **Reaction arrow labels** wrap at 8.5 bond lengths and never split a number from its unit (80 °C, 2.0 equiv) or a reagent from its amount in parentheses.
- **Right-click menus.** The object under the pointer now chooses the menu, including inside a selection frame or under a selected molecule's handle. With nothing selected, the menu key and Shift+F10 open the page menu. The menu stays on screen near the bottom and right edges and within the monitor under the pointer. If the stereo reading takes too long, the ordinary menu opens.
- **Typed rotate and stretch values.** The angle box takes digits, Enter and Esc without running shortcuts, and an unfinished entry no longer changes the drawing. A tab whose entry was canceled after a save now asks to save when you close it.
- **Valence badge.** The red (!) badge no longer covers the atom's label, charge or a nearby mark, at any zoom.
- **New orbitals** are sized from the document's bond length instead of a fixed size. Orbitals already drawn keep their size.
- **Handles past the page edge.** Resize and rotate handles stay visible when an object reaches past the page edge, and a turned object is kept on the page by its drawn outline.
- **Status line.** With rulers on, the status line no longer sits over the vertical ruler, and it has a background where it crosses the page.
- **TIFF export** keeps a transparent background, and the Export dialog says so.
- **Toolbars after a dialog.** A toolbar you dragged partly off the screen stays where you put it when a dialog closes. Fixed toolbars fit their contents even if the first resize does not take, including after a monitor or scale change. Scrollbars inside the inspector no longer drag its window.
- **Plugin panels** can no longer minimize, maximize or close the document window.
- **Plugin prompts and input methods.** While a plugin prompt is composing text in an input method, clicks on the canvas wait, and the prompt shows "Finishing input…".
- **Guided tour.** The tour reuses its practice tab after Undo empties it.

## For plugin authors

- **Plugin API 0.1.27: refusal reasons.** A refused `applyPatch`, `insertTable` or request write may now carry `reason`, a stable identifier, and `details`. The first reason is `hydrogen_count_unrepresentable`: a write that would store a hydrogen count on an atom that cannot carry one (H, D, T, *, generic labels, abbreviations) is refused. Plugins built against older APIs get the same code and message without the new fields. See docs/plugin-architecture/AUTHORING.md.
- **Writes follow the object, not just its id.** The host binds each selected or inserted object to the object itself. If its id is freed and reused by a paste, an undo or another insert, writes to it are refused; if the object moves to another page, writes follow it.
- **Text prompts.** `dialogs.promptText` opens in its own window in the desktop app. Very long initial values may be cut and very long answers cannot be submitted; AUTHORING.md gives the byte limits.
- **Panels** can no longer send window or tab commands.
- **CLI and MCP.** A plugin listed in the trust file may declare `model.load` to read model files inside its own directory. `model.download` stays refused.

## Thanks

Thank you to the people who sent in changes for this release:

- @miguelagaspar: Rotate molecule by a typed angle in the right-click menu, centred zoom controls on the Main toolbar, text boxes that rewrap when you resize them, and several palette fixes.
- @Ziqi1107: TIFF exports that keep a transparent background.
- @menega: CDXML Save As keeping arrowhead sizes, caption layout and attached lone pairs.
- @nithishag20: the close button on Windows palettes.
- @Kohulan: ending a Spin 3D session cleanly when it can no longer flatten.

## Known limitations

- Typing a label with hydrogens and a charge, such as NH3+, over a charged atom such as O- keeps the old charge, so the atom shows "NH3 +-". Retype the label in two steps, or set the charge with the charge tool. A fix is planned for 1.2.4.
- Holding Ctrl and using the mouse wheel to zoom keeps the spot under the pointer in place only from about 130% zoom up. A fix is planned for 1.2.4.
- Pictures saved in CDX or CDXML are kept only in ChemDraft's embedded data. Other programs that open the file do not show them, and a file saved without the embedded data loses them; a warning says so.
- Embedded objects in CDX and CDXML files, such as pictures, and spectra are not imported. ChemDraft shows a warning when you open such a file.
- Documents imported from CDX/CDXML and saved in 1.2 or later need ChemDraft 1.2 or later to reopen. If you delete a member atom from an imported repeat unit, the saved document requires ChemDraft 1.2.1 or later to reopen.
- In a document with a non-black foreground color, uncolored text reopens as black rather than the default text color from a CDX saved without embedded ChemDraft data. Saving with the embedded data keeps it exactly.
- CDX and CDXML keep one color per rectangle. When fill and outline differ, ChemDraft keeps the fill unless it is white or the page color, in which case it keeps the outline. A warning appears when a color cannot be saved.
- If you open a file while ChemDraft is asking whether to save before quitting and then choose Don't Save, that file may not open. Open it again after relaunching.
- An equilibrium arrow you edited to a single open head can reopen as a retrosynthesis arrow from a CDX or CDXML file saved without embedded ChemDraft data if you changed the Creation program field in the Export dialog.

## Windows

Everything above applies. Keyboard preferences are in Preferences (File menu, Ctrl+,). The zoom items are in the document window's View menu.

The close control on a floating toolbar is a small × at the top of its grip rail. A toolbar's right-click menu opens only while ChemDraft is the active app, so it never pulls ChemDraft in front of another program.

A toolbar's first-ever position no longer covers the document window's menu bar.

There are now three installers. The per-user installer is the usual download and updates as before. The all-users installer is for managed machines: it installs for every account under Program Files, always asks for administrator rights, and updates from its own feed, so it never updates into a per-user copy. The offline all-users installer also carries WebView2, for PCs without internet access.

The installers now quote the program path in the .chemdraft open command. Uninstalling removes ChemDraft's own .chemdraft association and keeps one another program set; .cdxml is never touched.

Download the Windows x64 installer and run it to install or update ChemDraft.
