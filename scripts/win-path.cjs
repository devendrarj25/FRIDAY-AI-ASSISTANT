"use strict";
/**
 * Re-read the Windows PATH into this process.
 *
 * A package manager writes a new PATH to the registry, but a console that was already open keeps the PATH it started
 * with. Setup installs and upgrades tools (winget replaces a versioned folder when it upgrades FFmpeg), so the next
 * command in the same console, Doctor or the build, would report a tool it just installed as missing. Every Windows
 * script that checks tools calls this first. Entries already in the process come first, registry entries are added.
 * The one implementation is electron/windows-path.cjs (shared with the Install Manager); this file re-exports it.
 */
module.exports = require("./electron-module.cjs").load("windows-path.cjs");
