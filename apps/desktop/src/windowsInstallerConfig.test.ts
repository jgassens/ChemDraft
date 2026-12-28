import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildWindowsUpdateManifest, WINDOWS_PLATFORM_KEY } from "../../../tools/release/windows-update-manifest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const base = JSON.parse(read("../src-tauri/tauri.conf.json"));
const windows = JSON.parse(read("../src-tauri/tauri.windows.conf.json"));
const allusers = JSON.parse(read("../src-tauri/tauri.allusers.conf.json"));
const workflow = read("../../../.github/workflows/windows-release.yml");
const step = (name: string) => {
  const body = workflow.split(`      - name: ${name}\n`)[1];
  expect(body, `Missing workflow step: ${name}`).toBeDefined();
  return body!.split(/\n      - (?:name:|uses:)/)[0];
};

describe("Windows installer scopes", () => {
  it("keeps the existing per-user configuration and update channel", () => {
    expect(base.bundle.windows.nsis).toEqual({ installMode: "currentUser" });
    expect(windows.bundle.windows.nsis.installerHooks).toBe("./windows/installer-hooks.nsh");
    expect(windows.plugins.updater.endpoints).toEqual([
      "https://raw.githubusercontent.com/jgassens/ChemDraft/main/latest.json"
    ]);
    expect(windows.plugins.updater.windows).toEqual({ installMode: "passive" });
    expect(windows.bundle.fileAssociations.map((entry: { ext: string[] }) => entry.ext)).toEqual([["chemdraft"]]);
  });

  it("overrides only scope and feed for the all-users installer", () => {
    expect(allusers).toEqual({
      $schema: "https://schema.tauri.app/config/2",
      bundle: {
        windows: {
          nsis: { installMode: "perMachine" }
        }
      },
      plugins: {
        updater: { endpoints: ["https://raw.githubusercontent.com/jgassens/ChemDraft/main/latest-allusers.json"] }
      }
    });
  });

  it("uses the shared hook to quote executable and document paths for both installers", () => {
    expect(allusers.bundle.windows.nsis).not.toHaveProperty("installerHooks");
    const hook = read(`../src-tauri/${windows.bundle.windows.nsis.installerHooks}`);
    expect(hook).toContain("!macro NSIS_HOOK_POSTINSTALL");
    // The hook writes the class the installer just registered: "ChemDraft Document", or its (dev) twin.
    expect(hook).toContain('WriteRegStr SHCTX "Software\\Classes\\$ChemDraftAssociationOwnProgId\\shell\\open\\command" ""');
    const command = hook.match(/"" '([^']+)'/)?.[1];
    expect(command).toBe('$\\"$INSTDIR\\${MAINBINARYNAME}.exe$\\" $\\"%1$\\"');
    expect(command?.replaceAll('$\\"', '"')
      .replace("$INSTDIR", "C:\\Program Files\\ChemDraft")
      .replace("${MAINBINARYNAME}", "chemdraft")
      .replace("%1", "C:\\Users\\A User\\My drawing.chemdraft"))
      .toBe('"C:\\Program Files\\ChemDraft\\chemdraft.exe" "C:\\Users\\A User\\My drawing.chemdraft"');
  });

  it("waits in the pre-install hook until the old program file can be replaced", () => {
    const hook = read(`../src-tauri/${windows.bundle.windows.nsis.installerHooks}`);
    const macro = (name: string) => {
      const body = hook.split(`!macro ${name}\n`)[1]?.split("\n!macroend")[0];
      expect(body, `Missing macro: ${name}`).toBeDefined();
      return body!;
    };
    const wait = macro("ChemDraftWaitForOldExe");
    const pre = macro("NSIS_HOOK_PREINSTALL");
    // Called at the end of the pre-install hook, after the association work and before the template's File.
    const call = "!insertmacro ChemDraftWaitForOldExe";
    expect(pre.trimEnd().endsWith(call)).toBe(true);
    expect(pre.split(call)).toHaveLength(2);
    expect(macro("NSIS_HOOK_POSTINSTALL")).not.toContain(call);
    // A fresh install (no program file) does nothing; the app is closed before the wait, asking once.
    expect(wait).toContain('${If} ${FileExists} "$INSTDIR\\${MAINBINARYNAME}.exe"');
    const closing = wait.indexOf('!insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"');
    expect(closing).toBeGreaterThan(wait.indexOf("${FileExists}"));
    expect(closing).toBeLessThan(wait.indexOf("CreateFileW"));
    expect(wait.match(/CheckIfAppIsRunning/g)).toHaveLength(1);
    expect(wait).not.toContain("MessageBox");
    // A read-only program file refuses GENERIC_WRITE for good (NSIS clears the attribute itself), so it is
    // not waited for; the attributes are read first, and the file is never changed.
    expect(wait).toContain("GetFileAttributesW(w r1)i.r0");
    expect(wait).toContain("IntOp $3 $0 & 1");
    expect(wait.indexOf("GetFileAttributesW")).toBeLessThan(wait.indexOf("CreateFileW"));
    expect(wait).not.toMatch(/SetFileAttributes|Delete |Rename /);
    // Opens for writing as File does (share read only, mask 1) without creating, truncating or keeping a
    // handle; two successes in a row.
    expect(wait).toContain("CreateFileW(w r1, i 0x40000000, i 1, p 0, i 3, i 0x80, p 0)");
    expect(wait).toContain("CloseHandle(i r0)");
    expect(wait).toContain("${If} $4 >= 2");
    // Every 250 ms, no new try after 60 s, then on without a message of our own (no Abort, no box).
    expect(wait).toContain("Sleep 250");
    expect(wait).toContain("${If} $3 >= 60000");
    expect(wait).toContain('DetailPrint "Waiting for the old ${PRODUCTNAME} to finish closing..."');
    expect(wait).not.toMatch(/Abort|MessageBox|Quit/);
    // Registers, the error flag and the stack are given back.
    for (const register of ["$0", "$1", "$2", "$3", "$4", "$5", "$R0", "$R1", "$R2", "$R3", "$R9"]) {
      const name = register.replace("$", "\\$");
      expect(wait).toMatch(new RegExp(`^\\s*Push ${name}$`, "m"));
      expect(wait).toMatch(new RegExp(`^\\s*Pop ${name}$`, "m"));
    }
    expect(wait.match(/^\s*Push /gm)).toHaveLength(wait.match(/^\s*Pop /gm)!.length - 1);
    expect(wait).toContain("SetErrors");
    expect(wait).toContain("ClearErrors");
  });
});

