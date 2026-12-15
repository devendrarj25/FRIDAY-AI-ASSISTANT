#!/usr/bin/env bash
# FRIDAY - delete one merged work branch and prove it is gone.
#
# A plain `git push --delete` has failed with a transient "Internal Server
# Error" from GitHub and the caller then printed "already removed" while the
# branch was still there. This script deletes through the REST API, retries
# with a growing pause, and only reports success after a read shows the branch
# is really gone (HTTP 404). It never deletes a protected name.
#
#   ci-delete-branch <branch> [merged-sha]    needs GH_TOKEN and GITHUB_REPOSITORY (the lease push authenticates with
#                                             GH_TOKEN through scripts/ci-git.sh)
#
# What a merged-branch delete must never lose:
#   - A commit pushed AFTER the merge. With the optional merged-sha the tip must still be that commit; when it moved
#     the branch is kept and a warning says so. The delete itself is then ONE atomic compare-and-delete:
#     `git push --force-with-lease=refs/heads/<branch>:<sha> origin :refs/heads/<branch>`. That is a branch-delete
#     lease: it deletes the ref only if it still points at <sha>. It is not a force-push of history and rewrites
#     nothing. With a merged-sha there is NO fallback to the unconditional REST delete (it cannot compare the tip): a
#     delete that the lease push could not do is refused and the branch is kept for the next run. Without a merged-sha
#     (the weekly sweep, the owner's manual delete) the delete is the plain REST call.
#   - A stacked pull request. A branch that an open pull request uses as its head or as its BASE is kept: deleting
#     a base closes the pull request built on it. The open pull requests are read here, at the moment of the delete,
#     so a pull request opened after a plan was made is still honoured; when they cannot be read the delete is
#     refused rather than guessed.
#
# Exit 0: the branch is gone, or was kept on purpose (protected, tip moved, still used by an open pull request).
# Exit 1: the branch is still on the remote after every attempt, or the guard could not be evaluated.
# FRIDAY_DELETE_READ_PAUSE (seconds, default 3) is the pause between two reads that failed.
# FRIDAY_DELETE_RETRY_PAUSE (seconds, default 2) is the first pause between two delete attempts; it doubles each time.
set -uo pipefail

branch="${1:?branch name required}"
expected="${2:-}"
repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY required}"
read_pause="${FRIDAY_DELETE_READ_PAUSE:-3}"
retry_pause="${FRIDAY_DELETE_RETRY_PAUSE:-2}"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

