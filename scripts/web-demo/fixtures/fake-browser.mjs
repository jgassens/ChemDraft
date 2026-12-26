#!/usr/bin/env node
/**
 * A stand-in for Chrome or Edge, for scripts/web-demo/cdp.test.ts. It needs only Node, so the tests run the same on
 * macOS, Linux and Windows: the test starts it as `node fake-browser.mjs <the browser's arguments>`.
 *
 * It reads `--user-data-dir=<folder>` as a browser does. Once it is "ready" it writes `DevToolsActivePort` there
 * (a port, a newline, a route) and answers the debugging protocol over a small WebSocket server: every call gets
 * `{ result: { method, params } }` back, and `Browser.close` makes it exit (unless `--fake-ignore-close`).
 *
 * Flags, all of them extra arguments after the browser's own (a relaunched copy gets the same ones):
 *   --fake-pid-file=<file>   append one JSON line { role, pid, profile } when it starts ("first" or "second")
 *   --fake-relaunch          the first process starts a detached copy of itself (the "second") and ends with code 0,
 *                            as seen once with Edge 159 on Windows
 *   --fake-handover-ms=<n>   delay the first process's end by this long after a relaunch
 *   --fake-process-info-error answer SystemInfo.getProcessInfo with an error
 *   --fake-no-process-info   never answer SystemInfo.getProcessInfo
 *   --fake-process-info-ms=<n> wait this long before answering SystemInfo.getProcessInfo
 *   --fake-exit-now=<code>   end at once with that code and start nothing
 *   --fake-delay-ms=<n>      wait this long before writing DevToolsActivePort and listening
 *   --fake-no-port           stay running, but never write DevToolsActivePort and never listen
 *   --fake-ignore-close      answer Browser.close, but keep running
 *   --fake-hang-close        never answer Browser.close and keep running
 *   --fake-drop-close        drop the connection on Browser.close and keep running
 *   --fake-answer-drop-close answer Browser.close, then drop the connection and keep running
 *   --fake-stall-upgrade     accept connections without completing the WebSocket upgrade
 *   --fake-stop-file=<file>  exit when this file appears
 *   --fake-lifetime-ms=<n>   end by itself after this long (default 30 s), so a failed test leaves nothing behind
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const flag = name => args.includes(`--${name}`);
const value = name => args.find(argument => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const profile = value("user-data-dir");
const role = process.env.FAKE_BROWSER_SECOND === "1" ? "second" : "first";

const pidFile = value("fake-pid-file");
if (pidFile) appendFileSync(pidFile, `${JSON.stringify({ role, pid: process.pid, profile })}\n`);

if (value("fake-exit-now") !== undefined) process.exit(Number(value("fake-exit-now")));

setTimeout(() => process.exit(0), Number(value("fake-lifetime-ms") ?? 30_000));
if (value("fake-stop-file")) {
  const timer = setInterval(() => {
    if (existsSync(value("fake-stop-file"))) { clearInterval(timer); setTimeout(() => process.exit(0), 200); }
  }, 100);
}

if (role === "first" && flag("fake-relaunch")) {
  spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, FAKE_BROWSER_SECOND: "1" }
  }).unref();
  const handoverMs = Number(value("fake-handover-ms") ?? 0);
  if (handoverMs > 0) await new Promise(resolve => setTimeout(resolve, handoverMs));
  process.exit(0);
}

// ---- a WebSocket server, as small as the debugging protocol needs: the handshake, and short masked text frames in
// and out.
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** One frame from the client (a client always masks), or undefined while its bytes have not all arrived. */
function readFrame(buffer) {
  if (buffer.length < 2) return undefined;
  let length = buffer[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return undefined;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    throw new Error("a frame this long is not meant for the stand-in");
  }
  if (buffer.length < offset + 4 + length) return undefined;
  const mask = buffer.subarray(offset, offset + 4);
  const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
  for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index % 4];
  return { opcode: buffer[0] & 0x0f, text: payload.toString("utf8"), size: offset + 4 + length };
}

function sendText(socket, text) {
  const payload = Buffer.from(text);
  const head = payload.length < 126 ? [0x81, payload.length] : [0x81, 126, payload.length >> 8, payload.length & 0xff];
  socket.write(Buffer.concat([Buffer.from(head), payload]));
}

function onFrame(socket, { opcode, text }) {
  if (opcode === 8) return socket.end(Buffer.from([0x88, 0])); // close
  if (opcode === 9) return socket.write(Buffer.from([0x8a, 0])); // ping, answered with pong
  if (opcode !== 1) return undefined;
  const message = JSON.parse(text);
  if (message.method === "Fake.hang") return undefined;
  if (message.method === "Fake.quit") { setTimeout(() => process.exit(0), 20); return undefined; }
  if (message.method === "SystemInfo.getProcessInfo") {
    if (flag("fake-no-process-info")) return undefined;
    const response = flag("fake-process-info-error")
      ? { error: { message: "process information is unavailable" } }
      : { result: { processInfo: [{ type: "browser", id: process.pid }] } };
    setTimeout(() => sendText(socket, JSON.stringify({ id: message.id, ...response })), Number(value("fake-process-info-ms") ?? 0));
    return undefined;
  }
  if (message.method === "Browser.close" && flag("fake-hang-close")) return undefined;
  if (message.method === "Browser.close" && flag("fake-drop-close")) { socket.destroy(); return undefined; }
  sendText(socket, JSON.stringify({ id: message.id, result: { method: message.method, params: message.params } }));
  if (message.method === "Browser.close" && flag("fake-answer-drop-close")) { socket.end(); return undefined; }
  if (message.method === "Browser.close" && !flag("fake-ignore-close")) setTimeout(() => process.exit(0), 50);
  return undefined;
}

const server = createServer();
server.on("upgrade", (request, socket) => {
  if (flag("fake-stall-upgrade")) return;
  const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}${GUID}`).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  let buffer = Buffer.alloc(0);
  socket.on("data", chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    for (let frame = readFrame(buffer); frame; frame = readFrame(buffer)) {
      buffer = buffer.subarray(frame.size);
      onFrame(socket, frame);
    }
  });
  socket.on("error", () => undefined);
});

if (!flag("fake-no-port")) {
  setTimeout(() => {
    server.listen(0, "127.0.0.1", () => {
      writeFileSync(path.join(profile, "DevToolsActivePort"), `${server.address().port}\n/devtools/browser/fake-browser\n`);
    });
  }, Number(value("fake-delay-ms") ?? 0));
}
