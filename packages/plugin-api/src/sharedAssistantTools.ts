import { z } from "zod";
import { snapshotPanelReport } from "./reportLimits";

export const SharedAssistantToolPermission = "assistant.tools.share";

const inputSchema = z.unknown().transform((value, ctx): Record<string, unknown> => {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    // The payload path in the JSON snapshot applies the generic JSON rules instead of
    // interpreting schema keywords (or a property named "kind") as report fields.
    const snapshot = snapshotPanelReport({ payload: value }, {
      serializedBytes: 16 * 1024 + 12, stringLength: 16 * 1024, nodes: 16 * 1024,
      objectFields: 16 * 1024
    });
    if (snapshot.ok) return (snapshot.data as { payload: Record<string, unknown> }).payload;
  }
  ctx.addIssue({ code: "custom", message: "inputSchema must be a JSON Schema object of at most 16 KiB." });
  return z.NEVER;
});

export const SharedAssistantToolContributionSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/),
  description: z.string().max(1_000),
  inputSchema,
  timeoutSeconds: z.number().int().min(1).max(600).optional()
}).strict();

export type SharedAssistantToolContribution = z.infer<typeof SharedAssistantToolContributionSchema>;

const sharedAssistantTools = z.array(SharedAssistantToolContributionSchema).max(8).optional();

/** Snapshot the catalog declarations only for plugins that declare the share permission. */
export function readSharedAssistantTools(manifest: {
  permissions: readonly string[];
  contributes?: unknown;
}): SharedAssistantToolContribution[] {
  if (!manifest.permissions.includes(SharedAssistantToolPermission)) return [];
  const contributes = manifest.contributes;
  if (!contributes || typeof contributes !== "object") return [];
  const raw = Object.getOwnPropertyDescriptor(contributes, "assistantTools")?.value;
  const parsed = sharedAssistantTools.safeParse(raw);
  return parsed.success ? parsed.data ?? [] : [];
}
