#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const tauriDir = fileURLToPath(new URL("../apps/desktop/src-tauri/", import.meta.url));
const outputDir = join(tauriDir, "icons", "nightly");
const source = readFileSync(join(tauriDir, "icons", "icon.png")).toString("base64");
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <image href="data:image/png;base64,${source}" width="1024" height="1024"/>
  <circle cx="800" cy="800" r="230" fill="#f7c948" stroke="#ffffff" stroke-width="24"/>
  <path d="M700 920V680L900 920V680" fill="none" stroke="#17202a" stroke-width="64" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

function png(size) {
  return new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng();
}

function writePng(name, size) {
  writeFileSync(join(outputDir, name), png(size));
}

function writeIco() {
  const images = [16, 32, 48, 256].map((size) => ({ size, bytes: png(size) }));
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, bytes }, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size === 256 ? 0 : size, entry);
    header.writeUInt8(size === 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(bytes.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += bytes.length;
  });
  writeFileSync(join(outputDir, "icon.ico"), Buffer.concat([header, ...images.map((image) => image.bytes)]));
}

function writeIcns() {
  const temp = mkdtempSync(join(tmpdir(), "chemdraft-nightly-iconset-"));
  try {
    const iconset = join(temp, "nightly.iconset");
    mkdirSync(iconset);
    for (const [name, size] of [
      ["icon_16x16.png", 16],
      ["icon_16x16@2x.png", 32],
      ["icon_32x32.png", 32],
      ["icon_32x32@2x.png", 64],
      ["icon_128x128.png", 128],
      ["icon_128x128@2x.png", 256],
      ["icon_256x256.png", 256],
      ["icon_256x256@2x.png", 512],
      ["icon_512x512.png", 512],
      ["icon_512x512@2x.png", 1024]
    ]) {
      writeFileSync(join(iconset, name), png(size));
    }
    const destination = join(temp, "icon.icns");
    const result = spawnSync("iconutil", ["-c", "icns", iconset, "-o", destination], { stdio: "inherit" });
    if (result.error || result.status !== 0) {
      throw result.error ?? new Error("iconutil failed; regenerate the ICNS file on macOS");
    }
    renameSync(destination, join(outputDir, "icon.icns"));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

mkdirSync(outputDir, { recursive: true });
writePng("icon.png", 1024);
writePng("32x32.png", 32);
writePng("128x128.png", 128);
writePng("128x128@2x.png", 256);
writeIco();
writeIcns();
console.log(`Wrote nightly icons to ${dirname(outputDir)}/nightly`);
