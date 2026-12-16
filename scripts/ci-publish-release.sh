#!/usr/bin/env bash
# FRIDAY - publish a GitHub release only after its assets are proven, draft first.
#
# The release is created as an empty DRAFT (a draft is not public and creates no
# tag), each asset is uploaded on its own, to that draft's release id (never by
# tag, so a second draft that shares the tag cannot receive it), with up to 3
# tries (a wait of 5 and then 15 seconds between them,
# FRIDAY_UPLOAD_BACKOFF="5 15"), every uploaded asset's
# SHA-256 is compared with the file that was built, and only then is the draft
# published, which creates the tag at the exact built commit. Any failure deletes
# the draft, so a half release is never public and never left behind; only a
# release that is still a draft is ever deleted. Because the assets are checked
# before publishing, this keeps working when GitHub's immutable releases are
# switched on (assets are frozen at publish). FRIDAY Release and FRIDAY Test Build
# both publish here.
#
#   ci-publish-release.sh --tag v1.2.3.4 --target <sha> --title <text> \
#     --notes-file <file> [--prerelease] [--keep-draft] <asset>...
#   ci-publish-release.sh --verify --tag v1.2.3.4 <asset>...
#
# --keep-draft does everything up to and including the digest check and then
# stops: the draft stays a draft (only the owner sees it, no tag exists), its page
# address is printed and written to $GITHUB_OUTPUT as draft_url. A failed check
# still deletes the draft. It never publishes.
#
# --verify checks a release that is already published (the rebuild, after its
# assets were uploaded over the old ones) the same way: every asset must carry
# the SHA-256 of the built file. It changes and deletes nothing; it lists every
# asset that disagrees.
#
# The draft's release id is the answer of the REST create call, never a lookup in the release list: GitHub's lists can
# lag a write by seconds. The two reads that still list (a draft a failed create left behind, the assets of the draft)
# look again a bounded number of times (FRIDAY_LIST_BACKOFF, FRIDAY_VERIFY_BACKOFF).
#
# Needs GH_TOKEN and GITHUB_REPOSITORY. Exit 0: published and verified.
# Exit 1: nothing was published (the draft, if any, is deleted), or with
# --verify: the assets that do not match the built files are listed.
set -euo pipefail

repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY required}"
tag="" target="" title="" notes="" prerelease=false verify=false keep_draft=false
while [ $# -gt 0 ]; do
  case "$1" in
    --tag) tag="$2"; shift 2 ;;
    --target) target="$2"; shift 2 ;;
    --title) title="$2"; shift 2 ;;
    --notes-file) notes="$2"; shift 2 ;;
    --prerelease) prerelease=true; shift ;;
    --verify) verify=true; shift ;;
    --keep-draft) keep_draft=true; shift ;;
    --) shift; break ;;
    -*) echo "::error::unknown option $1"; exit 1 ;;
    *) break ;;
  esac
done
if [ "$verify" = true ]; then
  [ -n "$tag" ] || { echo "::error::--tag is required"; exit 1; }
else
  [ -n "$tag" ] && [ -n "$target" ] && [ -n "$title" ] && [ -f "$notes" ] \
    || { echo "::error::--tag, --target, --title and an existing --notes-file are required"; exit 1; }