case "$branch" in
  main|master|develop|development|release|recovery/*)
    echo "protected branch '$branch' - not deleted"
    exit 0 ;;
esac

if [ -n "$expected" ]; then
  if ! printf '%s' "$expected" | grep -Eq '^[0-9a-fA-F]{40}$'; then
    echo "::error::the merged commit '$expected' is not a full 40-character SHA; branch $branch was not deleted."
    exit 1
  fi
  expected=$(printf '%s' "$expected" | tr 'A-F' 'a-f')
fi

# Branch names may hold "/" and other characters: encode each one for the URL.
encoded=$(printf '%s' "$branch" | jq -sRr '@uri' | sed 's/%2F/\//g')
ref="repos/$repo/git/refs/heads/$encoded"

err=$(mktemp)
trap 'rm -f "$err"' EXIT

# Sets TIP to the commit refs/heads/<branch> points at. Exactly that ref: GitHub answers a prefix with a list, and a
# longer branch name (fix/topic-longer for fix/topic) must never be taken for the branch.
# Returns 0 when it exists, 1 when GitHub says it is gone, 2 when the read itself failed (not proof of anything).
TIP=""
read_tip() {
  local body
  TIP=""
  if body=$(gh api "$ref" 2>"$err"); then
    TIP=$(printf '%s' "$body" | jq -r --arg ref "refs/heads/$branch" \
      'if type == "array" then ([.[] | select(.ref == $ref)][0].object.sha // "") elif .ref == $ref then .object.sha else "" end' 2>/dev/null) || TIP=""
    [ -n "$TIP" ] && return 0
    return 1
  fi
  if grep -Eq '404|Not Found' "$err"; then
    return 1
  fi
  return 2
}

# A branch counts as still there unless a read proves it gone; an unreadable answer is never "gone".
exists() {
  read_tip
  [ "$?" -ne 1 ]
}

rc=2
for try in 1 2 3; do
  read_tip
  rc=$?
  [ "$rc" -ne 2 ] && break
  sleep "$read_pause"
done
if [ "$rc" -eq 2 ]; then
  echo "::error::could not read branch $branch from GitHub ($(tr '\n' ' ' < "$err" | cut -c1-200)); it was not deleted."
  exit 1
fi
if [ "$rc" -eq 1 ]; then
  echo "branch $branch is already gone"
  exit 0
fi

moved() {
  echo "::warning::branch $branch was not deleted: its tip is $TIP, not the merged commit $expected, so a commit was pushed after the merge. Merge or delete it by hand when it is no longer needed."
}

if [ -n "$expected" ] && [ "$TIP" != "$expected" ]; then
  moved
  exit 0
fi

open_prs=""
for try in 1 2 3; do
  if open_prs=$(gh pr list --repo "$repo" --state open --limit 200 --json number,headRefName,baseRefName 2>"$err"); then
    break
  fi
  open_prs=""
  sleep "$read_pause"
done
if [ -z "$open_prs" ]; then
  echo "::error::could not read the open pull requests ($(tr '\n' ' ' < "$err" | cut -c1-200)); branch $branch was not deleted because a pull request may still use it."
  exit 1
fi
if ! users=$(printf '%s' "$open_prs" | jq -r --arg b "$branch" \
  '[.[] | select(.headRefName == $b or .baseRefName == $b) | "#\(.number // "?")"] | join(", ")' 2>/dev/null); then
  echo "::error::the open pull request list was not valid JSON; branch $branch was not deleted."
  exit 1
fi
if [ -n "$users" ]; then
  echo "branch $branch kept: open pull request $users still uses it as its head or its base"
  exit 0
fi

# One compare-and-delete when the merged commit is known. Without a git remote to push to it cannot be done, and the
# unconditional REST delete is never a substitute for it: a commit pushed between the read and the delete would be lost.
use_lease=false
if [ -n "$expected" ]; then
  if ! git remote get-url origin >/dev/null 2>&1; then
    echo "::error::branch $branch was not deleted: the merged commit is known but this job has no git remote for a compare-and-delete, and the unconditional API delete could lose a late commit."
    exit 1
  fi
  use_lease=true
fi

lease_delete() {
  # Safe Merge checks out with persist-credentials false, so its repository config holds no token; Branch Cleanup keeps
  # the checkout credential. The push therefore goes through scripts/ci-git.sh, which authenticates this one command
  # from GH_TOKEN on its command line (nothing written to disk), unless the config already carries that header: two
  # copies of it make GitHub answer 400 Duplicate header. Without either, the push fails and the branch is kept (never
  # the API delete). The lease is the same in both: the ref goes only while it still points at the merged commit.
  local server runner
  server="${GITHUB_SERVER_URL:-https://github.com}"
  runner=(bash "$script_dir/ci-git.sh")
  if git config --get-all "http.${server}/.extraheader" >/dev/null 2>&1; then
    runner=(git)
  fi
  GIT_TERMINAL_PROMPT=0 "${runner[@]}" push --force-with-lease="refs/heads/$branch:$expected" origin ":refs/heads/$branch" \
    >/dev/null 2>"$err"
}

pause=$retry_pause
for attempt in 1 2 3 4 5; do
  if [ "$use_lease" = true ]; then
    if ! lease_delete; then
      # A refused lease means the tip moved after the read above: keep the branch. A push that failed for another
      # reason (credential, network) leaves the verified tip unchanged, and the next attempt tries the same lease
      # again: the API delete cannot compare the tip, so it is never used with a merged commit.
      lease_msg=$(tr '\n' ' ' < "$err" 2>/dev/null | cut -c1-200)
      read_tip
      if [ "$?" -eq 0 ] && [ "$TIP" != "$expected" ]; then
        moved
        exit 0
      fi
      echo "the compare-and-delete push failed (${lease_msg:-no message}); the branch is kept, not deleted through the API"
    fi
  else
    if gh api -X DELETE "$ref" >/dev/null 2>"$err"; then :; fi
  fi
  if ! exists; then
    echo "branch $branch deleted (attempt $attempt)"
    exit 0
  fi
  echo "attempt $attempt did not remove $branch: $(tr '\n' ' ' < "$err" 2>/dev/null | cut -c1-200)"
  sleep "$pause"
  pause=$((pause * 2))
done
echo "::error::branch $branch is still on the remote after 5 attempts. Delete it by hand (Branches page) or let Maintenance Cleanup remove it."
exit 1
