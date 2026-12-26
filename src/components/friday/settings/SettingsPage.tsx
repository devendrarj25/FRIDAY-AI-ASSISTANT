/** Settings: what is set now on top, a search and the sections on the left, one section or tab at a time on the right. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Save } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { CompanionSettings } from "@/components/friday/character/CompanionSettings";
import { Button } from "@/components/ui/button";
import { preferences } from "@/lib/friday/preferences";
import {
  SETTINGS_ADDRESS,
  SETTINGS_SECTIONS,
  tabsOf,
  type AiTab,
  type PermissionsTab,
  type SettingsPlace,
  type SettingsSection,
  type VoiceTab,
} from "@/lib/friday/settings-sections";
import { AISettings } from "./AISettings";
import { AdvancedSettings } from "./AdvancedSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { AutonomySettings } from "./AutonomySettings";
import { BackupSettings } from "./BackupSettings";
import { BrainSettings } from "./BrainSettings";
import { GeneralSettings } from "./GeneralSettings";
import { GithubUpdates } from "./GithubUpdates";
import { MemorySettings } from "./MemorySettings";
import { NotificationSettings } from "./NotificationSettings";
import { PermissionSettings } from "./PermissionSettings";
import { SecuritySettings } from "./SecuritySettings";
import { SettingsNav } from "./SettingsNav";
import { SettingsOverview } from "./SettingsOverview";
import { SystemSettings } from "./SystemSettings";
import { TextSettings } from "./TextSettings";
import { VoiceSettings } from "./VoiceSettings";
import type { UpdatesTab } from "./updates/UpdatesContext";
import { useFoundSetting } from "./use-found-setting";

export function SettingsPage() {
  const navigate = useNavigate();
  const place = SETTINGS_ADDRESS.parse(
    (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>,
  );
  const section = place.section ?? "general";
  const tabs = tabsOf(section);
  const tab = place.tab ?? tabs[0]?.key ?? "";
  const [asked, setAsked] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const at = `${section}/${tab}`;
  const shown = useRef(at);

  const go = (to: SettingsPlace) => {
    setAsked((n) => n + 1);
    void navigate({ ...SETTINGS_ADDRESS.link(to), resetScroll: false } as never);
  };
  useFoundSetting(body, place.find, `${at}/${asked}`);
  // A section picked while the page is scrolled down starts at its top, not in its middle.
  useEffect(() => {
    if (shown.current === at) return;
    shown.current = at;
    const node = body.current;
    if (!place.find && node && node.getBoundingClientRect().top < 0)
      node.scrollIntoView({ block: "start" });
  }, [at, place.find]);

  const content: Record<SettingsSection, () => ReactNode> = {
    general: () => <GeneralSettings />,
    appearance: () => <AppearanceSettings />,
    text: () => <TextSettings />,
    notifications: () => <NotificationSettings />,
    ai: () => <AISettings tab={tab as AiTab} />,
    brain: () => <BrainSettings />,
    voice: () => <VoiceSettings tab={tab as VoiceTab} />,
    companion: () => <CompanionSettings />,
    memory: () => <MemorySettings />,
    autonomy: () => <AutonomySettings />,
    permissions: () => <PermissionSettings tab={tab as PermissionsTab} />,
    security: () => <SecuritySettings />,
    performance: () => <SystemSettings />,
    updates: () => (
      <GithubUpdates
        {...(place.tab ? { tab: place.tab as UpdatesTab } : {})}
        onTab={(next) => go({ section: "updates", tab: next })}
      />
    ),
    backup: () => <BackupSettings />,
    advanced: () => <AdvancedSettings />,
  };
  const name = SETTINGS_SECTIONS.find((s) => s.key === section)!.label;
  // Updates draws its own row: a tab there also says that something is running in it.
  const ownTabs = section === "updates";
  const address = {
    path: "/settings" as const,
    sections: tabs,
    isSection: (value: unknown): value is string => tabs.some((t) => t.key === value),
  };

  return (
    <AppShell
      title="Settings"
      subtitle="Every knob FRIDAY exposes — stored locally"
      actions={
        <Button
          size="sm"
          title="Every change is saved as you make it. This writes it to the disk now."
          onClick={() =>
            preferences
              .flush()
              .then(() => toast.success("Settings saved"))
              .catch((error: unknown) =>
                toast.error(
                  `Settings were not saved: ${String((error as Error)?.message ?? error)}`,
                ),
              )
          }
        >
          <Save className="size-4" /> Save
        </Button>
      }
    >
      <div className="space-y-3">
        <SettingsOverview section={section} go={go} />
        <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[13rem_minmax(0,1fr)]">
          <SettingsNav
            section={section}
            onSection={(next) => go({ section: next })}
            onFound={(found) => go(found.place)}
          />
          <div
            ref={body}
            key={ownTabs ? section : at}
            className="page-enter min-w-0 scroll-mt-2 space-y-4"
          >
            {tabs.length && !ownTabs ? (
              <>
                <SectionPageTabs
                  address={address}
                  label={`${name} tabs`}
                  value={tab}
                  onChange={(next) => go({ section, tab: next })}
                />
                <SectionPanel address={address} value={tab}>
                  {content[section]()}
                </SectionPanel>
              </>
            ) : (
              content[section]()
            )}
          </div>
        </div>
        <AskFridayPanel
          page="settings"
          about="Ask where a setting is or what it does, or tell her how she should talk, listen and answer. It is the same chat as the main window."
          placeholder="Where do I change her voice?"
          extra={() => `The owner is on Settings, ${name}${tab ? `, ${tab}` : ""}.`}
        />
      </div>
    </AppShell>
  );
}
