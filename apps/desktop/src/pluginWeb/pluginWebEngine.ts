import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import {
  PluginWebErrorCodeSchema, PluginWebServiceIdSchema, PluginWebSignOutResultSchema, PluginWebStatusResultSchema,
  type PluginWebPollRequest, type PluginWebRequest, type PluginWebSignOutResult, type PluginWebStatusResult
} from "@chemdraft/plugin-api";
import { INSTALL_CHANGED, INSTALL_CHANGED_MESSAGE } from "../externalTools/externalToolsEngine";
import { fail } from "../externalTools/hostRunSupport";

/** The sentence for an answer that is not one of the shapes below. */
export const UNREADABLE_ANSWER = "ChemDraft could not read the answer to this request.";

const text = (max: number) => z.string().min(1).max(max);
const serviceSchema = z.object({
  id: PluginWebServiceIdSchema, label: text(240), host: text(260), origin: text(300), granted: z.boolean(), practice: z.boolean()
}).strict();
/** The installed plugin's services as native reads them from its manifest. `installId` ends in `#` and a count. */
const descriptionSchema = z.object({
  installId: text(600).regex(/^[^#].*#\d+$/s),
  services: z.array(serviceSchema).max(4),
  pages: z.array(text(260)).max(8)
}).strict();
const allowanceSchema = z.object({
  pluginId: text(128), serviceId: PluginWebServiceIdSchema, label: text(240), host: text(260), origin: text(300)
}).strict();
const nativeErrorSchema = z.object({ code: PluginWebErrorCodeSchema, message: text(1_000) }).strict();

export type PluginWebDescription = z.infer<typeof descriptionSchema>;
export type PluginWebAllowance = z.infer<typeof allowanceSchema>;
export interface PluginWebOwnerIds { pluginId: string; ownerId: string }
/** A request as native takes it: the plugin's own fields, and the owner and id the host gave it. */
export type PluginWebStart = PluginWebOwnerIds & PluginWebRequest & { requestId: string };

/** The controller reads start and poll answers itself, so it can cancel even when one is unreadable. */
export interface PluginWebEngine {
  describe(pluginId: string): Promise<PluginWebDescription>;
  /**
   * Rejects with code {@link INSTALL_CHANGED} when `installId` is no longer the plugin's install, or `host` (the one the
   * question showed) is no longer the service's.
   */
  allow(pluginId: string, serviceId: string, installId: string, host: string, granted: boolean): Promise<void>;
  allowances(): Promise<PluginWebAllowance[]>;
  /** One service's allowance, or every one of the plugin's, with their requests and sign-ins. */
  disallow(pluginId: string, serviceId?: string): Promise<void>;
  status(owner: PluginWebOwnerIds, serviceId: string): Promise<PluginWebStatusResult>;
  request(start: PluginWebStart): Promise<unknown>;
  poll(owner: PluginWebOwnerIds, request: PluginWebPollRequest): Promise<unknown>;
  cancel(owner: PluginWebOwnerIds, requestId: string): Promise<void>;
  signOut(owner: PluginWebOwnerIds, serviceId: string, usedBy?: string): Promise<PluginWebSignOutResult>;
  openPage(owner: PluginWebOwnerIds, url: string): Promise<void>;
  ownerRelease(owner: PluginWebOwnerIds): Promise<void>;
}

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

function checked<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, reply: unknown): T {
  const result = schema.safeParse(reply);
  if (!result.success) throw fail(UNREADABLE_ANSWER, "notReady");
  return result.data;
}

/** The TypeScript side of `plugin_web/mod.rs`. Refusals keep their code and sentence. */
export class TauriPluginWebEngine implements PluginWebEngine {
  constructor(private readonly send: Invoke = invoke) {}
  private async call(command: string, request: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.send<unknown>(command, { request });
    } catch (error) {
      const refusal = nativeErrorSchema.safeParse(error);
      if (refusal.success && refusal.data.code === "notAllowed" && refusal.data.message === INSTALL_CHANGED_MESSAGE) {
        throw fail(INSTALL_CHANGED_MESSAGE, INSTALL_CHANGED);
      }
      if (refusal.success) throw fail(refusal.data.message, refusal.data.code);
      // A plain string is Tauri refusing the arguments themselves.
      if (typeof error === "string") throw fail("ChemDraft could not accept this request.", "invalidArgs");
      throw fail(UNREADABLE_ANSWER, "notReady");
    }
  }
  async describe(pluginId: string): Promise<PluginWebDescription> {
    return checked(descriptionSchema, await this.call("plugin_web_describe", { pluginId }));
  }
  async allow(pluginId: string, serviceId: string, installId: string, host: string, granted: boolean): Promise<void> {
    await this.call("plugin_web_allow", { pluginId, serviceId, installId, host, granted });
  }
  async allowances(): Promise<PluginWebAllowance[]> {
    return checked(z.array(allowanceSchema).max(10_000), await this.call("plugin_web_allowances", {}));
  }
  async disallow(pluginId: string, serviceId?: string): Promise<void> {
    await this.call("plugin_web_disallow", { pluginId, ...(serviceId === undefined ? {} : { serviceId }) });
  }
  async status(owner: PluginWebOwnerIds, serviceId: string): Promise<PluginWebStatusResult> {
    return checked(PluginWebStatusResultSchema, await this.call("plugin_web_status", { ...owner, serviceId }));
  }
  request(start: PluginWebStart): Promise<unknown> { return this.call("plugin_web_request", { ...start }); }
  poll(owner: PluginWebOwnerIds, request: PluginWebPollRequest): Promise<unknown> {
    return this.call("plugin_web_poll", { ...owner, ...request });
  }
  async cancel(owner: PluginWebOwnerIds, requestId: string): Promise<void> {
    await this.call("plugin_web_cancel", { ...owner, requestId });
  }
  async signOut(owner: PluginWebOwnerIds, serviceId: string, usedBy?: string): Promise<PluginWebSignOutResult> {
    return checked(PluginWebSignOutResultSchema,
      await this.call("plugin_web_sign_out", { ...owner, serviceId, ...(usedBy === undefined ? {} : { usedBy }) }));
  }
  async openPage(owner: PluginWebOwnerIds, url: string): Promise<void> { await this.call("plugin_web_open_page", { ...owner, url }); }
  async ownerRelease(owner: PluginWebOwnerIds): Promise<void> { await this.call("plugin_web_owner_release", { ...owner }); }
}
