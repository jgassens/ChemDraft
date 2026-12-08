# MainWindow move verifier

`verify-toplevel-move.mjs` compares adjacent split steps. It checks that top-level declarations and
their comments are conserved, identifier bindings and `MainWindow.tsx` exports are preserved, and
module loads and top-level effects stay in order. It also checks that existing split files are
unchanged, that split imports form an acyclic graph with no attributes or edge back to
`MainWindow.tsx`, and that outside imports carry their original attributes. Use `--base` and
`--head` for Git refs, or
`--base-root` and `--head-root` for directory snapshots.

`pure-allowlist.json` records 12 reviewed initializers from Git blob
`3e338e9cc42db927cdb937d9f596b36cf8db49ed`. Each hash is SHA-256 over the UTF-8 encoding of the
TypeScript initializer node's `getText()` on that blob. This includes whitespace and comments
inside the node and excludes the declaration name, type annotation, `=`, and surrounding trivia.
The Git blob ID and the initializer hashes were verified against the original blob when the table
was generated. Each comparison uses the name and exact initializer hash so adjacent steps can be
checked without Git history. The original literal initializer rules also apply.

The decision is to pin initializer text and check bindings without pinning the entire
`MainWindow.tsx` blob for each step. From S1-10 onward, each step uses the previous step's output
as its base, so a per-step blob pin cannot work. In the file containing the initializer, `memo`
and `lazy` must resolve to the corresponding named value import from `react`, and `WeakMap`
must resolve to the global. QP-08 still holds for pull requests from outside the plan: those that
edit `MainWindow.tsx` wait until the refactor (stages 1 to 5) is done, then rebase once, and the
owner may name exceptions. The remaining 1.2.4 fixes edit `MainWindow.tsx` in place.

On either side, direct `eval` calls, JSX pragma comments, writes to collection names or members of
the named global objects, collection-named enum or namespace members, unapproved references to the
two style sources, and writes to the pinned memo arguments or React imports produce one `USAGE`
line with the file, line and column and exit 2. These checks inspect syntax and lexical bindings
across the corpus.

The global member write exceptions in `pure-allowlist.json` require both the nearest named enclosing
function and the SHA-256 of the exact statement text from the same blob, including the semicolon.
All three statements are in callbacks inside `MainWindow`.

- `window[AGENT_BRIDGE_GLOBAL_NAME] = installedBridge;` runs only after load during bridge
  installation. Its fixed constant key cannot rebind `Map`, `Set`, `WeakMap`, `WeakSet`, `memo`,
  or `lazy`.
- `window.document.title = title;` runs only after load and assigns a plain string to
  `document.title`.
- `delete window[AGENT_BRIDGE_GLOBAL_NAME];` removes the bridge's own fixed-name global on
  teardown after load. It cannot rebind `Map`, `Set`, `WeakMap`, `WeakSet`, `memo`, or `lazy`.

`exportDialogHintStyle` and `exportDialogButtonStyle` can be used in object spreads or as the whole
value of a JSX `style` attribute on an intrinsic element such as `<p>` or `<button>`. These JSX
reads happen during render, after every load-time spread has copied its properties. Only host
elements qualify because a component could mutate the object it receives. Other JSX attributes,
nested uses inside an attribute, and writes to either object are refused.

## Accepted residuals

- **A9.** React 19 development builds call `console.createTask` inside `lazy()`. The relative order
  of that development-only call can change without an app-observable effect.
- **TDZ.** A load-time call can reach a moved binding before its original declaration without
  detection. This pre-existing temporal dead zone gap was audited for the 12 allowlisted
  declarations during review.
