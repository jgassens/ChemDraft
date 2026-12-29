# ChemDraft 1.2.6

ChemDraft 1.2.6 adds 3D models that stay on the page. The new 3D Workshop turns a drawing into a model next to the flat drawing or in its place, and you can pull atoms and watch the molecule follow. Spin 3D gets the same atom pulling. Dative bonds, hydrogen bonds and a plain dashed bond are now three separate bonds with their own tools. The NMR window has a new look and a nucleus menu, and a copied spectrum pastes into ChemDraft as objects you can edit. A tilted molecule keeps its R/S when you save it as CDXML or CDX. Bonds now stop before atom labels. Linux is no longer a beta: it ships with this release and updates itself.

## What's new

- **3D Workshop.** Choose Structure ▸ 3D Workshop, or use its toolbar button, to turn the selected drawing into a 3D model that stays on the page. Drag an atom to pull it while the rest of the molecule follows. Choose 2D, 3D or Both from the settings window or from the molecule's right-click menu. Draw 3D View makes a flat drawing from the angle the model stands at. Models are saved with the document and appear in exported pictures and copies. The model never changes the chemistry of your drawing. If you change the drawing afterward, the model is marked out of date and a new one is offered. An older version of ChemDraft shows the flat drawing. ChemDraft shows the models again when it opens a CDXML file it saved; other programs show the flat drawing. The 3D Workshop replaces the Interactive 3D window. The look of the models is adapted from ReShiki, an open-source project (credit in the NOTICE file).
- **Pull atoms in Spin 3D.** Spin 3D now lets you drag an atom while the rest of the molecule follows.
- **Three kinds of dashed bond.** The Dative Bond tool draws a donor-to-acceptor bond as an arrow. The Hydrogen Bond tool draws a hydrogen bond; it takes no hydrogens away and does not join two molecules into one. The Dashed Bond tool now draws an ordinary single bond that only looks dashed. All three are saved in your files and in CDXML and come back when you reopen them. Dashed bonds in older drawings stay dative. A drawing that uses a hydrogen bond, a plain dashed bond or a double bond with one dashed line needs ChemDraft 1.2.6 or later to open.
- **More bond and arrow tools.** A double bond with only one line dashed, for transition states, is new. The half-headed arrow for single-electron steps is now named Half-Headed Arrow (Radical, One Electron), and searching for "fishhook" finds it.
- **A new NMR window.** Shift labels stand upright above the spectrum with thin lines to their peaks. Each shift shows its splitting such as (d) or (t), and rough values are drawn in red. A menu at the top switches between the nuclei the molecule has: 1H and 13C, and 19F or 31P when it contains F or P. The structure in the window keeps its wedges and hashes and the hydrogens of charged and isotope atoms. The observe frequency for 31P and 19F is now right.
- **Spectra paste as editable objects.** A copied NMR spectrum now pastes into ChemDraft as a group of curves, lines and text that you can edit. Other programs still receive a picture.
- **Tilted molecules keep their R/S.** A stereocenter drawn with a wedge keeps its R or S in saved CDXML and CDX files after you tilt the drawing, and a center with no wedge no longer gets an R or S that nobody drew. A molecule tilted with the X and Y tilt handle keeps the drawing from before the tilt, and its chemistry is read from that. A clickable (!) shows where the picture reads differently.
- **Bonds stop before atom labels.** The white outline around labels is gone. Every bond now ends before the letters and keeps a visible length, and charge signs sit beside their letter, clear of the bonds. This changes the look of every labeled molecule on screen and in SVG, PDF and PNG.
- **Files from other programs open at their own size.** Opening a CDXML or CDX file now applies the file's own bond length, line width, label font and size, and spacing as the document style. The ACS 1996 and RSC styles now use true sizes; they were too large. Drawings already saved keep the size they were drawn at.
- **Dative bonds in SMILES and Validate.** Copy As SMILES writes a dative bond as an arrow such as N->B, and ChemDraft reads its own copy back. This works for uncharged N, O, P, S and halogen donors giving to B, Al or a metal, one arrow per donor; other drawings keep the plain form with a warning. Validate now counts dative bonds right: ammonia-borane gives BH6N.
- **Hydrogen on P and S.** A hydrogen on phosphorus or sulfur is now drawn and counted. Old drawings show it when you open them, with the formula updated. A P or S that a file states with no hydrogen now shows one.
- **Clear Isotope.** Structure ▸ Clear Isotope removes an atom's isotope.
- **Image recognition.** The recognition engine now downloads a smaller model (about 190 MB instead of about 1.1 GB). Recognition no longer fails on figures with an abbreviation such as Me, Ph, OMe or CHO. Stereochemistry next to an expanded abbreviation is kept, and the review window says when stereo was dropped.
- **Smaller changes.** Pasting a MOL from a rich-text editor such as TextEdit or Writer now works. Changing a wedge to a double bond no longer draws it wrongly.
- **Larger plugin packages.** Plugin packages may now be up to 200 MiB.