fi
[ $# -gt 0 ] || { echo "::error::no assets to publish"; exit 1; }
for asset in "$@"; do
  [ -f "$asset" ] || { echo "::error::asset $asset does not exist"; exit 1; }
done

# Optional assets: the build record travels with the release when the build wrote one beside the update manifest,
# so a workflow that lists only the installer files still publishes it. Listed by hand already: not added twice.
for asset in "$@"; do
  [ "$(basename "$asset")" = "friday-update.json" ] || continue
  for optional in friday-bundle.json; do
    candidate="$(dirname "$asset")/$optional"
    [ -f "$candidate" ] || continue
    listed=false
    for have in "$@"; do
      [ "$(basename "$have")" = "$optional" ] && listed=true
    done
    [ "$listed" = true ] || set -- "$@" "$candidate"
  done
  break
done

# GitHub refuses a release asset above 2 GiB: stop before anything is uploaded or a draft is created.
max_bytes=2147483648
for asset in "$@"; do
  size=$(wc -c < "$asset" | tr -d '[:space:]')
  [ "$size" -lt "$max_bytes" ] \
    || { echo "::error::$(basename "$asset") is $size bytes, at or over the $max_bytes bytes GitHub accepts for one release asset - nothing was published."; exit 1; }
done

drafts() {
  gh api "repos/$repo/releases?per_page=100" \
    --jq ".[] | select(.draft and .tag_name == \"$tag\") | .id"
}

# Every asset must be on release $id with the SHA-256 of the file that was built. Prints one line per problem; the
# caller decides what a problem means (a draft is deleted, a replaced release is reported).
problems() {
  local listing asset name want row digest asset_id
  listing=$(gh api "repos/$repo/releases/$id/assets?per_page=100" \
    --jq '.[] | [.name, (.digest // ""), (.id | tostring)] | @tsv') \
    || { echo "the assets of release $id could not be listed"; return 0; }
  for asset in "$@"; do
    name=$(basename "$asset")
    # Read through stdin: for a file name that holds a backslash (a Windows path
    # in Git Bash) GNU sha256sum puts a backslash before the hash it prints.
    want="sha256:$(sha256sum < "$asset" | cut -d' ' -f1)"
    row=$(printf '%s\n' "$listing" | awk -F'\t' -v n="$name" '$1 == n { print; exit }')
    if [ -z "$row" ]; then
      echo "$name was not uploaded"
      continue
    fi
    digest=$(printf '%s' "$row" | cut -f2)
    if [ -z "$digest" ]; then
      # Older API answers carry no digest: read the uploaded bytes back instead.
      asset_id=$(printf '%s' "$row" | cut -f3)
      digest="sha256:$(gh api -H 'Accept: application/octet-stream' "repos/$repo/releases/assets/$asset_id" | sha256sum | cut -d' ' -f1)"
    fi
    if [ "$digest" != "$want" ]; then
      echo "$name on the release ($digest) is not the built file ($want)"
      continue
    fi
    echo "verified $name ${want#sha256:}" >&2
  done
}

# GitHub's REST lists can lag a write by a few seconds (FRIDAY Test Build run 49680417755: the release list did not
# show a draft that had just been created, yet showed it 1.5 s later). Nothing here finds a release or an asset it
# has just written by listing without waiting: the id comes from the create answer, and the two reads that still
# list (a draft left behind by a failed create, the assets of a release) look again a bounded number of times. The
# waits are seconds, one per gap, from FRIDAY_LIST_BACKOFF and FRIDAY_VERIFY_BACKOFF (tests set them to zeros).
pause_for() {
  [ "$1" = 0 ] || sleep "$1"
}

# The ids of the drafts of this tag; when none shows yet, looks again after each wait.
drafts_settled() {
  local -a waits
  local n=0 found
  read -r -a waits <<< "${FRIDAY_LIST_BACKOFF:-2 4 8}"
  while :; do
    found=$(drafts 2>/dev/null || true)
    if [ -n "$found" ] || [ "$n" -ge "${#waits[@]}" ]; then
      printf '%s' "$found"
      return 0
    fi
    pause_for "${waits[$n]}"
    n=$((n + 1))
  done
}

# problems(), run again while the only complaint is that an asset is missing from the list (it may not show yet).
# A digest that differs is a wrong file, never lag: it is reported at once.
problems_settled() {
  local -a waits
  local n=0 out
  read -r -a waits <<< "${FRIDAY_VERIFY_BACKOFF:-3 6 12}"
  while :; do
    out=$(problems "$@")
    case "$out" in
      *"was not uploaded"* | *"could not be listed"*) ;;
      *) break ;;
    esac
    [ "$n" -lt "${#waits[@]}" ] || break
    pause_for "${waits[$n]}"
    n=$((n + 1))
  done
  printf '%s' "$out"
}

if [ "$verify" = true ]; then
  id=$(gh api "repos/$repo/releases/tags/$tag" --jq 'select(.draft | not) | .id' 2>/dev/null) || id=""
  [ -n "$id" ] || { echo "::error::there is no published release $tag to check."; exit 1; }
  bad=$(problems_settled "$@")
  if [ -n "$bad" ]; then
    printf '%s\n' "$bad" | sed 's/^/::error::/'
    echo "::error::the published $tag does not carry the rebuilt files listed above - fix it before anyone updates (rebuild again or publish the next version)."
    exit 1
  fi
  echo "verified the published $tag ($# assets are the built files)"
  exit 0
fi

# A draft that a cancelled run left for this tag is removed first, so the new
# draft is the only one and nothing stale is ever published.
for stale in $(drafts); do
  echo "removing a draft left by an earlier run ($stale)"
  gh api -X DELETE "repos/$repo/releases/$stale" >/dev/null
done

