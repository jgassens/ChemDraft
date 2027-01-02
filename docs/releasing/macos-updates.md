# macOS Updates with Sparkle

ChemDraft uses Sparkle 2 for macOS app updates. A packaged app checks the signed appcast once per
day and presents Sparkle's native update offer when a newer version is available. The app does not
silently install updates. A user can start the same visible check at any time from
**File > Check for Updates…**.

- [ ] Run `node scripts/pin-external-tools.mjs --check` before a release; refresh pins if it differs. It compares the Claude Code and Codex pins for macOS Apple silicon, macOS Intel, Windows x64 and Linux x64.
- [ ] For any pin bump, run that check on macOS, Windows and Linux; each run tests the pinned programs on its own host platform only.
- [ ] Inspect every Mach-O in the packaged bundle, including helpers, frameworks and
  runtime libraries, with `otool -l`. Each architecture's `LC_BUILD_VERSION` minos or
  `LC_VERSION_MIN_MACOSX` version must be no greater than `bundle.macOS.minimumSystemVersion`
  in `apps/desktop/src-tauri/tauri.conf.json`.

## Why installed plugins survive

Sparkle replaces `ChemDraft.app`. Installed plugin packages are not stored inside that bundle; the
desktop shell stages them under the app's Application Support data directory at
`$APPDATA/installed-plugins/`. Keeping the bundle identifier `org.chemdraft.desktop` stable keeps
that data directory stable across updates.

An app update therefore does not delete, reinstall, or rewrite plugins. On the next launch the
normal plugin installer/runtime validation runs against the packages already on disk. If a plugin
author has not kept a plugin compatible with a newer ChemDraft plugin API, that compatibility failure
belongs to the plugin; the app updater must not mutate the package to hide it.

## Checked-in configuration

- Sparkle bridge: `tauri-plugin-sparkle-updater` 0.2.4 (MIT).
- Framework: Sparkle 2.9.4 (MIT), downloaded from the official GitHub release by
  `scripts/prepare-sparkle.sh` and verified against the pinned SHA-256 before extraction.
- Feed: `https://raw.githubusercontent.com/jgassens/ChemDraft/main/appcast.xml`.
- Public Ed25519 key: `SUPublicEDKey` in `apps/desktop/src-tauri/Info.plist`.
- Private Ed25519 key: the `SPARKLE_PRIVATE_KEY` secret of the GitHub `release-signing` environment, and the
  release Mac's login Keychain for the local fallback build; never commit or print it.

The downloaded `Sparkle.framework` and `sparkle-bin` tools are ignored by Git. `./run-app`,
`pnpm --filter @chemdraft/desktop build`, and `pnpm --filter @chemdraft/desktop dev:tauri` prepare
the pinned dependency automatically. A developer can also run:

```bash
pnpm --filter @chemdraft/desktop prepare:sparkle
```

When `APPLE_SIGNING_IDENTITY` is set (any signed release build), `prepare-sparkle.sh` also signs
the framework-root Sparkle helpers — `Versions/B/Updater.app` (and its `MacOS/Updater` binary) and
`Versions/B/Autoupdate` — with that Developer ID identity, the hardened runtime, and a secure
timestamp. Those helpers sit outside every standard nested-code location, so no other signing step
reaches them, and Apple notarization rejects the app without this. The desktop build wrapper sets
`CHEMDRAFT_RELEASE_BUILD=1` automatically for stable release DMG packaging and refuses a missing
`APPLE_SIGNING_IDENTITY` before preparation or downloads. Dev and app-only smoke builds keep their
existing signing behavior. The explicit local-only escape below is the sole exception for stable DMGs.

### Local unsigned stable rebuilds (never publish)

For a deliberate local stable DMG rebuild without a Developer ID identity, unset
`APPLE_SIGNING_IDENTITY` and opt in for that command only:

```bash
env -u APPLE_SIGNING_IDENTITY CHEMDRAFT_STABLE_BUILD=1 CHEMDRAFT_ALLOW_UNSIGNED_STABLE=1 pnpm --filter @chemdraft/desktop build --bundles app,dmg
```

Only the exact value `1` enables `CHEMDRAFT_ALLOW_UNSIGNED_STABLE`; it is never enabled by default.
Setting it together with a nonempty `APPLE_SIGNING_IDENTITY` fails before preparation and asks you
to pick one. The wrapper prints a multi-line **WARNING** at the start and end (including failure),
sets `CHEMDRAFT_RELEASE_BUILD=0`, and skips identity signing just as an unsigned dev build does.
Sparkle preparation and the OPSIN architecture preflight still run. The existing clean-source-tree
requirement for stable DMGs still applies.

