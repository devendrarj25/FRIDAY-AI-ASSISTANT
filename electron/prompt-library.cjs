/**
 * FRIDAY · the prompt library for her own window: the Prompts tab, the chat box and the brain.
 *
 * The prompts themselves belong to the Snippets toolkit (tools/productivity/snippets/lib/prompts.cjs) and its one store,
 * memory/snippets.private.json. A toolkit action is what an agent or a workflow asks for and goes through the approval
 * gate; this is the owner's own hand on the same store.
 */
"use strict";

const path = require("node:path");

/** What the window may do, and whether it changes the store. */
const OPS = {
  copied: false,
  fill: false,
  exportText: false,
  backup: false,
  used: true,
  save: true,
  remove: true,
  bringBack: true,
  mark: true,
  importText: true,
  restore: true,
};
/** These take the id of a prompt first. */
const BY_ID = new Set(["used", "remove", "mark"]);
const MAX_FILE = 5 * 1024 * 1024;
const MAX_TEXT = 200_000;

/** `deps`: root() the workspace, appRoot() where the shipped toolkits lie, clipboard(), changed(). */
function createPromptLibrary({ root, appRoot, clipboard, changed = () => undefined }) {
  const part = (name) =>
    require(path.join(appRoot(), "tools", "productivity", "snippets", "lib", name));
  const secretKind = () => part("secret-text.cjs").secretKind;
  function library() {
    const workspace = root();
    if (!workspace) throw new Error("No FRIDAY folder is selected, so there are no prompts yet.");
    const { create } = part("snippets.cjs");
    return create({ root: workspace, clipboard: clipboard() }).prompts;
  }
  const failed = (error) => ({ ok: false, error: String(error?.message || error) });
  /** The answer, or the reason; a promise when the clipboard had to be read. */
  const answer = (work) => {
    try {
      const done = work();
      return typeof done?.then === "function" ? done.catch(failed) : done;
    } catch (error) {
      return failed(error);
    }
  };
  // The text a prompt works on may be what was copied last. A password or a key never goes to a model from here.
  const copied = async () => {
    const text = String((await clipboard().readText()) ?? "");
    const kind = secretKind()(text);
    if (kind)
      return { ok: false, error: `What you copied looks like ${kind}, so it was not used.` };
    return text.trim()
      ? { ok: true, text: text.slice(0, MAX_TEXT) }
      : { ok: false, error: "Nothing is copied. Copy a text first." };
  };

  return {
    library,
    list: () => answer(() => library().library()),
    run: (op, input) =>
      answer(() => {
        if (!Object.hasOwn(OPS, String(op))) return { ok: false, error: "Unknown request." };
        if (op === "importText" && String(input?.text ?? "").length > MAX_FILE)
          return { ok: false, error: "That file is over 5 MB, too large for a list of prompts." };
        if (op === "copied") return copied();
        const own = library();
        const done = BY_ID.has(op) ? own[op](String(input?.id ?? ""), input) : own[op](input);
        if (OPS[op] && done.ok) changed(op);
        return done;
      }),
  };
}

module.exports = { createPromptLibrary, OPS };
