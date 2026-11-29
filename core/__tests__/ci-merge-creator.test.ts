/**
 * "PR Validation passed" is only believed when GitHub Actions says so. A status with the same name posted by any
 * other account (a personal token, an app, a collaborator) must never satisfy the merge gate. PR Validation posts
 * its status with the workflow token, so its creator is github-actions[bot]; its check runs belong to the
 * github-actions app.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const require = createRequire(import.meta.url);
const contract = require("../../scripts/check-contract.cjs");
const merge = require("../../scripts/merge-engine.cjs");

const ROOT = path.resolve(__dirname, "../..");
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
const HEAD = "a".repeat(40);

const status = (creator: unknown, over: Record<string, unknown> = {}) => ({
  name: "PR Validation",
  status: "completed",
  conclusion: "success",
  head_sha: HEAD,
  ...(creator === undefined ? {} : { creator }),
  ...over,
});

describe("the required check must come from GitHub Actions", () => {
  it("accepts the workflow token's status and the github-actions app's check run", () => {
    for (const creator of ["github-actions[bot]", "github-actions", "GitHub-Actions[bot]"]) {
      const verdict = contract.evaluateRequiredCheck({
        headSha: HEAD,
        checks: [status(creator)],
        requireCreator: true,
      });
      expect(verdict.ready, creator).toBe(true);
    }
  });

  it("refuses a same-name status from another creator, in strict and in lenient mode", () => {
    for (const requireCreator of [true, false]) {
      const verdict = contract.evaluateRequiredCheck({
        headSha: HEAD,
        checks: [status("someone-else")],
        requireCreator,
      });
      expect(verdict.ready, String(requireCreator)).toBe(false);
      expect(verdict.reason).toContain("someone-else");
      expect(verdict.reason).toContain("not GitHub Actions");
    }
  });

  it("a forged success beside a real failure never hides the failure", () => {
    const verdict = contract.evaluateRequiredCheck({
      headSha: HEAD,
      checks: [status("github-actions[bot]", { conclusion: "failure" }), status("mallory")],
      requireCreator: true,
    });
    expect(verdict.ready).toBe(false);
    expect(verdict.failed).toBe(true);
  });

  it("the real status wins over a forged one: only the trusted result counts", () => {
    const verdict = contract.evaluateRequiredCheck({
      headSha: HEAD,
      checks: [status("mallory", { conclusion: "failure" }), status("github-actions[bot]")],
      requireCreator: true,
    });
    expect(verdict.ready).toBe(true);
    expect(verdict.matched).toHaveLength(1);
  });

  it("strict mode refuses a check that names no creator; lenient mode keeps the old callers working", () => {
    const strict = contract.evaluateRequiredCheck({
      headSha: HEAD,
      checks: [status(undefined)],
      requireCreator: true,
    });
    expect(strict.ready).toBe(false);
    expect(strict.reason).toContain("reported no creator");
    const lenient = contract.evaluateRequiredCheck({ headSha: HEAD, checks: [status(undefined)] });
    expect(lenient.ready).toBe(true);
  });

  it("reads the creator from every shape GitHub uses", () => {
    const seen = contract
      .normaliseChecks([
        { name: "a", creator: { login: "github-actions[bot]" } },
        { name: "b", app: { slug: "github-actions" } },
        { name: "c", app_slug: "github-actions" },
        { name: "d", creator: "x" },
        { name: "e" },
      ])
      .map((c: { creator: string }) => c.creator);
    expect(seen).toEqual(["github-actions[bot]", "github-actions", "github-actions", "x", ""]);
  });

  it("Safe Merge's engine refuses a pull request whose only PR Validation is from another account", () => {
    const pr = {
      number: 5,
      headRefName: "fix/x",
      baseRefName: "main",
      state: "OPEN",
      isDraft: false,
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
      headRefOid: HEAD,
      statusCheckRollup: [{ name: "PR Validation", status: "COMPLETED", conclusion: "SUCCESS" }],
    };
    const options = (creator: string) => ({
      requiredChecks: ["PR Validation"],
      checkRuns: [status(creator)],
      requireCreator: true,
    });
    expect(merge.evaluatePullRequest(pr, options("github-actions[bot]")).eligible).toBe(true);
    const forged = merge.evaluatePullRequest(pr, options("mallory"));
    expect(forged.eligible).toBe(false);
    expect(forged.reasons.join(" ")).toContain("mallory");
  });

  it("both command lines take --require-creator", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-creator-"));
    try {
      const checks = path.join(dir, "checks.json");
      fs.writeFileSync(checks, JSON.stringify([status("mallory")]));
      const lenient = spawnSync(
        process.execPath,
        [path.join(ROOT, "scripts/check-contract.cjs"), "--head", HEAD, "--checks", checks],
        { encoding: "utf8" },
      );
      expect(lenient.status).toBe(1);
      fs.writeFileSync(checks, JSON.stringify([status(undefined)]));
      const open = spawnSync(
        process.execPath,
        [path.join(ROOT, "scripts/check-contract.cjs"), "--head", HEAD, "--checks", checks],
        { encoding: "utf8" },
      );
      expect(open.status).toBe(0);
      const strict = spawnSync(
        process.execPath,
        [
          path.join(ROOT, "scripts/check-contract.cjs"),
          "--head",
          HEAD,
          "--checks",
          checks,
          "--require-creator",
        ],
        { encoding: "utf8" },
      );
      expect(strict.status).toBe(1);
      expect(strict.stdout).toContain("reported no creator");

      const prs = path.join(dir, "prs.json");
      const runs = path.join(dir, "runs.json");
      fs.writeFileSync(
        prs,
        JSON.stringify([
          {
            number: 5,
            headRefName: "fix/x",
            baseRefName: "main",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            mergeStateStatus: "CLEAN",
            headRefOid: HEAD,
            statusCheckRollup: [
              { name: "PR Validation", status: "COMPLETED", conclusion: "SUCCESS" },
            ],
          },
        ]),
      );
      const decide = (creator: string) => {
        fs.writeFileSync(runs, JSON.stringify({ [HEAD]: [status(creator)] }));
        const out = spawnSync(
          process.execPath,
          [
            path.join(ROOT, "scripts/merge-engine.cjs"),
            "evaluate",
            "--prs",
            prs,
            "--check-runs",
            runs,
            "--required",
            "PR Validation",
            "--require-creator",
          ],
          { encoding: "utf8" },
        );
        return JSON.parse(out.stdout).decisions[0].eligible as boolean;
      };
      expect(decide("github-actions[bot]")).toBe(true);
      expect(decide("mallory")).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the merge workflows hand the creator to the contract", () => {
  it("every per-commit read carries the check run's app and the status's creator", () => {
    for (const file of [
      ".github/workflows/safe-merge.yml",
      ".github/workflows/repository-control.yml",
    ]) {
      const src = read(file);
      const runReads = src.match(/check_runs\[\] \| \{[^}]*\}/g) ?? [];
      const statusReads = src.match(/--jq '\.\[\] \| \{id, name: \.context[^']*'/g) ?? [];
      expect(runReads.length, file).toBeGreaterThanOrEqual(1);
      expect(statusReads.length, file).toBeGreaterThanOrEqual(1);
      for (const one of runReads) expect(one, file).toContain('creator: (.app.slug // "")');
      for (const one of statusReads) expect(one, file).toContain('creator: (.creator.login // "")');
    }
  });

  it("every merge decision asks for a trusted creator", () => {
    const safe = read(".github/workflows/safe-merge.yml");
    expect(safe.match(/merge-engine\.cjs evaluate[\s\S]*?--require-creator/g)?.length).toBe(2);
    expect(read(".github/workflows/repository-control.yml")).toMatch(
      /check-contract\.cjs"? --head "\$head_sha" --checks rollup\.json --required "PR Validation" --require-creator/,
    );
  });
});

/**
 * GitHub's combined-status reply (`/commits/{ref}/status`) lists simple statuses WITHOUT a `creator`; only the
 * list reply (`/commits/{ref}/statuses`) carries `creator.login`. Reading the combined one gives creator "" and a
 * gate that asks for a creator then refuses the real PR Validation status, so no merge or release could ever pass.
 */
