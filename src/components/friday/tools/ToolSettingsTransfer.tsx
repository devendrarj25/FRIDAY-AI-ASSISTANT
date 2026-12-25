/**
 * Export and import the owner's tool settings: which actions are on or off where they differ from how FRIDAY ships
 * them, the stored Allow / Ask / Deny of tool actions, and the pinned toolkits. Never a secret, never an input.
 *
 * Export goes through main's save dialog (`toolpacks:settings-export`) when the desktop app has it, else a plain
 * download. Import reads the file (`toolpacks:settings-import`, else a file picker), checks its shape, and asks first
 * with the diff. It applies through the one enable store (`setCapabilitiesEnabled`) and the one permission store
 * (`permissions:set-tool-policy`). A sensitive action, an action that ships off and an Allow on a write or exec action
 * are skipped and listed: those take the per-action switch in Details.
 */
import { useRef, useState } from "react";
import { Download, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { Confirm } from "@/components/friday/install/ConfirmDialog";
import { desktopApi, safeCall } from "@/lib/friday/desktop";
import { setCapabilitiesEnabled } from "@/lib/friday/capability-trees";
import {
  buildSettingsExport,
  parseSettingsFile,
  planSettingsImport,
  type ToolSettingsFile,
  type ToolkitView,
} from "./tool-model";

type TransferBridge = {
  toolPolicy?: () => Promise<{ policy?: Record<string, string> } | null>;
  setToolPolicy?: (
    name: string,
    decision: string,
  ) => Promise<{ policy?: Record<string, string> } | null>;
  exportToolSettings?: (
    file: ToolSettingsFile,
  ) => Promise<{ ok?: boolean; path?: string; error?: string } | null>;
  importToolSettings?: () => Promise<{
    ok?: boolean;
    text?: string;
    data?: unknown;
    error?: string;
  } | null>;
};

const bridge = () => desktopApi() as unknown as TransferBridge | null;

/** Lines the confirmation lists before it sums up the rest. */
const LIST = 10;

const listed = (lines: string[]) =>
  lines.length > LIST ? [...lines.slice(0, LIST), `…and ${lines.length - LIST} more.`] : lines;

function download(file: ToolSettingsFile) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(file, null, 2)], { type: "application/json;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = `friday-tool-settings-${file.exportedAt.slice(0, 10) || "export"}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export function ToolSettingsTransfer({
  toolkits,
  pinned,
  onPinned,
  onDone,
  ask,
  supported,
}: {
  toolkits: ToolkitView[];
  pinned: string[];
  /** Saves the pinned toolkits (the preferences store). */
  onPinned: (ids: string[]) => void;
  /** Re-reads the list after an import. */
  onDone: () => void;
  /** The page's one confirmation dialog. */
  ask: (question: Confirm) => void;
  supported: boolean;
}) {
  const [busy, setBusy] = useState<"export" | "import" | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);

  /** The stored permissions, or null (said once) when they cannot be read: a file without them would be a lie. */
  const readPolicy = async (): Promise<Record<string, string> | null> => {
    const result = await safeCall("permissions:tool-policy", () => bridge()?.toolPolicy?.(), {
      fallback: null,
    });
    if (result?.policy) return result.policy;
    toast.error("Your stored permissions could not be read. Nothing was exported or imported.");
    return null;
  };

  const onExport = async () => {
    setBusy("export");
    try {
      const policy = await readPolicy();
      if (!policy) return;
      const file = buildSettingsExport(toolkits, policy, pinned, Date.now());
      const api = bridge();
      if (api?.exportToolSettings) {
        const result = await safeCall(
          "toolpacks:settings-export",
          () => api.exportToolSettings?.(file),
          { fallback: null, timeoutMs: 120_000 },
        );
        if (result?.ok)
          toast.success(result.path ? `Saved to ${result.path}.` : "Tool settings saved.");
        else if (result?.error && result.error !== "cancelled") toast.error(result.error);
        else if (!result) toast.error("The tool settings could not be saved.");
        return;
      }
      download(file);
      toast.success("Tool settings exported.");
    } finally {
      setBusy(null);
    }
  };

  const apply = async (text: string) => {
    const parsed = parseSettingsFile(text);
    if (!parsed.ok) {
      toast.error(parsed.error);
      return;
    }
    const policy = await readPolicy();
    if (!policy) return;
    const plan = planSettingsImport(parsed.file, toolkits, policy);
    const pinsChange =
      // Pins of toolkits this PC does not have never clear the pins it has.
      plan.pinned.length > 0 &&
      (plan.pinned.length !== pinned.length || plan.pinned.some((id) => !pinned.includes(id)));
    if (!plan.changes.length && !plan.policy.length && !pinsChange) {
      toast.info(
        plan.skipped.length
          ? `Nothing to change. ${plan.skipped.length} setting${plan.skipped.length === 1 ? " was" : "s were"} skipped: ${plan.skipped
              .slice(0, 3)
              .map((s) => `${s.key} (${s.reason})`)
              .join("; ")}`
          : "Nothing to change: these settings already match.",
      );
      return;
    }
    ask({
      title: `Import ${plan.lines.length + (pinsChange ? 1 : 0)} tool setting${plan.lines.length + (pinsChange ? 1 : 0) === 1 ? "" : "s"}?`,
      lines: [
        ...listed(plan.lines),
        ...(pinsChange ? [`Pinned toolkits: ${plan.pinned.length}`] : []),
        ...(plan.gated.length
          ? [
              `${plan.gated.length} write or exec action${plan.gated.length === 1 ? " turns" : "s turn"} on: FRIDAY still asks before each call unless autonomy is Full.`,
              ...listed(
                plan.gated.map(
                  (g) =>
                    `${g.toolkit} · ${g.action} (${g.risk}) — ${g.prompt || "asks before each call"}`,
                ),
              ),
            ]
          : []),
        ...(plan.skipped.length
          ? [
              `Skipped ${plan.skipped.length}: they need the per-action switch in Details.`,
              ...listed(plan.skipped.map((s) => `${s.key} — ${s.reason}`)),
            ]
          : []),
      ],
      confirmLabel: "Import",
      run: () => {
        void (async () => {
          setBusy("import");
          try {
            let failed = 0;
            if (plan.changes.length) {
              const result = await setCapabilitiesEnabled(plan.changes);
              failed += Math.max(0, plan.changes.length - result.applied.length);
            }
            const api = bridge();
            for (const entry of plan.policy) {
              const saved = api?.setToolPolicy
                ? await safeCall(`permissions:set-tool-policy:${entry.key}`, () =>
                    api.setToolPolicy?.(entry.key, entry.decision),
                  )
                : null;
              if (!saved?.policy) failed += 1;
            }
            if (pinsChange) onPinned(plan.pinned);
            if (failed)
              toast.warning(
                `Imported, but ${failed} setting${failed === 1 ? " was" : "s were"} not saved.`,
              );
            else toast.success("Tool settings imported.");
            onDone();
          } finally {
            setBusy(null);
          }
        })();
      },
    });
  };

  const onImport = async () => {
    const api = bridge();
    if (!api?.importToolSettings) {
      picker.current?.click();
      return;
    }
    setBusy("import");
    try {
      const result = await safeCall("toolpacks:settings-import", () => api.importToolSettings?.(), {
        fallback: null,
        timeoutMs: 120_000,
      });
      if (!result?.ok) {
        if (result?.error !== "cancelled")
          toast.error(result?.error || "The file could not be read.");
        return;
      }
      const text =
        typeof result.text === "string" ? result.text : JSON.stringify(result.data ?? null);
      await apply(text);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={!supported || busy !== null || !toolkits.length}
        title="Save which tools are on, their permissions and your pins to a file"
        onClick={() => onExport()}
      >
        {busy === "export" ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <Download className="size-4" />
        )}
        Export settings
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={!supported || busy !== null || !toolkits.length}
        title="Read tool settings from a file; you see every change before it applies"
        onClick={() => onImport()}
      >
        {busy === "import" ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <Upload className="size-4" />
        )}
        Import settings
      </Button>
      <input
        ref={picker}
        type="file"
        accept="application/json,.json"
        className="hidden"
        aria-label="Tool settings file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          void file.text().then(apply, () => toast.error("The file could not be read."));
        }}
      />
    </>
  );
}