The generated Info.plist carries the boolean `ChemDraftUnsignedBuild = true` alongside
`ChemDraftSourceCommit`. The wrapper sets the existing build label to `ChemDraft (unsigned)`,
which is consumed by the frontend build stamp and window title without app source changes.
**This build is UNSIGNED and must NEVER be published**, uploaded as a release, or used to generate
an update feed. `verify-macos-app.mjs --release`, `record-build.mjs` for either DMG, and
`check-release-assets.mjs` on macOS refuse an unsigned-stamped payload even when its commit,
hash and size match. A smoke check without `--release` is still permitted.

For a publishable build, remove the escape flag, configure `APPLE_SIGNING_IDENTITY`, and rebuild
before following the signing, notarization and verification steps below. Signing a previously
unsigned-stamped app does not remove the marker or make it pass the gates.

## The bundled OPSIN Java runtime

Same class of problem, thirty-one files wider. `tauri.conf.json` ships `resources/opsin/jre` as a
bundle resource, and that jlink'd runtime contains **31 Mach-O files** — `bin/java`,
`lib/jspawnhelper`, and ~29 `.dylib`s — all of them code, all under `Contents/Resources/`, which is
not a standard nested-code location. The outer `codesign` does not reach them (and Apple deprecates
`--deep` for signing), so the notary service finds each one unsigned and rejects the submission.

`pnpm --filter @chemdraft/desktop build` runs `scripts/sign-opsin-runtime.sh` before `tauri build`,
which signs all 31 innermost-first with the hardened runtime, a secure timestamp, and
`src-tauri/chemdraft.entitlements`. Ordering matters: a signature covers what it encloses, so the
JRE must be signed **before** the `.app` is sealed around it. With no `APPLE_SIGNING_IDENTITY` set
the script prints a notice and exits 0 for dev/smoke builds. Stable release DMG builds automatically
set `CHEMDRAFT_RELEASE_BUILD=1`, so a missing identity is an error even when the caller forgets the
flag. Both signing scripts also enforce this flag when invoked directly, with only the exact
`CHEMDRAFT_ALLOW_UNSIGNED_STABLE=1` local escape and no signing identity permitted to bypass it.

Two entitlements ride along, and they are for the JVM specifically:
`com.apple.security.cs.allow-jit` and `com.apple.security.cs.allow-unsigned-executable-memory`. A
JVM writes native code at run time and then executes it, which the hardened runtime forbids by
default. **This failure mode appears only in a signed build** — `tauri dev` and an unsigned Release
both work fine, so an unentitled JVM is discovered after notarization has already succeeded.

Releases have shipped with the runtime signed this way, and the notary service accepts it. The
GitHub workflow signs the same files in the same order with `tools/release/sign-macos-app.mjs`
(below). The entitlements take effect on the executables (`bin/java`, `lib/jspawnhelper` and the app);
macOS 15 and later leave them off libraries, which are signed without them. The workflow re-signs the
natives inside the OPSIN jar on every run, so the SHA-256 in `resources/opsin/BUILD.md` is that of the
committed jar, not of the jar in a workflow-built app. If notarytool ever rejects a submission, its log names the exact path, and that path is the fix.

## Publishing an update

Sparkle compares the packaged app's `CFBundleVersion`. Tauri derives the macOS version fields from
`apps/desktop/src-tauri/tauri.conf.json`, so every published update must increase that `version`.
Do not reuse a published version.

1. Increase the version in the four files that carry it: `apps/desktop/src-tauri/tauri.conf.json`,
   `apps/desktop/package.json`, `apps/desktop/src-tauri/Cargo.toml` and the `chemdraft` entry of
   `apps/desktop/src-tauri/Cargo.lock` (`tools/release/version-files.test.mjs` fails while they
   disagree). Prepare the release notes, run the normal tests/build, and commit before producing
   release artifacts. Build from a clean tree.
