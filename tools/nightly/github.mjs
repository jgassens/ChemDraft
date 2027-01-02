// The one way the nightly tools reach GitHub: a REST request function over an injected `fetch`, so the
// tests run with no network. Node builtins only.

export const API = "https://api.github.com";
export const UPLOADS = "https://uploads.github.com";
/** The GitHub Actions app, which reports the CI jobs as check runs. */
export const ACTIONS_APP_ID = 15368;

export class GitHubError extends Error {
  constructor(method, url, status, text) {
    super(`GitHub ${method} ${url} answered ${status}: ${text.slice(0, 300)}`);
    this.status = status;
  }
}

/**
 * request({ method, url, body, accept, contentType }) -> { status, json, bytes }
 * `body` is sent as JSON unless it is a Buffer. Any status outside 2xx throws a GitHubError, except
 * 404 when `allow404` is set, which returns { status: 404 }.
 */
export function createRequest({ token, fetch = globalThis.fetch }) {
  return async function request({ method = "GET", url, body, accept = "application/vnd.github+json", contentType, allow404 = false }) {
    const headers = { accept, "x-github-api-version": "2022-11-28", "user-agent": "chemdraft-nightly" };
    if (token) headers.authorization = `Bearer ${token}`;
    let payload;
    if (Buffer.isBuffer(body)) {
      payload = body;
      headers["content-type"] = contentType ?? "application/octet-stream";
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      headers["content-type"] = "application/json";
    }
    const response = await fetch(url, { method, headers, body: payload, redirect: "follow" });
    const bytes = Buffer.from(await response.arrayBuffer());
    if (response.status === 404 && allow404) return { status: 404 };
    if (response.status < 200 || response.status > 299) throw new GitHubError(method, url, response.status, bytes.toString("utf8"));
    let json;
    if ((response.headers.get("content-type") ?? "").includes("json") && bytes.length) json = JSON.parse(bytes.toString("utf8"));
    return { status: response.status, json, bytes };
  };
}

export function repoPath(repo) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? "")) throw new Error(`"${repo}" is not an owner/name repository.`);
  return `${API}/repos/${repo}`;
}

/** The GitHub Actions check runs of a commit: the latest of each name per suite, or "all" of them. */
export async function listCheckRuns(request, base, sha, filter = "latest") {
  const runs = [];
  for (let page = 1; page <= 10; page += 1) {
    const { json } = await request({ url: `${base}/commits/${sha}/check-runs?app_id=${ACTIONS_APP_ID}&filter=${filter}&per_page=100&page=${page}` });
    runs.push(...json.check_runs);
    if (runs.length >= json.total_count || json.check_runs.length === 0) break;
  }
  return runs;
}
