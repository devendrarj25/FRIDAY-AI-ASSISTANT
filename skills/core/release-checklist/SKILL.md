---
name: release-checklist
description: "Prepares a software release: works out the next version from the commits, writes the notes in groups, goes through the checks, and plans the way back before anything goes out. It reads and prepares; the publishing step stays with the owner. Use when the owner wants to release, tag, ship a version or write release notes."
license: same as the FRIDAY repository
allowed-tools: tools/developer/git-code#log tools/developer/git-code#status tools/developer/git-code#changelog_draft tools/developer/dev-runner#run_tests
metadata:
  title: Release guide
  category: developer
  version: 1
---

# Release guide

Goal: nobody is surprised, and the way back was tried before it is needed.

## Steps

1. **Look, change nothing:** branch, open changes, the last tag, the commits since then. Something uncommitted is the first thing to settle.
2. **Work out the version** with `scripts/next-version.mjs` from the last version and the commits. Rules: a break raises the first number, something new the second, a repair the third (`references/versions.md`). If his project has its own rule, that one wins.
3. **Write the notes for the people who use it,** not for the ones who wrote it: what can I do now, what was repaired, what must I change. The script groups the commits; turn each line into plain words. A breaking change gets a "Do this" line.
4. **Go through the checks** below. Read-only checks run now; anything that runs code asks first.
5. **Plan the way back:** which version, which command, who decides, how long it takes. A database change needs its own answer: does the old version still run on the new data?
6. **Ask for his yes** with one summary: version, notes, results of the checks, risk, way back. Tagging, pushing and publishing are his step; FRIDAY gives the exact commands.
7. **After it is out:** install it as a user would, watch errors for the first hours, and keep the old version at hand.

## Checks

- [ ] The full tests are green on the exact commit that goes out.
- [ ] It builds from a clean copy, and the built thing starts.
- [ ] The version is the same everywhere it is shown.
- [ ] An update from the last version was tried with real old data, not only a fresh install.
- [ ] Dependencies: nothing with a known hole, lock file committed.
- [ ] No secret, test address or debug switch in the build.
- [ ] A backup was made and once restored.
- [ ] Documents and screenshots fit the new version.
- [ ] Not on a Friday evening, unless something burns.

## Only a short note

With `version` and `changes` the script prints a small what's-new block to paste.
