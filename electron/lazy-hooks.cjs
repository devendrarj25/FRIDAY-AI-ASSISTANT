/**
 * Load hooks for lazily loaded main-process modules (electron/lazy-module.cjs).
 *
 * A module such as the speech engine takes its sinks and gates from main.cjs through setters (progress sink, load
 * leases, residency, cloud gate). Calling a setter at the top of main.cjs read a property of the stand-in and so loaded
 * the whole module before the first window. A hook runs the same setup instead, the moment the module is first loaded:
 *
 *   hooks.afterLoad("stt", (stt) => stt.setProgressSink(sink));   // registered where the setter used to be called
 *   loadNamed(...) calls hooks.loaded("stt", realExports)         // once, when the module really loads
 *
 * Order never matters: a hook registered after its module loaded runs at once (exactly the old behaviour); one
 * registered first waits for the load. A hook receives the real exports, never the stand-in (reading the stand-in from
 * inside the load would re-enter it). A failing hook is logged and never blocks the module or the other hooks.
 */
"use strict";

function createLoadHooks({ log = () => {} } = {}) {
  /** @type {Map<string, Array<(m: any) => void>>} */
  const pending = new Map();
  /** @type {Map<string, any>} */
  const loadedModules = new Map();

  const run = (name, fn, module) => {
    try {
      fn(module);
    } catch (error) {
      try {
        log(`lazy hook for ${name} failed: ${error && error.message ? error.message : error}`);
      } catch {
        /* a log failure never blocks a hook */
      }
    }
  };

  return {
    /** Run `fn(exports)` once, when `name` loads (at once when it already has). */
    afterLoad(name, fn) {
      if (typeof fn !== "function") return;
      if (loadedModules.has(name)) {
        run(name, fn, loadedModules.get(name));
        return;
      }
      const list = pending.get(name) || [];
      list.push(fn);
      pending.set(name, list);
    },
    /** Called by the loader with the real exports; runs every waiting hook in registration order. */
    loaded(name, module) {
      if (loadedModules.has(name)) return module;
      loadedModules.set(name, module);
      const list = pending.get(name) || [];
      pending.delete(name);
      for (const fn of list) run(name, fn, module);
      return module;
    },
    isLoaded: (name) => loadedModules.has(name),
    pendingCount: (name) => (pending.get(name) || []).length,
  };
}

module.exports = { createLoadHooks };
