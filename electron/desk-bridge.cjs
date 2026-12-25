/**
 * FRIDAY · the main process's side of the owner's desk (tasks and books).
 *
 * The desk lives in FRIDAY's page (src/lib/friday/desk-services.ts), so a toolkit's `services.tasks` or
 * `services.ledger` call waits here until the page takes it, once, and answers. Main hands over nothing that the gate
 * and the action's tier did not already allow (tools.cjs buildServices). A page that never came is told apart from one
 * that took the call and went silent, because only the first is sure to have changed nothing.
 */
"use strict";

const crypto = require("node:crypto");

const WAIT_MS = 15_000;
const MAX_WAITING = 100;

function createDeskBridge({ wake, hasWindow, isHalted = () => false, waitMs = WAIT_MS }) {
  /** id -> { request, taken, settle } */
  const waiting = new Map();

  const HALTED = {
    ok: false,
    halted: true,
    error: "Stop everything is on, so nothing was read or changed.",
  };

  function request(service, op, args = []) {
    if (isHalted()) return Promise.resolve({ ...HALTED });
    if (!hasWindow())
      return Promise.resolve({
        ok: false,
        needsWindow: true,
        error: "Open FRIDAY's window first; your tasks and books live there.",
      });
    if (waiting.size >= MAX_WAITING)
      return Promise.resolve({ ok: false, error: "The desk is busy. Try again in a moment." });
    // A toolkit's arguments are plain data; anything else could not cross to the page.
    let plain;
    try {
      plain = JSON.parse(JSON.stringify(Array.isArray(args) ? args : []));
    } catch {
      return Promise.resolve({ ok: false, error: "The desk could not read that request." });
    }
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      const settle = (answer) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(answer);
      };
      const timer = setTimeout(() => {
        const { taken } = waiting.get(id) || {};
        settle(
          taken
            ? {
                ok: false,
                unsure: true,
                error: "The desk did not answer in time. Check it before you try again.",
              }
            : {
                ok: false,
                needsWindow: true,
                error: "FRIDAY's window is not ready, so nothing was read or changed. Try again.",
              },
        );
      }, waitMs);
      waiting.set(id, { request: { id, service, op, args: plain }, taken: false, settle });
      wake();
    });
  }

  /** What the page has not taken yet. Each request is handed over once, so a reload never runs one twice. */
  function take() {
    const requests = [];
    for (const entry of [...waiting.values()]) {
      if (entry.taken) continue;
      // Stop everything came before the page took it: it is dropped, not kept for later.
      if (isHalted()) {
        entry.settle({ ...HALTED });
        continue;
      }
      entry.taken = true;
      requests.push(entry.request);
    }
    return { ok: true, requests };
  }

  function answer(id, result) {
    const entry = waiting.get(String(id || ""));
    if (!entry || !entry.taken) return { ok: false };
    entry.settle(
      result && typeof result === "object" && !Array.isArray(result)
        ? { ...result, ok: result.ok === true }
        : { ok: false, error: "The desk gave no answer." },
    );
    return { ok: true };
  }

  return { request, take, answer };
}

module.exports = { createDeskBridge, WAIT_MS };
