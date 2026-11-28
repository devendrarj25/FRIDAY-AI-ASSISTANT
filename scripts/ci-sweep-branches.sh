#!/usr/bin/env bash
# FRIDAY - delete every branch whose work is already entirely in main, and say which.
#
# Used by Branch Cleanup (after an owner merge) and by Safe Merge (after a merge made by the workflow token, which does
# not start Branch Cleanup). The facts come from scripts/ci-branch-state.sh, the decision from
# `scripts/merge-engine.cjs cleanup`, the delete from scripts/ci-delete-branch.sh. Branches only: no release and no
# workflow run is ever planned here. A branch with an open pull request, with a commit main does not have, a protected
# name and recovery/* are never touched. Best effort: the merge already succeeded, so a sweep that cannot read GitHub
# or delete a branch ends with a warning and exit 0 (Maintenance Cleanup is the weekly net).
#
# Two lists are only REPORTED in the job summary and never deleted: stale branches (live work with no commit for 30
# days) and branches whose pull request was closed without a merge. The protected names below are the list in
# scripts/merge-engine.cjs (PROTECTED_CASE_PATTERN); core/__tests__/merge-engine.test.ts fails when they drift.
#
# Needs a full clone (fetch-depth 0), node, jq, GH_TOKEN and GITHUB_REPOSITORY.
set -uo pipefail

if ! bash scripts/ci-branch-state.sh; then
  echo "::warning::could not read the branches and pull requests; the sweep was skipped (Maintenance Cleanup does it weekly)."
  exit 0
fi

echo "[]" > releases.json
# Pull requests closed without a merge (the list also holds merged ones; the engine keeps state CLOSED with no mergedAt): their head branch stays and the summary names it. Unreadable means none known.
gh pr list --state closed --limit 200 --json headRefName,number,isCrossRepository,state,mergedAt > closed-prs.json 2>/dev/null \
  || echo "[]" > closed-prs.json
echo "[]" > runs.json
if ! node scripts/merge-engine.cjs cleanup \
  --branches branches.json --releases releases.json --runs runs.json \
  --open-prs open-prs.json --merged-prs merged-prs.json --closed-prs closed-prs.json > plan.json; then
  echo "::warning::the cleanup plan could not be made; the sweep was skipped."
  exit 0
fi
cat plan.json

deleted=""
for branch in $(jq -r '.branches[]' plan.json); do
  case "$branch" in
    main|master|develop|development|release|recovery/*) continue ;;
  esac
  if bash scripts/ci-delete-branch.sh "$branch"; then
    deleted="$deleted $branch"
  else
    echo "::warning::$branch is fully in main but could not be deleted; Maintenance Cleanup will retry."
  fi
done

summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
{
  echo "### Branches removed because their work is already in main"
  echo ""
  echo "${deleted:-none}"
  echo ""
  echo "### Stale branches kept (no commit for 30 days, commits main lacks, no open pull request)"
  echo ""
  jq -r '.stale[] | "- `\(.branch)` last commit \(.lastCommit)"' plan.json | grep . || echo "none"
  echo ""
  echo "### Branches kept because their pull request was closed without a merge"
  echo ""
  jq -r '.closedUnmerged[] | "- `\(.branch)` (pull request #\(.pullRequest))"' plan.json | grep . || echo "none"
} >> "$summary"
exit 0
