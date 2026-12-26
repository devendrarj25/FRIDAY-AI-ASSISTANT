/** What is asked before an older state comes back. */
import { askConfirm } from "@/lib/friday/ask-owner";

export const askRestoreData = () =>
  askConfirm({
          title: "Restore your FRIDAY data from the backup taken before that update?",
          lines: ["What you changed since then is kept in a separate folder, not deleted."],
          confirmLabel: "Restore",
        });

export const askPreviousInstaller = () =>
  askConfirm({
          title: "Run the installer of the previous FRIDAY version?",
          lines: ["FRIDAY closes, installs it over this one and reopens. Your data stays."],
          confirmLabel: "Run it",
        });
