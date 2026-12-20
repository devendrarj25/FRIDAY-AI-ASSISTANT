// FRIDAY · tools/developer/github · GitHub
//
// Repositories, issues, pull requests, checks, Actions runs, releases and repository search (safe reads); create
// an issue, comment, or open a pull request (each asks, a new pull request is a draft by default); start a
// workflow or merge a pull request (sensitive: off, owner-only). One GitHub surface: FRIDAY's GitHub connector
// for what it offers (the sign-in check and your repositories) when it is connected, otherwise and for everything
// else the GitHub CLI (`gh api`, with gh's own sign-in). The toolkit never reads a token; both paths answer with
// the same REST JSON, read by lib/parse.cjs.

const { createEnv, guarded, Refusal } = require("../../data/database/lib/toolkit-env.cjs");
const parse = require("./lib/parse.cjs");

const TITLE = "GitHub";
const API_VERSION = "2022-11-28";
const GH_TIMEOUT_MS = 30000;

function needRepo(value) {
  const name = parse.repoName(value);
  if (!name) throw new Refusal('Give the repository as "owner/name" or its github.com URL.');
  return name;
}
function needNumber(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Refusal("Give the issue or pull request number.");
  return n;
}
const clampLimit = (value, fallback, max = 100) =>
  Math.max(1, Math.min(max, Number(value) || fallback));
const query = (params) =>
  Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");

/**
 * One call through FRIDAY's GitHub connector (`repos` lists your repositories). Answers { ok, data, via } when
 * the connector is connected and answered, or null when it is not there, so the caller uses the GitHub CLI.
 * A real answer from GitHub (an error included) is returned as is.
 */
async function viaConnector(env, action, params = {}) {
  const connectors = env.services && env.services.connectors;
  if (!connectors || typeof connectors.call !== "function") return null;
  const answer = (await connectors.call("github", action, params)) || {};
  if (answer.ok) return { ok: true, data: answer.data, via: "connector" };
  // Not connected, not offered to toolkits, or no such action: the CLI takes over.
  if (
    /not connected|not open to toolkits|not available|has no "|Unknown connector/i.test(
      String(answer.error || ""),
    )
  )
    return null;
  return { ok: false, via: "connector", error: String(answer.error || "GitHub refused the call.") };
}

/**
 * One REST call with the GitHub CLI (`gh api`, gh's own sign-in). Answers { ok, data, via } or a refusal.
 * In probe mode it returns the plan without sending.
 */
