/** The top of Settings: how FRIDAY is set now, each number opening its place, and what the owner has to settle. */
import { SettleStrip, type SettleItem } from "@/components/friday/capability/SettleStrip";
import { SummaryTiles, type SummaryTile } from "@/components/friday/capability/SummaryTiles";
import { relativeTime } from "@/components/friday/settings/updates/shared";
import { COLOR_MODES, UI_STYLES, resolveColorMode, resolveUiStyle } from "@/lib/friday/appearance";
import { desktopApi } from "@/lib/friday/desktop";
import { autonomy } from "@/lib/friday/self/autonomy";
import { useAutonomy } from "@/lib/friday/self/use-self";
import { useSecondsTick } from "@/lib/friday/use-clock-tick";
import { alertsAudible, prefOn } from "@/lib/friday/settings-runtime";
import type { SettingsPlace, SettingsSection } from "@/lib/friday/settings-sections";
import { useUpdateStore } from "@/lib/friday/update-store";
import { usePreferences } from "@/lib/friday/use-preferences";
import { APP_VERSION } from "@/lib/friday/version";
import { useBackupDate } from "./use-backup-date";
import { APPROVAL_STATE, APPROVAL_WORDS } from "./approval-words";

const osBlocksToasts = () =>
  typeof Notification !== "undefined" && Notification.permission === "denied";

export function SettingsOverview({
  section,
  go,
}: {
  section: SettingsSection;
  go: (to: SettingsPlace) => void;
}) {
  const prefs = usePreferences();
  const dial = useAutonomy();
  const update = useUpdateStore();
  useSecondsTick(30);

  const newer = update.lastCheck?.ok && update.lastCheck.updateAvailable ? update.lastCheck : null;
  const toasts = prefOn("notifications", true);
  const backupAt = useBackupDate();
  const open = (key: SettingsSection, tab?: string) => ({
    on: section === key,
    onPress: () => go({ section: key, tab }),
  });
  const labelOf = <T extends string>(list: readonly { id: T; label: string }[], id: T) =>
    list.find((row) => row.id === id)?.label ?? id;

  const tiles: SummaryTile[] = [
    {
      key: "look",
      label: "Look",
      value: labelOf(COLOR_MODES, resolveColorMode(prefs)),
      state: labelOf(UI_STYLES, resolveUiStyle(prefs)),
      tone: "primary",
      does: "Open Appearance",
      ...open("appearance"),
    },
    {
      key: "approval",
      label: "Approval",
      value: APPROVAL_WORDS[dial.approvalLevel],
      state: dial.halted ? "all stopped" : APPROVAL_STATE[dial.approvalLevel],
      tone: dial.halted ? "destructive" : dial.approvalLevel === "full" ? "warning" : "accent",
      does: "Open Autonomy",
      ...open("autonomy"),
    },
    {
      key: "voice",
      label: "Voice",
      value: prefs.voice.speakReplies ? "Speaks" : "Silent",
      state: prefs.voice.privacyMode ? "speech stays on this PC" : "in Auto mode",
      tone: "accent",
      does: "Open Voice",
      ...open("voice"),
    },
    {
      key: "alerts",
      label: "Alerts",
      value: toasts ? "On" : "Off",
      state: !toasts ? "no desktop notices" : alertsAudible() ? "shown and heard" : "quiet now",
      tone: toasts ? "accent" : "muted",
      does: "Open Notifications",
      ...open("notifications"),
    },
    {
      key: "version",
      label: "Version",
      value: APP_VERSION,
      state: newer
        ? `${newer.version ? `v${newer.version}` : "a newer one"} is out`
        : update.lastCheck?.ok
          ? "up to date"
          : update.lastFailure
            ? "last check failed"
            : "not looked up yet",
      tone: newer ? "warning" : "primary",
      does: "Open Updates",
      ...open("updates"),
    },
    {
      key: "backup",
      label: "Memory backup",
      value: backupAt ? relativeTime(backupAt).replace(" ago", "") : "None",
      state: backupAt ? "ago" : "nothing saved yet",
      tone: backupAt ? "muted" : "warning",
      does: "Open Backup & Restore",
      ...open("backup"),
    },
  ];

  const settle: SettleItem[] = [];
  if (dial.halted)
    settle.push({
      id: "halted",
      text: "Everything is stopped: FRIDAY runs nothing until you resume",
      tone: "destructive",
      action: { label: "Resume", run: () => void autonomy.resume() },
    });
  if (newer && !update.applying)
    settle.push({
      id: "update",
      text: `FRIDAY ${newer.version ?? ""} can be installed`.replace("  ", " "),
      tone: "warning",
      action: { label: "Open", run: () => go({ section: "updates", tab: "install" }) },
    });
  if (update.lastFailure)
    settle.push({
      id: "check-failed",
      text: "The last update check failed",
      detail: update.lastFailure.error,
      tone: "warning",
      action: { label: "Open", run: () => go({ section: "updates", tab: "check" }) },
    });
  if (toasts && osBlocksToasts())
    settle.push({
      id: "toasts",
      text: "Windows blocks FRIDAY's notifications",
      tone: "warning",
      action: {
        label: "Open Windows settings",
        run: () => void desktopApi()?.openExternalUrl?.("ms-settings:notifications"),
      },
      why: () => go({ section: "notifications" }),
    });

  return (
    <>
      <SummaryTiles label="Settings at a glance" tiles={tiles} />
      <SettleStrip items={settle} />
    </>
  );
}
