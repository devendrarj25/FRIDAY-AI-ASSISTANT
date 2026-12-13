/**
 * FRIDAY · uninstall contract.
 *
 * The Windows uninstaller (installer/build/installer.nsh) offers exactly two modes on its
 * page and nothing in between:
 *
 *   "keep"   (default, checkbox unticked, and every silent uninstall without /DELETEDATA) — remove the program
 *            folder <FRIDAY root>\App, its caches and the program's registry values. Every other folder in the
 *            FRIDAY root is preserved untouched, together with HKCU\Software\FRIDAY\WorkspacePath, the ownership
 *            marks and DataVersion, so a later installation reuses the same folder.
 *
 *   "delete" (checkbox ticked + a second YES/NO warning, or a silent /DELETEDATA) — everything "keep" removes, plus:
 *            the WHOLE FRIDAY root, with everything in it (a file of the owner's included), when FRIDAY made it
 *            (OwnedRoot and its stamp name it) and the owner confirmed once that the whole folder goes; from a folder
 *            it adopted and can PROVE is its install folder (Setup's record names it, the pointer and the parent of App are
 *            it, no link), the whole folder after a second question that names the files FRIDAY did not make (or the
 *            silent /DELETEROOT of the in-app uninstall); from any other folder, only FRIDAY's own data folders that were
 *            not there before. Every program using the folder is stopped first and a held leftover is retried by the
 *            detached sweeper until the folder is gone. Two exceptions keep the named
 *            erase: FRIDAY Test installed in the same folder, and a source checkout (twice-confirmed removal only).
 *            What a program still holds is deleted by Windows at the next restart (RMDir /r /REBOOTOK) and named, and
 *            then the pointer, the key and FRIDAY's app-data folders stay. Permanent and not undoable.
 *
 * electron-builder.yml keeps `deleteAppDataOnUninstall: false` on purpose: the
 * app-data decision belongs to the mode chosen here, not to a build flag that
 * would wipe data even when the user asked to keep it. The stock --delete-app-data switch is refused when its folder
 * is, holds or links to the FRIDAY root.
 *
 * Guards limit "delete": a registered folder that is a whole drive, a user or system folder, or inside the program
 * folder is never deleted or released (data inside the program folder is moved out first), and a FRIDAY folder that is
 * the Git checkout FRIDAY was built from keeps its source unless the owner confirms complete removal (a silent
 * uninstall never removes a checkout).
 *
 * This module types and documents that contract so no future code can quietly
 * widen the blast radius of either mode.
 */
export type UninstallMode = "keep" | "delete";

export interface UninstallPlan {
  /** Which of the two uninstaller modes this plan describes. */
  mode: UninstallMode;
  /** Paths the uninstaller deletes from the PC. */
  removes: string[];
  /** Paths that must survive an uninstall, untouched. */
  preserves: string[];
  /** Shown to the user before the mode runs. */
  warning: string;
}

/** Removed by BOTH modes: the application itself, never user content. */
const APPLICATION_REMOVES: string[] = [
  "<FRIDAY root>\\App (the program folder), with its runtime (the isolated Python environment created by Setup)",
  "Start Menu shortcut",
  "Desktop shortcut",
  "HKCU\\Software\\FRIDAY\\InstallPath",
  "HKCU\\Software\\FRIDAY\\PythonSetupPending",
  "HKCU\\Software\\FRIDAY\\LastInstallMode",
  "HKCU\\Software\\FRIDAY\\InstallSourceDir (not by the uninstaller an update runs first)",
];

/** Kept by a keep-uninstall (and by a Delete all that keeps anything): the pointer, the marks and the data version. */
const KEPT_VALUES: string[] = [
  "HKCU\\Software\\FRIDAY\\WorkspacePath",
  "HKCU\\Software\\FRIDAY\\OwnedRoot",
  "HKCU\\Software\\FRIDAY\\OwnedRootStamp",
  "HKCU\\Software\\FRIDAY\\AdoptedRoot",
  "HKCU\\Software\\FRIDAY\\AdoptedPreexisting",
  "HKCU\\Software\\FRIDAY\\DataVersion",
];

const WORKSPACE_CONTENT =
  "The FRIDAY folder chosen at install time (all memory, chats, agents, skills, tools, plugins, models, database, config and backups inside it)";

export const KEEP_DATA_PLAN: UninstallPlan = {
  mode: "keep",
  removes: [...APPLICATION_REMOVES],
  preserves: [WORKSPACE_CONTENT, "%APPDATA%\\FRIDAY", ...KEPT_VALUES],
  warning: "FRIDAY will be removed from this PC. Your FRIDAY data folder is kept exactly as it is.",
};