const WORKFLOWS = [
  ".github/workflows/safe-merge.yml",
  ".github/workflows/repository-control.yml",
  ".github/workflows/release.yml",
];
const user = (login: string) => ({
  login,
  id: 41898282,
  type: login.endsWith("[bot]") ? "Bot" : "User",
});
// Shaped like the list endpoint: newest first, every entry has a creator.
const listPage1 = [
  {
    id: 904,
    state: "success",
    context: "PR Validation",
    target_url: "https://example.test/runs/2",
    created_at: "2026-11-28T10:05:00Z",
    creator: user("github-actions[bot]"),
  },
  {
    id: 903,
    state: "success",
    context: "Lint (external)",
    target_url: "https://example.test/lint",
    created_at: "2026-11-28T10:04:00Z",
    creator: user("mallory"),
  },
];
const listPage2 = [
  {
    id: 901,
    state: "pending",
    context: "PR Validation",
    target_url: "https://example.test/runs/1",
    created_at: "2026-11-28T10:00:00Z",
    creator: user("github-actions[bot]"),
  },
];
// Shaped like the combined endpoint: no creator on a status.
const combinedReply = {
  state: "success",
  sha: HEAD,
  statuses: [
    {
      id: 904,
      state: "success",
      context: "PR Validation",
      target_url: "https://example.test/runs/2",
    },
  ],
};

