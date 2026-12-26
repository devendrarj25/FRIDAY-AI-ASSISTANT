/** The left column of Settings: a box that finds any setting by name or meaning, and the sections in four groups. */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  Activity,
  Bell,
  Bot,
  Brain,
  GraduationCap,
  HardDriveDownload,
  Lock,
  Mic,
  Palette,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Sliders,
  Sparkles,
  Terminal,
  Type,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { findSettings, type FoundSetting } from "@/lib/friday/settings-index";
import {
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  type SettingsSection,
} from "@/lib/friday/settings-sections";
import { cn } from "@/lib/utils";

const ICONS: Record<SettingsSection, LucideIcon> = {
  general: Sliders,
  appearance: Palette,
  text: Type,
  notifications: Bell,
  ai: Brain,
  brain: GraduationCap,
  voice: Mic,
  companion: Sparkles,
  memory: HardDriveDownload,
  autonomy: Bot,
  permissions: ShieldCheck,
  security: Lock,
  performance: Activity,
  updates: RefreshCw,
  backup: Save,
  advanced: Terminal,
};

const ROW =
  "friday-btn friday-nav-link relative flex w-full items-center gap-2 rounded-ctl border px-2.5 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
const IDLE =
  "border-transparent text-muted-foreground hover:border-primary/25 hover:text-foreground";

export function SettingsNav({
  section,
  onSection,
  onFound,
}: {
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  onFound: (found: FoundSetting) => void;
}) {
  const [query, setQuery] = useState("");
  const typed = query.trim();
  const found = useMemo(() => (typed ? findSettings(typed) : []), [typed]);

  // On a low window the list scrolls in itself: the open section is brought into sight, without moving the page.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = box.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!box.current || !row) return;
    const frame = box.current.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    if (at.bottom > frame.bottom) box.current.scrollTop += at.bottom - frame.bottom + 8;
    else if (at.top < frame.top) box.current.scrollTop -= frame.top - at.top + 8;
  }, [section, typed]);

  const keys = (event: KeyboardEvent) => {
    if (event.key === "Escape" && query) {
      event.preventDefault();
      setQuery("");
    }
    if (event.key === "Enter" && found[0]) {
      event.preventDefault();
      onFound(found[0]);
    }
  };

  return (
    <div
      ref={box}
      className="hud-panel min-w-0 p-2 lg:sticky lg:top-0 lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto"
    >
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={keys}
          placeholder="Find a setting"
          aria-label="Find a setting"
          className="h-8 pl-8 pr-8 text-sm"
        />
        {query ? (
          <Button
            size="sm"
            variant="ghost"
            className="absolute right-0.5 top-0.5 size-7 p-0"
            aria-label="Clear the search"
            title="Clear the search"
            onClick={() => setQuery("")}
          >
            <X className="size-3.5" />
          </Button>
        ) : null}
      </div>

      {typed ? (
        <div className="mt-2" role="region" aria-label="Settings found" aria-live="polite">
          {found.length ? (
            <ul className="space-y-0.5">
              {found.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    className={cn(ROW, IDLE, "flex-col items-start gap-0")}
                    onClick={() => onFound(row)}
                  >
                    <span className="break-words text-foreground">{row.label}</span>
                    <span className="text-meta-sm text-muted-foreground">{row.where}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-2.5 py-2 text-note text-muted-foreground">
              No setting is called that. Try another word, in English, Hinglish or Hindi.
            </p>
          )}
        </div>
      ) : (
        <nav
          aria-label="Settings sections"
          className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-1"
        >
          {SETTINGS_GROUPS.map((group) => (
            <div key={group.key} role="group" aria-label={group.label}>
              <p className="label-xs px-2.5 pb-0.5 text-muted-foreground" aria-hidden="true">
                {group.label}
              </p>
              {SETTINGS_SECTIONS.filter((s) => s.group === group.key).map((s) => {
                const Icon = ICONS[s.key];
                const on = section === s.key;
                return (
                  <button
                    key={s.key}
                    type="button"
                    aria-current={on ? "page" : undefined}
                    onClick={() => onSection(s.key)}
                    className={cn(ROW, on ? "border-primary/50 bg-primary/12 text-primary" : IDLE)}
                  >
                    {on ? <span aria-hidden="true" className="nav-active-bar" /> : null}
                    <Icon className="size-4 shrink-0" />
                    <span className="truncate">{s.label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
      )}
    </div>
  );
}
