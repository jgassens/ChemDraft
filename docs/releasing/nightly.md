# ChemDraft Nightly

ChemDraft Nightly is an automatically built snapshot of the day's changes. It can be broken. It installs beside regular ChemDraft and has its own identity, data, saved sign-ins, packages, icons, and update channels. It registers no file types. Every update asks before installing.

## Identity

| Setting | Stable | Nightly |
|---|---|---|
| Product name | `ChemDraft` | `ChemDraft Nightly` |
| Bundle identifier | `org.chemdraft.desktop` | `org.chemdraft.desktop.nightly` |
| Main executable | `chemdraft` | `chemdraft-nightly` |
| Debian package | `chem-draft` | `chem-draft-nightly` |
| Polkit action | `org.chemdraft.update` | `org.chemdraft.nightly.update` |
| Password-store service | `org.chemdraft.desktop.plugin-web` | `org.chemdraft.desktop.plugin-web.nightly` |
| Icons | `icons/` | `icons/nightly/`, a dark moon and benzene ring (`icon.svg`) |

The identifier separates macOS application data, the single-instance lock, and WebKit storage. It also separates Windows WebView2 data and the Linux D-Bus single-instance name. On Linux the package icons are named `chemdraft-nightly`, the desktop file is `ChemDraft Nightly.desktop`, and the library folder is `/usr/lib/ChemDraft Nightly`. The Windows per-user install directory and uninstall entry come from the nightly product name. App Paths remains exclusive to stable.

## Versions

For a version `X.Y.Z` in `tauri.conf.json`, the nightly base is `X.Y.Z` unless tag `vX.Y.Z` already exists; in that case it is the next patch version. The first build on a day is:

```text
1.2.7-nightly.20270102
```

The second build that day is `1.2.7-nightly.20270102.2`, and so on. The macOS `CFBundleVersion` is separately numeric: `20270102.1`, `20270102.2`, and so on. Sparkle compares that value rather than the prerelease suffix.

Nightlies of one base version order as follows:

```text
1.2.7-nightly.20270102
< 1.2.7-nightly.20270102.2
< 1.2.7-nightly.20270103
```

Across base versions the publishing scripts keep the base from going backwards. The Tauri updater and dpkg read the base first, so `1.2.8-nightly.20270101` is newer than `1.2.7-nightly.20270103`; Sparkle reads only `CFBundleVersion`, so the date must also advance.

`scripts/nightly-build-config.mjs` writes the Tauri JSON merge overlay. It uses Node builtins only. Its `--tag-exists` argument records whether the config version's tag exists, so version selection itself does not invoke Git. On macOS it also writes `<out>.Info.plist` and points the overlay at that file.

```sh
node scripts/nightly-build-config.mjs \
  --date 20270102 --sequence 1 --platform macos --arch arm64 \
  --base-version 1.2.6 --tag-exists \
  --out /path/to/nightly-overlay.json
```

The supported platforms are `macos`, `windows`, and `linux`. Intel macOS builds use `--arch x86_64`; Windows and Linux use their build architecture. The nightly workflow passes the resulting overlay to Tauri.

## Update feeds and keys

All feeds are under `https://github.com/jgassens/ChemDraft/releases/download/nightly/`:

| Build | Feed |
|---|---|
| macOS Apple silicon | `nightly-appcast.xml` |
| macOS Intel | `nightly-appcast-intel.xml` |
| Windows | `nightly-latest.json` |
| Linux | `nightly-latest-linux.json` |

Nightly has its own Sparkle and Tauri/minisign signing keys. Their public halves are in `apps/desktop/src-tauri/nightly-update-keys.json`:

```json
{"sparkle": "", "tauri": ""}
```

The owner supplies the public values. Private signing material is not stored in this file or in the repository. Keys are compared by their decoded key bytes: a nightly key that is malformed or matches the corresponding stable key is refused. A nightly build signs updater artifacts only with a key given in `TAURI_SIGNING_PRIVATE_KEY`.

