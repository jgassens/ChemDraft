import { z } from "zod";
import { boundedRequestJson, type PluginRequestJson } from "./requestPayload";

/**
 * Web access (API 0.1.34): the manifest's `webAccess` and the `context.web` calls. Limits are per plugin unless
 * noted; the host that serves the calls enforces the running and waiting counts (`busy`).
 */
export const PluginWebLimits = Object.freeze({
  services: { min: 1, max: 4 },
  pages: 8,
  labelChars: 60,
  hostChars: 253,
  pathChars: 1_024,
  bodyBytes: 8 * 1024 * 1024,
  timeoutMs: { min: 1_000, max: 1_800_000, default: 30_000 },
  replyBytes: { min: 1, max: 8_388_608, default: 65_536 },
  /** The reply of a request with `saveSignIn` is held back whole, so it is capped lower. */
  signInReplyBytes: 65_536,
  maxPollWaitMs: 1_000,
  runningRequests: 4,
  waitingRequests: 2,
  /** `openPage` takes a whole address; the host decides which ones it opens. */
  pageUrlChars: 2_048
});

const hostLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const refusedHostSuffixes = [".localhost", ".local", ".internal", ".home.arpa"];

/**
 * A lowercase ASCII host name of at least two labels whose last label begins with a letter: no IP address (in any of
 * its forms), port, trailing dot or local-only zone.
 */
export function isPluginWebHostName(host: string): boolean {
  if (host.length === 0 || host.length > PluginWebLimits.hostChars) return false;
  const labels = host.split(".");
  if (labels.length < 2 || !labels.every(label => hostLabel.test(label))) return false;
  // A last label that begins with a digit can be a number: an IPv4 address in one of its forms (127.1, 0x7f.0x1).
  if (!/^[a-z]/.test(labels[labels.length - 1]!)) return false;
  return host !== "home.arpa" && !refusedHostSuffixes.some(suffix => host.endsWith(suffix));
}

/** `https://` and a host name that passes {@link isPluginWebHostName}, nothing after it: 253 characters in all. */
export function isPluginWebOrigin(origin: string): boolean {
  return origin.length <= PluginWebLimits.hostChars && origin.startsWith("https://") &&
    isPluginWebHostName(origin.slice("https://".length));
}

/** The part of a request path before its query, where a dot segment would climb out of the service's folders. */
function hasDotSegment(path: string): boolean {
  const end = path.indexOf("?");
  return (end < 0 ? path : path.slice(0, end)).split("/").some(segment => {
    const plain = segment.replace(/%2e/gi, ".");
    return plain === "." || plain === "..";
  });
}

/** `/v1/things?x=1`: one leading slash, printable ASCII without spaces, no `#` or `\`, no dot segment. */
export function isPluginWebPath(path: string): boolean {
  return path.length <= PluginWebLimits.pathChars && /^\/[\x21-\x7e]*$/.test(path) && !path.startsWith("//") &&
    !/[#\\]/.test(path) && !hasDotSegment(path);
}

export const PluginWebServiceIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
export const PluginWebHostNameSchema = z.string().refine(isPluginWebHostName, "Expected a lowercase host name such as pay.example.org.");
export const PluginWebOriginSchema = z.string().refine(isPluginWebOrigin,
  "Expected https:// and a lowercase host name only, such as https://api.example.org.");
const webLabelSchema = z.string().min(1).max(240).refine(
  label => [...label].length <= PluginWebLimits.labelChars && !/\p{Cc}/u.test(label),
  `Labels are plain text of 1 to ${PluginWebLimits.labelChars} characters.`);

export const PluginWebServiceSchema = z.object({
  id: PluginWebServiceIdSchema,
  label: webLabelSchema,
  origin: PluginWebOriginSchema
}).strict();
export type PluginWebService = z.infer<typeof PluginWebServiceSchema>;

/** The manifest's `webAccess`: the services a plugin may call and the hosts it may open pages on. */
export const PluginWebAccessSchema = z.object({
  services: z.array(PluginWebServiceSchema).min(PluginWebLimits.services.min).max(PluginWebLimits.services.max),
  pages: z.array(PluginWebHostNameSchema).max(PluginWebLimits.pages).default([])
}).strict().superRefine((access, ctx) => {
  const seen = { id: new Set<string>(), origin: new Set<string>() };
  access.services.forEach((service, index) => {
    for (const key of ["id", "origin"] as const) {
      if (seen[key].has(service[key])) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["services", index, key], message: `Duplicate service ${key} "${service[key]}".` });
      }
      seen[key].add(service[key]);
    }
  });
});
export type PluginWebAccess = z.infer<typeof PluginWebAccessSchema>;
export type PluginWebAccessInput = z.input<typeof PluginWebAccessSchema>;

