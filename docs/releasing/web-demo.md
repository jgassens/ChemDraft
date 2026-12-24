# The browser demo at chemdraft.ai/demo/

The demo is ChemDraft's own web build with its own page, running in a visitor's browser. It is **not one of
the four builds** ([four-builds.md](four-builds.md)): nothing is signed, notarized or attached to a GitHub
release. It is refreshed **once per release, from the release commit, after the release is published.**

Nobody puts it on `chemdraft.ai` without the owner's OK ([Get the owner's OK](#get-the-owners-ok)). The build, the
check and the tests deploy and upload nothing; the Wrangler commands below are run by a person.

## Commands

From the repository root, in a clean checkout with modules installed. The check needs Node 22 or newer.

| To | Run |
|---|---|
| Build, assemble and check the files (label `preview`) | `node scripts/build-web-demo.mjs` |
| The same for a release (no label) | `node scripts/build-web-demo.mjs --release` |
| Drive a real Chrome or Edge through the build | `node scripts/smoke-web-demo.mjs` (add `--release` for a release build) |
| Drive it through a copy that is already up | `node scripts/smoke-web-demo.mjs --url <address>` |
| Test the scripts | `npx vitest run scripts/build-web-demo.test.ts --maxWorkers=4` |
| Put up a preview address (after the owner's first OK) | `npx wrangler@4 deploy --config cloudflare/demo.wrangler.jsonc` |
| Check a version without touching what is live | `npx wrangler@4 versions upload --config cloudflare/demo.wrangler.jsonc` |
| Go back one deployment | `npx wrangler@4 rollback --config cloudflare/demo.wrangler.jsonc` |

**Refreshing it for a release** (after the owner's second OK, and once the routes are live):

```text
git checkout vX.Y.Z
node scripts/build-web-demo.mjs --release
node scripts/smoke-web-demo.mjs --release
npx wrangler@4 deploy --config cloudflare/demo.wrangler.jsonc
node scripts/smoke-web-demo.mjs --release --url https://chemdraft.ai/demo/
```

The version line then reads `ChemDraft X.Y.Z` with no label. A build made from `main` while a later version is in
development shows that version with `preview`. For 1.2.6, build with `--release` from the `v1.2.6` commit so the page
stops saying `preview`. The label is the only difference, and `apps/desktop/package.json` carries the version.

## What it is

- One compile-time flag, `WEB_DEMO` (`apps/desktop/src/webDemo/flag.ts`), swapped for `flag.demo.ts` only by
  `apps/desktop/vite.demo.config.ts`. The desktop bundle is built from `vite.config.ts` and does not know the
  demo exists.
- Its own page, `apps/desktop/demo.html`, built to `demo/index.html`; its own folder, `dist/web-demo-site/`.
- It leaves out what cannot work in a browser (plugins, Preferences, the tour, the 3D debugger, online search, the
  automation bridge; the list is `webDemo/hiddenCommands.ts`). Hidden, never shown disabled.
- Every floating toolbar and panel but Main has a close button at the right end of its title bar (the desktop's are
  native windows with their own), and its frame fits its content and the window (`webDemo/webDemo.css`).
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

1. Refuses a checkout with uncommitted changes. `--allow-dirty` goes on for a local trial that nobody uploads.
2. Runs Vite with `apps/desktop/vite.demo.config.ts`. That config swaps in `flag.demo.ts`, and swaps
   `src/buildStamp.ts` (which names the session that wrote it) for a module with the same export holding the
   version and the short commit, for the app and for the workers. It stops if either real file loads anyway.
3. Assembles `dist/web-demo-site/`: the build in `demo/` with `demo.html` renamed `demo/index.html`,
   `demo/chemdraft-icon.png` (from `site/assets/`), and `_headers` at the top.
4. Checks the folder, and fails naming each file when:
   - a file is over 25 MiB, or there are more than 20,000 files (Cloudflare's limits), or a `.map` file is present;
   - a text file holds the checkout's folder name or branch name, the home folder path, the checkout's path, or the
     current `CURRENT_BUILD_STAMP` and its suffix. A folder or branch name that is a plain word (`site`, `main`,
     `chemdraw`) is searched only where it is part of a path or of the `name [branch]` window label, because the
     app's own text holds such words everywhere; the default branch is not searched. A binary file with such a path
     in it is only noted, since the rule is for text;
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
   record.

## Check it

`smoke-web-demo.mjs` serves `dist/web-demo-site` on `127.0.0.1` with the same `_headers` rules Cloudflare applies
(or takes `--url`, which also checks the headers on the wire), starts a real Chrome or Edge headless with a
throwaway profile, and prints one line per check (`ok`, `FAIL`, `info`). It exits 1 on any failure, needs no package
(it uses Node's own `WebSocket`), and stops its own browser and server and removes its profile even when
interrupted. Options:

- `--browser <path>` names the browser; otherwise it looks in the usual places on macOS, Windows and Linux (and
  `CHROME_PATH`).
- `--release` expects no label after the version (without it the label is compared with the build record).
- `--screenshots <folder>` keeps a picture at each step.

It checks:

- **Headers:** the `/demo/` policy and no-transform, `/demo` redirecting, a 404 for a missing file, a hashed file
  cached for a year.
- **The whole run:** no request to another site, no console error, nothing blocked by the policy, workers
  included. It also lists the worker scripts that started.
- **Drawing:** a ring drawn by a real click, undo, `CC(=O)Oc1ccccc1C(=O)O` pasted by a real paste, the Inspector
  showing C9H8O4, Spin 3D starting, Copy As SMILES and PNG, Save downloading a `.chemdraft` file (XML, with the
  molecule's atoms in it), SVG export downloading an SVG.
- **Panels:** at 1440×780 the Inspector's content ends inside its frame and the frame inside the window; its close
  button closes it; the Main toolbar has none.
- **Words:** the hint gone after the first object; "Browser demo", the version and "Your drawings stay on your
  computer." visible; none of Preferences, Plugins, Insert Table, Customize, 3D Debugger or Tour, and no item named
  Settings, in any menu (menu bar, submenus, right-click menus). "Drawn Structure Settings" is a panel that works.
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

## Put up a preview address

`cloudflare/demo.wrangler.jsonc` has `workers_dev` and `preview_urls` on and **no route**, so a deploy reaches only
`https://chemdraft-demo.<account>.workers.dev/demo/`, never `chemdraft.ai`. After the owner's first OK: build, check,
`wrangler deploy` (see [Commands](#commands)), then `smoke-web-demo.mjs --url` on the address Wrangler prints. Wrangler
needs the owner's Cloudflare login (`npx wrangler@4 login`); no token is kept in the repository. Once the Worker
exists, `wrangler versions upload` prints a version address (a preview URL) to check a later version against.

## Make it live

After the owner's second OK, in a pull request:

1. In `cloudflare/demo.wrangler.jsonc`, move the four routes out of the comment into the file: `chemdraft.ai/demo`,
   `chemdraft.ai/demo/*`, `www.chemdraft.ai/demo` and `www.chemdraft.ai/demo/*`, each with
   `"zone_name": "chemdraft.ai"`. Both patterns for a host are needed: `/demo/*` does not match `/demo`.
   `scripts/build-web-demo.test.ts` expects **no** active route, so change that test in the same pull request.
2. After it is merged, run the release steps under [Commands](#commands), from the release commit.
3. Look at what the check cannot: `curl -sI https://chemdraft.ai/demo/` (one policy, `no-transform`, and the `NEL` and
   `Report-To` headers if they are there), the source of the page (no `cloudflareinsights`), `curl -sI
   https://chemdraft.ai/demo` (a redirect to `/demo/`), `https://chemdraft.ai/demo/nothing` (404), and that
   `https://chemdraft.ai/` is still the website. Cloudflare's documentation says a route takes precedence over a
   custom domain on the same host and that the most specific pattern wins; this is the first run of that.

## Undo it

`npx wrangler@4 deployments list --config cloudflare/demo.wrangler.jsonc` shows the deployments, and `rollback` (see
[Commands](#commands)) takes an optional version id from that list. There is nothing to roll back to after the very
first deploy. To take the demo off `chemdraft.ai` altogether, delete the four routes of the `chemdraft-demo` Worker in
the Cloudflare dashboard (Workers & Pages, `chemdraft-demo`, Settings, Domains & Routes); `/demo/` then answers as the
website does, a 404, and the website is not touched. Then take them out of `cloudflare/demo.wrangler.jsonc` in a pull
request. (Rollback and route removal are from Wrangler's and Cloudflare's documentation and have not been run for
this Worker.)

**Visitors during an update.** The files in `/demo/assets/` have content hashes in their names, and an update
replaces them. A visitor who has the demo open during an update may need to reload the first time they use a part
that was not loaded yet (the chemistry engine, Spin 3D, an export), because the old files are gone. The page itself is
always asked about again, so a reload brings the new version.
