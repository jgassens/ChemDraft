import { describe, expect, it, vi } from "vitest";
import { INSTALL_CHANGED, INSTALL_CHANGED_MESSAGE } from "../externalTools/externalToolsEngine";
import { TauriPluginWebEngine, UNREADABLE_ANSWER } from "./pluginWebEngine";

const owner = { pluginId: "org.example.lab", ownerId: "owner-1" };
const service = { id: "main", label: "Example service", host: "api.example.org", origin: "https://api.example.org", granted: false, practice: false };
const description = { installId: "installed:abc#0", services: [service], pages: ["pay.example.org"] };
const engineWith = (reply: unknown) => {
  const call = vi.fn(async () => reply);
  return { call, engine: new TauriPluginWebEngine(call as never) };
};

describe("TauriPluginWebEngine", () => {
  it("calls each command with one request object in native's field names", async () => {
    const { call, engine } = engineWith(description);
    await expect(engine.describe("org.example.lab")).resolves.toEqual(description);
    expect(call).toHaveBeenLastCalledWith("plugin_web_describe", { request: { pluginId: "org.example.lab" } });
    call.mockResolvedValue(null);
    await engine.allow("org.example.lab", "main", "installed:abc#0", "api.example.org", true);
    expect(call).toHaveBeenLastCalledWith("plugin_web_allow", { request: { pluginId: "org.example.lab", serviceId: "main", installId: "installed:abc#0", host: "api.example.org", granted: true } });
    await engine.disallow("org.example.lab");
    expect(call).toHaveBeenLastCalledWith("plugin_web_disallow", { request: { pluginId: "org.example.lab" } });
    await engine.disallow("org.example.lab", "main");
    expect(call).toHaveBeenLastCalledWith("plugin_web_disallow", { request: { pluginId: "org.example.lab", serviceId: "main" } });
    await engine.cancel(owner, "request-1");
    expect(call).toHaveBeenLastCalledWith("plugin_web_cancel", { request: { ...owner, requestId: "request-1" } });
    await engine.openPage(owner, "https://pay.example.org/checkout");
    expect(call).toHaveBeenLastCalledWith("plugin_web_open_page", { request: { ...owner, url: "https://pay.example.org/checkout" } });
    await engine.ownerRelease(owner);
    expect(call).toHaveBeenLastCalledWith("plugin_web_owner_release", { request: owner });
    call.mockResolvedValue({ allowed: true, signedIn: false });
    await expect(engine.status(owner, "main")).resolves.toEqual({ allowed: true, signedIn: false });
    expect(call).toHaveBeenLastCalledWith("plugin_web_status", { request: { ...owner, serviceId: "main" } });
    call.mockResolvedValue({ deleted: true });
    await expect(engine.signOut(owner, "main", "request-1")).resolves.toEqual({ deleted: true });
    expect(call).toHaveBeenLastCalledWith("plugin_web_sign_out", { request: { ...owner, serviceId: "main", usedBy: "request-1" } });
    await engine.signOut(owner, "main");
    expect(call).toHaveBeenLastCalledWith("plugin_web_sign_out", { request: { ...owner, serviceId: "main" } });
    call.mockResolvedValue([{ pluginId: "org.example.lab", serviceId: "main", label: "Example service", host: "api.example.org", origin: "https://api.example.org" }]);
    await expect(engine.allowances()).resolves.toHaveLength(1);
    expect(call).toHaveBeenLastCalledWith("plugin_web_allowances", { request: {} });
  });

  it("passes request and poll answers back unread, for the controller to check", async () => {
    const { call, engine } = engineWith({ anything: 1 });
    const start = { ...owner, requestId: "request-1", serviceId: "main", method: "POST" as const, path: "/v1/things", body: { a: 1 } };
    await expect(engine.request(start)).resolves.toEqual({ anything: 1 });
    expect(call).toHaveBeenLastCalledWith("plugin_web_request", { request: start });
    await expect(engine.poll(owner, { requestId: "request-1", cursor: 3, waitMs: 500 })).resolves.toEqual({ anything: 1 });
    expect(call).toHaveBeenLastCalledWith("plugin_web_poll", { request: { ...owner, requestId: "request-1", cursor: 3, waitMs: 500 } });
  });

  it("keeps a refusal's code and sentence, and names a changed install by its own code", async () => {
    const { call, engine } = engineWith(undefined);
    call.mockRejectedValueOnce({ code: "busy", message: "The plugin already has four web requests running." });
    await expect(engine.request({ ...owner, requestId: "r", serviceId: "main", method: "GET", path: "/" }))
      .rejects.toMatchObject({ code: "busy", message: "The plugin already has four web requests running." });
    call.mockRejectedValueOnce({ code: "notAllowed", message: INSTALL_CHANGED_MESSAGE });
    await expect(engine.allow("org.example.lab", "main", "installed:abc#0", "api.example.org", true)).rejects.toMatchObject({ code: INSTALL_CHANGED });
    call.mockRejectedValueOnce({ code: "cancelled", message: "Permission was taken back while the question was open." });
    await expect(engine.allow("org.example.lab", "main", "installed:abc#0", "api.example.org", true)).rejects.toMatchObject({ code: "cancelled" });
  });

  it("turns anything it cannot read into one plain sentence that repeats none of it", async () => {
    const secret = "test-key-1";
    const bad: unknown[] = [
      { ...description, extra: secret }, { ...description, installId: secret }, { ...description, services: [{ ...service, origin: undefined }] },
      { ...description, services: [{ ...service, id: "Main" }] }, { ...description, pages: [""] }, null, secret
    ];
    for (const reply of bad) {
      const refused = await engineWith(reply).engine.describe("org.example.lab").catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(Error);
      expect(refused).toMatchObject({ code: "notReady", message: UNREADABLE_ANSWER });
    }
    for (const reply of [{ allowed: true }, { allowed: true, signedIn: false, token: secret }]) {
      await expect(engineWith(reply).engine.status(owner, "main")).rejects.toMatchObject({ code: "notReady", message: UNREADABLE_ANSWER });
    }
    const { call, engine } = engineWith(undefined);
    for (const error of [{ code: "unknownCode", message: secret }, { code: "busy" }, new Error(secret), 7]) {
      call.mockRejectedValueOnce(error);
      const refused = await engine.cancel(owner, "r").catch((reason: unknown) => reason);
      expect(refused).toMatchObject({ code: "notReady", message: UNREADABLE_ANSWER });
    }
    call.mockRejectedValueOnce(`invalid args \`request\` for command \`plugin_web_cancel\`: ${secret}`);
    await expect(engine.cancel(owner, "r")).rejects.toMatchObject({ code: "invalidArgs", message: "ChemDraft could not accept this request." });
  });
});