const webMessage = z.string().min(1).max(1_000);
const webCursor = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/** Chosen by the host; the plugin hands it back unchanged. */
export const PluginWebRequestIdSchema = z.string().regex(/^[\x21-\x7e]{1,128}$/);
export const PluginWebMethodSchema = z.enum(["GET", "POST", "PUT", "DELETE"]);
export const PluginWebPathSchema = z.string().refine(isPluginWebPath,
  "Expected a path such as /v1/things?x=1: one leading slash, printable ASCII, no #, \\ or dot segment.");
export const PluginWebSignInFieldSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);

export const PluginWebStatusRequestSchema = z.object({ serviceId: PluginWebServiceIdSchema }).strict();
export const PluginWebStatusResultSchema = z.object({ allowed: z.boolean(), signedIn: z.boolean() }).strict();

export const PluginWebRequestSchema = z.object({
  serviceId: PluginWebServiceIdSchema,
  method: PluginWebMethodSchema,
  path: PluginWebPathSchema,
  /** Sent as application/json. Not with GET. */
  body: boundedRequestJson(z.custom<PluginRequestJson>(), PluginWebLimits.bodyBytes).optional(),
  /** Send the service's saved sign-in as `Authorization: Bearer`; refused with `signedOut` when there is none. */
  useSignIn: z.boolean().optional(),
  /** Save the `field` of a JSON object reply as the service's sign-in. Not together with `useSignIn`. */
  saveSignIn: z.object({ field: PluginWebSignInFieldSchema }).strict().optional(),
  timeoutMs: z.number().int().min(PluginWebLimits.timeoutMs.min).max(PluginWebLimits.timeoutMs.max).optional(),
  maxReplyBytes: z.number().int().min(PluginWebLimits.replyBytes.min).max(PluginWebLimits.replyBytes.max).optional()
}).strict().superRefine((request, ctx) => {
  if (request.body !== undefined && request.method === "GET") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["body"], message: "A GET request has no body." });
  }
  if (request.useSignIn && request.saveSignIn) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["saveSignIn"], message: "useSignIn and saveSignIn cannot be used together." });
  }
  if (request.saveSignIn && (request.maxReplyBytes ?? PluginWebLimits.replyBytes.default) > PluginWebLimits.signInReplyBytes) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["maxReplyBytes"],
      message: `A reply that saves a sign-in is at most ${PluginWebLimits.signInReplyBytes} bytes.` });
  }
});
export const PluginWebRequestHandleSchema = z.object({ requestId: PluginWebRequestIdSchema }).strict();

export const PluginWebPollRequestSchema = z.object({
  requestId: PluginWebRequestIdSchema,
  /** The `nextCursor` of the last poll, or 0. A byte offset at a character boundary. */
  cursor: webCursor,
  waitMs: z.number().int().nonnegative().max(PluginWebLimits.maxPollWaitMs).optional()
}).strict();
export const PluginWebCancelRequestSchema = z.object({ requestId: PluginWebRequestIdSchema }).strict();
export const PluginWebSignOutRequestSchema = z.object({
  serviceId: PluginWebServiceIdSchema,
  /** Delete the sign-in only if it is still the one this request sent. */
  usedBy: PluginWebRequestIdSchema.optional()
}).strict();
export const PluginWebSignOutResultSchema = z.object({ deleted: z.boolean() }).strict();
export const PluginWebOpenPageRequestSchema = z.object({
  url: z.string().min(1).max(PluginWebLimits.pageUrlChars).regex(/^[\x21-\x7e]+$/)
}).strict();

/** How a request failed. `unreachable`: no connection; `timedOut`: over `timeoutMs`; `insecure`: the connection was
 * not secure; `replyTooLarge`: over `maxReplyBytes`; `badReply`: not usable text, or the reply did not hold the
 * sign-in asked for. */
