// Proof that the vendored Interactive 3D engine module of a commit equals a rebuild from its sources.
// Node builtins only.
//
// wasm-pin (.github/workflows/engine3d-module.yml) is also green when no engine input changed and nothing
// was compared, and it runs on pull requests, not on main. So the proof is a commit with exactly the same
// engine inputs on which wasm-build and wasm-pin both succeeded in one workflow run: the chosen commit
// itself, or a pull request head merged into its history.
import { ACTIONS_APP_ID, listCheckRuns } from "./github.mjs";

export const ENGINE_WORKFLOW = ".github/workflows/engine3d-module.yml";
const MERGE_LIMIT = 200;

/** The engine input paths: the on.push.paths list of engine3d-module.yml, read strictly. */
export function engineInputPaths(workflowText) {
  const push = workflowText.split(/^  push:\n/m)[1] ?? "";
  const list = push.split(/^    paths:\n/m)[1] ?? "";
  const paths = [];
  for (const line of list.split("\n")) {
    if (!/^ {6}/.test(line)) break;
    const match = /^ {6}- ([A-Za-z0-9._][A-Za-z0-9._/-]*?)(?:\/\*\*)?$/.exec(line);
    if (!match) throw new Error(`${ENGINE_WORKFLOW}: "${line.trim()}" is not a plain path in the on.push.paths list.`);
    paths.push(match[1]);
  }
  if (!paths.length) throw new Error(`${ENGINE_WORKFLOW} has no on.push.paths list, so the engine inputs are unknown.`);
  return paths;
}

/** Whether wasm-build and wasm-pin both succeeded in one workflow run (one check suite). */
export function provesEngine(runs) {
  const latest = new Map();
  for (const run of runs) {
    if (run.app?.id !== ACTIONS_APP_ID || (run.name !== "wasm-build" && run.name !== "wasm-pin")) continue;
    const key = `${run.check_suite.id} ${run.name}`;
    if (!latest.has(key) || latest.get(key).id < run.id) latest.set(key, run);
  }
  const succeeded = (suite, name) => {
    const run = latest.get(`${suite} ${name}`);
    return run?.status === "completed" && run.conclusion === "success";
  };
  return [...latest.values()].some((run) => succeeded(run.check_suite.id, "wasm-build") && succeeded(run.check_suite.id, "wasm-pin"));
}

/**
 * Finds the proof for `commit` and returns the commit that carries it; throws when there is none.
 * `git(...args)` returns the command's output in a checkout that holds the commit's history.
 */
export async function findEngineProof({ request, base, git, commit, workflowText, log = console.log }) {
  const paths = engineInputPaths(workflowText);
  const fingerprint = (sha) => git("ls-tree", sha, "--", ...paths);
  const wanted = fingerprint(commit);
  if (!wanted) throw new Error(`The commit ${commit} has none of the engine inputs listed in ${ENGINE_WORKFLOW}.`);

  const own = await listCheckRuns(request, base, commit, "all");
  const pin = own.filter((run) => run.name === "wasm-pin" && run.app?.id === ACTIONS_APP_ID).sort((a, b) => b.id - a.id)[0];
  if (pin && pin.status !== "completed") {
    throw new Error(`wasm-pin on ${commit} is ${pin.status}: run the nightly again when it has finished.`);
  }
  if (pin && pin.conclusion !== "success") {
    throw new Error(`The newest wasm-pin on ${commit} concluded ${pin.conclusion}: its Interactive 3D engine module is not proven to match its sources.`);
  }
  const heads = git("rev-list", "--first-parent", "--merges", "--parents", `--max-count=${MERGE_LIMIT}`, commit)
    .split("\n").filter(Boolean).map((line) => line.split(" ")[2]);
  for (const sha of new Set([commit, ...heads])) {
    if (sha !== commit && fingerprint(sha) !== wanted) continue;
    if (provesEngine(sha === commit ? own : await listCheckRuns(request, base, sha, "all"))) {
      log(`Interactive 3D engine module: proven by the rebuild on ${sha}, which has the same inputs.`);
      return sha;
    }
  }
  throw new Error(`The Interactive 3D engine module of ${commit} is not proven: neither it nor any of the newest ${heads.length} pull request heads merged ` +
    "into its history has the same engine inputs and a workflow run in which both wasm-build and wasm-pin succeeded. " +
    "Run the Interactive 3D engine module workflow on a pull request with these inputs.");
}
