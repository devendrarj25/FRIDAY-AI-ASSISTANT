// FRIDAY · tools/developer/git-code · lib/say
//
// Reading a repository: the switches every read uses, and what git said as an answer the owner can act on. Git's own
// complaint is never a branch, a stash or a remote.

/**
 * A repository brings its own settings, and some of them name a program that git starts by itself (a file watcher, an
 * outside diff viewer). A read never starts one. File names come back as they are, not as \340\244 numbers.
 */
const READ = ["-c", "core.quotepath=off", "-c", "core.fsmonitor=false"];
const DIFF = ["--no-ext-diff", "--no-textconv"];

/** electron/sandbox.cjs keeps the last 20,000 characters of an output. */
const cutNote = (output) =>
  String(output || "").length >= 20000
    ? { truncated: true, note: "This is long, so only the end of it is shown." }
    : {};

function failed(result, dir, fallback) {
  const said = String((result && result.output) || "").trim();
  if (/not a git repository/i.test(said))
    return {
      ok: false,
      cwd: dir,
      error:
        "The FRIDAY folder is not a Git repository, so there is nothing to show. For a project somewhere else, open it as the FRIDAY folder, or ask about its GitHub repository.",
    };
  if (/does not have any commits yet|unknown revision|bad revision|ambiguous argument/i.test(said))
    return {
      ok: false,
      cwd: dir,
      error:
        /commits yet/i.test(said) || /'HEAD'/.test(said)
          ? "This repository has no commits yet."
          : "There is no such commit, branch or tag here.",
    };
  if (/ENOENT|is not recognized|command not found/i.test(said))
    return {
      ok: false,
      cwd: dir,
      error: "Git is not on this PC. Install it from the Install Manager, then try again.",
    };
  return { ok: false, cwd: dir, error: said.slice(0, 2000) || fallback };
}

module.exports = { READ, DIFF, cutNote, failed };
