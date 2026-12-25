/**
 * FRIDAY · `--run-workflow <id>`: what a Windows task made by the Task Scheduler toolkit starts FRIDAY with.
 *
 * This only reads the argument and finds the installed workflow. The page runs it, through the same gate as a workflow
 * the schedule runner starts: a read-only one runs its safe steps, anything else waits for the owner's yes, and Stop
 * everything holds it. An id is a short name or a full `workflows/<group>/<name>`; anything else is ignored.
 */
"use strict";

const FLAG = "--run-workflow";
const SHORT_ID = /^(?=.*[A-Za-z0-9])[A-Za-z0-9._-]{1,80}$/;
const FULL_ID = /^workflows\/[A-Za-z0-9._-]{1,80}\/[A-Za-z0-9._-]{1,80}$/;
const MAX_WAITING = 8;

/** An id a task may carry, or "". No path, no space, no option. */
function cleanId(value) {
  const id = String(value ?? "").trim();
  if (id.startsWith("-") || id.split("/").some((part) => /^\.+$/.test(part))) return "";
  return SHORT_ID.test(id) || FULL_ID.test(id) ? id : "";
}

const list = (argv) => (Array.isArray(argv) ? argv.map(String) : []);

/**
 * The workflow ids a command line asks for. Chromium hands a second start's command line over with every option first
 * and the plain words last, so when the word after the flag is not an id the one plain word that is an id is taken.
 */
function parseRunWorkflow(argv) {
  const args = list(argv);
  const found = [];
  const words = args.slice(1).filter((arg) => !arg.startsWith("-"));
  args.forEach((arg, index) => {
    if (arg.startsWith(`${FLAG}=`)) found.push(cleanId(arg.slice(FLAG.length + 1)));
    else if (arg === FLAG) {
      const next = cleanId(args[index + 1]);
      const plain = words.map(cleanId).filter(Boolean);
      found.push(next || (plain.length === 1 ? plain[0] : ""));
    }
  });
  return [...new Set(found.filter(Boolean))].slice(0, MAX_WAITING);
}

/** The command line without the flag and its id, so a restart does not run the workflow a second time. */
function stripRunWorkflow(argv) {
  const out = [];
  const args = list(argv);
  for (let index = 0; index < args.length; index += 1) {
    if (args[index].startsWith(`${FLAG}=`)) continue;
    if (args[index] === FLAG) {
      if (cleanId(args[index + 1])) index += 1;
      continue;
    }
    out.push(args[index]);
  }
  return out;
}

/** The installed workflow an id names: `{ok, id, name}` or `{ok:false, id, error}`. A short id two share is refused. */
function findWorkflow(items, wanted) {
  const id = cleanId(wanted);
  if (!id) return { ok: false, id: "", error: "That is not a workflow id." };
  const workflows = (Array.isArray(items) ? items : []).filter(
    (item) => item && item.tree === "workflows",
  );
  const exact = workflows.filter((item) => item.id === id);
  const hits = exact.length
    ? exact
    : workflows.filter((item) => String(item.id).endsWith(`/${id}`));
  if (!hits.length) return { ok: false, id, error: `The workflow "${id}" is not installed.` };
  if (hits.length > 1)
    return {
      ok: false,
      id,
      error: `More than one workflow is called "${id}". Use the full id: ${hits
        .map((item) => item.id)
        .slice(0, 3)
        .join(", ")}.`,
    };
  const [item] = hits;
  if (item.enabled !== true)
    return { ok: false, id: item.id, error: `The workflow "${item.name || id}" is turned off.` };
  return { ok: true, id: item.id, name: String(item.name || item.id) };
}

/** The ids still waiting for the page, in order, each once. */
function createLaunchQueue(argv) {
  let waiting = parseRunWorkflow(argv);
  return {
    add(more) {
      const fresh = parseRunWorkflow(more).filter((id) => !waiting.includes(id));
      waiting = [...waiting, ...fresh].slice(0, MAX_WAITING);
      return fresh.length;
    },
    take() {
      const ids = waiting;
      waiting = [];
      return ids;
    },
    /** What a restart keeps: only the ids nobody has taken yet. */
    argv: () => waiting.map((id) => `${FLAG}=${id}`),
  };
}

module.exports = {
  FLAG,
  cleanId,
  parseRunWorkflow,
  stripRunWorkflow,
  findWorkflow,
  createLaunchQueue,
};
