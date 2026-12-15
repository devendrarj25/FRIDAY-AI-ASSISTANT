/**
 * FRIDAY · the push-to-talk global shortcut (main process).
 *
 * A global shortcut reports a press and no release, so it TOGGLES (one press opens a turn, the next closes it); the real
 * key hold lives in the FRIDAY window (see src/lib/friday/push-to-talk-key.ts). The shortcut is registered only while the
 * Auto session asks for it (Auto on AND the listen style Push-to-talk) and is released the moment it stops asking, on
 * quit and when the owner changes the key. The renderer may ask for one of the accelerators below and nothing else: an
 * unknown one reads the default, so a page can never register an arbitrary system-wide key.
 *
 * The table mirrors `PTT_KEY_CHOICES` in push-to-talk-key.ts (core/__tests__/tray-and-ptt-key.test.ts keeps them equal).
 */
const DEFAULT_ACCELERATOR = "Control+Alt+Space";
const ACCELERATORS = Object.freeze([
  DEFAULT_ACCELERATOR,
  "Control+Shift+Alt+Space",
  "Control+Alt+F9",
]);

/** The accelerator to register for a requested one: an allowed one as asked, anything else the default. */
function resolveAccelerator(requested) {
  return ACCELERATORS.includes(requested) ? requested : DEFAULT_ACCELERATOR;
}

/**
 * One registration slot. `register` is `globalShortcut.register` and `unregister` its pair (both injected, so the logic
 * runs in a test with fakes). Every answer says whether the key is REALLY held now, and why not.
 */
function createPttShortcut({ register, unregister, onToggle }) {
  let held = "";
  const answer = (ok, reason = "") => ({
    ok,
    registered: held !== "",
    accelerator: held || DEFAULT_ACCELERATOR,
    reason,
  });
  return {
    set(on, requested) {
      const want = resolveAccelerator(requested);
      if (on) {
        if (held === want) return answer(true);
        // A changed key releases the old one first, so two keys are never held at once.
        if (held) {
          try {
            unregister(held);
          } catch {
            /* already gone */
          }
          held = "";
        }
        let reason = "another app holds that shortcut";
        let ok = false;
        try {
          ok = register(want, onToggle) === true;
        } catch (error) {
          ok = false;
          reason = `the system refused that shortcut (${String(error?.message || error).slice(0, 120)})`;
        }
        // `registered` is what the system says now, so the window never claims a key nobody holds.
        held = ok ? want : "";
        return { ok, registered: ok, accelerator: want, reason: ok ? "" : reason };
      }
      if (held) {
        try {
          unregister(held);
        } catch {
          /* already gone */
        }
        held = "";
      }
      return answer(true);
    },
    held: () => held,
  };
}

module.exports = { ACCELERATORS, DEFAULT_ACCELERATOR, resolveAccelerator, createPttShortcut };
