// The text of the Nightly release page. Node builtins only.
import { nightlyFiles, PLATFORMS } from "./nightly-files.mjs";

const NAMES = { "macos-arm64": "macOS (Apple silicon)", "macos-x86_64": "macOS (Intel)", windows: "Windows", linux: "Linux" };
const INSTALL = {
  "macos-arm64": (files) => `open \`${files.dmgArm64}\` and drag ChemDraft Nightly to Applications.`,
  "macos-x86_64": (files) => `open \`${files.dmgX86_64}\` and drag ChemDraft Nightly to Applications.`,
  windows: (files) => `run \`${files.exe}\`. It is not signed yet, so Windows shows a warning: choose **More info**, then **Run anyway**.`,
  linux: (files) => `install \`${files.deb}\` with \`sudo apt install ./${files.deb}\`, or make \`${files.appimage}\` executable and run it.`
};

const HELP_TEST = "**Help test this build.** Nobody has tried this exact build by hand yet. Automatic tests passed, but they don't catch everything. If you have a few minutes, draw something you'd normally draw. If something goes wrong, choose **Help > Report a Bug…** in the app. It opens an email with the version and system already filled in.";

/** The release text for a composed manifest (publish.mjs). `notes` is trimmed Markdown, or empty for none. */
export function releaseBody({ manifest, repo, notes = "" }) {
  const install = PLATFORMS.map((platform) => {
    const entry = manifest.platforms[platform];
    if (!entry) return `- **${NAMES[platform]}:** no nightly build yet.`;
    const held = manifest.held.includes(platform) ? ` This is the earlier build ${entry.version}; this nightly did not update it.` : "";
    return `- **${NAMES[platform]}:** ${INSTALL[platform](nightlyFiles(entry.version))}${held}`;
  });
  return `${HELP_TEST}

These builds are made automatically from the day's changes. They can be broken. Keep copies of your files, and use the regular ChemDraft for work that matters.

**Version:** ${manifest.version}
**Source:** the \`${manifest.branch}\` branch at [\`${manifest.commit.slice(0, 12)}\`](https://github.com/${repo}/commit/${manifest.commit}). The \`nightly\` tag does not mark this commit.
${notes ? `\n${notes}\n` : ""}
## Installing

${install.join("\n")}

ChemDraft Nightly installs beside ChemDraft and keeps its own settings. It updates itself only to other nightlies.

## Removing it

- **macOS:** quit ChemDraft Nightly and move it from Applications to the Trash.
- **Windows:** open Settings > Apps > Installed apps and uninstall ChemDraft Nightly.
- **Linux:** run \`sudo apt remove chem-draft-nightly\`, or delete the AppImage.
`;
}