describe("Windows release workflow", () => {
  it("builds, records and stages every variant before the next build overwrites it", () => {
    const build = step("Build, verify and stage stable NSIS installers without updater signing");
    expect(build).toContain("CHEMDRAFT_STABLE_BUILD: '1'");
    expect(build).toContain("CHEMDRAFT_SKIP_UPDATER_SIGNING: '1'");
    expect(build).toContain("@{ Suffix = ''; Config = ''; Feed = 'latest.json' }");
    expect(build).toContain("@{ Suffix = '-allusers'; Config = 'src-tauri/tauri.allusers.conf.json'; Feed = 'latest-allusers.json' }");
    expect(build).toContain("foreach ($variant in $variants)");
    expect(build).toContain("@{ Suffix = '-allusers-offline'; Config = @('src-tauri/tauri.allusers.conf.json', \"$env:RUNNER_TEMP/ci-offline.conf.json\"); Feed = '' }");
    expect(build).toContain("foreach ($variantConfig in @($variant.Config))");
    expect(build).toContain("$buildArgs += @('--config', $variantConfig)");
    expect(build).toContain("pnpm @buildArgs");
    expect(build).toContain('$original = "ChemDraft_$($config.version)_x64-setup.exe"');
    expect(build).toContain('$expected = "ChemDraft_$($config.version)_x64$($variant.Suffix)-setup.exe"');
    expect(build).toContain("node tools/release/record-build.mjs --artifact $staged --target x86_64-pc-windows-msvc");
    expect(build.indexOf("record-build.mjs")).toBeLessThan(build.indexOf("New-Item -ItemType Directory -Path release-assets"));
    expect(build).toContain("-Destination (Join-Path release-assets $artifact.Installer)");
    expect(build).toContain("$artifacts += @{ Installer = $expected; Feed = $variant.Feed }");
    expect(build).toContain("Bundle has a development identity.");
    expect(build).toContain("Native build has a worktree label.");
    expect(build).toContain("Frontend build stamp missing or labelled.");
    expect(build).toContain("Updater signing ran before Authenticode.");
  });

  it("requires Authenticode and updater verification for every staged installer", () => {
    const authenticode = step("Verify Authenticode and replace unsigned installers");
    expect(authenticode).toContain("$signed.Count -ne $installers.Count");
    expect(authenticode).toContain("foreach ($installer in $installers)");
    expect(authenticode).toContain("$match.Count -ne 1");
    expect(authenticode).toContain("$signature.Status -ne 'Valid'");
    expect(authenticode).toContain("$signature.SignerCertificate.Subject.Contains($env:EXPECTED_AUTHENTICODE_SUBJECT)");
    const sign = step("Sign final installers for the Tauri updater");
    expect(sign).toContain("foreach ($artifact in ($env:INSTALLERS | ConvertFrom-Json))");
    expect(sign).toContain("signer sign --password '' $installer");
    const updater = step("Verify updater signatures and generate latest.json and latest-allusers.json");
    expect(updater).toContain("foreach ($artifact in ($env:INSTALLERS | ConvertFrom-Json))");
    expect(updater).toContain("pnpm exec tsx tools/release/verify-windows-updater.ts $installer");
    expect(updater).toContain("'--out', (Join-Path release-assets $artifact.Feed)");
    expect(updater).toContain("pnpm -s release:windows-manifest @manifestArgs");
    expect(updater.indexOf("'signed=true'")).toBeGreaterThan(updater.indexOf("Windows update manifest generation failed"));
  });

  it("retains missing-key and draft-only upload guards for the whole artifact set", () => {
    expect(step("Check signing availability")).toContain("Skipping updater .sig files, latest.json and latest-allusers.json");
    expect(step("Upload unsigned installers for SignPath provenance")).toMatch(/path: \|\n\s+release-assets\/\*\.exe\n\s+release-assets\/\*\.exe\.build\.json/);
    expect(step("Upload final release artifacts")).toContain("path: release-assets/*");
    expect(step("Require verified signatures before release upload")).toContain("$env:UPDATER_SIGNED -ne 'true' -or ($env:AUTHENTICODE_SIGNING -ne 'off' -and $env:AUTHENTICODE_SIGNED -ne 'true')");
    const upload = step("Upload only to an existing draft release");
    expect(upload).toContain('$env:RELEASE_TAG -cne "v$env:VERSION"');
    expect(upload).toContain("$release.isDraft -ne $true");
    expect(upload).toContain("Get-ChildItem release-assets -File");
    expect(upload).toContain("gh release upload $env:RELEASE_TAG @assets --clobber");
  });
});

describe("shared Windows update manifest generator", () => {
  it.each(["", "-allusers"])("keeps the signed installer URL for suffix '%s'", (suffix) => {
    const input = {
      version: "1.2.3",
      installerFileName: `ChemDraft_1.2.3_x64${suffix}-setup.exe`,
      signature: "  signature-for-this-installer\n",
      publishedAt: new Date("2026-11-02T12:00:00Z")
    };
    expect(buildWindowsUpdateManifest(input).platforms[WINDOWS_PLATFORM_KEY]).toEqual({
      signature: "signature-for-this-installer",
      url: `https://github.com/jgassens/ChemDraft/releases/download/v1.2.3/${input.installerFileName}`
    });
    expect(() => buildWindowsUpdateManifest({ ...input, version: "1.2.4" })).toThrow(/not the 1.2.4 build/);
    expect(() => buildWindowsUpdateManifest({ ...input, version: "v1.2.3" })).toThrow(/not a version/);
    expect(() => buildWindowsUpdateManifest({ ...input, signature: " " })).toThrow(/empty/);
    expect(() => buildWindowsUpdateManifest({ ...input, installerFileName: `ChemDraft (dev)_1.2.3_x64${suffix}-setup.exe` })).toThrow(/branch build/);
  });
});
