# The browser demo at chemdraft.ai/demo/

The demo is ChemDraft's own web build with its own page, running in a visitor's browser. It is **not one of
the four builds** ([four-builds.md](four-builds.md)): nothing is signed, notarized or attached to a GitHub
release. It is refreshed **once per release, after the release is published, from a commit that has both the released
app and the routes** ([Go live or refresh](#go-live-or-refresh-after-the-owners-yes)).

Nobody puts it on `chemdraft.ai` without the owner's OK ([Get the owner's OK](#get-the-owners-ok)). The build, the
check and the tests deploy and upload nothing; the Wrangler commands below are run by a person.

## Commands

From the repository root, in a clean checkout with modules installed. Vite 7.3 needs Node 22.12 or newer, and the
repository recommends Node 24.

| To | Run |
|---|---|
| Build, assemble and check the files (label `preview`) | `node scripts/build-web-demo.mjs` |
| The same for a release (no label) | `node scripts/build-web-demo.mjs --release` |
| Drive a real Chrome or Edge through the build | `node scripts/smoke-web-demo.mjs` (add `--release` for a release build) |
| Drive it through a copy that is already up | `node scripts/smoke-web-demo.mjs --url <address>` |
| Test the scripts | `npx vitest run scripts/build-web-demo.test.ts --maxWorkers=4` |

The Wrangler commands are in [Three jobs](#three-jobs). Which of them is safe depends on whether the routes are in
`cloudflare/demo.wrangler.jsonc`.

The version line on the page reads `ChemDraft X.Y.Z` with no label for a `--release` build. A build made from `main`
while a later version is in development shows that version with `preview`. For 1.2.6, build with `--release` from a
commit that has the 1.2.6 app so the page stops saying `preview`. The label is the only difference, and
`apps/desktop/package.json` carries the version.

## What it is

- One compile-time flag, `WEB_DEMO` (`apps/desktop/src/webDemo/flag.ts`), swapped for `flag.demo.ts` only by
  `apps/desktop/vite.demo.config.ts`. The desktop bundle is built from `vite.config.ts` and does not know the
  demo exists.
- Its own page, `apps/desktop/demo.html`, built to `demo/index.html`; its own folder, `dist/web-demo-site/`.
- It leaves out what cannot work in a browser (plugins, Preferences, the tour, the 3D debugger, online search, the
  automation bridge; the list is `webDemo/hiddenCommands.ts`). Hidden, never shown disabled.
- Every floating toolbar and panel but Main has a close button at the right end of its title bar (the desktop's are
  native windows with their own), and its frame fits its content and the window (`webDemo/webDemo.css`). A panel
  that opens, and every panel when the window is resized, moves left until all of it is inside the window (never
  closer than 8 pixels to the left edge), by its measured width, before the first paint. Main keeps its own rule, and
  a drag keeps its limits.
- A window narrower than 900 pixels gets a short page, and the app's code is not loaded.
- Drawings never leave the computer. See [Connections the page makes](#connections-the-page-makes).

| File | What it is |
|---|---|
| `scripts/build-web-demo.mjs` | Builds, assembles and checks `dist/web-demo-site/`, then writes the record. |
| `scripts/web-demo/checks.mjs` | The build's checks, as pure functions (the test feeds them a made-up folder). |
| `scripts/smoke-web-demo.mjs` | Drives a real Chrome or Edge through the demo. |
| `scripts/web-demo/serve.mjs`, `cdp.mjs`, `menuWords.mjs` | The local server (it applies `_headers`), the browser driver, and the words no menu may hold. |
| `cloudflare/demo-headers.txt` | The security headers. Copied to `_headers` in the folder. |
| `cloudflare/demo.wrangler.jsonc` | A second, assets-only Worker, `chemdraft-demo`. |
| `scripts/build-web-demo.test.ts` | The tests of all of the above. |

The demo is a Worker of its own because a website deploy (`cloudflare/wrangler.jsonc`) replaces the whole `site/`
folder, and a demo inside it would be deleted by the next one. A website deploy does not touch this Worker, and this
Worker never touches the website's.

## Build it

`build-web-demo.mjs`, in order:

1. Removes `dist/web-demo-site/` and `dist/web-demo-site.build.json`, the folder and the record of the last
   build, before anything else can fail, so that an old build is never mistaken for this one. Then it refuses a
   checkout with uncommitted changes. `--allow-dirty` goes on for a local trial that nobody uploads.
2. Runs Vite with `apps/desktop/vite.demo.config.ts`. That config swaps in `flag.demo.ts`, and swaps
   `src/buildStamp.ts` (which names the session that wrote it) for a module with the same export holding the
   version and the short commit, for the app and for the workers. It stops if either real file loads anyway.
3. Assembles `dist/web-demo-site/`: the build in `demo/` with `demo.html` renamed `demo/index.html`,
   `demo/chemdraft-icon.png` (from `site/assets/`), and `_headers` at the top.
4. Checks the folder, and fails naming each file when:
   - a file is over 25 MiB, or there are more than 20,000 files (Cloudflare's limits; 20,000 files is the limit on the
     free plan), or a `.map` file is present;
   - a text file holds the checkout's folder name or branch name, the home folder path, the checkout's path, or the
     current `CURRENT_BUILD_STAMP` and its suffix. A folder or branch name that is a plain word (`site`, `main`,
     `chemdraw`) is searched only where it is part of a path or of the `name [branch]` window label, because the
     app's own text holds such words everywhere; the default branch is not searched. An address of the public
     repository (`github.com/jgassens/ChemDraft/...`, which the page links to) is not looked at, because a plain
     `git clone` makes a folder with that name. A binary file with such a path in it is only noted, since the rule is
     for text;
   - the automation bridge is there: `__CHEMDRAFT_AGENT__` anywhere (stricter than "assigned": the name alone means
     the code that installs it stayed), `chemdraft.agentBridge` or `chemdraftAgentBridge`;
   - `demo/index.html` has an inline script, an inline event handler, a `<base>`, a load from another site, or lacks
     its title, description or canonical link (`https://chemdraft.ai/demo/`);
   - the demo flag was not swapped in: the scripts must hold `ChemDraft browser demo` and `Open Issue Page` (the app
     has them only with the flag on) and must not hold `Would you like to email a crash report?` or `Send a crash
     report?` (only with the flag off). The swap compares paths, and a checkout reached through a linked folder
     could miss it and quietly build the normal app. The test checks these texts are still in the app's source.
5. Writes `dist/web-demo-site.build.json` beside the folder (not in it, so it is never uploaded): version, label,
   full commit, file count, total bytes, and `filesSha256`, the SHA-256 of the text of the sorted file list
   (`<sha256 of the file>␠␠<path>` and a newline, for every file, like `sha256sum` output). A failed build leaves no
   record, and the browser check will not run on a folder without one.

## Check it

`smoke-web-demo.mjs` serves `dist/web-demo-site` on `127.0.0.1` with the same `_headers` rules Cloudflare applies
(or takes `--url`, which also checks the headers on the wire), starts a real Chrome or Edge headless with a
throwaway profile, and prints one line per check (`ok`, `FAIL`, `info`). It exits 1 on any failure and needs no
package (it uses Node's own `WebSocket`).

When it serves the local folder, it first compares the folder with `dist/web-demo-site.build.json`, computing
`filesSha256` as the build does, and stops with a message when there is no record, the folder does not match it (an
old or changed build), or the record's label is not the one this run wants (empty with `--release`, `preview`
without). It then prints the version and the commit it is checking. With `--url` there is no local folder to compare.

It stops its own browser and its server and removes its profile and its download folder when it ends, whether every
check passed or not. After Ctrl+C, a stop signal, or its own stop after 15 minutes, it still stops the browser and
tries to remove the profile, but the download folder (`chemdraft-smoke-downloads-...` in the temporary folder) is left for the system's own clearing of
temporary files; the server lives in the same process and ends with it. Options:

- `--browser <path>` names the browser; otherwise it looks in the usual places on macOS, Windows and Linux (and
  `CHROME_PATH`).
- `--release` expects no label after the version, in the record and on the page (without it, `preview`).
- `--screenshots <folder>` keeps a picture at each step.

It checks:

- **Headers:** the `/demo/` policy and no-transform, `/demo` redirecting, a 404 for a missing file, a hashed file
  cached for a year.
- **The whole run:** no request to another site, no console error, nothing blocked by the policy, workers
  included. It also lists the worker scripts that started.
- **Drawing:** a ring drawn by a real click, undo, `CC(=O)Oc1ccccc1C(=O)O` pasted by a real paste, the Inspector
  showing C9H8O4, Spin 3D starting (its overlay, `data-spin3d-overlay`, is on the page), Copy As SMILES and PNG, Save downloading a `.chemdraft` file (XML, with the
  molecule's atoms in it), SVG export downloading an SVG.
- **Panels:** at 1440×780 the Inspector's content ends inside its frame and the frame inside the window; at 1024×700
  the open Inspector and its close button are inside the window, after the resize and when it is opened there; its
  close button closes it; the Main toolbar has none.
- **Words:** the hint gone after the first object; "Browser demo", the version and "Your drawings stay on your
  computer." visible; none of Preferences, Plugins, Insert Table, Customize, 3D Debugger or Tour, and no item named
  Settings, in any menu (menu bar, submenus, right-click menus). Each right-click (on the blank page and on the
  molecule) must open a menu with items, and its submenus are opened and read too. "Drawn Structure Settings" is a
  panel that works.
- **Leaving:** the browser's warning on reloading with unsaved work, and none on a page with nothing to lose.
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
`'self'`; a blocked worker fails the check. Following the "Download the app" link or the issue page is the visitor's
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

Two separate OKs, each from the owner, and neither is covered by this document:

1. **A preview address.** Putting the folder on `workers.dev` publishes it, to anyone who has the address. It is not
   linked from anywhere.
2. **Making it live** on `chemdraft.ai/demo/` (the routes).

Send the owner the preview address, the `smoke-web-demo.mjs --url` output, and the `dist/web-demo-site.build.json`
record, and wait for a yes. An OK for one release does not cover the next.

## Three jobs

Nothing below runs without the owner's OK ([Get the owner's OK](#get-the-owners-ok)). Each job needs the owner's
Cloudflare login (`npx wrangler@4 login`); no token is kept in the repository. Look first, to know which job this is:

```text
git grep -n -A3 -E '^[[:space:]]*"(workers_dev|routes)"' -- cloudflare/demo.wrangler.jsonc
```

While the routes are still in a comment it prints `"workers_dev": true` and no routes: that is the first preview.
Once the routes are in the file it prints `"workers_dev": false` and the two routes: that is a later preview, or
going live. **`wrangler deploy` changes the live page whenever the routes are in the file**, so it is in the first
preview and in going live, and never in a later preview.

### First preview (no routes in the file)

`wrangler deploy` then reaches only `https://chemdraft-demo.<account>.workers.dev/demo/`, never `chemdraft.ai`.

1. `node scripts/build-web-demo.mjs`
2. `node scripts/smoke-web-demo.mjs`
3. `npx wrangler@4 deploy --config cloudflare/demo.wrangler.jsonc`
4. `node scripts/smoke-web-demo.mjs --url <the address Wrangler printed>`

### Later previews (routes in the file)

For looking at a new version while `chemdraft.ai/demo/` stays as it is. **Never `deploy` here.**

1. `node scripts/build-web-demo.mjs`
2. `node scripts/smoke-web-demo.mjs`
3. `npx wrangler@4 versions upload --config cloudflare/demo.wrangler.jsonc`
4. `node scripts/smoke-web-demo.mjs --url <the preview address versions upload printed>`

### Go live or refresh (after the owner's yes)

First the routes have to be in the file. The first time, that is a pull request: move the two routes out of the
comment in `cloudflare/demo.wrangler.jsonc`, and set `"workers_dev"` to `false` in the same change, so that there is
one public copy (`"preview_urls"` stays). `scripts/build-web-demo.test.ts` expects no active route, so change it in
the same pull request.

Then deploy from a commit that has **both the released app and the routes**. The release tag may be older than the
commit that added the routes, and a deploy from it would have none.

1. `git checkout <the commit>`
2. `git grep -n -A3 -E '^[[:space:]]*"(workers_dev|routes)"' -- cloudflare/demo.wrangler.jsonc` must print
   `"workers_dev": false` and the two routes. If it does not, this is not the commit: stop.
3. `node scripts/build-web-demo.mjs --release`
4. `node scripts/smoke-web-demo.mjs --release`
5. `npx wrangler@4 deployments list --config cloudflare/demo.wrangler.jsonc` and write down the id of the version that
   has all the traffic now. This is what goes back if the deploy has to be undone.
6. `npx wrangler@4 deploy --config cloudflare/demo.wrangler.jsonc`
7. `node scripts/smoke-web-demo.mjs --release --url https://chemdraft.ai/demo/`

The first time, also look at what the check cannot: `curl -sI https://chemdraft.ai/demo/` (one policy, `no-transform`,
and the `NEL` and `Report-To` headers if they are there), the source of the page (no `cloudflareinsights`),
`curl -sI https://chemdraft.ai/demo` (a redirect to `/demo/`), `https://chemdraft.ai/demo/nothing` (404),
`https://chemdraft.ai/demo?x=1` (the demo, not the website's 404), and that `https://chemdraft.ai/` is still the
website. Cloudflare's documentation says a route takes precedence over a custom domain on the same host and that the
most specific pattern wins; this is the first run of that. The routes are `chemdraft.ai/demo*` and
`www.chemdraft.ai/demo*`, so every address that starts with `/demo` belongs to this Worker from then on, and the
website must not use one.

## Undo it

`npx wrangler@4 rollback <the version id you noted> --config cloudflare/demo.wrangler.jsonc`. **Never without an id:** a
plain `rollback` goes to the version uploaded before the latest one, and that may be a preview. Rollback changes the
version, not the routes. To take the demo off `chemdraft.ai` altogether (and after the first time live, when the
version you noted was never on `chemdraft.ai`), delete the two routes of the `chemdraft-demo` Worker in the Cloudflare
dashboard (Workers & Pages, `chemdraft-demo`, Settings, Domains & Routes); `/demo/` then answers as the website does, a
404, and the website is not touched. Then take them out of `cloudflare/demo.wrangler.jsonc` in a pull request.
(Rollback and route removal are from Wrangler's and Cloudflare's documentation and have not been run for this Worker.)

**Visitors during an update.** The files in `/demo/assets/` have content hashes in their names, and an update
replaces them. A visitor who has the demo open during an update may need to reload the first time they use a part
that was not loaded yet (the chemistry engine, Spin 3D, an export), because the old files are gone. The page itself is
always asked about again, so a reload brings the new version.