async function api(env, method, path, body) {
  if (env.probe) return { ok: true, probe: true, would: method, path, body: body ?? null };
  const missing = await env.missing("gh", "GitHub CLI");
  if (missing)
    return {
      ...missing,
      error:
        "Install GitHub CLI from the Install Manager and sign in with gh auth login (or connect GitHub in Connectors for your repositories), then try again.",
    };
  const args = [
    "api",
    path,
    "--method",
    method,
    "-H",
    "Accept: application/vnd.github+json",
    "-H",
    `X-GitHub-Api-Version: ${API_VERSION}`,
  ];
  if (body !== undefined) args.push("--input", "-");
  const done = await env.runBin("gh", args, {
    timeoutMs: GH_TIMEOUT_MS,
    input: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = done.stdout.trim() ? JSON.parse(done.stdout) : null;
  } catch {
    data = null;
  }
  if (!done.ok) {
    const message = (data && data.message) || done.stderr.trim().split("\n").slice(-2).join(" ");
    if (/auth login|not logged|authentication/i.test(message))
      return {
        ok: false,
        needsSignIn: true,
        error:
          "GitHub CLI is not signed in. Run gh auth login once, or connect GitHub in Connectors.",
      };
    return {
      ok: false,
      via: "gh",
      error: `GitHub answered: ${String(message || "an error").slice(0, 300)}`,
    };
  }
  return { ok: true, data, via: "gh" };
}

/** Run one call and shape its data; a probe or a failure passes through unchanged. */
const read = async (env, path, shape) => {
  const answer = await api(env, "GET", path);
  if (!answer.ok || answer.probe) return answer;
  return { ok: true, via: answer.via, ...shape(answer.data) };
};

const ACTIONS = {
  auth_status: (_input, env) =>
    guarded(async () => {
      if (env.probe) return { ok: true, probe: true, would: "GET", path: "user" };
      const connector = await viaConnector(env, "repos", { limit: 1 });
      const cli = await api(env, "GET", "user");
      const login = cli.ok && cli.data ? cli.data.login : null;
      const signedIn = Boolean((connector && connector.ok) || cli.ok);
      return {
        ok: true,
        signedIn,
        connector: connector ? (connector.ok ? "connected" : "error") : "not connected",
        cli: cli.ok
          ? "signed in"
          : cli.needsInstall
            ? "not installed"
            : cli.needsSignIn
              ? "not signed in"
              : "error",
        login,
        name: (cli.ok && cli.data && cli.data.name) || null,
        ...(cli.needsInstall && !signedIn ? { needsInstall: cli.needsInstall } : {}),
        answer: signedIn
          ? `GitHub is ready${login ? ` as ${login}` : ""} (${connector && connector.ok ? "connector" : "GitHub CLI"}).`
          : "GitHub is not set up: connect GitHub in Connectors, or install GitHub CLI and run gh auth login.",
      };
    }),
  repo: (input, env) =>
    guarded(async () => {
      const owner = String(input.owner || "").trim();
      const name = String(input.name || "").trim();
      if (owner && name)
        return read(env, `repos/${needRepo(`${owner}/${name}`)}`, (d) => ({ repo: parse.repo(d) }));
      if (owner) {
        if (!/^[\w-]{1,39}$/.test(owner))
          throw new Refusal("owner must be a GitHub user or organisation name.");
        return read(
          env,
          `users/${owner}/repos?${query({ sort: "updated", per_page: 30 })}`,
          (d) => ({ repos: (d || []).map(parse.repo) }),
        );
      }
      // Your own repositories: the GitHub connector when it is connected, else the CLI.
      if (!env.probe) {
        const connector = await viaConnector(env, "repos", { limit: 30 });
        if (connector) {
          if (!connector.ok) return connector;
          return {
            ok: true,
            via: "connector",
            repos: (Array.isArray(connector.data) ? connector.data : []).map(parse.repo),
          };
        }
      }
      return read(env, `user/repos?${query({ sort: "updated", per_page: 30 })}`, (d) => ({
        repos: (d || []).map(parse.repo),
      }));
    }),
  issues: (input, env) =>
    guarded(async () =>
      read(
        env,
        `repos/${needRepo(input.repo)}/issues?${query({ state: input.state || "open", per_page: clampLimit(input.limit, 30) })}`,
        (d) => {
          const list = (d || []).filter((i) => !i.pull_request).map(parse.issue);
          return { count: list.length, issues: list };
        },
      ),
    ),
  issue: (input, env) =>
    guarded(async () => {
      const repo = needRepo(input.repo);
      const number = needNumber(input.number);
      const answer = await api(env, "GET", `repos/${repo}/issues/${number}`);
      if (!answer.ok || answer.probe) return answer;
      const comments =
        answer.data && answer.data.comments
          ? await api(env, "GET", `repos/${repo}/issues/${number}/comments?per_page=20`)
          : null;
      return {
        ok: true,
        via: answer.via,
        issue: { ...parse.issue(answer.data), body: parse.cut(answer.data.body) },
        comments: comments && comments.ok ? (comments.data || []).map(parse.comment) : [],
      };
    }),
  prs: (input, env) =>
    guarded(async () =>
      read(
        env,
        `repos/${needRepo(input.repo)}/pulls?${query({ state: input.state || "open", per_page: 30 })}`,
        (d) => {
          const list = (d || []).map(parse.pull);
          return { count: list.length, pulls: list };
        },
      ),
    ),
  pr: (input, env) =>
    guarded(async () =>
      read(env, `repos/${needRepo(input.repo)}/pulls/${needNumber(input.number)}`, (d) => ({
        pull: parse.pullDetail(d),
      })),
    ),
  pr_checks: (input, env) =>
    guarded(async () => {
      const repo = needRepo(input.repo);
      const pr = await api(env, "GET", `repos/${repo}/pulls/${needNumber(input.number)}`);
      if (!pr.ok || pr.probe) return pr;
      const sha = pr.data && pr.data.head && pr.data.head.sha;
      if (!sha) throw new Refusal("The pull request has no head commit.");
      const [runs, status] = await Promise.all([
        api(env, "GET", `repos/${repo}/commits/${sha}/check-runs?per_page=100`),
        api(env, "GET", `repos/${repo}/commits/${sha}/status`),
      ]);
      if (!runs.ok) return runs;
      return {
        ok: true,
        via: pr.via,
        sha,
        ...parse.checks(runs.data, status.ok ? status.data : null),
      };
    }),
  runs: (input, env) =>
    guarded(async () =>
      read(
        env,
        `repos/${needRepo(input.repo)}/actions/runs?${query({ per_page: clampLimit(input.limit, 10, 50) })}`,
        (d) => {
          const list = ((d && d.workflow_runs) || []).map(parse.run);
          return { count: list.length, runs: list };
        },
      ),
    ),
  releases: (input, env) =>
    guarded(async () =>
      read(env, `repos/${needRepo(input.repo)}/releases?per_page=10`, (d) => ({
        releases: (d || []).map(parse.release),
      })),
    ),
  search_repos: (input, env) =>
    guarded(async () => {
      const q = String(input.query || "").trim();
      if (!q) throw new Refusal("Give something to search for.");
      return read(env, `search/repositories?${query({ q, per_page: 10 })}`, (d) => ({
        total: (d && d.total_count) || 0,
        repos: ((d && d.items) || []).map(parse.repo),
      }));
    }),
  issue_create: (input, env) =>
    guarded(async () => {
      const title = String(input.title || "").trim();
      if (!title) throw new Refusal("The issue needs a title.");
      const answer = await api(env, "POST", `repos/${needRepo(input.repo)}/issues`, {
        title,
        body: String(input.body ?? ""),
      });
      if (!answer.ok || answer.probe) return answer;
      return { ok: true, via: answer.via, created: parse.issue(answer.data) };
    }),
  issue_comment: (input, env) =>
    guarded(async () => {
      const body = String(input.body ?? "").trim();
      if (!body) throw new Refusal("The comment is empty.");
      const answer = await api(
        env,
        "POST",
        `repos/${needRepo(input.repo)}/issues/${needNumber(input.number)}/comments`,
        { body },
      );
      if (!answer.ok || answer.probe) return answer;
      return { ok: true, via: answer.via, url: answer.data && answer.data.html_url };
    }),
  pr_create: (input, env) =>
    guarded(async () => {
      for (const key of ["head", "base"])
        if (
          !/^[\w./-]{1,250}$/.test(String(input[key] || "")) ||
          String(input[key]).startsWith("-")
        )
          throw new Refusal(`${key} must be a branch name.`);
      const title = String(input.title || "").trim();
      if (!title) throw new Refusal("The pull request needs a title.");
      const answer = await api(env, "POST", `repos/${needRepo(input.repo)}/pulls`, {
        head: input.head,
        base: input.base,
        title,
        body: String(input.body ?? ""),
        draft: input.draft !== false,
      });
      if (!answer.ok || answer.probe) return answer;
      return { ok: true, via: answer.via, created: parse.pull(answer.data) };
    }),
  run_workflow: (input, env) =>
    guarded(async () => {
      const workflow = String(input.workflow || "").trim();
      if (!/^[\w.-]{1,120}$/.test(workflow))
        throw new Refusal("workflow must be a workflow file name (e.g. ci.yml) or id.");
      const ref = String(input.ref || "").trim();
      if (!/^[\w./-]{1,250}$/.test(ref) || ref.startsWith("-"))
        throw new Refusal("ref must be a branch or tag.");
      const answer = await api(
        env,
        "POST",
        `repos/${needRepo(input.repo)}/actions/workflows/${workflow}/dispatches`,
        { ref },
      );
      if (!answer.ok || answer.probe) return answer;
      return { ok: true, via: answer.via, started: true, workflow, ref };
    }),
  pr_merge: (input, env) =>
    guarded(async () => {
      const answer = await api(
        env,
        "PUT",
        `repos/${needRepo(input.repo)}/pulls/${needNumber(input.number)}/merge`,
        {},
      );
      if (!answer.ok || answer.probe) return answer;
      return {
        ok: true,
        via: answer.via,
        merged: Boolean(answer.data && answer.data.merged),
        sha: answer.data && answer.data.sha,
      };
    }),
};

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  try {
    return await ACTIONS[name](params, createEnv(params, ctx || {}));
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS), api, viaConnector };