2. Create the draft GitHub release `vX.Y.Z`, then build, sign, notarize, staple and verify both Mac
   DMGs and write both feeds with the [GitHub workflow](#building-the-macos-release-in-github-actions).
   If the workflow cannot be used, follow the [local fallback](#local-fallback-build-order-on-the-apple-silicon-release-mac)
   and `/Users/jeremiahgassensmith/programming/.notary/NOTORIZE.md`.
3. Attach both final DMGs to the draft with the Windows installers and Linux packages, each with its
   `.build.json` record (the workflow's upload job does this for the Mac files). Run the
   [joint release body check](four-builds.md) with explicit gaps or `--no-gaps`, then run the
   strict attached-asset gate in that guide as the last step before un-drafting. It must report PASS.
4. After the release assets are reachable, land both feeds and their notes on `main` through the
   normal PR flow. Do not change the generated signature, length, or DMG URL.

From release 1.2, the four builds have the same features unless a gap is genuinely impossible.
Name each gap and its reason in the release notes. Use this release body template:

```markdown
## macOS (Apple silicon)

## macOS (Intel)

## Windows

## Linux

Platform differences: <list each feature gap and reason, or explicitly confirm none>
```

## Building the macOS release in GitHub Actions

`.github/workflows/macos-release.yml` is the normal way to make both Mac DMGs. Dispatch it from the
release tag, after the draft release exists:

```bash
gh workflow run macos-release.yml --ref vX.Y.Z -f ref=vX.Y.Z -f upload_to_release=vX.Y.Z
```

It runs in stages, so that package-manager and compiler code never runs in a job that can read a
signing secret:

The **web** job (no secrets, no environment) first makes the Apple silicon web build on
`ubuntu-latest`, which has more memory than the Apple silicon runner, and uploads `apps/desktop/dist`
as a tar in the artifact `macos-web-dist`. The nightly workflow's `macos-web` job does the same with the
nightly overlay as `TAURI_CONFIG`.

1. **build** (no secrets, no environment), one native runner per architecture: `macos-15` for
   `aarch64-apple-darwin` and `macos-15-intel` for `x86_64-apple-darwin`. It checks the ref as the
   Windows and Linux release workflows do, installs dependencies, builds the OPSIN runtime with the
   matching Temurin 21 JDK. For `aarch64` it unpacks the web build, requires `index.html` and this
   commit's build stamp, and turns Tauri's `beforeBuildCommand` off; `x86_64` builds its own.
   It builds the app only with `CHEMDRAFT_STABLE_BUILD=1` and
   `CHEMDRAFT_DEFER_MACOS_SIGNING=1`. That flag (exact value `1`) is accepted only for a stable,
   app-only package build: it embeds `ChemDraftSourceCommit` as a stable DMG build does, refuses a
   dirty tree, signs nothing and adds no worktree label, and it fails together with
   `APPLE_SIGNING_IDENTITY`, `CHEMDRAFT_ALLOW_UNSIGNED_STABLE=1` or a `dmg` bundle. The app passes
   `verify-macos-app.mjs` (without `--release`) and is uploaded as a `ditto` archive, which keeps its
   symbolic links and file modes.
2. **sign**, in the `release-signing` environment, on `macos-15` for both architectures. It uses only
   the checkout, setup-node and artifact actions, node scripts without dependencies and macOS tools; it
   installs nothing. Its scripts are those of the workflow commit, not of the commit that was built,
   and the downloaded app is treated as data: nothing in it is run. It signs only a build whose commit
   is the workflow commit or on `main`; that commit stays the recorded source commit. Before unpacking
   the app archive it lists the entries and refuses absolute paths, `..`, and links that lead outside
   the app (the OPSIN jar is checked the same way). It stops unless Gatekeeper assessments are enabled
   on the runner. It imports the certificate into a temporary keychain with a random password, adds
   Apple's Developer ID G2 intermediate (downloaded from apple.com and checked against a pinned
   SHA-256), requires exactly one `Developer ID Application` identity whose team is `APPLE_TEAM_ID`,
   and deletes the keychain and key files at the end of the job whatever happened. `tools/release/sign-macos-app.mjs` then signs,
   innermost first, with the hardened runtime and a secure timestamp: the OPSIN runtime files and the
   darwin natives inside the OPSIN jar (both with `chemdraft.entitlements`), Sparkle in the order
   Sparkle documents (`Installer.xpc`, `Downloader.xpc` keeping its entitlements, `Autoupdate`,
   `Updater.app`, the framework), any other code, then the app with its entitlements. It refuses any
   Mach-O that is unsigned or signed by another team, checks every Java runtime binary with
   `codesign --verify --strict` and the Java launcher's entitlements, makes `ChemDraft_X.Y.Z_aarch64.dmg` or
   `ChemDraft_X.Y.Z_x86_64.dmg` (volume `ChemDraft`, the app and an `/Applications` link), signs it,
   notarizes it with the App Store Connect API key, and staples and validates it. It submits once,
   keeps the submission ID and then waits for that ID. A rejected submission prints its notarization
   log and fails. An upload is retried, at most twice, only when it failed before a submission ID
   appeared. The job then runs `verify-macos-app.mjs --release`, `record-build.mjs`, and signs the
   final DMG for Sparkle with the pinned `sign_update` (the key goes on standard input). Nothing
   changes a DMG after its staple.

Before **feed**, the **open** job (no secrets) starts each app from its DMG on a runner of its
architecture. The app must still be running after 30 seconds with no new crash report, and a signed one
must also pass Gatekeeper. A signed run writes no feed and uploads nothing unless both apps pass.

3. **feed** (no secrets, no environment) adds one new item to each of `main`'s current
   `appcast.xml` and `appcast-intel.xml` through the same merge the local generator uses, so older
   signed items stay byte-identical, and verifies each Sparkle signature over the DMG with the
   checked-in `SUPublicEDKey`. The artifact `macos-release` holds both DMGs, both `.build.json`
   records, both appcasts and `SHA256SUMS-macos.txt`.
4. **upload**, only with `upload_to_release`, follows the Linux workflow's rules: dispatched from that
   release tag and building it, the release exists and is a draft, the tag is on the built commit,
   and the artifact holds exactly the expected files. It attaches the two DMGs and their records (the
   appcasts are not release assets), refreshes the combined `SHA256SUMS.txt` and runs
   `check-release-assets.mjs --allow-incomplete`. It checks that the release is still a draft right
   before each of its two uploads; do not publish while it runs. The Mac files are uploaded without
   `--clobber`, so to run the upload again, first delete them from the draft. It refuses an unsigned
   build, and it never creates or publishes a release.

After the upload, download `macos-release`, review both appcasts, and land them on `main` through
the normal pull request flow once the DMGs are reachable, as in [Publish two appcasts](#publish-two-appcasts).
The final Mac gate in [four-builds.md](four-builds.md#last-step-before-un-drafting) still runs on a Mac
before un-drafting.

The node tools take the names that differ for another build of the app, with today's stable values as
defaults: `sign-macos-app.mjs` (`--product-name`, `--file-prefix`, `--volume-name`, and `--public-key`
for its `sparkle` command), `verify-macos-app.mjs` (`--feed-url`) and `record-build.mjs`
(`--file-prefix`, and `--commit` to record a DMG built from another commit than the checkout, with the
version read from its app). `sign` and `record-build.mjs` accept `X.Y.Z` and
`X.Y.Z-nightly.YYYYMMDD[.N]` versions. The stable workflow passes no names.

### The release-signing environment

The GitHub environment `release-signing` holds the signing material. Only the sign job names it, and each
secret reaches only the step that uses it.

| Kind | Name | Holds |
|---|---|---|
| Secret | `APPLE_CERTIFICATE_P12` | The Developer ID Application certificate and private key, as base64 of a `.p12` file |
| Secret | `APPLE_CERTIFICATE_PASSWORD` | The `.p12` password |
| Secret | `APPLE_NOTARY_KEY_P8` | The App Store Connect API key file (`AuthKey_….p8`), as text |
| Secret | `APPLE_NOTARY_KEY_ID` | That API key's ID |
| Secret | `APPLE_NOTARY_ISSUER_ID` | That API key's issuer ID |
| Secret | `SPARKLE_PRIVATE_KEY` | The Sparkle Ed25519 private key, as `generate_keys -x` exports it |
| Variable | `APPLE_TEAM_ID` | The 10-character team ID the certificate must belong to |

No certificate name or team ID is written in the workflow or the scripts. A missing secret or
variable fails the sign job at its first step, naming each one.

### Changing the signing certificate

Replace `APPLE_CERTIFICATE_P12` and `APPLE_CERTIFICATE_PASSWORD`, and set `APPLE_TEAM_ID` to the new
certificate's team. Nothing else changes. Keep `SPARKLE_PRIVATE_KEY` the same in that release, so
installed copies accept the update. Do not revoke the old certificate: apps already downloaded are
signed with it. Replace the notary key secrets the same way if the API key changes.

### Unsigned rehearsal

Dispatch with `-f sign=false` (and no `upload_to_release`, which fails at once) to exercise the whole
path without the environment or any secret. A separate job signs with the same script, in the same
order and with the same DMG code, using ad-hoc signatures without timestamps or the hardened runtime, and
no notarization. It
first writes `ChemDraftUnsignedBuild = true` into the app's `Info.plist`, so `verify-macos-app.mjs
--release`, `record-build.mjs`, the feed tools and `check-release-assets.mjs` all refuse it; the DMGs
are named `ChemDraft_X.Y.Z_<arch>_UNSIGNED.dmg` and uploaded as `macos-UNSIGNED-<arch>`. Their app
passes the non-release `verify-macos-app.mjs` check. **Never publish these DMGs.**

Back up the Sparkle private key before the first public release. Use
`apps/desktop/src-tauri/sparkle-bin/generate_keys -x <private-key-file>`, store that file in an
approved secret store outside this repository, and delete any temporary plaintext copy.

## Verification

For a real end-to-end update test, use two Developer ID signed/notarized builds with increasing
versions. Install the older build, publish the newer build plus appcast entry, clear Sparkle's last
check time if an immediate automatic check is needed, then launch the older app. Success is:

- the native Sparkle offer names the newer version;
- **File > Check for Updates…** finds the same release;
- installation relaunches the new `ChemDraft.app`;
- a plugin installed before the update still exists in Application Support and loads through the
  normal runtime after relaunch.

An ad-hoc `./run-app` bundle can prove framework/config/menu integration, but it cannot prove the
production trust chain. The final update acceptance test must use the same Developer ID identity and
Sparkle key as the published release.

## Intel macOS: a second DMG and a separate feed

Ship arm64 and x86_64 DMGs from **the same commit and version**, together with the
Windows installers and Linux packages under that version. The
[GitHub workflow](#building-the-macos-release-in-github-actions) builds both on native
runners and signs them with the `release-signing` environment; the local build on the
Apple-silicon release Mac, below, is the fallback.

The Intel overlay `apps/desktop/src-tauri/tauri.intel.conf.json` selects
`Info.intel.plist` using `bundle.macOS.infoPlist`. The base config does not set
that option: Tauri automatically reads the adjacent `Info.plist`. The Intel
plist repeats the same Sparkle key and settings, changing only `SUFeedURL` to
`https://raw.githubusercontent.com/jgassens/ChemDraft/main/appcast-intel.xml`.
arm64 keeps `appcast.xml`. Keep the other plist settings synchronized.

### Intel OPSIN runtime: JDK source and architecture checks

The workflow's Intel build runs natively on `macos-15-intel` with an x64 Temurin 21 JDK. For a local
build, from the repository root on the owner's Apple-silicon Mac:

```bash
./run-app -t x86_64-apple-darwin
```

`-t` and `--target` select the same packaged build. Before packaging Intel,
the launcher runs `node scripts/build-opsin-runtime.mjs --target x86_64-apple-darwin`.
That builder also accepts `--arch x86_64` or `OPSIN_TARGET_ARCH=x86_64`; an explicit
flag takes precedence over the environment. It builds the trimmed runtime into
`apps/desktop/src-tauri/resources/opsin/jre`, replacing the shared staging image.

When `JAVA_HOME` is unset, an Intel macOS runtime build obtains **Eclipse Temurin
25 LTS, version 25.0.5+8**, x64 macOS HotSpot, from this pinned Adoptium release asset:

- [JDK tarball](https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5%2B8/OpenJDK25U-jdk_x64_mac_hotspot_25.0.5_8.tar.gz)
- [Published SHA-256](https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5%2B8/OpenJDK25U-jdk_x64_mac_hotspot_25.0.5_8.tar.gz.sha256.txt):
  `32cd4d2151c91aa00d0fc911edfd05245ed40fa6b1aa894d5f35c928cd67a59d`

The pin lives in `scripts/opsin-jdk.mjs`. The archive is cached outside the repository
at `~/Library/Caches/ChemDraft/opsin-jdk/OpenJDK25U-jdk_x64_mac_hotspot_25.0.5_8.tar.gz`.
Both fresh downloads and cache hits must match the pinned SHA-256 **before extraction**;
a mismatch stops the build without extracting or using the archive. Remove a corrupt
cached archive and retry. Each build extracts a fresh JDK into a temporary directory
under that cache, runs its `bin/jlink`, and removes the extracted JDK afterwards.
The cached tarball remains for future builds. Never commit the JDK or generated JRE.

An explicit JDK still works and bypasses the download:

```bash
JAVA_HOME=/absolute/path/to/x86_64-jdk/Contents/Home ./run-app -t x86_64-apple-darwin
# Or stage only the runtime:
JAVA_HOME=/absolute/path/to/x86_64-jdk/Contents/Home node scripts/build-opsin-runtime.mjs --arch x86_64
```

`JAVA_HOME` must contain the target JDK's `bin/jlink` (JDK 21+); an invalid or
wrong-architecture Intel override fails instead of falling back to PATH. Unset an
arm64 `JAVA_HOME` to use the pinned Intel download. arm64 macOS, Windows and Linux
keep their existing native JDK discovery; they do not use this download.

On Apple silicon, the builder first probes Rosetta 2 and runs both jlink and the
generated Java launcher via `/usr/bin/arch -x86_64`. If Rosetta is missing, it stops
before downloading. The owner must install Rosetta; an agent must never run this command:

```bash
/usr/sbin/softwareupdate --install-rosetta --agree-to-license
```

On Intel, the same JDK and runtime run natively. Before linking, the builder parses
the selected JDK's `bin/java` and `lib/server/libjvm.dylib` Mach-O headers and
requires thin x86_64 binaries.
It repeats those checks on the generated JRE and fails on any mismatch, then
uses that JRE to smoke-test OPSIN's benzene conversion. This checks the actual
native binaries rather than relying on the JDK version or runner architecture.

`tauri.conf.json` includes `resources/opsin/jre` in bundle resources. After
production packaging, the final signed app MUST pass `tools/release/verify-macos-app.mjs` before publication:

```bash
node tools/release/verify-macos-app.mjs apps/desktop/src-tauri/target/x86_64-apple-darwin/release/bundle/macos/ChemDraft.app --target x86_64-apple-darwin --release --dmg apps/desktop/src-tauri/target/x86_64-apple-darwin/release/bundle/dmg/ChemDraft_X.Y.Z_x86_64.dmg
```

It requires the bundled launcher and JVM at
`Contents/Resources/resources/opsin/jre`, and rejects missing, non-x86_64 or
universal JRE binaries, including the other loose JRE libraries.

macOS release DMGs are built by `.github/workflows/macos-release.yml`. The local
fallback uses the owner's Apple-silicon Mac: `./run-app` for arm64 and
`./run-app -t x86_64-apple-darwin` for Intel, followed by the macOS-only release
signing/notarization steps below. `run-app` itself builds and launches the worktree
`.app`; final production-identity packaging and the DMG remain part of that local
flow. `.github/workflows/macos-intel-smoke.yml` builds only an unsigned `.app` and
provides an advisory smoke check, using its explicitly supplied x64 JDK.

### Local fallback: build order on the Apple-silicon release Mac

Use these steps only when the GitHub workflow cannot be used.

Start at the repository root, on the exact commit being released, with the
normal release prerequisites installed and the local signing/notarization
instructions open. The owner installs Rosetta on Apple silicon. Install an arm64 JDK (JDK 21+,
with deployment compatibility for the declared minimum macOS 11.0). Intel builds
obtain the pinned JDK automatically unless `JAVA_HOME` explicitly supplies one.

1. Run the 3D engine module smokes. The 3D engine is the WebAssembly module committed in
   `packages/avogadro3d-adapter` (the same bytes on every platform), so there is nothing native to
   build for it:

   ```bash
   pnpm smoke:engine3d-real-structure
   pnpm smoke:engine3d-hold-steady
   pnpm smoke:engine3d-anneal-energy
   pnpm smoke:engine3d-hard-pull
   pnpm check:engine3d-module
   ```

2. Install the Rust targets for the toolchain pinned in `rust-toolchain.toml`:

   ```bash
   rustup show
   rustup target add aarch64-apple-darwin x86_64-apple-darwin
   ```

3. Configure `APPLE_SIGNING_IDENTITY` (Developer ID Application) and the existing local
   notarization setup. Export `APPLE_TEAM_ID` as the expected 10-character team ID, or supply
   `--team-id <team-id>` to each verifier invocation. Build the arm64 runtime and app first:

   ```bash
   JAVA_HOME=/absolute/path/to/arm64-jdk/Contents/Home node scripts/build-opsin-runtime.mjs --arch arm64
   ./run-app
   CHEMDRAFT_STABLE_BUILD=1 pnpm --filter @chemdraft/desktop build --target aarch64-apple-darwin --bundles app,dmg
   ```

   Sign with Developer ID, submit for notarization, then staple and validate **the DMG only**
   using `/Users/jeremiahgassensmith/programming/.notary/NOTORIZE.md`. The app inside the DMG
   must pass code-signature and Gatekeeper checks; it does not need its own stapled ticket.
   After the DMG staple is final, run production verification and record the exact DMG bytes:

   ```bash
   node tools/release/verify-macos-app.mjs apps/desktop/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/ChemDraft.app --target aarch64-apple-darwin --release --dmg apps/desktop/src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/ChemDraft_X.Y.Z_aarch64.dmg
   node tools/release/record-build.mjs --artifact apps/desktop/src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/ChemDraft_X.Y.Z_aarch64.dmg --target aarch64-apple-darwin
   ```

   Save the final arm64 DMG in its own clean staging folder,
   e.g. `/absolute/path/release-arm64`, retaining its architecture-specific name and adjacent
   `.dmg.build.json`. Do not change the source checkout between building and recording.

4. Only after packaging arm64, replace the shared staging runtime with Intel:

   ```bash
   # Leave JAVA_HOME unset to use the pinned, checksum-verified Intel JDK download.
   ./run-app -t x86_64-apple-darwin
   CHEMDRAFT_STABLE_BUILD=1 pnpm --filter @chemdraft/desktop build --target x86_64-apple-darwin --bundles app,dmg
   ```

   `run-app` creates and verifies the staged Intel JRE before building its worktree
   app. The subsequent production package build above signs that staged JRE through
   `scripts/sign-opsin-runtime.sh` before sealing the app. Finish the same local
   Developer ID signing, notarization, and DMG-only stapling and validation independently for Intel using
   `/Users/jeremiahgassensmith/programming/.notary/NOTORIZE.md`. After the final DMG staple, rename
   an `_x64.dmg` to `_x86_64.dmg` if needed, then verify and record:

   ```bash
   node tools/release/verify-macos-app.mjs apps/desktop/src-tauri/target/x86_64-apple-darwin/release/bundle/macos/ChemDraft.app --target x86_64-apple-darwin --release --dmg apps/desktop/src-tauri/target/x86_64-apple-darwin/release/bundle/dmg/ChemDraft_X.Y.Z_x86_64.dmg
   node tools/release/record-build.mjs --artifact apps/desktop/src-tauri/target/x86_64-apple-darwin/release/bundle/dmg/ChemDraft_X.Y.Z_x86_64.dmg --target x86_64-apple-darwin
   ```

   Save its final DMG in `/absolute/path/release-intel` with a distinct
   architecture-specific name and its `.dmg.build.json`. If Tauri names the Intel DMG with `_x64`,
   rename it to `_x86_64` before recording and preparing the same-basename release notes.
   Neither architecture may overwrite the other's
   artifact. The JRE output `resources/opsin/jre` is shared: never build these in
   parallel in one checkout. Rebuild arm64's runtime before another arm64 build.

The desktop build wrapper leaves macOS builds on Tauri's host-native default
when no target is supplied; on Apple silicon this writes arm64 artifacts under
`src-tauri/target/release`. An explicit target passes through to Tauri and
writes under `src-tauri/target/<triple>/release`. `./run-app` with no arguments
retains its existing host-native build and `target/release` paths;
`./run-app -t x86_64-apple-darwin` stages its matching JRE automatically and
exercises the Intel packaged dev app. `--dev` stays host-native. The launcher still
moves the bundle into this worktree's `app/`, uses the shared dev identity, keeps
the worktree label, and removes the production feed; it cannot prove update
acceptance. The stable app is never replaced by that launcher.

The release checker reads the built app's `LSMinimumSystemVersion`, requires
the target's feed, app and OPSIN launcher/JVM, and checks every loose
Mach-O, including all JRE libraries and Sparkle helpers. Each file must contain
the target architecture. Universal frameworks/helpers are allowed, with every
slice's minimum OS checked; app and JRE must be thin. Parsing handles
`LC_BUILD_VERSION`, legacy `LC_VERSION_MIN_MACOSX`, and fat headers. Upstream
architecture-specific libraries inside the OPSIN JAR remain packaged as-is.
Production verification requires `--release --dmg <final.dmg>` and `--team-id <team-id>` or
`APPLE_TEAM_ID`. It mounts the final DMG read-only and checks each app **inside the DMG**, including
its architecture, licenses, source commit, `codesign --verify --deep --strict`, Developer ID Application
authority, expected team ID, and `spctl --assess --type execute`. It runs `xcrun stapler validate`
and `spctl --assess --type open --context context:primary-signature` on **the DMG only**. The
documented process staples only the DMG; no app staple is required. All native trust and mount
tools use absolute system paths. In release mode the build-folder app argument may be omitted;
when supplied it is ignored in favor of the shipped app. The gate fails on any rejected check and
performs no signing or mutation. A check without `--release` is not production acceptance.
Stable DMG builds use Tauri's existing `bundle.macOS.infoPlist` mechanism to embed the full
`ChemDraftSourceCommit` before signing, and so does the workflow's app-only build with
`CHEMDRAFT_DEFER_MACOS_SIGNING=1`. The verifier compares an embedded commit with the current
checkout's HEAD, or `--commit <full-sha>` when supplied. Other app-only smoke builds retain their
existing plist. The recorder and both of those builds refuse a dirty tree.

### Publish two appcasts

The workflow writes both feeds into its `macos-release` artifact, as described
[above](#building-the-macos-release-in-github-actions). Sparkle's `generate_appcast` needs the private
key, so the workflow writes the one new item itself, in the same shape, and verifies its signature.
Review the two files and land them as described at the end of this section.

For the local fallback, put exactly one final DMG in each clean staging directory. Keep same-basename notes in
`release-notes/macos/` for arm64 and `release-notes/macos-intel/` for Intel. Generate
the feeds separately after signing, notarization and stapling. The wrapper verifies each
DMG, uses the matching notes, and merges the existing root feed.

```bash
node tools/release/generate-macos-appcast.mjs --target aarch64-apple-darwin --version X.Y.Z --staging /absolute/path/release-arm64
node tools/release/generate-macos-appcast.mjs --target x86_64-apple-darwin --version X.Y.Z --staging /absolute/path/release-intel
node tools/release/verify-macos-feed.mjs /absolute/path/release-arm64/appcast.xml --dmg /absolute/path/release-arm64/ChemDraft_X.Y.Z_aarch64.dmg
node tools/release/verify-macos-feed.mjs /absolute/path/release-intel/appcast-intel.xml --dmg /absolute/path/release-intel/ChemDraft_X.Y.Z_x86_64.dmg
```

The feed verifier first checks each supplied local DMG's enclosure `length` against its byte size
and verifies `sparkle:edSignature` as Ed25519 over the final DMG bytes, using `SUPublicEDKey`
from the checked-in `apps/desktop/src-tauri/Info.plist`. These checks are offline; enclosure URLs
are never fetched. It then mounts each DMG read-only and runs the same app gate on every app inside.
Inspect each generated feed's enclosure, version, minimum OS and hardware
requirements. Both feeds must name their own exact final DMG. Publish both DMGs
in the same GitHub release and version as Windows. Only once both assets are reachable, copy the generated feeds
to repository-root `appcast.xml` and `appcast-intel.xml` and land them through
the normal PR flow. Do not hand-edit signed entries or generate signatures
before notarization/stapling has finalized the DMG bytes.

### Hosted Intel smoke and native acceptance

`.github/workflows/macos-intel-smoke.yml` is an advisory, unsigned job on
`macos-15-intel`, dispatched manually or for relevant PRs. It asserts x86_64,
uses the pinned Rust toolchain and x64 Temurin 21, builds/smokes OPSIN, runs the
three 3D engine module smokes and the module handshake check, builds an app without a DMG,
and runs the release gate.
The job is not a required check;
branch protection is managed separately. It has no signing/notarization secrets.
Its runner availability and successful full build still need an actual CI run.

Acceptance on a **real Intel Mac**, including the declared minimum OS, remains
mandatory; Rosetta and unsigned hosted CI do not establish it:

- [ ] Collect all seven `.build.json` records beside their artifacts and pass the
      [joint release body check](four-builds.md), including the release tag and any explicit `--commit` assertion.
- [ ] As the last step before un-drafting, run the mandatory `verify-macos-app.mjs --release --dmg`
      checks for **both** attached DMGs and `check-release-assets.mjs` on a Mac, exactly as listed in
      [four-builds.md](four-builds.md#last-step-before-un-drafting), without skip or incomplete flags.
      An INCOMPLETE workflow result does not satisfy this gate.
- [ ] On a real Intel Mac, launch, draw, save and reopen, export, run Name to Structure via OPSIN,
      use Spin 3D, install a plugin and check for updates. Complete the existing Apple-silicon and
      Windows hands-on checks as well.
- [ ] Quarantined downloaded DMG passes Gatekeeper; notarization and staples
      validate, install, native launch, quit and reopen work.
- [ ] Main app, Sparkle helpers and signed JVM run without architecture
      or deployment-target errors; the strict final-app release gate passes.
- [ ] WKWebView runs RDKit/IsoSpec WASM, drawing, properties, stereo and exports
      with the same chemistry preservation as arm64; check WASM exceptions.
- [ ] All three engine3d smokes and interactive conformer/drag/settle behavior
      pass with acceptable performance on the WebAssembly module.
- [ ] Signed OPSIN converts benzene and exercises SMILES, CML and InChI output;
      JVM JIT works under the release entitlements.
- [ ] Intel Sparkle checks only `appcast-intel.xml`; arm64 still checks only
      `appcast.xml`. Test two increasing signed/notarized versions on each:
      offer, correct architecture download, install/relaunch, plugins/settings
      survive. No Intel app should offer an arm64 DMG or vice versa.
- [ ] Optional engines retain their honest unsupported state, with no attempted
      engine download on Intel (details below).
- [ ] Complete the shared `docs/manual-stress-checklist.md` on macOS and Windows;
      Windows installer/release checks remain part of the joint release.

### Existing Intel optional-engine limits (unchanged)

MolScribe and Orthonym plugins can install, but their local engines cannot run
on Intel under the current pins. In Plugin Manager the installed rows read
**“Recognition engine: not supported on this computer”** and
**“Naming engine: not supported on this computer”**, and there is no engine
Install button (`apps/desktop/src/plugins/PluginManagerDialog.tsx:915`, `:920`,
`:941`). The MolScribe install review says **“This plugin needs a local
recognition engine, which this computer doesn’t support yet. The plugin will
install, but it cannot recognize images here.”** (`PluginManagerDialog.tsx:1074`).
Its native reason is **“The recognition engine needs a Mac with Apple silicon.”**
(`apps/desktop/src-tauri/src/ocsr_engine/platform.rs:51`). Recognition returns
the unsupported failure without opening an install dialog
(`apps/desktop/src/plugins/StructureRecognitionController.ts:357`, `:710`).

Orthonym's review says **“This computer cannot run the local naming engine. The
plugin will install, but it cannot name structures here.”** and displays its
native detail (`apps/desktop/src/plugins/PluginManagerDialog.tsx:1056`, `:1062`):
**“The naming engine is unavailable for macos-x86_64; macOS requires Apple
silicon (no Intel RDKit wheel).”**
(`apps/desktop/src-tauri/src/naming_engine/install.rs:39`; status propagation at
`apps/desktop/src-tauri/src/naming_engine/mod.rs:243`). Naming returns
`status: unsupported` with that reason and no install dialog
(`apps/desktop/src/plugins/StructureNamingController.ts:175`). The different
RDKit-version-specific message in `naming_engine/install.rs:18` belongs to the
platform-validation seam; it is not the current Intel `current_platform()` text.