# From here on any failure (an upload that stops part way under set -e included) ends in cleanup: every release of
# this tag that is STILL A DRAFT is deleted. A release that is already public (a publish whose answer was lost) is
# left exactly as it is, with a warning.
id="" published=false
cleanup() {
  local status=$? ids candidate is_draft
  [ "$published" = true ] && return 0
  [ "$status" -ne 0 ] || return 0
  ids="$id"
  [ -n "$ids" ] || ids=$(drafts_settled)
  for candidate in $ids; do
    is_draft=$(gh api "repos/$repo/releases/$candidate" --jq '.draft' 2>/dev/null || echo unknown)
    if [ "$is_draft" = true ]; then
      gh api -X DELETE "repos/$repo/releases/$candidate" >/dev/null 2>&1 || true
      echo "deleted the draft $candidate - nothing was published."
    else
      echo "::warning::release $candidate of $tag is not a draft (or could not be read): it is left exactly as it is - check it by hand."
    fi
  done
  return 0
}
trap cleanup EXIT

drop() {
  echo "::error::$1 - the draft is deleted and nothing was published."
  exit 1
}

# Up to 3 tries per asset, to the draft's release id. A stopped try can leave a half-uploaded asset of the same name,
# which GitHub then refuses to overwrite, so any asset of that name is deleted before each try. The waits come from
# FRIDAY_UPLOAD_BACKOFF (seconds, one per gap), 5 and then 15 by default.
upload_asset() {
  local asset=$1 attempt=1 pause name leftover
  local -a waits
  name=$(basename "$asset")
  read -r -a waits <<< "${FRIDAY_UPLOAD_BACKOFF:-5 15}"
  while :; do
    for leftover in $(gh api "repos/$repo/releases/$id/assets?per_page=100" \
        --jq ".[] | select(.name == \"$name\") | .id" 2>/dev/null || true); do
      gh api -X DELETE "repos/$repo/releases/assets/$leftover" >/dev/null 2>&1 || true
    done
    if gh api --method POST -H "Content-Type: application/octet-stream" --input "$asset" \
        "https://uploads.github.com/repos/$repo/releases/$id/assets?name=$(jq -rn --arg n "$name" '$n | @uri')" >/dev/null; then
      return 0
    fi
    [ "$attempt" -lt 3 ] || return 1
    pause="${waits[$((attempt - 1))]:-0}"
    echo "::warning::uploading $(basename "$asset") failed (try $attempt of 3); trying again in ${pause}s"
    [ "$pause" = 0 ] || sleep "$pause"
    attempt=$((attempt + 1))
  done
}

# The release id is the answer of the create call itself: the REST list of releases is never used to find it.
create=(gh api -X POST "repos/$repo/releases" --jq .id
  -f "tag_name=$tag" -f "target_commitish=$target" -f "name=$title" -F "body=@$notes"
  -F draft=true -F "prerelease=$prerelease")
id=$("${create[@]}") || id=""
id=$(printf '%s' "$id" | tr -d '[:space:]')
case "$id" in
  '' | *[!0-9]*)
    id=""
    drop "the draft release for $tag could not be created or an asset upload failed" ;;
esac

for asset in "$@"; do
  upload_asset "$asset" || drop "$(basename "$asset") could not be uploaded after 3 tries"
done

bad=$(problems_settled "$@")
if [ -n "$bad" ]; then
  printf '%s\n' "$bad" | sed 's/^/::error::/'
  drop "$(printf '%s' "$bad" | head -n 1)"
fi

if [ "$keep_draft" = true ]; then
  # Nothing of an unpublished build may be public: read the state by id, never by the lagging list.
  [ "$(gh api "repos/$repo/releases/$id" --jq '.draft' 2>/dev/null || echo unknown)" != false ] \
    || drop "release $id of $tag is not a draft after the upload"
  url=$(gh api "repos/$repo/releases/$id" --jq '.html_url' 2>/dev/null || true)
  [ -z "${GITHUB_OUTPUT:-}" ] || echo "draft_url=$url" >> "$GITHUB_OUTPUT"
  published=true
  echo "kept as a draft: $tag ($# assets verified, nothing published, no tag created) ${url:-open the Releases page}"
  exit 0
fi

latest=true
[ "$prerelease" = true ] && latest=false
gh api -X PATCH "repos/$repo/releases/$id" -F draft=false -f make_latest="$latest" >/dev/null \
  || drop "the verified draft could not be published"
published=true
echo "published $tag ($# assets verified before it became public)"