Until both public values are present, a build requires the explicit `--allow-missing-keys` flag. That build has no update feed or key. The macOS plist sets `SUFeedURL` and `SUPublicEDKey` to empty strings, overwriting the values merged from `Info.plist`; Sparkle does not start and there is no Check for Updates… item. Windows and Linux carry an empty public key and an empty endpoint list, and their update command says, "Updates are off in this nightly build."

Automatic checks retain the same daily settings as stable. Sparkle's `SUAutomaticallyUpdate` and `SUAllowsAutomaticUpdates` are `false`, and the Windows and Linux flows ask before every install. The Linux administrator side accepts only `chem-draft-nightly` packages signed by the nightly minisign key, and runs only `/usr/bin/chemdraft-nightly` through `org.chemdraft.nightly.update`.

## Release page notes

The release page opens with a request to test the build, then the warning, the version and source lines, and the contents of `release-notes/nightly.md` (trimmed, at most 20,000 characters, omitted when blank). The publisher reads that file from the commit that was built, so a branch updates the notes together with its fixes; a commit without the file uses the copy on `main`, and an empty file means no notes. Any other read error stops the publish before the release changes.

## Nothing is shared with stable

Nightly has separate preferences, sessions, installed plugins, external-tool state, locks, WebView storage, saved sign-ins, and update keys. It never reads or writes stable's copies. Development-only performance logging, practice configuration, and hand-installed app-handoff provenance remain off in nightly.

Stable and nightly install no common package-owned path. The Linux comparison is:

| Kind | Stable | Nightly |
|---|---|---|
| Executable | `/usr/bin/chemdraft` | `/usr/bin/chemdraft-nightly` |
| Library folder | `/usr/lib/ChemDraft` | `/usr/lib/ChemDraft Nightly` |
| Desktop entry | `/usr/share/applications/ChemDraft.desktop` | `/usr/share/applications/ChemDraft Nightly.desktop` |
| Hicolor icons | `/usr/share/icons/hicolor/<size>/apps/chemdraft.png` | `/usr/share/icons/hicolor/<size>/apps/chemdraft-nightly.png` |
| MIME registration | `/usr/share/mime/packages/chemdraft.xml` | None |
| Polkit policy | `/usr/share/polkit-1/actions/org.chemdraft.update.policy` | `/usr/share/polkit-1/actions/org.chemdraft.nightly.update.policy` |

The linux-smoke job installs the newest stable `.deb`, installs and removes the Nightly `.deb` beside it, and requires that stable's files, package status and file type defaults stay the same (`tools/nightly/deb-coexist.mjs`).

Temporary update staging uses fresh random directories. The root staging package name and polkit policy are channel-specific. No application notification IDs are posted.

## Removing Nightly

Quit ChemDraft Nightly first. Removing it does not remove regular ChemDraft or its data.

- **macOS:** delete `ChemDraft Nightly.app`. Its app data is under `~/Library/Application Support/org.chemdraft.desktop.nightly`. Its saved web sign-ins use service `org.chemdraft.desktop.plugin-web.nightly` in Keychain Access.
- **Windows:** uninstall `ChemDraft Nightly` from Windows Settings. Its data folders are `%LOCALAPPDATA%\org.chemdraft.desktop.nightly` and `%APPDATA%\org.chemdraft.desktop.nightly`. Its Credential Manager entries use service `org.chemdraft.desktop.plugin-web.nightly`.
- **Linux:** run `sudo apt remove chem-draft-nightly`. This removes its executable, library folder, desktop entry, icons, and polkit policy. Its application data is under `~/.local/share/org.chemdraft.desktop.nightly` and its preferences may also be under `~/.config/org.chemdraft.desktop.nightly`. Its cache folder `~/.cache/org.chemdraft.desktop.nightly` can stay behind. Its Secret Service entries use service `org.chemdraft.desktop.plugin-web.nightly`.

Delete a channel's data or saved sign-ins only when you no longer want that channel's settings and plugin state.