/**
 * Last-line guard for "keep": electron-builder's uninstall section always ends
 * with an unconditional `RMDir /r $INSTDIR`. If an old pointer, a silent install
 * or an upgrade left the FRIDAY root inside the program folder, the uninstaller
 * moves that root to the first free name of %USERPROFILE%\FRIDAY, …\FRIDAY-preserved, …\FRIDAY-preserved-2 … -9
 * (never into a folder that exists) and rewrites WorkspacePath before the program folder is removed, so "keep" never
 * loses data. A Delete all of such a folder is refused and takes the same way.
 */
export const KEEP_RESCUE_TARGETS = [
  "%USERPROFILE%\\FRIDAY",
  "%USERPROFILE%\\FRIDAY-preserved",
  "%USERPROFILE%\\FRIDAY-preserved-2",
  "%USERPROFILE%\\FRIDAY-preserved-3",
  "%USERPROFILE%\\FRIDAY-preserved-4",
  "%USERPROFILE%\\FRIDAY-preserved-5",
  "%USERPROFILE%\\FRIDAY-preserved-6",
  "%USERPROFILE%\\FRIDAY-preserved-7",
  "%USERPROFILE%\\FRIDAY-preserved-8",
  "%USERPROFILE%\\FRIDAY-preserved-9",
];

export const DELETE_EVERYTHING_PLAN: UninstallPlan = {
  mode: "delete",
  removes: [
    ...APPLICATION_REMOVES,
    `${WORKSPACE_CONTENT}: when FRIDAY made it or can prove it is its install folder, the whole folder with everything in it after one confirmation that names what FRIDAY did not make (with FRIDAY Test installed in it, only FRIDAY's own names by name and your files stay); else only FRIDAY's own data folders that were not there before`,
    "%APPDATA%\\FRIDAY (only when nothing of FRIDAY was kept)",
    "%LOCALAPPDATA%\\FRIDAY (only when nothing of FRIDAY was kept)",
    "%LOCALAPPDATA%\\Programs\\FRIDAY (an older program folder, only when nothing was kept)",
    "%LOCALAPPDATA%\\friday-cache",
    "%LOCALAPPDATA%\\friday-updater",
    "HKCU\\Software\\FRIDAY (the whole key, with WorkspacePath, the marks and DataVersion, only when nothing was kept)",
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\FRIDAY",
  ],
  preserves: [],
  warning:
    "This permanently deletes the whole FRIDAY folder when FRIDAY made it or can prove it is its install folder, with everything in it: chats, memory, settings, credentials, models, runtimes, voices, downloads, installations and any file of yours inside it. A folder FRIDAY cannot prove loses only FRIDAY's own data folders. This cannot be undone.",
};

export const UNINSTALL_MODES: Record<UninstallMode, UninstallPlan> = {
  keep: KEEP_DATA_PLAN,
  delete: DELETE_EVERYTHING_PLAN,
};

/** The default an uninstall runs with when the user changes nothing. */
export const UNINSTALL_PLAN: UninstallPlan = KEEP_DATA_PLAN;

export function planFor(mode: UninstallMode): UninstallPlan {
  return UNINSTALL_MODES[mode] ?? KEEP_DATA_PLAN;
}

/**
 * A TEST build shares the production root and may never remove it, whichever
 * mode was selected — removing FRIDAY Test removes only its own program folder and key; its profile stays.
 */
export const TEST_BUILD_PLAN: UninstallPlan = {
  mode: "keep",
  removes: [
    "<FRIDAY root>\\TestApp (the program folder of FRIDAY Test)",
    "Start Menu shortcut",
    "Desktop shortcut",
    "HKCU\\Software\\FRIDAY Test",
  ],
  preserves: [
    WORKSPACE_CONTENT,
    "<FRIDAY root>\\profiles\\test (FRIDAY Test has no Delete all: its own data stays through every uninstall and update)",
    "HKCU\\Software\\FRIDAY\\WorkspacePath",
    "HKCU\\Software\\FRIDAY\\DataVersionTest",
  ],
  warning:
    "FRIDAY Test will be removed. The shared FRIDAY data folder used by the official build is never touched.",
};

export function assertPreservesWorkspace(root: string, targets: string[]): void {
  const normalized = root.replace(/\\+$/, "").toLowerCase();
  for (const target of targets) {
    if (target.replace(/\\+$/, "").toLowerCase().startsWith(normalized)) {
      throw new Error(`Uninstall refused: ${target} is inside the FRIDAY folder`);
    }
  }
}
