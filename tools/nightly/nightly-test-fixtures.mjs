// Test helpers: throwaway signing keys, staged build artifacts, and a GitHub that exists only in memory.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequest } from "./github.mjs";
import { nightlyFiles, PLATFORMS, tauriPackages } from "./nightly-files.mjs";
import { buildNumber, parseNightlyVersion } from "./nightly-version.mjs";

export const REPO = "jgassens/ChemDraft";
export const sha = (digit) => String(digit).repeat(40).slice(0, 40);
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const rawPublic = (key) => key.export({ format: "der", type: "spki" }).subarray(-32);
const base64 = (text) => Buffer.from(text).toString("base64");

function keySet() {
  const tauri = generateKeyPairSync("ed25519");
  const sparkle = generateKeyPairSync("ed25519");
  const id = Buffer.from("12345678");
  return {
    public: {
      tauri: base64(`untrusted comment: test key\n${Buffer.concat([Buffer.from("Ed"), id, rawPublic(tauri.publicKey)]).toString("base64")}\n`),
      sparkle: rawPublic(sparkle.publicKey).toString("base64")
    },
    /** A Tauri updater signature: Minisign over the BLAKE2b hash, with the signed version in its comment. */
    signTauri(bytes, version) {
      const signature = sign(null, createHash("blake2b512").update(bytes).digest(), tauri.privateKey);
      const comment = `timestamp:1\tfile:x\tversion:${version}`;
      const global = sign(null, Buffer.concat([signature, Buffer.from(comment)]), tauri.privateKey);
      return base64(`untrusted comment: signature\n${Buffer.concat([Buffer.from("ED"), id, signature]).toString("base64")}\ntrusted comment: ${comment}\n${global.toString("base64")}\n`);
    },
    signSparkle: (bytes) => sign(null, bytes, sparkle.privateKey).toString("base64")
  };
}

export const nightlyKeys = keySet();
export const stableTestKeys = (() => {
  const { tauri, sparkle } = keySet().public;
  return { tauri: [tauri], sparkle: [sparkle] };
})();

