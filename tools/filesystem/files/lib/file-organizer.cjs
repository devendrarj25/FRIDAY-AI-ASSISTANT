// FRIDAY · tools/filesystem/files · lib/file-organizer (was tools/automation/file-organizer)
//
// It delegates to the existing built-in `file.organise` skill in electron/skills.cjs, so there is exactly one organiser
// in the app. This side finds the folder (the FRIDAY folder, or one the owner lets FRIDAY change), looks at the plan
// first so no file is ever written over, and reports only what really moved.
const fs = require("node:fs");
const path = require("node:path");

const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");
const skills = require(path.join(ELECTRON, "skills.cjs"));
// The canonical FRIDAY root contract; there is no working-directory fallback.
const contract = require(path.join(ELECTRON, "friday-contract.cjs"));
const { locate } = require(path.join(ELECTRON, "workspace-file.cjs"));
const agentFiles = require(path.join(ELECTRON, "agent-files.cjs"));

const some = (names) =>
  `${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;

async function run({ folder, dryRun = false, root = contract.rootFromEnv() } = {}, ctx = {}) {
  if (!folder) return { ok: false, error: "A folder path is required." };
  if (!root)
    return {
      ok: false,
      error: "No FRIDAY folder is selected — choose the FRIDAY folder before organising files.",
    };
  const place =
    ctx && ctx.runtime && ctx.folders
      ? ctx.runtime.resolveWrite(ctx, String(folder))
      : locate(root, folder);
  if (!place.ok) return { ok: false, folder, error: place.error };
  if (!fs.existsSync(place.path) || !fs.statSync(place.path).isDirectory())
    return { ok: false, folder, error: `There is no folder ${folder}.` };
  if (path.resolve(place.path) === path.resolve(root))
    return {
      ok: false,
      folder,
      error: "The FRIDAY folder itself keeps its own files at the top. Name a folder inside it.",
    };
  const organise = async (plan) => {
    // This action has its own switch in Tools; the skill of the same work has another.
    const result = await skills.invoke(
      root,
      "file.organise",
      { folder: place.path, dryRun: plan },
      { allowDisabled: true },
    );
    return result.ok
      ? {
          ok: true,
          moved: (result.value && result.value.moved) || [],
          skipped: (result.value && result.value.skipped) || [],
        }
      : { ok: false, folder, error: result.error || "The folder could not be read." };
  };
  const plan = await organise(true);
  if (!plan.ok) return plan;
  const taken = plan.moved.filter((row) => fs.existsSync(path.join(place.path, row.to)));
  if (dryRun)
    return {
      ok: true,
      dryRun: true,
      folder,
      moved: plan.moved,
      ...(taken.length ? { taken: taken.map((row) => row.to) } : {}),
      note: "Only a plan: nothing was moved.",
    };
  if (taken.length)
    return {
      ok: false,
      folder,
      taken: taken.map((row) => row.to),
      error: `Nothing was moved: ${some(taken.map((row) => row.to))} already exist${taken.length === 1 ? "s" : ""}. Rename or move ${taken.length === 1 ? "that file" : "those files"} first.`,
    };
  const done = await organise(false);
  if (!done.ok) return done;
  const stayed = done.skipped;
  const moved = done.moved;
  const undo = moved.length
    ? agentFiles.writeUndo(
        moved.map((row) => ({
          from: path.join(place.path, row.from),
          dest: path.join(place.path, row.to),
        })),
        { workspaceRoot: root },
      )
    : null;
  return {
    ok: !stayed.length || moved.length > 0,
    dryRun: false,
    folder,
    moved,
    ...(undo ? { undo } : {}),
    ...(stayed.length
      ? {
          stayed: stayed.map((row) => row.from),
          error: `${some(stayed.map((row) => row.from))} could not be moved; another program may have it open.`,
        }
      : {}),
  };
}

module.exports = { run };