export const PluginWebFailureCodeSchema = z.enum(["unreachable", "timedOut", "insecure", "replyTooLarge", "badReply"]);
export const PluginWebStopReasonSchema = z.enum(["cancelled", "timeout", "appExit", "pluginUnregistered", "notAllowed"]);
const httpStatus = z.number().int().min(100).max(599);
export const PluginWebStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("running"), httpStatus: httpStatus.optional() }).strict(),
  z.object({ state: z.literal("finished"), httpStatus, signInSaved: z.enum(["stored", "untilQuit"]).optional() }).strict(),
  z.object({ state: z.literal("stopped"), reason: PluginWebStopReasonSchema }).strict(),
  z.object({ state: z.literal("failed"), code: PluginWebFailureCodeSchema, message: webMessage }).strict()
]);
export const PluginWebPollSchema = z.object({
  /** New reply text since `cursor`, "" when none. */
  text: z.string().max(PluginWebLimits.replyBytes.max),
  nextCursor: webCursor,
  status: PluginWebStatusSchema
}).strict();

/** The `code` of the Error a refused `context.web` call carries: the only codes a plugin gets. */
export const PluginWebErrorCodeSchema = z.enum([
  "notAllowed", "signedOut", "busy", "invalidArgs", "unknownRequest", "cancelled", "notReady", "passwordStore"
]);

export type PluginWebServiceId = z.infer<typeof PluginWebServiceIdSchema>;
export type PluginWebMethod = z.infer<typeof PluginWebMethodSchema>;
export type PluginWebStatusRequest = z.input<typeof PluginWebStatusRequestSchema>;
export type PluginWebStatusResult = z.infer<typeof PluginWebStatusResultSchema>;
export type PluginWebRequest = z.input<typeof PluginWebRequestSchema>;
export type PluginWebRequestHandle = z.infer<typeof PluginWebRequestHandleSchema>;
export type PluginWebPollRequest = z.input<typeof PluginWebPollRequestSchema>;
export type PluginWebCancelRequest = z.input<typeof PluginWebCancelRequestSchema>;
export type PluginWebSignOutRequest = z.input<typeof PluginWebSignOutRequestSchema>;
export type PluginWebSignOutResult = z.infer<typeof PluginWebSignOutResultSchema>;
export type PluginWebOpenPageRequest = z.input<typeof PluginWebOpenPageRequestSchema>;
export type PluginWebFailureCode = z.infer<typeof PluginWebFailureCodeSchema>;
export type PluginWebStopReason = z.infer<typeof PluginWebStopReasonSchema>;
export type PluginWebRequestStatus = z.infer<typeof PluginWebStatusSchema>;
export type PluginWebPoll = z.infer<typeof PluginWebPollSchema>;
export type PluginWebErrorCode = z.infer<typeof PluginWebErrorCodeSchema>;

/**
 * Web access (API 0.1.34): requests to the services the manifest's `webAccess` names, after the user allowed them.
 * A plugin names a service by id; it never sees an address, a saved sign-in or a header. Present only with
 * `network.fetch`, for a plugin declaring 0.1.34 or later, on a host that offers it. Every method checks the
 * permission again.
 */
export interface PluginWebAPI {
  /** Whether the user allowed the service and whether a sign-in is saved. Never asks and never uses the network. */
  status(request: PluginWebStatusRequest): Promise<PluginWebStatusResult>;
  /**
   * Starts a request and answers with its id. The first request or `openPage` for a service asks the user.
   * Await the id before returning: Stop or command end during the start rejects with `cancelled`.
   * Nothing is retried. A request goes on after the command that started it returns, until it ends, is cancelled,
   * or the plugin is unregistered; a later command of the same plugin may poll or cancel it.
   */
  request(request: PluginWebRequest): Promise<PluginWebRequestHandle>;
  /** The reply text from `cursor` on. A request that has ended and been read to its end is unknown afterwards. */
  poll(request: PluginWebPollRequest): Promise<PluginWebPoll>;
  cancel(request: PluginWebCancelRequest): Promise<void>;
  /** Deletes the service's saved sign-in; with `usedBy`, only if that request sent it. */
  signOut(request: PluginWebSignOutRequest): Promise<PluginWebSignOutResult>;
  /**
   * Opens the page in the user's browser, only on a host the manifest's `pages` lists. A service's own host is not
   * opened unless `pages` lists it too.
   */
  openPage(request: PluginWebOpenPageRequest): Promise<void>;
}
