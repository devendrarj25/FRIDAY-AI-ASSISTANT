/**
 * A module that loads the first time something is read from it, not when the file that names it is evaluated.
 *
 * Electron cannot show the first window until the main file has finished evaluating, so every `require` at the top of
 * electron/main.cjs delays the first thing the owner sees (the preload popup). Modules that only act on a user request
 * or after boot (the importer, the sandbox, the build runner, the setup scripts) are named through `lazyModule`: the
 * file is read, compiled and run on the first property access, with the compile cache warm after the first start.
 *
 * The stand-in forwards reads, calls, `in` and key listing to the real exports, so callers do not change. A module
 * that fails to load throws the same error the plain `require` would have thrown, at the first use.
 */
"use strict";

function lazyModule(load, { onLoad = () => {} } = {}) {
  let loaded = false;
  let value;
  const resolve = () => {
    if (!loaded) {
      const started = process.hrtime.bigint();
      value = load();
      loaded = true;
      try {
        onLoad(Number(process.hrtime.bigint() - started) / 1e6);
      } catch {
        /* a trace hook never blocks the module */
      }
    }
    return value == null ? {} : value;
  };
  // An arrow function has no non-configurable own keys, so the key-listing traps may report the real exports.
  const target = () => {};
  const proxy = new Proxy(target, {
    get: (_t, key) => {
      if (key === "__lazyLoaded") return loaded;
      return Reflect.get(Object(resolve()), key);
    },
    set: (_t, key, next) => Reflect.set(Object(resolve()), key, next),
    has: (_t, key) => key in Object(resolve()),
    ownKeys: () => Reflect.ownKeys(Object(resolve())),
    getOwnPropertyDescriptor: (_t, key) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(Object(resolve()), key);
      if (descriptor) descriptor.configurable = true;
      return descriptor;
    },
    apply: (_t, self, args) => Reflect.apply(resolve(), self, args),
    getPrototypeOf: () => Reflect.getPrototypeOf(Object(resolve())),
  });
  return proxy;
}

/** Whether a stand-in has been resolved yet (false for a module that was never lazy). */
function isLoaded(stand) {
  try {
    return Boolean(stand && stand.__lazyLoaded === true);
  } catch {
    return false;
  }
}

module.exports = { lazyModule, isLoaded };