export function temporaryFolder(t) {
  const dir = mkdtempSync(join(tmpdir(), "chemdraft-nightly-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Writes the artifacts a run's build and signing jobs leave, as the feeds job downloads them. */
export function stageArtifacts(dir, version, { platforms = PLATFORMS, salt = "" } = {}) {
  const { date, sequence } = parseNightlyVersion(version);
  const files = nightlyFiles(version);
  mkdirSync(join(dir, "nightly-signatures"), { recursive: true });
  for (const platform of platforms) {
    const folder = join(dir, `nightly-${platform}`);
    mkdirSync(folder, { recursive: true });
    for (const name of tauriPackages(platform, version)) {
      const bytes = Buffer.from(`${name}${salt}`);
      writeFileSync(join(folder, name), bytes);
      writeFileSync(join(dir, "nightly-signatures", `${name}.sig`), nightlyKeys.signTauri(bytes, version));
    }
    const dmg = { "macos-arm64": files.dmgArm64, "macos-x86_64": files.dmgX86_64 }[platform];
    if (!dmg) continue;
    const bytes = Buffer.from(`${dmg}${salt}`);
    writeFileSync(join(folder, dmg), bytes);
    writeFileSync(join(folder, `${dmg}.sparkle.json`), JSON.stringify({ file: dmg, sha256: sha256(bytes), size: bytes.length, edSignature: nightlyKeys.signSparkle(bytes),
      CFBundleVersion: buildNumber(date, sequence), CFBundleShortVersionString: version, LSMinimumSystemVersion: "11.0" }));
  }
}

/**
 * The release part of the GitHub API, in memory, behind the real request function. `failAt` makes one
 * write request fail, `before` or `after` it takes effect.
 */
export class FakeGitHub {
  releases = [];
  tags = {};
  writes = [];
  /** File contents by "<ref>:<path>", for the contents API. */
  contents = {};
  contentsStatus = undefined;
  nextId = 100;
  failAt = undefined;
  failWhen = "before";

  request = createRequest({ token: "test", fetch: (url, options) => this.fetch(url, options) });

  addRelease(tag, assets = {}, fields = {}) {
    const release = { id: this.nextId++, tag_name: tag, draft: false, prerelease: false, name: tag, body: "", ...fields, assets: [] };
    for (const [name, bytes] of Object.entries(assets)) release.assets.push(this.newAsset(name, Buffer.from(bytes)));
    this.releases.push(release);
    return release;
  }

  newAsset(name, bytes) {
    return { id: this.nextId++, name, state: "uploaded", size: bytes.length, digest: `sha256:${sha256(bytes)}`, bytes };
  }

  nightly() {
    return this.releases.find((release) => release.tag_name === "nightly");
  }

  /** What anyone gets from releases/download/nightly/<name>; undefined is a 404. */
  download(url) {
    const release = this.nightly();
    if (!release || release.draft) return undefined;
    return release.assets.find((asset) => asset.name === decodeURIComponent(url.split("/").at(-1)))?.bytes;
  }

  async fetch(url, { method, body }) {
    const { pathname, searchParams } = new URL(url);
    const answer = (status, json) => new Response(json instanceof Buffer ? json : json === undefined ? null : JSON.stringify(json),
      { status, headers: { "content-type": json instanceof Buffer ? "application/octet-stream" : "application/json" } });
    if (method === "GET") return this.route(method, pathname, searchParams, undefined, answer);
    const index = this.writes.length;
    this.writes.push(`${method} ${pathname}${searchParams.get("name") ? ` ${searchParams.get("name")}` : ""}`);
    const fails = this.failAt === index;
    if (fails && this.failWhen === "before") return answer(502, { message: "injected" });
    const response = this.route(method, pathname, searchParams, Buffer.isBuffer(body) ? body : body && JSON.parse(body), answer);
    return fails ? answer(502, { message: "injected" }) : response;
  }

  route(method, pathname, query, body, answer) {
    const path = pathname.replace(`/repos/${REPO}`, "");
    const view = ({ assets, ...release }) => ({ ...release, assets: assets.map(({ bytes, ...asset }) => asset) });
    let match;
    if ((match = /^\/contents\/(.+)$/.exec(path))) {
      if (this.contentsStatus) return answer(this.contentsStatus, { message: "injected" });
      const text = this.contents[`${query.get("ref")}:${match[1]}`];
      return text === undefined ? answer(404, {}) : answer(200, Buffer.from(text));
    }
    if (path === "/releases" && method === "GET") return answer(200, Number(query.get("page")) > 1 ? [] : this.releases.map(view));
    if (path === "/releases" && method === "POST") return answer(201, view(this.addRelease(body.tag_name, {}, body)));
    if ((match = /^\/releases\/tags\/(.+)$/.exec(path))) {
      const release = this.releases.find((candidate) => candidate.tag_name === match[1] && !candidate.draft);
      return release ? answer(200, view(release)) : answer(404, {});
    }
    if ((match = /^\/releases\/(\d+)(\/assets)?$/.exec(path))) {
      const release = this.releases.find((candidate) => candidate.id === Number(match[1]));
      if (!release) return answer(404, {});
      if (!match[2]) {
        if (method === "PATCH") Object.assign(release, body);
        return answer(200, view(release));
      }
      if (method === "GET") return answer(200, Number(query.get("page")) > 1 ? [] : view(release).assets);
      if (release.assets.some((asset) => asset.name === query.get("name"))) return answer(422, { message: "already_exists" });
      release.assets.push(this.newAsset(query.get("name"), body));
      return answer(201, view(release).assets.at(-1));
    }
    if ((match = /^\/releases\/assets\/(\d+)$/.exec(path))) {
      const release = this.releases.find((candidate) => candidate.assets.some((asset) => asset.id === Number(match[1])));
      const asset = release?.assets.find((candidate) => candidate.id === Number(match[1]));
      if (!asset) return answer(404, {});
      if (method === "GET") return answer(200, asset.bytes);
      if (method === "DELETE") {
        release.assets = release.assets.filter((candidate) => candidate !== asset);
        return answer(204);
      }
      if (release.assets.some((candidate) => candidate !== asset && candidate.name === body.name)) return answer(422, { message: "already_exists" });
      asset.name = body.name;
      return answer(200, view(release).assets.find((candidate) => candidate.id === asset.id));
    }
    if (path === "/git/refs/tags/nightly" && method === "PATCH") {
      if (!this.tags.nightly) return answer(422, { message: "Reference does not exist" });
      this.tags.nightly = body.sha;
      return answer(200, {});
    }
    if (path === "/git/refs" && method === "POST") {
      this.tags[body.ref.replace("refs/tags/", "")] = body.sha;
      return answer(201, {});
    }
    throw new Error(`Unexpected request ${method} ${path}`);
  }
}
