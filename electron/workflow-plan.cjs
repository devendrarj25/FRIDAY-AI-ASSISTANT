/**
 * FRIDAY · one yes for the changes a workflow is about to make (main process, pure logic).
 *
 * A run that changes things works out its next changes first, and the owner sees them in one question that main itself
 * writes from the real tools and values. His yes stands for exactly those calls: each once, with the same values, for a
 * short time, and only while nothing is stopped. The gate still weighs every call: a rule that says no or "always ask"
 * wins, and a call that differs in anything asks for itself.
 */
"use strict";

const { canonical } = require("./tool-authority.cjs");

const TTL_MS = 30 * 60_000;
const MAX_CHANGES = 40;

function createWorkflowPlans({ now = Date.now, ttlMs = TTL_MS } = {}) {
  let grants = [];
  const fresh = () => {
    const at = now();
    grants = grants.filter((grant) => grant.until > at);
    return grants;
  };
  return {
    /** `calls`: `{ name, args }` of what the owner just said yes to, for the run `runId`. */
    grant(calls, runId = "") {
      const until = now() + ttlMs;
      for (const call of calls)
        grants.push({
          name: String(call.name),
          args: canonical(call.args || {}),
          until,
          run: String(runId),
        });
    },
    /** The run is over: what it did not use of its yes is no yes for anybody else. */
    forget(runId) {
      if (runId) grants = grants.filter((grant) => grant.run !== String(runId));
    },
    /** Uses up one yes for this very call. `keys` are the names the call goes by. */
    take(keys, args) {
      const shown = canonical(args || {});
      const at = fresh().findIndex((grant) => keys.includes(grant.name) && grant.args === shown);
      if (at < 0) return false;
      grants.splice(at, 1);
      return true;
    },
    clear() {
      grants = [];
    },
    size: () => fresh().length,
  };
}

/** A value on one line, without marks that hide or turn text around. */
function shown(value, max = 90) {
  const text = (typeof value === "string" ? value : JSON.stringify(value) || "")
    .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** One change as the owner reads it: what it does, with the values that decide it. */
function changeLine(index, { title, what, args }) {
  const values = Object.entries(args || {})
    .slice(0, 8)
    .map(([key, value]) => `${key}: ${shown(value)}`)
    .join(", ");
  return `${index + 1}. ${shown(title, 140)}\n    ${what}${values ? ` (${values})` : ""}`;
}

/** The question for a list of changes. */
function planQuestion(name, rows) {
  return {
    message: `“${shown(name, 80)}” wants to make ${rows.length === 1 ? "this change" : `these ${rows.length} changes`}. Go ahead?`,
    detail: `${rows.map((row, index) => changeLine(index, row)).join("\n")}\n\nYour yes covers exactly this list, once. Anything else asks again.`,
  };
}

module.exports = { MAX_CHANGES, TTL_MS, createWorkflowPlans, planQuestion, changeLine };
