// FRIDAY · tools/developer/github · lib/parse
//
// Pure readers of GitHub REST answers (the same JSON whether it came through FRIDAY's GitHub connector or through
// `gh api`): each keeps the fields a person needs and drops the rest. Long bodies are cut.

const MAX_BODY = 4000;
const cut = (text, max = MAX_BODY) => {
  const value = String(text ?? "");
  return value.length > max ? `${value.slice(0, max)}…` : value;
};
const login = (user) => (user && user.login) || null;

/** "owner/name", a github.com URL or a git remote → "owner/name"; "" when it is none of those. */
function repoName(value) {
  const raw = String(value ?? "").trim();
  const match =
    /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?].*)?$/i.exec(raw) ||
    /^([\w.-]+)\/([\w.-]+)$/.exec(raw);
  if (!match) return "";
  if ([match[1], match[2]].some((part) => part === "." || part === "..")) return "";
  return `${match[1]}/${match[2].replace(/\.git$/i, "")}`;
}

const repo = (r) => ({
  name: r.full_name,
  description: r.description || "",
  private: Boolean(r.private),
  defaultBranch: r.default_branch || null,
  stars: r.stargazers_count ?? 0,
  forks: r.forks_count ?? 0,
  openIssues: r.open_issues_count ?? 0,
  language: r.language || null,
  updated: r.pushed_at || r.updated_at || null,
  url: r.html_url,
});

const issue = (i) => ({
  number: i.number,
  title: i.title,
  state: i.state,
  author: login(i.user),
  labels: (i.labels || []).map((l) => (typeof l === "string" ? l : l.name)),
  assignees: (i.assignees || []).map(login),
  comments: i.comments ?? 0,
  created: i.created_at,
  updated: i.updated_at,
  url: i.html_url,
});

const pull = (p) => ({
  number: p.number,
  title: p.title,
  state: p.merged_at ? "merged" : p.state,
  draft: Boolean(p.draft),
  author: login(p.user),
  head: p.head && p.head.ref,
  base: p.base && p.base.ref,
  created: p.created_at,
  updated: p.updated_at,
  url: p.html_url,
});

const pullDetail = (p) => ({
  ...pull(p),
  body: cut(p.body),
  mergeable: p.mergeable ?? null,
  mergeableState: p.mergeable_state || null,
  commits: p.commits ?? null,
  additions: p.additions ?? null,
  deletions: p.deletions ?? null,
  changedFiles: p.changed_files ?? null,
  headSha: p.head && p.head.sha,
});

const comment = (c) => ({ author: login(c.user), created: c.created_at, body: cut(c.body, 1500) });

const run = (r) => ({
  id: r.id,
  workflow: r.name,
  title: r.display_title || r.head_commit?.message?.split("\n")[0] || "",
  event: r.event,
  branch: r.head_branch,
  status: r.status,
  conclusion: r.conclusion,
  created: r.created_at,
  url: r.html_url,
});

const release = (r) => ({
  tag: r.tag_name,
  name: r.name || r.tag_name,
  draft: Boolean(r.draft),
  prerelease: Boolean(r.prerelease),
  published: r.published_at,
  assets: (r.assets || []).map((a) => ({
    name: a.name,
    size: a.size,
    downloads: a.download_count,
  })),
  url: r.html_url,
});

function checks(checkRuns, status) {
  const runs = ((checkRuns && checkRuns.check_runs) || []).map((c) => ({
    name: c.name,
    status: c.status,
    conclusion: c.conclusion,
    url: c.html_url || c.details_url || null,
  }));
  const statuses = ((status && status.statuses) || []).map((s) => ({
    name: s.context,
    status: "completed",
    conclusion: s.state === "pending" ? null : s.state,
    url: s.target_url || null,
  }));
  const all = [...runs, ...statuses];
  const failed = all.filter((c) =>
    ["failure", "error", "timed_out", "cancelled", "action_required"].includes(c.conclusion),
  );
  const pending = all.filter((c) => c.status !== "completed" || c.conclusion === null);
  const summary = !all.length
    ? "no checks"
    : failed.length
      ? "failing"
      : pending.length
        ? "pending"
        : "passing";
  return {
    summary,
    total: all.length,
    failed: failed.length,
    pending: pending.length,
    checks: all,
  };
}

module.exports = { repoName, repo, issue, pull, pullDetail, comment, run, release, checks, cut };
