# The browser demo at chemdraft.ai/demo/

The demo is ChemDraft's own web build with its own page, running in a visitor's browser. It is **not one of
the four builds** ([four-builds.md](four-builds.md)): nothing is signed, notarized or attached to a GitHub
release. It is refreshed **once per release, after the release is published, from the release commit**: one build, shown
on a preview, approved, then published ([Put it online](#put-it-online)).

Nobody puts it on `chemdraft.ai` without the owner's OK ([Get the owner's OK](#get-the-owners-ok)). The build, the
check and the tests deploy and upload nothing; the Wrangler commands below are run by a person. The build may download
one file, the zip of the built-in plugin ([The built-in plugin](#the-built-in-plugin)).

## Commands

From the repository root, in a clean checkout with modules installed. Vite 7.3 needs Node 22.12 or newer, and the
repository recommends Node 24.

| To | Run |
|---|---|
| Build, assemble and check the files (label `preview`) | `node scripts/build-web-demo.mjs` |
| The same for a release (no label) | `node scripts/build-web-demo.mjs --release` |
| Build without a connection, with the plugin's zip at hand | add `--plugin-zip <file>` |
| Drive a real Chrome or Edge through the build | `node scripts/smoke-web-demo.mjs` (add `--release` for a release build) |
| Drive it through a copy that is already up | `node scripts/smoke-web-demo.mjs --url <address>` |
| Test the scripts | `npx vitest run scripts/build-web-demo.test.ts scripts/web-demo --maxWorkers=4` |

The Wrangler commands are in [Put it online](#put-it-online).

The version line on the page reads `ChemDraft X.Y.Z` with no label for a `--release` build. A build made from `main`
while a later version is in development shows that version with `preview`. For 1.2.6, build with `--release` from a
commit that has the 1.2.6 app so the page stops saying `preview`. The label is the only difference, and
`apps/desktop/package.json` carries the version.

About ChemDraft (and what its Copy Version button copies) also gives the build code, the first 8 characters of the
commit: `ChemDraft X.Y.Z · browser demo · build 1fcdf383`. A problem report names its build with it. A build made
without git has none.

## What it is

- One compile-time flag, `WEB_DEMO` (`apps/desktop/src/webDemo/flag.ts`), swapped for `flag.demo.ts` only by
  `apps/desktop/vite.demo.config.ts`. The desktop bundle is built from `vite.config.ts` and does not know the
  demo exists.
- Its own page, `apps/desktop/demo.html`, built to `demo/index.html`; its own folder, `dist/web-demo-site/`.
- It leaves out what cannot work in a browser (installing and managing plugins, Preferences, the tour, the 3D debugger,
  online search, the automation bridge; the list is `webDemo/hiddenCommands.ts`). Hidden, never shown disabled.
- One plugin is built in and ready to use: the NMR Shift Predictor, with its four commands in the Analyze menu
  ([The built-in plugin](#the-built-in-plugin)).
- Every floating toolbar and panel but Main has a close button at the right end of its title bar (the desktop's are
  native windows with their own), and a tall panel stays inside its frame in a low window (`webDemo/webDemo.css`). A panel
  that opens, and every panel when the window is resized, moves left until all of it is inside the window (never
  closer than 8 pixels to the left edge), by its measured width, before the first paint. Main keeps its own rule, and
  a drag keeps its limits.
- The 3D Workshop is there as in the ordinary browser build. Its settings panel is that build's own, with its own close
  button and its own rule for staying in the window.
- Save starts a download. A browser never tells the page whether the file was kept, so a drawing that was saved with a
  download still asks before it is lost: closing or reloading the page asks while any tab saved in this visit has an
  object on a page, and closing that tab asks "Close this drawing?" (Cancel, Close, Save again), also when it has no
  unsaved changes. A drawing opened from a file and not changed, an empty page, and a tab never saved keep the
  ordinary rules.
- The demo bar has Undo and Redo buttons, directly right of the Help menu. `DemoBar.tsx` places them from the measured
  right edge of the last menu title and hides them until it is measured. Redo's arrow is mirrored on an inner group
  because Safari ignores a transform on the outer svg. They run the app's own Edit > Undo and Redo, never take the
  focus from the drawing or an open text field, and are unavailable (`aria-disabled`, so a focused button keeps its
  focus) when there is nothing to do; any text field with the focus keeps them on, since text has its own undo. The
  buttons and, on a Mac, Ctrl+Z and Shift+Ctrl+Z outside a text field (`webDemo/undoKeys.ts`) are there for visitors
  whose browser or extension keeps Cmd+Z from the page. An extension that keeps websites from using keyboard
  shortcuts can take Ctrl+Z too; the demo does not work around it, since the visitor chose it, and the buttons always
  work. The tooltips and the Edit menu show the usual key names for the system (`webDemo/text.ts`).
- A window narrower than 900 pixels gets a short page, and the app's code is not loaded.
- Drawings never leave the computer. See [Connections the page makes](#connections-the-page-makes).

| File | What it is |
|---|---|
| `scripts/build-web-demo.mjs` | Builds, assembles and checks `dist/web-demo-site/`, then writes the record. |
| `scripts/web-demo/checks.mjs` | The build's checks, as pure functions (the test feeds them a made-up folder). |
| `scripts/web-demo/nmr-predictor.pin.json` | The built-in plugin's release: version, address, size, SHA-256 and license files. |
| `scripts/web-demo/plugin.mjs` | Gets that zip, checks it against the pin, and unpacks it. |
| `scripts/web-demo/served.mjs` | Fetches every file of the build from an address and compares it with the local file (the first check of `--url`). |
| `apps/desktop/src/webDemo/demoPlugin*` | The app's side: the manifest check during the build, the registration, the loading line, and the licenses in About. |
| `scripts/smoke-web-demo.mjs` | Drives a real Chrome or Edge through the demo. |
| `scripts/web-demo/serve.mjs`, `cdp.mjs`, `menuWords.mjs` | The local server (it applies `_headers` and answers a missing file, a forward and a 304 as Cloudflare does), the browser driver, and the words no menu may hold. |
| `cloudflare/demo-headers.txt` | The security headers. Copied to `_headers` in the folder. |
| `cloudflare/demo.wrangler.jsonc` | The live Worker, `chemdraft-demo`: assets only, with the two routes on `chemdraft.ai`. |
| `cloudflare/demo-preview.wrangler.jsonc` | The preview Worker, `chemdraft-demo-preview`: the same folder on one `workers.dev` address, and no route, in any commit. |
| `scripts/build-web-demo.test.ts`, `scripts/web-demo/plugin.test.ts`, `scripts/web-demo/served.test.ts` | The tests of all of the above, except the browser driver's start and stop. The app's side has its tests beside it. |
| `scripts/web-demo/cdp.test.ts`, `fixtures/fake-browser.mjs` | The tests of the browser driver's start and stop, with a small stand-in program instead of a browser (Node only, so they run on macOS, Linux and Windows). |

The demo is a Worker of its own because a website deploy (`cloudflare/wrangler.jsonc`) replaces the whole `site/`
folder, and a demo inside it would be deleted by the next one. A website deploy does not touch these Workers, and they
never touch the website's. There are two of them so that no file changes its meaning: the preview file can never reach
`chemdraft.ai`, and the live file always does. Both serve the same folder with the same settings, so the build that was
shown is the build that goes live.

## Build it

`build-web-demo.mjs`, in order:

1. Removes `dist/web-demo-site.build.json` and `dist/web-demo-site/`, the record first (so that a folder that cannot be
   removed is not vouched for by an old record) and then the folder of the last
   build, before anything else can fail, so that an old build is never mistaken for this one. Then it refuses a
   checkout with uncommitted changes. `--allow-dirty` goes on for a local trial that nobody uploads.
2. Gets the built-in plugin's zip, checks its size and SHA-256, and unpacks it into `dist/web-demo-plugin/`
   ([The built-in plugin](#the-built-in-plugin)).
3. Runs Vite with `apps/desktop/vite.demo.config.ts`. That config swaps in `flag.demo.ts`, and swaps
   `src/buildStamp.ts` (which names the session that wrote it) for a module with the same export holding the
   version and the short commit, for the app and for the workers. It stops if either real file loads anyway.
   It also checks the plugin's manifest with the app's own schema, and stops when the plugin's API version does not fit
   the app's.
4. Assembles `dist/web-demo-site/`: the build in `demo/` with `demo.html` renamed `demo/index.html`,
   `demo/chemdraft-icon.png` (from `site/assets/`), the plugin in `demo/plugins/<plugin id>/<version>/`, and `_headers`
   at the top.
5. Checks the folder, and fails naming each file when:
   - a file is over 25 MiB, or there are more than 20,000 files (Cloudflare's limits; 20,000 files is the limit on the
     free plan), or a `.map` file is present;
   - a text file holds the checkout's folder name or branch name, the home folder path, the checkout's path, or the
     current `CURRENT_BUILD_STAMP` and its suffix. (A suffix that is an ordinary word can turn up in the app's own text
     by chance, so choose a suffix that is not one.) A folder or branch name that is a plain word (`site`, `main`,
     `molecules`) is searched only where it is part of a path or of the `name [branch]` window label, because the
     app's own text holds such words everywhere; the default branch is not searched, nor is a folder named
     `ChemDraft` (any case, what a plain `git clone` makes; the full path is still searched). A binary file with such
     a path in it is only noted, since the rule is for text;
   - the automation bridge is there: `__CHEMDRAFT_AGENT__` anywhere (stricter than "assigned": the name alone means
     the code that installs it stayed), `chemdraft.agentBridge` or `chemdraftAgentBridge`;
   - `demo/index.html` has an inline script, an inline event handler, a `<base>`, a load from another site, or lacks
     its title, description or canonical link (`https://chemdraft.ai/demo/`);
   - the demo flag was not swapped in: the scripts must hold `ChemDraft browser demo` and `Open Issue Page` (the app
     has them only with the flag on) and must not hold `Would you like to email a crash report?` or `Send a crash
     report?` (only with the flag off). The swap compares paths, and a checkout reached through a linked folder
     could miss it and quietly build the normal app. The test checks these texts are still in the app's source. The
     plugin's own scripts are left out of this check: they say nothing about the app;
   - a file under `demo/plugins/` is missing, is not in the pinned release or differs from it by one byte, or is of a
     kind with no known content type, or the app does not name the folder the plugin is in.
6. Writes `dist/web-demo-site.build.json` beside the folder (not in it, so it is never uploaded): version, label,
   full commit, the plugin with its version and the SHA-256 of its zip, file count, total bytes, and `filesSha256`,
   the SHA-256 of the text of the sorted file list (`<sha256 of the file>␠␠<path>` and a newline, for every file, like `sha256sum` output). A failed build leaves no
   record, and the browser check will not run on a folder without one.

## The built-in plugin

Of the official plugins only the NMR Shift Predictor runs without a program on the visitor's computer. It is the released
package, unchanged: the demo adds no code to it and takes none away.

**How it gets in.** `scripts/web-demo/nmr-predictor.pin.json` names one release: version, address, size and SHA-256. The
build takes the zip from `--plugin-zip <file>` when that is given, else from `.web-demo-cache/` (ignored by Git), else
from the pinned address, and keeps a download in that folder. Wherever it came from, its size and SHA-256 are checked on
every build, and any difference stops the build; a wrong file in the cache is never replaced, only named. The build
refuses a zip with an unsafe path and one with a license file the pin does not list.

**How it runs.** The page holds only the plugin's manifest. The four commands are registered at the start through the path
the desktop app uses for a packaged plugin, and no file under `/demo/plugins/` is asked for until a visitor asks for a
prediction or reads a license in About, which loads that one small file. "Loading the NMR predictor…" is on the page from
the start of a prediction to its end, well or badly, until that command has worked once. The result opens in a panel
inside the window, which can be moved, scrolled, enlarged and closed; its Copy and Export (JCAMP-DX, PNG, SVG, PDF) work
in a browser.

The four commands share that panel, so they run one after another, each on what was selected when it was asked for.
Closing the panel cancels the running one and all that wait, and ends the plugin's worker when one runs. So closing the
panel stops a prediction that hangs, such as one whose model download stalled: the next prediction starts a new worker
and loads its files again, without a reload of the page. The plugin's first file is fetched before the first panel opens,
so a hang there has no panel to close and ends by itself after 60 seconds. It is fetched again after the plugin's worker
was lost, and an older panel may still be open then: closing that panel cancels the wait. When nothing runs, the worker
stays for the next prediction.

**When a file does not arrive.** The rest of the app works, and the next prediction tries again:

- The plugin's first file (it gets 60 seconds, and it is fetched again after its worker was lost) or its worker: the
  status line says that the predictor could not load.
- A model file: the plugin falls back, and the report says that the model is unavailable. What an atom then gets depends
  on the atom and the nucleus: a value from the lookup table, an estimate, or no shift at all. The report labels each
  value with its method. The demo then ends the plugin's worker, because that worker would never ask for the file again;
  the next prediction starts a new one.
- A model file that neither arrives nor fails: close the panel and predict again. For the plugin's first file there is
  usually no panel to close yet, so wait for its 60 seconds to end and predict again. (When the file is fetched again
  after the worker was lost and an older panel is open, closing that panel ends the wait.)

**Its policy.** A worker takes its rules from its own script's response, so `cloudflare/demo-headers.txt` gives
`/demo/plugins/*` the policy that the desktop app gives installed plugins (`INSTALLED_PLUGIN_WORKER_CSP`), not the page's
wider one. It allows no `'unsafe-eval'` and no other site. A test compares the two.

**Its licenses.** The plugin's code is under the MIT License. **The prediction data is not:** it has its own licenses
(the nmrshiftdb2 Database License, which is derived from ODbL, and CC BY 4.0). Never call the data MIT. All of the
license files are on the site, and a visitor reads them in About ChemDraft, under "Open-source components and
provenance". The list is `notices` in the pin file.

**Size.** With version 0.5.0 the site is 183 files and 122.8 MiB (measured 12-24-2026). The plugin is 20 of those files
and 42.2 MiB of that; its largest file is 10.7 MiB, under Cloudflare's 25 MiB. A visitor who never asks for a prediction
downloads none of it, apart from a license file read in About. The whole plugin is about 18 MB when compressed. By the sizes in its zip, a first ¹³C prediction
needs about 10 MB, and the other nuclei add their own model files later (not measured over a network).

**Move to a newer version:**

1. In the pin file, change `version`, `url`, `bytes` and `sha256`. The release page has the zip and a `.zip.sha256` file;
   take the size and the SHA-256 from the zip you downloaded and compare the SHA-256 with that file.
2. Read the new release's `LICENSE`, `THIRD_PARTY_NOTICES.md` and `dataLicenses` (in its `package.json`), and bring
   `notices` up to date: each file, what it is and what it covers. The build stops when a license file is not listed.
3. Build. It stops when the plugin needs a newer plugin API than the app has: the demo then waits for that app version.
4. Run the browser check, which makes a real prediction, and bring the numbers under **Size** up to date.

The version is part of the folder's name, so files of two versions never mix in a browser's cache.

## Check it

`smoke-web-demo.mjs` serves `dist/web-demo-site` on `127.0.0.1` with the same `_headers` rules Cloudflare applies
(or takes `--url`, which also checks the headers on the wire, and checks the address it was given, `www` included), starts a real Chrome or Edge headless with a
throwaway profile, and prints one line per check (`ok`, `FAIL`, `info`). It exits 1 on any failure and needs no
package (it uses Node's own `WebSocket`).

**It drives Chrome or Edge only.** A pass says nothing about Firefox or Safari: those have to be looked at separately,
by a person.

When it serves the local folder, it first compares the folder with `dist/web-demo-site.build.json`, computing
`filesSha256` as the build does, and stops with a message when there is no record, the folder does not match it (an
old or changed build), or the record's label is not the one this run wants (empty with `--release`, `preview`
without). It then prints the version and the commit it is checking. With `--url` the first check fetches every file of `dist/web-demo-site` (but `_headers`, which is never served) from that
address, a few at a time, without a cache and with one more try for a dropped connection, and compares each with the local
file, after the same comparison of the folder with its record. So it proves that the address serves this exact build, not
the old one that can still answer for a minute after a deploy. It names up to five files that differ, says that the address
serves another build or has not finished updating, and fails the run. The files are at `<origin>/demo/...`, so the
origin of the address decides. In a checkout with no build, the run goes on as before and says that the files were
not compared.

It closes its browser and server and removes its profile when possible and its download folder when it ends.
After Ctrl+C, a stop signal, or its own stop after 15 minutes, it still tries to close the browser, but the download folder (`chemdraft-smoke-downloads-...` in the temporary folder) is left for the system's own clearing of
temporary files; the server lives in the same process and ends with it.

If the browser starts itself again, the check follows the second browser through its debugging port.
It asks the browser to close over that connection, or stops the process it started through Node's handle.
Without proof that the browser closed, it leaves the profile folder and prints a warning; a stop signal always prints it.
On Windows, look by hand after every run, and match the folder named in the warning to the browser's command line
before stopping it. Inspect the command lines with:
`Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*chemdraft-smoke-*' } | Format-List ProcessId, CommandLine`.

Options:

- `--browser <path>` names the browser; otherwise it looks in the usual places on macOS, Windows and Linux (and
  `CHROME_PATH`).
- `--release` expects no label after the version, in the record and on the page (without it, `preview`).
- `--screenshots <folder>` keeps a picture at each step.

It checks:

- **Headers:** the `/demo/` policy and no-transform, `/demo` redirecting, a 404 for a missing file, a hashed file
  with exactly `public, max-age=0, must-revalidate` (kept by the browser, asked about again each time, never a year)
  and the policy once, a hashed file asked about again with its `ETag` in `If-None-Match` answering 304 (no `ETag` is a
  failure; the tag goes back exactly as it came, weak or not, with the same `Accept-Encoding` as the first request),
  and a missing file under `/demo/assets/` answering 404 with no `max-age` above 0. The 304 is what keeps a returning
  visit short, since every file is asked about each time.
- **Search engines:** on a `workers.dev` address, `X-Robots-Tag: noindex` on the page, on a hashed file and on a
  missing file; on any other address (this computer included), that header on none of them.
- **The whole run** (the prediction and the plugin's workers included): no request to another site, no console error, nothing blocked by the policy, workers
  included. It also lists the worker scripts that started.
- **Drawing:** a ring drawn by a real click, undo, the demo bar's Undo and Redo (the ring goes and comes back, the drawing area keeps the focus, and on a Mac Ctrl+Z undoes it), `CC(=O)Oc1ccccc1C(=O)O` pasted by a real paste, the Inspector
  showing C9H8O4, Spin 3D starting (its overlay, `data-spin3d-overlay`, is on the page), Copy As SMILES and PNG, Save downloading a `.chemdraft` file (XML, with the
  molecule's atoms in it), SVG export downloading an SVG.
- **3D Workshop:** opened from the Structure menu for aspirin, its settings panel and the model are on the page, the
  model is finished (Draw 3D View becomes enabled) with no word that atoms can't be pulled, which is what a failed
  3D engine says, and the panel's 2D button puts the drawing back.
- **The built-in plugin:** nothing under `/demo/plugins/` asked for before a prediction; "Predict ¹³C NMR Shifts" shows
  that it is loading (the line is in the window, not hidden and not covered), then opens a panel in which all nine of
  aspirin's carbons are GNN predictions, where aspirin's are, with no notice that the model was unavailable or failed; the
  panel is inside the window and off the demo bar, scrolls, moves, copies a PNG, downloads SVG, PNG, PDF and JCAMP-DX, and
  closes; a ¹H prediction whose panel is closed while it still loads (its model file is held back over the browser's
  debugging connection until then, and the check fails if no such request was held) leaves no panel and no loading line
  two seconds later, and the ¹³C prediction after it is made by the model again; "Predict ¹H NMR Shifts" passes the same check with its own
  model file (at least five GNN predictions; only the model's predictions are counted, so the value of the acid's proton
  is not checked); each plugin file they loaded has a usable content type and exactly one policy, the
  installed plugins', in the 200 and in the 304, and a missing plugin file has it in its 404; About shows each license file.
- **Panels:** at 1440×780 the Inspector's content ends inside its frame and the frame inside the window; at 1024×700
  the open Inspector and its close button are inside the window, after the resize and when it is opened there; its
  close button closes it; the Main toolbar has none.
- **Build code:** when there is a build record, About's build code is the first 8 characters of the record's commit.
- **Words:** the hint gone after the first object; "Browser demo", the version and "Your drawings stay on your
  computer." visible; none of Preferences, Plugins, Insert Table, Customize, 3D Debugger or Tour, and no item named
  Settings, in any menu (menu bar, submenus, right-click menus). Each right-click (on the blank page and on the
  molecule) must open a menu with items, the molecule's with a "Cut" (the blank page's menu has none, so it cannot be
  mistaken for it), and its submenus are opened and read too. "Drawn Structure Settings" is a
  panel that works.
- **Leaving:** the browser's warning on reloading with unsaved work, and none on a page with nothing to lose; after a
  Save, closing the tab asks, Cancel keeps it, and a reload asks.
- **Closed doors:** the automation bridge off with `?agentBridge=1` and with the localStorage flag.
- **Sizes:** every Main toolbar button inside the window and the demo bar over no menu or tab at 1440×780, 1280×640
  and 1024×700; at 390×844 the small-window page, with none of the app's files requested.

## Connections the page makes

What is **known** was read in Cloudflare's documentation or seen in a run of the check; what is **assumed** has not
been seen on `chemdraft.ai/demo/` and is the first thing to look at once a preview or the live address exists.

**The page itself.** Known: it loads only its own files, from its own address (`/demo/...`). The policy in
`cloudflare/demo-headers.txt` allows nothing else (`default-src 'none'`, `connect-src 'self'`, no other site in any
directive). A run on macOS with Chrome 159 (12-23-2026) made no request to another site, had no console error, and
nothing was blocked. It started four workers, all from script files and none from a blob, so `worker-src` is
`'self'`; a blocked worker fails the check. That run was before the plugin was built in. The plugin's files come from
the same address, and its policy allows no other. Following the "Download the app" link or the issue page is the visitor's
own navigation, not a request the page makes. Nothing from a drawing is sent anywhere.

**Network Error Logging (`NEL` and `Report-To` headers).** Known: Cloudflare adds these to responses (seen on the
live site on 12-23-2026). A browser that gets them reports a failed connection to the site to
`a.nel.cloudflare.com`. That is the browser's own report, not a request from the page, so the policy cannot stop it
and the check cannot see it. Cloudflare documents a per-zone switch (dashboard toggle, or
`PATCH /zones/{zone_id}/settings/nel`) and a permanent opt-out through Support. Assumed: the demo, being on the same
zone, gets the same headers; a report holds the address and the kind of error, not a drawing (this is the NEL
standard's content); the edge adds them after the Worker, so `_headers` cannot remove them (`! NEL` was not tried).
Switching it off is a zone-wide setting for the whole site, which is the owner's call. The `workers.dev` preview is
not the same host and may show different headers: `smoke-web-demo.mjs --url` prints every header on `/demo/` that
`demo-headers.txt` does not set.

**Web Analytics (the page counter).** Known: the website's privacy page says it is used. Cloudflare can insert a
script from `static.cloudflareinsights.com` into HTML on its way out. The demo must not load it, for two reasons,
both in place:

1. The policy blocks it (`script-src 'self'`). Known to work, but a blocked script is an error in every visitor's
   console, so a policy alone is not enough.
2. The page is sent with `Cache-Control: public, max-age=0, must-revalidate, no-transform`. Cloudflare's Web
   Analytics FAQ says that with `Cache-Control: public, no-transform` its proxy cannot change the page, so the script
   is not inserted. `no-transform` is on the page only: Cloudflare also turns off its own compression for a response
   that is not already compressed, and the files in `/demo/assets/` are several megabytes.

Assumed: the directive is honored among other directives (the documented example is exactly `public, no-transform`)
and for a Workers assets response on a route. The `workers.dev` preview proves nothing about this, since insertion is
for hosts proxied on the zone. To check once the routes are live: view the source of `https://chemdraft.ai/demo/`,
search for `cloudflareinsights`, and open the console. One consequence: the demo page is not counted by Web
Analytics.

## Get the owner's OK

Two separate OKs from the owner. Neither is covered by this document, and an OK for one build does not cover the next:

1. **To publish a preview.** The preview is **not locked**: anyone who has the address can open it. Search engines are
   asked to stay away (`X-Robots-Tag: noindex`), which is only a request. It is not linked from `chemdraft.ai`, the
   README, a pull request or anywhere else public, and its address is written in none of them: give it to the owner,
   and to no one else.
2. **To go live** on `chemdraft.ai/demo/`, for that very build. The owner is shown the preview address and the
   `commit` and `filesSha256` of the build ([Preview](#preview)), and the yes is to those.

## Put it online

The commands are written for a macOS or Linux shell. On Windows, run them in Git Bash, because PowerShell's `curl` may
be another program and it has no `grep`.

From the repository root, in a checkout with modules installed. Each step needs the owner's Cloudflare login
(`npx wrangler@4 login`); no token is kept in the repository. Nothing below runs without the owner's OK. The two Worker
files never change meaning, so a command does the same from any commit: the preview file has no route and can never
reach `chemdraft.ai`, and the live file always does.

### Preview

For an update only, save the live build once before step 2 replaces it. First make sure the folder is the live build:
`node scripts/smoke-web-demo.mjs --release --url https://chemdraft.ai/demo/` (without `--release` when the live
build's label is `preview`) must pass its first check, "the address serves the files of dist/web-demo-site" (a rejected
preview may be there instead). Then copy `dist/web-demo-site` and `dist/web-demo-site.build.json` somewhere safe so
[Undo it](#undo-it) can restore them, and write down beside the copy the id of the version that has all the traffic
(`npx wrangler@4 deployments list --config cloudflare/demo.wrangler.jsonc`), because the copy belongs to that
version. If the live version has changed since, save the copy again. If the live build is no longer at hand, build its
commit again.

1. `git checkout <the release commit>`
2. `node scripts/build-web-demo.mjs --release` (without `--release` while that version is not out)
3. `node scripts/smoke-web-demo.mjs --release` (the same)
4. `npx wrangler@4 deploy --config cloudflare/demo-preview.wrangler.jsonc`. It prints the address,
   `https://chemdraft-demo-preview.<account>.workers.dev`. Wait a minute before the next step: the new version does not
   reach every one of Cloudflare's servers at once.
5. `node scripts/smoke-web-demo.mjs --release --url https://chemdraft-demo-preview.<account>.workers.dev/demo/`, with
   the address it printed (without `--release` while that version is not out). Its first check fetches every file
   from that address and compares it with `dist/web-demo-site`, so a pass proves that the address serves this exact
   build. If it says that the address serves another build or has not finished updating, wait a minute and run it again.
6. Only after that check passed, give the owner that address and the `commit` and `filesSha256` from
   `dist/web-demo-site.build.json`, and wait for the yes. Put up no other build at that address until the owner has answered, because the yes is to what the owner
   sees there.

### Go live

Only after the owner's yes to that build, from the same checkout, and **without building again**.

The checks below carry `--release`, which is right for a build with no label. The first go-live may happen while the
version is not out, with a build labeled `preview`. For such a build, leave `--release` off every
`smoke-web-demo.mjs` command in this section: the check wants the label the build has, and fails on the other.

1. `node scripts/smoke-web-demo.mjs --release`. It stops, saying why, when `dist/web-demo-site` is not the build that
   `dist/web-demo-site.build.json` describes.
2. Compare the record's `filesSha256` with the one the owner approved. If it differs, stop: it is a different build.
   (Building the same commit again is meant to give the same files, so the value is what tells.)
3. Look at the site as it is now, at both addresses the live Worker answers on, with one command each that shows the
   page's title and the status code (404, 200 and so on):
   - `curl -s -w '\n%{http_code}\n' https://chemdraft.ai/demo/ | grep -E '<title>|^[0-9]{3}$'`
   - `curl -s -w '\n%{http_code}\n' https://www.chemdraft.ai/demo/ | grep -E '<title>|^[0-9]{3}$'`

   If you have just taken the demo off, wait until both answer `404` with the website's title before you go on. If they
   do not show the same thing (for example after an undo that was only half finished), stop and find out why before
   you deploy. Write down what they show, because [Undo it](#undo-it) decides by it.
   - `404` **and** the title "Page not found · ChemDraft" (the website's own 404 page): the demo was not on the site
     before this deploy, so there is nothing to go back to. Treat this deploy as a first time, and skip
     `deployments list`, whatever it would show.
   - `200` and a title that starts with "ChemDraft in your browser": it was live before this deploy. Open
     `https://chemdraft.ai/demo/?window=about` and write down its whole version line, label and build code. Then run
     `npx wrangler@4 deployments list --config cloudflare/demo.wrangler.jsonc` and write down the id of the version that
     has all the traffic. That is what goes back if the deploy is undone. If that command fails, or shows no version
     with all the traffic, stop: do not deploy without knowing what to go back to.
   - Anything else: stop and find out why. That includes a `200` with another title, a `404` with another title or
     none (a broken demo can answer `404` too), and no output at all.
4. `npx wrangler@4 deploy --config cloudflare/demo.wrangler.jsonc`. Wait a minute before the next step: the new
   version does not reach every one of Cloudflare's servers at once.
5. `node scripts/smoke-web-demo.mjs --release --url https://chemdraft.ai/demo/`
6. `node scripts/smoke-web-demo.mjs --release --url https://www.chemdraft.ai/demo/`

   Each first fetches every file from its address and compares it with `dist/web-demo-site`, so a pass proves that the
   address serves this exact build. If one says that the address serves another build or has not finished updating,
   wait a minute and run it again; do not go on while it fails.
7. The first time only (the answer in step 3 was `404` and the website's title), look at what the check cannot:
   - `curl -sI https://chemdraft.ai/demo/`: one policy, `no-transform`, and the `NEL` and `Report-To` headers if they
     are there;
   - the source of the page: no `cloudflareinsights`;
   - `curl -sI https://chemdraft.ai/demo`: a redirect to `/demo/`;
   - `https://chemdraft.ai/demo/nothing`: a 404;
   - `https://chemdraft.ai/demo?x=1`: the demo, not the website's 404;
   - `https://chemdraft.ai/`: still the website.

   Cloudflare's documentation says a route takes precedence over a custom domain on the same host and that the most
   specific pattern wins; this is the first run of that. The routes are `chemdraft.ai/demo*` and
   `www.chemdraft.ai/demo*`, so every address that starts with `/demo` belongs to this Worker from then on, and the
   website must not use one.
8. Last, once the live page passes, take the preview down:
   `npx wrangler@4 delete --config cloudflare/demo-preview.wrangler.jsonc`. It asks "Are you sure you want to delete
   chemdraft-demo-preview? This action cannot be undone." Answer yes only when the name in the question is
   `chemdraft-demo-preview`; `chemdraft-demo` is the live page. (The question is from Wrangler's source; its
   documentation page lists no prompt.) Then check that the address no longer answers:
   `curl -sI https://chemdraft-demo-preview.<account>.workers.dev/demo/` must not return a 200.

### Undo it

Decide by the answers written down in step 3 of [Go live](#go-live) (both addresses showed the same), not by memory:

1. **The demo was not on the site before this deploy** (`404` and the website's title), so there is nothing to go back to: remove the two
   routes of the `chemdraft-demo` Worker in the Cloudflare dashboard (Workers & Pages, `chemdraft-demo`, Settings,
   Domains & Routes). The website answers those addresses again and is not touched. A later `deploy` of the live file
   puts the routes back.
2. **It was live before this deploy** (`200` and the demo's title): `npx wrangler@4 rollback <the noted version id> --config cloudflare/demo.wrangler.jsonc`,
   always with the id from step 3. A plain `rollback` goes to the version uploaded before the latest one, which is not
   necessarily the one that was live. Rollback changes the version, not the routes.

Last, look at `https://chemdraft.ai/demo/` and `https://www.chemdraft.ai/demo/` again, with the command of step 3, and
check that both show what they showed before the deploy.

After undoing an **update** (case 2), the status and the title are the same for both versions, so they do not show which
one is served. Also check that the version you put back is the one served:

- `npx wrangler@4 deployments list --config cloudflare/demo.wrangler.jsonc` shows the noted id with all the traffic:
  that is the version set to get the traffic;
- the whole version line at `https://chemdraft.ai/demo/?window=about` (reload it, after a minute) is the old one
  written down in step 3, not the new build's: that is what is really served. If both builds have the same line, it cannot
  tell them apart. Move the new build's folder and record away, then put the old ones back at `dist/web-demo-site` and
  `dist/web-demo-site.build.json`. Run `node scripts/smoke-web-demo.mjs --release --url https://chemdraft.ai/demo/`
  (without `--release` when the build's label is `preview`) from a checkout of the old build's commit, because the
  check takes the expected app version and the header rules from the checkout. It checks the folder against its
  record, then compares every served file, which does not include `_headers`.

(Rollback and route removal are from Wrangler's and Cloudflare's documentation and have not been run for these
Workers.)

**Visitors during an update.** The files in `/demo/assets/` have content hashes in their names, and an update
replaces them, so the old files are gone. A page left open during an update can miss any file it asks for again, such
as a new worker or a second Spin 3D, and not only a file it never loaded. A reload helps. The browser keeps each file
under `/demo/` but asks about it again every time, and a "not found" answer is never kept for a year, so a visitor who
asked for a new file a moment too early gets it on the next reload.

That is why hashed files are not marked "keep for a year" (`max-age=31536000, immutable`). A `_headers` rule cannot
tell a 404 from a 200, and Cloudflare sent that header with a 404 too (seen on the preview). The comments in
`cloudflare/demo-headers.txt` say the same; read them before adding that rule back.
