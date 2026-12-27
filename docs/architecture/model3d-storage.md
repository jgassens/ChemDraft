# 3D Workshop model storage

A 3D Workshop model is a 3D shape of a molecule that stays on the page. This page covers how it is
saved (`packages/chem-core/src/model3d.ts`, exported from `@chemdraft/chem-core`) and how the saved
model is [drawn on the page](#drawing-the-stored-model). The main window makes and edits one in
`apps/desktop/src/documentWindow/workshop3d/` through the live view in `apps/desktop/src/model3d/`.

## The record

The model lives in the molecule's open record `compatibility.unknown` under the key
`chemdraft.model3d.v1`. Its `kind` has the same value. It works like Spin 3D's
`chemdraft.spin3d.model.v1`. It adds no schema field, format version or minimum app version, so a
file holding it is still a plain 1.1.1 file (see
[native document compatibility](native-document-compatibility.md)).

| Field | Meaning |
| --- | --- |
| `graphSignature` | `model3dGraphSignature(molecule)` when the shape was made |
| `atoms` | Every atom of the shape, in order: `element` (an element symbol, or D or T), optional `formalCharge`, and either `id` (an atom of the drawing) or `parent` (the index of the atom it hangs from, for atoms the drawing has no atom of its own for: added hydrogens, and the heavy atoms a label such as OMe stands for) |
| `bonds` | `[index, index, order]`; the order is `single`, `double`, `triple`, `aromatic`, `hydrogen`, `dative` or `ionic` |
| `coords3d` | Flat `[x, y, z, ...]` in Å, right-handed, y up, z toward the viewer (as in Spin 3D), rounded to 4 decimals |
| `show` | `2d`, `3d` or `both` |
| `settings` | `style` (`ball-stick`, `stick`, `wireframe`, `space-filling`), `look` (`flat`, `glossy`), `hydrogens` (`all`, `polar`, `none`), `atomLabels` (`none`, `heteroatoms`, `all`), `depthFade` and `perspective` (0 to 1), `background` (`none`, `card`) |
| `view` | How the model sat on the drawing when stored: `rotation` quaternion `{w, x, y, z}` (any length but zero), `unitsPerAngstrom` (page units, positive), `offset` `{x, y}` in page units from the middle of the drawing to the middle of the model, and `drawnAt` |
| `engine` | Optional `{name, version?, forceField?}` |
| `updatedAt` | ISO 8601 date and time |

The middle of the drawing is the mean of the atoms' page positions (`model3dDrawingCenter`). It
stays on the same spot of the drawing however the drawing is turned, flipped or scaled.
`view.drawnAt` is one flat array `[x, y, ...]`: where each record atom with an `id` was drawn, in
record order, in page units (y down) from the middle of the drawing, rounded to 2 decimals.
`buildModel3dRecord` takes it from the molecule.

`view` and `drawnAt` are in the molecule's own frame: that of its atoms' stored positions, before the
object's `rotation` turns it on the page. For a tilted molecule they are in the drawing from before its
first tilt, moved to the middle of the present picture. The record reader and `moleculeBeforeTilt` live in
chem-core (`flatDrawing.ts`), below both the model and layout-engine; document-workflow-core re-exports them and
keeps only the export-warning wording. This gives the model, the page, the CLI and the MCP the same semantic
drawing without a second reader or another caller argument. With no `flatDrawing` record,
`moleculeBeforeTilt` returns the molecule itself, so saved signatures of untilted molecules keep their exact bytes.
`view.rotation` is the model's turn and `view.offset` its place as they would be with `rotation` at 0.
Drawing then adds that angle (clockwise on the page) to the model and moves its middle about the middle of the
object's frame. So code that stores a model for a turned molecule takes the object's turn back out of what it
shows on the page.

Functions: `buildModel3dRecord` signs the record against the drawing and returns a copy that shares
nothing with its input. It throws a `RangeError` rather than store a record it could not read back,
one that does not describe the drawing, one holding anything but plain objects, arrays, strings,
finite numbers, booleans and null (a key left undefined is dropped) or a cycle, or one for a drawing
with a bond of unknown order. `withModel3d` and `withoutModel3d` work
on a molecule. `attachModel3d` and `removeModel3d` work on a document, with one patch each. They
change nothing but the record. They leave the document as it is when the first object with the id
is not a molecule, because that is the object a patch would write. `parseModel3dRecord` checks a
record without a drawing. `readModel3d` returns one of these:

- `none`;
- `unreadable`, with a reason;
- `outdated`, with the model and a plain reason;
- `current`, with the model.

That model is the document's own record, not a copy, so its type is read-only all the way down.

Reading never throws and trusts nothing. It checks every field and enum, finite numbers, a nonzero
rotation, a nonempty signature, index ranges, duplicate and self bonds, a drawn atom named twice,
parent chains that end at a drawn atom without a cycle, and limits of 20,000 atoms and 40,000 bonds
before any loop over them. A record with an unknown style, look or other setting is unreadable and
is never guessed at. Unknown extra keys are kept, so a later version can add some. A reason quotes
at most 80 characters of a stored value.

## A record describes its drawing

A matching signature is not enough. The builder refuses, and a read of a record signed for the
drawing calls it unreadable (damaged), unless:

- every atom of the drawing has exactly one record atom with its id, and no record atom names
  another id;
- where the drawn atom is a plain element, element and formal charge agree (H, D and T count as one
  element). A label such as OMe or NH2, a typed group such as acetyl `Ac`, or a placeholder is only
  checked for being there;
- every chemical bond of the drawing joins the same two record atoms with the same order. A drawn
  aromatic bond may be stored as aromatic, single or double, and a drawn dative bond as dative or
  single;
- no record bond other than a hydrogen bond joins two drawn atoms that the drawing does not join.

Whoever makes a record writes the drawn bond orders, not an engine's aromatic ones. A ring drawn
with single and double bonds and stored as aromatic does not describe its drawing.

## Turning with the drawing

No command rewrites the record when the drawing is turned, flipped or scaled, and the molecule's
`transform` and `rotation` are not read. `model3dDrawingTurn(model, molecule)` fits `drawnAt` to
where the same atoms are now in `moleculeBeforeTilt(molecule)` (least squares over the shared ids) and returns
`{ rotation, scale }`. A tilt alone therefore gives no turn and factor 1. The model's page place comes from the
drawing's mean atom position and the object's current frame, so it follows the picture through single, partial and
group tilts. A whole-molecule move, page turn, flip or resize carries the flat drawing with it, so the fit carries the
model along by the same rule as for an untilted molecule:

- `rotation` is a unit quaternion in the view frame (y up, z toward the viewer). The model is shown
  with `rotation × view.rotation`: `view.rotation` acts first, then the drawing's turn.
- `scale` multiplies `view.unitsPerAngstrom` and `view.offset`.
- `offset` turns too: apply `rotation` to `(offset.x, -offset.y, 0)` and drop z.

A turned drawing gives that turn about the viewing axis. A drawing flipped as a whole gives a half
turn about an axis in the page (the drawing seen from behind), taken only when the mirrored fit is
clearly better. An unequal stretch gives the best single factor. For a tilted molecule, the flat drawing itself first
takes the geometric mean of the X and Y stretch factors (`sqrt(scaleX × scaleY)`) in both directions; the model is then
fitted to that drawing, so its factor need not equal the best single factor for the same stretch without a tilt. An
unmoved or only moved drawing,
fewer than two distinct positions, or a fit without meaning gives no turn and factor 1. Dragging an
atom of a three-atom drawing across the line of the other two rightly reads as a flip.

Code that stores a record again (to change a setting, say) must first apply this turn to the view it
read, since the builder takes `drawnAt` from the drawing as it is then.

## Drawing the stored model

`planPageSvgRender` (`packages/layout-engine/src/index.ts`) plans the model where it plans the
molecule, so the page and the SVG export show the same. `packages/layout-engine/src/storedModel3d.ts`
joins the record to the drawing code in `packages/layout-engine/src/model3d`:
`layoutStoredModel3d(molecule, record, paper)` gives the shapes and their bounds in page units.

- Only a `current` record is drawn. `show` picks the drawing (`2d`), the model (`3d`) or the drawing
  with the model over it (`both`). The model is one group on the molecule's layer, and the molecule's
  own opacity applies to it as a whole.
- An `outdated` or `unreadable` record is never drawn. The drawing is shown whatever `show` says, and
  the plan gets one warning for the molecule, `model3d-outdated` or `model3d-unreadable`.
- A readable record that cannot be drawn counts as unreadable, with the reason in the warning
  ([limits](#what-is-not-drawn)).
- The object's `rotation`, which `model3dDrawingTurn` does not read, turns the model with the
  drawing: its angle is added to the turn and the middle moves about the object's center. The shapes
  themselves are not rotated, so letters stay upright.
- With `3d`, the hidden drawing's bonds make no crossing and cut no other bond, and it has no hit
  targets. An electron mark that belongs to one of its atoms by the commit's own rule is left out. A
  mark that the rule gives to a shown molecule is drawn, even when it is linked to a hidden one; a
  mark linked to a hidden one that no atom claims is left out. A mechanism arrow anchored to a hidden
  atom ends on that atom of the model, and one anchored to a hidden mark moves that end as far as the
  mark's atom moved. Only the painted arrow's anchored ends move: stored control points stay. Its
  frame for selection (`documentObjectInteractionBounds`) follows the painted arrow, so it ends on the
  model too.
- Labels are separate halo and ink texts, with counts lowered and charges raised as plain characters, in the same
  base, subscript and superscript roles as the drawing (some programs ignore `paint-order`; superscript characters
  change font). With `3d`, the model label carries the full charge, including a hidden charge mark's. With `both`,
  it carries only the atom's own charge and the drawing's visible mark carries the rest.
  `modelInput`, exported from `storedModel3d.ts` and from the package index for the live view on its own branch, gives `layoutModel3D`
  an optional `label` and `neutral` per atom. A label naming several atoms (`OMe`, `Ph`, `NO2`, `CO2H`) or one
  the grammar cannot expand (`R1`, `X`, `OD`, `CD3`, unrecognized text) appears on its stand-in even
  when `atomLabels` is `none`. A spelled label whose stated hydrogens are not all in the record was overfilled and
  takes the same honest stand-in. Its text and direction come from the drawing's own label placement, so the record
  does not store them. A known group's stand-in keeps the attachment element's color. An unknown one is told apart by form, not
  color, since every color belongs to some element: in ball-and-stick and space-filling its ball is hollow (filled
  with the paper's or card's color, so what lies behind it stays hidden), with a dashed outline in one magenta ink
  that is clear on light and dark paper and on the card, and no gloss in either look. In stick and wireframe, which
  have no ball, its half of each bond is a thin dashed line in that ink, and its label stands at the atom. The ink
  fades with depth like every color. The dashes start at each bond's middle, since the PDF converter rounds a dash
  offset to whole units. In the label, every raised `+` or `-` (`atomLabelRunIsChargeSign`) takes the page's charge
  size and raise, not only the last run. With `both`, a charge the record leaves out counts as 0 before the mark is
  subtracted, so an own -1 under a +1 mark still shows -1 on the model. Element labels, heavy hydrogen, one heavy
  element with stated hydrogens (`OH`, `NH2`, `CH3`, `NH3+`, `O-`), and a one-atom group (`Me`) keep the
  ordinary element rules. `OD` and `CD3` are dummy atoms replaced by carbon in today's producer, so
  they take the neutral labeled stand-in; they are not stored as isotope-expanded atoms.
- Hydrogens with a `parent` grow from it, at full growth. A hydrogen bonded to some other atom than
  its `parent` is drawn where it is, without a bond to the parent; a hydrogen bond does not count, so
  a hydrogen with no other bond keeps the one to its parent. A molecule of hydrogens alone always shows
  them, since hiding them would leave an empty page.
- The `paper` option (`{ color, dark }`, white and light by default) is what far atoms fade toward.
  The SVG export passes its background; `transparent`, and a color that is not hex or `rgb()`, count
  as white.
- A molecule the caller planned labels for (`atomLabelPlans`, Spin 3D) is drawn as a drawing.
- `storedModel3dOnPage(page)` tells code that measures a page what the plan shows: each model's
  bounds (laid out only when they are read), whether it hides its drawing, the marks left out and the
  page that anchors resolve against. `layoutStoredModel3d` keeps the last layout of each molecule, so
  the page and the code that measures it lay a model out once. The cached layout and its fragments are
  frozen in tests and in the browser's development build, so an accidental caller mutation fails instead of
  spoiling a turn. Command-line and server runs do not freeze them, including when `NODE_ENV` is unset.
  [Pictures of the page](#pictures-of-the-page) lists the code that measures by it.

### What is not drawn

A record comes from a file, so planning it must stay quick. Whether it is drawn depends only on the
record (its atoms, bonds, scale and place), never on the turn, the perspective, the style or the
paper, so a model does not vanish while it is turned or restyled. The drawing is shown instead when:

| Limit | Why |
| --- | --- |
| more than 1,000 atoms | the 3D engine refuses more than 999, so the app makes none larger |
| closer pairs of atoms than 1.2 Å numbering more than the atoms plus 10 | a molecule's close pairs are nearly all bonds to hydrogen, about one per atom at most; the 10 spare pairs are for a very small one, whose pressed hydrogens would pass that |
| more than 7,000 bonds, a single bond counting once and any other twice | numerous bonds cost time, double, triple and dashed ones most; 999 close-packed atoms have under 6,000 nearest-neighbor bonds |
| more than 7,000 Å of bond beyond 3.5 Å per bond, summed, a single bond counting once and any other four times; an added hydrogen's distance to its parent counts too, once if it is also a bond | long bonds cost time, long dashed ones most; only the excess is summed, so a large cluster's many ordinary bonds do not add up. A 999-atom cesium cluster, at 5.3 Å a bond, has about 6,300 Å |
| under 2 page units across, taken as the widest side of the box around the atoms' van der Waals spheres in 3D, times the scale | it could not be seen |
| its middle more than 100,000 page units from the drawing | it could not be seen |
| a position beyond 1,000,000 Å, a size outside 1e-6 to 1e12 units per Å, or a middle beyond 1e12 | the drawing code would replace or drop the number |

Measured on 2026-12-25 in Node (no webview) on an 8-core Intel Mac busy with other work (load average
5 to 12 on 16 threads). Two passing records were the slowest found, and neither was clearly slower than
the other under the same load. Atoms 1.21 Å apart with aromatic bonds up to both bond limits, drawn as
wireframe, took 1.3 s at a load of 5 to 7. 333 spots of three cesium atoms each, packed just inside the
crowding limit and drawn space-filling, took 0.7 to 1.4 s at a load of 5 to 10. The longest single time
was 2 s, for the cesium spots at a load near 12. A 1,000-atom nanotube and a graphite stack took under
0.25 s.

## The settings panel

`structure.openInteractive3d` opens the 3D Workshop settings panel with the model, and closes only
the panel when the model is already shown. Closing never ends the model. The panel follows the
active tab and selection; it does not open merely because a selection changes. The desktop uses the
existing detached-panel native window and its document ownership, utility focus routing, monitor
placement and per-panel frame memory. The browser uses the same controls in a draggable in-page
palette. `WEB_DEMO` keeps both forms off with the Workshop.

The document window sends only a frame-throttled plain snapshot: active tab, selection, read state, live phase,
settings, size, Select-tool state and Workshop-owned status. Revisions rise only within one document window's
lifetime: a reloaded one may repeat a revision the panel has seen. Its openings are numbered from the clock (`opened`),
so a surviving panel meets a new number, compares it before the revision, and takes the new state. A show always
requests a fresh snapshot, and unchanged fields send none. If the reloaded document holds the panel closed, a
request or action from the surviving native window hides that window; the command then opens it afresh. The
window sends typed show, setting, preview, size and renewal messages; every
message names the tab and molecule it came from. The document applies it only while that tab and molecule are
current, and otherwise drops it and answers with fresh state. The browser palette calls that targeted handler
directly, without the native window event bridge. No live view, engine session or drawing-view object crosses.
Settings redraw immediately. Controls that change the model are disabled in 2D and when no live model exists; the
2D / 3D / Both switch remains available. The status names live work or a pull refusal first, then a display-only
model, then the Workshop's own latest refusal or failure. Only then does it ask for the Select tool when a drawing
tool hides the live controls, or for 3D or Both when the molecule is shown in 2D.

While a slider (depth fade, perspective) moves, its value is only previewed; the document changes once, when the
gesture ends. So nothing waits to be stored, and nothing that reads the document (autosave, Save, export, copy, Undo,
quit) knows about sliders. No message says that a drag began or ended, and no timer stores.

- Each movement sends `preview`. The live model keeps the value apart from its settings: it is only drawn. Neither
  `settings()` nor the panel's state reports it, and the controller publishes nothing for it, so a preview is never
  shown as stored. A turn or pull that finishes meanwhile stores the settings without it.
- `setting` of that key, a record from outside that changes that key's stored value (Undo and Redo among them), a new
  model and the end of the live model take the preview away. A record from outside that leaves the key's value as it
  was keeps it, as the slider does.
- A panel that asks for its first state (a request with `after` 0: new or reloaded) holds no slider, so the document
  drops any preview left behind (`dropPreview`), gives the opening a new number and sets `handled` to 0, since the new
  page counts its stores from 1 again. An action its page of before still sends is then ignored. A request from a
  panel that already has the newest revision gets no copy.
- The slider (`PercentSlider`, gesture rules in `sliderGesture.ts`) holds only its gesture, its draft and its last
  unanswered store. The gesture is its one holder: a pointer, a key, or nothing; it remembers no set of keys or
  pointers, so a lost key-up or release never outlasts the next complete key press or drag. An arrow, Page Up/Down,
  Home or End key going down without Ctrl, Alt or Meta holds; the key-up of any of them, or of Meta, ends it (Fn let go
  before PageUp, and two arrows held together may make two steps). Any primary press takes the slider, whatever its
  kind; a press that is not primary is ignored while a pointer holds (a palm). Release, cancel, lost capture or a
  movement without the button ends the holding pointer; a slider key going down ends it too, as lost capture does.
  The panel's native deactivation (`listenPanelDeactivation`), a hidden document, `pagehide`, closing, Escape and the
  slider being disabled end any holder. While nothing holds, a movement with the button down makes that pointer the
  holder, its press seen or not, so a drag that goes on is one more step, never one per movement. A blur stores nothing
  while a pointer holds and ends a key gesture. Whenever a holder ends or another takes over, the draft is sent once as
  `setting`, the message a drop-down list sends; a change with neither pointer nor key (assistive technology) is
  stored at once. Removing the slider stores nothing.
- Stores are numbered (`seq`, rising within one panel window) and carry `from`, the stored value the slider started
  from, as previews do. The document ignores both while it holds another value, so a release that an Undo overtook
  stores nothing and Redo survives. Its state carries `handled`, the highest number it has dealt with (stored, refused
  or ignored), and publishes for that alone; the live model takes a setting at once, also while a record waits for a
  held turn or pull or a new shape, so that state holds the result. The slider shows its draft, else its unanswered
  store, else the state; once the store is answered, a stored value other than the draft's `from` drops the draft. It
  never compares values to recognize its own.
- Actions carry the `opened` number of the state they answer; the document ignores those of another opening and
  publishes. A state of an older opening that arrives late is ignored. At a state with a newer `opened` (compared
  before `revision`, which a reloaded document may repeat) the panel drops its gesture, draft and unanswered store, and starts a new line for sending
  (`restartWorkshop3dPanelActions`), so a send that never returned holds up nothing.
- The panel sends its actions one after another in one queue (`sendWorkshop3dPanelAction`), so a preview never
  overtakes its setting. A waiting preview that a newer value of the same setting replaced is left out, and a failed
  send does not stop the queue. Closing waits for the queue, at most half a second
  (`WORKSHOP3D_PANEL_CLOSE_WAIT_MS`), before it reports the closing and hides the window. If a state of a newer
  opening arrives meanwhile, the panel is open again and does neither.
- A native panel window that the command hides may never hear its slider let go, so closing also has the live model
  store what it only shows (`storePreview`).
- A `setting` for another tab or molecule is dropped like any action: a slider that was not let go before the
  selection, tab or tool changed writes nothing. The document window attaches its panel listeners once and reads the
  Workshop of the tab shown; only its subscription follows the Workshop, so an action that arrives during a tab
  change is not lost.

"Finished" means that the document has received the change; the slider's own picture of it is not the measure. A
key-up or release that never comes leaves the gesture open until the next key press, pointer press, blur or
deactivation, and blocks nothing. Undo in
the middle of a drag runs on the stored value. Like any change to the document, the step made on letting go also
commits a color preview still open in another window, as its own step before it.

While a slider moves in Both, each live frame is drawn in the mode on show, so the charge of a visible mark stays
beside the drawing and does not appear a second time on the model.

A Workshop status message belongs to the molecule object, the 2D / 3D / Both choice and the Select-tool state it was
made with. It disappears when any of those changes and does not return on its own; there is no timer. A refusal thus
stays until the context changes. A selected molecule whose record is removed also publishes a new panel snapshot.
A reason is put into a sentence with exactly one end mark, and the 3D engine's own sentences ("Rejected UFF step
because ...") are said in plain words (`atomPull/pullReasons.ts`, checked against the engine's source); traces and
errors keep the engine's sentence. A fault of the engine or the build (a part not linked, a request it could not take)
never blames the shape: it reads "the 3D engine stopped working" after a pull and "the 3D engine can't be used here"
where pulling is refused. Pulling refused when it was tried on a shape stays refused, without a new message, after
Undo and Redo back to that shape and drawing, when the cause lies in the shape or the drawing (stereo, an element, a
metal, the size, hydrogens the drawing does not match). A passing cause (the engine slow to start or failing to, no
worker, hydrogens that could not be placed) is forgotten there, so the next press tries again; another shape or
drawing, or a session that had worked and then stopped, is judged anew.

The words that a shape is being made or settles belong to the tab where it is made: they are written to that tab, and
taken off it when it is left, so neither tab keeps them once no shape is made there. A status write that changes
nothing is not taken for newer words. The message that a new model was not finished stays on that tab. The message about a drawing past the page's edge is said only for a 2D or Both
choice that changes what is shown and is kept. A quit request while a tab's save question is open leaves the live
model stopped until no save question is left.

Two waits remain in 1.2.6, both for a 3D change only; the drawing is never held back. While the Rotate or stretch
box is open (or a drawing's handle is held) a record waits for it to close. While a pull settles, a change waits in
the live model for the engine. Save in that moment writes the last stored state of drawing and model. Changing the
tab loses nothing of the drawing; the waiting 3D change may be lost.

A new model is stored once the engine has finished it, or when the user leaves it while it
[settles](#leaving-a-model-that-is-still-made). While it settles (the engine still optimizes the shape
it opened on, shown or not), Save writes the drawing without the new model, or with the model stored before, if
there was one. When the engine finishes, the model's record is stored as a step of its own, and the document is
then changed against its file: closing asks whether to save, and the next Save writes the model
(`documentWindow/workshop3d/settlingSave.dom.test.tsx`). The settle is animated for at most 5 seconds
(`OPTIMIZE_ANIMATION_LIMIT_MS` in `atomPull/atomPullController.ts`). After that the engine goes on without display
frames and without drawing, every chunk checked as before, and the finished shape is drawn once. Its end is still
the engine's own or one of the existing reasons, so the stored model is settled as far as on a page that draws in
time; a press on the model still ends the settle with the last checked shape
([measurement](../benchmarks/atom-pull.md#how-a-chunk-is-sized-and-the-time-limit)).

### Leaving a model that is still made

A click on empty paper or on another molecule, another tool, a dialog, another tab, closing the tab and quitting
all end the live model. What happens to a new one (opened, or made with **Make a new 3D model**) goes by how far
it is (`documentWindow/workshop3d/leaveSettling.dom.test.tsx`, `model3d/liveModel.test.ts`):

- **Settling** (the opening animation is over, the engine still optimizes): the last shape that passed the checks
  is stored, as a press on the model stores it (`LiveModel3d.keepSettling`): the same label, one record, one Undo
  step, with the engine that made that shape. Nothing waits for a chunk the engine still holds. A chunk just
  refused changes nothing: the shape shown before it is the one stored.
- **Before that** (preparing, or the opening animation): the drawing comes back, or the stored model if one is
  shown, and the status line says "The 3D model was not finished, so the drawing was kept. Choose 3D Workshop
  again." (or "... so the earlier 3D model was kept.").
  A stored model opened again from 2D is not a new one: it needs no new shape, so leaving its opening keeps the
  record as it was and says nothing.
- **2D** is the user's own choice: nothing is stored or said. Nothing is said either when the molecule was deleted
  or cut.

**Nothing is stored over a change of the document.** A model may also end because of an Undo, Redo, paste or an
edit by a plugin or the assistant. A record made then would be a new step: it would take Redo away, or bring back
what was undone. So a record is made only while the page holds the very same objects as before the model ended.
Otherwise nothing is stored, and a new model lost this way is said so once, after the edit's own words. A record
made on leaving that waits for a held pointer is stored after the release. It may follow a drag of what that press
selected; any other change meanwhile drops it. An Undo or Redo that leaves the model live ends nothing, so a model that
finishes or is left afterwards is stored as usual.

The record goes into the model's own tab, never another. It is stored before the question whether to save that
tab, so closing or quitting asks even when the document was unchanged until then, what is saved holds the model,
and Cancel shows the same model again. While a drag or the Rotate or stretch box is under way at that moment,
nothing is stored, because writing would keep its preview. A quit that shows no question (**Ask to save before
quitting** off, or a quit by the system) does not end the live models: the session it saves does not hold an
unfinished one.

A size draft belongs to its tab and molecule and is discarded when the selection or tab changes. While it is being
typed, changes in the model's raw size do not replace it. Blur or Enter commits only typed input that differs from
the displayed whole percent; Escape discards the draft for the model's latest size without closing the panel, and a
following Escape closes it. Whenever the field is not being edited, including immediately after a commit the model
did not take, it shows the model's own size. A disabled field holds no draft and shows the model's own size or
nothing. A valid size changes the model about its middle (25 to 800 percent) without changing the drawing or
restarting the engine. An outdated or unreadable record offers **Make a new 3D model**. A native-open failure leaves
the model usable and is reported once; a destroyed window is reported as closed, so the next command opens a
replacement directly.

**Draw 3D View** stands below Size, and below **Make a new 3D model** when that is offered. It sends a `drawView`
message, and the document window runs the [command](#the-draw-3d-view-command) the menus run on the molecule the
message named, as the right-click item does (`Model3dViewDrawer.run(id, { tabId })`). The panel's check runs on the
state last drawn; the drawer checks again on the newest document and does nothing when that tab is no longer in
front or that molecule is no longer the one selected (a commit not yet drawn). The snapshot carries the command's own
disabled reason (`drawViewReason`, from the Workshop's cached record reads): with one the button is disabled and the
reason is its tooltip.

## Making the first shape

`firstModel3dShape` uses `moleculeBeforeTilt` for the engine molfile, the opening fit, disconnected-fragment
placement, bond-length scale and stereo check, as Spin 3D's opening does. The opening view is centered on that
same drawing at the middle of the picture on the page, with the object's own `rotation` applied only by the page.
A tilt does not reorient or resize a stored model. The live view's frame records use the same untilted positions. Its
flat pose alone uses the squeezed picture, so opening starts there and closing ends there.

## Drawing the model's view

"2D" shows the stored drawing again. The other way back is `drawModel3dView` in
`apps/desktop/src/model3d/drawView.ts`: a new drawing of the molecule from the angle the model stands at
now, as Spin 3D makes one when it flattens a view. It has no window code. The caller loads RDKit and
OpenChemLib and hands them in. The result is either one document, to be committed once as one undo step,
or a refusal with a plain reason and the document untouched. It never throws for a structure it cannot draw.

- **Same as Spin 3D.** The drawing comes from `flattenSpunMolecule`, with the same preparation and checks as
  Spin 3D's release. The record's drawn atoms are matched by id, never by their place in the list, and the view is
  `storedModel3dView`: the record's view moved onto the drawing as it is now (turned, flipped, scaled, tilted or
  moved since). With the same shape at the same angle, the drawing is Spin 3D's to the last digit. The preparation
  (stereocenters, axial stereo a flat drawing can't show, the dashed-bond note, the warning summary) is
  exported there and MainWindow's Spin 3D flatten uses it too: `prepareSpin3dFlatten`, `unrepresentableStereoNote`,
  `omittedDashedBondNote` and `spin3dFlattenStatus`. The status line says each warning in plain words, never its
  code, and leaves out `perspective-cleanup` and `degenerate-drawn-parity`: the latter means only that the old
  drawing was too flat at a center for an extra check against the 3D shape, and the new drawing still reads back
  with every center in both readers (`drawView.parity.test.ts`, glucose and testosterone).
- **Checks.** The result passes what the commit will run: `assertSpin3dDocumentIdentity` and the commit
  chemistry guard (`policyChemistryRefusals` with the OpenChemLib engine handed in). Spin 3D's own
  read-back uses RDKit only. The guard also refuses a view that OpenChemLib reads differently, such as an
  E/Z bond drawn almost straight. `verify(present)` repeats the identity and model checks on the document
  the commit installs, and throws when either fails.
- **Bond length.** The new drawing keeps the median bond length the old drawing has now, for `3d` and `both`
  alike, whatever size the model is shown at: Spin 3D's rule (MainWindow's `spinPlacementFor`). A drawing that
  is the projection of a Spin 3D model it holds (as every drawing this function made is) is measured as
  projected at that model's angle (`orientedOverlayScale`), so drawing the same view twice moves nothing; any
  other drawing is measured as drawn (`overlayScale`). Face-on, a flat molecule's bonds come out the old
  length; a turned view only shortens them. The model's `unitsPerAngstrom` is used only when the drawing has
  no bond to measure.
- **Place.** A model shown alone (`3d`) is replaced where the page paints it: the new drawing's middle lands
  on the middle of the drawn atoms as `layoutStoredModel3d` places them, perspective included. With `both`
  or `2d`, or a `3d` model the page does not draw ([limits](#what-is-not-drawn)), the new drawing takes the
  old drawing's place. A molecule with its own `rotation` turns about the middle of its new frame, so the
  placement allows for that, and the drawing lands where it is seen.
- **The model stays** the size it was and where it was on the page. The record is stored again against the
  new drawing with the same atoms (in the record's own order), bonds, shape, settings, engine and the keys a
  later version added at the top of the record; the view at the same angle, size and page spot; and
  `show: "2d"`. Switching to 3D shows the same picture, and `readModel3d` says current. Spin 3D's flatten has
  already removed any `flatDrawing` record from the new drawing. Keys a later version
  adds inside `view` or inside an atom are not kept: the builder writes those afresh. Spin 3D's record is
  written as its flatten writes it (`attachSpin3dModelFromConformer`), so its rotate handles go on from this
  shape.
- **Radicals** are radical-dot marks on the page with the atom's `markRadicals`, as ChemDraft stores one. Spin
  3D's flatten carries each mark with its atom, and the commit guard checks the count.
- **Refused:** no model, an outdated or damaged one, a model handed in that does not fit the drawing; a model
  of another stereoisomer than the drawing (the enantiomer, a diastereomer, Z for a drawn E), which
  `Spin3dStereoReference.checkGeometry` finds in the shape itself, so it is refused at every angle with "The
  3D model doesn't match the drawing" and the note that a new 3D model can be made; a **specified** stereo
  axis, always (an allene or biaryl axis OpenChemLib finds, with a wedge or hash on an atom that is no
  stereocenter, which is how a drawing specifies one): every wedge of the new drawing is drawn from the view,
  and a flat drawing has no way to keep the axis. An axis drawn without such a wedge is drawn, with Spin 3D's
  note. Also refused is every view Spin 3D or the commit guard refuses (a stereocenter or E/Z bond that would
  read otherwise from this angle, where turning the model a little helps; a polymer bracket that would
  enclose other atoms; a changed coordination bond). A reason names atoms by element and number ("C3"),
  never by an internal id.
- **Labels** are not moved. The layout engine draws a typed group under automatic alignment the way round its
  bond reads (`atomDisplayLabelPlacement`: "MeO" with the bond on its right), so the new drawing reads
  away from its bonds by itself. A recorded side (`labelBondSide`, "SCN"), the ends of an in-chain group,
  an explicit alignment and a file's label offset stay as stored.
- **Not drawn as seen:** the projection is orthographic, so a model drawn with `perspective` above 0 shows
  its near side a little larger than the new drawing does; only the middles agree.

`apps/desktop/src/model3d/drawView.test.ts` proves each point; its helpers and the structures are in
`drawViewTestKit.ts`, and `drawView.kit.test.ts` checks that each structure is what its name says.
`drawView.corpus.test.ts` draws 31 structures from 12 to 16 angles each, edge-on ones included. Every drawing
must read back as the same compound in RDKit and OpenChemLib (SMILES with stereo and CIP labels, radicals, and
the hydrogen and dative bonds SMILES can't show), and every refusal must leave the document untouched. Each
structure may have only the refusals it lists, with the reason: none for most; one view each of
beta-D-glucopyranose and testosterone (a center whose bonds overlap in that view); four of the typed NH3 on a
dative bond (the guard's OpenChemLib reading of the E bond beside it); and every view of the allene and the
biaryl with a specified axis. The structures include sugars, steroids, a bridged ring, cages, a spiro center, a
sulfoxide, charges, an isotope, a radical dot, one center with a wedge and a hashed hydrogen, a specified center
beside a typed Ph, typed labels, a dative bond, a hydrogen bond, two fragments, E/Z, an open double bond, a meso
compound (R,S), and an allene and a biaryl with and without a specified axis. On 2026-12-25 the corpus made 450
views and refused 38: 32 of them for the specified axes, as required.

### The Draw 3D View command

`structure.model3d.drawView` ("Draw 3D View") runs `drawModel3dView` from the molecule's right-click menu
(below 2D, 3D and Both), from Structure, below 3D Workshop (the native menu too), from the 3D Workshop panel and from
the command registry.
It is enabled for one selected molecule whose record is current and shown (3D or Both), with its live model at
rest. The browser demo leaves it out. Its window side is
`apps/desktop/src/documentWindow/workshop3d/drawModel3dView.ts` (`Model3dViewDrawer`, one per window).

Where it can't run:

- The right-click item is disabled. The menu drawn in the page shows the reason as the item's tooltip; the native
  popup of the desktop app greys the item only. That popup is a snapshot: opened while the model settles, the item
  stays gray until the menu is opened again.
- The panel's button is disabled, with the reason as its tooltip.
- The in-page Structure menu (web build) disables it too. The native Structure item stays enabled on macOS,
  Windows and Linux, and the status line gives the reason, after "Command failed: ". So does the command registry.

The rules:

- **A model at rest only.** While the live model is being made, opening, moving between 2D, 3D and Both,
  optimizing, or settling a pull (one held by the pointer too), nothing happens and the reason is "The 3D shape
  is still settling. Choose Draw 3D View again when it has stopped moving." (`LiveModel3d.unsettled`). It is asked
  before the record, which a first model does not have yet, and the menus are asked again when it changes
  (`Workshop3dController.unsettledKey`). A turn, move or resize held by the pointer or just let go is finished and
  stored first (`LiveModel3d.finish`): what is due is one record and one Undo step before the drawing, and things
  that are due together share it, their names joined ("Pull atom in 3D and turn 3D model"). When no record can be
  made of it, or the document refuses it, the model goes back to its stored view, as it does whenever the document
  refuses a record (`LiveModel3d.refused`), and nothing is drawn by that press. When the document refuses it, the
  status line names what was not kept ("Turn 3D model was not kept: …"); when no record can be made, it says only
  that the 3D model could not be stored ("The 3D model could not be stored: …"). The screen then shows what the document holds, so a later press draws the view on show.
- **One document.** After that the command reads one document and writes to no other. RDKit and OpenChemLib
  load as Spin 3D loads them; the status line says so, and a second press starts nothing. If an edit, Undo or a
  tab switch happens while they load, nothing is written and the status line says the document changed. When they
  can't load, the status line says so and nothing changes.
- The commit is one Undo step, through the page-size question; its check runs `verify` on the document it is
  about to write. When the question is answered, a turn, move or resize held at that moment is stored first, as
  above. Nothing is written when, by then, the document has changed (that stored turn among the changes), the model
  moves or a drawing is held; the status line says which.
- Once the drawing is written (the molecule holds the record this press made), the Workshop folds the model into it
  as "2D" does (`LiveModel3d.foldFrom`), and Spin 3D's memo of the molecule (`spin3dModelCacheRef`) is dropped, so
  Spin 3D reopens from the model the drawing holds. Undo and Redo treat Spin 3D as they do for any other step.
  With a tool other than Select there is no live model, and the new drawing simply shows.
- A refusal's reason names atoms as the user sees them (`readableModel3dReason`: "C3", "the molecule"), replacing
  an id only where it stands as one. The record builder's reason for not storing a model reaches the user. A fault
  inside the app is never shown as it is: the status line says what failed and the error goes to the console.

MainWindow's Spin 3D flatten prepares, notes and reports through the same `prepareSpin3dFlatten`,
`unrepresentableStereoNote`, `omittedDashedBondNote` and `spin3dFlattenStatus`, with its words unchanged.
`MainWindow.drawModel3dView.dom.test.tsx` runs the command in the real window; `model3dViewDrawing.test.ts` checks
stereo axes and that Draw 3D View of a stored Spin 3D shape is Spin 3D's own reopen and flatten at that angle.

## Pictures of the page

Every picture of a page is drawn from its SVG (`planPageSvgRender`), so the page, the SVG, the PDF, PNG
and the other image formats show the same model. What changes from one picture to the next is only the
frame around it, and every frame holds the model whole:

- **Page export** (the Export dialog's Page crop, and the CLI's `render-document` PDF, and so the MCP
  server's): `exportPageGrownToContent` in `packages/document-workflow-core/src/pageGrowth.ts` grows
  the page where `pageContentBounds` reaches past it. That measures a model by its bounds, a drawing the
  model stands in for (`3d`) and the marks left out with it not at all, and a mechanism arrow as painted, with its
  bounds turned about its SVG pivot. The app and the CLI use this one rule; the CLI has no growth of its own. On a
  page without models, only a turned mechanism arrow that would have been cut makes the exported page larger.
- **Page fit**: the question whether to enlarge the page after an edit (`planDocumentPageFit` in
  `apps/desktop/src/pageEnlargement.ts`) measures each object by `pageFitObjectVisualBounds` over the
  same `pageContentObjects` list as `pageContentBounds`, hidden marks excluded and mechanism-arrow bounds turned.
  A move that takes a model
  past the page asks, as a drawing does, rather than leave the page export to grow alone.
- **Copies and the Content crop**: Copy, Copy As SVG and PNG (and the PDF that a copy carries on macOS)
  and the Export dialog's Content crop frame the selection with `copyAsScopedDocument` in
  `apps/desktop/src/documentWorkflow.ts`, for one molecule or several. A model is held with
  `copyAsPagePaddingPx` around it; a drawing it stands in for, its marks and an arrow's stored frame
  there take no room. The dialog's warning that objects reach past the frame counts a model the same
  way (`exportFrameClipsObjects`), including a mechanism arrow's bounds turned about its SVG pivot.
- **The CLI's SVG and PNG** crop to `documentVisualBounds` in `packages/chemdraft-cli/src/document.ts`,
  which measures models the same way.
- **The chemistry beside a picture** stays the 2D drawing's. Copy As CDXML of a crop grown for a model
  writes the drawing's own crop (`exportPhase4Cdxml`), so its bytes are those of the same copy without
  the model, apart from ChemDraft's own embedded copy and its hash. MOL, SMILES, CDX, SDF and the
  native clipboard data are written from the document, never from a crop.
- **Images** (PNG, JPEG, TIFF, BMP, GIF, the copied PNG, the CLI's PNG) are the SVG drawn by resvg.
- **PDF** is the SVG converted by svg2pdf and jsPDF (`packages/export-engine/src/pdf.ts`), which draw
  some of it otherwise than SVG. Inside a model only, `prepareStoredModelsForPdf` rewrites the SVG it is
  given, so a PDF without a model keeps its bytes:
  - jsPDF paints a gradient fill after the stroke, over its inner half, so a ball's or a stick's outline
    came out half as wide and pale. Such a shape is drawn as its fill and then its stroke.
  - svg2pdf strokes with no gradient, so glossy wires vanished. A wire becomes the outline of its stroke,
    filled with the gradient. A space-filling surface's thin seam cover (a stroke in its own gradient)
    becomes four copies of the surface below it, moved by half the stroke's width; without it, light
    seams showed between glossy surfaces.
  - An element's own opacity replaced its group's instead of multiplying it: the outlines of the stick
    style lost their 0.85, and a faded molecule's model lost the molecule's opacity. Each own opacity is
    made the product.
  - A faded group is not painted as one layer, so where two outline pieces overlapped they came out
    darker. Consecutive pieces of equal opacity in an unfilled group become one path, preserving paint
    order when opacities alternate. A group with a painted fill stays separate, so merging cannot cut
    holes between its subpaths.

  What still differs from the page, seen in a PDF of all four styles, flat and glossy, with and without
  the card, rendered at about 900 dots per inch and compared pixel by pixel with the SVG: letters are set
  in the PDF's standard bold sans serif instead of Arial, so they are a little heavier; and a viewer may
  manage the PDF's untagged RGB colors, which shifts saturated reds and blues a little, as it does for
  every PDF the app writes. The model uses no clip paths and no dash patterns (its dashes are separate
  pieces), and its gradients, outlines, dashes, cards and text halos are all in the PDF. A model with
  space-filling surfaces makes a larger PDF, since each surface is painted five times.
- **Printing**: the app has no Print command. A page is printed from an exported PDF or image.
- **Warnings**: an export says when a model is not drawn (`model3d-outdated`, `model3d-unreadable`) as
  it says its other warnings: the Export dialog lists it in the preview, and in the status and notice
  when the file is written; a copy names it in its status; and the CLI's `render-document` returns it in
  `exportWarnings`, in `warnings` and with its molecule.

## A model on the page is an object

A molecule shown as its model alone (`3d`) is picked, measured and edited as one page object, by the
model the page draws and never by its hidden drawing. The rules live in
`packages/document-workflow-core/src/storedModelPicks.ts`, on top of layout-engine's
`storedModel3dShapeHit` and `storedModel3dDrawnBounds`, so the canvas, the selection code and the
page fit read the same shape:

- **Hit area.** A press hits a model on its balls and sticks, or anywhere on its card when it has one,
  within `STORED_MODEL_HIT_SCREEN_PX` (8 screen pixels). The paper inside its box is not the model.
  `storedModelAtPoint` answers the front-most model there, with its layer. On the canvas the model is
  drawn in its own layer with transparent catchers in that shape, and the molecule's box takes no press,
  so the browser hands a press to the top-most thing under the pointer.
- **What is on top.** One rule, in `interaction/hitTest.ts`, for press, double click, right click and
  hover, on the page's catchers and the live model's: the front-most model drawn at a point covers the
  drawing parts of every molecule below its layer. A part of its own drawing (Both) and of a drawing
  above it still wins. The live model asks the same before it takes a press (`covered`), and the window
  asks before hovering a part under a live model. A drawing tool pressed where a model covers a drawing
  changes nothing and says so.
- **Select tool.** A click selects the whole molecule, and the 3D Workshop makes it live as for any
  selected model. Press and drag moves the molecule (drawing and model together) at once. Shift-click,
  marquee, lasso, Select All, Tab order, the right-click menu, Delete, Cut, Copy, Paste, Duplicate,
  nudge, align, distribute, group and layer order treat it as one molecule measured by the model's drawn
  bounds (`documentObjectInteractionBounds`, `hiddenDrawingModelBounds`). While no live view draws its
  own box, a selected model has the selection frame around those bounds; it has no 3D tilt handle,
  which would tilt the hidden drawing.
- **Both.** The drawing behaves as always; a press on the model picture selects the whole molecule.
- **Other tools.** Bond, atom, chain, ring, charge, eraser, mechanism arrows, hover highlights and
  the hotkeys on a hovered atom never find or light up a hidden drawing (`moleculeDrawingHidden` in
  the hit tests, the region and eraser sweeps, and the bond end and chain cover lookups). A press on the
  model with one of them changes nothing and says how to edit the drawing (`MODEL_ONLY_EDIT_STATUS`):
  show it in 2D first. Text, shapes and arrows are still drawn there. A press does one thing: the
  object's handler leaves it to the page's own handler and does not call it too.
- **No part of a hidden drawing stays selected.** When a drawing becomes hidden by any road, a part
  selection, an open label editor, an atom's menu or a hover in it is let go, and the selection becomes
  the whole molecule. Readers never answer such a part even before the window has caught up
  (`documentWindow/selection/shownDrawings.ts`, `nativeDeleteTargetFromSelectionPart`).
- **Hidden marks.** Marks left out with a hidden drawing (`storedModelHiddenMarkIds`) are not drawn
  and cannot be hit, dragged or marquee-selected. A mechanism arrow from a hidden drawing is drawn from
  the model; its curve handles sit on that painted arrow (`mechanismArrowModelHandlePoints`), with or
  without stored control points, and a dragged handle is stored where it was dropped
  (`mechanismArrowPaintPage` in `documentWorkflow.ts`).
- **Cost.** A page without models pays one key lookup per molecule, once per object list
  (`storedModelPicks.ts` keeps its answer per list). Measured 2026-12-25 in Node on the busy 8-core
  Intel Mac above, 5,000 two-atom molecules, best of three interleaved rounds: 1,000 hover lookups took
  7,927 ms before this change and 7,934 ms after; with 50 caffeine models added, 8,278 ms before and
  7,686 ms after. The model lookups a click adds cost 0.2 µs each without models and 6 µs with 50,
  against about 8 ms for the hover lookup itself; the first lookup on a new object list took 0.3 ms.
  100 clicks were within noise (726 and 803 ms without models, 788 and 773 ms with them).

Picks go by what is shown. While the 3D Workshop is still opening a model, the drawing is already hidden
but the molecule holds no record that says so, so the view names the molecule as it shows it
(`setShownStoredModel3d`). Pictures, exports and page measures go by the document.

A move shows the picture that is seen moving: a retained move's preview carries the live model's layer
with the molecule's own, and no live view opens while a gesture is held. Any held gesture on the page
also holds back a live model's record until it has ended, so the drag is not cut off and each is its own
Undo step. A browser drops pointer capture when a selecting press redraws a molecule, so "held" also
counts a gesture whose pointer is still down.

### Where the model stands, and the live model's records

- Alone, the model stands in its drawing's place unless the user moved it. Both stands it beside the
  drawing; going from Both to 2D stores where it stands alone, so 2D then 3D keeps the record's place.
- The place the user gave the model in Both is kept for as long as the window's view of that molecule
  lasts (`LiveModel3dMemory`): 2D or 3D and then Both puts it back. It is not stored in the file.
- The surroundings Both avoids count another molecule in Both as two areas, its drawing and its model,
  so the gap between them is free.
- A drawing turned, moved or resized while its model is being prepared or opened brings the model's
  place up to date before the first record. A record made while a drawing handle or the Rotate box is
  held waits until it is let go, and is dropped, with a message, if the structure changed meanwhile.
- Pulls end in the order they were grabbed (`AtomPullState.endedPulls`): a put-back is matched to the
  pull it ends, an engine failure on a cancelled pull's settle is not taken for the held pull's, and Esc
  is claimed only when something is there to put back.
- Settings chosen while a new model is prepared, then replaced by a record from outside, are named in
  the status line.

## When a model is outdated

Nothing rewrites or clears a model when the drawing changes. A read compares the stored signature
with the signature of `moleculeBeforeTilt(molecule)` now, so a tilt and tilting back leave it current and undoing
an edit makes the model current again. The signature is
`conformerGraphSignature`, which moved unchanged into chem-core (`conformerSignature.ts`, with
`doubleBondStereoState`; the desktop app re-exports the latter and wraps `conformerGraphSignature` under its old name).
Saved Spin 3D
files hold its output, and the bytes are pinned by
`__fixtures__/model3d/conformerSignatures.json`. After it comes the model's own part, written as
JSON arrays so that no id or label can pass for another structure:

- atoms: id, element, charge, what a label stands for (`labelAsGroup`, `schemeAbbreviation`,
  `labelLiteral`, `labelBondSide`), radicals and stated hydrogens;
- chemical bonds: id, both ends, order, dative and wavy;
- groups: label, atom ids, expansion and attachment points (not their page positions);
- for every closed group of an imported CDXML file, whether it is mirrored, and which group it is.

The molecule's menu offers "Make a new 3D model" for an outdated or unreadable record, and for one
shown as stored that the 3D engine can't take up (a display-only record, which reads as current), and
its 3D and Both entries say so instead of making one. 3D or Both chosen while a new model is being made
joins it. The 3D Workshop command itself opens such a molecule with a new shape. When an edit (from the
drawing in Both, an agent, a plugin, or Undo) leaves out of date a model that was shown, the drawing
shows and the status line says so once, after the edit's own words, with how to update it
(`OUTDATED_STATUS`). A molecule shown in 2D adds no canvas status. A change of the selected molecule object still
advances the controller revision, so an open panel reads the record again and offers renewal; with the panel
closed, that revision notification builds and sends no panel snapshot.

A model is **outdated** after a change to any of these:

- atoms, elements or labels, and what a label stands for;
- charges, radicals or stated hydrogens;
- bonds or bond orders;
- wedges, "either" marks or the side of a double bond;
- a group's atoms, expansion or attachment points.

It is also outdated after a flip of a drawing with wedges or a closed CDXML group (the mirror
image), and on any molecule it was not made for: joined, split or partly copied. A join keeps the
host's model, or the absorbed molecule's when the host has none, so that an update can be offered.
The join gives the absorbed atoms new ids, and `renameModel3dAtoms` passes the record's atom ids
through the same map, so that the model still turns with its own atoms. It leaves the record's view and
`drawnAt` untouched. Baking an object's rotation into the picture also carries its flat drawing along,
so the model's place continues to follow the drawing. An atom the absorbed molecule
had already lost gets a short id that no drawing has. The signature still spells the old ids, so
`renameModel3dAtoms` ends it with a mark that no drawing's signature has: a model carried from the
absorbed molecule stays outdated, whatever is deleted or undone later, until it is stored again
(undoing the join itself gives back the record from before it). The host's own model is not renamed,
so it is current again if the host returns to the drawing it was made from. A damaged record is
carried over untouched. When one of the two molecules is tilted past 90 degrees, the stored view of the
absorbed model no longer lines up after the join; it is never painted, because the join makes that model
out of date and a new one is made without the old view.

A model stays **current** after these:

- isotopes, colors, fonts, bond styles without meaning (bold, dashed-single, dashed second line,
  depth weight) and hydrogen bonds;
- moving, turning, scaling, stretching, two flips, and a flip of a drawing without wedges or closed
  CDXML groups;
- Clean Up that keeps the molecule;
- group and ungroup;
- copy, paste, cut, Duplicate and paste into another document (atom ids stay molecule-local, so the
  copy's record needs no rewrite).

Some harmless edits still make a model outdated. The signature is deliberately stricter than the
chemistry, and a false "outdated" is preferred to a wrong "current":

- a ligand of a wedged center dragged so that the turn order of its neighbors changes, or Clean Up
  redrawing such a center in another turn order;
- an atom placed exactly in line with a wedged center's neighbors, or with a double bond (the turn
  reads 0);
- a flip of a drawing whose wedges do not make it chiral (a meso or misplaced wedge);
- a label respelled with the same meaning (`Me` and `CH3`, `OMe` and `MeO`);
- atoms or bonds in another array order, or a bond drawn from the other end;
- an atom deleted and drawn again under a new id. The app may give the new atom the old id; if it
  is then the same atom with the same bonds, the model is rightly current;
- a CDXML file opened without a recorded label side for a side-dependent label (`SCN`), where
  opening records it. The 3D Workshop makes models only for documents already open, which carry
  the record.

## Checking stereochemistry is the producer's job

The signature only says whether the drawing changed since the shape was stored. It does not prove
that the shape has the drawing's stereochemistry. The code that makes a shape must check its
stereocenters and double bonds against the drawing, as Spin 3D's flatten guard does, before it calls
`buildModel3dRecord`. A shape that fails that check must not be stored.

## Older versions

Released 1.x versions read `compatibility.unknown` as open metadata. They open a file with a model,
show the 2D drawing and write the record back. The test was run with the released code itself:
`git archive <tag> packages | tar -x -C <temporary folder>`, then that tag's own chem-core and
cdx-compat were bundled with esbuild (third-party packages from this checkout's `node_modules`, and
`@chemdraft/*` from the tag's own `packages`).
Each tag then opened this branch's JSON and `.chemdraft` envelope files and saved them again with
its own writer. The bundles were not committed. Results on 2026-12-25:

| Version | Opens without warning or newer-version notice | Same 2D drawing | Record equal after its own save (JSON and envelope) | Atom added there, then read here |
| --- | --- | --- | --- | --- |
| 1.2.5 | yes | yes | yes | outdated |
| 1.2.0 | yes | yes | yes | outdated |
| 1.1.1 | yes | yes | yes | outdated |

The envelope save warned only about the `OMe` label, which the same file without a model also
gets.

The files each version wrote are committed in
`packages/chem-core/src/__fixtures__/model3d/released/`. `packages/cdx-compat/src/model3dReleasedFiles.test.ts`
reads them on every run, and `apps/desktop/src/model3dStorage.test.ts` compares them with what the
app's writer makes today. The frozen 1.1.1 schema test in `packages/chem-core/src/model3d.test.ts`
proves that a file with a model is still a 1.1.1 file.

## Where else the record is proven

`apps/desktop/src/model3dStorage.test.ts` covers the following:

- save and open as JSON, as the `.chemdraft` envelope and as the session autosave, plus commit
  normalization;
- the clipboard, cut, Duplicate and paste into another document;
- move, scale, turn, flip, Clean Up, style, group and ungroup;
- the model's turn under those commands, checked by projection;
- join, split and relabel;
- undo and redo, also of attaching and removing;
- byte-equal exports for other programs with and without the record: CDXML apart from ChemDraft's
  own embedded copy and its hash, CDX, MOL V2000 and V3000, SDF and SMILES. The app's SVG and PDF
  are equal too for `show: "2d"`, and hold the model for `3d` and `both`;
- unchanged chemical identity.

`packages/chemdraft-cli/src/commands/model3dRecord.test.ts` and
`packages/chemdraft-mcp/src/model3dRecord.test.ts` cover the CLI and MCP. A native save keeps the
record, the chemistry results are the same, and the CLI's SVG, PDF and PNG are equal without the
record for `show: "2d"` and hold the model for `3d` and `both`.
`packages/chemdraft-cli/src/commands/model3dPicture.test.ts` proves that the crop and the PDF page
hold the model and that `render-document` reports a model it could not draw.

The pictures are proven by `packages/document-workflow-core/src/pageGrowthModel3d.test.ts` (page
export, page fit and an arrow's frame), `apps/desktop/src/model3dPictures.test.ts` (copies, the
Content crop, the chemistry beside them and the Export dialog) and
`packages/export-engine/src/storedModel3dPdf.test.ts`, which reads the PDF's own drawing operators for
every style and look, with and without the card.
