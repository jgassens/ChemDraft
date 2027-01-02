// The Tauri updater signer without a package manager. Node builtins only.
//
//   node tools/nightly/tauri-signer.mjs fetch --out <dir>
//   node tools/nightly/tauri-signer.mjs sign --cli <dir> --input <staging> --out <dir> --version <v> [--hold <platforms>]
//
// `fetch` downloads the @tauri-apps/cli version in pnpm-lock.yaml and its Linux binary package from
// registry.npmjs.org, requires the sha512 integrity recorded there, and unpacks both. `sign` signs the
// Windows installer, the .deb and the AppImage; the key reaches it only as TAURI_SIGNING_PRIVATE_KEY.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parseHold, PLATFORMS, runMain, tauriPackages } from "./nightly-files.mjs";
import { parseNightlyVersion } from "./nightly-version.mjs";

const CLI = "@tauri-apps/cli";

/** The two packages to download, with the version and integrity pnpm-lock.yaml records. */
export function signerPackages(lockfile, binary = `${CLI}-linux-x64-gnu`) {
  const packages = [CLI, binary].map((name) => {
    const found = [...lockfile.matchAll(new RegExp(`^  '${name}@(\\d+\\.\\d+\\.\\d+)':\\n    resolution: \\{integrity: (sha512-[A-Za-z0-9+/]+=*)\\}$`, "gm"))];
    if (found.length !== 1) throw new Error(`pnpm-lock.yaml must have exactly one ${name} with a sha512 integrity, found ${found.length}.`);
    const [, version, integrity] = found[0];
    return { name, version, integrity, url: `https://registry.npmjs.org/${name}/-/${name.split("/")[1]}-${version}.tgz` };
  });
  if (packages[0].version !== packages[1].version) throw new Error(`pnpm-lock.yaml has ${CLI} ${packages[0].version} but ${binary} ${packages[1].version}.`);
  return packages;
}

export async function fetchSigner({ out, lockfile, binary, fetch = globalThis.fetch, run = spawnSync }) {
  for (const { name, integrity, url } of signerPackages(lockfile, binary)) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const actual = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
    if (actual !== integrity) throw new Error(`${url} has integrity ${actual}, not ${integrity} as in pnpm-lock.yaml.`);
    const dir = join(out, "node_modules", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}.tgz`, bytes);
    if (run("tar", ["-xzf", `${dir}.tgz`, "-C", dir, "--strip-components=1"], { stdio: "inherit" }).status !== 0) throw new Error(`Could not unpack ${url}.`);
    console.log(`Verified and unpacked ${url}`);
  }
}

export function signPackages({ cli, input, out, version, hold = [], env = process.env, run = spawnSync }) {
  const key = env.TAURI_SIGNING_PRIVATE_KEY?.trim();
  if (!key) throw new Error("The secret NIGHTLY_TAURI_PRIVATE_KEY is missing from the nightly-signing environment.");
  parseNightlyVersion(version);
  mkdirSync(out, { recursive: true });
  for (const platform of PLATFORMS.filter((candidate) => !hold.includes(candidate))) {
    for (const name of tauriPackages(platform, version)) {
      const file = join(input, `nightly-${platform}`, name);
      if (!existsSync(file)) throw new Error(`${name} is missing from ${join(input, `nightly-${platform}`)}.`);
      // Empty password, as the key has: set, so that the signer does not ask for one.
      const result = run(process.execPath, [join(cli, "node_modules", CLI, "tauri.js"), "signer", "sign", "--app-version", version, file],
        { stdio: "inherit", env: { ...env, TAURI_SIGNING_PRIVATE_KEY: key, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" } });
      if (result.status !== 0 || !existsSync(`${file}.sig`)) throw new Error(`Signing ${name} failed.`);
      renameSync(`${file}.sig`, join(out, `${name}.sig`));
    }
  }
}

export async function main(argv = process.argv.slice(2)) {
  const [command, ...rest] = argv;
  const { values } = parseArgs({ args: rest, options: Object.fromEntries(
    ["out", "cli", "input", "version", "hold"].map((name) => [name, { type: "string" }])
  ) });
  if (command === "fetch") await fetchSigner({ out: values.out, lockfile: readFileSync("pnpm-lock.yaml", "utf8") });
  else if (command === "sign") signPackages({ ...values, hold: parseHold(values.hold) });
  else throw new Error("Usage: tauri-signer.mjs fetch|sign …");
}

await runMain(import.meta.url, main);