## Fixes

- **Charge signs and labels.** Typed labels such as O-, S-, N+ and NH3+ are saved in CDXML and CDX with their sign. A charged group label that ends in a number, such as NMe3+ or CO2-, no longer draws the number raised with the sign, so it no longer reads as a bigger charge.
- **Drawing with bond tools.** A press anywhere on an atom's letters counts as a press on that atom, so a bond starts from the atom instead of a separate molecule that only looks joined. A ring closed with a drag released early, or a chain drawn over another molecule, no longer leaves an atom you cannot see.
- **Stereochemistry.** The right-click R/S letter and Copy As SMILES agree when a center has a wedge on one bond and a hash on its drawn hydrogen, also in rings of eight atoms and more. The R/S line reads a typed Pr or Ac as a group, not as an element. A flip removes every stored R or S that it reversed, so a saved file no longer gives the old letter.
- **CDXML and CDX files.** A turned arrow, line, oval or rectangle is saved with its turn (rectangles and ovals turned by an odd angle are saved upright, with one warning). Typed OH or NH2 on a carbon is saved so other programs keep the O or N. Groups typed as one label, such as CONH, keep their stereocenters, isotopes and charges, and are saved with the right R/S configuration and attachment order after Clean Up, a turn, a flip or a stretch. A typed OH is saved as an O and an H atom.
- **Copy and paste.** A SMILES pasted just before you change tabs is canceled with a message instead of landing in the other tab.
- **Settings.** A number typed in Drawn Structure Settings, or a color chosen there, no longer lands in the other tab when you change tabs, and Ctrl+Tab no longer applies a number you did not confirm.
- **Validate and the Inspector.** Validate takes isotopes and radicals from the drawn atoms. When a group label cannot be read, the Inspector names it and shows no mass instead of numbers that leave the group out.
- **Updating.** From 1.2.6 on, when you update from inside ChemDraft on Windows or Linux, your unsaved tabs come back after the restart whatever "Start with a fresh document" says, and an edit made just before the restart is saved. An edit in the very last instant can still be lost. On a Mac, the tabs come back once after any update to a different version. Updating from 1.2.5 differs; see the first limitation.

## For command-line and MCP users

- **Dative bonds.** A SMILES arrow such as `N->[Pt+2]` is drawn as an arrow from donor to acceptor.
- **Hydrogen bonds.** A hydrogen bond is left out of the formula, SMILES and other chemical answers; a dashed single bond counts as single.
- **Tilted molecules.** A molecule tilted in the app is drawn as on the page. Its SMILES and stereo counts come from the drawing before the tilt, with one `info` line, `export.written_from_flat_drawing`.

## Plugins

The ChemDraft Assistant plugin (beta) has a new version, 0.4.0, in **Plugins > Add or Remove Plugins**.

## Known limitations