describe("the merge and release workflows read the status LIST, which names the creator", () => {
  it("no workflow reads the combined status endpoint", () => {
    const dir = path.join(ROOT, ".github/workflows");
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".yml"))) {
      const src = fs.readFileSync(path.join(dir, file), "utf8");
      expect(src, file).not.toMatch(/commits\/\$[^\s"]*\/status"/);
    }
  });

  it("every evidence reader asks for the paginated list and keeps only the newest entry per context", () => {
    let readers = 0;
    for (const file of WORKFLOWS) {
      const src = read(file);
      const calls = src.match(/commits\/\$[^\s"]*\/statuses\?per_page=100" --paginate/g) ?? [];
      const picks =
        src.match(
          /\| jq -s 'sort_by\(\.id\) \| reverse \| unique_by\(\.name\) \| map\(del\(\.id\)\)'/g,
        ) ?? [];
      expect(calls.length, file).toBe(picks.length);
      readers += calls.length;
    }
    expect(readers).toBe(5);
  });

  const filtersOf = (file: string) => ({
    each: [...read(file).matchAll(/--jq '(\.\[\] \| \{id, name: \.context[^']*)'/g)].map(
      (m) => m[1] as string,
    ),
    pick: [...read(file).matchAll(/\| jq -s '(sort_by\(\.id\)[^']*)'/g)].map((m) => m[1] as string),
  });
  const jq = (args: string[], input: string) => {
    const res = spawnSync("jq", args, { input, encoding: "utf8" });
    expect(res.status, res.stderr).toBe(0);
    return res.stdout;
  };

  it.runIf(hasCommand("jq"))(
    "the jq of every reader turns a real-shaped list reply into the newest PR Validation, created by github-actions[bot]",
    () => {
      for (const file of WORKFLOWS) {
        const { each, pick } = filtersOf(file);
        expect(each.length, file).toBeGreaterThanOrEqual(1);
        expect(pick.length, file).toBe(each.length);
        // gh runs --jq once per page, then the pipe joins the pages.
        const lines = [listPage1, listPage2]
          .map((page) => jq(["-c", each[0] as string], JSON.stringify(page)))
          .join("");
        const entries = JSON.parse(jq(["-s", pick[0] as string], lines)) as Array<
          Record<string, string>
        >;
        const validation = entries.filter((e) => e["name"] === "PR Validation");
        expect(validation, file).toEqual([
          {
            name: "PR Validation",
            status: "completed",
            conclusion: "success",
            detailsUrl: "https://example.test/runs/2",
            creator: "github-actions[bot]",
          },
        ]);
        expect(entries.find((e) => e["name"] === "Lint (external)")?.["creator"], file).toBe(
          "mallory",
        );
        for (const e of entries) expect(e, file).not.toHaveProperty("id");

        // The contract accepts it, and still refuses a same-name status from another account.
        const checks: Array<Record<string, unknown>> = entries.map((e) => ({
          ...e,
          head_sha: HEAD,
        }));
        expect(
          contract.evaluateRequiredCheck({ headSha: HEAD, checks, requireCreator: true }).ready,
          file,
        ).toBe(true);
        const forged = checks.map((e) =>
          e["name"] === "PR Validation" ? { ...e, creator: "mallory" } : e,
        );
        expect(
          contract.evaluateRequiredCheck({ headSha: HEAD, checks: forged, requireCreator: true })
            .ready,
          file,
        ).toBe(false);
      }
    },
  );

  it.runIf(hasCommand("jq"))(
    "a newer pending status hides an older success (the newest per context wins)",
    () => {
      const { each, pick } = filtersOf(WORKFLOWS[0] as string);
      const page = [
        {
          id: 12,
          state: "pending",
          context: "PR Validation",
          target_url: "u2",
          creator: user("github-actions[bot]"),
        },
        {
          id: 11,
          state: "success",
          context: "PR Validation",
          target_url: "u1",
          creator: user("github-actions[bot]"),
        },
      ];
      const lines = jq(["-c", each[0] as string], JSON.stringify(page));
      const entries = JSON.parse(jq(["-s", pick[0] as string], lines)) as Array<
        Record<string, string>
      >;
      expect(entries).toHaveLength(1);
      expect(entries[0]?.["conclusion"]).toBe("pending");
      const verdict = contract.evaluateRequiredCheck({
        headSha: HEAD,
        checks: entries.map((e) => ({ ...e, head_sha: HEAD })),
        requireCreator: true,
      });
      expect(verdict.ready).toBe(false);
    },
  );

  it.runIf(hasCommand("jq"))(
    "the combined reply has no creator, so it could never pass a creator gate",
    () => {
      const asRead = JSON.parse(
        jq(
          [
            "-c",
            '[.statuses[] | {name: .context, status: "completed", conclusion: .state, creator: (.creator.login // "")}]',
          ],
          JSON.stringify(combinedReply),
        ),
      ) as Array<Record<string, string>>;
      expect(asRead[0]?.["creator"]).toBe("");
      const verdict = contract.evaluateRequiredCheck({
        headSha: HEAD,
        checks: asRead.map((e) => ({ ...e, head_sha: HEAD })),
        requireCreator: true,
      });
      expect(verdict.ready).toBe(false);
    },
  );

  it("PR Validation posts its status with the workflow token, so the list names github-actions[bot]", () => {
    const src = read(".github/workflows/pr-validation.yml");
    const posts =
      src.match(
        /gh api "repos\/\$\{\{ github\.repository \}\}\/statuses\/[^"]*" \\\n\s*-f state=[^\n]*context='PR Validation'/g,
      ) ?? [];
    expect(posts.length).toBeGreaterThanOrEqual(4);
    // No personal token anywhere: every GH_TOKEN in the file is the workflow's own.
    const tokens = src.match(/GH_TOKEN: .*/g) ?? [];
    expect(tokens.length).toBeGreaterThanOrEqual(4);
    for (const t of tokens) expect(t).toBe("GH_TOKEN: ${{ github.token }}");
  });
});
