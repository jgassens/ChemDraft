import { invoke } from "@tauri-apps/api/core";
import {
  boundedHandoffText, PluginHandoffChooseAppResultSchema, PluginHandoffOpenCompanionOutputResultSchema,
  PluginHandoffRunCompanionResultSchema, PluginHandoffSendFileResultSchema, PluginHandoffStatusResultSchema
} from "@chemdraft/plugin-api";
import type { PluginAppHandoffTransport } from "@chemdraft/plugin-host";
import { getAssistantToolHandoffInvocation } from "./assistantInvocation";

const endpointUnavailable = "ChemDraft could not reach the native app handoff endpoint.";

export function createTauriAppHandoffTransport(
  call: typeof invoke<unknown> = invoke
): PluginAppHandoffTransport {
  return async (relay, method, request) => {
    const invocation = "invocationId" in relay ? getAssistantToolHandoffInvocation(relay) : relay;
    if (!invocation) throw new Error("The assistant app handoff invocation is no longer armed.");
    try {
      return await call("app_handoff_call", { invocation, method, request });
    } catch (error) {
      // Rust returns path-free refusals as strings. Keep Tauri infrastructure errors out of the SDK.
      throw new Error(typeof error === "string" && error.length ? error : endpointUnavailable);
    }
  };
}

export type AppHandoffTransportStatus =
  | { kind: "success"; message?: never }
  | { kind: "confirmed"; message: string }
  | { kind: "refused" | "cancelled"; message: string };

export function appHandoffResultStatus(
  method: Parameters<PluginAppHandoffTransport>[1],
  request: Parameters<PluginAppHandoffTransport>[2],
  reply: unknown
): AppHandoffTransportStatus | undefined {
  const problem = (message: string): AppHandoffTransportStatus => ({ kind: "refused", message });
  const invalid = () => problem("ChemDraft received an invalid app handoff reply.");
  if (method === "sendFile") {
    const result = PluginHandoffSendFileResultSchema.safeParse(reply);
    if (!result.success) return invalid();
    switch (result.data.status) {
      // The host hands the file to the app with an open request; whether the app then opened it is
      // the app's own business, so the status says what ChemDraft did, not what the app did.
      case "sent": return { kind: "confirmed", message: "Sent the handoff file to the chosen app." };
      case "declined": return { kind: "cancelled", message: "App handoff cancelled." };
      case "failed": return problem(`App handoff failed: ${boundedHandoffText(result.data.message)}`);
    }
  }
  if (method === "runCompanion") {
    const result = PluginHandoffRunCompanionResultSchema.safeParse(reply);
    if (!result.success) return invalid();
    switch (result.data.status) {
      case "done": {
        if ("candidates" in result.data) {
          const done = result.data.candidates.filter(candidate => candidate.status === "done").length;
          if (!done) return problem("No companion candidate completed.");
          return { kind: "confirmed", message: `Completed ${done} of ${result.data.candidates.length} companion candidates.` };
        }
        // API 0.1.29: name the attempt count only when the host actually retried.
        const built = result.data.attempts && result.data.attempts > 1
          ? `Build completed after ${result.data.attempts} attempts` : "Build completed";
        if (result.data.opened) return { kind: "confirmed", message: `${built} and sent to the chosen app.` };
        if ("openOutput" in request && request.openOutput) {
          return { kind: "confirmed", message: `${built}, but ChemDraft could not send it to the chosen app.` };
        }
        return { kind: "confirmed", message: `${built}.` };
      }
      case "declined": return { kind: "cancelled", message: "Companion build cancelled." };
      case "failed": {
        const attempt = result.data.attempts && result.data.attempts > 1 ? ` on attempt ${result.data.attempts}` : "";
        return problem(`Companion build failed${attempt}: ${boundedHandoffText(result.data.message)}`);
      }
    }
  }
  if (method === "chooseApp") {
    const result = PluginHandoffChooseAppResultSchema.safeParse(reply);
    if (!result.success) return invalid();
    // The picker does not spend the submission, so a later successful pick can clear this.
    if (result.data.status === "cancelled") return problem("App selection cancelled.");
    return { kind: "success" };
  }
  if (method === "openCompanionOutput") {
    const result = PluginHandoffOpenCompanionOutputResultSchema.safeParse(reply);
    if (!result.success) return invalid();
    return result.data.status === "opened"
      ? { kind: "confirmed", message: "Sent the companion output to the chosen app." }
      : problem(boundedHandoffText(result.data.message));
  }
  // An unavailable app from a status probe can be replaced by the picker.
  const result = PluginHandoffStatusResultSchema.safeParse(reply);
  if (!result.success) return invalid();
  if (result.data.available) return { kind: "success" };
}

export function appHandoffRefusal(error: unknown): AppHandoffTransportStatus {
  return { kind: "refused", message: (error instanceof Error && boundedHandoffText(error.message)) || endpointUnavailable };
}

export function attributedHandoffText(value: unknown, pluginName: string): string | undefined {
  if (typeof value !== "string") return;
  const line = boundedHandoffText(value);
  if (!line) return;
  const name = boundedHandoffText(pluginName, 80, false);
  return `Plugin (${name || "Unknown"}): ${line}`;
}

export function appHandoffCommandStatus(result: unknown, pluginName: string): string | undefined {
  if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true ||
      !("data" in result) || !result.data || typeof result.data !== "object" || !("status" in result.data)) return;
  return attributedHandoffText(result.data.status, pluginName);
}