- **After an update from 1.2.5.** If "Start with a fresh document" is on, ChemDraft brings your unsaved drawings back once after the update, with a message. Save the ones you want to keep when they reappear; the next start is blank again. Untouched blank tabs stay out.
- **3D Workshop.** It takes at most 999 atoms and 999 bonds. A typed group such as OMe, Ph or NHBoc is one labeled ball in the model; a group drawn out is part of the calculation. Atoms cannot be pulled in molecules with a metal. In some small rings and cages a pulled model goes back to its old shape. A new model still forming when you click away, change tab or quit is given up; the drawing is kept. A Save while a pulled atom is still settling, or while the Rotate box is open, can miss the 3D change made just before; the file holds the last finished state.
- **Typed groups.** Groups typed as a formula, such as CONH2, COCH3, OCH3 and CH2OH, count in the formula, but Copy As SMILES and exports write a placeholder (*) for them. Labels with brackets, such as N(CH3)2 and B(OH)2, count nothing and get a red ! mark. BF3, BCl3 and AlCl3 typed as one label are not read, and Clean Up is refused with an arrow to one; draw the bonds instead. Reading typed groups is planned for 1.2.7.
- **Labels hide bonds.** Beside a typed label such as N(CH3)2, a level bond is still hidden. A label flipped inside a chain, with iPr, nBu or sBu before an S or C, can look like Si, Sn or Cs. After a flip or a large tilt, the label text in a saved CDXML or CDX still reads CONH. Label placement is rebuilt in 1.2.7.
- **Clicking.** Only the middle of a group label such as CONH reacts to the pointer, so Backspace over its other letters can delete something else; Undo brings everything back. Clicking is rebuilt in 1.2.7.
- **Charges in old drawings.** In an old drawing a loose + close to a neutral N can charge the N after another molecule is moved. In 1.2.7 a charge sign will remember its atom. In a molecule opened from CDXML or CDX, a charged label you type still shows no sign; retyping O- as a label without a sign keeps the charge.
- **Dative bonds and hydrogen on P and S.** Other programs read ChemDraft's hydrogen bond in CDXML and CDX as a single bond. A phosphine or sulfide drawn on a metal with a plain bond counts one hydrogen too many in the Inspector; draw a dative arrow instead.
- **Tilting and R/S.** Typing X 0 and Y 0 does not always bring a tilted molecule back to its flat drawing after atoms were added or the molecule was turned. When two bonds of a center lie within a few degrees of a straight line, or a center with a wedge and a hashed hydrogen has bonds under about 25 degrees apart, the right-click R/S and the copied SMILES can differ or be wrong. A center with two wedges (or two hashes) can give two answers. A center with a wedge and a hashed H, exported tilted, can be read differently by other programs, with no (!).
- **Files in other programs.** A pasted spectrum saved as CDXML looks wrong in other programs that read the file without ChemDraft's own copy. Older ChemDraft versions read a typed O-, S-, N+ or NH3+ from a 1.2.6 CDX file as text, and other programs add hydrogens to a typed N+ with fewer than four bonds.
- **Typed numbers.** Saving while the mouse button is held on the page writes the old number. Digits typed right after you choose Rotate molecule can be lost. On Windows and Linux, opening a menu such as File keeps a typed number you did not confirm.
- **Clipboard.** Cutting a picture and pasting within about half a second can paste the old clipboard content.
- **Assistant setup.** For people who have neither Claude Code nor Codex, the Assistant's Setup can install one; ChemDraft 1.2.6 installs Claude Code 2.1.308 and Codex 0.163.0, versions from October 2026, and newer ones exist. With these versions newer AI models can be missing from the list, and we did not test whether they still work with today's models. If you install the current Claude Code or Codex yourself, ChemDraft uses your copy when it finds one that runs, so you are not limited by this; newer versions are planned for ChemDraft 1.2.7.

## Linux

Everything above applies.

**Linux is no longer a beta.** ChemDraft 1.2.6 for Linux is built from the same version as the Mac and Windows builds and ships in the same release, with no beta label. It is also the first Linux version that updates itself: ChemDraft offers new versions as it does on Mac and Windows. If you run an earlier Linux beta, such as the 1.2.4 or 1.2.5 packages, download 1.2.6 by hand once; later versions then arrive from inside ChemDraft.

**Which package.** The `.deb` is for Ubuntu 22.04 or later, Linux Mint 21 or later and Debian 12 or later: `sudo apt install ./ChemDraft_1.2.6_amd64.deb`. The AppImage is for other x86-64 distributions with glibc 2.35 or later: make it executable (`chmod +x`) and run it.

**Image recognition.** Linux has no recognition engine in this release.

**Double-click to open.** The `.deb` registers `.chemdraft`, `.cdxml` and `.cdx` files, so a double-click opens ChemDraft. The AppImage registers nothing by itself.

**First launch.** ChemDraft shows a one-time notice that your Linux setup was not tested. We tested Ubuntu 24.04 and Fedora 45 with KDE. If you find a problem, report it at https://github.com/jgassens/ChemDraft/issues.

**Linux fixes.** PNG export and Copy As PNG no longer leave out atom labels. On KDE, Ctrl+C then Ctrl+V pastes the molecule, not a picture, when a clipboard manager swaps in a picture-only copy, and a small helper keeps a copied molecule on the clipboard after ChemDraft quits. The right-click menu stays open when you let go of the mouse button.

Known limitations on Linux:

- Ctrl+Y does not bring typing back in a text box or atom label; use Ctrl+Shift+Z or Edit ▸ Redo. Ctrl+Z does nothing in Preferences; click the drawing first.
- After a click into a panel, what you type can go to another program. Click the page.
- A copied molecule stays on the clipboard after ChemDraft quits only if ChemDraft is the active window when you quit, and not under native Wayland.

Packages:

- `ChemDraft_1.2.6_amd64.deb`: Ubuntu 22.04 or later, Linux Mint 21 or later, Debian 12 or later. SHA-256 `4e7dfeb3dfa547e63f8a905fcf22919f66d55a3a053f091b0e261ab903677ff5`
- `ChemDraft_1.2.6_amd64.AppImage`: other x86-64 distributions with glibc 2.35 or later. SHA-256 `473495e759e5e785b94405e930264a1fd26dbc7067cc347fa07a22575c463466`
